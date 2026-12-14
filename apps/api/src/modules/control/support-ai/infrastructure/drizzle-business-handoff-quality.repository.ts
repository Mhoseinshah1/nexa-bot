import { sql } from 'drizzle-orm';
import type { SupportAiHandoffQualityLabel, TenantContext } from '@nexa/contracts';
import type { Database } from '../../../../infrastructure/persistence/database.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import type {
  BusinessHandoffQualityRecords,
  SupportHandoffQualityRecord,
} from '../application/support-handoff-quality.service.js';

// Read exactly the job linked by the escalation. The correlated lookup also keeps the reporting
// plan from hashing every job in a tenant when only the handoffs in its window are needed.
export const BUSINESS_HANDOFF_QUALITY_ROWS = sql`
  SELECT e.id, e.created_at AS occurred_at, e.reason, e.handoff_kind, j.topic,
         j.budget_handoff_reason AS budget_reason, e.quality_label
    FROM business_conversation_escalations e
    LEFT JOIN LATERAL (
      SELECT j.topic, j.budget_handoff_reason, j.conversation_id, j.kind, j.handoff_reason
      FROM support_ai_jobs j
      WHERE e.job_id IS NOT NULL AND j.tenant_id = e.tenant_id AND j.id = e.job_id
      LIMIT 1
    ) j ON j.conversation_id = e.conversation_id AND j.kind = 'AUTO_DECISION' AND j.handoff_reason = e.reason`;

@ScopeBound()
export class DrizzleBusinessHandoffQualityRepository implements BusinessHandoffQualityRecords {
  constructor(private readonly db: Pick<Database, 'execute'>) {}

  async read(scope: TenantContext, ids: readonly string[]) {
    if (ids.length === 0) return [];
    const botInstanceId = scope.botInstanceId ?? null;
    const { rows } = await this.db.execute<SupportHandoffQualityRecord>(sql`
      ${BUSINESS_HANDOFF_QUALITY_ROWS}
      JOIN business_conversations c ON c.tenant_id = e.tenant_id AND c.id = e.conversation_id
      WHERE e.tenant_id = ${scope.tenantId}::uuid
        AND (${botInstanceId}::uuid IS NULL OR c.bot_instance_id = ${botInstanceId}::uuid)
        AND e.id = ANY(ARRAY[${sql.join(
          ids.map((id) => sql`${id}::uuid`),
          sql`, `,
        )}])`);
    return rows;
  }

  async lock(scope: TenantContext, id: string, tx: TransactionScope) {
    const botInstanceId = scope.botInstanceId ?? null;
    const { rows } = await tx.tx.execute<SupportHandoffQualityRecord>(sql`
      ${BUSINESS_HANDOFF_QUALITY_ROWS}
      JOIN business_conversations c ON c.tenant_id = e.tenant_id AND c.id = e.conversation_id
      WHERE e.tenant_id = ${scope.tenantId}::uuid AND e.id = ${id}::uuid
        AND (${botInstanceId}::uuid IS NULL OR c.bot_instance_id = ${botInstanceId}::uuid)
      FOR UPDATE OF e`);
    return rows[0] ?? null;
  }

  async label(
    scope: TenantContext,
    id: string,
    label: SupportAiHandoffQualityLabel,
    tx: TransactionScope,
  ) {
    // The caller holds the authoritative escalation lock after the tenant and bot checks.
    const { rows } = await tx.tx
      .execute(sql`UPDATE business_conversation_escalations SET quality_label = ${label}
      WHERE tenant_id = ${scope.tenantId}::uuid AND id = ${id}::uuid RETURNING id`);
    return rows.length === 1;
  }
}
