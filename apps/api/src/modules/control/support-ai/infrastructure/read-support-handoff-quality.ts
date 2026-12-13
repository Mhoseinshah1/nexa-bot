import { sql } from 'drizzle-orm';
import type { Executor } from '../../../../infrastructure/persistence/database.js';
import {
  handoffQualityCounts,
  type SupportHandoffQualityEvidence,
} from '../domain/support-handoff-quality.js';
import { BUSINESS_HANDOFF_QUALITY_ROWS } from './drizzle-business-handoff-quality.repository.js';
import { TICKET_HANDOFF_QUALITY_ROWS } from './drizzle-ticket-handoff-quality.repository.js';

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
  const business = await grouped(sql`${BUSINESS_HANDOFF_QUALITY_ROWS}
    WHERE e.tenant_id = ${tenantId}::uuid
      AND e.created_at >= ${start}::timestamptz AND e.created_at < ${end}::timestamptz`);
  const ticket = await grouped(sql`${TICKET_HANDOFF_QUALITY_ROWS}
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
