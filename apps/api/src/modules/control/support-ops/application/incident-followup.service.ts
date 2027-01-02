import {
  SUPPORT_OPS_SETTING_KEYS,
  errors,
  type ActorContext,
  type AffectedList,
  type CorrelationId,
  type FollowupView,
  type IdGenerator,
  type IncidentFollowupExclusion,
  type PermissionKey,
  type SupportThreadChannel,
  type TenantContext,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  runAuthorizedMutation,
  type AuthorizedMutationDeps,
} from '../../../platform/access/application/authorized-mutation.js';
import { hashRequest } from '../../../platform/idempotency/infrastructure/drizzle-idempotency-store.js';
import {
  INCIDENTS_MANAGE,
  INCIDENTS_NOTIFY,
  INCIDENTS_VIEW,
} from '../../../platform/incidents/application/incident.service.js';
import type { DrizzleIncidentRepository } from '../../../platform/incidents/infrastructure/drizzle-incident.repository.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import type { SettingsResolver } from '../../settings/application/settings-resolver.js';
import { detectSensitive } from '../../support-knowledge/domain/scrubber.js';
import type { SupportTarget } from '@nexa/contracts';
import {
  exclusionOf,
  wasInformed,
  recoveryDelivery,
  type FollowupGate,
} from '../domain/followup-eligibility.js';
import type {
  DrizzleIncidentCareRepository,
  FollowupRow,
  FrozenRecipient,
  RecipientRow,
} from '../infrastructure/drizzle-incident-care.repository.js';
import type { DrizzleSupportOpsRepository } from '../infrastructure/drizzle-support-ops.repository.js';

/** How long a preview may be approved. A larger list needs two steps inside this window. */
const PREVIEW_TTL_MS = 10 * 60_000;
/** Recipients one pass may queue for a store, so live replies always come first. */
const PASS_LIMIT = 5;

export interface FollowupChannels {
  /** Queues on the channel's own lane, under its own rules. Null when the thread moved on. */
  send(
    scope: TenantContext,
    input: {
      readonly recipientId: string;
      readonly channel: SupportThreadChannel;
      readonly threadId: string;
      readonly customerId: string;
      readonly text: string;
      readonly now: Date;
    },
    tx: TransactionScope,
  ): Promise<{ readonly outboundId?: string; readonly ticketMessageId?: string } | null>;
  /** Whether automatic messages may leave on each channel right now. */
  automation(
    scope: TenantContext,
    tx?: TransactionScope,
  ): Promise<{ readonly BUSINESS: boolean; readonly TICKET: boolean }>;
}

export type WaitingCounts = Map<string, number> & {
  detail?: Map<string, { pending: number; human: number; recovered: number }>;
};

const disabled = () =>
  errors.conflict('support_ops.followup_disabled', 'Incident follow-up is off for this store.');
const changed = () =>
  errors.conflict(
    'support_ai.proposal_stale',
    'The incident or the follow-up changed. Preview it again.',
  );

/**
 * Approved follow-up. Resolving an incident sends nothing. An administrator previews the
 * exact people, channel and words, and approves that list; from then on a person can only be
 * taken off it. Every send is checked again against the records as they are at that moment.
 */
export class IncidentFollowupService {
  constructor(
    private readonly deps: AuthorizedMutationDeps & {
      readonly repository: DrizzleIncidentCareRepository;
      readonly ops: Pick<DrizzleSupportOpsRepository, 'overlapping' | 'lockRules'>;
      readonly incidents: Pick<DrizzleIncidentRepository, 'find'>;
      readonly settings: Pick<SettingsResolver, 'valueOf'>;
      readonly scopeActivity: ScopeActivityReader;
      readonly channels: FollowupChannels;
      readonly defaultText: () => string;
      readonly stopLine: () => string;
      readonly ids: IdGenerator;
    },
  ) {}

  private gate(automation: FollowupGate['automation']): FollowupGate {
    return { automation, now: this.deps.clock.now() };
  }

  async waiting(
    scope: TenantContext,
    ids: readonly string[],
    detail = false,
  ): Promise<WaitingCounts> {
    const rows = await this.deps.repository.waiting(scope, ids);
    const counts: WaitingCounts = new Map(rows.map((r) => [r.id, r.waiting]));
    if (detail) counts.detail = new Map(rows.map((r) => [r.id, r]));
    return counts;
  }

  /** A page bounds one query, never the number of people considered for a preview. */
  private async *candidates(scope: TenantContext, incidentId: string, tx?: TransactionScope) {
    const pageSize = 500;
    let after: string | undefined;
    for (;;) {
      const page = await this.deps.repository.candidates(scope, incidentId, null, tx, {
        pageSize,
        ...(after === undefined ? {} : { after }),
      });
      yield* page;
      if (page.length < pageSize) return;
      after = page[page.length - 1]!.customerId;
    }
  }

  async affected(scope: TenantContext, actor: ActorContext, incidentId: string) {
    await this.deps.guard.check(scope, actor, INCIDENTS_VIEW);
    const automation = await this.deps.channels.automation(scope);
    const gate = this.gate(automation);
    const customers: AffectedList['customers'] = [];
    for await (const r of this.candidates(scope, incidentId)) {
      const exclusion = exclusionOf(r, gate);
      const recovery = recoveryDelivery(r.recoveryDeliveries);
      const state =
        r.state === 'RECOVERED' || r.state === 'POSSIBLE'
          ? r.state
          : recovery === 'SENT'
            ? 'NOTIFIED'
            : recovery !== null
              ? recovery
              : r.delivery === 'FAILED'
                ? 'FAILED'
                : r.delivery === 'UNCONFIRMED' || r.delivery === 'UNKNOWN'
                  ? 'UNKNOWN'
                  : r.optedOut
                    ? 'OPTED_OUT'
                    : r.human || r.state === 'HUMAN_OWNED'
                      ? 'HUMAN_OWNED'
                      : !wasInformed(r)
                        ? 'PENDING'
                        : exclusion === 'CHANNEL_UNAVAILABLE' ||
                            exclusion === 'WINDOW_CLOSED' ||
                            exclusion === 'THREAD_CLOSED' ||
                            exclusion === 'BLOCKED'
                          ? 'UNAVAILABLE'
                          : 'WAITING';
      customers.push({
        customerId: r.customerId,
        label: r.label,
        channel: r.channel,
        state,
        informedAt: wasInformed(r) ? r.updatedAt.toISOString() : null,
      });
    }
    const counts: Record<string, number> = {};
    for (const c of customers) counts[c.state] = (counts[c.state] ?? 0) + 1;
    return {
      customers,
      counts,
      earlier: await this.deps.repository.earlierReports(scope, incidentId),
    };
  }

  /** An operator vouches that a conversation belongs to an incident. Its customer is read here. */
  async link(
    scope: TenantContext,
    actor: ActorContext,
    incidentId: string,
    input: { readonly channel: SupportThreadChannel; readonly threadId: string },
  ): Promise<void> {
    await runAuthorizedMutation(
      this.deps,
      scope,
      actor,
      INCIDENTS_MANAGE,
      { action: 'incident.customer_link', entityType: 'Incident', entityId: incidentId },
      async (tx) => {
        if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) throw changed();
        const incident = await this.deps.incidents.find(scope, incidentId, tx);
        const customerId = await this.deps.repository.threadCustomer(
          scope,
          input.channel,
          input.threadId,
          tx,
        );
        if (!incident || incident.status === 'CANCELLED' || customerId === null)
          throw errors.notFound(
            'support_ops.thread_not_found',
            'No linked customer for this conversation.',
          );
        await this.deps.repository.record(
          scope,
          {
            incidentId,
            incidentVersion: incident.version,
            customerId,
            channel: input.channel,
            threadId: input.threadId,
            source: 'OPERATOR',
            state: 'WAITING',
            linkedByAdminId: actor.id,
            now: this.deps.clock.now(),
          },
          tx,
        );
        await this.deps.audit.record(
          scope,
          actor,
          {
            action: 'incident.customer_link',
            entityType: 'Incident',
            entityId: incidentId,
            before: null,
            after: { channel: input.channel, threadId: input.threadId },
            result: 'SUCCESS',
          },
          tx,
        );
      },
    );
  }

  async preview(
    scope: TenantContext,
    actor: ActorContext,
    incidentId: string,
    text: string | null,
  ): Promise<FollowupView> {
    await this.deps.guard.check(scope, actor, INCIDENTS_NOTIFY);
    if (!(await this.enabled(scope))) throw disabled();
    const body = this.textOf(text);
    const id = this.deps.ids.uuid();
    await runAuthorizedMutation(
      this.deps,
      scope,
      actor,
      INCIDENTS_NOTIFY,
      { action: 'incident.followup_preview', entityType: 'Incident', entityId: incidentId },
      async (tx) => {
        if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) throw changed();
        const incident = await this.deps.incidents.find(scope, incidentId, tx);
        if (!incident) throw errors.notFound('incident.not_found', 'The incident does not exist.');
        if (incident.status !== 'RESOLVED')
          throw errors.conflict('support_ops.incident_open', 'Resolve the incident first.');
        const overlap = await this.deps.ops.overlapping(
          scope,
          incident.targets as SupportTarget[],
          tx,
        );
        const gate = this.gate(await this.deps.channels.automation(scope, tx));
        const excluded: Partial<Record<IncidentFollowupExclusion, number>> = {};
        const chosen: FrozenRecipient[] = [];
        for await (const r of this.candidates(scope, incidentId, tx)) {
          const reason = overlap.length ? 'OTHER_INCIDENT' : exclusionOf(r, gate);
          if (reason !== null) {
            excluded[reason] = (excluded[reason] ?? 0) + 1;
            continue;
          }
          chosen.push({
            id: this.deps.ids.uuid(),
            customerId: r.customerId,
            channel: r.channel,
            threadId: r.threadId,
            newestInboundId: r.newestInboundId,
            updatedAt: gate.now,
          });
        }
        const now = this.deps.clock.now();
        await this.deps.repository.insertFollowup(
          scope,
          {
            id,
            incidentId,
            incidentVersion: incident.version,
            round: await this.deps.repository.nextRound(scope, incidentId, tx),
            body,
            bodyHash: hashRequest({ body }),
            excluded,
            recipientCount: chosen.length,
            state: 'PREVIEW',
            createdByAdminId: actor.id!,
            createdAt: now,
            expiresAt: new Date(now.getTime() + PREVIEW_TTL_MS),
          },
          chosen,
          tx,
        );
      },
    );
    return this.view(scope, id);
  }

  private textOf(text: string | null): string {
    const body = (text ?? this.deps.defaultText()).trim();
    // This text follows a recorded resolution, so it may say so. Nothing else is loosened.
    if (
      body.length < 5 ||
      body.length > 800 ||
      detectSensitive(body).length ||
      /https?:|t\.me|@|رمز|کد ورود|کارت|واریز|پرداخت کنید|تخفیف|بازپرداخت|عودت|رایگان/u.test(body)
    )
      throw errors.validation(
        'support_ops.followup_text',
        'The follow-up text cannot hold links, payment requests, offers or private data.',
      );
    return `${body}\n${this.deps.stopLine()}`.slice(0, 900);
  }

  async get(scope: TenantContext, actor: ActorContext, id: string): Promise<FollowupView> {
    await this.deps.guard.check(scope, actor, INCIDENTS_VIEW);
    return this.view(scope, id);
  }
  async history(scope: TenantContext, actor: ActorContext, incidentId: string) {
    await this.deps.guard.check(scope, actor, INCIDENTS_VIEW);
    const rows = await this.deps.repository.followupsOf(scope, incidentId);
    return Promise.all(rows.map((r) => this.view(scope, r.id)));
  }

  /**
   * Approval freezes the people, the channel, the words and the incident version. The list is
   * checked again here and can only shrink. At or above the store's limit the count must be typed.
   */
  async approve(
    scope: TenantContext,
    actor: ActorContext,
    id: string,
    input: { readonly idempotencyKey: string; readonly count?: number | null | undefined },
  ): Promise<{ readonly view: FollowupView; readonly needsCount: boolean }> {
    await this.deps.guard.check(scope, actor, INCIDENTS_NOTIFY);
    const [limit, minutes] = await Promise.all([
      this.deps.settings.valueOf<number>(scope, SUPPORT_OPS_SETTING_KEYS.followupSecondCount),
      this.deps.settings.valueOf<number>(scope, SUPPORT_OPS_SETTING_KEYS.followupWindow),
    ]);
    const needsCount = await runAuthorizedMutation(
      this.deps,
      scope,
      actor,
      INCIDENTS_NOTIFY,
      { action: 'incident.followup_approve', entityType: 'IncidentFollowup', entityId: id },
      async (tx) => {
        if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) throw changed();
        if (!(await this.enabled(scope, tx))) throw disabled();
        await this.deps.ops.lockRules(scope, tx);
        const row = await this.deps.repository.followup(scope, id, tx);
        if (!row) throw changed();
        // The same approval repeated answers the same way and starts nothing twice.
        if (row.state === 'RUNNING' || row.state === 'COMPLETED')
          return row.approvedByAdminId === actor.id ? false : Promise.reject(changed());
        const now = this.deps.clock.now();
        if (row.state !== 'PREVIEW' || row.expiresAt <= now || row.createdByAdminId !== actor.id)
          throw changed();
        const incident = await this.deps.incidents.find(scope, row.incidentId, tx);
        if (incident?.status !== 'RESOLVED' || incident.version !== row.incidentVersion)
          throw changed();
        if (
          (await this.deps.ops.overlapping(scope, incident.targets as SupportTarget[], tx)).length
        )
          throw changed();
        if (!row.recipientCount) throw changed();
        if (row.recipientCount >= limit && input.count !== row.recipientCount) return true;
        // One batch per incident at a time; the second approval says so instead of failing raw.
        if (
          (await this.deps.repository.followupsOf(scope, row.incidentId, tx)).some(
            (other) => other.state === 'RUNNING',
          )
        )
          throw changed();
        const moved = await this.deps.repository.moveFollowup(
          scope,
          id,
          ['PREVIEW'],
          {
            state: 'RUNNING',
            approvedByAdminId: actor.id,
            approvedSurface: actor.surface,
            approvedAt: now,
            startBy: new Date(now.getTime() + minutes * 60_000),
          },
          tx,
        );
        if (!moved) throw changed();
        await this.deps.audit.record(
          scope,
          actor,
          {
            action: 'incident.followup_approve',
            entityType: 'IncidentFollowup',
            entityId: id,
            before: { state: 'PREVIEW' },
            after: {
              incidentId: row.incidentId,
              incidentVersion: row.incidentVersion,
              recipients: row.recipientCount,
              textHash: row.bodyHash,
            },
            result: 'SUCCESS',
          },
          tx,
        );
        return false;
      },
    );
    return { view: await this.view(scope, id), needsCount };
  }

  async cancel(scope: TenantContext, actor: ActorContext, id: string): Promise<FollowupView> {
    await runAuthorizedMutation(
      this.deps,
      scope,
      actor,
      INCIDENTS_NOTIFY,
      { action: 'incident.followup_cancel', entityType: 'IncidentFollowup', entityId: id },
      async (tx) => {
        const now = this.deps.clock.now();
        const moved = await this.deps.repository.moveFollowup(
          scope,
          id,
          ['PREVIEW', 'RUNNING'],
          { state: 'CANCELLED', stopReason: 'CANCELLED', finishedAt: now },
          tx,
        );
        if (!moved) throw changed();
        await this.deps.repository.suppressRest(scope, id, 'CANCELLED', now, tx);
        await this.deps.audit.record(
          scope,
          actor,
          {
            action: 'incident.followup_cancel',
            entityType: 'IncidentFollowup',
            entityId: id,
            before: null,
            after: { state: 'CANCELLED' },
            result: 'SUCCESS',
          },
          tx,
        );
      },
    );
    return this.view(scope, id);
  }

  // --- the worker ---------------------------------------------------------------------------

  /** A few recipients per store and pass. Restarting continues from the rows. */
  async pass(scope: TenantContext): Promise<number> {
    for (const id of await this.deps.repository.endedUnsettled(scope))
      await this.deps.uow.run(scope, (tx) =>
        this.deps.repository.settleDelivered(scope, id, this.deps.clock.now(), tx),
      );
    const rows = await this.deps.repository.running(scope);
    let queued = 0;
    for (const row of rows) {
      await this.deps.uow.run(scope, (tx) =>
        this.deps.repository.settleDelivered(scope, row.id, this.deps.clock.now(), tx),
      );
      while (queued < PASS_LIMIT) {
        const step = await this.deps.uow.run(scope, (tx) => this.step(scope, row.id, tx));
        if (step === 'QUEUED') queued += 1;
        else if (step !== 'SUPPRESSED') break;
      }
    }
    return queued;
  }

  private async step(
    scope: TenantContext,
    id: string,
    tx: TransactionScope,
  ): Promise<'QUEUED' | 'SUPPRESSED' | 'DONE' | 'STOPPED'> {
    const now = this.deps.clock.now();
    if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) return 'STOPPED';
    await this.deps.ops.lockRules(scope, tx);
    const batch = await this.deps.repository.followup(scope, id, tx);
    if (batch?.state !== 'RUNNING') return 'STOPPED';
    const results = await this.deps.repository.results(scope, id, tx);
    const started = results.some((r) => r.state !== 'FROZEN' && r.state !== 'SUPPRESSED');
    const stop = async (reason: IncidentFollowupExclusion, state: 'STOPPED' | 'EXPIRED') => {
      await this.deps.repository.suppressRest(scope, id, reason, now, tx);
      await this.deps.repository.moveFollowup(
        scope,
        id,
        ['RUNNING'],
        { state, stopReason: reason, finishedAt: now },
        tx,
      );
      return 'STOPPED' as const;
    };
    if (!started && batch.startBy !== null && now > batch.startBy)
      return stop('WINDOW_CLOSED', 'EXPIRED');
    if (!(await this.enabled(scope, tx))) return stop('AUTOMATION_OFF', 'STOPPED');
    if (!(await this.approverStillAllowed(scope, batch, tx)))
      return stop('PERMISSION_LOST', 'STOPPED');
    if (!(await this.incidentStillResolved(scope, batch, tx)))
      return stop('INCIDENT_CHANGED', 'STOPPED');
    const recipient = await this.deps.repository.nextRecipient(scope, id, tx);
    if (recipient === null) {
      const open = results.some((r) => r.state === 'FROZEN' || r.state === 'QUEUED');
      if (!open)
        await this.deps.repository.moveFollowup(
          scope,
          id,
          ['RUNNING'],
          { state: 'COMPLETED', finishedAt: now },
          tx,
        );
      return 'DONE';
    }
    const reason = await this.reasonNow(scope, recipient, tx);
    if (reason !== null) {
      await this.deps.repository.settleRecipient(
        scope,
        recipient.id,
        { state: 'SUPPRESSED', reason, now },
        tx,
      );
      return 'SUPPRESSED';
    }
    const sent = await this.deps.channels.send(
      scope,
      {
        recipientId: recipient.id,
        channel: recipient.channel as SupportThreadChannel,
        threadId: recipient.threadId,
        customerId: recipient.customerId,
        text: batch.body,
        now,
      },
      tx,
    );
    await this.deps.repository.settleRecipient(
      scope,
      recipient.id,
      sent === null
        ? { state: 'SUPPRESSED', reason: 'HUMAN_OWNED', now }
        : { state: 'QUEUED', ...sent, now },
      tx,
    );
    return sent === null ? 'SUPPRESSED' : 'QUEUED';
  }

  /** The last word, in the transaction that stamps the send: nothing is assumed from approval. */
  async dispatchStillCurrent(
    scope: TenantContext,
    recipientId: string,
    tx: TransactionScope,
  ): Promise<boolean> {
    const recipient = await this.deps.repository.recipient(scope, recipientId, tx);
    if (recipient?.state !== 'QUEUED') return false;
    const batch = await this.deps.repository.followup(scope, recipient.followupId, tx);
    if (batch?.state !== 'RUNNING') return false;
    return (
      (await this.enabled(scope, tx)) &&
      (await this.approverStillAllowed(scope, batch, tx)) &&
      (await this.incidentStillResolved(scope, batch, tx)) &&
      (await this.reasonNow(scope, recipient, tx, true)) === null
    );
  }

  private async reasonNow(
    scope: TenantContext,
    recipient: RecipientRow,
    tx: TransactionScope,
    queued = false,
  ): Promise<IncidentFollowupExclusion | null> {
    const [row] = await this.deps.repository.candidates(
      scope,
      recipient.incidentId,
      recipient.customerId,
      tx,
      queued ? { skipRecipient: recipient.id } : {},
    );
    if (!row) return 'NOT_INFORMED';
    // The approved channel and thread only. A customer who moved is never followed elsewhere.
    if (row.channel !== recipient.channel || row.threadId !== recipient.threadId)
      return 'CHANNEL_UNAVAILABLE';
    if (row.newestInboundId !== recipient.newestInboundId) return 'NEW_MESSAGE';
    return exclusionOf(row, this.gate(await this.deps.channels.automation(scope, tx)));
  }

  private async approverStillAllowed(
    scope: TenantContext,
    batch: FollowupRow,
    tx: TransactionScope,
  ) {
    if (batch.approvedByAdminId === null) return false;
    return this.deps.guard.has(
      scope,
      {
        type: batch.approvedSurface === 'TELEGRAM' ? 'TELEGRAM_ADMIN' : 'WEB_ADMIN',
        id: batch.approvedByAdminId,
        label: null,
        surface: batch.approvedSurface === 'TELEGRAM' ? 'TELEGRAM' : 'WEB',
        correlationId: batch.id as CorrelationId,
      },
      INCIDENTS_NOTIFY as PermissionKey,
      tx,
    );
  }

  private async incidentStillResolved(
    scope: TenantContext,
    batch: FollowupRow,
    tx: TransactionScope,
  ) {
    const incident = await this.deps.incidents.find(scope, batch.incidentId, tx);
    return (
      incident?.status === 'RESOLVED' &&
      incident.version === batch.incidentVersion &&
      !(await this.deps.ops.overlapping(scope, incident.targets as SupportTarget[], tx)).length
    );
  }

  private async enabled(scope: TenantContext, tx?: TransactionScope): Promise<boolean> {
    // One connection inside a transaction: the two reads follow each other.
    return (
      (await this.deps.settings.valueOf<boolean>(scope, SUPPORT_OPS_SETTING_KEYS.followup, tx)) &&
      !(await this.deps.settings.valueOf<boolean>(
        scope,
        SUPPORT_OPS_SETTING_KEYS.automationPaused,
        tx,
      ))
    );
  }

  private async view(scope: TenantContext, id: string): Promise<FollowupView> {
    const row = await this.deps.repository.followup(scope, id);
    if (!row)
      throw errors.notFound('support_ops.followup_not_found', 'The follow-up does not exist.');
    const [results, limit] = await Promise.all([
      this.deps.repository.results(scope, id),
      this.deps.settings.valueOf<number>(scope, SUPPORT_OPS_SETTING_KEYS.followupSecondCount),
    ]);
    const byChannel: Record<string, number> = {};
    const totals = { queued: 0, sent: 0, suppressed: 0, failed: 0, unknown: 0 };
    const excluded = { ...(row.excluded as Record<string, number>) };
    for (const r of results) {
      byChannel[r.channel] = (byChannel[r.channel] ?? 0) + r.n;
      if (r.state === 'FROZEN' || r.state === 'QUEUED') totals.queued += r.n;
      if (r.state === 'SENT') totals.sent += r.n;
      if (r.state === 'FAILED') totals.failed += r.n;
      if (r.state === 'UNKNOWN') totals.unknown += r.n;
      if (r.state === 'SUPPRESSED') {
        totals.suppressed += r.n;
        if (r.reason) excluded[r.reason] = (excluded[r.reason] ?? 0) + r.n;
      }
    }
    return {
      id: row.id,
      incidentId: row.incidentId,
      state: row.state as FollowupView['state'],
      text: row.body,
      recipients: row.recipientCount,
      byChannel,
      excluded: Object.entries(excluded).map(([reason, count]) => ({
        reason: reason as IncidentFollowupExclusion,
        count,
      })),
      secondCount: row.recipientCount >= limit,
      startBy: row.startBy?.toISOString() ?? null,
      expiresAt: row.expiresAt.toISOString(),
      results: totals,
    };
  }
}
