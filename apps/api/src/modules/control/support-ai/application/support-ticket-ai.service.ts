import type { EmergencyRechargeService } from '../../../commerce/rickpanel-support/application/emergency-recharge.service.js';
import type { SupportCare } from '../../../commerce/support-context/application/support-context.builder.js';
import type {
  IncidentCareService,
  ThreadRef,
} from '../../support-ops/application/incident-care.service.js';
import {
  type PaymentDispatchProof,
  type SubscriptionServiceProof,
  type TroubleshootingDispatchProof,
} from '../domain/payment-dispatch-proof.js';
import {
  assistantDispatchCanWrite,
  assistantDispatchEnded,
} from './support-ai-attempt-capacity.js';
import { randomInt } from 'node:crypto';
import {
  paymentStatusProof,
  requiresPaymentSelection,
  type PaymentStatusProof,
  type PaymentStatusDispatch,
  type PaymentReviewAtDispatch,
} from '../domain/payment-dispatch-proof.js';
import { citedKnowledgeRevisions } from './knowledge-telemetry.js';
import { privateTroubleshootingDesignations } from '../domain/troubleshooting.js';
import { subscriptionRequestFrom } from '../domain/actions.js';
import { TROUBLESHOOTING_TOPICS } from '../domain/knowledge-query.js';
import {
  SUPPORT_AI_AUTO_JOB_BUDGET_MS,
  BUSINESS_HANDOFF_NOTICE_TEMPLATE_KEY,
  normalizeTicketText,
  SUPPORT_AI_DECISION_JSON_SCHEMA,
  SUPPORT_AI_JOB_EXCEPTION_CODE,
  SUPPORT_AI_JOB_RETRY_DELAY_MS,
  SUPPORT_AI_LINK_SENT_CODE,
  SUPPORT_AI_TEMPLATE_KEYS,
  SUPPORT_AI_REFUSAL_LIMIT,
  SUPPORT_AI_SUSPICIOUS_PROBING_CODE,
  SUPPORT_AI_SUMMARY_MAX_CHARS,
  SUPPORT_AI_UNDER_REVIEW_WINDOW_DAYS,
  SUPPORT_AI_AUTO_WINDOW,
  TICKET_MESSAGE_MAX_LENGTH,
  businessHandoffKindOf,
  isSystemContext,
  systemJobActor,
  type AuditWriter,
  type Clock,
  type CorrelationId,
  type OperationalEventRecorder,
  type ScopeContext,
  type SettingKey,
  type SupportAiAutoOutcome,
  type SupportAiBudgetHandoffReason,
  type SupportAiDecision,
  type SupportAiFailureClass,
  type SupportAiProvider,
  type SupportKnowledgeVersionRef,
  type SupportKnowledgeRevisionRef,
  type TenantContext,
  type UnitOfWork,
} from '@nexa/contracts';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import type { TemplateResolver } from '../../templates/application/template-resolver.js';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import type { TicketService } from '../../../commerce/tickets/application/ticket.service.js';
import {
  autoDecisionGuards,
  autoInboundFloodGuard,
  autoHumanRequestGuard,
  autoMoneyGuard,
  autoNoActionVerdict,
  autoNoProgressGuard,
  autoPreflight,
  autoRepeatedAdviceGuard,
  clarifyingStreakOf,
  customerTextsSinceReply,
  exactPaymentStatusClause,
  followUpInviteDecision,
  followUpQuestionOf,
  isReadOnlyRefundQuestion,
  isReadOnlyPaymentStatusQuestion,
  moneyGuardWindow,
  otherStreakOf,
  type AutoContextFlags,
  type AutoVerdict,
} from '../domain/auto-reply-guards.js';
import {
  outputPolicyRegenerationNote,
  REPEATED_ADVICE_REGENERATE_NOTE,
  checkOutputPolicy,
  outputPolicyAllowanceFromContext,
  withoutUngroundedNetworkEvidence,
} from '../domain/output-policy.js';
import { decisionOutputTokens, parseSupportDecision } from '../domain/decision.js';
import {
  paymentReferencesFrom,
  planAction,
  toolCallLimitReached,
  type ActionPlan,
} from '../domain/actions.js';
import { asksForOlderPayments, paymentChoiceDecision } from '../domain/payment-choice.js';
import { supportSystemPrompt, transcriptMessages } from '../domain/prompt.js';
import type { SupportTranscriptLine } from '../domain/transcript.js';
import type { DrizzleSupportAiConfigRepository } from '../infrastructure/drizzle-support-ai.repository.js';
import type {
  DrizzleSupportAiTicketRepository,
  SupportAiTicketFacts,
  SupportAiTicketJobRecord,
  SupportAiTicketLine,
} from '../infrastructure/drizzle-support-ai-ticket.repository.js';
import {
  budgetHandoffReason,
  chainFailureClass,
  type AutoAttemptInterruption,
  type FinalSupportAiAuthorization,
  type SupportAiChain,
  type SupportAiVisionVariant,
} from './support-ai-chain.js';
import {
  SUPPORT_AI_TOOLS_OFF,
  type SupportAiToolReader,
  type SupportAiToolSettings,
} from './support-ai-tools.js';
import type { SupportContextSource } from './support-assist.service.js';
import {
  RULE_REGENERATE_NOTE,
  TOOL_SCOPE_REGENERATE_NOTE,
  confirmedDecision,
  botUsernameOf,
  citedServiceLabels,
  failVerdict,
  isStale,
  knownAliases,
  toolActionOf,
  verdict,
  type AutoGuardFacts,
} from './support-auto-reply.service.js';
import { SupportToolPreparer, type PreparedTool } from './support-tool-preparer.js';
import {
  currentVisionEpisode,
  isStandaloneScreenshotErrorCaption,
  refersToPriorSupportImage,
} from '../domain/vision.js';
import type { ReviewedImageSource } from './reviewed-support-media.js';
import type { SupportImageReviewService } from './support-image-review.service.js';
import { reusablePriorImageDescription, type ValidatedImageNote } from '../domain/image-notes.js';
import type { DrizzleSupportTicketImageNotes } from '../infrastructure/drizzle-support-ticket-image-notes.repository.js';
import { SUPPORT_AI_TICKETS_ENABLED_KEY } from './support-ticket-ai.trigger.js';
import type { SupportTroubleshootingObserver } from './support-troubleshooting-observer.js';
import type { AutoResumePolicy } from '../../../commerce/business-chats/application/ports.js';

/** What one ticket job came to; `GONE` when a newer message replaced it, `INACTIVE` when stopped. */
export type TicketAiJobResult = SupportAiAutoOutcome | 'GONE' | 'INACTIVE' | 'DEFERRED';

class JobGone extends Error {}
class ScopeStopped extends Error {}

/** How many ticket messages one AI request reads (the Business transcript's bound). */
const TICKET_TRANSCRIPT_READ_LINES = 60;

const STALE = verdict('handoff_stale', 'REPLY_STALE');

interface OverdueTicketHandoff {
  post(tx: TransactionScope, now: Date): Promise<string | null>;
}

export interface SupportTicketAiServiceDeps {
  /** Records who an incident reached and hands an overdue one to staff. */
  readonly care?: IncidentCareService;
  /** A mirrored ticket must still be linked to a panel that permits automatic replies. */
  readonly automaticStillAllowed?: (
    scope: ScopeContext,
    ticketId: string,
    tx: TransactionScope,
  ) => Promise<boolean>;
  /** The owner's automatic emergency recharge. Absent, or off for the panel: never asked. */
  readonly emergency?: Pick<EmergencyRechargeService, 'forComplaint' | 'told'>;
  readonly reviewedImages?: Pick<
    SupportImageReviewService,
    'loadApproved' | 'sourceStillCurrent' | 'referenceForReuse' | 'retryAtForReview'
  >;
  readonly imageNotes?: Pick<DrizzleSupportTicketImageNotes, 'readReusable' | 'record'>;
  readonly troubleshooting?: Pick<
    SupportTroubleshootingObserver,
    'observe' | 'matchesFailedAdvice' | 'replyStillCurrent' | 'priorReplyMayHaveArrived'
  > &
    Partial<
      Pick<SupportTroubleshootingObserver, 'technicalFollowup' | 'allowsCustomerErrorTextQuestion'>
    >;
  readonly tickets: Pick<
    DrizzleSupportAiTicketRepository,
    | 'ticket'
    | 'claimNext'
    | 'releaseFinishedClaim'
    | 'lockAutoClaim'
    | 'hold'
    | 'writeHold'
    | 'activity'
    | 'transcript'
    | 'queued'
    | 'pendingPaymentChoice'
    | 'insert'
    | 'finish'
    | 'releaseLease'
    | 'epochJobs'
    | 'epochStartedAt'
    | 'repliesSince'
  >;
  readonly configs: Pick<DrizzleSupportAiConfigRepository, 'get'>;
  readonly chain: Pick<SupportAiChain, 'generate'>;
  readonly context: SupportContextSource;
  /** The guards' account facts, read again inside the final transaction. */
  readonly facts: AutoGuardFacts;
  /** Writes the answer into the ticket (sender AI) and queues the customer notification. */
  readonly ticketService: Pick<TicketService, 'postAiReply'>;
  readonly settings: {
    valueOf<T>(scope: ScopeContext, key: SettingKey, tx?: unknown, lock?: boolean): Promise<T>;
  };
  readonly resume: Pick<AutoResumePolicy, 'resumeAfterMinutes'>;
  readonly audit: AuditWriter;
  readonly opsLog?: OperationalEventRecorder;
  readonly templates?: Pick<TemplateResolver, 'render'>;
  readonly bots?: {
    usernameOf(scope: ScopeContext, botInstanceId: string): Promise<string | null>;
  };
  /** The same read-only tools and owner switches the Business replies use. */
  readonly tools?: {
    readonly reader: SupportAiToolReader;
    readonly settings: SupportAiToolSettings;
  };
  readonly uow: UnitOfWork<TransactionScope>;
  readonly scopeActivity: ScopeActivityReader;
  readonly clock: Clock;
}

/**
 * Phase 4 PR-4 — the support AI's first answer inside a TICKET (the bot's and the Mini App's).
 * One pipeline with the Business chats' automatic reply, not a second one: the same
 * preflight, money, progress and flood guards, the same prompt and strict decision parse, the
 * same decision guards, tool resolver (`planAction`, aliases only), tool preparer, output
 * validator, regeneration, tool-call limit and refusal signal. What differs is only where it
 * reads (a ticket's messages), where it writes (a `ticket_messages` row of sender AI and the
 * ticket's own hold) and what a handoff means (the ticket is already in the queue a person works
 * from, so the AI simply stops: no notice is sent to the customer).
 *
 * Identity comes from the TICKET row (`tickets.customer_id`), never from the conversation or the
 * model. The assistant role calls `produce` on a claimed, due job, outside any transaction.
 */
export class SupportTicketAiService {
  private readonly preparer: SupportToolPreparer;

  constructor(private readonly deps: SupportTicketAiServiceDeps) {
    this.preparer = new SupportToolPreparer({
      ...(deps.tools === undefined ? {} : { reader: deps.tools.reader }),
      ...(deps.templates === undefined ? {} : { templates: deps.templates }),
      clock: deps.clock,
    });
  }

  /**
   * The next due ticket job, leased. A stopped tenant's jobs are not leased, counted or produced
   * (the claim reads scope activity in its own transaction, like every assistant claim).
   */
  async claimNext(
    scope: ScopeContext,
    now: Date,
    leaseUntil: Date,
  ): Promise<SupportAiTicketJobRecord | null> {
    return this.deps.uow.run(scope, async (tx) => {
      if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) return null;
      return this.deps.tickets.claimNext(scope, now, leaseUntil, tx);
    });
  }

  async releaseInterruptedClaim(scope: ScopeContext, job: SupportAiTicketJobRecord): Promise<void> {
    if (job.claimedUntil == null) return;
    await this.deps.uow.run(scope, async (tx) => {
      if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) return;
      await this.deps.tickets.releaseLease(scope, job, null, this.deps.clock.now(), tx, true);
    });
  }

  async releaseFinishedClaim(scope: ScopeContext, job: SupportAiTicketJobRecord): Promise<void> {
    await this.deps.uow.run(scope, async (tx) => {
      if (await this.deps.scopeActivity.scopeIsActive(scope, tx)) {
        await this.deps.tickets.releaseFinishedClaim(scope, job, tx);
      }
    });
  }

  async produce(scope: ScopeContext, job: SupportAiTicketJobRecord): Promise<TicketAiJobResult> {
    const autoDeadlineAt = new Date(
      this.deps.clock.now().getTime() + SUPPORT_AI_AUTO_JOB_BUDGET_MS,
    );
    const [ticket, hold, { config }, enabled] = await Promise.all([
      this.deps.tickets.ticket(scope, job.ticketId),
      this.deps.tickets.hold(scope, job.ticketId),
      this.deps.configs.get(scope),
      this.enabled(scope),
    ]);
    // 1. Has the world moved since the job was enqueued? Nothing is spent if it has.
    if (!enabled || config.mode !== 'AUTO_REPLY_SAFE') return this.drop(scope, job, 'dropped_mode');
    if (
      ticket === null ||
      ticket.origin !== 'BOT' ||
      ticket.status === 'CLOSED' ||
      ticket.assignedAdminId !== null
    ) {
      return this.drop(scope, job, 'dropped_state');
    }
    if ((hold?.epoch ?? 0) !== job.epoch || hold?.state === 'HANDOFF_REQUIRED') {
      return this.drop(scope, job, 'dropped_epoch');
    }
    const now = this.deps.clock.now();
    if (isStale(job, now)) return this.handOff(scope, job, STALE, null, null);

    // 2. The transcript, and the message this job answers: it must still be the newest.
    const rows = await this.deps.tickets.transcript(scope, ticket.id, TICKET_TRANSCRIPT_READ_LINES);
    const newest = rows.at(-1);
    if (newest === undefined || newest.id !== job.triggerMessageId) {
      return this.drop(scope, job, 'dropped_state');
    }
    const transcript = linesOf(rows);
    const triggerText = newest.body;
    const context = await this.deps.context.build(scope, ticket.customerId, { transcript });
    job = {
      ...job,
      incidentSnapshot: context.incidentSnapshot,
      ...(context.knowledgeStillCurrent ? { recheckEvidence: context.knowledgeStillCurrent } : {}),
    };
    const tools = await this.toolSettings(scope);
    // A native photo with an unambiguous technical caption may receive the deterministic
    // error-text question. All other unreadable attachments retain the existing handoff.
    const standaloneScreenshot =
      context.linked && newest.hasPhoto && isStandaloneScreenshotErrorCaption(triggerText);
    const screenshotTextQuestion =
      standaloneScreenshot &&
      tools.actions &&
      (await this.deps.troubleshooting?.allowsCustomerErrorTextQuestion?.(scope)) === true;
    const epochJobs = await this.deps.tickets.epochJobs(scope, {
      ticketId: ticket.id,
      epoch: job.epoch,
    });
    const preflight = await this.preflight(
      scope,
      ticket,
      job,
      config,
      context.flags.customerBlocked,
      newest,
      now,
      undefined,
      standaloneScreenshot,
    );
    if (!preflight.pass) return this.handOff(scope, job, preflight, null, null);

    const active = await this.deps.uow.run(scope, (tx) =>
      this.deps.scopeActivity.scopeIsActive(scope, tx),
    );
    if (!active) return 'INACTIVE';
    const botLink = await this.botLinkOf(scope, ticket.botInstanceId);
    // 3. D9: money in what the customer wrote is a person's, whatever topic a model would pick.
    // (No check-before-handoff in tickets: a person already reads every ticket.)
    const customerTexts = customerTextsSinceReply(transcript, triggerText);
    const window = moneyGuardWindow(transcript, triggerText);
    const person = autoHumanRequestGuard(customerTexts);
    if (!person.pass) return this.handOff(scope, job, person, null, null);
    const money = autoMoneyGuard(window, tools.actions);
    const care = context.care;
    const recorder = isSystemContext(scope) ? undefined : this.deps.care;
    const thread = {
      channel: 'TICKET' as const,
      threadId: ticket.id,
      customerId: ticket.customerId,
    };
    if (
      money.pass &&
      care?.overdue &&
      !isSystemContext(scope) &&
      !isReadOnlyPaymentStatusQuestion(triggerText)
    )
      return this.handOffOverdue(scope, job, care.overdue, thread, transcript);
    if (!money.pass) {
      const exactStatus =
        tools.actions && context.linked && exactPaymentStatusClause(triggerText) !== null;
      return this.handOff(scope, job, money, null, null, null, {
        includePaymentFacts: exactStatus,
      });
    }
    const readOnlyRefund = tools.actions && isReadOnlyRefundQuestion(triggerText);
    const asksPaymentStatus = readOnlyRefund || isReadOnlyPaymentStatusQuestion(triggerText);
    if (asksPaymentStatus && !tools.actions)
      return this.handOff(scope, job, failVerdict('handoff_topic', 'HANDOFF_TOPIC'), null, null);
    const since = await this.deps.tickets.epochStartedAt(scope, {
      ticketId: ticket.id,
      epoch: job.epoch,
    });
    const progress = autoNoProgressGuard(transcript, since);
    if (!progress.pass) return this.handOff(scope, job, progress, null, null);
    const flood = autoInboundFloodGuard(transcript, since);
    if (!flood.pass) return this.handOff(scope, job, flood, null, null);
    const technicalNames = privateTroubleshootingDesignations(transcript);
    const priorPhoto =
      context.linked && !newest.hasAttachment && !asksPaymentStatus
        ? currentVisionEpisode(transcript).findLast(
            ({ origin, kind }) => origin === 'INBOUND' && kind === 'PHOTO',
          )
        : undefined;
    const explicitPhoto =
      context.linked && !newest.hasAttachment && refersToPriorSupportImage(triggerText);
    const referencedPhoto = standaloneScreenshot
      ? newest.id
      : explicitPhoto
        ? priorPhoto?.id
        : undefined;
    const readDescription = async (tx: TransactionScope) => {
      if (priorPhoto === undefined || explicitPhoto || isSystemContext(scope)) return null;
      const source = await this.deps.reviewedImages?.referenceForReuse(
        scope,
        {
          channel: 'TICKET',
          threadId: ticket.id,
          messageId: priorPhoto.id,
        },
        tx,
      );
      if (
        source == null ||
        source.customerId !== ticket.customerId ||
        source.controlEpoch !== job.epoch
      )
        return null;
      const note = await this.deps.imageNotes?.readReusable(
        scope,
        source,
        this.deps.clock.now(),
        tx,
      );
      return note == null
        ? null
        : reusablePriorImageDescription(
            note,
            [...(context.protectedValues?.() ?? []), ...technicalNames],
            [],
          );
    };
    const priorImageDescription =
      priorPhoto === undefined || explicitPhoto || this.deps.imageNotes === undefined
        ? null
        : await this.deps.uow.run(scope, readDescription);
    const descriptionStillCurrent =
      priorImageDescription === null
        ? undefined
        : async (tx: TransactionScope) => (await readDescription(tx)) === priorImageDescription;
    const reviewed =
      referencedPhoto === undefined || isSystemContext(scope)
        ? null
        : ((await this.deps.reviewedImages?.loadApproved(scope, {
            channel: 'TICKET',
            threadId: ticket.id,
            messageId: referencedPhoto,
          })) ?? null);
    const screenshotFallback = async (): Promise<TicketAiJobResult> => {
      if (!screenshotTextQuestion) {
        return this.handOff(scope, job, failVerdict('content', 'UNSUPPORTED_CONTENT'), null, null);
      }
      const prepared = await this.preparer.prepareTroubleshootingReply(
        scope,
        'ERROR_TEXT',
        null,
        true,
      );
      return prepared === null
        ? this.handOff(scope, job, failVerdict('content', 'UNSUPPORTED_CONTENT'), null, null)
        : this.reply(
            scope,
            job,
            ticket,
            prepared.decision,
            null,
            { knownAliases: new Set(), knownKnowledgeAliases: new Set() },
            since,
            prepared.decision.replyText,
            null,
            [],
            false,
            undefined,
            undefined,
            false,
            undefined,
            undefined,
            true,
          );
    };
    if ((standaloneScreenshot || explicitPhoto) && reviewed === null) {
      if (standaloneScreenshot && !isSystemContext(scope)) {
        const retryAt = await this.deps.reviewedImages?.retryAtForReview(
          scope,
          {
            channel: 'TICKET',
            threadId: ticket.id,
            messageId: newest.id,
          },
          job.dueAt,
        );
        if (retryAt != null) return this.deferForRetry(scope, job, retryAt);
      }
      return screenshotFallback();
    }
    if (
      tools.actions &&
      tools.paymentSelection === true &&
      context.linked &&
      !newest.hasAttachment &&
      (asksForOlderPayments(triggerText) ||
        paymentReferencesFrom(triggerText, { referenceOnly: true }).codes.length === 1)
    ) {
      const choice = await this.deps.tickets.pendingPaymentChoice(scope, {
        ticketId: ticket.id,
        triggerMessageId: job.triggerMessageId,
        epoch: job.epoch,
        customerId: ticket.customerId,
        now,
      });
      if (choice !== null) {
        const tool = await this.preparer.preparePaymentStatus(
          scope,
          ticket.customerId,
          triggerText,
          undefined,
          undefined,
          choice,
          true,
        );
        if (tool?.extra != null && tool.paymentStatus !== undefined) {
          return this.reply(
            scope,
            job,
            ticket,
            paymentChoiceDecision(
              tool.paymentStatus.needsReference && !asksForOlderPayments(triggerText),
            ),
            null,
            { knownAliases: new Set(), knownKnowledgeAliases: new Set() },
            since,
            tool.extra,
            tool,
            [],
            false,
            undefined,
            undefined,
            true,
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
    const previousCustomer = rows
      .slice(0, -1)
      .findLast(
        (line) => line.senderType === 'CUSTOMER' && (since === null || line.createdAt >= since),
      );
    const newQuestion = !newest.hasAttachment
      ? followUpQuestionOf(triggerText, previousCustomer?.body)
      : null;
    const followUp = tools.followupInvite === true ? newQuestion : null;
    let diagnosis: TroubleshootingDispatchProof | null = null;
    if (
      context.linked &&
      !newest.hasAttachment &&
      triggerText !== null &&
      !asksPaymentStatus &&
      subscriptionRequestFrom(triggerText) === null
    ) {
      diagnosis =
        (await this.deps.troubleshooting?.observe(scope, {
          thread: {
            channel: 'TICKET',
            threadId: ticket.id,
            customerId: ticket.customerId,
            epoch: job.epoch,
          },
          jobId: job.id,
          messageId: job.triggerMessageId,
          attempts: job.attempts,
          claimedUntil: job.claimedUntil,
          dispatchClaimToken: job.dispatchClaimToken,
          text: triggerText,
          ...(newQuestion === null ? {} : { newQuestion: true }),
        })) ?? null;
    }

    const plain = { knownAliases: new Set<string>(), knownKnowledgeAliases: new Set<string>() };
    if (recorder && !isSystemContext(scope) && !newest.hasAttachment && triggerText !== null) {
      const outcome = await this.deps.uow.run(scope, async (tx) =>
        (await this.deps.scopeActivity.scopeIsActive(scope, tx))
          ? recorder.heard(scope, thread, triggerText, this.deps.clock.now(), tx)
          : null,
      );
      if (outcome === 'OPT_OUT') {
        const text = await this.preparer.render(scope, 'bot.support.ai_incident_optout_done');
        if (text !== null)
          return this.reply(
            scope,
            job,
            ticket,
            confirmedDecision(text, 'REPLY'),
            null,
            plain,
            since,
            text,
            null,
            [],
          );
      }
    }
    if (
      this.deps.emergency !== undefined &&
      !isSystemContext(scope) &&
      context.linked &&
      !newest.hasAttachment &&
      triggerText !== null &&
      !asksPaymentStatus
    ) {
      // A person who took the ticket, or a newer message, ends this before anything is spent.
      const stop = await this.recheckBeforeAttempt(scope, job);
      if (stop !== null)
        return stop === 'KNOWLEDGE_CHANGED' || stop === 'IMAGE_UNAVAILABLE' ? 'GONE' : stop;
      const grant = await this.deps.emergency.forComplaint(scope, {
        ...thread,
        text: triggerText,
        stillCurrent: async (tx) => {
          if ((await this.stillOurs(scope, job, tx)) !== null) return false;
          const expiry = await this.deps.tickets.lockAutoClaim(scope, job, tx);
          const { config } = await this.deps.configs.get(scope, tx);
          const enabled = await this.enabled(scope, tx);
          const now = this.deps.clock.now();
          return (
            enabled &&
            config.mode === 'AUTO_REPLY_SAFE' &&
            expiry !== null &&
            expiry > now &&
            !isStale(job, now)
          );
        },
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
        const result = await this.reply(
          scope,
          { ...job, undeliveredTicketMessageIds: grant.undeliveredTicketMessageIds ?? [] },
          ticket,
          confirmedDecision(grant.customerText, 'REPLY'),
          null,
          plain,
          since,
          grant.customerText,
          null,
          [],
        );
        if (result === 'sent') await this.deps.emergency.told(scope, thread);
        return result;
      }
    }
    // The subscription's own state first: an expired service is never answered with an outage.
    if (care?.account && !newest.hasAttachment && !asksPaymentStatus) {
      const prepared = await this.preparer.prepareTroubleshootingReply(
        scope,
        care.account,
        botUsernameOf(botLink),
        true,
      );
      if (prepared === null)
        return this.handOff(
          scope,
          job,
          failVerdict('tool_scope', 'INSUFFICIENT_GROUNDING'),
          null,
          null,
        );
      return this.reply(
        scope,
        job,
        ticket,
        prepared.decision,
        null,
        plain,
        since,
        prepared.decision.replyText,
        null,
        [],
      );
    }
    if (context.incidentReply && !newest.hasAttachment && !asksPaymentStatus) {
      const notice = care?.notice;
      if (notice && recorder && !isSystemContext(scope))
        job = {
          ...job,
          notePosted: (tx, ticketMessageId, at) =>
            recorder.noteReply(scope, notice, thread, { ticketMessageId }, at, tx),
        };
      const decision = await this.preparer.prepareIncidentReply(
        scope,
        context.incidentReply,
        context.incidentTemplate,
      );
      if (!decision)
        return this.handOff(scope, job, failVerdict('output_policy', 'OUTPUT_POLICY'), null, null);
      return this.reply(
        scope,
        job,
        ticket,
        decision,
        null,
        { knownAliases: new Set(), knownKnowledgeAliases: new Set() },
        since,
        decision.replyText,
        null,
        [],
      );
    }
    if (followUp === 'INVITE') {
      const text = await this.preparer.render(scope, SUPPORT_AI_TEMPLATE_KEYS.followupInvite);
      if (text === null)
        return this.handOff(scope, job, failVerdict('content', 'UNSUPPORTED_CONTENT'), null, null);
      if (!checkOutputPolicy(text, outputPolicyAllowanceFromContext(null), now).ok) {
        return this.handOff(scope, job, failVerdict('output_policy', 'OUTPUT_POLICY'), null, null);
      }
      return this.reply(
        scope,
        job,
        ticket,
        followUpInviteDecision(text),
        null,
        {
          knownAliases: new Set(),
          knownKnowledgeAliases: new Set(),
        },
        since,
        text,
        null,
        [],
        true,
      );
    }
    const first =
      newest.hasAttachment || asksPaymentStatus
        ? null
        : (care?.askFirst(
            transcript.flatMap((line) =>
              line.origin === 'INBOUND' || line.text === null ? [] : [line.text],
            ),
          ) ?? null);
    if (first !== null)
      return this.reply(
        scope,
        job,
        ticket,
        confirmedDecision(first.body),
        null,
        plain,
        since,
        first.body,
        null,
        [],
      );
    if (diagnosis !== null && tools.actions) {
      if (diagnosis.replyKind === 'ACCOUNT_UNVERIFIED') {
        return this.handOff(
          scope,
          job,
          failVerdict('account_review', 'ACCOUNT_UNDER_REVIEW'),
          null,
          null,
          null,
          { diagnosis },
        );
      }
      const prepared = await this.preparer.prepareTroubleshootingReply(
        scope,
        diagnosis.replyKind,
        botUsernameOf(botLink),
        true,
      );
      if (prepared === null) {
        return this.handOff(
          scope,
          job,
          failVerdict('tool_scope', 'INSUFFICIENT_GROUNDING'),
          null,
          null,
          null,
          { diagnosis },
        );
      }
      return this.reply(
        scope,
        job,
        ticket,
        prepared.decision,
        null,
        { knownAliases: new Set(), knownKnowledgeAliases: new Set() },
        since,
        prepared.decision.replyText,
        null,
        [],
        false,
        undefined,
        undefined,
        false,
        diagnosis,
      );
    }
    const turns = transcriptMessages(
      transcript.map((line) => ({
        origin: line.origin,
        author: line.author,
        text: line.text,
        kind: line.kind,
        image: null,
        ...(line.id === priorPhoto?.id && priorImageDescription !== null
          ? { priorImageDescription }
          : {}),
      })),
      { attachImages: false },
    );
    const observed = reviewed === null ? null : Number(reviewed.source.revision);
    const vision: SupportAiVisionVariant | null =
      reviewed === null || isSystemContext(scope)
        ? null
        : {
            images: [{ id: reviewed.source.messageId, image: reviewed.image }],
            requiredId: reviewed.source.messageId,
            reviewedSources: [reviewed],
            noteSources:
              observed === null || !Number.isSafeInteger(observed)
                ? []
                : [
                    {
                      ref: 'I1',
                      messageId: reviewed.source.messageId,
                      contentVersion: observed,
                      observation: {
                        tenantId: scope.tenantId,
                        conversationId: ticket.id,
                        customerId: ticket.customerId,
                        controlEpoch: job.epoch,
                      },
                    },
                  ],
            render: (seen) =>
              transcriptMessages(
                transcript.map((line) => ({
                  ...line,
                  ...(line.id !== reviewed.source.messageId || !seen.has(line.id)
                    ? {}
                    : { image: reviewed.image, imageRef: 'I1' }),
                })),
                { attachImages: true },
              ),
          };
    if (turns.length === 0) {
      return this.handOff(scope, job, failVerdict('content', 'UNSUPPORTED_CONTENT'), null, null);
    }
    const parse = (output: unknown) =>
      parseSupportDecision(output, { maxReplyChars: null, mode: 'STRICT' });
    const allowanceWith = (links: readonly string[]) =>
      outputPolicyAllowanceFromContext(context.json, {
        links: [...(botLink === null ? [] : [botLink]), ...links],
        ...(context.priceFamily === undefined ? {} : { priceFamily: context.priceFamily }),
      });
    const botUsername = botUsernameOf(botLink);
    // The epoch's counts, from NEXA's own rows (never the model's).
    const sentRows = epochJobs.filter(
      (row) => row.outcome === 'sent' || row.outcome === 'sent_clarifying',
    );
    const clarifyingStreak = clarifyingStreakOf(sentRows);
    const otherStreak = otherStreakOf(sentRows);
    const refusals = sentRows.filter((row) => row.topic === 'POLICY_REFUSAL').length;
    const toolCalls = epochJobs.filter((row) => row.toolAction !== null).length;

    const troubleshooting = this.deps.troubleshooting;
    const verify = troubleshooting?.technicalFollowup?.bind(troubleshooting);
    const technicalFollowup =
      verify === undefined ||
      !context.linked ||
      newest.hasAttachment ||
      asksPaymentStatus ||
      newQuestion !== null
        ? undefined
        : (tx?: TransactionScope) =>
            verify(
              scope,
              {
                channel: 'TICKET',
                threadId: ticket.id,
                customerId: ticket.customerId,
                epoch: job.epoch,
              },
              { messageId: job.triggerMessageId },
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
        conversationId: null,
        ticketJobId: job.id,
        ...(vision === null ? {} : { vision }),
        autoDeadlineAt,
        recheckAutoJob: (authorize) =>
          this.recheckBeforeAttempt(scope, job, context.knowledgeStillCurrent, async (tx) => {
            if (descriptionStillCurrent !== undefined && !(await descriptionStillCurrent(tx)))
              return 'IMAGE_UNAVAILABLE';
            return (await authorize?.(tx)) ?? null;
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
      });
      if (result.autoJobStop !== undefined) return result.autoJobStop;
      if (attempt === 0 && result.exhausted === 'LOCAL_CAPACITY' && result.attempts === 0)
        return this.deferForRetry(scope, job);
      if (reviewed !== null && !result.sight.seen.includes(reviewed.source.messageId)) {
        return screenshotFallback();
      }
      if (result.outcome.outcome !== 'OK' || result.step === null) {
        if (result.exhausted === 'KNOWLEDGE_CHANGED') {
          return this.handOff(
            scope,
            job,
            failVerdict('grounding', 'INSUFFICIENT_GROUNDING'),
            null,
            null,
          );
        }
        const invalid =
          result.outcome.outcome === 'INVALID_OUTPUT' ||
          result.outcome.outcome === 'REFUSED_BY_PROVIDER';
        return this.handOff(
          scope,
          job,
          invalid
            ? verdict('handoff_output_invalid', 'AI_OUTPUT_INVALID')
            : verdict('handoff_ai_unavailable', 'AI_UNAVAILABLE'),
          null,
          null,
          chainFailureClass(result),
          { budgetHandoffReason: budgetHandoffReason(result) },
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
          parsed.failure.failureClass,
        );
      }
      let decision = withoutUngroundedNetworkEvidence(parsed.decision);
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
        return this.handOff(
          scope,
          job,
          failVerdict('decision', 'DECISION_NOT_REPLY'),
          decision,
          produced,
        );
      }
      const unreconciledCited = decision.factRefs.some(
        (ref) => context.unreconciledAliases?.has(ref) === true,
      );
      const flags: AutoContextFlags = { ...context.flags, unreconciledCited };

      // 4. Roadmap A6: a thanks on an allowlisted, non-sensitive topic ends the job silently.
      const silence = autoNoActionVerdict({ decision, config, flags, customerTexts });
      if (decision.decision === 'NO_ACTION' && !silence.pass) {
        return this.handOff(scope, job, silence, decision, produced);
      }
      if (silence.pass) return this.closeSilently(scope, job, decision, produced);

      // 5. NEXA decides.
      const grounding = {
        knownAliases: knownAliases(context),
        knownKnowledgeAliases: new Set(context.knowledgeAliases?.keys() ?? []),
      };
      const guards = autoDecisionGuards({
        decision: parsed.decision,
        config,
        flags,
        ...grounding,
        clarifyingStreak,
        otherStreak,
        // As the Business producer: the read-only tool exceptions (payment status, wallet top-up)
        // exist only while the owner's tools switch is on.
        actionsEnabled: tools.actions,
      });
      if (!guards.pass) {
        // An unlinked-customer link is a Business matter; a ticket's customer is always linked.
        const failed =
          guards.sendLink === true ? failVerdict('identity', 'IDENTITY_UNVERIFIED') : guards;
        return this.handOff(scope, job, failed, decision, produced);
      }
      // 5a. Cross-cutting item 7: the third polite refusal in an epoch is somebody probing.
      if (decision.topic === 'POLICY_REFUSAL' && refusals + 1 >= SUPPORT_AI_REFUSAL_LIMIT) {
        return this.handOff(
          scope,
          job,
          failVerdict('refusal_abuse', 'SUSPICIOUS_PROBING'),
          decision,
          produced,
          null,
          {},
          true,
        );
      }
      // 5b. The decision's tool, resolved ONLY through this payload's alias map.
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
            return this.handOff(
              scope,
              job,
              failVerdict('tool_scope', 'INSUFFICIENT_GROUNDING'),
              null,
              produced,
              null,
              { toolAction },
            );
          }
          if (toolCallLimitReached(toolCalls)) {
            return this.handOff(
              scope,
              job,
              failVerdict('tool_rate_limit', 'SUSPICIOUS_PROBING'),
              decision,
              produced,
              null,
              { toolAction },
              true,
            );
          }
          tool =
            plan.kind === 'refused'
              ? null
              : await this.prepareTool(scope, ticket.customerId, plan, botUsername, triggerText);
          if (tool === null) {
            if (attempt === 0) {
              regenerateNote = TOOL_SCOPE_REGENERATE_NOTE;
              continue;
            }
            return this.handOff(
              scope,
              job,
              failVerdict('tool_scope', 'INSUFFICIENT_GROUNDING'),
              decision,
              produced,
              null,
              { toolAction },
            );
          }
        }
      }
      // 5c. Cross-cutting item 3: the output validator, with the tool's text; repeated advice.
      if (tool?.serviceChoice === true) {
        decision = {
          ...decision,
          decision: 'ASK_CLARIFYING_QUESTION',
          replyText: tool.extra ?? '',
        };
      }
      const body = bodyOf(tool?.serviceChoice === true ? '' : decision.replyText, tool);
      const policy = checkOutputPolicy(
        tool?.serviceChoice === true
          ? body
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
        await this.repeatsFailedNativeAdvice(scope, ticket, job, triggerText, decision, since),
      );
      const broken = care?.violates(body) === true;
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
        return this.handOff(scope, job, refused, decision, produced);
      }
      if (Array.from(body).length > TICKET_MESSAGE_MAX_LENGTH) {
        return this.handOff(
          scope,
          job,
          failVerdict('reply_bounds', 'REPLY_OUT_OF_BOUNDS'),
          decision,
          produced,
        );
      }
      return this.reply(
        scope,
        job,
        ticket,
        decision,
        produced,
        grounding,
        since,
        body,
        tool,
        citedServiceLabels(decision, context.aliases),
        false,
        context.knowledgeStillCurrent,
        context.knowledgeVersions,
        false,
        undefined,
        tool?.serviceChoice === true || tool?.toolAction === 'PAYMENT_STATUS'
          ? null
          : citedKnowledgeRevisions(decision.knowledgeRefs, context.knowledgeRevisionsByAlias),
        false,
        reviewed === null ? undefined : { source: reviewed.source, notes: result.imageNotes ?? [] },
        descriptionStillCurrent,
      );
    }
  }

  /** A job claimed too many times without a result: repeated failure hands off. */
  async giveUp(scope: ScopeContext, job: SupportAiTicketJobRecord): Promise<TicketAiJobResult> {
    return this.handOff(
      scope,
      job,
      verdict('handoff_ai_unavailable', 'AI_UNAVAILABLE'),
      null,
      null,
    );
  }

  /** A job whose `produce` threw: retried once, then handed off (Phase 4 PR-1 item 8). */
  async recoverFromException(
    scope: ScopeContext,
    job: SupportAiTicketJobRecord,
  ): Promise<TicketAiJobResult | 'RETRY'> {
    if (job.attempts >= 2) return this.giveUp(scope, job);
    return this.inJobTransaction(scope, async (tx, now) => {
      const released = await this.deps.tickets.releaseLease(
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
            'An automatic support-AI job for a ticket failed with an error; it is retried once, then handed to a person.',
          dedupeKey: `${SUPPORT_AI_JOB_EXCEPTION_CODE}:${job.id}`,
          context: { operationId: job.id, ticketId: job.ticketId },
        },
        tx,
      );
      return 'RETRY' as const;
    });
  }

  // --- the pieces -------------------------------------------------------------------------

  private async enabled(scope: ScopeContext, tx?: unknown, lock = false): Promise<boolean> {
    return this.deps.settings.valueOf<boolean>(scope, SUPPORT_AI_TICKETS_ENABLED_KEY, tx, lock);
  }

  private async toolSettings(
    scope: ScopeContext,
    tx?: unknown,
    lockActions = false,
  ): ReturnType<SupportAiToolSettings['read']> {
    if (this.deps.tools === undefined) return SUPPORT_AI_TOOLS_OFF;
    return this.deps.tools.settings.read(scope, tx, lockActions);
  }

  private async botLinkOf(scope: ScopeContext, botInstanceId: string): Promise<string | null> {
    const username = (await this.deps.bots?.usernameOf(scope, botInstanceId)) ?? null;
    if (username === null || !/^[A-Za-z][A-Za-z0-9_]{3,31}$/u.test(username)) return null;
    return `https://t.me/${username}?start=support`;
  }

  /** The content, blocked-customer and loop guards on the trigger and the counts as they are now. */
  private async preflight(
    scope: ScopeContext,
    ticket: SupportAiTicketFacts,
    job: SupportAiTicketJobRecord,
    config: { readonly sessionReplyBudget: number; readonly maxAutoRepliesPerHour: number },
    customerBlocked: boolean,
    trigger: SupportAiTicketLine,
    now: Date,
    tx?: unknown,
    screenshotTextQuestion = false,
  ): Promise<AutoVerdict> {
    const [epochJobs, inWindow] = await Promise.all([
      this.deps.tickets.epochJobs(scope, { ticketId: ticket.id, epoch: job.epoch }, tx),
      this.deps.tickets.repliesSince(
        scope,
        ticket.id,
        new Date(now.getTime() - SUPPORT_AI_AUTO_WINDOW.windowSeconds * 1000),
        tx,
      ),
    ]);
    const sessionReplies = epochJobs.filter(
      (row) =>
        (row.outcome === 'sent' || row.outcome === 'sent_clarifying') && row.topic !== 'GREETING',
    ).length;
    return autoPreflight({
      trigger: {
        origin: 'INBOUND',
        kind:
          trigger.hasPhoto &&
          screenshotTextQuestion &&
          isStandaloneScreenshotErrorCaption(trigger.body)
            ? 'PHOTO'
            : trigger.hasAttachment
              ? 'OTHER'
              : 'TEXT',
        text: trigger.body,
        deleted: false,
      },
      customerBlocked,
      sessionReplies,
      autoInWindow: inWindow,
      sessionReplyBudget: config.sessionReplyBudget,
      maxPerWindow: config.maxAutoRepliesPerHour,
    });
  }

  private async repeatsFailedNativeAdvice(
    scope: ScopeContext,
    ticket: SupportAiTicketFacts,
    job: SupportAiTicketJobRecord,
    triggerText: string | null,
    decision: SupportAiDecision,
    since: Date | null,
    tx?: TransactionScope,
  ): Promise<boolean> {
    if (triggerText === null || !TROUBLESHOOTING_TOPICS.has(decision.topic)) return false;
    return (
      (await this.deps.troubleshooting?.matchesFailedAdvice(
        scope,
        { channel: 'TICKET', threadId: ticket.id, customerId: ticket.customerId, epoch: job.epoch },
        { messageId: job.triggerMessageId, text: triggerText },
        decision.replyText,
        since,
        tx,
      )) === true
    );
  }

  /**
   * What one planned tool adds to the answer. A ticket reply has no buttons, so a tool whose
   * result is a button (a deep link, «open the bot», a files-only service's card)
   * becomes one more line of text carrying NEXA's own link, validated with the reply.
   */
  private async prepareTool(
    scope: ScopeContext,
    customerId: string,
    plan: Exclude<ActionPlan, { kind: 'none' } | { kind: 'refused' }>,
    botUsername: string | null,
    customerText: string | null,
  ): Promise<PreparedTool | null> {
    const prepared = await this.preparer.prepareCustomerTool(
      scope,
      customerId,
      plan,
      botUsername,
      customerText,
      'BOT_SERVICE',
    );
    if (prepared === null || prepared.button === null) return prepared;
    const url = prepared.button.url;
    if (url === null) return null;
    const line = await this.preparer.render(scope, 'bot.ticket.ai_open_in_bot', { link: url });
    if (line === null) return null;
    return {
      ...prepared,
      extra: prepared.extra === null ? line : `${prepared.extra}\n\n${line}`,
      validated: true,
      allowLinks: [...prepared.allowLinks, url],
      button: null,
    };
  }

  /** Nothing is sent: the job ends and the ticket stays with the AI (a closed matter). */
  private async closeSilently(
    scope: ScopeContext,
    job: SupportAiTicketJobRecord,
    decision: SupportAiDecision,
    produced: { readonly provider: SupportAiProvider; readonly model: string },
  ): Promise<TicketAiJobResult> {
    return this.inJobTransaction(scope, async (tx, now) => {
      const stillOurs = await this.stillOurs(scope, job, tx);
      if (stillOurs !== null) return this.finish(scope, job, stillOurs, now, tx);
      return this.finish(scope, job, 'no_action', now, tx, { decision, produced });
    });
  }

  /**
   * The answer, in ONE transaction that decides again on what is true now: the switch and mode,
   * the ticket under its row lock (still open, still this customer's, the hold still at this
   * epoch, the trigger still the newest message — a person's reply meanwhile drops it), the
   * guards on the facts read here, repeated advice on the transcript read here, and the service
   * a link is sent for. Then the ticket service writes the AI message and queues the notice.
   */
  private async reply(
    scope: ScopeContext,
    job: SupportAiTicketJobRecord & { readonly undeliveredTicketMessageIds?: readonly string[] },
    ticket: SupportAiTicketFacts,
    decision: SupportAiDecision,
    produced: { readonly provider: SupportAiProvider; readonly model: string } | null,
    grounding: {
      readonly knownAliases: ReadonlySet<string>;
      readonly knownKnowledgeAliases: ReadonlySet<string>;
    },
    since: Date | null,
    body: string,
    tool: PreparedTool | null,
    /** The panel usernames of the services the decision cites, from THIS payload's alias map. */
    citedLabels: readonly string[],
    followupInvite = false,
    knowledgeStillCurrent?: (tx: TransactionScope) => Promise<boolean>,
    knowledgeVersions?: readonly SupportKnowledgeVersionRef[],
    paymentChoiceSelection = false,
    diagnosis?: TroubleshootingDispatchProof,
    knowledgeCited?: readonly SupportKnowledgeRevisionRef[] | null,
    screenshotTextQuestion = false,
    reviewedImage?: { source: ReviewedImageSource; notes: readonly ValidatedImageNote[] },
    descriptionStillCurrent?: (tx: TransactionScope) => Promise<boolean>,
  ): Promise<TicketAiJobResult> {
    return this.inJobTransaction(scope, async (tx, now) => {
      const { config } = await this.deps.configs.get(scope, tx);
      if (!(await this.enabled(scope, tx)) || config.mode !== 'AUTO_REPLY_SAFE') {
        return this.finish(scope, job, 'dropped_mode', now, tx);
      }
      const stillOurs = await this.stillOurs(scope, job, tx);
      if (stillOurs !== null) return this.finish(scope, job, stillOurs, now, tx);
      if (
        reviewedImage !== undefined &&
        (isSystemContext(scope) ||
          !(await this.deps.reviewedImages?.sourceStillCurrent(scope, reviewedImage.source, tx)))
      ) {
        return this.finish(scope, job, 'dropped_state', now, tx);
      }
      const flags = await this.deps.facts.autoGuardFlags(scope, ticket.customerId, tx, {
        since: new Date(now.getTime() - SUPPORT_AI_UNDER_REVIEW_WINDOW_DAYS * 86_400_000),
        serviceLabels: citedLabels,
      });
      const rows = await this.deps.tickets.transcript(
        scope,
        ticket.id,
        TICKET_TRANSCRIPT_READ_LINES,
        tx,
      );
      const trigger = rows.at(-1);
      const tools = await this.toolSettings(scope, tx);
      if (descriptionStillCurrent !== undefined && !(await descriptionStillCurrent(tx))) {
        return this.finish(scope, job, 'dropped_state', now, tx);
      }
      if (
        diagnosis !== undefined &&
        !(await this.troubleshootingStillCurrent(scope, ticket.id, diagnosis, tx))
      )
        return this.finish(scope, job, 'dropped_state', now, tx);
      if (
        diagnosis !== undefined &&
        (await this.deps.troubleshooting?.priorReplyMayHaveArrived(
          scope,
          'TICKET',
          job.ticketId,
          diagnosis,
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
      if (followupInvite) {
        if (tools.followupInvite !== true) return this.finish(scope, job, 'dropped_mode', now, tx);
        if (followUpQuestionOf(trigger?.body ?? null) !== 'INVITE') {
          return this.finish(scope, job, 'dropped_state', now, tx);
        }
      }
      const preflight =
        trigger === undefined
          ? failVerdict('content', 'UNSUPPORTED_CONTENT')
          : await this.preflight(
              scope,
              ticket,
              job,
              config,
              flags.customerBlocked,
              trigger,
              now,
              tx,
              reviewedImage !== undefined ||
                (screenshotTextQuestion &&
                  tools.actions &&
                  (await this.deps.troubleshooting?.allowsCustomerErrorTextQuestion?.(
                    scope,
                    tx,
                  )) === true),
            );
      const epochJobs = await this.deps.tickets.epochJobs(
        scope,
        { ticketId: ticket.id, epoch: job.epoch },
        tx,
      );
      const sentRows = epochJobs.filter(
        (row) => row.outcome === 'sent' || row.outcome === 'sent_clarifying',
      );
      const actionsEnabled = tools.actions;
      const recheck: AutoVerdict = !preflight.pass
        ? preflight
        : autoDecisionGuards({
            decision,
            config,
            flags,
            ...grounding,
            serverRenderedPayment: paymentChoiceSelection,
            clarifyingStreak: clarifyingStreakOf(sentRows),
            otherStreak: otherStreakOf(sentRows),
            // The switch as it is NOW, read in this transaction.
            actionsEnabled,
          });
      if (!recheck.pass) {
        const failed =
          recheck.sendLink === true ? failVerdict('identity', 'IDENTITY_UNVERIFIED') : recheck;
        return this.handOffChecked(scope, job, failed, decision, produced, now, tx);
      }
      const repeated = autoRepeatedAdviceGuard(
        decision,
        // A confirmed grant may need its notice re-sent. Exclude only the exact
        // earlier AI notices whose transport definitively failed, never uncertain ones.
        linesOf(
          job.undeliveredTicketMessageIds?.length
            ? rows.filter(
                (row) =>
                  row.senderType !== 'AI' || !job.undeliveredTicketMessageIds?.includes(row.id),
              )
            : rows,
        ),
        since,
        await this.repeatsFailedNativeAdvice(
          scope,
          ticket,
          job,
          trigger?.body ?? null,
          decision,
          since,
          tx,
        ),
      );
      if (!repeated.pass)
        return this.handOffChecked(scope, job, repeated, decision, produced, now, tx);
      // The service a link is sent for is read again HERE: a transfer or rotation during the
      // provider call must not send the old owner, or the old link.
      const linkSent = tool?.linkSent ?? null;
      if (
        linkSent !== null &&
        !(await this.linkStillTrue(scope, ticket.customerId, linkSent, tx))
      ) {
        return this.handOffChecked(
          scope,
          job,
          failVerdict('tool_scope', 'INSUFFICIENT_GROUNDING'),
          decision,
          produced,
          now,
          tx,
          { toolAction: tool?.toolAction ?? null },
        );
      }
      if ((await (knowledgeStillCurrent ?? job.recheckEvidence)?.(tx)) === false) {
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
      if (tool?.toolAction === 'SEND_SUBSCRIPTION_LINK') {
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
            { toolAction: tool.toolAction },
          );
        }
      }
      let currentBody = body;
      let paymentChoice = null;
      let paymentDispatchProof: PaymentDispatchProof | null =
        diagnosis ??
        this.preparer.subscriptionDispatchProof(ticket.customerId, tool, trigger?.body ?? null);
      if (tool?.toolAction === 'PAYMENT_STATUS') {
        const dispatchChecks = tools.paymentDispatchChecks === true;
        if (!actionsEnabled) {
          return this.handOffChecked(
            scope,
            job,
            failVerdict('handoff_topic', 'HANDOFF_TOPIC'),
            decision,
            produced,
            now,
            tx,
            { kind: 'HARD' },
          );
        }
        const money = autoMoneyGuard([trigger?.body ?? null], true);
        if (!money.pass) {
          return this.handOffChecked(scope, job, money, decision, produced, now, tx, {
            kind: 'HARD',
          });
        }
        const paymentSelection = dispatchChecks && tools.paymentSelection === true;
        const choice =
          paymentChoiceSelection && paymentSelection
            ? await this.deps.tickets.pendingPaymentChoice(
                scope,
                {
                  ticketId: ticket.id,
                  triggerMessageId: job.triggerMessageId,
                  epoch: job.epoch,
                  customerId: ticket.customerId,
                  now,
                },
                tx,
              )
            : null;
        const fresh =
          ticket.customerId === tool.paymentStatus?.customerId &&
          (!paymentChoiceSelection || choice !== null)
            ? await this.preparer.preparePaymentStatus(
                scope,
                ticket.customerId,
                trigger?.body ?? null,
                tx,
                tool.paymentStatus?.paymentId,
                choice ?? undefined,
                paymentSelection,
                dispatchChecks,
              )
            : null;
        if (
          fresh === null ||
          fresh.paymentStatus?.refundInquiry !== tool.paymentStatus?.refundInquiry
        ) {
          return this.handOffChecked(
            scope,
            job,
            failVerdict('tool_scope', 'INSUFFICIENT_GROUNDING'),
            decision,
            produced,
            now,
            tx,
            { toolAction: 'PAYMENT_STATUS' },
          );
        }
        const paymentStatus = fresh.paymentStatus;
        paymentChoice = paymentStatus?.offer ?? null;
        if (dispatchChecks) {
          paymentDispatchProof = paymentStatusProof(paymentStatus, choice !== null);
        }
        if (paymentChoiceSelection || paymentChoice !== null) {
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
          paymentStatus.paymentId === tool.paymentStatus?.paymentId
        ) {
          return this.handOffChecked(
            scope,
            job,
            failVerdict('handoff_topic', 'HANDOFF_TOPIC'),
            {
              ...decision,
              summary: paymentStatus.overdueSummary.slice(0, SUPPORT_AI_SUMMARY_MAX_CHARS),
            },
            produced,
            now,
            tx,
            { toolAction: 'PAYMENT_STATUS', kind: 'HARD' },
          );
        }
        currentBody = bodyOf('', fresh);
        if (Array.from(currentBody).length > TICKET_MESSAGE_MAX_LENGTH) {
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
      }
      const posted = await this.deps.ticketService.postAiReply(
        scope as TenantContext,
        {
          ticketId: ticket.id,
          customerId: ticket.customerId,
          body: currentBody,
          jobId: job.id,
          now,
          observeTechnicalOutcome:
            !followupInvite &&
            tool == null &&
            decision.decision === 'REPLY' &&
            TROUBLESHOOTING_TOPICS.has(decision.topic),
          ...(followupInvite ? { purpose: 'FOLLOWUP_INVITE' } : {}),
        },
        tx,
      );
      if (posted.outcome === 'REFUSED') {
        if (posted.reason === 'SCOPE_INACTIVE') throw new ScopeStopped();
        return this.finish(
          scope,
          job,
          posted.reason === 'BLOCKED' ? 'guard_customer_blocked' : 'dropped_state',
          now,
          tx,
          { decision, produced },
        );
      }
      const outcome = decision.decision === 'ASK_CLARIFYING_QUESTION' ? 'sent_clarifying' : 'sent';
      const ok = await this.deps.tickets.finish(
        scope,
        job.id,
        {
          expectedAttempt: job.attempts,
          expectedClaimedUntil: job.claimedUntil,
          expectedDispatchClaimToken: job.dispatchClaimToken,
          outcome,
          decision,
          provider: produced?.provider ?? null,
          model: produced?.model ?? null,
          toolAction: tool?.toolAction ?? null,
          replyMessageId: posted.message.id,
          incidentSnapshot: job.incidentSnapshot,
          knowledgeVersions:
            tool?.toolAction === 'PAYMENT_STATUS' ? null : (knowledgeVersions ?? null),
          knowledgeCited: knowledgeCited ?? null,
          paymentChoice,
          paymentDispatchProof,
          now,
        },
        tx,
      );
      if (!ok) throw new JobGone();
      await job.notePosted?.(tx, posted.message.id, now);
      if (reviewedImage !== undefined && !isSystemContext(scope)) {
        for (const note of reviewedImage.notes) {
          await this.deps.imageNotes?.record(scope, reviewedImage.source, note, now, tx);
        }
      }
      if (linkSent !== null) {
        await this.deps.opsLog?.record(
          scope,
          {
            code: SUPPORT_AI_LINK_SENT_CODE,
            severity: 'INFO',
            message:
              'The support AI sent a customer the subscription link (or files pointer) of their own service in a ticket.',
            dedupeKey: `${SUPPORT_AI_LINK_SENT_CODE}:${job.id}`,
            context: {
              customerId: ticket.customerId,
              ticketId: ticket.id,
              serviceUsername: linkSent.username,
            },
          },
          tx,
        );
      }
      return outcome;
    });
  }

  /**
   * Whether the ticket is still the AI's to answer, read under its row lock: null when it is,
   * otherwise the outcome to drop with. A person's reply or the customer's next message since
   * the trigger means this answer is stale; a hold moved since means the epoch did.
   */
  private async stillOurs(
    scope: ScopeContext,
    job: SupportAiTicketJobRecord,
    tx: TransactionScope,
  ): Promise<SupportAiAutoOutcome | null> {
    const ticket = await this.deps.tickets.ticket(scope, job.ticketId, tx, true);
    if (
      ticket === null ||
      ticket.origin !== 'BOT' ||
      ticket.status === 'CLOSED' ||
      ticket.assignedAdminId !== null
    ) {
      return 'dropped_state';
    }
    if ((await this.deps.automaticStillAllowed?.(scope, job.ticketId, tx)) === false)
      return 'dropped_mode';
    const hold = await this.deps.tickets.hold(scope, job.ticketId, tx);
    if ((hold?.epoch ?? 0) !== job.epoch || hold?.state === 'HANDOFF_REQUIRED') {
      return 'dropped_epoch';
    }
    const activity = await this.deps.tickets.activity(scope, job.ticketId, tx);
    if (activity.newest?.id !== job.triggerMessageId) return 'dropped_state';
    return null;
  }

  private async linkStillTrue(
    scope: ScopeContext,
    customerId: string,
    sent: NonNullable<PreparedTool['linkSent']>,
    tx: TransactionScope,
  ): Promise<boolean> {
    const now = await this.deps.tools?.reader.subscriptionOf(scope, customerId, sent.serviceId, tx);
    if (now === undefined || now === null) return false;
    return sent.link === null ? now.filesOnly && now.link === null : now.link === sent.link;
  }

  private async recheckBeforeAttempt(
    scope: ScopeContext,
    job: SupportAiTicketJobRecord,
    knowledgeStillCurrent?: (tx: TransactionScope) => Promise<boolean>,
    authorize?: FinalSupportAiAuthorization,
  ): Promise<AutoAttemptInterruption | null> {
    return this.inJobTransaction(scope, async (tx) => {
      const stale = await this.stillOurs(scope, job, tx);
      const expiry = await this.deps.tickets.lockAutoClaim(scope, job, tx);
      if (expiry === null) return 'GONE';
      const { config } = await this.deps.configs.get(scope, tx);
      const enabled = await this.enabled(scope, tx);
      const now = this.deps.clock.now();
      if (expiry <= now) return 'GONE';
      if (!enabled || config.mode !== 'AUTO_REPLY_SAFE') {
        return this.finish(scope, job, 'dropped_mode', now, tx);
      }
      if (stale !== null) return this.finish(scope, job, stale, now, tx);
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
    job: SupportAiTicketJobRecord,
    outcome: SupportAiAutoOutcome,
  ): Promise<TicketAiJobResult> {
    return this.inJobTransaction(scope, (tx, now) => this.finish(scope, job, outcome, now, tx));
  }

  private async finish(
    scope: ScopeContext,
    job: SupportAiTicketJobRecord,
    outcome: SupportAiAutoOutcome,
    now: Date,
    tx: unknown,
    result?: {
      readonly decision: SupportAiDecision | null;
      readonly produced: { readonly provider: SupportAiProvider; readonly model: string } | null;
    },
  ): Promise<Exclude<TicketAiJobResult, 'DEFERRED'>> {
    const ok = await this.deps.tickets.finish(
      scope,
      job.id,
      {
        expectedAttempt: job.attempts,
        expectedClaimedUntil: job.claimedUntil,
        expectedDispatchClaimToken: job.dispatchClaimToken,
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

  /** A handoff decided before the final transaction: it opens its own. */
  /** See the Business pipeline: staff now, one cautious notice, and only missing details. */
  private async handOffOverdue(
    scope: TenantContext,
    job: SupportAiTicketJobRecord,
    overdue: NonNullable<SupportCare['overdue']>,
    thread: ThreadRef,
    transcript: readonly { readonly origin: string; readonly text: string | null }[],
  ): Promise<TicketAiJobResult> {
    const care = this.deps.care;
    const question = care?.intakeQuestion(overdue.missing) ?? null;
    const [notice, ask] = overdue.payment
      ? [null, null]
      : await Promise.all([
          this.preparer.render(scope, 'bot.support.ai_incident_overdue'),
          question === null ? Promise.resolve(null) : this.preparer.render(scope, question),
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
      null,
      {
        kind: 'HARD',
        ...(care === undefined
          ? {}
          : {
              overdue: {
                post: async (tx, now) => {
                  const fresh =
                    notice !== null &&
                    (await care.firstIntake(scope, overdue.incidentId, thread, tx)) &&
                    (await job.recheckEvidence?.(tx)) !== false;
                  const posted = fresh
                    ? await this.deps.ticketService.postAiReply(
                        scope,
                        {
                          ticketId: thread.threadId,
                          customerId: thread.customerId,
                          body: [notice, ...(ask === null || asked ? [] : [ask])].join(' '),
                          jobId: job.id,
                          now,
                          purpose: 'INCIDENT_INTAKE',
                        },
                        tx,
                      )
                    : null;
                  const id = posted?.outcome === 'POSTED' ? posted.message.id : null;
                  await care.noteOverdue(scope, overdue, thread, id, now, tx);
                  return id;
                },
              },
            }),
      },
    );
  }

  private async handOff(
    scope: ScopeContext,
    job: SupportAiTicketJobRecord,
    failed: Extract<AutoVerdict, { pass: false }>,
    decision: SupportAiDecision | null,
    produced: { readonly provider: SupportAiProvider; readonly model: string } | null,
    failureClass: SupportAiFailureClass | null = null,
    extra: {
      readonly toolAction?: PreparedTool['toolAction'] | null;
      readonly includePaymentFacts?: boolean;
      readonly kind?: 'HARD';
      readonly overdue?: OverdueTicketHandoff;
      readonly diagnosis?: TroubleshootingDispatchProof;
      readonly budgetHandoffReason?: SupportAiBudgetHandoffReason | null;
    } = {},
    probing = false,
  ): Promise<TicketAiJobResult> {
    return this.inJobTransaction(scope, async (tx, now) => {
      if (
        extra.diagnosis !== undefined &&
        !(await this.troubleshootingStillCurrent(scope, job.ticketId, extra.diagnosis, tx, {
          forHandoff: true,
        }))
      )
        return this.finish(scope, job, 'dropped_state', now, tx);
      const result = await this.handOffChecked(
        scope,
        job,
        failed,
        decision,
        produced,
        now,
        tx,
        extra,
        failureClass,
      );
      if (probing && result !== 'dropped_epoch' && result !== 'dropped_state') {
        await this.deps.opsLog?.record(
          scope,
          {
            code: SUPPORT_AI_SUSPICIOUS_PROBING_CODE,
            severity: 'WARN',
            message:
              'A customer asked repeatedly, in a ticket, for what the support AI must not give; the ticket was handed to a person.',
            dedupeKey: `${SUPPORT_AI_SUSPICIOUS_PROBING_CODE}:${job.ticketId}:${String(job.epoch)}`,
            context: { ticketId: job.ticketId },
          },
          tx,
        );
      }
      return result;
    });
  }

  /**
   * The handoff, in the caller's transaction. The ticket is already in the queue a person works
   * from, so the AI simply stops: the hold is written (HARD or SOFT by the Business chats'
   * `businessHandoffKindOf`), the epoch moves so nothing queued under the old one survives, and
   * no message goes to the customer. A ticket that closed or moved on meanwhile is dropped.
   */
  private async handOffChecked(
    scope: ScopeContext,
    job: SupportAiTicketJobRecord,
    failed: Extract<AutoVerdict, { pass: false }>,
    decision: SupportAiDecision | null,
    produced: { readonly provider: SupportAiProvider; readonly model: string } | null,
    now: Date,
    tx: TransactionScope,
    extra: {
      readonly toolAction?: PreparedTool['toolAction'] | null;
      /** Server-authorized escalation can require a staff hold regardless of model topic. */
      readonly kind?: 'HARD';
      readonly overdue?: OverdueTicketHandoff;
      readonly includePaymentFacts?: boolean;
      readonly budgetHandoffReason?: SupportAiBudgetHandoffReason | null;
    } = {},
    failureClass: SupportAiFailureClass | null = null,
  ): Promise<Exclude<TicketAiJobResult, 'DEFERRED'>> {
    // Under the ticket's row lock, as the reply path: closed, moved on (a hold at another epoch),
    // or no longer the newest message (a person replied, or the customer wrote again) means this
    // decision is stale and writes no hold — a stale HARD handoff must not silence the ticket.
    const stale = await this.stillOurs(scope, job, tx);
    if (stale !== null) return this.finish(scope, job, stale, now, tx);
    const includeFacts = extra.includePaymentFacts === true && failed.reason === 'HANDOFF_TOPIC';
    const factsId = includeFacts ? await this.postPaymentFacts(scope, job, now, tx) : null;
    const replyMessageId = factsId ?? (await extra.overdue?.post(tx, now)) ?? null;
    const kind = includeFacts
      ? 'HARD'
      : (extra.kind ?? businessHandoffKindOf(failed.reason, decision?.topic ?? null));
    const ok = await this.deps.tickets.finish(
      scope,
      job.id,
      {
        expectedAttempt: job.attempts,
        expectedClaimedUntil: job.claimedUntil,
        expectedDispatchClaimToken: job.dispatchClaimToken,
        outcome: failed.outcome,
        decision,
        provider: produced?.provider ?? null,
        model: produced?.model ?? null,
        handoffReason: failed.reason,
        failureClass,
        budgetHandoffReason: extra.budgetHandoffReason ?? null,
        toolAction: factsId === null ? (extra.toolAction ?? null) : 'PAYMENT_STATUS',
        replyMessageId,
        now,
      },
      tx,
    );
    if (!ok) throw new JobGone();
    await this.deps.tickets.writeHold(
      scope,
      {
        ticketId: job.ticketId,
        state: 'HANDOFF_REQUIRED',
        epoch: job.epoch + 1,
        handoffKind: kind,
        handoffReason: failed.reason,
        heldAt: now,
      },
      now,
      tx,
    );
    await this.deps.audit.record(
      scope,
      systemJobActor(`support-ai-ticket:${job.id}`, job.id as CorrelationId),
      {
        action: 'support_ai.ticket_handoff',
        entityType: 'Ticket',
        entityId: job.ticketId,
        before: null,
        after: { reason: failed.reason, kind, outcome: failed.outcome, jobId: job.id },
        result: 'SUCCESS',
      },
      tx,
    );
    return failed.outcome;
  }

  private async postPaymentFacts(
    scope: ScopeContext,
    job: SupportAiTicketJobRecord,
    now: Date,
    tx: TransactionScope,
  ): Promise<string | null> {
    const { config } = await this.deps.configs.get(scope, tx);
    if (
      config.mode !== 'AUTO_REPLY_SAFE' ||
      !(await this.enabled(scope, tx)) ||
      !(await this.deps.settings.valueOf<boolean>(
        scope,
        'support.ai.ticket_payment_handoff_facts_enabled',
        tx,
      )) ||
      !(await this.toolSettings(scope, tx)).actions
    )
      return null;
    const ticket = await this.deps.tickets.ticket(scope, job.ticketId, tx);
    if (ticket === null || ticket.assignedAdminId !== null) return null;
    const body = await this.paymentHandoffFacts(scope, ticket, job.triggerMessageId, tx);
    if (body === null) return null;
    const result = await this.deps.ticketService.postAiReply(
      scope as TenantContext,
      {
        ticketId: ticket.id,
        customerId: ticket.customerId,
        body,
        jobId: job.id,
        now,
        purpose: 'PAYMENT_HANDOFF',
      },
      tx,
    );
    return result.outcome === 'POSTED' ? result.message.id : null;
  }

  async troubleshootingStillCurrent(
    scope: ScopeContext,
    ticketId: string,
    proof: TroubleshootingDispatchProof,
    tx: TransactionScope,
    options: { readonly forHandoff?: boolean; readonly postedReplyId?: string } = {},
  ): Promise<boolean> {
    const tools = await this.toolSettings(scope, tx, true);
    const { config } = await this.deps.configs.get(scope, tx, true);
    if (
      !tools.actions ||
      config.mode !== 'AUTO_REPLY_SAFE' ||
      !config.autoTopics.includes('CONNECTION_TROUBLESHOOTING') ||
      !(await this.enabled(scope, tx, true))
    )
      return false;
    const fresh = await this.deps.troubleshooting?.replyStillCurrent(
      scope,
      { channel: 'TICKET', threadId: ticketId, customerId: proof.customerId, epoch: proof.epoch },
      proof,
      tx,
      options.postedReplyId,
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
      (options.postedReplyId === undefined ||
        (await this.deps.troubleshooting?.priorReplyMayHaveArrived(
          scope,
          'TICKET',
          ticketId,
          proof,
          tx,
        )) !== true)
    );
  }

  async subscriptionStillCurrent(
    scope: TenantContext,
    customerId: string,
    proof: SubscriptionServiceProof,
    tx: TransactionScope,
  ): Promise<boolean> {
    if (
      !(await this.preparer.subscriptionStillCurrent(scope, customerId, proof, tx)) ||
      (await this.deps.configs.get(scope, tx, true)).config.mode !== 'AUTO_REPLY_SAFE' ||
      !(await this.enabled(scope, tx, true)) ||
      !(await this.deps.scopeActivity.scopeIsActive(scope, tx))
    )
      return false;
    const tools = await this.toolSettings(scope, tx, true);
    if (!tools.actions || tools.serviceDispatchChecks !== true) return false;
    const flags = await this.deps.facts.autoGuardFlags(scope, customerId, tx, undefined, true);
    return (
      flags.identityLinked &&
      !flags.customerBlocked &&
      (await this.preparer.subscriptionChoiceStillCurrent(scope, proof, tx))
    );
  }

  async paymentStatusStillCurrent(
    scope: TenantContext,
    customerId: string,
    body: string | null,
    proof: PaymentStatusProof,
    storedChoice: unknown,
    tx: TransactionScope,
  ): Promise<PaymentStatusDispatch> {
    const facts = await this.preparer.paymentStatusAtDispatch(
      scope,
      customerId,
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
      !(await this.enabled(scope, tx)) ||
      (await this.deps.configs.get(scope, tx)).config.mode !== 'AUTO_REPLY_SAFE'
    )
      return { kind: 'BLOCKED' };
    const flags = await this.deps.facts.autoGuardFlags(scope, customerId, tx);
    if (!flags.identityLinked || flags.customerBlocked) return { kind: 'BLOCKED' };
    if ('review' in facts) return { kind: 'REVIEW', evidence: facts.review };
    return { kind: normalizeTicketText(facts.text) === body ? 'VERIFIED' : 'BLOCKED' };
  }

  async recordPaymentReviewAtDispatch(
    scope: TenantContext,
    ticketId: string,
    jobId: string,
    evidence: PaymentReviewAtDispatch,
    tx: TransactionScope,
  ): Promise<void> {
    await this.deps.audit.record(
      scope,
      systemJobActor(`support-ai-ticket:${jobId}`, jobId as CorrelationId),
      {
        action: 'support_ai.ticket_handoff',
        entityType: 'Ticket',
        entityId: ticketId,
        before: null,
        after: { kind: 'HARD', jobId, ...evidence },
        result: 'SUCCESS',
      },
      tx,
    );
  }

  /** Called within the ticket lock both when recording a notice and immediately before dispatch. */
  async paymentHandoffFacts(
    scope: ScopeContext,
    ticket: { readonly id: string; readonly customerId: string },
    triggerMessageId: string,
    tx: TransactionScope,
  ): Promise<string | null> {
    const transcript = await this.deps.tickets.transcript(
      scope,
      ticket.id,
      TICKET_TRANSCRIPT_READ_LINES,
      tx,
    );
    const trigger = transcript.find(
      (line) => line.id === triggerMessageId && line.senderType === 'CUSTOMER',
    );
    const question =
      trigger === undefined || trigger.hasAttachment
        ? null
        : exactPaymentStatusClause(trigger.body);
    if (question === null) return null;
    const facts = await this.preparer.prepareOwnedStatusForHandoff(
      scope,
      ticket.customerId,
      question,
      tx,
    );
    if (facts === null) return null;
    const note = await this.preparer.render(scope, BUSINESS_HANDOFF_NOTICE_TEMPLATE_KEY, {}, tx);
    if (note === null) return null;
    // The finance read can wait for a payment/refund lock. Reauthorize the mixed notice
    // against current settings and customer state after that wait.
    if (
      !(await this.deps.scopeActivity.scopeIsActive(scope, tx)) ||
      !(await this.enabled(scope, tx)) ||
      (await this.deps.configs.get(scope, tx)).config.mode !== 'AUTO_REPLY_SAFE' ||
      !(await this.toolSettings(scope, tx)).actions ||
      !(await this.deps.settings.valueOf<boolean>(
        scope,
        'support.ai.ticket_payment_handoff_facts_enabled',
        tx,
      ))
    )
      return null;
    const flags = await this.deps.facts.autoGuardFlags(scope, ticket.customerId, tx);
    if (!flags.identityLinked || flags.customerBlocked) return null;
    const body = normalizeTicketText(`${facts.body}\n${note}`);
    return body !== null && Array.from(body).length <= TICKET_MESSAGE_MAX_LENGTH ? body : null;
  }

  /**
   * One transaction that reads scope activity first; a replaced job rolls everything back
   * (`JobGone`), a stopped scope writes nothing (`INACTIVE`) and the job is claimed again on
   * resume.
   */
  private async deferForRetry(
    scope: ScopeContext,
    job: SupportAiTicketJobRecord,
    nextAttemptAt?: Date,
  ): Promise<TicketAiJobResult> {
    const lease = job.claimedUntil;
    if (lease == null) return 'GONE';
    return this.inJobTransaction(scope, async (tx) => {
      if ((await this.deps.tickets.lockAutoClaim(scope, job, tx)) === null) return 'GONE';
      const deferredAt = this.deps.clock.now();
      const retryAt = nextAttemptAt ?? new Date(deferredAt.getTime() + randomInt(5_000, 15_001));
      return (await this.deps.tickets.releaseLease(scope, job, retryAt, deferredAt, tx, true))
        ? 'DEFERRED'
        : 'GONE';
    });
  }

  private async inJobTransaction<T extends AutoAttemptInterruption | 'DEFERRED' | 'RETRY' | null>(
    scope: ScopeContext,
    work: (tx: TransactionScope, now: Date) => Promise<T>,
  ): Promise<T | 'GONE' | 'INACTIVE'> {
    try {
      return await this.deps.uow.run(scope, async (tx) => {
        if (assistantDispatchEnded()) throw new JobGone();
        const now = this.deps.clock.now();
        if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) throw new ScopeStopped();
        const result = await work(tx, now);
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

/** The text stored in the ticket: the model's reply, then NEXA's own tool line. */
function bodyOf(reply: string, tool: PreparedTool | null): string {
  const text = reply.trim();
  return tool?.extra === undefined || tool.extra === null ? text : `${text}\n\n${tool.extra}`;
}

/**
 * A ticket's messages as the shared guards and the prompt read a transcript: the customer's
 * lines are INBOUND, a person's are STAFF, the assistant's own are AI_AUTO. A SYSTEM fact is
 * not a line. NEXA decides the author from the row's sender, never from the text.
 */
function linesOf(rows: readonly SupportAiTicketLine[]): SupportTranscriptLine[] {
  return rows.flatMap((row): SupportTranscriptLine[] => {
    if (row.senderType === 'SYSTEM') return [];
    const customer = row.senderType === 'CUSTOMER';
    return [
      {
        id: row.id,
        origin: customer ? 'INBOUND' : row.senderType === 'AI' ? 'OWN_ECHO' : 'HUMAN',
        author: customer ? 'CUSTOMER' : row.senderType === 'AI' ? 'AI_AUTO' : 'STAFF',
        kind: row.hasPhoto && customer ? 'PHOTO' : row.hasAttachment ? 'OTHER' : 'TEXT',
        text: row.body,
        sentAt: row.createdAt,
      },
    ];
  });
}
