import {
  BUSINESS_MESSAGE_TEXT_RETENTION_DAYS,
  SUPPORT_AI_AUTO_STALE_SECONDS,
  businessOutboundSendable,
  deliveryRetryDelayMs,
  systemJobActor,
  type Clock,
  type CorrelationId,
  type IdGenerator,
  type Logger,
  isSystemContext,
  type ScopeContext,
  type UnitOfWork,
} from '@nexa/contracts';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import type { TemplateResolver } from '../../../control/templates/application/template-resolver.js';
import type { BusinessConversationService } from './business-conversation.service.js';
import type { BusinessTransport } from './business-transport.js';
import type {
  AutoReplyModeReader,
  BusinessConversationRepository,
  BusinessEscalationRepository,
  BusinessMessageRepository,
  BusinessOutboundRecord,
  BusinessOutboundRepository,
} from './ports.js';

/** `IncidentFollowupService` keys: the row is an administrator-approved follow-up. */
export const FOLLOWUP_KEY_PREFIX = 'incident-followup:';

/** How long a claimed row is leased before another pass may claim it. */
export const BUSINESS_OUTBOUND_LEASE_MS = 60_000;
/** A stamped row older than this, never recorded, is resolved UNCONFIRMED. */
export const BUSINESS_OUTBOUND_STRANDED_MS = 5 * 60_000;
export const BUSINESS_OUTBOUND_BATCH = 25;
/** The retention purge runs at most this often. */
export const BUSINESS_RETENTION_INTERVAL_MS = 10 * 60_000;
const RETENTION_BATCH = 500;

export interface BusinessOutboundServiceDeps {
  readonly outbound: BusinessOutboundRepository;
  readonly conversations: BusinessConversationRepository;
  readonly messages: BusinessMessageRepository;
  readonly control: Pick<BusinessConversationService, 'handOff'>;
  readonly transport: Pick<BusinessTransport, 'sendText'>;
  /**
   * TB7: an AUTO row is sent only while the tenant's mode still allows automatic replies,
   * read inside the stamp's transaction — leaving AUTO_REPLY_SAFE silences what is queued.
   */
  readonly autoMode: AutoReplyModeReader;
  readonly handoffFinanceProofAccepted?: (
    scope: ScopeContext,
    row: BusinessOutboundRecord,
    tx: TransactionScope,
  ) => Promise<boolean>;
  readonly autoKnowledgeStillCurrent?: (
    scope: ScopeContext,
    row: BusinessOutboundRecord,
    tx: TransactionScope,
    customerId: string | null,
  ) => Promise<
    | boolean
    | { readonly paymentReview: string; readonly jobId: string }
    | { readonly financeRejected: true }
    | { readonly incidentRejected: true }
    | { readonly imageRejected: true }
  >;
  /**
   * Roadmap A4: a `HANDOFF_NOTICE` row carries a template key, never a body; its text is
   * rendered here, in the stamp's transaction, and never stored.
   */
  readonly templates: Pick<TemplateResolver, 'render'>;
  /** TB7: the AI's escalation notes are purged with the transcript. */
  readonly escalations: Pick<BusinessEscalationRepository, 'purgeText'>;
  readonly uow: UnitOfWork<TransactionScope>;
  readonly scopeActivity: ScopeActivityReader;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly logger: Pick<Logger, 'warn' | 'error'>;
}

export interface BusinessOutboundReport {
  readonly claimed: number;
  readonly delivered: number;
  readonly superseded: number;
  readonly unconfirmed: number;
  readonly failed: number;
  readonly rateLimited: number;
  readonly stranded: number;
  readonly purged: number;
}

type Outcome = 'delivered' | 'superseded' | 'unconfirmed' | 'failed' | 'rateLimited' | 'lost';

/**
 * TB2 — the business outbound lane (ADR-0033 §4, §6; ADR-0030's discipline).
 *
 * Per row, three transactions and never a network call inside one:
 *
 *   1. THE FINAL CHECK + STAMP — lock the conversation, read scope activity, and apply
 *      `businessOutboundSendable` (equal epoch; and `AI_ACTIVE` for an `AUTO` row). A row that
 *      fails it is `SUPERSEDED` and nothing is sent. One that passes is stamped
 *      `send_started_at` — from this commit on, its outcome is the send's, never a retry's.
 *   2. THE SEND — `BusinessTransport.sendText`, outside any transaction.
 *   3. THE OUTCOME — `DELIVERED` (Telegram's message id kept: it proves the echo is ours);
 *      `RATE_LIMITED` back to due at Telegram's wait, no attempt spent; `REFUSED` → `FAILED`;
 *      `UNKNOWN` → `UNCONFIRMED`, NEVER resent. An `AUTO` row that failed or is unconfirmed
 *      hands the conversation to a person (`TRANSPORT_REFUSED` / `SEND_OUTCOME_UNKNOWN`); a
 *      person's own send that failed is shown to them and changes nothing about control.
 */
export class BusinessOutboundService {
  /**
   * When the retention last ran, per tenant (Phase 6A PR-6): the worker's one lane serves
   * every active bot, and one bot's purge must not hold another bot's off for ten minutes.
   */
  private readonly lastRetentionAt = new Map<string, number>();

  constructor(private readonly deps: BusinessOutboundServiceDeps) {}

  async deliverDue(
    scope: ScopeContext,
    limit = BUSINESS_OUTBOUND_BATCH,
  ): Promise<BusinessOutboundReport> {
    const counts: Record<Outcome, number> = {
      delivered: 0,
      superseded: 0,
      unconfirmed: 0,
      failed: 0,
      rateLimited: 0,
      lost: 0,
    };
    const empty = { claimed: 0, ...counts, stranded: 0, purged: 0 };
    // A stopped tenant is a healthy pass that did nothing (the notification lane's rule).
    if (!(await this.deps.scopeActivity.scopeIsActive(scope))) return empty;
    const now = this.deps.clock.now();

    const stranded = await this.reapStranded(scope, now, limit);

    const purged = await this.purgeIfDue(scope, now);

    const claimed = await this.deps.outbound.claimDue(
      scope,
      now,
      new Date(now.getTime() + BUSINESS_OUTBOUND_LEASE_MS),
      limit,
    );
    for (const row of claimed) {
      // One row's failure — a handoff that threw, say — is that row's alone: it is logged, its
      // transaction rolled back (a stamped row is reaped later), and the pass goes on, so one
      // conversation never stalls the tenant's lane (substitute review of PR #202, finding 3).
      try {
        const outcome = await this.deliverOne(scope, row);
        counts[outcome] += 1;
      } catch (error: unknown) {
        this.rowFailed(row, 'deliver', error);
      }
    }
    return {
      claimed: claimed.length,
      delivered: counts.delivered,
      superseded: counts.superseded,
      unconfirmed: counts.unconfirmed,
      failed: counts.failed,
      rateLimited: counts.rateLimited,
      stranded,
      purged,
    };
  }

  /**
   * Stamped rows whose lease ran out are resolved UNCONFIRMED, each in ITS OWN transaction with
   * its handoff (an AUTO row's). A handoff that throws rolls back only its own row, which stays
   * stamped and is retried on the next pass; every other row is reaped, and the lane goes on to
   * deliver (substitute review of PR #202, finding 3: one transaction for all of them let one
   * conversation's failure stall the tenant's operator sends, every pass).
   */
  private async reapStranded(scope: ScopeContext, now: Date, limit: number): Promise<number> {
    const staleBefore = new Date(now.getTime() - BUSINESS_OUTBOUND_STRANDED_MS);
    const ids = await this.deps.outbound.strandedIds(scope, staleBefore, limit);
    let reaped = 0;
    for (const id of ids) {
      try {
        const done = await this.deps.uow.run(scope, async (tx) => {
          if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) return false;
          const row = await this.deps.outbound.reapStrandedRow(scope, id, staleBefore, now, tx);
          if (row === null) return false;
          if (row.origin === 'AUTO' && !row.idempotencyKey.startsWith(FOLLOWUP_KEY_PREFIX)) {
            await this.deps.control.handOff(
              scope,
              row.conversationId,
              'SEND_OUTCOME_UNKNOWN',
              now,
              tx,
            );
          }
          return true;
        });
        if (done) reaped += 1;
      } catch (error: unknown) {
        this.rowFailed({ id, conversationId: null }, 'reap', error);
      }
    }
    return reaped;
  }

  private rowFailed(
    row: { readonly id: string; readonly conversationId: string | null },
    step: 'deliver' | 'reap',
    error: unknown,
  ): void {
    this.deps.logger.error(
      { outboundId: row.id, conversationId: row.conversationId, step, err: error },
      'business outbound: one row failed; the pass continues with the others',
    );
  }

  /** Exposed for the race tests: one row, start to finish. */
  async deliverOne(scope: ScopeContext, row: BusinessOutboundRecord): Promise<Outcome> {
    const decision = await this.deps.uow.run(scope, async (tx) => {
      const now = this.deps.clock.now();
      const conversation = await this.deps.conversations.lockById(scope, row.conversationId, tx);
      const active = await this.deps.scopeActivity.scopeIsActive(scope, tx);
      // A4: the handoff notice is automatic too — OFF silences it like an AUTO reply.
      const automatic = row.origin === 'AUTO' || row.origin === 'HANDOFF_NOTICE';
      const modeAllows = !automatic || (await this.deps.autoMode.autoReplyEnabled(scope, tx));
      const sendable =
        conversation !== null &&
        active &&
        modeAllows &&
        (row.body !== null || row.templateKey !== null) &&
        businessOutboundSendable({
          origin: row.origin,
          rowEpoch: row.controlEpoch,
          conversationEpoch: conversation.controlEpoch,
          conversationState: conversation.state,
        });
      // TB7: an automatic reply that waited too long (the tenant was stopped and resumed, or the
      // lane was down) is never sent late; a person answers instead (`REPLY_STALE`).
      // An approved follow-up is not a reply: a withdrawn or late one is dropped in silence and
      // never hands a conversation over.
      const followup = row.idempotencyKey.startsWith(FOLLOWUP_KEY_PREFIX);
      const stale =
        sendable &&
        !followup &&
        row.origin === 'AUTO' &&
        now.getTime() - row.createdAt.getTime() > SUPPORT_AI_AUTO_STALE_SECONDS * 1000;
      if (stale) {
        await this.deps.outbound.resolve(
          scope,
          row.id,
          {
            state: 'SUPERSEDED',
            fromStamped: false,
            failureCode: 'support_ai.reply_stale',
            attempted: false,
            now,
          },
          tx,
        );
        await this.deps.control.handOff(scope, row.conversationId, 'REPLY_STALE', now, tx);
        return null;
      }
      if (!sendable) {
        await this.deps.outbound.resolve(
          scope,
          row.id,
          {
            state: 'SUPERSEDED',
            fromStamped: false,
            failureCode: !active
              ? 'scope.inactive'
              : modeAllows
                ? 'conversation.moved_on'
                : 'support_ai.mode_off',
            attempted: false,
            now,
          },
          tx,
        );
        return null;
      }
      if (
        row.origin === 'AUTO' &&
        this.deps.autoMode.autoSourceStillCurrent !== undefined &&
        !(await this.deps.autoMode.autoSourceStillCurrent(scope, row, tx))
      ) {
        if (conversation !== null)
          await this.deps.autoMode.requeueEditedAuto?.(scope, row, conversation, now, tx);
        await this.deps.outbound.resolve(
          scope,
          row.id,
          {
            state: 'SUPERSEDED',
            fromStamped: false,
            failureCode: 'support_ai.trigger_superseded',
            attempted: false,
            now,
          },
          tx,
        );
        return null;
      }
      const currentReply =
        row.origin === 'AUTO' || row.origin === 'ASSIST'
          ? ((await this.deps.autoKnowledgeStillCurrent?.(
              scope,
              row,
              tx,
              conversation?.customerId ?? null,
            )) ?? true)
          : true;
      if (currentReply !== true) {
        const paymentReview =
          currentReply !== false && 'paymentReview' in currentReply ? currentReply : null;
        const financeRejected = currentReply !== false && 'financeRejected' in currentReply;
        const imageRejected = currentReply !== false && 'imageRejected' in currentReply;
        const superseded = await this.deps.outbound.resolve(
          scope,
          row.id,
          {
            state: 'SUPERSEDED',
            fromStamped: false,
            lease: row.nextAttemptAt,
            checkedAt: this.deps.clock.now(),
            failureCode: followup
              ? 'support_ops.followup_withdrawn'
              : paymentReview !== null
                ? 'support_ai.payment_review_required'
                : financeRejected
                  ? 'support_ai.payment_proof_unverified'
                  : imageRejected
                    ? 'support_ai.image_source_changed'
                    : currentReply !== false && 'incidentRejected' in currentReply
                      ? 'support_ai.incident_changed'
                      : 'support_ai.knowledge_changed',
            attempted: false,
            now,
          },
          tx,
        );
        if (superseded && !financeRejected && !followup && row.origin === 'AUTO') {
          if (imageRejected) {
            await this.deps.control.handOff(
              scope,
              row.conversationId,
              'UNSUPPORTED_CONTENT',
              now,
              tx,
              {
                summary: null,
                jobId: null,
                excludePriorDecision: true,
              },
            );
          } else if (paymentReview === null) {
            await this.deps.control.handOff(
              scope,
              row.conversationId,
              'INSUFFICIENT_GROUNDING',
              now,
              tx,
            );
          } else {
            await this.deps.control.handOff(scope, row.conversationId, 'HANDOFF_TOPIC', now, tx, {
              kind: 'HARD',
              topic: 'PAYMENT_STATUS',
              summary: paymentReview.paymentReview,
              jobId: paymentReview.jobId,
            });
          }
        }
        return null;
      }
      if (
        row.origin === 'HANDOFF_NOTICE' &&
        row.body !== null &&
        this.deps.handoffFinanceProofAccepted !== undefined &&
        !(await this.deps.handoffFinanceProofAccepted(scope, row, tx))
      ) {
        await this.deps.outbound.resolve(
          scope,
          row.id,
          {
            state: 'SUPERSEDED',
            fromStamped: false,
            failureCode: 'support_ai.payment_proof_unverified',
            attempted: false,
            now,
          },
          tx,
        );
        return null;
      }
      // A4 (review of PR #246, n3): a notice is still true while the handoff stands, but one held
      // past the staleness bound (the lane was down, the tenant stopped) is not sent hours late.
      if (
        row.origin === 'HANDOFF_NOTICE' &&
        now.getTime() - row.createdAt.getTime() > SUPPORT_AI_AUTO_STALE_SECONDS * 1000
      ) {
        await this.deps.outbound.resolve(
          scope,
          row.id,
          {
            state: 'SUPERSEDED',
            fromStamped: false,
            failureCode: 'support_ai.notice_stale',
            attempted: false,
            now,
          },
          tx,
        );
        return null;
      }
      // A4: the notice's text is the template's, rendered now and held in memory only (the lane
      // stores no body; Telegram's echo of it is a message row, purged with the transcript). An
      // override that cannot render (an operator's bad edit) fails the row, unsent, once — it
      // never stalls the lane by throwing on every pass.
      let text = row.body ?? '';
      if (row.templateKey !== null) {
        try {
          text = await this.deps.templates.render(
            scope,
            row.templateKey as Parameters<TemplateResolver['render']>[1],
            {},
            undefined,
            tx,
          );
        } catch {
          text = '';
        }
        if (text.trim() === '') {
          await this.deps.outbound.resolve(
            scope,
            row.id,
            {
              state: 'FAILED',
              fromStamped: false,
              failureCode: 'business.notice_template',
              attempted: false,
              now,
            },
            tx,
          );
          return null;
        }
      }
      const stamped = await this.deps.outbound.markSendStarted(
        scope,
        row.id,
        row.nextAttemptAt,
        this.deps.clock.now(),
        tx,
      );
      return stamped ? { conversation, text } : null;
    });
    if (decision === null) {
      const current = await this.deps.outbound.findById(scope, row.id);
      return current?.state === 'SUPERSEDED'
        ? 'superseded'
        : current?.state === 'FAILED'
          ? 'failed'
          : 'lost';
    }

    const actor = systemJobActor(`business-outbound:${row.id}`, row.id as CorrelationId);
    const sent = await this.deps.transport.sendText(scope, actor, {
      connectionRowId: decision.conversation.connectionRowId,
      chatId: decision.conversation.chatId,
      text: decision.text,
      ...(row.buttons === null ? {} : { buttons: row.buttons }),
    });

    return this.deps.uow.run(scope, async (tx): Promise<Outcome> => {
      const now = this.deps.clock.now();
      // The conversation lock first: `recordMessage` classifies under the same lock, so an echo
      // is classified either after this delivery's message id commits, or before it — and is
      // then relabelled below (TB2 review F2).
      await this.deps.conversations.lockById(scope, row.conversationId, tx);
      switch (sent.outcome) {
        case 'DELIVERED': {
          const resolved = await this.deps.outbound.resolve(
            scope,
            row.id,
            {
              state: 'DELIVERED',
              fromStamped: true,
              telegramMessageId: sent.messageId,
              attempted: true,
              now,
            },
            tx,
          );
          if (!resolved) return this.lost(row, 'DELIVERED');
          if (sent.messageId !== null) {
            await this.deps.messages.relabelOwnEcho(
              scope,
              { conversationId: row.conversationId, telegramMessageId: sent.messageId },
              tx,
            );
          }
          /*
           * The reply is stamped on TELEGRAM's clock — the `date` Telegram returned for this
           * message, the same date its OWN_ECHO row carries — because the customer's messages
           * are stamped on that clock and the inbox compares the two (PR #205 review, S1). The
           * server's `now` would mix clocks: a VPS running ahead would mark a customer who
           * wrote after the reply as answered. Only an answer with no date falls back to `now`,
           * and the comparison's whole-second grain bounds that case to the skew.
           */
          const repliedAt = sent.sentAt ?? now;
          await this.deps.conversations.touch(
            scope,
            row.conversationId,
            row.origin === 'AUTO'
              ? { lastMessageAt: repliedAt, lastAiAt: repliedAt, now }
              : row.origin === 'HANDOFF_NOTICE'
                ? // A4: the notice is neither the AI's answer nor a person's.
                  { lastMessageAt: repliedAt, now }
                : { lastMessageAt: repliedAt, lastHumanAt: repliedAt, now },
            tx,
          );
          return 'delivered';
        }
        case 'RATE_LIMITED': {
          const wait = deliveryRetryDelayMs(row.attempts, sent.retryAfterMs ?? undefined);
          const requeued = await this.deps.outbound.requeue(
            scope,
            row.id,
            new Date(now.getTime() + wait),
            now,
            tx,
          );
          return requeued ? 'rateLimited' : this.lost(row, 'RATE_LIMITED');
        }
        case 'UNKNOWN': {
          const resolved = await this.deps.outbound.resolve(
            scope,
            row.id,
            {
              state: 'UNCONFIRMED',
              fromStamped: true,
              failureCode: sent.errorCode,
              attempted: true,
              now,
            },
            tx,
          );
          if (!resolved) return this.lost(row, 'UNKNOWN');
          if (row.origin === 'AUTO' && !row.idempotencyKey.startsWith(FOLLOWUP_KEY_PREFIX)) {
            await this.deps.control.handOff(
              scope,
              row.conversationId,
              'SEND_OUTCOME_UNKNOWN',
              now,
              tx,
            );
          }
          return 'unconfirmed';
        }
        case 'REFUSED': {
          const resolved = await this.deps.outbound.resolve(
            scope,
            row.id,
            {
              state: 'FAILED',
              fromStamped: true,
              failureCode: sent.errorCode ?? `business.${sent.reason.toLowerCase()}`,
              attempted: true,
              now,
            },
            tx,
          );
          if (!resolved) return this.lost(row, 'REFUSED');
          if (row.origin === 'AUTO' && !row.idempotencyKey.startsWith(FOLLOWUP_KEY_PREFIX)) {
            await this.deps.control.handOff(
              scope,
              row.conversationId,
              'TRANSPORT_REFUSED',
              now,
              tx,
            );
          }
          return 'failed';
        }
      }
    });
  }

  /**
   * The row had already left PENDING when the answer came back — the stranded-stamp reaper
   * resolved it meanwhile. Its outcome stands; this one is logged, never counted as delivered
   * (TB2 review N8).
   */
  private lost(row: BusinessOutboundRecord, outcome: string): Outcome {
    this.deps.logger.warn(
      { outboundId: row.id, conversationId: row.conversationId, outcome },
      'business outbound: an outcome arrived for a row no longer pending',
    );
    return 'lost';
  }

  /** The 30-day text retention (ADR-0033 §8), at most every ten minutes. */
  private async purgeIfDue(scope: ScopeContext, now: Date): Promise<number> {
    const key = isSystemContext(scope) ? 'SYSTEM' : scope.tenantId;
    if (now.getTime() - (this.lastRetentionAt.get(key) ?? 0) < BUSINESS_RETENTION_INTERVAL_MS) {
      return 0;
    }
    const cutoff = new Date(now.getTime() - BUSINESS_MESSAGE_TEXT_RETENTION_DAYS * 86_400_000);
    const purged = await this.deps.uow.run(scope, async (tx) => {
      const texts = await this.deps.messages.purgeText(scope, cutoff, now, RETENTION_BATCH, tx);
      const bodies = await this.deps.outbound.purgeBodies(scope, cutoff, now, RETENTION_BATCH, tx);
      const notes = await this.deps.escalations.purgeText(scope, cutoff, now, RETENTION_BATCH, tx);
      return texts + bodies + notes;
    });
    this.lastRetentionAt.set(key, now.getTime());
    return purged;
  }
}
