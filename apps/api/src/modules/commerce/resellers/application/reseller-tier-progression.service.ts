import {
  EVENT_PAYLOAD_SCHEMAS,
  SALE_ORDER_ORIGINS,
  SALE_ORDER_PURPOSES,
  isSystemContext,
  systemJobActor,
  type ActorContext,
  type AuditWriter,
  type Clock,
  type CorrelationId,
  type CurrencyCode,
  type DomainEvent,
  type IdGenerator,
  type OrderId,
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
  type RankedResellerTier,
} from '../domain/reseller-tier-progression.js';
import type { ResellerRepository } from './ports.js';

export interface ResellerTierStanding {
  readonly customerId: string;
  readonly tierId: string;
  readonly assignedAt: Date;
  readonly evaluatedThrough: Date | null;
}

export interface ResellerTierProgressionRepository {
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
    const sales = await this.customerSales(scope, standing.customerId, running, tx);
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
    return evaluated;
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
    period: MonthlyPeriod,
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
  ): Promise<void> {
    const goal = (orderId === null ? from : to).minimum;
    await this.deps.audit.record(
      scope,
      actor,
      {
        action: orderId === null ? 'reseller.tier_month_evaluated' : 'reseller.tier_earned',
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
        reason:
          orderId === null
            ? 'monthly reseller sales evaluation'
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
