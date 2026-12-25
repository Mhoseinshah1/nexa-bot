import { sql, type SQL } from 'drizzle-orm';

/**
 * When a digital order's delivery was COMPLETED, for a `dp_order_fulfillments` row aliased `f`;
 * null while it is not delivered.
 *
 * An order an operator delivered was completed when that delivery was recorded. One delivered from
 * stock was completed by its settlement. The paid time of a hand-made order is therefore never
 * read as its delivery time.
 */
export function digitalDeliveredAt(f: SQL): SQL {
  return sql`(CASE WHEN ${f}.state = 'DELIVERED' THEN COALESCE(
      (SELECT done.delivered_at FROM dp_manual_steps step
         JOIN dp_manual_deliveries done
           ON done.tenant_id = step.tenant_id AND done.step_id = step.id
        WHERE step.tenant_id = ${f}.tenant_id AND step.order_id = ${f}.order_id
        ORDER BY done.delivered_at LIMIT 1),
      ${f}.settled_at) END)`;
}
