import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import {
  money,
  type CurrencyCode,
  type DigitalPaymentMethod,
  type DigitalRefundRequest,
  type RefundChannel,
  type RefundState,
  type TenantContext,
} from '@nexa/contracts';
import { withSystemScopeIn } from '../../../../infrastructure/persistence/database-scope.js';
import {
  admins,
  dpManualSteps,
  dpOrderFulfillments,
  dpOrderLines,
  dpRefundRequests,
  orders,
  payments,
  refunds,
} from '../../../../infrastructure/persistence/schema.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import type {
  DigitalRefundDeskRepository,
  DigitalRefundTarget,
} from '../application/digital-refund-desk.service.js';

export class DrizzleDigitalRefundDeskRepository implements DigitalRefundDeskRepository {
  async target(
    scope: TenantContext,
    orderId: string,
    lock: boolean,
    { tx }: TransactionScope,
  ): Promise<DigitalRefundTarget | null> {
    const tenantId = requireTenantId(scope);
    const query = tx
      .select({ id: orders.id, state: orders.state, customerId: orders.customerId })
      .from(orders)
      .where(
        and(
          eq(orders.tenantId, tenantId),
          eq(orders.id, orderId),
          eq(orders.businessDomain, 'DIGITAL'),
        ),
      )
      .limit(1);
    const [order] = await (lock ? query.for('update') : query);
    if (order === undefined) return null;
    const [line] = await tx
      .select({ botInstanceId: dpOrderLines.botInstanceId })
      .from(dpOrderLines)
      .where(and(eq(dpOrderLines.tenantId, tenantId), eq(dpOrderLines.orderId, orderId)))
      .limit(1);
    if (line === undefined) return null;
    const [fulfillment] = await tx
      .select({ state: dpOrderFulfillments.state })
      .from(dpOrderFulfillments)
      .where(
        and(eq(dpOrderFulfillments.tenantId, tenantId), eq(dpOrderFulfillments.orderId, orderId)),
      );
    const [payment] = await tx
      .select({
        id: payments.id,
        method: payments.method,
        provider: payments.gatewayProvider,
        amount: payments.amount,
        currency: payments.currency,
      })
      .from(payments)
      .where(
        and(
          eq(payments.tenantId, tenantId),
          eq(payments.orderId, orderId),
          eq(payments.businessDomain, 'DIGITAL'),
          eq(payments.state, 'CONFIRMED'),
        ),
      )
      .limit(1);
    const [refund] =
      payment === undefined
        ? []
        : await tx
            .select()
            .from(refunds)
            .where(
              and(
                eq(refunds.tenantId, tenantId),
                eq(refunds.paymentId, payment.id),
                inArray(refunds.state, [
                  'REQUESTED',
                  'AWAITING_EXTERNAL',
                  'COMPLETED',
                  ...(payment.provider === 'TELEGRAM_STARS' ? ['FAILED'] : []),
                ]),
              ),
            )
            .orderBy(
              sql`CASE WHEN ${refunds.state} = 'FAILED' THEN 1 ELSE 0 END`,
              desc(refunds.createdAt),
            )
            .limit(1);
    const [step] = await tx
      .select({ state: dpManualSteps.state })
      .from(dpManualSteps)
      .where(and(eq(dpManualSteps.tenantId, tenantId), eq(dpManualSteps.orderId, orderId)))
      .limit(1);
    return {
      orderId: order.id,
      orderState: order.state,
      customerId: order.customerId,
      botInstanceId: line.botInstanceId,
      fulfillment: fulfillment?.state ?? null,
      payment:
        payment === undefined
          ? null
          : {
              id: payment.id,
              method: (payment.method === 'GATEWAY'
                ? payment.provider
                : payment.method) as DigitalPaymentMethod,
              amount: money(payment.amount, payment.currency as CurrencyCode),
            },
      refund:
        refund === undefined
          ? null
          : {
              id: refund.id,
              state: refund.state as RefundState,
              channel: refund.channel as RefundChannel,
              externalReference: refund.externalReference,
              note: refund.reason,
              at: (refund.completedAt ?? refund.createdAt).toISOString(),
            },
      manualState: step?.state ?? null,
    };
  }

  async request(
    scope: TenantContext,
    input: { id: string; orderId: string; customerId: string; reason: string; at: Date },
    { tx }: TransactionScope,
  ): Promise<boolean> {
    const { at: createdAt, ...rest } = input;
    const { rowCount } = await tx
      .insert(dpRefundRequests)
      .values({ tenantId: requireTenantId(scope), ...rest, createdAt })
      .onConflictDoNothing();
    return rowCount === 1;
  }

  async requests(
    scope: TenantContext,
    query: {
      state?: string | undefined;
      orderId?: string;
      cursor?: string | undefined;
      limit: number;
    },
    { tx }: TransactionScope,
  ): Promise<readonly (DigitalRefundRequest & { readonly cursor: string })[]> {
    const position = sql<string>`to_char(${dpRefundRequests.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
    const [at, id] = query.cursor?.split('|') ?? [];
    const rows = await tx
      .select({
        id: dpRefundRequests.id,
        orderId: dpRefundRequests.orderId,
        orderCode: orders.code,
        productTitle: dpOrderLines.productTitle,
        reason: dpRefundRequests.reason,
        state: dpRefundRequests.state,
        createdAt: position,
        decidedAt: dpRefundRequests.decidedAt,
        decidedBy: admins.username,
        decisionNote: dpRefundRequests.decisionNote,
      })
      .from(dpRefundRequests)
      .innerJoin(
        orders,
        and(
          eq(orders.tenantId, dpRefundRequests.tenantId),
          eq(orders.id, dpRefundRequests.orderId),
        ),
      )
      .innerJoin(
        dpOrderLines,
        and(
          eq(dpOrderLines.tenantId, dpRefundRequests.tenantId),
          eq(dpOrderLines.orderId, dpRefundRequests.orderId),
        ),
      )
      .leftJoin(
        admins,
        and(
          eq(admins.tenantId, dpRefundRequests.tenantId),
          eq(admins.id, dpRefundRequests.decidedByAdminId),
        ),
      )
      .where(
        and(
          eq(dpRefundRequests.tenantId, requireTenantId(scope)),
          query.orderId === undefined ? undefined : eq(dpRefundRequests.orderId, query.orderId),
          query.state === undefined ? undefined : sql`${dpRefundRequests.state} = ${query.state}`,
          at === undefined || id === undefined
            ? undefined
            : sql`(${dpRefundRequests.createdAt}, ${dpRefundRequests.id}) < (${at}::timestamptz, ${id}::uuid)`,
        ),
      )
      .orderBy(desc(dpRefundRequests.createdAt), desc(dpRefundRequests.id))
      .limit(query.limit);
    return rows.map((row) => ({
      ...row,
      decidedAt: row.decidedAt?.toISOString() ?? null,
      cursor: `${row.createdAt}|${row.id}`,
    }));
  }

  async decide(
    scope: TenantContext,
    input: {
      id: string;
      state: 'ACCEPTED' | 'DECLINED';
      adminId: string;
      note: string | null;
      at: Date;
    },
    { tx }: TransactionScope,
  ) {
    const [row] = await tx
      .update(dpRefundRequests)
      .set({
        state: input.state,
        decidedByAdminId: input.adminId,
        decidedAt: input.at,
        decisionNote: input.note,
      })
      .where(
        and(
          eq(dpRefundRequests.tenantId, requireTenantId(scope)),
          eq(dpRefundRequests.id, input.id),
          eq(dpRefundRequests.state, 'REQUESTED'),
        ),
      )
      .returning({ orderId: dpRefundRequests.orderId });
    return row ?? null;
  }

  async owe(
    scope: TenantContext,
    orderId: string,
    at: Date,
    { tx }: TransactionScope,
  ): Promise<void> {
    const tenantId = requireTenantId(scope);
    await withSystemScopeIn(tx, 'digital refund: the order is owed its money', async () => {
      // An untouched hand-made part leaves its queue with the order.
      await tx
        .update(dpManualSteps)
        .set({ state: 'REFUND_REQUESTED', updatedAt: at })
        .where(
          and(
            eq(dpManualSteps.tenantId, tenantId),
            eq(dpManualSteps.orderId, orderId),
            eq(dpManualSteps.state, 'QUEUED'),
          ),
        );
      const { rowCount } = await tx
        .update(dpOrderFulfillments)
        .set({ state: 'REFUND_REQUESTED' })
        .where(
          and(eq(dpOrderFulfillments.tenantId, tenantId), eq(dpOrderFulfillments.orderId, orderId)),
        );
      if (rowCount !== 1) throw new Error('A paid digital order has no fulfillment record.');
    });
  }
}
