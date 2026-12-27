import { ORDER_STATES, type TenantContext, type UserId } from '@nexa/contracts';
import { and, count, eq, max, sql } from 'drizzle-orm';
import {
  dpAllocations,
  dpInventoryDeliveries,
  dpOrderFulfillments,
  dpOrderLines,
  dpWarrantyClaims,
  orders,
  payments,
} from '../../../../infrastructure/persistence/schema.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import { digitalCheckoutPlan } from '../../digital-fulfillment/domain/checkout-plan.js';
import type { DigitalWarrantySubmissionRepository } from '../application/digital-warranty-submit.service.js';

export class DrizzleDigitalWarrantySubmissionRepository implements DigitalWarrantySubmissionRepository {
  async lockOwnedLine(
    scope: TenantContext,
    customerId: UserId,
    lineId: string,
    { tx }: TransactionScope,
  ) {
    const tenantId = requireTenantId(scope);
    if (scope.botInstanceId === null) return null;
    const [line] = await tx
      .select({
        orderId: orders.id,
        businessDomain: orders.businessDomain,
        orderState: orders.state,
        orderLinePolicy: dpOrderLines.policy,
        fulfillmentPlan: dpOrderLines.fulfillmentPlan,
        quantity: dpOrderLines.quantity,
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
      .where(
        and(
          eq(orders.tenantId, tenantId),
          eq(orders.customerId, customerId),
          eq(orders.businessDomain, 'DIGITAL'),
          eq(orders.purpose, 'DIGITAL_PRODUCT'),
          eq(dpOrderLines.id, lineId),
          eq(dpOrderLines.botInstanceId, scope.botInstanceId),
        ),
      )
      .for('update', { of: orders });
    if (line === undefined) return null;
    const orderState = ORDER_STATES.find((state) => state === line.orderState);
    if (orderState === undefined) return null;

    const [openClaim] = await tx
      .select({ id: dpWarrantyClaims.id })
      .from(dpWarrantyClaims)
      .where(
        and(
          eq(dpWarrantyClaims.tenantId, tenantId),
          eq(dpWarrantyClaims.orderLineId, lineId),
          eq(dpWarrantyClaims.state, 'SUBMITTED'),
        ),
      );
    // Manual and hybrid completion require their own verified delivery evidence.
    let deliveredAt: Date | null = null;
    if (digitalCheckoutPlan(line.fulfillmentPlan)?.strategy === 'INVENTORY') {
      const [delivery] = await tx
        .select({
          allocated: count(dpAllocations.id),
          delivered: count(dpInventoryDeliveries.allocationId),
          lastDelivery: max(dpInventoryDeliveries.deliveredAt),
        })
        .from(dpOrderFulfillments)
        .innerJoin(
          payments,
          and(
            eq(payments.tenantId, dpOrderFulfillments.tenantId),
            eq(payments.id, dpOrderFulfillments.paymentId),
            eq(payments.orderId, dpOrderFulfillments.orderId),
            eq(payments.customerId, dpOrderFulfillments.customerId),
            eq(payments.businessDomain, 'DIGITAL'),
            eq(payments.state, 'CONFIRMED'),
          ),
        )
        .innerJoin(
          dpAllocations,
          and(
            eq(dpAllocations.tenantId, dpOrderFulfillments.tenantId),
            eq(dpAllocations.orderLineId, dpOrderFulfillments.orderLineId),
            eq(dpAllocations.reason, 'SALE'),
          ),
        )
        .leftJoin(
          dpInventoryDeliveries,
          and(
            eq(dpInventoryDeliveries.tenantId, dpAllocations.tenantId),
            eq(dpInventoryDeliveries.allocationId, dpAllocations.id),
          ),
        )
        .where(
          and(
            eq(dpOrderFulfillments.tenantId, tenantId),
            eq(dpOrderFulfillments.orderId, line.orderId),
            eq(dpOrderFulfillments.orderLineId, lineId),
            eq(dpOrderFulfillments.customerId, customerId),
            eq(dpOrderFulfillments.state, 'DELIVERED'),
          ),
        );
      if (delivery?.allocated === line.quantity && delivery.delivered === line.quantity) {
        deliveredAt = delivery.lastDelivery;
      }
    }
    return {
      orderId: line.orderId,
      businessDomain: line.businessDomain,
      orderState,
      orderLinePolicy: line.orderLinePolicy,
      deliveredAt,
      hasOpenClaimForLine: openClaim !== undefined,
    };
  }

  async insertIfNoOpenClaim(
    scope: TenantContext,
    claim: Parameters<DigitalWarrantySubmissionRepository['insertIfNoOpenClaim']>[1],
    { tx }: TransactionScope,
  ): Promise<boolean> {
    const [inserted] = await tx
      .insert(dpWarrantyClaims)
      .values({
        tenantId: requireTenantId(scope),
        id: claim.claimId,
        orderLineId: claim.lineId,
        state: claim.state,
        submittedAt: claim.submittedAt,
      })
      .onConflictDoNothing({
        target: [dpWarrantyClaims.tenantId, dpWarrantyClaims.orderLineId],
        where: sql`state = 'SUBMITTED'`,
      })
      .returning({ id: dpWarrantyClaims.id });
    return inserted !== undefined;
  }
}
