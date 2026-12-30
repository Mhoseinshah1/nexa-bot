import { sql } from 'drizzle-orm';
import type { RecoveryKind, TemplateValues, TenantContext } from '@nexa/contracts';
import type { Database } from '../../../../infrastructure/persistence/database.js';
import { requireTenantId } from '../../../../infrastructure/persistence/unit-of-work.js';

/** The order snapshot is authoritative for digital checkout and expired orders.
 * Selections have no order yet. A newer variant revision is a different offer. */
function digitalOrder(tenantId: string, subjectId: string) {
  return sql`SELECT line_title AS title FROM orders
    WHERE tenant_id = ${tenantId} AND id = ${subjectId}
      AND business_domain = 'DIGITAL' AND purpose = 'DIGITAL_PRODUCT'`;
}

export async function isDigitalRecovery(
  db: Database,
  scope: TenantContext,
  subjectId: string,
): Promise<boolean> {
  const tenantId = requireTenantId(scope);
  const result = await db.execute(sql`
    SELECT EXISTS (${digitalOrder(tenantId, subjectId)}) OR EXISTS (
      SELECT 1 FROM digital_recovery_selections WHERE tenant_id = ${tenantId} AND id = ${subjectId}
    ) AS digital`);
  return result.rows[0]?.['digital'] === true;
}

export async function digitalRecoveryValues(
  db: Database,
  scope: TenantContext,
  kind: RecoveryKind,
  subjectId: string,
): Promise<TemplateValues | null> {
  const tenantId = requireTenantId(scope);
  const result = await db.execute(
    kind === 'SELECTION'
      ? sql`SELECT v.title_fa AS title FROM digital_recovery_selections d
            JOIN dp_variants v ON v.tenant_id = d.tenant_id AND v.id = d.variant_id
              AND v.revision = d.revision
            WHERE d.tenant_id = ${tenantId} AND d.id = ${subjectId}`
      : digitalOrder(tenantId, subjectId),
  );
  const title = result.rows[0]?.['title'];
  return typeof title === 'string' ? { title } : null;
}
