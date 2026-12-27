import { isSystemContext, type TenantContext } from '@nexa/contracts';
import { and, eq, sql } from 'drizzle-orm';
import { withSystemScopeIn } from '../../../../infrastructure/persistence/database-scope.js';
import {
  dpAllocations,
  dpInventoryDeliveries,
  dpManualSteps,
  dpOrderFulfillments,
  dpOrderLines,
  orders,
  payments,
} from '../../../../infrastructure/persistence/schema.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import type {
  DigitalFulfillmentOutcome,
  DigitalFulfillmentRepository,
  DigitalSettlementIdentity,
} from '../application/ports.js';

export class DrizzleDigitalFulfillmentRepository implements DigitalFulfillmentRepository {
  async paidLine(scope: TenantContext, input: DigitalSettlementIdentity, { tx }: TransactionScope) {
    const tenantId = requireTenantId(scope);
    const lines = await tx
      .select({
        id: dpOrderLines.id,
        variantId: dpOrderLines.variantId,
        quantity: dpOrderLines.quantity,
        fulfillmentPlan: dpOrderLines.fulfillmentPlan,
      })
      .from(orders)
      .innerJoin(
        payments,
        and(
          eq(payments.tenantId, orders.tenantId),
          eq(payments.orderId, orders.id),
          eq(payments.customerId, orders.customerId),
          eq(payments.businessDomain, orders.businessDomain),
          eq(payments.id, input.paymentId),
          eq(payments.state, 'CONFIRMED'),
        ),
      )
      .innerJoin(
        dpOrderLines,
        and(eq(dpOrderLines.tenantId, orders.tenantId), eq(dpOrderLines.orderId, orders.id)),
      )
      .where(
        and(
          eq(orders.tenantId, tenantId),
          eq(orders.id, input.orderId),
          eq(orders.customerId, input.customerId),
          eq(orders.businessDomain, 'DIGITAL'),
          eq(orders.state, 'PAID'),
        ),
      )
      .limit(2);

    if (lines.length !== 1) return null;
    return lines[0] ?? null;
  }

  async outcome(scope: TenantContext, input: DigitalSettlementIdentity, { tx }: TransactionScope) {
    const [existing] = await tx
      .select({ state: dpOrderFulfillments.state })
      .from(dpOrderFulfillments)
      .where(
        and(
          eq(dpOrderFulfillments.tenantId, requireTenantId(scope)),
          eq(dpOrderFulfillments.orderId, input.orderId),
          eq(dpOrderFulfillments.paymentId, input.paymentId),
          eq(dpOrderFulfillments.customerId, input.customerId),
        ),
      );
    return existing?.state ?? null;
  }

  async complete(
    scope: TenantContext,
    input: DigitalSettlementIdentity & {
      lineId: string;
      outcome: DigitalFulfillmentOutcome;
      deliveredAllocationIds: readonly string[];
      manualStep: { readonly id: string; readonly deadline: Date } | null;
      now: Date;
    },
    { tx, scope: transactionScope }: TransactionScope,
  ): Promise<void> {
    const tenantId = requireTenantId(scope);
    if (!isSystemContext(transactionScope) && transactionScope.tenantId !== tenantId) {
      throw new Error('Digital fulfillment transaction scope mismatch.');
    }
    await withSystemScopeIn(tx, 'digital fulfillment: record the paid order outcome', async () => {
      await tx.insert(dpOrderFulfillments).values({
        tenantId,
        orderId: input.orderId,
        paymentId: input.paymentId,
        customerId: input.customerId,
        orderLineId: input.lineId,
        state: input.outcome,
        settledAt: input.now,
      });
      if (input.manualStep !== null) {
        await tx.insert(dpManualSteps).values({
          tenantId,
          id: input.manualStep.id,
          orderId: input.orderId,
          lineId: input.lineId,
          paymentId: input.paymentId,
          deadline: input.manualStep.deadline,
          createdAt: input.now,
          updatedAt: input.now,
        });
      }
      // Keep INSERT statement size bounded independently of a catalog quantity limit.
      const batchSize = 1_000;
      for (let offset = 0; offset < input.deliveredAllocationIds.length; offset += batchSize) {
        const batch = input.deliveredAllocationIds.slice(offset, offset + batchSize);
        await tx
          .insert(dpInventoryDeliveries)
          .values(
            batch.map((allocationId) => ({ tenantId, allocationId, deliveredAt: input.now })),
          );
      }
    });
  }

  async releaseAllocations(
    scope: TenantContext,
    lineId: string,
    at: Date,
    { tx }: TransactionScope,
  ): Promise<void> {
    const tenantId = requireTenantId(scope);
    await withSystemScopeIn(tx, 'digital fulfillment: hand over the waiting codes', async () => {
      await tx.execute(sql`
        INSERT INTO ${dpInventoryDeliveries} (tenant_id, allocation_id, delivered_at)
        SELECT ${dpAllocations.tenantId}, ${dpAllocations.id}, ${at}::timestamptz
          FROM ${dpAllocations}
         WHERE ${dpAllocations.tenantId} = ${tenantId}
           AND ${dpAllocations.orderLineId} = ${lineId}
           AND ${dpAllocations.reason} = 'SALE'
        ON CONFLICT DO NOTHING
      `);
    });
  }
}
