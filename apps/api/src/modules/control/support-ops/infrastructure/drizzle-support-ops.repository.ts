import { and, asc, desc, eq, gt, inArray, lte, sql } from 'drizzle-orm';
import {
  incidentReviewReminders,
  supportAdminInterpretations,
  supportAdminSessions,
  supportAdminTurns,
  supportInstructions,
  supportProposals,
  supportTargetAliases,
} from '../../../../infrastructure/persistence/schema.js';
import type {
  SupportAdminChannel,
  SupportInstructionKind,
  SupportInstructionLifetime,
  SupportInstructionScope,
  SupportInterpretationState,
  SupportProposalState,
  SupportTarget,
  TenantContext,
} from '@nexa/contracts';
import { SUPPORT_ADMIN_CONTEXT_TURNS, SUPPORT_ADMIN_TURN_RETENTION_MS } from '@nexa/contracts';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';
import type { Database, Executor } from '../../../../infrastructure/persistence/database.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import { answerScope } from '../../../commerce/support-context/domain/answer-scope.js';
import type { CatalogueEntry } from '../domain/targets.js';
import type { InstructionDraft, ProposalPayload } from '../application/operations.js';

export interface InstructionRecord {
  readonly id: string;
  readonly kind: SupportInstructionKind;
  readonly body: string;
  readonly terms: readonly string[];
  readonly scope: SupportInstructionScope;
  readonly scopeLabel: string;
  readonly lifetime: SupportInstructionLifetime;
  readonly incidentId: string | null;
  readonly incidentTitle: string | null;
  readonly incidentActive: boolean;
  readonly expiresAt: Date | null;
  readonly state: 'ACTIVE' | 'WITHDRAWN' | 'REPLACED';
  readonly version: number;
  readonly createdAt: Date;
}
export interface SessionState {
  readonly subjects: unknown;
  readonly modeActive: boolean;
  readonly lastActivityAt: Date;
}
export interface ProposalRecord {
  readonly id: string;
  readonly adminId: string;
  readonly channel: SupportAdminChannel;
  readonly operations: ProposalPayload;
  readonly payloadHash: string;
  readonly summary: string;
  readonly state: SupportProposalState;
  readonly result: unknown;
  readonly expiresAt: Date;
  readonly decidedAt: Date | null;
}
export type InterpretationRow = typeof supportAdminInterpretations.$inferSelect;
export interface AdminKey {
  readonly adminId: string;
  readonly channel: SupportAdminChannel;
}

@ScopeBound()
export class DrizzleSupportOpsRepository {
  constructor(private readonly db: Database) {}

  private exec(tx?: unknown): Executor {
    return (tx as TransactionScope | undefined)?.tx ?? this.db;
  }

  // --- catalogue ------------------------------------------------------------------------

  /** Everything a name may refer to, in one bounded read of the current store. */
  async catalogue(scope: TenantContext, tx?: unknown): Promise<readonly CatalogueEntry[]> {
    const tenantId = requireTenantId(scope);
    const result = await this.exec(tx).execute(sql`
      SELECT * FROM (
        (SELECT 'PRODUCT' AS kind, p.id::text AS id, p.title AS label, NULL::text AS parent,
                round(p.duration_days / 30.0)::int AS months,
                jsonb_build_array(jsonb_build_object('kind','PRODUCT','ref',p.id)) AS targets
           FROM products p WHERE p.tenant_id=${tenantId} AND p.deleted_at IS NULL
          ORDER BY (p.status='ACTIVE') DESC, p.title, p.id LIMIT 400)
        UNION ALL
        (SELECT 'CATEGORY', c.id::text, c.name, NULL, NULL,
                (SELECT coalesce(jsonb_agg(jsonb_build_object('kind','PRODUCT','ref',m.id) ORDER BY m.id),'[]')
                   FROM (SELECT p.id FROM products p WHERE p.tenant_id=c.tenant_id AND p.category_id=c.id
                          AND p.deleted_at IS NULL ORDER BY p.id LIMIT 50) m)
           FROM product_categories c WHERE c.tenant_id=${tenantId} ORDER BY c.name, c.id LIMIT 100)
        UNION ALL
        (SELECT 'LOCATION', l.id::text, l.label, n.name, NULL,
                jsonb_build_array(jsonb_build_object('kind','LOCATION','ref',l.id))
           FROM service_locations l JOIN panels n ON n.tenant_id=l.tenant_id AND n.id=l.panel_id
          WHERE l.tenant_id=${tenantId} ORDER BY l.label, l.id LIMIT 200)
        UNION ALL
        (SELECT 'PANEL', n.id::text, n.name, NULL, NULL,
                jsonb_build_array(jsonb_build_object('kind','PANEL','ref',n.id))
           FROM panels n WHERE n.tenant_id=${tenantId} ORDER BY n.name, n.id LIMIT 100)
        UNION ALL
        (SELECT 'GATEWAY', g.provider, g.provider, NULL, NULL,
                jsonb_build_array(jsonb_build_object('kind','GATEWAY','ref',g.provider))
           FROM payment_gateways g WHERE g.tenant_id=${tenantId} ORDER BY g.provider)
        UNION ALL
        (SELECT 'ALIAS', a.id::text, a.name, NULL, NULL, a.targets
           FROM support_target_aliases a WHERE a.tenant_id=${tenantId} AND a.state='ACTIVE'
          ORDER BY a.name LIMIT 200)
      ) c WHERE jsonb_array_length(c.targets) > 0`);
    return result.rows as unknown as CatalogueEntry[];
  }

  /** The names of targets that still exist. A missing one makes a proposal stale. */
  async targetLabels(
    scope: TenantContext,
    targets: readonly SupportTarget[],
    tx?: unknown,
  ): Promise<ReadonlyMap<string, string>> {
    if (targets.length === 0) return new Map();
    const tenantId = requireTenantId(scope);
    const refs = (kind: SupportTarget['kind']) =>
      sql.param(targets.filter((t) => t.kind === kind).map((t) => t.ref));
    const result = await this.exec(tx).execute(sql`
      SELECT 'PRODUCT:'||id AS key, title AS label FROM products
        WHERE tenant_id=${tenantId} AND deleted_at IS NULL AND id::text = ANY(${refs('PRODUCT')}::text[])
      UNION ALL SELECT 'LOCATION:'||id, label FROM service_locations
        WHERE tenant_id=${tenantId} AND id::text = ANY(${refs('LOCATION')}::text[])
      UNION ALL SELECT 'PANEL:'||id, name FROM panels
        WHERE tenant_id=${tenantId} AND id::text = ANY(${refs('PANEL')}::text[])
      UNION ALL SELECT 'GATEWAY:'||provider, provider FROM payment_gateways
        WHERE tenant_id=${tenantId} AND provider = ANY(${refs('GATEWAY')}::text[])`);
    return new Map((result.rows as { key: string; label: string }[]).map((r) => [r.key, r.label]));
  }

  /** Live services and open conversations inside a proposed scope. Null for a gateway scope. */
  async reach(
    scope: TenantContext,
    targets: readonly SupportTarget[],
    countries: readonly string[],
    tx?: unknown,
  ): Promise<{ services: number; conversations: number } | null> {
    if (targets.length === 0 || targets.some((t) => t.kind === 'GATEWAY')) return null;
    const tenantId = requireTenantId(scope);
    const refs = (kind: SupportTarget['kind']) =>
      sql.param(targets.filter((t) => t.kind === kind).map((t) => t.ref));
    const result = await this.exec(tx).execute(sql`
      WITH hit AS (
        SELECT s.id, s.customer_id, coalesce(loc.label, s.location_label, p.service_location_label, '') AS label
          FROM services s
          LEFT JOIN products p ON p.tenant_id=s.tenant_id AND p.id=s.product_id
          LEFT JOIN LATERAL (
            SELECT l.id, l.label FROM service_locations l
             WHERE l.tenant_id=s.tenant_id AND l.panel_id=s.panel_id
               AND (l.product_id=s.product_id OR l.product_id IS NULL)
               AND ((s.location_key IS NULL AND l.is_initial) OR l.location_key=s.location_key)
             ORDER BY (l.product_id IS NOT NULL) DESC, l.id LIMIT 1) loc ON true
         WHERE s.tenant_id=${tenantId} AND s.state IN ('ACTIVE','SUSPENDED')
           AND (s.product_id::text = ANY(${refs('PRODUCT')}::text[])
             OR s.panel_id::text = ANY(${refs('PANEL')}::text[])
             OR loc.id::text = ANY(${refs('LOCATION')}::text[])))
      SELECT label, count(*)::int AS services,
             coalesce((SELECT count(DISTINCT c.id) FROM business_conversations c
                WHERE c.tenant_id=${tenantId} AND c.last_inbound_at > now() - interval '24 hours'
                  AND c.customer_id IN (SELECT h.customer_id FROM hit h WHERE h.label=hit.label)),0)::int
           + coalesce((SELECT count(DISTINCT t.id) FROM tickets t
                WHERE t.tenant_id=${tenantId} AND t.status <> 'CLOSED' AND t.origin='BOT'
                  AND t.customer_id IN (SELECT h.customer_id FROM hit h WHERE h.label=hit.label)),0)::int AS conversations
        FROM hit GROUP BY label`);
    const rows = (
      result.rows as { label: string; services: number; conversations: number }[]
    ).filter((r) => {
      if (!countries.length) return true;
      const named = answerScope(r.label).countries;
      return countries.some(
        (c) =>
          named.includes(c) ||
          r.label
            .toUpperCase()
            .split(/[^A-Z]+/u)
            .includes(c),
      );
    });
    return {
      services: rows.reduce((n, r) => n + r.services, 0),
      conversations: rows.reduce((n, r) => n + r.conversations, 0),
    };
  }

  /**
   * Open incidents that touch the same live services, whatever category names them: a
   * product, its location and its panel are three names for one outage.
   */
  async overlapping(
    scope: TenantContext,
    targets: readonly SupportTarget[],
    tx?: unknown,
  ): Promise<readonly string[]> {
    if (!targets.length) return [];
    const tenantId = requireTenantId(scope);
    const keys = sql.param(targets.map((t) => `${t.kind}:${t.ref}`));
    const result = await this.exec(tx).execute(sql`
      WITH svc AS (
        SELECT s.id, ARRAY['PRODUCT:'||s.product_id, 'PANEL:'||s.panel_id, 'LOCATION:'||loc.id] AS keys
          FROM services s
          LEFT JOIN LATERAL (
            SELECT l.id FROM service_locations l
             WHERE l.tenant_id=s.tenant_id AND l.panel_id=s.panel_id
               AND (l.product_id=s.product_id OR l.product_id IS NULL)
               AND ((s.location_key IS NULL AND l.is_initial) OR l.location_key=s.location_key)
             ORDER BY (l.product_id IS NOT NULL) DESC, l.id LIMIT 1) loc ON true
         WHERE s.tenant_id=${tenantId} AND s.state IN ('ACTIVE','SUSPENDED')),
      wanted AS (SELECT keys FROM svc WHERE keys && ${keys}::text[])
      SELECT i.id FROM incidents i
       WHERE i.tenant_id=${tenantId} AND i.status='ACTIVE' AND EXISTS (
         SELECT 1 FROM incident_targets t WHERE t.tenant_id=i.tenant_id AND t.incident_id=i.id
           AND ((t.kind||':'||t.ref) = ANY(${keys}::text[])
             OR EXISTS (SELECT 1 FROM wanted w WHERE (t.kind||':'||t.ref) = ANY(w.keys))))
       ORDER BY i.id LIMIT 20`);
    return (result.rows as { id: string }[]).map((r) => r.id);
  }

  // --- private sessions -------------------------------------------------------------------

  async session(scope: TenantContext, key: AdminKey, tx?: unknown): Promise<SessionState | null> {
    const [row] = await this.exec(tx)
      .select()
      .from(supportAdminSessions)
      .where(
        and(
          eq(supportAdminSessions.tenantId, requireTenantId(scope)),
          eq(supportAdminSessions.adminId, key.adminId),
          eq(supportAdminSessions.channel, key.channel),
        ),
      );
    return row ?? null;
  }

  async saveSession(
    scope: TenantContext,
    key: AdminKey,
    input: { readonly subjects: unknown; readonly modeActive: boolean; readonly now: Date },
    tx: TransactionScope,
  ): Promise<void> {
    await this.exec(tx)
      .insert(supportAdminSessions)
      .values({
        tenantId: requireTenantId(scope),
        ...key,
        subjects: input.subjects,
        modeActive: input.modeActive,
        startedAt: input.now,
        lastActivityAt: input.now,
      })
      .onConflictDoUpdate({
        target: [
          supportAdminSessions.tenantId,
          supportAdminSessions.adminId,
          supportAdminSessions.channel,
        ],
        set: {
          subjects: input.subjects,
          modeActive: input.modeActive,
          lastActivityAt: input.now,
        },
      });
  }

  async appendTurn(
    scope: TenantContext,
    key: AdminKey,
    input: {
      readonly id: string;
      readonly role: 'ADMIN' | 'ASSISTANT';
      readonly body: string;
      readonly now: Date;
    },
    tx: TransactionScope,
  ): Promise<void> {
    await this.exec(tx)
      .insert(supportAdminTurns)
      .values({
        id: input.id,
        tenantId: requireTenantId(scope),
        ...key,
        role: input.role,
        body: input.body.slice(0, 6000),
        createdAt: input.now,
      });
  }

  async turns(scope: TenantContext, key: AdminKey, since: Date, tx?: unknown) {
    const rows = await this.exec(tx)
      .select()
      .from(supportAdminTurns)
      .where(
        and(
          eq(supportAdminTurns.tenantId, requireTenantId(scope)),
          eq(supportAdminTurns.adminId, key.adminId),
          eq(supportAdminTurns.channel, key.channel),
          gt(supportAdminTurns.createdAt, since),
        ),
      )
      .orderBy(desc(supportAdminTurns.createdAt), desc(supportAdminTurns.id))
      .limit(SUPPORT_ADMIN_CONTEXT_TURNS);
    return rows.reverse().map((r) => ({
      role: r.role as 'ADMIN' | 'ASSISTANT',
      text: r.body,
      at: r.createdAt,
    }));
  }

  /** Bounded: one pass removes at most 500 rows per table and the next pass continues. */
  async purge(scope: TenantContext, now: Date, tx: TransactionScope): Promise<number> {
    const tenantId = requireTenantId(scope);
    const cutoff = new Date(now.getTime() - SUPPORT_ADMIN_TURN_RETENTION_MS);
    let removed = 0;
    for (const query of [
      sql`DELETE FROM support_admin_turns WHERE id IN (SELECT id FROM support_admin_turns WHERE tenant_id=${tenantId} AND created_at < ${cutoff} ORDER BY created_at LIMIT 500)`,
      // The cost stays for the monthly ceiling; only the words go.
      sql`UPDATE support_admin_interpretations SET body='-', reply=NULL WHERE id IN (SELECT id FROM support_admin_interpretations WHERE tenant_id=${tenantId} AND created_at < ${cutoff} AND body <> '-' LIMIT 500)`,
      sql`DELETE FROM support_proposals WHERE id IN (SELECT id FROM support_proposals WHERE tenant_id=${tenantId} AND created_at < ${cutoff} ORDER BY created_at LIMIT 500)`,
    ]) {
      const result = await this.exec(tx).execute(query);
      removed += result.rowCount ?? 0;
    }
    return removed;
  }

  // --- proposals --------------------------------------------------------------------------

  async insertProposal(
    scope: TenantContext,
    key: AdminKey,
    input: {
      readonly id: string;
      readonly payload: ProposalPayload;
      readonly payloadHash: string;
      readonly summary: string;
      readonly now: Date;
      readonly expiresAt: Date;
    },
    tx: TransactionScope,
  ): Promise<void> {
    const tenantId = requireTenantId(scope);
    // A changed proposal needs fresh confirmation: the one before it can no longer be confirmed.
    await this.exec(tx)
      .update(supportProposals)
      .set({ state: 'SUPERSEDED', decidedAt: input.now })
      .where(
        and(
          eq(supportProposals.tenantId, tenantId),
          eq(supportProposals.adminId, key.adminId),
          eq(supportProposals.channel, key.channel),
          eq(supportProposals.state, 'PENDING'),
        ),
      );
    await this.exec(tx)
      .insert(supportProposals)
      .values({
        id: input.id,
        tenantId,
        ...key,
        operations: input.payload,
        payloadHash: input.payloadHash,
        summary: input.summary.slice(0, 500),
        state: 'PENDING',
        createdAt: input.now,
        expiresAt: input.expiresAt,
      });
  }

  async proposal(
    scope: TenantContext,
    id: string,
    tx?: TransactionScope,
  ): Promise<ProposalRecord | null> {
    const base = this.exec(tx)
      .select()
      .from(supportProposals)
      .where(
        and(eq(supportProposals.tenantId, requireTenantId(scope)), eq(supportProposals.id, id)),
      );
    const [row] = tx === undefined ? await base : await base.for('update');
    return row === undefined
      ? null
      : {
          ...row,
          channel: row.channel as SupportAdminChannel,
          state: row.state as SupportProposalState,
          operations: row.operations as ProposalPayload,
        };
  }

  async settleProposal(
    scope: TenantContext,
    id: string,
    input: {
      readonly from: readonly SupportProposalState[];
      readonly to: SupportProposalState;
      readonly result?: unknown;
      readonly now: Date;
    },
    tx: TransactionScope,
  ): Promise<boolean> {
    const rows = await this.exec(tx)
      .update(supportProposals)
      .set({
        state: input.to,
        decidedAt: input.now,
        ...(input.result === undefined ? {} : { result: input.result }),
      })
      .where(
        and(
          eq(supportProposals.tenantId, requireTenantId(scope)),
          eq(supportProposals.id, id),
          inArray(supportProposals.state, [...input.from]),
        ),
      )
      .returning({ id: supportProposals.id });
    return rows.length > 0;
  }

  /** Takes over a confirmation whose process died. Of two people pressing at once, one gets it. */
  async resumeProposal(
    scope: TenantContext,
    id: string,
    decidedAt: Date,
    now: Date,
    tx: TransactionScope,
  ): Promise<boolean> {
    const rows = await this.exec(tx)
      .update(supportProposals)
      .set({ decidedAt: now })
      .where(
        and(
          eq(supportProposals.tenantId, requireTenantId(scope)),
          eq(supportProposals.id, id),
          eq(supportProposals.state, 'APPLYING'),
          eq(supportProposals.decidedAt, decidedAt),
        ),
      )
      .returning({ id: supportProposals.id });
    return rows.length > 0;
  }

  // --- instructions -----------------------------------------------------------------------

  async instructions(
    scope: TenantContext,
    filter: { readonly id?: string; readonly activeAt?: Date; readonly limit?: number },
    tx?: unknown,
  ): Promise<readonly InstructionRecord[]> {
    const tenantId = requireTenantId(scope);
    const active = filter.activeAt;
    const result = await this.exec(tx).execute(sql`
      SELECT i.id, i.kind, i.body, i.terms, i.scope, i.scope_label AS "scopeLabel", i.lifetime,
             i.incident_id AS "incidentId", n.title AS "incidentTitle",
             coalesce(n.status='ACTIVE', false) AS "incidentActive",
             i.expires_at AS "expiresAt", i.state, i.version, i.created_at AS "createdAt"
        FROM support_instructions i
        LEFT JOIN incidents n ON n.tenant_id=i.tenant_id AND n.id=i.incident_id
       WHERE i.tenant_id=${tenantId}
         ${filter.id === undefined ? sql`` : sql`AND i.id=${filter.id}`}
         ${
           active === undefined
             ? sql``
             : sql`AND i.state='ACTIVE' AND (i.expires_at IS NULL OR i.expires_at > ${active})
                   AND (i.incident_id IS NULL OR n.status='ACTIVE')`
         }
       ORDER BY i.created_at DESC, i.id DESC LIMIT ${filter.limit ?? 100}`);
    return (result.rows as unknown as InstructionRecord[]).map((r) => ({
      ...r,
      expiresAt: r.expiresAt === null ? null : new Date(r.expiresAt),
      createdAt: new Date(r.createdAt),
    }));
  }

  /** One writer at a time decides what is in force for a store. Readers on a send share it. */
  async lockRules(scope: TenantContext, tx: TransactionScope): Promise<void> {
    await this.exec(tx).execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended('incident:' || ${requireTenantId(scope)}::text,0))`,
    );
  }

  async insertInstruction(
    scope: TenantContext,
    draft: InstructionDraft,
    adminId: string,
    now: Date,
    tx: TransactionScope,
  ): Promise<void> {
    await this.exec(tx)
      .insert(supportInstructions)
      .values({
        id: draft.id,
        tenantId: requireTenantId(scope),
        kind: draft.kind,
        body: draft.body,
        terms: [...draft.terms],
        scope: draft.scope,
        scopeLabel: draft.scopeLabel,
        lifetime: draft.lifetime,
        incidentId: draft.incidentId,
        expiresAt: draft.expiresAt === null ? null : new Date(draft.expiresAt),
        createdByAdminId: adminId,
        createdAt: now,
      });
  }

  async endInstruction(
    scope: TenantContext,
    input: {
      readonly id: string;
      readonly version: number;
      readonly state: 'WITHDRAWN' | 'REPLACED';
      readonly replacedById: string | null;
      readonly adminId: string;
      readonly now: Date;
    },
    tx: TransactionScope,
  ): Promise<boolean> {
    const rows = await this.exec(tx)
      .update(supportInstructions)
      .set({
        state: input.state,
        replacedById: input.replacedById,
        endedByAdminId: input.adminId,
        endedAt: input.now,
        version: input.version + 1,
      })
      .where(
        and(
          eq(supportInstructions.tenantId, requireTenantId(scope)),
          eq(supportInstructions.id, input.id),
          eq(supportInstructions.state, 'ACTIVE'),
          eq(supportInstructions.version, input.version),
        ),
      )
      .returning({ id: supportInstructions.id });
    return rows.length > 0;
  }

  // --- aliases ----------------------------------------------------------------------------

  async aliases(scope: TenantContext, tx?: unknown) {
    return this.exec(tx)
      .select()
      .from(supportTargetAliases)
      .where(
        and(
          eq(supportTargetAliases.tenantId, requireTenantId(scope)),
          eq(supportTargetAliases.state, 'ACTIVE'),
        ),
      )
      .orderBy(asc(supportTargetAliases.name))
      .limit(200);
  }

  async insertAlias(
    scope: TenantContext,
    input: {
      readonly id: string;
      readonly name: string;
      readonly normalized: string;
      readonly targets: readonly SupportTarget[];
      readonly adminId: string;
      readonly now: Date;
    },
    tx: TransactionScope,
  ): Promise<boolean> {
    const rows = await this.exec(tx)
      .insert(supportTargetAliases)
      .values({
        id: input.id,
        tenantId: requireTenantId(scope),
        name: input.name,
        normalized: input.normalized,
        targets: input.targets,
        createdByAdminId: input.adminId,
        createdAt: input.now,
        updatedAt: input.now,
      })
      .onConflictDoNothing()
      .returning({ id: supportTargetAliases.id });
    return rows.length > 0;
  }

  async removeAlias(
    scope: TenantContext,
    id: string,
    version: number,
    now: Date,
    tx: TransactionScope,
  ): Promise<boolean> {
    const rows = await this.exec(tx)
      .update(supportTargetAliases)
      .set({ state: 'REMOVED', version: version + 1, updatedAt: now })
      .where(
        and(
          eq(supportTargetAliases.tenantId, requireTenantId(scope)),
          eq(supportTargetAliases.id, id),
          eq(supportTargetAliases.state, 'ACTIVE'),
          eq(supportTargetAliases.version, version),
        ),
      )
      .returning({ id: supportTargetAliases.id });
    return rows.length > 0;
  }

  // --- interpretations (the assistant process) ----------------------------------------------

  async queueInterpretation(
    scope: TenantContext,
    input: Omit<typeof supportAdminInterpretations.$inferInsert, 'tenantId'>,
    tx: TransactionScope,
  ): Promise<void> {
    await this.exec(tx)
      .insert(supportAdminInterpretations)
      .values({ ...input, tenantId: requireTenantId(scope) });
  }

  async interpretation(
    scope: TenantContext,
    id: string,
    tx?: unknown,
  ): Promise<InterpretationRow | null> {
    const [row] = await this.exec(tx)
      .select()
      .from(supportAdminInterpretations)
      .where(
        and(
          eq(supportAdminInterpretations.tenantId, requireTenantId(scope)),
          eq(supportAdminInterpretations.id, id),
        ),
      );
    return row ?? null;
  }

  async claimInterpretation(
    scope: TenantContext,
    now: Date,
    leaseMs: number,
    tx: TransactionScope,
  ): Promise<InterpretationRow | null> {
    const tenantId = requireTenantId(scope);
    const [due] = await this.exec(tx)
      .select()
      .from(supportAdminInterpretations)
      .where(
        and(
          eq(supportAdminInterpretations.tenantId, tenantId),
          sql`(state='QUEUED' OR (state='RUNNING' AND claimed_until < ${now}))`,
        ),
      )
      .orderBy(asc(supportAdminInterpretations.createdAt))
      .limit(1)
      .for('update', { skipLocked: true });
    if (due === undefined) return null;
    const [row] = await this.exec(tx)
      .update(supportAdminInterpretations)
      .set({
        state: 'RUNNING',
        attempts: due.attempts + 1,
        claimedUntil: new Date(now.getTime() + leaseMs),
      })
      .where(
        and(
          eq(supportAdminInterpretations.tenantId, tenantId),
          eq(supportAdminInterpretations.id, due.id),
        ),
      )
      .returning();
    return row ?? null;
  }

  async settleInterpretation(
    scope: TenantContext,
    row: Pick<InterpretationRow, 'id' | 'attempts'>,
    input: {
      readonly state: SupportInterpretationState;
      readonly reply: unknown;
      readonly costMicros: bigint;
      readonly now: Date;
    },
    tx: TransactionScope,
  ): Promise<boolean> {
    const rows = await this.exec(tx)
      .update(supportAdminInterpretations)
      .set({
        state: input.state,
        reply: input.reply,
        costMicros: sql`cost_micros + ${input.costMicros}`,
        reservedMicros: 0n,
        claimedUntil: null,
        finishedAt: input.now,
      })
      .where(
        and(
          eq(supportAdminInterpretations.tenantId, requireTenantId(scope)),
          eq(supportAdminInterpretations.id, row.id),
          eq(supportAdminInterpretations.attempts, row.attempts),
          eq(supportAdminInterpretations.state, 'RUNNING'),
        ),
      )
      .returning({ id: supportAdminInterpretations.id });
    return rows.length > 0;
  }

  async setMessage(scope: TenantContext, id: string, messageId: number, tx: TransactionScope) {
    await this.exec(tx)
      .update(supportAdminInterpretations)
      .set({ messageId })
      .where(
        and(
          eq(supportAdminInterpretations.tenantId, requireTenantId(scope)),
          eq(supportAdminInterpretations.id, id),
        ),
      );
  }

  async setReservation(scope: TenantContext, id: string, micros: bigint, tx: TransactionScope) {
    await this.exec(tx)
      .update(supportAdminInterpretations)
      .set({ reservedMicros: micros })
      .where(
        and(
          eq(supportAdminInterpretations.tenantId, requireTenantId(scope)),
          eq(supportAdminInterpretations.id, id),
        ),
      );
  }

  /** Spent plus reserved since an instant. The caller holds `lockSpending`. */
  async spentSince(scope: TenantContext, since: Date, tx?: unknown): Promise<bigint> {
    const result = await this.exec(tx).execute(sql`
      SELECT coalesce(sum(cost_micros + reserved_micros),0)::text AS spent
        FROM support_admin_interpretations
       WHERE tenant_id=${requireTenantId(scope)} AND created_at >= ${since}`);
    return BigInt((result.rows[0] as { spent: string }).spent);
  }
  /** What was really spent, without what is only reserved for calls still waiting. */
  async settledSince(scope: TenantContext, since: Date, tx?: unknown): Promise<bigint> {
    const result = await this.exec(tx).execute(sql`
      SELECT coalesce(sum(cost_micros),0)::text AS spent FROM support_admin_interpretations
       WHERE tenant_id=${requireTenantId(scope)} AND created_at >= ${since}`);
    return BigInt((result.rows[0] as { spent: string }).spent);
  }
  async lockSpending(scope: TenantContext, tx: TransactionScope): Promise<void> {
    await this.exec(tx).execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended('admin-ai:' || ${requireTenantId(scope)}::text,0))`,
    );
  }

  // --- reminders ----------------------------------------------------------------------------

  /**
   * Open incidents past their review time whose next reminder has come. An older record with
   * no deadline keeps the existing rule: 24 hours after it was last changed.
   */
  async dueReminders(scope: TenantContext, now: Date, tx?: unknown) {
    const tenantId = requireTenantId(scope);
    const result = await this.exec(tx).execute(sql`
      SELECT i.id, i.title, i.kind, i.version, d.deadline, r.next_at AS "nextAt",
             r.deadline_at AS "knownDeadline"
        FROM incidents i
        CROSS JOIN LATERAL (SELECT coalesce((i.support_audience->>'reviewAt')::timestamptz,
                                            i.updated_at + interval '24 hours') AS deadline) d
        LEFT JOIN incident_review_reminders r ON r.tenant_id=i.tenant_id AND r.incident_id=i.id
       WHERE i.tenant_id=${tenantId} AND i.status='ACTIVE' AND i.customer_message IS NOT NULL
         AND d.deadline <= ${now}
         AND (r.incident_id IS NULL OR r.deadline_at <> d.deadline OR r.next_at <= ${now})
       ORDER BY d.deadline, i.id LIMIT 50`);
    return (
      result.rows as {
        id: string;
        title: string;
        kind: 'INCIDENT' | 'MAINTENANCE';
        version: number;
        deadline: string;
        nextAt: string | null;
        knownDeadline: string | null;
      }[]
    ).map((r) => ({
      ...r,
      deadline: new Date(r.deadline),
      nextAt: r.nextAt === null ? null : new Date(r.nextAt),
      knownDeadline: r.knownDeadline === null ? null : new Date(r.knownDeadline),
    }));
  }

  async overdueCount(scope: TenantContext, now: Date): Promise<number> {
    const result = await this.db.execute(sql`
      SELECT count(*)::int AS n FROM incidents i
       WHERE i.tenant_id=${requireTenantId(scope)} AND i.status='ACTIVE' AND i.customer_message IS NOT NULL
         AND coalesce((i.support_audience->>'reviewAt')::timestamptz, i.updated_at + interval '24 hours') <= ${now}`);
    return (result.rows[0] as { n: number }).n;
  }

  /** How often the model and the fixed rules read the same sentence alike, in thirty days. */
  async shadowCounts(scope: TenantContext, since: Date) {
    const result = await this.db.execute(sql`
      SELECT count(*)::int AS compared, count(*) FILTER (WHERE reply->>'agreed'='true')::int AS agreed
        FROM support_admin_interpretations
       WHERE tenant_id=${requireTenantId(scope)} AND shadow AND state='DONE' AND created_at >= ${since}`);
    return result.rows[0] as { compared: number; agreed: number };
  }

  /** The instant an open incident needs a fresh look, by the same rule `dueReminders` uses. */
  async deadlineOf(scope: TenantContext, incidentId: string, tx?: unknown): Promise<Date | null> {
    const result = await this.exec(tx).execute(sql`
      SELECT coalesce((support_audience->>'reviewAt')::timestamptz, updated_at + interval '24 hours') AS at
        FROM incidents WHERE tenant_id=${requireTenantId(scope)} AND id=${incidentId}`);
    const row = result.rows[0] as { at: string } | undefined;
    return row ? new Date(row.at) : null;
  }

  async reminder(scope: TenantContext, incidentId: string, tx?: TransactionScope) {
    const base = this.exec(tx)
      .select()
      .from(incidentReviewReminders)
      .where(
        and(
          eq(incidentReviewReminders.tenantId, requireTenantId(scope)),
          eq(incidentReviewReminders.incidentId, incidentId),
        ),
      );
    const [row] = tx === undefined ? await base : await base.for('update');
    return row ?? null;
  }

  async saveReminder(
    scope: TenantContext,
    input: {
      readonly incidentId: string;
      readonly deadlineAt: Date;
      readonly nextAt: Date;
      readonly notifiedFor: Date | null;
      readonly now: Date;
    },
    tx: TransactionScope,
  ): Promise<void> {
    const notified =
      input.notifiedFor === null
        ? {}
        : {
            lastNotifiedFor: input.notifiedFor,
            notifiedCount: sql`incident_review_reminders.notified_count + 1`,
          };
    await this.exec(tx)
      .insert(incidentReviewReminders)
      .values({
        tenantId: requireTenantId(scope),
        incidentId: input.incidentId,
        deadlineAt: input.deadlineAt,
        nextAt: input.nextAt,
        lastNotifiedFor: input.notifiedFor,
        notifiedCount: input.notifiedFor === null ? 0 : 1,
        updatedAt: input.now,
      })
      .onConflictDoUpdate({
        target: [incidentReviewReminders.tenantId, incidentReviewReminders.incidentId],
        set: {
          deadlineAt: input.deadlineAt,
          nextAt: input.nextAt,
          ...notified,
          updatedAt: input.now,
        },
      });
  }

  // --- counts and bounded questions -----------------------------------------------------------

  async counts(scope: TenantContext, key: AdminKey, now: Date) {
    const tenantId = requireTenantId(scope);
    const result = await this.db.execute(sql`
      SELECT
       (SELECT count(*) FROM incidents WHERE tenant_id=${tenantId} AND status='ACTIVE')::int AS incidents,
       (SELECT count(*) FROM incidents i WHERE i.tenant_id=${tenantId} AND i.status='ACTIVE' AND i.customer_message IS NOT NULL
          AND coalesce((i.support_audience->>'reviewAt')::timestamptz, i.updated_at + interval '24 hours') <= ${now})::int AS "reviewDue",
       (SELECT count(*) FROM support_instructions s LEFT JOIN incidents n ON n.tenant_id=s.tenant_id AND n.id=s.incident_id
         WHERE s.tenant_id=${tenantId} AND s.state='ACTIVE' AND (s.expires_at IS NULL OR s.expires_at > ${now})
           AND (s.incident_id IS NULL OR n.status='ACTIVE'))::int AS instructions,
       (SELECT count(*) FROM support_proposals WHERE tenant_id=${tenantId} AND admin_id=${key.adminId}
          AND state='PENDING' AND expires_at > ${now})::int AS pending,
       (SELECT count(DISTINCT w.customer_id) FROM incident_customers w JOIN incidents n ON n.tenant_id=w.tenant_id AND n.id=w.incident_id
         WHERE w.tenant_id=${tenantId} AND n.status='ACTIVE' AND w.state IN ('WAITING','PENDING','HUMAN_OWNED'))::int AS waiting`);
    return result.rows[0] as {
      incidents: number;
      reviewDue: number;
      instructions: number;
      pending: number;
      waiting: number;
    };
  }

  /** What customers asked about, from structured outcomes and never from message text. */
  async topics(scope: TenantContext, from: Date, to: Date) {
    const tenantId = requireTenantId(scope);
    const result = await this.db.execute(sql`
      SELECT topic, count(DISTINCT thread)::int AS count FROM (
        SELECT topic, 'B'||conversation_id AS thread FROM support_ai_jobs
         WHERE tenant_id=${tenantId} AND topic IS NOT NULL AND created_at >= ${from} AND created_at < ${to}
        UNION ALL SELECT topic, 'T'||ticket_id FROM support_ai_ticket_jobs
         WHERE tenant_id=${tenantId} AND topic IS NOT NULL AND created_at >= ${from} AND created_at < ${to}
      ) t GROUP BY topic ORDER BY count DESC, topic LIMIT 10`);
    const threads = await this.db.execute(sql`
      SELECT (SELECT count(DISTINCT conversation_id) FROM business_messages
               WHERE tenant_id=${tenantId} AND origin='INBOUND' AND sent_at >= ${from} AND sent_at < ${to})::int
           + (SELECT count(DISTINCT ticket_id) FROM ticket_messages
               WHERE tenant_id=${tenantId} AND sender_type='CUSTOMER' AND created_at >= ${from} AND created_at < ${to})::int AS threads`);
    return {
      topics: result.rows as { topic: string; count: number }[],
      conversations: (threads.rows[0] as { threads: number }).threads,
    };
  }

  async expiredPreviews(scope: TenantContext, now: Date, tx: TransactionScope): Promise<void> {
    await this.exec(tx)
      .update(supportProposals)
      .set({ state: 'SUPERSEDED', decidedAt: now })
      .where(
        and(
          eq(supportProposals.tenantId, requireTenantId(scope)),
          eq(supportProposals.state, 'PENDING'),
          lte(supportProposals.expiresAt, now),
        ),
      );
  }
}
