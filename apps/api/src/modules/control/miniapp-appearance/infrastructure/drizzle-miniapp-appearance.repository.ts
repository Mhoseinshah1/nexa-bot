import { and, eq } from 'drizzle-orm';
import type {
  BotInstanceId,
  MiniAppAppearance,
  MiniAppImageSlot,
  TenantContext,
} from '@nexa/contracts';
import type { Database } from '../../../../infrastructure/persistence/database.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';
import { botInstances, miniAppAppearances } from '../../../../infrastructure/persistence/schema.js';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import type {
  AppearanceImage,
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
}
