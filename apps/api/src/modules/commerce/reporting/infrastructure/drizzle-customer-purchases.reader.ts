import { sql, type SQL } from 'drizzle-orm';
import type {
  BusinessDomain,
  CurrencyCode,
  CustomerPurchasesPage,
  CustomerPurchasesReport,
  TenantContext,
  UserId,
} from '@nexa/contracts';
import type { Database } from '../../../../infrastructure/persistence/database.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';
import { requireTenantId } from '../../../../infrastructure/persistence/unit-of-work.js';
import type { CustomerPurchaseFacts, CustomerPurchaseReader } from '../application/ports.js';
import { ITEM, ITEM_JOINS, SALE } from './drizzle-profit.reader.js';

// A refund belongs to its completion window, even for an order settled earlier.
// Restrict both arms before materialising the dashboard's smaller working set.
function movements(tenantId: string, from: Date, to: Date, digitalOnly: boolean) {
  const section = digitalOnly ? sql`AND o.business_domain = 'DIGITAL'` : sql``;
  return sql`moved AS MATERIALIZED (
        SELECT o.customer_id, o.business_domain AS section, o.currency, o.settled_at AS at,
               o.total_amount AS amount, 1 AS bought
          FROM orders o
         WHERE o.tenant_id = ${tenantId} AND ${SALE} ${section}
           AND o.settled_at >= ${from} AND o.settled_at < ${to}
        UNION ALL
        SELECT o.customer_id, o.business_domain, r.currency, r.completed_at, -r.amount, 0
          FROM refunds r
          JOIN payments p ON p.tenant_id = r.tenant_id AND p.id = r.payment_id
          JOIN orders o ON o.tenant_id = r.tenant_id AND o.id = COALESCE(r.order_id, p.order_id)
         WHERE r.tenant_id = ${tenantId} AND r.state = 'COMPLETED' AND ${SALE} ${section}
           AND r.completed_at >= ${from} AND r.completed_at < ${to}
      )`;
}
const digitalTotals = sql`json_build_object(
          'buyers', (SELECT count(DISTINCT customer_id)::int FROM moved
                     WHERE section = 'DIGITAL' AND bought = 1),
          'totals', (SELECT COALESCE(json_agg(t ORDER BY t.currency), '[]') FROM (
            SELECT currency, sum(bought)::int AS orders,
              COALESCE(sum(amount) FILTER (WHERE bought = 1), 0)::text AS "paidMinor",
              COALESCE(-sum(amount) FILTER (WHERE bought = 0), 0)::text AS "refundedMinor",
              sum(amount)::text AS "netMinor"
            FROM moved WHERE section = 'DIGITAL' GROUP BY currency
          ) t)
        )`;

/** The purchases of one customer, `p` of sections `sections`, with what was returned of each. */
const bought = (tenantId: string, customerId: string, sections: readonly BusinessDomain[]) => sql`
  mine AS MATERIALIZED (
    SELECT o.* FROM orders o
     WHERE o.tenant_id = ${tenantId} AND o.customer_id = ${customerId} AND ${SALE}
       AND o.settled_at IS NOT NULL
       AND o.business_domain = ANY(${sql.param([...sections])}::text[])
  ), returned AS (
    SELECT COALESCE(r.order_id, p.order_id) AS order_id, r.currency, sum(r.amount) AS amount
      FROM payments p
      JOIN refunds r ON r.tenant_id = p.tenant_id AND r.payment_id = p.id
     WHERE p.tenant_id = ${tenantId} AND p.customer_id = ${customerId} AND r.state = 'COMPLETED'
     GROUP BY 1, 2
  )`;

/**
 * Purchases of both sections, per customer. What counts as one is the profit report's `SALE`, so a
 * customer's figures and the shop's come from the same orders.
 */
@ScopeBound()
export class DrizzleCustomerPurchasesReader implements CustomerPurchaseReader {
  constructor(private readonly db: Database) {}

  private async rows<T>(query: SQL): Promise<readonly T[]> {
    return (await this.db.execute(query)).rows as unknown as readonly T[];
  }

  async purchases(
    scope: TenantContext,
    customerId: UserId,
    filter: {
      readonly sections: readonly BusinessDomain[];
      readonly after: { readonly at: string; readonly id: string } | null;
    },
    limit: number,
  ): Promise<readonly (CustomerPurchasesPage['items'][number] & { readonly cursor: string })[]> {
    const tenantId = requireTenantId(scope);
    const rows = await this.rows<{
      id: string;
      code: string | null;
      section: BusinessDomain;
      title: string;
      quantity: number;
      settled_at: string;
      currency: CurrencyCode;
      paid: string;
      refunded: string;
      position: string;
    }>(sql`
      WITH ${bought(tenantId, customerId, filter.sections)}
      SELECT o.id, o.code, COALESCE(dl.quantity, 1)::int AS quantity, o.settled_at, o.currency,
             o.total_amount::text AS paid, COALESCE(b.amount, 0)::text AS refunded, ${ITEM},
             to_char(o.settled_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
               || '|' || o.id AS position
        FROM mine o ${ITEM_JOINS}
        LEFT JOIN returned b ON b.order_id = o.id AND b.currency = o.currency
       ${
         filter.after === null
           ? sql``
           : sql`WHERE (o.settled_at, o.id) < (${filter.after.at}::timestamptz, ${filter.after.id}::uuid)`
       }
       ORDER BY o.settled_at DESC, o.id DESC LIMIT ${limit}`);
    return rows.map((row) => ({
      orderId: row.id,
      code: row.code,
      section: row.section,
      title: row.title,
      quantity: row.quantity,
      settledAt: new Date(row.settled_at).toISOString(),
      currency: row.currency,
      paidMinor: row.paid,
      refundedMinor: row.refunded,
      cursor: row.position,
    }));
  }

  async totals(
    scope: TenantContext,
    customerId: UserId,
    sections: readonly BusinessDomain[],
  ): Promise<CustomerPurchasesPage['totals']> {
    const tenantId = requireTenantId(scope);
    const rows = await this.rows<{
      section: BusinessDomain;
      currency: CurrencyCode;
      orders: number;
      paid: string;
      refunded: string;
      last_at: string;
    }>(sql`
      WITH ${bought(tenantId, customerId, sections)}
      SELECT o.business_domain AS section, o.currency, count(*)::int AS orders,
             sum(o.total_amount)::text AS paid, COALESCE(sum(b.amount), 0)::text AS refunded,
             max(o.settled_at) AS last_at
        FROM mine o LEFT JOIN returned b ON b.order_id = o.id AND b.currency = o.currency
       GROUP BY 1, 2 ORDER BY 1 DESC, 2`);
    return rows.map((row) => ({
      section: row.section,
      currency: row.currency,
      orders: row.orders,
      paidMinor: row.paid,
      refundedMinor: row.refunded,
      lastAt: new Date(row.last_at).toISOString(),
    }));
  }

  async digitalSales(
    scope: TenantContext,
    boundaries: readonly Date[],
  ): Promise<CustomerPurchaseFacts['digitalSales']> {
    const tenantId = requireTenantId(scope);
    const from = boundaries[0];
    const to = boundaries.at(-1);
    if (!from || !to || boundaries.length < 2) return { buyers: 0, totals: [] };
    const [row] = await this.rows<Pick<CustomerPurchaseFacts, 'digitalSales'>>(sql`
      WITH ${movements(tenantId, from, to, true)}
      SELECT ${digitalTotals} AS "digitalSales"`);
    if (row === undefined) throw new Error('The digital sales aggregate returned no row.');
    return row.digitalSales;
  }

  private async periodRows<T>(query: SQL): Promise<readonly T[]> {
    return this.db.transaction(
      async (tx) => {
        await tx.execute(sql`SET LOCAL jit = off`);
        return (await tx.execute(query)).rows as unknown as readonly T[];
      },
      { accessMode: 'read only' },
    );
  }

  async period(
    scope: TenantContext,
    boundaries: readonly Date[],
    currency: CurrencyCode,
    top: number,
  ): Promise<CustomerPurchaseFacts> {
    const [from, to] = [boundaries[0], boundaries.at(-1)];
    if (from === undefined || to === undefined || boundaries.length < 2) {
      return {
        currencies: [],
        buyers: { vpnOnly: 0, digitalOnly: 0, both: 0 },
        digitalSales: { buyers: 0, totals: [] },
        orders: 0,
        net: [],
        top: [],
      };
    }
    const tenantId = requireTenantId(scope);
    const bounds = sql`${sql.param(boundaries.map((at) => at.toISOString()))}::timestamptz[]`;
    // Compilation of the full period query is costlier than its benefit.
    // The smaller digital-only and single-customer reads retain their plans.
    const [row] = await this.periodRows<{
      currencies: CurrencyCode[];
      buyers: { vpnOnly: number; digitalOnly: number; both: number };
      orders: number;
      net: { bucket: number; section: BusinessDomain; amount: string }[];
      top: CustomerPurchasesReport['top'];
      digitalSales: NonNullable<CustomerPurchasesReport['digitalSales']>;
    }>(sql`
      WITH ${movements(tenantId, from, to, false)}, chosen AS (SELECT * FROM moved WHERE currency = ${currency}),
      person AS (
        SELECT customer_id, sum(bought)::int AS orders, sum(amount) AS net,
               COALESCE(sum(amount) FILTER (WHERE section = 'VPN'), 0) AS vpn,
               COALESCE(sum(amount) FILTER (WHERE section = 'DIGITAL'), 0) AS digital,
               bool_or(bought = 1 AND section = 'VPN') AS any_vpn,
               bool_or(bought = 1 AND section = 'DIGITAL') AS any_digital
          FROM chosen GROUP BY 1
      ), best AS (
        SELECT * FROM person WHERE orders > 0 ORDER BY net DESC, customer_id LIMIT ${top}
      )
      SELECT
        (SELECT COALESCE(json_agg(DISTINCT currency), '[]') FROM moved) AS currencies,
        (SELECT json_build_object(
           'vpnOnly', count(*) FILTER (WHERE any_vpn AND NOT any_digital),
           'digitalOnly', count(*) FILTER (WHERE any_digital AND NOT any_vpn),
           'both', count(*) FILTER (WHERE any_vpn AND any_digital)) FROM person) AS buyers,
        (SELECT COALESCE(sum(orders), 0)::int FROM person) AS orders,
        ${digitalTotals} AS "digitalSales",
        (SELECT COALESCE(json_agg(b), '[]') FROM (
           SELECT (width_bucket(at, ${bounds}) - 1)::int AS bucket, section,
                  sum(amount)::text AS amount
             FROM chosen GROUP BY 1, 2) b) AS net,
        (SELECT COALESCE(json_agg(json_build_object(
             'customerId', c.id,
             'name', NULLIF(trim(concat_ws(' ', c.first_name, c.last_name)), ''),
             'username', c.username, 'orders', best.orders, 'vpnMinor', best.vpn::text,
             'digitalMinor', best.digital::text, 'netMinor', best.net::text)
             ORDER BY best.net DESC, best.customer_id), '[]')
           FROM best JOIN customers c ON c.tenant_id = ${tenantId} AND c.id = best.customer_id)
          AS top`);
    if (row === undefined) throw new Error('The purchase report returned no row.');
    return { ...row, net: row.net.map((one) => ({ ...one, amount: BigInt(one.amount) })) };
  }
}
