import { TELEGRAM_STARS_CURRENCY, type TenantContext } from '@nexa/contracts';
import { and, eq, isNotNull, isNull, ne, notExists } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import {
  botInstances,
  customers,
  dpOrderFulfillments,
  dpOrderLines,
  gatewayInvoices,
  orders,
  payments,
  refundProviderAttempts,
  refunds,
} from '../../../../infrastructure/persistence/schema.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import type {
  DigitalRefundAttempt,
  DigitalRefundAttemptStore,
} from '../application/digital-refund-attempt.js';
import { STARS_REFUNDED_STATUS } from '../domain/telegram-stars.js';

export class DrizzleDigitalRefundAttemptStore implements DigitalRefundAttemptStore {
  async lock(scope: TenantContext, refundId: string, { tx }: TransactionScope) {
    const tenantId = requireTenantId(scope);
    // Resolve only the rows to lock. The joined read below rechecks all financial identity.
    const [target] = await tx
      .select({ paymentId: refunds.paymentId, botInstanceId: gatewayInvoices.botInstanceId })
      .from(refunds)
      .innerJoin(
        gatewayInvoices,
        and(
          eq(gatewayInvoices.tenantId, refunds.tenantId),
          eq(gatewayInvoices.paymentId, refunds.paymentId),
        ),
      )
      .where(and(eq(refunds.tenantId, tenantId), eq(refunds.id, refundId)));
    if (
      target?.botInstanceId == null ||
      (scope.botInstanceId !== null && scope.botInstanceId !== target.botInstanceId)
    )
      return null;

    // Match the Stars intake order: hold the bot active before locking invoice, payment and
    // order in that order. A joined FOR UPDATE can acquire these locks in planner order.
    const [bot] = await tx
      .select({ id: botInstances.id })
      .from(botInstances)
      .where(
        and(
          eq(botInstances.tenantId, tenantId),
          eq(botInstances.id, target.botInstanceId),
          eq(botInstances.status, 'ACTIVE'),
        ),
      )
      .for('share');
    if (bot === undefined) return null;
    const [invoice] = await tx
      .select({ id: gatewayInvoices.paymentId })
      .from(gatewayInvoices)
      .where(
        and(
          eq(gatewayInvoices.tenantId, tenantId),
          eq(gatewayInvoices.paymentId, target.paymentId),
          eq(gatewayInvoices.botInstanceId, bot.id),
        ),
      )
      .for('update');
    if (invoice === undefined) return null;
    const [payment] = await tx
      .select({ orderId: payments.orderId })
      .from(payments)
      .where(and(eq(payments.tenantId, tenantId), eq(payments.id, invoice.id)))
      .for('update');
    if (payment?.orderId == null) return null;
    const [order] = await tx
      .select({ id: orders.id })
      .from(orders)
      .where(and(eq(orders.tenantId, tenantId), eq(orders.id, payment.orderId)))
      .for('update');
    if (order === undefined) return null;

    const otherRefund = alias(refunds, 'other_payment_refund');
    const rows = await tx
      .select({
        attemptKey: refundProviderAttempts.attemptKey,
        state: refundProviderAttempts.state,
        requestSentAt: refundProviderAttempts.requestSentAt,
        paymentId: payments.id,
        telegramUserId: customers.telegramUserId,
        providerStatus: gatewayInvoices.providerStatus,
        botInstanceId: dpOrderLines.botInstanceId,
        chargeId: gatewayInvoices.providerChargeId,
        stars: dpOrderLines.starsAmount,
      })
      .from(refunds)
      .innerJoin(
        refundProviderAttempts,
        and(
          eq(refundProviderAttempts.tenantId, refunds.tenantId),
          eq(refundProviderAttempts.refundId, refunds.id),
        ),
      )
      .innerJoin(
        payments,
        and(
          eq(payments.tenantId, refunds.tenantId),
          eq(payments.id, refunds.paymentId),
          eq(payments.customerId, refunds.customerId),
          eq(payments.orderId, refunds.orderId),
          eq(payments.amount, refunds.amount),
          eq(payments.currency, refunds.currency),
        ),
      )
      .innerJoin(
        customers,
        and(eq(customers.tenantId, payments.tenantId), eq(customers.id, payments.customerId)),
      )
      .innerJoin(
        orders,
        and(
          eq(orders.tenantId, payments.tenantId),
          eq(orders.id, payments.orderId),
          eq(orders.customerId, payments.customerId),
          eq(orders.totalAmount, payments.amount),
          eq(orders.currency, payments.currency),
        ),
      )
      .innerJoin(
        dpOrderFulfillments,
        and(
          eq(dpOrderFulfillments.tenantId, orders.tenantId),
          eq(dpOrderFulfillments.orderId, orders.id),
          eq(dpOrderFulfillments.customerId, orders.customerId),
          eq(dpOrderFulfillments.paymentId, payments.id),
          eq(dpOrderFulfillments.state, 'REFUND_REQUESTED'),
        ),
      )
      .innerJoin(
        dpOrderLines,
        and(
          eq(dpOrderLines.tenantId, dpOrderFulfillments.tenantId),
          eq(dpOrderLines.orderId, dpOrderFulfillments.orderId),
          eq(dpOrderLines.id, dpOrderFulfillments.orderLineId),
          eq(dpOrderLines.businessDomain, orders.businessDomain),
        ),
      )
      .innerJoin(
        gatewayInvoices,
        and(
          eq(gatewayInvoices.tenantId, payments.tenantId),
          eq(gatewayInvoices.paymentId, payments.id),
          eq(gatewayInvoices.botInstanceId, dpOrderLines.botInstanceId),
          eq(gatewayInvoices.sentAmount, dpOrderLines.starsAmount),
        ),
      )
      .where(
        and(
          eq(refunds.tenantId, tenantId),
          eq(refunds.id, refundId),
          eq(refunds.channel, 'PROVIDER'),
          eq(refunds.state, 'AWAITING_EXTERNAL'),
          eq(payments.businessDomain, 'DIGITAL'),
          eq(payments.method, 'GATEWAY'),
          eq(payments.gatewayProvider, 'TELEGRAM_STARS'),
          eq(payments.state, 'CONFIRMED'),
          eq(orders.businessDomain, 'DIGITAL'),
          eq(orders.purpose, 'DIGITAL_PRODUCT'),
          eq(orders.state, 'PAID'),
          eq(gatewayInvoices.provider, 'TELEGRAM_STARS'),
          eq(gatewayInvoices.providerUnit, TELEGRAM_STARS_CURRENCY),
          eq(gatewayInvoices.conversionPolicy, 'FIXED_STARS'),
          eq(gatewayInvoices.outcome, 'SETTLED'),
          isNotNull(gatewayInvoices.providerChargeAt),
          eq(dpOrderLines.botInstanceId, bot.id),
          eq(payments.id, invoice.id),
          eq(orders.id, order.id),
          notExists(
            tx
              .select({ id: otherRefund.id })
              .from(otherRefund)
              .where(
                and(
                  eq(otherRefund.tenantId, refunds.tenantId),
                  eq(otherRefund.paymentId, refunds.paymentId),
                  ne(otherRefund.id, refunds.id),
                ),
              ),
          ),
        ),
      )
      .limit(2)
      .for('update', { of: [refunds, refundProviderAttempts] });

    const [row] = rows;
    if (rows.length !== 1 || row === undefined || row.stars === null || !row.chargeId) return null;
    return {
      refundId,
      attemptKey: row.attemptKey,
      // Enforced by refund_provider_attempts_state_check.
      state: row.state as DigitalRefundAttempt['state'],
      requestSentAt: row.requestSentAt,
      providerAlreadyRefunded: row.providerStatus === STARS_REFUNDED_STATUS,
      charge: {
        tenantId,
        paymentId: row.paymentId,
        telegramUserId: row.telegramUserId,
        botInstanceId: row.botInstanceId,
        chargeId: row.chargeId,
        amountMinor: row.stars,
        currency: TELEGRAM_STARS_CURRENCY,
      },
    } satisfies DigitalRefundAttempt;
  }

  async claim(
    scope: TenantContext,
    attempt: DigitalRefundAttempt,
    at: Date,
    { tx }: TransactionScope,
  ) {
    const claimed = await tx
      .update(refundProviderAttempts)
      .set({ state: 'IN_FLIGHT', requestSentAt: at, updatedAt: at })
      .where(
        and(
          eq(refundProviderAttempts.tenantId, requireTenantId(scope)),
          eq(refundProviderAttempts.refundId, attempt.refundId),
          eq(refundProviderAttempts.attemptKey, attempt.attemptKey),
          eq(refundProviderAttempts.state, 'PLANNED'),
          isNull(refundProviderAttempts.requestSentAt),
        ),
      )
      .returning({ refundId: refundProviderAttempts.refundId });
    return claimed.length === 1;
  }

  async markUnknown(
    scope: TenantContext,
    attempt: DigitalRefundAttempt,
    at: Date,
    { tx }: TransactionScope,
  ) {
    await tx
      .update(refundProviderAttempts)
      .set({ state: 'UNKNOWN', updatedAt: at })
      .where(
        and(
          eq(refundProviderAttempts.tenantId, requireTenantId(scope)),
          eq(refundProviderAttempts.refundId, attempt.refundId),
          eq(refundProviderAttempts.attemptKey, attempt.attemptKey),
          eq(refundProviderAttempts.state, 'IN_FLIGHT'),
          isNotNull(refundProviderAttempts.requestSentAt),
        ),
      );
  }
}
