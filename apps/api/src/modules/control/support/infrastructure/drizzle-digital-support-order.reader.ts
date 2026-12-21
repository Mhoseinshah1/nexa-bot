import type { OrderState, PaymentState, RefundState, TenantContext, UserId } from '@nexa/contracts';
import { and, eq, sql } from 'drizzle-orm';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';
import type { Database } from '../../../../infrastructure/persistence/database.js';
import {
  dpOrderFulfillments,
  dpOrderLines,
  orders,
  payments,
  refunds,
} from '../../../../infrastructure/persistence/schema.js';
import { requireTenantId } from '../../../../infrastructure/persistence/unit-of-work.js';
import type { DigitalSupportOrderReader } from '../application/digital-support.service.js';

@ScopeBound()
export class DrizzleDigitalSupportOrderReader implements DigitalSupportOrderReader {
  constructor(private readonly db: Database) {}

  async ownOrderByCode(scope: TenantContext, customerId: UserId, code: string, orderId?: string) {
    const tenantId = requireTenantId(scope);
    if (scope.botInstanceId === null) return null;
    const rows = await this.db
      .select({
        productTitle: dpOrderLines.productTitle,
        variantTitle: dpOrderLines.variantTitle,
        region: dpOrderLines.region,
        quantity: dpOrderLines.quantity,
        warrantyDays: sql<unknown>`${dpOrderLines.policy}->'warrantyDays'`,
        orderState: sql<OrderState>`${orders.state}`,
        paymentStates: sql<PaymentState[]>`ARRAY(
          SELECT DISTINCT p.state FROM ${payments} AS p
          WHERE p.tenant_id = ${orders.tenantId} AND p.order_id = ${orders.id}
            AND p.customer_id = ${orders.customerId} AND p.business_domain = 'DIGITAL'
          ORDER BY p.state
        )`,
        fulfillmentState: dpOrderFulfillments.state,
        refundStates: sql<RefundState[]>`ARRAY(
          SELECT DISTINCT r.state FROM ${refunds} AS r
          INNER JOIN ${payments} AS p ON p.tenant_id = r.tenant_id AND p.id = r.payment_id
          WHERE r.tenant_id = ${orders.tenantId} AND r.order_id = ${orders.id}
            AND r.customer_id = ${orders.customerId}
            AND p.order_id = r.order_id AND p.customer_id = r.customer_id
            AND p.business_domain = 'DIGITAL'
          ORDER BY r.state
        )`,
      })
      .from(orders)
      .innerJoin(
        dpOrderLines,
        and(
          eq(dpOrderLines.tenantId, orders.tenantId),
          eq(dpOrderLines.orderId, orders.id),
          eq(dpOrderLines.businessDomain, orders.businessDomain),
        ),
      )
      .leftJoin(
        dpOrderFulfillments,
        and(
          eq(dpOrderFulfillments.tenantId, orders.tenantId),
          eq(dpOrderFulfillments.orderId, orders.id),
          eq(dpOrderFulfillments.customerId, orders.customerId),
          eq(dpOrderFulfillments.orderLineId, dpOrderLines.id),
          eq(dpOrderFulfillments.businessDomain, orders.businessDomain),
        ),
      )
      .where(
        and(
          eq(orders.tenantId, tenantId),
          eq(orders.customerId, customerId),
          eq(orders.businessDomain, 'DIGITAL'),
          eq(orders.code, code),
          orderId === undefined ? undefined : eq(orders.id, orderId),
          eq(dpOrderLines.botInstanceId, scope.botInstanceId),
        ),
      )
      .limit(2);
    const row = rows.length === 1 ? rows[0] : undefined;
    if (row === undefined) return null;
    const { warrantyDays, ...facts } = row;
    return typeof warrantyDays === 'number' &&
      Number.isSafeInteger(warrantyDays) &&
      warrantyDays > 0
      ? { ...facts, warrantyDays }
      : facts;
  }
}
