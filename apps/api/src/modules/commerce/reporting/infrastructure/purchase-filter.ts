import { sql, type SQL } from 'drizzle-orm';
import type { CustomerPurchaseFilter } from '@nexa/contracts';
import { SALE } from './drizzle-profit.reader.js';

/** A gross settled-sale aggregate. A date-only range requires at least one sale. */
export function purchaseFilterPredicate(customer: SQL, filter: CustomerPurchaseFilter): SQL {
  const where: SQL[] = [
    sql`o.tenant_id = ${customer}.tenant_id`,
    sql`o.customer_id = ${customer}.id`,
    SALE,
    sql`o.settled_at IS NOT NULL`,
  ];
  if (filter.from !== null) where.push(sql`o.settled_at >= ${filter.from}::timestamptz`);
  if (filter.before !== null) where.push(sql`o.settled_at < ${filter.before}::timestamptz`);
  const count = sql`count(*)`;
  const sum = sql`coalesce(sum(o.total_amount) FILTER (WHERE o.currency = ${filter.currency}), 0)`;
  const having: SQL[] = [];
  if (filter.minCount !== null) having.push(sql`${count} >= ${filter.minCount}`);
  if (filter.maxCount !== null) having.push(sql`${count} <= ${filter.maxCount}`);
  if (filter.minMinor !== null) having.push(sql`${sum} >= ${filter.minMinor}::numeric`);
  if (filter.maxMinor !== null) having.push(sql`${sum} <= ${filter.maxMinor}::numeric`);
  if (having.length === 0) having.push(sql`${count} > 0`);
  return sql`EXISTS (SELECT 1 FROM orders o WHERE ${sql.join(where, sql` AND `)} HAVING ${sql.join(having, sql` AND `)})`;
}
