import { assistantDispatchClaimToken } from '../application/support-ai-attempt-capacity.js';
import type { TicketSupportPhotoIdentity } from '../application/ports.js';
import {
  paymentDispatchProofCutoff,
  type PaymentDispatchProof,
  type TroubleshootingDispatchProof,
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
  type SQL,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { currentPaymentChoice, type PaymentChoice } from '../domain/payment-choice.js';
import {
  type BusinessHandoffKind,
  type BusinessHandoffReason,
  type ScopeContext,
  type SupportAiActionKind,
  type SupportAiAutoOutcome,
  type SupportAiBudgetHandoffReason,
  type SupportAiDecision,
  type SupportAiFailureClass,
  type SupportAiProvider,
  uuidV7Schema,
  type TenantContext,
  type SupportAiTicketHoldState,
  type SupportKnowledgeVersionRef,
  type SupportKnowledgeRevisionRef,
} from '@nexa/contracts';
import type { Database, Executor } from '../../../../infrastructure/persistence/database.js';
import {
  customerNotifications,
  supportAiTicketHolds,
  supportAiTicketJobs,
  supportTroubleshootingEpisodes,
  ticketMessages,
  tickets,
} from '../../../../infrastructure/persistence/schema.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';

/**
 * Phase 4 PR-4 — the support AI's storage for TICKETS. Every query carries the tenant, and every
 * query names a ticket (or the tenant's queue); none reads or writes a `business_*` table. That
 * is the isolation: a ticket job has no conversation to send into, and the Business repositories
 * never see these tables.
 */

/** Resolve the native Ticket photo for owner review under the caller’s scoped transaction. */
export function ticketImageReviewSourceSql(identity: SQL, cutoff: Date, lock: SQL): SQL {
  return sql`SELECT c.customer_id, c.bot_instance_id, m.body AS caption, m.seq::text AS revision,
                COALESCE(h.epoch, 0) AS control_epoch, m.attachment_file_id AS file_id,
                m.attachment_file_unique_id AS file_unique_id, m.attachment_file_size::text AS file_size
              FROM tickets c JOIN ticket_messages m
                ON m.tenant_id = c.tenant_id AND m.ticket_id = c.id
              LEFT JOIN support_ai_ticket_holds h ON h.tenant_id = c.tenant_id AND h.ticket_id = c.id
              JOIN tenants t ON t.id = c.tenant_id
              WHERE ${identity} AND c.origin = 'BOT' AND c.source = 'NEXA' AND c.status <> 'CLOSED'
                AND c.customer_id IS NOT NULL AND c.assigned_admin_id IS NULL
                AND COALESCE(h.state, 'AI_ACTIVE') = 'AI_ACTIVE'
                AND m.source = 'NEXA' AND m.sender_type = 'CUSTOMER' AND m.attachment_kind = 'PHOTO'
                AND m.attachment_bot_instance_id = c.bot_instance_id
                AND m.created_at > ${cutoff.toISOString()}::timestamptz
                AND (t.kind <> 'HOSTED' OR t.updated_at < m.created_at)
              ${lock}`;
}

export function claimedTicketImageJobSql(identity: SQL, ticketId: string, epoch: number): SQL {
  return sql`SELECT id FROM support_ai_ticket_jobs WHERE ${identity}
                AND ticket_id = ${ticketId}::uuid AND epoch = ${epoch}`;
}

export interface SupportAiTicketJobRecord {
  readonly incidentSnapshot?: unknown;
  /** Local generation closure. Never serialized or taken from a request. */
  readonly recheckEvidence?: (tx: TransactionScope) => Promise<boolean>;
  /** Records which incident this reply spoke about, in the reply's own transaction. */
  readonly notePosted?: (tx: TransactionScope, messageId: string, now: Date) => Promise<void>;
  readonly id: string;
  readonly ticketId: string;
  readonly triggerMessageId: string;
  readonly epoch: number;
  readonly attempts: number;
  readonly claimedUntil?: Date | null;
  readonly dispatchClaimToken?: string | null;
  readonly dueAt: Date;
  readonly createdAt: Date;
}

export interface SupportAiTicketHoldRecord {
  readonly ticketId: string;
  readonly state: SupportAiTicketHoldState;
  readonly epoch: number;
  readonly handoffKind: BusinessHandoffKind | null;
  readonly handoffReason: BusinessHandoffReason | null;
  readonly heldAt: Date;
}

/** The ticket as the AI reads it: who it belongs to, and whether it still takes answers. */
export interface SupportAiTicketFacts {
  readonly id: string;
  readonly customerId: string;
  readonly botInstanceId: string;
  readonly status: string;
  readonly origin: string;
  readonly assignedAdminId: string | null;
  readonly number: bigint;
}

/** One message of a ticket's transcript, oldest first. */
export interface SupportAiTicketLine {
  readonly id: string;
  readonly senderType: 'CUSTOMER' | 'ADMIN' | 'SYSTEM' | 'AI';
  readonly body: string | null;
  readonly hasAttachment: boolean;
  readonly hasPhoto: boolean;
  readonly createdAt: Date;
}

/** What a finished job records. */
export interface SupportAiTicketJobResult {
  /** Workers may finish only their own still-live claim. Enqueuers can supersede any claim. */
  readonly expectedAttempt?: number;
  readonly expectedClaimedUntil?: Date | null | undefined;
  readonly expectedDispatchClaimToken?: string | null | undefined;
  readonly outcome: SupportAiAutoOutcome;
  readonly decision?: SupportAiDecision | null;
  readonly provider?: SupportAiProvider | null;
  readonly model?: string | null;
  readonly handoffReason?: BusinessHandoffReason | null;
  readonly failureClass?: SupportAiFailureClass | null;
  readonly budgetHandoffReason?: SupportAiBudgetHandoffReason | null;
  readonly toolAction?: Exclude<SupportAiActionKind, 'NONE'> | null;
  readonly replyMessageId?: string | null;
  readonly incidentSnapshot?: unknown;
  readonly knowledgeVersions?: readonly SupportKnowledgeVersionRef[] | null;
  readonly knowledgeCited?: readonly SupportKnowledgeRevisionRef[] | null;
  readonly paymentChoice?: PaymentChoice | null;
  readonly paymentDispatchProof?: PaymentDispatchProof | null;
  readonly now: Date;
}

type JobRow = typeof supportAiTicketJobs.$inferSelect;

function toJob(row: JobRow): SupportAiTicketJobRecord {
  return {
    id: row.id,
    ticketId: row.ticketId,
    triggerMessageId: row.triggerMessageId,
    epoch: row.epoch,
    attempts: row.attempts,
    claimedUntil: row.claimedUntil,
    dispatchClaimToken: row.dispatchClaimToken,
    dueAt: row.dueAt,
    createdAt: row.createdAt,
  };
}

@ScopeBound()
export class DrizzleSupportAiTicketRepository {
  constructor(private readonly db: Database) {}

  async lockTroubleshootingThread(
    tenantId: string,
    thread: { readonly threadId: string; readonly customerId: string; readonly epoch: number },
    botInstanceId: string | null,
    tx: TransactionScope,
  ): Promise<boolean> {
    const [ticket] = await tx.tx
      .select({ status: tickets.status, assigned: tickets.assignedAdminId })
      .from(tickets)
      .where(
        and(
          eq(tickets.tenantId, tenantId),
          eq(tickets.id, thread.threadId),
          eq(tickets.customerId, thread.customerId),
          eq(tickets.origin, 'BOT'),
          botInstanceId === null ? undefined : eq(tickets.botInstanceId, botInstanceId),
        ),
      )
      .for('update');
    if (ticket === undefined || ticket.status === 'CLOSED' || ticket.assigned !== null)
      return false;
    const holds = supportAiTicketHolds;
    const [hold] = await tx.tx
      .select({ epoch: holds.epoch, state: holds.state })
      .from(holds)
      .where(and(eq(holds.tenantId, tenantId), eq(holds.ticketId, thread.threadId)));
    return (
      (hold?.epoch ?? 0) === thread.epoch && (hold === undefined || hold.state === 'AI_ACTIVE')
    );
  }

  /** The current Ticket observation or that preserved beside its immediately following hold. */
  async operatorTroubleshootingEpisode(
    scope: TenantContext,
    threadId: string,
    cutoff: Date,
    tx: TransactionScope,
  ) {
    const tenantId = requireTenantId(scope);
    const episodes = supportTroubleshootingEpisodes;
    const t = tickets;
    const holds = supportAiTicketHolds;
    const filter = and(
      eq(episodes.tenantId, tenantId),
      isNull(episodes.closedAt),
      gte(episodes.lastActivityAt, cutoff),
    );
    return tx.tx
      .select({ episode: episodes })
      .from(t)
      .leftJoin(holds, and(eq(holds.tenantId, t.tenantId), eq(holds.ticketId, t.id)))
      .innerJoin(
        episodes,
        and(
          eq(episodes.tenantId, t.tenantId),
          eq(episodes.ticketId, t.id),
          eq(episodes.customerId, t.customerId),
          sql`(${episodes.controlEpoch} = coalesce(${holds.epoch}, 0) OR
      (${holds.state} = 'HANDOFF_REQUIRED' AND ${episodes.controlEpoch} = ${holds.epoch} - 1
        AND ${episodes.lastActivityAt} <= ${holds.heldAt}))`,
        ),
      )
      .where(
        and(
          filter,
          eq(t.id, threadId),
          eq(t.origin, 'BOT'),
          ne(t.status, 'CLOSED'),
          scope.botInstanceId === null ? undefined : eq(t.botInstanceId, scope.botInstanceId),
        ),
      )
      .orderBy(desc(episodes.controlEpoch))
      .limit(1);
  }

  async lockObservationClaim(
    tenantId: string,
    proof: {
      readonly thread: { readonly threadId: string; readonly epoch: number };
      readonly jobId: string;
      readonly messageId: string;
      readonly attempts: number;
      readonly claimedUntil: Date;
      readonly dispatchClaimToken?: string | null | undefined;
    },
    tx: TransactionScope,
  ): Promise<boolean> {
    const table = supportAiTicketJobs;
    const [job] = await tx.tx
      .select({ id: table.id })
      .from(table)
      .where(
        and(
          eq(table.tenantId, tenantId),
          eq(table.ticketId, proof.thread.threadId),
          eq(table.id, proof.jobId),
          eq(table.triggerMessageId, proof.messageId),
          eq(table.epoch, proof.thread.epoch),
          eq(table.state, 'QUEUED'),
          eq(table.attempts, proof.attempts),
          eq(table.claimedUntil, proof.claimedUntil),
          sql`${table.dispatchClaimToken} IS NOT DISTINCT FROM ${proof.dispatchClaimToken ?? null}::uuid`,
        ),
      )
      .for('share');
    return job !== undefined;
  }

  private exec(tx?: unknown): Executor {
    return (tx as TransactionScope | undefined)?.tx ?? this.db;
  }

  /** The ticket, optionally under its row lock (the same lock a person's reply takes). */
  async ticket(
    scope: ScopeContext,
    ticketId: string,
    tx?: unknown,
    lock = false,
  ): Promise<SupportAiTicketFacts | null> {
    const tenantId = requireTenantId(scope);
    const query = this.exec(tx)
      .select({
        id: tickets.id,
        customerId: tickets.customerId,
        botInstanceId: tickets.botInstanceId,
        status: tickets.status,
        origin: tickets.origin,
        assignedAdminId: tickets.assignedAdminId,
        number: tickets.number,
      })
      .from(tickets)
      .where(and(eq(tickets.tenantId, tenantId), eq(tickets.id, ticketId)))
      .limit(1);
    const [row] = await (lock ? query.for('update') : query);
    return row ?? null;
  }

  async priorNativeTroubleshootingReply(
    scope: TenantContext,
    ticketId: string,
    proof: TroubleshootingDispatchProof,
    tx: TransactionScope,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const { rows } = await tx.tx.execute<{ present: boolean }>(sql`
      SELECT EXISTS (
        SELECT 1 FROM support_ai_ticket_jobs j
        JOIN tickets t ON t.tenant_id = j.tenant_id AND t.id = j.ticket_id
        JOIN customer_notifications n ON n.tenant_id = j.tenant_id AND n.subject_id = j.reply_message_id
          AND n.bot_instance_id = t.bot_instance_id
        WHERE j.tenant_id = ${tenantId}::uuid AND j.ticket_id = ${ticketId}::uuid
          AND j.epoch = ${proof.epoch} AND j.state = 'DONE' AND j.outcome IN ('sent', 'sent_clarifying')
          AND n.customer_id = ${proof.customerId}::uuid AND n.kind = 'TICKET_REPLY'
          AND (n.state IN ('DELIVERED', 'UNCONFIRMED') OR (n.state = 'PENDING' AND n.send_started_at IS NOT NULL))
          AND j.payment_dispatch_proof->>'kind' = 'TROUBLESHOOTING'
          AND j.payment_dispatch_proof->>'episodeId' = ${proof.episodeId}
          AND j.payment_dispatch_proof->>'replyKind' = ${proof.replyKind}
          AND j.payment_dispatch_proof->>'customerId' = ${proof.customerId}
          AND (j.payment_dispatch_proof->>'serviceId') IS NOT DISTINCT FROM ${proof.serviceId}::text
      ) AS present
    `);
    return rows[0]?.present === true;
  }

  async hold(
    scope: ScopeContext,
    ticketId: string,
    tx?: unknown,
  ): Promise<SupportAiTicketHoldRecord | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await this.exec(tx)
      .select()
      .from(supportAiTicketHolds)
      .where(
        and(
          eq(supportAiTicketHolds.tenantId, tenantId),
          eq(supportAiTicketHolds.ticketId, ticketId),
        ),
      );
    return row === undefined
      ? null
      : {
          ticketId: row.ticketId,
          state: row.state as SupportAiTicketHoldState,
          epoch: row.epoch,
          handoffKind: row.handoffKind as BusinessHandoffKind | null,
          handoffReason: row.handoffReason as BusinessHandoffReason | null,
          heldAt: row.heldAt,
        };
  }

  async writeHold(
    scope: ScopeContext,
    hold: Omit<SupportAiTicketHoldRecord, 'ticketId'> & { readonly ticketId: string },
    now: Date,
    tx: unknown,
  ): Promise<void> {
    const tenantId = requireTenantId(scope);
    await this.exec(tx)
      .insert(supportAiTicketHolds)
      .values({
        tenantId,
        ticketId: hold.ticketId,
        state: hold.state,
        epoch: hold.epoch,
        handoffKind: hold.handoffKind,
        handoffReason: hold.handoffReason,
        heldAt: hold.heldAt,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [supportAiTicketHolds.tenantId, supportAiTicketHolds.ticketId],
        set: {
          state: hold.state,
          epoch: hold.epoch,
          handoffKind: hold.handoffKind,
          handoffReason: hold.handoffReason,
          heldAt: hold.heldAt,
          updatedAt: now,
        },
      });
  }

  /**
   * What the gate and the final checks need: the newest message of the ticket, the last
   * administrator's reply, and the time of the message before the newest.
   */
  async activity(
    scope: ScopeContext,
    ticketId: string,
    tx?: unknown,
  ): Promise<{
    readonly newest: { readonly id: string; readonly senderType: string } | null;
    readonly lastAdminAt: Date | null;
    readonly previousMessageAt: Date | null;
  }> {
    const tenantId = requireTenantId(scope);
    const db = this.exec(tx);
    const recent = await db
      .select({
        id: ticketMessages.id,
        senderType: ticketMessages.senderType,
        createdAt: ticketMessages.createdAt,
      })
      .from(ticketMessages)
      .where(and(eq(ticketMessages.tenantId, tenantId), eq(ticketMessages.ticketId, ticketId)))
      .orderBy(desc(ticketMessages.seq))
      .limit(2);
    const [admin] = await db
      .select({ at: sql<Date | null>`max(${ticketMessages.createdAt})` })
      .from(ticketMessages)
      .where(
        and(
          eq(ticketMessages.tenantId, tenantId),
          eq(ticketMessages.ticketId, ticketId),
          eq(ticketMessages.senderType, 'ADMIN'),
        ),
      );
    const newest = recent[0];
    return {
      newest: newest === undefined ? null : { id: newest.id, senderType: newest.senderType },
      lastAdminAt: admin?.at == null ? null : new Date(admin.at),
      previousMessageAt: recent[1]?.createdAt ?? null,
    };
  }

  /** When the AI last answered this ticket (its newest AI message); null when never. */
  async lastAiReplyAt(scope: ScopeContext, ticketId: string, tx?: unknown): Promise<Date | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await this.exec(tx)
      .select({ at: sql<Date | null>`max(${ticketMessages.createdAt})` })
      .from(ticketMessages)
      .where(
        and(
          eq(ticketMessages.tenantId, tenantId),
          eq(ticketMessages.ticketId, ticketId),
          eq(ticketMessages.senderType, 'AI'),
        ),
      );
    return row?.at == null ? null : new Date(row.at);
  }

  /** The ticket's messages, oldest first, at most `limit` of the newest. */
  async transcript(
    scope: ScopeContext,
    ticketId: string,
    limit: number,
    tx?: unknown,
  ): Promise<readonly SupportAiTicketLine[]> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .select({
        id: ticketMessages.id,
        senderType: ticketMessages.senderType,
        body: ticketMessages.body,
        attachmentKind: ticketMessages.attachmentKind,
        createdAt: ticketMessages.createdAt,
      })
      .from(ticketMessages)
      .where(and(eq(ticketMessages.tenantId, tenantId), eq(ticketMessages.ticketId, ticketId)))
      .orderBy(desc(ticketMessages.seq))
      .limit(limit);
    return rows.reverse().map((row) => ({
      id: row.id,
      senderType: row.senderType as SupportAiTicketLine['senderType'],
      body: row.body,
      hasAttachment: row.attachmentKind !== null,
      hasPhoto: row.attachmentKind === 'PHOTO',
      createdAt: row.createdAt,
    }));
  }

  /** A native customer photo may only use the token of the bot on the same ticket. */
  async photoReference(scope: TenantContext, input: TicketSupportPhotoIdentity) {
    const tenantId = requireTenantId(scope);
    const identity = [input.ticketId, input.messageId, input.customerId];
    if (identity.some((id) => !uuidV7Schema.safeParse(id).success)) return null;
    const [reference] = await this.db
      .select({
        botInstanceId: tickets.botInstanceId,
        fileId: ticketMessages.attachmentFileId,
        fileUniqueId: ticketMessages.attachmentFileUniqueId,
        fileSize: ticketMessages.attachmentFileSize,
        messageSequence: ticketMessages.seq,
      })
      .from(ticketMessages)
      .innerJoin(
        tickets,
        and(eq(tickets.tenantId, ticketMessages.tenantId), eq(tickets.id, ticketMessages.ticketId)),
      )
      .where(
        and(
          eq(tickets.tenantId, tenantId),
          eq(tickets.id, input.ticketId),
          eq(tickets.customerId, input.customerId),
          eq(tickets.origin, 'BOT'),
          eq(tickets.source, 'NEXA'),
          eq(ticketMessages.id, input.messageId),
          eq(ticketMessages.source, 'NEXA'),
          eq(ticketMessages.senderType, 'CUSTOMER'),
          eq(ticketMessages.attachmentKind, 'PHOTO'),
          eq(ticketMessages.attachmentBotInstanceId, tickets.botInstanceId),
          ...(scope.botInstanceId === null ? [] : [eq(tickets.botInstanceId, scope.botInstanceId)]),
        ),
      )
      .limit(1);
    if (!reference?.fileId || !reference.fileUniqueId) return null;
    return { ...reference, fileId: reference.fileId, fileUniqueId: reference.fileUniqueId };
  }

  // --- jobs ------------------------------------------------------------------------------

  /** The ticket's pending job, if one waits (claimed or not). */
  async queued(
    scope: ScopeContext,
    ticketId: string,
    tx?: unknown,
  ): Promise<SupportAiTicketJobRecord | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await this.exec(tx)
      .select()
      .from(supportAiTicketJobs)
      .where(
        and(
          eq(supportAiTicketJobs.tenantId, tenantId),
          eq(supportAiTicketJobs.ticketId, ticketId),
          eq(supportAiTicketJobs.state, 'QUEUED'),
        ),
      );
    return row === undefined ? null : toJob(row);
  }

  /** The immediately previous ticket message must be a delivered offer from this epoch. */
  async pendingPaymentChoice(
    scope: ScopeContext,
    input: {
      readonly ticketId: string;
      readonly triggerMessageId: string;
      readonly customerId: string;
      readonly epoch: number;
      readonly now: Date;
    },
    tx?: unknown,
  ): Promise<PaymentChoice | null> {
    const tenantId = requireTenantId(scope);
    const db = this.exec(tx);
    const trigger = alias(ticketMessages, 'payment_choice_trigger');
    const [prior] = await db
      .select({ id: ticketMessages.id, turnReceivedAt: trigger.createdAt })
      .from(ticketMessages)
      .innerJoin(
        trigger,
        and(
          eq(trigger.tenantId, tenantId),
          eq(trigger.ticketId, input.ticketId),
          eq(trigger.id, input.triggerMessageId),
          eq(trigger.senderType, 'CUSTOMER'),
        ),
      )
      .where(
        and(
          eq(ticketMessages.tenantId, tenantId),
          eq(ticketMessages.ticketId, input.ticketId),
          lt(ticketMessages.seq, trigger.seq),
        ),
      )
      .orderBy(desc(ticketMessages.seq))
      .limit(1);
    if (prior === undefined) return null;
    const [offer] = await db
      .select({
        choice: supportAiTicketJobs.paymentChoice,
        resolvedAt: customerNotifications.resolvedAt,
      })
      .from(supportAiTicketJobs)
      .innerJoin(
        customerNotifications,
        and(
          eq(customerNotifications.tenantId, tenantId),
          eq(customerNotifications.customerId, input.customerId),
          eq(customerNotifications.subjectId, prior.id),
          eq(customerNotifications.kind, 'TICKET_REPLY'),
          eq(customerNotifications.state, 'DELIVERED'),
          lt(customerNotifications.resolvedAt, prior.turnReceivedAt),
        ),
      )
      .where(
        and(
          eq(supportAiTicketJobs.tenantId, tenantId),
          eq(supportAiTicketJobs.ticketId, input.ticketId),
          eq(supportAiTicketJobs.epoch, input.epoch),
          eq(supportAiTicketJobs.replyMessageId, prior.id),
          eq(supportAiTicketJobs.state, 'DONE'),
        ),
      )
      .limit(1);
    return offer === undefined
      ? null
      : currentPaymentChoice(offer.choice, input.customerId, offer.resolvedAt, input.now);
  }

  async purgeExpiredPaymentEvidence(scope: ScopeContext, now: Date, tx: unknown): Promise<void> {
    const tenantId = requireTenantId(scope);
    const db = this.exec(tx);
    const due = db
      .select({ id: supportAiTicketJobs.id })
      .from(supportAiTicketJobs)
      .where(
        and(
          eq(supportAiTicketJobs.tenantId, tenantId),
          isNotNull(supportAiTicketJobs.paymentChoice),
          sql`coalesce(${supportAiTicketJobs.paymentChoice}->>'expiresAt', '') <= ${now.toISOString()}`,
        ),
      )
      .orderBy(asc(supportAiTicketJobs.updatedAt), asc(supportAiTicketJobs.id))
      .limit(500)
      .for('update', { skipLocked: true });
    await db
      .update(supportAiTicketJobs)
      .set({ paymentChoice: null })
      .where(and(eq(supportAiTicketJobs.tenantId, tenantId), inArray(supportAiTicketJobs.id, due)));
    const oldProofs = db
      .select({ id: supportAiTicketJobs.id })
      .from(supportAiTicketJobs)
      .where(
        and(
          eq(supportAiTicketJobs.tenantId, tenantId),
          sql`jsonb_typeof(${supportAiTicketJobs.paymentDispatchProof}) = 'object'`,
          lte(supportAiTicketJobs.updatedAt, paymentDispatchProofCutoff(now)),
        ),
      )
      .orderBy(asc(supportAiTicketJobs.updatedAt), asc(supportAiTicketJobs.id))
      .limit(500)
      .for('update', { skipLocked: true });
    // SQL NULL means a legacy job. Expired proofs must remain distinguishable from legacy.
    await db
      .update(supportAiTicketJobs)
      .set({ paymentDispatchProof: sql`'null'::jsonb` })
      .where(
        and(eq(supportAiTicketJobs.tenantId, tenantId), inArray(supportAiTicketJobs.id, oldProofs)),
      );
  }

  /** Locks the exact claim after the ticket lock. Read the expiry after the lock waits. */
  async lockAutoClaim(
    scope: ScopeContext,
    job: SupportAiTicketJobRecord,
    tx: TransactionScope,
  ): Promise<Date | null> {
    const [row] = await this.exec(tx)
      .select({ expiresAt: supportAiTicketJobs.claimedUntil })
      .from(supportAiTicketJobs)
      .where(
        and(
          eq(supportAiTicketJobs.tenantId, requireTenantId(scope)),
          eq(supportAiTicketJobs.id, job.id),
          eq(supportAiTicketJobs.state, 'QUEUED'),
          eq(supportAiTicketJobs.attempts, job.attempts),
          job.claimedUntil == null
            ? undefined
            : eq(supportAiTicketJobs.claimedUntil, job.claimedUntil),
          sql`${supportAiTicketJobs.dispatchClaimToken} IS NOT DISTINCT FROM ${job.dispatchClaimToken ?? null}::uuid`,
        ),
      )
      .for('update');
    return row?.expiresAt ?? null;
  }

  /** Inserts a job; false when this message already has one (a redelivery enqueues nothing). */
  async insert(
    scope: ScopeContext,
    job: {
      readonly id: string;
      readonly ticketId: string;
      readonly triggerMessageId: string;
      readonly epoch: number;
      readonly dueAt: Date;
      readonly now: Date;
    },
    tx: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .insert(supportAiTicketJobs)
      .values({
        id: job.id,
        tenantId,
        ticketId: job.ticketId,
        triggerMessageId: job.triggerMessageId,
        epoch: job.epoch,
        idempotencyKey: `ticket-ai:${job.ticketId}:${job.triggerMessageId}`,
        dueAt: job.dueAt,
        createdAt: job.now,
        updatedAt: job.now,
      })
      .onConflictDoNothing()
      .returning({ id: supportAiTicketJobs.id });
    return rows.length > 0;
  }

  async claimNext(
    scope: ScopeContext,
    now: Date,
    leaseUntil: Date,
    tx: TransactionScope,
  ): Promise<SupportAiTicketJobRecord | null> {
    const tenantId = requireTenantId(scope);
    const dispatchClaimToken = await assistantDispatchClaimToken(tx);
    if (dispatchClaimToken === false) return null;
    const db = tx.tx;
    // Serialise claim decisions in the tenant and channel, then read a fresh snapshot.
    // The per-thread lease remains visible even when the claimed job is superseded.
    const [lock] = (
      await db.execute(sql`
      SELECT pg_try_advisory_xact_lock(hashtextextended(${`support-ai-ticket-claim:${tenantId}`}, 0)) AS held
    `)
    ).rows;
    if (lock?.held !== true) return null;
    const live = alias(supportAiTicketJobs, 'live_support_thread_claim');
    const free = and(
      or(
        isNull(supportAiTicketJobs.claimedUntil),
        lte(supportAiTicketJobs.claimedUntil, now),
        // The current tenant slot is exclusive. A different recorded token
        // belongs to a released or expired dispatch, even if its job lease is long.
        dispatchClaimToken === null
          ? undefined
          : ne(supportAiTicketJobs.dispatchClaimToken, dispatchClaimToken),
      ),
      lte(supportAiTicketJobs.dueAt, now),
    );
    const next = db
      .select({ id: supportAiTicketJobs.id })
      .from(supportAiTicketJobs)
      .where(
        and(
          eq(supportAiTicketJobs.tenantId, tenantId),
          eq(supportAiTicketJobs.state, 'QUEUED'),
          free,
          notExists(
            db
              .select({ id: live.id })
              .from(live)
              .where(
                and(
                  eq(live.tenantId, tenantId),
                  eq(live.ticketId, supportAiTicketJobs.ticketId),
                  ne(live.id, supportAiTicketJobs.id),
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
      .orderBy(asc(supportAiTicketJobs.createdAt), asc(supportAiTicketJobs.id))
      .limit(1)
      .for('update', { skipLocked: true });
    const [row] = await db
      .update(supportAiTicketJobs)
      .set({
        claimedUntil: leaseUntil,
        dispatchClaimToken,
        attempts: sql`${supportAiTicketJobs.attempts} + 1`,
        firstClaimedAt: sql`case when ${supportAiTicketJobs.attempts} = 0 then ${now} else ${supportAiTicketJobs.firstClaimedAt} end`,
        updatedAt: now,
      })
      .where(
        and(
          eq(supportAiTicketJobs.tenantId, tenantId),
          // A scalar subquery, evaluated once: the same shape the Business claim uses.
          eq(supportAiTicketJobs.id, sql`(${next})`),
          eq(supportAiTicketJobs.state, 'QUEUED'),
          free,
        ),
      )
      .returning();
    return row === undefined ? null : toJob(row);
  }

  /** A superseded worker releases only the lease it acquired. Active retries stay queued. */
  async releaseFinishedClaim(
    scope: ScopeContext,
    job: SupportAiTicketJobRecord,
    tx: TransactionScope,
  ): Promise<void> {
    if (job.claimedUntil == null) return;
    const tenantId = requireTenantId(scope);
    await tx.tx
      .update(supportAiTicketJobs)
      .set({ claimedUntil: null, dispatchClaimToken: null })
      .where(
        and(
          eq(supportAiTicketJobs.tenantId, tenantId),
          eq(supportAiTicketJobs.id, job.id),
          ne(supportAiTicketJobs.state, 'QUEUED'),
          eq(supportAiTicketJobs.attempts, job.attempts),
          eq(supportAiTicketJobs.claimedUntil, job.claimedUntil),
          sql`${supportAiTicketJobs.dispatchClaimToken} IS NOT DISTINCT FROM ${job.dispatchClaimToken ?? null}::uuid`,
        ),
      );
  }

  async releaseLease(
    scope: ScopeContext,
    job: Pick<SupportAiTicketJobRecord, 'id' | 'attempts' | 'claimedUntil' | 'dispatchClaimToken'>,
    retryAt: Date | null,
    now: Date,
    tx: unknown,
    unusedAttempt = false,
  ): Promise<boolean> {
    if (job.claimedUntil == null) return false;
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .update(supportAiTicketJobs)
      .set({
        claimedUntil: retryAt,
        dispatchClaimToken: null,
        updatedAt: now,
        ...(unusedAttempt ? { attempts: sql`${supportAiTicketJobs.attempts} - 1` } : {}),
      })
      .where(
        and(
          eq(supportAiTicketJobs.tenantId, tenantId),
          eq(supportAiTicketJobs.id, job.id),
          eq(supportAiTicketJobs.state, 'QUEUED'),
          eq(supportAiTicketJobs.claimedUntil, job.claimedUntil),
          sql`${supportAiTicketJobs.dispatchClaimToken} IS NOT DISTINCT FROM ${job.dispatchClaimToken ?? null}::uuid`,
          unusedAttempt
            ? sql`${supportAiTicketJobs.attempts} > 0 AND ${supportAiTicketJobs.claimedUntil} > clock_timestamp()`
            : undefined,
          eq(supportAiTicketJobs.attempts, job.attempts),
        ),
      )
      .returning({ id: supportAiTicketJobs.id });
    return rows.length > 0;
  }

  /** The job's one transition out of QUEUED; false when it already left (replaced, finished). */
  async finish(
    scope: ScopeContext,
    id: string,
    result: SupportAiTicketJobResult,
    tx: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const decision = result.decision ?? null;
    const rows = await this.exec(tx)
      .update(supportAiTicketJobs)
      .set({
        state: 'DONE',
        outcome: result.outcome,
        claimedUntil:
          result.outcome === 'dropped_coalesced' ? supportAiTicketJobs.claimedUntil : null,
        dispatchClaimToken:
          result.outcome === 'dropped_coalesced' ? supportAiTicketJobs.dispatchClaimToken : null,
        decision: decision?.decision ?? null,
        decidedAt: decision === null ? null : result.now,
        topic: decision?.topic ?? null,
        confidence: decision?.confidence ?? null,
        provider: result.provider ?? null,
        model: result.model ?? null,
        handoffReason: result.handoffReason ?? null,
        budgetHandoffReason: result.budgetHandoffReason ?? null,
        failureClass: result.failureClass ?? null,
        toolAction: result.toolAction ?? null,
        replyMessageId: result.replyMessageId ?? null,
        incidentSnapshot: result.incidentSnapshot ?? null,
        knowledgeVersions: result.knowledgeVersions ?? null,
        knowledgeCited: result.knowledgeCited ?? null,
        paymentChoice: result.paymentChoice ?? null,
        paymentDispatchProof: result.paymentDispatchProof ?? null,
        updatedAt: result.now,
      })
      .where(
        and(
          eq(supportAiTicketJobs.tenantId, tenantId),
          eq(supportAiTicketJobs.id, id),
          eq(supportAiTicketJobs.state, 'QUEUED'),
          result.expectedAttempt === undefined
            ? undefined
            : and(
                eq(supportAiTicketJobs.attempts, result.expectedAttempt),
                sql`${supportAiTicketJobs.dispatchClaimToken} IS NOT DISTINCT FROM ${result.expectedDispatchClaimToken ?? null}::uuid`,
                result.expectedClaimedUntil == null
                  ? undefined
                  : eq(supportAiTicketJobs.claimedUntil, result.expectedClaimedUntil),
                sql`${supportAiTicketJobs.claimedUntil} > statement_timestamp()`,
              ),
        ),
      )
      .returning({ id: supportAiTicketJobs.id });
    return rows.length > 0;
  }

  // --- the epoch's counts: read by NEXA from its own rows, never from the model ---------

  /** This epoch's finished jobs, newest first. */
  async epochJobs(
    scope: ScopeContext,
    input: { readonly ticketId: string; readonly epoch: number },
    tx?: unknown,
  ): Promise<
    readonly {
      readonly outcome: string;
      readonly decision: string | null;
      readonly topic: string | null;
      readonly toolAction: string | null;
      readonly createdAt: Date;
    }[]
  > {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .select({
        outcome: supportAiTicketJobs.outcome,
        decision: supportAiTicketJobs.decision,
        topic: supportAiTicketJobs.topic,
        toolAction: supportAiTicketJobs.toolAction,
        createdAt: supportAiTicketJobs.createdAt,
      })
      .from(supportAiTicketJobs)
      .where(
        and(
          eq(supportAiTicketJobs.tenantId, tenantId),
          eq(supportAiTicketJobs.ticketId, input.ticketId),
          eq(supportAiTicketJobs.epoch, input.epoch),
          eq(supportAiTicketJobs.state, 'DONE'),
        ),
      )
      .orderBy(desc(supportAiTicketJobs.createdAt), desc(supportAiTicketJobs.id));
    return rows.map((row) => ({ ...row, outcome: row.outcome ?? '' }));
  }

  async notificationJob(
    scope: ScopeContext,
    ticketId: string,
    jobId: string,
    messageId: string,
    tx: unknown,
  ) {
    const tenantId = requireTenantId(scope);
    const db = this.exec(tx);
    const source = alias(ticketMessages, 'assistant_reply_source');
    const newer = alias(ticketMessages, 'newer_ticket_turn');
    const [row] = await db
      .select({
        epoch: supportAiTicketJobs.epoch,
        outcome: supportAiTicketJobs.outcome,
        topic: supportAiTicketJobs.topic,
        provider: supportAiTicketJobs.provider,
        toolAction: supportAiTicketJobs.toolAction,
        triggerMessageId: supportAiTicketJobs.triggerMessageId,
        incidentSnapshot: supportAiTicketJobs.incidentSnapshot,
        knowledgeVersions: supportAiTicketJobs.knowledgeVersions,
        paymentChoice: supportAiTicketJobs.paymentChoice,
        paymentDispatchProof: supportAiTicketJobs.paymentDispatchProof,
        updatedAt: supportAiTicketJobs.updatedAt,
        paymentDispatchSqlNull: sql<boolean>`${supportAiTicketJobs.paymentDispatchProof} IS NULL`,
      })
      .from(supportAiTicketJobs)
      .innerJoin(
        ticketMessages,
        and(
          eq(ticketMessages.tenantId, supportAiTicketJobs.tenantId),
          eq(ticketMessages.ticketId, supportAiTicketJobs.ticketId),
          eq(ticketMessages.id, supportAiTicketJobs.replyMessageId),
        ),
      )
      .innerJoin(
        source,
        and(
          eq(source.tenantId, ticketMessages.tenantId),
          eq(source.ticketId, ticketMessages.ticketId),
          eq(source.id, supportAiTicketJobs.triggerMessageId),
          eq(source.senderType, 'CUSTOMER'),
          lt(source.seq, ticketMessages.seq),
        ),
      )
      .where(
        and(
          eq(supportAiTicketJobs.tenantId, tenantId),
          eq(supportAiTicketJobs.ticketId, ticketId),
          eq(supportAiTicketJobs.id, jobId),
          eq(supportAiTicketJobs.replyMessageId, messageId),
          eq(ticketMessages.senderType, 'AI'),
          // The job's owned source and reply must be the final two messages under the
          // ticket lock. A later customer question cannot receive the previous queued answer.
          notExists(
            db
              .select({ id: newer.id })
              .from(newer)
              .where(
                and(
                  eq(newer.tenantId, source.tenantId),
                  eq(newer.ticketId, source.ticketId),
                  gt(newer.seq, source.seq),
                  ne(newer.id, messageId),
                ),
              ),
          ),
        ),
      )
      .limit(1);
    return row ?? null;
  }

  /** The time of the trigger message of the epoch's first job: where the AI's part began. */
  async epochStartedAt(
    scope: ScopeContext,
    input: { readonly ticketId: string; readonly epoch: number },
    tx?: unknown,
  ): Promise<Date | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await this.exec(tx)
      .select({ at: sql<Date | null>`min(${ticketMessages.createdAt})` })
      .from(supportAiTicketJobs)
      .innerJoin(
        ticketMessages,
        and(
          eq(ticketMessages.tenantId, supportAiTicketJobs.tenantId),
          eq(ticketMessages.id, supportAiTicketJobs.triggerMessageId),
        ),
      )
      .where(
        and(
          eq(supportAiTicketJobs.tenantId, tenantId),
          eq(supportAiTicketJobs.ticketId, input.ticketId),
          eq(supportAiTicketJobs.epoch, input.epoch),
        ),
      );
    return row?.at == null ? null : new Date(row.at);
  }

  /** Automatic replies this ticket got since `since` (the loop guard's hourly window). */
  async repliesSince(
    scope: ScopeContext,
    ticketId: string,
    since: Date,
    tx?: unknown,
  ): Promise<number> {
    const tenantId = requireTenantId(scope);
    const [row] = await this.exec(tx)
      .select({ n: sql<number>`count(*)::int` })
      .from(supportAiTicketJobs)
      .where(
        and(
          eq(supportAiTicketJobs.tenantId, tenantId),
          eq(supportAiTicketJobs.ticketId, ticketId),
          eq(supportAiTicketJobs.state, 'DONE'),
          sql`${supportAiTicketJobs.replyMessageId} IS NOT NULL`,
          gte(supportAiTicketJobs.updatedAt, since),
        ),
      );
    return row?.n ?? 0;
  }
}

/** Ticket queue contribution to shared dispatch planning. The enclosing system query supplies the active tenant and lease CTEs. */
export function scheduledTicketWorkByTenant() {
  return sql`
    SELECT tenant_id, min(due_at)
          FROM support_ai_ticket_jobs AS work JOIN active USING (tenant_id)
          LEFT JOIN live_dispatch AS live ON live.scope_key = work.tenant_id::text
          WHERE state = 'QUEUED' AND due_at <= statement_timestamp()
            AND (claimed_until IS NULL OR claimed_until <= statement_timestamp()
              OR (work.dispatch_claim_token IS NOT NULL AND live.claim_token IS DISTINCT FROM work.dispatch_claim_token))
          GROUP BY tenant_id
  `;
}
