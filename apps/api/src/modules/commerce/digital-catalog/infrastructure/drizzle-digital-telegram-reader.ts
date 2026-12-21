import { currencyCodeSchema, money, orderStateSchema, type TenantContext } from '@nexa/contracts';
import { and, asc, desc, eq, exists, gt, isNull, lt, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Database } from '../../../../infrastructure/persistence/database.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';
import {
  dpActivationRecords,
  dpCategories,
  dpOrderFulfillments,
  dpOrderLines,
  dpProducts,
  dpVariants,
  orders,
} from '../../../../infrastructure/persistence/schema.js';
import { requireTenantId } from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  DIGITAL_TELEGRAM_PAGE_SIZE,
  type DigitalTelegramReader,
} from '../application/digital-telegram-reader.js';

const limit = DIGITAL_TELEGRAM_PAGE_SIZE;
const categoryCursor = alias(dpCategories, 'category_cursor');
const productCursor = alias(dpProducts, 'product_cursor');

function page<T extends { id: string }>(rows: readonly T[]) {
  const items = rows.slice(0, limit);
  return { items, next: rows.length > limit ? (items.at(-1)?.id ?? null) : null };
}

@ScopeBound()
export class DrizzleDigitalTelegramReader implements DigitalTelegramReader {
  constructor(
    private readonly db: Database,
    private readonly checkoutEnabled: (scope: TenantContext) => Promise<boolean>,
  ) {}

  enabled(scope: TenantContext) {
    return this.checkoutEnabled(scope);
  }

  categories(scope: TenantContext, parent: string | null, after: string | null) {
    const tenantId = requireTenantId(scope);
    const cursor =
      after === null
        ? undefined
        : this.db
            .select({ sortOrder: categoryCursor.sortOrder, id: categoryCursor.id })
            .from(categoryCursor)
            .where(
              and(
                eq(categoryCursor.tenantId, tenantId),
                parent === null
                  ? isNull(categoryCursor.parentId)
                  : eq(categoryCursor.parentId, parent),
                eq(categoryCursor.id, after),
              ),
            );
    return this.db
      .select({ id: dpCategories.id, title: dpCategories.titleFa })
      .from(dpCategories)
      .where(
        and(
          eq(dpCategories.tenantId, tenantId),
          parent === null ? isNull(dpCategories.parentId) : eq(dpCategories.parentId, parent),
          cursor === undefined
            ? undefined
            : sql`(${dpCategories.sortOrder}, ${dpCategories.id}) > (${cursor})`,
        ),
      )
      .orderBy(asc(dpCategories.sortOrder), asc(dpCategories.id))
      .limit(limit + 1)
      .then(page);
  }

  products(scope: TenantContext, category: string, after: string | null) {
    const tenantId = requireTenantId(scope);
    const cursor =
      after === null
        ? undefined
        : this.db
            .select({ sortOrder: productCursor.sortOrder, id: productCursor.id })
            .from(productCursor)
            .where(
              and(
                eq(productCursor.tenantId, tenantId),
                eq(productCursor.categoryId, category),
                eq(productCursor.id, after),
              ),
            );
    return this.db
      .select({ id: dpProducts.id, title: dpProducts.titleFa })
      .from(dpProducts)
      .where(
        and(
          eq(dpProducts.tenantId, tenantId),
          eq(dpProducts.categoryId, category),
          cursor === undefined
            ? undefined
            : sql`(${dpProducts.sortOrder}, ${dpProducts.id}) > (${cursor})`,
          exists(
            this.db
              .select({ id: dpVariants.id })
              .from(dpVariants)
              .where(and(this.sellable(tenantId), eq(dpVariants.productId, dpProducts.id))),
          ),
        ),
      )
      .orderBy(asc(dpProducts.sortOrder), asc(dpProducts.id))
      .limit(limit + 1)
      .then(page);
  }

  async variants(scope: TenantContext, product: string, after: string | null) {
    const rows = await this.variantRows(scope, product, null, after, limit + 1);
    return page(rows);
  }

  async variant(scope: TenantContext, id: string) {
    return (await this.variantRows(scope, null, id, null, 1))[0] ?? null;
  }

  private sellable(tenantId: string) {
    return and(
      eq(dpVariants.tenantId, tenantId),
      eq(dpVariants.status, 'PUBLISHED'),
      eq(dpVariants.publishable, true),
      sql`coalesce((${dpVariants.availability}->>'startsAt')::timestamptz, '-infinity') <= now()`,
      sql`coalesce((${dpVariants.availability}->>'endsAt')::timestamptz, 'infinity') > now()`,
      exists(
        this.db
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
  }

  private async variantRows(
    scope: TenantContext,
    product: string | null,
    id: string | null,
    after: string | null,
    rowLimit: number,
  ) {
    const tenantId = requireTenantId(scope);
    const rows = await this.db
      .select({
        id: dpVariants.id,
        title: dpVariants.titleFa,
        revision: dpVariants.revision,
        amount: dpVariants.priceAmount,
        currency: dpVariants.currency,
      })
      .from(dpVariants)
      .where(
        and(
          this.sellable(tenantId),
          product === null ? undefined : eq(dpVariants.productId, product),
          id === null ? undefined : eq(dpVariants.id, id),
          after === null ? undefined : gt(dpVariants.id, after),
        ),
      )
      .orderBy(asc(dpVariants.id))
      .limit(rowLimit);
    return rows.map(({ amount: raw, currency, ...row }) => ({
      ...row,
      price: money(raw, currencyCodeSchema.parse(currency)),
    }));
  }

  async orders(scope: TenantContext, customerId: string, after: string | null) {
    const rows = await this.orderRows(scope, customerId, null, after, limit + 1);
    return page(rows);
  }

  async order(scope: TenantContext, customerId: string, id: string) {
    return (await this.orderRows(scope, customerId, id, null, 1))[0] ?? null;
  }

  private async orderRows(
    scope: TenantContext,
    customerId: string,
    id: string | null,
    after: string | null,
    rowLimit: number,
  ) {
    const tenantId = requireTenantId(scope);
    if (scope.botInstanceId === null) return [];
    const rows = await this.db
      .select({
        id: orders.id,
        title: dpOrderLines.variantTitle,
        updatedAt: orders.updatedAt,
        quantity: dpOrderLines.quantity,
        state: orders.state,
        fulfillment: dpOrderFulfillments.state,
        amount: orders.totalAmount,
        currency: orders.currency,
      })
      .from(orders)
      .innerJoin(
        dpOrderLines,
        and(eq(dpOrderLines.tenantId, orders.tenantId), eq(dpOrderLines.orderId, orders.id)),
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
          eq(dpOrderLines.botInstanceId, scope.botInstanceId),
          id === null ? undefined : eq(orders.id, id),
          after === null ? undefined : lt(orders.id, after),
        ),
      )
      .orderBy(desc(orders.id))
      .limit(rowLimit);
    return rows.map(({ amount: raw, currency, updatedAt, state, ...row }) => ({
      ...row,
      revision: updatedAt.getTime(),
      total: money(raw, currencyCodeSchema.parse(currency)),
      state: orderStateSchema.parse(state),
    }));
  }
}
