import { assistantDispatchClaimToken } from '../application/support-ai-attempt-capacity.js';
import { alias } from 'drizzle-orm/pg-core';
import {
  paymentDispatchProofCutoff,
  type PaymentDispatchProof,
} from '../domain/payment-dispatch-proof.js';
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  notExists,
  or,
  sql,
} from 'drizzle-orm';
import { currentPaymentChoice, type PaymentChoice } from '../domain/payment-choice.js';
import {
  SUPPORT_AI_DRAFT_RETENTION_DAYS,
  SUPPORT_AI_FREE_GREETING_MAX_CHARS,
  SUPPORT_AI_LIMITS,
  SUPPORT_AI_SESSION_INACTIVITY_SECONDS,
  type BusinessHandoffReason,
  type ScopeContext,
  type SupportAiActionKind,
  type SupportAiAutoOutcome,
  type SupportAiBudgetHandoffReason,
  type SupportAiDecision,
  type SupportAiFailureClass,
  type SupportAiImageOutcome,
  type SupportAiImageSkipReason,
  type SupportAiJobKind,
  type SupportAiJobState,
  type SupportAiProvider,
  type SupportKnowledgeVersionRef,
  type SupportKnowledgeRevisionRef,
} from '@nexa/contracts';
import type { Database, Executor } from '../../../../infrastructure/persistence/database.js';
import {
  businessConversationEscalations,
  businessMessages,
  businessOutboundMessages,
  supportAiImageOutcomes,
  supportAiJobs,
  supportLearningJobs,
} from '../../../../infrastructure/persistence/schema.js';
import { clarifyingStreakOf, otherStreakOf } from '../domain/auto-reply-guards.js';
import type { PriorDecisionFact } from '../domain/knowledge-query.js';
import type { OutboundImageSourceVersions } from '../domain/image-notes.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';

type Row = typeof supportAiJobs.$inferSelect;

export interface SupportAiJobRecord {
  readonly incidentSnapshot?: unknown;
  /** Local generation closure. Never serialized or taken from a request. */
  readonly recheckEvidence?: (tx: TransactionScope) => Promise<boolean>;
  /** Records which incident this reply spoke about, in the reply's own transaction. */
  readonly notePosted?: (tx: TransactionScope, messageId: string, now: Date) => Promise<void>;
  readonly id: string;
  readonly kind: SupportAiJobKind;
  readonly conversationId: string;
  readonly requestedByAdminId: string | null;
  readonly idempotencyKey: string;
  readonly requestHash: string | null;
  readonly state: SupportAiJobState;
  readonly attempts: number;
  readonly claimedUntil?: Date | null;
  readonly dispatchClaimToken?: string | null;
  readonly readyAt: Date | null;
  readonly failureCode: string | null;
  /** Why the AI produced nothing usable (`SUPPORT_AI_FAILURE_CLASSES`); null otherwise. */
  readonly failureClass: SupportAiFailureClass | null;
  readonly decision: SupportAiDecision['decision'] | null;
  readonly topic: SupportAiDecision['topic'] | null;
  readonly confidence: SupportAiDecision['confidence'] | null;
  readonly ticketAction: SupportAiDecision['ticketAction'] | null;
  readonly summary: string | null;
  readonly intent: string | null;
  readonly suggestedReply: string | null;
  readonly factLabels: readonly string[];
  /** D3: the knowledge entries the draft cited, by title; empty for none. */
  readonly knowledgeLabels: readonly string[];
  readonly reviewDueKnowledge?: true;
  readonly provider: SupportAiProvider | null;
  readonly model: string | null;
  readonly sentOutboundId: string | null;
  readonly imagesSeen: number;
  readonly imagesUnseen: number;
  /** D2: knowledge entries the request carried, and the candidates; null when none was asked. */
  readonly knowledgeSent: number | null;
  readonly knowledgeAvailable: number | null;
  readonly unseenImageHandoff: SupportAiImageSkipReason | null;
  /** TB7 (AUTO_DECISION only). */
  readonly triggerTelegramMessageId: number | null;
  readonly triggerContentVersion: number | null;
  readonly knowledgeVersions?: unknown;
  readonly controlEpoch: number | null;
  readonly dueAt: Date | null;
  readonly outcome: SupportAiAutoOutcome | null;
  readonly handoffReason: BusinessHandoffReason | null;
  readonly createdAt: Date;
}

/** TB6: one image's outcome in one draft's request. No byte, file id or URL. */
export interface SupportAiImageOutcomeRow {
  readonly messageId: string;
  readonly outcome: SupportAiImageOutcome;
  readonly reason: SupportAiImageSkipReason | null;
  readonly mediaType: string | null;
  readonly byteSize: number | null;
}

function toRecord(row: Row): SupportAiJobRecord {
  return {
    id: row.id,
    kind: row.kind as SupportAiJobKind,
    conversationId: row.conversationId,
    requestedByAdminId: row.requestedByAdminId,
    idempotencyKey: row.idempotencyKey,
    requestHash: row.requestHash,
    state: row.state as SupportAiJobState,
    attempts: row.attempts,
    claimedUntil: row.claimedUntil,
    dispatchClaimToken: row.dispatchClaimToken,
    readyAt: row.readyAt,
    failureCode: row.failureCode,
    failureClass: row.failureClass as SupportAiFailureClass | null,
    decision: row.decision as SupportAiJobRecord['decision'],
    topic: row.topic as SupportAiJobRecord['topic'],
    confidence: row.confidence as SupportAiJobRecord['confidence'],
    ticketAction: row.ticketAction as SupportAiJobRecord['ticketAction'],
    summary: row.summary,
    intent: row.intent,
    suggestedReply: row.suggestedReply,
    factLabels: row.factLabels ?? [],
    knowledgeLabels: row.knowledgeLabels ?? [],
    ...(row.reviewDueKnowledge === true ? { reviewDueKnowledge: true as const } : {}),
    provider: row.provider as SupportAiProvider | null,
    model: row.model,
    sentOutboundId: row.sentOutboundId,
    imagesSeen: row.imagesSeen,
    imagesUnseen: row.imagesUnseen,
    knowledgeSent: row.knowledgeSent,
    knowledgeAvailable: row.knowledgeAvailable,
    unseenImageHandoff: row.unseenImageHandoff as SupportAiImageSkipReason | null,
    triggerTelegramMessageId: row.triggerTelegramMessageId,
    triggerContentVersion: row.triggerContentVersion,
    incidentSnapshot: row.incidentSnapshot,
    knowledgeVersions: row.knowledgeVersions,
    controlEpoch: row.controlEpoch,
    dueAt: row.dueAt,
    outcome: row.outcome as SupportAiAutoOutcome | null,
    handoffReason: row.handoffReason as BusinessHandoffReason | null,
    createdAt: row.createdAt,
  };
}

/** L1: the mark of a draft a newer request replaced — a DISCARDED job no person discarded. */
export const SUPPORT_AI_DRAFT_SUPERSEDED_CODE = 'job.superseded';

function exec(db: Database, tx?: unknown): Executor {
  return (tx as TransactionScope | undefined)?.tx ?? db;
}

/**
 * TB5 — support-AI jobs and their drafts. Every transition is a conditional UPDATE naming the
 * state it leaves: a job the operator discarded while the `assistant` role was producing it is
 * never resurrected by the result arriving late.
 */
@ScopeBound()
export class DrizzleSupportAiJobRepository {
  constructor(private readonly db: Database) {}

  async insert(
    scope: ScopeContext,
    row: {
      readonly id: string;
      readonly kind: SupportAiJobKind;
      readonly conversationId: string;
      readonly requestedByAdminId: string | null;
      readonly idempotencyKey: string;
      readonly requestHash: string;
      readonly now: Date;
    },
    tx: unknown,
  ): Promise<SupportAiJobRecord> {
    const tenantId = requireTenantId(scope);
    const [inserted] = await exec(this.db, tx)
      .insert(supportAiJobs)
      .values({
        id: row.id,
        tenantId,
        kind: row.kind,
        conversationId: row.conversationId,
        requestedByAdminId: row.requestedByAdminId,
        idempotencyKey: row.idempotencyKey,
        requestHash: row.requestHash,
        createdAt: row.now,
        updatedAt: row.now,
      })
      .returning();
    if (inserted === undefined) throw new Error('support_ai_jobs: insert returned nothing.');
    return toRecord(inserted);
  }

  /**
   * Phase 4 PR-5: the draft ASSIST_ONLY prepares by itself for an inbound message - an
   * ASSIST_DRAFT with no requesting admin (no `due_at`: the shape CHECK reserves that for
   * AUTO_DECISION). Idempotent on the key; false when it already existed.
   */
  async insertAutoDraft(
    scope: ScopeContext,
    row: {
      readonly id: string;
      readonly conversationId: string;
      readonly idempotencyKey: string;
      readonly requestHash: string;
      readonly now: Date;
    },
    tx: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const inserted = await exec(this.db, tx)
      .insert(supportAiJobs)
      .values({
        id: row.id,
        tenantId,
        kind: 'ASSIST_DRAFT',
        conversationId: row.conversationId,
        requestedByAdminId: null,
        idempotencyKey: row.idempotencyKey,
        requestHash: row.requestHash,
        createdAt: row.now,
        updatedAt: row.now,
      })
      .onConflictDoNothing()
      .returning({ id: supportAiJobs.id });
    return inserted.length > 0;
  }

  /** Called with the conversation locked, before staff approval and the transport stamp. */
  async draftTriggerCurrent(
    scope: ScopeContext,
    conversationId: string,
    snapshot: unknown,
    tx: unknown,
  ) {
    if (
      !snapshot ||
      typeof snapshot !== 'object' ||
      !('sourceId' in snapshot) ||
      !('sourceVersion' in snapshot)
    )
      return false;
    const [last] = await exec(this.db, tx)
      .select({
        id: businessMessages.id,
        version: businessMessages.contentVersion,
        deleted: businessMessages.deletedAt,
      })
      .from(businessMessages)
      .where(
        and(
          eq(businessMessages.tenantId, requireTenantId(scope)),
          eq(businessMessages.conversationId, conversationId),
          eq(businessMessages.origin, 'INBOUND'),
        ),
      )
      .orderBy(desc(businessMessages.sentAt), desc(businessMessages.telegramMessageId))
      .limit(1)
      .for('share');
    return (
      last !== undefined &&
      last.deleted === null &&
      last.id === snapshot.sourceId &&
      last.version === snapshot.sourceVersion
    );
  }

  async sentDraft(scope: ScopeContext, outboundId: string, conversationId: string, tx: unknown) {
    const [row] = await exec(this.db, tx)
      .select({
        incidentSnapshot: supportAiJobs.incidentSnapshot,
        knowledgeVersions: supportAiJobs.knowledgeVersions,
      })
      .from(supportAiJobs)
      .where(
        and(
          eq(supportAiJobs.tenantId, requireTenantId(scope)),
          eq(supportAiJobs.conversationId, conversationId),
          eq(supportAiJobs.kind, 'ASSIST_DRAFT'),
          eq(supportAiJobs.state, 'SENT'),
          eq(supportAiJobs.sentOutboundId, outboundId),
        ),
      )
      .limit(1);
    return row ?? null;
  }

  async findById(
    scope: ScopeContext,
    id: string,
    tx?: unknown,
  ): Promise<SupportAiJobRecord | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await exec(this.db, tx)
      .select()
      .from(supportAiJobs)
      .where(and(eq(supportAiJobs.tenantId, tenantId), eq(supportAiJobs.id, id)))
      .limit(1);
    return row ? toRecord(row) : null;
  }

  /** Lock only the current queued draft's worker claim before egress or result writes. */
  async lockDraftClaim(scope: ScopeContext, job: SupportAiJobRecord, tx: TransactionScope) {
    if (job.claimedUntil == null) return null;
    const [row] = await exec(this.db, tx)
      .select({ expiresAt: supportAiJobs.claimedUntil })
      .from(supportAiJobs)
      .where(
        and(
          eq(supportAiJobs.tenantId, requireTenantId(scope)),
          eq(supportAiJobs.id, job.id),
          eq(supportAiJobs.kind, 'ASSIST_DRAFT'),
          eq(supportAiJobs.state, 'QUEUED'),
          eq(supportAiJobs.attempts, job.attempts),
          eq(supportAiJobs.claimedUntil, job.claimedUntil),
          sql`${supportAiJobs.dispatchClaimToken} IS NOT DISTINCT FROM ${job.dispatchClaimToken ?? null}::uuid`,
        ),
      )
      .for('update');
    return row?.expiresAt ?? null;
  }

  /** Locks the exact claim after the conversation lock. Read the expiry after the lock waits. */
  async lockAutoClaim(
    scope: ScopeContext,
    job: SupportAiJobRecord,
    tx: TransactionScope,
  ): Promise<Date | null> {
    const [row] = await exec(this.db, tx)
      .select({ expiresAt: supportAiJobs.claimedUntil })
      .from(supportAiJobs)
      .where(
        and(
          eq(supportAiJobs.tenantId, requireTenantId(scope)),
          eq(supportAiJobs.id, job.id),
          eq(supportAiJobs.kind, 'AUTO_DECISION'),
          eq(supportAiJobs.state, 'QUEUED'),
          eq(supportAiJobs.attempts, job.attempts),
          job.claimedUntil == null ? undefined : eq(supportAiJobs.claimedUntil, job.claimedUntil),
          sql`${supportAiJobs.dispatchClaimToken} IS NOT DISTINCT FROM ${job.dispatchClaimToken ?? null}::uuid`,
        ),
      )
      .for('update');
    return row?.expiresAt ?? null;
  }

  async findByIdempotencyKey(
    scope: ScopeContext,
    key: string,
    tx?: unknown,
  ): Promise<SupportAiJobRecord | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await exec(this.db, tx)
      .select()
      .from(supportAiJobs)
      .where(and(eq(supportAiJobs.tenantId, tenantId), eq(supportAiJobs.idempotencyKey, key)))
      .limit(1);
    return row ? toRecord(row) : null;
  }

  async recentForConversation(
    scope: ScopeContext,
    conversationId: string,
    limit: number,
  ): Promise<readonly SupportAiJobRecord[]> {
    const tenantId = requireTenantId(scope);
    const rows = await this.db
      .select()
      .from(supportAiJobs)
      .where(
        and(
          eq(supportAiJobs.tenantId, tenantId),
          eq(supportAiJobs.conversationId, conversationId),
          eq(supportAiJobs.kind, 'ASSIST_DRAFT'),
        ),
      )
      .orderBy(desc(supportAiJobs.createdAt), desc(supportAiJobs.id))
      .limit(limit);
    return rows.map(toRecord);
  }

  /**
   * A8 — the conversation's latest DECIDED jobs, newest first, as the knowledge query reads
   * them: an Assist draft or an automatic decision that carries a decision — a READY draft, or a
   * SENT job whose lane row is PENDING, DELIVERED or UNCONFIRMED — and was not thrown
   * away (`DISCARDED` — an operator's rejection, a superseded draft, a dropped or handed-off
   * automatic job — and `FAILED` say nothing reliable about what the conversation is about).
   * Tenant- and conversation-scoped; bounded by `limit`; `support_ai_jobs_conversation_idx`.
   */
  async priorDecisions(
    scope: ScopeContext,
    conversationId: string,
    limit: number,
  ): Promise<readonly PriorDecisionFact[]> {
    const tenantId = requireTenantId(scope);
    const rows = await this.db
      .select({
        decision: supportAiJobs.decision,
        topic: supportAiJobs.topic,
        intent: supportAiJobs.intent,
        knowledgeLabels: supportAiJobs.knowledgeLabels,
      })
      .from(supportAiJobs)
      // PR #244 (CX1): a SENT job counts only while its lane row could have reached the
      // customer — the same states `clarifyingStreak` counts. A send Telegram refused (FAILED) or
      // that the conversation moved past (SUPERSEDED) is not something the customer read.
      .leftJoin(
        businessOutboundMessages,
        and(
          eq(businessOutboundMessages.tenantId, supportAiJobs.tenantId),
          eq(businessOutboundMessages.id, supportAiJobs.sentOutboundId),
        ),
      )
      .where(
        and(
          eq(supportAiJobs.tenantId, tenantId),
          eq(supportAiJobs.conversationId, conversationId),
          isNotNull(supportAiJobs.decision),
          or(
            eq(supportAiJobs.state, 'READY'),
            and(
              eq(supportAiJobs.state, 'SENT'),
              inArray(businessOutboundMessages.state, ['PENDING', 'DELIVERED', 'UNCONFIRMED']),
            ),
          ),
        ),
      )
      .orderBy(desc(supportAiJobs.createdAt), desc(supportAiJobs.id))
      .limit(Math.max(0, limit));
    return rows.map((row) => ({
      decision: row.decision as PriorDecisionFact['decision'],
      topic: row.topic as PriorDecisionFact['topic'],
      intent: row.intent,
      knowledgeLabels: row.knowledgeLabels ?? [],
    }));
  }

  /**
   * Newer draft requested: every older QUEUED or READY draft of the conversation is discarded,
   * marked `job.superseded` (L1) so the analytics tell it from an operator's discard.
   */
  async discardOpen(
    scope: ScopeContext,
    conversationId: string,
    now: Date,
    tx: unknown,
    clearText = false,
  ): Promise<number> {
    const tenantId = requireTenantId(scope);
    const rows = await exec(this.db, tx)
      .update(supportAiJobs)
      .set({
        state: 'DISCARDED',
        failureCode: SUPPORT_AI_DRAFT_SUPERSEDED_CODE,
        ...(clearText
          ? {
              summary: null,
              intent: null,
              suggestedReply: null,
              factRefs: [],
              factLabels: [],
              knowledgeLabels: [],
              textPurgedAt: now,
            }
          : {}),
        updatedAt: now,
      })
      .where(
        and(
          eq(supportAiJobs.tenantId, tenantId),
          eq(supportAiJobs.conversationId, conversationId),
          eq(supportAiJobs.kind, 'ASSIST_DRAFT'),
          inArray(supportAiJobs.state, ['QUEUED', 'READY']),
        ),
      )
      .returning({ id: supportAiJobs.id });
    return rows.length;
  }

  /**
   * TB7 — enqueues an automatic job. False when this message (at this content version) already
   * has one, of any state: the key makes it idempotent on the message.
   */
  async insertAuto(
    scope: ScopeContext,
    row: {
      readonly id: string;
      readonly conversationId: string;
      readonly idempotencyKey: string;
      readonly triggerTelegramMessageId: number;
      readonly triggerContentVersion: number;
      readonly controlEpoch: number;
      readonly dueAt: Date;
      readonly now: Date;
    },
    tx: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const inserted = await exec(this.db, tx)
      .insert(supportAiJobs)
      .values({
        id: row.id,
        tenantId,
        kind: 'AUTO_DECISION',
        conversationId: row.conversationId,
        requestedByAdminId: null,
        idempotencyKey: row.idempotencyKey,
        triggerTelegramMessageId: row.triggerTelegramMessageId,
        triggerContentVersion: row.triggerContentVersion,
        controlEpoch: row.controlEpoch,
        dueAt: row.dueAt,
        createdAt: row.now,
        updatedAt: row.now,
      })
      .onConflictDoNothing()
      .returning({ id: supportAiJobs.id });
    return inserted.length > 0;
  }

  /** TB7 — the conversation's pending automatic job, if any (at most one, by index). */
  /** The conversation lock serializes an edit with this row's final send stamp. */
  async unstartedReplyRetryAt(
    scope: ScopeContext,
    input: {
      readonly conversationId: string;
      readonly epoch: number;
      readonly telegramMessageId: number;
      readonly version: number;
      readonly readyOutboundId: string | undefined;
    },
    tx: unknown,
  ): Promise<Date | null | undefined> {
    const job = supportAiJobs;
    const outbound = businessOutboundMessages;
    // The dispatcher has already waited for this exact row to become due; the
    // nextAttemptAt now recorded on it is the dispatch claim lease, not the backoff.
    const retryAt =
      input.readyOutboundId === undefined
        ? outbound.nextAttemptAt
        : sql<Date | null>`CASE WHEN ${outbound.id} = ${input.readyOutboundId}
          THEN NULL ELSE ${outbound.nextAttemptAt} END`.mapWith(outbound.nextAttemptAt);
    const [row] = await exec(this.db, tx)
      .select({ at: retryAt })
      .from(job)
      .innerJoin(
        outbound,
        and(
          eq(outbound.tenantId, job.tenantId),
          eq(outbound.id, job.sentOutboundId),
          eq(outbound.conversationId, job.conversationId),
          eq(outbound.controlEpoch, input.epoch),
        ),
      )
      .where(
        and(
          eq(job.tenantId, requireTenantId(scope)),
          eq(job.conversationId, input.conversationId),
          eq(job.controlEpoch, input.epoch),
          eq(job.kind, 'AUTO_DECISION'),
          eq(job.triggerTelegramMessageId, input.telegramMessageId),
          lt(job.triggerContentVersion, input.version),
          eq(outbound.origin, 'AUTO'),
          eq(outbound.state, 'PENDING'),
          isNull(outbound.sendStartedAt),
        ),
      )
      .orderBy(sql`${retryAt} DESC NULLS LAST`)
      .limit(1);
    return row?.at;
  }

  async queuedAuto(
    scope: ScopeContext,
    conversationId: string,
    tx: unknown,
  ): Promise<SupportAiJobRecord | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await exec(this.db, tx)
      .select()
      .from(supportAiJobs)
      .where(
        and(
          eq(supportAiJobs.tenantId, tenantId),
          eq(supportAiJobs.conversationId, conversationId),
          eq(supportAiJobs.kind, 'AUTO_DECISION'),
          eq(supportAiJobs.state, 'QUEUED'),
        ),
      )
      .limit(1);
    return row ? toRecord(row) : null;
  }

  /**
   * Hotfix (2026-10-06) — the conversation's clarifying streak at `epoch`: walking back over the
   * automatic replies the AI actually produced, the `ASK_CLARIFYING_QUESTION`s before the
   * newest `REPLY` (`clarifyingStreakOf`). A reply is an AUTO lane row joined to the SENT job
   * that enqueued it (`sent_outbound_id`), whose recorded `decision` says what it was.
   *
   * What counts is the lane row's state: PENDING (on its way; counting it is fail closed, and
   * it stops counting the moment it is superseded), DELIVERED, and UNCONFIRMED (Telegram may
   * have shown it, and it is never resent). FAILED — Telegram refused it — and SUPERSEDED never
   * reached the customer and count neither as a question nor as the REPLY that resets. A job
   * DISCARDED or FAILED has no lane row at all, and one job has at most one row (its key), so a
   * redelivered message or a retried send is one row, once. Another epoch is another streak.
   */
  async clarifyingStreak(
    scope: ScopeContext,
    input: { readonly conversationId: string; readonly epoch: number },
    tx?: unknown,
  ): Promise<number> {
    const tenantId = requireTenantId(scope);
    const rows = await exec(this.db, tx)
      .select({ decision: supportAiJobs.decision, topic: supportAiJobs.topic })
      .from(businessOutboundMessages)
      .innerJoin(
        supportAiJobs,
        and(
          eq(supportAiJobs.tenantId, businessOutboundMessages.tenantId),
          // Review of PR #241 (N2): the conversation too, so the join is index-bounded
          // (`support_ai_jobs_conversation_idx`) rather than over the tenant's every job.
          eq(supportAiJobs.conversationId, businessOutboundMessages.conversationId),
          eq(supportAiJobs.sentOutboundId, businessOutboundMessages.id),
          eq(supportAiJobs.kind, 'AUTO_DECISION'),
          eq(supportAiJobs.state, 'SENT'),
        ),
      )
      .where(
        and(
          eq(businessOutboundMessages.tenantId, tenantId),
          eq(businessOutboundMessages.conversationId, input.conversationId),
          eq(businessOutboundMessages.origin, 'AUTO'),
          eq(businessOutboundMessages.controlEpoch, input.epoch),
          inArray(businessOutboundMessages.state, ['PENDING', 'DELIVERED', 'UNCONFIRMED']),
          // Roadmap A2: a GREETING reply neither counts nor resets, so it is not read at all —
          // filtered HERE, not in the walk, so no number of greetings can push the questions
          // before them out of the bounded read (review of PR #241, N1).
          sql`${supportAiJobs.topic} IS DISTINCT FROM 'GREETING'`,
        ),
      )
      .orderBy(desc(businessOutboundMessages.createdAt), desc(businessOutboundMessages.id))
      // Past the highest limit there is nothing more to know.
      .limit(SUPPORT_AI_LIMITS.maxConsecutiveClarifyingQuestions.max + 1);
    return clarifyingStreakOf(rows);
  }

  /**
   * Phase 4 PR-1 — the OTHER streak (`otherStreakOf`): the automatic replies of `epoch` still on
   * their way or delivered, newest first, read as the clarifying streak reads them.
   */
  async otherStreak(
    scope: ScopeContext,
    input: { readonly conversationId: string; readonly epoch: number },
    tx?: unknown,
  ): Promise<number> {
    const tenantId = requireTenantId(scope);
    const rows = await exec(this.db, tx)
      .select({ decision: supportAiJobs.decision, topic: supportAiJobs.topic })
      .from(businessOutboundMessages)
      .innerJoin(
        supportAiJobs,
        and(
          eq(supportAiJobs.tenantId, businessOutboundMessages.tenantId),
          eq(supportAiJobs.conversationId, businessOutboundMessages.conversationId),
          eq(supportAiJobs.sentOutboundId, businessOutboundMessages.id),
          eq(supportAiJobs.kind, 'AUTO_DECISION'),
          eq(supportAiJobs.state, 'SENT'),
        ),
      )
      .where(
        and(
          eq(businessOutboundMessages.tenantId, tenantId),
          eq(businessOutboundMessages.conversationId, input.conversationId),
          eq(businessOutboundMessages.origin, 'AUTO'),
          eq(businessOutboundMessages.controlEpoch, input.epoch),
          inArray(businessOutboundMessages.state, ['PENDING', 'DELIVERED', 'UNCONFIRMED']),
        ),
      )
      .orderBy(desc(businessOutboundMessages.createdAt), desc(businessOutboundMessages.id))
      .limit(4);
    return otherStreakOf(rows);
  }

  /**
   * Phase 4 PR-1 (cross-cutting item 7) — the polite refusals (`POLICY_REFUSAL`) the AI sent at
   * `epoch`: the abuse signal's count. The epoch is the session here: a person's action or a
   * return to the AI starts it again.
   */
  async refusalCount(
    scope: ScopeContext,
    input: { readonly conversationId: string; readonly epoch: number },
    tx?: unknown,
  ): Promise<number> {
    const tenantId = requireTenantId(scope);
    const [row] = await exec(this.db, tx)
      .select({ n: sql<number>`count(*)::int` })
      .from(supportAiJobs)
      .where(
        and(
          eq(supportAiJobs.tenantId, tenantId),
          eq(supportAiJobs.conversationId, input.conversationId),
          eq(supportAiJobs.kind, 'AUTO_DECISION'),
          eq(supportAiJobs.controlEpoch, input.epoch),
          eq(supportAiJobs.state, 'SENT'),
          eq(supportAiJobs.topic, 'POLICY_REFUSAL'),
        ),
      );
    return Number(row?.n ?? 0);
  }

  /**
   * Phase 4 PR-3 — the automatic job whose message is lane row `outboundId`: what a 👎 under it
   * hands off with (its topic and intent: the knowledge-gap entry), and whether it was
   * check-before-handoff's delivered link.
   */
  async autoJobOfOutbound(
    scope: ScopeContext,
    outboundId: string,
    tx?: unknown,
    jobId?: string,
  ): Promise<{
    readonly id: string;
    readonly outcome: string | null;
    readonly toolAction: string | null;
    readonly topic: string | null;
    readonly intent: string | null;
    readonly summary: string | null;
    readonly incidentSnapshot?: unknown;
    readonly provider?: string | null;
    readonly knowledgeVersions?: unknown;
    readonly imageSourceVersions?: unknown;
    readonly imageSourceVersionsSqlNull?: boolean;
    readonly paymentDispatchProof: unknown;
    readonly paymentChoice: unknown;
    readonly updatedAt: Date;
    readonly paymentDispatchSqlNull: boolean;
  } | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await exec(this.db, tx)
      .select({
        id: supportAiJobs.id,
        outcome: supportAiJobs.outcome,
        toolAction: supportAiJobs.toolAction,
        topic: supportAiJobs.topic,
        intent: supportAiJobs.intent,
        summary: supportAiJobs.summary,
        provider: supportAiJobs.provider,
        incidentSnapshot: supportAiJobs.incidentSnapshot,
        knowledgeVersions: supportAiJobs.knowledgeVersions,
        imageSourceVersions: supportAiJobs.imageSourceVersions,
        imageSourceVersionsSqlNull: sql<boolean>`${supportAiJobs.imageSourceVersions} IS NULL`,
        paymentChoice: supportAiJobs.paymentChoice,
        paymentDispatchProof: supportAiJobs.paymentDispatchProof,
        updatedAt: supportAiJobs.updatedAt,
        paymentDispatchSqlNull: sql<boolean>`${supportAiJobs.paymentDispatchProof} IS NULL`,
      })
      .from(supportAiJobs)
      .where(
        and(
          eq(supportAiJobs.tenantId, tenantId),
          eq(supportAiJobs.kind, 'AUTO_DECISION'),
          eq(supportAiJobs.sentOutboundId, outboundId),
          jobId === undefined ? undefined : eq(supportAiJobs.id, jobId),
        ),
      )
      .limit(1);
    return row ?? null;
  }

  async handoffPaymentDispatchProof(
    scope: ScopeContext,
    conversationId: string,
    handoffEpoch: number,
    tx: unknown,
  ) {
    const escalation = businessConversationEscalations;
    const job = supportAiJobs;
    const [row] = await exec(this.db, tx)
      .select({
        paymentDispatchProof: job.paymentDispatchProof,
        paymentDispatchSqlNull: sql<boolean>`${job.paymentDispatchProof} IS NULL`,
        telegramId: job.triggerTelegramMessageId,
        version: job.triggerContentVersion,
        outcome: job.outcome,
        toolAction: job.toolAction,
        updatedAt: job.updatedAt,
      })
      .from(escalation)
      .innerJoin(
        job,
        and(
          eq(job.tenantId, escalation.tenantId),
          eq(job.conversationId, escalation.conversationId),
          eq(job.id, escalation.jobId),
          eq(job.kind, 'AUTO_DECISION'),
          eq(job.controlEpoch, handoffEpoch - 1),
        ),
      )
      .where(
        and(
          eq(escalation.tenantId, requireTenantId(scope)),
          eq(escalation.conversationId, conversationId),
          eq(escalation.controlEpoch, handoffEpoch),
        ),
      )
      .limit(1);
    return row ?? null;
  }

  /**
   * Phase 4 PR-3 (cross-cutting item 7) — the tool calls of `epoch`: automatic jobs that used or
   * asked for a tool (`tool_action`), sent or handed off alike. The limit's count.
   */
  async toolCallCount(
    scope: ScopeContext,
    input: { readonly conversationId: string; readonly epoch: number },
    tx?: unknown,
  ): Promise<number> {
    const tenantId = requireTenantId(scope);
    const [row] = await exec(this.db, tx)
      .select({ n: sql<number>`count(*)::int` })
      .from(supportAiJobs)
      .where(
        and(
          eq(supportAiJobs.tenantId, tenantId),
          eq(supportAiJobs.conversationId, input.conversationId),
          eq(supportAiJobs.kind, 'AUTO_DECISION'),
          eq(supportAiJobs.controlEpoch, input.epoch),
          isNotNull(supportAiJobs.toolAction),
        ),
      );
    return Number(row?.n ?? 0);
  }

  /**
   * Phase 4 PR-3 — a check-before-handoff still waiting on the customer: the NEWEST finished
   * automatic job of `epoch` (dropped ones are not an answer) is `sent_payment_delivered` or
   * `sent_payment_ask`, finished at or after `since` (the session). Its message's 👍 / 👎, when
   * the customer tapped one. Null otherwise — any later answer ends the wait.
   */
  async pendingPaymentCheck(
    scope: ScopeContext,
    input: {
      readonly conversationId: string;
      readonly epoch: number;
      readonly since: Date;
      readonly triggerTelegramId: number | null;
    },
    tx?: unknown,
  ): Promise<{
    readonly outcome: 'sent_payment_delivered' | 'sent_payment_ask';
    readonly feedback: 'UP' | 'DOWN' | null;
    readonly acceptedBeforeTrigger: boolean;
  } | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await exec(this.db, tx)
      .select({
        outcome: supportAiJobs.outcome,
        updatedAt: supportAiJobs.updatedAt,
        feedback: businessOutboundMessages.feedback,
        acceptedBeforeTrigger: sql<boolean>`COALESCE(
          ${businessOutboundMessages.state} = 'DELIVERED'
          AND ${businessOutboundMessages.telegramMessageId} < ${input.triggerTelegramId}
          AND ${businessOutboundMessages.resolvedAt} < (
            SELECT ${businessMessages.createdAt} FROM ${businessMessages}
            WHERE ${businessMessages.tenantId} = ${tenantId}
              AND ${businessMessages.conversationId} = ${input.conversationId}
              AND ${businessMessages.telegramMessageId} = ${input.triggerTelegramId}
              AND ${businessMessages.origin} = 'INBOUND'
          ), false
        )`,
      })
      .from(supportAiJobs)
      .leftJoin(
        businessOutboundMessages,
        and(
          eq(businessOutboundMessages.tenantId, supportAiJobs.tenantId),
          eq(businessOutboundMessages.id, supportAiJobs.sentOutboundId),
        ),
      )
      .where(
        and(
          eq(supportAiJobs.tenantId, tenantId),
          eq(supportAiJobs.conversationId, input.conversationId),
          eq(supportAiJobs.kind, 'AUTO_DECISION'),
          eq(supportAiJobs.controlEpoch, input.epoch),
          // An answer: sent, handed off, or a matter closed silently (A6) — never a drop.
          or(
            inArray(supportAiJobs.state, ['SENT', 'FAILED']),
            eq(supportAiJobs.outcome, 'no_action'),
          ),
        ),
      )
      .orderBy(desc(supportAiJobs.updatedAt), desc(supportAiJobs.id))
      .limit(1);
    if (row === undefined || row.updatedAt < input.since) return null;
    if (row.outcome !== 'sent_payment_delivered' && row.outcome !== 'sent_payment_ask') return null;
    return {
      outcome: row.outcome,
      acceptedBeforeTrigger: row.acceptedBeforeTrigger,
      feedback: row.feedback === 'UP' || row.feedback === 'DOWN' ? row.feedback : null,
    };
  }

  /** The last automatic decision in this epoch must have actually delivered this offer. */
  async pendingPaymentChoice(
    scope: ScopeContext,
    input: {
      readonly conversationId: string;
      readonly customerId: string;
      readonly epoch: number;
      readonly now: Date;
      readonly triggerTelegramId: number;
    },
    tx?: unknown,
  ): Promise<PaymentChoice | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await exec(this.db, tx)
      .select({
        choice: supportAiJobs.paymentChoice,
        delivery: businessOutboundMessages.state,
        resolvedAt: businessOutboundMessages.resolvedAt,
        deliveredTelegramId: businessOutboundMessages.telegramMessageId,
        offeredAfter: supportAiJobs.triggerTelegramMessageId,
      })
      .from(supportAiJobs)
      .leftJoin(
        businessOutboundMessages,
        and(
          eq(businessOutboundMessages.tenantId, tenantId),
          eq(businessOutboundMessages.id, supportAiJobs.sentOutboundId),
        ),
      )
      .where(
        and(
          eq(supportAiJobs.tenantId, tenantId),
          eq(supportAiJobs.conversationId, input.conversationId),
          eq(supportAiJobs.kind, 'AUTO_DECISION'),
          eq(supportAiJobs.controlEpoch, input.epoch),
          or(
            inArray(supportAiJobs.state, ['SENT', 'FAILED']),
            eq(supportAiJobs.outcome, 'no_action'),
          ),
        ),
      )
      .orderBy(desc(supportAiJobs.updatedAt), desc(supportAiJobs.id))
      .limit(1);
    if (
      row?.delivery !== 'DELIVERED' ||
      row.resolvedAt === null ||
      row.deliveredTelegramId === null ||
      row.deliveredTelegramId >= input.triggerTelegramId
    )
      return null;
    const choice = currentPaymentChoice(row.choice, input.customerId, row.resolvedAt, input.now);
    if (choice === null) return null;
    const [trigger] = await exec(this.db, tx)
      .select({ receivedAt: businessMessages.createdAt })
      .from(businessMessages)
      .where(
        and(
          eq(businessMessages.tenantId, tenantId),
          eq(businessMessages.conversationId, input.conversationId),
          eq(businessMessages.telegramMessageId, input.triggerTelegramId),
          eq(businessMessages.origin, 'INBOUND'),
        ),
      )
      .limit(1);
    if (trigger === undefined || row.resolvedAt >= trigger.receivedAt) return null;
    const [prior] = await exec(this.db, tx)
      .select({ telegramId: businessMessages.telegramMessageId })
      .from(businessMessages)
      .where(
        and(
          eq(businessMessages.tenantId, tenantId),
          eq(businessMessages.conversationId, input.conversationId),
          eq(businessMessages.origin, 'INBOUND'),
          lt(businessMessages.telegramMessageId, input.triggerTelegramId),
        ),
      )
      .orderBy(desc(businessMessages.telegramMessageId))
      .limit(1);
    return prior?.telegramId === row.offeredAfter ? choice : null;
  }

  /**
   * Phase 4 PR-1 item 9 — the newest finished automatic jobs (handed off or sent; drops are not
   * the AI's answer), for the handoff-rate alert. Reasons and topics only, never text.
   */
  async recentAutoResults(
    scope: ScopeContext,
    limit: number,
  ): Promise<
    readonly {
      readonly outcome: string | null;
      readonly handoffReason: string | null;
      readonly topic: string | null;
    }[]
  > {
    const tenantId = requireTenantId(scope);
    return this.db
      .select({
        outcome: supportAiJobs.outcome,
        handoffReason: supportAiJobs.handoffReason,
        topic: supportAiJobs.topic,
      })
      .from(supportAiJobs)
      .where(
        and(
          eq(supportAiJobs.tenantId, tenantId),
          eq(supportAiJobs.kind, 'AUTO_DECISION'),
          inArray(supportAiJobs.state, ['SENT', 'FAILED']),
        ),
      )
      .orderBy(desc(supportAiJobs.updatedAt), desc(supportAiJobs.id))
      .limit(limit);
  }

  /**
   * Phase 4 PR-1 item 8 — a job whose production THREW: its lease is moved to `retryAt`, so it
   * is claimed again then (the attempt it spent is kept, so the next throw gives up). Only a
   * QUEUED job, conditional like every transition.
   */
  async releaseLease(
    scope: ScopeContext,
    job: Pick<SupportAiJobRecord, 'id' | 'attempts' | 'claimedUntil' | 'dispatchClaimToken'>,
    retryAt: Date | null,
    now: Date,
    tx: unknown,
    unusedAttempt = false,
  ): Promise<boolean> {
    if (job.claimedUntil == null) return false;
    const tenantId = requireTenantId(scope);
    const rows = await exec(this.db, tx)
      .update(supportAiJobs)
      .set({
        claimedUntil: retryAt,
        dispatchClaimToken: null,
        updatedAt: now,
        ...(unusedAttempt ? { attempts: sql`${supportAiJobs.attempts} - 1` } : {}),
      })
      .where(
        and(
          eq(supportAiJobs.tenantId, tenantId),
          eq(supportAiJobs.id, job.id),
          eq(supportAiJobs.state, 'QUEUED'),
          eq(supportAiJobs.claimedUntil, job.claimedUntil),
          sql`${supportAiJobs.dispatchClaimToken} IS NOT DISTINCT FROM ${job.dispatchClaimToken ?? null}::uuid`,
          unusedAttempt
            ? sql`${supportAiJobs.attempts} > 0 AND ${supportAiJobs.claimedUntil} > clock_timestamp()`
            : undefined,
          eq(supportAiJobs.attempts, job.attempts),
        ),
      )
      .returning({ id: supportAiJobs.id });
    return rows.length > 0;
  }

  /**
   * Roadmap A3 — when the AI's part in this epoch began: the time (Telegram's) of the earliest
   * message that triggered an automatic job at `epoch`, whatever became of the job (a coalesced
   * one included, so the first message of a burst counts). Every customer message under
   * `AUTO_REPLY_SAFE` in an `AI_ACTIVE` conversation enqueues one, so this is the epoch's first
   * customer message the AI was asked about. Null when there is none. The progress guards read
   * nothing older: a person's takeover or a return to the AI starts their count again.
   */
  async epochStartedAt(
    scope: ScopeContext,
    input: { readonly conversationId: string; readonly epoch: number },
    tx?: unknown,
  ): Promise<Date | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await exec(this.db, tx)
      .select({ at: sql<Date | null>`min(${businessMessages.sentAt})` })
      .from(supportAiJobs)
      .innerJoin(
        businessMessages,
        and(
          eq(businessMessages.tenantId, supportAiJobs.tenantId),
          eq(businessMessages.conversationId, supportAiJobs.conversationId),
          eq(businessMessages.telegramMessageId, supportAiJobs.triggerTelegramMessageId),
        ),
      )
      .where(
        and(
          eq(supportAiJobs.tenantId, tenantId),
          eq(supportAiJobs.conversationId, input.conversationId),
          eq(supportAiJobs.kind, 'AUTO_DECISION'),
          eq(supportAiJobs.controlEpoch, input.epoch),
        ),
      );
    const at = row?.at ?? null;
    return at === null ? null : new Date(at);
  }

  /**
   * Roadmap A5 — the latest decision the AI recorded IN THE EPOCH THAT JUST ENDED (an automatic
   * job at `epoch`), and only inside the text retention (review of PR #246, M1): an older issue's
   * summary is not this handoff's context, and a copy must not outlive its source. Returns the
   * decision's time with its text, so the escalation can purge the copy by the source's age.
   * AI text only, never the customer's words; null fields when there is none.
   */
  async latestDecisionContext(
    scope: ScopeContext,
    input: { readonly conversationId: string; readonly epoch: number; readonly now: Date },
    tx?: unknown,
  ): Promise<{
    readonly summary: string | null;
    readonly topic: string | null;
    readonly intent: string | null;
    readonly at: Date | null;
  }> {
    const tenantId = requireTenantId(scope);
    const retained = new Date(input.now.getTime() - SUPPORT_AI_DRAFT_RETENTION_DAYS * 86_400_000);
    const [row] = await exec(this.db, tx)
      .select({
        summary: supportAiJobs.summary,
        topic: supportAiJobs.topic,
        intent: supportAiJobs.intent,
        at: supportAiJobs.createdAt,
      })
      .from(supportAiJobs)
      .where(
        and(
          eq(supportAiJobs.tenantId, tenantId),
          eq(supportAiJobs.conversationId, input.conversationId),
          eq(supportAiJobs.kind, 'AUTO_DECISION'),
          eq(supportAiJobs.controlEpoch, input.epoch),
          isNotNull(supportAiJobs.decision),
          gte(supportAiJobs.createdAt, retained),
        ),
      )
      .orderBy(desc(supportAiJobs.createdAt), desc(supportAiJobs.id))
      .limit(1);
    return {
      summary: row?.summary?.trim() ? row.summary : null,
      topic: row?.topic ?? null,
      intent: row?.intent?.trim() ? row.intent : null,
      at: row?.at ?? null,
    };
  }

  /**
   * Roadmap A1 — the automatic replies this SESSION has had, for the session reply budget.
   *
   * A session is derived, never stored: the AUTO lane rows at the job's control epoch (every
   * human signal, takeover and resume moves it), after the latest gap of
   * `SUPPORT_AI_SESSION_INACTIVITY_SECONDS` in the conversation's activity. Activity is every
   * recorded message either way (`business_messages`, Telegram's time), every lane row of any
   * origin, and `now` itself — so a customer who comes back after six hours, or a job produced
   * six hours after anything happened, starts a fresh budget.
   *
   * What counts is what `countAuto` counts (every AUTO row but SUPERSEDED: FAILED and
   * UNCONFIRMED are attempts the loop guard owes nothing for), except a reply whose job's topic
   * is `GREETING` and whose text is at most `SUPPORT_AI_FREE_GREETING_MAX_CHARS` (the topic is
   * the model's label: a long "greeting" is an answer, review of PR #241 N3). A row with no job,
   * a job with no topic, or a purged body counts: unknown is fail closed.
   *
   * I/O (review N2): both joins and both activity reads are index-bounded by tenant and
   * conversation, and the activity reads by time too — but from six hours before the epoch's
   * FIRST automatic reply, so a long-lived epoch reads its whole lifetime (accepted: a person's
   * action ends an epoch).
   */
  async sessionReplyCount(
    scope: ScopeContext,
    input: {
      readonly conversationId: string;
      readonly epoch: number;
      readonly now: Date;
      /**
       * Review of PR #246 (CX5): only replies Telegram confirmed it DELIVERED — the "steps
       * tried" a handoff reports. The budget itself counts every attempt (fail closed).
       */
      readonly deliveredOnly?: boolean;
    },
    tx?: unknown,
  ): Promise<number> {
    const tenantId = requireTenantId(scope);
    const gap = sql.raw(`interval '${SUPPORT_AI_SESSION_INACTIVITY_SECONDS} seconds'`);
    const delivered =
      input.deliveredOnly === true
        ? sql`AND ${businessOutboundMessages.state} = 'DELIVERED'`
        : sql``;
    const o = businessOutboundMessages;
    const m = businessMessages;
    const j = supportAiJobs;
    const result = await exec(this.db, tx).execute(sql`
      WITH epoch_rows AS (
        SELECT ${o.createdAt} AS created_at,
          -- N3: a GREETING is free only while it reads like one; a purged body counts.
          (${j.topic} = 'GREETING' AND ${o.body} IS NOT NULL
            AND char_length(${o.body}) <= ${SUPPORT_AI_FREE_GREETING_MAX_CHARS}) AS free
        FROM ${o}
        LEFT JOIN ${j}
          ON ${j.tenantId} = ${o.tenantId}
         AND ${j.conversationId} = ${o.conversationId}
         AND ${j.sentOutboundId} = ${o.id}
         AND ${j.kind} = 'AUTO_DECISION'
        WHERE ${o.tenantId} = ${tenantId}
          AND ${o.conversationId} = ${input.conversationId}
          AND ${o.origin} = 'AUTO'
          AND ${o.controlEpoch} = ${input.epoch}
          AND ${o.state} <> 'SUPERSEDED'
          ${delivered}
      ),
      scan AS (SELECT min(created_at) - ${gap} AS since FROM epoch_rows),
      activity AS (
        -- N2: the bound as a scalar subquery, so it is an Index Cond, not a Join Filter.
        SELECT ${m.sentAt} AS t FROM ${m}
        WHERE ${m.tenantId} = ${tenantId}
          AND ${m.conversationId} = ${input.conversationId}
          AND ${m.sentAt} >= (SELECT since FROM scan)
        UNION ALL
        SELECT ${o.createdAt} FROM ${o}
        WHERE ${o.tenantId} = ${tenantId}
          AND ${o.conversationId} = ${input.conversationId}
          AND ${o.createdAt} >= (SELECT since FROM scan)
        UNION ALL
        SELECT ${input.now.toISOString()}::timestamptz
      ),
      gaps AS (SELECT t, t - lag(t) OVER (ORDER BY t) AS idle FROM activity),
      session AS (SELECT max(t) AS started FROM gaps WHERE idle >= ${gap})
      SELECT count(*)::int AS replies
      FROM epoch_rows, session
      WHERE (session.started IS NULL OR epoch_rows.created_at >= session.started)
        AND epoch_rows.free IS NOT TRUE
    `);
    const [row] = result.rows as unknown as { replies: number }[];
    return Number(row?.replies ?? 0);
  }

  /**
   * TB7 — resolves an automatic job, ONLY from QUEUED: a job a newer message replaced while the
   * `assistant` role was producing it stays replaced, and its late result writes nothing.
   */
  async finishAuto(
    scope: ScopeContext,
    id: string,
    result: {
      /** Workers may finish only their own still-live claim. Enqueuers can supersede any claim. */
      readonly expectedAttempt?: number;
      readonly expectedClaimedUntil?: Date | null | undefined;
      readonly expectedDispatchClaimToken?: string | null | undefined;
      readonly state: 'SENT' | 'DISCARDED' | 'FAILED';
      readonly outcome: SupportAiAutoOutcome;
      readonly handoffReason?: BusinessHandoffReason | null;
      readonly decision?: SupportAiDecision | null;
      readonly provider?: SupportAiProvider | null;
      readonly model?: string | null;
      readonly sentOutboundId?: string | null;
      /** A handoff because the AI failed: why (`AI_OUTPUT_INVALID` / `AI_UNAVAILABLE`). */
      readonly failureClass?: SupportAiFailureClass | null;
      readonly budgetHandoffReason?: SupportAiBudgetHandoffReason | null;
      /** A8 review N2: the titles the decision cited (`resolveKnowledgeLabels`), as Assist records. */
      readonly knowledgeLabels?: readonly string[];
      readonly incidentSnapshot?: unknown;
      readonly knowledgeVersions?: readonly SupportKnowledgeVersionRef[] | null;
      readonly knowledgeCited?: readonly SupportKnowledgeRevisionRef[] | null;
      readonly imageSourceVersions?: OutboundImageSourceVersions;
      readonly paymentChoice?: PaymentChoice | null;
      readonly paymentDispatchProof?: PaymentDispatchProof | null;
      /** Phase 4 PR-3: the tool this job used or asked for (the tool-call limit's count). */
      readonly toolAction?: Exclude<SupportAiActionKind, 'NONE'> | null;
      readonly now: Date;
    },
    tx?: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const decision = result.decision ?? null;
    const rows = await exec(this.db, tx)
      .update(supportAiJobs)
      .set({
        state: result.state,
        outcome: result.outcome,
        handoffReason: result.handoffReason ?? null,
        budgetHandoffReason: result.budgetHandoffReason ?? null,
        claimedUntil: result.outcome === 'dropped_coalesced' ? supportAiJobs.claimedUntil : null,
        dispatchClaimToken:
          result.outcome === 'dropped_coalesced' ? supportAiJobs.dispatchClaimToken : null,
        readyAt: decision === null ? null : result.now,
        ...(decision === null
          ? {}
          : {
              decision: decision.decision,
              topic: decision.topic,
              confidence: decision.confidence,
              ticketAction: decision.ticketAction,
              summary: decision.summary,
              intent: decision.intent,
              suggestedReply: decision.replyText,
              factRefs: [...decision.factRefs],
              knowledgeLabels: [...(result.knowledgeLabels ?? [])],
            }),
        provider: result.provider ?? null,
        model: result.model?.slice(0, 128) ?? null,
        sentOutboundId: result.sentOutboundId ?? null,
        incidentSnapshot: result.incidentSnapshot ?? null,
        knowledgeVersions: result.knowledgeVersions ?? null,
        knowledgeCited: result.knowledgeCited ?? null,
        imageSourceVersions: result.imageSourceVersions ?? null,
        paymentChoice: result.paymentChoice ?? null,
        paymentDispatchProof: result.paymentDispatchProof ?? null,
        toolAction: result.toolAction ?? null,
        failureCode: result.state === 'SENT' ? null : result.outcome,
        failureClass: result.state === 'SENT' ? null : (result.failureClass ?? null),
        updatedAt: result.now,
      })
      .where(
        and(
          eq(supportAiJobs.tenantId, tenantId),
          eq(supportAiJobs.id, id),
          eq(supportAiJobs.kind, 'AUTO_DECISION'),
          eq(supportAiJobs.state, 'QUEUED'),
          result.expectedAttempt === undefined
            ? undefined
            : and(
                eq(supportAiJobs.attempts, result.expectedAttempt),
                sql`${supportAiJobs.dispatchClaimToken} IS NOT DISTINCT FROM ${result.expectedDispatchClaimToken ?? null}::uuid`,
                result.expectedClaimedUntil == null
                  ? undefined
                  : eq(supportAiJobs.claimedUntil, result.expectedClaimedUntil),
                sql`${supportAiJobs.claimedUntil} > statement_timestamp()`,
              ),
        ),
      )
      .returning({ id: supportAiJobs.id });
    return rows.length > 0;
  }

  /**
   * Leases ONE due QUEUED job (unclaimed, or whose lease ran out), oldest first (TB5 review,
   * finding 4). One at a time because jobs are produced one at a time: a batch leased up front
   * would wait out its lease behind its siblings and be re-claimed by a second replica while
   * still being produced. `SKIP LOCKED` lets two replicas claim different jobs in parallel; the
   * conditional UPDATE is the decision either way.
   *
   * TB7: only the `kinds` the caller can produce are claimed, and an automatic job is not due
   * before its settle delay (`due_at`) has passed.
   */
  async claimNext(
    scope: ScopeContext,
    now: Date,
    leaseUntil: Date,
    kinds: readonly SupportAiJobKind[],
    tx: TransactionScope,
  ): Promise<SupportAiJobRecord | null> {
    const tenantId = requireTenantId(scope);
    const dispatchClaimToken = await assistantDispatchClaimToken(tx);
    if (dispatchClaimToken === false) return null;
    const db = tx.tx;
    // Serialise claim decisions in the tenant and channel, then read a fresh snapshot.
    // The per-thread lease remains visible even when the claimed job is superseded.
    const [lock] = (
      await db.execute(sql`
      SELECT pg_try_advisory_xact_lock(hashtextextended(${`support-ai-business-claim:${tenantId}`}, 0)) AS held
    `)
    ).rows;
    if (lock?.held !== true) return null;
    const live = alias(supportAiJobs, 'live_support_thread_claim');
    const free = and(
      or(
        isNull(supportAiJobs.claimedUntil),
        lte(supportAiJobs.claimedUntil, now),
        // The current tenant slot is exclusive. A different recorded token
        // belongs to a released or expired dispatch, even if its job lease is long.
        dispatchClaimToken === null
          ? undefined
          : ne(supportAiJobs.dispatchClaimToken, dispatchClaimToken),
      ),
      or(isNull(supportAiJobs.dueAt), lte(supportAiJobs.dueAt, now)),
    );
    const next = db
      .select({ id: supportAiJobs.id })
      .from(supportAiJobs)
      .where(
        and(
          eq(supportAiJobs.tenantId, tenantId),
          eq(supportAiJobs.state, 'QUEUED'),
          inArray(supportAiJobs.kind, [...kinds]),
          free,
          notExists(
            db
              .select({ id: live.id })
              .from(live)
              .where(
                and(
                  eq(live.tenantId, tenantId),
                  eq(live.conversationId, supportAiJobs.conversationId),
                  ne(live.id, supportAiJobs.id),
                  gt(live.claimedUntil, now),
                  dispatchClaimToken === null
                    ? undefined
                    : or(
                        isNull(live.dispatchClaimToken),
                        eq(live.dispatchClaimToken, dispatchClaimToken),
                      ),
                  // A superseded worker can still release its exact lease. A crash cannot
                  // make the next turn wait out the former job's full processing deadline.
                  or(
                    eq(live.state, 'QUEUED'),
                    sql`${live.updatedAt} + interval '30 seconds' > clock_timestamp()`,
                  ),
                ),
              ),
          ),
        ),
      )
      .orderBy(asc(supportAiJobs.createdAt), asc(supportAiJobs.id))
      .limit(1)
      .for('update', { skipLocked: true });
    const [row] = await db
      .update(supportAiJobs)
      .set({
        claimedUntil: leaseUntil,
        dispatchClaimToken,
        attempts: sql`${supportAiJobs.attempts} + 1`,
        firstClaimedAt: sql`case when ${supportAiJobs.attempts} = 0 then ${now} else ${supportAiJobs.firstClaimedAt} end`,
        updatedAt: now,
      })
      .where(
        and(
          eq(supportAiJobs.tenantId, tenantId),
          // A scalar subquery, evaluated ONCE (an InitPlan). `IN (… LIMIT 1 FOR UPDATE SKIP
          // LOCKED)` may be re-run per candidate row and, skipping the row this statement has
          // just locked, return the next one — leasing the whole queue in one claim.
          eq(supportAiJobs.id, sql`(${next})`),
          eq(supportAiJobs.state, 'QUEUED'),
          free,
        ),
      )
      .returning();
    return row ? toRecord(row) : null;
  }

  /** A superseded worker releases only the lease it acquired. Active retries stay queued. */
  async releaseFinishedClaim(
    scope: ScopeContext,
    job: SupportAiJobRecord,
    tx: TransactionScope,
  ): Promise<void> {
    if (job.claimedUntil == null) return;
    const tenantId = requireTenantId(scope);
    await tx.tx
      .update(supportAiJobs)
      .set({ claimedUntil: null, dispatchClaimToken: null })
      .where(
        and(
          eq(supportAiJobs.tenantId, tenantId),
          eq(supportAiJobs.id, job.id),
          ne(supportAiJobs.state, 'QUEUED'),
          eq(supportAiJobs.attempts, job.attempts),
          eq(supportAiJobs.claimedUntil, job.claimedUntil),
          sql`${supportAiJobs.dispatchClaimToken} IS NOT DISTINCT FROM ${job.dispatchClaimToken ?? null}::uuid`,
        ),
      );
  }

  /**
   * Fails every QUEUED job that has had no live lease for `cutoff` and longer (TB5 review,
   * finding 6): never claimed since it was requested, or abandoned by a claim whose lease ran
   * out. A job being produced holds a lease in the future and is never touched. Scoped to one
   * conversation (the request and the listing), or to the whole tenant when `null`.
   *
   * ASSIST drafts only (TB7): an AUTO_DECISION job is not a draft an operator waits on. It is
   * QUEUED until its `due_at`, is coalesced or dropped by its own producer, and a repeatedly
   * failing one hands off through `giveUp` — failing it here as `job.unclaimed` would silence a
   * customer's message without the handoff and ticket TB7 owes them.
   */
  async failUnclaimed(
    scope: ScopeContext,
    conversationId: string | null,
    cutoff: Date,
    now: Date,
    tx: unknown,
  ): Promise<number> {
    const tenantId = requireTenantId(scope);
    const rows = await exec(this.db, tx)
      .update(supportAiJobs)
      .set({
        state: 'FAILED',
        failureCode: 'job.unclaimed',
        claimedUntil: null,
        dispatchClaimToken: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(supportAiJobs.tenantId, tenantId),
          conversationId === null ? undefined : eq(supportAiJobs.conversationId, conversationId),
          eq(supportAiJobs.kind, 'ASSIST_DRAFT'),
          eq(supportAiJobs.state, 'QUEUED'),
          lte(sql`coalesce(${supportAiJobs.claimedUntil}, ${supportAiJobs.createdAt})`, cutoff),
        ),
      )
      .returning({ id: supportAiJobs.id });
    return rows.length;
  }

  async markReady(
    scope: ScopeContext,
    id: string,
    result: {
      readonly decision: SupportAiDecision;
      readonly factLabels: readonly string[];
      /** D3: resolved knowledge citations; omitted is none. */
      readonly knowledgeLabels?: readonly string[];
      readonly reviewDueKnowledge?: boolean;
      readonly provider: SupportAiProvider;
      readonly model: string;
      /** TB6: images the answering model was given, and images it did not see. */
      readonly imagesSeen: number;
      readonly imagesUnseen: number;
      readonly incidentSnapshot?: unknown;
      readonly controlEpoch?: number;
      readonly knowledgeVersions?: unknown;
      readonly now: Date;
    },
    tx: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await exec(this.db, tx)
      .update(supportAiJobs)
      .set({
        state: 'READY',
        incidentSnapshot: { ...(result.incidentSnapshot ?? {}), draftEpoch: result.controlEpoch },
        knowledgeVersions: result.knowledgeVersions ?? null,

        readyAt: result.now,
        claimedUntil: null,
        dispatchClaimToken: null,
        decision: result.decision.decision,
        topic: result.decision.topic,
        confidence: result.decision.confidence,
        ticketAction: result.decision.ticketAction,
        summary: result.decision.summary,
        intent: result.decision.intent,
        suggestedReply: result.decision.replyText,
        factRefs: [...result.decision.factRefs],
        factLabels: [...result.factLabels],
        knowledgeLabels: [...(result.knowledgeLabels ?? [])],
        reviewDueKnowledge: result.reviewDueKnowledge === true ? true : null,
        provider: result.provider,
        model: result.model.slice(0, 128),
        imagesSeen: result.imagesSeen,
        imagesUnseen: result.imagesUnseen,
        updatedAt: result.now,
      })
      .where(
        and(
          eq(supportAiJobs.tenantId, tenantId),
          eq(supportAiJobs.id, id),
          eq(supportAiJobs.state, 'QUEUED'),
        ),
      )
      .returning({ id: supportAiJobs.id });
    return rows.length > 0;
  }

  /**
   * TB6 — the fail-closed draft: the customer's latest message is an image nothing could
   * process, so NO model was asked and the draft is a HANDOFF that says why. Never a reply, a
   * provider or a seen image (the table's CHECK holds the same shape).
   */
  async markUnseenImageHandoff(
    scope: ScopeContext,
    id: string,
    input: {
      readonly reason: SupportAiImageSkipReason;
      readonly imagesUnseen: number;
      readonly incidentSnapshot?: unknown;
      readonly controlEpoch?: number;
      readonly knowledgeVersions?: unknown;
      readonly now: Date;
    },
    tx: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await exec(this.db, tx)
      .update(supportAiJobs)
      .set({
        state: 'READY',
        incidentSnapshot: { ...(input.incidentSnapshot ?? {}), draftEpoch: input.controlEpoch },
        knowledgeVersions: input.knowledgeVersions ?? null,

        readyAt: input.now,
        claimedUntil: null,
        dispatchClaimToken: null,
        decision: 'HANDOFF',
        topic: 'OTHER',
        confidence: 'LOW',
        ticketAction: 'NONE',
        summary: null,
        intent: null,
        suggestedReply: '',
        factRefs: [],
        factLabels: [],
        knowledgeLabels: [],
        provider: null,
        model: null,
        imagesSeen: 0,
        imagesUnseen: input.imagesUnseen,
        unseenImageHandoff: input.reason,
        updatedAt: input.now,
      })
      .where(
        and(
          eq(supportAiJobs.tenantId, tenantId),
          eq(supportAiJobs.id, id),
          eq(supportAiJobs.state, 'QUEUED'),
        ),
      )
      .returning({ id: supportAiJobs.id });
    return rows.length > 0;
  }

  /**
   * D5 — what the worker's watch reads to tell a stalled assistant from a busy one: the Assist
   * drafts and automatic jobs QUEUED and due since `dueBefore` with no live lease (nobody is
   * producing them), and how many QUEUED jobs — learning jobs included — hold a live lease
   * (somebody is). One statement.
   */
  async assistantBacklog(
    scope: ScopeContext,
    now: Date,
    dueBefore: Date,
    tx?: unknown,
  ): Promise<{
    readonly overdue: number;
    readonly oldestDueAt: Date | null;
    readonly leased: number;
  }> {
    const tenantId = requireTenantId(scope);
    const at = sql`${now.toISOString()}::timestamptz`;
    const before = sql`${dueBefore.toISOString()}::timestamptz`;
    const due = sql`coalesce(${supportAiJobs.dueAt}, ${supportAiJobs.createdAt})`;
    const unleased = sql`(${supportAiJobs.claimedUntil} IS NULL OR ${supportAiJobs.claimedUntil} <= ${at})`;
    const [row] = await exec(this.db, tx)
      .select({
        overdue: sql<number>`count(*) FILTER (WHERE ${due} <= ${before} AND ${unleased})::int`,
        oldestDueAt: sql<
          string | Date | null
        >`min(${due}) FILTER (WHERE ${due} <= ${before} AND ${unleased})`,
        // Review item 5: a learning job the assistant is extracting holds a lease too — a busy
        // assistant, not a dead one.
        leased: sql<number>`(count(*) FILTER (WHERE ${supportAiJobs.claimedUntil} > ${at})
          + (SELECT count(*) FROM ${supportLearningJobs}
              WHERE ${supportLearningJobs.tenantId} = ${tenantId}
                AND ${supportLearningJobs.state} = 'QUEUED'
                AND ${supportLearningJobs.claimedUntil} > ${at}))::int`,
      })
      .from(supportAiJobs)
      .where(
        and(
          eq(supportAiJobs.tenantId, tenantId),
          eq(supportAiJobs.state, 'QUEUED'),
          inArray(supportAiJobs.kind, ['ASSIST_DRAFT', 'AUTO_DECISION']),
        ),
      );
    const oldest = row?.oldestDueAt ?? null;
    return {
      overdue: Number(row?.overdue ?? 0),
      oldestDueAt: oldest === null ? null : new Date(oldest),
      leased: Number(row?.leased ?? 0),
    };
  }

  /**
   * D2 telemetry — how many knowledge entries the job's request carried, and how many there
   * were to choose from. Written in the job's result transaction (`withKnowledgeCounts`).
   */
  async recordKnowledgeCounts(
    scope: ScopeContext,
    jobId: string,
    counts: { readonly sent: number; readonly available: number },
    now: Date,
    tx: unknown,
  ): Promise<void> {
    const tenantId = requireTenantId(scope);
    await exec(this.db, tx)
      .update(supportAiJobs)
      .set({ knowledgeSent: counts.sent, knowledgeAvailable: counts.available, updatedAt: now })
      .where(and(eq(supportAiJobs.tenantId, tenantId), eq(supportAiJobs.id, jobId)));
  }

  /** TB6 — the per-image telemetry of one draft's request. */
  async recordImageOutcomes(
    scope: ScopeContext,
    jobId: string,
    rows: readonly (SupportAiImageOutcomeRow & { readonly id: string })[],
    now: Date,
    tx: unknown,
  ): Promise<void> {
    const tenantId = requireTenantId(scope);
    if (rows.length === 0) return;
    await exec(this.db, tx)
      .insert(supportAiImageOutcomes)
      .values(
        rows.map((row) => ({
          id: row.id,
          tenantId,
          jobId,
          messageId: row.messageId,
          outcome: row.outcome,
          reason: row.reason,
          mediaType: row.mediaType,
          byteSize: row.byteSize,
          createdAt: now,
        })),
      );
  }

  async imageOutcomes(
    scope: ScopeContext,
    jobId: string,
  ): Promise<readonly SupportAiImageOutcomeRow[]> {
    const tenantId = requireTenantId(scope);
    const rows = await this.db
      .select()
      .from(supportAiImageOutcomes)
      .where(
        and(eq(supportAiImageOutcomes.tenantId, tenantId), eq(supportAiImageOutcomes.jobId, jobId)),
      )
      .orderBy(asc(supportAiImageOutcomes.createdAt), asc(supportAiImageOutcomes.id));
    return rows.map((row) => ({
      messageId: row.messageId,
      outcome: row.outcome as SupportAiImageOutcome,
      reason: row.reason as SupportAiImageSkipReason | null,
      mediaType: row.mediaType,
      byteSize: row.byteSize,
    }));
  }

  /** The failure class of each named job that has one (the AI was why it failed). */
  async failureClasses(
    scope: ScopeContext,
    ids: readonly string[],
  ): Promise<ReadonlyMap<string, SupportAiFailureClass>> {
    const tenantId = requireTenantId(scope);
    if (ids.length === 0) return new Map();
    const rows = await this.db
      .select({ id: supportAiJobs.id, failureClass: supportAiJobs.failureClass })
      .from(supportAiJobs)
      .where(
        and(
          eq(supportAiJobs.tenantId, tenantId),
          inArray(supportAiJobs.id, [...ids]),
          isNotNull(supportAiJobs.failureClass),
        ),
      );
    return new Map(rows.map((row) => [row.id, row.failureClass as SupportAiFailureClass]));
  }

  async markFailed(
    scope: ScopeContext,
    id: string,
    failureCode: string,
    now: Date,
    tx: unknown,
    /** Why, when the AI was the reason (`SUPPORT_AI_FAILURE_CLASSES`). */
    failureClass: SupportAiFailureClass | null = null,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await exec(this.db, tx)
      .update(supportAiJobs)
      .set({
        state: 'FAILED',
        failureCode: failureCode.slice(0, 200),
        failureClass,
        claimedUntil: null,
        dispatchClaimToken: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(supportAiJobs.tenantId, tenantId),
          eq(supportAiJobs.id, id),
          eq(supportAiJobs.state, 'QUEUED'),
        ),
      )
      .returning({ id: supportAiJobs.id });
    return rows.length > 0;
  }

  async markSent(
    scope: ScopeContext,
    id: string,
    outboundId: string,
    now: Date,
    tx: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await exec(this.db, tx)
      .update(supportAiJobs)
      .set({ state: 'SENT', sentOutboundId: outboundId, updatedAt: now })
      .where(
        and(
          eq(supportAiJobs.tenantId, tenantId),
          eq(supportAiJobs.id, id),
          eq(supportAiJobs.state, 'READY'),
        ),
      )
      .returning({ id: supportAiJobs.id });
    return rows.length > 0;
  }

  async discard(scope: ScopeContext, id: string, now: Date, tx: unknown): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await exec(this.db, tx)
      .update(supportAiJobs)
      .set({ state: 'DISCARDED', updatedAt: now })
      .where(
        and(
          eq(supportAiJobs.tenantId, tenantId),
          eq(supportAiJobs.id, id),
          eq(supportAiJobs.kind, 'ASSIST_DRAFT'),
          inArray(supportAiJobs.state, ['QUEUED', 'READY']),
        ),
      )
      .returning({ id: supportAiJobs.id });
    return rows.length > 0;
  }

  async purgeExpiredPaymentEvidence(scope: ScopeContext, now: Date, tx: unknown): Promise<void> {
    const tenantId = requireTenantId(scope);
    const db = exec(this.db, tx);
    const due = db
      .select({ id: supportAiJobs.id })
      .from(supportAiJobs)
      .where(
        and(
          eq(supportAiJobs.tenantId, tenantId),
          isNotNull(supportAiJobs.paymentChoice),
          sql`coalesce(${supportAiJobs.paymentChoice}->>'expiresAt', '') <= ${now.toISOString()}`,
        ),
      )
      .orderBy(asc(supportAiJobs.updatedAt), asc(supportAiJobs.id))
      .limit(500)
      .for('update', { skipLocked: true });
    await db
      .update(supportAiJobs)
      .set({ paymentChoice: null })
      .where(and(eq(supportAiJobs.tenantId, tenantId), inArray(supportAiJobs.id, due)));
    const oldProofs = db
      .select({ id: supportAiJobs.id })
      .from(supportAiJobs)
      .where(
        and(
          eq(supportAiJobs.tenantId, tenantId),
          sql`jsonb_typeof(${supportAiJobs.paymentDispatchProof}) = 'object'`,
          lte(supportAiJobs.updatedAt, paymentDispatchProofCutoff(now)),
        ),
      )
      .orderBy(asc(supportAiJobs.updatedAt), asc(supportAiJobs.id))
      .limit(500)
      .for('update', { skipLocked: true });
    // SQL NULL means a legacy job. Expired proofs must remain distinguishable from legacy.
    await db
      .update(supportAiJobs)
      .set({ paymentDispatchProof: sql`'null'::jsonb` })
      .where(and(eq(supportAiJobs.tenantId, tenantId), inArray(supportAiJobs.id, oldProofs)));
  }

  /** Purges the AI text of jobs older than `cutoff` (the transcript's retention). */
  async purgeText(
    scope: ScopeContext,
    cutoff: Date,
    now: Date,
    limit: number,
    tx: unknown,
  ): Promise<number> {
    const tenantId = requireTenantId(scope);
    const db = exec(this.db, tx);
    const due = db
      .select({ id: supportAiJobs.id })
      .from(supportAiJobs)
      .where(
        and(
          eq(supportAiJobs.tenantId, tenantId),
          lt(supportAiJobs.createdAt, cutoff),
          isNull(supportAiJobs.textPurgedAt),
          or(isNotNull(supportAiJobs.summary), isNotNull(supportAiJobs.suggestedReply)),
        ),
      )
      .limit(limit);
    const rows = await db
      .update(supportAiJobs)
      .set({
        summary: null,
        intent: null,
        suggestedReply: null,
        factLabels: [],
        knowledgeLabels: [],
        textPurgedAt: now,
        reviewDueKnowledge: null,
        imageSourceVersions: sql`CASE WHEN ${supportAiJobs.imageSourceVersions} IS NULL THEN NULL ELSE 'null'::jsonb END`,
        updatedAt: now,
      })
      .where(and(eq(supportAiJobs.tenantId, tenantId), inArray(supportAiJobs.id, due)))
      .returning({ id: supportAiJobs.id });
    return rows.length;
  }
}
