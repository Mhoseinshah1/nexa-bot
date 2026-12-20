import { TELEGRAM_STARS_CURRENCY, type TenantContext } from '@nexa/contracts';
import { and, eq, isNotNull, isNull, ne, notExists } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import {
  customers,
  dpOrderFulfillments,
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
    const otherRefund = alias(refunds, 'other_payment_refund');
    const rows = await tx
      .select({
        attemptKey: refundProviderAttempts.attemptKey,
        state: refundProviderAttempts.state,
        requestSentAt: refundProviderAttempts.requestSentAt,
        paymentId: payments.id,
        telegramUserId: customers.telegramUserId,
        providerStatus: gatewayInvoices.providerStatus,
        botInstanceId: gatewayInvoices.botInstanceId,
        chargeId: gatewayInvoices.providerChargeId,
        stars: gatewayInvoices.sentAmount,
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
        gatewayInvoices,
        and(
          eq(gatewayInvoices.tenantId, payments.tenantId),
          eq(gatewayInvoices.paymentId, payments.id),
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
          eq(orders.state, 'PAID'),
          eq(gatewayInvoices.provider, 'TELEGRAM_STARS'),
          eq(gatewayInvoices.providerUnit, TELEGRAM_STARS_CURRENCY),
          eq(gatewayInvoices.conversionPolicy, 'FIXED_STARS'),
          eq(gatewayInvoices.outcome, 'SETTLED'),
          isNotNull(gatewayInvoices.providerChargeAt),
          scope.botInstanceId === null
            ? isNotNull(gatewayInvoices.botInstanceId)
            : eq(gatewayInvoices.botInstanceId, scope.botInstanceId),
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
      .for('update', { of: [refunds, refundProviderAttempts, payments, orders, gatewayInvoices] });

    const [row] = rows;
    if (rows.length !== 1 || row === undefined || !row.botInstanceId || !row.chargeId) return null;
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
