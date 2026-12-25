import { sql } from 'drizzle-orm';
import { TICKET_ACTIVE_STATUSES, type TenantContext } from '@nexa/contracts';
import type { Database } from '../../../../infrastructure/persistence/database.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';
import { requireTenantId } from '../../../../infrastructure/persistence/unit-of-work.js';
import { digitalDeliveredAt } from '../../digital-fulfillment/infrastructure/delivered-at-sql.js';
import type { OrderWarranty, OrderWarrantyReader } from '../application/warranty-ticket.service.js';

@ScopeBound()
export class DrizzleOrderWarrantyReader implements OrderWarrantyReader {
  constructor(private readonly db: Database) {}

  async warranty(scope: TenantContext, orderId: string): Promise<OrderWarranty | null> {
    const active = sql.join(
      TICKET_ACTIVE_STATUSES.map((status) => sql`${status}`),
      sql`, `,
    );
    const result = await this.db.execute(sql`
      SELECT o.customer_id, o.code, l.product_title,
             CASE WHEN o.state = 'PAID' THEN ${digitalDeliveredAt(sql`f`)}
                  + make_interval(days => (l.policy ->> 'warrantyDays')::int) END AS until,
             (SELECT t.id FROM tickets t
               WHERE t.tenant_id = o.tenant_id AND t.order_id = o.id AND t.status IN (${active})
               ORDER BY t.created_at DESC LIMIT 1) AS ticket_id
        FROM orders o
        JOIN dp_order_lines l ON l.tenant_id = o.tenant_id AND l.order_id = o.id
        LEFT JOIN dp_order_fulfillments f ON f.tenant_id = o.tenant_id AND f.order_id = o.id
       WHERE o.tenant_id = ${requireTenantId(scope)} AND o.id = ${orderId}
         AND o.business_domain = 'DIGITAL'
       LIMIT 1`);
    const row = result.rows[0] as
      | {
          customer_id: string;
          code: string | null;
          product_title: string;
          until: string | null;
          ticket_id: string | null;
        }
      | undefined;
    if (row === undefined) return null;
    return {
      customerId: row.customer_id,
      code: row.code,
      productTitle: row.product_title,
      until: row.until === null ? null : new Date(row.until),
      openTicketId: row.ticket_id,
    };
  }
}
