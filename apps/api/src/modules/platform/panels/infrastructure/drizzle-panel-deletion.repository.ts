import type { TenantContext } from '@nexa/contracts';
import { sql } from 'drizzle-orm';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import type {
  PanelDeletionFacts,
  PanelDeletionRepository,
} from '../application/panel-deletion.service.js';

/** Reads and marks inside the caller's transaction only, so a decision and its write agree. */
export class DrizzlePanelDeletionRepository implements PanelDeletionRepository {
  async facts(
    scope: TenantContext,
    panelId: string,
    now: Date,
    lock: boolean,
    tx: TransactionScope,
  ): Promise<PanelDeletionFacts | null> {
    const { tenantId } = scope;
    if (lock) {
      // The lock a sale takes on the panel, so neither can slip past the other.
      await tx.tx.execute(
        sql`SELECT 1 FROM panels WHERE tenant_id = ${tenantId} AND id = ${panelId} FOR UPDATE`,
      );
    }
    const { rows } = await tx.tx.execute<{
      name: string;
      status: string;
      deleted_at: string | null;
      deleted_by: string | null;
      has_credentials: boolean;
      live_services: number;
      open_orders: number;
      products: number;
      services: number;
      orders: number;
    }>(sql`
      SELECT p.name, p.status, p.deleted_at::text, a.display_name AS deleted_by,
        EXISTS (SELECT 1 FROM panel_credentials c
          WHERE c.tenant_id = p.tenant_id AND c.panel_id = p.id
            AND num_nonnulls(c.username_ciphertext, c.password_ciphertext, c.api_token_ciphertext) > 0
        ) AS has_credentials,
        s.live AS live_services, s.total AS services,
        (SELECT count(*)::int FROM orders o
          WHERE o.tenant_id = p.tenant_id AND o.panel_id = p.id) AS orders,
        (SELECT count(*)::int FROM (
          SELECT r.order_id FROM panel_capacity_reservations r
          WHERE r.tenant_id = p.tenant_id AND r.panel_id = p.id
            AND r.expires_at > ${now.toISOString()}::timestamptz
          UNION
          SELECT o.id FROM orders o
          WHERE o.tenant_id = p.tenant_id AND o.panel_id = p.id AND o.state = 'AWAITING_PAYMENT'
        ) waiting) AS open_orders,
        (SELECT count(*)::int FROM products x
          WHERE x.tenant_id = p.tenant_id AND x.panel_id = p.id AND x.deleted_at IS NULL)
        + (SELECT count(*)::int FROM service_addons x
          WHERE x.tenant_id = p.tenant_id AND x.panel_id = p.id AND x.deleted_at IS NULL)
        + (SELECT count(*)::int FROM service_addon_rates x
          WHERE x.tenant_id = p.tenant_id AND x.panel_id = p.id AND x.deleted_at IS NULL) AS products
      FROM panels p
      LEFT JOIN admins a ON a.id = p.deleted_by
      CROSS JOIN LATERAL (
        SELECT count(*)::int AS total,
          (count(*) FILTER (WHERE v.state <> 'TERMINATED'))::int AS live
        FROM services v WHERE v.tenant_id = p.tenant_id AND v.panel_id = p.id
      ) s
      WHERE p.tenant_id = ${tenantId} AND p.id = ${panelId}`);
    const [row] = rows;
    return row === undefined
      ? null
      : {
          name: row.name,
          status: row.status,
          deletedAt: row.deleted_at === null ? null : new Date(row.deleted_at),
          deletedBy: row.deleted_by,
          hasCredentials: row.has_credentials,
          liveServices: row.live_services,
          openOrders: row.open_orders,
          products: row.products,
          services: row.services,
          orders: row.orders,
        };
  }

  async mark(
    scope: TenantContext,
    panelId: string,
    deleted: { readonly at: Date; readonly by: string } | null,
    now: Date,
    tx: TransactionScope,
  ): Promise<void> {
    await tx.tx.execute(sql`
      UPDATE panels SET deleted_at = ${deleted?.at.toISOString() ?? null}::timestamptz,
        deleted_by = ${deleted?.by ?? null}::uuid, updated_at = ${now.toISOString()}::timestamptz
      WHERE tenant_id = ${scope.tenantId} AND id = ${panelId}`);
  }
}
