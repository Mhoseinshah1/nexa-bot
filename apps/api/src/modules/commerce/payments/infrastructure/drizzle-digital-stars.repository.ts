import {
  and,
  asc,
  count,
  eq,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  or,
  type SQL,
} from 'drizzle-orm';
import { type PaymentId, type TenantContext } from '@nexa/contracts';
import {
  customers,
  dpOrderLines,
  gatewayInvoices,
  orders,
  payments,
} from '../../../../infrastructure/persistence/schema.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import type { DigitalCheckoutOrder } from '../../digital-orders/application/digital-order-confirm.service.js';

/** Scoped reads and conditional writes used only by the recorded Stars lane. */
export class DrizzleDigitalStarsRepository {
  async domain(
    scope: TenantContext,
    paymentId: PaymentId,
    tx: TransactionScope,
  ): Promise<string | null> {
    const [row] = await tx.tx
      .select({ domain: payments.businessDomain })
      .from(payments)
      .where(and(eq(payments.tenantId, requireTenantId(scope)), eq(payments.id, paymentId)));
    return row?.domain ?? null;
  }

  async read(scope: TenantContext, paymentId: PaymentId, tx: TransactionScope) {
    const tenantId = requireTenantId(scope);
    const [payment] = await tx.tx
      .select({
        id: payments.id,
        customerId: payments.customerId,
        orderId: payments.orderId,
        state: payments.state,
        amount: payments.amount,
        currency: payments.currency,
        expiresAt: payments.expiresAt,
        checkoutHeldUntil: payments.checkoutHeldUntil,
        method: payments.method,
        provider: payments.gatewayProvider,
      })
      .from(payments)
      .where(
        and(
          eq(payments.tenantId, tenantId),
          eq(payments.id, paymentId),
          eq(payments.businessDomain, 'DIGITAL'),
        ),
      )
      .for('update');
    if (payment === undefined) return null;
    if (payment.orderId === null) return { payment };
    const [order] = await tx.tx
      .select({
        id: orders.id,
        state: orders.state,
        purpose: orders.purpose,
        amount: orders.totalAmount,
        currency: orders.currency,
        expiresAt: orders.expiresAt,
      })
      .from(orders)
      .where(
        and(
          eq(orders.tenantId, tenantId),
          eq(orders.id, payment.orderId),
          eq(orders.customerId, payment.customerId),
          eq(orders.businessDomain, 'DIGITAL'),
        ),
      )
      .for('update');
    if (order === undefined) return { payment };
    const lines = await tx.tx
      .select({
        id: dpOrderLines.id,
        variantId: dpOrderLines.variantId,
        quantity: dpOrderLines.quantity,
        botInstanceId: dpOrderLines.botInstanceId,
        salesChannel: dpOrderLines.salesChannel,
        starsAmount: dpOrderLines.starsAmount,
        plan: dpOrderLines.fulfillmentPlan,
      })
      .from(dpOrderLines)
      .where(and(eq(dpOrderLines.tenantId, tenantId), eq(dpOrderLines.orderId, order.id)))
      .limit(2);
    const [buyer] = await tx.tx
      .select({
        telegramUserId: customers.telegramUserId,
        status: customers.status,
        firstSeenAt: customers.firstSeenAt,
      })
      .from(customers)
      .where(and(eq(customers.tenantId, tenantId), eq(customers.id, payment.customerId)));
    return { payment, order, line: lines.length === 1 ? lines[0] : undefined, buyer };
  }

  /**
   * Attempts whose window closed and that Telegram was never allowed to charge: no pre-checkout
   * was approved (`checkout_held_until` is written with the approval), nothing was recorded.
   */
  dueUnpaid(scope: TenantContext, now: Date, limit: number, tx: TransactionScope) {
    return this.due(
      scope,
      and(isNull(payments.checkoutHeldUntil), lte(payments.expiresAt, now)),
      payments.expiresAt,
      limit,
      tx,
    );
  }

  /** Attempts NEXA let Telegram charge, whose hold ended before `heldBefore` with no charge seen. */
  dueUncertain(scope: TenantContext, heldBefore: Date, limit: number, tx: TransactionScope) {
    return this.due(
      scope,
      and(isNotNull(payments.checkoutHeldUntil), lte(payments.checkoutHeldUntil, heldBefore)),
      payments.checkoutHeldUntil,
      limit,
      tx,
    );
  }

  private async due(
    scope: TenantContext,
    lapsed: SQL | undefined,
    order: typeof payments.expiresAt | typeof payments.checkoutHeldUntil,
    limit: number,
    tx: TransactionScope,
  ): Promise<readonly { readonly provider: 'TELEGRAM_STARS'; readonly providerOrderId: string }[]> {
    const tenantId = requireTenantId(scope);
    const rows = await tx.tx
      .select({ providerOrderId: gatewayInvoices.providerOrderId })
      .from(payments)
      .innerJoin(
        gatewayInvoices,
        and(
          eq(gatewayInvoices.tenantId, payments.tenantId),
          eq(gatewayInvoices.paymentId, payments.id),
          eq(gatewayInvoices.provider, 'TELEGRAM_STARS'),
        ),
      )
      .where(
        and(
          eq(payments.tenantId, tenantId),
          eq(payments.businessDomain, 'DIGITAL'),
          eq(payments.gatewayProvider, 'TELEGRAM_STARS'),
          eq(payments.state, 'PENDING'),
          isNull(gatewayInvoices.providerChargeId),
          isNull(gatewayInvoices.outcome),
          or(isNull(gatewayInvoices.providerPaid), ne(gatewayInvoices.providerPaid, true)),
          lapsed,
        ),
      )
      .orderBy(asc(order), asc(payments.id))
      .limit(limit);
    return rows.map((row) => ({ provider: 'TELEGRAM_STARS', ...row }));
  }

  /** `UNKNOWN`: Telegram may have charged. Only a recorded charge or an operator moves it on. */
  async loseTrack(scope: TenantContext, paymentId: PaymentId, now: Date, tx: TransactionScope) {
    const [row] = await tx.tx
      .update(payments)
      .set({ state: 'UNKNOWN', updatedAt: now })
      .where(
        and(
          eq(payments.tenantId, requireTenantId(scope)),
          eq(payments.id, paymentId),
          eq(payments.businessDomain, 'DIGITAL'),
          eq(payments.state, 'PENDING'),
        ),
      )
      .returning({ id: payments.id });
    if (row === undefined) throw new Error('Locked digital payment stopped being pending.');
  }

  async previousPayments(scope: TenantContext, customerId: string, tx: TransactionScope) {
    const [row] = await tx.tx
      .select({ total: count() })
      .from(payments)
      .where(
        and(
          eq(payments.tenantId, requireTenantId(scope)),
          eq(payments.customerId, customerId),
          eq(payments.state, 'CONFIRMED'),
          eq(payments.businessDomain, 'DIGITAL'),
        ),
      );
    return row?.total ?? 0;
  }

  async open(
    scope: TenantContext,
    paymentId: PaymentId,
    order: DigitalCheckoutOrder,
    tx: TransactionScope,
  ) {
    await tx.tx.insert(payments).values({
      id: paymentId,
      tenantId: requireTenantId(scope),
      customerId: order.customerId,
      orderId: order.orderId,
      businessDomain: 'DIGITAL',
      method: 'GATEWAY',
      gatewayProvider: 'TELEGRAM_STARS',
      amount: order.total.amountMinor,
      currency: order.total.currency,
      reference: paymentId,
      expiresAt: order.expiresAt,
      createdAt: order.createdAt,
      updatedAt: order.createdAt,
      sourceSurface: order.channel === 'TELEGRAM_BOT' ? 'TELEGRAM' : 'MINI_APP',
    });
  }

  async hold(
    scope: TenantContext,
    paymentId: PaymentId,
    until: Date,
    now: Date,
    tx: TransactionScope,
  ) {
    const [row] = await tx.tx
      .update(payments)
      .set({ checkoutHeldUntil: until, updatedAt: now })
      .where(
        and(
          eq(payments.tenantId, requireTenantId(scope)),
          eq(payments.id, paymentId),
          eq(payments.state, 'PENDING'),
          eq(payments.businessDomain, 'DIGITAL'),
        ),
      )
      .returning({ id: payments.id });
    if (row === undefined) throw new Error('Locked digital payment stopped being pending.');
  }

  async close(
    scope: TenantContext,
    paymentId: PaymentId,
    orderId: string,
    state: 'CANCELLED' | 'FAILED' | 'EXPIRED',
    now: Date,
    tx: TransactionScope,
    /** An operator closing an `UNKNOWN` attempt. Null: the attempt was still `PENDING`. */
    decision: { readonly adminId: string; readonly note: string } | null = null,
  ) {
    const tenantId = requireTenantId(scope);
    const [payment] = await tx.tx
      .update(payments)
      .set({
        state,
        resolvedAt: now,
        updatedAt: now,
        ...(decision === null
          ? {}
          : { resolvedByAdminId: decision.adminId, resolutionNote: decision.note }),
      })
      .where(
        and(
          eq(payments.tenantId, tenantId),
          eq(payments.id, paymentId),
          eq(payments.orderId, orderId),
          eq(payments.businessDomain, 'DIGITAL'),
          eq(payments.state, decision === null ? 'PENDING' : 'UNKNOWN'),
        ),
      )
      .returning({ id: payments.id });
    const [order] = await tx.tx
      .update(orders)
      .set(
        // `orders` has no `expired_at`; EXPIRED is the state alone, as for a VPN order.
        state === 'EXPIRED'
          ? { state, updatedAt: now }
          : { state: 'CANCELLED', cancelledAt: now, updatedAt: now },
      )
      .where(
        and(
          eq(orders.tenantId, tenantId),
          eq(orders.id, orderId),
          eq(orders.businessDomain, 'DIGITAL'),
          eq(orders.purpose, 'DIGITAL_PRODUCT'),
          eq(orders.state, 'AWAITING_PAYMENT'),
        ),
      )
      .returning({ id: orders.id });
    if (payment === undefined || order === undefined)
      throw new Error('Locked digital checkout could not close.');
  }

  async settle(
    scope: TenantContext,
    paymentId: PaymentId,
    orderId: string,
    now: Date,
    tx: TransactionScope,
  ) {
    const tenantId = requireTenantId(scope);
    const [payment] = await tx.tx
      .update(payments)
      .set({
        state: 'CONFIRMED',
        confirmedAt: now,
        evidenceKind: 'GATEWAY_CALLBACK',
        updatedAt: now,
      })
      .where(
        and(
          eq(payments.tenantId, tenantId),
          eq(payments.id, paymentId),
          eq(payments.orderId, orderId),
          eq(payments.businessDomain, 'DIGITAL'),
          eq(payments.gatewayProvider, 'TELEGRAM_STARS'),
          // F-03: a charge that arrives after the attempt was put up for review settles it.
          inArray(payments.state, ['PENDING', 'UNKNOWN']),
        ),
      )
      .returning({ id: payments.id });
    const [order] = await tx.tx
      .update(orders)
      .set({ state: 'PAID', settledAt: now, updatedAt: now })
      .where(
        and(
          eq(orders.tenantId, tenantId),
          eq(orders.id, orderId),
          eq(orders.businessDomain, 'DIGITAL'),
          eq(orders.purpose, 'DIGITAL_PRODUCT'),
          eq(orders.state, 'AWAITING_PAYMENT'),
        ),
      )
      .returning({ id: orders.id });
    if (payment === undefined || order === undefined) {
      throw new Error('Locked digital payment and order could not transition together.');
    }
  }
}

export type LockedDigitalStars = NonNullable<
  Awaited<ReturnType<DrizzleDigitalStarsRepository['read']>>
>;
