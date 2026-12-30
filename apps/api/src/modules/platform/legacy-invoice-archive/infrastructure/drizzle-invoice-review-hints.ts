import { sql } from 'drizzle-orm';
import type { ActorContext, TenantContext } from '@nexa/contracts';
import type { Database } from '../../../../infrastructure/persistence/database.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';
import { requireTenantId } from '../../../../infrastructure/persistence/unit-of-work.js';
import type { PermissionGuard } from '../../access/application/permission-guard.js';
import {
  LEGACY_INVOICES_PII_PERMISSION,
  LEGACY_INVOICES_VIEW_PERMISSION,
} from '../application/legacy-invoice-archive.service.js';

/** Owner-side import diagnostics only. Return input positions, never archived data or identity. */
@ScopeBound()
export class DrizzleInvoiceReviewHints {
  constructor(
    private readonly db: Database,
    private readonly guard: Pick<PermissionGuard, 'has'>,
  ) {}

  async matchingPositions(
    scope: TenantContext,
    actor: ActorContext,
    unmatched: readonly { ordinal: number; name: string }[],
  ): Promise<ReadonlySet<number>> {
    const positions = new Set<number>();
    if (
      unmatched.length === 0 ||
      !(await this.guard.has(scope, actor, LEGACY_INVOICES_VIEW_PERMISSION)) ||
      !(await this.guard.has(scope, actor, LEGACY_INVOICES_PII_PERMISSION))
    )
      return positions;
    const tenantId = requireTenantId(scope);
    for (let start = 0; start < unmatched.length; start += 2000) {
      const chunk = unmatched.slice(start, start + 2000);
      const rows = await this.db.execute(sql`
        SELECT x.ordinal FROM jsonb_to_recordset(${JSON.stringify(chunk)}::jsonb) AS x(ordinal integer, name text)
        WHERE EXISTS (SELECT 1 FROM legacy_invoice_archive h
          WHERE h.tenant_id=${tenantId} AND lower(h.username)=lower(x.name))`);
      for (const row of rows.rows) positions.add(Number(row['ordinal']));
    }
    return positions;
  }
}
