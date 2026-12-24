import {
  DIGITAL_ADAPTER_CAPABILITIES,
  digitalGatewayConfigSchema,
  digitalPaymentMethodSchema,
  digitalPaymentViewSchema,
  digitalReceiptViewSchema,
  digitalRouteSettingsSchema,
  type DigitalPaymentMethod,
  type DigitalPaymentPage,
  type DigitalReceiptPage,
  type TenantContext,
} from '@nexa/contracts';
import { and, asc, count, desc, eq, not, sql } from 'drizzle-orm';
import type { Database } from '../../../../infrastructure/persistence/database.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';
import { paymentGatewayDomainSettings as settingsRows } from '../../../../infrastructure/persistence/schema/digital-payments.js';
import { escapeLike } from '../../../../infrastructure/persistence/list-search.js';
import { customers, dpOrderLines, orders } from '../../../../infrastructure/persistence/schema.js';
import {
  paymentReceipts,
  payments,
} from '../../../../infrastructure/persistence/schema/payments.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import type { DigitalStoredRoute } from '../application/digital-gateway-accounts.js';
import type {
  DigitalPaymentsRepository,
  FinancialPageRequest,
} from '../application/digital-payments.service.js';

const settingsDomain = (scope: TenantContext) =>
  and(
    eq(settingsRows.tenantId, requireTenantId(scope)),
    eq(settingsRows.businessDomain, 'DIGITAL'),
  );

function storedView(row: typeof settingsRows.$inferSelect): DigitalStoredRoute {
  const config = digitalGatewayConfigSchema.parse(row.providerConfig);
  const pilot = row.rolloutAudience === 'AUTHORIZED_ADMINS';
  const settings = digitalRouteSettingsSchema.parse({
    enabled: row.enabled || pilot,
    ...(pilot ? { rolloutAudience: 'AUTHORIZED_ADMINS' } : {}),
    minAmountMinor: row.minAmount.toString(),
    maxAmountMinor: row.maxAmount.toString(),
    boundsCurrency: row.boundsCurrency,
    customerFeeBps: row.customerFeeBps,
    sortOrder: row.sortOrder,
    pendingLifetimeMinutes: row.pendingLifetimeMinutes,
    receiptRequired: row.receiptRequired,
    activateAfterPayments: row.activateAfterPayments,
    deactivateAfterPayments: row.deactivateAfterPayments,
    activateAfterAccountDays: row.activateAfterAccountDays,
  });
  return { settings, config };
}

/** Money that arrived for a payment already closed: seen by the lane, and sold nothing. */
const paidLate = sql`EXISTS (SELECT 1 FROM gateway_invoices g WHERE g.tenant_id = ${payments.tenantId}
  AND g.payment_id = ${payments.id} AND g.late_completion_observed_at IS NOT NULL)`;

const createdText = (column: typeof payments.createdAt | typeof paymentReceipts.createdAt) =>
  sql<string>`to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/** The order's product. Never a join: a payment is listed once, whatever its lines say. */
const productTitle = sql<string>`COALESCE((SELECT l.product_title FROM ${dpOrderLines} l
  WHERE l.tenant_id = ${orders.tenantId} AND l.order_id = ${orders.id} ORDER BY l.id LIMIT 1),
  ${orders.lineTitle}, '')`;

/** The columns both lists show about the payment, its order and its buyer. */
const subject = {
  orderId: orders.id,
  orderCode: orders.code,
  productTitle,
  orderAmount: orders.totalAmount,
  orderCurrency: orders.currency,
  customerId: customers.id,
  telegramUserId: customers.telegramUserId,
  firstName: customers.firstName,
  lastName: customers.lastName,
  method: payments.method,
  provider: payments.gatewayProvider,
  state: payments.state,
  amount: payments.amount,
  fulfillment: sql<string | null>`(SELECT f.state FROM dp_order_fulfillments f
    WHERE f.tenant_id = ${orders.tenantId} AND f.order_id = ${orders.id})`,
};

function subjectView(row: {
  orderId: string;
  orderCode: string | null;
  productTitle: string;
  orderAmount: bigint;
  orderCurrency: string;
  customerId: string;
  telegramUserId: string;
  firstName: string | null;
  lastName: string | null;
  method: string;
  provider: string | null;
  state: string;
  fulfillment: string | null;
}) {
  return {
    orderId: row.orderId,
    orderCode: row.orderCode,
    productTitle: row.productTitle,
    orderAmount: { amountMinor: row.orderAmount.toString(), currency: row.orderCurrency },
    customer: {
      id: row.customerId,
      telegramUserId: String(row.telegramUserId),
      name: [row.firstName, row.lastName].filter(Boolean).join(' ') || null,
    },
    method: row.method === 'GATEWAY' ? row.provider : row.method,
    state: row.state,
    fulfillment: row.fulfillment,
  };
}

@ScopeBound()
export class DrizzleDigitalPaymentsRepository implements DigitalPaymentsRepository {
  constructor(private readonly db: Database) {}

  async stored(
    scope: TenantContext,
  ): Promise<ReadonlyMap<DigitalPaymentMethod, DigitalStoredRoute>> {
    const rows = await this.db.select().from(settingsRows).where(settingsDomain(scope));
    return new Map(
      rows.map((row) => [digitalPaymentMethodSchema.parse(row.provider), storedView(row)]),
    );
  }

  /** What the eligibility rules ask about a buyer: how old the account, how many digital payments. */
  async buyer(scope: TenantContext, customerId: string, now: Date, tx?: TransactionScope) {
    const tenantId = requireTenantId(scope);
    const db = tx?.tx ?? this.db;
    const [buyer] = await db
      .select({ firstSeenAt: customers.firstSeenAt })
      .from(customers)
      .where(
        and(
          eq(customers.tenantId, tenantId),
          eq(customers.id, customerId),
          eq(customers.status, 'ACTIVE'),
        ),
      );
    if (buyer === undefined) return null;
    const [confirmed] = await db
      .select({ value: count() })
      .from(payments)
      .where(
        and(
          eq(payments.tenantId, tenantId),
          eq(payments.customerId, customerId),
          eq(payments.businessDomain, 'DIGITAL'),
          eq(payments.state, 'CONFIRMED'),
        ),
      );
    return {
      accountAgeDays: Math.max(
        0,
        Math.floor((now.getTime() - buyer.firstSeenAt.getTime()) / 86_400_000),
      ),
      confirmedPayments: confirmed?.value ?? 0,
    };
  }

  async lockSettings(
    scope: TenantContext,
    provider: DigitalPaymentMethod,
    tx: TransactionScope,
  ): Promise<void> {
    const key = `${requireTenantId(scope)}:${provider}`;
    // A row lock cannot serialize the first insert. Serialize that case and subsequent edits
    // alike so the before-image in the settings audit matches the overwritten row.
    await tx.tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext('nexa:digital-payment-settings'), hashtext(${key}))`,
    );
  }

  async readSettings(
    scope: TenantContext,
    provider: DigitalPaymentMethod,
    tx?: TransactionScope,
  ): Promise<DigitalStoredRoute | null> {
    const [row] = await (tx?.tx ?? this.db)
      .select()
      .from(settingsRows)
      .where(and(settingsDomain(scope), eq(settingsRows.provider, provider)));
    return row === undefined ? null : storedView(row);
  }

  async writeSettings(
    scope: TenantContext,
    provider: DigitalPaymentMethod,
    { settings, config }: DigitalStoredRoute,
    now: Date,
    tx: TransactionScope,
  ): Promise<void> {
    const { minAmountMinor, maxAmountMinor, rolloutAudience = 'ALL', ...rest } = settings;
    const values = {
      ...rest,
      enabled: rest.enabled && rolloutAudience === 'ALL',
      rolloutAudience,
      minAmount: BigInt(minAmountMinor),
      maxAmount: BigInt(maxAmountMinor),
      providerConfig: config,
      latePaymentPolicy: DIGITAL_ADAPTER_CAPABILITIES[provider].latePaymentPolicy,
      updatedAt: now,
    };
    await tx.tx
      .insert(settingsRows)
      .values({
        ...values,
        tenantId: requireTenantId(scope),
        provider,
        businessDomain: 'DIGITAL',
        createdAt: now,
      })
      .onConflictDoUpdate({
        target: [settingsRows.tenantId, settingsRows.provider, settingsRows.businessDomain],
        set: values,
      });
  }

  /** The filters both lists share, and the position a page continues from. */
  private where(
    scope: TenantContext,
    query: FinancialPageRequest,
    id: typeof payments.id | typeof paymentReceipts.id,
    at: typeof payments.createdAt | typeof paymentReceipts.createdAt,
  ) {
    const { q, state, method, late, from, through, sort = 'NEWEST', cursor } = query;
    const like = q === undefined ? '' : `%${escapeLike(q)}%`;
    const [value, last] = cursor?.split('|') ?? [];
    const amount = sort === 'AMOUNT_DESC' || sort === 'AMOUNT_ASC';
    const down = sort === 'NEWEST' || sort === 'AMOUNT_DESC';
    const key = amount ? payments.amount : at;
    const position = amount ? sql`${value}::bigint` : sql`${value}::timestamptz`;
    return {
      condition: and(
        eq(payments.tenantId, requireTenantId(scope)),
        eq(payments.businessDomain, 'DIGITAL'),
        q === undefined
          ? undefined
          : sql`(${orders.code} ILIKE ${like} OR ${payments.code} ILIKE ${like}
              OR ${productTitle} ILIKE ${like}
              OR ${customers.telegramUserId}::text = ${q}
              OR ${customers.username} ILIKE ${`%${escapeLike(q.replace(/^@/u, ''))}%`}
              OR concat_ws(' ', ${customers.firstName}, ${customers.lastName}) ILIKE ${like})`,
        state === undefined ? undefined : eq(payments.state, state),
        method === undefined
          ? undefined
          : method === 'WALLET' || method === 'MANUAL_TRANSFER'
            ? eq(payments.method, method)
            : eq(payments.gatewayProvider, method),
        late === undefined ? undefined : late ? paidLate : not(paidLate),
        from === undefined ? undefined : sql`${at} >= ${`${from}T00:00:00Z`}::timestamptz`,
        through === undefined
          ? undefined
          : sql`${at} < (${`${through}T00:00:00Z`}::timestamptz + interval '24 hours')`,
        value === undefined || last === undefined
          ? undefined
          : down
            ? sql`(${key}, ${id}) < (${position}, ${last}::uuid)`
            : sql`(${key}, ${id}) > (${position}, ${last}::uuid)`,
      ),
      order: down ? [desc(key), desc(id)] : [asc(key), asc(id)],
      cursorOf: (row: { id: string; createdAt: string; amount: bigint }) =>
        `${amount ? row.amount.toString() : row.createdAt}|${row.id}`,
    };
  }

  async readPayments(
    scope: TenantContext,
    page: FinancialPageRequest,
  ): Promise<DigitalPaymentPage> {
    const { condition, order, cursorOf } = this.where(scope, page, payments.id, payments.createdAt);
    const rows = await this.db
      .select({
        id: payments.id,
        code: payments.code,
        ...subject,
        currency: payments.currency,
        paidLate: sql<boolean>`${paidLate}`,
        receipts: sql<number>`(SELECT count(*)::int FROM payment_receipts r
          WHERE r.tenant_id = ${payments.tenantId} AND r.payment_id = ${payments.id})`,
        createdAt: createdText(payments.createdAt),
      })
      .from(payments)
      .innerJoin(
        orders,
        and(eq(orders.tenantId, payments.tenantId), eq(orders.id, payments.orderId)),
      )
      .innerJoin(
        customers,
        and(eq(customers.tenantId, payments.tenantId), eq(customers.id, payments.customerId)),
      )
      .where(condition)
      .orderBy(...order)
      .limit(page.limit + 1);
    const shown = rows.slice(0, page.limit);
    const last = shown.at(-1);
    return {
      businessDomain: 'DIGITAL',
      items: shown.map((row) =>
        digitalPaymentViewSchema.parse({
          id: row.id,
          code: row.code,
          ...subjectView(row),
          amount: { amountMinor: row.amount.toString(), currency: row.currency },
          paidLate: row.paidLate,
          receipts: row.receipts,
          createdAt: row.createdAt,
        }),
      ),
      nextCursor: rows.length > page.limit && last !== undefined ? cursorOf(last) : null,
    };
  }

  async readReceipts(
    scope: TenantContext,
    page: FinancialPageRequest,
  ): Promise<DigitalReceiptPage> {
    const { condition, order, cursorOf } = this.where(
      scope,
      page,
      paymentReceipts.id,
      paymentReceipts.createdAt,
    );
    const rows = await this.db
      .select({
        id: paymentReceipts.id,
        paymentId: payments.id,
        paymentCode: payments.code,
        kind: paymentReceipts.kind,
        ...subject,
        createdAt: createdText(paymentReceipts.createdAt),
      })
      .from(paymentReceipts)
      .innerJoin(
        payments,
        and(
          eq(payments.tenantId, paymentReceipts.tenantId),
          eq(payments.id, paymentReceipts.paymentId),
          eq(payments.customerId, paymentReceipts.customerId),
        ),
      )
      .innerJoin(
        orders,
        and(eq(orders.tenantId, payments.tenantId), eq(orders.id, payments.orderId)),
      )
      .innerJoin(
        customers,
        and(eq(customers.tenantId, payments.tenantId), eq(customers.id, payments.customerId)),
      )
      .where(condition)
      .orderBy(...order)
      .limit(page.limit + 1);
    const shown = rows.slice(0, page.limit);
    const last = shown.at(-1);
    return {
      businessDomain: 'DIGITAL',
      items: shown.map((row) =>
        digitalReceiptViewSchema.parse({
          id: row.id,
          paymentId: row.paymentId,
          paymentCode: row.paymentCode,
          kind: row.kind,
          ...subjectView(row),
          createdAt: row.createdAt,
        }),
      ),
      nextCursor: rows.length > page.limit && last !== undefined ? cursorOf(last) : null,
    };
  }
}
