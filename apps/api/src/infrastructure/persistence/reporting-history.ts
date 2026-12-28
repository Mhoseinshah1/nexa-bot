import {
  SALE_ORDER_ORIGINS,
  SALE_ORDER_PURPOSES,
  type ReportComparisonIssue,
} from '@nexa/contracts';
import { sql } from 'drizzle-orm';
import type { Executor } from './database.js';

type ComparisonHistoryIssue = Extract<
  ReportComparisonIssue,
  'TENANT_HISTORY_INCOMPLETE' | 'LEGACY_BASELINE_UNVERIFIED'
>;

/** Checks evidence for each comparison window without treating imported rows as NEXA activity. */
export async function readReportingHistoryIssues(
  executor: Executor,
  tenantId: string,
  starts: readonly Date[],
): Promise<ReadonlyMap<number, ComparisonHistoryIssue>> {
  if (starts.length === 0) return new Map();
  const result = await executor.execute<{
    start_at: Date | string;
    issue: ComparisonHistoryIssue | null;
  }>(sql`
    WITH history AS MATERIALIZED (
      SELECT t.id, t.created_at,
             (EXISTS (SELECT 1 FROM legacy_import_runs r
                       WHERE r.tenant_id = t.id AND r.mode = 'APPLY' AND r.rows_imported > 0)
              OR EXISTS (SELECT 1 FROM legacy_invoice_archive_runs a
                          WHERE a.tenant_id = t.id AND a.promoted_rows > 0)
              OR EXISTS (SELECT 1 FROM legacy_history_records h WHERE h.tenant_id = t.id))
               AS migrated,
             (SELECT min(r.finished_at) FROM legacy_import_runs r
               WHERE r.tenant_id = t.id AND r.mode = 'APPLY'
                 AND r.status = 'COMPLETED' AND r.rows_imported > 0) AS first_apply_at
        FROM tenants t WHERE t.id = ${tenantId}::uuid
    )
    SELECT boundary.start_at,
           CASE
             WHEN boundary.start_at < h.created_at THEN 'TENANT_HISTORY_INCOMPLETE'
             WHEN h.migrated AND h.first_apply_at IS NULL THEN 'LEGACY_BASELINE_UNVERIFIED'
             WHEN boundary.start_at < h.first_apply_at THEN 'LEGACY_BASELINE_UNVERIFIED'
             WHEN h.migrated AND NOT EXISTS (
               SELECT 1 FROM (SELECT * FROM orders WHERE business_domain = 'VPN') o
                WHERE o.tenant_id = h.id
                  AND o.state IN ('PAID', 'REFUNDED')
                  AND o.source = 'NEXA'
                  AND o.origin = ANY(${sql.param([...SALE_ORDER_ORIGINS])}::text[])
                  AND o.purpose = ANY(${sql.param([...SALE_ORDER_PURPOSES])}::text[])
                  AND o.created_at < boundary.start_at
                  AND o.settled_at < boundary.start_at
             ) THEN 'LEGACY_BASELINE_UNVERIFIED'
           END AS issue
      FROM history h
      CROSS JOIN unnest(${sql.param(starts.map((start) => start.toISOString()))}::timestamptz[])
        AS boundary(start_at)
  `);
  const issues = new Map<number, ComparisonHistoryIssue>();
  for (const row of result.rows) {
    if (row.issue !== null) issues.set(new Date(row.start_at).getTime(), row.issue);
  }
  return issues;
}
