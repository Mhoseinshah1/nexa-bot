import { and, eq, inArray, sql } from 'drizzle-orm';
import type { TenantContext, UserId } from '@nexa/contracts';
import type { Database, Executor } from '../../../../infrastructure/persistence/database.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  orders,
  dpOrderLines,
  payments,
  refunds,
  services,
} from '../../../../infrastructure/persistence/schema.js';
import type { TicketContextReader, TicketRecord } from '../application/ports.js';
import { hasOpenCustomerCommerce } from '../../support-context/infrastructure/customer-commerce-evidence.js';
import { underReviewCondition } from '../../support-context/infrastructure/drizzle-support-context.reader.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';

/**
 * Tenant-scoped commerce proofs for Ticket operations. An identifier from another tenant
 * has no owner in scope.
 */
@ScopeBound()
export class DrizzleTicketContextReader implements TicketContextReader {
  constructor(private readonly db: Database) {}

  private exec(tx?: unknown): Executor {
    return (tx as TransactionScope | undefined)?.tx ?? this.db;
  }

  async ownDigitalOrderId(
    scope: TenantContext,
    customerId: UserId,
    code: string,
    tx: TransactionScope,
  ): Promise<string | null> {
    if (scope.botInstanceId === null) return null;
    const [order] = await this.exec(tx)
      .select({ id: orders.id })
      .from(orders)
      .innerJoin(
        dpOrderLines,
        and(
          eq(dpOrderLines.tenantId, orders.tenantId),
          eq(dpOrderLines.orderId, orders.id),
          eq(dpOrderLines.businessDomain, orders.businessDomain),
          eq(dpOrderLines.botInstanceId, scope.botInstanceId),
        ),
      )
      .where(
        and(
          eq(orders.tenantId, requireTenantId(scope)),
          eq(orders.customerId, customerId),
          eq(orders.businessDomain, 'DIGITAL'),
          eq(orders.code, code),
        ),
      )
      .limit(1)
      .for('share', { of: orders });
    return order?.id ?? null;
  }

  async hasOpenCommerceWork(
    scope: TenantContext,
    customerId: UserId,
    tx: unknown,
  ): Promise<boolean> {
    const [row] = (
      await this.exec(tx).execute<{ open: boolean }>(sql`
        SELECT ${hasOpenCustomerCommerce(requireTenantId(scope), customerId)} AS open
      `)
    ).rows;
    return row?.open !== false;
  }

  async hasDeliveredPurchase(
    scope: TenantContext,
    ticket: TicketRecord,
    tx: unknown,
  ): Promise<boolean> {
    const db = this.exec(tx);
    const tenantId = requireTenantId(scope);
    const paymentScope = and(
      eq(payments.tenantId, tenantId),
      eq(payments.customerId, ticket.customerId),
    );
    // Read the payment's linkage first if it was the only attached reference. Lock
    // service rows before payment rows, matching the refund write path.
    const [linkedPayment] =
      ticket.paymentId === null
        ? []
        : await db
            .select({ orderId: payments.orderId })
            .from(payments)
            .where(and(paymentScope, eq(payments.id, ticket.paymentId)))
            .limit(1);
    const [linkedService] =
      ticket.serviceId === null
        ? []
        : await db
            .select({ orderId: services.orderId })
            .from(services)
            .where(
              and(
                eq(services.tenantId, tenantId),
                eq(services.customerId, ticket.customerId),
                eq(services.id, ticket.serviceId),
              ),
            )
            .limit(1);
    const orderId = ticket.orderId ?? linkedPayment?.orderId ?? linkedService?.orderId;
    if (
      orderId == null ||
      (ticket.paymentId !== null && linkedPayment?.orderId !== orderId) ||
      (ticket.serviceId !== null && linkedService?.orderId !== orderId)
    )
      return false;
    const serviceRows = await db
      .select({
        id: services.id,
        state: services.state,
        deliveryState: services.deliveryState,
        deliveredAt: services.deliveredAt,
      })
      .from(services)
      .where(
        and(
          eq(services.tenantId, tenantId),
          eq(services.customerId, ticket.customerId),
          eq(services.orderId, orderId),
        ),
      )
      .orderBy(services.id)
      .limit(2)
      .for('share');
    const [service] = serviceRows;
    if (
      serviceRows.length !== 1 ||
      service?.state !== 'ACTIVE' ||
      service.deliveryState !== 'DELIVERED' ||
      service.deliveredAt === null ||
      (ticket.serviceId !== null && service.id !== ticket.serviceId)
    )
      return false;
    const paymentRows = await db
      .select({
        id: payments.id,
        state: payments.state,
        underReview: sql<boolean>`${underReviewCondition()}`,
      })
      .from(payments)
      .where(and(paymentScope, eq(payments.orderId, orderId)))
      .orderBy(payments.id)
      .limit(2)
      .for('share');
    const [payment] = paymentRows;
    if (
      paymentRows.length !== 1 ||
      payment?.state !== 'CONFIRMED' ||
      payment.underReview ||
      (ticket.paymentId !== null && payment.id !== ticket.paymentId)
    )
      return false;
    const [order] = await db
      .select({ state: orders.state })
      .from(orders)
      .where(
        and(
          eq(orders.tenantId, tenantId),
          eq(orders.customerId, ticket.customerId),
          eq(orders.id, orderId),
        ),
      )
      .limit(1);
    if (order?.state !== 'PAID') return false;
    const [open] = await db
      .select({ id: refunds.id })
      .from(refunds)
      .where(
        and(
          eq(refunds.tenantId, tenantId),
          eq(refunds.customerId, ticket.customerId),
          eq(refunds.paymentId, payment.id),
          inArray(refunds.state, ['REQUESTED', 'AWAITING_EXTERNAL', 'COMPLETED']),
        ),
      )
      .limit(1);
    return open === undefined;
  }

  async ownerOf(
    scope: TenantContext,
    kind: 'SERVICE' | 'ORDER' | 'PAYMENT',
    id: string,
    tx?: unknown,
  ): Promise<UserId | null> {
    const tenantId = requireTenantId(scope);
    const db = this.exec(tx);
    const rows =
      kind === 'SERVICE'
        ? await db
            .select({ customerId: services.customerId })
            .from(services)
            .where(and(eq(services.tenantId, tenantId), eq(services.id, id)))
            .limit(1)
        : kind === 'ORDER'
          ? await db
              .select({ customerId: orders.customerId })
              .from(orders)
              .where(and(eq(orders.tenantId, tenantId), eq(orders.id, id)))
              .limit(1)
          : await db
              .select({ customerId: payments.customerId })
              .from(payments)
              .where(and(eq(payments.tenantId, tenantId), eq(payments.id, id)))
              .limit(1);
    const row = rows[0];
    return row === undefined ? null : (row.customerId as UserId);
  }
}
