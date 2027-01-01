import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import {
  orderStateSchema,
  type CurrencyCode,
  type DigitalAdminOrderRow,
  type DigitalAdminOrderFilters,
  type TenantContext,
} from '@nexa/contracts';
import { dpOrderFulfillments as fulfillment } from '../../../../infrastructure/persistence/schema/digital-fulfillment.js';
import { dpOrderLines as lines } from '../../../../infrastructure/persistence/schema/digital-products.js';
import { escapeLike } from '../../../../infrastructure/persistence/list-search.js';
import { customers } from '../../../../infrastructure/persistence/schema/customers.js';
import { orders } from '../../../../infrastructure/persistence/schema/orders.js';
import { payments } from '../../../../infrastructure/persistence/schema/payments.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import type {
  DigitalAdminOrdersRepository,
  DigitalOrderPosition,
  DigitalOrderSummary,
} from '../application/digital-admin-orders.service.js';

const projection = {
  id: orders.id,
  code: orders.code,
  state: orders.state,
  fulfillment: fulfillment.state,
  createdAt: sql<string>`to_char(${orders.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
  settledAt: orders.settledAt,
};

function digitalRows(tx: TransactionScope) {
  return tx.tx
    .select(projection)
    .from(orders)
    .leftJoin(
      fulfillment,
      and(
        eq(fulfillment.tenantId, orders.tenantId),
        eq(fulfillment.orderId, orders.id),
        eq(fulfillment.customerId, orders.customerId),
      ),
    );
}

function digitalScope(scope: TenantContext) {
  return and(eq(orders.tenantId, requireTenantId(scope)), eq(orders.businessDomain, 'DIGITAL'));
}

function wireRow(
  row: Omit<DigitalAdminOrderRow, 'settledAt' | 'state'> & {
    settledAt: Date | null;
    state: string;
  },
) {
  return {
    ...row,
    state: orderStateSchema.parse(row.state),
    settledAt: row.settledAt?.toISOString() ?? null,
  };
}

/** Every filter but the delivery state, which the totals are split by. */
function matching(filters: DigitalAdminOrderFilters) {
  return and(
    filters.code === undefined ? undefined : eq(orders.code, filters.code),
    filters.state === undefined ? undefined : eq(orders.state, filters.state),
    filters.product === undefined
      ? undefined
      : sql`EXISTS (
            SELECT 1 FROM ${lines}
            WHERE ${lines.tenantId} = ${orders.tenantId} AND ${lines.orderId} = ${orders.id}
              AND ${lines.productTitle} ILIKE ${`%${escapeLike(filters.product)}%`}
          )`,
    filters.pricing === undefined
      ? undefined
      : sql`EXISTS (
            SELECT 1 FROM ${lines}
            WHERE ${lines.tenantId} = ${orders.tenantId} AND ${lines.orderId} = ${orders.id}
              AND (${lines.resellerTierId} IS NOT NULL) = ${filters.pricing === 'RESELLER_TIER'}
          )`,
    filters.customerTelegramId === undefined
      ? undefined
      : sql`EXISTS (
            SELECT 1 FROM ${customers}
            WHERE ${customers.tenantId} = ${orders.tenantId}
              AND ${customers.id} = ${orders.customerId}
              AND ${customers.telegramUserId} = ${filters.customerTelegramId}
          )`,
    filters.from === undefined
      ? undefined
      : sql`${orders.createdAt} >= ${`${filters.from}T00:00:00Z`}::timestamptz`,
    filters.through === undefined
      ? undefined
      : sql`${orders.createdAt} < (${`${filters.through}T00:00:00Z`}::timestamptz + interval '24 hours')`,
  );
}

export class DrizzleDigitalAdminOrdersRepository implements DigitalAdminOrdersRepository {
  async list(
    scope: TenantContext,
    limit: number,
    cursor: DigitalOrderPosition | null,
    filters: DigitalAdminOrderFilters,
    tx: TransactionScope,
  ) {
    const rows = await digitalRows(tx)
      .where(
        and(
          digitalScope(scope),
          matching(filters),
          filters.fulfillment === undefined
            ? undefined
            : filters.fulfillment === 'UNRECORDED'
              ? isNull(fulfillment.state)
              : eq(fulfillment.state, filters.fulfillment),
          cursor === null
            ? undefined
            : sql`(${orders.createdAt}, ${orders.id}) < (${cursor.createdAt}::timestamptz, ${cursor.id}::uuid)`,
        ),
      )
      .orderBy(desc(orders.createdAt), desc(orders.id))
      .limit(limit);
    return rows.map(wireRow);
  }

  async summaries(scope: TenantContext, ids: readonly string[], tx: TransactionScope) {
    const summaries = new Map<string, DigitalOrderSummary>();
    if (ids.length === 0) return summaries;
    const sold = await tx.tx
      .select({ orderId: lines.orderId, product: lines.productTitle, variant: lines.variantTitle })
      .from(lines)
      .where(and(eq(lines.tenantId, requireTenantId(scope)), inArray(lines.orderId, [...ids])))
      .orderBy(asc(lines.id));
    // The first line names the order, under the name it was sold by.
    const titles = new Map<string, string>();
    for (const { orderId, product, variant } of sold)
      if (!titles.has(orderId))
        titles.set(orderId, product === variant ? product : `${product} · ${variant}`);
    const rows = await tx.tx
      .select({
        id: orders.id,
        amount: orders.totalAmount,
        currency: orders.currency,
        customerId: orders.customerId,
        telegramUserId: customers.telegramUserId,
        username: customers.username,
      })
      .from(orders)
      .leftJoin(
        customers,
        and(eq(customers.tenantId, orders.tenantId), eq(customers.id, orders.customerId)),
      )
      .where(and(digitalScope(scope), inArray(orders.id, [...ids])));
    for (const row of rows)
      summaries.set(row.id, {
        lineTitle: titles.get(row.id) ?? null,
        total: { amountMinor: row.amount.toString(), currency: row.currency as CurrencyCode },
        customer: {
          id: row.customerId,
          telegramUserId: row.telegramUserId?.toString() ?? null,
          username: row.username,
        },
      });
    return summaries;
  }

  async totals(scope: TenantContext, filters: DigitalAdminOrderFilters, tx: TransactionScope) {
    const rows = await tx.tx
      .select({ state: fulfillment.state, total: sql<number>`count(*)::int` })
      .from(orders)
      .leftJoin(
        fulfillment,
        and(
          eq(fulfillment.tenantId, orders.tenantId),
          eq(fulfillment.orderId, orders.id),
          eq(fulfillment.customerId, orders.customerId),
        ),
      )
      .where(and(digitalScope(scope), matching(filters)))
      .groupBy(fulfillment.state);
    const of = (state: string | null) => rows.find((row) => row.state === state)?.total ?? 0;
    return {
      AWAITING_DELIVERY: of('AWAITING_DELIVERY'),
      PARTIALLY_DELIVERED: of('PARTIALLY_DELIVERED'),
      DELIVERED: of('DELIVERED'),
      REFUND_REQUESTED: of('REFUND_REQUESTED'),
      UNRECORDED: of(null),
    };
  }

  async detail(scope: TenantContext, id: string, tx: TransactionScope) {
    const [order] = await digitalRows(tx).where(and(digitalScope(scope), eq(orders.id, id)));
    if (order === undefined) return null;
    const orderLines = await tx.tx
      .select({
        productTitle: lines.productTitle,
        variantTitle: lines.variantTitle,
        quantity: lines.quantity,
        channel: lines.salesChannel,
      })
      .from(lines)
      .where(and(eq(lines.tenantId, requireTenantId(scope)), eq(lines.orderId, order.id)))
      .orderBy(asc(lines.id));
    return { businessDomain: 'DIGITAL' as const, order: wireRow(order), lines: orderLines };
  }

  async uncertainPayment(scope: TenantContext, orderId: string, tx: TransactionScope) {
    const [payment] = await tx.tx
      .select({ id: payments.id })
      .from(payments)
      .where(
        and(
          eq(payments.tenantId, requireTenantId(scope)),
          eq(payments.orderId, orderId),
          eq(payments.businessDomain, 'DIGITAL'),
          eq(payments.gatewayProvider, 'TELEGRAM_STARS'),
          eq(payments.state, 'UNKNOWN'),
        ),
      )
      .orderBy(desc(payments.createdAt))
      .limit(1);
    return payment?.id ?? null;
  }
}
