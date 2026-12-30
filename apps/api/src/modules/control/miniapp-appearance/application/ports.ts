import type {
  BotInstanceId,
  ArtShop,
  MiniAppAppearance,
  MiniAppImageMetadata,
  MiniAppImageSlot,
  TenantContext,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';

export interface AppearanceImage extends MiniAppImageMetadata {
  readonly bytes: Uint8Array;
}

export type AppearanceImageChanges = Partial<Record<MiniAppImageSlot, AppearanceImage | null>>;

export interface ArtState {
  version: number;
  enabled: boolean;
  bindings: Record<string, string>;
}
export interface ArtTarget {
  id: string;
  title: string;
  parent: string | null;
  category: boolean;
  variant?: true;
}
export interface MiniAppAppearanceRepository {
  digitalProductsForOrders(
    scope: TenantContext,
    ids: string[],
  ): Promise<Map<string, { productId: string; variantId: string }>>;
  art(
    scope: TenantContext,
    botId: BotInstanceId,
    shop: ArtShop,
    tx?: TransactionScope,
  ): Promise<ArtState>;
  targets(
    scope: TenantContext,
    shop: ArtShop,
    tx?: TransactionScope,
    products?: string[],
    includeVariants?: boolean,
  ): Promise<ArtTarget[]>;
  asset(
    scope: TenantContext,
    botId: BotInstanceId,
    shop: ArtShop,
    digest: string,
    audience: 'ADMIN' | 'PUBLIC' | 'REVALIDATE',
  ): Promise<{ bytes: Buffer | null } | null>;
  setArt(
    scope: TenantContext,
    botId: BotInstanceId,
    shop: ArtShop,
    next: ArtState,
    image: { digest: string; bytes: Buffer } | null,
    removed: string[],
    at: Date,
    tx: TransactionScope,
  ): Promise<boolean>;
  botExists(scope: TenantContext, botId: BotInstanceId, tx?: TransactionScope): Promise<boolean>;
  read(
    scope: TenantContext,
    botId: BotInstanceId,
    tx?: TransactionScope,
  ): Promise<MiniAppAppearance | null>;
  image(
    scope: TenantContext,
    botId: BotInstanceId,
    slot: MiniAppImageSlot,
  ): Promise<AppearanceImage | null>;
  save(
    scope: TenantContext,
    botId: BotInstanceId,
    expectedVersion: number,
    next: MiniAppAppearance,
    changes: AppearanceImageChanges,
    at: Date,
    tx: TransactionScope,
  ): Promise<boolean>;
}
