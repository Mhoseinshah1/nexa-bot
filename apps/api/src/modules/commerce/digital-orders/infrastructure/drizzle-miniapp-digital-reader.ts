import {
  currencyCodeSchema,
  money,
  orderStateSchema,
  toWire,
  type Clock,
  type MiniAppDigitalCatalog,
  type MiniAppDigitalCatalogQuery,
  type MiniAppDigitalOrder,
  type MiniAppDigitalOrders,
  type TenantContext,
  type UnitOfWork,
} from '@nexa/contracts';
import { and, asc, desc, eq, exists, gt, isNull, lt, lte, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import {
  dpActivationRecords,
  dpAllocations,
  dpCategories,
  dpInventoryDeliveries,
  dpInventoryItems,
  dpOrderFulfillments,
  dpOrderLines,
  dpProducts,
  dpVariants,
  orders,
} from '../../../../infrastructure/persistence/schema.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';

const pageSize = 12;
const childCategory = alias(dpCategories, 'catalog_child_category');
const leafCategory = alias(dpCategories, 'catalog_leaf_category');

function page<T extends { id: string }>(rows: readonly T[]) {
  const items = rows.slice(0, pageSize);
  return { items, next: rows.length > pageSize ? (items.at(-1)?.id ?? null) : null };
}

export class DrizzleMiniAppDigitalReader {
  constructor(
    private readonly uow: Pick<UnitOfWork<TransactionScope>, 'runSnapshot'>,
    private readonly clock: Clock,
    private readonly salesEnabled: (scope: TenantContext, tx: TransactionScope) => Promise<boolean>,
  ) {}

  catalog(scope: TenantContext, query: MiniAppDigitalCatalogQuery): Promise<MiniAppDigitalCatalog> {
    return this.uow.runSnapshot(scope, async (context) => {
      if (!(await this.salesEnabled(scope, context))) {
        return { enabled: false, items: [], next: null };
      }
      const tenantId = requireTenantId(scope);
      const { tx } = context;
      const { kind, parentId, after } = query;
      const now = this.clock.now();
      const published = and(
        eq(dpVariants.tenantId, tenantId),
        eq(dpVariants.status, 'PUBLISHED'),
        eq(dpVariants.publishable, true),
        sql`coalesce((${dpVariants.availability}->>'startsAt')::timestamptz, '-infinity') <= ${now.toISOString()}::timestamptz`,
        sql`coalesce((${dpVariants.availability}->>'endsAt')::timestamptz, 'infinity') > ${now.toISOString()}::timestamptz`,
        exists(
          tx
            .select({ id: dpActivationRecords.variantId })
            .from(dpActivationRecords)
            .where(
              and(
                eq(dpActivationRecords.tenantId, tenantId),
                eq(dpActivationRecords.variantId, dpVariants.id),
                eq(dpActivationRecords.revision, dpVariants.revision),
              ),
            ),
        ),
      );
      const sellableProduct = exists(
        tx
          .select({ id: dpVariants.id })
          .from(dpVariants)
          .where(and(published, eq(dpVariants.productId, dpProducts.id))),
      );
      if (kind === 'category') {
        const rows = await tx
          .select({ id: dpCategories.id, title: dpCategories.titleFa })
          .from(dpCategories)
          .where(
            and(
              eq(dpCategories.tenantId, tenantId),
              parentId === undefined
                ? isNull(dpCategories.parentId)
                : eq(dpCategories.parentId, parentId),
              after === undefined ? undefined : gt(dpCategories.id, after),
              exists(
                tx
                  .select({ id: dpProducts.id })
                  .from(dpProducts)
                  .where(
                    and(
                      eq(dpProducts.tenantId, tenantId),
                      or(
                        eq(dpProducts.categoryId, dpCategories.id),
                        exists(
                          tx
                            .select({ id: childCategory.id })
                            .from(childCategory)
                            .where(
                              and(
                                eq(childCategory.tenantId, tenantId),
                                eq(childCategory.parentId, dpCategories.id),
                                or(
                                  eq(childCategory.id, dpProducts.categoryId),
                                  exists(
                                    tx
                                      .select({ id: leafCategory.id })
                                      .from(leafCategory)
                                      .where(
                                        and(
                                          eq(leafCategory.tenantId, tenantId),
                                          eq(leafCategory.parentId, childCategory.id),
                                          eq(leafCategory.id, dpProducts.categoryId),
                                        ),
                                      ),
                                  ),
                                ),
                              ),
                            ),
                        ),
                      ),
                      sellableProduct,
                    ),
                  ),
              ),
            ),
          )
          .orderBy(asc(dpCategories.id))
          .limit(pageSize + 1);
        return { enabled: true, ...page(rows.map((row) => ({ ...row, price: null }))) };
      }
      if (parentId === undefined) return { enabled: true, items: [], next: null };
      if (kind === 'product') {
        const rows = await tx
          .select({ id: dpProducts.id, title: dpProducts.titleFa })
          .from(dpProducts)
          .where(
            and(
              eq(dpProducts.tenantId, tenantId),
              eq(dpProducts.categoryId, parentId),
              after === undefined ? undefined : gt(dpProducts.id, after),
              sellableProduct,
            ),
          )
          .orderBy(asc(dpProducts.id))
          .limit(pageSize + 1);
        return { enabled: true, ...page(rows.map((row) => ({ ...row, price: null }))) };
      }
      const rows = await tx
        .select({
          id: dpVariants.id,
          title: dpVariants.titleFa,
          amount: dpVariants.priceAmount,
          currency: dpVariants.currency,
        })
        .from(dpVariants)
        .where(
          and(
            published,
            eq(dpVariants.productId, parentId),
            after === undefined ? undefined : gt(dpVariants.id, after),
          ),
        )
        .orderBy(asc(dpVariants.id))
        .limit(pageSize + 1);
      return {
        enabled: true,
        ...page(
          rows.map(({ amount, currency, ...row }) => ({
            ...row,
            price: toWire(money(amount, currencyCodeSchema.parse(currency))),
          })),
        ),
      };
    });
  }

  orders(scope: TenantContext, customerId: string, after?: string): Promise<MiniAppDigitalOrders> {
    return this.uow.runSnapshot(scope, async (tx) =>
      page(
        (await this.orderRows(scope, customerId, tx, { after }, pageSize + 1)).map(
          ({ lineId: _lineId, variantId: _variantId, ...row }) => row,
        ),
      ),
    );
  }

  order(
    scope: TenantContext,
    customerId: string,
    orderId: string,
    after?: string,
  ): Promise<MiniAppDigitalOrder | null> {
    return this.uow.runSnapshot(scope, async (context) => {
      const [row] = await this.orderRows(scope, customerId, context, { orderId }, 1);
      if (row === undefined) return null;
      const { lineId, variantId, ...summary } = row;
      if (summary.state !== 'PAID') return { ...summary, allocations: [], nextAllocation: null };
      const tenantId = requireTenantId(scope);
      const delivered = await context.tx
        .select({ id: dpAllocations.id })
        .from(dpAllocations)
        .innerJoin(
          dpInventoryDeliveries,
          and(
            eq(dpInventoryDeliveries.tenantId, dpAllocations.tenantId),
            eq(dpInventoryDeliveries.allocationId, dpAllocations.id),
            lte(dpInventoryDeliveries.deliveredAt, this.clock.now()),
          ),
        )
        .innerJoin(
          dpInventoryItems,
          and(
            eq(dpInventoryItems.tenantId, dpAllocations.tenantId),
            eq(dpInventoryItems.id, dpAllocations.itemId),
            eq(dpInventoryItems.variantId, dpAllocations.variantId),
            eq(dpInventoryItems.state, 'ALLOCATED'),
          ),
        )
        .where(
          and(
            eq(dpAllocations.tenantId, tenantId),
            eq(dpAllocations.orderLineId, lineId),
            eq(dpAllocations.variantId, variantId),
            after === undefined ? undefined : gt(dpAllocations.id, after),
          ),
        )
        .orderBy(asc(dpAllocations.id))
        .limit(pageSize + 1);
      const { items, next } = page(delivered);
      return { ...summary, allocations: items.map(({ id }) => id), nextAllocation: next };
    });
  }

  private async orderRows(
    scope: TenantContext,
    customerId: string,
    { tx }: TransactionScope,
    filter: { orderId?: string; after?: string | undefined },
    limit: number,
  ) {
    if (scope.botInstanceId === null) return [];
    const tenantId = requireTenantId(scope);
    const rows = await tx
      .select({
        id: orders.id,
        orderCode: orders.code,
        product: dpOrderLines.productTitle,
        variant: dpOrderLines.variantTitle,
        quantity: dpOrderLines.quantity,
        state: orders.state,
        amount: orders.totalAmount,
        currency: orders.currency,
        createdAt: orders.createdAt,
        fulfillment: dpOrderFulfillments.state,
        lineId: dpOrderLines.id,
        variantId: dpOrderLines.variantId,
      })
      .from(orders)
      .innerJoin(
        dpOrderLines,
        and(
          eq(dpOrderLines.tenantId, orders.tenantId),
          eq(dpOrderLines.orderId, orders.id),
          eq(dpOrderLines.botInstanceId, scope.botInstanceId),
        ),
      )
      .leftJoin(
        dpOrderFulfillments,
        and(
          eq(dpOrderFulfillments.tenantId, orders.tenantId),
          eq(dpOrderFulfillments.orderId, orders.id),
          eq(dpOrderFulfillments.customerId, orders.customerId),
          eq(dpOrderFulfillments.orderLineId, dpOrderLines.id),
        ),
      )
      .where(
        and(
          eq(orders.tenantId, tenantId),
          eq(orders.customerId, customerId),
          eq(orders.businessDomain, 'DIGITAL'),
          eq(orders.purpose, 'DIGITAL_PRODUCT'),
          filter.orderId === undefined ? undefined : eq(orders.id, filter.orderId),
          filter.after === undefined ? undefined : lt(orders.id, filter.after),
        ),
      )
      .orderBy(desc(orders.id))
      .limit(limit);
    return rows.map(({ amount, currency, createdAt, state, ...row }) => ({
      ...row,
      state: orderStateSchema.parse(state),
      total: toWire(money(amount, currencyCodeSchema.parse(currency))),
      createdAt: createdAt.toISOString(),
    }));
  }
}
