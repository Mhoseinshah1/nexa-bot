import {
  classifyTicketReply,
  BUSINESS_CHAT_DETAIL_MESSAGES,
  BUSINESS_CHAT_RESUME_ALL_LIMIT,
  BUSINESS_MESSAGE_SENDER_ORIGINS,
  businessInboxPriority,
  BUSINESS_HANDOFF_NOTICE_TEMPLATE_KEY,
  BUSINESS_TAKEOVER_ORIGINS,
  BUSINESS_UPDATE_FAILED_CODE,
  businessChatSendRequestSchema,
  errors,
  PLATFORM_ERROR_CODES,
  type ActorContext,
  type AuditWriter,
  type BusinessConversationState,
  businessHandoffKindOf,
  type BusinessHandoffKind,
  type BusinessHandoffReason,
  type BusinessMessageOrigin,
  type BusinessMessageSender,
  type BusinessOutboundButtons,
  type BusinessOutboundOrigin,
  type BusinessTakeoverReason,
  type Clock,
  type IdempotencyStore,
  type IdGenerator,
  type OperationalEventRecorder,
  type PermissionKey,
  type ScopeContext,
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
import type { ParsedBusinessDeletion, ParsedBusinessMessage } from '../domain/telegram-business.js';
import { autoResumeTrigger } from '../domain/auto-resume.js';
import { explicitlyReturnsToSameIssue } from '../../tickets/application/same-issue-return.js';
import type { BusinessConnectionService } from './business-connection.service.js';
import { BUSINESS_CONNECTION_SYSTEM_PERMISSION } from './business-connection.service.js';
import type {
  BusinessConnectionRecord,
  BusinessConversationListItem,
  BusinessConversationRecord,
  BusinessConversationRepository,
  BusinessCustomerLookup,
  BusinessEscalationRecord,
  BusinessEscalationRepository,
  BusinessMessageRecord,
  BusinessMessageRepository,
  BusinessOutboundRecord,
  BusinessOutboundRepository,
  AutoResumePolicy,
  HandbackLearningTrigger,
  HandoffDetail,
  HandoffEscalation,
  InboundAutoTrigger,
} from './ports.js';

export const BUSINESS_CHATS_VIEW_PERMISSION = 'business_chats.view' satisfies PermissionKey;
/** Rows one bulk-return request examines per state before it stops and says `more`. */
const BUSINESS_CHAT_RESUME_ALL_SCAN_MAX = 2_000;

export const BUSINESS_CHATS_REPLY_PERMISSION = 'business_chats.reply' satisfies PermissionKey;

export const BUSINESS_CHAT_ERROR_CODES = {
  NOT_FOUND: 'business_chats.not_found',
  CONNECTION_UNUSABLE: 'business_chats.connection_unusable',
  IDEMPOTENCY_MISMATCH: 'business_chats.idempotency_payload_mismatch',
  NOT_IN_STATE: 'business_chats.not_in_state',
  /** PR-10: a history cursor that names no message of this conversation. */
  HISTORY_CURSOR_INVALID: 'business_chats.history_cursor_invalid',
} as const;

export interface BusinessConversationServiceDeps {
  readonly conversations: BusinessConversationRepository;
  readonly messages: BusinessMessageRepository;
  readonly outbound: BusinessOutboundRepository;
  readonly customers: BusinessCustomerLookup;
  readonly connections: BusinessConnectionService;
  readonly guard: PermissionGuard;
  readonly uow: UnitOfWork<TransactionScope>;
  readonly audit: AuditWriter;
  readonly opsLog: OperationalEventRecorder;
  readonly sessions: SessionRepository;
  readonly idempotency: IdempotencyStore;
  readonly scopeActivity: ScopeActivityReader;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  /** TB7: an INBOUND message in an AI_ACTIVE conversation may owe an automatic job. */
  readonly autoTrigger: InboundAutoTrigger;
  readonly customerText?: (
    scope: ScopeContext,
    customerId: string,
    text: string,
    tx: TransactionScope,
  ) => Promise<void>;
  readonly onCustomerChange?: (
    scope: ScopeContext,
    conversationId: string,
    now: Date,
    tx: unknown,
  ) => Promise<void>;
  /** TB7: a handoff opens or links a ticket and signals an operator, in its transaction. */
  readonly escalation: HandoffEscalation;
  readonly escalations: Pick<BusinessEscalationRepository, 'forConversation'>;
  /** TB8: a handback may owe a learning job. Absent: nothing is learned from handbacks. */
  readonly learning?: HandbackLearningTrigger;
  /**
   * Phase 4 PR-1: a SOFT hold returns to the AI when the customer writes after the window.
   * Absent: every hold is sticky, as before.
   */
  readonly autoResume?: AutoResumePolicy;
}

/** Why an AUTO row was not enqueued: the conversation moved on, or cannot send. */
export type AutoSendRefusal = 'epoch' | 'state' | 'connection';

const NO_DETAIL: HandoffDetail = { summary: null, jobId: null };

/** What one recorded business message did to its conversation. */
export interface RecordedBusinessMessage {
  readonly conversationId: string;
  readonly origin: BusinessMessageOrigin;
  /** False when the message was already recorded (a redelivery). */
  readonly inserted: boolean;
  /** True when this message moved the conversation to HUMAN_ACTIVE. */
  readonly tookOver: boolean;
}

/** The states a human signal takes a conversation FROM — every state that is not human. */
const NOT_HUMAN: readonly BusinessConversationState[] = ['AI_ACTIVE', 'HANDOFF_REQUIRED', 'PAUSED'];

/**
 * TB2 — Telegram Business conversations and who holds them (ADR-0033 §4–§8).
 *
 * The control rule, stated once because every method here applies it:
 *
 *   A HUMAN SIGNAL — the owner typing (`HUMAN`), another business bot (`OTHER_BOT`), an
 *   operator taking over, or an operator/assist send — moves the conversation INTO
 *   `HUMAN_ACTIVE` and increments `control_epoch`, under the conversation's lock, in the
 *   transaction that records it. Every PENDING lane row created under an older epoch is
 *   superseded in the same transaction, and the send lane re-checks the epoch under the same
 *   lock before stamping any send. A further human signal while the conversation is ALREADY
 *   human does not move the epoch: nothing the AI queued can be sending then (an `AUTO` row
 *   also needs `AI_ACTIVE`), and moving it would supersede the operator's own queued replies.
 *
 *   Resuming the AI is the other epoch move: `HUMAN_ACTIVE`/`HANDOFF_REQUIRED`/`PAUSED` →
 *   `AI_ACTIVE`, so nothing queued while a human held the conversation sends afterwards.
 */
export class BusinessConversationService {
  constructor(private readonly deps: BusinessConversationServiceDeps) {}

  // -------------------------------------------------------------------------
  // From the webhook (SYSTEM_JOB)
  // -------------------------------------------------------------------------

  /**
   * Records one business message (new or edited) and applies what its origin means.
   * Idempotent on the update key. Null when the message cannot be attributed to a stored
   * connection (already reported by the connection service).
   */
  async recordMessage(
    scope: ScopeContext,
    actor: ActorContext,
    input: {
      readonly idempotencyKey: string;
      readonly botInstanceId: string;
      readonly message: ParsedBusinessMessage;
      readonly edited: boolean;
    },
  ): Promise<RecordedBusinessMessage | null> {
    const message = input.message;
    if (message.chatType !== 'private') {
      await this.reportUnhandled(scope, input.botInstanceId, 'NOT_PRIVATE');
      return null;
    }
    const connection = await this.deps.connections.ensureKnown(scope, actor, {
      idempotencyKey: `${input.idempotencyKey}:connection`,
      botInstanceId: input.botInstanceId,
      connectionId: message.connectionId,
    });
    if (connection === null) return null;

    await this.authorizeSystem(scope, actor, 'business_chat.message');
    // The update's own facts only. The ORIGIN is derived, and can legitimately change between
    // a delivery and its redelivery (the echo proof below resolves), so it is not hashed (TB2
    // review N5): a redelivery replays rather than failing as a payload mismatch.
    const requestHash = hashRequest({
      command: 'business_chat.message',
      connectionId: message.connectionId,
      chatId: message.chatId,
      messageId: message.messageId,
      edited: input.edited,
      editedAt: message.editedAt?.toISOString() ?? null,
    });
    const replay = await this.deps.idempotency.find<RecordedBusinessMessage>(
      scope,
      actor.surface,
      input.idempotencyKey,
      requestHash,
    );
    if (replay) return replay.result;

    return runAuthorizedMutation(
      this.mutationDeps(),
      scope,
      actor,
      BUSINESS_CONNECTION_SYSTEM_PERMISSION,
      { action: 'business_chat.message', entityType: 'BusinessConversation', entityId: null },
      async (tx) => {
        await this.assertScopeActive(scope, tx);
        const now = this.deps.clock.now();
        const conversation = await this.deps.conversations.upsertLocked(
          scope,
          {
            id: this.deps.ids.uuid(),
            botInstanceId: input.botInstanceId,
            ownerTelegramUserId: connection.ownerTelegramUserId,
            chatId: message.chatId,
            connectionRowId: connection.id,
            // A private business chat's id IS the customer's Telegram id.
            peerTelegramUserId: message.chatId,
            now,
          },
          tx,
        );

        // Classified UNDER the conversation lock, which the lane also takes before it records
        // a delivery: the send-record proof (ADR-0033 §3) reads a committed state, never one
        // the lane is about to write (TB2 review F2). An EDIT is never proved ours by the send
        // record: that proves the message id, not the edit, and NEXA never edits, so an edit
        // without `sender_business_bot` is the owner's act (TB2 review F3).
        const knownOwnMessage = input.edited
          ? false
          : await this.deps.outbound.isOwnMessage(
              scope,
              {
                botInstanceId: input.botInstanceId,
                ownerTelegramUserId: connection.ownerTelegramUserId,
                chatId: message.chatId,
                telegramMessageId: message.messageId,
              },
              tx,
            );
        const origin = await this.deps.connections.classify(
          scope,
          connection,
          message,
          knownOwnMessage,
          tx,
        );

        let inserted = false;
        // The content version this update produced; null when it produced none (a redelivery).
        let contentVersion: number | null;
        if (input.edited) {
          const version = await this.deps.messages.applyEdit(
            scope,
            {
              conversationId: conversation.id,
              telegramMessageId: message.messageId,
              text: message.text,
              photo: message.photo,
              editedAt: message.editedAt ?? message.sentAt,
            },
            tx,
          );
          // An edit of a message we never saw carries its edit provenance on insertion.
          if (version === null) {
            inserted = await this.insertMessage(
              scope,
              conversation.id,
              { ...message, editedAt: message.editedAt ?? message.sentAt },
              origin,
              now,
              tx,
            );
            contentVersion = inserted ? 1 : null;
          } else {
            contentVersion = version;
          }
        } else {
          inserted = await this.insertMessage(scope, conversation.id, message, origin, now, tx);
          contentVersion = inserted ? 1 : null;
        }

        let tookOver = false;
        if (inserted || input.edited) {
          tookOver = await this.applyOrigin(
            scope,
            actor,
            conversation,
            origin,
            message,
            { contentVersion, edited: input.edited && !inserted },
            now,
            tx,
          );
        }

        if (inserted && !input.edited && (origin === 'INBOUND' || origin === 'HUMAN')) {
          const explicitlyConfirmed =
            origin === 'INBOUND' &&
            message.kind === 'TEXT' &&
            classifyTicketReply({ text: message.text, hasAttachment: false }).intent ===
              'CONFIRMED_RESOLUTION';
          const explicitlySameIssue =
            origin === 'INBOUND' &&
            message.kind === 'TEXT' &&
            explicitlyReturnsToSameIssue(message.text);
          await this.deps.messages.stampAnalyticsControlEpoch(
            scope,
            conversation.id,
            message.messageId,
            { explicitlyConfirmed, explicitlySameIssue },
            tx,
          );
        }
        if (inserted && !input.edited && origin === 'INBOUND' && message.kind === 'PHOTO') {
          await this.deps.messages.markPhotoIngress(scope, conversation.id, message.messageId, tx);
        }

        const result: RecordedBusinessMessage = {
          conversationId: conversation.id,
          origin,
          inserted,
          tookOver,
        };
        await rememberOnce(
          this.deps.idempotency,
          scope,
          actor.surface,
          input.idempotencyKey,
          requestHash,
          result,
          tx,
        );
        return result;
      },
    );
  }

  /** Telegram deleted messages: text purged, nothing about control changes (ADR-0033 §7). */
  async recordDeletion(
    scope: ScopeContext,
    actor: ActorContext,
    input: {
      readonly idempotencyKey: string;
      readonly botInstanceId: string;
      readonly deletion: ParsedBusinessDeletion;
    },
  ): Promise<number> {
    const connection = await this.deps.connections.find(
      scope,
      input.botInstanceId,
      input.deletion.connectionId,
    );
    if (connection === null) return 0;
    await this.authorizeSystem(scope, actor, 'business_chat.deletion');
    return runAuthorizedMutation(
      this.mutationDeps(),
      scope,
      actor,
      BUSINESS_CONNECTION_SYSTEM_PERMISSION,
      { action: 'business_chat.deletion', entityType: 'BusinessConversation', entityId: null },
      async (tx) => {
        await this.assertScopeActive(scope, tx);
        const now = this.deps.clock.now();
        // A conversation NEXA never recorded has nothing to purge; none is created for it.
        const listed = await this.findConversation(scope, connection, input.deletion.chatId, tx);
        if (listed === null) return 0;
        const locked = await this.deps.conversations.lockById(scope, listed.id, tx);
        // Serialize with the final send stamp while retaining deletion for a rotated connection.
        if (locked === null) return 0;
        return this.deps.messages.markDeleted(
          scope,
          { conversationId: locked.id, telegramMessageIds: input.deletion.messageIds, now },
          tx,
        );
      },
    );
  }

  // -------------------------------------------------------------------------
  // From the Web Admin (an operator)
  // -------------------------------------------------------------------------

  async list(
    scope: ScopeContext,
    actor: ActorContext,
    input: {
      readonly state?: BusinessConversationState;
      readonly before?: { readonly priority: 0 | 1; readonly at: Date; readonly id: string };
      readonly limit: number;
    },
  ): Promise<readonly BusinessConversationListItem[]> {
    await this.deps.guard.check(scope, actor, BUSINESS_CHATS_VIEW_PERMISSION);
    return this.deps.conversations.list(scope, input);
  }

  /** The tenant's business connections and their projected status (`business_chats.view`). */
  async connections(scope: ScopeContext, actor: ActorContext) {
    await this.deps.guard.check(scope, actor, BUSINESS_CHATS_VIEW_PERMISSION);
    return this.deps.connections.list(scope);
  }

  async detail(
    scope: ScopeContext,
    actor: ActorContext,
    conversationId: string,
  ): Promise<{
    readonly item: BusinessConversationListItem;
    readonly messages: readonly BusinessMessageRecord[];
    readonly outbound: readonly BusinessOutboundRecord[];
    readonly escalations: readonly BusinessEscalationRecord[];
  }> {
    await this.deps.guard.check(scope, actor, BUSINESS_CHATS_VIEW_PERMISSION);
    const conversation = await this.deps.conversations.findById(scope, conversationId);
    if (conversation === null) throw this.notFound();
    const [item, messages, outbound, escalations] = await Promise.all([
      this.listItemFor(scope, conversation),
      this.deps.messages.recent(scope, conversationId, BUSINESS_CHAT_DETAIL_MESSAGES),
      this.deps.outbound.recent(scope, conversationId, BUSINESS_CHAT_DETAIL_MESSAGES),
      this.deps.escalations.forConversation(scope, conversationId, 20),
    ]);
    return { item, messages, outbound, escalations };
  }

  /**
   * Web redesign PR-10 — one page of the conversation's history, newest first, beyond the
   * detail's window: the messages older than `before` (a message of THIS conversation),
   * optionally only those whose text holds `text` or whose speaker is `sender`, searched
   * across the whole conversation. Read-only; `business_chats.view`, like the detail. A cursor
   * that names no message of this conversation is refused rather than read as the first page:
   * answering the newest page to a request for an older one would show the operator messages
   * they already saw as if they were older. Nothing here logs a message's text.
   */
  async history(
    scope: ScopeContext,
    actor: ActorContext,
    input: {
      readonly conversationId: string;
      readonly before?: string;
      readonly text?: string;
      readonly sender?: BusinessMessageSender;
      readonly limit: number;
    },
  ): Promise<readonly BusinessMessageRecord[]> {
    await this.deps.guard.check(scope, actor, BUSINESS_CHATS_VIEW_PERMISSION);
    const conversation = await this.deps.conversations.findById(scope, input.conversationId);
    if (conversation === null) throw this.notFound();
    if (input.before !== undefined) {
      const anchor = await this.deps.messages.findById(scope, conversation.id, input.before);
      if (anchor === null) {
        throw errors.validation(
          BUSINESS_CHAT_ERROR_CODES.HISTORY_CURSOR_INVALID,
          'The page cursor is not a message of this conversation; reload the thread.',
        );
      }
    }
    return this.deps.messages.history(scope, {
      conversationId: conversation.id,
      beforeId: input.before ?? null,
      text: input.text ?? null,
      origins: input.sender === undefined ? null : BUSINESS_MESSAGE_SENDER_ORIGINS[input.sender],
      limit: input.limit,
    });
  }

  /** The operator takes the conversation: HUMAN_ACTIVE, epoch+1 (a no-op when already human). */
  async takeOver(
    scope: ScopeContext,
    actor: ActorContext,
    input: { readonly conversationId: string; readonly idempotencyKey: string },
  ): Promise<{ readonly state: BusinessConversationState; readonly controlEpoch: number }> {
    return this.control(
      scope,
      actor,
      input,
      'business_chat.takeover',
      async (conversation, now, tx) => {
        const moved = await this.humanSignal(scope, conversation, 'OPERATOR_TAKEOVER', now, tx);
        return moved ?? conversation;
      },
    );
  }

  /**
   * «سپردن دوباره به هوش مصنوعی» — the ONLY way back to AI_ACTIVE (ADR-0033 §5). Advances the
   * epoch, so nothing queued while a person held the conversation sends afterwards.
   */
  async resume(
    scope: ScopeContext,
    actor: ActorContext,
    input: { readonly conversationId: string; readonly idempotencyKey: string },
    /**
     * Phase 4 PR-5 (bulk return): decided on the conversation as LOCKED, inside the mutation.
     * False leaves it exactly as it is (nothing written, no audit); the result then shows the
     * state it kept.
     */
    eligible?: (conversation: BusinessConversationRecord) => boolean,
  ): Promise<{ readonly state: BusinessConversationState; readonly controlEpoch: number }> {
    return this.control(
      scope,
      actor,
      input,
      'business_chat.resume',
      async (conversation, now, tx) => {
        if (conversation.state === 'AI_ACTIVE') return conversation;
        if (eligible !== undefined && !eligible(conversation)) return conversation;
        const moved = await this.deps.conversations.transition(
          scope,
          conversation.id,
          {
            from: ['HUMAN_ACTIVE', 'HANDOFF_REQUIRED', 'PAUSED'],
            to: 'AI_ACTIVE',
            bumpEpoch: true,
            takeoverReason: null,
            now,
          },
          tx,
        );
        if (moved === null) throw this.notInState();
        await this.deps.outbound.supersedeStale(scope, moved.id, moved.controlEpoch, now, tx);
        if (conversation.state === 'HANDOFF_REQUIRED') {
          await this.deps.escalation.resolved(scope, moved.id, tx);
        }
        await this.deps.learning?.onHandBack(scope, { conversation: moved, now }, tx);
        return moved;
      },
    );
  }

  /**
   * Phase 4 PR-5 — «بازگرداندن همه به هوش مصنوعی». Every conversation a person holds goes
   * through the SAME `resume` above: same permission (`business_chats.reply`), same audit
   * entry per conversation, same idempotency (the per-conversation key is `<key>:<id>`, so a
   * replay of the bulk request replays each one). Nothing here bypasses it.
   *
   * Hard holds are never returned silently. A hold is SOFT only when its kind says so; HARD,
   * a missing kind (every hold from before kinds existed) and a PAUSED conversation are hard.
   * Without `includeHard` they are COUNTED and left alone; with it, the operator has chosen to
   * return them too (the page's dialog says so before it asks).
   *
   * At most `BUSINESS_CHAT_RESUME_ALL_LIMIT` per request, so one click cannot hold a worker
   * for minutes; `more` says another request is needed. A conversation that changed meanwhile
   * (a person answered, it was returned already) is a `failed`, not an abort.
   */
  async resumeAll(
    scope: ScopeContext,
    actor: ActorContext,
    input: { readonly idempotencyKey: string; readonly includeHard: boolean },
  ): Promise<{
    readonly resumed: number;
    readonly skippedHard: number;
    readonly failed: number;
    readonly more: boolean;
  }> {
    try {
      await this.deps.guard.check(scope, actor, BUSINESS_CHATS_REPLY_PERMISSION);
    } catch (error) {
      await recordMutationDenial(
        this.mutationDeps(),
        scope,
        actor,
        BUSINESS_CHATS_REPLY_PERMISSION,
        { action: 'business_chat.resume', entityType: 'BusinessConversation', entityId: null },
        error,
      );
      throw error;
    }
    let resumed = 0;
    let skippedHard = 0;
    let failed = 0;
    let more = false;
    for (const state of ['HANDOFF_REQUIRED', 'HUMAN_ACTIVE', 'PAUSED'] as const) {
      // Walk the state's list by its keyset, past the holds this request leaves alone, until
      // the batch is full or the list ends: eligible holds behind many hard ones are reached,
      // and `more` is true only when an eligible hold really remains.
      let before: { priority: 0 | 1; at: Date; id: string } | undefined;
      let scanned = 0;
      scan: for (;;) {
        const page = await this.deps.conversations.list(scope, {
          state,
          ...(before === undefined ? {} : { before }),
          limit: BUSINESS_CHAT_RESUME_ALL_LIMIT,
        });
        for (const item of page) {
          const { conversation } = item;
          if (conversation.handoffKind !== 'SOFT' && !input.includeHard) {
            skippedHard += 1;
            continue;
          }
          if (resumed + failed >= BUSINESS_CHAT_RESUME_ALL_LIMIT) {
            more = true;
            break scan;
          }
          try {
            // The hold may have changed since the list was read (a takeover upgrades a soft
            // hold to hard): eligibility is decided again on the locked row.
            const expectedEpoch = conversation.controlEpoch;
            const result = await this.resume(
              scope,
              actor,
              {
                conversationId: conversation.id,
                idempotencyKey: `${input.idempotencyKey}:${conversation.id}`,
              },
              (locked) =>
                locked.controlEpoch === expectedEpoch &&
                (input.includeHard || locked.handoffKind === 'SOFT'),
            );
            if (result.state === 'AI_ACTIVE') resumed += 1;
            else skippedHard += 1;
          } catch {
            failed += 1;
          }
        }
        scanned += page.length;
        const last = page[page.length - 1];
        if (page.length < BUSINESS_CHAT_RESUME_ALL_LIMIT || last === undefined) break;
        if (scanned >= BUSINESS_CHAT_RESUME_ALL_SCAN_MAX) {
          more = true;
          break;
        }
        before = {
          priority: businessInboxPriority(last.conversation.state),
          at: last.activityAt,
          id: last.conversation.id,
        };
      }
    }
    return { resumed, skippedHard, failed, more };
  }

  /**
   * An operator writes as the business account. The insert is itself a human signal
   * (TB0 review F7): the operator's message echoes back attributed to our own bot, so
   * without this the AI could answer over them.
   */
  async send(
    scope: ScopeContext,
    actor: ActorContext,
    input: {
      readonly conversationId: string;
      readonly idempotencyKey: string;
      readonly text: string;
    },
  ): Promise<BusinessOutboundRecord> {
    const command = businessChatSendRequestSchema.parse({
      idempotencyKey: input.idempotencyKey,
      text: input.text,
    });
    return this.enqueueHumanSend(scope, actor, {
      conversationId: input.conversationId,
      idempotencyKey: command.idempotencyKey,
      text: command.text,
      origin: 'OPERATOR',
    });
  }

  /**
   * The handoff, inside the caller's transaction: AI_ACTIVE → HANDOFF_REQUIRED with a typed
   * reason, epoch+1. A conversation a human already holds is left with the human. TB7: in the
   * same transaction the handoff is recorded, a ticket is opened or linked, and an operator is
   * signalled (`BusinessEscalationService`) — for the lane's handoffs and the AI's alike.
   */
  async handOff(
    scope: ScopeContext,
    conversationId: string,
    reason: BusinessHandoffReason,
    now: Date,
    tx: unknown,
    detail: HandoffDetail = NO_DETAIL,
  ): Promise<boolean> {
    const moved = await this.deps.conversations.transition(
      scope,
      conversationId,
      {
        from: ['AI_ACTIVE', 'PAUSED'],
        to: 'HANDOFF_REQUIRED',
        bumpEpoch: true,
        handoffReason: reason,
        // Phase 4 PR-1: hard (sticky) or soft (returns to the AI by itself).
        handoffKind: detail.kind ?? businessHandoffKindOf(reason, detail.topic ?? null),
        now,
      },
      tx,
    );
    if (moved === null) return false;
    await this.deps.outbound.supersedeStale(scope, conversationId, moved.controlEpoch, now, tx);
    await this.deps.escalation.escalate(scope, { conversation: moved, reason, detail, now }, tx);
    await this.enqueueHandoffNotice(scope, moved, now, tx, detail.notice);
    return true;
  }

  /**
   * Roadmap A4 — a handoff is never silent: ONE template message to the customer
   * («پیامت برای بررسی دقیق‌تر به پشتیبان منتقل شد…»), enqueued in the handoff's own
   * transaction at the epoch the handoff produced. Never AI text: the row names a template key
   * and no body, and the lane renders it when it sends.
   *
   * - **At most one per handoff epoch**: its idempotency key is the conversation and that
   *   epoch, so a replayed or second handoff at one epoch writes nothing more.
   * - **Not if a person answered first**: the lane sends it only while the conversation is still
   *   `HANDOFF_REQUIRED` at that epoch (`businessOutboundSendable`); a takeover, a person's
   *   message or a return to the AI moves the epoch and supersedes it.
   * - **Never resent**: like every lane row, an UNKNOWN outcome is `UNCONFIRMED` for good, and
   *   neither that nor a refusal hands anything off again (the conversation is already with a
   *   person).
   * - A connection that cannot send gets no row at all — read in this transaction (review of
   *   PR #246, m4), the same snapshot as the handoff.
   * - The idempotency lookup is a backstop: `handOff` moves only from AI_ACTIVE or PAUSED, so
   *   one epoch cannot hand off twice (m4 d: the lookup is equivalent today, kept on purpose).
   */
  private async enqueueHandoffNotice(
    scope: ScopeContext,
    conversation: BusinessConversationRecord,
    now: Date,
    tx: unknown,
    /** Phase 4 PR-3: check-before-handoff's facts message, in place of the template. */
    notice?: HandoffDetail['notice'],
  ): Promise<void> {
    const connection = await this.deps.connections.findById(
      scope,
      conversation.connectionRowId,
      tx,
    );
    if (connection === null || connection.status !== 'ACTIVE') return;
    const key = `handoff-notice:${conversation.id}:${conversation.controlEpoch}`;
    if ((await this.deps.outbound.findByIdempotencyKey(scope, key, tx)) !== null) return;
    await this.deps.outbound.insert(
      scope,
      {
        id: this.deps.ids.uuid(),
        conversationId: conversation.id,
        origin: 'HANDOFF_NOTICE',
        body: notice?.body ?? null,
        templateKey: notice === undefined ? BUSINESS_HANDOFF_NOTICE_TEMPLATE_KEY : null,
        buttons: notice?.buttons ?? null,
        createdByAdminId: null,
        controlEpoch: conversation.controlEpoch,
        idempotencyKey: key,
        requestHash: hashRequest({
          command: 'business_chat.handoff_notice',
          conversationId: conversation.id,
          epoch: conversation.controlEpoch,
        }),
        now,
      },
      tx,
    );
  }

  /**
   * Whether an automatic reply to this conversation could be sent at all right now: its
   * connection is `ACTIVE` — enabled, with the `can_reply` right (the projected status). Read
   * by the producer BEFORE a provider is paid and given the transcript; a courtesy, unlocked —
   * `enqueueAutoSend` decides again under the conversation's lock.
   */
  async autoSendPossible(
    scope: ScopeContext,
    conversationId: string,
    tx?: unknown,
  ): Promise<boolean> {
    const conversation = await this.deps.conversations.findById(scope, conversationId, tx);
    if (conversation === null) return false;
    const connection = await this.deps.connections.findById(
      scope,
      conversation.connectionRowId,
      tx,
    );
    return connection !== null && connection.status === 'ACTIVE';
  }

  /**
   * TB7 — the AI's reply onto the lane, in the caller's transaction, under the conversation's
   * lock and the epoch the job CAPTURED when it was enqueued. Refused (nothing written) when the
   * epoch moved, the conversation is no longer AI_ACTIVE, or the connection cannot send. This is
   * the producer's check; TB2's final check at the send stamp remains the authority.
   */
  async enqueueAutoSend(
    scope: ScopeContext,
    input: {
      readonly conversationId: string;
      readonly controlEpoch: number;
      readonly text: string;
      readonly idempotencyKey: string;
      readonly now: Date;
      /** Phase 4 PR-3: the reply's inline keyboard (deep links, the AI's own buttons). */
      readonly buttons?: BusinessOutboundButtons | null;
      /**
       * Phase 4 PR-3: the row id, when the caller built callback data naming it (a button
       * bound to its own row). Absent: a fresh id.
       */
      readonly id?: string;
    },
    tx: unknown,
  ): Promise<{ readonly row: BusinessOutboundRecord } | { readonly refused: AutoSendRefusal }> {
    const conversation = await this.deps.conversations.lockById(scope, input.conversationId, tx);
    if (conversation === null) return { refused: 'state' };
    if (conversation.controlEpoch !== input.controlEpoch) return { refused: 'epoch' };
    if (conversation.state !== 'AI_ACTIVE') return { refused: 'state' };
    const connection = await this.deps.connections.findById(
      scope,
      conversation.connectionRowId,
      tx,
    );
    if (connection === null || connection.status !== 'ACTIVE') return { refused: 'connection' };
    const existing = await this.deps.outbound.findByIdempotencyKey(scope, input.idempotencyKey, tx);
    if (existing !== null) return { row: existing };
    const row = await this.deps.outbound.insert(
      scope,
      {
        id: input.id ?? this.deps.ids.uuid(),
        conversationId: conversation.id,
        origin: 'AUTO',
        body: input.text,
        buttons: input.buttons ?? null,
        createdByAdminId: null,
        controlEpoch: input.controlEpoch,
        idempotencyKey: input.idempotencyKey,
        requestHash: hashRequest({
          command: 'business_chat.auto_send',
          conversationId: conversation.id,
          text: input.text,
        }),
        now: input.now,
      },
      tx,
    );
    return { row };
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  /**
   * Shared by the operator's send and (TB5) an assist send.
   *
   * `within` runs inside the send's OWN transaction, after the row and its audit are written,
   * and only on a fresh insert — never on a replay of the key. A throw from it rolls the whole
   * send back, row and human signal included. TB5 uses it to move its draft READY→SENT in the
   * same commit as the outbound row, so a draft is sent at most once (PR #200 review, finding 2).
   */
  async enqueueHumanSend(
    scope: ScopeContext,
    actor: ActorContext,
    input: {
      readonly conversationId: string;
      readonly idempotencyKey: string;
      readonly text: string;
      readonly origin: Extract<BusinessOutboundOrigin, 'OPERATOR' | 'ASSIST'>;
    },
    within?: (row: BusinessOutboundRecord, tx: TransactionScope) => Promise<void>,
    beforeTakeover?: (
      conversation: BusinessConversationRecord,
      tx: TransactionScope,
    ) => Promise<void>,
  ): Promise<BusinessOutboundRecord> {
    if (actor.id === null) {
      throw errors.permissionDenied(
        PLATFORM_ERROR_CODES.PERMISSION_DENIED,
        'Only an administrator writes as the business account.',
      );
    }
    const adminId = actor.id;
    const key = `${actor.surface}:${adminId}:${input.idempotencyKey}`;
    const requestHash = hashRequest({
      command: 'business_chat.send',
      conversationId: input.conversationId,
      origin: input.origin,
      text: input.text,
    });
    const denial = {
      action: 'business_chat.send',
      entityType: 'BusinessConversation',
      entityId: input.conversationId,
    };
    try {
      await this.deps.guard.check(scope, actor, BUSINESS_CHATS_REPLY_PERMISSION);
    } catch (error) {
      await recordMutationDenial(
        this.mutationDeps(),
        scope,
        actor,
        BUSINESS_CHATS_REPLY_PERMISSION,
        denial,
        error,
      );
      throw error;
    }
    const existing = await this.deps.outbound.findByIdempotencyKey(scope, key);
    if (existing !== null) return this.replayOf(existing, requestHash);

    return runAuthorizedMutation(
      this.mutationDeps(),
      scope,
      actor,
      BUSINESS_CHATS_REPLY_PERMISSION,
      denial,
      async (tx) => {
        await this.assertScopeActive(scope, tx);
        const now = this.deps.clock.now();
        const raced = await this.deps.outbound.findByIdempotencyKey(scope, key, tx);
        if (raced !== null) return this.replayOf(raced, requestHash);
        const conversation = await this.deps.conversations.lockById(
          scope,
          input.conversationId,
          tx,
        );
        if (conversation === null) throw this.notFound();
        // Refused up front rather than queued to fail: the operator is looking at the screen.
        const connection = await this.deps.connections.findById(
          scope,
          conversation.connectionRowId,
          tx,
        );
        if (connection === null || connection.status !== 'ACTIVE') {
          throw errors.conflict(
            BUSINESS_CHAT_ERROR_CODES.CONNECTION_UNUSABLE,
            'The Telegram Business connection for this conversation cannot send right now.',
          );
        }
        await beforeTakeover?.(conversation, tx);
        const reason: BusinessTakeoverReason = 'OPERATOR_SEND';
        const held = (await this.humanSignal(scope, conversation, reason, now, tx)) ?? conversation;
        const row = await this.deps.outbound.insert(
          scope,
          {
            id: this.deps.ids.uuid(),
            conversationId: held.id,
            origin: input.origin,
            body: input.text,
            createdByAdminId: adminId,
            controlEpoch: held.controlEpoch,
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
            action: 'business_chat.send',
            entityType: 'BusinessConversation',
            entityId: held.id,
            // What was sent is the customer's conversation, not audit material.
            before: { state: conversation.state, controlEpoch: conversation.controlEpoch },
            after: {
              state: held.state,
              controlEpoch: held.controlEpoch,
              outboundId: row.id,
              origin: input.origin,
              characters: input.text.length,
            },
            result: 'SUCCESS',
          },
          tx,
        );
        if (within !== undefined) await within(row, tx);
        return row;
      },
    );
  }

  /**
   * A human signal: into HUMAN_ACTIVE with epoch+1 when the conversation was not human, and
   * every older PENDING lane row superseded. Null when it was already human (no move).
   */
  private async humanSignal(
    scope: ScopeContext,
    conversation: BusinessConversationRecord,
    reason: BusinessTakeoverReason,
    now: Date,
    tx: unknown,
  ): Promise<BusinessConversationRecord | null> {
    if (conversation.state === 'HUMAN_ACTIVE') {
      // Phase 4 PR-1: an operator's explicit takeover of a conversation a person's message
      // merely paused makes the hold sticky; nothing else about it moves.
      if (reason === 'OPERATOR_TAKEOVER' && conversation.handoffKind === 'SOFT') {
        await this.deps.conversations.transition(
          scope,
          conversation.id,
          {
            from: ['HUMAN_ACTIVE'],
            to: 'HUMAN_ACTIVE',
            bumpEpoch: false,
            handoffKind: 'HARD',
            now,
          },
          tx,
        );
      }
      return null;
    }
    const moved = await this.deps.conversations.transition(
      scope,
      conversation.id,
      {
        from: NOT_HUMAN,
        to: 'HUMAN_ACTIVE',
        bumpEpoch: true,
        takeoverReason: reason,
        ...holdKindOf(conversation, reason),
        now,
      },
      tx,
    );
    if (moved === null) return null;
    await this.deps.outbound.supersedeStale(scope, moved.id, moved.controlEpoch, now, tx);
    if (conversation.state === 'HANDOFF_REQUIRED') {
      await this.deps.escalation.resolved(scope, moved.id, tx);
    }
    return moved;
  }

  /** Applies a recorded message's origin. Returns whether it took the conversation over. */
  private async applyOrigin(
    scope: ScopeContext,
    actor: ActorContext,
    conversation: BusinessConversationRecord,
    origin: BusinessMessageOrigin,
    message: ParsedBusinessMessage,
    content: { readonly contentVersion: number | null; readonly edited: boolean },
    now: Date,
    tx: TransactionScope,
  ): Promise<boolean> {
    const at = message.editedAt ?? message.sentAt;
    if (origin === 'INBOUND') {
      const customer = await this.deps.customers.byTelegramUserId(
        scope,
        conversation.peerTelegramUserId,
        tx,
      );
      const changed = customer !== null && customer.id !== conversation.customerId;
      if (changed) await this.deps.onCustomerChange?.(scope, conversation.id, now, tx);
      await this.deps.conversations.touch(
        scope,
        conversation.id,
        {
          lastMessageAt: at,
          lastInboundAt: at,
          ...(changed ? { customerId: customer.id } : {}),
          now,
        },
        tx,
      );
      // Phase 4 PR-1: a SOFT hold whose window passed returns to the AI first, so this very
      // message is answered. Only for a NEW message: an edit never moves control.
      const current =
        content.contentVersion !== null && !content.edited
          ? await this.autoResume(scope, actor, conversation, now, tx)
          : conversation;
      // TB7: ONLY a customer's own message can start automatic work — never our echo, an
      // away message, or anything not positively attributable to the customer.
      if (content.contentVersion !== null) {
        if (customer && message.text)
          await this.deps.customerText?.(scope, customer.id, message.text, tx);
        await this.deps.autoTrigger.onInbound(
          scope,
          {
            conversation: current,
            telegramMessageId: message.messageId,
            contentVersion: content.contentVersion,
            edited: content.edited,
            now,
          },
          tx,
        );
      }
      return false;
    }
    if ((BUSINESS_TAKEOVER_ORIGINS as readonly string[]).includes(origin)) {
      const moved = await this.humanSignal(
        scope,
        conversation,
        origin === 'OTHER_BOT' ? 'OTHER_BOT' : 'HUMAN_MESSAGE',
        now,
        tx,
      );
      await this.deps.conversations.touch(
        scope,
        conversation.id,
        { lastMessageAt: at, lastHumanAt: at, now },
        tx,
      );
      if (moved !== null) {
        await this.deps.audit.record(
          scope,
          actor,
          {
            action: 'business_chat.human_takeover',
            entityType: 'BusinessConversation',
            entityId: conversation.id,
            before: { state: conversation.state, controlEpoch: conversation.controlEpoch },
            after: { state: moved.state, controlEpoch: moved.controlEpoch, origin },
            result: 'SUCCESS',
          },
          tx,
        );
      }
      return moved !== null;
    }
    // OWN_ECHO and OFFLINE: recorded, and nothing about control changes.
    await this.deps.conversations.touch(scope, conversation.id, { lastMessageAt: at, now }, tx);
    return false;
  }

  /**
   * Phase 4 PR-1 — the automatic return of a SOFT hold to the AI (`autoResumeTrigger`), under
   * the conversation's lock, in the inbound message's transaction: AI_ACTIVE with epoch+1 (so
   * nothing a person queued sends afterwards), the handoff's signal recovered, audited as the
   * system. Returns the conversation as it now is.
   */
  private async autoResume(
    scope: ScopeContext,
    actor: ActorContext,
    conversation: BusinessConversationRecord,
    now: Date,
    tx: unknown,
  ): Promise<BusinessConversationRecord> {
    const policy = this.deps.autoResume;
    if (policy === undefined || conversation.handoffKind !== 'SOFT') return conversation;
    if (conversation.state !== 'HANDOFF_REQUIRED' && conversation.state !== 'HUMAN_ACTIVE') {
      return conversation;
    }
    const windowMinutes = await policy.resumeAfterMinutes(scope, tx);
    if (windowMinutes <= 0) return conversation;
    const handedOff = conversation.state === 'HANDOFF_REQUIRED';
    const ticketClosed =
      handedOff && conversation.ticketId !== null
        ? await policy.ticketClosed(scope, conversation.ticketId, tx)
        : false;
    const holdActivityAt = await policy.holdActivityAt(
      scope,
      conversation.id,
      conversation.controlEpoch,
      tx,
    );
    const trigger = autoResumeTrigger({
      state: conversation.state,
      handoffKind: conversation.handoffKind,
      windowMinutes,
      previousMessageAt: conversation.lastMessageAt,
      lastHumanAt: conversation.lastHumanAt,
      holdActivityAt,
      ticketClosed,
      now,
    });
    if (trigger === null) return conversation;
    const moved = await this.deps.conversations.transition(
      scope,
      conversation.id,
      {
        from: ['HUMAN_ACTIVE', 'HANDOFF_REQUIRED'],
        to: 'AI_ACTIVE',
        bumpEpoch: true,
        takeoverReason: null,
        now,
      },
      tx,
    );
    if (moved === null) return conversation;
    await this.deps.outbound.supersedeStale(scope, moved.id, moved.controlEpoch, now, tx);
    if (handedOff) await this.deps.escalation.resolved(scope, moved.id, tx);
    await this.deps.audit.record(
      scope,
      actor,
      {
        action: 'business_chat.auto_resume',
        entityType: 'BusinessConversation',
        entityId: moved.id,
        before: {
          state: conversation.state,
          controlEpoch: conversation.controlEpoch,
          handoffKind: conversation.handoffKind,
        },
        after: { state: moved.state, controlEpoch: moved.controlEpoch, trigger, windowMinutes },
        result: 'SUCCESS',
      },
      tx,
    );
    return moved;
  }

  private async insertMessage(
    scope: ScopeContext,
    conversationId: string,
    message: ParsedBusinessMessage,
    origin: BusinessMessageOrigin,
    now: Date,
    tx: unknown,
  ): Promise<boolean> {
    return this.deps.messages.insertIfAbsent(
      scope,
      {
        id: this.deps.ids.uuid(),
        conversationId,
        telegramMessageId: message.messageId,
        origin,
        kind: message.kind,
        text: message.text,
        // TB6: a reference only for a PHOTO — the CHECK says so too.
        photo: message.kind === 'PHOTO' ? message.photo : null,
        sentAt: message.sentAt,
        editedAt: message.editedAt,
        now,
      },
      tx,
    );
  }

  private async control(
    scope: ScopeContext,
    actor: ActorContext,
    input: { readonly conversationId: string; readonly idempotencyKey: string },
    action: 'business_chat.takeover' | 'business_chat.resume',
    apply: (
      conversation: BusinessConversationRecord,
      now: Date,
      tx: TransactionScope,
    ) => Promise<BusinessConversationRecord>,
  ): Promise<{ readonly state: BusinessConversationState; readonly controlEpoch: number }> {
    const denial = { action, entityType: 'BusinessConversation', entityId: input.conversationId };
    try {
      await this.deps.guard.check(scope, actor, BUSINESS_CHATS_REPLY_PERMISSION);
    } catch (error) {
      await recordMutationDenial(
        this.mutationDeps(),
        scope,
        actor,
        BUSINESS_CHATS_REPLY_PERMISSION,
        denial,
        error,
      );
      throw error;
    }
    const requestHash = hashRequest({ command: action, conversationId: input.conversationId });
    type Result = { readonly state: BusinessConversationState; readonly controlEpoch: number };
    const replay = await this.deps.idempotency.find<Result>(
      scope,
      actor.surface,
      input.idempotencyKey,
      requestHash,
    );
    if (replay) return replay.result;
    return runAuthorizedMutation(
      this.mutationDeps(),
      scope,
      actor,
      BUSINESS_CHATS_REPLY_PERMISSION,
      denial,
      async (tx) => {
        await this.assertScopeActive(scope, tx);
        const now = this.deps.clock.now();
        const conversation = await this.deps.conversations.lockById(
          scope,
          input.conversationId,
          tx,
        );
        if (conversation === null) throw this.notFound();
        const after = await apply(conversation, now, tx);
        if (
          after.controlEpoch !== conversation.controlEpoch ||
          after.state !== conversation.state
        ) {
          await this.deps.audit.record(
            scope,
            actor,
            {
              action,
              entityType: 'BusinessConversation',
              entityId: conversation.id,
              before: { state: conversation.state, controlEpoch: conversation.controlEpoch },
              after: { state: after.state, controlEpoch: after.controlEpoch },
              result: 'SUCCESS',
            },
            tx,
          );
        }
        const result: Result = { state: after.state, controlEpoch: after.controlEpoch };
        await rememberOnce(
          this.deps.idempotency,
          scope,
          actor.surface,
          input.idempotencyKey,
          requestHash,
          result,
          tx,
        );
        return result;
      },
    );
  }

  private async findConversation(
    scope: ScopeContext,
    connection: BusinessConnectionRecord,
    chatId: string,
    tx: unknown,
  ): Promise<{ readonly id: string } | null> {
    // A deletion only applies to an existing conversation; the upsert would create one.
    const item = await this.deps.conversations.findByChat(
      scope,
      {
        botInstanceId: connection.botInstanceId,
        ownerTelegramUserId: connection.ownerTelegramUserId,
        chatId,
      },
      tx,
    );
    return item;
  }

  private async listItemFor(
    scope: ScopeContext,
    conversation: BusinessConversationRecord,
  ): Promise<BusinessConversationListItem> {
    const item = await this.deps.conversations.listItem(scope, conversation.id);
    if (item === null) throw this.notFound();
    return item;
  }

  private replayOf(existing: BusinessOutboundRecord, requestHash: string): BusinessOutboundRecord {
    if (existing.requestHash !== requestHash) {
      throw errors.conflict(
        BUSINESS_CHAT_ERROR_CODES.IDEMPOTENCY_MISMATCH,
        'This idempotency key was already used for a different message.',
      );
    }
    return existing;
  }

  private async reportUnhandled(
    scope: ScopeContext,
    botInstanceId: string,
    reason: string,
  ): Promise<void> {
    await this.deps.opsLog.record(scope, {
      code: BUSINESS_UPDATE_FAILED_CODE,
      severity: 'WARN',
      message: 'A Telegram Business message NEXA does not handle was received and ignored.',
      dedupeKey: `${BUSINESS_UPDATE_FAILED_CODE}:${reason.toLowerCase()}:${botInstanceId}`,
      context: { botInstanceId, reason },
    });
  }

  private async authorizeSystem(
    scope: ScopeContext,
    actor: ActorContext,
    action: string,
  ): Promise<void> {
    try {
      await this.deps.guard.check(scope, actor, BUSINESS_CONNECTION_SYSTEM_PERMISSION);
    } catch (error) {
      await recordMutationDenial(
        this.mutationDeps(),
        scope,
        actor,
        BUSINESS_CONNECTION_SYSTEM_PERMISSION,
        { action, entityType: 'BusinessConversation', entityId: null },
        error,
      );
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

  private notFound() {
    return errors.notFound(BUSINESS_CHAT_ERROR_CODES.NOT_FOUND, 'No such business conversation.');
  }

  private notInState() {
    return errors.conflict(
      BUSINESS_CHAT_ERROR_CODES.NOT_IN_STATE,
      'The conversation changed state; reload it and try again.',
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

/**
 * Phase 4 PR-1 — the kind of the hold a human signal starts. An operator's explicit takeover is
 * sticky. A person's message or send over a conversation the AI held pauses the AI only for
 * `support.ai.resume_after_minutes` (SOFT); over a PAUSED one (an operator's stop) it is sticky;
 * over a handoff it keeps the handoff's kind (no field: a hard handoff stays hard, and one
 * from before the kind existed stays sticky).
 */
function holdKindOf(
  conversation: BusinessConversationRecord,
  reason: BusinessTakeoverReason,
): { readonly handoffKind?: BusinessHandoffKind } {
  if (reason === 'OPERATOR_TAKEOVER') return { handoffKind: 'HARD' };
  if (conversation.state === 'AI_ACTIVE') return { handoffKind: 'SOFT' };
  if (conversation.state === 'PAUSED') return { handoffKind: 'HARD' };
  return {};
}
