import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import {
  BUSINESS_ESCALATION_SUMMARY_MAX,
  SERVICE_REFUND_REQUEST_ATTENTION_STATES,
  businessOutboundButtonsSchema,
} from '@nexa/contracts';
import type {
  BusinessBotRight,
  BusinessConversationState,
  BusinessEscalationTicketOutcome,
  BusinessHandoffKind,
  BusinessHandoffReason,
  BusinessMessageKind,
  BusinessMessageOrigin,
  BusinessOutboundButtons,
  BusinessOutboundFeedback,
  BusinessOutboundOrigin,
  BusinessOutboundState,
  BusinessTakeoverReason,
  ScopeContext,
} from '@nexa/contracts';
import type { Database, Executor } from '../../../../infrastructure/persistence/database.js';
import {
  businessConversationEscalations,
  businessConversations,
  businessMessages,
  businessOutboundMessages,
  customers,
  orders,
  payments,
  refunds,
  serviceRefundRequests,
  services,
  tickets,
  provisioningOperations,
  supportAiImageAttempts,
  telegramBusinessConnections,
  tenants,
} from '../../../../infrastructure/persistence/schema.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import type {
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
  ConversationTransition,
} from '../application/ports.js';
import type { BusinessPhotoReference } from '../domain/telegram-business.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';
import { underReviewCondition } from '../../support-context/infrastructure/drizzle-support-context.reader.js';
import { receiptReviewCondition } from '../../payments/infrastructure/payment-ops-queue-sql.js';

/**
 * TB2 persistence: conversations, the bounded transcript and the outbound lane, plus the one
 * customer lookup a business message is allowed (exact `(tenant, telegram_user_id)`).
 */

function executorOf(db: Database, tx?: unknown): Executor {
  return (tx as TransactionScope | undefined)?.tx ?? db;
}

type ConversationRow = typeof businessConversations.$inferSelect;
type MessageRow = typeof businessMessages.$inferSelect;
type OutboundRow = typeof businessOutboundMessages.$inferSelect;

function toConversation(row: ConversationRow): BusinessConversationRecord {
  return {
    id: row.id,
    tenantId: row.tenantId,
    botInstanceId: row.botInstanceId,
    ownerTelegramUserId: row.ownerTelegramUserId,
    chatId: row.chatId,
    connectionRowId: row.connectionRowId,
    peerTelegramUserId: row.peerTelegramUserId,
    customerId: row.customerId,
    state: row.state as BusinessConversationState,
    controlEpoch: row.controlEpoch,
    takeoverReason: row.takeoverReason as BusinessTakeoverReason | null,
    handoffReason: row.handoffReason as BusinessHandoffReason | null,
    handoffKind: row.handoffKind as BusinessHandoffKind | null,
    lastMessageAt: row.lastMessageAt,
    lastInboundAt: row.lastInboundAt,
    lastHumanAt: row.lastHumanAt,
    lastAiAt: row.lastAiAt,
    ticketId: row.ticketId,
    version: row.version,
  };
}

function toMessage(row: MessageRow): BusinessMessageRecord {
  return {
    id: row.id,
    conversationId: row.conversationId,
    telegramMessageId: row.telegramMessageId,
    origin: row.origin as BusinessMessageOrigin,
    kind: row.kind as BusinessMessageKind,
    text: row.text,
    contentVersion: row.contentVersion,
    sentAt: row.sentAt,
    editedAt: row.editedAt,
    deletedAt: row.deletedAt,
    photo: photoOf(row),
  };
}

function photoOf(
  row: Pick<MessageRow, 'photoFileId' | 'photoFileUniqueId' | 'photoFileSize'>,
): BusinessPhotoReference | null {
  if (row.photoFileId === null || row.photoFileUniqueId === null) return null;
  return {
    fileId: row.photoFileId,
    fileUniqueId: row.photoFileUniqueId,
    fileSize: row.photoFileSize,
  };
}

function toOutbound(row: OutboundRow): BusinessOutboundRecord {
  return {
    id: row.id,
    conversationId: row.conversationId,
    origin: row.origin as BusinessOutboundOrigin,
    body: row.body,
    templateKey: row.templateKey,
    createdByAdminId: row.createdByAdminId,
    controlEpoch: row.controlEpoch,
    idempotencyKey: row.idempotencyKey,
    requestHash: row.requestHash,
    state: row.state as BusinessOutboundState,
    attempts: row.attempts,
    nextAttemptAt: row.nextAttemptAt,
    sendStartedAt: row.sendStartedAt,
    resolvedAt: row.resolvedAt,
    telegramMessageId: row.telegramMessageId,
    failureCode: row.failureCode,
    buttons: buttonsOf(row.buttons),
    feedback: (row.feedback as BusinessOutboundFeedback | null) ?? null,
    createdAt: row.createdAt,
  };
}

/** Phase 4 PR-3: a stored keyboard read back through its schema; anything else is none. */
function buttonsOf(value: unknown): BusinessOutboundButtons | null {
  if (value === null || value === undefined) return null;
  const parsed = businessOutboundButtonsSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

const PREVIEW_CHARS = 120;

@ScopeBound()
export class DrizzleBusinessConversationRepository implements BusinessConversationRepository {
  constructor(private readonly db: Database) {}

  /**
   * INSERT … ON CONFLICT DO NOTHING, then a locked read. Two first messages of one chat,
   * delivered concurrently, both reach the insert; the loser's becomes a no-op and it then
   * waits on the winner's row lock instead of failing on the unique index.
   */
  async upsertLocked(
    scope: ScopeContext,
    input: Parameters<BusinessConversationRepository['upsertLocked']>[1],
    tx: unknown,
  ): Promise<BusinessConversationRecord> {
    const tenantId = requireTenantId(scope);
    const executor = executorOf(this.db, tx);
    await executor
      .insert(businessConversations)
      .values({
        id: input.id,
        tenantId,
        botInstanceId: input.botInstanceId,
        ownerTelegramUserId: input.ownerTelegramUserId,
        chatId: input.chatId,
        connectionRowId: input.connectionRowId,
        peerTelegramUserId: input.peerTelegramUserId,
        createdAt: input.now,
        updatedAt: input.now,
      })
      .onConflictDoNothing({
        target: [
          businessConversations.botInstanceId,
          businessConversations.ownerTelegramUserId,
          businessConversations.chatId,
        ],
      });
    const [row] = await executor
      .select()
      .from(businessConversations)
      .where(
        and(
          eq(businessConversations.tenantId, tenantId),
          eq(businessConversations.botInstanceId, input.botInstanceId),
          eq(businessConversations.ownerTelegramUserId, input.ownerTelegramUserId),
          eq(businessConversations.chatId, input.chatId),
        ),
      )
      .for('update')
      .limit(1);
    if (row === undefined) {
      throw new Error('business_conversations: the upserted row is not readable in scope.');
    }
    if (row.connectionRowId === input.connectionRowId) return toConversation(row);
    // Follows the LATEST connection only: a late update on a connection that has since been
    // superseded must not point the conversation back at it (TB2 review F1). Decided here,
    // against the connection row as it is now, not as the caller read it.
    const [moved] = await executor
      .update(businessConversations)
      .set({ connectionRowId: input.connectionRowId, updatedAt: input.now })
      .where(
        and(
          eq(businessConversations.tenantId, tenantId),
          eq(businessConversations.id, row.id),
          sql`EXISTS (SELECT 1 FROM ${telegramBusinessConnections} WHERE ${telegramBusinessConnections.tenantId} = ${tenantId} AND ${telegramBusinessConnections.id} = ${input.connectionRowId} AND ${telegramBusinessConnections.supersededAt} IS NULL)`,
        ),
      )
      .returning();
    return toConversation(moved ?? row);
  }

  async lockById(
    scope: ScopeContext,
    id: string,
    tx: unknown,
  ): Promise<BusinessConversationRecord | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await executorOf(this.db, tx)
      .select()
      .from(businessConversations)
      .where(and(eq(businessConversations.tenantId, tenantId), eq(businessConversations.id, id)))
      .for('update')
      .limit(1);
    return row ? toConversation(row) : null;
  }

  async findByChat(
    scope: ScopeContext,
    key: {
      readonly botInstanceId: string;
      readonly ownerTelegramUserId: string;
      readonly chatId: string;
    },
    tx?: unknown,
  ): Promise<BusinessConversationRecord | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await executorOf(this.db, tx)
      .select()
      .from(businessConversations)
      .where(
        and(
          eq(businessConversations.tenantId, tenantId),
          eq(businessConversations.botInstanceId, key.botInstanceId),
          eq(businessConversations.ownerTelegramUserId, key.ownerTelegramUserId),
          eq(businessConversations.chatId, key.chatId),
        ),
      )
      .limit(1);
    return row ? toConversation(row) : null;
  }

  async listItem(scope: ScopeContext, id: string): Promise<BusinessConversationListItem | null> {
    const [item] = await this.query(scope, { id, limit: 1 });
    return item ?? null;
  }

  async findById(
    scope: ScopeContext,
    id: string,
    tx?: unknown,
  ): Promise<BusinessConversationRecord | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await executorOf(this.db, tx)
      .select()
      .from(businessConversations)
      .where(and(eq(businessConversations.tenantId, tenantId), eq(businessConversations.id, id)))
      .limit(1);
    return row ? toConversation(row) : null;
  }

  async transition(
    scope: ScopeContext,
    id: string,
    transition: ConversationTransition,
    tx: unknown,
  ): Promise<BusinessConversationRecord | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await executorOf(this.db, tx)
      .update(businessConversations)
      .set({
        state: transition.to,
        ...(transition.bumpEpoch
          ? { controlEpoch: sql`${businessConversations.controlEpoch} + 1` }
          : {}),
        ...(transition.takeoverReason === undefined
          ? {}
          : { takeoverReason: transition.takeoverReason }),
        handoffReason:
          transition.to === 'HANDOFF_REQUIRED' ? (transition.handoffReason ?? null) : null,
        // Phase 4 PR-1: AI_ACTIVE never has a kind; otherwise an absent kind keeps the stored one.
        ...(transition.to === 'AI_ACTIVE'
          ? { handoffKind: null }
          : transition.handoffKind === undefined
            ? {}
            : { handoffKind: transition.handoffKind }),
        version: sql`${businessConversations.version} + 1`,
        updatedAt: transition.now,
      })
      .where(
        and(
          eq(businessConversations.tenantId, tenantId),
          eq(businessConversations.id, id),
          inArray(businessConversations.state, [...transition.from]),
        ),
      )
      .returning();
    return row ? toConversation(row) : null;
  }

  async setTicket(
    scope: ScopeContext,
    id: string,
    ticketId: string,
    now: Date,
    tx: unknown,
  ): Promise<void> {
    const tenantId = requireTenantId(scope);
    await executorOf(this.db, tx)
      .update(businessConversations)
      .set({ ticketId, updatedAt: now })
      .where(and(eq(businessConversations.tenantId, tenantId), eq(businessConversations.id, id)));
  }

  async touch(
    scope: ScopeContext,
    id: string,
    stamps: Parameters<BusinessConversationRepository['touch']>[2],
    tx: unknown,
  ): Promise<void> {
    const tenantId = requireTenantId(scope);
    // GREATEST, so a late-delivered older message never moves an activity stamp backwards.
    await executorOf(this.db, tx)
      .update(businessConversations)
      .set({
        ...(stamps.lastMessageAt === undefined
          ? {}
          : {
              lastMessageAt: sql`GREATEST(${businessConversations.lastMessageAt}, ${stamps.lastMessageAt})`,
            }),
        ...(stamps.lastInboundAt === undefined
          ? {}
          : {
              lastInboundAt: sql`GREATEST(${businessConversations.lastInboundAt}, ${stamps.lastInboundAt})`,
            }),
        ...(stamps.lastHumanAt === undefined
          ? {}
          : {
              lastHumanAt: sql`GREATEST(${businessConversations.lastHumanAt}, ${stamps.lastHumanAt})`,
            }),
        ...(stamps.lastAiAt === undefined
          ? {}
          : { lastAiAt: sql`GREATEST(${businessConversations.lastAiAt}, ${stamps.lastAiAt})` }),
        ...(stamps.customerId === undefined ? {} : { customerId: stamps.customerId }),
        updatedAt: stamps.now,
      })
      .where(and(eq(businessConversations.tenantId, tenantId), eq(businessConversations.id, id)));
  }

  async list(
    scope: ScopeContext,
    input: Parameters<BusinessConversationRepository['list']>[1],
  ): Promise<readonly BusinessConversationListItem[]> {
    return this.query(scope, input);
  }

  private async query(
    scope: ScopeContext,
    input: Parameters<BusinessConversationRepository['list']>[1] & { readonly id?: string },
  ): Promise<readonly BusinessConversationListItem[]> {
    const tenantId = requireTenantId(scope);
    /*
     * The three sort keys are the index's expressions verbatim
     * (`business_conversations_inbox_priority_idx`): a conversation waiting for a person
     * first, then newest activity, then id — all descending, one backward range scan.
     */
    const priority = sql<boolean>`(${businessConversations.state} = 'HANDOFF_REQUIRED')`;
    const activity = sql<Date>`COALESCE(${businessConversations.lastMessageAt}, ${businessConversations.createdAt})`;
    // The latest reply a person or the AI delivered; GREATEST skips a NULL.
    const replied = sql`GREATEST(${businessConversations.lastHumanAt}, ${businessConversations.lastAiAt})`;
    const rows = await this.db
      .select({
        conversation: businessConversations,
        customer: {
          id: customers.id,
          username: customers.username,
          firstName: customers.firstName,
        },
        connection: {
          isEnabled: telegramBusinessConnections.isEnabled,
          rights: telegramBusinessConnections.rights,
          supersededAt: telegramBusinessConnections.supersededAt,
        },
        activityAt: activity,
        // The latest message's opening, read in the same statement (no N+1).
        preview: sql<string | null>`(
          SELECT left(m.text, ${PREVIEW_CHARS}) FROM business_messages m
           WHERE m.tenant_id = ${businessConversations.tenantId}
             AND m.conversation_id = ${businessConversations.id}
           ORDER BY m.sent_at DESC, m.telegram_message_id DESC
           LIMIT 1)`,
        /*
         * TB10: the oldest customer message from that reply's SECOND on (no N+1: the
         * transcript index). `businessUnansweredSince` compares on Telegram's whole second and
         * counts a message in the reply's own second as unanswered (PR #205 review, S1);
         * `sent_at >= date_trunc('second', replied)` is that rule, kept sargable on `sent_at`.
         */
        firstUnansweredAt: sql<Date | string | null>`(
          SELECT min(m.sent_at) FROM business_messages m
           WHERE m.tenant_id = ${businessConversations.tenantId}
             AND m.conversation_id = ${businessConversations.id}
             AND m.origin = 'INBOUND'
             AND m.sent_at >= COALESCE(date_trunc('second', ${replied}), '-infinity'::timestamptz))`,
      })
      .from(businessConversations)
      .innerJoin(
        telegramBusinessConnections,
        and(
          eq(telegramBusinessConnections.tenantId, businessConversations.tenantId),
          eq(telegramBusinessConnections.id, businessConversations.connectionRowId),
        ),
      )
      .leftJoin(
        customers,
        and(
          eq(customers.tenantId, businessConversations.tenantId),
          eq(customers.id, businessConversations.customerId),
        ),
      )
      .where(
        and(
          eq(businessConversations.tenantId, tenantId),
          input.id === undefined ? undefined : eq(businessConversations.id, input.id),
          input.state === undefined ? undefined : eq(businessConversations.state, input.state),
          // A state filter fixes the priority too: said, so the index bounds the scan by it.
          input.state === undefined
            ? undefined
            : sql`${priority} = ${input.state === 'HANDOFF_REQUIRED'}`,
          input.before === undefined
            ? undefined
            : sql`(${priority}, ${activity}, ${businessConversations.id}) < (${
                input.before.priority === 1
              }, ${input.before.at.toISOString()}::timestamptz, ${input.before.id}::uuid)`,
        ),
      )
      .orderBy(desc(priority), desc(activity), desc(businessConversations.id))
      .limit(input.limit);
    return rows.map((row) => ({
      conversation: toConversation(row.conversation),
      customer: row.customer?.id ? row.customer : null,
      connection: {
        isEnabled: row.connection.isEnabled,
        rights: (row.connection.rights ?? []) as BusinessBotRight[],
        supersededAt: row.connection.supersededAt,
      },
      preview: row.preview,
      activityAt: new Date(row.activityAt),
      firstUnansweredAt: row.firstUnansweredAt === null ? null : new Date(row.firstUnansweredAt),
    }));
  }
}

@ScopeBound()
export class DrizzleBusinessMessageRepository implements BusinessMessageRepository {
  constructor(private readonly db: Database) {}

  async insertIfAbsent(
    scope: ScopeContext,
    row: Parameters<BusinessMessageRepository['insertIfAbsent']>[1],
    tx: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const executor = executorOf(this.db, tx);
    const inserted = await executor
      .insert(businessMessages)
      .values({
        id: row.id,
        tenantId,
        conversationId: row.conversationId,
        telegramMessageId: row.telegramMessageId,
        origin: row.origin,
        kind: row.kind,
        text: row.text,
        photoFileId: row.photo?.fileId ?? null,
        photoFileUniqueId: row.photo?.fileUniqueId ?? null,
        photoFileSize: row.photo?.fileSize ?? null,
        sentAt: row.sentAt,
        editedAt: row.editedAt ?? null,
        createdAt: row.now,
      })
      .onConflictDoNothing({
        target: [businessMessages.conversationId, businessMessages.telegramMessageId],
      })
      .returning({ id: businessMessages.id });
    return inserted.length > 0;
  }

  async stampAnalyticsControlEpoch(
    scope: ScopeContext,
    conversationId: string,
    telegramMessageId: number,
    evidence: { readonly explicitlyConfirmed: boolean; readonly explicitlySameIssue: boolean },
    tx: unknown,
  ): Promise<void> {
    const tenantId = requireTenantId(scope);
    await executorOf(this.db, tx)
      .update(businessMessages)
      .set({
        analyticsControlEpoch: sql`${businessConversations.controlEpoch}`,
        analyticsTextConfirmation: evidence.explicitlyConfirmed
          ? sql`CASE WHEN ${businessConversations.customerId} IS NOT NULL
            AND NOT EXISTS (
              SELECT 1 FROM ${tickets} WHERE ${tickets.tenantId} = ${tenantId}
                AND ${tickets.customerId} = ${businessConversations.customerId}
                AND ${tickets.status} <> 'CLOSED'
            )
            AND NOT EXISTS (
              SELECT 1 FROM ${payments} WHERE ${payments.tenantId} = ${tenantId}
                AND ${payments.customerId} = ${businessConversations.customerId}
                AND (${underReviewCondition()} OR ${receiptReviewCondition()})
            )
            AND NOT EXISTS (
              SELECT 1 FROM ${refunds} WHERE ${refunds.tenantId} = ${tenantId}
                AND ${refunds.customerId} = ${businessConversations.customerId}
                AND ${refunds.state} IN ('REQUESTED', 'AWAITING_EXTERNAL')
            )
            AND NOT EXISTS (
              SELECT 1 FROM ${serviceRefundRequests} WHERE ${serviceRefundRequests.tenantId} = ${tenantId}
                AND ${serviceRefundRequests.customerId} = ${businessConversations.customerId}
                AND ${inArray(serviceRefundRequests.state, SERVICE_REFUND_REQUEST_ATTENTION_STATES)}
            )
            AND NOT EXISTS (
              SELECT 1 FROM ${orders} WHERE ${orders.tenantId} = ${tenantId}
                AND ${orders.customerId} = ${businessConversations.customerId}
                AND ${orders.state} = 'PAID' AND ${orders.purpose} = 'NEW_SERVICE'
                AND NOT EXISTS (
                  SELECT 1 FROM ${services} WHERE ${services.tenantId} = ${tenantId}
                    AND ${services.customerId} = ${businessConversations.customerId}
                    AND ${services.orderId} = ${orders.id}
                )
            )
            AND NOT EXISTS (
              SELECT 1 FROM ${services} WHERE ${services.tenantId} = ${tenantId}
                AND ${services.customerId} = ${businessConversations.customerId}
                AND (${services.state} IN ('PENDING_PROVISION', 'UNRECONCILED') OR EXISTS (
                  SELECT 1 FROM ${provisioningOperations}
                  WHERE ${provisioningOperations.tenantId} = ${tenantId}
                    AND ${provisioningOperations.serviceId} = ${services.id}
                    AND ${provisioningOperations.state} IN ('PLANNED', 'IN_FLIGHT', 'UNKNOWN')
                    AND ${provisioningOperations.type} IN ('PROVISION', 'RENEW', 'CHANGE_LOCATION', 'ADD_TRAFFIC', 'ADD_TIME', 'ADD_DEVICES')
                ))
            ) THEN TRUE END`
          : null,
        analyticsSameIssueReturn: evidence.explicitlySameIssue ? true : null,
      })
      .from(businessConversations)
      .where(
        and(
          eq(businessMessages.tenantId, tenantId),
          eq(businessMessages.conversationId, conversationId),
          eq(businessMessages.telegramMessageId, telegramMessageId),
          inArray(businessMessages.origin, ['INBOUND', 'HUMAN']),
          isNull(businessMessages.analyticsControlEpoch),
          eq(businessConversations.tenantId, businessMessages.tenantId),
          eq(businessConversations.id, businessMessages.conversationId),
        ),
      );
  }

  async markPhotoIngress(
    scope: ScopeContext,
    conversationId: string,
    telegramMessageId: number,
    tx: unknown,
  ): Promise<void> {
    const tenantId = requireTenantId(scope);
    const executor = executorOf(this.db, tx);
    await executor.insert(supportAiImageAttempts).select(
      executor
        .select({
          tenantId: businessConversations.tenantId,
          messageId: businessMessages.id,
          controlEpoch: businessConversations.controlEpoch,
          attempts: sql<number>`0::integer`.as('attempts'),
        })
        .from(businessConversations)
        .innerJoin(tenants, eq(tenants.id, businessConversations.tenantId))
        .innerJoin(
          businessMessages,
          and(
            eq(businessMessages.tenantId, tenantId),
            eq(businessMessages.conversationId, businessConversations.id),
            eq(businessMessages.telegramMessageId, telegramMessageId),
            eq(businessMessages.origin, 'INBOUND'),
            eq(businessMessages.kind, 'PHOTO'),
            isNotNull(businessMessages.photoFileId),
            isNull(businessMessages.deletedAt),
            isNull(businessMessages.textPurgedAt),
            isNull(businessMessages.editedAt),
          ),
        )
        .where(
          and(
            eq(businessConversations.tenantId, tenantId),
            eq(businessConversations.id, conversationId),
            eq(businessConversations.state, 'AI_ACTIVE'),
            isNotNull(businessConversations.customerId),
            // Hosted restore and activation move the local tenant timestamp.
            or(ne(tenants.kind, 'HOSTED'), lt(tenants.updatedAt, businessMessages.sentAt)),
          ),
        ),
    );
  }

  async applyEdit(
    scope: ScopeContext,
    input: Parameters<BusinessMessageRepository['applyEdit']>[1],
    tx: unknown,
  ): Promise<number | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await executorOf(this.db, tx)
      .update(businessMessages)
      .set({
        // Retention already purged this row: an edit does not bring text back (TB2 review N7).
        text: sql`CASE WHEN ${businessMessages.textPurgedAt} IS NULL THEN ${input.text}::text ELSE NULL END`,
        contentVersion: sql`${businessMessages.contentVersion} + 1`,
        editedAt: input.editedAt,
        analyticsTextConfirmation: null,
        analyticsSameIssueReturn: null,
        // TB6: an edit can replace a photo's media; only a PHOTO row ever holds a reference, and
        // a row retention already purged gets none back — the reference is the customer's
        // content exactly as the text is (PR #201 review, S2).
        photoFileId: sql`CASE WHEN ${businessMessages.kind} = 'PHOTO' AND ${businessMessages.textPurgedAt} IS NULL THEN ${input.photo?.fileId ?? null}::text ELSE NULL END`,
        photoFileUniqueId: sql`CASE WHEN ${businessMessages.kind} = 'PHOTO' AND ${businessMessages.textPurgedAt} IS NULL THEN ${input.photo?.fileUniqueId ?? null}::text ELSE NULL END`,
        photoFileSize: sql`CASE WHEN ${businessMessages.kind} = 'PHOTO' AND ${businessMessages.textPurgedAt} IS NULL THEN ${input.photo?.fileSize ?? null}::integer ELSE NULL END`,
      })
      .where(
        and(
          eq(businessMessages.tenantId, tenantId),
          eq(businessMessages.conversationId, input.conversationId),
          eq(businessMessages.telegramMessageId, input.telegramMessageId),
          isNull(businessMessages.deletedAt),
          // An edit Telegram redelivers, or delivers out of order, never rewinds a newer one.
          or(isNull(businessMessages.editedAt), lt(businessMessages.editedAt, input.editedAt)),
        ),
      )
      .returning({ contentVersion: businessMessages.contentVersion });
    return row?.contentVersion ?? null;
  }

  async relabelOwnEcho(
    scope: ScopeContext,
    input: Parameters<BusinessMessageRepository['relabelOwnEcho']>[1],
    tx: unknown,
  ): Promise<number> {
    const tenantId = requireTenantId(scope);
    const rows = await executorOf(this.db, tx)
      .update(businessMessages)
      .set({ origin: 'OWN_ECHO' })
      .where(
        and(
          eq(businessMessages.tenantId, tenantId),
          eq(businessMessages.conversationId, input.conversationId),
          eq(businessMessages.telegramMessageId, input.telegramMessageId),
          eq(businessMessages.origin, 'HUMAN'),
        ),
      )
      .returning({ id: businessMessages.id });
    return rows.length;
  }

  async markDeleted(
    scope: ScopeContext,
    input: Parameters<BusinessMessageRepository['markDeleted']>[1],
    tx: unknown,
  ): Promise<number> {
    const tenantId = requireTenantId(scope);
    if (input.telegramMessageIds.length === 0) return 0;
    const rows = await executorOf(this.db, tx)
      .update(businessMessages)
      .set({
        deletedAt: input.now,
        text: null,
        textPurgedAt: input.now,
        photoFileId: null,
        photoFileUniqueId: null,
        photoFileSize: null,
      })
      .where(
        and(
          eq(businessMessages.tenantId, tenantId),
          eq(businessMessages.conversationId, input.conversationId),
          inArray(businessMessages.telegramMessageId, [...input.telegramMessageIds]),
          isNull(businessMessages.deletedAt),
        ),
      )
      .returning({ id: businessMessages.id });
    return rows.length;
  }

  async recent(
    scope: ScopeContext,
    conversationId: string,
    limit: number,
    tx?: unknown,
  ): Promise<readonly BusinessMessageRecord[]> {
    const tenantId = requireTenantId(scope);
    const rows = await executorOf(this.db, tx)
      .select()
      .from(businessMessages)
      .where(
        and(
          eq(businessMessages.tenantId, tenantId),
          eq(businessMessages.conversationId, conversationId),
        ),
      )
      .orderBy(desc(businessMessages.sentAt), desc(businessMessages.telegramMessageId))
      .limit(limit);
    return rows.map(toMessage).reverse();
  }

  async history(
    scope: ScopeContext,
    input: Parameters<BusinessMessageRepository['history']>[1],
  ): Promise<readonly BusinessMessageRecord[]> {
    const tenantId = requireTenantId(scope);
    const conditions: SQL[] = [
      eq(businessMessages.tenantId, tenantId),
      eq(businessMessages.conversationId, input.conversationId),
    ];
    if (input.beforeId !== null) {
      // The cursor's own keys, read in the same statement: no instant travels through the
      // client (a JS Date holds milliseconds, the column microseconds), and a cursor of
      // another conversation or tenant compares with NULL and keeps nothing.
      conditions.push(sql`(${businessMessages.sentAt}, ${businessMessages.telegramMessageId}) < (
        SELECT anchor.sent_at, anchor.telegram_message_id FROM business_messages anchor
         WHERE anchor.tenant_id = ${tenantId}
           AND anchor.conversation_id = ${input.conversationId}
           AND anchor.id = ${input.beforeId})`);
    }
    if (input.text !== null) {
      // A substring, not a pattern: strpos needs no escaping of % or _.
      conditions.push(sql`strpos(lower(${businessMessages.text}), lower(${input.text})) > 0`);
    }
    if (input.origins !== null) {
      conditions.push(inArray(businessMessages.origin, [...input.origins]));
    }
    const rows = await this.db
      .select()
      .from(businessMessages)
      .where(and(...conditions))
      .orderBy(desc(businessMessages.sentAt), desc(businessMessages.telegramMessageId))
      .limit(input.limit);
    return rows.map(toMessage);
  }

  async photoReference(
    scope: ScopeContext,
    input: {
      readonly conversationId: string;
      readonly messageId: string;
      readonly contentVersion?: number;
    },
  ): Promise<BusinessPhotoReference | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await this.db
      .select({
        photoFileId: businessMessages.photoFileId,
        photoFileUniqueId: businessMessages.photoFileUniqueId,
        photoFileSize: businessMessages.photoFileSize,
      })
      .from(businessMessages)
      .where(
        and(
          eq(businessMessages.tenantId, tenantId),
          eq(businessMessages.conversationId, input.conversationId),
          eq(businessMessages.id, input.messageId),
          eq(businessMessages.kind, 'PHOTO'),
          eq(businessMessages.origin, 'INBOUND'),
          input.contentVersion === undefined
            ? undefined
            : eq(businessMessages.contentVersion, input.contentVersion),
          isNull(businessMessages.deletedAt),
        ),
      )
      .limit(1);
    return row === undefined ? null : photoOf(row);
  }

  async findById(
    scope: ScopeContext,
    conversationId: string,
    id: string,
    tx?: unknown,
  ): Promise<BusinessMessageRecord | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await executorOf(this.db, tx)
      .select()
      .from(businessMessages)
      .where(
        and(
          eq(businessMessages.tenantId, tenantId),
          eq(businessMessages.conversationId, conversationId),
          eq(businessMessages.id, id),
        ),
      )
      .limit(1);
    return row ? toMessage(row) : null;
  }

  async findByTelegramId(
    scope: ScopeContext,
    conversationId: string,
    telegramMessageId: number,
    tx?: unknown,
  ): Promise<BusinessMessageRecord | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await executorOf(this.db, tx)
      .select()
      .from(businessMessages)
      .where(
        and(
          eq(businessMessages.tenantId, tenantId),
          eq(businessMessages.conversationId, conversationId),
          eq(businessMessages.telegramMessageId, telegramMessageId),
        ),
      )
      .limit(1);
    return row ? toMessage(row) : null;
  }

  async purgeText(
    scope: ScopeContext,
    cutoff: Date,
    now: Date,
    limit: number,
    tx: unknown,
  ): Promise<number> {
    const tenantId = requireTenantId(scope);
    const due = executorOf(this.db, tx)
      .select({ id: businessMessages.id })
      .from(businessMessages)
      .where(
        and(
          eq(businessMessages.tenantId, tenantId),
          or(isNotNull(businessMessages.text), isNotNull(businessMessages.photoFileId)),
          lt(businessMessages.sentAt, cutoff),
        ),
      )
      .orderBy(asc(businessMessages.sentAt))
      .limit(limit);
    const rows = await executorOf(this.db, tx)
      .update(businessMessages)
      .set({
        text: null,
        textPurgedAt: now,
        photoFileId: null,
        photoFileUniqueId: null,
        photoFileSize: null,
      })
      .where(and(eq(businessMessages.tenantId, tenantId), inArray(businessMessages.id, due)))
      .returning({ id: businessMessages.id });
    return rows.length;
  }
}

@ScopeBound()
export class DrizzleBusinessOutboundRepository implements BusinessOutboundRepository {
  constructor(private readonly db: Database) {}

  async insert(
    scope: ScopeContext,
    row: Parameters<BusinessOutboundRepository['insert']>[1],
    tx: unknown,
  ): Promise<BusinessOutboundRecord> {
    const tenantId = requireTenantId(scope);
    const [inserted] = await executorOf(this.db, tx)
      .insert(businessOutboundMessages)
      .values({
        id: row.id,
        tenantId,
        conversationId: row.conversationId,
        origin: row.origin,
        body: row.body,
        templateKey: row.templateKey ?? null,
        // Parsed before it is stored: a keyboard outside its bounds is a bug, never a row.
        buttons:
          row.buttons === undefined || row.buttons === null
            ? null
            : businessOutboundButtonsSchema.parse(row.buttons),
        createdByAdminId: row.createdByAdminId,
        controlEpoch: row.controlEpoch,
        idempotencyKey: row.idempotencyKey,
        requestHash: row.requestHash,
        createdAt: row.now,
        updatedAt: row.now,
      })
      .returning();
    if (inserted === undefined)
      throw new Error('business_outbound_messages: insert returned nothing.');
    return toOutbound(inserted);
  }

  async recordFeedback(
    scope: ScopeContext,
    id: string,
    feedback: BusinessOutboundFeedback,
    now: Date,
    tx: unknown,
    resolutionEvidence = false,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await executorOf(this.db, tx)
      .update(businessOutboundMessages)
      .set({ feedback, feedbackAt: resolutionEvidence ? now : null, updatedAt: now })
      .where(
        and(
          eq(businessOutboundMessages.tenantId, tenantId),
          eq(businessOutboundMessages.id, id),
          eq(businessOutboundMessages.origin, 'AUTO'),
          isNull(businessOutboundMessages.feedback),
        ),
      )
      .returning({ id: businessOutboundMessages.id });
    return rows.length === 1;
  }

  async findByIdempotencyKey(
    scope: ScopeContext,
    key: string,
    tx?: unknown,
  ): Promise<BusinessOutboundRecord | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await executorOf(this.db, tx)
      .select()
      .from(businessOutboundMessages)
      .where(
        and(
          eq(businessOutboundMessages.tenantId, tenantId),
          eq(businessOutboundMessages.idempotencyKey, key),
        ),
      )
      .limit(1);
    return row ? toOutbound(row) : null;
  }

  async findById(
    scope: ScopeContext,
    id: string,
    tx?: unknown,
  ): Promise<BusinessOutboundRecord | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await executorOf(this.db, tx)
      .select()
      .from(businessOutboundMessages)
      .where(
        and(eq(businessOutboundMessages.tenantId, tenantId), eq(businessOutboundMessages.id, id)),
      )
      .limit(1);
    return row ? toOutbound(row) : null;
  }

  async recent(
    scope: ScopeContext,
    conversationId: string,
    limit: number,
  ): Promise<readonly BusinessOutboundRecord[]> {
    const tenantId = requireTenantId(scope);
    const rows = await this.db
      .select()
      .from(businessOutboundMessages)
      .where(
        and(
          eq(businessOutboundMessages.tenantId, tenantId),
          eq(businessOutboundMessages.conversationId, conversationId),
        ),
      )
      .orderBy(desc(businessOutboundMessages.createdAt), desc(businessOutboundMessages.id))
      .limit(limit);
    return rows.map(toOutbound).reverse();
  }

  async deliveredSince(
    scope: ScopeContext,
    conversationId: string,
    input: { readonly since: Date | null; readonly limit: number },
    tx?: unknown,
  ): Promise<readonly BusinessOutboundRecord[]> {
    const tenantId = requireTenantId(scope);
    const at = sql`coalesce(${businessOutboundMessages.sendStartedAt}, ${businessOutboundMessages.resolvedAt}, ${businessOutboundMessages.createdAt})`;
    const rows = await executorOf(this.db, tx)
      .select()
      .from(businessOutboundMessages)
      .where(
        and(
          eq(businessOutboundMessages.tenantId, tenantId),
          eq(businessOutboundMessages.conversationId, conversationId),
          eq(businessOutboundMessages.state, 'DELIVERED'),
          // Roadmap A4 (review of PR #246, CX4): a delivered handoff notice has no body, but its
          // Telegram id is how the transcript recognises — and leaves out — its echo.
          or(
            isNotNull(businessOutboundMessages.body),
            eq(businessOutboundMessages.origin, 'HANDOFF_NOTICE'),
          ),
          input.since === null
            ? undefined
            : sql`${at} >= ${input.since.toISOString()}::timestamptz`,
        ),
      )
      .orderBy(desc(businessOutboundMessages.createdAt), desc(businessOutboundMessages.id))
      .limit(input.limit);
    return rows.map(toOutbound).reverse();
  }

  async isOwnMessage(
    scope: ScopeContext,
    input: Parameters<BusinessOutboundRepository['isOwnMessage']>[1],
    tx?: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await executorOf(this.db, tx)
      .select({ id: businessOutboundMessages.id })
      .from(businessOutboundMessages)
      .innerJoin(
        businessConversations,
        and(
          eq(businessConversations.tenantId, businessOutboundMessages.tenantId),
          eq(businessConversations.id, businessOutboundMessages.conversationId),
        ),
      )
      .where(
        and(
          eq(businessOutboundMessages.tenantId, tenantId),
          eq(businessConversations.botInstanceId, input.botInstanceId),
          eq(businessConversations.ownerTelegramUserId, input.ownerTelegramUserId),
          eq(businessConversations.chatId, input.chatId),
          eq(businessOutboundMessages.telegramMessageId, input.telegramMessageId),
        ),
      )
      .limit(1);
    return rows.length > 0;
  }

  /**
   * Candidates then a conditional UPDATE repeating every predicate — the notification lane's
   * shape (`DrizzleCustomerNotificationRepository.claimDue`): two replicas cannot claim one
   * row, and a stamped row (a send in flight or stranded) is never due.
   */
  async claimDue(
    scope: ScopeContext,
    now: Date,
    leaseUntil: Date,
    limit: number,
  ): Promise<readonly BusinessOutboundRecord[]> {
    const tenantId = requireTenantId(scope);
    const ready = or(
      isNull(businessOutboundMessages.nextAttemptAt),
      lte(businessOutboundMessages.nextAttemptAt, now),
    );
    const selected = await this.db
      .select({ id: businessOutboundMessages.id })
      .from(businessOutboundMessages)
      .where(
        and(
          eq(businessOutboundMessages.tenantId, tenantId),
          eq(businessOutboundMessages.state, 'PENDING'),
          isNull(businessOutboundMessages.sendStartedAt),
          ready,
        ),
      )
      .orderBy(asc(businessOutboundMessages.createdAt), asc(businessOutboundMessages.id))
      .limit(limit);
    if (selected.length === 0) return [];
    const rows = await this.db
      .update(businessOutboundMessages)
      .set({ nextAttemptAt: leaseUntil, updatedAt: now })
      .where(
        and(
          eq(businessOutboundMessages.tenantId, tenantId),
          inArray(
            businessOutboundMessages.id,
            selected.map((row) => row.id),
          ),
          eq(businessOutboundMessages.state, 'PENDING'),
          isNull(businessOutboundMessages.sendStartedAt),
          ready,
        ),
      )
      .returning();
    const position = new Map(selected.map((row, index) => [row.id, index]));
    return rows
      .sort((a, b) => (position.get(a.id) ?? 0) - (position.get(b.id) ?? 0))
      .map(toOutbound);
  }

  async markSendStarted(
    scope: ScopeContext,
    id: string,
    lease: Date | null,
    now: Date,
    tx: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await executorOf(this.db, tx)
      .update(businessOutboundMessages)
      .set({ sendStartedAt: now, updatedAt: now })
      .where(
        and(
          eq(businessOutboundMessages.tenantId, tenantId),
          eq(businessOutboundMessages.id, id),
          eq(businessOutboundMessages.state, 'PENDING'),
          isNull(businessOutboundMessages.sendStartedAt),
          lease === null
            ? isNull(businessOutboundMessages.nextAttemptAt)
            : eq(businessOutboundMessages.nextAttemptAt, lease),
        ),
      )
      .returning({ id: businessOutboundMessages.id });
    return rows.length > 0;
  }

  async resolve(
    scope: ScopeContext,
    id: string,
    input: Parameters<BusinessOutboundRepository['resolve']>[2],
    tx: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await executorOf(this.db, tx)
      .update(businessOutboundMessages)
      .set({
        state: input.state,
        resolvedAt: input.now,
        nextAttemptAt: null,
        ...(input.telegramMessageId === undefined
          ? {}
          : { telegramMessageId: input.telegramMessageId }),
        ...(input.failureCode === undefined ? {} : { failureCode: input.failureCode }),
        ...(input.attempted ? { attempts: sql`${businessOutboundMessages.attempts} + 1` } : {}),
        updatedAt: input.now,
      })
      .where(
        and(
          eq(businessOutboundMessages.tenantId, tenantId),
          eq(businessOutboundMessages.id, id),
          eq(businessOutboundMessages.state, 'PENDING'),
          input.fromStamped
            ? isNotNull(businessOutboundMessages.sendStartedAt)
            : isNull(businessOutboundMessages.sendStartedAt),
        ),
      )
      .returning({ id: businessOutboundMessages.id });
    return rows.length > 0;
  }

  async requeue(
    scope: ScopeContext,
    id: string,
    nextAttemptAt: Date,
    now: Date,
    tx: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await executorOf(this.db, tx)
      .update(businessOutboundMessages)
      .set({ sendStartedAt: null, nextAttemptAt, updatedAt: now })
      .where(
        and(
          eq(businessOutboundMessages.tenantId, tenantId),
          eq(businessOutboundMessages.id, id),
          eq(businessOutboundMessages.state, 'PENDING'),
          isNotNull(businessOutboundMessages.sendStartedAt),
        ),
      )
      .returning({ id: businessOutboundMessages.id });
    return rows.length > 0;
  }

  async supersedeStale(
    scope: ScopeContext,
    conversationId: string,
    epoch: number,
    now: Date,
    tx: unknown,
  ): Promise<number> {
    return this.supersedePending(
      scope,
      conversationId,
      now,
      tx,
      lt(businessOutboundMessages.controlEpoch, epoch),
    );
  }

  /** A change of linked customer invalidates Assist text queued for the previous customer. */
  async supersedePendingAssist(
    scope: ScopeContext,
    conversationId: string,
    now: Date,
    tx: unknown,
  ): Promise<number> {
    return this.supersedePending(
      scope,
      conversationId,
      now,
      tx,
      eq(businessOutboundMessages.origin, 'ASSIST'),
    );
  }

  private async supersedePending(
    scope: ScopeContext,
    conversationId: string,
    now: Date,
    tx: unknown,
    predicate: SQL,
  ): Promise<number> {
    const tenantId = requireTenantId(scope);
    const rows = await executorOf(this.db, tx)
      .update(businessOutboundMessages)
      .set({
        state: 'SUPERSEDED',
        resolvedAt: now,
        nextAttemptAt: null,
        failureCode: 'conversation.moved_on',
        updatedAt: now,
      })
      .where(
        and(
          eq(businessOutboundMessages.tenantId, tenantId),
          eq(businessOutboundMessages.conversationId, conversationId),
          eq(businessOutboundMessages.state, 'PENDING'),
          isNull(businessOutboundMessages.sendStartedAt),
          predicate,
        ),
      )
      .returning({ id: businessOutboundMessages.id });
    return rows.length;
  }

  async strandedIds(
    scope: ScopeContext,
    staleBefore: Date,
    limit: number,
  ): Promise<readonly string[]> {
    const tenantId = requireTenantId(scope);
    const rows = await this.db
      .select({ id: businessOutboundMessages.id })
      .from(businessOutboundMessages)
      .where(
        and(
          eq(businessOutboundMessages.tenantId, tenantId),
          eq(businessOutboundMessages.state, 'PENDING'),
          isNotNull(businessOutboundMessages.sendStartedAt),
          lt(businessOutboundMessages.sendStartedAt, staleBefore),
        ),
      )
      .orderBy(asc(businessOutboundMessages.sendStartedAt), asc(businessOutboundMessages.id))
      .limit(limit);
    return rows.map((row) => row.id);
  }

  async reapStrandedRow(
    scope: ScopeContext,
    id: string,
    staleBefore: Date,
    now: Date,
    tx: unknown,
  ): Promise<BusinessOutboundRecord | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await executorOf(this.db, tx)
      .update(businessOutboundMessages)
      .set({
        state: 'UNCONFIRMED',
        resolvedAt: now,
        nextAttemptAt: null,
        failureCode: 'lane.send_stranded',
        attempts: sql`${businessOutboundMessages.attempts} + 1`,
        updatedAt: now,
      })
      .where(
        and(
          eq(businessOutboundMessages.tenantId, tenantId),
          eq(businessOutboundMessages.id, id),
          eq(businessOutboundMessages.state, 'PENDING'),
          isNotNull(businessOutboundMessages.sendStartedAt),
          lt(businessOutboundMessages.sendStartedAt, staleBefore),
        ),
      )
      .returning();
    return row === undefined ? null : toOutbound(row);
  }

  async purgeBodies(
    scope: ScopeContext,
    cutoff: Date,
    now: Date,
    limit: number,
    tx: unknown,
  ): Promise<number> {
    const tenantId = requireTenantId(scope);
    const due = executorOf(this.db, tx)
      .select({ id: businessOutboundMessages.id })
      .from(businessOutboundMessages)
      .where(
        and(
          eq(businessOutboundMessages.tenantId, tenantId),
          isNotNull(businessOutboundMessages.body),
          lt(businessOutboundMessages.resolvedAt, cutoff),
        ),
      )
      .limit(limit);
    const rows = await executorOf(this.db, tx)
      .update(businessOutboundMessages)
      .set({ body: null, buttons: null, bodyPurgedAt: now, updatedAt: now })
      .where(
        and(
          eq(businessOutboundMessages.tenantId, tenantId),
          inArray(businessOutboundMessages.id, due),
        ),
      )
      .returning({ id: businessOutboundMessages.id });
    return rows.length;
  }

  async countAuto(
    scope: ScopeContext,
    input: { readonly conversationId: string; readonly epoch: number; readonly since: Date },
    tx?: unknown,
  ): Promise<{ readonly atEpoch: number; readonly inWindow: number }> {
    const tenantId = requireTenantId(scope);
    const [row] = await executorOf(this.db, tx)
      .select({
        atEpoch: sql<number>`count(*) FILTER (WHERE ${businessOutboundMessages.controlEpoch} = ${input.epoch})::int`,
        inWindow: sql<number>`count(*) FILTER (WHERE ${businessOutboundMessages.createdAt} >= ${input.since})::int`,
      })
      .from(businessOutboundMessages)
      .where(
        and(
          eq(businessOutboundMessages.tenantId, tenantId),
          eq(businessOutboundMessages.conversationId, input.conversationId),
          eq(businessOutboundMessages.origin, 'AUTO'),
          ne(businessOutboundMessages.state, 'SUPERSEDED'),
          or(
            eq(businessOutboundMessages.controlEpoch, input.epoch),
            gte(businessOutboundMessages.createdAt, input.since),
          ),
        ),
      );
    return { atEpoch: Number(row?.atEpoch ?? 0), inWindow: Number(row?.inWindow ?? 0) };
  }

  async undeliveredAuto(
    scope: ScopeContext,
    input: { readonly conversationId: string; readonly epoch: number },
    tx?: unknown,
  ): Promise<readonly BusinessOutboundRecord[]> {
    const tenantId = requireTenantId(scope);
    const rows = await executorOf(this.db, tx)
      .select()
      .from(businessOutboundMessages)
      .where(
        and(
          eq(businessOutboundMessages.tenantId, tenantId),
          eq(businessOutboundMessages.conversationId, input.conversationId),
          eq(businessOutboundMessages.origin, 'AUTO'),
          eq(businessOutboundMessages.controlEpoch, input.epoch),
          inArray(businessOutboundMessages.state, ['PENDING', 'UNCONFIRMED']),
          isNotNull(businessOutboundMessages.body),
        ),
      )
      .orderBy(businessOutboundMessages.createdAt, businessOutboundMessages.id);
    return rows.map(toOutbound);
  }
}

/** TB7 — one row per handoff, and the AI's operator-facing note. */
@ScopeBound()
export class DrizzleBusinessEscalationRepository implements BusinessEscalationRepository {
  constructor(private readonly db: Database) {}

  async insertIfAbsent(
    scope: ScopeContext,
    row: Parameters<BusinessEscalationRepository['insertIfAbsent']>[1],
    tx: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const inserted = await executorOf(this.db, tx)
      .insert(businessConversationEscalations)
      .values({
        id: row.id,
        tenantId,
        conversationId: row.conversationId,
        controlEpoch: row.controlEpoch,
        reason: row.reason,
        summary:
          row.summary === null ? null : row.summary.slice(0, BUSINESS_ESCALATION_SUMMARY_MAX),
        topic: row.topic,
        intent: row.intent === null ? null : row.intent.slice(0, BUSINESS_ESCALATION_SUMMARY_MAX),
        stepsTried: row.stepsTried,
        contextFrom: row.contextFrom,
        ticketId: row.ticketId,
        ticketOutcome: row.ticketOutcome,
        handoffKind: row.handoffKind ?? null,
        jobId: row.jobId,
        createdAt: row.now,
      })
      .onConflictDoNothing()
      .returning({ id: businessConversationEscalations.id });
    return inserted.length > 0;
  }

  async forConversation(scope: ScopeContext, conversationId: string, limit: number) {
    return this.query(
      scope,
      eq(businessConversationEscalations.conversationId, conversationId),
      limit,
    );
  }

  async forTicket(scope: ScopeContext, ticketId: string, limit: number) {
    return this.query(scope, eq(businessConversationEscalations.ticketId, ticketId), limit);
  }

  async purgeText(
    scope: ScopeContext,
    cutoff: Date,
    now: Date,
    limit: number,
    tx: unknown,
  ): Promise<number> {
    const tenantId = requireTenantId(scope);
    const due = executorOf(this.db, tx)
      .select({ id: businessConversationEscalations.id })
      .from(businessConversationEscalations)
      .where(
        and(
          eq(businessConversationEscalations.tenantId, tenantId),
          or(
            isNotNull(businessConversationEscalations.summary),
            isNotNull(businessConversationEscalations.intent),
          ),
          // M1: the older of the row and the decision its text was copied from.
          sql`least(${businessConversationEscalations.contextFrom}, ${businessConversationEscalations.createdAt}) < ${cutoff}`,
        ),
      )
      .limit(limit);
    const rows = await executorOf(this.db, tx)
      .update(businessConversationEscalations)
      .set({ summary: null, intent: null, textPurgedAt: now })
      .where(
        and(
          eq(businessConversationEscalations.tenantId, tenantId),
          inArray(businessConversationEscalations.id, due),
        ),
      )
      .returning({ id: businessConversationEscalations.id });
    return rows.length;
  }

  private async query(
    scope: ScopeContext,
    filter: SQL,
    limit: number,
  ): Promise<readonly BusinessEscalationRecord[]> {
    const tenantId = requireTenantId(scope);
    const rows = await this.db
      .select()
      .from(businessConversationEscalations)
      .where(and(eq(businessConversationEscalations.tenantId, tenantId), filter))
      .orderBy(
        desc(businessConversationEscalations.createdAt),
        desc(businessConversationEscalations.id),
      )
      .limit(limit);
    return rows.map((row) => ({
      id: row.id,
      conversationId: row.conversationId,
      controlEpoch: row.controlEpoch,
      reason: row.reason as BusinessHandoffReason,
      summary: row.summary,
      topic: row.topic,
      intent: row.intent,
      stepsTried: row.stepsTried,
      ticketId: row.ticketId,
      ticketOutcome: row.ticketOutcome as BusinessEscalationTicketOutcome,
      jobId: row.jobId,
      createdAt: row.createdAt,
    }));
  }
}

@ScopeBound()
export class DrizzleBusinessCustomerLookup implements BusinessCustomerLookup {
  constructor(private readonly db: Database) {}

  async byTelegramUserId(
    scope: ScopeContext,
    telegramUserId: string,
    tx?: unknown,
  ): Promise<{ readonly id: string; readonly status: string } | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await executorOf(this.db, tx)
      .select({ id: customers.id, status: customers.status })
      .from(customers)
      .where(and(eq(customers.tenantId, tenantId), eq(customers.telegramUserId, telegramUserId)))
      .limit(1);
    return row ?? null;
  }
}
