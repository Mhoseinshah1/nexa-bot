import {
  and,
  asc,
  eq,
  exists,
  inArray,
  isNotNull,
  isNull,
  lte,
  notExists,
  or,
  sql,
} from 'drizzle-orm';
import { isSystemContext, money, type CurrencyCode, type TenantContext } from '@nexa/contracts';
import type { Database } from '../../../../infrastructure/persistence/database.js';
import {
  ScopeBound,
  withSystemScopeIn,
} from '../../../../infrastructure/persistence/database-scope.js';
import {
  dpInventoryItems,
  dpOrderLines,
  orders,
  paymentReceipts,
  payments,
} from '../../../../infrastructure/persistence/schema.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import type {
  DigitalWebOrder,
  DigitalWebOrders,
} from '../application/digital-web-checkout.service.js';

@ScopeBound()
export class DrizzleDigitalWebOrders implements DigitalWebOrders {
  constructor(private readonly db: Database) {}

  private select(scope: TenantContext, orderId: string, tx?: TransactionScope) {
    const tenantId = requireTenantId(scope);
    return (tx?.tx ?? this.db)
      .select({
        id: orders.id,
        state: orders.state,
        customerId: orders.customerId,
        totalAmount: orders.totalAmount,
        currency: orders.currency,
        expiresAt: orders.expiresAt,
        stockRenewalRetryAt: dpOrderLines.stockRenewalRetryAt,
        lineId: dpOrderLines.id,
        variantId: dpOrderLines.variantId,
        quantity: dpOrderLines.quantity,
        plan: dpOrderLines.fulfillmentPlan,
        botInstanceId: dpOrderLines.botInstanceId,
        channel: dpOrderLines.salesChannel,
      })
      .from(orders)
      .innerJoin(
        dpOrderLines,
        and(eq(dpOrderLines.tenantId, orders.tenantId), eq(dpOrderLines.orderId, orders.id)),
      )
      .where(
        and(
          eq(orders.tenantId, tenantId),
          eq(orders.id, orderId),
          eq(orders.businessDomain, 'DIGITAL'),
        ),
      )
      .limit(1);
  }

  async read(scope: TenantContext, orderId: string, tx?: TransactionScope) {
    return orderOf((await this.select(scope, orderId, tx))[0]);
  }

  async lock(scope: TenantContext, orderId: string, tx: TransactionScope) {
    return orderOf((await this.select(scope, orderId, tx).for('update', { of: orders }))[0]);
  }

  async due(
    scope: TenantContext,
    now: Date,
    renewBy: Date,
    limit: number,
    { tx }: TransactionScope,
  ) {
    const tenantId = requireTenantId(scope);
    const livePayment = tx
      .select({ one: sql`1` })
      .from(payments)
      .where(
        and(
          eq(payments.tenantId, orders.tenantId),
          eq(payments.orderId, orders.id),
          eq(payments.businessDomain, 'DIGITAL'),
          inArray(payments.state, ['PENDING', 'UNKNOWN']),
        ),
      );
    const holdEnds = tx
      .select({ one: sql`1` })
      .from(dpInventoryItems)
      .where(
        and(
          eq(dpInventoryItems.tenantId, dpOrderLines.tenantId),
          eq(dpInventoryItems.reservedOrderLineId, dpOrderLines.id),
          eq(dpInventoryItems.state, 'RESERVED'),
          lte(dpInventoryItems.reservedUntil, renewBy),
        ),
      );
    const rows = await tx
      .select({ id: orders.id })
      .from(orders)
      .innerJoin(
        dpOrderLines,
        and(eq(dpOrderLines.tenantId, orders.tenantId), eq(dpOrderLines.orderId, orders.id)),
      )
      .where(
        and(
          eq(orders.tenantId, tenantId),
          eq(orders.businessDomain, 'DIGITAL'),
          eq(orders.state, 'AWAITING_PAYMENT'),
          eq(dpOrderLines.salesChannel, 'EXTERNAL_WEB'),
          or(
            and(lte(orders.expiresAt, now), notExists(livePayment)),
            and(
              exists(holdEnds),
              exists(livePayment),
              or(
                isNull(dpOrderLines.stockRenewalRetryAt),
                lte(dpOrderLines.stockRenewalRetryAt, now),
              ),
            ),
          ),
        ),
      )
      .orderBy(
        sql`${dpOrderLines.stockRenewalRetryAt} ASC NULLS FIRST`,
        asc(orders.updatedAt),
        asc(orders.id),
      )
      .limit(limit);
    return rows.map(({ id }) => id);
  }

  async moneyInFlight(scope: TenantContext, orderId: string, { tx }: TransactionScope) {
    const filed = tx
      .select({ one: sql`1` })
      .from(paymentReceipts)
      .where(
        and(
          eq(paymentReceipts.tenantId, payments.tenantId),
          eq(paymentReceipts.paymentId, payments.id),
        ),
      );
    const rows = await tx
      .select({
        claimed: sql<boolean>`${or(
          eq(payments.state, 'UNKNOWN'),
          isNotNull(payments.providerReviewUntil),
          exists(filed),
        )}`,
      })
      .from(payments)
      .where(
        and(
          eq(payments.tenantId, requireTenantId(scope)),
          eq(payments.orderId, orderId),
          eq(payments.businessDomain, 'DIGITAL'),
          inArray(payments.state, ['PENDING', 'UNKNOWN']),
        ),
      );
    return rows.length === 0 ? 'NONE' : rows.some(({ claimed }) => claimed) ? 'CLAIMED' : 'OPEN';
  }

  async deferStockRenewal(
    scope: TenantContext,
    lineId: string,
    at: Date,
    { tx, scope: txScope }: TransactionScope,
  ) {
    const tenantId = requireTenantId(scope);
    if (!isSystemContext(txScope) && requireTenantId(txScope) !== tenantId) {
      throw new Error('Digital checkout transaction scope mismatch.');
    }
    await withSystemScopeIn(tx, 'digital checkout: schedule a stock renewal retry', async () => {
      const { rowCount } = await tx
        .update(dpOrderLines)
        .set({ stockRenewalRetryAt: at })
        .where(
          and(
            eq(dpOrderLines.tenantId, tenantId),
            eq(dpOrderLines.id, lineId),
            eq(dpOrderLines.salesChannel, 'EXTERNAL_WEB'),
          ),
        );
      if (rowCount !== 1) throw new Error('The locked digital order line could not be deferred.');
    });
  }

  async close(
    scope: TenantContext,
    orderId: string,
    state: 'CANCELLED' | 'EXPIRED',
    now: Date,
    { tx }: TransactionScope,
  ): Promise<boolean> {
    const { rowCount } = await tx
      .update(orders)
      .set({ state, updatedAt: now, ...(state === 'CANCELLED' ? { cancelledAt: now } : {}) })
      .where(
        and(
          eq(orders.tenantId, requireTenantId(scope)),
          eq(orders.id, orderId),
          eq(orders.businessDomain, 'DIGITAL'),
          eq(orders.state, 'AWAITING_PAYMENT'),
        ),
      );
    return rowCount === 1;
  }
}

function orderOf(
  row:
    | (Omit<DigitalWebOrder, 'total'> & {
        readonly totalAmount: bigint;
        readonly currency: string;
      })
    | undefined,
): DigitalWebOrder | null {
  if (row === undefined) return null;
  const { totalAmount, currency, ...order } = row;
  return { ...order, total: money(totalAmount, currency as CurrencyCode) };
}
