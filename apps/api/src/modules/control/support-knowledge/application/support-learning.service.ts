import {
  assistantDispatchCanWrite,
  assistantDispatchEnded,
} from '../../support-ai/application/support-ai-attempt-capacity.js';
import {
  SUPPORT_KNOWLEDGE_ERROR_CODES,
  SUPPORT_LEARNING_CONVERSATION_WINDOW_HOURS,
  SUPPORT_LEARNING_EXTRACTION_JSON_SCHEMA,
  SUPPORT_LEARNING_MAX_JOBS_PER_HOUR,
  SUPPORT_KNOWLEDGE_LIMITS,
  SUPPORT_LEARNING_TEXT_RETENTION_DAYS,
  errors,
  isSystemContext,
  supportLearningExtractionSchema,
  supportLearningProposeRequestSchema,
  type ActorContext,
  type AuditWriter,
  type Clock,
  type IdGenerator,
  type IdempotencyStore,
  type OperationalEventRecorder,
  type PermissionKey,
  type ScopeContext,
  type SupportLearningJobOutcome,
  type SupportLearningJobTrigger,
  type UnitOfWork,
} from '@nexa/contracts';
import type { PermissionGuard } from '../../../platform/access/application/permission-guard.js';
import {
  recordMutationDenial,
  runAuthorizedMutation,
} from '../../../platform/access/application/authorized-mutation.js';
import { rememberOnce } from '../../../platform/idempotency/application/remember-once.js';
import { hashRequest } from '../../../platform/idempotency/infrastructure/drizzle-idempotency-store.js';
import type { SessionRepository } from '../../../platform/identity/application/ports.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import type {
  BusinessConversationRecord,
  BusinessConversationRepository,
  BusinessMessageRecord,
  BusinessMessageRepository,
  BusinessOutboundRecord,
  BusinessEscalationRepository,
  BusinessOutboundRepository,
  HandbackLearningTrigger,
} from '../../../commerce/business-chats/application/ports.js';
import type { SupportAiChain } from '../../support-ai/application/support-ai-chain.js';
import { screenProviderText } from '../../support-ai/domain/provider-egress.js';
import type { SupportContextBuilder } from '../../../commerce/support-context/application/support-context.builder.js';
import type { DrizzleSupportAiConfigRepository } from '../../support-ai/infrastructure/drizzle-support-ai.repository.js';
import { findDuplicate, normalizeTitle, titleKeys } from '../domain/dedupe.js';
import { learningComparison } from '../domain/learning-comparison.js';
import { learningSystemPrompt, learningUserMessage } from '../domain/learning-prompt.js';
import { assertsNetworkHealth } from '../../support-ai/domain/output-policy.js';
import { scrubSensitive } from '../domain/scrubber.js';
import { normalizePersian } from '../../../commerce/support-context/domain/persian-text.js';
import { SUPPORT_KNOWLEDGE_REVIEW_PERMISSION } from './support-knowledge.service.js';
import { readSupportTranscript } from '../../support-ai/application/support-transcript.js';
import type {
  DrizzleSupportKnowledgeRepository,
  LearningJobRecord,
  LearningSourceRef,
} from '../infrastructure/drizzle-support-knowledge.repository.js';

export const SUPPORT_KNOWLEDGE_PROPOSE_PERMISSION =
  'support_knowledge.propose' satisfies PermissionKey;

/** How many recent candidates the near-duplicate check compares a proposal with. */
export const SUPPORT_LEARNING_DEDUPE_WINDOW = 200;
/** A job claimed this many times without a result is failed, never retried for ever. */
export const SUPPORT_LEARNING_MAX_ATTEMPTS = 3;

/**
 * What one learning job came to: its recorded outcome; `gone` when it was resolved elsewhere
 * meanwhile; `inactive` when the tenant has stopped, and nothing was written.
 */
export type LearningRunResult = SupportLearningJobOutcome | 'gone' | 'inactive';

function transientLesson(value: string) {
  const folded = normalizePersian(value);
  return (
    assertsNetworkHealth(value) ||
    /یادداشت\s*داخلی|(?:فعلا|اکنون|در حال حاضر|امروز|امشب|الان).{0,55}(?:قطع|مشکل دار|اختلال|در حال بررسی)|(?:مشکل|اختلال|قطعی).{0,45}(?:در حال بررسی|بررسی می ?کنیم|تا ساعت|رفع شد)/u.test(
      folded,
    )
  );
}

export interface SupportLearningServiceDeps {
  readonly repository: DrizzleSupportKnowledgeRepository;
  readonly configs: Pick<DrizzleSupportAiConfigRepository, 'get'>;
  readonly chain: Pick<SupportAiChain, 'generate'>;
  readonly privacy: Pick<SupportContextBuilder, 'protectedValuesForCustomer'>;
  readonly conversations: Pick<BusinessConversationRepository, 'findById' | 'lockById'>;
  /** The transcript, and (D8) a message the owner typed, proposed as a source. */
  readonly messages: Pick<BusinessMessageRepository, 'recent' | 'findById'>;
  readonly outbound: Pick<BusinessOutboundRepository, 'findById' | 'recent' | 'deliveredSince'>;
  /**
   * Review of PR #367: the conversation's handoffs, newest first — where the current support
   * episode starts. Absent: the whole recent chat is one episode.
   */
  readonly escalations?: Pick<BusinessEscalationRepository, 'forConversation'>;
  readonly guard: PermissionGuard;
  readonly uow: UnitOfWork<TransactionScope>;
  readonly audit: AuditWriter;
  readonly opsLog: OperationalEventRecorder;
  readonly sessions: SessionRepository;
  readonly idempotency: IdempotencyStore;
  readonly scopeActivity: ScopeActivityReader;
  readonly clock: Clock;
  readonly ids: IdGenerator;
}

/** The reply a lesson may be learned from: a person's, delivered, with its text still held. */
export function isEligibleReply(row: BusinessOutboundRecord, conversationId: string): boolean {
  return (
    row.conversationId === conversationId &&
    (row.origin === 'OPERATOR' || row.origin === 'ASSIST') &&
    row.state === 'DELIVERED' &&
    row.body !== null &&
    row.body.trim().length > 0
  );
}

/**
 * D8 — a message the business OWNER typed in the Telegram app (origin `HUMAN`): a person's
 * reply, with its text still held. A customer's message (`INBOUND`), our own echo, an away
 * message and another bot's are never a source.
 */
export function isEligibleOwnerMessage(
  row: BusinessMessageRecord,
  conversationId: string,
): boolean {
  return (
    row.conversationId === conversationId &&
    row.origin === 'HUMAN' &&
    row.kind === 'TEXT' &&
    row.deletedAt === null &&
    row.text !== null &&
    row.text.trim().length > 0
  );
}

/** One learning job per reply, whatever triggered it: a handback and a proposal coincide. */
export function learningJobKey(outboundId: string): string {
  return `learning:outbound:${outboundId}`;
}

/** D8: one learning job per message the owner typed. */
export function learningMessageJobKey(messageId: string): string {
  return `learning:message:${messageId}`;
}

/** Which reply a lesson is proposed from: a delivered outbound row, or a typed message (D8). */
type LearningSourceRefInput =
  | { readonly kind: 'OUTBOUND'; readonly id: string }
  | { readonly kind: 'MESSAGE'; readonly id: string };

/** An eligible source, as learning reads it. */
interface LearningSource {
  readonly kind: 'OUTBOUND' | 'MESSAGE';
  readonly id: string;
  readonly conversationId: string;
  readonly text: string;
  /** The administrator who wrote it; null for a message typed in the Telegram app. */
  readonly authorAdminId: string | null;
  /** Phase 4 PR-2: an AI draft a person sent (Assist), not a person's own words. */
  readonly assisted: boolean;
}

function keyOf(source: Pick<LearningSource, 'kind' | 'id'>): string {
  return source.kind === 'OUTBOUND' ? learningJobKey(source.id) : learningMessageJobKey(source.id);
}

function replySource(row: BusinessOutboundRecord): LearningSource {
  return {
    kind: 'OUTBOUND',
    id: row.id,
    conversationId: row.conversationId,
    text: row.body ?? '',
    authorAdminId: row.createdByAdminId,
    assisted: row.origin === 'ASSIST',
  };
}

/**
 * Phase 4 PR-2 — a customer line that closes the problem: thanks, «درست شد», «حل شد», «اوکی
 * شد», «وصل شد», Finglish and English forms. Folded with the shared normaliser first.
 */
const RESOLVED_ACK =
  /(?:^|[^\p{L}])(?:مرسی|ممنون|متشکر|سپاس|دمت گرم|درست شد|حل شد|اوکی شد|وصل شد|اوکیه|مشکل حل|عالی شد|merci|mersi|mamnoon|mamnun|dorost shod|hal shod|vasl shod|ok shod|thanks|thank you|solved|fixed|works now)/u;

/**
 * Review of PR #367 — a line that says the problem is NOT solved: a contrast after the thanks
 * («ممنون ولی هنوز وصل نمیشه», «but», «vali», «hanooz») or a problem phrase (a negated verb, «نشد»,
 * «not working», «still»). Such a line is never a resolution, whatever thanks it starts with.
 */
const NOT_RESOLVED =
  /(?:^|[^\p{L}])(?:ولی|اما|ولیکن|هنوز|نمیشه|نمیشود|نمیکنه|نمیکند|نشد|نمیاد|نمیده|قطعه|خراب|مشکل دارم|but|however|still|vali|ama|hanooz|hanuz|nemishe|nashod|not working|doesn'?t|isn'?t|didn'?t)(?![\p{L}])/u;

export function isResolvedAcknowledgement(text: string | null): boolean {
  if (text === null) return false;
  const folded = normalizePersian(text);
  return RESOLVED_ACK.test(folded) && !NOT_RESOLVED.test(folded);
}

/**
 * Phase 4 PR-2 — the person's reply that RESOLVED the conversation, which a handback learns from
 * (it used to be simply the latest one — often «خواهش می‌کنم» after the customer's thanks).
 *
 * Only the CURRENT support episode is read (review of PR #367): lines and replies at or after
 * `since` — the latest handoff of the conversation; an acknowledgement from an earlier issue in a
 * reused chat never decides. Within it, an acknowledgement counts only while it is the customer's
 * LAST word: a customer line after it that is not itself an acknowledgement (troubleshooting went
 * on) supersedes it. Then the latest eligible reply BEFORE that acknowledgement; otherwise the
 * episode's latest eligible reply, and with none in the episode the latest overall. Pure.
 */
export function resolvingReply<
  R extends { readonly createdAt: Date; readonly id: string },
  M extends { readonly origin: string; readonly text: string | null; readonly sentAt: Date },
>(replies: readonly R[], customerLines: readonly M[], since: Date | null = null): R | null {
  const inEpisode =
    <T>(at: (row: T) => Date) =>
    (row: T) =>
      since === null || at(row).getTime() >= since.getTime();
  const ordered = [...replies].sort(
    (a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id),
  );
  const episodeReplies = ordered.filter(inEpisode<R>((reply) => reply.createdAt));
  const inbound = customerLines
    .filter((line) => line.origin === 'INBOUND')
    .filter(inEpisode<M>((line) => line.sentAt))
    .sort((a, b) => b.sentAt.getTime() - a.sentAt.getTime());
  // The customer's last word, read back over any trailing acknowledgements.
  const latest = inbound[0];
  if (latest !== undefined && isResolvedAcknowledgement(latest.text)) {
    let ack = latest;
    for (const line of inbound.slice(1)) {
      if (!isResolvedAcknowledgement(line.text)) break;
      ack = line;
    }
    const before = episodeReplies.find(
      (reply) => reply.createdAt.getTime() <= ack.sentAt.getTime(),
    );
    if (before !== undefined) return before;
  }
  return episodeReplies[0] ?? ordered[0] ?? null;
}

/** Thrown inside a transaction to roll it back when the job was resolved by someone else. */
class JobGone extends Error {}

/**
 * TB8 — controlled learning (program §29, ADR-0035 §2–§3). Never blind self-training:
 *
 *   human support reply → learning job → `LEARNING_EXTRACT` → candidate → a reviewer.
 *
 * - A job is enqueued when an operator hands a conversation back to the AI (the latest of
 *   their delivered replies in it), or when an operator explicitly proposes one of their
 *   delivered replies. With the support AI `OFF`, nothing is enqueued and nothing is extracted.
 * - Bounded: one job per reply (its key), one per conversation per 24 hours, and at most
 *   `SUPPORT_LEARNING_MAX_JOBS_PER_HOUR` per tenant — counted in the enqueuing transaction.
 * - The `assistant` role produces it OUTSIDE any transaction: the conversation is SCRUBBED
 *   before the provider sees it, the output is parsed by the strict schema and SCRUBBED again.
 *   A proposal that still matches is stored REJECTED (`SENSITIVE_CONTENT`), redacted, never
 *   queued for review.
 * - A proposal whose normalised title equals (or nearly equals) an existing candidate's — of
 *   any state — is merged into it as an extra source, never duplicated.
 * - Nothing here publishes knowledge. Only `SupportKnowledgeService.approveCandidate` does.
 */
export class SupportLearningService implements HandbackLearningTrigger {
  constructor(private readonly deps: SupportLearningServiceDeps) {}

  /** Inside the resume's transaction. Never throws for a business reason. */
  async onHandBack(
    scope: ScopeContext,
    input: { readonly conversation: BusinessConversationRecord; readonly now: Date },
    tx: unknown,
  ): Promise<void> {
    const { config } = await this.deps.configs.get(scope);
    if (config.mode === 'OFF') return;
    const replies = await this.deps.outbound.recent(scope, input.conversation.id, 50);
    const lines = await this.deps.messages.recent(scope, input.conversation.id, 50, tx);
    // Review of PR #367: the current episode starts at the conversation's latest handoff.
    const [handoff] =
      this.deps.escalations === undefined
        ? []
        : await this.deps.escalations.forConversation(scope, input.conversation.id, 1);
    // Phase 4 PR-2: the reply that resolved it, not merely the latest one.
    const latest = resolvingReply(
      replies.filter((row) => isEligibleReply(row, input.conversation.id)),
      lines,
      handoff?.createdAt ?? null,
    );
    if (latest === null) return;
    await this.enqueue(
      scope,
      { source: replySource(latest), trigger: 'HANDBACK', adminId: null, now: input.now },
      tx,
    );
  }

  /**
   * «پیشنهاد به‌عنوان دانش»: an operator proposes one of THEIR delivered replies (the
   * permission's own wording); proposing another person's reply needs `support_knowledge.review`.
   *
   * The idempotency key is bound to its payload (PR #203 review, finding 5): a replay answers
   * with the job it made, and the same key with another reply is a payload mismatch, never a
   * second proposal answered with the first one's job.
   */
  async propose(
    scope: ScopeContext,
    actor: ActorContext,
    conversationId: string,
    body: unknown,
  ): Promise<LearningJobRecord> {
    const command = supportLearningProposeRequestSchema.parse(body);
    const denial = {
      action: 'support_knowledge.propose',
      entityType: 'BusinessConversation',
      entityId: conversationId,
    };
    try {
      await this.deps.guard.check(scope, actor, SUPPORT_KNOWLEDGE_PROPOSE_PERMISSION);
    } catch (error) {
      await recordMutationDenial(
        this.mutationDeps(),
        scope,
        actor,
        SUPPORT_KNOWLEDGE_PROPOSE_PERMISSION,
        denial,
        error,
      );
      throw error;
    }
    if (actor.id === null) {
      throw errors.permissionDenied(
        'platform.permission_denied',
        'Only an administrator proposes.',
      );
    }
    const adminId = actor.id;
    const ref: LearningSourceRefInput =
      'outboundId' in command
        ? { kind: 'OUTBOUND', id: command.outboundId }
        : { kind: 'MESSAGE', id: command.messageId };
    // The reply's hash is the one it always was, so a replay from before D8 still matches.
    const requestHash = hashRequest(
      ref.kind === 'OUTBOUND'
        ? { action: 'support_knowledge.propose', conversationId, outboundId: ref.id }
        : { action: 'support_knowledge.propose', conversationId, messageId: ref.id },
    );
    // Throws IDEMPOTENCY_PAYLOAD_MISMATCH when this key was used for another reply.
    const found = await this.deps.idempotency.find<{ readonly id: string }>(
      scope,
      actor.surface,
      command.idempotencyKey,
      requestHash,
    );
    if (found !== null) {
      const replayed = await this.deps.repository.findJob(scope, found.result.id);
      if (replayed !== null) return replayed;
    }
    const key = keyOf(ref);
    const { config } = await this.deps.configs.get(scope);
    try {
      return await runAuthorizedMutation(
        this.mutationDeps(),
        scope,
        actor,
        SUPPORT_KNOWLEDGE_PROPOSE_PERMISSION,
        denial,
        async (tx) => {
          if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) {
            throw errors.conflict(
              SUPPORT_KNOWLEDGE_ERROR_CODES.SCOPE_STOPPED,
              'This installation has stopped accepting work.',
            );
          }
          const source = await this.loadSource(scope, conversationId, ref, tx);
          if (source === null) {
            throw errors.conflict(
              SUPPORT_KNOWLEDGE_ERROR_CODES.SOURCE_NOT_ELIGIBLE,
              'Only a delivered reply an operator wrote, or a reply the owner typed, in this conversation can be proposed.',
            );
          }
          // «your own replies»: another person's reply is a reviewer's to propose — and a reply
          // typed in the Telegram app (D8) has no administrator as its author, so it always is.
          // The guard throws the review permission's denial, recorded below once the
          // transaction unwinds.
          if (source.authorAdminId !== adminId) {
            await this.deps.guard.check(scope, actor, SUPPORT_KNOWLEDGE_REVIEW_PERMISSION, tx);
          }
          const remember = (job: LearningJobRecord) =>
            rememberOnce(
              this.deps.idempotency,
              scope,
              actor.surface,
              command.idempotencyKey,
              requestHash,
              { id: job.id },
              tx,
            );
          // A second proposal of a reply that already has a job — a handback's — is that job.
          const existing = await this.deps.repository.findJobByKey(scope, key, tx);
          if (existing !== null) {
            await remember(existing);
            return existing;
          }
          if (config.mode === 'OFF') {
            throw errors.conflict(
              SUPPORT_KNOWLEDGE_ERROR_CODES.AI_OFF,
              'The support AI is off for this installation, so nothing is learned.',
            );
          }
          const now = this.deps.clock.now();
          const decision = await this.enqueue(
            scope,
            { source, trigger: 'OPERATOR_PROPOSAL', adminId, now },
            tx,
          );
          if (decision !== 'QUEUED' && decision !== 'EXISTS') {
            throw errors.conflict(
              SUPPORT_KNOWLEDGE_ERROR_CODES.RATE_LIMITED,
              'A lesson was already proposed from this conversation recently, or too many were proposed in the last hour.',
              { window: decision },
            );
          }
          const job = await this.deps.repository.findJobByKey(scope, key, tx);
          if (job === null) throw errors.internal('support_knowledge.job_missing', 'Job vanished.');
          if (decision === 'QUEUED') {
            await this.deps.audit.record(
              scope,
              actor,
              {
                action: 'support_knowledge.propose',
                entityType: 'BusinessConversation',
                entityId: conversationId,
                before: null,
                after:
                  source.kind === 'OUTBOUND'
                    ? { jobId: job.id, outboundId: source.id }
                    : { jobId: job.id, messageId: source.id },
                result: 'SUCCESS',
              },
              tx,
            );
          }
          await remember(job);
          return job;
        },
      );
    } catch (error) {
      // The authorship refusal is the REVIEW permission's denial: audited as such.
      await recordMutationDenial(
        this.mutationDeps(),
        scope,
        actor,
        SUPPORT_KNOWLEDGE_REVIEW_PERMISSION,
        denial,
        error,
      );
      throw error;
    }
  }

  /**
   * Enqueues the job for `reply` unless a bound refuses it. `EXISTS`: the reply already has a
   * job. `CONVERSATION` / `TENANT`: a window is full.
   *
   * Counted under the tenant's learning-enqueue lock, taken first in the caller's transaction
   * (PR #203 review, finding 3): without it, two proposals racing on one conversation both
   * counted zero and both enqueued, and N racing past the hourly cap all passed. The second
   * waits for the first to commit, and its count — a new statement under READ COMMITTED —
   * sees the first one's job.
   */
  private async enqueue(
    scope: ScopeContext,
    input: {
      readonly source: LearningSource;
      readonly trigger: SupportLearningJobTrigger;
      readonly adminId: string | null;
      readonly now: Date;
    },
    tx: unknown,
  ): Promise<'QUEUED' | 'EXISTS' | 'CONVERSATION' | 'TENANT'> {
    await this.deps.repository.lockLearningEnqueue(scope, tx);
    const key = keyOf(input.source);
    if ((await this.deps.repository.findJobByKey(scope, key, tx)) !== null) return 'EXISTS';
    const windowStart = new Date(
      input.now.getTime() - SUPPORT_LEARNING_CONVERSATION_WINDOW_HOURS * 3_600_000,
    );
    if (
      (await this.deps.repository.countJobsSince(
        scope,
        windowStart,
        input.source.conversationId,
        tx,
      )) > 0
    ) {
      return 'CONVERSATION';
    }
    const hourStart = new Date(input.now.getTime() - 3_600_000);
    if (
      (await this.deps.repository.countJobsSince(scope, hourStart, null, tx)) >=
      SUPPORT_LEARNING_MAX_JOBS_PER_HOUR
    ) {
      return 'TENANT';
    }
    const inserted = await this.deps.repository.insertJob(
      scope,
      {
        id: this.deps.ids.uuid(),
        conversationId: input.source.conversationId,
        sourceOutboundId: input.source.kind === 'OUTBOUND' ? input.source.id : null,
        sourceMessageId: input.source.kind === 'MESSAGE' ? input.source.id : null,
        trigger: input.trigger,
        requestedByAdminId: input.adminId,
        idempotencyKey: key,
        now: input.now,
      },
      tx,
    );
    return inserted ? 'QUEUED' : 'EXISTS';
  }

  // --- the assistant role ----------------------------------------------------------

  /** One pass over due learning jobs. Called by the `assistant` role's loop. */
  async runDue(
    scope: ScopeContext,
    input: {
      readonly now: Date;
      readonly leaseUntil: Date;
      readonly limit: number;
      readonly stop?: AbortSignal;
    },
  ): Promise<Record<string, number>> {
    const interrupted = () => input.stop?.aborted === true || assistantDispatchEnded();
    if (interrupted()) return {};
    // Claimed in a transaction that checks scope activity (docs/conventions.md, "Refusing is
    // not ending"): a stopped tenant's learning jobs are not leased, counted or produced, and
    // are left exactly as they are.
    const claimed = await this.deps.uow.run(scope, async (tx) => {
      if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx)) || interrupted()) return [];
      return this.deps.repository.claimDue(scope, input.now, input.leaseUntil, input.limit, tx);
    });
    const counts: Record<string, number> = {};
    for (const job of claimed) {
      let outcome: LearningRunResult = 'gone';
      try {
        if (!interrupted()) {
          outcome =
            job.attempts > SUPPORT_LEARNING_MAX_ATTEMPTS
              ? await this.finish(scope, job, 'FAILED', 'attempts_exhausted')
              : await this.produce(scope, job);
        }
      } catch (error) {
        if (!(error instanceof JobGone) && !interrupted()) throw error;
      } finally {
        if (interrupted()) {
          await this.deps.uow.run(scope, async (tx) => {
            if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) return;
            await this.deps.repository.releaseInterruptedLearningClaim(scope, job, tx);
          });
        }
      }
      const label = `learning_${outcome}`;
      counts[label] = (counts[label] ?? 0) + 1;
    }
    return counts;
  }

  /** Purges the text of candidates never approved, after the retention. */
  async purge(scope: ScopeContext, now: Date): Promise<number> {
    const cutoff = new Date(now.getTime() - SUPPORT_LEARNING_TEXT_RETENTION_DAYS * 86_400_000);
    return this.deps.uow.run(scope, async (tx) => {
      // A stopped tenant is a pass that did nothing, retention included.
      if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) return 0;
      return this.deps.repository.purgeCandidateText(scope, cutoff, now, 500, tx);
    });
  }

  /**
   * Produces one job, OUTSIDE any transaction (the provider call can take a minute). Returns
   * the outcome recorded, or `gone` when the job was resolved elsewhere meanwhile.
   */
  async produce(scope: ScopeContext, job: LearningJobRecord): Promise<LearningRunResult> {
    if (isSystemContext(scope)) {
      throw errors.internal('support_ai.scope', 'Support learning needs a tenant scope.');
    }
    if (assistantDispatchEnded()) return 'gone';
    // Inbound delivery takes this same lock before linking a customer and writing their message.
    // Capture the source and transcript while the identity they belong to cannot change.
    const reference: LearningSourceRefInput =
      job.sourceMessageId !== null
        ? { kind: 'MESSAGE', id: job.sourceMessageId }
        : { kind: 'OUTBOUND', id: job.sourceOutboundId ?? '' };
    const snapshot = await this.deps.uow.run(scope, async (tx) => {
      if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) return 'inactive' as const;
      const { config } = await this.deps.configs.get(scope, tx);
      if (config.mode === 'OFF') return 'dropped_mode' as const;
      const conversation = await this.deps.conversations.lockById(scope, job.conversationId, tx);
      if (conversation === null) return 'dropped_source' as const;
      const reply = await this.loadSource(scope, conversation.id, reference, tx);
      if (reply === null) return 'dropped_source' as const;
      const transcript = await readSupportTranscript(
        this.deps,
        scope,
        conversation.id,
        undefined,
        tx,
      );
      return { reply, transcript, customerId: conversation.customerId };
    });
    if (assistantDispatchEnded()) return 'gone';
    if (snapshot === 'inactive') return snapshot;
    if (typeof snapshot === 'string') return this.finish(scope, job, 'DONE', snapshot);
    const { reply, transcript, customerId } = snapshot;
    // Incident updates belong to the incident service. A transient answer must never be
    // extracted as a reusable solution, including on an automatic handback.
    if (transientLesson(reply.text)) return this.finish(scope, job, 'DONE', 'declined');
    const protectedValues = await this.deps.privacy.protectedValuesForCustomer(scope, customerId);
    const validateSource = async (tx: TransactionScope) => {
      const current = await this.deps.conversations.lockById(scope, job.conversationId, tx);
      if (current === null || current.customerId !== customerId) return false;
      const source = await this.loadSource(scope, current.id, reference, tx);
      return (
        source?.text === reply.text &&
        source.authorAdminId === reply.authorAdminId &&
        source.assisted === reply.assisted
      );
    };
    const message = learningUserMessage({
      transcript: transcript.map((line) => ({
        side: line.origin === 'INBOUND' ? 'customer' : 'support',
        text: line.text,
      })),
      reply: reply.text,
    });
    const result = await this.deps.chain.generate(scope, {
      protectedValues: () => protectedValues,
      recheckAutoJob: (authorize) =>
        this.deps.uow.run(scope, async (tx) => {
          if (assistantDispatchEnded()) return 'GONE';
          if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) return 'INACTIVE';
          if (!(await validateSource(tx))) return 'GONE';
          const expiresAt = await this.deps.repository.lockLearningClaim(scope, job, tx);
          if (expiresAt === null || expiresAt <= this.deps.clock.now()) return 'GONE';
          const stop = await authorize?.(tx);
          if (stop != null) return stop;
          if (!(await assistantDispatchCanWrite(tx))) return 'GONE';
          return expiresAt <= this.deps.clock.now() ? 'GONE' : null;
        }),
      operation: 'LEARNING_EXTRACT',
      conversationId: job.conversationId,
      request: {
        system: learningSystemPrompt(),
        messages: [{ role: 'user', text: message.text }],
        jsonSchema: SUPPORT_LEARNING_EXTRACTION_JSON_SCHEMA,
        schemaName: 'support_learning_candidate',
        maxOutputTokens: 3_000,
      },
    });
    if (result.autoJobStop === 'INACTIVE') return 'inactive';
    if (result.autoJobStop === 'GONE') return 'gone';
    if (result.outcome.outcome !== 'OK' || result.step === null) {
      const invalid =
        result.outcome.outcome === 'INVALID_OUTPUT' ||
        result.outcome.outcome === 'REFUSED_BY_PROVIDER';
      return this.finish(scope, job, 'FAILED', invalid ? 'output_invalid' : 'ai_unavailable');
    }
    const parsed = supportLearningExtractionSchema.safeParse(result.outcome.output);
    if (!parsed.success) return this.finish(scope, job, 'FAILED', 'output_invalid');
    const proposal = parsed.data;
    if (proposal.proposal === 'NONE') return this.finish(scope, job, 'DONE', 'declined');

    if ([proposal.title, proposal.body, ...proposal.tags, proposal.rationale].some(transientLesson))
      return this.finish(scope, job, 'DONE', 'declined');
    // The second scrub: over everything the model wrote, the rationale included.
    const redact = (value: string) => {
      const text = value.trim();
      const screened = screenProviderText(text, protectedValues);
      // Provider normalization is for detection. Keep the approved Persian rendering intact.
      return screened.detected ? screened : scrubSensitive(text);
    };
    const title = redact(proposal.title);
    const bodyText = redact(proposal.body);
    const rationale = redact(proposal.rationale);
    const tags = proposal.tags.map(redact);
    const kinds = [
      ...new Set([
        ...title.kinds,
        ...bodyText.kinds,
        ...rationale.kinds,
        ...tags.flatMap((tag) => tag.kinds),
      ]),
    ];
    const normalizedTitle = normalizeTitle(title.text);
    if (normalizedTitle.length === 0) return this.finish(scope, job, 'FAILED', 'output_invalid');

    const at = this.deps.clock.now().toISOString();
    const source: LearningSourceRef =
      reply.kind === 'OUTBOUND'
        ? { conversationId: job.conversationId, outboundId: reply.id, at }
        : { conversationId: job.conversationId, messageId: reply.id, at };
    const rejected = kinds.length > 0;
    const recent = rejected
      ? []
      : await this.deps.repository.recentDedupeCandidates(scope, SUPPORT_LEARNING_DEDUPE_WINDOW);
    // Phase 4 PR-2: a merge only into a PENDING candidate. The same lesson APPROVED before makes
    // this one «جایگزین پاسخ تأییدشده» — a new candidate naming the article it would replace —
    // and a REJECTED one is never matched (the reviewer's decision was about that text).
    const pending = recent.filter((row) => row.state === 'PENDING');
    const titleDuplicate = findDuplicate(titleKeys(title.text), pending);
    const approvedTwin =
      titleDuplicate === null
        ? findDuplicate(
            titleKeys(title.text),
            recent.filter((row) => row.state === 'APPROVED' && row.articleId !== null),
          )
        : null;
    // Preserve case, punctuation, words and ordering. Lexical overlap is reviewer advice only.
    const bodyKey = bodyText.text.normalize('NFC').trim();
    const bodyDuplicate =
      titleDuplicate === null && approvedTwin === null && bodyKey.length > 0
        ? pending.find(
            (row) =>
              row.category === proposal.category && row.body?.normalize('NFC').trim() === bodyKey,
          )
        : undefined;
    const duplicateId = titleDuplicate?.id ?? bodyDuplicate?.id ?? null;
    const replaces =
      approvedTwin === null || approvedTwin.articleId === null
        ? null
        : await this.replaceableArticle(scope, approvedTwin.articleId);
    try {
      return await this.deps.uow.run(scope, async (tx) => {
        const now = this.deps.clock.now();
        // Refusing is not ending (docs/conventions.md): a tenant stopped during the call
        // writes nothing, and its job is left QUEUED under its lease.
        if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) return 'inactive';
        if (!(await validateSource(tx))) return 'gone';
        const expiry = await this.deps.repository.lockLearningClaim(scope, job, tx);
        if (expiry === null || expiry <= this.deps.clock.now()) return 'gone';
        let replacesNow = replaces;
        if (duplicateId !== null) {
          // Review of PR #367: the merge is conditional on the candidate still being PENDING.
          const expectedBody =
            bodyDuplicate?.body == null
              ? undefined
              : {
                  body: bodyDuplicate.body,
                  cutoff: new Date(
                    now.getTime() - SUPPORT_LEARNING_TEXT_RETENTION_DAYS * 86_400_000,
                  ),
                };
          if (
            await this.deps.repository.mergeSource(
              scope,
              duplicateId,
              source,
              now,
              tx,
              expectedBody,
            )
          ) {
            return this.finishIn(scope, job.id, 'DONE', 'merged', duplicateId, now, tx);
          }
          // Only the existing title-based review path can propose replacing a published article.
          if (titleDuplicate !== null) {
            const decided = await this.deps.repository.findCandidate(scope, duplicateId, tx);
            replacesNow =
              decided !== null && decided.state === 'APPROVED' && decided.articleId !== null
                ? await this.replaceableArticle(scope, decided.articleId, tx)
                : null;
          }
        }
        const related = rejected
          ? null
          : learningComparison(
              { body: bodyText.text, category: proposal.category },
              (
                await this.deps.repository.listArticles(
                  scope,
                  { state: 'APPROVED' },
                  SUPPORT_KNOWLEDGE_LIMITS.articles,
                  tx,
                )
              ).filter((article) => article.enabled),
            );
        const inserted = await this.deps.repository.insertCandidate(
          scope,
          {
            id: this.deps.ids.uuid(),
            state: rejected ? 'REJECTED' : 'PENDING',
            title: title.text.slice(0, 200),
            normalizedTitle,
            body: bodyText.text.slice(0, 4000),
            category: proposal.category,
            tags: tags.map((tag) => tag.text.slice(0, 32)).filter((tag) => tag.length > 0),
            rationale: rationale.text.slice(0, 600),
            confidence: proposal.confidence,
            rejectReason: rejected ? 'SENSITIVE_CONTENT' : null,
            sensitiveKinds: kinds,
            source,
            jobId: job.id,
            provider: result.step?.provider ?? null,
            model: result.outcome.outcome === 'OK' ? result.outcome.model : null,
            replacesArticleId: rejected ? null : replacesNow,
            relatedArticleId: related?.articleId ?? null,
            contradictionFlag: related?.differentApp === true || related?.differentSteps === true,
            assisted: reply.assisted,
            now,
          },
          tx,
        );
        if (inserted === null) {
          // The exact title was taken between the read and the write: merge into that one.
          const existing = await this.deps.repository.findByNormalizedTitle(
            scope,
            normalizedTitle,
            tx,
          );
          if (
            existing === null ||
            !(await this.deps.repository.mergeSource(scope, existing.id, source, now, tx))
          ) {
            throw new Error('A candidate title conflicted with no PENDING row.');
          }
          return this.finishIn(scope, job.id, 'DONE', 'merged', existing.id, now, tx);
        }
        return this.finishIn(
          scope,
          job.id,
          'DONE',
          rejected ? 'auto_rejected' : 'candidate_created',
          inserted.id,
          now,
          tx,
        );
      });
    } catch (error) {
      if (error instanceof JobGone) return 'gone';
      throw error;
    }
  }

  /**
   * Phase 4 PR-2: the article a re-proposed lesson may replace — only a LEARNED article still
   * APPROVED. A retired one, or one a person rewrote as MANUAL, is not replaced: the lesson is
   * then an ordinary new candidate.
   */
  private async replaceableArticle(
    scope: ScopeContext,
    articleId: string,
    tx?: unknown,
  ): Promise<string | null> {
    const article = await this.deps.repository.findArticle(scope, articleId, tx);
    return article !== null && article.source === 'LEARNED' && article.state === 'APPROVED'
      ? article.id
      : null;
  }

  private async finishIn(
    scope: ScopeContext,
    jobId: string,
    state: 'DONE' | 'FAILED',
    outcome: SupportLearningJobOutcome,
    candidateId: string | null,
    now: Date,
    tx: TransactionScope,
  ): Promise<SupportLearningJobOutcome> {
    const ok = await this.deps.repository.finishJob(
      scope,
      jobId,
      { state, outcome, candidateId, now },
      tx,
    );
    // Someone else resolved it: roll back whatever this transaction wrote.
    if (!ok || !(await assistantDispatchCanWrite(tx))) throw new JobGone();
    return outcome;
  }

  private async finish(
    scope: ScopeContext,
    job: LearningJobRecord,
    state: 'DONE' | 'FAILED',
    outcome: SupportLearningJobOutcome,
  ): Promise<LearningRunResult> {
    // Every write checks scope activity in its own transaction; a stopped tenant's job is left
    // as it is.
    return this.deps.uow.run(scope, async (tx) => {
      if (assistantDispatchEnded()) return 'gone';
      if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) return 'inactive';
      const expiry = await this.deps.repository.lockLearningClaim(scope, job, tx);
      if (expiry === null || expiry <= this.deps.clock.now()) return 'gone';
      const ok = await this.deps.repository.finishJob(
        scope,
        job.id,
        { state, outcome, now: this.deps.clock.now() },
        tx,
      );
      if (!(await assistantDispatchCanWrite(tx))) throw new JobGone();
      return ok ? outcome : 'gone';
    });
  }

  /**
   * The source a lesson may be learned from, read by the tenant and the conversation, or null
   * when it is not eligible: a delivered reply an operator wrote (`isEligibleReply`), or a
   * message the owner typed (`isEligibleOwnerMessage`). A customer's message is never one.
   */
  private async loadSource(
    scope: ScopeContext,
    conversationId: string,
    ref: LearningSourceRefInput,
    tx?: unknown,
  ): Promise<LearningSource | null> {
    if (ref.kind === 'OUTBOUND') {
      const reply = await this.deps.outbound.findById(scope, ref.id, tx);
      return reply === null || !isEligibleReply(reply, conversationId) ? null : replySource(reply);
    }
    const message = await this.deps.messages.findById(scope, conversationId, ref.id, tx);
    if (message === null || !isEligibleOwnerMessage(message, conversationId)) return null;
    return {
      kind: 'MESSAGE',
      id: message.id,
      conversationId: message.conversationId,
      text: message.text ?? '',
      authorAdminId: null,
      assisted: false,
    };
  }

  private mutationDeps() {
    return {
      uow: this.deps.uow,
      guard: this.deps.guard,
      audit: this.deps.audit,
      opsLog: this.deps.opsLog,
      sessions: this.deps.sessions,
      clock: this.deps.clock,
    };
  }
}
