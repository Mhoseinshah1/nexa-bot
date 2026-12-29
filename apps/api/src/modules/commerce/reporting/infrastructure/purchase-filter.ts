import { sql, type SQL } from 'drizzle-orm';
import type { CustomerPurchaseFilter, AudienceDefinition } from '@nexa/contracts';
import { SALE } from './drizzle-profit.reader.js';

/** A gross settled-sale aggregate. A date-only range requires at least one sale. */
export function purchaseFilterPredicate(
  customer: SQL,
  filter: CustomerPurchaseFilter,
  scope?: { asOf: Date; sales: NonNullable<AudienceDefinition['qualifyingSales']> },
): SQL {
  const where: SQL[] = [
    sql`o.tenant_id = ${customer}.tenant_id`,
    sql`o.customer_id = ${customer}.id`,
    SALE,
    sql`o.settled_at IS NOT NULL`,
  ];
  if (scope) {
    const { asOf, sales } = scope;
    // Gross historic reports include refunds. A live qualifying sale must still be paid.
    where.push(sql`o.state='PAID' AND o.settled_at <= ${asOf.toISOString()}::timestamptz`);
    if (sales.period === 'TODAY') {
      where.push(
        sql`o.settled_at >= (SELECT date_trunc('day',${asOf.toISOString()}::timestamptz, tz.display_timezone) FROM tenants tz WHERE tz.id=${customer}.tenant_id)`,
      );
    } else if (sales.period !== 'ALL') {
      const from = asOf.getTime() - Number(sales.period) * 86400000;
      where.push(sql`o.settled_at >= ${new Date(from).toISOString()}::timestamptz`);
    }
    const { productIds, categoryIds } = sales;
    if (productIds.length || categoryIds.length) {
      const matches = (product: SQL, category: SQL) =>
        sql`(${product}=ANY(${sql.param(productIds)}::uuid[]) OR ${category}=ANY(${sql.param(categoryIds)}::uuid[]))`;
      where.push(sql`((o.business_domain='VPN' AND ${matches(sql`o.product_id`, sql`o.line_category_id`)}) OR
      (o.business_domain='DIGITAL' AND EXISTS (SELECT 1 FROM dp_order_lines l JOIN dp_variants v ON v.tenant_id=l.tenant_id AND v.id=l.variant_id
       JOIN dp_products p ON p.tenant_id=v.tenant_id AND p.id=v.product_id WHERE l.tenant_id=o.tenant_id AND l.order_id=o.id AND (${matches(sql`p.id`, sql`p.category_id`)} OR l.variant_id=ANY(${sql.param(productIds)}::uuid[])))))`);
    }
  }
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
