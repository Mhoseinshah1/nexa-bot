import { sql } from 'drizzle-orm';
import type { SupportAiHandoffQualityLabel, TenantContext } from '@nexa/contracts';
import type { Database } from '../../../../infrastructure/persistence/database.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import type {
  TicketHandoffQualityRecords,
  SupportHandoffQualityRecord,
} from '../application/support-handoff-quality.service.js';

// The completed job is historical evidence. The ticket's mutable hold is overwritten by
// human replies or new control epochs, which would otherwise erase earlier labels. `finish`
// stores the terminal timestamp in updated_at even when a guard produces no model decision.
export const TICKET_HANDOFF_QUALITY_ROWS = sql`
  SELECT j.id, coalesce(j.decided_at, j.updated_at) AS occurred_at, j.handoff_reason AS reason,
         NULL::text AS handoff_kind, j.topic, j.budget_handoff_reason AS budget_reason, j.quality_label
    FROM support_ai_ticket_jobs j`;

@ScopeBound()
export class DrizzleTicketHandoffQualityRepository implements TicketHandoffQualityRecords {
  constructor(private readonly db: Pick<Database, 'execute'>) {}

  async read(scope: TenantContext, ticketId: string) {
    const botInstanceId = scope.botInstanceId ?? null;
    const { rows } = await this.db.execute<SupportHandoffQualityRecord>(sql`
      ${TICKET_HANDOFF_QUALITY_ROWS}
      JOIN tickets t ON t.tenant_id = j.tenant_id AND t.id = j.ticket_id
      WHERE j.tenant_id = ${scope.tenantId}::uuid AND t.id = ${ticketId}::uuid
        AND (${botInstanceId}::uuid IS NULL OR t.bot_instance_id = ${botInstanceId}::uuid)
        AND j.state = 'DONE' AND j.handoff_reason IS NOT NULL
      ORDER BY occurred_at DESC, j.id DESC LIMIT 20`);
    return rows;
  }

  async lock(scope: TenantContext, id: string, tx: TransactionScope) {
    const botInstanceId = scope.botInstanceId ?? null;
    const { rows } = await tx.tx.execute<SupportHandoffQualityRecord>(sql`
      ${TICKET_HANDOFF_QUALITY_ROWS}
      JOIN tickets t ON t.tenant_id = j.tenant_id AND t.id = j.ticket_id
      WHERE j.tenant_id = ${scope.tenantId}::uuid AND j.id = ${id}::uuid
        AND (${botInstanceId}::uuid IS NULL OR t.bot_instance_id = ${botInstanceId}::uuid)
        AND j.state = 'DONE' AND j.handoff_reason IS NOT NULL
      FOR UPDATE OF j`);
    return rows[0] ?? null;
  }

  async label(
    scope: TenantContext,
    id: string,
    label: SupportAiHandoffQualityLabel,
    tx: TransactionScope,
  ) {
    // The caller holds the authoritative terminal job lock after the tenant and bot checks.
    const { rows } = await tx.tx
      .execute(sql`UPDATE support_ai_ticket_jobs SET quality_label = ${label}
      WHERE tenant_id = ${scope.tenantId}::uuid AND id = ${id}::uuid
        AND state = 'DONE' AND handoff_reason IS NOT NULL RETURNING id`);
    return rows.length === 1;
  }
}
