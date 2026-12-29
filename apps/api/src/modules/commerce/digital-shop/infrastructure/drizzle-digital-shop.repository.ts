import { and, asc, desc, eq, exists, gt, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import {
  orderStateSchema,
  type DigitalShopCatalog,
  type DigitalShopQuery,
  type SalesChannel,
  type TenantContext,
} from '@nexa/contracts';
import type { Database } from '../../../../infrastructure/persistence/database.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';
import { escapeLike } from '../../../../infrastructure/persistence/list-search.js';
import {
  dpActivationRecords,
  dpAllocations,
  dpCategories,
  dpInputSchemas,
  dpInventoryDeliveries,
  dpInventoryItems,
  dpManualDeliveries,
  dpManualSteps,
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
import type {
  DigitalShopRepository,
  ShopOrderRow,
  ShopProductRow,
  ShopVariantRow,
} from '../application/digital-shop.service.js';

@ScopeBound()
export class DrizzleDigitalShopRepository implements DigitalShopRepository {
  constructor(private readonly db: Database) {}

  /** Published, complete, and activated at exactly this revision: what a checkout accepts. */
  private onSale(tenantId: string) {
    return and(
      eq(dpVariants.tenantId, tenantId),
      eq(dpVariants.status, 'PUBLISHED'),
      eq(dpVariants.publishable, true),
      exists(
        this.db
          .select({ one: sql`1` })
          .from(dpActivationRecords)
          .where(
            and(
              eq(dpActivationRecords.tenantId, dpVariants.tenantId),
              eq(dpActivationRecords.variantId, dpVariants.id),
              eq(dpActivationRecords.revision, dpVariants.revision),
            ),
          ),
      ),
    );
  }

  async categories(scope: TenantContext): Promise<DigitalShopCatalog['categories']> {
    return this.db
      .select({
        id: dpCategories.id,
        parentId: dpCategories.parentId,
        title: dpCategories.titleFa,
      })
      .from(dpCategories)
      .where(eq(dpCategories.tenantId, requireTenantId(scope)))
      .orderBy(asc(dpCategories.depth), asc(dpCategories.sortOrder), asc(dpCategories.id))
      .limit(500);
  }

  async products(
    scope: TenantContext,
    query: DigitalShopQuery & {
      readonly channel: SalesChannel;
      readonly limit: number;
      readonly resellerTierId: string | null;
    },
    now: Date,
  ): Promise<readonly ShopProductRow[]> {
    const tenantId = requireTenantId(scope);
    const [order, id] = query.cursor?.split('|') ?? [];
    const at = now.toISOString();
    const retailPrice =
      query.channel === 'EXTERNAL_WEB' ? sql`true` : sql`${dpVariants.fixedStars} IS NOT NULL`;
    const offers = sql`${dpVariants.policy}->'resellerOffers'`;
    const priceAvailable =
      query.resellerTierId === null
        ? sql`COALESCE(${dpVariants.policy}->>'resellerOnly','false') <> 'true' AND ${retailPrice}`
        : sql`CASE WHEN jsonb_typeof(${offers}) = 'array' THEN EXISTS (
           SELECT 1 FROM jsonb_array_elements(${offers}) AS offer
           WHERE offer->>'tierId' = ${query.resellerTierId}
             AND (${query.channel === 'EXTERNAL_WEB'} OR offer->>'fixedStars' IS NOT NULL)
         ) ELSE ${retailPrice} END`;
    const rows = await this.db
      .select({
        id: dpProducts.id,
        title: dpProducts.titleFa,
        categoryId: dpProducts.categoryId,
        sortOrder: dpProducts.sortOrder,
      })
      .from(dpProducts)
      .where(
        and(
          eq(dpProducts.tenantId, tenantId),
          exists(
            this.db
              .select({ one: sql`1` })
              .from(dpVariants)
              .where(
                and(
                  this.onSale(tenantId),
                  eq(dpVariants.productId, dpProducts.id),
                  priceAvailable,
                  sql`coalesce((${dpVariants.availability}->>'startsAt')::timestamptz <= ${at}::timestamptz, true)`,
                  sql`coalesce((${dpVariants.availability}->>'endsAt')::timestamptz > ${at}::timestamptz, true)`,
                ),
              ),
          ),
          query.q === undefined
            ? undefined
            : sql`(${dpProducts.titleFa} ILIKE ${`%${escapeLike(query.q)}%`} OR ${dpProducts.titleEn} ILIKE ${`%${escapeLike(query.q)}%`})`,
          // A category holds the products of the ones under it.
          query.categoryId === undefined
            ? undefined
            : sql`${dpProducts.categoryId} IN (
                WITH RECURSIVE tree AS (
                  SELECT id FROM dp_categories WHERE tenant_id = ${tenantId} AND id = ${query.categoryId}
                  UNION ALL
                  SELECT c.id FROM dp_categories c JOIN tree ON c.parent_id = tree.id
                   WHERE c.tenant_id = ${tenantId}
                ) SELECT id FROM tree)`,
          order === undefined || id === undefined
            ? undefined
            : sql`(${dpProducts.sortOrder}, ${dpProducts.id}) > (${Number(order)}::int, ${id}::uuid)`,
        ),
      )
      .orderBy(asc(dpProducts.sortOrder), asc(dpProducts.id))
      .limit(query.limit);
    return rows.map(({ sortOrder, ...row }) => ({
      ...row,
      cursor: `${String(sortOrder)}|${row.id}`,
    }));
  }

  async product(scope: TenantContext, id: string) {
    const [row] = await this.db
      .select({
        id: dpProducts.id,
        title: dpProducts.titleFa,
        description: dpProducts.descriptionFa,
      })
      .from(dpProducts)
      .where(and(eq(dpProducts.tenantId, requireTenantId(scope)), eq(dpProducts.id, id)));
    return row ?? null;
  }

  async productOf(scope: TenantContext, variantId: string): Promise<string | null> {
    const [row] = await this.db
      .select({ productId: dpVariants.productId })
      .from(dpVariants)
      .where(and(eq(dpVariants.tenantId, requireTenantId(scope)), eq(dpVariants.id, variantId)));
    return row?.productId ?? null;
  }

  async variants(
    scope: TenantContext,
    productIds: readonly string[],
    now: Date,
  ): Promise<readonly ShopVariantRow[]> {
    if (productIds.length === 0) return [];
    const tenantId = requireTenantId(scope);
    const free = this.db
      .select({ n: sql<number>`count(*)::int` })
      .from(dpInventoryItems)
      .where(
        and(
          eq(dpInventoryItems.tenantId, dpVariants.tenantId),
          eq(dpInventoryItems.variantId, dpVariants.id),
          or(isNull(dpInventoryItems.expiresAt), gt(dpInventoryItems.expiresAt, now)),
          or(
            eq(dpInventoryItems.state, 'AVAILABLE'),
            and(eq(dpInventoryItems.state, 'RESERVED'), lte(dpInventoryItems.reservedUntil, now)),
          ),
        ),
      );
    const rows = await this.db
      .select({
        variant: dpVariants,
        fields: dpInputSchemas.fields,
        stock: sql<number>`(${free})`,
      })
      .from(dpVariants)
      .leftJoin(
        dpInputSchemas,
        and(
          eq(dpInputSchemas.tenantId, dpVariants.tenantId),
          eq(dpInputSchemas.id, dpVariants.formId),
          eq(dpInputSchemas.version, dpVariants.formVersion),
        ),
      )
      .where(and(this.onSale(tenantId), inArray(dpVariants.productId, [...productIds])))
      .orderBy(asc(dpVariants.priceAmount), asc(dpVariants.id));
    return rows.map(({ variant: data, fields, stock }) => {
      const form =
        data.formId === null || data.formVersion === null
          ? null
          : { id: data.formId, version: data.formVersion };
      return {
        productId: data.productId,
        stock,
        form: form === null ? null : { ...form, fields },
        variant: {
          id: data.id,
          productId: data.productId,
          titleFa: data.titleFa,
          titleEn: data.titleEn,
          durationDays: data.durationDays,
          periodStart: data.periodStart,
          reminderDays: data.reminderDays,
          denomination: data.denomination,
          region: data.region,
          minQuantity: data.minQuantity,
          maxQuantity: data.maxQuantity,
          status: data.status,
          publishable: data.publishable,
          revision: data.revision,
          price: { amountMinor: data.priceAmount.toString(), currency: data.currency },
          fixedStars: data.fixedStars?.toString() ?? null,
          // What it costs the shop is not the customer's to know, here or in an error.
          cost:
            data.costAmount === null
              ? null
              : { amountMinor: data.costAmount.toString(), currency: data.costCurrency },
          form,
          availability: data.availability,
          purchaseLimits: data.purchaseLimits,
          policy: data.policy,
          fulfillmentPlan: data.fulfillmentPlan,
          createdAt: data.createdAt.toISOString(),
        },
      };
    });
  }

  async orders(
    scope: TenantContext,
    customerId: string,
    query: { readonly cursor?: string | undefined; readonly limit: number; readonly id?: string },
  ): Promise<readonly ShopOrderRow[]> {
    const tenantId = requireTenantId(scope);
    const [at, id] = query.cursor?.split('|') ?? [];
    const rows = await this.db
      .select({
        id: orders.id,
        code: orders.code,
        state: orders.state,
        fulfillment: dpOrderFulfillments.state,
        refunded: sql<boolean>`EXISTS (SELECT 1 FROM refunds r WHERE r.tenant_id = ${orders.tenantId}
          AND r.order_id = ${orders.id} AND r.state = 'COMPLETED')`,
        productTitle: dpOrderLines.productTitle,
        variantTitle: dpOrderLines.variantTitle,
        quantity: dpOrderLines.quantity,
        channel: dpOrderLines.salesChannel,
        starsAmount: dpOrderLines.starsAmount,
        totalMinor: orders.totalAmount,
        currency: orders.currency,
        createdAt: sql<string>`to_char(${orders.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
        expiresAt: orders.expiresAt,
        lineId: dpOrderLines.id,
        policy: dpOrderLines.policy,
        latestPaymentId: sql<string | null>`(SELECT p.id FROM payments p
          WHERE p.tenant_id = ${orders.tenantId} AND p.order_id = ${orders.id}
          ORDER BY (p.state = 'CONFIRMED') DESC, p.created_at DESC, p.id DESC LIMIT 1)`,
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
        ),
      )
      .where(
        and(
          eq(orders.tenantId, tenantId),
          eq(orders.customerId, customerId),
          eq(orders.businessDomain, 'DIGITAL'),
          query.id === undefined ? undefined : eq(orders.id, query.id),
          at === undefined || id === undefined
            ? undefined
            : sql`(${orders.createdAt}, ${orders.id}) < (${at}::timestamptz, ${id}::uuid)`,
        ),
      )
      .orderBy(desc(orders.createdAt), desc(orders.id))
      .limit(query.limit);
    return rows.map((row) => ({ ...row, state: orderStateSchema.parse(row.state) }));
  }

  async codes(scope: TenantContext, lineId: string, now: Date): Promise<readonly string[]> {
    const rows = await this.db
      .select({ id: dpAllocations.id })
      .from(dpAllocations)
      .innerJoin(
        dpInventoryDeliveries,
        and(
          eq(dpInventoryDeliveries.tenantId, dpAllocations.tenantId),
          eq(dpInventoryDeliveries.allocationId, dpAllocations.id),
          lte(dpInventoryDeliveries.deliveredAt, now),
        ),
      )
      .where(
        and(
          eq(dpAllocations.tenantId, requireTenantId(scope)),
          eq(dpAllocations.orderLineId, lineId),
        ),
      )
      .orderBy(asc(dpAllocations.seq))
      .limit(1_000);
    return rows.map(({ id }) => id);
  }

  async handDelivery(scope: TenantContext, orderId: string, tx?: TransactionScope) {
    const [row] = await (tx?.tx ?? this.db)
      .select({
        stepId: dpManualDeliveries.stepId,
        ciphertext: dpManualDeliveries.bodyCiphertext,
        keyId: dpManualDeliveries.bodyKeyId,
      })
      .from(dpManualDeliveries)
      .innerJoin(
        dpManualSteps,
        and(
          eq(dpManualSteps.tenantId, dpManualDeliveries.tenantId),
          eq(dpManualSteps.id, dpManualDeliveries.stepId),
          eq(dpManualSteps.state, 'DELIVERED'),
        ),
      )
      .where(
        and(
          eq(dpManualDeliveries.tenantId, requireTenantId(scope)),
          eq(dpManualSteps.orderId, orderId),
        ),
      );
    return row ?? null;
  }
}
