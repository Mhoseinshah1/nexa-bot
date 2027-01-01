import { sql, type SQL } from 'drizzle-orm';
import {
  ledgerReasonsIn,
  SALE_ORDER_ORIGINS,
  SALE_ORDER_PURPOSES,
  type BusinessDomain,
  type CurrencyCode,
  type ExpenseCategory,
  type ExpenseScope,
  type LedgerReason,
  type ProfitMissingPage,
  type ProfitSection,
  type TenantContext,
} from '@nexa/contracts';
import type { Database } from '../../../../infrastructure/persistence/database.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';
import { requireTenantId } from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  deliveredTrial,
  supplyEstimateEligible,
} from '../../costs/infrastructure/estimate-eligibility.js';
import { tonPaysMerchantFee } from '../../costs/infrastructure/provider-fee.js';
import { incompleteSupplierCosts } from '../../costs/infrastructure/supplier-cost.js';
import type { ProfitFacts, ProfitItem, ProfitProjection } from '../application/profit-statement.js';
import { profitReadBusy } from '../application/profit-read-queue.js';
import type { ProfitReader, Window } from '../application/ports.js';

const list = (values: readonly string[]) =>
  sql`ARRAY[${sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  )}]::text[]`;
const COMMISSION: readonly LedgerReason[] = [
  ...ledgerReasonsIn('REFERRAL_COMMISSION'),
  ...ledgerReasonsIn('REFERRAL_COMMISSION_REVERSAL'),
];
const REWARD: readonly LedgerReason[] = [
  ...ledgerReasonsIn('CASHBACK'),
  ...ledgerReasonsIn('CASHBACK_REVERSAL'),
  ...ledgerReasonsIn('GIFT'),
];
const UNCLASSIFIED: readonly LedgerReason[] = [
  ...ledgerReasonsIn('GIFT_CARD'),
  ...ledgerReasonsIn('ADMINISTRATIVE'),
];

/** An order that sold something, of either section. */
export const SALE = sql`(o.state IN ('PAID', 'REFUNDED') AND o.origin = ANY(${list(SALE_ORDER_ORIGINS)})
  AND (o.business_domain = 'DIGITAL' OR o.purpose = ANY(${list(SALE_ORDER_PURPOSES)})))`;

// Only P&L reads the cost of a trial. It is not a purchase, a refund, or
// revenue. Its effective components use the same precedence as paid orders.
const NATIVE_VPN = sql`o.source = 'NEXA' AND o.origin = 'STANDARD' AND o.business_domain = 'VPN'`;
// Revenue, refunds and attributed costs must describe the same population.
const PROFIT_SALE = sql`(${SALE} AND (o.business_domain = 'DIGITAL' OR ${NATIVE_VPN}))`;
const PROFIT_ORDER = sql`(${PROFIT_SALE} OR ${deliveredTrial(sql`o`)})`;

/** What an order `o` sold, by the names a report uses. Joined with `ITEM_JOINS`. */
export const ITEM = sql`o.business_domain AS section,
  CASE WHEN o.business_domain = 'DIGITAL' THEN dl.variant_id::text
       ELSE COALESCE(o.product_id::text, o.purpose) END AS item_key,
  CASE WHEN o.business_domain <> 'DIGITAL' THEN o.line_title
       WHEN dl.product_title = dl.variant_title THEN dl.product_title
       ELSE dl.product_title || ' · ' || dl.variant_title END AS title,
  CASE WHEN o.business_domain = 'DIGITAL' THEN dc.id::text ELSE pc.id::text END AS category_key,
  CASE WHEN o.business_domain = 'DIGITAL' THEN dc.title_fa ELSE pc.name END AS category`;
// A digital order can have multiple lines. Even a label-free sales projection
// must preserve their multiplicity. Refunds use DISTINCT on the original labels.
const DIGITAL_LINES = sql`LEFT JOIN dp_order_lines dl ON dl.tenant_id = o.tenant_id AND dl.order_id = o.id`;
export const ITEM_JOINS = sql`
  LEFT JOIN products pr ON pr.tenant_id = o.tenant_id AND pr.id = o.product_id
  LEFT JOIN product_categories pc ON pc.tenant_id = o.tenant_id AND pc.id = pr.category_id
  ${DIGITAL_LINES}
  LEFT JOIN dp_variants dv ON dv.tenant_id = o.tenant_id AND dv.id = dl.variant_id
  LEFT JOIN dp_products dp ON dp.tenant_id = o.tenant_id AND dp.id = dv.product_id
  LEFT JOIN dp_categories dc ON dc.tenant_id = o.tenant_id AND dc.id = dp.category_id`;

const TIER = sql`COALESCE(rt.tier_id::text, dl.buyer_reseller_tier->>'id', dl.reseller_tier_id::text) AS tier_id,
  COALESCE(rt.tier_name, dl.buyer_reseller_tier->>'name') AS tier_name`;
const TIER_JOINS = sql`
  LEFT JOIN order_reseller_terms rt ON rt.tenant_id = o.tenant_id AND rt.order_id = o.id`;

/**
 * `cost`: one row for each order of `sold` that has any cost on record, as `effectiveCosts` reads
 * it. A component charged for real is its charges; another is what settlement stated. `unknown`
 * says that a component has no amount in the order's currency.
 */
function costCtes(orders: SQL) {
  return sql`
  charged AS (
    SELECT ob.order_id, ob.component,
           CASE WHEN bool_or(ob.converted_amount IS NULL)
                 OR (ob.component='PROCUREMENT' AND ${incompleteSupplierCosts(sql`ob.tenant_id`, sql`ob.order_id`)}) THEN NULL
                ELSE sum(ob.converted_amount) END AS amount
      FROM order_cost_observations ob JOIN sold ON sold.id = ob.order_id
     WHERE ob.tenant_id = sold.tenant_id AND ob.amount IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM order_cost_observations later
                        WHERE later.tenant_id = ob.tenant_id AND later.supersedes_id = ob.id)
     GROUP BY 1, 2, ob.tenant_id
  ), stated AS (
    SELECT cl.order_id, cl.component,
           CASE WHEN bool_or(cl.converted_amount IS NULL) THEN NULL
                ELSE sum(cl.converted_amount) END AS amount
      FROM order_cost_lines cl ${orders}
     WHERE cl.tenant_id = orders.tenant_id
       AND (cl.component = 'PAYMENT_FEE' OR ${supplyEstimateEligible})
     GROUP BY 1, 2
  ), effective AS (
    SELECT COALESCE(c.order_id, s.order_id) AS order_id,
           COALESCE(c.component, s.component) AS component,
           c.order_id IS NOT NULL AS actual,
           CASE WHEN c.order_id IS NOT NULL THEN c.amount ELSE s.amount END AS amount
      FROM charged c FULL JOIN stated s ON s.order_id = c.order_id AND s.component = c.component
  ), cost AS (
    SELECT order_id,
           count(*) FILTER (WHERE component NOT IN ('PAYMENT_FEE', 'COMPENSATION')) AS parts,
           bool_or(amount IS NULL) FILTER (WHERE component NOT IN ('PAYMENT_FEE', 'COMPENSATION')) AS unknown,
           bool_and(actual) FILTER (WHERE component NOT IN ('PAYMENT_FEE', 'COMPENSATION')) AS actual,
           sum(amount) FILTER (WHERE component NOT IN ('PAYMENT_FEE', 'COMPENSATION')) AS total,
           sum(amount) FILTER (WHERE component NOT IN ('PAYMENT_FEE', 'COMPENSATION') AND NOT actual) AS estimated,
           bool_or(actual) FILTER (WHERE component = 'PAYMENT_FEE') AS has_actual_fee,
           sum(amount) FILTER (WHERE component = 'PAYMENT_FEE' AND actual) AS actual_fee,
           sum(amount) FILTER (WHERE component = 'PAYMENT_FEE' AND NOT actual) AS estimated_fee,
           sum(amount) FILTER (WHERE component = 'COMPENSATION') AS compensation,
           bool_or(amount IS NULL) FILTER (WHERE component = 'COMPENSATION') AS unknown_compensation
      FROM effective GROUP BY 1
  )`;
}
// Supplier evidence starts with IDs alone. P&L already read the complete
// eligibility inputs and need not probe orders again for every stated line.
export const COST_CTES =
  costCtes(sql`JOIN sold ON sold.id = cl.order_id AND cl.tenant_id = sold.tenant_id
  JOIN orders ON orders.tenant_id = sold.tenant_id AND orders.id = sold.id`);
const PROFIT_COST_CTES = costCtes(sql`JOIN sold orders ON orders.id = cl.order_id`);
const COST_FIELDS = sql`o.state, o.business_domain, o.origin, o.source, o.purpose, o.total_amount`;
const MISSING = sql`(COALESCE(k.parts, 0) = 0 OR k.unknown)`;
const ACTUAL_FEE = sql`(CASE WHEN k.has_actual_fee THEN k.actual_fee ELSE p.verified_fee END)`;
const ESTIMATED_FEE = sql`(CASE WHEN NOT COALESCE(k.has_actual_fee, false)
  AND p.verified_fee IS NULL THEN k.estimated_fee END)`;

interface ItemRow {
  readonly bucket: number;
  readonly currency: CurrencyCode;
  readonly section: BusinessDomain | null;
  readonly item_key: string;
  readonly title: string;
  readonly category_key: string | null;
  readonly category: string | null;
  readonly tier_id: string | null;
  readonly tier_name: string | null;
}
const itemOf = (row: ItemRow, section: BusinessDomain): ProfitItem => ({
  bucket: row.bucket,
  currency: row.currency,
  section,
  itemKey: row.item_key,
  title: row.title,
  categoryKey: row.category_key,
  category: row.category,
  tierId: row.tier_id,
  tierName: row.tier_name,
});

// The sales join and ordered aggregates can spill and exceed statement_timeout
// for a whole year. Pack complete buckets into roughly one month of work.
// The extra day covers offset changes. Only the supplied calendar boundaries
// can be cuts, so even partial months keep their latest label and original index.
const SALES_WINDOW_MS = 32 * 86_400_000;

function salesWindows(first: Date, boundaries: readonly Date[]): Window[] {
  const windows: Window[] = [];
  let start = first;
  let end = start;
  for (const next of boundaries.slice(1)) {
    if (end > start && next.getTime() - start.getTime() > SALES_WINDOW_MS) {
      windows.push({ from: start, to: end });
      start = end;
    }
    end = next;
  }
  windows.push({ from: start, to: end });
  return windows;
}

/** The facts of a profit and loss, each on its own date. It reads and never decides. */
@ScopeBound()
export class DrizzleProfitReader implements ProfitReader {
  constructor(private readonly db: Database) {}

  private async rows<T>(query: SQL): Promise<readonly T[]> {
    return (await this.db.execute(query)).rows as unknown as readonly T[];
  }

  // Compiling the correlated cost and trial checks can dwarf execution even
  // on a single day. Confine the setting to this checkout and this read.
  private async costRows<T>(
    queries: readonly SQL[],
    checkActive?: () => void,
  ): Promise<readonly T[]> {
    return this.db.transaction(
      async (tx) => {
        await tx.execute(sql`SET LOCAL jit = off`);
        const rows: T[] = [];
        for (const query of queries) {
          checkActive?.();
          const result = await tx.execute(query);
          for (const row of result.rows) rows.push(row as T);
        }
        return rows;
      },
      // Sales stay on one checkout and see a single snapshot even if a
      // settlement or a cost correction commits between two windows.
      {
        accessMode: 'read only',
        ...(queries.length > 1 ? { isolationLevel: 'repeatable read' as const } : {}),
      },
    );
  }

  async facts(
    scope: TenantContext,
    boundaries: readonly Date[],
    projection?: ProfitProjection,
    signal?: AbortSignal,
  ): Promise<ProfitFacts> {
    const [from, to] = [boundaries[0], boundaries.at(-1)];
    if (from === undefined || to === undefined || boundaries.length < 2) {
      return { sales: [], refunds: [], credits: [], expenses: [] };
    }
    const tenantId = requireTenantId(scope);
    const window: Window = { from, to };
    const bounds = sql`${sql.param(boundaries.map((at) => at.toISOString()))}::timestamptz[]`;
    const bucket = (at: SQL) => sql`(width_bucket(${at}, ${bounds}) - 1)::int`;
    const during = (at: SQL, period = window) =>
      sql`${at} >= ${period.from} AND ${at} < ${period.to}`;
    // Inline eligible so PostgreSQL keeps the currency and domain statistics.
    // Materializing it caused large VPN slices to be estimated as a single row.
    const timeline = projection === 'timeline';
    const filter = timeline ? undefined : projection;
    const include = (currency: SQL) =>
      !filter
        ? sql``
        : sql`AND ${currency} = ${filter.currency}
      ${filter.section === 'ALL' ? sql`` : sql`AND o.business_domain = ${filter.section}`}`;
    // A timeline does not display names. Keep the financial section, but
    // collapse dimensions before the rows leave PostgreSQL.
    const item = timeline
      ? sql`o.business_domain AS section, ''::text AS item_key,
        ''::text AS title, NULL::text AS category_key, NULL::text AS category,
        NULL::text AS tier_id, NULL::text AS tier_name`
      : sql`${ITEM}, ${TIER}`;
    const joins = timeline ? DIGITAL_LINES : sql`${ITEM_JOINS} ${TIER_JOINS}`;
    const names = timeline
      ? sql`''::text AS title, NULL::text AS category, NULL::text AS tier_name`
      : sql`
               (array_agg(s.title ORDER BY s.settled_at DESC, s.id))[1] AS title,
               (array_agg(s.category ORDER BY s.settled_at DESC, s.id))[1] AS category,
               (array_agg(s.tier_name ORDER BY s.settled_at DESC, s.id))[1] AS tier_name`;
    // The selector includes currencies even if every matching order belongs
    // to another section. A null detail row is only a currency, never a sale.
    const withChoices = (choices: SQL) =>
      filter
        ? sql`
      SELECT d.*, c.currency AS available FROM (${choices}) c
      LEFT JOIN details d ON d.currency = c.currency`
        : sql`SELECT d.*, d.currency AS available FROM details d`;
    type Choice<T> = (T | { currency: null }) & { available: CurrencyCode };
    // On failure drain all already submitted work, but do not start a later
    // window or adjustment. A disconnect uses the same refusal as the queue.
    let stopped = false;
    const checkActive = () => {
      if (stopped || signal?.aborted) throw profitReadBusy();
    };
    // Keep the large sales and refund scans parallel, but let the smaller
    // adjustments share one lane so concurrent reports leave pool capacity.
    const adjustments = async () => {
      const credits = await this.rows<
        ItemRow & { kind: 'COMMISSION' | 'REWARD' | 'UNCLASSIFIED'; amount: string }
      >(sql`
        SELECT e.bucket, e.currency, e.kind, e.section, e.item_key, e.title, e.category_key,
               e.category, e.tier_id, e.tier_name, sum(e.signed)::text AS amount
          FROM (
            SELECT ${bucket(sql`w.created_at`)} AS bucket, w.currency,
                   CASE WHEN w.reason = ANY(${list(COMMISSION)}) THEN 'COMMISSION'
                        WHEN w.reason = ANY(${list(REWARD)}) THEN 'REWARD'
                        ELSE 'UNCLASSIFIED' END AS kind,
                   CASE WHEN w.direction = 'CREDIT' THEN w.amount ELSE -w.amount END AS signed,
                   ${ITEM}, ${TIER}
              FROM wallet_entries w
              LEFT JOIN orders o ON o.tenant_id = w.tenant_id AND o.id = w.order_id
              ${ITEM_JOINS} ${TIER_JOINS}
             WHERE w.tenant_id = ${tenantId} AND ${during(sql`w.created_at`)}
               AND (o.id IS NULL OR o.business_domain = 'DIGITAL' OR (${NATIVE_VPN}))
               AND w.reason = ANY(${list([...COMMISSION, ...REWARD, ...UNCLASSIFIED])})
          ) e
         GROUP BY 1, 2, 3, 4, 5, 6, 7, 8, 9, 10`);
      checkActive();
      const expenses = await this.rows<{
        bucket: number;
        currency: CurrencyCode;
        scope: ExpenseScope;
        category: ExpenseCategory;
        amount: string;
      }>(sql`
        SELECT ${bucket(sql`x.incurred_at`)} AS bucket, x.currency, x.scope, x.category,
               sum(x.amount)::text AS amount
          FROM operating_expenses x
         WHERE x.tenant_id = ${tenantId} AND x.voided_at IS NULL AND ${during(sql`x.incurred_at`)}
         GROUP BY 1, 2, 3, 4`);
      checkActive();
      const gifts = await this.rows<ItemRow & { amount: string; unknown: number }>(sql`
        SELECT ${bucket(sql`p.completed_at`)} AS bucket,
               CASE WHEN g.amount IS NOT NULL THEN g.currency
                    ELSE COALESCE(e.currency, g.currency, o.currency) END AS currency,
               ${ITEM}, ${TIER},
               COALESCE(sum(COALESCE(g.amount, e.amount)), 0)::text AS amount,
               count(*) FILTER (WHERE g.amount IS NULL AND e.amount IS NULL)::int AS unknown
          FROM provisioning_operations p
          JOIN services s ON s.tenant_id = p.tenant_id AND s.id = p.service_id
          JOIN orders o ON o.tenant_id = s.tenant_id AND o.id = s.order_id
          ${ITEM_JOINS} ${TIER_JOINS}
          LEFT JOIN traffic_gift_costs g ON g.tenant_id = p.tenant_id AND g.operation_id = p.id
          LEFT JOIN traffic_gift_estimates e ON e.tenant_id = p.tenant_id AND e.operation_id = p.id
         WHERE ${NATIVE_VPN} AND s.source = 'NEXA'
           AND p.tenant_id = ${tenantId} AND p.type = 'ADD_TRAFFIC' AND p.state = 'SUCCEEDED'
           AND p.order_id IS NULL AND p.requested_by_customer_id IS NULL AND ${during(sql`p.completed_at`)}
         GROUP BY 1, 2, 3, 4, 5, 6, 7, 8, 9`);
      return { credits, expenses, gifts };
    };
    // ALL reads the same eligible orders for amounts and the currency picker.
    // Reuse that scan. For a single domain, let Postgres push the predicate
    // into the sales scan and keep the independent, cross-domain picker.
    const reuseEligible = filter?.section === 'ALL';
    const reads = [
      this.costRows<
        Choice<
          ItemRow & {
            section: BusinessDomain;
            orders: number;
            listed: string;
            discounts: string;
            paid_without_cost: string;
            cost: string;
            estimated_cost: string;
            fees: string;
            customer_fees: string;
            actual_fees: string;
            estimated_fees: string;
            compensation: string;
            unknown_compensation: number;
            actual: number;
            estimated: number;
            missing: number;
            without_fee: number;
          }
        >
      >(
        salesWindows(from, boundaries).map(
          (part) => sql`
        WITH eligible AS ${reuseEligible ? sql`MATERIALIZED` : sql`NOT MATERIALIZED`} (
          SELECT o.tenant_id, o.id, o.settled_at, o.currency, o.subtotal_amount, o.discount_amount,
                 o.product_id, o.line_title, ${COST_FIELDS}
            FROM orders o
           WHERE o.tenant_id = ${tenantId} AND ${PROFIT_ORDER} AND ${during(sql`o.settled_at`, part)}
        ), sold AS MATERIALIZED (
          SELECT o.tenant_id, o.id, ${bucket(sql`o.settled_at`)} AS bucket, o.currency,
                 o.purpose <> 'TRIAL' AS commercial, ${COST_FIELDS},
                 o.subtotal_amount, o.discount_amount, o.settled_at, ${item}
            FROM eligible o ${joins}
           WHERE TRUE ${include(sql`o.currency`)}
        ), ${PROFIT_COST_CTES}, paid AS (
          SELECT p.order_id, sum(p.customer_fee_amount) AS customer_fee,
                 sum(${tonPaysMerchantFee(sql`g.tonpays_v2_merchant_fee`, sql`p.currency`)}) AS verified_fee,
                 bool_or(p.method = 'GATEWAY'
                   AND p.gateway_provider IS DISTINCT FROM 'MANUAL_TRANSFER') AS gateway
            FROM payments p JOIN sold ON sold.id = p.order_id
            LEFT JOIN gateway_invoices g ON g.tenant_id = p.tenant_id AND g.payment_id = p.id
              AND g.provider = 'TONPAYS_V2' AND g.provider_paid
           WHERE p.tenant_id = sold.tenant_id AND p.state = 'CONFIRMED'
             AND p.currency = sold.currency
           GROUP BY 1
        ), details AS (
        SELECT s.bucket, s.currency, s.section, s.item_key, s.category_key, s.tier_id, ${names},
               count(*) FILTER (WHERE s.commercial)::int AS orders,
               COALESCE(sum(s.subtotal_amount) FILTER (WHERE s.commercial), 0)::text AS listed,
               COALESCE(sum(s.discount_amount) FILTER (WHERE s.commercial), 0)::text AS discounts,
               COALESCE(sum(s.total_amount) FILTER (WHERE ${MISSING}), 0)::text AS paid_without_cost,
               COALESCE(sum(k.total) FILTER (WHERE NOT ${MISSING}), 0)::text AS cost,
               COALESCE(sum(k.estimated) FILTER (WHERE NOT ${MISSING}), 0)::text AS estimated_cost,
               (COALESCE(sum(COALESCE(${ACTUAL_FEE}, ${ESTIMATED_FEE})), 0)
                 - COALESCE(sum(p.customer_fee), 0))::text AS fees,
               COALESCE(sum(p.customer_fee), 0)::text AS customer_fees,
               COALESCE(sum(${ACTUAL_FEE}), 0)::text AS actual_fees,
               COALESCE(sum(${ESTIMATED_FEE}), 0)::text AS estimated_fees,
               COALESCE(sum(k.compensation), 0)::text AS compensation,
               count(*) FILTER (WHERE k.unknown_compensation)::int AS unknown_compensation,
               count(*) FILTER (WHERE NOT ${MISSING} AND k.actual)::int AS actual,
               count(*) FILTER (WHERE NOT ${MISSING} AND NOT k.actual)::int AS estimated,
               count(*) FILTER (WHERE ${MISSING})::int AS missing,
               count(*) FILTER (
                 WHERE (p.gateway OR k.has_actual_fee)
                   AND COALESCE(${ACTUAL_FEE}, ${ESTIMATED_FEE}) IS NULL
               )::int AS without_fee
          FROM sold s
          LEFT JOIN cost k ON k.order_id = s.id
          LEFT JOIN paid p ON p.order_id = s.id
         GROUP BY 1, 2, 3, 4, 5, 6)
         ${withChoices(sql`SELECT DISTINCT currency FROM eligible`)}
         ${timeline ? sql`` : sql`ORDER BY d.bucket, d.currency, d.section, d.item_key, d.category_key, d.tier_id`}`,
        ),
        checkActive,
      ),
      this.rows<
        Choice<ItemRow & { section: BusinessDomain; amount: string; without_cost: string }>
      >(sql`
        WITH back AS MATERIALIZED (
          SELECT r.amount, r.currency AS refund_currency, ${bucket(sql`r.completed_at`)} AS bucket,
                 r.tenant_id, COALESCE(r.order_id, p.order_id) AS order_id
            FROM refunds r
            JOIN payments p ON p.tenant_id = r.tenant_id AND p.id = r.payment_id
           WHERE r.tenant_id = ${tenantId} AND r.state = 'COMPLETED' AND ${during(sql`r.completed_at`)}
        ), sold AS MATERIALIZED (
          SELECT DISTINCT o.tenant_id, o.id, ${COST_FIELDS}, ${ITEM}, ${TIER}
            FROM back b JOIN orders o ON o.tenant_id = b.tenant_id AND o.id = b.order_id
            ${ITEM_JOINS} ${TIER_JOINS}
           WHERE ${PROFIT_SALE} ${include(sql`b.refund_currency`)}
        ), ${PROFIT_COST_CTES}, details AS (
        SELECT b.bucket, b.refund_currency AS currency, s.section, s.item_key, s.title,
               s.category_key, s.category, s.tier_id, s.tier_name, sum(b.amount)::text AS amount,
               COALESCE(sum(b.amount) FILTER (WHERE ${MISSING}), 0)::text AS without_cost
          FROM back b JOIN sold s ON s.id = b.order_id AND s.tenant_id = b.tenant_id
          LEFT JOIN cost k ON k.order_id = s.id
          ${filter ? sql`WHERE b.refund_currency = ${filter.currency}` : sql``}
         GROUP BY 1, 2, 3, 4, 5, 6, 7, 8, 9)
         ${withChoices(sql`SELECT DISTINCT b.refund_currency AS currency FROM back b
              JOIN orders o ON o.tenant_id = b.tenant_id AND o.id = b.order_id
             WHERE ${PROFIT_SALE}`)}`),
      adjustments(),
    ] as const;
    const [sales, refunds, { credits, expenses, gifts }] = await Promise.all(reads).catch(
      async (error: unknown) => {
        stopped = true;
        // Keep the admission slot until every checkout has been returned.
        await Promise.allSettled(reads);
        throw error;
      },
    );
    return {
      otherCurrencies: [
        ...sales.filter((row) => row.currency === null).map((row) => row.available),
        ...refunds.filter((row) => row.currency === null).map((row) => row.available),
      ],
      sales: sales
        .filter((row) => row.currency !== null)
        .map((row) => ({
          ...itemOf(row, row.section),
          orders: row.orders,
          listed: BigInt(row.listed),
          discounts: BigInt(row.discounts),
          paidWithoutCost: BigInt(row.paid_without_cost),
          cost: BigInt(row.cost),
          estimatedCost: BigInt(row.estimated_cost),
          fees: BigInt(row.fees),
          customerFees: BigInt(row.customer_fees),
          actualFees: BigInt(row.actual_fees),
          estimatedFees: BigInt(row.estimated_fees),
          compensation: BigInt(row.compensation),
          unknownCompensation: row.unknown_compensation,
          actual: row.actual,
          estimated: row.estimated,
          missing: row.missing,
          withoutFee: row.without_fee,
        })),
      refunds: refunds
        .filter((row) => row.currency !== null)
        .map((row) => ({
          ...itemOf(row, row.section),
          amount: BigInt(row.amount),
          amountWithoutCost: BigInt(row.without_cost),
        })),
      credits: credits.map((row) => ({
        bucket: row.bucket,
        currency: row.currency,
        kind: row.kind,
        item: row.section === null ? null : itemOf(row, row.section),
        amount: BigInt(row.amount),
      })),
      expenses: expenses.map(({ amount, ...row }) => ({ ...row, amount: BigInt(amount) })),
      gifts: gifts.map((row) => ({
        ...itemOf(row, 'VPN'),
        unknown: row.unknown,
        amount: BigInt(row.amount),
      })),
    };
  }

  async ordersWithoutCost(
    scope: TenantContext,
    window: Window,
    filter: {
      readonly section: ProfitSection;
      readonly currency: CurrencyCode;
      readonly after: { readonly at: string; readonly id: string } | null;
    },
    limit: number,
  ): Promise<readonly (ProfitMissingPage['items'][number] & { readonly cursor: string })[]> {
    const tenantId = requireTenantId(scope);
    const rows = await this.costRows<{
      id: string;
      code: string | null;
      section: BusinessDomain;
      purpose: ProfitMissingPage['items'][number]['purpose'];
      title: string;
      settled_at: string;
      currency: CurrencyCode;
      total_amount: string;
      position: string;
    }>([
      sql`
      WITH sold AS MATERIALIZED (
        SELECT o.tenant_id, o.id, o.code, o.settled_at, o.currency, ${COST_FIELDS}, ${ITEM}
          FROM orders o ${ITEM_JOINS}
         WHERE o.tenant_id = ${tenantId} AND ${PROFIT_ORDER} AND o.currency = ${filter.currency}
           AND o.settled_at >= ${window.from} AND o.settled_at < ${window.to}
           ${filter.section === 'ALL' ? sql`` : sql`AND o.business_domain = ${filter.section}`}
           ${
             filter.after === null
               ? sql``
               : sql`AND (o.settled_at, o.id) < (${filter.after.at}::timestamptz, ${filter.after.id}::uuid)`
           }
      ), ${PROFIT_COST_CTES}
      SELECT s.id, s.code, s.section, s.purpose, s.title, s.settled_at, s.currency,
             s.total_amount::text AS total_amount,
             to_char(s.settled_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
               || '|' || s.id AS position
        FROM sold s LEFT JOIN cost k ON k.order_id = s.id
       WHERE ${MISSING}
       ORDER BY s.settled_at DESC, s.id DESC LIMIT ${limit}`,
    ]);
    return rows.map((row) => ({
      orderId: row.id,
      code: row.code,
      section: row.section,
      purpose: row.purpose,
      title: row.title,
      settledAt: new Date(row.settled_at).toISOString(),
      currency: row.currency,
      paidMinor: row.total_amount,
      cursor: row.position,
    }));
  }
}
