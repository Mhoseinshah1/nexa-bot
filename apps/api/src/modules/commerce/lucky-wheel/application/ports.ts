import type {
  ActorContext,
  LuckyWheelAwardStatus,
  LuckyWheelConfig,
  LuckyWheelPlanSnapshot,
  LuckyWheelPrize,
  LuckyWheelResolution,
  Money,
  TemplateKey,
  TemplateValues,
  TenantContext,
  UserId,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';

export interface WheelCopy {
  render(key: TemplateKey, values?: TemplateValues): Promise<string>;
  money(value: Money): string;
  bytes(value: bigint): string;
  days(value: number): string;
}

export interface WheelConfigRecord extends LuckyWheelConfig {
  readonly publishedPlans: Record<string, LuckyWheelPlanSnapshot>;
}
export interface WheelAward {
  readonly id: string;
  readonly token: string;
  readonly publishedVersion: number;
  readonly prize: LuckyWheelPrize;
  readonly planSnapshot: LuckyWheelPlanSnapshot | null;
  readonly status: LuckyWheelAwardStatus;
  readonly serviceId: string | null;
  readonly createdAt: Date;
  /** Set on a live award an operator settled; a test award never is. */
  readonly resolution?: LuckyWheelResolution | null;
}
export interface LiveWheelAward extends WheelAward {
  readonly customerId: string;
  readonly operationIds: string[];
  readonly reason: string | null;
  readonly checkedAt: Date;
  readonly resolution: LuckyWheelResolution | null;
  readonly resolutionNote: string | null;
  readonly resolvedAt: Date | null;
  readonly resolvedByAdminId: string | null;
}
export interface TestWheelAward extends WheelAward {
  readonly adminId: string;
}

export interface WheelWaitReceipt {
  readonly publishedVersion: number;
  readonly awardToken: string;
}

/** One of the customer's own services: what tells it apart from the others, and nothing secret. */
export interface WheelServiceOption {
  readonly id: string;
  readonly title: string;
  readonly expiresAt: Date | null;
  /** Null: unlimited. */
  readonly trafficLeftBytes: bigint | null;
}

/**
 * How far a delivery that is still running has got, for the customer's screen. `UNCERTAIN` is the
 * panel not having answered: the reward is neither delivered nor lost, and nothing is repeated.
 */
export type WheelDeliveryPhase = 'QUEUED' | 'WORKING' | 'UNCERTAIN';
export type WheelAdvance = {
  status: LuckyWheelAwardStatus;
  operationIds: readonly string[];
  reason: string | null;
};
export interface WheelFulfillment {
  snapshotPlan(
    scope: TenantContext,
    productId: string,
    tx: TransactionScope,
  ): Promise<LuckyWheelPlanSnapshot | null>;
  eligibleServices(
    scope: TenantContext,
    customerId: UserId,
    prize: LuckyWheelPrize,
  ): Promise<readonly WheelServiceOption[]>;
  deliveryPhase(scope: TenantContext, award: LiveWheelAward): Promise<WheelDeliveryPhase>;
  /** One service of the customer's, whatever its state, or null. */
  ownService(
    scope: TenantContext,
    customerId: UserId,
    serviceId: string,
  ): Promise<WheelServiceOption | null>;
  serviceRefusal(
    scope: TenantContext,
    customerId: UserId,
    prize: LuckyWheelPrize,
    serviceId: string,
    tx: TransactionScope,
  ): Promise<string | null>;
  advance(
    scope: TenantContext,
    actor: ActorContext,
    input: {
      awardId: string;
      customerId: UserId;
      prize: LuckyWheelPrize;
      serviceId: string | null;
      operationIds: readonly string[];
      planSnapshot: LuckyWheelPlanSnapshot | null;
      /**
       * An operator's retry: a component the panel definitively REFUSED may be planned once more.
       * Never one whose outcome is unknown.
       */
      replaceRefused?: true;
    },
    tx: TransactionScope,
  ): Promise<WheelAdvance>;
}

export interface WheelStore {
  config(
    scope: TenantContext,
    tx?: TransactionScope,
    lock?: 'share' | 'update',
  ): Promise<WheelConfigRecord | null>;
  initializeConfig(scope: TenantContext, tx: TransactionScope): Promise<void>;
  saveConfig(
    scope: TenantContext,
    config: WheelConfigRecord,
    expectedVersion: number,
    tx: TransactionScope,
  ): Promise<boolean>;
  lock(scope: TenantContext, key: string, tx: TransactionScope): Promise<void>;
  liveByToken(
    scope: TenantContext,
    customerId: string,
    token: string,
    tx: TransactionScope,
  ): Promise<LiveWheelAward | null>;
  waitReceipt(
    scope: TenantContext,
    customerId: string,
    token: string,
    tx: TransactionScope,
  ): Promise<WheelWaitReceipt | null>;
  recordWait(
    scope: TenantContext,
    customerId: string,
    token: string,
    receipt: WheelWaitReceipt,
    tx: TransactionScope,
  ): Promise<void>;
  liveById(
    scope: TenantContext,
    customerId: string,
    id: string,
    tx?: TransactionScope,
  ): Promise<LiveWheelAward | null>;
  liveHistory(
    scope: TenantContext,
    customerId: string,
    limit: number,
    offset?: number,
    tx?: TransactionScope,
    /** Leaves out the spins that won nothing. */
    wonOnly?: boolean,
  ): Promise<LiveWheelAward[]>;
  activeCustomer(
    scope: TenantContext,
    customerId: string,
    telegramUserId: string,
    tx?: TransactionScope,
  ): Promise<boolean>;
  allocated(scope: TenantContext, prizeId: string, tx: TransactionScope): Promise<number>;
  hasWalletDueOutside(
    scope: TenantContext,
    currency: string,
    tx: TransactionScope,
  ): Promise<boolean>;
  insertLive(scope: TenantContext, award: LiveWheelAward, tx: TransactionScope): Promise<void>;
  updateLive(
    scope: TenantContext,
    before: LiveWheelAward,
    after: LiveWheelAward,
    tx: TransactionScope,
  ): Promise<boolean>;
  due(scope: TenantContext, before: Date, limit: number): Promise<LiveWheelAward[]>;
  /** Rewards an operator has to look at, oldest first, after `cursor`. */
  attention(scope: TenantContext, limit: number, cursor?: string): Promise<LiveWheelAward[]>;
  /** One award of the tenant's, whoever won it. With a `tx`, locked. */
  liveAwardOf(
    scope: TenantContext,
    id: string,
    tx?: TransactionScope,
  ): Promise<LiveWheelAward | null>;
  addPoints(
    scope: TenantContext,
    award: LiveWheelAward,
    points: number,
    now: Date,
    tx: TransactionScope,
  ): Promise<void>;
  points(scope: TenantContext, customerId: string): Promise<string>;
  testByToken(
    scope: TenantContext,
    adminId: string,
    token: string,
    tx: TransactionScope,
  ): Promise<TestWheelAward | null>;
  testById(
    scope: TenantContext,
    adminId: string,
    id: string,
    tx?: TransactionScope,
  ): Promise<TestWheelAward | null>;
  testHistory(
    scope: TenantContext,
    adminId: string,
    limit: number,
    offset?: number,
    wonOnly?: boolean,
  ): Promise<TestWheelAward[]>;
  insertTest(scope: TenantContext, award: TestWheelAward, tx: TransactionScope): Promise<void>;
  deliverTest(
    scope: TenantContext,
    award: TestWheelAward,
    serviceId: string,
    tx: TransactionScope,
  ): Promise<boolean>;
  addTestEffect(
    scope: TenantContext,
    awardId: string,
    component: string,
    value: Record<string, string>,
    now: Date,
    tx: TransactionScope,
  ): Promise<void>;
}
