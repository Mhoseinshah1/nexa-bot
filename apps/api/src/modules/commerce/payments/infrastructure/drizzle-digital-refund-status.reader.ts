import { and, desc, eq } from 'drizzle-orm';
import {
  digitalRefundStatusSchema,
  TELEGRAM_STARS_CURRENCY,
  type DigitalRefundStatus,
  type TenantContext,
} from '@nexa/contracts';
import {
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

/** The latest attempt of an authorized native Stars refund, including terminal cases. */
export class DrizzleDigitalRefundStatusReader {
  async read(
    scope: TenantContext,
    refundId: string,
    { tx }: TransactionScope,
  ): Promise<DigitalRefundStatus | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await tx
      .select({
        state: refunds.state,
        completedAt: refunds.completedAt,
        attemptNumber: refundProviderAttempts.n,
        attemptState: refundProviderAttempts.state,
        requestSentAt: refundProviderAttempts.requestSentAt,
        nextActionAt: refundProviderAttempts.nextActionAt,
        resolvedAt: refundProviderAttempts.resolvedAt,
        escalatedAt: refundProviderAttempts.escalatedAt,
      })
      .from(refunds)
      .innerJoin(
        payments,
        and(
          eq(payments.tenantId, refunds.tenantId),
          eq(payments.id, refunds.paymentId),
          eq(payments.orderId, refunds.orderId),
          eq(payments.customerId, refunds.customerId),
          eq(payments.amount, refunds.amount),
          eq(payments.currency, refunds.currency),
        ),
      )
      .innerJoin(
        orders,
        and(
          eq(orders.tenantId, refunds.tenantId),
          eq(orders.id, refunds.orderId),
          eq(orders.customerId, refunds.customerId),
          eq(orders.businessDomain, 'DIGITAL'),
          eq(orders.purpose, 'DIGITAL_PRODUCT'),
        ),
      )
      .innerJoin(
        dpOrderFulfillments,
        and(
          eq(dpOrderFulfillments.tenantId, refunds.tenantId),
          eq(dpOrderFulfillments.orderId, refunds.orderId),
          eq(dpOrderFulfillments.paymentId, refunds.paymentId),
          eq(dpOrderFulfillments.customerId, refunds.customerId),
          eq(dpOrderFulfillments.state, 'REFUND_REQUESTED'),
        ),
      )
      .innerJoin(
        dpOrderLines,
        and(
          eq(dpOrderLines.tenantId, dpOrderFulfillments.tenantId),
          eq(dpOrderLines.id, dpOrderFulfillments.orderLineId),
          eq(dpOrderLines.orderId, dpOrderFulfillments.orderId),
        ),
      )
      .innerJoin(
        gatewayInvoices,
        and(
          eq(gatewayInvoices.tenantId, refunds.tenantId),
          eq(gatewayInvoices.paymentId, refunds.paymentId),
          eq(gatewayInvoices.botInstanceId, dpOrderLines.botInstanceId),
          eq(gatewayInvoices.provider, 'TELEGRAM_STARS'),
          eq(gatewayInvoices.providerUnit, TELEGRAM_STARS_CURRENCY),
          eq(gatewayInvoices.conversionPolicy, 'FIXED_STARS'),
          eq(gatewayInvoices.outcome, 'SETTLED'),
        ),
      )
      .innerJoin(
        refundProviderAttempts,
        and(
          eq(refundProviderAttempts.tenantId, refunds.tenantId),
          eq(refundProviderAttempts.refundId, refunds.id),
        ),
      )
      .where(
        and(
          eq(refunds.tenantId, tenantId),
          eq(refunds.id, refundId),
          eq(refunds.channel, 'PROVIDER'),
          eq(payments.businessDomain, 'DIGITAL'),
          eq(payments.method, 'GATEWAY'),
          eq(payments.gatewayProvider, 'TELEGRAM_STARS'),
          eq(payments.state, 'CONFIRMED'),
          scope.botInstanceId === null
            ? undefined
            : eq(gatewayInvoices.botInstanceId, scope.botInstanceId),
        ),
      )
      .orderBy(desc(refundProviderAttempts.n))
      .limit(1);
    if (row === undefined) return null;
    return digitalRefundStatusSchema.parse({
      state: row.state,
      completedAt: row.completedAt?.toISOString() ?? null,
      attempt: {
        number: row.attemptNumber,
        state: row.attemptState,
        requestSentAt: row.requestSentAt?.toISOString() ?? null,
        nextActionAt: row.nextActionAt?.toISOString() ?? null,
        resolvedAt: row.resolvedAt?.toISOString() ?? null,
        escalatedAt: row.escalatedAt?.toISOString() ?? null,
      },
    });
  }
}
