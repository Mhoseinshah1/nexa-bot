import {
  COMMERCE_ERROR_CODES,
  EVENT_PAYLOAD_SCHEMAS,
  SALE_ORDER_ORIGINS,
  SALE_ORDER_PURPOSES,
  errors,
  isSystemContext,
  money,
  systemJobActor,
  type ActorContext,
  type AuditWriter,
  type Clock,
  type CorrelationId,
  type CurrencyCode,
  type DomainEvent,
  type IdGenerator,
  type Money,
  type OrderId,
  type ResellerPromotionState,
  type ResellerStatus,
  type TenantContext,
  type UnitOfWork,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import type {
  TenantMonthlyPeriods,
  MonthlyPeriod,
} from '../../../../infrastructure/time/monthly-period.js';
import type { PermissionGuard } from '../../../platform/access/application/permission-guard.js';
import type { OutboxWriter } from '../../../platform/eventing/infrastructure/outbox-writer.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import type { OrderRecord, OrderRepository } from '../../orders/application/ports.js';
import type { SalesByCurrency } from '../domain/monthly-minimum.js';
import {
  earnedTier,
  monthEndTier,
  promotionCountsFrom,
  promotionState,
  type RankedResellerTier,
} from '../domain/reseller-tier-progression.js';
import type { ResellerRepository } from './ports.js';

export interface ResellerTierStanding {
  readonly customerId: string;
  readonly tierId: string;
  readonly assignedAt: Date;
  readonly evaluatedThrough: Date | null;
}

/** A tier as the diagnosis reads it: ranked or not. */
export interface ResellerTierListEntry {
  readonly id: string;
  readonly name: string;
  readonly rank: number | null;
  readonly minimum: Money | null;
  readonly changedAt: Date | null;
}

/** W03: where one reseller stands on the way to the next tier. Read-only. */
export interface ResellerPromotionStanding {
  readonly customerId: string;
  readonly status: ResellerStatus;
  readonly state: ResellerPromotionState;
  readonly tier: PromotionTier;
  readonly next: PromotionTier | null;
  readonly achieved: Money | null;
  readonly remaining: Money | null;
  readonly monthAchieved: Money | null;
  readonly otherCurrencySales: readonly Money[];
  readonly periodStart: Date;
  readonly periodEnd: Date;
  readonly countedFrom: Date;
  readonly assignedAt: Date;
  readonly evaluatedThrough: Date | null;
  readonly unrankedTiers: readonly { readonly id: string; readonly name: string }[];
  readonly mixedCurrencies: boolean;
}

export interface PromotionTier {
  readonly id: string;
  readonly name: string;
  readonly rank: number | null;
  readonly threshold: Money | null;
}

export interface ResellerTierProgressionRepository {
  /** Without a lock, for the diagnosis. */
  readStanding(
    scope: TenantContext,
    customerId: string,
    tx: TransactionScope,
  ): Promise<(ResellerTierStanding & { readonly status: ResellerStatus }) | null>;
  /** Every tier of the tenant, ranked first in rank order, without a lock. */
  readTiers(scope: TenantContext, tx: TransactionScope): Promise<readonly ResellerTierListEntry[]>;
  lockActive(
    scope: TenantContext,
    customerId: string,
    tx: TransactionScope,
    skipLocked: boolean,
  ): Promise<ResellerTierStanding | null>;
  hasRankedStanding(
    scope: TenantContext,
    customerId: string,
    tx: TransactionScope,
  ): Promise<boolean>;
  lockDue(
    scope: TenantContext,
    period: MonthlyPeriod,
    limit: number,
    tx: TransactionScope,
  ): Promise<readonly ResellerTierStanding[]>;
  shareRankedTiers(
    scope: TenantContext,
    tx: TransactionScope,
  ): Promise<readonly RankedResellerTier[]>;
  apply(
    scope: TenantContext,
    standing: ResellerTierStanding,
    nextTierId: string,
    evaluatedThrough: Date | null,
    now: Date,
    tx: TransactionScope,
  ): Promise<void>;
}

interface Dependencies {
  readonly repository: ResellerTierProgressionRepository;
  readonly orders: Pick<OrderRepository, 'findById'>;
  readonly resellers: Pick<ResellerRepository, 'presentationOf' | 'findTerms'>;
  readonly sales: {
    resellerSalesIn(
      scope: TenantContext,
      window: { readonly from: Date; readonly to: Date },
      tx: TransactionScope,
    ): Promise<ReadonlyMap<string, SalesByCurrency>>;
    resellerSalesOf(
      scope: TenantContext,
      customerId: string,
      window: { readonly from: Date; readonly to: Date },
      tx: TransactionScope,
    ): Promise<readonly { readonly currency: CurrencyCode; readonly amount: bigint }[]>;
  };
  readonly periods: Pick<TenantMonthlyPeriods, 'month'>;
  readonly guard: PermissionGuard;
  readonly scopeActivity: ScopeActivityReader;
  readonly uow: UnitOfWork<TransactionScope>;
  readonly audit: AuditWriter;
  readonly outbox: OutboxWriter;
  readonly clock: Clock;
  readonly ids: IdGenerator;
}

const EVALUATION_BATCH_SIZE = 100;
const EVALUATION_BATCHES_PER_PASS = 10;
const NO_SALES: SalesByCurrency = new Map();

function isDue(
  standing: ResellerTierStanding,
  tier: RankedResellerTier,
  period: MonthlyPeriod,
): boolean {
  return (
    (standing.evaluatedThrough === null || standing.evaluatedThrough < period.end) &&
    standing.assignedAt < period.end &&
    tier.changedAt < period.end
  );
}

/** The tiers that take part in movement, in rank order. */
function rankedOf(tiers: readonly ResellerTierListEntry[]): RankedResellerTier[] {
  return tiers
    .flatMap(({ id, name, rank, minimum, changedAt }) =>
      rank === null || minimum === null || changedAt === null
        ? []
        : [{ id, name, rank, minimum, changedAt }],
    )
    .sort((left, right) => left.rank - right.rank);
}

export class ResellerTierProgressionService {
  constructor(private readonly deps: Dependencies) {}

  /** The relay commits its per-event claim together with the deferred tier decision. */
  async applyDeferred(event: DomainEvent, tx: TransactionScope): Promise<void> {
    if (isSystemContext(tx.scope) || event.eventType !== 'OrderSettled') return;
    const raw = event.payload;
    if (
      typeof raw !== 'object' ||
      raw === null ||
      !('resellerTierProgressionDeferred' in raw) ||
      raw.resellerTierProgressionDeferred !== true
    )
      return;
    const payload = EVENT_PAYLOAD_SCHEMAS.OrderSettled.parse(raw);
    const scope = { tenantId: tx.scope.tenantId, botInstanceId: null };
    const order = await this.deps.orders.findById(scope, event.aggregateId as OrderId, tx);
    if (order?.customerId === payload.customerId)
      await this.orderSettled(scope, order, this.deps.clock.now(), tx, false);
  }

  /**
   * Runs after the paid settlement survived fulfillment planning. True means the relay must
   * apply the same decision because a concurrent checkout holds the reseller row.
   */
  async orderSettled(
    scope: TenantContext,
    order: OrderRecord,
    now: Date,
    tx: TransactionScope,
    skipLocked = true,
  ): Promise<boolean> {
    if (
      order.state !== 'PAID' ||
      order.totals.total.amountMinor <= 0n ||
      !SALE_ORDER_ORIGINS.includes(order.origin) ||
      !SALE_ORDER_PURPOSES.includes(order.purpose)
    )
      return false;
    if ((await this.deps.resellers.findTerms(scope, order.id, tx)) === null) return false;
    const standing = await this.deps.repository.lockActive(scope, order.customerId, tx, skipLocked);
    if (standing === null)
      return skipLocked && this.deps.repository.hasRankedStanding(scope, order.customerId, tx);
    const settledAt = order.settledAt;
    if (settledAt === null || standing.assignedAt > settledAt) return false;
    const tiers = (await this.deps.repository.shareRankedTiers(scope, tx)).filter(
      (tier) => tier.changedAt <= settledAt,
    );
    const current = tiers.find((tier) => tier.id === standing.tierId);
    if (current === undefined) return false;
    const actor = this.actor();
    await this.deps.guard.check(scope, actor, 'maintenance.run', tx);
    if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) return false;

    const presentation = await this.deps.resellers.presentationOf(scope, tx);
    const running = this.deps.periods.month('THIS_MONTH', settledAt, presentation);
    if (standing.evaluatedThrough !== null && standing.evaluatedThrough > running.end) return false;
    const previous = this.deps.periods.month('PREVIOUS_MONTH', settledAt, presentation);
    let next = current;
    let evaluatedThrough = standing.evaluatedThrough;
    let closedSales: SalesByCurrency | null = null;
    if (isDue(standing, current, previous)) {
      closedSales = await this.customerSales(scope, standing.customerId, previous, tx);
      next = monthEndTier(tiers, current, closedSales);
      evaluatedThrough = previous.end;
    }
    const sales = await this.customerSales(
      scope,
      standing.customerId,
      { start: promotionCountsFrom(standing.assignedAt, running.start), end: running.end },
      tx,
    );
    const promoted = earnedTier(tiers, next, sales, order.totals.currency);

    if (closedSales !== null) {
      await this.record(scope, actor, standing, current, next, previous, closedSales, null, tx);
    }
    if (promoted.id !== next.id) {
      await this.record(scope, actor, standing, next, promoted, running, sales, order.id, tx);
    }
    if (evaluatedThrough !== standing.evaluatedThrough || promoted.id !== current.id) {
      await this.deps.repository.apply(scope, standing, promoted.id, evaluatedThrough, now, tx);
    }
    return false;
  }

  async runOnce(scope: TenantContext): Promise<number> {
    const actor = this.actor();
    let evaluated = 0;
    for (let batch = 0; batch < EVALUATION_BATCHES_PER_PASS; batch += 1) {
      const processed = await this.evaluateBatch(scope, actor);
      evaluated += processed;
      if (processed < EVALUATION_BATCH_SIZE) break;
    }
    return evaluated + (await this.catchUp(scope, actor));
  }

  /**
   * W03: the promotions no settlement will make.
   *
   * A qualifying order promotes as it settles, judged by the thresholds of that moment. A
   * threshold or rank saved LATER in the month has nobody to judge it until the reseller buys
   * again, which may be never. So each pass asks the same question of the running month: the
   * same sales definition, the same tiers, and only sales since the tier was last assigned by
   * hand. A closed month is never reopened here; `evaluateBatch` owns those, and a standing it
   * has not finished with waits for it.
   *
   * The candidates come from one read; each promotion is its own short transaction that locks
   * the reseller and decides again, so a second replica, a settlement or an administrator that
   * got there first simply leaves nothing to do.
   */
  private async catchUp(scope: TenantContext, actor: ActorContext): Promise<number> {
    const candidates = await this.deps.uow.run(scope, async (tx) => {
      await this.deps.guard.check(scope, actor, 'maintenance.run', tx);
      if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) return [];
      const ranked = rankedOf(await this.deps.repository.readTiers(scope, tx));
      const [lowest] = ranked;
      if (lowest === undefined || ranked.length < 2) return [];
      const month = await this.runningMonth(scope, tx);
      const sales = await this.deps.sales.resellerSalesIn(
        scope,
        { from: month.start, to: month.end },
        tx,
      );
      // Enough for the SECOND rank in some currency: nobody below that can be promoted.
      return [...sales]
        .filter(([, sold]) => earnedTier(ranked, lowest, sold) !== lowest)
        .map(([customerId]) => customerId);
    });
    let promoted = 0;
    for (const customerId of candidates) {
      if (await this.promoteCaughtUp(scope, actor, customerId)) promoted += 1;
    }
    return promoted;
  }

  private promoteCaughtUp(
    scope: TenantContext,
    actor: ActorContext,
    customerId: string,
  ): Promise<boolean> {
    return this.deps.uow.run(scope, async (tx) => {
      await this.deps.guard.check(scope, actor, 'maintenance.run', tx);
      if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) return false;
      const standing = await this.deps.repository.lockActive(scope, customerId, tx, true);
      if (standing === null) return false;
      const tiers = await this.deps.repository.shareRankedTiers(scope, tx);
      const current = tiers.find((tier) => tier.id === standing.tierId);
      if (current === undefined) return false;
      const now = this.deps.clock.now();
      const presentation = await this.deps.resellers.presentationOf(scope, tx);
      if (isDue(standing, current, this.deps.periods.month('PREVIOUS_MONTH', now, presentation)))
        return false;
      const month = this.deps.periods.month('THIS_MONTH', now, presentation);
      const sales = await this.customerSales(
        scope,
        customerId,
        { start: promotionCountsFrom(standing.assignedAt, month.start), end: month.end },
        tx,
      );
      const next = earnedTier(tiers, current, sales);
      if (next.id === current.id) return false;
      await this.deps.repository.apply(
        scope,
        standing,
        next.id,
        standing.evaluatedThrough,
        now,
        tx,
      );
      await this.record(scope, actor, standing, current, next, month, sales, null, tx, true);
      return true;
    });
  }

  /** The Web Admin's diagnosis. Sales are shown, so `orders.view` is required beside it. */
  async explain(
    scope: TenantContext,
    actor: ActorContext,
    customerId: string,
  ): Promise<ResellerPromotionStanding> {
    await this.deps.guard.check(scope, actor, 'resellers.view');
    await this.deps.guard.check(scope, actor, 'orders.view');
    const standing = await this.standingOf(scope, customerId);
    if (standing === null) {
      throw errors.notFound(COMMERCE_ERROR_CODES.RESELLER_NOT_FOUND, 'Not a reseller.');
    }
    return standing;
  }

  /**
   * One reseller's standing, for a caller that has already authorized itself: the diagnosis
   * above and the reseller's own dashboard. It writes nothing and locks nothing.
   */
  async standingOf(
    scope: TenantContext,
    customerId: string,
  ): Promise<ResellerPromotionStanding | null> {
    const tenant: TenantContext = { tenantId: scope.tenantId, botInstanceId: null };
    return this.deps.uow.run(tenant, async (tx) => {
      const standing = await this.deps.repository.readStanding(tenant, customerId, tx);
      if (standing === null) return null;
      const all = await this.deps.repository.readTiers(tenant, tx);
      const ranked = rankedOf(all);
      const own = all.find((tier) => tier.id === standing.tierId);
      if (own === undefined) return null;
      const current = ranked.find((tier) => tier.id === standing.tierId);
      const now = this.deps.clock.now();
      const presentation = await this.deps.resellers.presentationOf(tenant, tx);
      const month = this.deps.periods.month('THIS_MONTH', now, presentation);
      const previous = this.deps.periods.month('PREVIOUS_MONTH', now, presentation);
      const countedFrom = promotionCountsFrom(standing.assignedAt, month.start);
      const whole = await this.customerSales(tenant, customerId, month, tx);
      const counted = await this.customerSales(
        tenant,
        customerId,
        { start: countedFrom, end: month.end },
        tx,
      );
      const next =
        current === undefined ? undefined : ranked.find((tier) => tier.rank > current.rank);
      const currency = next?.minimum.currency;
      const inNext = (sales: SalesByCurrency) =>
        currency === undefined ? null : money(sales.get(currency) ?? 0n, currency);
      const achieved = inNext(counted);
      return {
        customerId: standing.customerId,
        status: standing.status,
        state: promotionState({
          status: standing.status,
          tiers: ranked,
          current,
          monthPending: current !== undefined && isDue(standing, current, previous),
          counted,
          month: whole,
        }),
        tier: { id: own.id, name: own.name, rank: own.rank, threshold: own.minimum },
        next:
          next === undefined
            ? null
            : { id: next.id, name: next.name, rank: next.rank, threshold: next.minimum },
        achieved,
        remaining:
          next === undefined || achieved === null
            ? null
            : money(
                next.minimum.amountMinor > achieved.amountMinor
                  ? next.minimum.amountMinor - achieved.amountMinor
                  : 0n,
                next.minimum.currency,
              ),
        monthAchieved: inNext(whole),
        otherCurrencySales: [...whole]
          .filter(([key, amount]) => key !== currency && amount > 0n)
          .map(([key, amount]) => money(amount, key)),
        periodStart: month.start,
        periodEnd: month.end,
        countedFrom,
        assignedAt: standing.assignedAt,
        evaluatedThrough: standing.evaluatedThrough,
        unrankedTiers: all
          .filter((tier) => tier.rank === null)
          .map(({ id, name }) => ({ id, name })),
        mixedCurrencies: new Set(ranked.map((tier) => tier.minimum.currency)).size > 1,
      };
    });
  }

  private async runningMonth(scope: TenantContext, tx: TransactionScope): Promise<MonthlyPeriod> {
    const presentation = await this.deps.resellers.presentationOf(scope, tx);
    return this.deps.periods.month('THIS_MONTH', this.deps.clock.now(), presentation);
  }

  private evaluateBatch(scope: TenantContext, actor: ActorContext): Promise<number> {
    return this.deps.uow.run(scope, async (tx) => {
      await this.deps.guard.check(scope, actor, 'maintenance.run', tx);
      if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) return 0;
      const now = this.deps.clock.now();
      const presentation = await this.deps.resellers.presentationOf(scope, tx);
      const month = this.deps.periods.month('PREVIOUS_MONTH', now, presentation);
      const due = await this.deps.repository.lockDue(scope, month, EVALUATION_BATCH_SIZE, tx);
      if (due.length === 0) return 0;
      const tiers = await this.deps.repository.shareRankedTiers(scope, tx);
      const sales = await this.deps.sales.resellerSalesIn(
        scope,
        { from: month.start, to: month.end },
        tx,
      );
      for (const standing of due) {
        const current = tiers.find((tier) => tier.id === standing.tierId);
        if (current === undefined || !isDue(standing, current, month)) continue;
        const sold = sales.get(standing.customerId) ?? NO_SALES;
        const next = monthEndTier(tiers, current, sold);
        await this.deps.repository.apply(scope, standing, next.id, month.end, now, tx);
        await this.record(scope, actor, standing, current, next, month, sold, null, tx);
      }
      return due.length;
    });
  }

  private async customerSales(
    scope: TenantContext,
    customerId: string,
    period: Pick<MonthlyPeriod, 'start' | 'end'>,
    tx: TransactionScope,
  ): Promise<SalesByCurrency> {
    const rows = await this.deps.sales.resellerSalesOf(
      scope,
      customerId,
      { from: period.start, to: period.end },
      tx,
    );
    return new Map(rows.map(({ currency, amount }) => [currency, amount]));
  }

  private actor(): ActorContext {
    return systemJobActor('reseller-tier-progression', this.deps.ids.uuid() as CorrelationId);
  }

  private async record(
    scope: TenantContext,
    actor: ActorContext,
    standing: ResellerTierStanding,
    from: RankedResellerTier,
    to: RankedResellerTier,
    period: MonthlyPeriod,
    sales: SalesByCurrency,
    orderId: string | null,
    tx: TransactionScope,
    /** Earned without an order of its own: `catchUp`. */
    earned: boolean = orderId !== null,
  ): Promise<void> {
    const goal = (earned ? to : from).minimum;
    await this.deps.audit.record(
      scope,
      actor,
      {
        action: earned ? 'reseller.tier_earned' : 'reseller.tier_month_evaluated',
        entityType: 'Customer',
        entityId: standing.customerId,
        before: { tierId: from.id, rank: from.rank },
        after: {
          tierId: to.id,
          rank: to.rank,
          orderId,
          periodStart: period.start.toISOString(),
          periodEnd: period.end.toISOString(),
          currency: goal.currency,
          achievedMinor: (sales.get(goal.currency) ?? 0n).toString(),
          targetMinor: goal.amountMinor.toString(),
        },
        reason: !earned
          ? 'monthly reseller sales evaluation'
          : orderId === null
            ? 'reseller sales had already reached a tier threshold'
            : 'reseller sales reached a tier threshold',
        result: 'SUCCESS',
      },
      tx,
    );
    if (from.id !== to.id) {
      await this.deps.outbox.write(tx, actor, {
        eventType: 'ResellerStandingChanged',
        aggregateType: 'Customer',
        aggregateId: standing.customerId,
        payload: {
          customerId: standing.customerId,
          change: 'TIER_CHANGED',
          fromStatus: 'ACTIVE',
          toStatus: 'ACTIVE',
          fromTierName: from.name,
          toTierName: to.name,
        },
      });
    }
  }
}
