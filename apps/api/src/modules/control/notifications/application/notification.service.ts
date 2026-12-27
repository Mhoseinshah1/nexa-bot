import {
  CONTROL_ERROR_CODES,
  errors,
  isMoneyValue,
  sendTestNotificationRequestSchema,
  templateDefinition,
  uuidV7Schema,
  type ActorContext,
  type AuditWriter,
  type Clock,
  type IdempotencyStore,
  type IdGenerator,
  type NotificationDestination,
  type NotificationKind,
  type NotificationStatus,
  type PermissionKey,
  type OperationalEventRecorder,
  type ScopeContext,
  type SettingKey,
  type TemplateKey,
  type TemplateValues,
  type UnitOfWork,
  type OpsLogTopicCategory,
  type OpsLogTypeId,
  type OpsLogButton,
  NOTIFICATION_PAGE_DEFAULT,
  OPS_LOG_BUTTONS_PAYLOAD_KEY,
  OPS_LOG_STORM_PAYLOAD_KEY,
  OPS_LOG_STORM_USERS_PAYLOAD_KEY,
  opsLogTypeIsStorm,
  opsLogTypeIsRoutable,
  opsLogTypeTopic,
  opsLogTypeTopicIn,
} from '@nexa/contracts';
import {
  FLAPPING_REMINDER_MS,
  OPS_CONDITION_PAYLOAD_KEY,
  OPS_HELD_RECOVERY_PAYLOAD_KEY,
  OPS_URGENT_PAYLOAD_KEY,
} from './ops-condition.js';
import type { PermissionGuard } from '../../../platform/access/application/permission-guard.js';
import type { SessionRepository } from '../../../platform/identity/application/ports.js';
import {
  recordMutationDenial,
  runAuthorizedMutation,
} from '../../../platform/access/application/authorized-mutation.js';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import { hashRequest } from '../../../platform/idempotency/infrastructure/drizzle-idempotency-store.js';
import { rememberOnce } from '../../../platform/idempotency/application/remember-once.js';
import type { FeatureFlagResolver } from '../../features/application/feature-flags.service.js';
import type { SettingsResolver } from '../../settings/application/settings-resolver.js';
import type {
  DeliveryAttemptRecord,
  NotificationIntent,
  NotificationRepository,
  OpsGroupDestinationReader,
  ReleasedClaimRecord,
} from './ports.js';

export const NOTIFICATIONS_VIEW: PermissionKey = 'opslog.view';

/**
 * Creating and reading notification intents.
 *
 * Reading is guarded by `opslog.view`: a notification is operational record, the
 * same family as an operational event, and it does not need a permission of its
 * own to make a screen convenient.
 *
 * Creating is NOT guarded, and that is the distinction that matters. Nobody
 * asks for an operational notification — a condition occurs and somebody should
 * be told. There is no actor to authorize. What creating does require is a
 * caller that has already decided, which is why `queue` takes a transaction: the
 * intent commits with the thing that caused it or not at all.
 */
export class NotificationService {
  constructor(
    private readonly guard: PermissionGuard,
    private readonly notifications: NotificationRepository,
    private readonly settings: SettingsResolver,
    private readonly features: FeatureFlagResolver,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
    private readonly audit: AuditWriter,
    private readonly idempotency: IdempotencyStore,
    private readonly uow: UnitOfWork<TransactionScope>,
    /**
     * The RAW recorder, for denials only.
     *
     * A denial's operational event is written after its transaction has rolled
     * back, so it must not travel through the projector's own transaction.
     */
    private readonly opsLog: OperationalEventRecorder,
    /** For the mutation-time session-revocation check. */
    private readonly sessions: SessionRepository,
    /**
     * WP-A4: the connected operations log group, preferred over the manual chat id.
     * Null only where a caller has no group to offer (a unit test's container).
     */
    private readonly opsGroups: OpsGroupDestinationReader | null = null,
  ) {}

  /**
   * Records that something should be communicated.
   *
   * Returns `created: false` when an intent with this dedupe key already exists.
   * That is the normal case for a repeating condition, and it is the mechanism
   * by which sixty occurrences of one problem produce one message.
   */
  async queue(
    scope: ScopeContext,
    input: {
      readonly kind: NotificationKind;
      readonly dedupeKey: string;
      readonly templateKey: TemplateKey;
      readonly values: TemplateValues;
      readonly correlationId?: string;
      /**
       * WHERE to send it, when the answer is not the operations destination.
       *
       * Phase 5T addresses an individual administrator's own Telegram chat, which the
       * `ops.notifications.telegram_chat_id` setting cannot express: that key is the
       * one place the operators of an installation share, and a receipt waiting for a
       * decision is addressed to the people who may decide it.
       *
       * An override rather than a second lane, because everything this lane already
       * does — the attempt rows, the bounded retries, the three outcomes kept apart,
       * the dedupe key — is exactly what a message to a person needs, and a parallel
       * dispatcher would be a second implementation of all of it.
       *
       * It is still SNAPSHOTTED by `create` below, so a message sent in March says
       * which chat it was addressed to after that administrator's Telegram access is
       * revoked in April.
       */
      readonly destination?: NotificationDestination;
      /**
       * WP-A4: which topic of the operations log group, when the destination is the
       * operations lane's. Defaults to the system topic.
       */
      readonly opsTopic?: OpsLogTopicCategory;
      /**
       * Round 4 PR-D: the LOG TYPE this message is (Appendix L). A type switched off in
       * «گروه گزارش‌های مدیریتی» (`ops.log.disabled_types`) queues nothing, and the type's
       * topic is the default `opsTopic`. Read here, where the message is written, so a switch
       * applies to the next message and never reaches back into one already waiting.
       */
      readonly logType?: OpsLogTypeId;
      /** Inline URL buttons under the message; resolved to Web Admin links at send time. */
      readonly buttons?: readonly OpsLogButton[];
      /** OPS-07: the condition this message is about (`opsConditionOf`). */
      readonly condition?: string;
      /** A CRITICAL event's message: first out of its tenant's queue. */
      readonly urgent?: boolean;
      /** OPS-07: a recovery held for this long, and taken back if the condition returns. */
      readonly holdMs?: number;
      /**
       * The optional storm roll-up (default OFF, `ops.log.storm_rollup_enabled`): identical
       * errors share a `key`. Over the configured threshold in the window they are merged
       * into ONE roll-up per window instead of one message each; with the roll-up off this
       * is only recorded and every error is its own message, always.
       */
      readonly storm?: {
        readonly key: string;
        /** The customer, counted once in the roll-up's «N کاربر». */
        readonly customer: string | null;
        readonly rollup: {
          readonly heading: string;
          readonly cause: string;
          readonly technical?: string;
          readonly panelName?: string;
        };
      };
    },
    tx?: unknown,
  ): Promise<{ readonly intent: NotificationIntent | null; readonly created: boolean }> {
    /*
     * The flag gates the OPERATIONS lane, and only it.
     *
     * `ops_notifications` is off by default and its own description says what it is
     * for: "a destination has to be configured and tested first". A message addressed
     * to a named administrator did not come from that destination and is not waiting
     * on it — gating this on the flag meant a default installation with correctly bound
     * receipt reviewers queued nothing at all, silently, which is the product
     * promising a notification it never sends.
     *
     * So the check applies to the path that reads the setting. A caller that supplies
     * its own destination has already decided who it is writing to.
     */
    if (
      input.destination === undefined &&
      !(await this.features.isEnabled(scope, 'ops_notifications', tx))
    ) {
      return { intent: null, created: false };
    }

    /*
     * The type's switch (Round 4 PR-D). After the lane's own flag, before anything is written:
     * a type that is off leaves no row at all, which is what "off" means.
     */
    if (input.logType !== undefined) {
      const off = await this.settings.valueOf<readonly string[]>(
        scope,
        'ops.log.disabled_types' as SettingKey,
        tx,
      );
      if (off.includes(input.logType)) return { intent: null, created: false };
    }

    // No group connected and no manual chat is NOT a reason to drop an operations-log
    // message (HF-A4): it is queued, routed to its topic, and sent once a group exists.
    const category =
      input.opsTopic ??
      (input.logType === undefined ? 'SYSTEM' : await this.typeTopic(scope, input.logType, tx));
    const destination =
      input.destination ??
      (await this.destination(scope, category, tx)) ??
      awaitingOpsGroup(category);

    const maxAttempts = await this.settings.valueOf<number>(
      scope,
      'ops.notifications.max_attempts' as SettingKey,
      tx,
    );

    // The template key is checked here rather than at send time, so a typo is a
    // failure at the point that can still be fixed by a person, not a message
    // that fails silently at three in the morning.
    templateDefinition(input.templateKey);

    const now = this.clock.now();
    if (
      input.storm !== undefined &&
      input.logType !== undefined &&
      opsLogTypeIsStorm(input.logType) &&
      (await this.stormSuppresses(scope, input, destination, maxAttempts, now, tx))
    ) {
      return { intent: null, created: false };
    }

    return this.notifications.create(
      scope,
      {
        id: this.ids.uuid(),
        kind: input.kind,
        dedupeKey: input.dedupeKey,
        // A snapshot. An attempt from March must still say which chat it was
        // addressed to after somebody repoints the destination in April.
        destination,
        payload: {
          ...serialiseValues(input.values),
          // Reserved keys, never a template token (`OPS_LOG_*_PAYLOAD_KEY`).
          ...(input.buttons === undefined || input.buttons.length === 0
            ? {}
            : { [OPS_LOG_BUTTONS_PAYLOAD_KEY]: input.buttons }),
          ...(input.storm === undefined ? {} : { [OPS_LOG_STORM_PAYLOAD_KEY]: input.storm.key }),
          ...(input.condition === undefined
            ? {}
            : { [OPS_CONDITION_PAYLOAD_KEY]: input.condition }),
          ...(input.urgent === true ? { [OPS_URGENT_PAYLOAD_KEY]: true } : {}),
          ...(input.holdMs === undefined ? {} : { [OPS_HELD_RECOVERY_PAYLOAD_KEY]: true }),
        },
        ...(input.holdMs === undefined
          ? {}
          : { notBefore: new Date(now.getTime() + input.holdMs) }),
        templateKey: input.templateKey,
        maxAttempts,
        correlationId: input.correlationId ?? null,
        now,
      },
      tx,
    );
  }

  /**
   * The optional storm roll-up (Round 4 PR-D, L25). True when this error is NOT to be queued
   * on its own because the window already holds more identical ones than the threshold; it
   * is counted into the window's one roll-up instead.
   *
   * OFF unless `ops.log.storm_rollup_enabled`: with it off nothing here runs a query and
   * every error is its own message. The count is of intents actually queued, so it falls as
   * the window slides past them, and the roll-up never swallows the first `threshold`
   * messages of a storm. The roll-up waits for the end of its fixed window to be sent, so it
   * can say how many it stands for; the events themselves stay in the notification centre.
   */
  /**
   * OPS-07: whether the return of a flapping condition is ALREADY what the group believes: its
   * recovery was still held, and is taken back here. The return is then said again only when
   * nothing about the condition was said for `FLAPPING_REMINDER_MS`.
   */
  async absorbsReturn(scope: ScopeContext, condition: string, tx?: unknown): Promise<boolean> {
    if (!(await this.notifications.withdrawHeldRecovery(scope, condition, tx))) return false;
    const since = new Date(this.clock.now().getTime() - FLAPPING_REMINDER_MS);
    return this.notifications.conditionToldSince(scope, condition, since, tx);
  }

  /** A log type's topic: its own, or the one an administrator chose for a digital type. */
  private async typeTopic(
    scope: ScopeContext,
    id: OpsLogTypeId,
    tx?: unknown,
  ): Promise<OpsLogTopicCategory> {
    if (!opsLogTypeIsRoutable(id)) return opsLogTypeTopic(id);
    const chosen = await this.settings.valueOf<Readonly<Record<string, string>>>(
      scope,
      'ops.log.type_topics' as SettingKey,
      tx,
    );
    return opsLogTypeTopicIn(chosen, id);
  }

  private async stormSuppresses(
    scope: ScopeContext,
    input: {
      readonly templateKey: TemplateKey;
      readonly correlationId?: string;
      readonly storm?: {
        readonly key: string;
        readonly customer: string | null;
        readonly rollup: {
          readonly heading: string;
          readonly cause: string;
          readonly technical?: string;
          readonly panelName?: string;
        };
      };
    },
    destination: NotificationDestination,
    maxAttempts: number,
    now: Date,
    tx?: unknown,
  ): Promise<boolean> {
    const storm = input.storm;
    if (storm === undefined) return false;
    if (
      !(await this.settings.valueOf<boolean>(
        scope,
        'ops.log.storm_rollup_enabled' as SettingKey,
        tx,
      ))
    ) {
      return false;
    }
    const threshold = await this.settings.valueOf<number>(
      scope,
      'ops.log.storm_threshold' as SettingKey,
      tx,
    );
    const windowMinutes = await this.settings.valueOf<number>(
      scope,
      'ops.log.storm_window_minutes' as SettingKey,
      tx,
    );
    const windowMs = windowMinutes * 60_000;
    const queued = await this.notifications.countByStormKey(
      scope,
      input.templateKey,
      storm.key,
      new Date(now.getTime() - windowMs),
      tx,
    );
    if (queued < threshold) return false;

    const bucket = Math.floor(now.getTime() / windowMs);
    const dedupeKey = `storm:${storm.key}:${String(bucket)}`;
    if (await this.notifications.bumpStormRollup(scope, dedupeKey, storm.customer, tx)) return true;
    const endsAt = new Date((bucket + 1) * windowMs);
    const created = await this.notifications.create(
      scope,
      {
        id: this.ids.uuid(),
        kind: 'OPERATIONAL_EVENT',
        dedupeKey,
        destination,
        payload: {
          ...serialiseValues({
            heading: storm.rollup.heading,
            cause: storm.rollup.cause,
            ...(storm.rollup.technical === undefined ? {} : { technical: storm.rollup.technical }),
            ...(storm.rollup.panelName === undefined ? {} : { panelName: storm.rollup.panelName }),
            at: endsAt,
          }),
          count: 1,
          users: 1,
          [OPS_LOG_STORM_USERS_PAYLOAD_KEY]: storm.customer === null ? [] : [storm.customer],
        },
        templateKey: 'ops.log.storm_rollup' as TemplateKey,
        maxAttempts,
        correlationId: input.correlationId ?? null,
        now,
        notBefore: endsAt,
      },
      tx,
    );
    /*
     * Lost the create race (Codex review of #301): another replica's roll-up for this bucket
     * committed between the bump above, which found nothing, and this insert, which then
     * conflicted on the dedupe key. Its row is visible now, so this error is counted into it
     * — dropping the bump undercounted the storm by one per race. If that roll-up has already
     * been claimed, its count is what was sent; either way this error is accounted for by
     * the roll-up and is not a message of its own.
     */
    if (!created.created) {
      await this.notifications.bumpStormRollup(scope, dedupeKey, storm.customer, tx);
    }
    return true;
  }

  async list(
    scope: ScopeContext,
    actor: ActorContext,
    options: {
      limit?: number;
      before?: { at: Date; id: string };
      status?: NotificationStatus;
    } = {},
  ): Promise<NotificationIntent[]> {
    await this.guard.check(scope, actor, NOTIFICATIONS_VIEW);
    return this.notifications.list(scope, {
      // 201, not 200. The controller over-fetches ONE row past the page the
      // caller asked for, so it can tell a full last page from a full page
      // with more behind it. Clamping at the wire maximum silently ate that
      // extra row at `limit=200`: `found.length > size` became `200 > 200`,
      // `nextCursor` came back null, and every row past the two-hundredth was
      // unreachable — a worse failure than the false cursor the over-fetch was
      // added to remove. The ops-log path was raised for this reason and this
      // one was missed.
      limit: Math.min(Math.max(options.limit ?? NOTIFICATION_PAGE_DEFAULT, 1), 201),
      ...(options.before ? { before: options.before } : {}),
      ...(options.status === undefined ? {} : { status: options.status }),
    });
  }

  /** Every message of this shop by status, for the log's own switch. */
  async totals(scope: ScopeContext, actor: ActorContext) {
    await this.guard.check(scope, actor, NOTIFICATIONS_VIEW);
    return this.notifications.totals(scope);
  }

  async get(
    scope: ScopeContext,
    actor: ActorContext,
    id: string,
  ): Promise<{
    intent: NotificationIntent;
    attempts: DeliveryAttemptRecord[];
    releasedClaims: ReleasedClaimRecord[];
  }> {
    await this.guard.check(scope, actor, NOTIFICATIONS_VIEW);
    // Validated HERE, not only at the HTTP boundary: this service is the
    // application-layer entry point and a second surface would otherwise have
    // to remember the same rule. An arbitrary string reached
    // `notifications.id`, PostgreSQL rejected it with 22P02, and a caller who
    // mistyped an id was told the server was broken. A well-formed id that
    // names nothing is still an ordinary not-found.
    if (!uuidV7Schema.safeParse(id).success) {
      throw errors.notFound(
        CONTROL_ERROR_CODES.NOTIFICATION_NOT_FOUND,
        'No such notification in this tenant.',
      );
    }
    // One snapshot, exactly as the replay path already does and for the same
    // reason. Three autocommit reads let the dispatcher commit between them, so
    // the response could pair a PENDING intent with a SUCCEEDED attempt — a
    // combination the database never held. Under REPEATABLE READ all three see
    // one state.
    return this.uow.runSnapshot(scope, async (tx) => {
      const intent = await this.notifications.findById(scope, id, tx);
      if (intent === null) {
        throw errors.notFound(
          CONTROL_ERROR_CODES.NOTIFICATION_NOT_FOUND,
          'No such notification in this tenant.',
        );
      }
      // The intent says what we meant to say; the attempts say what happened;
      // the released claims say where the rest of the claims went. Returning
      // the three together is the whole point of keeping them apart — and
      // without the third, a withdrawn sweep reads as a permanent failure on an
      // intent that is somehow pending again.
      return {
        intent,
        attempts: await this.notifications.attempts(scope, id, tx),
        releasedClaims: await this.notifications.releasedClaims(scope, id, tx),
      };
    });
  }

  /**
   * Sends a test message to the configured destination.
   *
   * Exists because the legacy log group could not be tested at all: its forum
   * topic id was never captured anywhere (UNK-GS-002), and a destination that
   * cannot be tested is a destination discovered to be wrong during an incident.
   *
   * Requires `settings.edit`, not a permission of its own — it is part of
   * configuring the destination, and it sends one message to an operations
   * channel, not to a customer.
   */
  async sendTest(
    scope: ScopeContext,
    actor: ActorContext,
    input: unknown,
  ): Promise<{
    readonly intent: NotificationIntent;
    /**
     * What has been tried, read here rather than by the caller.
     *
     * The controller used to call `get` for these, which guards on
     * `opslog.view` while this guards on `settings.edit`. They are different
     * permissions with different risk levels and nothing forces them to be
     * held together — the roles are a seed and per-admin overrides exist. An
     * administrator holding `settings.edit` with `opslog.view` denied would
     * therefore have their test QUEUED and then be answered 403, permanently:
     * the retry replays the write and fails at the same read, so the caller
     * could never see the result of a write that had happened. Reading them
     * inside the already-authorized command removes the second check rather
     * than widening the first.
     */
    readonly attempts: readonly DeliveryAttemptRecord[];
    /**
     * The claims this intent gave back, read on the same argument.
     *
     * A replay whose claims were handed back has an `attemptCount` larger than
     * its attempt list, and without these rows nothing on the reply explains
     * the difference.
     */
    readonly releasedClaims: readonly ReleasedClaimRecord[];
    readonly created: boolean;
    readonly replayed: boolean;
  }> {
    // The early rejection, audited. This is the check an ordinary
    // unauthorized request actually hits; the decision that counts is re-run
    // inside the transaction below.
    try {
      await this.guard.check(scope, actor, 'settings.edit');
    } catch (denial) {
      // The recorder shared by the early checks in settings, features,
      // notifications, templates, panels and the system ping (identity audits
      // its early check inline; the guard writes that event). The inline
      // version this replaces wrote a DENIED row for ANY throw — including a
      // missing tenant context, which is not a denial of this permission — and
      // emitted no operational event, so the same refusal was recorded
      // differently depending on which phase wrote the endpoint.
      await recordMutationDenial(
        { guard: this.guard, audit: this.audit, opsLog: this.opsLog },
        scope,
        actor,
        'settings.edit',
        { action: 'notifications.test', entityType: 'Notification', entityId: null },
        denial,
      );
      throw denial;
    }
    const command = sendTestNotificationRequestSchema.parse(input);

    // A state-changing command, so it takes an idempotency key like every
    // other one. That is a different mechanism from the intent's dedupe key
    // below and answers a different question: the key stops a double-clicked
    // button producing two messages, while the dedupe key expresses that two
    // DELIBERATE tests are two separate questions.
    //
    // The hash covers the REQUEST and nothing else. It used to include the
    // resolved destination, which is server state rather than something the
    // caller sent — so a retry of an accepted test, after somebody changed the
    // chat id, hashed differently and was rejected as a payload mismatch: the
    // caller was told their key had been reused with different input when they
    // had sent the same input twice. The request carries only a key, so that is
    // all there is to identify it by.
    //
    // The target joins the hash only when it is PAYMENTS (Codex review of #82): a request
    // that omits it is the request an earlier release hashed, and a retry of one that
    // release accepted must replay rather than be refused as a different payload.
    const requestHash = hashRequest({
      command: 'notifications.test',
      ...(command.target === 'PAYMENTS' ? { target: 'PAYMENTS' } : {}),
    });

    // The replay lookup comes BEFORE the destination is resolved, for the same
    // reason. An accepted test does not become un-accepted when the destination
    // is later cleared; looking the other way round meant a replay of a
    // committed request answered `destination_not_configured` about a message
    // that had already been queued and possibly already sent.
    const existing = await this.idempotency.find<{ notificationId: string }>(
      scope,
      actor.surface,
      command.idempotencyKey,
      requestHash,
    );
    if (existing) {
      const intent = await this.notifications.findById(scope, existing.result.notificationId);
      if (intent === null) {
        // The key says a test was created and the intent it names is gone.
        // Nothing in this system deletes a notification, so this is a
        // corruption rather than an ordinary miss — and FALLING THROUGH to
        // create a new one would invert the whole mechanism: every replay of
        // that key would mint another message, so N retries of one request
        // would send N of them. Refusing says what is wrong.
        throw errors.conflict(
          // Its own code. Reusing NOT_FOUND here made "no such notification"
          // and "your idempotency record points at nothing" indistinguishable,
          // and only one of those is worth retrying.
          CONTROL_ERROR_CODES.NOTIFICATION_RECORD_ORPHANED,
          `Idempotency key "${command.idempotencyKey}" names notification ` +
            `${existing.result.notificationId}, which no longer exists.`,
          { notificationId: existing.result.notificationId },
        );
      }
      // Both reads in one REPEATABLE READ transaction, which is the part that
      // matters and which a bare transaction does not give.
      //
      // The connection's default is READ COMMITTED, where every statement takes
      // its own snapshot — so wrapping two reads in `db.transaction` bought a
      // round trip and nothing else, while the comment here claimed it stopped
      // the dispatcher pairing an older status with newer attempts. Under
      // REPEATABLE READ both statements see one snapshot, so the reply cannot
      // report PENDING beside a successful send: a state the database never
      // held.
      return this.uow.runSnapshot(scope, async (tx) => {
        const current = await this.notifications.findById(scope, intent.id, tx);
        return {
          intent: current ?? intent,
          attempts: await this.notifications.attempts(scope, intent.id, tx),
          releasedClaims: await this.notifications.releasedClaims(scope, intent.id, tx),
          created: false,
          replayed: true,
        };
      });
    }

    // Only a NEW test needs a destination to send to. The payments target is where the
    // financial log goes (`financialDestination`), without the flag that gates the log:
    // a destination is tested BEFORE the log is switched on, which is the point of it.
    const destination =
      command.target === 'PAYMENTS'
        ? await this.paymentsDestination(scope)
        : await this.destination(scope, 'SYSTEM');
    if (destination === null) {
      throw errors.validation(
        CONTROL_ERROR_CODES.DESTINATION_NOT_CONFIGURED,
        'No operations destination is configured, so there is nothing to test.',
      );
    }

    const now = this.clock.now();
    const maxAttempts = await this.settings.valueOf<number>(
      scope,
      'ops.notifications.max_attempts' as SettingKey,
    );

    // The intent's own id is its dedupe key. A timestamp was the obvious choice
    // and is wrong at the edge: two clicks inside one millisecond would
    // collide, and the second would report success while pointing at the first
    // test's outcome.
    const id = this.ids.uuid();

    // The intent, its audit row and the idempotency record commit together.
    // An audit row outside the transaction of the write it describes can
    // survive a write that rolled back, and then it is a record of something
    // that did not happen.
    return runAuthorizedMutation(
      {
        uow: this.uow,
        guard: this.guard,
        audit: this.audit,
        opsLog: this.opsLog,
        sessions: this.sessions,
        clock: this.clock,
      },
      scope,
      actor,
      'settings.edit',
      { action: 'notifications.test', entityType: 'Notification', entityId: null },
      async (tx) => {
        const result = await this.notifications.create(
          scope,
          {
            id,
            kind: 'OPERATIONS_TEST',
            dedupeKey: `ops-test:${id}`,
            destination,
            // `label` is nullable on an actor; the template requires a name, so
            // say what we actually know rather than rendering the word "null".
            payload: serialiseValues({ requestedBy: actor.label ?? actor.type, at: now }),
            templateKey: 'ops.notification.test',
            maxAttempts,
            correlationId: actor.correlationId,
            now,
          },
          tx,
        );

        await this.audit.record(
          scope,
          actor,
          {
            action: 'notifications.test',
            entityType: 'Notification',
            entityId: result.intent.id,
            before: null,
            after: { destination: describeDestination(destination) },
            result: 'SUCCESS',
          },
          tx,
        );

        await rememberOnce(
          this.idempotency,
          scope,
          actor.surface,
          command.idempotencyKey,
          requestHash,
          { notificationId: result.intent.id },
          tx,
        );

        // A brand-new intent has no attempts and no returned claims yet; saying
        // so is a fact rather than the hard-coded empty list the controller
        // used to invent. Both lists are empty for the same reason: the intent
        // has never been claimed.
        return { ...result, attempts: [], releasedClaims: [], replayed: false };
      },
    );
  }

  /**
   * Where the financial log goes (WP18), or null when the log is switched off.
   *
   * The operations chat, in the payments topic when one is configured and the operations
   * topic otherwise — one log group, no second bot, no hardcoded id. Gated by the same
   * `ops_notifications` flag as the operations lane, because it IS that destination: an
   * installation that has not configured and tested it is not sent financial reports
   * either. A caller that gets null writes nothing; the payment and refund rows remain the
   * record, and nothing about money waits on this answer.
   */
  async financialDestination(
    scope: ScopeContext,
    tx?: unknown,
  ): Promise<NotificationDestination | null> {
    if (!(await this.features.isEnabled(scope, 'ops_notifications', tx))) return null;
    // With the log switched on and nowhere to send it yet, the entry is still queued
    // (HF-A4): routed to the payments topic, sent once a group is connected.
    return (await this.paymentsDestination(scope, tx)) ?? awaitingOpsGroup('PAYMENTS');
  }

  /**
   * The operations chat in the payments topic when one is set, and in the operations
   * topic otherwise, whatever the flag says. `financialDestination` is this behind the
   * `ops_notifications` gate; a test send is this without it.
   */
  private async paymentsDestination(
    scope: ScopeContext,
    tx?: unknown,
  ): Promise<NotificationDestination | null> {
    const base = await this.destination(scope, 'PAYMENTS', tx);
    // The connected group has its own payments topic; only the manual fallback reads
    // the payments topic id setting.
    if (base === null || base.transport !== 'TELEGRAM' || base.opsTopic !== undefined) {
      return base;
    }
    const paymentsTopic = await this.settings.valueOf<number | null>(
      scope,
      'ops.notifications.payments_topic_id' as SettingKey,
      tx,
    );
    return paymentsTopic === null ? base : { ...base, topicId: paymentsTopic };
  }

  /**
   * The configured destination, or null when there is none.
   *
   * The CONNECTED operations log group first (WP-A4): its chat and the topic the category
   * routes to, with `opsTopic` set so the dispatcher resolves the group's current thread
   * at send time. The manual chat id setting only when no group is connected — the
   * advanced fallback for an installation that never connected one.
   */
  private async destination(
    scope: ScopeContext,
    category: OpsLogTopicCategory,
    tx?: unknown,
  ): Promise<NotificationDestination | null> {
    const group =
      this.opsGroups === null ? null : await this.opsGroups.current(scope, category, tx);
    if (group !== null) {
      return {
        transport: 'TELEGRAM',
        chatId: group.chatId,
        topicId: group.topicId,
        opsTopic: category,
      };
    }
    const chatId = await this.settings.valueOf<string>(
      scope,
      'ops.notifications.telegram_chat_id' as SettingKey,
      tx,
    );
    // Empty means "not configured", which the registry states as this key's
    // declared zero meaning rather than leaving a reader to guess.
    if (chatId.trim() === '') return null;

    const topicId = await this.settings.valueOf<number | null>(
      scope,
      'ops.notifications.telegram_topic_id' as SettingKey,
      tx,
    );
    return { transport: 'TELEGRAM', chatId, topicId };
  }
}

/**
 * An operations-log message with no chat to snapshot yet (HF-A4).
 *
 * Neither a connected group nor a manual chat id exists, and the owner's rule is that an
 * event routed to the operations log is never dropped for that reason. Routed by topic,
 * like every message to the group: the dispatcher resolves the group's current chat at send
 * time, and until one is connected each attempt is a retryable `ops_group.not_connected`,
 * after which the message is preserved and requeued once a group is connected and verified.
 */
function awaitingOpsGroup(category: OpsLogTopicCategory): NotificationDestination {
  return { transport: 'TELEGRAM', chatId: null, topicId: null, opsTopic: category };
}

/** A destination as it may appear in an audit row. Carries no credential. */
function describeDestination(destination: NotificationDestination): Record<string, unknown> {
  return destination.transport === 'TELEGRAM'
    ? {
        transport: 'TELEGRAM',
        chatId: destination.chatId,
        topicId: destination.topicId,
        ...(destination.opsTopic !== undefined ? { opsTopic: destination.opsTopic } : {}),
      }
    : { transport: destination.transport };
}

/**
 * Turns template values into something a `jsonb` column can hold.
 *
 * Dates become ISO strings and bigints become decimal strings, because JSON has
 * neither. `Money` survives as its two fields, so the amount is still minor
 * units plus a currency when it comes back out and is still rendered by the one
 * formatter.
 */
export function serialiseValues(values: TemplateValues): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [token, value] of Object.entries(values)) {
    if (value instanceof Date) {
      out[token] = value.toISOString();
    } else if (typeof value === 'bigint') {
      out[token] = value.toString();
    } else if (isMoneyValue(value)) {
      // Minor units as a string, currency alongside. JSON has no bigint, and a
      // number would silently lose precision above 2^53 — which is well inside
      // the range of an amount denominated in Rial.
      out[token] = { amountMinor: value.amountMinor.toString(), currency: value.currency };
    } else {
      out[token] = value;
    }
  }
  return out;
}
