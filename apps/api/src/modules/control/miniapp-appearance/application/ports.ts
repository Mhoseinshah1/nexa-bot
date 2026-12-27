import type {
  BotInstanceId,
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

export interface MiniAppAppearanceRepository {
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
