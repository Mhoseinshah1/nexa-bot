import type {
  ActorContext,
  LuckyWheelAwardStatus,
  LuckyWheelConfig,
  LuckyWheelPlanSnapshot,
  LuckyWheelPrize,
  LuckyWheelResolution,
  LuckyWheelTestScenario,
  Money,
  TemplateKey,
  TemplateValues,
  TenantContext,
  UserId,
} from '@nexa/contracts';
import type { ServiceRecord } from '../../provisioning/application/ports.js';
import type { WheelUsage } from '../domain/economics.js';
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
  /** An operator's statement that nothing was given and nothing will be: only this releases. */
  readonly nonDeliveryConfirmed: boolean;
  readonly resolutionNote: string | null;
  readonly resolvedAt: Date | null;
  readonly resolvedByAdminId: string | null;
}
export interface TestWheelAward extends WheelAward {
  readonly adminId: string;
  /** What the test pretends happened. Null: a test from before scenarios existed. */
  readonly scenario: LuckyWheelTestScenario | null;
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
  /** What its row in «سرویس‌های من» is drawn from. */
  readonly listed: Pick<
    ServiceRecord,
    | 'id'
    | 'providerUsername'
    | 'state'
    | 'expiresAt'
    | 'trafficLimitBytes'
    | 'trafficUsedBytes'
    | 'usageSyncedAt'
    | 'customerNote'
  >;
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
/** The shop's own day and month that hold one instant, by its time zone and calendar. */
export interface WheelPeriods {
  readonly dayStart: Date;
  readonly dayEnd: Date;
  readonly monthStart: Date;
  readonly monthEnd: Date;
}
export interface WheelFulfillment {
  /**
   * Why a confirmed non-delivery cannot be accepted for this award, or null. `PART_DELIVERED`: the
   * records show something was given. `STILL_OPEN`: it may yet be given by work that has not ended.
   */
  releaseRefusal(
    scope: TenantContext,
    award: LiveWheelAward,
    tx: TransactionScope,
  ): Promise<'PART_DELIVERED' | 'STILL_OPEN' | null>;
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
  /** The customer's last spin, which the wait for the next one is counted from. */
  latestLive(
    scope: TenantContext,
    customerId: string,
    tx?: TransactionScope,
  ): Promise<LiveWheelAward | null>;
  /** The newest reward this customer won and has neither claimed nor given up. */
  unclaimedLive(
    scope: TenantContext,
    customerId: string,
    tx?: TransactionScope,
  ): Promise<LiveWheelAward | null>;
  /** The active customer behind one Telegram account, or null. Read only. */
  customerOf(scope: TenantContext, telegramUserId: string): Promise<UserId | null>;
  activeCustomer(
    scope: TenantContext,
    customerId: string,
    telegramUserId: string,
    tx?: TransactionScope,
  ): Promise<boolean>;
  periodsAt(scope: TenantContext, at: Date, tx?: TransactionScope): Promise<WheelPeriods>;
  /**
   * What the awards of these prizes hold, and what all awards of the periods cost in `currency`.
   * An award left unreserved by an exhausted quota holds nothing unless it was given by hand.
   */
  usage(
    scope: TenantContext,
    periods: WheelPeriods,
    currency: string | null,
    prizes: readonly LuckyWheelPrize[],
    tx?: TransactionScope,
  ): Promise<WheelUsage>;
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
  /** One award of the tenant's, whoever won it. */
  liveAwardOf(
    scope: TenantContext,
    id: string,
    tx: TransactionScope,
    lock?: 'update',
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
  /** This administrator's last simulated bot spin, when its reward still waits for a service. */
  unclaimedTest(scope: TenantContext, adminId: string): Promise<TestWheelAward | null>;
  insertTest(scope: TenantContext, award: TestWheelAward, tx: TransactionScope): Promise<void>;
  /** Moves a simulated award that waits for a service to its end. */
  settleTest(
    scope: TenantContext,
    award: TestWheelAward,
    to: { readonly status: 'DELIVERED' | 'FORFEITED'; readonly serviceId: string | null },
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
