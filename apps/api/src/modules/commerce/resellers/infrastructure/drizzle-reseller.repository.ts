import { and, asc, desc, eq, ilike, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import { RESELLER_GRANT_DIMENSION, money, type ResellerKind } from '@nexa/contracts';
import type {
  Calendar,
  CurrencyCode,
  Money,
  OrderPurpose,
  ResellerEntitlementDimension,
  OrderState,
  ProductStatus,
  ResellerGrantKind,
  ResellerOverrideMode,
  ResellerPriceLayer,
  ResellerPricingMode,
  RecordSource,
  ResellerStatus,
  TenantContext,
} from '@nexa/contracts';
import type { Database, Executor } from '../../../../infrastructure/persistence/database.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  customers,
  orderResellerTerms,
  orders,
  productCategories,
  products,
  resellerAddonPrices,
  serviceAddons,
  resellerEntitlementOverrides,
  resellerGrantOverrides,
  resellerMinimumNotices,
  resellerTierGrants,
  resellerTierProductPrices,
  resellerTiers,
  resellers,
  tenants,
} from '../../../../infrastructure/persistence/schema.js';
import { archivedClause } from '../../catalog/infrastructure/drizzle-product.repository.js';
import type {
  AddonPriceEdit,
  AddonPriceScope,
  OrderResellerTermsRecord,
  ResellerCursor,
  ResellerListing,
  ResellerMinimumNoticeWrite,
  ResellerOverrideRecord,
  ResellerPurchaseRecord,
  ResellerRecord,
  ResellerRepository,
  ResellerTierGrantRecord,
  ResellerTierListing,
  ResellerTierPriceCursor,
  ResellerTierPriceTableRow,
  ResellerTierProductPriceRecord,
  ResellerTierRecord,
  ResellerWrite,
  TierWrite,
} from '../application/ports.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';

/** The stored form of "every subject of this kind". */
const EVERY_SUBJECT = '*';

function exec(db: Database, tx?: unknown): Executor {
  return (tx as TransactionScope | undefined)?.tx ?? db;
}

/** A unique violation, from PostgreSQL through drizzle, with or without a wrapping cause. */
function isUniqueViolation(error: unknown): boolean {
  const code = (e: unknown): unknown =>
    typeof e === 'object' && e !== null ? (e as { code?: unknown }).code : undefined;
  const cause =
    typeof error === 'object' && error !== null ? (error as { cause?: unknown }).cause : undefined;
  return code(error) === '23505' || code(cause) === '23505';
}

function toTier(row: typeof resellerTiers.$inferSelect): ResellerTierRecord {
  return {
    id: row.id,
    name: row.name,
    pricingMode: row.pricingMode as ResellerPricingMode,
    discountPercentage: row.discountPercentage,
    creditLimit: money(row.creditLimitAmount, row.creditLimitCurrency as CurrencyCode),
    monthlyMinimum: minimumOf(row.monthlyMinimumAmount, row.monthlyMinimumCurrency),
    progressionRank: row.progressionRank,
    unpricedListFallback: row.unpricedListFallback,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** A nullable minimum pair (a CHECK keeps both halves or neither). */
function minimumOf(amount: bigint | null, currency: string | null): Money | null {
  return amount === null || currency === null ? null : money(amount, currency as CurrencyCode);
}

function toReseller(row: typeof resellers.$inferSelect): ResellerRecord {
  return {
    id: row.id,
    customerId: row.customerId,
    source: row.source as RecordSource,
    tierId: row.tierId,
    status: row.status as ResellerStatus,
    pricingMode: row.pricingMode as ResellerOverrideMode,
    discountPercentage: row.discountPercentage,
    creditLimit:
      row.creditLimitAmount === null || row.creditLimitCurrency === null
        ? null
        : money(row.creditLimitAmount, row.creditLimitCurrency as CurrencyCode),
    monthlyMinimum: minimumOf(row.monthlyMinimumAmount, row.monthlyMinimumCurrency),
    expiresAt: row.expiresAt,
    expirySuspendedAt: row.expirySuspendedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toGrant(row: { kind: string; subject: string }): ResellerTierGrantRecord {
  return {
    kind: row.kind as ResellerGrantKind,
    subject: row.subject === EVERY_SUBJECT ? null : row.subject,
  };
}

function displayName(row: {
  firstName: string | null;
  lastName: string | null;
  username: string | null;
}): string | null {
  const name = [row.firstName, row.lastName].filter((p) => p !== null && p !== '').join(' ');
  if (name !== '') return name;
  return row.username !== null && row.username !== '' ? row.username : null;
}

/** The reseller's request for a bot of their own was approved and that bot exists. */
export function resellerOwnsBot(tenantId: SQL, customerId: SQL): SQL {
  return sql`EXISTS (SELECT 1 FROM reseller_bot_requests own_bot
    JOIN hosted_bots h ON h.tenant_id = own_bot.tenant_id
      AND h.hosted_tenant_id = own_bot.hosted_tenant_id AND h.deleted_at IS NULL
    WHERE own_bot.tenant_id = ${tenantId} AND own_bot.customer_id = ${customerId})`;
}

/** Tiers, grants, resellers and purchase terms, in PostgreSQL. Every query carries the tenant. */
@ScopeBound()
export class DrizzleResellerRepository implements ResellerRepository {
  constructor(private readonly db: Database) {}

  async addonListPrices(
    scope: TenantContext,
    addonIds: readonly string[],
    tx: unknown,
  ): Promise<ReadonlyMap<string, Money>> {
    const tenantId = requireTenantId(scope);
    const table = serviceAddons;
    const query = exec(this.db, tx)
      .select({ id: table.id, amount: table.priceAmount, currency: table.priceCurrency })
      .from(table)
      .where(
        and(
          eq(table.tenantId, tenantId),
          inArray(table.id, [...addonIds]),
          eq(table.status, 'ACTIVE'),
          inArray(table.kind, ['ADD_TRAFFIC', 'ADD_TIME']),
        ),
      );
    const rows = await (tx === undefined ? query : query.for('share'));
    return new Map(
      rows.flatMap((row) =>
        row.amount === null || row.currency === null
          ? []
          : [[row.id, money(row.amount, row.currency as CurrencyCode)]],
      ),
    );
  }

  async writeAddonPrices(
    scope: TenantContext,
    subject: AddonPriceScope,
    edits: readonly AddonPriceEdit[],
    tx: unknown,
  ): Promise<void> {
    const tenantId = requireTenantId(scope);
    const table = resellerAddonPrices;
    const executor = exec(this.db, tx);
    const clears = edits.flatMap((edit) => (edit.price === null ? [edit.addonId] : []));
    if (clears.length > 0) {
      await executor
        .delete(table)
        .where(
          and(
            eq(table.tenantId, tenantId),
            subject.tierId === undefined
              ? eq(table.resellerCustomerId, subject.customerId)
              : eq(table.tierId, subject.tierId),
            inArray(table.addonId, clears),
          ),
        );
    }
    const sets = edits.flatMap((edit) =>
      edit.price === null
        ? []
        : [
            {
              tenantId,
              tierId: subject.tierId ?? null,
              resellerCustomerId: subject.customerId ?? null,
              addonId: edit.addonId,
              priceAmount: edit.price.amountMinor,
              priceCurrency: edit.price.currency,
            },
          ],
    );
    if (sets.length > 0) {
      await executor
        .insert(table)
        .values(sets)
        .onConflictDoUpdate({
          target: [table.tenantId, table.tierId, table.resellerCustomerId, table.addonId],
          set: {
            priceAmount: sql`excluded.price_amount`,
            priceCurrency: sql`excluded.price_currency`,
          },
        });
    }
  }

  async addonPricesFor(
    scope: TenantContext,
    tierId: string | null,
    customerId: string | null,
    addonIds: readonly string[],
    tx?: unknown,
  ): Promise<ReadonlyMap<string, { readonly tier?: Money; readonly individual?: Money }>> {
    const tenantId = requireTenantId(scope);
    const table = resellerAddonPrices;
    const rows = await exec(this.db, tx)
      .select()
      .from(table)
      .where(
        and(
          eq(table.tenantId, tenantId),
          inArray(table.addonId, [...addonIds]),
          or(
            tierId === null ? undefined : eq(table.tierId, tierId),
            customerId === null ? undefined : eq(table.resellerCustomerId, customerId),
          ),
        ),
      );
    const prices = new Map<string, { tier?: Money; individual?: Money }>();
    for (const row of rows) {
      const entry = prices.get(row.addonId) ?? {};
      const price = money(row.priceAmount, row.priceCurrency as CurrencyCode);
      if (row.resellerCustomerId === null) entry.tier = price;
      else entry.individual = price;
      prices.set(row.addonId, entry);
    }
    return prices;
  }

  async matchedLegacyProduct(
    scope: TenantContext,
    serviceId: string,
    customerId: string,
    storedProductId: string,
    panelId: string,
    tx?: unknown,
  ): Promise<{ readonly id: string; readonly categoryId: string } | null> {
    const tenantId = requireTenantId(scope);
    // Keep an explicit tariff match authoritative. For an unresolved, inactive shape,
    // an exact public plan on the service's panel can supply the catalogue subject
    // only when it is unique. This lookup never updates or lists the historical plan.
    const result = await exec(this.db, tx).execute<{ id: string; categoryId: string }>(sql`
      SELECT p.id, p.category_id AS "categoryId"
      FROM services s
      JOIN legacy_product_shapes shape ON shape.tenant_id = s.tenant_id AND shape.product_id = s.product_id
      JOIN products historical ON historical.tenant_id = s.tenant_id AND historical.id = s.product_id
      JOIN products p ON p.tenant_id = shape.tenant_id AND p.panel_id = s.panel_id
      JOIN product_categories category ON category.tenant_id = p.tenant_id AND category.id = p.category_id
      WHERE s.tenant_id = ${tenantId} AND s.id = ${serviceId}
        AND s.customer_id = ${customerId} AND s.product_id = ${storedProductId}
        AND s.panel_id = ${panelId} AND s.source = 'MIRZA'
        AND NOT shape.is_custom
        AND (
          (shape.resolution = 'MATCHED_PUBLIC_PRODUCT' AND p.id = shape.tariff_source_product_id)
          OR (shape.tariff_status = 'UNRESOLVED' AND historical.status = 'INACTIVE'
              AND historical.audience = 'HIDDEN' AND p.price_amount > 0 AND p.price_currency IS NOT NULL)
        )
        AND p.status = 'ACTIVE' AND p.audience = 'EVERYONE'
        AND category.status = 'ACTIVE'
        AND p.traffic_bytes = shape.traffic_bytes AND p.duration_days = shape.duration_days
      LIMIT 2
      ${tx === undefined ? sql`` : sql`FOR SHARE OF shape, historical, p, category`}
    `);
    return result.rows.length === 1 ? (result.rows[0] ?? null) : null;
  }

  // -- Tiers ------------------------------------------------------------------------

  async createTier(
    scope: TenantContext,
    input: TierWrite & { readonly id: string; readonly now: Date },
    tx: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const inserted = await exec(this.db, tx)
      .insert(resellerTiers)
      .values({
        id: input.id,
        tenantId,
        name: input.name,
        pricingMode: input.pricingMode,
        discountPercentage: input.discountPercentage,
        creditLimitAmount: input.creditLimit.amountMinor,
        creditLimitCurrency: input.creditLimit.currency,
        unpricedListFallback: input.unpricedListFallback ?? false,
        createdAt: input.now,
        updatedAt: input.now,
      })
      .onConflictDoNothing()
      .returning({ id: resellerTiers.id });
    return inserted.length === 1;
  }

  async updateTier(
    scope: TenantContext,
    id: string,
    input: TierWrite & { readonly now: Date },
    tx: unknown,
  ): Promise<ResellerTierRecord | 'NAME_TAKEN' | null> {
    const tenantId = requireTenantId(scope);
    const [clash] = await exec(this.db, tx)
      .select({ id: resellerTiers.id })
      .from(resellerTiers)
      .where(
        and(
          eq(resellerTiers.tenantId, tenantId),
          sql`lower(${resellerTiers.name}) = lower(${input.name})`,
          sql`${resellerTiers.id} <> ${id}::uuid`,
        ),
      );
    if (clash !== undefined) return 'NAME_TAKEN';
    try {
      const [row] = await exec(this.db, tx)
        .update(resellerTiers)
        .set({
          name: input.name,
          pricingMode: input.pricingMode,
          discountPercentage: input.discountPercentage,
          creditLimitAmount: input.creditLimit.amountMinor,
          creditLimitCurrency: input.creditLimit.currency,
          unpricedListFallback: input.unpricedListFallback ?? false,
          updatedAt: input.now,
        })
        .where(and(eq(resellerTiers.tenantId, tenantId), eq(resellerTiers.id, id)))
        .returning();
      return row === undefined ? null : toTier(row);
    } catch (error) {
      // A concurrent rename to the same name, committed between the check and this write.
      if (isUniqueViolation(error)) return 'NAME_TAKEN';
      throw error;
    }
  }

  async findTier(
    scope: TenantContext,
    id: string,
    tx?: unknown,
  ): Promise<ResellerTierRecord | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await exec(this.db, tx)
      .select()
      .from(resellerTiers)
      .where(and(eq(resellerTiers.tenantId, tenantId), eq(resellerTiers.id, id)));
    return row === undefined ? null : toTier(row);
  }

  async shareTier(
    scope: TenantContext,
    id: string,
    tx: unknown,
  ): Promise<ResellerTierRecord | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await exec(this.db, tx)
      .select()
      .from(resellerTiers)
      .where(and(eq(resellerTiers.tenantId, tenantId), eq(resellerTiers.id, id)))
      .for('share');
    return row === undefined ? null : toTier(row);
  }

  async lockTier(
    scope: TenantContext,
    id: string,
    tx: unknown,
  ): Promise<ResellerTierRecord | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await exec(this.db, tx)
      .select()
      .from(resellerTiers)
      .where(and(eq(resellerTiers.tenantId, tenantId), eq(resellerTiers.id, id)))
      .for('update');
    return row === undefined ? null : toTier(row);
  }

  async grantsOf(
    scope: TenantContext,
    tierId: string,
    tx?: unknown,
  ): Promise<readonly ResellerTierGrantRecord[]> {
    const tenantId = requireTenantId(scope);
    const rows = await exec(this.db, tx)
      .select({ kind: resellerTierGrants.kind, subject: resellerTierGrants.subject })
      .from(resellerTierGrants)
      .where(and(eq(resellerTierGrants.tenantId, tenantId), eq(resellerTierGrants.tierId, tierId)))
      .orderBy(asc(resellerTierGrants.kind), asc(resellerTierGrants.subject));
    return rows.map(toGrant);
  }

  async replaceGrants(
    scope: TenantContext,
    tierId: string,
    grants: readonly ResellerTierGrantRecord[],
    now: Date,
    tx: unknown,
  ): Promise<void> {
    const tenantId = requireTenantId(scope);
    const executor = exec(this.db, tx);
    await executor
      .delete(resellerTierGrants)
      .where(and(eq(resellerTierGrants.tenantId, tenantId), eq(resellerTierGrants.tierId, tierId)));
    if (grants.length === 0) return;
    await executor.insert(resellerTierGrants).values(
      grants.map((g) => ({
        tenantId,
        tierId,
        kind: g.kind,
        subject: g.subject ?? EVERY_SUBJECT,
        createdAt: now,
      })),
    );
  }

  async listTiers(scope: TenantContext): Promise<readonly ResellerTierListing[]> {
    const tenantId = requireTenantId(scope);
    const rows = await this.db
      .select({
        tier: resellerTiers,
        /*
         * The outer columns are written QUALIFIED, by hand. In a single-table select
         * Drizzle renders `${resellerTiers.id}` as a bare `"id"`, which inside this
         * subquery binds to `r` — so the count compared `r.tier_id = r.id` and was always
         * zero. `resellers-http.test.ts` › counts the resellers on each tier holds it.
         */
        resellerCount: sql<number>`(
          SELECT count(*)::int FROM ${resellers} r
          WHERE r.tenant_id = "reseller_tiers"."tenant_id" AND r.tier_id = "reseller_tiers"."id")`,
      })
      .from(resellerTiers)
      .where(eq(resellerTiers.tenantId, tenantId))
      .orderBy(asc(resellerTiers.createdAt), asc(resellerTiers.id));
    const grants = await this.db
      .select({
        tierId: resellerTierGrants.tierId,
        kind: resellerTierGrants.kind,
        subject: resellerTierGrants.subject,
      })
      .from(resellerTierGrants)
      .where(eq(resellerTierGrants.tenantId, tenantId))
      .orderBy(asc(resellerTierGrants.kind), asc(resellerTierGrants.subject));
    return rows.map((row) => ({
      ...toTier(row.tier),
      grants: grants.filter((g) => g.tierId === row.tier.id).map(toGrant),
      resellerCount: row.resellerCount,
    }));
  }

  // -- Round 4 PR-G: a tier's price table ------------------------------------------------

  async tierPricesFor(
    scope: TenantContext,
    tierId: string,
    productIds: readonly string[],
    tx?: unknown,
  ): Promise<ReadonlyMap<string, ResellerTierProductPriceRecord>> {
    const tenantId = requireTenantId(scope);
    if (productIds.length === 0) return new Map();
    const rows = await exec(this.db, tx)
      .select()
      .from(resellerTierProductPrices)
      .where(
        and(
          eq(resellerTierProductPrices.tenantId, tenantId),
          eq(resellerTierProductPrices.tierId, tierId),
          // One bind parameter whatever the count (see `listCatalog`'s note on `inArray`).
          sql`${resellerTierProductPrices.productId} = ANY(${sql.param([...productIds])}::uuid[])`,
        ),
      );
    return new Map(
      rows.map((row) => [
        row.productId,
        {
          productId: row.productId,
          price: money(row.priceAmount, row.priceCurrency as CurrencyCode),
          updatedAt: row.updatedAt,
        },
      ]),
    );
  }

  async setTierPrices(
    scope: TenantContext,
    tierId: string,
    write: {
      readonly set: readonly { readonly productId: string; readonly price: Money }[];
      readonly cleared: readonly string[];
    },
    now: Date,
    tx: unknown,
  ): Promise<{ readonly set: number; readonly cleared: number }> {
    const tenantId = requireTenantId(scope);
    const executor = exec(this.db, tx);
    let cleared = 0;
    if (write.cleared.length > 0) {
      const removed = await executor
        .delete(resellerTierProductPrices)
        .where(
          and(
            eq(resellerTierProductPrices.tenantId, tenantId),
            eq(resellerTierProductPrices.tierId, tierId),
            inArray(resellerTierProductPrices.productId, [...write.cleared]),
          ),
        )
        .returning({ productId: resellerTierProductPrices.productId });
      cleared = removed.length;
    }
    if (write.set.length > 0) {
      await executor
        .insert(resellerTierProductPrices)
        .values(
          write.set.map((one) => ({
            tenantId,
            tierId,
            productId: one.productId,
            priceAmount: one.price.amountMinor,
            priceCurrency: one.price.currency,
            createdAt: now,
            updatedAt: now,
          })),
        )
        .onConflictDoUpdate({
          target: [
            resellerTierProductPrices.tenantId,
            resellerTierProductPrices.tierId,
            resellerTierProductPrices.productId,
          ],
          set: {
            priceAmount: sql`excluded.price_amount`,
            priceCurrency: sql`excluded.price_currency`,
            updatedAt: sql`excluded.updated_at`,
          },
        });
    }
    return { set: write.set.length, cleared };
  }

  async productListPrices(
    scope: TenantContext,
    productIds: readonly string[],
    tx: unknown,
  ): Promise<ReadonlyMap<string, Money | null>> {
    const tenantId = requireTenantId(scope);
    if (productIds.length === 0) return new Map();
    const rows = await exec(this.db, tx)
      .select({
        id: products.id,
        amount: products.priceAmount,
        currency: products.priceCurrency,
      })
      .from(products)
      .where(
        and(
          eq(products.tenantId, tenantId),
          sql`${products.id} = ANY(${sql.param([...productIds])}::uuid[])`,
        ),
      );
    return new Map(
      rows.map((row) => [
        row.id,
        row.amount === null || row.currency === null
          ? null
          : money(row.amount, row.currency as CurrencyCode),
      ]),
    );
  }

  async listTierPriceTable(
    scope: TenantContext,
    tierId: string,
    filter: { readonly categoryId?: string },
    limit: number,
    cursor: ResellerTierPriceCursor | null,
  ): Promise<{
    readonly items: readonly ResellerTierPriceTableRow[];
    readonly next: ResellerTierPriceCursor | null;
  }> {
    const tenantId = requireTenantId(scope);
    /*
     * The order is `(category_id NULLS LAST, id)`: groups stay contiguous, and the keyset
     * is two immutable columns — never `sort_order`, which an operator drags. A NULL
     * category is spelled as the all-ones uuid in the comparison so the row-value compare
     * has one total order with the uncategorised group after every real category.
     */
    const LAST = 'ffffffff-ffff-ffff-ffff-ffffffffffff';
    const categoryKey = sql`coalesce(${products.categoryId}, ${LAST}::uuid)`;
    const conditions: (SQL | undefined)[] = [
      eq(products.tenantId, tenantId),
      sql`NOT ${archivedClause()}`,
      isNull(products.deletedAt),
      filter.categoryId === undefined ? undefined : eq(products.categoryId, filter.categoryId),
    ];
    if (cursor !== null) {
      conditions.push(
        sql`(${categoryKey}, ${products.id}) > (${cursor.categoryId ?? LAST}::uuid, ${cursor.productId}::uuid)`,
      );
    }
    const rows = await this.db
      .select({
        productId: products.id,
        title: products.title,
        status: products.status,
        categoryId: products.categoryId,
        categoryName: productCategories.name,
        listAmount: products.priceAmount,
        listCurrency: products.priceCurrency,
        tierAmount: resellerTierProductPrices.priceAmount,
        tierCurrency: resellerTierProductPrices.priceCurrency,
        tierUpdatedAt: resellerTierProductPrices.updatedAt,
      })
      .from(products)
      .leftJoin(
        productCategories,
        and(
          eq(productCategories.tenantId, products.tenantId),
          eq(productCategories.id, products.categoryId),
        ),
      )
      .leftJoin(
        resellerTierProductPrices,
        and(
          eq(resellerTierProductPrices.tenantId, products.tenantId),
          eq(resellerTierProductPrices.productId, products.id),
          eq(resellerTierProductPrices.tierId, tierId),
        ),
      )
      .where(and(...conditions))
      .orderBy(asc(categoryKey), asc(products.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: page.map((row) => ({
        productId: row.productId,
        title: row.title,
        status: row.status as ProductStatus,
        categoryId: row.categoryId,
        categoryName: row.categoryName,
        listPrice:
          row.listAmount === null || row.listCurrency === null
            ? null
            : money(row.listAmount, row.listCurrency as CurrencyCode),
        tierPrice:
          row.tierAmount === null || row.tierCurrency === null
            ? null
            : money(row.tierAmount, row.tierCurrency as CurrencyCode),
        tierPriceUpdatedAt: row.tierUpdatedAt,
      })),
      next:
        rows.length > limit && last !== undefined
          ? { categoryId: last.categoryId, productId: last.productId }
          : null,
    };
  }

  // -- Resellers ----------------------------------------------------------------------

  async register(
    scope: TenantContext,
    input: ResellerWrite & { readonly id: string; readonly customerId: string; readonly now: Date },
    tx: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const inserted = await exec(this.db, tx)
      .insert(resellers)
      .values({
        id: input.id,
        tenantId,
        customerId: input.customerId,
        tierId: input.tierId,
        status: input.status,
        pricingMode: input.pricingMode,
        discountPercentage: input.discountPercentage,
        creditLimitAmount: input.creditLimit?.amountMinor ?? null,
        creditLimitCurrency: input.creditLimit?.currency ?? null,
        createdAt: input.now,
        updatedAt: input.now,
      })
      .onConflictDoNothing({ target: [resellers.tenantId, resellers.customerId] })
      .returning({ id: resellers.id });
    return inserted.length === 1;
  }

  async update(
    scope: TenantContext,
    customerId: string,
    input: ResellerWrite & { readonly now: Date },
    tx: unknown,
  ): Promise<ResellerRecord | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await exec(this.db, tx)
      .update(resellers)
      .set({
        tierId: input.tierId,
        status: input.status,
        tierAssignedAt: sql`CASE WHEN ${resellers.tierId} <> ${input.tierId}::uuid
          OR (${resellers.status} <> 'ACTIVE' AND ${input.status}::text = 'ACTIVE')
          THEN ${input.now.toISOString()}::timestamptz ELSE ${resellers.tierAssignedAt} END`,
        pricingMode: input.pricingMode,
        discountPercentage: input.discountPercentage,
        creditLimitAmount: input.creditLimit?.amountMinor ?? null,
        creditLimitCurrency: input.creditLimit?.currency ?? null,
        // Round 11, C2: an operator's write takes over the standing. The mark "suspended BY
        // EXPIRY" survives only a write that leaves the reseller suspended (a tier or limit
        // edit); any other status ends it, so a later manual suspension is never mistaken
        // for the expiry's.
        expirySuspendedAt: sql`CASE WHEN ${input.status}::text = 'SUSPENDED' THEN ${resellers.expirySuspendedAt} ELSE NULL END`,
        updatedAt: input.now,
      })
      .where(and(eq(resellers.tenantId, tenantId), eq(resellers.customerId, customerId)))
      .returning();
    return row === undefined ? null : toReseller(row);
  }

  async findByCustomer(
    scope: TenantContext,
    customerId: string,
    tx?: unknown,
  ): Promise<ResellerRecord | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await exec(this.db, tx)
      .select()
      .from(resellers)
      .where(and(eq(resellers.tenantId, tenantId), eq(resellers.customerId, customerId)));
    return row === undefined ? null : toReseller(row);
  }

  async lockByCustomer(
    scope: TenantContext,
    customerId: string,
    tx: unknown,
  ): Promise<ResellerRecord | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await exec(this.db, tx)
      .select()
      .from(resellers)
      .where(and(eq(resellers.tenantId, tenantId), eq(resellers.customerId, customerId)))
      .for('update');
    return row === undefined ? null : toReseller(row);
  }

  async shareByCustomer(
    scope: TenantContext,
    customerId: string,
    tx: unknown,
  ): Promise<ResellerRecord | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await exec(this.db, tx)
      .select()
      .from(resellers)
      .where(and(eq(resellers.tenantId, tenantId), eq(resellers.customerId, customerId)))
      .for('share');
    return row === undefined ? null : toReseller(row);
  }

  private listingQuery() {
    return this.db
      .select({
        reseller: resellers,
        // The cursor's position at the column's own precision (microseconds), in the
        // rendering `decodeKeysetCursor` accepts. `Date.toISOString()` is milliseconds:
        // the server refused its own cursor, and a truncated instant is a different row.
        createdAtText: sql<string>`to_char(${resellers.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
        tier: resellerTiers,
        telegramUserId: customers.telegramUserId,
        firstName: customers.firstName,
        lastName: customers.lastName,
        username: customers.username,
        ownBot: sql<boolean>`${resellerOwnsBot(sql`${resellers.tenantId}`, sql`${resellers.customerId}`)}`,
      })
      .from(resellers)
      .innerJoin(
        resellerTiers,
        and(eq(resellerTiers.tenantId, resellers.tenantId), eq(resellerTiers.id, resellers.tierId)),
      )
      .innerJoin(
        customers,
        and(eq(customers.tenantId, resellers.tenantId), eq(customers.id, resellers.customerId)),
      )
      .$dynamic();
  }

  private toListing(row: {
    reseller: typeof resellers.$inferSelect;
    tier: typeof resellerTiers.$inferSelect;
    telegramUserId: string | bigint | number;
    firstName: string | null;
    lastName: string | null;
    username: string | null;
    ownBot: boolean;
  }): ResellerListing {
    return {
      ...toReseller(row.reseller),
      telegramUserId: String(row.telegramUserId),
      displayName: displayName(row),
      kind: row.ownBot ? 'OWN_BOT' : 'DIRECT',
      tier: toTier(row.tier),
    };
  }

  async findListing(scope: TenantContext, customerId: string): Promise<ResellerListing | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await this.db
      .select({
        reseller: resellers,
        // The cursor's position at the column's own precision (microseconds), in the
        // rendering `decodeKeysetCursor` accepts. `Date.toISOString()` is milliseconds:
        // the server refused its own cursor, and a truncated instant is a different row.
        createdAtText: sql<string>`to_char(${resellers.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
        tier: resellerTiers,
        telegramUserId: customers.telegramUserId,
        firstName: customers.firstName,
        lastName: customers.lastName,
        username: customers.username,
        ownBot: sql<boolean>`${resellerOwnsBot(sql`${resellers.tenantId}`, sql`${resellers.customerId}`)}`,
      })
      .from(resellers)
      .innerJoin(
        resellerTiers,
        and(eq(resellerTiers.tenantId, resellers.tenantId), eq(resellerTiers.id, resellers.tierId)),
      )
      .innerJoin(
        customers,
        and(eq(customers.tenantId, resellers.tenantId), eq(customers.id, resellers.customerId)),
      )
      .where(and(eq(resellers.tenantId, tenantId), eq(resellers.customerId, customerId)));
    return row === undefined ? null : this.toListing(row);
  }

  async list(
    scope: TenantContext,
    filter: {
      readonly status?: ResellerStatus;
      readonly tierId?: string;
      readonly source?: RecordSource;
      readonly kind?: ResellerKind;
      readonly search?: string;
    },
    limit: number,
    cursor: ResellerCursor | null,
  ): Promise<{ readonly items: readonly ResellerListing[]; readonly next: ResellerCursor | null }> {
    const tenantId = requireTenantId(scope);
    const conditions: (SQL | undefined)[] = [eq(resellers.tenantId, tenantId)];
    if (filter.status !== undefined) conditions.push(eq(resellers.status, filter.status));
    if (filter.tierId !== undefined) conditions.push(eq(resellers.tierId, filter.tierId));
    if (filter.kind !== undefined) {
      const own = resellerOwnsBot(sql`${resellers.tenantId}`, sql`${resellers.customerId}`);
      conditions.push(filter.kind === 'OWN_BOT' ? own : sql`NOT ${own}`);
    }
    if (filter.source !== undefined) conditions.push(eq(resellers.source, filter.source));
    if (filter.search !== undefined) {
      const term = filter.search.trim();
      const pattern = `%${term.replace(/[\\%_]/gu, (c) => `\\${c}`)}%`;
      conditions.push(
        or(
          /^\d{1,20}$/u.test(term) ? sql`${customers.telegramUserId}::text = ${term}` : sql`false`,
          ilike(customers.firstName, pattern),
          ilike(customers.lastName, pattern),
          ilike(customers.username, pattern),
        ),
      );
    }
    if (cursor !== null) {
      conditions.push(
        sql`(${resellers.createdAt}, ${resellers.id}) < (${cursor.createdAt}::timestamptz, ${cursor.id}::uuid)`,
      );
    }
    const rows = await this.listingQuery()
      .where(and(...conditions))
      .orderBy(desc(resellers.createdAt), desc(resellers.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: page.map((row) => this.toListing(row)),
      next:
        rows.length > limit && last !== undefined
          ? { createdAt: last.createdAtText, id: last.reseller.id }
          : null,
    };
  }

  // -- Round N: overrides and the monthly minimum --------------------------------------

  async overridesOf(
    scope: TenantContext,
    customerId: string,
    tx?: unknown,
  ): Promise<ResellerOverrideRecord> {
    const tenantId = requireTenantId(scope);
    const executor = exec(this.db, tx);
    const dimensions = await executor
      .select({ dimension: resellerEntitlementOverrides.dimension })
      .from(resellerEntitlementOverrides)
      .where(
        and(
          eq(resellerEntitlementOverrides.tenantId, tenantId),
          eq(resellerEntitlementOverrides.customerId, customerId),
        ),
      )
      .orderBy(asc(resellerEntitlementOverrides.dimension));
    if (dimensions.length === 0) return { dimensions: [], grants: [] };
    const grants = await executor
      .select({ kind: resellerGrantOverrides.kind, subject: resellerGrantOverrides.subject })
      .from(resellerGrantOverrides)
      .where(
        and(
          eq(resellerGrantOverrides.tenantId, tenantId),
          eq(resellerGrantOverrides.customerId, customerId),
        ),
      )
      .orderBy(asc(resellerGrantOverrides.kind), asc(resellerGrantOverrides.subject));
    return {
      dimensions: dimensions.map((d) => d.dimension as ResellerEntitlementDimension),
      grants: grants.map(toGrant),
    };
  }

  async replaceOverrides(
    scope: TenantContext,
    customerId: string,
    override: ResellerOverrideRecord,
    now: Date,
    tx: unknown,
  ): Promise<void> {
    const tenantId = requireTenantId(scope);
    const executor = exec(this.db, tx);
    // The grants go with their dimension rows (ON DELETE CASCADE); deleted explicitly anyway,
    // so the replace does not depend on a foreign key's action to be complete.
    await executor
      .delete(resellerGrantOverrides)
      .where(
        and(
          eq(resellerGrantOverrides.tenantId, tenantId),
          eq(resellerGrantOverrides.customerId, customerId),
        ),
      );
    await executor
      .delete(resellerEntitlementOverrides)
      .where(
        and(
          eq(resellerEntitlementOverrides.tenantId, tenantId),
          eq(resellerEntitlementOverrides.customerId, customerId),
        ),
      );
    if (override.dimensions.length === 0) return;
    await executor.insert(resellerEntitlementOverrides).values(
      override.dimensions.map((dimension) => ({
        tenantId,
        customerId,
        dimension,
        createdAt: now,
      })),
    );
    if (override.grants.length === 0) return;
    await executor.insert(resellerGrantOverrides).values(
      override.grants.map((g) => ({
        tenantId,
        customerId,
        dimension: RESELLER_GRANT_DIMENSION[g.kind],
        kind: g.kind,
        subject: g.subject ?? EVERY_SUBJECT,
        createdAt: now,
      })),
    );
  }

  async setTierMinimum(
    scope: TenantContext,
    tierId: string,
    minimum: Money | null,
    now: Date,
    tx: unknown,
    progression?: { readonly rank: number | null },
  ): Promise<ResellerTierRecord | 'RANK_TAKEN' | null> {
    const tenantId = requireTenantId(scope);
    try {
      const [row] = await exec(this.db, tx)
        .update(resellerTiers)
        .set({
          monthlyMinimumAmount: minimum?.amountMinor ?? null,
          monthlyMinimumCurrency: minimum?.currency ?? null,
          ...(progression === undefined
            ? {}
            : {
                progressionRank: progression.rank,
                progressionChangedAt: progression.rank === null ? null : now,
              }),
          updatedAt: now,
        })
        .where(and(eq(resellerTiers.tenantId, tenantId), eq(resellerTiers.id, tierId)))
        .returning();
      return row === undefined ? null : toTier(row);
    } catch (error) {
      if (isUniqueViolation(error)) return 'RANK_TAKEN';
      throw error;
    }
  }

  async setMinimum(
    scope: TenantContext,
    customerId: string,
    minimum: Money | null,
    now: Date,
    tx: unknown,
  ): Promise<ResellerRecord | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await exec(this.db, tx)
      .update(resellers)
      .set({
        monthlyMinimumAmount: minimum?.amountMinor ?? null,
        monthlyMinimumCurrency: minimum?.currency ?? null,
        updatedAt: now,
      })
      .where(and(eq(resellers.tenantId, tenantId), eq(resellers.customerId, customerId)))
      .returning();
    return row === undefined ? null : toReseller(row);
  }

  async setExpiry(
    scope: TenantContext,
    customerId: string,
    input: { readonly expiresAt: Date | null; readonly reactivate: boolean },
    now: Date,
    tx: unknown,
  ): Promise<ResellerRecord | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await exec(this.db, tx)
      .update(resellers)
      .set({
        expiresAt: input.expiresAt,
        ...(input.reactivate
          ? {
              // Only the expiry's own suspension: the WHERE below names both halves.
              status: sql`CASE WHEN ${resellers.status} = 'SUSPENDED' AND ${resellers.expirySuspendedAt} IS NOT NULL THEN 'ACTIVE' ELSE ${resellers.status} END`,
              tierAssignedAt: sql`CASE WHEN ${resellers.status} = 'SUSPENDED' AND ${resellers.expirySuspendedAt} IS NOT NULL THEN ${now.toISOString()}::timestamptz ELSE ${resellers.tierAssignedAt} END`,
              expirySuspendedAt: sql`CASE WHEN ${resellers.status} = 'SUSPENDED' THEN NULL ELSE ${resellers.expirySuspendedAt} END`,
            }
          : {}),
        updatedAt: now,
      })
      .where(and(eq(resellers.tenantId, tenantId), eq(resellers.customerId, customerId)))
      .returning();
    return row === undefined ? null : toReseller(row);
  }

  async suspendExpired(
    scope: TenantContext,
    now: Date,
    limit: number,
    tx: unknown,
  ): Promise<
    readonly { readonly customerId: string; readonly tierId: string; readonly expiresAt: Date }[]
  > {
    const tenantId = requireTenantId(scope);
    const suspended = await exec(this.db, tx).execute(sql`
      UPDATE resellers
         SET status = 'SUSPENDED', expiry_suspended_at = ${now}, updated_at = ${now}
       WHERE tenant_id = ${tenantId}
         AND status = 'ACTIVE'
         AND expires_at IS NOT NULL
         AND expires_at <= ${now}
         AND id IN (
           SELECT id FROM resellers
            WHERE tenant_id = ${tenantId}
              AND status = 'ACTIVE'
              AND expires_at IS NOT NULL
              AND expires_at <= ${now}
            ORDER BY expires_at, id
            LIMIT ${limit}
            FOR UPDATE SKIP LOCKED)
      RETURNING customer_id, tier_id, expires_at
    `);
    return (
      suspended.rows as unknown as { customer_id: string; tier_id: string; expires_at: Date }[]
    ).map((row) => ({
      customerId: row.customer_id,
      tierId: row.tier_id,
      expiresAt: new Date(row.expires_at),
    }));
  }

  async listAll(
    scope: TenantContext,
    filter: { readonly activeOnly: boolean },
    limit: number,
    tx?: unknown,
  ): Promise<readonly ResellerListing[]> {
    const tenantId = requireTenantId(scope);
    const rows = await exec(this.db, tx)
      .select({
        reseller: resellers,
        tier: resellerTiers,
        telegramUserId: customers.telegramUserId,
        firstName: customers.firstName,
        lastName: customers.lastName,
        username: customers.username,
        ownBot: sql<boolean>`${resellerOwnsBot(sql`${resellers.tenantId}`, sql`${resellers.customerId}`)}`,
      })
      .from(resellers)
      .innerJoin(
        resellerTiers,
        and(eq(resellerTiers.tenantId, resellers.tenantId), eq(resellerTiers.id, resellers.tierId)),
      )
      .innerJoin(
        customers,
        and(eq(customers.tenantId, resellers.tenantId), eq(customers.id, resellers.customerId)),
      )
      .where(
        and(
          eq(resellers.tenantId, tenantId),
          filter.activeOnly ? eq(resellers.status, 'ACTIVE') : undefined,
        ),
      )
      .orderBy(asc(resellers.createdAt), asc(resellers.id))
      .limit(limit);
    return rows.map((row) => this.toListing(row));
  }

  async pageActive(
    scope: TenantContext,
    after: ResellerCursor | null,
    limit: number,
    tx: unknown,
  ): Promise<{ readonly items: readonly ResellerListing[]; readonly next: ResellerCursor | null }> {
    const tenantId = requireTenantId(scope);
    const rows = await exec(this.db, tx)
      .select({
        reseller: resellers,
        createdAtText: sql<string>`to_char(${resellers.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
        tier: resellerTiers,
        telegramUserId: customers.telegramUserId,
        firstName: customers.firstName,
        lastName: customers.lastName,
        username: customers.username,
        ownBot: sql<boolean>`${resellerOwnsBot(sql`${resellers.tenantId}`, sql`${resellers.customerId}`)}`,
      })
      .from(resellers)
      .innerJoin(
        resellerTiers,
        and(eq(resellerTiers.tenantId, resellers.tenantId), eq(resellerTiers.id, resellers.tierId)),
      )
      .innerJoin(
        customers,
        and(eq(customers.tenantId, resellers.tenantId), eq(customers.id, resellers.customerId)),
      )
      .where(
        and(
          eq(resellers.tenantId, tenantId),
          eq(resellers.status, 'ACTIVE'),
          after === null
            ? undefined
            : sql`(${resellers.createdAt}, ${resellers.id}) > (${after.createdAt}::timestamptz, ${after.id}::uuid)`,
        ),
      )
      .orderBy(asc(resellers.createdAt), asc(resellers.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: page.map((row) => this.toListing(row)),
      next:
        rows.length > limit && last !== undefined
          ? { createdAt: last.createdAtText, id: last.reseller.id }
          : null,
    };
  }

  async presentationOf(
    scope: TenantContext,
    tx: unknown,
  ): Promise<{ readonly timezone: string; readonly calendar: Calendar }> {
    const tenantId = requireTenantId(scope);
    const [row] = await exec(this.db, tx)
      .select({ timezone: tenants.displayTimezone, calendar: tenants.calendar })
      .from(tenants)
      .where(eq(tenants.id, tenantId));
    if (row === undefined) throw new Error(`tenant ${tenantId} not found`);
    return { timezone: row.timezone, calendar: row.calendar as Calendar };
  }

  async noticesIn(
    scope: TenantContext,
    periodStart: Date,
    tx: unknown,
  ): Promise<ReadonlySet<string>> {
    const tenantId = requireTenantId(scope);
    const rows = await exec(this.db, tx)
      .select({ customerId: resellerMinimumNotices.customerId, kind: resellerMinimumNotices.kind })
      .from(resellerMinimumNotices)
      .where(
        and(
          eq(resellerMinimumNotices.tenantId, tenantId),
          eq(resellerMinimumNotices.periodStart, periodStart),
        ),
      );
    return new Set(rows.map((row) => `${row.customerId}:${row.kind}`));
  }

  async raiseNotice(
    scope: TenantContext,
    notice: ResellerMinimumNoticeWrite,
    now: Date,
    tx: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const inserted = await exec(this.db, tx)
      .insert(resellerMinimumNotices)
      .values({
        id: notice.id,
        tenantId,
        customerId: notice.customerId,
        kind: notice.kind,
        periodStart: notice.periodStart,
        periodEnd: notice.periodEnd,
        minimumAmount: notice.minimum.amountMinor,
        currency: notice.minimum.currency,
        achievedAmount: notice.achieved,
        raisedAt: now,
      })
      .onConflictDoNothing({
        target: [
          resellerMinimumNotices.tenantId,
          resellerMinimumNotices.customerId,
          resellerMinimumNotices.kind,
          resellerMinimumNotices.periodStart,
        ],
      })
      .returning({ id: resellerMinimumNotices.id });
    return inserted.length === 1;
  }

  async supersedeImportedPeriodNotices(
    scope: TenantContext,
    limit: number,
    now: Date,
    tx: unknown,
  ): Promise<readonly { readonly kind: string; readonly customerId: string }[]> {
    const tenantId = requireTenantId(scope);
    const moved = await exec(this.db, tx).execute(sql`
      WITH cand AS (
        SELECT cn.id
        FROM customer_notifications cn
        JOIN reseller_minimum_notices n ON n.tenant_id = cn.tenant_id AND n.id = cn.subject_id
        JOIN resellers r ON r.tenant_id = n.tenant_id AND r.customer_id = n.customer_id
        WHERE cn.tenant_id = ${tenantId}
          AND cn.kind IN ('RESELLER_MINIMUM_REMINDER', 'RESELLER_MINIMUM_ACHIEVED')
          AND cn.state = 'PENDING'
          AND cn.send_started_at IS NULL
          AND r.source <> 'NEXA'
          AND n.period_start < r.created_at
        ORDER BY cn.created_at, cn.id
        LIMIT ${limit}
        FOR UPDATE OF cn SKIP LOCKED
      )
      UPDATE customer_notifications n
      SET state = 'SUPERSEDED', resolved_at = ${now}, next_attempt_at = NULL, updated_at = ${now}
      FROM cand
      WHERE n.id = cand.id AND n.state = 'PENDING' AND n.send_started_at IS NULL
      RETURNING n.kind, n.customer_id
    `);
    return (moved.rows as unknown as { kind: string; customer_id: string }[]).map((row) => ({
      kind: row.kind,
      customerId: row.customer_id,
    }));
  }

  // -- Purchase terms ------------------------------------------------------------------

  async recordTerms(
    scope: TenantContext,
    input: Omit<OrderResellerTermsRecord, 'createdAt'> & { readonly now: Date },
    tx: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    // Bind the snapshot to an owned VPN order in the insert itself. A composite FK
    // proves ownership but does not distinguish an ordinary digital purchase.
    const inserted = await exec(this.db, tx).execute(sql`
      INSERT INTO ${orderResellerTerms} (
        tenant_id, order_id, reseller_customer_id, tier_id, tier_name, layer,
        percent, list_amount, cost_amount, promotion_amount, sale_amount, margin_amount,
        currency, bot_instance_id, fixed_price, created_at
      )
      SELECT ${orders.tenantId}, ${orders.id}, ${orders.customerId}, ${input.tierId},
        ${input.tierName}, ${input.layer}, ${input.percent}, ${input.listAmount},
        ${input.costAmount}, ${input.promotionAmount}, ${input.saleAmount}, ${input.marginAmount},
        ${input.currency}, ${input.botInstanceId}, ${input.fixedPrice}, ${input.now.toISOString()}
      FROM ${orders}
      WHERE ${orders.tenantId} = ${tenantId} AND ${orders.id} = ${input.orderId}
        AND ${orders.customerId} = ${input.resellerCustomerId} AND ${orders.businessDomain} = 'VPN'
      ON CONFLICT DO NOTHING
      RETURNING order_id
    `);
    return inserted.rows.length === 1;
  }

  async findTerms(
    scope: TenantContext,
    orderId: string,
    tx?: unknown,
  ): Promise<OrderResellerTermsRecord | null> {
    const tenantId = requireTenantId(scope);
    const [result] = await exec(this.db, tx)
      .select({ terms: orderResellerTerms })
      .from(orderResellerTerms)
      .innerJoin(
        orders,
        and(
          eq(orders.tenantId, orderResellerTerms.tenantId),
          eq(orders.id, orderResellerTerms.orderId),
          eq(orders.customerId, orderResellerTerms.resellerCustomerId),
          eq(orders.businessDomain, 'VPN'),
        ),
      )
      .where(
        and(eq(orderResellerTerms.tenantId, tenantId), eq(orderResellerTerms.orderId, orderId)),
      );
    if (result === undefined) return null;
    const row = result.terms;
    return {
      orderId: row.orderId,
      resellerCustomerId: row.resellerCustomerId,
      tierId: row.tierId,
      tierName: row.tierName,
      layer: row.layer as ResellerPriceLayer,
      percent: row.percent,
      listAmount: row.listAmount,
      costAmount: row.costAmount,
      promotionAmount: row.promotionAmount,
      saleAmount: row.saleAmount,
      marginAmount: row.marginAmount,
      currency: row.currency as CurrencyCode,
      botInstanceId: row.botInstanceId,
      fixedPrice: row.fixedPrice,
      createdAt: row.createdAt,
    };
  }

  async listPurchases(
    scope: TenantContext,
    resellerCustomerId: string,
    limit: number,
    cursor: ResellerCursor | null,
  ): Promise<{
    readonly items: readonly ResellerPurchaseRecord[];
    readonly next: ResellerCursor | null;
  }> {
    const tenantId = requireTenantId(scope);
    const conditions: (SQL | undefined)[] = [
      eq(orderResellerTerms.tenantId, tenantId),
      eq(orderResellerTerms.resellerCustomerId, resellerCustomerId),
      eq(orders.businessDomain, 'VPN'),
    ];
    if (cursor !== null) {
      conditions.push(
        sql`(${orderResellerTerms.createdAt}, ${orderResellerTerms.orderId}) < (${cursor.createdAt}::timestamptz, ${cursor.id}::uuid)`,
      );
    }
    /*
     * The margin column is not selected (WP14 §3). The order join is on the terms' own
     * composite key — `(tenant, order, reseller)` is the foreign key — so a row can only
     * ever be joined to the order it was written for.
     */
    const rows = await this.db
      .select({
        orderId: orderResellerTerms.orderId,
        orderState: orders.state,
        purpose: orders.purpose,
        tierName: orderResellerTerms.tierName,
        layer: orderResellerTerms.layer,
        percent: orderResellerTerms.percent,
        listAmount: orderResellerTerms.listAmount,
        costAmount: orderResellerTerms.costAmount,
        promotionAmount: orderResellerTerms.promotionAmount,
        saleAmount: orderResellerTerms.saleAmount,
        currency: orderResellerTerms.currency,
        createdAt: orderResellerTerms.createdAt,
        createdAtText: sql<string>`to_char(${orderResellerTerms.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      })
      .from(orderResellerTerms)
      .innerJoin(
        orders,
        and(
          eq(orders.tenantId, orderResellerTerms.tenantId),
          eq(orders.id, orderResellerTerms.orderId),
          eq(orders.customerId, orderResellerTerms.resellerCustomerId),
        ),
      )
      .where(and(...conditions))
      .orderBy(desc(orderResellerTerms.createdAt), desc(orderResellerTerms.orderId))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: page.map((row) => ({
        orderId: row.orderId,
        orderState: row.orderState as OrderState,
        purpose: row.purpose as OrderPurpose,
        tierName: row.tierName,
        layer: row.layer as ResellerPriceLayer,
        percent: row.percent,
        listAmount: row.listAmount,
        costAmount: row.costAmount,
        promotionAmount: row.promotionAmount,
        saleAmount: row.saleAmount,
        currency: row.currency as CurrencyCode,
        createdAt: row.createdAt,
      })),
      next:
        rows.length > limit && last !== undefined
          ? { createdAt: last.createdAtText, id: last.orderId }
          : null,
    };
  }
}
