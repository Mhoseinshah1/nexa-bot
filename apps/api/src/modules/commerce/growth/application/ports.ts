import type {
  BotInstanceId,
  SalesChannel,
  CustomerNotificationKind,
  FunnelStage,
  GrowthSettings,
  GrowthSurface,
  MoneyWire,
  ObservedFunnelStage,
  RecoveryKind,
  TenantContext,
  UserId,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';

export const RECOVERY_NOTIFICATIONS = {
  SELECTION: 'RECOVERY_SELECTION',
  CHECKOUT: 'RECOVERY_CHECKOUT',
  EXPIRED: 'RECOVERY_EXPIRED',
  INACTIVE: 'RECOVERY_INACTIVE',
} as const satisfies Record<RecoveryKind, CustomerNotificationKind>;

export function recoveryKindOf(kind: CustomerNotificationKind): RecoveryKind | null {
  const found = Object.entries(RECOVERY_NOTIFICATIONS).find(([, one]) => one === kind);
  return found === undefined ? null : (found[0] as RecoveryKind);
}

export interface CampaignLinkRecord {
  readonly id: string;
  readonly botInstanceId: string;
  readonly code: string;
  readonly name: string;
  readonly active: boolean;
  readonly createdAt: Date;
  readonly botUsername: string;
}

export interface CampaignFigures {
  readonly linkId: string;
  readonly name: string;
  readonly visitors: number;
  readonly buyers: number;
  readonly orders: number;
  readonly revenue: readonly MoneyWire[];
  readonly refundedOrders: number;
}

/** A sweep limits digital candidates before sharing the queue with VPN.
 * A send checks its one recipient through the live shop policy instead. */
export type RecoveryLookup =
  | { readonly orderId: string; readonly tx?: TransactionScope }
  | { readonly digitalAudience: 'PUBLIC' | readonly string[]; readonly tx: TransactionScope };

export interface GrowthRepository {
  settings(scope: TenantContext, tx?: TransactionScope): Promise<GrowthSettings>;
  /** False when the row is not at `expected` any more. */
  saveSettings(
    scope: TenantContext,
    settings: GrowthSettings,
    expected: number,
    now: Date,
    tx: TransactionScope,
  ): Promise<boolean>;

  links(scope: TenantContext, tx?: TransactionScope): Promise<CampaignLinkRecord[]>;
  insertLink(
    scope: TenantContext,
    link: Omit<CampaignLinkRecord, 'botUsername'> & { readonly adminId: string },
    tx: TransactionScope,
  ): Promise<void>;
  setLinkActive(
    scope: TenantContext,
    id: string,
    active: boolean,
    tx: TransactionScope,
  ): Promise<void>;
  botExists(scope: TenantContext, id: string, tx: TransactionScope): Promise<boolean>;

  selectDigital(
    scope: TenantContext,
    customerId: UserId,
    variantId: string,
    revision: number,
    at: Date,
  ): Promise<void>;
  /** Written only while the owner collects it; once per customer, stage, surface and day. */
  observe(
    scope: TenantContext,
    customerId: UserId,
    stage: ObservedFunnelStage,
    surface: GrowthSurface,
    now: Date,
  ): Promise<void>;
  /** Written only for an active link of the bot it was opened in, while attribution is on. */
  touch(
    scope: TenantContext,
    input: {
      readonly customerId: UserId;
      readonly botInstanceId: string;
      readonly code: string;
      readonly surface: GrowthSurface;
      readonly eventKey: string;
    },
    now: Date,
  ): Promise<void>;
  /** The last link opened inside the window before the order was made, once per order. */
  attribute(scope: TenantContext, orderId: string, now: Date, tx: TransactionScope): Promise<void>;

  stages(
    scope: TenantContext,
    from: Date,
    to: Date,
  ): Promise<
    readonly {
      readonly stage: FunnelStage;
      readonly customers: number;
      readonly orders: number | null;
    }[]
  >;
  campaigns(scope: TenantContext, from: Date, to: Date): Promise<readonly CampaignFigures[]>;

  /**
   * Orders a recovery message of `kind` may be sent about now: the one evaluator, asked by the
   * sweep that queues it and again for each send. With `orderId`, only that order.
   */
  recoverable(
    scope: TenantContext,
    kind: RecoveryKind,
    now: Date,
    limit: number,
    options: RecoveryLookup,
  ): Promise<
    readonly {
      readonly orderId: string;
      readonly customerId: UserId;
      readonly digital?: boolean;
      readonly offer?: {
        readonly botInstanceId: BotInstanceId;
        readonly channel: SalesChannel;
        readonly variantId: string;
      };
    }[]
  >;

  /** Removes what is older than the owner keeps it. */
  purge(scope: TenantContext, now: Date, limit: number, tx: TransactionScope): Promise<number>;
}
