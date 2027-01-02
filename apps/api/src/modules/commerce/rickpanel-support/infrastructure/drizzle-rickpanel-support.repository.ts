import { and, asc, desc, eq, gt, inArray, isNull, lte, or, sql, type SQL } from 'drizzle-orm';
import type {
  RickpanelAttachment,
  RickpanelReplyState,
  RickpanelSupportConfig,
  TenantContext,
} from '@nexa/contracts';
import {
  emergencyGrants,
  panels,
  rickpanelSupportConfigs,
  rickpanelTicketDrafts,
  rickpanelTicketMessages,
  rickpanelTickets,
  services,
  supportAiTicketHolds,
  ticketMessages,
  tickets,
} from '../../../../infrastructure/persistence/schema.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';
import type { Database, Executor } from '../../../../infrastructure/persistence/database.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';

export type RickpanelConfigRow = typeof rickpanelSupportConfigs.$inferSelect;
export type RickpanelTicketRow = typeof rickpanelTickets.$inferSelect;
export type RickpanelMessageRow = typeof rickpanelTicketMessages.$inferSelect;
export type RickpanelDraftRow = typeof rickpanelTicketDrafts.$inferSelect;
export type EmergencyGrantRow = typeof emergencyGrants.$inferSelect;

const PAGE = 30;

/** RickPanel's rows in the support workspace. Every query is bound to one store. */
@ScopeBound()
export class DrizzleRickpanelSupportRepository {
  constructor(private readonly db: Database) {}
  private exec(tx?: unknown): Executor {
    return (tx as TransactionScope | undefined)?.tx ?? this.db;
  }

  // --- configuration ---------------------------------------------------------------------

  async config(
    scope: TenantContext,
    panelId: string,
    tx?: unknown,
    lock = false,
  ): Promise<RickpanelConfigRow | null> {
    const query = this.exec(tx)
      .select()
      .from(rickpanelSupportConfigs)
      .where(
        and(
          eq(rickpanelSupportConfigs.tenantId, requireTenantId(scope)),
          eq(rickpanelSupportConfigs.panelId, panelId),
        ),
      );
    const [row] = await (lock ? query.for('update') : query);
    return row ?? null;
  }

  /** The store's RickPanel panels, configured or not. */
  async panels(scope: TenantContext) {
    const tenantId = requireTenantId(scope);
    return this.exec()
      .select({ id: panels.id, name: panels.name, config: rickpanelSupportConfigs })
      .from(panels)
      .leftJoin(
        rickpanelSupportConfigs,
        and(
          eq(rickpanelSupportConfigs.tenantId, panels.tenantId),
          eq(rickpanelSupportConfigs.panelId, panels.id),
        ),
      )
      .where(
        and(
          eq(panels.tenantId, tenantId),
          eq(panels.providerType, 'rickpanel'),
          sql`${panels.archivedAt} IS NULL`,
        ),
      )
      .orderBy(asc(panels.name), asc(panels.id))
      .limit(100);
  }

  async saveConfig(
    scope: TenantContext,
    panelId: string,
    config: RickpanelSupportConfig,
    previous: RickpanelConfigRow | null,
    now: Date,
    tx: TransactionScope,
  ): Promise<void> {
    const starting = config.syncEnabled && previous?.syncEnabled !== true;
    const values = {
      ...config,
      // Turning synchronisation on again starts a new window: what arrived while it was off
      // is history, not a queue of new requests.
      syncFrom: starting ? now : (previous?.syncFrom ?? null),
      readSideEffectAcknowledgedAt: starting
        ? now
        : (previous?.readSideEffectAcknowledgedAt ?? null),
      nextSyncAt: config.syncEnabled ? (starting ? now : (previous?.nextSyncAt ?? now)) : null,
      ...(starting ? { failures: 0, lastError: null } : {}),
      updatedAt: now,
    };
    await this.exec(tx)
      .insert(rickpanelSupportConfigs)
      .values({ tenantId: requireTenantId(scope), panelId, ...values })
      .onConflictDoUpdate({
        target: [rickpanelSupportConfigs.tenantId, rickpanelSupportConfigs.panelId],
        set: { ...values, version: sql`${rickpanelSupportConfigs.version} + 1` },
      });
  }

  /** One due panel, leased. A store with nothing enabled answers from a partial index. */
  async claimSync(
    scope: TenantContext,
    now: Date,
    until: Date,
    tx: TransactionScope,
  ): Promise<RickpanelConfigRow | null> {
    const due = and(
      eq(rickpanelSupportConfigs.tenantId, requireTenantId(scope)),
      eq(rickpanelSupportConfigs.syncEnabled, true),
      lte(rickpanelSupportConfigs.nextSyncAt, now),
      or(
        sql`${rickpanelSupportConfigs.claimedUntil} IS NULL`,
        lte(rickpanelSupportConfigs.claimedUntil, now),
      ),
    );
    const [row] = await this.exec(tx)
      .select()
      .from(rickpanelSupportConfigs)
      .where(due)
      .orderBy(asc(rickpanelSupportConfigs.nextSyncAt))
      .limit(1)
      .for('update', { skipLocked: true });
    if (row === undefined) return null;
    await this.exec(tx)
      .update(rickpanelSupportConfigs)
      .set({ claimedUntil: until })
      .where(
        and(
          eq(rickpanelSupportConfigs.tenantId, row.tenantId),
          eq(rickpanelSupportConfigs.panelId, row.panelId),
        ),
      );
    return row;
  }

  async finishSync(
    scope: TenantContext,
    panelId: string,
    claimedUntil: Date,
    set: {
      readonly nextSyncAt: Date;
      readonly failures: number;
      readonly lastError: string | null;
      readonly lastSyncAt?: Date;
    },
    tx: TransactionScope,
  ): Promise<void> {
    await this.exec(tx)
      .update(rickpanelSupportConfigs)
      .set({ ...set, claimedUntil: null })
      .where(
        and(
          eq(rickpanelSupportConfigs.tenantId, requireTenantId(scope)),
          eq(rickpanelSupportConfigs.panelId, panelId),
          eq(rickpanelSupportConfigs.claimedUntil, claimedUntil),
          eq(rickpanelSupportConfigs.syncEnabled, true),
        ),
      );
  }

  // --- tickets ---------------------------------------------------------------------------

  /** What NEXA already holds of this panel, by remote id, with how many messages it has. */
  async known(scope: TenantContext, panelId: string, remoteIds: readonly number[]) {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec()
      .select({
        ticket: rickpanelTickets,
        // Keep the outer relation explicit. Drizzle removes column qualifiers in a
        // single-table projection, where an unqualified id would name the inner message.
        messages: sql<number>`(SELECT count(*)::int FROM rickpanel_ticket_messages m
          WHERE m.tenant_id=rickpanel_tickets.tenant_id AND m.rickpanel_ticket_id=rickpanel_tickets.id AND m.remote_id IS NOT NULL)`,
        /** A send whose answer was lost is settled by reading the ticket, for an hour at most. */
        uncertain: sql<boolean>`EXISTS (SELECT 1 FROM rickpanel_ticket_messages m
          WHERE m.tenant_id=rickpanel_tickets.tenant_id AND m.rickpanel_ticket_id=rickpanel_tickets.id
            AND m.state='UNKNOWN' AND m.updated_at > now() - interval '1 hour')`,
      })
      .from(rickpanelTickets)
      .where(
        and(
          eq(rickpanelTickets.tenantId, tenantId),
          eq(rickpanelTickets.panelId, panelId),
          remoteIds.length === 0
            ? eq(rickpanelTickets.status, 'open')
            : or(
                inArray(rickpanelTickets.remoteId, [...remoteIds]),
                eq(rickpanelTickets.status, 'open'),
              ),
        ),
      )
      .limit(2_000);
    return new Map(rows.map((row) => [row.ticket.remoteId, row]));
  }

  async upsertTicket(
    scope: TenantContext,
    input: {
      readonly id: string;
      readonly panelId: string;
      readonly remoteId: number;
      readonly subject: string;
      readonly username: string | null;
      readonly status: 'open' | 'closed';
      readonly remoteUpdatedAt: Date;
      readonly now: Date;
    },
    tx: TransactionScope,
  ): Promise<RickpanelTicketRow> {
    const { id, now, ...values } = input;
    await this.exec(tx)
      .insert(rickpanelTickets)
      .values({
        id,
        tenantId: requireTenantId(scope),
        ...values,
        identity: 'UNLINKED',
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing();
    const [row] = await this.exec(tx)
      .select()
      .from(rickpanelTickets)
      .where(
        and(
          eq(rickpanelTickets.tenantId, requireTenantId(scope)),
          eq(rickpanelTickets.panelId, input.panelId),
          eq(rickpanelTickets.remoteId, input.remoteId),
        ),
      )
      .for('no key update');
    if (row === undefined) throw new Error('The remote ticket row was not written.');
    return row;
  }

  async patchTicket(
    scope: TenantContext,
    id: string,
    set: Partial<Omit<typeof rickpanelTickets.$inferInsert, 'id' | 'tenantId' | 'panelId'>> & {
      readonly updatedAt: Date;
    },
    tx: TransactionScope,
  ): Promise<void> {
    await this.exec(tx)
      .update(rickpanelTickets)
      .set(set)
      .where(
        and(eq(rickpanelTickets.tenantId, requireTenantId(scope)), eq(rickpanelTickets.id, id)),
      );
  }

  /** `NO KEY UPDATE`: a reply being written may still reference the row while it is held. */
  async ticket(
    scope: TenantContext,
    id: string,
    tx?: unknown,
    lock = false,
  ): Promise<RickpanelTicketRow | null> {
    const query = this.exec(tx)
      .select()
      .from(rickpanelTickets)
      .where(
        and(eq(rickpanelTickets.tenantId, requireTenantId(scope)), eq(rickpanelTickets.id, id)),
      );
    const [row] = await (lock ? query.for('no key update') : query);
    return row ?? null;
  }

  async byNexaTicket(
    scope: TenantContext,
    ticketId: string,
    tx?: unknown,
  ): Promise<RickpanelTicketRow | null> {
    const [row] = await this.exec(tx)
      .select()
      .from(rickpanelTickets)
      .where(
        and(
          eq(rickpanelTickets.tenantId, requireTenantId(scope)),
          eq(rickpanelTickets.ticketId, ticketId),
        ),
      );
    return row ?? null;
  }

  /**
   * Where an answer in this NEXA ticket belongs: on RickPanel when the customer's newest
   * message came from there, otherwise nowhere but the ordinary bot lane.
   */
  async routeOf(
    scope: TenantContext,
    ticketId: string,
    tx: TransactionScope,
  ): Promise<{ readonly row: RickpanelTicketRow; readonly linked: boolean } | null> {
    const [newest] = await this.exec(tx)
      .select({ key: ticketMessages.idempotencyKey })
      .from(ticketMessages)
      .where(
        and(
          eq(ticketMessages.tenantId, requireTenantId(scope)),
          eq(ticketMessages.ticketId, ticketId),
          eq(ticketMessages.senderType, 'CUSTOMER'),
        ),
      )
      .orderBy(desc(ticketMessages.seq))
      .limit(1);
    const id = /^rickpanel:([0-9a-f-]{36}):/u.exec(newest?.key ?? '')?.[1];
    if (id === undefined) return null;
    const row = await this.ticket(scope, id, tx);
    return row === null ? null : { row, linked: row.ticketId === ticketId };
  }

  async inbox(
    scope: TenantContext,
    filter: {
      readonly status?: 'open' | 'closed' | 'waiting' | 'attention' | undefined;
      readonly panelId?: string | undefined;
      readonly search?: string | undefined;
      readonly id?: string;
      readonly before?: { readonly at: Date; readonly id: string } | undefined;
    },
  ) {
    const tenantId = requireTenantId(scope);
    const failed = sql<number>`(SELECT count(*)::int FROM rickpanel_ticket_messages m
      WHERE m.tenant_id=${rickpanelTickets.tenantId} AND m.rickpanel_ticket_id=${rickpanelTickets.id}
        AND m.state IN ('FAILED','UNKNOWN'))`;
    const where: (SQL | undefined)[] = [eq(rickpanelTickets.tenantId, tenantId)];
    if (filter.id !== undefined) where.push(eq(rickpanelTickets.id, filter.id));
    if (filter.panelId !== undefined) where.push(eq(rickpanelTickets.panelId, filter.panelId));
    if (filter.status === 'open' || filter.status === 'closed')
      where.push(eq(rickpanelTickets.status, filter.status));
    if (filter.status === 'waiting')
      where.push(eq(rickpanelTickets.status, 'open'), eq(rickpanelTickets.lastSender, 'CUSTOMER'));
    if (filter.status === 'attention')
      where.push(
        or(
          sql`${rickpanelTickets.identity} <> 'VERIFIED'`,
          sql`${rickpanelTickets.syncError} IS NOT NULL`,
          eq(rickpanelTickets.status, 'unavailable'),
          sql`${failed} > 0`,
        ),
      );
    if (filter.search !== undefined && filter.search !== '') {
      const like = `%${filter.search.replace(/[\\%_]/gu, (c) => '\\' + c)}%`;
      where.push(
        or(
          sql`${rickpanelTickets.subject} ILIKE ${like}`,
          sql`${rickpanelTickets.username} ILIKE ${like}`,
          sql`${rickpanelTickets.remoteId}::text = ${filter.search}`,
        ),
      );
    }
    if (filter.before !== undefined)
      where.push(
        sql`(${rickpanelTickets.remoteUpdatedAt}, ${rickpanelTickets.id}) < (${filter.before.at}, ${filter.before.id}::uuid)`,
      );
    return this.exec()
      .select({
        row: rickpanelTickets,
        panelName: panels.name,
        ticketNumber: tickets.number,
        assignedAdminId: tickets.assignedAdminId,
        hold: supportAiTicketHolds.state,
        automatic: rickpanelSupportConfigs.autoReplyEnabled,
        assist: rickpanelSupportConfigs.assistEnabled,
        emergency: rickpanelSupportConfigs.emergencyMode,
        failed,
      })
      .from(rickpanelTickets)
      .innerJoin(
        panels,
        and(
          eq(panels.tenantId, rickpanelTickets.tenantId),
          eq(panels.id, rickpanelTickets.panelId),
        ),
      )
      .leftJoin(
        rickpanelSupportConfigs,
        and(
          eq(rickpanelSupportConfigs.tenantId, rickpanelTickets.tenantId),
          eq(rickpanelSupportConfigs.panelId, rickpanelTickets.panelId),
        ),
      )
      .leftJoin(
        tickets,
        and(
          eq(tickets.tenantId, rickpanelTickets.tenantId),
          eq(tickets.id, rickpanelTickets.ticketId),
        ),
      )
      .leftJoin(
        supportAiTicketHolds,
        and(
          eq(supportAiTicketHolds.tenantId, rickpanelTickets.tenantId),
          eq(supportAiTicketHolds.ticketId, rickpanelTickets.ticketId),
        ),
      )
      .where(and(...where))
      .orderBy(desc(rickpanelTickets.remoteUpdatedAt), desc(rickpanelTickets.id))
      .limit(PAGE + 1);
  }

  static readonly page = PAGE;

  /** Live services on this panel with exactly this account name. Two is already ambiguous. */
  async servicesNamed(scope: TenantContext, panelId: string, username: string, tx?: unknown) {
    return this.exec(tx)
      .select({
        id: services.id,
        customerId: services.customerId,
        subscriptionUrl: services.subscriptionUrl,
        missingOnPanelAt: services.missingOnPanelAt,
      })
      .from(services)
      .where(
        and(
          eq(services.tenantId, requireTenantId(scope)),
          eq(services.panelId, panelId),
          sql`lower(${services.providerUsername}) = lower(${username})`,
          sql`${services.state} <> 'TERMINATED'`,
        ),
      )
      .limit(2);
  }

  async service(scope: TenantContext, id: string, tx?: unknown) {
    const [row] = await this.exec(tx)
      .select({
        id: services.id,
        customerId: services.customerId,
        panelId: services.panelId,
        username: services.providerUsername,
        missingOnPanelAt: services.missingOnPanelAt,
        subscriptionUrl: services.subscriptionUrl,
        state: services.state,
      })
      .from(services)
      .where(and(eq(services.tenantId, requireTenantId(scope)), eq(services.id, id)));
    return row ?? null;
  }

  // --- messages --------------------------------------------------------------------------

  async messages(
    scope: TenantContext,
    ticketId: string,
    tx?: unknown,
  ): Promise<RickpanelMessageRow[]> {
    const rows = await this.exec(tx)
      .select()
      .from(rickpanelTicketMessages)
      .where(
        and(
          eq(rickpanelTicketMessages.tenantId, requireTenantId(scope)),
          eq(rickpanelTicketMessages.rickpanelTicketId, ticketId),
        ),
      )
      .orderBy(desc(rickpanelTicketMessages.createdAt), desc(rickpanelTicketMessages.id))
      .limit(500);
    return rows.reverse();
  }

  async addRemoteMessage(
    scope: TenantContext,
    input: {
      readonly id: string;
      readonly ticketId: string;
      readonly remoteId: number;
      readonly sender: 'CUSTOMER' | 'STAFF';
      readonly body: string;
      readonly attachments: readonly RickpanelAttachment[];
      readonly at: Date;
      readonly now: Date;
    },
    tx: TransactionScope,
  ): Promise<void> {
    await this.exec(tx)
      .insert(rickpanelTicketMessages)
      .values({
        id: input.id,
        tenantId: requireTenantId(scope),
        rickpanelTicketId: input.ticketId,
        remoteId: input.remoteId,
        sender: input.sender,
        body: input.body,
        attachments: input.attachments,
        createdAt: input.at,
        updatedAt: input.now,
      })
      .onConflictDoNothing();
  }

  async queueReply(
    scope: TenantContext,
    input: {
      readonly id: string;
      readonly ticketId: string;
      readonly sender: 'STAFF' | 'ASSISTANT';
      readonly body: string;
      readonly attachments?: readonly RickpanelAttachment[];
      readonly ticketMessageId: string | null;
      readonly adminId: string | null;
      readonly idempotencyKey: string;
      readonly now: Date;
    },
    tx: TransactionScope,
  ): Promise<boolean> {
    const inserted = await this.exec(tx)
      .insert(rickpanelTicketMessages)
      .values({
        id: input.id,
        tenantId: requireTenantId(scope),
        rickpanelTicketId: input.ticketId,
        sender: input.sender,
        body: input.body,
        attachments: input.attachments ?? [],
        ticketMessageId: input.ticketMessageId,
        state: 'PENDING',
        createdByAdminId: input.adminId,
        nextAttemptAt: input.now,
        idempotencyKey: input.idempotencyKey,
        createdAt: input.now,
        updatedAt: input.now,
      })
      .onConflictDoNothing()
      .returning({ id: rickpanelTicketMessages.id });
    return inserted.length === 1;
  }

  async replyByKey(scope: TenantContext, key: string, tx?: unknown) {
    const [row] = await this.exec(tx)
      .select()
      .from(rickpanelTicketMessages)
      .where(
        and(
          eq(rickpanelTicketMessages.tenantId, requireTenantId(scope)),
          eq(rickpanelTicketMessages.idempotencyKey, key),
        ),
      );
    return row ?? null;
  }

  /**
   * The oldest due reply whose ticket has nothing older still leaving, so one conversation
   * keeps its order and a stuck one never blocks another.
   */
  async claimReply(
    scope: TenantContext,
    now: Date,
    tx: TransactionScope,
  ): Promise<RickpanelMessageRow | null> {
    const [row] = await this.exec(tx)
      .select()
      .from(rickpanelTicketMessages)
      .where(
        and(
          eq(rickpanelTicketMessages.tenantId, requireTenantId(scope)),
          eq(rickpanelTicketMessages.state, 'PENDING'),
          lte(rickpanelTicketMessages.nextAttemptAt, now),
          sql`NOT EXISTS (SELECT 1 FROM rickpanel_ticket_messages o
            WHERE o.tenant_id=${rickpanelTicketMessages.tenantId}
              AND o.rickpanel_ticket_id=${rickpanelTicketMessages.rickpanelTicketId}
              AND o.state IN ('PENDING','SENDING')
              AND (o.created_at, o.id) < (${rickpanelTicketMessages.createdAt}, ${rickpanelTicketMessages.id}))`,
        ),
      )
      .orderBy(asc(rickpanelTicketMessages.nextAttemptAt), asc(rickpanelTicketMessages.id))
      .limit(1)
      .for('update', { skipLocked: true });
    return row ?? null;
  }

  async settleMessage(
    scope: TenantContext,
    id: string,
    from: readonly RickpanelReplyState[],
    set: {
      readonly state: RickpanelReplyState;
      readonly remoteId?: number | null;
      readonly attempts?: number;
      readonly nextAttemptAt?: Date | null;
      readonly claimedUntil?: Date | null;
      readonly failureCode?: string | null;
      readonly ticketMessageId?: string;
      readonly updatedAt: Date;
    },
    tx: TransactionScope,
  ): Promise<boolean> {
    const rows = await this.exec(tx)
      .update(rickpanelTicketMessages)
      .set(set)
      .where(
        and(
          eq(rickpanelTicketMessages.tenantId, requireTenantId(scope)),
          eq(rickpanelTicketMessages.id, id),
          inArray(rickpanelTicketMessages.state, [...from]),
        ),
      )
      .returning({ id: rickpanelTicketMessages.id });
    return rows.length === 1;
  }

  async mirrored(
    scope: TenantContext,
    id: string,
    ticketMessageId: string,
    now: Date,
    tx: TransactionScope,
  ): Promise<void> {
    await this.exec(tx)
      .update(rickpanelTicketMessages)
      .set({ ticketMessageId, updatedAt: now })
      .where(
        and(
          eq(rickpanelTicketMessages.tenantId, requireTenantId(scope)),
          eq(rickpanelTicketMessages.id, id),
        ),
      );
  }

  /** A send whose process died may have reached the panel. It is never sent again. */
  async expireSending(scope: TenantContext, now: Date, tx: TransactionScope): Promise<void> {
    await this.exec(tx)
      .update(rickpanelTicketMessages)
      .set({ state: 'UNKNOWN', claimedUntil: null, failureCode: 'INTERRUPTED', updatedAt: now })
      .where(
        and(
          eq(rickpanelTicketMessages.tenantId, requireTenantId(scope)),
          eq(rickpanelTicketMessages.state, 'SENDING'),
          lte(rickpanelTicketMessages.claimedUntil, now),
        ),
      );
  }

  /** Withdraw automatic replies on takeover and all pending replies on a changed identity. */
  async dropReplies(
    scope: TenantContext,
    ticketId: string,
    reason: string,
    now: Date,
    tx: TransactionScope,
  ): Promise<number> {
    const rows = await this.exec(tx)
      .update(rickpanelTicketMessages)
      .set({ state: 'DROPPED', failureCode: reason, nextAttemptAt: null, updatedAt: now })
      .where(
        and(
          eq(rickpanelTicketMessages.tenantId, requireTenantId(scope)),
          eq(rickpanelTicketMessages.rickpanelTicketId, ticketId),
          reason === 'IDENTITY' ? undefined : eq(rickpanelTicketMessages.sender, 'ASSISTANT'),
          eq(rickpanelTicketMessages.state, 'PENDING'),
        ),
      )
      .returning({ id: rickpanelTicketMessages.id });
    return rows.length;
  }

  // --- drafts ----------------------------------------------------------------------------

  async draft(scope: TenantContext, ticketId: string, tx?: unknown) {
    const [row] = await this.exec(tx)
      .select()
      .from(rickpanelTicketDrafts)
      .where(
        and(
          eq(rickpanelTicketDrafts.tenantId, requireTenantId(scope)),
          eq(rickpanelTicketDrafts.rickpanelTicketId, ticketId),
        ),
      );
    return row ?? null;
  }

  async requestDraft(
    scope: TenantContext,
    input: {
      readonly ticketId: string;
      readonly sourceMessageId: string;
      readonly adminId: string;
      readonly now: Date;
    },
    tx: TransactionScope,
  ): Promise<void> {
    const values = {
      state: 'QUEUED',
      body: null,
      sourceMessageId: input.sourceMessageId,
      requestedByAdminId: input.adminId,
      failureCode: null,
      claimedUntil: null,
      requestedAt: input.now,
      updatedAt: input.now,
    };
    await this.exec(tx)
      .insert(rickpanelTicketDrafts)
      .values({ tenantId: requireTenantId(scope), rickpanelTicketId: input.ticketId, ...values })
      .onConflictDoUpdate({
        target: [rickpanelTicketDrafts.tenantId, rickpanelTicketDrafts.rickpanelTicketId],
        set: values,
      });
  }

  async claimDraft(
    scope: TenantContext,
    now: Date,
    until: Date,
    tx: TransactionScope,
  ): Promise<RickpanelDraftRow | null> {
    const [row] = await this.exec(tx)
      .select()
      .from(rickpanelTicketDrafts)
      .where(
        and(
          eq(rickpanelTicketDrafts.tenantId, requireTenantId(scope)),
          eq(rickpanelTicketDrafts.state, 'QUEUED'),
          or(
            sql`${rickpanelTicketDrafts.claimedUntil} IS NULL`,
            lte(rickpanelTicketDrafts.claimedUntil, now),
          ),
        ),
      )
      .orderBy(asc(rickpanelTicketDrafts.requestedAt))
      .limit(1)
      .for('update', { skipLocked: true });
    if (row === undefined) return null;
    await this.exec(tx)
      .update(rickpanelTicketDrafts)
      .set({ claimedUntil: until })
      .where(
        and(
          eq(rickpanelTicketDrafts.tenantId, row.tenantId),
          eq(rickpanelTicketDrafts.rickpanelTicketId, row.rickpanelTicketId),
        ),
      );
    return row;
  }

  async settleDraft(
    scope: TenantContext,
    draft: RickpanelDraftRow,
    set: {
      readonly state: 'READY' | 'FAILED';
      readonly body: string | null;
      readonly failureCode: string | null;
      readonly now: Date;
    },
    tx: TransactionScope,
  ): Promise<void> {
    await this.exec(tx)
      .update(rickpanelTicketDrafts)
      .set({
        state: set.state,
        body: set.body,
        failureCode: set.failureCode,
        claimedUntil: null,
        updatedAt: set.now,
      })
      .where(
        and(
          eq(rickpanelTicketDrafts.tenantId, requireTenantId(scope)),
          eq(rickpanelTicketDrafts.rickpanelTicketId, draft.rickpanelTicketId),
          eq(rickpanelTicketDrafts.state, 'QUEUED'),
          eq(rickpanelTicketDrafts.requestedAt, draft.requestedAt),
        ),
      );
  }

  // --- emergency recharge ----------------------------------------------------------------

  /** Serialises every grant decision of one service, in every process and channel. */
  async lockGrant(scope: TenantContext, serviceId: string, tx: TransactionScope): Promise<void> {
    await this.exec(tx).execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${'emergency:' + requireTenantId(scope) + ':' + serviceId}, 0))`,
    );
  }

  async grants(
    scope: TenantContext,
    serviceId: string,
    tx?: unknown,
  ): Promise<EmergencyGrantRow[]> {
    return this.exec(tx)
      .select()
      .from(emergencyGrants)
      .where(
        and(
          eq(emergencyGrants.tenantId, requireTenantId(scope)),
          eq(emergencyGrants.serviceId, serviceId),
        ),
      )
      .orderBy(desc(emergencyGrants.requestedAt))
      .limit(20);
  }

  async openGrant(
    scope: TenantContext,
    input: Omit<typeof emergencyGrants.$inferInsert, 'tenantId' | 'state'>,
    tx: TransactionScope,
  ): Promise<boolean> {
    const rows = await this.exec(tx)
      .insert(emergencyGrants)
      .values({ ...input, tenantId: requireTenantId(scope), state: 'REQUESTED' })
      // A request the panel certainly did not carry out spent nothing, so it may be asked
      // again. A confirmed, used or uncertain one holds this period for good.
      .onConflictDoUpdate({
        target: [
          emergencyGrants.tenantId,
          emergencyGrants.serviceId,
          emergencyGrants.entitlementKey,
        ],
        set: { ...input, state: 'REQUESTED', resultCode: null, settledAt: null, toldAt: null },
        setWhere: sql`${emergencyGrants.state}='DENIED' AND ${emergencyGrants.resultCode} IN ('RATE_LIMITED','UNAVAILABLE','REFUSED')`,
      })
      .returning({ id: emergencyGrants.id });
    return rows.length === 1;
  }

  async settleGrant(
    scope: TenantContext,
    id: string,
    state: 'CONFIRMED' | 'DENIED' | 'UNCERTAIN',
    resultCode: string,
    now: Date,
    tx: TransactionScope,
  ): Promise<void> {
    await this.exec(tx)
      .update(emergencyGrants)
      .set({ state, resultCode, settledAt: now })
      .where(
        and(
          eq(emergencyGrants.tenantId, requireTenantId(scope)),
          eq(emergencyGrants.id, id),
          inArray(emergencyGrants.state, ['REQUESTED', 'UNCERTAIN']),
        ),
      );
  }

  /** A grant the assistant spent in this conversation and never managed to say. */
  async untoldGrant(
    scope: TenantContext,
    input: {
      readonly customerId: string;
      readonly serviceId: string;
      readonly panelId: string;
      readonly entitlementKey: string;
      readonly channel: string;
      readonly threadId: string;
      readonly since: Date;
    },
  ): Promise<{
    readonly id: string;
    readonly undeliveredTicketMessageIds: readonly string[];
  } | null> {
    const [row] = await this.exec()
      .select({
        id: emergencyGrants.id,
        undeliveredTicketMessageIds: sql<string[]>`ARRAY(
          SELECT m.ticket_message_id FROM rickpanel_ticket_messages m
            JOIN rickpanel_tickets k ON k.tenant_id=m.tenant_id AND k.id=m.rickpanel_ticket_id
           WHERE emergency_grants.channel='TICKET'
             AND k.tenant_id=emergency_grants.tenant_id AND k.ticket_id=emergency_grants.thread_id
             AND m.sender='ASSISTANT' AND m.state IN ('DROPPED','FAILED')
             AND m.ticket_message_id IS NOT NULL
             AND m.created_at BETWEEN emergency_grants.requested_at AND emergency_grants.told_at)`,
      })
      .from(emergencyGrants)
      .where(
        and(
          eq(emergencyGrants.tenantId, requireTenantId(scope)),
          eq(emergencyGrants.customerId, input.customerId),
          eq(emergencyGrants.serviceId, input.serviceId),
          eq(emergencyGrants.panelId, input.panelId),
          eq(emergencyGrants.entitlementKey, input.entitlementKey),
          eq(emergencyGrants.channel, input.channel),
          eq(emergencyGrants.threadId, input.threadId),
          eq(emergencyGrants.actorKind, 'SYSTEM'),
          eq(emergencyGrants.state, 'CONFIRMED'),
          gt(emergencyGrants.requestedAt, input.since),
          // Stored for delivery is not told: a newer message may have withdrawn it on the way.
          or(
            isNull(emergencyGrants.toldAt),
            sql`(${emergencyGrants.channel}='BUSINESS' AND NOT EXISTS (
              SELECT 1 FROM business_outbound_messages o
               WHERE o.tenant_id=${emergencyGrants.tenantId} AND o.conversation_id=${emergencyGrants.threadId}
                 AND o.created_at >= ${emergencyGrants.toldAt} - interval '10 seconds'
                 AND o.state NOT IN ('SUPERSEDED','FAILED')))`,
            // Only the most recent attempt to deliver this notice counts. A successful
            // second notice must supersede a failed one even in the same short window.
            sql`(${emergencyGrants.channel}='TICKET' AND (
              SELECT m.state FROM rickpanel_ticket_messages m
                JOIN rickpanel_tickets k ON k.tenant_id=m.tenant_id AND k.id=m.rickpanel_ticket_id
               WHERE k.tenant_id=${emergencyGrants.tenantId} AND k.ticket_id=${emergencyGrants.threadId}
                 AND m.sender='ASSISTANT'
                 AND m.created_at BETWEEN ${emergencyGrants.toldAt} - interval '10 seconds' AND ${emergencyGrants.toldAt}
               ORDER BY m.created_at DESC, m.id DESC LIMIT 1) IN ('DROPPED','FAILED'))`,
          ),
        ),
      )
      .orderBy(desc(emergencyGrants.requestedAt))
      .limit(1);
    return row ?? null;
  }

  async grantTold(
    scope: TenantContext,
    input: { readonly customerId: string; readonly threadId: string; readonly since: Date },
    now: Date,
    tx?: unknown,
  ): Promise<void> {
    await this.exec(tx)
      .update(emergencyGrants)
      .set({ toldAt: now })
      .where(
        and(
          eq(emergencyGrants.tenantId, requireTenantId(scope)),
          eq(emergencyGrants.customerId, input.customerId),
          eq(emergencyGrants.threadId, input.threadId),
          eq(emergencyGrants.state, 'CONFIRMED'),
          gt(emergencyGrants.requestedAt, input.since),
        ),
      );
  }

  /** The customer's live services on panels whose owner allowed the automatic recharge. */
  async automaticEmergencyServices(scope: TenantContext, customerId: string) {
    const tenantId = requireTenantId(scope);
    return this.exec()
      .select({
        id: services.id,
        others: sql<number>`(SELECT count(*)::int FROM services o WHERE o.tenant_id=${services.tenantId}
          AND o.customer_id=${services.customerId} AND o.state <> 'TERMINATED' AND o.id <> ${services.id})`,
      })
      .from(rickpanelSupportConfigs)
      .innerJoin(
        services,
        and(
          eq(services.tenantId, rickpanelSupportConfigs.tenantId),
          eq(services.panelId, rickpanelSupportConfigs.panelId),
        ),
      )
      .where(
        and(
          eq(rickpanelSupportConfigs.tenantId, tenantId),
          eq(rickpanelSupportConfigs.emergencyMode, 'AUTOMATIC'),
          eq(services.customerId, customerId),
          sql`${services.state} <> 'TERMINATED'`,
        ),
      )
      .limit(2);
  }

  // --- retention -------------------------------------------------------------------------

  /** Drafts after 30 days, and remote conversations never linked to a NEXA ticket after 90. */
  async purge(scope: TenantContext, now: Date, tx: TransactionScope): Promise<void> {
    const tenantId = requireTenantId(scope);
    const day = 86_400_000;
    const old = sql`SELECT id FROM rickpanel_tickets WHERE tenant_id=${tenantId} AND ticket_id IS NULL
      AND status <> 'open' AND remote_updated_at < ${new Date(now.getTime() - 90 * day)} ORDER BY remote_updated_at LIMIT 100`;
    await this.exec(tx).execute(
      sql`DELETE FROM rickpanel_ticket_drafts WHERE tenant_id=${tenantId} AND (updated_at < ${new Date(now.getTime() - 30 * day)} OR rickpanel_ticket_id IN (${old}))`,
    );
    await this.exec(tx).execute(
      sql`DELETE FROM rickpanel_ticket_messages WHERE tenant_id=${tenantId} AND rickpanel_ticket_id IN (${old})`,
    );
    await this.exec(tx).execute(
      sql`DELETE FROM rickpanel_tickets t WHERE t.tenant_id=${tenantId} AND t.id IN (${old})
        AND NOT EXISTS (SELECT 1 FROM rickpanel_ticket_messages m WHERE m.tenant_id=t.tenant_id AND m.rickpanel_ticket_id=t.id)`,
    );
  }
}
