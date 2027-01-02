import type { EmergencyRechargeService } from '../../../commerce/rickpanel-support/application/emergency-recharge.service.js';
import type { SupportCare } from '../../../commerce/support-context/application/support-context.builder.js';
import type {
  IncidentCareService,
  ThreadRef,
} from '../../support-ops/application/incident-care.service.js';
import { type SubscriptionServiceProof } from '../domain/payment-dispatch-proof.js';
import {
  assistantDispatchCanWrite,
  assistantDispatchEnded,
} from './support-ai-attempt-capacity.js';
import { isDeepStrictEqual } from 'node:util';
import {
  paymentStatusProof,
  requiresPaymentSelection,
  type PaymentStatusProof,
  type PaymentStatusDispatch,
  type PaymentServiceProof,
  type PaymentDispatchProof,
  type PaymentHandoffProof,
  type TroubleshootingDispatchProof,
} from '../domain/payment-dispatch-proof.js';
import { randomInt } from 'node:crypto';
import {
  SUPPORT_AI_AUTO_JOB_BUDGET_MS,
  SUPPORT_AI_AUTO_STALE_SECONDS,
  SUPPORT_AI_AUTO_WINDOW,
  SUPPORT_AI_DECISION_JSON_SCHEMA,
  SUPPORT_AI_JOB_EXCEPTION_CODE,
  SUPPORT_AI_JOB_RETRY_DELAY_MS,
  SUPPORT_AI_LINK_ACCOUNT_TEMPLATE_KEY,
  SUPPORT_AI_LINK_SENT_CODE,
  SUPPORT_AI_REFUSAL_LIMIT,
  SUPPORT_AI_SESSION_INACTIVITY_SECONDS,
  SUPPORT_AI_SUSPICIOUS_PROBING_CODE,
  SUPPORT_AI_TEMPLATE_KEYS,
  SUPPORT_AI_UNDER_REVIEW_WINDOW_DAYS,
  BUSINESS_ESCALATION_SUMMARY_MAX,
  BUSINESS_HANDOFF_NOTICE_TEMPLATE_KEY,
  BUSINESS_MESSAGE_TEXT_MAX,
  isSystemContext,
  supportAiCallbackData,
  type BusinessHandoffReason,
  type BusinessOutboundButton,
  type BusinessOutboundButtons,
  type SupportAiActionKind,
  type OperationalEventRecorder,
  type SupportAiAutoGuard,
  type SupportKnowledgeVersionRef,
  type SupportKnowledgeRevisionRef,
  type Clock,
  type IdGenerator,
  type Logger,
  type ScopeContext,
  type TenantContext,
  type SupportAiAutoOutcome,
  type SupportAiBudgetHandoffReason,
  type SupportAiDecision,
  type SupportAiFailureClass,
  type SupportAiImageSkipReason,
  type SupportAiProvider,
  type UnitOfWork,
} from '@nexa/contracts';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import type { TemplateResolver } from '../../templates/application/template-resolver.js';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import type { BusinessConversationService } from '../../../commerce/business-chats/application/business-conversation.service.js';
import type {
  AutoReplyModeReader,
  BusinessConversationRecord,
  BusinessConversationRepository,
  BusinessMessageRecord,
  BusinessMessageRepository,
  BusinessOutboundRecord,
  BusinessOutboundRepository,
  InboundAutoTrigger,
} from '../../../commerce/business-chats/application/ports.js';
import {
  autoDecisionGuards,
  autoImageGuard,
  autoInboundFloodGuard,
  autoHumanRequestGuard,
  autoMoneyGuard,
  autoNoActionVerdict,
  autoNoProgressGuard,
  autoPreflight,
  autoRepeatedAdviceGuard,
  customerTextsSinceReply,
  followUpInviteDecision,
  followUpQuestionOf,
  SUPPORT_FOLLOWUP_INVITE_INTENT,
  exactPaymentStatusClause,
  isClosingAcknowledgement,
  isReadOnlyPaymentStatusQuestion,
  isReadOnlyRefundQuestion,
  moneyGuardWindow,
  moneyMatterOf,
  type AutoContextFlags,
  type AutoVerdict,
} from '../domain/auto-reply-guards.js';
import {
  base64ByteLength,
  currentVisionEpisode,
  planVision,
  refersToPriorSupportImage,
  isStandaloneScreenshotErrorCaption,
} from '../domain/vision.js';
import {
  outputPolicyRegenerationNote,
  REPEATED_ADVICE_REGENERATE_NOTE,
  checkOutputPolicy,
  outputPolicyAllowanceFromContext,
  withoutUngroundedNetworkEvidence,
} from '../domain/output-policy.js';
import { privateTroubleshootingDesignations } from '../domain/troubleshooting.js';
import { subscriptionRequestFrom } from '../domain/actions.js';
import { TROUBLESHOOTING_TOPICS } from '../domain/knowledge-query.js';
import {
  outboundImageSourceVersionsSchema,
  reusablePriorImageDescription,
  type OutboundImageSourceVersions,
  type ViewedImage,
} from '../domain/image-notes.js';
import type { DrizzleSupportAiImageNoteRepository } from '../infrastructure/drizzle-support-ai-image-note.repository.js';
import { decisionOutputTokens, parseSupportDecision } from '../domain/decision.js';
import {
  PAYMENT_CHECK_SUMMARY_WORDS,
  composeAiMessage,
  composeButtons,
  paymentCheckBranch,
  paymentReferencesFrom,
  paymentCheckSummary,
  planAction,
  toolCallLimitReached,
  type ActionPlan,
  type PaymentCheckBranch,
  type PaymentCheckFact,
} from '../domain/actions.js';
import { asksForOlderPayments, paymentChoiceDecision } from '../domain/payment-choice.js';
import {
  SUPPORT_AI_TOOLS_OFF,
  type SupportAiToolReader,
  type SupportAiToolSettings,
} from './support-ai-tools.js';
import {
  supportSystemPrompt,
  transcriptMessages,
  type TranscriptImage,
  type TranscriptLine,
} from '../domain/prompt.js';
import type { DrizzleSupportAiConfigRepository } from '../infrastructure/drizzle-support-ai.repository.js';
import type {
  DrizzleSupportAiJobRepository,
  SupportAiJobRecord,
} from '../infrastructure/drizzle-support-ai-job.repository.js';
import {
  resolveKnowledgeLabels,
  unclaimedCutoff,
  type SupportContextSource,
} from './support-assist.service.js';
import { hashRequest } from '../../../platform/idempotency/infrastructure/drizzle-idempotency-store.js';
import {
  budgetHandoffReason,
  chainFailureClass,
  type AutoAttemptInterruption,
  type FinalSupportAiAuthorization,
  type SupportAiChain,
  type SupportAiVisionVariant,
} from './support-ai-chain.js';
import type { ReviewedImageSelection } from './reviewed-support-media.js';
import type { SupportImageReviewService } from './support-image-review.service.js';
import { SUPPORT_TRANSCRIPT_READ_LINES, readSupportTranscript } from './support-transcript.js';
import type { SupportTroubleshootingObserver } from './support-troubleshooting-observer.js';
import { citedKnowledgeRevisions, withKnowledgeCounts } from './knowledge-telemetry.js';
import { SupportToolPreparer, type PreparedTool } from './support-tool-preparer.js';

/** The key that makes an automatic job idempotent on its message (and content version). */
export function autoJobKey(conversationId: string, telegramMessageId: number, version: number) {
  return `auto:${conversationId}:${telegramMessageId}:v${version}`;
}

/** Phase 4 PR-5: the key of the draft ASSIST_ONLY prepares for one inbound message. */
export function autoDraftKey(conversationId: string, telegramMessageId: number, version: number) {
  return `assist-auto:${conversationId}:${telegramMessageId}:v${version}`;
}

export interface SupportAutoEnqueuerDeps {
  readonly configs: Pick<DrizzleSupportAiConfigRepository, 'get'>;
  readonly jobs: Pick<
    DrizzleSupportAiJobRepository,
    | 'insertAuto'
    | 'queuedAuto'
    | 'unstartedReplyRetryAt'
    | 'finishAuto'
    | 'findByIdempotencyKey'
    | 'insertAutoDraft'
    | 'discardOpen'
    | 'failUnclaimed'
    | 'findById'
  >;
  readonly ids: IdGenerator;
  readonly dispatch?: {
    readonly messages: Pick<BusinessMessageRepository, 'recent'>;
    readonly settings?: SupportAiToolSettings;
  };
}

/**
 * TB7 — the producer side of automatic replies, called by business-chats INSIDE the
 * transaction that recorded an INBOUND message, under the conversation's lock.
 *
 * - Nothing is enqueued unless the mode is `AUTO_REPLY_SAFE` and the conversation `AI_ACTIVE`.
 * - **Coalescing.** A newer inbound message replaces the pending job (it is DISCARDED as
 *   `dropped_coalesced` and a new one is due a full settle delay after this message), so a
 *   customer who writes three lines gets one answer, and never two pending jobs exist for one
 *   conversation (a partial unique index is the backstop).
 * - **Idempotent on the message.** The job's key names the message and its content version; a
 *   redelivered message enqueues nothing.
 * - An edit replaces its pending job or a reply to the newest inbound that has not started
 *   sending. Edits to older or already delivered messages start nothing. A pending job for
 *   a newer message keeps its trigger and reads the edited transcript (review of PR #202).
 * - The settle delay (TB4 config, 3–30 s, default 6 s) is MITIGATION ONLY. The authority is
 *   the captured epoch, checked again before the provider call, when the lane row is enqueued,
 *   and at TB2's final send check.
 */
export class SupportAutoEnqueuer implements InboundAutoTrigger, AutoReplyModeReader {
  constructor(private readonly deps: SupportAutoEnqueuerDeps) {}

  async autoReplyEnabled(scope: ScopeContext, tx: unknown): Promise<boolean> {
    const { config } = await this.deps.configs.get(scope, tx);
    return config.mode === 'AUTO_REPLY_SAFE';
  }

  async autoSourceStillCurrent(
    scope: ScopeContext,
    row: BusinessOutboundRecord,
    tx: unknown,
  ): Promise<boolean> {
    const proof = await this.outboundSource(scope, row, tx);
    if (proof === 'OTHER') return true;
    return proof !== null && proof.message.contentVersion === proof.job.triggerContentVersion;
  }

  /** A definitive transport rejection can make a previously stamped reply unstamped again. */
  async requeueEditedAuto(
    scope: ScopeContext,
    row: BusinessOutboundRecord,
    conversation: BusinessConversationRecord,
    now: Date,
    tx: unknown,
  ): Promise<void> {
    const proof = await this.outboundSource(scope, row, tx);
    if (
      proof === null ||
      proof === 'OTHER' ||
      proof.job.triggerContentVersion === null ||
      proof.message.contentVersion <= proof.job.triggerContentVersion
    )
      return;
    await this.enqueueInbound(
      scope,
      {
        conversation,
        telegramMessageId: proof.message.telegramMessageId,
        contentVersion: proof.message.contentVersion,
        edited: true,
        now,
      },
      tx,
      row.id,
    );
  }

  private async outboundSource(scope: ScopeContext, row: BusinessOutboundRecord, tx: unknown) {
    const key = row.idempotencyKey.match(
      /^support-ai:auto(-followup)?:([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/iu,
    );
    const jobId = key?.[2];
    if (jobId === undefined) return 'OTHER' as const;
    const job = await this.deps.jobs.findById(scope, jobId, tx);
    if (
      job === null ||
      job.kind !== 'AUTO_DECISION' ||
      job.sentOutboundId !== row.id ||
      job.conversationId !== row.conversationId ||
      job.controlEpoch !== row.controlEpoch
    )
      return null;
    const check = this.deps.dispatch;
    if (check === undefined) return null;
    if (
      key?.[1] !== undefined &&
      (job.outcome !== 'sent_clarifying' ||
        job.topic !== 'GREETING' ||
        job.provider !== null ||
        job.intent !== SUPPORT_FOLLOWUP_INVITE_INTENT ||
        (await check.settings?.read(scope, tx))?.followupInvite !== true)
    )
      return null;
    const message = (
      await check.messages.recent(scope, row.conversationId, SUPPORT_TRANSCRIPT_READ_LINES, tx)
    ).findLast((entry) => entry.origin === 'INBOUND');
    return message !== undefined &&
      message.deletedAt === null &&
      message.telegramMessageId === job.triggerTelegramMessageId
      ? { job, message }
      : null;
  }

  onInbound(
    scope: ScopeContext,
    input: Parameters<InboundAutoTrigger['onInbound']>[1],
    tx: unknown,
  ): Promise<void> {
    return this.enqueueInbound(scope, input, tx);
  }

  private async enqueueInbound(
    scope: ScopeContext,
    input: Parameters<InboundAutoTrigger['onInbound']>[1],
    tx: unknown,
    readyOutboundId?: string,
  ): Promise<void> {
    const conversation = input.conversation;
    const { config } = await this.deps.configs.get(scope, tx);
    // Phase 4 PR-5: ASSIST_ONLY prepares a DRAFT for every inbound message, whoever holds the
    // conversation (a person answering it is who the draft is for). Never a send.
    if (config.mode === 'ASSIST_ONLY') return this.draftFor(scope, input, tx);
    if (conversation.state !== 'AI_ACTIVE') return;
    if (config.mode !== 'AUTO_REPLY_SAFE') return;
    const key = autoJobKey(conversation.id, input.telegramMessageId, input.contentVersion);
    if ((await this.deps.jobs.findByIdempotencyKey(scope, key, tx)) !== null) return;
    const pending = await this.deps.jobs.queuedAuto(scope, conversation.id, tx);
    let notBefore = 0;
    if (input.edited) {
      if (pending !== null) {
        if (pending.triggerTelegramMessageId !== input.telegramMessageId) return;
        notBefore = pending.dueAt?.getTime() ?? 0;
      } else {
        const newest = (
          await this.deps.dispatch?.messages.recent(
            scope,
            conversation.id,
            SUPPORT_TRANSCRIPT_READ_LINES,
            tx,
          )
        )?.findLast((message) => message.origin === 'INBOUND');
        if (
          newest?.telegramMessageId !== input.telegramMessageId ||
          newest.contentVersion !== input.contentVersion ||
          newest.deletedAt !== null
        )
          return;
        const retryAt = await this.deps.jobs.unstartedReplyRetryAt(
          scope,
          {
            conversationId: conversation.id,
            epoch: conversation.controlEpoch,
            telegramMessageId: input.telegramMessageId,
            version: input.contentVersion,
            readyOutboundId,
          },
          tx,
        );
        if (retryAt === undefined) return;
        notBefore = retryAt?.getTime() ?? 0;
      }
    }
    if (pending !== null) {
      await this.deps.jobs.finishAuto(
        scope,
        pending.id,
        { state: 'DISCARDED', outcome: 'dropped_coalesced', now: input.now },
        tx,
      );
    }
    const settle = input.now.getTime() + config.settleDelaySeconds * 1000;
    // `lastAiAt` is Telegram's date for the delivered reply (PR #205 review, S1), so the
    // cooldown runs from when Telegram stamped it: off the server's clock by the host's skew
    // and by under a second of truncation — a bound, not a new rule.
    const cooled =
      conversation.lastAiAt === null
        ? 0
        : conversation.lastAiAt.getTime() + config.cooldownSeconds * 1000;
    await this.deps.jobs.insertAuto(
      scope,
      {
        id: this.deps.ids.uuid(),
        conversationId: conversation.id,
        idempotencyKey: key,
        triggerTelegramMessageId: input.telegramMessageId,
        triggerContentVersion: input.contentVersion,
        controlEpoch: conversation.controlEpoch,
        dueAt: new Date(Math.max(settle, cooled, notBefore)),
        now: input.now,
      },
      tx,
    );
  }

  /**
   * ASSIST_ONLY's draft for one inbound message. Idempotent on the message and its version
   * (a redelivery enqueues nothing); an edit of an older message starts nothing; a newer message
   * replaces the open draft, exactly as an operator's re-request does (`discardOpen`). The draft
   * is produced by the `assistant` role as any requested one is, sits in the conversation for a
   * person to read, edit and send, and is purged with the transcript. NOTHING is sent here.
   */
  private async draftFor(
    scope: ScopeContext,
    input: {
      readonly conversation: BusinessConversationRecord;
      readonly telegramMessageId: number;
      readonly contentVersion: number;
      readonly edited: boolean;
      readonly now: Date;
    },
    tx: unknown,
  ): Promise<void> {
    if (input.edited) return;
    const conversation = input.conversation;
    const key = autoDraftKey(conversation.id, input.telegramMessageId, input.contentVersion);
    if ((await this.deps.jobs.findByIdempotencyKey(scope, key, tx)) !== null) return;
    await this.deps.jobs.failUnclaimed(
      scope,
      conversation.id,
      unclaimedCutoff(input.now),
      input.now,
      tx,
    );
    await this.deps.jobs.discardOpen(scope, conversation.id, input.now, tx);
    await this.deps.jobs.insertAutoDraft(
      scope,
      {
        id: this.deps.ids.uuid(),
        conversationId: conversation.id,
        idempotencyKey: key,
        requestHash: hashRequest({ command: 'support_ai.draft.auto', key }),
        now: input.now,
      },
      tx,
    );
  }
}

/** Text the server owns: a confirmed question, or the answer to a contact preference. */
export function confirmedDecision(
  text: string,
  decision: 'REPLY' | 'ASK_CLARIFYING_QUESTION' = 'ASK_CLARIFYING_QUESTION',
): SupportAiDecision {
  return {
    decision,
    replyText: text,
    topic: 'CONNECTION_TROUBLESHOOTING',
    confidence: 'HIGH',
    factRefs: [],
    knowledgeRefs: [],
    ticketAction: 'NONE',
    summary: 'متن تأییدشدهٔ مدیر',
    intent: 'پیگیری وضعیت',
  };
}

export interface SupportAutoReplyServiceDeps {
  /** Records who an incident reached and hands an overdue one to staff. */
  readonly care?: IncidentCareService;
  /** The owner's automatic emergency recharge. Absent, or off for the panel: never asked. */
  readonly emergency?: Pick<EmergencyRechargeService, 'forComplaint' | 'told'>;
  readonly imageNotes?: Pick<
    DrizzleSupportAiImageNoteRepository,
    'record' | 'readReusable' | 'sourceIsCurrent' | 'reserveTransfer'
  >;
  readonly troubleshooting?: Pick<
    SupportTroubleshootingObserver,
    'observe' | 'matchesFailedAdvice' | 'replyStillCurrent' | 'priorReplyMayHaveArrived'
  > &
    Partial<
      Pick<SupportTroubleshootingObserver, 'technicalFollowup' | 'allowsCustomerErrorTextQuestion'>
    >;
  readonly jobs: Pick<
    DrizzleSupportAiJobRepository,
    | 'finishAuto'
    | 'pendingPaymentChoice'
    | 'lockAutoClaim'
    | 'recordImageOutcomes'
    | 'recordKnowledgeCounts'
    | 'clarifyingStreak'
    | 'sessionReplyCount'
    | 'epochStartedAt'
    | 'otherStreak'
    | 'refusalCount'
    | 'releaseLease'
  >;
  readonly configs: Pick<DrizzleSupportAiConfigRepository, 'get'>;
  readonly chain: Pick<SupportAiChain, 'generate' | 'customerVisionStepConfigured'>;
  /** TB6: the one way a customer's image is read (tenant-scoped, bounded, sniffed). */
  readonly reviewedImages?: Pick<SupportImageReviewService, 'loadApproved' | 'retryAtForReview'>;
  readonly ids: IdGenerator;
  readonly context: SupportContextSource;
  readonly conversations: Pick<BusinessConversationRepository, 'findById' | 'lockById' | 'touch'>;
  readonly messages: Pick<BusinessMessageRepository, 'recent' | 'findByTelegramId'>;
  /** The loop guard's counts, and (D7) the delivered replies the transcript carries. */
  readonly outbound: Pick<
    BusinessOutboundRepository,
    'countAuto' | 'deliveredSince' | 'undeliveredAuto'
  >;
  /**
   * The guards' account facts, read INSIDE the enqueue transaction (substitute review of
   * PR #202, finding 1): the decision guards run again on what is true at the enqueue, not on
   * the snapshot the provider was given.
   */
  readonly facts: AutoGuardFacts;
  readonly control: Pick<
    BusinessConversationService,
    'handOff' | 'enqueueAutoSend' | 'autoSendPossible'
  >;
  readonly uow: UnitOfWork<TransactionScope>;
  readonly scopeActivity: ScopeActivityReader;
  readonly clock: Clock;
  readonly logger?: Pick<Logger, 'info'>;
  /** Phase 4 PR-1: the operations log (the repeated-refusal signal). */
  readonly opsLog?: OperationalEventRecorder;
  /** Phase 4 PR-1 item 5: renders the start-link message for an unlinked customer. */
  readonly templates?: Pick<TemplateResolver, 'render'>;
  /** Phase 4 PR-1 item 5: the bot's username, for its start link. */
  readonly bots?: {
    usernameOf(
      scope: ScopeContext,
      botInstanceId: string,
      tx?: TransactionScope,
    ): Promise<string | null>;
  };
  /**
   * Phase 4 PR-3: the read-only tools, the deep links and check-before-handoff. Absent (or
   * `support.ai.actions_enabled` off): replies are text only, exactly as before PR-3.
   */
  readonly tools?: {
    readonly reader: SupportAiToolReader;
    readonly settings: SupportAiToolSettings;
    readonly jobs: Pick<DrizzleSupportAiJobRepository, 'toolCallCount' | 'pendingPaymentCheck'>;
  };
}

/** Phase 4 PR-3: what a handoff carries beyond the verdict. */
/** An instruction the finished text broke. The model is told once; then a person answers. */
export const RULE_REGENERATE_NOTE =
  'Your previous answer was refused and NOT sent: it broke a MUST line of the store instructions. Write the reply again without what that line forbids, or choose HANDOFF.';
/** What staff read when an overdue incident hands a conversation over. */
export const OVERDUE_HANDOFF_SUMMARY =
  'گزارش مشتری با اختلالی تطبیق دارد که موعد بازبینی‌اش گذشته و وضعیت فعلی آن تأیید نشده است.';

interface HandoffExtra {
  /** An overdue incident: one cautious notice per conversation, recorded with the handoff. */
  readonly overdue?: {
    notice(tx: TransactionScope): Promise<string | null>;
    record(tx: TransactionScope, now: Date): Promise<void>;
  };
  readonly diagnosis?: TroubleshootingDispatchProof;
  readonly budgetHandoffReason?: SupportAiBudgetHandoffReason | null;
  readonly imageEvidenceStillCurrent?: (tx: TransactionScope) => Promise<boolean>;
  readonly excludePriorDecision?: boolean;
  readonly toolAction?: Exclude<SupportAiActionKind, 'NONE'>;
  /** Check-before-handoff's Persian summary for the person (replaces the model's). */
  readonly summary?: string;
  readonly kind?: 'HARD' | 'SOFT';
  /** Check-before-handoff's facts message, sent as this handoff's one notice. */
  readonly notice?: { readonly body: string; readonly buttons: BusinessOutboundButtons | null };
  readonly paymentDispatchProof?: PaymentHandoffProof;
}

/** Phase 4 PR-3: one composed automatic message. */
interface ComposedMessage {
  readonly rowId: string;
  readonly text: string;
  readonly buttons: BusinessOutboundButtons | null;
}

/** Phase 4 PR-3: what the regenerated request is told when a tool's target was refused. */
export const TOOL_SCOPE_REGENERATE_NOTE =
  'Your previous answer was refused and NOT sent: its "action" named a target that is not one of this customer\'s services or plans in the NEXA facts, or a tool this customer cannot use. Write the reply again; use only an alias exactly as the NEXA facts list it, or kind NONE.';

/** The guards' account facts for one customer, read in the caller's transaction. */
export interface AutoGuardFacts {
  autoGuardFlags(
    scope: ScopeContext,
    customerId: string | null,
    tx?: unknown,
    /** Phase 4 PR-1: the review window and the services the reply cites (their labels). */
    scoping?: { readonly since: Date; readonly serviceLabels: readonly string[] },
    /** Final private delivery pins the eligible customer without waiting on commerce. */
    lockCustomer?: boolean,
  ): Promise<AutoContextFlags>;
}

/**
 * What one job came to; `GONE` when a newer message replaced it meanwhile; `INACTIVE` when the
 * tenant is stopped — the job is left exactly as it is (no write: a stopped scope takes none,
 * ours included), and on resume it is claimed again and judged by the staleness rule.
 */
export type AutoJobResult = SupportAiAutoOutcome | 'GONE' | 'INACTIVE' | 'DEFERRED';

class JobGone extends Error {}
class ScopeStopped extends Error {}

/** TB6: the per-image outcome rows of one job, written inside its own transition's transaction. */
type ImageWrite = (now: Date, tx: TransactionScope) => Promise<void>;

/**
 * TB7 — `AUTO_REPLY_SAFE`, the producer's side (program §25–§27). The `assistant` role calls
 * `produce` on a claimed, due AUTO job, OUTSIDE any transaction.
 *
 *   1. Re-check mode, epoch and state: a person who spoke during the settle delay, or a mode
 *      switched off, drops the job and nothing is spent.
 *   2. Preflight guards (content, blocked customer, loop guard) before any provider cost.
 *   3. The TB4 chain → the strict decision schema → the deterministic guards. Every guard must
 *      pass. A `REPLY` is sent; so is an `ASK_CLARIFYING_QUESTION` (its question is the reply
 *      text) while the conversation's clarifying streak is below the tenant's limit — decided
 *      AFTER the provider, because only the decision says whether this is a question at all
 *      (a REPLY at the limit is welcome, and ends the streak). Anything else — the model's own
 *      HANDOFF, a hard topic, invalid output, a chain failure, a guard failure — HANDS OFF
 *      (TB2 `handOff`, which records the escalation, opens or links the ticket and signals an
 *      operator) and sends nothing.
 *   4. A passing reply is enqueued on the lane as an `AUTO` row under the CAPTURED epoch, in a
 *      transaction that re-checks mode, epoch, state and the job's own state. TB2's final
 *      check at the send stamp supersedes it if a person intervenes after that.
 *
 * The AI never acts on money, services or ownership: its only output is a reply, or nothing.
 */
export class SupportAutoReplyService {
  private readonly preparer: SupportToolPreparer;

  constructor(private readonly deps: SupportAutoReplyServiceDeps) {
    this.preparer = new SupportToolPreparer({
      ...(deps.tools === undefined ? {} : { reader: deps.tools.reader }),
      ...(deps.templates === undefined ? {} : { templates: deps.templates }),
      clock: deps.clock,
    });
  }

  async produce(scope: ScopeContext, job: SupportAiJobRecord): Promise<AutoJobResult> {
    const autoDeadlineAt = new Date(
      this.deps.clock.now().getTime() + SUPPORT_AI_AUTO_JOB_BUDGET_MS,
    );
    const epoch = job.controlEpoch ?? -1;
    const [conversation, { config, version: configVersion }] = await Promise.all([
      this.deps.conversations.findById(scope, job.conversationId),
      this.deps.configs.get(scope),
    ]);
    // 1. Has the world moved since the job was enqueued?
    if (config.mode !== 'AUTO_REPLY_SAFE') return this.drop(scope, job, 'dropped_mode');
    if (conversation === null || conversation.controlEpoch !== epoch) {
      return this.drop(scope, job, 'dropped_epoch');
    }
    if (conversation.state !== 'AI_ACTIVE') return this.drop(scope, job, 'dropped_state');

    // 1b. Too late to answer automatically (the assistant was down, or the tenant was stopped
    // and resumed): a person answers instead, and no provider is asked.
    const now = this.deps.clock.now();
    if (isStale(job, now)) return this.handOff(scope, job, STALE, null, null);

    // 2. Preflight: nothing here needs the model. The transcript is read first: the customer's
    // latest words choose the knowledge the context carries (D2).
    const transcript = await readSupportTranscript(this.deps, scope, conversation.id);
    const context = await this.deps.context.build(scope, conversation.customerId, {
      conversationId: conversation.id,
      transcript,
    });
    job = {
      ...job,
      incidentSnapshot: context.incidentSnapshot,
      ...(context.knowledgeStillCurrent ? { recheckEvidence: context.knowledgeStillCurrent } : {}),
    };
    // Phase 4 PR-3: the owner's switches (tools off unless `support.ai.actions_enabled`).
    const tools = await this.toolSettings(scope);
    const { verdict: preflight, trigger } = await this.preflight(
      scope,
      job,
      conversation.id,
      { ...config, otherIsAnswerable: tools.actions },
      context.flags.customerBlocked,
      now,
    );
    if (!preflight.pass) return this.handOff(scope, job, preflight, null, null);

    // 3. Never for a stopped tenant: the decision to send a customer's transcript to a provider
    // is business work and checks scope activity in a transaction first (TB5 review,
    // docs/conventions.md). A stopped scope's job is left untouched — no write, ours included.
    const active = await this.deps.uow.run(scope, (tx) =>
      this.deps.scopeActivity.scopeIsActive(scope, tx),
    );
    if (!active) return 'INACTIVE';
    // 3b. A reply that could never be sent is never paid for: a connection that is not ACTIVE
    // (disabled, or without the `can_reply` right) drops the job BEFORE the transcript goes to a
    // provider — the same `dropped_connection` the enqueue would reach after the call. The
    // enqueue still checks again, under the conversation's lock.
    const care = context.care;
    const thread =
      conversation.customerId === null || isSystemContext(scope)
        ? null
        : {
            scope,
            channel: 'BUSINESS' as const,
            threadId: conversation.id,
            customerId: conversation.customerId,
          };
    if (
      care?.overdue &&
      thread !== null &&
      trigger !== null &&
      !isReadOnlyPaymentStatusQuestion(trigger.text)
    )
      return this.handOffOverdue(scope, job, care.overdue, thread, transcript);
    if (!(await this.deps.control.autoSendPossible(scope, conversation.id))) {
      return this.drop(scope, job, 'dropped_connection');
    }
    const botLink = await this.botLinkOf(scope, conversation.botInstanceId);
    // 3c. D9: money in what the customer wrote is a person's, whatever topic a model would pick.
    const customerTexts = customerTextsSinceReply(transcript, trigger?.text ?? null);
    // Phase 4 PR-1: the trigger and the customer's previous two lines only.
    const moneyWindow = moneyGuardWindow(transcript, trigger?.text ?? null);
    const person = autoHumanRequestGuard(customerTexts);
    const pending =
      tools.actions && context.linked && this.deps.tools !== undefined
        ? await this.deps.tools.jobs.pendingPaymentCheck(scope, {
            conversationId: conversation.id,
            epoch,
            since: new Date(now.getTime() - SUPPORT_AI_SESSION_INACTIVITY_SECONDS * 1000),
            triggerTelegramId: job.triggerTelegramMessageId,
          })
        : null;
    const activePaymentCheck =
      pending !== null &&
      !(
        pending.outcome === 'sent_payment_delivered' &&
        pending.acceptedBeforeTrigger &&
        pending.feedback === 'UP'
      )
        ? pending
        : null;
    if (!person.pass) {
      return activePaymentCheck === null
        ? this.handOff(scope, job, person, null, null)
        : this.paymentCheckFollowUp(scope, job, conversation, activePaymentCheck, person);
    }
    const money = autoMoneyGuard(moneyWindow, tools.actions);
    const readOnlyRefund = tools.actions && isReadOnlyRefundQuestion(trigger?.text ?? null);
    const asksPaymentStatus =
      readOnlyRefund || isReadOnlyPaymentStatusQuestion(trigger?.text ?? null);
    if (!money.pass && tools.actions && context.linked && trigger?.kind === 'TEXT') {
      const statusQuestion = exactPaymentStatusClause(trigger.text);
      if (statusQuestion !== null && conversation.customerId !== null) {
        return this.handOffMixedPayment(scope, job, conversation.customerId, statusQuestion, money);
      }
    }
    if (tools.actions && this.deps.tools !== undefined) {
      // Phase 4 PR-3 — a check-before-handoff waiting on this customer: the ONE question was
      // asked (any answer goes to a person, with it), or the delivered service's link was sent
      // (a thanks or a 👍 closes the matter; anything else goes to a person). Hard either way.
      if (activePaymentCheck !== null) {
        if (
          activePaymentCheck.outcome === 'sent_payment_delivered' &&
          activePaymentCheck.acceptedBeforeTrigger &&
          activePaymentCheck.feedback === null &&
          money.pass &&
          customerTexts.length > 0 &&
          customerTexts.every(isClosingAcknowledgement)
        ) {
          return this.closeAcknowledged(scope, job);
        }
        // Only a standalone or labelled reference answers the pending selection. A mixed message,
        // unsupported attachment or financial dispute still goes to a person.
        const selectedPayment =
          activePaymentCheck.outcome === 'sent_payment_ask' &&
          activePaymentCheck.acceptedBeforeTrigger &&
          trigger?.kind === 'TEXT' &&
          moneyMatterOf(moneyWindow) !== 'DISPUTE'
            ? paymentReferencesFrom(trigger.text, { referenceOnly: true })
            : null;
        if (selectedPayment?.codes.length === 1) {
          return this.paymentCheck(
            scope,
            job,
            conversation,
            context.linked,
            botLink,
            selectedPayment,
            false,
          );
        }
        // Review of PR #369: decided BEFORE the unsupported-content reply — a receipt sent as a
        // PDF, a voice note or a file in answer to the ONE question goes to a person with the
        // payment summary, never «please type», and the pending check is not lost.
        return this.paymentCheckFollowUp(scope, job, conversation, activePaymentCheck);
      }
      // 3b'. A voice message, sticker or non-image file gets ONE templated request to type the
      // question; the conversation stays with the AI (no handoff, no provider call).
      if (trigger !== null && trigger.kind === 'OTHER') {
        return this.answerUnsupported(scope, job, tools);
      }
      // «Paid but not received»: still a HARD handoff — but the AI looks first.
      if (!money.pass && moneyMatterOf(moneyWindow) === 'PAID_NOT_RECEIVED') {
        return this.paymentCheck(
          scope,
          job,
          conversation,
          context.linked,
          botLink,
          paymentReferencesFrom(trigger?.text ?? null),
        );
      }
    }
    if (!money.pass) return this.handOff(scope, job, money, null, null);
    if (asksPaymentStatus && !tools.actions)
      return this.handOff(scope, job, failVerdict('handoff_topic', 'HANDOFF_TOPIC'), null, null);
    // 3d. Roadmap A3 — the progress guards, deterministic and before any provider cost, on the
    // transcript since the AI's part in this epoch began: three «نشد» in a row after its advice,
    // or a customer repeating one message or flooding the chat, go to a person.
    const since = await this.deps.jobs.epochStartedAt(scope, {
      conversationId: conversation.id,
      epoch,
    });
    const progress = autoNoProgressGuard(transcript, since);
    if (!progress.pass) return this.handOff(scope, job, progress, null, null);
    const flood = autoInboundFloodGuard(transcript, since);
    if (!flood.pass) return this.handOff(scope, job, flood, null, null);
    if (
      tools.actions &&
      tools.paymentSelection === true &&
      context.linked &&
      conversation.customerId !== null &&
      trigger?.kind === 'TEXT' &&
      (asksForOlderPayments(trigger.text) ||
        paymentReferencesFrom(trigger.text, { referenceOnly: true }).codes.length === 1)
    ) {
      const choice = await this.deps.jobs.pendingPaymentChoice(scope, {
        conversationId: conversation.id,
        customerId: conversation.customerId,
        epoch,
        now,
        triggerTelegramId: trigger.telegramMessageId,
      });
      if (choice !== null) {
        const tool = await this.preparer.preparePaymentStatus(
          scope,
          conversation.customerId,
          trigger.text,
          undefined,
          undefined,
          choice,
          true,
        );
        if (tool?.extra != null && tool.paymentStatus !== undefined) {
          return this.enqueue(
            scope,
            job,
            paymentChoiceDecision(
              tool.paymentStatus.needsReference && !asksForOlderPayments(trigger.text),
            ),
            null,
            { knownAliases: new Set(), knownKnowledgeAliases: new Set() },
            since,
            undefined,
            [],
            { link: null, citedLabels: [], tool, paymentChoiceSelection: true },
          );
        }
        return this.handOff(
          scope,
          job,
          failVerdict('tool_scope', 'INSUFFICIENT_GROUNDING'),
          null,
          null,
        );
      }
    }
    const previousCustomer = transcript.findLast(
      (line) =>
        line.origin === 'INBOUND' &&
        line.id !== trigger?.id &&
        line.sentAt >= new Date(now.getTime() - SUPPORT_AI_SESSION_INACTIVITY_SECONDS * 1000),
    );
    const newQuestion =
      trigger?.kind === 'TEXT' ? followUpQuestionOf(trigger.text, previousCustomer?.text) : null;
    const followUp = tools.followupInvite === true ? newQuestion : null;
    let diagnosis: TroubleshootingDispatchProof | null = null;
    if (
      context.linked &&
      conversation.customerId !== null &&
      trigger?.kind === 'TEXT' &&
      trigger.text !== null &&
      !asksPaymentStatus &&
      subscriptionRequestFrom(trigger.text) === null
    ) {
      diagnosis =
        (await this.deps.troubleshooting?.observe(scope, {
          thread: {
            channel: 'BUSINESS',
            threadId: conversation.id,
            customerId: conversation.customerId,
            epoch,
          },
          jobId: job.id,
          messageId: trigger.id,
          attempts: job.attempts,
          claimedUntil: job.claimedUntil,
          dispatchClaimToken: job.dispatchClaimToken,
          ...(newQuestion === null ? {} : { newQuestion: true }),
          text: trigger.text,
          business: { telegramId: trigger.telegramMessageId, version: trigger.contentVersion },
        })) ?? null;
    }
    if (thread !== null && trigger?.kind === 'TEXT' && trigger.text !== null && this.deps.care) {
      const heard = this.deps.care;
      const { scope: owner, ...ref } = thread;
      const words = trigger.text;
      const outcome = await this.deps.uow.run(scope, async (tx) =>
        (await this.deps.scopeActivity.scopeIsActive(scope, tx))
          ? heard.heard(owner, ref, words, this.deps.clock.now(), tx)
          : null,
      );
      if (outcome === 'OPT_OUT') {
        const text = await this.render(scope, 'bot.support.ai_incident_optout_done');
        if (text !== null)
          return this.enqueue(
            scope,
            job,
            confirmedDecision(text, 'REPLY'),
            null,
            { knownAliases: new Set(), knownKnowledgeAliases: new Set() },
            since,
          );
      }
    }
    if (
      this.deps.emergency !== undefined &&
      thread !== null &&
      trigger?.kind === 'TEXT' &&
      trigger.text !== null &&
      !asksPaymentStatus
    ) {
      const stop = await this.recheckBeforeAttempt(scope, job);
      if (stop !== null)
        return stop === 'KNOWLEDGE_CHANGED' || stop === 'IMAGE_UNAVAILABLE' ? 'GONE' : stop;
      const grant = await this.deps.emergency.forComplaint(thread.scope, {
        stillCurrent: async (tx) => {
          const chat = await this.deps.conversations.lockById(scope, job.conversationId, tx);
          if (
            chat?.controlEpoch !== job.controlEpoch ||
            chat.state !== 'AI_ACTIVE' ||
            chat.customerId !== thread.customerId
          )
            return false;
          const expiry = await this.deps.jobs.lockAutoClaim(scope, job, tx);
          if (!expiry || !(await this.deps.control.autoSendPossible(scope, job.conversationId, tx)))
            return false;
          const latest = await this.deps.messages.findByTelegramId(
            scope,
            job.conversationId,
            job.triggerTelegramMessageId ?? -1,
            tx,
          );
          const { config } = await this.deps.configs.get(scope, tx);
          const now = this.deps.clock.now();
          return (
            config.mode === 'AUTO_REPLY_SAFE' &&
            latest?.origin === 'INBOUND' &&
            latest.contentVersion === job.triggerContentVersion &&
            latest.deletedAt === null &&
            expiry > now &&
            !isStale(job, now)
          );
        },
        customerId: thread.customerId,
        channel: 'BUSINESS',
        threadId: thread.threadId,
        text: trigger.text,
      });
      if (grant?.state === 'UNCERTAIN')
        return this.handOff(
          scope,
          job,
          failVerdict('account_review', 'ACCOUNT_UNDER_REVIEW'),
          null,
          null,
        );
      if (grant?.state === 'CONFIRMED' && grant.customerText !== null) {
        const result = await this.enqueue(
          scope,
          job,
          confirmedDecision(grant.customerText, 'REPLY'),
          null,
          { knownAliases: new Set(), knownKnowledgeAliases: new Set() },
          since,
        );
        if (result === 'sent') await this.deps.emergency.told(thread.scope, thread);
        return result;
      }
    }
    // The subscription's own state first: an expired service is never answered with an outage.
    if (care?.account && trigger?.kind === 'TEXT' && !asksPaymentStatus) {
      const prepared = await this.preparer.prepareTroubleshootingReply(
        scope,
        care.account,
        botUsernameOf(botLink),
        false,
      );
      const message =
        prepared === null
          ? null
          : await this.composeMessage(scope, tools, {
              reply: prepared.decision.replyText,
              extra: null,
              actionButton: prepared.button,
              feedback: false,
            });
      if (prepared === null || message === 'TOO_LONG')
        return this.handOff(
          scope,
          job,
          failVerdict('tool_scope', 'INSUFFICIENT_GROUNDING'),
          null,
          null,
        );
      return this.enqueue(
        scope,
        job,
        prepared.decision,
        null,
        { knownAliases: new Set(), knownKnowledgeAliases: new Set() },
        since,
        undefined,
        [],
        { link: null, citedLabels: [], ...(message === null ? {} : { message }) },
      );
    }
    if (context.incidentReply && trigger?.kind === 'TEXT' && !asksPaymentStatus) {
      const notice = care?.notice;
      if (notice && thread !== null && this.deps.care) {
        const recorder = this.deps.care;
        const { scope: owner, ...ref } = thread;
        job = {
          ...job,
          notePosted: (tx, outboundId, at) =>
            recorder.noteReply(owner, notice, ref, { outboundId }, at, tx),
        };
      }
      const decision = await this.preparer.prepareIncidentReply(
        scope,
        context.incidentReply,
        context.incidentTemplate,
      );
      if (!decision)
        return this.handOff(scope, job, failVerdict('output_policy', 'OUTPUT_POLICY'), null, null);
      const message = await this.composeMessage(scope, tools, {
        reply: decision.replyText,
        extra: null,
        actionButton: null,
        feedback: false,
      });
      if (message === 'TOO_LONG')
        return this.handOff(
          scope,
          job,
          failVerdict('reply_bounds', 'REPLY_OUT_OF_BOUNDS'),
          null,
          null,
        );
      return this.enqueue(
        scope,
        job,
        decision,
        null,
        { knownAliases: new Set(), knownKnowledgeAliases: new Set() },
        since,
        undefined,
        [],
        { link: null, citedLabels: [], ...(message ? { message } : {}) },
      );
    }
    if (followUp === 'INVITE') {
      const text = await this.render(scope, SUPPORT_AI_TEMPLATE_KEYS.followupInvite);
      if (text === null)
        return this.handOff(scope, job, failVerdict('content', 'UNSUPPORTED_CONTENT'), null, null);
      if (!checkOutputPolicy(text, outputPolicyAllowanceFromContext(null), now).ok) {
        return this.handOff(scope, job, failVerdict('output_policy', 'OUTPUT_POLICY'), null, null);
      }
      const message = await this.composeMessage(scope, tools, {
        reply: text,
        extra: null,
        actionButton: null,
        feedback: false,
      });
      if (message === 'TOO_LONG') {
        return this.handOff(
          scope,
          job,
          failVerdict('reply_bounds', 'REPLY_OUT_OF_BOUNDS'),
          null,
          null,
        );
      }
      return this.enqueue(
        scope,
        job,
        followUpInviteDecision(text),
        null,
        {
          knownAliases: new Set(),
          knownKnowledgeAliases: new Set(),
        },
        since,
        undefined,
        [],
        {
          link: null,
          citedLabels: [],
          followupInvite: true,
          ...(message === null ? {} : { message }),
        },
      );
    }
    // A confirmed «اول بپرس» rule asks its one question, once, and only when nothing answers it.
    const first =
      trigger?.kind === 'TEXT' && !asksPaymentStatus
        ? (care?.askFirst(
            transcript.flatMap((line) =>
              line.origin === 'INBOUND' || line.text === null ? [] : [line.text],
            ),
          ) ?? null)
        : null;
    if (first !== null)
      return this.enqueue(
        scope,
        job,
        confirmedDecision(first.body),
        null,
        { knownAliases: new Set(), knownKnowledgeAliases: new Set() },
        since,
      );
    if (diagnosis !== null && tools.actions) {
      if (diagnosis.replyKind === 'ACCOUNT_UNVERIFIED') {
        return this.handOff(
          scope,
          job,
          failVerdict('account_review', 'ACCOUNT_UNDER_REVIEW'),
          null,
          null,
          undefined,
          null,
          { diagnosis },
        );
      }
      const prepared = await this.preparer.prepareTroubleshootingReply(
        scope,
        diagnosis.replyKind,
        botUsernameOf(botLink),
        false,
      );
      if (prepared === null) {
        return this.handOff(
          scope,
          job,
          failVerdict('tool_scope', 'INSUFFICIENT_GROUNDING'),
          null,
          null,
          undefined,
          null,
          { diagnosis },
        );
      }
      const message = await this.composeMessage(scope, tools, {
        reply: prepared.decision.replyText,
        extra: null,
        actionButton: prepared.button,
        feedback: false,
      });
      if (message === 'TOO_LONG') {
        return this.handOff(
          scope,
          job,
          failVerdict('reply_bounds', 'REPLY_OUT_OF_BOUNDS'),
          null,
          null,
          undefined,
          null,
          { diagnosis },
        );
      }
      return this.enqueue(
        scope,
        job,
        prepared.decision,
        null,
        { knownAliases: new Set(), knownKnowledgeAliases: new Set() },
        since,
        undefined,
        [],
        {
          link: null,
          citedLabels: [],
          diagnosis,
          ...(message === null ? {} : { message }),
        },
      );
    }
    // 4. TB6 — vision: the customer images the request may carry, fetched OUTSIDE any
    // transaction through the tenant-scoped source.
    const visionStepConfigured = await this.deps.chain.customerVisionStepConfigured(scope, config);
    const plan = planVision(transcript, {
      visionEnabled: config.visionEnabled,
      visionStepConfigured,
    });
    const skipped = new Map<string, SupportAiImageSkipReason>(plan.skipped);
    const priorDescriptions = new Map<string, string>();
    const sourceProofs = new Map<string, number>();
    const noteSources: ViewedImage[] = [];
    const notes = this.deps.imageNotes;
    const photoScope =
      notes !== undefined &&
      config.visionEnabled &&
      visionStepConfigured &&
      context.linked &&
      conversation.customerId !== null &&
      !isSystemContext(scope)
        ? { scope, customerId: conversation.customerId }
        : null;
    const target =
      trigger?.kind === 'TEXT'
        ? {
            targetMessageId: trigger.id,
            targetVersion: trigger.contentVersion,
          }
        : null;
    const describe = async (id: string, version: number, at: Date, tx: TransactionScope) => {
      if (notes === undefined || photoScope === null || target === null) return null;
      const note = await notes.readReusable(
        photoScope.scope,
        {
          conversationId: conversation.id,
          messageId: id,
          contentVersion: version,
        },
        target,
        at,
        tx,
      );
      return note === null
        ? null
        : reusablePriorImageDescription(note, context.protectedValues?.() ?? [], []);
    };
    // The image the reply would be about must be SEEN, or nobody answers it automatically.
    const required = [
      ...(trigger !== null && trigger.kind === 'PHOTO' ? [trigger.id] : []),
      ...(plan.latestInboundImageId === null ? [] : [plan.latestInboundImageId]),
    ];
    if (trigger?.kind === 'TEXT' && refersToPriorSupportImage(trigger.text)) {
      const recentPhoto = currentVisionEpisode(transcript).findLast(
        (line) =>
          line.origin === 'INBOUND' &&
          line.kind === 'PHOTO' &&
          line.sentAt < trigger.sentAt &&
          trigger.sentAt.getTime() - line.sentAt.getTime() <
            SUPPORT_AI_SESSION_INACTIVITY_SECONDS * 1000,
      );
      if (recentPhoto === undefined) {
        return this.handOff(scope, job, fail('content', 'UNSUPPORTED_CONTENT'), null, null);
      }
      required.push(recentPhoto.id);
    }
    if (photoScope !== null && target !== null) {
      // An explicit recheck requires fresh sight of the source image.
      const candidates = new Set(plan.fetch.filter((id) => !required.includes(id)));
      if (candidates.size > 0) {
        await this.deps.uow.run(scope, async (tx) => {
          for (const line of transcript) {
            if (line.contentVersion === undefined || !candidates.has(line.id)) continue;
            const description = await describe(line.id, line.contentVersion, now, tx);
            if (description === null) continue;
            priorDescriptions.set(line.id, description);
            sourceProofs.set(line.id, line.contentVersion);
            skipped.delete(line.id);
          }
        });
      }
    }
    const loaded = new Map<string, { image: TranscriptImage; byteSize: number }>();
    const reviewedSources: ReviewedImageSelection[] = [];
    for (const messageId of plan.fetch) {
      if (priorDescriptions.has(messageId)) continue;
      if (!required.includes(messageId)) {
        skipped.set(messageId, 'NO_VISION_CAPABILITY');
        continue;
      }
      const contentVersion = transcript.find((line) => line.id === messageId)?.contentVersion;
      const reviewed = isSystemContext(scope)
        ? null
        : await this.deps.reviewedImages?.loadApproved(scope, {
            channel: 'BUSINESS',
            threadId: conversation.id,
            messageId,
          });
      if (reviewed == null || reviewed.source.revision !== String(contentVersion)) {
        skipped.set(messageId, 'NO_VISION_CAPABILITY');
        continue;
      }
      const load = {
        image: reviewed.image,
        byteSize: base64ByteLength(reviewed.image.base64),
      };
      reviewedSources.push(reviewed);
      loaded.set(messageId, load);
      if (photoScope !== null && contentVersion !== undefined) {
        sourceProofs.set(messageId, contentVersion);
        noteSources.push({
          ref: `I${String(noteSources.length + 1)}`,
          messageId,
          contentVersion,
          observation: {
            tenantId: photoScope.scope.tenantId,
            conversationId: conversation.id,
            customerId: photoScope.customerId,
            controlEpoch: epoch,
          },
        });
      }
    }
    const unseen = autoImageGuard({ required, loaded: new Set(loaded.keys()) });
    if (!unseen.pass) {
      if (
        visionStepConfigured &&
        context.linked &&
        !isSystemContext(scope) &&
        trigger?.kind === 'PHOTO' &&
        isStandaloneScreenshotErrorCaption(trigger.text)
      ) {
        const retryAt = await this.deps.reviewedImages?.retryAtForReview(
          scope,
          {
            channel: 'BUSINESS',
            threadId: conversation.id,
            messageId: trigger.id,
          },
          job.dueAt,
        );
        if (retryAt != null) return this.deferForRetry(scope, job, retryAt);
      }
      if (
        tools.actions &&
        context.linked &&
        trigger?.kind === 'PHOTO' &&
        isStandaloneScreenshotErrorCaption(trigger.text) &&
        (await this.deps.troubleshooting?.allowsCustomerErrorTextQuestion?.(scope)) === true
      ) {
        const prepared = await this.preparer.prepareTroubleshootingReply(
          scope,
          'ERROR_TEXT',
          null,
          false,
        );
        if (prepared !== null) {
          return this.enqueue(
            scope,
            job,
            prepared.decision,
            null,
            { knownAliases: new Set(), knownKnowledgeAliases: new Set() },
            since,
            this.imageWriter(scope, job.id, skipped, loaded, () => 'NOT_ANSWERED'),
            [],
            { link: null, citedLabels: [], screenshotTextQuestion: true },
          );
        }
      }
      return this.handOff(
        scope,
        job,
        unseen,
        null,
        null,
        this.imageWriter(scope, job.id, skipped, loaded, () => 'NOT_ANSWERED'),
      );
    }
    const references = new Map(noteSources.map(({ messageId, ref }) => [messageId, ref]));
    const linesFor = (seen: ReadonlySet<string>): TranscriptLine[] =>
      transcript.map((m) => ({
        origin: m.origin,
        author: m.author,
        text: m.text,
        kind: m.kind,
        image: seen.has(m.id) ? (loaded.get(m.id)?.image ?? null) : null,
        ...(references.has(m.id) ? { imageRef: references.get(m.id)! } : {}),
        ...(priorDescriptions.has(m.id)
          ? { priorImageDescription: priorDescriptions.get(m.id)! }
          : {}),
      }));
    const knowledgeStillCurrent = context.knowledgeStillCurrent;
    const imageEvidenceStillCurrent =
      sourceProofs.size === 0 || notes === undefined || photoScope === null
        ? undefined
        : async (tx: TransactionScope) => {
            const current = await this.deps.configs.get(scope, tx, true);
            if (
              current.version !== configVersion ||
              !(await this.deps.chain.customerVisionStepConfigured(scope, current.config, tx))
            )
              return false;
            const at = this.deps.clock.now();
            for (const [messageId, contentVersion] of sourceProofs) {
              const prior = priorDescriptions.get(messageId);
              if (prior !== undefined) {
                if ((await describe(messageId, contentVersion, at, tx)) !== prior) return false;
              } else if (
                !(await notes.sourceIsCurrent(
                  photoScope.scope,
                  {
                    conversationId: conversation.id,
                    messageId,
                    contentVersion,
                    customerId: photoScope.customerId,
                    controlEpoch: epoch,
                  },
                  at,
                  tx,
                ))
              )
                return false;
            }
            return true;
          };
    const factsStillCurrent = async (tx: TransactionScope) =>
      (await knowledgeStillCurrent?.(tx)) !== false &&
      (await imageEvidenceStillCurrent?.(tx)) !== false;
    const imageHandoff =
      imageEvidenceStillCurrent === undefined ? {} : { imageEvidenceStillCurrent };

    // 5. The model proposes — at most twice (Phase 4 PR-1): a reply the output validator refuses,
    // or one that repeats advice already given, is asked for ONCE more with a note saying why;
    // a second refusal hands off. Nothing refused is ever sent.
    const turns = transcriptMessages(linesFor(new Set()), { attachImages: false });
    if (turns.length === 0) {
      const unreadable = {
        pass: false,
        guard: 'content',
        outcome: 'guard_content',
        reason: 'UNSUPPORTED_CONTENT',
      } as const;
      return this.handOff(scope, job, unreadable, null, null);
    }
    // Each step is given exactly the images it can see (TB6, `stepSight`): the chain picks
    // them, and `render` attaches those and marks every other one unseen. A step that cannot
    // see the latest image is never called (`requiredId`); every other required image (the
    // trigger) is checked against the answering step's `sight` below.
    const requiredId = plan.latestInboundImageId ?? required[0] ?? null;
    const vision: SupportAiVisionVariant | null =
      loaded.size === 0
        ? null
        : {
            images: transcript.flatMap((m) => {
              const image = loaded.get(m.id)?.image;
              return image === undefined ? [] : [{ id: m.id, image }];
            }),
            requiredId: requiredId !== null && loaded.has(requiredId) ? requiredId : null,
            noteSources,
            reviewedSources: transcript.flatMap(({ id }) =>
              reviewedSources.filter(({ source }) => source.messageId === id),
            ),
            render: (seen) => transcriptMessages(linesFor(seen), { attachImages: true }),
          };
    // The automatic reply's parse is STRICT (ADR-0034 §1): an operator note over its bound or
    // any malformed citation is invalid output, and hands off. The reply's length is the
    // `reply_bounds` guard's, not the parser's.
    const parse = (output: unknown) =>
      parseSupportDecision(output, { maxReplyChars: null, mode: 'STRICT' });
    /*
     * Phase 4 PR-3: the validator's links are the context's, the bot's start link and — only for
     * a reply that SENDS one through `SEND_SUBSCRIPTION_LINK` to this linked customer — that
     * service's own subscription link (`PreparedTool.allowLinks`). Never every service's link.
     */
    const allowanceWith = (links: readonly string[]) =>
      outputPolicyAllowanceFromContext(context.json, {
        links: [...(botLink === null ? [] : [botLink]), ...links],
        // Phase 4 PR-2: the live price family — a quoted price passes, an invented one does not.
        ...(context.priceFamily === undefined ? {} : { priceFamily: context.priceFamily }),
      });
    const botUsername = botUsernameOf(botLink);
    const technicalNames = privateTroubleshootingDesignations(transcript);
    const troubleshooting = this.deps.troubleshooting;
    const verify = troubleshooting?.technicalFollowup?.bind(troubleshooting);
    const customerId = conversation.customerId;
    const technicalFollowup =
      verify === undefined ||
      !context.linked ||
      customerId === null ||
      trigger?.kind !== 'TEXT' ||
      asksPaymentStatus ||
      newQuestion !== null
        ? undefined
        : (tx?: TransactionScope) =>
            verify(
              scope,
              { channel: 'BUSINESS', threadId: conversation.id, customerId, epoch },
              { messageId: trigger.id, businessVersion: trigger.contentVersion },
              tx,
            );
    let regenerateNote: string | null = null;
    for (let attempt = 0; ; attempt += 1) {
      const result = await this.deps.chain.generate(scope, {
        ...(technicalFollowup === undefined ? {} : { technicalFollowup }),
        protectedValues: () => [...(context.protectedValues?.() ?? []), ...technicalNames],
        ...(context.knowledgeArticleRevisions === undefined
          ? {}
          : { knowledgeArticleRevisions: context.knowledgeArticleRevisions }),
        operation: 'AUTO_DECISION',
        conversationId: conversation.id,
        jobId: job.id,
        autoDeadlineAt,
        recheckAutoJob: (authorize) =>
          this.recheckBeforeAttempt(scope, job, factsStillCurrent, authorize),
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
            regenerateNote,
            actionsEnabled: tools.actions,
            statedFollowUp: followUp === 'STATED',
            readOnlyRefund,
            ...(care?.briefing.length ? { instructions: care.briefing } : {}),
          }),
          messages: turns,
          jsonSchema: SUPPORT_AI_DECISION_JSON_SCHEMA,
          schemaName: 'support_decision',
          maxOutputTokens: decisionOutputTokens(config.maxOutputChars),
        },
        ...(vision === null ? {} : { vision }),
      });
      if (result.autoJobStop !== undefined) return result.autoJobStop;
      if (attempt === 0 && result.exhausted === 'LOCAL_CAPACITY' && result.attempts === 0)
        return this.deferForRetry(scope, job);
      const answered = result.outcome.outcome === 'OK' && result.step !== null;
      const seenIds = new Set(answered ? result.sight.seen : []);
      // A loaded image is PROCESSED only when the step that ANSWERED was given it. The rows are
      // written only with this job's own transition, in its transaction (TB6 review, S1).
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
      // No configured step could look at a required image: an unseen image hands off.
      if (
        result.exhausted === 'NO_VISION_STEP' ||
        (answered && !required.every((id) => seenIds.has(id)))
      ) {
        return this.handOff(
          scope,
          job,
          fail('content', 'UNSUPPORTED_CONTENT'),
          null,
          null,
          images,
          null,
          imageHandoff,
        );
      }
      if (result.outcome.outcome !== 'OK' || result.step === null) {
        if (result.exhausted === 'KNOWLEDGE_CHANGED') {
          return this.handOff(
            scope,
            job,
            failVerdict('grounding', 'INSUFFICIENT_GROUNDING'),
            null,
            null,
            images,
            null,
            imageHandoff,
          );
        }
        // A provider that refused or produced something unparseable is not "unavailable".
        const invalid =
          result.outcome.outcome === 'INVALID_OUTPUT' ||
          result.outcome.outcome === 'REFUSED_BY_PROVIDER';
        // The customer-facing outcome stays coarse (the handoff reason); the CLASS is the
        // operator's diagnosis, recorded on the job beside it.
        return this.handOff(
          scope,
          job,
          invalid
            ? verdict('handoff_output_invalid', 'AI_OUTPUT_INVALID')
            : verdict('handoff_ai_unavailable', 'AI_UNAVAILABLE'),
          null,
          null,
          images,
          chainFailureClass(result),
          { ...imageHandoff, budgetHandoffReason: budgetHandoffReason(result) },
        );
      }
      const parsed = parse(result.outcome.output);
      const produced = { provider: result.step.provider, model: result.outcome.model };
      if (!parsed.ok) {
        return this.handOff(
          scope,
          job,
          verdict('handoff_output_invalid', 'AI_OUTPUT_INVALID'),
          null,
          produced,
          images,
          parsed.failure.failureClass,
          imageHandoff,
        );
      }
      let decision = withoutUngroundedNetworkEvidence(parsed.decision);
      const handOffAnswer = (
        failed: Extract<AutoVerdict, { pass: false }>,
        write = images,
        extra: HandoffExtra = {},
      ) =>
        this.handOff(scope, job, failed, decision, produced, write, null, {
          ...extra,
          ...imageHandoff,
        });
      const paymentNeedsTool =
        asksPaymentStatus &&
        (decision.decision === 'NO_ACTION' ||
          ((decision.decision === 'REPLY' || decision.decision === 'ASK_CLARIFYING_QUESTION') &&
            (decision.action?.kind !== 'PAYMENT_STATUS' ||
              (readOnlyRefund && decision.topic !== 'PAYMENT_STATUS'))));
      if (paymentNeedsTool || (followUp === 'STATED' && decision.decision === 'NO_ACTION')) {
        if (attempt === 0) {
          regenerateNote = paymentNeedsTool
            ? 'Use the read-only PAYMENT_STATUS tool for the requested recorded status.'
            : 'Address the newly stated support question; it is not a closing acknowledgement.';
          continue;
        }
        return handOffAnswer(failVerdict('decision', 'DECISION_NOT_REPLY'));
      }

      // 5b. Roadmap A6 — «مرسی», «حل شد»: a NO_ACTION on an allowlisted, non-sensitive topic, when
      // every customer line it would answer only thanks or says it is solved, ends the job
      // silently. No reply, no handoff, no ticket; the conversation stays with the AI.
      // Review of PR #365: the cited-service flag is supplied here too, as on the reply path.
      const silenceFlags: AutoContextFlags = {
        ...context.flags,
        unreconciledCited: decision.factRefs.some(
          (ref) => context.unreconciledAliases?.has(ref) === true,
        ),
      };
      const silence = autoNoActionVerdict({ decision, config, flags: silenceFlags, customerTexts });
      // A NO_ACTION that may not close hands off with the most specific reason (an account under
      // review, a blocked customer…), as the in-transaction recheck of a silent close does.
      if (decision.decision === 'NO_ACTION' && !silence.pass) {
        return handOffAnswer(silence);
      }
      if (silence.pass) {
        return this.closeSilently(
          scope,
          job,
          decision,
          produced,
          customerTexts,
          citedServiceLabels(decision, context.aliases),
          images,
          imageEvidenceStillCurrent,
        );
      }

      // 6. NEXA decides. The clarifying streak is read from the rows, never from the model.
      const grounding = {
        knownAliases: knownAliases(context),
        knownKnowledgeAliases: new Set(context.knowledgeAliases?.keys() ?? []),
      };
      const flags: AutoContextFlags = {
        ...context.flags,
        unreconciledCited: decision.factRefs.some(
          (ref) => context.unreconciledAliases?.has(ref) === true,
        ),
      };
      const guards = autoDecisionGuards({
        decision: parsed.decision,
        config,
        flags,
        actionsEnabled: tools.actions,
        ...grounding,
        clarifyingStreak: await this.deps.jobs.clarifyingStreak(scope, {
          conversationId: conversation.id,
          epoch,
        }),
        otherStreak: await this.deps.jobs.otherStreak(scope, {
          conversationId: conversation.id,
          epoch,
        }),
      });
      const citedLabels = citedServiceLabels(decision, context.aliases);
      // Phase 4 PR-1 item 5: an unlinked customer's account question gets the bot's start link.
      if (!guards.pass && guards.sendLink === true && botLink !== null) {
        return this.enqueue(scope, job, decision, produced, grounding, since, images, [], {
          link: botLink,
          citedLabels,
          ...(imageEvidenceStillCurrent === undefined ? {} : { imageEvidenceStillCurrent }),
        });
      }
      if (!guards.pass) {
        // No start link to send (the bot's username is unknown): the identity handoff as before.
        const failed =
          guards.sendLink === true ? failVerdict('identity', 'IDENTITY_UNVERIFIED') : guards;
        return handOffAnswer(failed);
      }
      // 6a. Cross-cutting item 7: the third polite refusal in an epoch is somebody probing.
      if (
        decision.topic === 'POLICY_REFUSAL' &&
        (await this.deps.jobs.refusalCount(scope, { conversationId: conversation.id, epoch })) +
          1 >=
          SUPPORT_AI_REFUSAL_LIMIT
      ) {
        return handOffAnswer(
          failVerdict('refusal_abuse', 'SUSPICIOUS_PROBING'),
          this.withProbingSignal(scope, conversation, epoch, images),
        );
      }
      // 6a'. Phase 4 PR-3 — the decision's tool, resolved ONLY through this payload's alias map.
      // Over the epoch's tool-call limit: tools stop, a soft handoff, the probing signal. A
      // target that is not this customer's is asked for once more, then hands off.
      let tool: PreparedTool | null = null;
      if (tools.actions && this.deps.tools !== undefined) {
        const plan = planAction(decision.action, {
          linked: context.linked,
          services: context.references?.services ?? new Map(),
          catalogue: context.references?.catalogue ?? new Map(),
          botUsername,
        });
        if (plan.kind !== 'none') {
          const toolAction = plan.kind === 'refused' ? plan.action : toolActionOf(plan);
          if (toolAction === 'SEND_SUBSCRIPTION_LINK' && tools.serviceDispatchChecks !== true) {
            return handOffAnswer(failVerdict('tool_scope', 'INSUFFICIENT_GROUNDING'), images, {
              toolAction,
            });
          }
          const used = await this.deps.tools.jobs.toolCallCount(scope, {
            conversationId: conversation.id,
            epoch,
          });
          if (toolCallLimitReached(used)) {
            return handOffAnswer(
              failVerdict('tool_rate_limit', 'SUSPICIOUS_PROBING'),
              this.withProbingSignal(scope, conversation, epoch, images),
              { toolAction },
            );
          }
          tool =
            plan.kind === 'refused'
              ? null
              : await this.prepareTool(
                  scope,
                  conversation.customerId,
                  plan,
                  botUsername,
                  trigger?.text,
                );
          if (tool === null) {
            if (attempt === 0) {
              regenerateNote = TOOL_SCOPE_REGENERATE_NOTE;
              continue;
            }
            return handOffAnswer(failVerdict('tool_scope', 'INSUFFICIENT_GROUNDING'), images, {
              toolAction,
            });
          }
        }
      }
      // 6b. Cross-cutting item 3 — the output validator; Roadmap A3 — advice the customer already
      // received in this epoch is not sent again. Either is asked for once more, then hands off.
      // Phase 4 PR-3: a subscription link is validated WITH the reply, against an allowance that
      // holds that one link only because this reply sends it.
      if (tool?.serviceChoice === true) {
        decision = {
          ...decision,
          decision: 'ASK_CLARIFYING_QUESTION',
          replyText: tool.extra ?? '',
        };
      }
      const policy = checkOutputPolicy(
        tool?.serviceChoice === true
          ? decision.replyText
          : tool?.validated === true && tool.extra !== null
            ? `${parsed.decision.replyText}\n\n${tool.extra}`
            : parsed.decision.replyText,
        allowanceWith(tool?.allowLinks ?? []),
        this.deps.clock.now(),
      );
      const repeated = autoRepeatedAdviceGuard(
        decision,
        transcript,
        since,
        await this.repeatsFailedNativeAdvice(
          scope,
          conversation.customerId,
          job,
          trigger,
          decision,
          since,
        ),
      );
      const broken = care?.violates(decision.replyText + '\n' + (tool?.extra ?? '')) === true;
      const refused =
        !policy.ok || broken ? failVerdict('output_policy', 'OUTPUT_POLICY') : repeated;
      if (!refused.pass) {
        if (attempt === 0) {
          regenerateNote = broken
            ? RULE_REGENERATE_NOTE
            : policy.ok
              ? REPEATED_ADVICE_REGENERATE_NOTE
              : outputPolicyRegenerationNote(policy.violation);
          continue;
        }
        return handOffAnswer(refused);
      }
      // A8 review N2: the titles it cited, so the next request's knowledge query can read them.
      const knowledgeLabels = resolveKnowledgeLabels(
        decision.knowledgeRefs,
        context.knowledgeAliases,
      );
      // Phase 4 PR-3: the label, the tool's text and buttons, «مشکل حل شد؟», «👤 پشتیبان انسانی».
      const message = await this.composeMessage(scope, tools, {
        reply: tool?.serviceChoice === true ? '' : decision.replyText,
        extra: tool?.extra ?? null,
        actionButton: tool?.button ?? null,
        feedback:
          tool?.serviceChoice !== true &&
          tools.actions &&
          tools.feedback &&
          decision.decision === 'REPLY',
      });
      if (message === 'TOO_LONG') {
        return handOffAnswer(failVerdict('reply_bounds', 'REPLY_OUT_OF_BOUNDS'));
      }
      return this.enqueue(
        scope,
        job,
        decision,
        produced,
        grounding,
        since,
        images,
        knowledgeLabels,
        {
          link: null,
          citedLabels,
          ...(knowledgeStillCurrent === undefined ? {} : { knowledgeStillCurrent }),
          ...(imageEvidenceStillCurrent === undefined ? {} : { imageEvidenceStillCurrent }),
          ...(photoScope === null || sourceProofs.size === 0
            ? {}
            : {
                imageSourceVersions: {
                  customerId: photoScope.customerId,
                  controlEpoch: epoch,
                  configVersion,
                  sources: [...sourceProofs].map(([messageId, contentVersion]) => ({
                    messageId,
                    contentVersion,
                  })),
                },
              }),
          ...(notes === undefined || photoScope === null || result.imageNotes === undefined
            ? {}
            : {
                recordViewedNotes: async (at: Date, tx: TransactionScope) => {
                  for (const note of result.imageNotes ?? []) {
                    await notes.record(photoScope.scope, conversation.id, note, produced, at, tx);
                  }
                },
              }),
          knowledgeCited:
            tool?.serviceChoice === true || tool?.toolAction === 'PAYMENT_STATUS'
              ? null
              : citedKnowledgeRevisions(decision.knowledgeRefs, context.knowledgeRevisionsByAlias),
          ...(context.knowledgeVersions === undefined
            ? {}
            : { knowledgeVersions: context.knowledgeVersions }),
          ...(message === null ? {} : { message }),
          ...(tool === null ? {} : { tool }),
        },
      );
    }
  }

  /**
   * The content, blocked-customer and loop guards, on the trigger and the counts as they are
   * NOW (in `tx` when given). Run before the provider call (`customerBlocked` from the payload)
   * and again in the enqueue transaction (from the in-transaction facts).
   */
  private async preflight(
    scope: ScopeContext,
    job: SupportAiJobRecord,
    conversationId: string,
    config: {
      readonly sessionReplyBudget: number;
      readonly maxAutoRepliesPerHour: number;
      /** Phase 4 PR-3: a voice / sticker / file is answered (tools on), not handed off. */
      readonly otherIsAnswerable?: boolean;
    },
    customerBlocked: boolean,
    now: Date,
    tx?: unknown,
  ): Promise<{ readonly verdict: AutoVerdict; readonly trigger: BusinessMessageRecord | null }> {
    const epoch = job.controlEpoch ?? -1;
    const [trigger, counts, sessionReplies] = await Promise.all([
      this.deps.messages.findByTelegramId(
        scope,
        conversationId,
        job.triggerTelegramMessageId ?? -1,
        tx,
      ),
      this.deps.outbound.countAuto(
        scope,
        {
          conversationId,
          epoch,
          since: new Date(now.getTime() - SUPPORT_AI_AUTO_WINDOW.windowSeconds * 1000),
        },
        tx,
      ),
      this.deps.jobs.sessionReplyCount(scope, { conversationId, epoch, now }, tx),
    ]);
    const verdict = autoPreflight({
      trigger:
        trigger === null
          ? null
          : {
              origin: trigger.origin,
              kind: trigger.kind,
              text: trigger.text,
              deleted: trigger.deletedAt !== null,
            },
      customerBlocked,
      sessionReplies,
      autoInWindow: counts.inWindow,
      sessionReplyBudget: config.sessionReplyBudget,
      maxPerWindow: config.maxAutoRepliesPerHour,
      otherIsAnswerable: config.otherIsAnswerable === true,
    });
    return { verdict, trigger };
  }

  /**
   * TB6 telemetry: one row per customer image considered; never a byte, file id or URL.
   * Returned as a write the job's own transition runs in its transaction, AFTER that transition
   * succeeded (TB6 review, S1): a job replaced or dropped meanwhile records no rows, and a
   * stopped tenant none either.
   */
  private imageWriter(
    scope: ScopeContext,
    jobId: string,
    skipped: ReadonlyMap<string, SupportAiImageSkipReason>,
    loaded: ReadonlyMap<string, { image: TranscriptImage; byteSize: number }>,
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

  private async repeatsFailedNativeAdvice(
    scope: ScopeContext,
    customerId: string | null,
    job: SupportAiJobRecord,
    trigger: BusinessMessageRecord | null,
    decision: SupportAiDecision,
    since: Date | null,
    tx?: TransactionScope,
  ): Promise<boolean> {
    if (
      customerId === null ||
      trigger?.kind !== 'TEXT' ||
      !TROUBLESHOOTING_TOPICS.has(decision.topic)
    )
      return false;
    return (
      (await this.deps.troubleshooting?.matchesFailedAdvice(
        scope,
        {
          channel: 'BUSINESS',
          threadId: job.conversationId,
          customerId,
          epoch: job.controlEpoch ?? -1,
        },
        { messageId: trigger.id, businessVersion: trigger.contentVersion, text: trigger.text },
        decision.replyText,
        since,
        tx,
      )) === true
    );
  }

  /** A job claimed too many times without a result: repeated failure hands off. */
  async giveUp(scope: ScopeContext, job: SupportAiJobRecord): Promise<AutoJobResult> {
    return this.handOff(
      scope,
      job,
      verdict('handoff_ai_unavailable', 'AI_UNAVAILABLE'),
      null,
      null,
    );
  }

  /**
   * Phase 4 PR-1 item 8 — a job whose `produce` THREW (a context builder, a reader, a bug). The
   * first time, its lease is moved to `SUPPORT_AI_JOB_RETRY_DELAY_MS` from now so it is claimed
   * once more, and the operations log is told (the job and conversation ids only). A job that
   * throws again hands off (`giveUp`), so the customer is never left with neither a reply nor a
   * person — the loop meanwhile goes on to the next job instead of holding the lease for minutes.
   */
  async recoverFromException(
    scope: ScopeContext,
    job: SupportAiJobRecord,
  ): Promise<AutoJobResult | 'RETRY'> {
    if (job.attempts >= 2) return this.giveUp(scope, job);
    return this.inJobTransaction(scope, job, undefined, async (tx, now) => {
      const released = await this.deps.jobs.releaseLease(
        scope,
        job,
        new Date(now.getTime() + SUPPORT_AI_JOB_RETRY_DELAY_MS),
        now,
        tx,
      );
      if (!released) return 'GONE' as const;
      await this.deps.opsLog?.record(
        scope,
        {
          code: SUPPORT_AI_JOB_EXCEPTION_CODE,
          severity: 'ERROR',
          message:
            'An automatic support-AI job failed with an error; it is retried once, then handed to a person.',
          dedupeKey: `${SUPPORT_AI_JOB_EXCEPTION_CODE}:${job.id}`,
          context: { operationId: job.id, conversationId: job.conversationId },
        },
        tx,
      );
      return 'RETRY' as const;
    });
  }

  /**
   * The reply onto the lane, in ONE transaction that decides again on what is true NOW
   * (substitute review of PR #202, finding 1). Under the conversation's lock: the epoch and the
   * state; then the configuration (the mode, and every guard that reads it — the allowlist, the
   * confidence, the bounds, the loop limit, the clarifying limit), the trigger (still the
   * customer's, not deleted), the loop counts, the clarifying streak, and the customer's account
   * facts, each read in this transaction. The deterministic guards run again on them; one that now fails HANDS OFF, in this transaction,
   * instead of enqueueing — the provider call can take minutes, and a guard that passed on the
   * facts of before it is not a guard.
   */
  private async enqueue(
    scope: ScopeContext,
    job: SupportAiJobRecord,
    decision: SupportAiDecision,
    produced: { readonly provider: SupportAiProvider; readonly model: string } | null,
    grounding: {
      readonly knownAliases: ReadonlySet<string>;
      readonly knownKnowledgeAliases: ReadonlySet<string>;
    },
    /** Where this epoch's AI part began (`epochStartedAt`): the repeated-advice window. */
    since: Date | null,
    images?: ImageWrite,
    knowledgeLabels: readonly string[] = [],
    /**
     * Phase 4 PR-1: `link` set — the decision guards sent an unlinked customer's account question
     * to the bot's start link, and this enqueues the templated message instead of the model's
     * words. `citedLabels`: the panel usernames of the services the decision cites.
     */
    extra: {
      readonly link: string | null;
      readonly citedLabels: readonly string[];
      /** Phase 4 PR-3: the composed message (label, tool text, buttons) in place of the reply. */
      readonly message?: ComposedMessage;
      readonly tool?: PreparedTool;
      readonly followupInvite?: boolean;
      readonly screenshotTextQuestion?: boolean;
      readonly diagnosis?: TroubleshootingDispatchProof;
      readonly paymentChoiceSelection?: boolean;
      readonly knowledgeStillCurrent?: (tx: TransactionScope) => Promise<boolean>;
      readonly knowledgeVersions?: readonly SupportKnowledgeVersionRef[];
      readonly knowledgeCited?: readonly SupportKnowledgeRevisionRef[] | null;
      readonly recordViewedNotes?: ImageWrite;
      readonly imageEvidenceStillCurrent?: (tx: TransactionScope) => Promise<boolean>;
      readonly imageSourceVersions?: OutboundImageSourceVersions;
    } = {
      link: null,
      citedLabels: [],
    },
  ): Promise<AutoJobResult> {
    return this.inJobTransaction(scope, job, images, async (tx, now) => {
      const { config } = await this.deps.configs.get(scope, tx);
      if (config.mode !== 'AUTO_REPLY_SAFE')
        return this.finish(scope, job, 'dropped_mode', now, tx);
      // The conversation's lock first, so the facts below are read against a conversation no
      // human signal can move until this commits (`enqueueAutoSend` re-takes the same lock).
      const conversation = await this.deps.conversations.lockById(scope, job.conversationId, tx);
      if ((await extra.imageEvidenceStillCurrent?.(tx)) === false) {
        return this.handOffWithdrawnImage(scope, job, now, tx);
      }
      const flags = await this.deps.facts.autoGuardFlags(
        scope,
        conversation?.customerId ?? null,
        tx,
        {
          since: new Date(now.getTime() - SUPPORT_AI_UNDER_REVIEW_WINDOW_DAYS * 86_400_000),
          serviceLabels: extra.citedLabels,
        },
      );
      const { verdict: preflight, trigger } = await this.preflight(
        scope,
        job,
        job.conversationId,
        config,
        flags.customerBlocked,
        now,
        tx,
      );
      const tools = await this.toolSettings(scope, tx);
      if (
        extra.diagnosis !== undefined &&
        !(await this.troubleshootingStillCurrent(scope, job.conversationId, extra.diagnosis, tx))
      )
        return this.finish(scope, job, 'dropped_state', now, tx);
      if (
        extra.diagnosis !== undefined &&
        (await this.deps.troubleshooting?.priorReplyMayHaveArrived(
          scope,
          'BUSINESS',
          job.conversationId,
          extra.diagnosis,
          tx,
        )) === true
      ) {
        return this.handOffChecked(
          scope,
          job,
          failVerdict('repeated_advice', 'REPEATED_ADVICE'),
          null,
          null,
          now,
          tx,
        );
      }
      if (extra.screenshotTextQuestion === true) {
        if (
          !tools.actions ||
          (await this.deps.troubleshooting?.allowsCustomerErrorTextQuestion?.(scope, tx)) !== true
        )
          return this.finish(scope, job, 'dropped_mode', now, tx);
        if (trigger?.kind !== 'PHOTO' || !isStandaloneScreenshotErrorCaption(trigger.text)) {
          return this.finish(scope, job, 'dropped_state', now, tx);
        }
      }
      if (extra.followupInvite === true) {
        if (tools.followupInvite !== true) return this.finish(scope, job, 'dropped_mode', now, tx);
        if (followUpQuestionOf(trigger?.text ?? null) !== 'INVITE') {
          return this.finish(scope, job, 'dropped_state', now, tx);
        }
      }
      const recheck: AutoVerdict = !preflight.pass
        ? preflight
        : autoDecisionGuards({
            decision,
            config,
            flags,
            // Phase 4 PR-3: the switch as it is NOW, read in this transaction.
            actionsEnabled: tools.actions,
            serverRenderedPayment: extra.paymentChoiceSelection === true,
            ...grounding,
            clarifyingStreak: await this.deps.jobs.clarifyingStreak(
              scope,
              { conversationId: job.conversationId, epoch: job.controlEpoch ?? -1 },
              tx,
            ),
            otherStreak: await this.deps.jobs.otherStreak(
              scope,
              { conversationId: job.conversationId, epoch: job.controlEpoch ?? -1 },
              tx,
            ),
          });
      // The link path is decided again too. Chosen before the call, it stays the link (a
      // template, never the model's words — the model answered an unlinked context) unless a
      // guard other than identity now fails.
      const linkStill =
        extra.link !== null && (recheck.pass || (!recheck.pass && recheck.sendLink === true));
      if (!recheck.pass && !linkStill) {
        const failed =
          recheck.sendLink === true ? failVerdict('identity', 'IDENTITY_UNVERIFIED') : recheck;
        return this.handOffChecked(scope, job, failed, decision, produced, now, tx);
      }
      if (linkStill && extra.link !== null && produced !== null) {
        return this.enqueueLink(scope, job, decision, produced, extra.link, now, tx);
      }
      /*
       * Review of PR #248, CX5 — repeated advice, decided again on what is DELIVERED now. The
       * check before the provider call read the transcript as it was then; an earlier automatic
       * reply can reach DELIVERED while the provider is thinking, and this reply would repeat
       * it. Read again here, under the conversation's lock taken above, with the same predicate;
       * a repeat hands off exactly as the earlier check does (or drops, if the conversation
       * moved on).
       */
      const deliveredNow = await readSupportTranscript(
        this.deps,
        scope,
        job.conversationId,
        SUPPORT_TRANSCRIPT_READ_LINES,
        tx,
      );
      if (extra.followupInvite === true) {
        const newest = deliveredNow.findLast((line) => line.origin === 'INBOUND');
        if (newest?.id !== trigger?.id) return this.finish(scope, job, 'dropped_state', now, tx);
      }
      /*
       * The CX5 follow-up: an earlier automatic reply of this epoch still PENDING (or
       * UNCONFIRMED — it may have reached the customer) is advice given too. Delivered or not,
       * it is on its way; this reply would repeat it beside it.
       */
      const onItsWay = (
        await this.deps.outbound.undeliveredAuto(
          scope,
          { conversationId: job.conversationId, epoch: job.controlEpoch ?? -1 },
          tx,
        )
      ).map((row) => ({
        origin: 'OWN_ECHO' as const,
        author: 'AI_AUTO' as const,
        text: row.body,
        sentAt: row.createdAt,
      }));
      const repeated = autoRepeatedAdviceGuard(
        decision,
        [...deliveredNow, ...onItsWay],
        since,
        await this.repeatsFailedNativeAdvice(
          scope,
          conversation?.customerId ?? null,
          job,
          trigger,
          decision,
          since,
          tx,
        ),
      );
      if (!repeated.pass)
        return this.handOffChecked(scope, job, repeated, decision, produced, now, tx);
      // Phase 4 PR-3: the service a link is sent for is read again in THIS transaction — still
      // this customer's, still the same link (a transfer or a rotation during the provider call
      // must not send the old owner, or the old link).
      const linkSent = extra.tool?.linkSent ?? null;
      if (linkSent !== null && !(await this.linkStillTrue(scope, conversation, linkSent, tx))) {
        return this.handOffChecked(
          scope,
          job,
          failVerdict('tool_scope', 'INSUFFICIENT_GROUNDING'),
          decision,
          produced,
          now,
          tx,
          null,
          extra.tool === undefined ? {} : { toolAction: extra.tool.toolAction },
        );
      }
      if ((await (extra.knowledgeStillCurrent ?? job.recheckEvidence)?.(tx)) === false) {
        // Stale output and its summary are no longer suitable evidence for handoff.
        return this.handOffChecked(
          scope,
          job,
          failVerdict('grounding', 'INSUFFICIENT_GROUNDING'),
          null,
          produced,
          now,
          tx,
        );
      }
      if (extra.tool?.toolAction === 'SEND_SUBSCRIPTION_LINK') {
        const currentTools = await this.toolSettings(scope, tx, true);
        if (!currentTools.actions || currentTools.serviceDispatchChecks !== true) {
          return this.handOffChecked(
            scope,
            job,
            failVerdict('tool_scope', 'INSUFFICIENT_GROUNDING'),
            null,
            produced,
            now,
            tx,
            null,
            { toolAction: extra.tool.toolAction },
          );
        }
      }
      let message = extra.message;
      let paymentChoice = null;
      let paymentDispatchProof: PaymentDispatchProof | null =
        extra.diagnosis ??
        this.preparer.subscriptionDispatchProof(
          conversation?.customerId ?? null,
          extra.tool,
          trigger?.text ?? null,
        );
      if (extra.tool?.toolAction === 'PAYMENT_STATUS') {
        if (!tools.actions) {
          return this.handOffChecked(
            scope,
            job,
            failVerdict('handoff_topic', 'HANDOFF_TOPIC'),
            decision,
            produced,
            now,
            tx,
          );
        }
        const customerId = conversation?.customerId ?? null;
        const paymentSelection =
          tools.paymentDispatchChecks === true && tools.paymentSelection === true;
        const choice =
          paymentSelection &&
          extra.paymentChoiceSelection === true &&
          customerId !== null &&
          trigger !== null
            ? await this.deps.jobs.pendingPaymentChoice(
                scope,
                {
                  conversationId: job.conversationId,
                  customerId,
                  epoch: job.controlEpoch ?? -1,
                  now,
                  triggerTelegramId: trigger.telegramMessageId,
                },
                tx,
              )
            : null;
        const money = autoMoneyGuard([trigger?.text ?? null], true);
        if (!money.pass) {
          return this.handOffChecked(scope, job, money, decision, produced, now, tx);
        }
        const fresh =
          customerId === extra.tool.paymentStatus?.customerId &&
          (extra.paymentChoiceSelection !== true || choice !== null)
            ? await this.preparer.preparePaymentStatus(
                scope,
                customerId,
                trigger?.text ?? null,
                tx,
                extra.tool.paymentStatus?.paymentId,
                choice ?? undefined,
                paymentSelection,
                tools.paymentDispatchChecks === true,
              )
            : null;
        if (
          fresh === null ||
          fresh.paymentStatus?.refundInquiry !== extra.tool.paymentStatus?.refundInquiry
        ) {
          return this.handOffChecked(
            scope,
            job,
            failVerdict('tool_scope', 'INSUFFICIENT_GROUNDING'),
            decision,
            produced,
            now,
            tx,
            null,
            { toolAction: 'PAYMENT_STATUS' },
          );
        }
        const paymentStatus = fresh.paymentStatus;
        paymentChoice = paymentStatus?.offer ?? null;
        if (tools.paymentDispatchChecks === true) {
          paymentDispatchProof = paymentStatusProof(paymentStatus, choice !== null);
        }
        if (extra.paymentChoiceSelection === true || paymentChoice !== null) {
          const currentTools = await this.toolSettings(scope, tx);
          if (
            paymentDispatchProof === null ||
            !currentTools.actions ||
            currentTools.paymentDispatchChecks !== true ||
            currentTools.paymentSelection !== true
          )
            return this.finish(scope, job, 'dropped_mode', now, tx);
        }
        if (
          paymentStatus?.overdueSummary != null &&
          paymentStatus.paymentId === extra.tool.paymentStatus?.paymentId &&
          fresh.extra !== null
        ) {
          return this.handOffChecked(
            scope,
            job,
            PAYMENT_CHECKED,
            decision,
            produced,
            now,
            tx,
            null,
            {
              summary: paymentStatus.overdueSummary.slice(0, BUSINESS_ESCALATION_SUMMARY_MAX),
              kind: 'HARD',
              toolAction: 'PAYMENT_STATUS',
              ...(tools.paymentDispatchChecks === true
                ? {}
                : { notice: { body: fresh.extra, buttons: null } }),
            },
          );
        }
        const refreshed = await this.composeMessage(
          scope,
          tools,
          {
            reply: '',
            extra: fresh.extra,
            actionButton: null,
            feedback:
              !paymentStatus?.needsReference &&
              !paymentStatus?.refundInquiry &&
              tools.feedback &&
              decision.decision === 'REPLY',
          },
          tx,
        );
        if (refreshed === null || refreshed === 'TOO_LONG') {
          return this.handOffChecked(
            scope,
            job,
            failVerdict('reply_bounds', 'REPLY_OUT_OF_BOUNDS'),
            decision,
            produced,
            now,
            tx,
          );
        }
        message = refreshed;
      }
      const queued = await this.deps.control.enqueueAutoSend(
        scope,
        {
          conversationId: job.conversationId,
          controlEpoch: job.controlEpoch ?? -1,
          text: message?.text ?? decision.replyText.trim(),
          idempotencyKey:
            extra.followupInvite === true
              ? `support-ai:auto-followup:${job.id}`
              : `support-ai:auto:${job.id}`,
          now,
          ...(message === undefined ? {} : { id: message.rowId, buttons: message.buttons }),
        },
        tx,
      );
      if ('refused' in queued) {
        return this.finish(scope, job, `dropped_${queued.refused}`, now, tx, {
          decision,
          produced,
        });
      }
      const outcome = decision.decision === 'ASK_CLARIFYING_QUESTION' ? 'sent_clarifying' : 'sent';
      const ok = await this.deps.jobs.finishAuto(
        scope,
        job.id,
        {
          expectedAttempt: job.attempts,
          expectedClaimedUntil: job.claimedUntil,
          expectedDispatchClaimToken: job.dispatchClaimToken,
          state: 'SENT',
          outcome,
          decision,
          provider: produced?.provider ?? null,
          model: produced?.model ?? null,
          sentOutboundId: queued.row.id,
          knowledgeLabels,
          incidentSnapshot: job.incidentSnapshot,
          knowledgeVersions:
            extra.tool?.toolAction === 'PAYMENT_STATUS' ? null : (extra.knowledgeVersions ?? null),
          knowledgeCited: extra.knowledgeCited ?? null,
          ...(extra.imageSourceVersions === undefined
            ? {}
            : { imageSourceVersions: extra.imageSourceVersions }),
          paymentChoice,
          paymentDispatchProof,
          toolAction: extra.tool?.toolAction ?? null,
          now,
        },
        tx,
      );
      if (!ok) throw new JobGone();
      await job.notePosted?.(tx, queued.row.id, now);
      if (config.visionEnabled) await extra.recordViewedNotes?.(now, tx);
      if (linkSent !== null && conversation !== null) {
        await this.recordLinkSent(scope, job, conversation, linkSent.username, tx);
      }
      return outcome;
    });
  }

  /** Recheck a screenshot-derived reply inside the native Business send stamp. */
  async dispatchImageSourcesStillCurrent(
    scope: ScopeContext,
    conversationId: string,
    imageSourceVersions: unknown,
    tx: TransactionScope,
  ): Promise<boolean> {
    const notes = this.deps.imageNotes;
    const proof = outboundImageSourceVersionsSchema.safeParse(imageSourceVersions);
    if (notes === undefined || !proof.success || isSystemContext(scope)) return false;
    const { customerId, controlEpoch, configVersion, sources } = proof.data;
    const { config, version } = await this.deps.configs.get(scope, tx, true);
    if (
      version !== configVersion ||
      !(await this.deps.chain.customerVisionStepConfigured(scope, config, tx))
    )
      return false;
    const now = this.deps.clock.now();
    for (const source of sources) {
      if (
        !(await notes.sourceIsCurrent(
          scope,
          { ...source, conversationId, customerId, controlEpoch, transferred: true },
          now,
          tx,
        ))
      )
        return false;
    }
    return true;
  }

  /**
   * Phase 4 PR-1 item 5 — the bot's start link to an unlinked customer, in the enqueue's
   * transaction: the template rendered now (never the model's words), enqueued under the
   * captured epoch like any automatic reply. A template that cannot render hands off instead.
   */
  private async enqueueLink(
    scope: ScopeContext,
    job: SupportAiJobRecord,
    decision: SupportAiDecision,
    produced: { readonly provider: SupportAiProvider; readonly model: string },
    link: string,
    now: Date,
    tx: TransactionScope,
  ): Promise<AutoJobResult> {
    let text: string;
    try {
      text =
        (await this.deps.templates?.render(
          scope,
          SUPPORT_AI_LINK_ACCOUNT_TEMPLATE_KEY as Parameters<TemplateResolver['render']>[1],
          { botLink: link },
          undefined,
          tx,
        )) ?? '';
    } catch {
      text = '';
    }
    if (text.trim() === '') {
      return this.handOffChecked(
        scope,
        job,
        failVerdict('identity', 'IDENTITY_UNVERIFIED'),
        decision,
        produced,
        now,
        tx,
      );
    }
    // Review of PR #369: composed like every other automatic reply — the AI label when it is on,
    // and «👤 پشتیبان انسانی» (plus the bot's open button) when the tools are on.
    const tools = await this.toolSettings(scope, tx);
    const open =
      tools.actions && botUsernameOf(link) !== null
        ? await this.button(scope, SUPPORT_AI_TEMPLATE_KEYS.buttonOpenBot, { url: link })
        : null;
    const message = await this.composeMessage(scope, tools, {
      reply: text,
      extra: null,
      actionButton: open,
      feedback: false,
    });
    if (message === 'TOO_LONG') {
      return this.handOffChecked(
        scope,
        job,
        failVerdict('identity', 'IDENTITY_UNVERIFIED'),
        decision,
        produced,
        now,
        tx,
      );
    }
    const queued = await this.deps.control.enqueueAutoSend(
      scope,
      {
        conversationId: job.conversationId,
        controlEpoch: job.controlEpoch ?? -1,
        text: message?.text ?? text.trim(),
        idempotencyKey: `support-ai:auto:${job.id}`,
        now,
        ...(message === null ? {} : { id: message.rowId, buttons: message.buttons }),
      },
      tx,
    );
    if ('refused' in queued) {
      return this.finish(scope, job, `dropped_${queued.refused}`, now, tx, { decision, produced });
    }
    const ok = await this.deps.jobs.finishAuto(
      scope,
      job.id,
      {
        expectedAttempt: job.attempts,
        expectedClaimedUntil: job.claimedUntil,
        expectedDispatchClaimToken: job.dispatchClaimToken,
        state: 'SENT',
        outcome: 'sent_link',
        incidentSnapshot: job.incidentSnapshot,
        decision,
        provider: produced.provider,
        model: produced.model,
        sentOutboundId: queued.row.id,
        knowledgeLabels: [],
        now,
      },
      tx,
    );
    if (!ok) throw new JobGone();
    return 'sent_link';
  }

  // -------------------------------------------------------------------------------------------
  // Phase 4 PR-3 — tools, deep links, check-before-handoff, the unsupported-content reply.
  // -------------------------------------------------------------------------------------------

  /** The owner's three switches; everything off without the PR-3 wiring. */
  private async toolSettings(
    scope: ScopeContext,
    tx?: unknown,
    lockActions = false,
  ): ReturnType<SupportAiToolSettings['read']> {
    if (this.deps.tools === undefined) {
      // The label is the one switch that does not need the tools; without the wiring, none.
      return SUPPORT_AI_TOOLS_OFF;
    }
    return this.deps.tools.settings.read(scope, tx, lockActions);
  }

  /** A template rendered for the customer, or null when it cannot render (or is empty). */
  private render(
    scope: ScopeContext,
    key: string,
    values: Readonly<Record<string, string>> = {},
    tx?: TransactionScope,
  ): Promise<string | null> {
    return this.preparer.render(scope, key, values, tx);
  }

  /** A button whose label is a template; null when the label cannot render. */
  private button(
    scope: ScopeContext,
    labelKey: string,
    target: { readonly url: string } | { readonly callbackData: string },
    tx?: TransactionScope,
  ): Promise<BusinessOutboundButton | null> {
    return this.preparer.button(scope, labelKey, target, tx);
  }

  /** What one planned tool adds to the reply (`SupportToolPreparer`); null when it cannot. */
  private prepareTool(
    scope: ScopeContext,
    customerId: string | null,
    plan: Exclude<ActionPlan, { kind: 'none' } | { kind: 'refused' }>,
    botUsername: string | null,
    customerText?: string | null,
  ): Promise<PreparedTool | null> {
    return this.preparer.prepareCustomerTool(
      scope,
      customerId,
      plan,
      botUsername,
      customerText ?? null,
    );
  }

  /** Where the payments a check reads begin: `SUPPORT_AI_PAYMENT_CHECK_WINDOW_DAYS` back. */
  private checkSince(): Date {
    return this.preparer.checkSince();
  }

  /**
   * The message an automatic reply becomes, with the tools or the label on: the label line, the
   * reply, the tool's text, «مشکل حل شد؟» and the keyboard — the tool's button, 👍 / 👎 and
   * «👤 پشتیبان انسانی», each callback bound to this message's own row id. Null when neither the
   * tools nor the label are on (the reply goes as it is); `TOO_LONG` when it would not fit.
   */
  private async composeMessage(
    scope: ScopeContext,
    tools: { readonly actions: boolean; readonly label: boolean; readonly feedback: boolean },
    parts: {
      readonly reply: string;
      readonly extra: string | null;
      readonly actionButton: BusinessOutboundButton | null;
      readonly feedback: boolean;
    },
    tx?: TransactionScope,
    rowId = this.deps.ids.uuid(),
  ): Promise<ComposedMessage | 'TOO_LONG' | null> {
    if (!tools.actions && !tools.label) return null;
    const keys = SUPPORT_AI_TEMPLATE_KEYS;
    const label = tools.label ? await this.render(scope, keys.label, {}, tx) : null;
    const question = parts.feedback
      ? await this.render(scope, keys.feedbackQuestion, {}, tx)
      : null;
    const yes =
      question === null
        ? null
        : await this.button(
            scope,
            keys.buttonYes,
            {
              callbackData: supportAiCallbackData('yes', rowId),
            },
            tx,
          );
    const no =
      question === null
        ? null
        : await this.button(
            scope,
            keys.buttonNo,
            {
              callbackData: supportAiCallbackData('no', rowId),
            },
            tx,
          );
    const human = tools.actions
      ? await this.button(
          scope,
          keys.buttonHuman,
          {
            callbackData: supportAiCallbackData('human', rowId),
          },
          tx,
        )
      : null;
    const feedback = question !== null && yes !== null && no !== null;
    const text = composeAiMessage({
      label,
      reply: parts.reply,
      extra: parts.extra,
      feedbackQuestion: feedback ? question : null,
    });
    if (text === null) return 'TOO_LONG';
    return {
      rowId,
      text,
      buttons: composeButtons({
        action: parts.actionButton,
        feedback: feedback ? [yes, no] : null,
        human,
      }),
    };
  }

  async paymentStatusStillCurrent(
    scope: ScopeContext,
    row: BusinessOutboundRecord,
    proof: PaymentStatusProof,
    storedChoice: unknown,
    outcome: string | null,
    tx: TransactionScope,
  ): Promise<PaymentStatusDispatch> {
    if (outcome !== 'sent' && outcome !== 'sent_clarifying') return { kind: 'BLOCKED' };
    const conversation = await this.deps.conversations.findById(scope, row.conversationId, tx);
    if (
      conversation?.customerId !== proof.customerId ||
      conversation.controlEpoch !== row.controlEpoch
    )
      return { kind: 'BLOCKED' };
    const facts = await this.preparer.paymentStatusAtDispatch(
      scope,
      conversation.customerId,
      proof,
      storedChoice,
      tx,
    );
    if (facts === null) return { kind: 'BLOCKED' };
    const tools = await this.toolSettings(scope, tx);
    if (
      !tools.actions ||
      tools.paymentDispatchChecks !== true ||
      (requiresPaymentSelection(proof) && tools.paymentSelection !== true) ||
      (await this.deps.configs.get(scope, tx)).config.mode !== 'AUTO_REPLY_SAFE'
    )
      return { kind: 'BLOCKED' };
    const flags = await this.deps.facts.autoGuardFlags(scope, conversation.customerId, tx);
    if (!flags.identityLinked || flags.customerBlocked) return { kind: 'BLOCKED' };
    if ('review' in facts) return { kind: 'REVIEW', evidence: facts.review };
    const current = await this.composeMessage(
      scope,
      tools,
      {
        reply: '',
        extra: facts.text,
        actionButton: null,
        feedback: tools.feedback && proof.kind === 'PAYMENT_STATUS' && outcome === 'sent',
      },
      tx,
      row.id,
    );
    const valid =
      current !== null &&
      current !== 'TOO_LONG' &&
      current.text === row.body &&
      isDeepStrictEqual(current.buttons, row.buttons);
    return { kind: valid ? 'VERIFIED' : 'BLOCKED' };
  }

  /** The link about to be sent is still this customer's, unchanged (read in the enqueue's tx). */
  private async linkStillTrue(
    scope: ScopeContext,
    conversation: BusinessConversationRecord | null,
    sent: NonNullable<PreparedTool['linkSent']>,
    tx: TransactionScope,
  ): Promise<boolean> {
    if (conversation === null || conversation.customerId === null) return false;
    const now = await this.deps.tools?.reader.subscriptionOf(
      scope,
      conversation.customerId,
      sent.serviceId,
      tx,
    );
    if (now === undefined || now === null) return false;
    return sent.link === null ? now.filesOnly && now.link === null : now.link === sent.link;
  }

  /** The ops-log rule: every link (or files button) the AI sends, by the service's username. */
  private async recordLinkSent(
    scope: ScopeContext,
    job: SupportAiJobRecord,
    conversation: BusinessConversationRecord,
    username: string,
    tx: TransactionScope,
  ): Promise<void> {
    await this.deps.opsLog?.record(
      scope,
      {
        code: SUPPORT_AI_LINK_SENT_CODE,
        severity: 'INFO',
        message:
          'The support AI queued an owned subscription link or files button for Telegram Business delivery.',
        dedupeKey: `${SUPPORT_AI_LINK_SENT_CODE}:${job.id}`,
        context: {
          customerId: conversation.customerId,
          conversationId: conversation.id,
          serviceUsername: username,
          deliveryStatus: 'QUEUED',
        },
      },
      tx,
    );
  }

  /**
   * A voice message, a sticker or a non-image file (tools on): ONE templated message asking the
   * customer to type the question, under the captured epoch like any automatic reply. The
   * blocked-customer and loop checks run again in this transaction; the conversation stays
   * with the AI. Voice is never transcribed.
   */
  private async answerUnsupported(
    scope: ScopeContext,
    job: SupportAiJobRecord,
    tools: { readonly actions: boolean; readonly label: boolean; readonly feedback: boolean },
  ): Promise<AutoJobResult> {
    const body = await this.render(scope, SUPPORT_AI_TEMPLATE_KEYS.unsupportedContent);
    const message =
      body === null
        ? null
        : await this.composeMessage(scope, tools, {
            reply: body,
            extra: null,
            actionButton: null,
            feedback: false,
          });
    return this.inJobTransaction(scope, job, undefined, async (tx, now) => {
      if (message === null || message === 'TOO_LONG') {
        return this.handOffChecked(
          scope,
          job,
          fail('content', 'UNSUPPORTED_CONTENT'),
          null,
          null,
          now,
          tx,
        );
      }
      const { config } = await this.deps.configs.get(scope, tx);
      if (config.mode !== 'AUTO_REPLY_SAFE')
        return this.finish(scope, job, 'dropped_mode', now, tx);
      const conversation = await this.deps.conversations.lockById(scope, job.conversationId, tx);
      const flags = await this.deps.facts.autoGuardFlags(
        scope,
        conversation?.customerId ?? null,
        tx,
      );
      const { verdict } = await this.preflight(
        scope,
        job,
        job.conversationId,
        { ...config, otherIsAnswerable: true },
        flags.customerBlocked,
        now,
        tx,
      );
      if (!verdict.pass) return this.handOffChecked(scope, job, verdict, null, null, now, tx);
      return this.enqueueComposed(scope, job, message, 'sent_unsupported_content', null, now, tx);
    });
  }

  /**
   * A composed message onto the lane under the captured epoch, and the job SENT with `outcome`.
   * Refused (the epoch or state moved, the connection cannot send) drops the job.
   */
  private async enqueueComposed(
    scope: ScopeContext,
    job: SupportAiJobRecord,
    message: ComposedMessage,
    outcome: Extract<
      SupportAiAutoOutcome,
      'sent_unsupported_content' | 'sent_payment_ask' | 'sent_payment_delivered'
    >,
    toolAction: Exclude<SupportAiActionKind, 'NONE'> | null,
    now: Date,
    tx: TransactionScope,
    paymentDispatchProof: PaymentDispatchProof | null = null,
  ): Promise<AutoJobResult> {
    const queued = await this.deps.control.enqueueAutoSend(
      scope,
      {
        conversationId: job.conversationId,
        controlEpoch: job.controlEpoch ?? -1,
        text: message.text,
        idempotencyKey: `support-ai:auto:${job.id}`,
        now,
        id: message.rowId,
        buttons: message.buttons,
      },
      tx,
    );
    if ('refused' in queued) return this.finish(scope, job, `dropped_${queued.refused}`, now, tx);
    const ok = await this.deps.jobs.finishAuto(
      scope,
      job.id,
      {
        expectedAttempt: job.attempts,
        expectedClaimedUntil: job.claimedUntil,
        expectedDispatchClaimToken: job.dispatchClaimToken,
        state: 'SENT',
        outcome,
        sentOutboundId: queued.row.id,
        toolAction,
        paymentDispatchProof,
        // A sent job carries the decision behind it (`support_ai_jobs_result_shape_check`):
        // here NEXA's own, deterministic one — the text it sent, never a model's.
        decision: serverDecision(outcome, message.text),
        now,
      },
      tx,
    );
    if (!ok) throw new JobGone();
    return outcome;
  }

  /**
   * Check-before-handoff — a pending link was answered with a thanks («مرسی درست شد»): the matter
   * is closed silently (A6's `no_action`), in a transaction that decides again on the epoch and
   * the state.
   */
  private async closeAcknowledged(
    scope: ScopeContext,
    job: SupportAiJobRecord,
  ): Promise<AutoJobResult> {
    return this.inJobTransaction(scope, job, undefined, async (tx, now) => {
      const conversation = await this.deps.conversations.lockById(scope, job.conversationId, tx);
      if (conversation === null || conversation.controlEpoch !== job.controlEpoch) {
        return this.finish(scope, job, 'dropped_epoch', now, tx);
      }
      if (conversation.state !== 'AI_ACTIVE')
        return this.finish(scope, job, 'dropped_state', now, tx);
      const pending = await this.deps.tools?.jobs.pendingPaymentCheck(
        scope,
        {
          conversationId: conversation.id,
          epoch: conversation.controlEpoch,
          since: new Date(now.getTime() - SUPPORT_AI_SESSION_INACTIVITY_SECONDS * 1000),
          triggerTelegramId: job.triggerTelegramMessageId,
        },
        tx,
      );
      if (pending?.outcome !== 'sent_payment_delivered' || !pending.acceptedBeforeTrigger) {
        return this.handOffChecked(scope, job, PAYMENT_CHECKED, null, null, now, tx, null, {
          kind: 'HARD',
          toolAction: 'PAYMENT_STATUS',
        });
      }
      await this.deps.conversations.touch(scope, conversation.id, { lastAiAt: now, now }, tx);
      return this.finish(scope, job, 'no_action', now, tx);
    });
  }

  /**
   * Check-before-handoff — the customer answered the ONE question, or did not confirm the sent
   * link solved it: a HARD handoff with the Persian summary (the payments found, and what the AI
   * already told the customer). The customer's own words stay in the transcript, never the note.
   */
  private async paymentCheckFollowUp(
    scope: ScopeContext,
    job: SupportAiJobRecord,
    conversation: BusinessConversationRecord,
    pending: {
      readonly outcome: 'sent_payment_delivered' | 'sent_payment_ask';
      readonly acceptedBeforeTrigger: boolean;
    },
    verdict: Extract<AutoVerdict, { pass: false }> = PAYMENT_CHECKED,
  ): Promise<AutoJobResult> {
    const payments =
      conversation.customerId === null || this.deps.tools === undefined
        ? []
        : await this.deps.tools.reader.paymentsForCheck(
            scope,
            conversation.customerId,
            this.checkSince(),
          );
    const summary = paymentCheckSummary({
      customerId: conversation.customerId,
      payments,
      told:
        pending.outcome === 'sent_payment_ask'
          ? PAYMENT_CHECK_SUMMARY_WORDS.afterAsk
          : PAYMENT_CHECK_SUMMARY_WORDS.afterLink,
      ...(pending.acceptedBeforeTrigger
        ? {}
        : {
            deliveryUnconfirmed:
              pending.outcome === 'sent_payment_ask'
                ? PAYMENT_CHECK_SUMMARY_WORDS.beforeAskDelivery
                : PAYMENT_CHECK_SUMMARY_WORDS.beforeLinkDelivery,
          }),
      max: BUSINESS_ESCALATION_SUMMARY_MAX,
    });
    return this.handOff(scope, job, verdict, null, null, undefined, null, {
      summary,
      kind: 'HARD',
      toolAction: 'PAYMENT_STATUS',
    });
  }

  private async handOffMixedPayment(
    scope: ScopeContext,
    job: SupportAiJobRecord,
    customerId: string,
    statusQuestion: string,
    failed: Extract<AutoVerdict, { pass: false }>,
  ): Promise<AutoJobResult> {
    return this.inJobTransaction(scope, job, undefined, async (tx, now) => {
      const { config } = await this.deps.configs.get(scope, tx);
      if (config.mode !== 'AUTO_REPLY_SAFE')
        return this.finish(scope, job, 'dropped_mode', now, tx);
      const conversation = await this.deps.conversations.lockById(scope, job.conversationId, tx);
      if (conversation === null || conversation.controlEpoch !== job.controlEpoch)
        return this.finish(scope, job, 'dropped_epoch', now, tx);
      if (conversation.state !== 'AI_ACTIVE')
        return this.finish(scope, job, 'dropped_state', now, tx);
      const tools = await this.toolSettings(scope, tx);
      const flags = await this.deps.facts.autoGuardFlags(scope, customerId, tx);
      const { verdict, trigger } = await this.preflight(
        scope,
        job,
        conversation.id,
        config,
        flags.customerBlocked,
        now,
        tx,
      );
      const facts =
        tools.actions &&
        verdict.pass &&
        flags.identityLinked &&
        conversation.customerId === customerId &&
        trigger?.contentVersion === job.triggerContentVersion &&
        exactPaymentStatusClause(trigger.text) === statusQuestion
          ? await this.preparer.prepareOwnedStatusForHandoff(scope, customerId, statusQuestion, tx)
          : null;
      const note =
        facts === null
          ? null
          : await this.render(scope, BUSINESS_HANDOFF_NOTICE_TEMPLATE_KEY, {}, tx);
      const body = note === null || facts === null ? null : `${facts.body}\n${note}`;
      return this.handOffChecked(scope, job, failed, null, null, now, tx, null, {
        kind: 'HARD',
        ...(facts === null
          ? {}
          : {
              summary: facts.body.slice(0, BUSINESS_ESCALATION_SUMMARY_MAX),
              toolAction: 'PAYMENT_STATUS',
            }),
        ...(body !== null && Array.from(body).length <= BUSINESS_MESSAGE_TEXT_MAX
          ? { notice: { body, buttons: null } }
          : {}),
        ...(body !== null && facts !== null && tools.paymentDispatchChecks === true
          ? {
              paymentDispatchProof: {
                version: 1,
                kind: 'VERIFIED_HANDOFF',
                customerId,
                paymentId: facts.paymentId,
              },
            }
          : {}),
      });
    });
  }

  async paymentHandoffStillCurrent(
    scope: ScopeContext,
    row: BusinessOutboundRecord,
    proof: PaymentHandoffProof,
    source: { readonly telegramId: number | null; readonly version: number | null },
    tx: TransactionScope,
  ): Promise<boolean> {
    const conversation = await this.deps.conversations.findById(scope, row.conversationId, tx);
    if (
      conversation?.customerId !== proof.customerId ||
      conversation.controlEpoch !== row.controlEpoch ||
      row.buttons !== null
    )
      return false;
    const trigger = (
      await this.deps.messages.recent(scope, row.conversationId, SUPPORT_TRANSCRIPT_READ_LINES, tx)
    ).findLast((entry) => entry.origin === 'INBOUND');
    if (
      trigger === undefined ||
      trigger.deletedAt !== null ||
      trigger.telegramMessageId !== source.telegramId ||
      trigger.contentVersion !== source.version ||
      trigger.kind !== 'TEXT'
    )
      return false;
    const body = await this.currentPaymentHandoffBody(scope, conversation, proof, trigger.text, tx);
    if (body === null || row.body !== body) return false;
    const tools = await this.toolSettings(scope, tx);
    if (
      !tools.actions ||
      tools.paymentDispatchChecks !== true ||
      (await this.deps.configs.get(scope, tx)).config.mode !== 'AUTO_REPLY_SAFE'
    )
      return false;
    const flags = await this.deps.facts.autoGuardFlags(scope, proof.customerId, tx);
    return flags.identityLinked && !flags.customerBlocked;
  }

  private async currentPaymentHandoffBody(
    scope: ScopeContext,
    conversation: BusinessConversationRecord,
    proof: PaymentHandoffProof,
    triggerText: string | null,
    tx: TransactionScope,
  ): Promise<string | null> {
    if (proof.kind === 'CHECKED_HANDOFF') {
      const reader = this.deps.tools?.reader;
      if (
        reader === undefined ||
        !(await reader.lockPaymentForDelivery(scope, proof.customerId, proof.paymentId, tx))
      )
        return null;
      const selection = paymentReferencesFrom(triggerText);
      const payments = await this.preparer.paymentsForSelection(
        scope,
        proof.customerId,
        selection,
        tx,
      );
      const branch = paymentCheckBranch(payments, selection);
      if (!('payment' in branch) || branch.payment.paymentId !== proof.paymentId) return null;
      if (branch.kind === 'SETTLED_DELIVERED') {
        const botLink = await this.botLinkOf(scope, conversation.botInstanceId, tx);
        const tool = await this.preparer.prepare(
          scope,
          proof.customerId,
          { kind: 'subscription_link', serviceId: branch.service.serviceId },
          botUsernameOf(botLink),
          null,
          tx,
        );
        if (tool !== null) return null;
      }
      return this.paymentCheckNotice(scope, branch, tx);
    }
    const question = exactPaymentStatusClause(triggerText);
    if (question === null) return null;
    const facts = await this.preparer.prepareOwnedStatusForHandoff(
      scope,
      proof.customerId,
      question,
      tx,
    );
    if (facts === null || facts.paymentId !== proof.paymentId) return null;
    const note = await this.render(scope, BUSINESS_HANDOFF_NOTICE_TEMPLATE_KEY, {}, tx);
    return note === null ? null : `${facts.body}\n${note}`;
  }

  /**
   * Check-before-handoff («paid but not received», the owner's decision): before the HARD
   * handoff, the AI reads this customer's payments (and the service a confirmed one delivered)
   * and answers from facts in ONE message —
   *
   *  - not linked: the bot link, and a hard handoff;
   *  - a payment with review evidence: «ثبت شده و در حال بررسی است» with its
   *    tracking code, no outcome promised, and a hard handoff;
   *  - another recorded state: say that state and preserve the handoff;
   *  - confirmed, but no delivered service to give: said so, and a hard handoff;
   *  - confirmed and delivered: that service's link (or files button) with «مشکل حل شد؟» — no
   *    handoff yet; a thanks or 👍 closes it, anything else hands off, hard;
   *  - missing or ambiguous: ONE question for the code or the amount and time; the next
   *    message hands off, hard, with it.
   *
   * The handoff note always carries the Persian summary. Never a promise that money comes back,
   * never a credit, a re-provisioning or a cancellation: the AI only reads.
   */
  private async paymentCheck(
    scope: ScopeContext,
    job: SupportAiJobRecord,
    conversation: BusinessConversationRecord,
    linked: boolean,
    botLink: string | null,
    selection: ReturnType<typeof paymentReferencesFrom>,
    canClarify = true,
  ): Promise<AutoJobResult> {
    const used = await this.deps.tools?.jobs.toolCallCount(scope, {
      conversationId: conversation.id,
      epoch: job.controlEpoch ?? -1,
    });
    if (used !== undefined && toolCallLimitReached(used)) {
      return this.handOff(
        scope,
        job,
        failVerdict('tool_rate_limit', 'SUSPICIOUS_PROBING'),
        null,
        null,
        this.withProbingSignal(scope, conversation, job.controlEpoch ?? -1, undefined),
        null,
        { toolAction: 'PAYMENT_STATUS' },
      );
    }
    return this.inJobTransaction(scope, job, undefined, async (tx, now) => {
      const { config } = await this.deps.configs.get(scope, tx);
      const tools = await this.toolSettings(scope, tx);
      if (config.mode !== 'AUTO_REPLY_SAFE' || !tools.actions)
        return this.finish(scope, job, 'dropped_mode', now, tx);
      const current = await this.deps.conversations.lockById(scope, job.conversationId, tx);
      if (current === null || current.controlEpoch !== job.controlEpoch) {
        return this.finish(scope, job, 'dropped_epoch', now, tx);
      }
      if (current.state !== 'AI_ACTIVE' || current.customerId !== conversation.customerId) {
        return this.finish(scope, job, 'dropped_state', now, tx);
      }
      return this.paymentCheckLocked(
        scope,
        job,
        current,
        linked,
        botLink,
        tools,
        selection,
        canClarify,
        now,
        tx,
      );
    });
  }

  private async paymentCheckLocked(
    scope: ScopeContext,
    job: SupportAiJobRecord,
    conversation: BusinessConversationRecord,
    linked: boolean,
    botLink: string | null,
    tools: {
      readonly actions: boolean;
      readonly label: boolean;
      readonly feedback: boolean;
      readonly paymentDispatchChecks?: boolean;
    },
    selection: ReturnType<typeof paymentReferencesFrom>,
    canClarify: boolean,
    now: Date,
    tx: TransactionScope,
  ): Promise<AutoJobResult> {
    const keys = SUPPORT_AI_TEMPLATE_KEYS;
    const render = (key: string, values: Readonly<Record<string, string>> = {}) =>
      this.render(scope, key, values, tx);
    const handOffTold = async (
      body: string | null,
      buttons: BusinessOutboundButtons | null,
      payments: readonly PaymentCheckFact[],
      fact?: PaymentCheckFact,
    ): Promise<AutoJobResult> =>
      this.handOffChecked(scope, job, PAYMENT_CHECKED, null, null, now, tx, null, {
        summary: paymentCheckSummary({
          customerId: linked ? conversation.customerId : null,
          payments,
          told: body ?? '',
          ...(body === null ? {} : { pendingNotice: true }),
          max: BUSINESS_ESCALATION_SUMMARY_MAX,
        }),
        kind: 'HARD',
        toolAction: 'PAYMENT_STATUS',
        ...(body === null ? {} : { notice: { body, buttons } }),
        ...(body !== null &&
        fact !== undefined &&
        conversation.customerId !== null &&
        tools.paymentDispatchChecks === true
          ? {
              paymentDispatchProof: {
                version: 1,
                kind: 'CHECKED_HANDOFF',
                paymentId: fact.paymentId,
                customerId: conversation.customerId,
              },
            }
          : {}),
      });

    if (!linked || conversation.customerId === null || this.deps.tools === undefined) {
      const body = botLink === null ? null : await render(keys.paymentUnlinked, { botLink });
      const open =
        botLink === null
          ? null
          : await this.button(scope, keys.buttonOpenBot, { url: botLink }, tx);
      return handOffTold(body, open === null ? null : [[open]], []);
    }
    const reader = this.deps.tools.reader;
    const customerId = conversation.customerId;
    const readPayments = () => this.preparer.paymentsForSelection(scope, customerId, selection, tx);
    let payments = await readPayments();
    let branch = paymentCheckBranch(payments, selection);
    const tool =
      branch.kind === 'SETTLED_DELIVERED'
        ? await this.preparer.prepare(
            scope,
            customerId,
            { kind: 'subscription_link', serviceId: branch.service.serviceId },
            botUsernameOf(botLink),
            null,
            tx,
          )
        : null;
    // Re-read the same owned payment after locking it. The first read may have raced a
    // settlement or refund, including while we prepared the service link.
    if ('payment' in branch) {
      const selectedPaymentId = branch.payment.paymentId;
      if (!(await reader.lockPaymentForDelivery(scope, customerId, selectedPaymentId, tx))) {
        return handOffTold(null, null, []);
      }
      payments = await readPayments();
      branch = paymentCheckBranch(payments, selection);
      if (!('payment' in branch) || branch.payment.paymentId !== selectedPaymentId) {
        return handOffTold(null, null, []);
      }
    }
    switch (branch.kind) {
      case 'UNDER_REVIEW':
      case 'SETTLED_PENDING':
      case 'RECORDED_STATUS':
        return handOffTold(
          await this.paymentCheckNotice(scope, branch, tx),
          null,
          payments,
          branch.payment,
        );
      case 'NEEDS_REFERENCE':
      case 'NOT_FOUND': {
        if (!canClarify) return handOffTold(null, null, payments);
        const body = await render(keys.paymentNotFound);
        const message =
          body === null
            ? null
            : await this.composeMessage(
                scope,
                { ...tools, feedback: false },
                {
                  reply: body,
                  extra: null,
                  actionButton: null,
                  feedback: false,
                },
                tx,
              );
        if (message === null || message === 'TOO_LONG') return handOffTold(null, null, payments);
        return this.enqueuePaymentMessage(scope, job, message, 'sent_payment_ask', null, now, tx);
      }
      case 'SETTLED_DELIVERED': {
        const message =
          tool?.linkSent?.serviceId === branch.service.serviceId
            ? await this.composePaymentService(scope, tools, branch.payment, tool, tx)
            : null;
        if (message === 'TOO_LONG') return handOffTold(null, null, payments);
        if (message === null)
          return handOffTold(
            await this.paymentCheckNotice(scope, branch, tx),
            null,
            payments,
            branch.payment,
          );
        // Every word of this message is NEXA's (templates and this customer's own facts): no
        // model text, so nothing for the output validator to judge. The link is re-read in the
        // enqueue's transaction.
        return this.enqueuePaymentMessage(
          scope,
          job,
          message,
          'sent_payment_delivered',
          tool,
          now,
          tx,
          {
            selection,
            paymentId: branch.payment.paymentId,
          },
        );
      }
    }
  }

  private async paymentCheckNotice(
    scope: ScopeContext,
    branch: Extract<PaymentCheckBranch, { readonly payment: PaymentCheckFact }>,
    tx: TransactionScope,
  ): Promise<string | null> {
    const keys = SUPPORT_AI_TEMPLATE_KEYS;
    const render = (key: string, values: Readonly<Record<string, string>> = {}) =>
      this.render(scope, key, values, tx);
    const payment = branch.payment;
    const values = {
      code: payment.code ?? PAYMENT_CHECK_SUMMARY_WORDS.noCode,
      amount: payment.amount,
    };
    switch (branch.kind) {
      case 'UNDER_REVIEW': {
        const body = await render(keys.paymentUnderReview, { ...values, route: payment.route });
        const guidance = await this.preparer.paymentReviewGuidance(scope, payment, tx);
        return body === null || guidance === null ? body : `${body}\n${guidance}`;
      }
      case 'SETTLED_PENDING': {
        const body = await render(keys.paymentSettledPending, values);
        const key =
          payment.refundReview === true
            ? keys.paymentRefundReview
            : payment.provisioningState === 'PENDING_PROVISION'
              ? keys.paymentProvisioningPending
              : payment.provisioningState === 'UNRECONCILED'
                ? keys.paymentProvisioningUnreconciled
                : null;
        const reason = key === null ? null : await render(key);
        const refunds = await this.preparer.paymentRefundLines(scope, payment, tx);
        const facts = [body, ...refunds, reason].filter((line) => line !== null);
        return facts.length === 0 ? null : facts.join('\n');
      }
      case 'RECORDED_STATUS':
        return render(keys.paymentStatusLine, {
          ...values,
          route: payment.route,
          state: payment.stateLabel,
        });
      case 'SETTLED_DELIVERED':
        return render(keys.paymentSettledPending, values);
    }
  }

  private async composePaymentService(
    scope: ScopeContext,
    tools: { readonly actions: boolean; readonly label: boolean; readonly feedback: boolean },
    payment: PaymentCheckFact,
    tool: PreparedTool,
    tx: TransactionScope,
    rowId?: string,
  ): Promise<ComposedMessage | 'TOO_LONG' | null> {
    if (
      payment.delivered === null ||
      tool.linkSent?.serviceId !== payment.delivered.serviceId ||
      tool.linkSent.username !== payment.delivered.username
    )
      return null;
    const keys = SUPPORT_AI_TEMPLATE_KEYS;
    const intro = await this.render(
      scope,
      keys.paymentDelivered,
      {
        code: payment.code ?? PAYMENT_CHECK_SUMMARY_WORDS.noCode,
        service: payment.delivered.username,
      },
      tx,
    );
    if (intro === null) return null;
    const purchase = payment.purchase;
    const details =
      purchase === undefined ||
      !checkOutputPolicy(
        purchase.plan,
        outputPolicyAllowanceFromContext(null),
        this.deps.clock.now(),
      ).ok
        ? null
        : await this.render(scope, keys.paymentPurchaseDetails, purchase, tx);
    const delivery = payment.telegramDeliveryConfirmed
      ? await this.render(scope, keys.paymentTelegramDeliveryConfirmed, {}, tx)
      : null;
    return this.composeMessage(
      scope,
      tools,
      {
        reply: [intro, details, delivery].filter((line) => line !== null).join('\n'),
        extra: tool.extra,
        actionButton: tool.button,
        feedback: true,
      },
      tx,
      rowId,
    );
  }

  async troubleshootingStillCurrent(
    scope: ScopeContext,
    conversationId: string,
    proof: TroubleshootingDispatchProof,
    tx: TransactionScope,
    options: { readonly forHandoff?: boolean; readonly finalSend?: boolean } = {},
  ): Promise<boolean> {
    const current = await this.deps.conversations.findById(scope, conversationId, tx);
    if (current?.customerId !== proof.customerId || current.controlEpoch !== proof.epoch)
      return false;
    const tools = await this.toolSettings(scope, tx, true);
    const { config } = await this.deps.configs.get(scope, tx, true);
    if (
      !tools.actions ||
      config.mode !== 'AUTO_REPLY_SAFE' ||
      !config.autoTopics.includes('CONNECTION_TROUBLESHOOTING')
    )
      return false;
    const fresh = await this.deps.troubleshooting?.replyStillCurrent(
      scope,
      {
        channel: 'BUSINESS',
        threadId: conversationId,
        customerId: proof.customerId,
        epoch: proof.epoch,
      },
      proof,
      tx,
    );
    if (fresh !== true) return false;
    const flags = await this.deps.facts.autoGuardFlags(
      scope,
      proof.customerId,
      tx,
      undefined,
      true,
    );
    return (
      flags.identityLinked &&
      !flags.customerBlocked &&
      (options.forHandoff === true ||
        (!flags.hasUnderReviewPayment && !flags.hasUnreconciledService)) &&
      (options.finalSend !== true ||
        (await this.deps.troubleshooting?.priorReplyMayHaveArrived(
          scope,
          'BUSINESS',
          conversationId,
          proof,
          tx,
        )) !== true)
    );
  }

  async subscriptionStillCurrent(
    scope: ScopeContext,
    conversationId: string,
    proof: SubscriptionServiceProof,
    tx: TransactionScope,
  ): Promise<boolean> {
    const current = await this.deps.conversations.findById(scope, conversationId, tx);
    if (
      current === null ||
      !(await this.preparer.subscriptionStillCurrent(scope, current.customerId, proof, tx)) ||
      (await this.deps.configs.get(scope, tx, true)).config.mode !== 'AUTO_REPLY_SAFE' ||
      !(await this.deps.scopeActivity.scopeIsActive(scope, tx))
    )
      return false;
    const tools = await this.toolSettings(scope, tx, true);
    if (!tools.actions || tools.serviceDispatchChecks !== true) return false;
    const flags = await this.deps.facts.autoGuardFlags(
      scope,
      current.customerId,
      tx,
      undefined,
      true,
    );
    return (
      flags.identityLinked &&
      !flags.customerBlocked &&
      (await this.preparer.subscriptionChoiceStillCurrent(scope, proof, tx))
    );
  }

  async paymentServiceStillCurrent(
    scope: ScopeContext,
    row: BusinessOutboundRecord,
    proof: PaymentServiceProof,
    tx: TransactionScope,
  ): Promise<boolean> {
    const current = await this.deps.conversations.findById(scope, row.conversationId, tx);
    const reader = this.deps.tools?.reader;
    if (
      reader === undefined ||
      current?.customerId !== proof.customerId ||
      current.controlEpoch !== row.controlEpoch ||
      !(await reader.lockPaymentForDelivery(scope, current.customerId, proof.paymentId, tx))
    )
      return false;
    const [payment] = await reader.paymentsForCheck(
      scope,
      current.customerId,
      { paymentId: proof.paymentId },
      tx,
    );
    if (payment?.orderId !== proof.orderId || payment.delivered?.serviceId !== proof.serviceId)
      return false;
    const botUsername = botUsernameOf(await this.botLinkOf(scope, current.botInstanceId, tx));
    const tool = await this.preparer.prepare(
      scope,
      current.customerId,
      { kind: 'subscription_link', serviceId: proof.serviceId },
      botUsername,
      null,
      tx,
    );
    if (tool === null) return false;
    const tools = await this.toolSettings(scope, tx);
    if (
      !tools.actions ||
      tools.paymentDispatchChecks !== true ||
      (await this.deps.configs.get(scope, tx)).config.mode !== 'AUTO_REPLY_SAFE'
    )
      return false;
    const flags = await this.deps.facts.autoGuardFlags(scope, current.customerId, tx);
    if (!flags.identityLinked || flags.customerBlocked) return false;
    const message = await this.composePaymentService(scope, tools, payment, tool, tx, row.id);
    return (
      message !== null &&
      message !== 'TOO_LONG' &&
      message.text === row.body &&
      isDeepStrictEqual(message.buttons, row.buttons)
    );
  }

  /**
   * Check-before-handoff's message that keeps the conversation with the AI (the question, or the
   * delivered link), decided again in this transaction: the mode, the epoch and state, the link
   * still this customer's; then onto the lane and logged.
   */
  private async enqueuePaymentMessage(
    scope: ScopeContext,
    job: SupportAiJobRecord,
    message: ComposedMessage,
    outcome: 'sent_payment_ask' | 'sent_payment_delivered',
    tool: PreparedTool | null,
    now: Date,
    tx: TransactionScope,
    delivery?: {
      readonly paymentId: string;
      readonly selection: ReturnType<typeof paymentReferencesFrom>;
    },
  ): Promise<AutoJobResult> {
    const { config } = await this.deps.configs.get(scope, tx);
    if (config.mode !== 'AUTO_REPLY_SAFE') return this.finish(scope, job, 'dropped_mode', now, tx);
    const conversation = await this.deps.conversations.lockById(scope, job.conversationId, tx);
    if (conversation === null || conversation.controlEpoch !== job.controlEpoch) {
      return this.finish(scope, job, 'dropped_epoch', now, tx);
    }
    if (conversation.state !== 'AI_ACTIVE')
      return this.finish(scope, job, 'dropped_state', now, tx);
    let dispatchProof: PaymentServiceProof | null = null;
    if (tool?.linkSent != null) {
      const reader = this.deps.tools?.reader;
      const customerId = conversation.customerId;
      const payment =
        delivery !== undefined &&
        reader !== undefined &&
        customerId !== null &&
        (await reader.lockPaymentForDelivery(scope, customerId, delivery.paymentId, tx))
          ? paymentCheckBranch(
              await this.preparer.paymentsForSelection(scope, customerId, delivery.selection, tx),
              delivery.selection,
            )
          : null;
      if (
        payment?.kind !== 'SETTLED_DELIVERED' ||
        payment.payment.paymentId !== delivery?.paymentId ||
        payment.service.serviceId !== tool.linkSent.serviceId ||
        payment.service.username !== tool.linkSent.username ||
        !(await this.linkStillTrue(scope, conversation, tool.linkSent, tx))
      ) {
        return this.handOffChecked(scope, job, PAYMENT_CHECKED, null, null, now, tx, null, {
          kind: 'HARD',
          toolAction: 'PAYMENT_STATUS',
        });
      }
      if ((await this.toolSettings(scope, tx)).paymentDispatchChecks === true) {
        if (payment.payment.orderId == null || customerId === null)
          return this.handOffChecked(scope, job, PAYMENT_CHECKED, null, null, now, tx);
        dispatchProof = {
          version: 1,
          kind: 'PAYMENT_SERVICE',
          customerId,
          paymentId: payment.payment.paymentId,
          orderId: payment.payment.orderId,
          serviceId: payment.service.serviceId,
        };
      }
    }
    const result = await this.enqueueComposed(
      scope,
      job,
      message,
      outcome,
      'PAYMENT_STATUS',
      now,
      tx,
      dispatchProof,
    );
    if (result === outcome && tool?.linkSent != null) {
      await this.recordLinkSent(scope, job, conversation, tool.linkSent.username, tx);
    }
    return result;
  }

  /** The bot's start link for this conversation's bot; null when its username is unknown. */
  private async botLinkOf(
    scope: ScopeContext,
    botInstanceId: string,
    tx?: TransactionScope,
  ): Promise<string | null> {
    const username = (await this.deps.bots?.usernameOf(scope, botInstanceId, tx)) ?? null;
    if (username === null || !/^[A-Za-z][A-Za-z0-9_]{3,31}$/u.test(username)) return null;
    return `https://t.me/${username}?start=support`;
  }

  /**
   * Cross-cutting item 7 — the operations-log signal of repeated refusals, written with the
   * handoff in its transaction: the customer's id and the conversation only, never a word of
   * what was asked. One row per conversation and epoch.
   */
  private withProbingSignal(
    scope: ScopeContext,
    conversation: BusinessConversationRecord,
    epoch: number,
    images: ImageWrite | undefined,
  ): ImageWrite {
    return async (now, tx) => {
      if (images !== undefined) await images(now, tx);
      await this.deps.opsLog?.record(
        scope,
        {
          code: SUPPORT_AI_SUSPICIOUS_PROBING_CODE,
          severity: 'WARN',
          message:
            'A Telegram Business customer asked repeatedly for what the support AI must not give; the conversation was handed to a person.',
          dedupeKey: `${SUPPORT_AI_SUSPICIOUS_PROBING_CODE}:${conversation.id}:${String(epoch)}`,
          context: { customerId: conversation.customerId, conversationId: conversation.id },
        },
        tx,
      );
    };
  }

  /**
   * Roadmap A6 — the silent close, in ONE transaction that decides again on what is true now
   * (review of PR #246, CX2), exactly as the reply path's enqueue does: the mode, then the
   * conversation under its lock (epoch and state), then the configuration and the customer's
   * account facts read in this transaction. If silence is no longer allowed — a customer blocked
   * or put under payment review during the provider call, a topic removed from the allowlist —
   * the conversation is handed off instead, with the specific reason.
   *
   * A closed matter is an ANSWERED one (CX1): `last_ai_at` is stamped, so the inbox does not show
   * the customer's «مرسی» as a wait that keeps growing. (The next automatic reply's cooldown runs
   * from it, as from any automatic answer.)
   */
  private async closeSilently(
    scope: ScopeContext,
    job: SupportAiJobRecord,
    decision: SupportAiDecision,
    produced: { readonly provider: SupportAiProvider; readonly model: string },
    customerTexts: readonly (string | null)[],
    /** The panel usernames of the services the decision cites (the in-transaction recheck). */
    citedLabels: readonly string[],
    images?: ImageWrite,
    imageEvidenceStillCurrent?: (tx: TransactionScope) => Promise<boolean>,
  ): Promise<AutoJobResult> {
    return this.inJobTransaction(scope, job, images, async (tx, now) => {
      const { config } = await this.deps.configs.get(scope, tx);
      if (config.mode !== 'AUTO_REPLY_SAFE') {
        return this.finish(
          scope,
          job,
          'dropped_mode',
          now,
          tx,
          imageEvidenceStillCurrent === undefined ? { decision, produced } : undefined,
        );
      }
      const conversation = await this.deps.conversations.lockById(scope, job.conversationId, tx);
      if ((await imageEvidenceStillCurrent?.(tx)) === false) {
        return this.handOffWithdrawnImage(scope, job, now, tx);
      }
      if (conversation === null || conversation.controlEpoch !== job.controlEpoch) {
        return this.finish(scope, job, 'dropped_epoch', now, tx, { decision, produced });
      }
      if (conversation.state !== 'AI_ACTIVE') {
        return this.finish(scope, job, 'dropped_state', now, tx, { decision, produced });
      }
      const flags = await this.deps.facts.autoGuardFlags(scope, conversation.customerId, tx, {
        since: new Date(now.getTime() - SUPPORT_AI_UNDER_REVIEW_WINDOW_DAYS * 86_400_000),
        serviceLabels: citedLabels,
      });
      const verdict = autoNoActionVerdict({ decision, config, flags, customerTexts });
      if (!verdict.pass) {
        return this.handOffChecked(scope, job, verdict, decision, produced, now, tx);
      }
      await this.deps.conversations.touch(scope, conversation.id, { lastAiAt: now, now }, tx);
      return this.finish(scope, job, 'no_action', now, tx, { decision, produced });
    });
  }

  /**
   * Hands the conversation to a person — but only the conversation this job was about: if a
   * person already intervened (the epoch moved) the job is dropped, because the person holds it.
   */
  /**
   * An open incident nobody has confirmed since its review time. The conversation goes to a
   * person now, whatever the customer answers later; they read one cautious sentence and the
   * details staff still need. The handoff locks the AI, so the question travels with it.
   */
  private async handOffOverdue(
    scope: ScopeContext,
    job: SupportAiJobRecord,
    overdue: NonNullable<SupportCare['overdue']>,
    thread: ThreadRef & { readonly scope: TenantContext },
    transcript: readonly { readonly origin: string; readonly text: string | null }[],
  ): Promise<AutoJobResult> {
    const care = this.deps.care;
    const { scope: owner, ...ref } = thread;
    const question = care?.intakeQuestion(overdue.missing) ?? null;
    const [notice, ask] = overdue.payment
      ? [null, null]
      : await Promise.all([
          this.render(scope, 'bot.support.ai_incident_overdue'),
          question === null ? Promise.resolve(null) : this.render(scope, question),
        ]);
    const asked = transcript.some(
      (l) => l.origin !== 'INBOUND' && ask !== null && l.text?.includes(ask),
    );
    return this.handOff(
      scope,
      job,
      failVerdict('account_review', 'INSUFFICIENT_GROUNDING'),
      null,
      null,
      undefined,
      null,
      {
        kind: 'HARD',
        summary: OVERDUE_HANDOFF_SUMMARY,
        ...(care === undefined
          ? {}
          : {
              overdue: {
                notice: async (tx) =>
                  notice !== null &&
                  (await care.firstIntake(owner, overdue.incidentId, ref, tx)) &&
                  // Confirmed, resolved or edited while this was being written: say nothing stale.
                  (await job.recheckEvidence?.(tx)) !== false
                    ? [notice, ...(ask === null || asked ? [] : [ask])].join(' ')
                    : null,
                record: (tx, now) => care.noteOverdue(owner, overdue, ref, null, now, tx),
              },
            }),
      },
    );
  }

  private async handOff(
    scope: ScopeContext,
    job: SupportAiJobRecord,
    failed: Extract<AutoVerdict, { pass: false }>,
    decision: SupportAiDecision | null,
    produced: { readonly provider: SupportAiProvider; readonly model: string } | null,
    images?: ImageWrite,
    failureClass: SupportAiFailureClass | null = null,
    extra: HandoffExtra = {},
  ): Promise<AutoJobResult> {
    return this.inJobTransaction(scope, job, undefined, async (tx, now) => {
      if (extra.diagnosis !== undefined) {
        await this.deps.conversations.lockById(scope, job.conversationId, tx);
        if (
          !(await this.troubleshootingStillCurrent(scope, job.conversationId, extra.diagnosis, tx, {
            forHandoff: true,
          }))
        )
          return this.finish(scope, job, 'dropped_state', now, tx);
      }
      if (extra.imageEvidenceStillCurrent !== undefined) {
        await this.deps.conversations.lockById(scope, job.conversationId, tx);
        if (!(await extra.imageEvidenceStillCurrent(tx))) {
          return this.handOffWithdrawnImage(scope, job, now, tx);
        }
      }
      const result = await this.handOffChecked(
        scope,
        job,
        failed,
        decision,
        produced,
        now,
        tx,
        failureClass,
        extra,
      );
      await images?.(now, tx);
      return result;
    });
  }

  private handOffWithdrawnImage(
    scope: ScopeContext,
    job: SupportAiJobRecord,
    now: Date,
    tx: TransactionScope,
  ) {
    return this.handOffChecked(
      scope,
      job,
      fail('content', 'UNSUPPORTED_CONTENT'),
      null,
      null,
      now,
      tx,
      null,
      {
        excludePriorDecision: true,
      },
    );
  }

  /**
   * The handoff in the caller's transaction, under the conversation's lock — for the
   * conversation this job was about only: an epoch that moved (a person took over, even one who
   * has since resumed the AI) or a state other than AI_ACTIVE drops the job instead.
   */
  private async handOffChecked(
    scope: ScopeContext,
    job: SupportAiJobRecord,
    failed: Extract<AutoVerdict, { pass: false }>,
    decision: SupportAiDecision | null,
    produced: { readonly provider: SupportAiProvider; readonly model: string } | null,
    now: Date,
    tx: TransactionScope,
    failureClass: SupportAiFailureClass | null = null,
    extra: HandoffExtra = {},
  ): Promise<Exclude<AutoJobResult, 'DEFERRED'>> {
    const conversation = await this.deps.conversations.lockById(scope, job.conversationId, tx);
    if (conversation === null || conversation.controlEpoch !== job.controlEpoch) {
      return this.finish(scope, job, 'dropped_epoch', now, tx, { decision, produced });
    }
    if (conversation.state !== 'AI_ACTIVE') {
      return this.finish(scope, job, 'dropped_state', now, tx, { decision, produced });
    }
    {
      const overdueNotice = (await extra.overdue?.notice(tx)) ?? null;
      await this.deps.control.handOff(scope, conversation.id, failed.reason, now, tx, {
        // Phase 4 PR-3: check-before-handoff's Persian summary wins over the model's.
        summary:
          extra.summary ?? (decision?.summary.trim() === '' ? null : (decision?.summary ?? null)),
        jobId: job.id,
        // Roadmap A5: the deciding decision's own topic and intent; without one, the
        // escalation reads the latest the AI recorded (`SupportHandoffContext`).
        topic: decision?.topic ?? null,
        intent: decision === null || decision.intent.trim() === '' ? null : decision.intent,
        ...(extra.kind === undefined ? {} : { kind: extra.kind }),
        ...(extra.notice === undefined ? {} : { notice: extra.notice }),
        ...(overdueNotice === null ? {} : { notice: { body: overdueNotice, buttons: null } }),
        ...(extra.excludePriorDecision === true ? { excludePriorDecision: true } : {}),
      });
      const ok = await this.deps.jobs.finishAuto(
        scope,
        job.id,
        {
          expectedAttempt: job.attempts,
          expectedClaimedUntil: job.claimedUntil,
          expectedDispatchClaimToken: job.dispatchClaimToken,
          state: 'FAILED',
          outcome: failed.outcome,
          handoffReason: failed.reason,
          decision,
          provider: produced?.provider ?? null,
          model: produced?.model ?? null,
          failureClass,
          budgetHandoffReason: extra.budgetHandoffReason ?? null,
          toolAction: extra.toolAction ?? null,
          paymentDispatchProof: extra.paymentDispatchProof ?? null,
          now,
        },
        tx,
      );
      // Replaced by a newer message meanwhile: roll the handoff back with it.
      if (!ok) throw new JobGone();
      await extra.overdue?.record(tx, now);
      return failed.outcome;
    }
  }

  private async recheckBeforeAttempt(
    scope: ScopeContext,
    job: SupportAiJobRecord,
    knowledgeStillCurrent?: (tx: TransactionScope) => Promise<boolean>,
    authorize?: FinalSupportAiAuthorization,
  ): Promise<AutoAttemptInterruption | null> {
    return this.inJobTransaction(scope, job, undefined, async (tx) => {
      const conversation = await this.deps.conversations.lockById(scope, job.conversationId, tx);
      const expiry = await this.deps.jobs.lockAutoClaim(scope, job, tx);
      if (expiry === null) return 'GONE';
      const { config } = await this.deps.configs.get(scope, tx);
      const trigger = await this.deps.messages.findByTelegramId(
        scope,
        job.conversationId,
        job.triggerTelegramMessageId ?? -1,
        tx,
      );
      // This connection read deliberately takes no lock. Inbound takes connection first.
      const canSend = await this.deps.control.autoSendPossible(scope, job.conversationId, tx);
      const now = this.deps.clock.now();
      if (expiry <= now) return 'GONE';
      if (config.mode !== 'AUTO_REPLY_SAFE') {
        return this.finish(scope, job, 'dropped_mode', now, tx);
      }
      if (conversation === null || conversation.controlEpoch !== job.controlEpoch) {
        return this.finish(scope, job, 'dropped_epoch', now, tx);
      }
      if (conversation.state !== 'AI_ACTIVE') {
        return this.finish(scope, job, 'dropped_state', now, tx);
      }
      if (!canSend) return this.finish(scope, job, 'dropped_connection', now, tx);
      if (
        trigger === null ||
        trigger.origin !== 'INBOUND' ||
        trigger.contentVersion !== job.triggerContentVersion ||
        trigger.deletedAt !== null
      )
        return this.finish(scope, job, 'dropped_state', now, tx);
      const knowledgeCurrent =
        knowledgeStillCurrent === undefined || (await knowledgeStillCurrent(tx));
      const authorizedAt = this.deps.clock.now();
      if (expiry <= authorizedAt) return 'GONE';
      if (isStale(job, authorizedAt))
        return this.handOffChecked(scope, job, STALE, null, null, authorizedAt, tx);
      if (!knowledgeCurrent) return 'KNOWLEDGE_CHANGED';
      const stop = await authorize?.(tx);
      return expiry <= this.deps.clock.now() ? 'GONE' : (stop ?? null);
    });
  }

  private async drop(
    scope: ScopeContext,
    job: SupportAiJobRecord,
    outcome: SupportAiAutoOutcome,
  ): Promise<AutoJobResult> {
    // Every write checks scope activity in its own transaction (TB5 review): a drop for a
    // stopped tenant writes nothing, and the job waits, untouched, for the tenant's resume.
    return this.inJobTransaction(scope, job, undefined, (tx, now) =>
      this.finish(scope, job, outcome, now, tx),
    );
  }

  private async finish(
    scope: ScopeContext,
    job: SupportAiJobRecord,
    outcome: SupportAiAutoOutcome,
    now: Date,
    tx: unknown,
    result?: {
      readonly decision: SupportAiDecision | null;
      readonly produced: { readonly provider: SupportAiProvider; readonly model: string } | null;
    },
  ): Promise<Exclude<AutoJobResult, 'DEFERRED'>> {
    const ok = await this.deps.jobs.finishAuto(
      scope,
      job.id,
      {
        expectedAttempt: job.attempts,
        expectedClaimedUntil: job.claimedUntil,
        expectedDispatchClaimToken: job.dispatchClaimToken,
        state: 'DISCARDED',
        outcome,
        decision: result?.decision ?? null,
        provider: result?.produced?.provider ?? null,
        model: result?.produced?.model ?? null,
        now,
      },
      tx,
    );
    if (!ok) throw new JobGone();
    return outcome;
  }

  /**
   * One transaction that reads scope activity first; a replaced job rolls everything back.
   * `images` runs only after `work` returned, which it does only once the job's own conditional
   * transition out of QUEUED has succeeded (a lost one throws `JobGone`): the telemetry has
   * exactly one writer.
   *
   * A STOPPED scope writes nothing at all — not the job, not its telemetry (docs/conventions.md;
   * the Product Owner's rule, substitute review of PR #202): `INACTIVE`, the job left QUEUED
   * under its lease exactly as TB5 leaves an Assist draft. On resume it is claimed again, and a
   * job that waited past `SUPPORT_AI_AUTO_STALE_SECONDS` hands off rather than answering.
   */
  private async deferForRetry(
    scope: ScopeContext,
    job: SupportAiJobRecord,
    nextAttemptAt?: Date,
  ): Promise<AutoJobResult> {
    const lease = job.claimedUntil;
    if (lease == null) return 'GONE';
    return this.inJobTransaction(scope, job, undefined, async (tx) => {
      if ((await this.deps.jobs.lockAutoClaim(scope, job, tx)) === null) return 'GONE';
      const deferredAt = this.deps.clock.now();
      const retryAt = nextAttemptAt ?? new Date(deferredAt.getTime() + randomInt(5_000, 15_001));
      return (await this.deps.jobs.releaseLease(scope, job, retryAt, deferredAt, tx, true))
        ? 'DEFERRED'
        : 'GONE';
    });
  }

  private async inJobTransaction<T extends AutoAttemptInterruption | 'DEFERRED' | 'RETRY' | null>(
    scope: ScopeContext,
    job: SupportAiJobRecord,
    images: ImageWrite | undefined,
    work: (tx: TransactionScope, now: Date) => Promise<T>,
  ): Promise<T | 'GONE' | 'INACTIVE'> {
    try {
      return await this.deps.uow.run(scope, async (tx) => {
        if (assistantDispatchEnded()) throw new JobGone();
        const now = this.deps.clock.now();
        if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) throw new ScopeStopped();
        const result = await work(tx, now);
        if (images !== undefined) await images(now, tx);
        if (!(await assistantDispatchCanWrite(tx))) throw new JobGone();
        return result;
      });
    } catch (error) {
      if (error instanceof JobGone) return 'GONE';
      if (error instanceof ScopeStopped) return 'INACTIVE';
      throw error;
    }
  }
}

/** A job produced this long after it fell due is too late to answer automatically. */
export function isStale(job: Pick<SupportAiJobRecord, 'dueAt'>, now: Date): boolean {
  return (
    job.dueAt !== null && now.getTime() - job.dueAt.getTime() > SUPPORT_AI_AUTO_STALE_SECONDS * 1000
  );
}

const STALE: Extract<AutoVerdict, { pass: false }> = {
  pass: false,
  guard: null,
  outcome: 'handoff_stale',
  reason: 'REPLY_STALE',
};

/** Phase 4 PR-3: check-before-handoff's HARD handoff (the money guard's reason and kind). */
const PAYMENT_CHECKED: Extract<AutoVerdict, { pass: false }> = {
  pass: false,
  guard: null,
  outcome: 'handoff_payment_checked',
  reason: 'HANDOFF_TOPIC',
};

/**
 * Phase 4 PR-3 — the decision recorded for a message NEXA composed without a model (the
 * unsupported-content reply, check-before-handoff's question or delivered link): what was sent,
 * its topic, and an operator note. Deterministic; it is NEXA\'s own record, never a model\'s.
 */
const SERVER_DECISION_NOTES: Readonly<
  Record<
    'sent_unsupported_content' | 'sent_payment_ask' | 'sent_payment_delivered',
    {
      readonly topic: SupportAiDecision['topic'];
      readonly summary: string;
      readonly intent: string;
    }
  >
> = {
  sent_unsupported_content: {
    topic: 'OTHER',
    summary: 'پیام صوتی، استیکر یا فایل؛ از مشتری خواسته شد سؤال را بنویسد.',
    intent: 'پیام غیرمتنی',
  },
  sent_payment_ask: {
    topic: 'PAYMENT_STATUS',
    summary: 'پرداختی پیدا نشد؛ رسید، کد پیگیری یا مبلغ و زمان پرداخت خواسته شد.',
    intent: 'پرداخت کردم ولی نرسید',
  },
  sent_payment_delivered: {
    topic: 'PAYMENT_STATUS',
    summary: 'پرداخت تأیید و سرویس تحویل شده بود؛ لینک همان سرویس فرستاده شد.',
    intent: 'پرداخت کردم ولی نرسید',
  },
};

function serverDecision(
  outcome: keyof typeof SERVER_DECISION_NOTES,
  text: string,
): SupportAiDecision {
  const note = SERVER_DECISION_NOTES[outcome];
  return {
    decision: 'REPLY',
    replyText: text.slice(0, 4000),
    topic: note.topic,
    confidence: 'HIGH',
    factRefs: [],
    knowledgeRefs: [],
    ticketAction: 'NONE',
    summary: note.summary,
    intent: note.intent,
  };
}

/** The bot's username from its start link (`botLinkOf`), or null. */
export function botUsernameOf(botLink: string | null): string | null {
  if (botLink === null) return null;
  const match = /^https:\/\/t\.me\/([A-Za-z][A-Za-z0-9_]{3,31})\?/u.exec(botLink);
  return match?.[1] ?? null;
}

/** The tool a resolved plan uses (the tool-call limit counts it). */
export function toolActionOf(
  plan: Exclude<ActionPlan, { kind: 'none' } | { kind: 'refused' }>,
): Exclude<SupportAiActionKind, 'NONE'> {
  switch (plan.kind) {
    case 'subscription_link':
      return 'SEND_SUBSCRIPTION_LINK';
    case 'payment_status':
      return 'PAYMENT_STATUS';
    case 'deep_link':
    case 'open_bot':
      return plan.action as Exclude<SupportAiActionKind, 'NONE'>;
  }
}

export function knownAliases(context: { readonly aliases: ReadonlyMap<string, unknown> }) {
  return new Set(context.aliases.keys());
}

function fail(
  guard: 'content',
  reason: BusinessHandoffReason,
): Extract<AutoVerdict, { pass: false }> {
  return { pass: false, guard, outcome: `guard_${guard}`, reason };
}

export function verdict(
  outcome: SupportAiAutoOutcome,
  reason: BusinessHandoffReason,
): Extract<AutoVerdict, { pass: false }> {
  return { pass: false, guard: null, outcome, reason };
}

export function failVerdict(
  guard: SupportAiAutoGuard,
  reason: BusinessHandoffReason,
): Extract<AutoVerdict, { pass: false }> {
  return { pass: false, guard, outcome: `guard_${guard}`, reason };
}

/** The labels (panel usernames) of the services a decision cites (`S…` aliases). */
export function citedServiceLabels(
  decision: SupportAiDecision,
  aliases: ReadonlyMap<string, string>,
): readonly string[] {
  return decision.factRefs
    .filter((ref) => ref.startsWith('S'))
    .flatMap((ref) => {
      const label = aliases.get(ref);
      return label === undefined ? [] : [label];
    });
}
