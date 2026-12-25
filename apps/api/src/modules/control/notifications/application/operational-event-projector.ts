import {
  isSystemContext,
  opsErrorClassOf,
  opsLogTopicForCode,
  type Logger,
  type UnitOfWork,
  type OperationalEventInput,
  type OperationalEventRecorder,
  type RecordedOperationalEvent,
  type ScopeContext,
  type TenantContext,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import type { NotificationService } from './notification.service.js';
import { FLAPPING_CONDITION_CODES, opsConditionOf, RECOVERY_CONFIRM_MS } from './ops-condition.js';
import { cleanMessageOf, operationalEventDetails, technicalOf } from './event-details.js';
import type { OpsEventPresenter } from './ports.js';

/**
 * Projects operational events into notifications.
 *
 * A decorator over the real recorder, so the projection cannot be forgotten at a
 * call site: everything that records an operational event goes through here.
 *
 * Three rules decide whether anything is sent, and each answers a documented
 * legacy failure:
 *
 *   - **Once per condition, not once per occurrence.** Only a NEW row, or one
 *     reopened after having been resolved, produces a notification. The legacy
 *     log group posted the same expired-TLS error 36 + 15 + 8 + 1 times in one
 *     day (BUG-LGR-028); dedupe made that one row here, and this makes it one
 *     message.
 *   - **Explicit routing, not a severity cutoff (WP-A4).** Every meaningful
 *     event is eligible; `opsLogTopicForCode` decides which of the group's
 *     topics it goes to. The operator-set minimum severity this replaced
 *     silently suppressed events nobody had decided to hide, and
 *     `ops.notifications.min_severity` is no longer read. Severity stays on the
 *     event and in the message.
 *   - **A recovery is worth saying.** An event that reopens a resolved
 *     condition is news even though its row is not new — the legacy log never
 *     follows an error with a resolution at all (BUG-LGR-029).
 *
 * The event and the intent commit TOGETHER. That matters more here than it
 * looks: without it, a process that dies between the two loses the alert
 * permanently, because the condition's next occurrence is a repeat rather than
 * a new one and nothing would announce it until it resolved and came back.
 *
 * Where the two cannot be committed together, the projection is what is lost
 * and the write stands — the event is the authoritative record and Telegram is
 * a projection of it, never the other way round.
 */
export class NotifyingOperationalEventRecorder implements OperationalEventRecorder {
  /**
   * @param inner the real recorder
   * @param notifications the queue this projects into
   * @param logger where a failed projection goes
   *
   * The queue reads settings and the feature flag, and `SettingsResolver`
   * records an operational event when a stored value no longer parses — so the
   * composition root gives `NotificationService` a resolver wired to the RAW
   * recorder, never to this decorator, which removes the cycle rather than
   * detecting it. (This class read the severity threshold itself until WP-A4,
   * and carried that resolver for it.)
   *
   * The first version of this class used a re-entrancy flag instead. It was
   * wrong under concurrency: two events arriving together would find the flag
   * set and the second would be recorded but never announced, silently, which is
   * the failure mode this whole subsystem exists to prevent.
   */
  constructor(
    private readonly inner: OperationalEventRecorder,
    private readonly notifications: NotificationService,
    private readonly uow: UnitOfWork<TransactionScope>,
    private readonly logger: Logger,
    /**
     * Round 4 PR-D: lays out the events that have a message of their own (L22, L25) and
     * names every other one in Persian. Null names nothing and lays nothing out: the generic
     * layout then prints the code as its title, which only a unit test without the
     * catalogue still sees.
     */
    private readonly presenter: OpsEventPresenter | null = null,
  ) {}

  async record(
    scope: ScopeContext,
    event: OperationalEventInput,
    tx?: unknown,
  ): Promise<RecordedOperationalEvent> {
    // Platform-scoped events belong to no tenant, so there is no tenant whose
    // destination or threshold would apply. They are still recorded; they are
    // simply not projected anywhere yet, and there is nothing to be atomic with.
    if (isSystemContext(scope)) return this.inner.record(scope, event, tx);

    // Already inside somebody's transaction: join it rather than opening a
    // second one, and let their commit carry both.
    if (tx !== undefined) return this.recordAndProject(scope, event, tx as TransactionScope);

    try {
      return await this.uow.run(scope, (opened) => this.recordAndProject(scope, event, opened));
    } catch (error) {
      // Once more TOGETHER before the projection is given up (HF-A4: an event routed to the
      // operations log is never dropped). A transient failure of the combined write — a
      // lost connection, a serialisation failure — is the ordinary case, and a second
      // attempt keeps both halves. It announces nothing twice for a deduped event: if the
      // first attempt had in fact committed, its intent committed with it, and this one
      // collapses onto that row with `isNew` and `reopened` false, so it queues nothing. An
      // event with no dedupe key can gain a second row and a second message, which is the
      // same bounded, visible cost as the fallback below, and a duplicate is not a loss.
      const retried = await this.uow
        .run(scope, (opened) => this.recordAndProject(scope, event, opened))
        .then(
          (recorded) => recorded,
          () => null,
        );
      if (retried !== null) return retried;

      // The WRITE must stand. The event is the authoritative record and the
      // notification is a projection of it, so if the two cannot be committed
      // together the right thing to lose is the projection.
      //
      // This retry can double-count, and saying otherwise was wrong. A rejected
      // transaction does not prove that nothing committed: Postgres can commit
      // and then lose the connection before the client hears about it, and
      // `uow.run` rejects identically either way. So:
      //
      //   - An event WITH a dedupe key — which is nearly all of them, and every
      //     one this projector notifies on — collapses onto the row the first
      //     attempt wrote, so the cost is `occurrence_count` reading 2 for one
      //     occurrence. `isNew` is then false, so no second message is sent.
      //   - An event with no dedupe key inserts unconditionally, so the cost is
      //     a second row for one occurrence.
      //
      // Both are bounded and visible. Losing the event is neither: the
      // condition's next occurrence would be a repeat rather than a new one,
      // so nothing would announce it until it resolved and came back. An
      // over-counted condition is a worse number; an unrecorded one is a
      // silence, and silence is the failure this whole subsystem exists to
      // prevent. The trade is recorded in docs/open-questions.md.
      this.logger.error(
        {
          err: error instanceof Error ? error.message : String(error),
          code: event.code,
          deduped: event.dedupeKey !== undefined,
        },
        'Could not record an operational event and its notification together; recording the event alone, which may double-count if the failed commit had in fact landed',
      );
      return this.inner.record(scope, event);
    }
  }

  private async recordAndProject(
    scope: TenantContext,
    event: OperationalEventInput,
    tx: TransactionScope,
  ): Promise<RecordedOperationalEvent> {
    const recorded = await this.inner.record(scope, event, tx);
    // Round 4 PR-D: an error that is a customer's own (a payment link that was not made) is a
    // message for EVERY occurrence, not only the one that opens its condition.
    if (
      !recorded.isNew &&
      !recorded.reopened &&
      this.presenter?.projectsEveryOccurrence(recorded.code) !== true
    ) {
      return recorded;
    }

    // HF-A4 (Codex review of PR #106): the projection gets a second attempt of its OWN. A
    // failure inside the savepoint is caught below and never reaches `record`'s retry of
    // the whole transaction — that one only sees a transaction that failed — so without
    // this a transient failure of the notification insert alone (a statement timeout, a
    // lost lock race) committed the event and gave its message up on the first try. The
    // savepoint's rollback leaves the transaction usable, so the second attempt runs in
    // it, and the event's write is never at risk from either.
    let lastError: unknown = null;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        await this.projectOnce(scope, event, recorded, tx);
        return recorded;
      } catch (error) {
        lastError = error;
      }
    }

    // Not rethrown, and not silent.
    //
    // Rethrowing would roll back the event write along with the projection,
    // and the event is the half worth keeping. Swallowing without saying so
    // would leave a condition unannounced with nothing anywhere recording
    // that it should have been.
    this.logger.error(
      {
        err: lastError instanceof Error ? lastError.message : String(lastError),
        code: recorded.code,
        eventId: recorded.id,
      },
      'Recorded an operational event but could not queue its notification',
    );
    return recorded;
  }

  /** One attempt at queueing the event's notification, in a savepoint of `tx`. */
  private async projectOnce(
    scope: TenantContext,
    event: OperationalEventInput,
    recorded: RecordedOperationalEvent,
    tx: TransactionScope,
  ): Promise<void> {
    // Inside a SAVEPOINT, so a failure here rolls back the projection and
    // nothing else.
    //
    // The first version simply caught the error, which keeps nothing: in
    // Postgres the failed statement has already aborted the transaction, so
    // every later statement fails with `current transaction is aborted` and
    // the caller's own write is lost — while this catch block reports that it
    // kept it. That is the failure mode this whole subsystem exists to make
    // hard, written into its own error handling.
    if (this.presenter?.suppresses?.(event) === true) return;
    // OPS-07: which condition this message is about; a flapping one's recovery is held.
    const condition = opsConditionOf(event);
    const flapping = condition !== null && FLAPPING_CONDITION_CODES.has(condition.code);
    const lane = {
      ...(condition === null ? {} : { condition: condition.ref }),
      ...(event.severity === 'CRITICAL' ? { urgent: true } : {}),
      ...(flapping && condition.recovery ? { holdMs: RECOVERY_CONFIRM_MS } : {}),
    };
    // The digital shop's own alerts are one log type with one switch and one topic, whatever
    // code raised them; every other event keeps the topic its code names.
    const digital = isDigitalOpsEvent(event);
    const route = digital
      ? { logType: 'DIGITAL_ALERT' as const }
      : { opsTopic: opsLogTopicForCode(recorded.code) };
    await this.uow.runNested(scope, tx, async (nested) => {
      if (
        flapping &&
        !condition.recovery &&
        recorded.reopened &&
        (await this.notifications.absorbsReturn(scope, condition.ref, nested))
      ) {
        return;
      }
      // No severity threshold (WP-A4): routing decides WHERE, never whether.
      const presented =
        this.presenter === null
          ? null
          : await this.presenter.present(scope, event, recorded, nested);
      if (presented !== null) {
        await this.notifications.queue(
          scope,
          {
            kind: 'OPERATIONAL_EVENT',
            // The occurrence count is part of the identity: a repeat of the same condition
            // is a new message where the code says so, and the same one where it does not.
            dedupeKey: `opslog:${recorded.id}:${recorded.occurrenceCount}`,
            templateKey: presented.templateKey,
            values: presented.values,
            ...(digital || presented.logType === undefined ? {} : { logType: presented.logType }),
            ...(presented.buttons === undefined ? {} : { buttons: presented.buttons }),
            ...(presented.storm === undefined ? {} : { storm: presented.storm }),
            ...lane,
            ...(event.correlationId ? { correlationId: event.correlationId } : {}),
            ...route,
          },
          nested,
        );
        return;
      }
      const details = operationalEventDetails(event.context);
      // R11 A7: an event about a service shows that service's panel account name as its own line.
      const serviceUsername =
        (await this.presenter?.serviceUsernameOf?.(scope, event, nested)) ?? null;
      // Round 8 B6: the group reads Persian; the stored English message stays the log's.
      const shownMessage = this.presenter?.messageOf?.(recorded.code) ?? recorded.message;
      await this.notifications.queue(
        scope,
        {
          kind: 'OPERATIONAL_EVENT',
          // The occurrence count is part of the identity so that a condition
          // which resolves and recurs is announced again, while the same open
          // condition firing repeatedly is not.
          dedupeKey: `opslog:${recorded.id}:${recorded.occurrenceCount}`,
          templateKey: digital ? 'ops.digital.alert' : 'ops.notification.operational_event',
          values: {
            // FIX-05: the CLASS (`SECURITY` for an access or abuse event), not the raw column.
            severity:
              this.presenter?.severity(opsErrorClassOf(recorded.code, recorded.severity)) ??
              opsErrorClassOf(recorded.code, recorded.severity),
            // Round 4 PR-D: titled in Persian from the code; the code itself and the server's
            // own English message are the one short technical line beneath.
            heading: this.presenter?.title(recorded.code) ?? recorded.code,
            // The technical line keeps the server's own message: it carries the identifying
            // detail (which loop stalled, which setting was invalid) the code-keyed Persian
            // sentence cannot (Codex on #319).
            technical: technicalOf(recorded.code, recorded.message),
            // Declared for the overrides written before Round 4; the default body prints neither.
            code: recorded.code,
            message: cleanMessageOf(shownMessage),
            occurrences: recorded.occurrenceCount,
            firstSeenAt: recorded.firstSeenAt,
            lastSeenAt: recorded.lastSeenAt,
            ...(details ? { details } : {}),
            ...(serviceUsername === null ? {} : { serviceUsername }),
          },
          ...(event.correlationId ? { correlationId: event.correlationId } : {}),
          ...lane,
          ...route,
        },
        nested,
      );
    });
  }
}

/** An event the digital payment lane raised (it stamps the context), or a `digital_` code. */
function isDigitalOpsEvent(event: OperationalEventInput): boolean {
  return event.code.startsWith('digital_') || event.context?.['businessDomain'] === 'DIGITAL';
}
