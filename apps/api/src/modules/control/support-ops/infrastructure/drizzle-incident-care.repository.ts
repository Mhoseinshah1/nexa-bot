import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import type {
  IncidentCustomerSource,
  IncidentFollowupExclusion,
  IncidentFollowupState,
  SupportThreadChannel,
  TenantContext,
} from '@nexa/contracts';
import {
  incidentCustomers,
  incidentRecoveryNotices,
  incidentFollowupRecipients,
  incidentFollowups,
  supportContactPreferences,
} from '../../../../infrastructure/persistence/schema.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';
import type { Database, Executor } from '../../../../infrastructure/persistence/database.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import type { FollowupCandidate } from '../domain/followup-eligibility.js';

export type FollowupRow = typeof incidentFollowups.$inferSelect;
export type RecipientRow = typeof incidentFollowupRecipients.$inferSelect;
export type FrozenRecipient = Omit<
  typeof incidentFollowupRecipients.$inferInsert,
  'tenantId' | 'followupId' | 'incidentId' | 'round'
>;

// Correlated by the incident-customer primary key. A missing receipt is not a failure.
const recoveryReceipts = sql`ARRAY(
  SELECT DISTINCT coalesce(bo.state, rm.state, cn.state, 'UNKNOWN')
  FROM incident_recovery_notices a
  LEFT JOIN business_outbound_messages bo ON a.channel='BUSINESS' AND bo.tenant_id=a.tenant_id AND bo.id=a.message_id
  LEFT JOIN rickpanel_ticket_messages rm ON a.channel='TICKET' AND rm.tenant_id=a.tenant_id AND rm.ticket_message_id=a.message_id
  LEFT JOIN customer_notifications cn ON a.channel='TICKET' AND cn.tenant_id=a.tenant_id AND cn.kind='TICKET_REPLY' AND cn.subject_id=a.message_id
  WHERE a.tenant_id=w.tenant_id AND a.incident_id=w.incident_id AND a.customer_id=w.customer_id
)`;

/** Affected customers and approved follow-up. Delivery is always read from the message row. */
@ScopeBound()
export class DrizzleIncidentCareRepository {
  constructor(private readonly db: Database) {}
  private exec(tx?: unknown): Executor {
    return (tx as TransactionScope | undefined)?.tx ?? this.db;
  }

  /**
   * One row per store, incident and customer, written beside the reply it describes. A later
   * notice refreshes the thread; an operator's link and a stated recovery are never undone.
   */
  async record(
    scope: TenantContext,
    input: {
      readonly incidentId: string;
      readonly incidentVersion: number;
      readonly customerId: string;
      readonly channel: SupportThreadChannel;
      readonly threadId: string;
      readonly source: IncidentCustomerSource;
      readonly state: 'PENDING' | 'POSSIBLE' | 'WAITING' | 'HUMAN_OWNED';
      readonly outboundId?: string | null;
      readonly ticketMessageId?: string | null;
      readonly linkedByAdminId?: string | null;
      readonly intake?: boolean;
      readonly now: Date;
    },
    tx: TransactionScope,
  ): Promise<void> {
    const values = {
      tenantId: requireTenantId(scope),
      incidentId: input.incidentId,
      customerId: input.customerId,
      channel: input.channel,
      threadId: input.threadId,
      source: input.source,
      state: input.state,
      incidentVersion: input.incidentVersion,
      outboundId: input.outboundId ?? null,
      ticketMessageId: input.ticketMessageId ?? null,
      linkedByAdminId: input.linkedByAdminId ?? null,
      intakeAt: input.intake === true ? input.now : null,
      createdAt: input.now,
      updatedAt: input.now,
    };
    await this.exec(tx)
      .insert(incidentCustomers)
      .values(values)
      .onConflictDoUpdate({
        target: [
          incidentCustomers.tenantId,
          incidentCustomers.incidentId,
          incidentCustomers.customerId,
        ],
        set: {
          incidentVersion: values.incidentVersion,
          ...(input.source === 'REPORT'
            ? {}
            : {
                source: sql`CASE WHEN incident_customers.source='OPERATOR' THEN 'OPERATOR' ELSE ${input.source} END`,
                state: values.state,
                channel: values.channel,
                threadId: values.threadId,
                outboundId: sql`coalesce(${values.outboundId}::uuid, CASE WHEN incident_customers.channel=${values.channel} THEN incident_customers.outbound_id END)`,
                ticketMessageId: sql`coalesce(${values.ticketMessageId}::uuid, CASE WHEN incident_customers.channel=${values.channel} THEN incident_customers.ticket_message_id END)`,
                linkedByAdminId: sql`coalesce(${values.linkedByAdminId}::uuid, incident_customers.linked_by_admin_id)`,
                recoveredAt: null,
              }),
          intakeAt: sql`coalesce(incident_customers.intake_at, ${values.intakeAt}::timestamptz)`,
          updatedAt: input.now,
        },
      });
  }

  /** True once per conversation and incident, whoever the worker is. */
  async firstIntake(
    scope: TenantContext,
    input: {
      readonly incidentId: string;
      readonly channel: SupportThreadChannel;
      readonly threadId: string;
    },
    tx: TransactionScope,
  ): Promise<boolean> {
    const rows = await this.exec(tx)
      .select({ at: incidentCustomers.intakeAt })
      .from(incidentCustomers)
      .where(
        and(
          eq(incidentCustomers.tenantId, requireTenantId(scope)),
          eq(incidentCustomers.incidentId, input.incidentId),
          eq(incidentCustomers.channel, input.channel),
          eq(incidentCustomers.threadId, input.threadId),
        ),
      )
      .for('update');
    return !rows.some((r) => r.at !== null);
  }

  /** Whether an overdue notice still describes an open incident nobody confirmed since. */
  async intakeStillOpen(
    scope: TenantContext,
    input: {
      readonly ticketMessageId?: string;
      readonly conversationId?: string;
      /** When the handoff was written. An older intake is about another notice. */
      readonly since?: Date;
    },
    tx: TransactionScope,
  ): Promise<boolean> {
    const result = await this.exec(tx).execute(sql`
      SELECT i.status='ACTIVE' AND i.version=w.incident_version AS open
        FROM incident_customers w JOIN incidents i ON i.tenant_id=w.tenant_id AND i.id=w.incident_id
       WHERE w.tenant_id=${requireTenantId(scope)} AND w.intake_at IS NOT NULL
         AND ${
           input.ticketMessageId === undefined
             ? sql`w.channel='BUSINESS' AND w.thread_id=${input.conversationId ?? null}
                AND w.intake_at >= ${input.since ?? new Date(0)}::timestamptz - interval '1 second'`
             : sql`w.ticket_message_id=${input.ticketMessageId}`
         }
       ORDER BY w.intake_at DESC LIMIT 1`);
    const row = result.rows[0] as { open: boolean } | undefined;
    return row === undefined ? input.ticketMessageId === undefined : row.open;
  }

  async recovered(
    scope: TenantContext,
    input: {
      readonly channel: SupportThreadChannel;
      readonly threadId: string;
      readonly customerId: string;
    },
    now: Date,
    tx: TransactionScope,
  ): Promise<number> {
    const rows = await this.exec(tx)
      .update(incidentCustomers)
      .set({ state: 'RECOVERED', recoveredAt: now, updatedAt: now })
      .where(
        and(
          eq(incidentCustomers.tenantId, requireTenantId(scope)),
          eq(incidentCustomers.customerId, input.customerId),
          eq(incidentCustomers.channel, input.channel),
          eq(incidentCustomers.threadId, input.threadId),
          inArray(incidentCustomers.state, ['PENDING', 'WAITING', 'HUMAN_OWNED']),
          sql`created_at > ${new Date(now.getTime() - 7 * 86_400_000)}`,
        ),
      )
      .returning({ id: incidentCustomers.incidentId });
    return rows.length;
  }

  /** Enqueueing only establishes the reference. Its lane owns the delivery outcome. */
  async recordRecovery(
    scope: TenantContext,
    input: Omit<typeof incidentRecoveryNotices.$inferInsert, 'tenantId'>,
    tx: TransactionScope,
  ): Promise<void> {
    await this.exec(tx)
      .insert(incidentRecoveryNotices)
      .values({ ...input, tenantId: requireTenantId(scope) })
      .onConflictDoNothing();
  }

  async optOut(
    scope: TenantContext,
    customerId: string,
    optedOut: boolean,
    now: Date,
    tx: TransactionScope,
  ): Promise<void> {
    await this.exec(tx)
      .insert(supportContactPreferences)
      .values({
        tenantId: requireTenantId(scope),
        customerId,
        followupOptedOutAt: optedOut ? now : null,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [supportContactPreferences.tenantId, supportContactPreferences.customerId],
        set: { followupOptedOutAt: optedOut ? now : null, updatedAt: now },
      });
  }

  /** Seek on the full primary key. Status, consent and timestamps may change between pages. */
  async candidates(
    scope: TenantContext,
    incidentId: string,
    customerId: string | null,
    tx?: unknown,
    options: {
      readonly after?: string;
      readonly pageSize?: number;
      readonly skipRecipient?: string;
    } = {},
  ): Promise<
    readonly (FollowupCandidate & { readonly label: string; readonly updatedAt: Date })[]
  > {
    const tenantId = requireTenantId(scope);
    const result = await this.exec(tx).execute(sql`
      SELECT w.customer_id AS "customerId", w.channel, w.thread_id AS "threadId", w.state, w.source,
        w.updated_at AS "updatedAt",
        coalesce(nullif(btrim(concat_ws(' ', cu.first_name, cu.last_name)),''), cu.username, 'مشتری') AS label,
        coalesce(o.state, r.state, n.state) AS delivery,
        cu.status='BLOCKED' AS blocked,
        p.followup_opted_out_at IS NOT NULL AS "optedOut",
        ${recoveryReceipts} AS "recoveryDeliveries",
        (w.recovery_told_at IS NOT NULL OR EXISTS (
          SELECT 1 FROM incident_followup_recipients t WHERE t.tenant_id=w.tenant_id
             AND t.incident_id=w.incident_id AND t.customer_id=w.customer_id
             ${options.skipRecipient ? sql`AND t.id<>${options.skipRecipient}` : sql``}
             AND t.state IN ('QUEUED','SENT','UNKNOWN'))) AS told,
        EXISTS (SELECT 1 FROM incident_customers x JOIN incidents i ON i.tenant_id=x.tenant_id AND i.id=x.incident_id
                 WHERE x.tenant_id=w.tenant_id AND x.customer_id=w.customer_id AND x.incident_id<>w.incident_id
                   AND i.status='ACTIVE' AND x.state IN ('PENDING','WAITING','HUMAN_OWNED')) AS "otherIncident",
        (w.source='OPERATOR' OR EXISTS (
          SELECT 1 FROM services s
            LEFT JOIN LATERAL (
              SELECT l.id FROM service_locations l WHERE l.tenant_id=s.tenant_id AND l.panel_id=s.panel_id
                 AND (l.product_id=s.product_id OR l.product_id IS NULL)
                 AND ((s.location_key IS NULL AND l.is_initial) OR l.location_key=s.location_key)
               ORDER BY (l.product_id IS NOT NULL) DESC,l.id LIMIT 1) loc ON true
           WHERE s.tenant_id=w.tenant_id AND s.customer_id=w.customer_id AND s.state IN ('ACTIVE','SUSPENDED')
             AND (NOT EXISTS (SELECT 1 FROM incident_targets t WHERE t.tenant_id=w.tenant_id AND t.incident_id=w.incident_id AND t.kind<>'GATEWAY')
               OR EXISTS (SELECT 1 FROM incident_targets t WHERE t.tenant_id=w.tenant_id AND t.incident_id=w.incident_id
                 AND ((t.kind='PRODUCT' AND t.ref=s.product_id::text) OR (t.kind='PANEL' AND t.ref=s.panel_id::text)
                   OR (t.kind='LOCATION' AND t.ref=loc.id::text)))))) AS "serviceLive",
        CASE w.channel WHEN 'BUSINESS' THEN c.id IS NOT NULL ELSE k.status IS NOT NULL AND k.status<>'CLOSED' END AS "threadOpen",
        CASE w.channel WHEN 'BUSINESS' THEN c.state<>'AI_ACTIVE'
             ELSE k.assigned_admin_id IS NOT NULL OR coalesce(h.state,'AI_ACTIVE')='HANDOFF_REQUIRED' OR last.sender_type='ADMIN' END AS human,
        CASE w.channel WHEN 'BUSINESS' THEN (b.is_enabled AND b.superseded_at IS NULL AND 'can_reply'=ANY(b.rights)) ELSE coalesce(rk.status<>'unavailable', true) END AS connected,
        CASE w.channel WHEN 'BUSINESS' THEN c.last_inbound_at > greatest(c.last_ai_at, c.last_human_at, '-infinity')
             ELSE last.sender_type='CUSTOMER' END AS unanswered,
        CASE w.channel WHEN 'BUSINESS' THEN c.last_inbound_at ELSE inbound.created_at END AS "lastInboundAt",
        CASE w.channel WHEN 'BUSINESS' THEN heard.id ELSE inbound.id END AS "newestInboundId"
      FROM incident_customers w
      JOIN customers cu ON cu.tenant_id=w.tenant_id AND cu.id=w.customer_id
      LEFT JOIN support_contact_preferences p ON p.tenant_id=w.tenant_id AND p.customer_id=w.customer_id
      LEFT JOIN business_conversations c ON w.channel='BUSINESS' AND c.tenant_id=w.tenant_id AND c.id=w.thread_id AND c.customer_id=w.customer_id
      LEFT JOIN telegram_business_connections b ON b.tenant_id=c.tenant_id AND b.id=c.connection_row_id
      LEFT JOIN business_outbound_messages o ON o.tenant_id=w.tenant_id AND o.id=w.outbound_id
      LEFT JOIN tickets k ON w.channel='TICKET' AND k.tenant_id=w.tenant_id AND k.id=w.thread_id AND k.customer_id=w.customer_id
      LEFT JOIN support_ai_ticket_holds h ON h.tenant_id=k.tenant_id AND h.ticket_id=k.id
      LEFT JOIN rickpanel_tickets rk ON rk.tenant_id=k.tenant_id AND rk.ticket_id=k.id
      LEFT JOIN rickpanel_ticket_messages r ON r.tenant_id=w.tenant_id AND r.ticket_message_id=w.ticket_message_id
      LEFT JOIN customer_notifications n ON n.tenant_id=w.tenant_id AND n.kind='TICKET_REPLY' AND n.subject_id=w.ticket_message_id
      LEFT JOIN LATERAL (SELECT m.id FROM business_messages m WHERE m.tenant_id=c.tenant_id AND m.conversation_id=c.id
         AND m.origin='INBOUND' ORDER BY m.sent_at DESC, m.id DESC LIMIT 1) heard ON true
      LEFT JOIN LATERAL (SELECT m.sender_type FROM ticket_messages m WHERE m.tenant_id=k.tenant_id AND m.ticket_id=k.id
         AND m.sender_type<>'SYSTEM' ORDER BY m.seq DESC LIMIT 1) last ON true
      LEFT JOIN LATERAL (SELECT m.id, m.created_at FROM ticket_messages m WHERE m.tenant_id=k.tenant_id AND m.ticket_id=k.id
         AND m.sender_type='CUSTOMER' ORDER BY m.seq DESC LIMIT 1) inbound ON true
      WHERE w.tenant_id=${tenantId} AND w.incident_id=${incidentId}
        ${customerId === null ? sql`` : sql`AND w.customer_id=${customerId}`}
        ${options.after ? sql`AND w.customer_id>${options.after}` : sql``}
      ORDER BY w.customer_id LIMIT ${options.pageSize ?? 1}`);
    return (
      result.rows as unknown as (Omit<FollowupCandidate, 'lastInboundAt'> & {
        label: string;
        lastInboundAt: string | null;
        updatedAt: string;
      })[]
    ).map((r) => ({
      ...r,
      threadOpen: r.threadOpen === true,
      human: r.human === true,
      connected: r.connected === true,
      unanswered: r.unanswered === true,
      lastInboundAt: r.lastInboundAt === null ? null : new Date(r.lastInboundAt),
      updatedAt: new Date(r.updatedAt),
    }));
  }

  /** Who is still waiting, from delivered notices only. Each person counts once. */
  async waiting(scope: TenantContext, incidentIds: readonly string[]) {
    if (!incidentIds.length) return [];
    const result = await this.db.execute(sql`
      SELECT w.incident_id AS id,
        count(*) FILTER (WHERE w.state IN ('PENDING','WAITING','HUMAN_OWNED') AND (w.source='OPERATOR' OR o.state='DELIVERED' OR n.state='DELIVERED' OR r.state='SENT')
          AND NOT (${recoveryReceipts} && ARRAY['DELIVERED','SENT']))::int AS waiting,
        count(*) FILTER (WHERE w.state IN ('PENDING','WAITING','HUMAN_OWNED') AND w.source<>'OPERATOR' AND coalesce(o.state,r.state,n.state,'PENDING') NOT IN ('DELIVERED','SENT'))::int AS pending,
        count(*) FILTER (WHERE w.state='HUMAN_OWNED')::int AS human,
        count(*) FILTER (WHERE w.state='RECOVERED')::int AS recovered
      FROM incident_customers w
      LEFT JOIN business_outbound_messages o ON o.tenant_id=w.tenant_id AND o.id=w.outbound_id
      LEFT JOIN rickpanel_ticket_messages r ON r.tenant_id=w.tenant_id AND r.ticket_message_id=w.ticket_message_id
      LEFT JOIN customer_notifications n ON n.tenant_id=w.tenant_id AND n.kind='TICKET_REPLY' AND n.subject_id=w.ticket_message_id
      WHERE w.tenant_id=${requireTenantId(scope)} AND w.incident_id=ANY(${sql.param([...incidentIds])}::uuid[])
      GROUP BY w.incident_id`);
    return result.rows as {
      id: string;
      waiting: number;
      pending: number;
      human: number;
      recovered: number;
    }[];
  }

  /** Connection reports on the scope before the incident was recorded. Shown apart, never added. */
  async earlierReports(scope: TenantContext, incidentId: string): Promise<number> {
    const tenantId = requireTenantId(scope);
    const result = await this.db.execute(sql`
      WITH i AS (SELECT started_at FROM incidents WHERE tenant_id=${tenantId} AND id=${incidentId})
      SELECT count(DISTINCT c.customer_id)::int AS n
        FROM support_ai_jobs j JOIN business_conversations c ON c.tenant_id=j.tenant_id AND c.id=j.conversation_id, i
       WHERE j.tenant_id=${tenantId} AND j.topic='CONNECTION_TROUBLESHOOTING' AND c.customer_id IS NOT NULL
         AND j.created_at < i.started_at AND j.created_at > i.started_at - interval '6 hours'
         AND NOT EXISTS (SELECT 1 FROM incident_customers w WHERE w.tenant_id=j.tenant_id
                          AND w.incident_id=${incidentId} AND w.customer_id=c.customer_id)
         AND EXISTS (SELECT 1 FROM services s WHERE s.tenant_id=j.tenant_id AND s.customer_id=c.customer_id
                      AND EXISTS (SELECT 1 FROM incident_targets t WHERE t.tenant_id=j.tenant_id AND t.incident_id=${incidentId}
                        AND (t.ref=s.product_id::text OR t.ref=s.panel_id::text)))`);
    return (result.rows[0] as { n: number }).n;
  }

  /** The customer behind a thread, from the thread's own row. */
  async threadCustomer(
    scope: TenantContext,
    channel: SupportThreadChannel,
    threadId: string,
    tx: TransactionScope,
  ): Promise<string | null> {
    const tenantId = requireTenantId(scope);
    const result = await this.exec(tx).execute(
      channel === 'BUSINESS'
        ? sql`SELECT customer_id AS id FROM business_conversations WHERE tenant_id=${tenantId} AND id=${threadId}`
        : sql`SELECT customer_id AS id FROM tickets WHERE tenant_id=${tenantId} AND id=${threadId}`,
    );
    return (result.rows[0] as { id: string | null } | undefined)?.id ?? null;
  }

  // --- follow-up ----------------------------------------------------------------------------

  async insertFollowup(
    scope: TenantContext,
    input: Omit<typeof incidentFollowups.$inferInsert, 'tenantId'>,
    recipients: readonly FrozenRecipient[],
    tx: TransactionScope,
  ): Promise<void> {
    const tenantId = requireTenantId(scope);
    await this.exec(tx)
      .insert(incidentFollowups)
      .values({ ...input, tenantId });
    for (let at = 0; at < recipients.length; at += 500)
      await this.exec(tx)
        .insert(incidentFollowupRecipients)
        .values(
          recipients.slice(at, at + 500).map((r) => ({
            ...r,
            tenantId,
            followupId: input.id,
            incidentId: input.incidentId,
            round: input.round,
          })),
        );
  }

  async nextRound(scope: TenantContext, incidentId: string, tx: TransactionScope): Promise<number> {
    const result = await this.exec(tx).execute(sql`
      SELECT coalesce(max(round),0)::int + 1 AS round FROM incident_followups
       WHERE tenant_id=${requireTenantId(scope)} AND incident_id=${incidentId} AND approved_at IS NOT NULL`);
    return (result.rows[0] as { round: number }).round;
  }

  async followup(
    scope: TenantContext,
    id: string,
    tx?: TransactionScope,
  ): Promise<FollowupRow | null> {
    const base = this.exec(tx)
      .select()
      .from(incidentFollowups)
      .where(
        and(eq(incidentFollowups.tenantId, requireTenantId(scope)), eq(incidentFollowups.id, id)),
      );
    const [row] = tx === undefined ? await base : await base.for('update');
    return row ?? null;
  }

  async followupsOf(
    scope: TenantContext,
    incidentId: string,
    tx?: unknown,
  ): Promise<readonly FollowupRow[]> {
    return this.exec(tx)
      .select()
      .from(incidentFollowups)
      .where(
        and(
          eq(incidentFollowups.tenantId, requireTenantId(scope)),
          eq(incidentFollowups.incidentId, incidentId),
        ),
      )
      .orderBy(desc(incidentFollowups.createdAt))
      .limit(10);
  }

  async moveFollowup(
    scope: TenantContext,
    id: string,
    from: readonly IncidentFollowupState[],
    set: Partial<typeof incidentFollowups.$inferInsert> & { readonly state: IncidentFollowupState },
    tx: TransactionScope,
  ): Promise<boolean> {
    const rows = await this.exec(tx)
      .update(incidentFollowups)
      .set(set)
      .where(
        and(
          eq(incidentFollowups.tenantId, requireTenantId(scope)),
          eq(incidentFollowups.id, id),
          inArray(incidentFollowups.state, [...from]),
        ),
      )
      .returning({ id: incidentFollowups.id });
    return rows.length > 0;
  }

  async running(scope: TenantContext): Promise<readonly FollowupRow[]> {
    return this.db
      .select()
      .from(incidentFollowups)
      .where(
        and(
          eq(incidentFollowups.tenantId, requireTenantId(scope)),
          eq(incidentFollowups.state, 'RUNNING'),
        ),
      )
      .orderBy(asc(incidentFollowups.approvedAt))
      .limit(5);
  }

  /** Batches that ended while some messages were already with a lane: their outcome still counts. */
  async endedUnsettled(scope: TenantContext): Promise<readonly string[]> {
    const result = await this.db.execute(sql`
      SELECT f.id FROM incident_followups f
       WHERE f.tenant_id=${requireTenantId(scope)} AND f.state IN ('CANCELLED','STOPPED','EXPIRED')
         AND EXISTS (SELECT 1 FROM incident_followup_recipients x WHERE x.tenant_id=f.tenant_id
                        AND x.followup_id=f.id AND x.state='QUEUED')
       ORDER BY f.finished_at LIMIT 5`);
    return (result.rows as { id: string }[]).map((r) => r.id);
  }

  async results(scope: TenantContext, followupId: string, tx?: unknown) {
    const result = await this.exec(tx).execute(sql`
      SELECT state, reason, channel, count(*)::int AS n FROM incident_followup_recipients
       WHERE tenant_id=${requireTenantId(scope)} AND followup_id=${followupId} GROUP BY state, reason, channel`);
    return result.rows as { state: string; reason: string | null; channel: string; n: number }[];
  }

  async nextRecipient(
    scope: TenantContext,
    followupId: string,
    tx: TransactionScope,
  ): Promise<RecipientRow | null> {
    const [row] = await this.exec(tx)
      .select()
      .from(incidentFollowupRecipients)
      .where(
        and(
          eq(incidentFollowupRecipients.tenantId, requireTenantId(scope)),
          eq(incidentFollowupRecipients.followupId, followupId),
          eq(incidentFollowupRecipients.state, 'FROZEN'),
        ),
      )
      .orderBy(asc(incidentFollowupRecipients.id))
      .limit(1)
      .for('update', { skipLocked: true });
    return row ?? null;
  }

  async recipient(scope: TenantContext, id: string, tx?: unknown): Promise<RecipientRow | null> {
    const [row] = await this.exec(tx)
      .select()
      .from(incidentFollowupRecipients)
      .where(
        and(
          eq(incidentFollowupRecipients.tenantId, requireTenantId(scope)),
          eq(incidentFollowupRecipients.id, id),
        ),
      );
    return row ?? null;
  }

  async settleRecipient(
    scope: TenantContext,
    id: string,
    set: {
      readonly state: 'QUEUED' | 'SUPPRESSED';
      readonly reason?: IncidentFollowupExclusion;
      readonly outboundId?: string;
      readonly ticketMessageId?: string;
      readonly now: Date;
    },
    tx: TransactionScope,
  ): Promise<void> {
    const { now, ...values } = set;
    await this.exec(tx)
      .update(incidentFollowupRecipients)
      .set({ ...values, updatedAt: now })
      .where(
        and(
          eq(incidentFollowupRecipients.tenantId, requireTenantId(scope)),
          eq(incidentFollowupRecipients.id, id),
          eq(incidentFollowupRecipients.state, 'FROZEN'),
        ),
      );
  }

  /** Copies each lane's final word. An unknown outcome stays unknown and is never resent. */
  async settleDelivered(scope: TenantContext, followupId: string, now: Date, tx: TransactionScope) {
    await this.exec(tx).execute(sql`
      UPDATE incident_followup_recipients q SET updated_at=${now}, state=d.next,
             reason=CASE WHEN d.next='SUPPRESSED' THEN d.why ELSE q.reason END
        FROM (SELECT x.id, CASE coalesce(o.state, r.state, n.state)
                WHEN 'DELIVERED' THEN 'SENT' WHEN 'SENT' THEN 'SENT'
                WHEN 'UNCONFIRMED' THEN 'UNKNOWN' WHEN 'UNKNOWN' THEN 'UNKNOWN'
                WHEN 'FAILED' THEN 'FAILED'
                WHEN 'SUPERSEDED' THEN 'SUPPRESSED' WHEN 'DROPPED' THEN 'SUPPRESSED'
                -- Written in the ticket, and no lane ever took it to the customer's chat.
                ELSE CASE WHEN x.ticket_message_id IS NOT NULL AND r.id IS NULL AND n.id IS NULL
                           AND x.updated_at < ${now}::timestamptz - interval '10 minutes' THEN 'UNKNOWN' END
                END AS next, coalesce(f.stop_reason, 'INCIDENT_CHANGED') AS why
              FROM incident_followup_recipients x
              LEFT JOIN business_outbound_messages o ON o.tenant_id=x.tenant_id AND o.id=x.outbound_id
              LEFT JOIN rickpanel_ticket_messages r ON r.tenant_id=x.tenant_id AND r.ticket_message_id=x.ticket_message_id
              LEFT JOIN customer_notifications n ON n.tenant_id=x.tenant_id AND n.kind='TICKET_REPLY' AND n.subject_id=x.ticket_message_id
              JOIN incident_followups f ON f.tenant_id=x.tenant_id AND f.id=x.followup_id
             WHERE x.tenant_id=${requireTenantId(scope)} AND x.followup_id=${followupId} AND x.state='QUEUED') d
       WHERE q.tenant_id=${requireTenantId(scope)} AND q.id=d.id AND d.next IS NOT NULL`);
  }

  async suppressRest(
    scope: TenantContext,
    followupId: string,
    reason: IncidentFollowupExclusion,
    now: Date,
    tx: TransactionScope,
  ): Promise<void> {
    await this.exec(tx)
      .update(incidentFollowupRecipients)
      .set({ state: 'SUPPRESSED', reason, updatedAt: now })
      .where(
        and(
          eq(incidentFollowupRecipients.tenantId, requireTenantId(scope)),
          eq(incidentFollowupRecipients.followupId, followupId),
          eq(incidentFollowupRecipients.state, 'FROZEN'),
        ),
      );
  }
}
