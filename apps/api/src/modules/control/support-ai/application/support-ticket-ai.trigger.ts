import type { SubscriptionServiceProof } from '../domain/payment-dispatch-proof.js';
import {
  isPaymentStatusProof,
  paymentDispatchProofCutoff,
  readPaymentDispatchProof,
  type PaymentStatusProof,
  type PaymentStatusDispatch,
  type PaymentReviewAtDispatch,
  type TroubleshootingDispatchProof,
} from '../domain/payment-dispatch-proof.js';
import type { IdGenerator, ScopeContext, SettingKey, TenantContext } from '@nexa/contracts';
import type {
  TicketMessageRecord,
  TicketRecord,
  TicketSupportAiHooks,
} from '../../../commerce/tickets/application/ports.js';
import type { AutoResumePolicy } from '../../../commerce/business-chats/application/ports.js';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import { ticketAiGate } from '../domain/ticket-ai-gate.js';
import type { DrizzleSupportAiConfigRepository } from '../infrastructure/drizzle-support-ai.repository.js';
import type { DrizzleSupportAiTicketRepository } from '../infrastructure/drizzle-support-ai-ticket.repository.js';

export const SUPPORT_AI_TICKETS_ENABLED_KEY = 'support.ai.tickets_enabled' satisfies SettingKey;

export interface SupportTicketAiTriggerDeps {
  readonly settings: {
    valueOf<T>(scope: ScopeContext, key: SettingKey, tx?: unknown): Promise<T>;
  };
  readonly configs: Pick<DrizzleSupportAiConfigRepository, 'get'>;
  readonly tickets: Pick<
    DrizzleSupportAiTicketRepository,
    | 'hold'
    | 'writeHold'
    | 'activity'
    | 'queued'
    | 'insert'
    | 'finish'
    | 'lastAiReplyAt'
    | 'notificationJob'
  >;
  /** The Business chats' own resume window (`support.ai.resume_after_minutes`). */
  readonly resume: Pick<AutoResumePolicy, 'resumeAfterMinutes'>;
  readonly ids: IdGenerator;
  readonly clock: { now(): Date };
  readonly queuedIncidentsStillCurrent?: (
    scope: TenantContext,
    stored: unknown,
    customerId: string,
    tx: unknown,
  ) => Promise<boolean>;
  readonly queuedKnowledgeStillCurrent?: (
    scope: TenantContext,
    versions: unknown,
    tx: unknown,
  ) => Promise<boolean>;
  readonly subscriptionStillCurrent?: (
    scope: TenantContext,
    customerId: string,
    proof: SubscriptionServiceProof,
    tx: TransactionScope,
  ) => Promise<boolean>;
  readonly troubleshootingStillCurrent?: (
    scope: ScopeContext,
    ticketId: string,
    replyId: string,
    proof: TroubleshootingDispatchProof,
    tx: TransactionScope,
  ) => Promise<boolean>;
  readonly paymentStatusStillCurrent?: (
    scope: TenantContext,
    customerId: string,
    body: string | null,
    proof: PaymentStatusProof,
    storedChoice: unknown,
    tx: TransactionScope,
  ) => Promise<PaymentStatusDispatch>;
  readonly recordPaymentReviewAtDispatch?: (
    scope: TenantContext,
    ticketId: string,
    jobId: string,
    evidence: PaymentReviewAtDispatch,
    tx: TransactionScope,
  ) => Promise<void>;
  readonly followupStillCurrent?: (
    scope: TenantContext,
    recipientId: string,
    tx: TransactionScope,
  ) => Promise<boolean>;
  readonly intakeStillOpen?: (
    scope: TenantContext,
    ticketMessageId: string,
    tx: TransactionScope,
  ) => Promise<boolean>;
  readonly paymentHandoffFacts?: (
    scope: TenantContext,
    ticket: TicketRecord,
    triggerMessageId: string,
    tx: TransactionScope,
  ) => Promise<string | null>;
}

/**
 * Phase 4 PR-4 — the ticket service's one call into the support AI, made in the customer's own
 * transaction after their message is written.
 *
 *   - **Off means nothing.** With `support.ai.tickets_enabled` off (the default), or the support
 *     AI not in the automatic mode, no reply is scheduled. A linked continuation still
 *     preserves its existing human control for later owner mode changes.
 *   - Only a ticket the customer opened themselves (`BOT`) is answered: a ticket the support
 *     agent escalated from a Business chat was handed to a person on purpose.
 *   - The gate (`ticketAiGate`, the Business chats' resume rule) decides whether the AI may
 *     answer: a person's reply or a handoff holds the ticket; a SOFT hold ends by itself, a
 *     HARD one never does.
 *   - The job is coalesced like a Business one: a newer customer message replaces the pending
 *     job (it is finished as `dropped_coalesced`), and the new job is due a settle delay later.
 */
export class SupportTicketAiTrigger implements TicketSupportAiHooks {
  constructor(private readonly deps: SupportTicketAiTriggerDeps) {}

  async pendingHumanWork(scope: TenantContext, ticketId: string, tx: unknown): Promise<boolean> {
    const hold = await this.deps.tickets.hold(scope, ticketId, tx);
    return hold?.state === 'HANDOFF_REQUIRED';
  }

  async shouldNotifyAiReply(
    scope: TenantContext,
    { ticket, message }: { readonly ticket: TicketRecord; readonly message: TicketMessageRecord },
    tx: unknown,
  ): Promise<boolean> {
    if (ticket.origin !== 'BOT' || ticket.status === 'CLOSED' || ticket.assignedAdminId !== null)
      return false;
    const followupId = message.idempotencyKey?.match(
      /^support-ai:ticket-incident-followup:([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/iu,
    )?.[1];
    if (followupId !== undefined)
      return (
        (await this.deps.followupStillCurrent?.(scope, followupId, tx as TransactionScope)) === true
      );
    const key = message.idempotencyKey?.match(
      /^support-ai:ticket-(reply|followup|payment-handoff|incident-intake):([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/iu,
    );
    const jobId = key?.[2];
    if (jobId === undefined) return false;
    const job = await this.deps.tickets.notificationJob(scope, ticket.id, jobId, message.id, tx);
    if (job === null) return false;
    const dispatch = readPaymentDispatchProof(job.paymentDispatchProof, job.paymentDispatchSqlNull);
    if (dispatch.kind === 'INVALID') return false;
    if (dispatch.kind === 'LEGACY' && job.paymentChoice != null) return false;
    const ticketsEnabled = await this.deps.settings.valueOf<boolean>(
      scope,
      SUPPORT_AI_TICKETS_ENABLED_KEY,
      tx,
    );
    const { config } = await this.deps.configs.get(scope, tx);
    if (!ticketsEnabled || config.mode !== 'AUTO_REPLY_SAFE') return false;
    // The ticket service holds the ticket row until the transport stamp commits.
    // A later customer question must not receive the previous answer from the queue.
    if ((await this.deps.tickets.activity(scope, ticket.id, tx)).newest?.id !== message.id)
      return false;
    const hold = await this.deps.tickets.hold(scope, ticket.id, tx);
    if (key?.[1] === 'incident-intake') {
      // The notice belongs to one handoff. A person who took the ticket, a new question or an
      // incident that is no longer open and unconfirmed means it is not sent.
      return (
        hold?.state === 'HANDOFF_REQUIRED' &&
        hold.epoch === job.epoch + 1 &&
        (await this.deps.intakeStillOpen?.(scope, message.id, tx as TransactionScope)) === true
      );
    }
    if (key?.[1] === 'payment-handoff') {
      if (dispatch.kind !== 'LEGACY') return false;
      if (
        job.outcome !== 'guard_handoff_topic' ||
        job.toolAction !== 'PAYMENT_STATUS' ||
        job.provider !== null ||
        hold?.state !== 'HANDOFF_REQUIRED' ||
        hold.handoffKind !== 'HARD' ||
        hold.handoffReason !== 'HANDOFF_TOPIC' ||
        hold.epoch !== job.epoch + 1
      )
        return false;
      if (
        !(await this.deps.settings.valueOf<boolean>(
          scope,
          'support.ai.ticket_payment_handoff_facts_enabled',
          tx,
        ))
      )
        return false;
      if (!(await this.deps.settings.valueOf<boolean>(scope, 'support.ai.actions_enabled', tx)))
        return false;
      const actual = await this.deps.paymentHandoffFacts?.(
        scope,
        ticket,
        job.triggerMessageId,
        tx as TransactionScope,
      );
      return actual != null && actual === message.body;
    }
    if (
      (job.outcome !== 'sent' && job.outcome !== 'sent_clarifying') ||
      (hold?.epoch ?? 0) !== job.epoch ||
      hold?.state === 'HANDOFF_REQUIRED'
    )
      return false;
    if (
      (job.incidentSnapshot != null || job.provider !== null) &&
      !(await this.deps.queuedIncidentsStillCurrent?.(
        scope,
        job.incidentSnapshot,
        ticket.customerId,
        tx,
      ))
    ) {
      const activity = await this.deps.tickets.activity(scope, ticket.id, tx);
      if (activity.newest?.id === message.id) {
        const now = this.deps.clock.now();
        await this.deps.tickets.writeHold(
          scope,
          {
            ticketId: ticket.id,
            state: 'HANDOFF_REQUIRED',
            epoch: job.epoch + 1,
            handoffKind: 'SOFT',
            handoffReason: 'INSUFFICIENT_GROUNDING',
            heldAt: now,
          },
          now,
          tx,
        );
      }
      return false;
    }
    if (dispatch.kind === 'PRESENT' && dispatch.proof.kind === 'TROUBLESHOOTING') {
      return (
        key?.[1] === 'reply' &&
        dispatch.proof.customerId === ticket.customerId &&
        dispatch.proof.epoch === job.epoch &&
        dispatch.proof.sourceMessageId === job.triggerMessageId &&
        job.updatedAt > paymentDispatchProofCutoff(this.deps.clock.now()) &&
        (await this.deps.troubleshootingStillCurrent?.(
          scope,
          ticket.id,
          message.id,
          dispatch.proof,
          tx as TransactionScope,
        )) === true &&
        job.updatedAt > paymentDispatchProofCutoff(this.deps.clock.now())
      );
    }
    if (job.toolAction === 'SEND_SUBSCRIPTION_LINK') {
      return (
        key?.[1] === 'reply' &&
        dispatch.kind === 'PRESENT' &&
        (dispatch.proof.kind === 'SUBSCRIPTION_SERVICE' ||
          dispatch.proof.kind === 'SUBSCRIPTION_OPTIONS') &&
        job.updatedAt > paymentDispatchProofCutoff(this.deps.clock.now()) &&
        (job.knowledgeVersions == null ||
          (await this.deps.queuedKnowledgeStillCurrent?.(scope, job.knowledgeVersions, tx)) ===
            true) &&
        (await this.deps.subscriptionStillCurrent?.(
          scope,
          ticket.customerId,
          dispatch.proof,
          tx as TransactionScope,
        )) === true &&
        job.updatedAt > paymentDispatchProofCutoff(this.deps.clock.now())
      );
    }
    if (dispatch.kind === 'PRESENT') {
      if (
        key?.[1] !== 'reply' ||
        job.updatedAt <= paymentDispatchProofCutoff(this.deps.clock.now()) ||
        job.toolAction !== 'PAYMENT_STATUS' ||
        !isPaymentStatusProof(dispatch.proof)
      )
        return false;
      const decision = await this.deps.paymentStatusStillCurrent?.(
        scope,
        ticket.customerId,
        message.body,
        dispatch.proof,
        job.paymentChoice,
        tx as TransactionScope,
      );
      if (job.updatedAt <= paymentDispatchProofCutoff(this.deps.clock.now())) return false;
      if (decision?.kind === 'REVIEW') {
        const now = this.deps.clock.now();
        await this.deps.tickets.writeHold(
          scope,
          {
            ticketId: ticket.id,
            state: 'HANDOFF_REQUIRED',
            epoch: job.epoch + 1,
            handoffKind: 'HARD',
            handoffReason: 'HANDOFF_TOPIC',
            heldAt: now,
          },
          now,
          tx,
        );
        await this.deps.recordPaymentReviewAtDispatch?.(
          scope,
          ticket.id,
          jobId,
          decision.evidence,
          tx as TransactionScope,
        );
      }
      return decision?.kind === 'VERIFIED';
    }
    if (key?.[1] !== 'followup') {
      if (
        job.knowledgeVersions == null ||
        (await this.deps.queuedKnowledgeStillCurrent?.(scope, job.knowledgeVersions, tx)) === true
      )
        return true;
      const activity = await this.deps.tickets.activity(scope, ticket.id, tx);
      if (activity.newest?.id === message.id) {
        const now = this.deps.clock.now();
        await this.deps.tickets.writeHold(
          scope,
          {
            ticketId: ticket.id,
            state: 'HANDOFF_REQUIRED',
            epoch: job.epoch + 1,
            handoffKind: 'SOFT',
            handoffReason: 'INSUFFICIENT_GROUNDING',
            heldAt: now,
          },
          now,
          tx,
        );
      }
      return false;
    }
    if (job.outcome !== 'sent_clarifying' || job.topic !== 'GREETING' || job.provider !== null)
      return false;
    const invitationEnabled = await this.deps.settings.valueOf<boolean>(
      scope,
      'support.ai.followup_invite_enabled',
      tx,
    );
    return invitationEnabled;
  }

  async customerMessagePosted(
    scope: TenantContext,
    input: Parameters<TicketSupportAiHooks['customerMessagePosted']>[1],
    tx: unknown,
  ): Promise<void> {
    const { ticket, message, previousTicket } = input;
    if (previousTicket !== undefined) {
      const now = this.deps.clock.now();
      const [prior, activity, windowMinutes] = await Promise.all([
        this.deps.tickets.hold(scope, previousTicket.id, tx),
        this.deps.tickets.activity(scope, previousTicket.id, tx),
        this.deps.resume.resumeAfterMinutes(scope, tx),
      ]);
      const previousGate = ticketAiGate({
        hold: prior,
        lastAdminAt: activity.lastAdminAt,
        previousMessageAt: activity.previousMessageAt,
        windowMinutes,
        now,
      });
      if (previousTicket.assignedAdminId !== null || previousGate.kind === 'PAUSED') {
        await this.deps.tickets.writeHold(
          scope,
          {
            ticketId: ticket.id,
            state: 'HANDOFF_REQUIRED',
            epoch: 1,
            handoffKind:
              previousTicket.assignedAdminId !== null ||
              (previousGate.kind === 'PAUSED' && previousGate.why === 'HARD_HANDOFF')
                ? 'HARD'
                : 'SOFT',
            handoffReason: prior?.handoffReason ?? null,
            heldAt: now,
          },
          now,
          tx,
        );
        return;
      }
    }
    if (!(await this.deps.settings.valueOf<boolean>(scope, SUPPORT_AI_TICKETS_ENABLED_KEY, tx))) {
      return;
    }
    if (ticket.origin !== 'BOT' || ticket.status === 'CLOSED' || ticket.assignedAdminId !== null)
      return;
    const { config } = await this.deps.configs.get(scope, tx);
    if (config.mode !== 'AUTO_REPLY_SAFE') return;
    const now = this.deps.clock.now();
    const [hold, activity, windowMinutes] = await Promise.all([
      this.deps.tickets.hold(scope, ticket.id, tx),
      this.deps.tickets.activity(scope, ticket.id, tx),
      this.deps.resume.resumeAfterMinutes(scope, tx),
    ]);
    const gate = ticketAiGate({
      hold,
      lastAdminAt: activity.lastAdminAt,
      previousMessageAt: activity.previousMessageAt,
      windowMinutes,
      now,
    });
    if (gate.kind === 'PAUSED') return;
    if (gate.kind === 'RESUME') {
      await this.deps.tickets.writeHold(
        scope,
        {
          ticketId: ticket.id,
          state: 'AI_ACTIVE',
          epoch: gate.epoch,
          handoffKind: null,
          handoffReason: null,
          heldAt: now,
        },
        now,
        tx,
      );
    }
    const pending = await this.deps.tickets.queued(scope, ticket.id, tx);
    if (pending !== null) {
      await this.deps.tickets.finish(scope, pending.id, { outcome: 'dropped_coalesced', now }, tx);
    }
    const lastAiAt = await this.deps.tickets.lastAiReplyAt(scope, ticket.id, tx);
    const settle = now.getTime() + config.settleDelaySeconds * 1000;
    const cooled = lastAiAt === null ? 0 : lastAiAt.getTime() + config.cooldownSeconds * 1000;
    await this.deps.tickets.insert(
      scope,
      {
        id: this.deps.ids.uuid(),
        ticketId: ticket.id,
        triggerMessageId: message.id,
        epoch: gate.epoch,
        // The later of the settle delay and the owner's cooldown after the AI's last answer in
        // this ticket — the Business chats' pacing and provider-cost protection.
        dueAt: new Date(Math.max(settle, cooled)),
        now,
      },
      tx,
    );
  }
}
