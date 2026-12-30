import { and, eq, inArray, sql } from 'drizzle-orm';
import type {
  BotInstanceId,
  ArtShop,
  MiniAppAppearance,
  MiniAppImageSlot,
  TenantContext,
} from '@nexa/contracts';
import type { Database } from '../../../../infrastructure/persistence/database.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';
import {
  products,
  productCategories,
  dpProducts,
  dpVariants,
  dpOrderLines,
  dpCategories,
  miniAppCatalogArt as art,
  miniAppCatalogImages as assets,
  botInstances,
  miniAppAppearances,
} from '../../../../infrastructure/persistence/schema.js';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import type {
  AppearanceImage,
  ArtState,
  ArtTarget,
  AppearanceImageChanges,
  MiniAppAppearanceRepository,
} from '../application/ports.js';

const CONFIG = {
  version: miniAppAppearances.version,
  design: miniAppAppearances.design,
  images: miniAppAppearances.images,
};

const IMAGE_COLUMNS = {
  banner: miniAppAppearances.bannerImage,
  vpn: miniAppAppearances.vpnImage,
  digital: miniAppAppearances.digitalImage,
  'vpn-store': miniAppAppearances.vpnStoreImage,
  'digital-store': miniAppAppearances.digitalStoreImage,
};

function imageBytes(changes: AppearanceImageChanges, slot: MiniAppImageSlot) {
  const change = changes[slot];
  return change === undefined ? undefined : change === null ? null : Buffer.from(change.bytes);
}

function forBot(scope: TenantContext, botId: BotInstanceId) {
  return and(
    eq(miniAppAppearances.tenantId, scope.tenantId),
    eq(miniAppAppearances.botInstanceId, botId),
  );
}

@ScopeBound()
export class DrizzleMiniAppAppearanceRepository implements MiniAppAppearanceRepository {
  constructor(private readonly db: Database) {}

  async botExists(
    scope: TenantContext,
    botId: BotInstanceId,
    tx?: TransactionScope,
  ): Promise<boolean> {
    const [bot] = await (tx?.tx ?? this.db)
      .select({ id: botInstances.id })
      .from(botInstances)
      .where(and(eq(botInstances.tenantId, scope.tenantId), eq(botInstances.id, botId)))
      .limit(1);
    return bot !== undefined;
  }

  async read(
    scope: TenantContext,
    botId: BotInstanceId,
    tx?: TransactionScope,
  ): Promise<MiniAppAppearance | null> {
    const [row] = await (tx?.tx ?? this.db)
      .select(CONFIG)
      .from(miniAppAppearances)
      .where(forBot(scope, botId))
      .limit(1);
    return row ?? null;
  }

  async image(
    scope: TenantContext,
    botId: BotInstanceId,
    slot: MiniAppImageSlot,
  ): Promise<AppearanceImage | null> {
    const [row] = await this.db
      .select({ images: miniAppAppearances.images, bytes: IMAGE_COLUMNS[slot] })
      .from(miniAppAppearances)
      .where(forBot(scope, botId))
      .limit(1);
    const metadata = row?.images[slot];
    return row?.bytes == null || metadata == null ? null : { ...metadata, bytes: row.bytes };
  }

  async save(
    scope: TenantContext,
    botId: BotInstanceId,
    expectedVersion: number,
    next: MiniAppAppearance,
    changes: AppearanceImageChanges,
    at: Date,
    tx: TransactionScope,
  ): Promise<boolean> {
    const values = {
      ...next,
      updatedAt: at,
      bannerImage: imageBytes(changes, 'banner'),
      vpnImage: imageBytes(changes, 'vpn'),
      digitalImage: imageBytes(changes, 'digital'),
      vpnStoreImage: imageBytes(changes, 'vpn-store'),
      digitalStoreImage: imageBytes(changes, 'digital-store'),
    };
    if (expectedVersion === 0) {
      const updated = await tx.tx
        .insert(miniAppAppearances)
        .values({ ...values, tenantId: scope.tenantId, botInstanceId: botId })
        .onConflictDoNothing()
        .returning({ version: miniAppAppearances.version });
      return updated.length === 1;
    }
    const updated = await tx.tx
      .update(miniAppAppearances)
      .set(values)
      .where(and(forBot(scope, botId), eq(miniAppAppearances.version, expectedVersion)))
      .returning({ version: miniAppAppearances.version });
    return updated.length === 1;
  }

  async art(
    scope: TenantContext,
    botId: BotInstanceId,
    shop: ArtShop,
    tx?: TransactionScope,
  ): Promise<ArtState> {
    const [state] = await (tx?.tx ?? this.db)
      .select({ enabled: art.enabled, version: art.version, bindings: art.bindings })
      .from(art)
      .where(
        and(eq(art.tenantId, scope.tenantId), eq(art.botInstanceId, botId), eq(art.shop, shop)),
      );
    return state ?? { enabled: true, version: 0, bindings: {} };
  }
  async targets(
    scope: TenantContext,
    shop: ArtShop,
    tx?: TransactionScope,
    ids?: string[],
    includeVariants = false,
  ): Promise<ArtTarget[]> {
    const db = tx?.tx ?? this.db;
    const rows =
      shop === 'vpn'
        ? await db
            .select({ id: products.id, title: products.title, parent: products.categoryId })
            .from(products)
            .where(and(eq(products.tenantId, scope.tenantId), ids && inArray(products.id, ids)))
        : await db
            .select({ id: dpProducts.id, title: dpProducts.titleFa, parent: dpProducts.categoryId })
            .from(dpProducts)
            .where(
              and(eq(dpProducts.tenantId, scope.tenantId), ids && inArray(dpProducts.id, ids)),
            );
    const categories =
      shop === 'vpn'
        ? (
            await db
              .select({ id: productCategories.id, title: productCategories.name })
              .from(productCategories)
              .where(
                and(
                  eq(productCategories.tenantId, scope.tenantId),
                  ids && eq(productCategories.status, 'ACTIVE'),
                  ids && eq(productCategories.visibility, 'VISIBLE'),
                ),
              )
          ).map((row) => ({ ...row, parent: null }))
        : await db
            .select({
              id: dpCategories.id,
              title: dpCategories.titleFa,
              parent: dpCategories.parentId,
            })
            .from(dpCategories)
            .where(eq(dpCategories.tenantId, scope.tenantId));
    const variants =
      shop === 'digital' && includeVariants
        ? await db
            .select({
              id: dpVariants.id,
              productId: dpVariants.productId,
              title: dpVariants.titleFa,
            })
            .from(dpVariants)
            .where(eq(dpVariants.tenantId, scope.tenantId))
        : [];
    const names = new Map(rows.map((row) => [row.id, row.title]));
    return [
      ...variants
        .filter((row) => names.has(row.productId))
        .map((row) => ({
          id: row.id,
          parent: row.productId,
          title: names.get(row.productId) + ' · ' + row.title,
          category: false,
          variant: true as const,
        })),
      ...rows.map((row) => ({ ...row, category: false })),
      ...categories.map((row) => ({ ...row, category: true })),
    ];
  }
  async digitalProductsForOrders(scope: TenantContext, ids: string[]) {
    const rows = await this.db
      .select({
        id: dpOrderLines.orderId,
        productId: dpVariants.productId,
        variantId: dpVariants.id,
      })
      .from(dpOrderLines)
      .innerJoin(
        dpVariants,
        and(
          eq(dpVariants.tenantId, dpOrderLines.tenantId),
          eq(dpVariants.id, dpOrderLines.variantId),
        ),
      )
      .where(and(eq(dpOrderLines.tenantId, scope.tenantId), inArray(dpOrderLines.orderId, ids)));
    return new Map(
      rows.map((row) => [row.id, { productId: row.productId, variantId: row.variantId }]),
    );
  }
  async asset(
    scope: TenantContext,
    botId: BotInstanceId,
    shop: ArtShop,
    digest: string,
    audience: 'ADMIN' | 'PUBLIC' | 'REVALIDATE',
  ) {
    // A conditional hit still verifies the actual content, but only a
    // presence result crosses the database connection.
    const revalidate = audience === 'REVALIDATE';
    const [row] = await this.db
      .select({ bytes: revalidate ? sql<null>`null` : assets.bytes })
      .from(assets)
      .innerJoin(
        art,
        and(
          eq(assets.tenantId, art.tenantId),
          eq(assets.botInstanceId, art.botInstanceId),
          eq(assets.shop, art.shop),
        ),
      )
      .where(
        and(
          eq(assets.tenantId, scope.tenantId),
          eq(assets.botInstanceId, botId),
          eq(assets.shop, shop),
          eq(assets.digest, digest),
          audience === 'ADMIN' ? undefined : eq(art.enabled, true),
          revalidate ? sql`encode(sha256(${assets.bytes}), 'hex') = ${assets.digest}` : undefined,
          sql`exists (select 1 from jsonb_each_text(${art.bindings}) as assigned where assigned.value = ${assets.digest})`,
        ),
      );
    return row ?? null;
  }
  async setArt(
    scope: TenantContext,
    botId: BotInstanceId,
    shop: ArtShop,
    next: ArtState,
    image: { digest: string; bytes: Buffer } | null,
    removed: string[],
    updatedAt: Date,
    tx: TransactionScope,
  ) {
    const key = { tenantId: scope.tenantId, botInstanceId: botId, shop };
    const result =
      next.version === 1
        ? await tx.tx
            .insert(art)
            .values({ ...key, ...next, updatedAt })
            .onConflictDoNothing()
            .returning({ version: art.version })
        : await tx.tx
            .update(art)
            .set({ ...next, updatedAt })
            .where(
              and(
                eq(art.tenantId, scope.tenantId),
                eq(art.botInstanceId, botId),
                eq(art.shop, shop),
                eq(art.version, next.version - 1),
              ),
            )
            .returning({ version: art.version });
    if (!result.length) return false;
    if (image)
      await tx.tx
        .insert(assets)
        .values({ ...key, ...image, updatedAt })
        .onConflictDoUpdate({
          target: [assets.tenantId, assets.botInstanceId, assets.shop, assets.digest],
          set: { bytes: image.bytes, updatedAt },
        });
    if (removed.length)
      await tx.tx
        .delete(assets)
        .where(
          and(
            eq(assets.tenantId, scope.tenantId),
            eq(assets.botInstanceId, botId),
            eq(assets.shop, shop),
            inArray(assets.digest, removed),
          ),
        );
    return true;
  }
}
