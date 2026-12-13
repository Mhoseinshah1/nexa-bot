import { sql } from 'drizzle-orm';
import type { SupportAiHandoffLabelRequest, TenantContext } from '@nexa/contracts';
import type { Database, Executor } from '../../../../infrastructure/persistence/database.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import type {
  SupportHandoffQualityRecord,
  SupportHandoffQualityRecords,
} from '../application/support-handoff-quality.service.js';
import {
  handoffQualityCounts,
  type SupportHandoffQualityEvidence,
} from '../domain/support-handoff-quality.js';

// Read exactly the job linked by the escalation. The correlated lookup also keeps the reporting
// plan from hashing every job in a tenant when only the handoffs in its window are needed.
const BUSINESS = sql`
  SELECT e.id, e.created_at AS occurred_at, e.reason, e.handoff_kind, j.topic,
         j.budget_handoff_reason AS budget_reason, e.quality_label
    FROM business_conversation_escalations e
    LEFT JOIN LATERAL (
      SELECT j.topic, j.budget_handoff_reason, j.conversation_id, j.kind, j.handoff_reason
      FROM support_ai_jobs j
      WHERE e.job_id IS NOT NULL AND j.tenant_id = e.tenant_id AND j.id = e.job_id
      LIMIT 1
    ) j ON j.conversation_id = e.conversation_id AND j.kind = 'AUTO_DECISION' AND j.handoff_reason = e.reason`;

// The completed job is historical evidence. The ticket's mutable hold is overwritten by
// human replies or new control epochs, which would otherwise erase earlier labels. `finish`
// stores the terminal timestamp in updated_at even when a guard produces no model decision.
const TICKET = sql`
  SELECT j.id, coalesce(j.decided_at, j.updated_at) AS occurred_at, j.handoff_reason AS reason,
         NULL::text AS handoff_kind, j.topic, j.budget_handoff_reason AS budget_reason, j.quality_label
    FROM support_ai_ticket_jobs j`;

type Channel = SupportAiHandoffLabelRequest['channel'];

@ScopeBound()
export class DrizzleSupportHandoffQualityRepository implements SupportHandoffQualityRecords {
  constructor(private readonly db: Pick<Database, 'execute'>) {}

  async business(scope: TenantContext, ids: readonly string[]) {
    if (ids.length === 0) return [];
    const botInstanceId = scope.botInstanceId ?? null;
    const { rows } = await this.db.execute<SupportHandoffQualityRecord>(sql`
      ${BUSINESS}
      JOIN business_conversations c ON c.tenant_id = e.tenant_id AND c.id = e.conversation_id
      WHERE e.tenant_id = ${scope.tenantId}::uuid
        AND (${botInstanceId}::uuid IS NULL OR c.bot_instance_id = ${botInstanceId}::uuid)
        AND e.id = ANY(ARRAY[${sql.join(
          ids.map((id) => sql`${id}::uuid`),
          sql`, `,
        )}])`);
    return rows;
  }

  async ticket(scope: TenantContext, ticketId: string) {
    const botInstanceId = scope.botInstanceId ?? null;
    const { rows } = await this.db.execute<SupportHandoffQualityRecord>(sql`
      ${TICKET}
      JOIN tickets t ON t.tenant_id = j.tenant_id AND t.id = j.ticket_id
      WHERE j.tenant_id = ${scope.tenantId}::uuid AND t.id = ${ticketId}::uuid
        AND (${botInstanceId}::uuid IS NULL OR t.bot_instance_id = ${botInstanceId}::uuid)
        AND j.state = 'DONE' AND j.handoff_reason IS NOT NULL
      ORDER BY occurred_at DESC, j.id DESC LIMIT 20`);
    return rows;
  }

  async lock(scope: TenantContext, channel: Channel, id: string, tx: TransactionScope) {
    const botInstanceId = scope.botInstanceId ?? null;
    const query =
      channel === 'BUSINESS'
        ? sql`${BUSINESS}
          JOIN business_conversations c ON c.tenant_id = e.tenant_id AND c.id = e.conversation_id
          WHERE e.tenant_id = ${scope.tenantId}::uuid AND e.id = ${id}::uuid
            AND (${botInstanceId}::uuid IS NULL OR c.bot_instance_id = ${botInstanceId}::uuid)
          FOR UPDATE OF e`
        : sql`${TICKET}
          JOIN tickets t ON t.tenant_id = j.tenant_id AND t.id = j.ticket_id
          WHERE j.tenant_id = ${scope.tenantId}::uuid AND j.id = ${id}::uuid
            AND (${botInstanceId}::uuid IS NULL OR t.bot_instance_id = ${botInstanceId}::uuid)
            AND j.state = 'DONE' AND j.handoff_reason IS NOT NULL
          FOR UPDATE OF j`;
    return (await tx.tx.execute<SupportHandoffQualityRecord>(query)).rows[0] ?? null;
  }

  async label(
    scope: TenantContext,
    channel: Channel,
    id: string,
    label: SupportAiHandoffLabelRequest['label'],
    tx: TransactionScope,
  ): Promise<boolean> {
    const table =
      channel === 'BUSINESS' ? sql`business_conversation_escalations` : sql`support_ai_ticket_jobs`;
    // The caller holds the authoritative row lock after the tenant and bot checks above.
    const { rows } = await tx.tx.execute(sql`UPDATE ${table} SET quality_label = ${label}
      WHERE tenant_id = ${scope.tenantId}::uuid AND id = ${id}::uuid RETURNING id`);
    return rows.length === 1;
  }
}

export async function readSupportHandoffQualityCounts(
  executor: Pick<Executor, 'execute'>,
  tenantId: string,
  start: string,
  end: string,
) {
  const grouped = async (rows: ReturnType<typeof sql>) =>
    (
      await executor.execute<SupportHandoffQualityEvidence & { n: number }>(sql`
      SELECT reason, handoff_kind, topic, budget_reason, quality_label, count(*)::int AS n
      FROM (${rows}) AS handoffs
      GROUP BY reason, handoff_kind, topic, budget_reason, quality_label`)
    ).rows;
  const business = await grouped(sql`${BUSINESS}
    WHERE e.tenant_id = ${tenantId}::uuid
      AND e.created_at >= ${start}::timestamptz AND e.created_at < ${end}::timestamptz`);
  const ticket = await grouped(sql`${TICKET}
    WHERE j.tenant_id = ${tenantId}::uuid AND j.state = 'DONE' AND j.handoff_reason IS NOT NULL
      AND coalesce(j.decided_at, j.updated_at) >= ${start}::timestamptz
      AND coalesce(j.decided_at, j.updated_at) < ${end}::timestamptz`);
  const reasonCounts = new Map<SupportHandoffQualityEvidence['reason'], number>();
  for (const { reason, n } of business)
    reasonCounts.set(reason, (reasonCounts.get(reason) ?? 0) + n);
  return {
    businessByReason: [...reasonCounts].map(([reason, count]) => ({ reason, count })),
    handoffQuality: {
      business: handoffQualityCounts(business),
      ticket: handoffQualityCounts(ticket),
    },
  };
}
