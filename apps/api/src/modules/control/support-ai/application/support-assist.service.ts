import type { SupportAiDecision, TemplateKey } from '@nexa/contracts';
import type { SupportCare } from '../../../commerce/support-context/application/support-context.builder.js';
import {
  assistantDispatchCanWrite,
  assistantDispatchEnded,
} from './support-ai-attempt-capacity.js';
import {
  SUPPORT_AI_DECISION_JSON_SCHEMA,
  SUPPORT_AI_DRAFT_RETENTION_DAYS,
  SUPPORT_AI_DRAFT_UNCLAIMED_SECONDS,
  errors,
  PLATFORM_ERROR_CODES,
  supportAiDraftSendRequestSchema,
  type ActorContext,
  type AuditWriter,
  type Clock,
  type IdGenerator,
  type OperationalEventRecorder,
  type PermissionKey,
  type ScopeContext,
  type SupportAiFailureClass,
  type SupportAiFailureDiagnostic,
  type SupportAiImageSkipReason,
  type SupportAiJobKind,
  type SupportKnowledgeVersionRef,
  type SupportKnowledgeRevisionRef,
  type UnitOfWork,
} from '@nexa/contracts';
import type { PermissionGuard } from '../../../platform/access/application/permission-guard.js';
import {
  recordMutationDenial,
  runAuthorizedMutation,
} from '../../../platform/access/application/authorized-mutation.js';
import type { SessionRepository } from '../../../platform/identity/application/ports.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import { hashRequest } from '../../../platform/idempotency/infrastructure/drizzle-idempotency-store.js';
import type { BusinessConversationService } from '../../../commerce/business-chats/application/business-conversation.service.js';
import type { KnowledgeArticleFact } from '../../../commerce/support-context/application/ports.js';
import type {
  BusinessConversationRepository,
  BusinessMessageRepository,
  BusinessOutboundRepository,
} from '../../../commerce/business-chats/application/ports.js';
import type { AutoContextFlags } from '../domain/auto-reply-guards.js';
import {
  promptWindow,
  supportSystemPrompt,
  transcriptMessages,
  type TranscriptImage,
  type TranscriptLine,
} from '../domain/prompt.js';
import { planVision } from '../domain/vision.js';
import {
  assertsNetworkHealth,
  containsProviderPrivacyMarker,
  type OutputPriceFamily,
} from '../domain/output-policy.js';
import type { SupportTranscriptLine } from '../domain/transcript.js';
import {
  decisionOutputTokens,
  parseSupportDecision,
  type DecisionParse,
} from '../domain/decision.js';
import type {
  DrizzleSupportAiConfigRepository,
  DrizzleSupportAiRunRecorder,
} from '../infrastructure/drizzle-support-ai.repository.js';
import type {
  DrizzleSupportAiJobRepository,
  SupportAiJobRecord,
} from '../infrastructure/drizzle-support-ai-job.repository.js';
import {
  chainFailureClass,
  type SupportAiChain,
  type SupportAiVisionVariant,
} from './support-ai-chain.js';
import type { SupportImageSource } from './ports.js';
import { readSupportTranscript } from './support-transcript.js';
import { withKnowledgeCounts, type KnowledgeCounts } from './knowledge-telemetry.js';

/** TB6: one customer image fetched for this request, and its size (telemetry). */
interface LoadedImage {
  readonly image: TranscriptImage;
  readonly byteSize: number;
}

export const SUPPORT_AI_ASSIST_PERMISSION = 'support_ai.assist' satisfies PermissionKey;
export const SUPPORT_AI_ASSIST_SEND_PERMISSION = 'business_chats.reply' satisfies PermissionKey;

export const SUPPORT_ASSIST_ERROR_CODES = {
  OFF: 'support_ai.off',
  NOT_FOUND: 'support_ai.draft_not_found',
  NOT_READY: 'support_ai.draft_not_ready',
} as const;

/**
 * The NEXA facts a draft is grounded on (TB3), behind a port. `aliases` maps the payload's
 * aliases (`S1`, `P2`, …) to the short label an operator reads; a decision citing an alias the
 * payload did not contain has its citation dropped and recorded, never trusted.
 */
export interface SupportContextSource {
  build(
    scope: ScopeContext,
    customerId: string | null,
    /**
     * What chooses the knowledge sent. A8: the conversation and its transcript, from which the
     * source builds the weighted query (`knowledgeQueryFor`); `query` alone is the D2 form, the
     * customer's latest words.
     */
    options?: {
      readonly query?: string | null;
      readonly previewArticles?: readonly KnowledgeArticleFact[];
      readonly assist?: boolean;
      readonly conversationId?: string;
      readonly transcript?: readonly SupportTranscriptLine[];
    },
  ): Promise<{
    readonly json: string;
    /** Live, tenant-scoped values for destructive redaction in the provider boundary. */
    readonly protectedValues?: () => readonly string[];
    /** The FACT aliases (`S…`, `O…`, `P…`) — the only ones a fact ref may name. */
    readonly aliases: ReadonlyMap<string, string>;
    /**
     * The knowledge aliases (`K…`) and the label an operator reads for each. Kept apart from
     * `aliases`: a knowledge entry is not an account fact. The automatic reply's grounding guard
     * reads both, each against its own list: a `factRefs` alias must be in `aliases`, a
     * `knowledgeRefs` alias in these (hotfix 2026-10-06).
     */
    readonly knowledgeAliases?: ReadonlyMap<string, string>;
    readonly incidentSnapshot?: unknown;
    readonly incidentReply?: SupportAiDecision;
    readonly incidentTemplate?: TemplateKey | null;
    /** What confirmed incidents and instructions decide before a model is asked. */
    readonly care?: SupportCare;
    readonly knowledgeStillCurrent?: (tx?: TransactionScope) => Promise<boolean>;
    readonly knowledgeVersions?: readonly SupportKnowledgeVersionRef[];
    readonly knowledgeArticleRevisions?: readonly SupportKnowledgeRevisionRef[];
    readonly knowledgeRevisionsByAlias?: ReadonlyMap<string, SupportKnowledgeRevisionRef>;
    readonly includesReviewDueKnowledge?: boolean;
    /** Phase 4 PR-1: the service aliases (`S…`) whose service is UNRECONCILED. */
    readonly unreconciledAliases?: ReadonlySet<string>;
    readonly linked: boolean;
    /** TB7: the payload's flags, which the automatic-reply guards read. */
    readonly flags: AutoContextFlags;
    /** D2 telemetry: knowledge entries sent, and how many there were to choose from. */
    readonly knowledge?: KnowledgeCounts;
    /**
     * Phase 4 PR-2: the live price family of THIS payload (`livePriceFamily`) — the amounts the
     * output validator lets a reply quote. Absent: only the payload's own numbers are allowed.
     */
    readonly priceFamily?: OutputPriceFamily;
    /**
     * Phase 4 PR-3: alias → row id for the services (`S…`) and catalogue plans (`C…`) the payload
     * SHOWED, server-side only. A tool's target is resolved here and nowhere else; absent, every
     * target is refused.
     */
    readonly references?: {
      readonly services: ReadonlyMap<string, string>;
      readonly catalogue: ReadonlyMap<string, string>;
    };
  }>;
}

/** What `produce` did with a claimed job. `INACTIVE`: the scope stopped; nothing was written. */
class DispatchEnded extends Error {}

export type SupportAssistProduceResult = 'READY' | 'FAILED' | 'GONE' | 'INACTIVE';

/** TB6: the per-image outcome rows of one request, written inside the result's transaction. */
type ImageWrite = (now: Date, tx: TransactionScope) => Promise<void>;

/**
 * D3 — a draft's knowledge citations as the operator reads them: each `K…` the payload carried,
 * by its title, once, in the order cited. A citation the payload did not carry is dropped — it
 * is not evidence of anything — and a source with no knowledge aliases resolves nothing.
 */
export function resolveKnowledgeLabels(
  refs: readonly string[],
  aliases: ReadonlyMap<string, string> | undefined,
): string[] {
  if (aliases === undefined) return [];
  const labels: string[] = [];
  for (const ref of refs) {
    const label = aliases.get(ref);
    if (label !== undefined && !labels.includes(label)) labels.push(label);
  }
  return labels;
}

/** The instant before which a QUEUED job with no live lease counts as unclaimed. */
export function unclaimedCutoff(now: Date): Date {
  return new Date(now.getTime() - SUPPORT_AI_DRAFT_UNCLAIMED_SECONDS * 1_000);
}

/** A job as the operator reads it: why it failed, and whether its reply is over the limit. */
export type SupportAiDraftRecord = SupportAiJobRecord & {
  readonly failure: SupportAiFailureDiagnostic | null;
  readonly replyOverLimit: boolean;
};

/**
 * A job's failure as an operator reads it: its class and, when a provider was called, the
 * deciding call's safe telemetry. Null when the AI was not the reason (no class).
 */
export function failureDiagnosticOf(
  failureClass: SupportAiFailureClass | null,
  run: Awaited<ReturnType<DrizzleSupportAiRunRecorder['lastForJobs']>> extends ReadonlyMap<
    string,
    infer R
  >
    ? R | undefined
    : never,
): SupportAiFailureDiagnostic | null {
  if (failureClass === null) return null;
  if (run === undefined) {
    return {
      failureClass,
      operation: null,
      provider: null,
      model: null,
      attemptIndex: null,
      outcome: null,
      httpStatus: null,
      providerErrorCode: null,
      providerErrorType: null,
      providerErrorParam: null,
      issuePath: null,
      issueCode: null,
      latencyMs: null,
      inputTokens: null,
      outputTokens: null,
      at: null,
    };
  }
  return { ...run, failureClass };
}

export interface SupportAssistServiceDeps {
  readonly jobs: DrizzleSupportAiJobRepository;
  /** The deciding provider call of each failed draft (`support_ai_runs.job_id`). */
  readonly runs: Pick<DrizzleSupportAiRunRecorder, 'lastForJobs'>;
  readonly configs: Pick<DrizzleSupportAiConfigRepository, 'get'>;
  readonly chain: Pick<SupportAiChain, 'generate' | 'customerVisionStepConfigured'>;
  /** TB6: the one way a customer's image is read (tenant-scoped, bounded, sniffed). */
  readonly images: SupportImageSource;
  readonly context: SupportContextSource;
  readonly conversations: Pick<BusinessConversationRepository, 'findById' | 'lockById'>;
  readonly messages: Pick<BusinessMessageRepository, 'recent'>;
  /** D7: NEXA's delivered replies, which the transcript carries whether or not they echoed. */
  readonly outbound: Pick<BusinessOutboundRepository, 'deliveredSince'>;
  readonly draftSourcesCurrent?: (
    scope: ScopeContext,
    draft: SupportAiJobRecord,
    customerId: string | null,
    tx: TransactionScope,
  ) => Promise<boolean>;
  readonly sender: Pick<BusinessConversationService, 'enqueueHumanSend'>;
  readonly guard: PermissionGuard;
  readonly uow: UnitOfWork<TransactionScope>;
  readonly audit: AuditWriter;
  readonly opsLog: OperationalEventRecorder;
  readonly sessions: SessionRepository;
  readonly scopeActivity: ScopeActivityReader;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly purgeTroubleshooting?: (
    scope: ScopeContext,
    cutoff: Date,
    tx: TransactionScope,
  ) => Promise<number>;
  readonly purgePaymentChoices?: (
    scope: ScopeContext,
    now: Date,
    tx: TransactionScope,
  ) => Promise<void>;
  readonly purgeImageReviews?: (
    scope: ScopeContext,
    now: Date,
    tx: TransactionScope,
  ) => Promise<void>;
}

/**
 * TB5 — Assist Mode (program §16, §35): the AI drafts, a person decides.
 *
 * - An operator with `support_ai.assist` requests a draft for a conversation. A newer request
 *   discards the older open draft.
 * - The `assistant` role produces it: transcript (bounded) + NEXA facts (TB3, allowlisted) +
 *   the fixed policy → the provider chain (TB4) → a decision validated by zod. An invalid one
 *   is a FAILED draft, never shown as advice.
 * - Nothing is sent by the AI. Sending is the operator's act (`business_chats.reply`), through
 *   the ordinary outbound lane as an `ASSIST` row — which is itself a human signal, so the
 *   conversation is the operator's from that moment (TB0 review F7).
 */
export class SupportAssistService {
  constructor(private readonly deps: SupportAssistServiceDeps) {}

  async request(
    scope: ScopeContext,
    actor: ActorContext,
    input: { readonly conversationId: string; readonly idempotencyKey: string },
  ): Promise<SupportAiJobRecord> {
    const adminId = this.adminIdOf(actor);
    const denial = {
      action: 'support_ai.draft.request',
      entityType: 'BusinessConversation',
      entityId: input.conversationId,
    };
    await this.authorize(scope, actor, SUPPORT_AI_ASSIST_PERMISSION, denial);
    const key = `${actor.surface}:${adminId}:${input.idempotencyKey}`;
    // The key is bound to what it asked for (PR #200 review, finding 5): the same key with a
    // different conversation is refused, never answered with the first conversation's job.
    const requestHash = hashRequest({
      command: 'support_ai.draft.request',
      conversationId: input.conversationId,
    });
    const existing = await this.deps.jobs.findByIdempotencyKey(scope, key);
    if (existing !== null) return this.replayOf(existing, requestHash);
    const { config } = await this.deps.configs.get(scope);
    if (config.mode === 'OFF') {
      throw errors.conflict(
        SUPPORT_ASSIST_ERROR_CODES.OFF,
        'The support AI is off for this installation.',
      );
    }
    return runAuthorizedMutation(
      this.mutationDeps(),
      scope,
      actor,
      SUPPORT_AI_ASSIST_PERMISSION,
      denial,
      async (tx) => {
        await this.assertScopeActive(scope, tx);
        const raced = await this.deps.jobs.findByIdempotencyKey(scope, key, tx);
        if (raced !== null) return this.replayOf(raced, requestHash);
        const conversation = await this.deps.conversations.findById(
          scope,
          input.conversationId,
          tx,
        );
        if (conversation === null)
          throw errors.notFound('business_chats.not_found', 'No such business conversation.');
        const now = this.deps.clock.now();
        // An older draft nothing claimed is FAILED as such, not merely replaced.
        await this.deps.jobs.failUnclaimed(scope, conversation.id, unclaimedCutoff(now), now, tx);
        await this.deps.jobs.discardOpen(scope, conversation.id, now, tx);
        const job = await this.deps.jobs.insert(
          scope,
          {
            id: this.deps.ids.uuid(),
            kind: 'ASSIST_DRAFT',
            conversationId: conversation.id,
            requestedByAdminId: adminId,
            idempotencyKey: key,
            requestHash,
            now,
          },
          tx,
        );
        await this.deps.audit.record(
          scope,
          actor,
          {
            action: 'support_ai.draft.request',
            entityType: 'BusinessConversation',
            entityId: conversation.id,
            before: null,
            after: { jobId: job.id },
            result: 'SUCCESS',
          },
          tx,
        );
        return job;
      },
    );
  }

  async drafts(
    scope: ScopeContext,
    actor: ActorContext,
    conversationId: string,
  ): Promise<readonly SupportAiDraftRecord[]> {
    await this.deps.guard.check(scope, actor, SUPPORT_AI_ASSIST_PERMISSION);
    // The server decides when a draft has waited too long (PR #200 review, finding 6): with the
    // `assistant` role down nothing ever claims it, and the screen polls a QUEUED draft and
    // keeps re-request disabled. Bookkeeping on the job's own row, under the activity check: a
    // stopped scope's drafts are read, never written.
    await this.deps.uow.run(scope, async (tx) => {
      if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) return;
      const now = this.deps.clock.now();
      await this.deps.jobs.failUnclaimed(scope, conversationId, unclaimedCutoff(now), now, tx);
    });
    const [jobs, { config }] = await Promise.all([
      this.deps.jobs.recentForConversation(scope, conversationId, 5),
      this.deps.configs.get(scope),
    ]);
    return this.annotate(scope, jobs, config.maxOutputChars);
  }

  /**
   * The AI-failure diagnosis of each named job that has one — the conversation screen's
   * handoff list reads it beside `AI_OUTPUT_INVALID` / `AI_UNAVAILABLE`. A read of telemetry
   * the caller's own permission already covers (`business_chats.view`): classes and provider
   * identifiers, never text.
   */
  async failureDiagnostics(
    scope: ScopeContext,
    jobIds: readonly string[],
  ): Promise<ReadonlyMap<string, SupportAiFailureDiagnostic>> {
    const classes = await this.deps.jobs.failureClasses(scope, jobIds);
    const runs = await this.deps.runs.lastForJobs(scope, [...classes.keys()]);
    return new Map(
      [...classes].flatMap(([jobId, failureClass]) => {
        const diagnostic = failureDiagnosticOf(failureClass, runs.get(jobId));
        return diagnostic === null ? [] : [[jobId, diagnostic] as const];
      }),
    );
  }

  /** Each job with its failure diagnosis and its reply's length against the tenant's limit. */
  async annotate(
    scope: ScopeContext,
    jobs: readonly SupportAiJobRecord[],
    maxOutputChars?: number,
  ): Promise<readonly SupportAiDraftRecord[]> {
    const limit = maxOutputChars ?? (await this.deps.configs.get(scope)).config.maxOutputChars;
    const failed = jobs.filter((job) => job.failureClass !== null).map((job) => job.id);
    const runs = await this.deps.runs.lastForJobs(scope, failed);
    return jobs.map((job) => ({
      ...job,
      failure: failureDiagnosticOf(job.failureClass, runs.get(job.id)),
      replyOverLimit: job.suggestedReply !== null && job.suggestedReply.length > limit,
    }));
  }

  /**
   * Produces one draft. Called by the `assistant` role on a claimed job, OUTSIDE any
   * transaction (the provider call can take a minute). Returns what became of the job.
   *
   * The decision to CALL the provider is business work and checks scope activity in a
   * transaction first (docs/conventions.md, the third exception's last sentence): a stopped
   * tenant's transcript is never sent to a provider. The result is recorded in a transaction
   * that checks again, so a stop that lands during the call writes nothing. Either way an
   * inactive scope's job is left exactly as it is — QUEUED, under its lease — rather than
   * FAILED: a stopped scope takes no writes, ours included, and once it is started again the
   * job is claimed again or, if it waited too long, failed as unclaimed by the ordinary rule.
   */
  async produce(scope: ScopeContext, job: SupportAiJobRecord): Promise<SupportAssistProduceResult> {
    const active = await this.deps.uow.run(scope, (tx) =>
      this.deps.scopeActivity.scopeIsActive(scope, tx),
    );
    if (!active) return 'INACTIVE';
    const conversation = await this.deps.conversations.findById(scope, job.conversationId);
    if (conversation === null) return this.fail(scope, job, 'conversation.missing');
    const [{ config }, transcript] = await Promise.all([
      this.deps.configs.get(scope),
      readSupportTranscript(this.deps, scope, conversation.id),
    ]);
    const context = await this.deps.context.build(scope, conversation.customerId, {
      conversationId: conversation.id,
      transcript,
      assist: true,
    });

    const trigger = transcript.findLast((line) => line.origin === 'INBOUND');
    const incidentSnapshot = {
      ...(typeof context.incidentSnapshot === 'object' ? context.incidentSnapshot : {}),
      sourceId: trigger?.id ?? null,
      sourceVersion: trigger?.contentVersion ?? null,
    };
    /*
     * TB6 — vision. Which customer images may go with this request, fetched OUTSIDE any
     * transaction through the tenant-scoped source. Every image considered ends with exactly
     * one outcome row: PROCESSED only when the step that ANSWERED was given it.
     */
    const plan = planVision(transcript, {
      visionEnabled: config.visionEnabled,
      visionStepConfigured: await this.deps.chain.customerVisionStepConfigured(scope, config),
    });
    const skipped = new Map<string, SupportAiImageSkipReason>(plan.skipped);
    const loaded = new Map<string, LoadedImage>();
    for (const messageId of plan.fetch) {
      const contentVersion = transcript.find((line) => line.id === messageId)?.contentVersion;
      if (contentVersion === undefined) {
        skipped.set(messageId, 'NO_FILE_REFERENCE');
        continue;
      }
      const load = await this.deps.images.load(scope, {
        conversationId: conversation.id,
        messageId,
        contentVersion,
      });
      if (load.outcome === 'LOADED') {
        loaded.set(messageId, { image: load.image, byteSize: load.byteSize });
      } else {
        skipped.set(messageId, load.reason);
      }
    }
    const lines: TranscriptLine[] = transcript.map((m) => ({
      origin: m.origin,
      author: m.author,
      text: m.text,
      kind: m.kind,
      image: loaded.get(m.id)?.image ?? null,
    }));
    const turns = transcriptMessages(lines, { attachImages: false });
    if (turns.length === 0) return this.fail(scope, job, 'transcript.empty');
    // The CUSTOMER's images only: the business's own photos are never fetched, so they are not
    // images the draft failed to see (PR #201 review, N5).
    // The window the model is shown (A7, PR #236 review N6): the same one `planVision` reads.
    const imagesInWindow = promptWindow(transcript).filter(
      (m) => m.origin === 'INBOUND' && m.kind === 'PHOTO',
    ).length;

    /*
     * FAIL CLOSED (program §28): the customer's latest message is an image nobody could
     * process. No model is asked — one that cannot see the image would answer its caption, or
     * nothing, as though it had looked — and the draft is a HANDOFF that says why.
     */
    const latestImage = plan.latestInboundImageId;
    if (latestImage !== null && !loaded.has(latestImage)) {
      return this.unseenImageHandoff(
        scope,
        job,
        skipped.get(latestImage) ?? 'DOWNLOAD_FAILED',
        imagesInWindow,
        skipped,
        loaded,
        incidentSnapshot,
        conversation.controlEpoch,
      );
    }

    // Each step is given exactly the images it can see (PR #201 review, N3): the chain picks
    // them, and `render` attaches those and marks every other one unseen.
    const vision: SupportAiVisionVariant | null =
      loaded.size === 0
        ? null
        : {
            images: transcript.flatMap((m) => {
              const image = loaded.get(m.id)?.image;
              return image === undefined ? [] : [{ id: m.id, image }];
            }),
            requiredId: latestImage,
            render: (seen) =>
              transcriptMessages(
                transcript.map((m) => ({
                  origin: m.origin,
                  author: m.author,
                  text: m.text,
                  kind: m.kind,
                  image: seen.has(m.id) ? (loaded.get(m.id)?.image ?? null) : null,
                })),
                { attachImages: true },
              ),
          };
    // Assist's parse (`ASSIST`): a malformed citation is dropped and an over-long operator note
    // is cut (the draft is a suggestion a person reads), and a reply over the tenant's limit is shown with a warning rather than thrown away — the
    // operator edits it, and the send is bounded by the ordinary outbound limit.
    const parse = (output: unknown): DecisionParse => {
      const parsed = parseSupportDecision(output, { maxReplyChars: null, mode: 'ASSIST' });
      if (parsed.ok && containsProviderPrivacyMarker(parsed.decision.replyText)) {
        return {
          ok: false,
          failure: {
            failureClass: 'schema_invalid',
            issuePath: 'replyText',
            issueCode: 'privacy_marker',
          },
        };
      }
      return parsed;
    };
    const result = await this.deps.chain.generate(scope, {
      ...(context.protectedValues === undefined
        ? {}
        : { protectedValues: context.protectedValues }),
      ...(context.knowledgeStillCurrent === undefined
        ? {}
        : { knowledgeStillCurrent: context.knowledgeStillCurrent }),
      operation: 'ASSIST_DRAFT',
      conversationId: conversation.id,
      jobId: job.id,
      recheckAutoJob: (authorize) =>
        this.deps.uow.run(scope, async (tx) => {
          if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) return 'INACTIVE';
          const current = await this.deps.conversations.lockById(scope, conversation.id, tx);
          if (current === null || current.customerId !== conversation.customerId) return 'GONE';
          const expiresAt = await this.deps.jobs.lockDraftClaim(scope, job, tx);
          if (expiresAt === null || expiresAt <= this.deps.clock.now()) return 'GONE';
          const stop = await authorize?.(tx);
          if (stop != null) return stop;
          if (!(await assistantDispatchCanWrite(tx))) return 'GONE';
          return expiresAt <= this.deps.clock.now() ? 'GONE' : null;
        }),
      validate: (output) => {
        const parsed = parse(output);
        return parsed.ok ? null : parsed.failure;
      },
      request: {
        system: supportSystemPrompt({
          businessToneInstructions: config.toneInstructions,
          maxReplyChars: config.maxOutputChars,
          contextJson: context.json,
          identityLinked: context.linked,
          ...(context.includesReviewDueKnowledge === true
            ? { includesReviewDueKnowledge: true }
            : {}),
        }),
        messages: turns,
        jsonSchema: SUPPORT_AI_DECISION_JSON_SCHEMA,
        schemaName: 'support_decision',
        // The decision's own worst case at the tenant's limit (`decisionOutputTokens`).
        maxOutputTokens: decisionOutputTokens(config.maxOutputChars),
      },
      ...(vision === null ? {} : { vision }),
    });
    if (result.autoJobStop === 'GONE' || result.autoJobStop === 'INACTIVE')
      return result.autoJobStop;
    if (result.exhausted === 'NO_VISION_STEP') {
      return this.unseenImageHandoff(
        scope,
        job,
        'NO_VISION_CAPABILITY',
        imagesInWindow,
        skipped,
        loaded,
        incidentSnapshot,
        conversation.controlEpoch,
      );
    }
    const answered = result.outcome.outcome === 'OK' && result.step !== null;
    const seenIds = new Set(answered ? result.sight.seen : []);
    const seen = seenIds.size;
    // The per-image telemetry is written in the SAME transaction as the job's result, under
    // the same activity check: a scope stopped during the call records neither. A loaded image
    // is PROCESSED only when the step that ANSWERED was given it.
    // D2: the knowledge counts go with the job's result, in its transaction.
    const images = withKnowledgeCounts(
      this.deps.jobs,
      scope,
      job.id,
      context.knowledge,
      this.imageWriter(scope, job.id, skipped, loaded, (messageId) =>
        seenIds.has(messageId)
          ? null
          : answered
            ? (result.sight.unseen.get(messageId) ?? 'NO_VISION_CAPABILITY')
            : 'NOT_ANSWERED',
      ),
    );
    if (result.outcome.outcome !== 'OK' || result.step === null) {
      const failureClass = chainFailureClass(result);
      // An answer that is not a decision keeps its long-standing code; the CLASS says which.
      if (failureClass === 'schema_invalid' || failureClass === 'reply_too_long') {
        return this.fail(scope, job, 'decision.invalid', images, failureClass);
      }
      const code =
        result.exhausted ??
        ('code' in result.outcome ? result.outcome.code : result.outcome.outcome);
      return this.fail(scope, job, `chain.${code}`, images, failureClass);
    }
    // The chain validated already; this parse is the authority over what is recorded.
    const parsed = parse(result.outcome.output);
    if (!parsed.ok) {
      return this.fail(scope, job, 'decision.invalid', images, parsed.failure.failureClass);
    }
    const decision = parsed.decision;
    if ([decision.replyText, decision.summary, decision.intent].some(assertsNetworkHealth)) {
      return this.fail(scope, job, 'decision.invalid', images, 'refused');
    }
    // A citation the payload did not contain is dropped: it is not evidence of anything.
    const factLabels = decision.factRefs.flatMap((ref) => {
      const label = context.aliases.get(ref);
      return label === undefined ? [] : [label];
    });
    // D3: the knowledge it cited, by the entry's title, kept apart from the facts.
    const knowledgeLabels = resolveKnowledgeLabels(
      decision.knowledgeRefs,
      context.knowledgeAliases,
    );
    const step = result.step;
    const model = result.outcome.model;
    return this.record(
      scope,
      job,
      'READY',
      (now, tx) =>
        this.deps.jobs.markReady(
          scope,
          job.id,
          {
            decision,
            factLabels,
            incidentSnapshot,
            knowledgeVersions: context.knowledgeVersions,
            controlEpoch: conversation.controlEpoch,
            knowledgeLabels,
            reviewDueKnowledge: context.includesReviewDueKnowledge === true,
            provider: step.provider,
            model,
            imagesSeen: seen,
            imagesUnseen: Math.max(0, imagesInWindow - seen),
            now,
          },
          tx,
        ),
      images,
      conversation,
    );
  }

  /**
   * The `assistant` role's claim of the next due job, in a transaction that checks the scope
   * is accepting work: a stopped tenant's jobs are not leased, counted or produced.
   */
  async claimNext(
    scope: ScopeContext,
    now: Date,
    leaseUntil: Date,
    /** TB7: the kinds the caller can produce; an AUTO_DECISION job only with its producer. */
    kinds: readonly SupportAiJobKind[] = ['ASSIST_DRAFT'],
  ): Promise<SupportAiJobRecord | null> {
    return this.deps.uow.run(scope, async (tx) => {
      if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) return null;
      return this.deps.jobs.claimNext(scope, now, leaseUntil, kinds, tx);
    });
  }

  async releaseInterruptedClaim(scope: ScopeContext, job: SupportAiJobRecord): Promise<void> {
    if (job.claimedUntil == null) return;
    await this.deps.uow.run(scope, async (tx) => {
      if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) return;
      await this.deps.jobs.releaseLease(scope, job, null, this.deps.clock.now(), tx, true);
    });
  }

  async releaseFinishedClaim(scope: ScopeContext, job: SupportAiJobRecord): Promise<void> {
    await this.deps.uow.run(scope, async (tx) => {
      if (await this.deps.scopeActivity.scopeIsActive(scope, tx)) {
        await this.deps.jobs.releaseFinishedClaim(scope, job, tx);
      }
    });
  }

  /** A job claimed too many times without a result is failed rather than retried for ever. */
  abandon(scope: ScopeContext, job: SupportAiJobRecord): Promise<SupportAssistProduceResult> {
    return this.fail(scope, job, 'job.attempts_exhausted');
  }

  /** The draft text's retention: purged with the transcript, 30 days after the request. */
  async purgeExpired(scope: ScopeContext, now: Date): Promise<number> {
    const cutoff = new Date(now.getTime() - SUPPORT_AI_DRAFT_RETENTION_DAYS * 86_400_000);
    return this.deps.uow.run(scope, async (tx) => {
      // A stopped tenant is a pass that did nothing (the TB2 lane's rule, retention included).
      if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) return 0;
      await this.deps.purgeTroubleshooting?.(scope, cutoff, tx);
      await this.deps.purgePaymentChoices?.(scope, now, tx);
      await this.deps.purgeImageReviews?.(scope, now, tx);
      return this.deps.jobs.purgeText(scope, cutoff, now, 500, tx);
    });
  }

  private fail(
    scope: ScopeContext,
    job: SupportAiJobRecord,
    code: string,
    images?: ImageWrite,
    failureClass: SupportAiFailureClass | null = null,
  ): Promise<SupportAssistProduceResult> {
    return this.record(
      scope,
      job,
      'FAILED',
      (now, tx) => this.deps.jobs.markFailed(scope, job.id, code, now, tx, failureClass),
      images,
    );
  }

  /**
   * One result write, in a transaction that checks the scope is still accepting work. The
   * image telemetry follows ONLY a result that landed (PR #201 review, S1): `write` is a
   * conditional transition out of QUEUED, so a job discarded meanwhile, or produced by a second
   * replica after a lease takeover, gets no rows — exactly one writer ever records them.
   */
  private async record(
    scope: ScopeContext,
    job: SupportAiJobRecord,
    to: 'READY' | 'FAILED',
    write: (now: Date, tx: TransactionScope) => Promise<boolean>,
    images?: ImageWrite,
    source?: { readonly id: string; readonly customerId: string | null },
  ): Promise<SupportAssistProduceResult> {
    return this.deps.uow
      .run(scope, async (tx) => {
        if (assistantDispatchEnded()) return 'GONE';
        if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) return 'INACTIVE';
        if (source !== undefined) {
          const current = await this.deps.conversations.lockById(scope, source.id, tx);
          if (current === null || current.customerId !== source.customerId) return 'GONE';
        }
        const expiresAt = await this.deps.jobs.lockDraftClaim(scope, job, tx);
        const now = this.deps.clock.now();
        if (expiresAt === null || expiresAt <= now) return 'GONE';
        if (!(await write(now, tx))) return 'GONE';
        if (images !== undefined) await images(now, tx);
        if (!(await assistantDispatchCanWrite(tx))) throw new DispatchEnded();
        return to;
      })
      .catch((error: unknown) => {
        if (error instanceof DispatchEnded) return 'GONE';
        throw error;
      });
  }

  /** TB6: the fail-closed HANDOFF draft, and its telemetry, in one transaction. No model was asked. */
  private unseenImageHandoff(
    scope: ScopeContext,
    job: SupportAiJobRecord,
    reason: SupportAiImageSkipReason,
    imagesInWindow: number,
    skipped: ReadonlyMap<string, SupportAiImageSkipReason>,
    loaded: ReadonlyMap<string, LoadedImage>,
    incidentSnapshot: unknown,
    controlEpoch: number,
  ): Promise<SupportAssistProduceResult> {
    return this.record(
      scope,
      job,
      'READY',
      (now, tx) =>
        this.deps.jobs.markUnseenImageHandoff(
          scope,
          job.id,
          { reason, imagesUnseen: imagesInWindow, now, incidentSnapshot, controlEpoch },
          tx,
        ),
      this.imageWriter(scope, job.id, skipped, loaded, () => 'NOT_ANSWERED'),
    );
  }

  /**
   * TB6 telemetry: one row per customer image considered. A loaded image is PROCESSED only
   * when `loadedReason` gives null for it (the answering step was given it); otherwise it is
   * SKIPPED with that reason. Never a byte, a file id or a URL. Returned as a write for `record`, so the
   * rows commit with the job's result or not at all.
   */
  private imageWriter(
    scope: ScopeContext,
    jobId: string,
    skipped: ReadonlyMap<string, SupportAiImageSkipReason>,
    loaded: ReadonlyMap<string, LoadedImage>,
    loadedReason: (messageId: string) => SupportAiImageSkipReason | null,
  ): ImageWrite {
    const rows = [
      ...[...loaded].map(([messageId, { image, byteSize }]) => {
        const reason = loadedReason(messageId);
        return {
          id: this.deps.ids.uuid(),
          messageId,
          outcome: reason === null ? ('PROCESSED' as const) : ('SKIPPED' as const),
          reason,
          mediaType: image.mediaType,
          byteSize,
        };
      }),
      ...[...skipped].map(([messageId, reason]) => ({
        id: this.deps.ids.uuid(),
        messageId,
        outcome: 'SKIPPED' as const,
        reason,
        mediaType: null,
        byteSize: null,
      })),
    ];
    return (now, tx) => this.deps.jobs.recordImageOutcomes(scope, jobId, rows, now, tx);
  }

  /** The operator sends the draft — edited or not — as the business account. */
  async send(
    scope: ScopeContext,
    actor: ActorContext,
    draftId: string,
    body: unknown,
  ): Promise<{ readonly outboundId: string }> {
    const command = supportAiDraftSendRequestSchema.parse(body);
    await this.authorize(scope, actor, SUPPORT_AI_ASSIST_PERMISSION, {
      action: 'support_ai.draft.send',
      entityType: 'SupportAiJob',
      entityId: draftId,
    });
    const draft = await this.deps.jobs.findById(scope, draftId);
    // An automatic job is not a draft: nobody sends it by hand (TB7).
    if (draft === null || draft.kind !== 'ASSIST_DRAFT') throw this.notFound();
    // A courtesy, unlocked: a draft that plainly cannot be sent is refused before the lane is
    // asked. SENT passes, so a replay of the operator's key reaches the lane's own replay. The
    // DECISION is the conditional write inside the lane's transaction, below.
    if (draft.state !== 'READY' && draft.state !== 'SENT') throw this.notReady();
    // The ordinary operator send: `business_chats.reply`, the connection check, the human
    // signal and the lane. The draft moves READY→SENT in the SAME transaction as the outbound
    // row (PR #200 review, finding 2): two sends under different keys, or a send racing a
    // discard, commit at most one row, and the loser's whole transaction rolls back.
    let inserted = false;
    const row = await this.deps.sender.enqueueHumanSend(
      scope,
      actor,
      {
        conversationId: draft.conversationId,
        idempotencyKey: command.idempotencyKey,
        text: command.text,
        origin: 'ASSIST',
      },
      async (outbound, tx) => {
        // This callback only runs on insertion. An original send can still be replayed
        // across an upgrade without producing another outbound row.
        if (containsProviderPrivacyMarker(command.text)) throw this.notReady();
        const now = this.deps.clock.now();
        if (!(await this.deps.jobs.markSent(scope, draft.id, outbound.id, now, tx))) {
          throw this.notReady();
        }
        await this.deps.audit.record(
          scope,
          actor,
          {
            action: 'support_ai.draft.send',
            entityType: 'SupportAiJob',
            entityId: draft.id,
            before: { state: 'READY' },
            after: {
              state: 'SENT',
              outboundId: outbound.id,
              edited: command.text !== draft.suggestedReply,
            },
            result: 'SUCCESS',
          },
          tx,
        );
        inserted = true;
      },
      async (conversation, tx) => {
        await this.deps.guard.check(scope, actor, SUPPORT_AI_ASSIST_PERMISSION, tx);
        const current = await this.deps.jobs.findById(scope, draft.id, tx);
        if (
          current?.state !== 'READY' ||
          !current.incidentSnapshot ||
          typeof current.incidentSnapshot !== 'object' ||
          !('draftEpoch' in current.incidentSnapshot) ||
          current.incidentSnapshot.draftEpoch !== conversation.controlEpoch ||
          !(await this.deps.jobs.draftTriggerCurrent(
            scope,
            conversation.id,
            current.incidentSnapshot,
            tx,
          )) ||
          (await this.deps.configs.get(scope, tx)).config.mode === 'OFF' ||
          !(await this.deps.draftSourcesCurrent?.(scope, current, conversation.customerId, tx))
        )
          throw this.notReady();
      },
    );
    if (!inserted) {
      // The lane replayed the operator's key. It answers for THIS draft only if this draft was
      // sent as that row; the same key used on another draft is a different request.
      const current = await this.deps.jobs.findById(scope, draft.id);
      if (current?.state !== 'SENT' || current.sentOutboundId !== row.id) {
        throw errors.conflict(
          PLATFORM_ERROR_CODES.IDEMPOTENCY_PAYLOAD_MISMATCH,
          'This idempotency key was already used to send a different draft.',
        );
      }
    }
    return { outboundId: row.id };
  }

  async discard(
    scope: ScopeContext,
    actor: ActorContext,
    draftId: string,
  ): Promise<{ readonly discarded: boolean }> {
    const denial = {
      action: 'support_ai.draft.discard',
      entityType: 'SupportAiJob',
      entityId: draftId,
    };
    await this.authorize(scope, actor, SUPPORT_AI_ASSIST_PERMISSION, denial);
    return runAuthorizedMutation(
      this.mutationDeps(),
      scope,
      actor,
      SUPPORT_AI_ASSIST_PERMISSION,
      denial,
      async (tx) => {
        await this.assertScopeActive(scope, tx);
        const discarded = await this.deps.jobs.discard(scope, draftId, this.deps.clock.now(), tx);
        return { discarded };
      },
    );
  }

  private notReady() {
    return errors.conflict(
      SUPPORT_ASSIST_ERROR_CODES.NOT_READY,
      'This draft cannot be sent (it is not ready, or was replaced).',
    );
  }

  private replayOf(existing: SupportAiJobRecord, requestHash: string): SupportAiJobRecord {
    if (existing.requestHash !== requestHash) {
      throw errors.conflict(
        PLATFORM_ERROR_CODES.IDEMPOTENCY_PAYLOAD_MISMATCH,
        'This idempotency key was already used to ask for a draft of a different conversation.',
      );
    }
    return existing;
  }

  private notFound() {
    return errors.notFound(SUPPORT_ASSIST_ERROR_CODES.NOT_FOUND, 'No such draft.');
  }

  private adminIdOf(actor: ActorContext): string {
    if (actor.id === null) {
      throw errors.permissionDenied(
        PLATFORM_ERROR_CODES.PERMISSION_DENIED,
        'Only an administrator asks for a draft.',
      );
    }
    return actor.id;
  }

  private async authorize(
    scope: ScopeContext,
    actor: ActorContext,
    permission: PermissionKey,
    denial: { action: string; entityType: string; entityId: string | null },
  ): Promise<void> {
    try {
      await this.deps.guard.check(scope, actor, permission);
    } catch (error) {
      await recordMutationDenial(this.mutationDeps(), scope, actor, permission, denial, error);
      throw error;
    }
  }

  private async assertScopeActive(scope: ScopeContext, tx: TransactionScope): Promise<void> {
    if (await this.deps.scopeActivity.scopeIsActive(scope, tx)) return;
    throw errors.notFound(
      PLATFORM_ERROR_CODES.TENANT_NOT_FOUND,
      'This scope is not accepting work.',
    );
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
