import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { orderStateSchema, type DigitalAdminOrderRow, type TenantContext } from '@nexa/contracts';
import { dpOrderFulfillments as fulfillment } from '../../../../infrastructure/persistence/schema/digital-fulfillment.js';
import { dpOrderLines as lines } from '../../../../infrastructure/persistence/schema/digital-products.js';
import { orders } from '../../../../infrastructure/persistence/schema/orders.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import type {
  DigitalAdminOrdersRepository,
  DigitalOrderPosition,
} from '../application/digital-admin-orders.service.js';

const projection = {
  id: orders.id,
  code: orders.code,
  state: orders.state,
  fulfillment: fulfillment.state,
  createdAt: sql<string>`to_char(${orders.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
  settledAt: orders.settledAt,
};

function digitalRows(tx: TransactionScope) {
  return tx.tx
    .select(projection)
    .from(orders)
    .leftJoin(
      fulfillment,
      and(
        eq(fulfillment.tenantId, orders.tenantId),
        eq(fulfillment.orderId, orders.id),
        eq(fulfillment.customerId, orders.customerId),
      ),
    );
}

function digitalScope(scope: TenantContext) {
  return and(eq(orders.tenantId, requireTenantId(scope)), eq(orders.businessDomain, 'DIGITAL'));
}

function wireRow(
  row: Omit<DigitalAdminOrderRow, 'settledAt' | 'state'> & {
    settledAt: Date | null;
    state: string;
  },
) {
  return {
    ...row,
    state: orderStateSchema.parse(row.state),
    settledAt: row.settledAt?.toISOString() ?? null,
  };
}

export class DrizzleDigitalAdminOrdersRepository implements DigitalAdminOrdersRepository {
  async list(
    scope: TenantContext,
    limit: number,
    cursor: DigitalOrderPosition | null,
    tx: TransactionScope,
  ) {
    const rows = await digitalRows(tx)
      .where(
        and(
          digitalScope(scope),
          cursor === null
            ? undefined
            : sql`(${orders.createdAt}, ${orders.id}) < (${cursor.createdAt}::timestamptz, ${cursor.id}::uuid)`,
        ),
      )
      .orderBy(desc(orders.createdAt), desc(orders.id))
      .limit(limit);
    return rows.map(wireRow);
  }

  async detail(scope: TenantContext, id: string, tx: TransactionScope) {
    const [order] = await digitalRows(tx).where(and(digitalScope(scope), eq(orders.id, id)));
    if (order === undefined) return null;
    const orderLines = await tx.tx
      .select({
        productTitle: lines.productTitle,
        variantTitle: lines.variantTitle,
        quantity: lines.quantity,
        channel: lines.salesChannel,
      })
      .from(lines)
      .where(and(eq(lines.tenantId, requireTenantId(scope)), eq(lines.orderId, order.id)))
      .orderBy(asc(lines.id));
    return { businessDomain: 'DIGITAL' as const, order: wireRow(order), lines: orderLines };
  }
}
