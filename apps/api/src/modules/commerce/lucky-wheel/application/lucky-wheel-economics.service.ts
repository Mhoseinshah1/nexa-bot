import {
  type ActorContext,
  type LuckyWheelEconomics,
  type LuckyWheelPauseReason,
  type SalesCurrencyCode,
  type TenantContext,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import type { SettingsResolver } from '../../../control/settings/application/settings-resolver.js';
import type { PermissionGuard } from '../../../platform/access/application/permission-guard.js';
import { SALES_CURRENCY_KEY } from '../../payments/application/sales-currency-change.guard.js';
import {
  NOTHING_HELD,
  countUsageOf,
  hasLimits,
  moneyUsageOf,
  pausedPrizes,
  refusalFor,
} from '../domain/economics.js';
import { DEFAULT_WHEEL } from './lucky-wheel-admin.service.js';
import type { LiveWheelAward, WheelConfigRecord, WheelStore } from './ports.js';

/** Every read that decides whether a reward may be promised takes this first. */
export const WHEEL_ECONOMICS_LOCK = 'economics';

/**
 * W04: what the wheel may still promise.
 *
 * There is no second ledger. A won award IS its reservation: it holds its prize's quota and its
 * value from the spin on, in the day and the month of the spin, until it is delivered (spent) or a
 * confirmed non-delivery gives it back. A retry is the same award, so it reserves nothing again.
 */
export class LuckyWheelEconomicsService {
  constructor(
    private readonly deps: {
      readonly store: WheelStore;
      readonly guard: PermissionGuard;
      readonly settings: Pick<SettingsResolver, 'valueOf'>;
      readonly clock: { now(): Date };
    },
  ) {}

  /** The prizes that stop the table now. With `tx`, locked until it ends; without, a look. */
  async paused(
    scope: TenantContext,
    config: WheelConfigRecord,
    tx?: TransactionScope,
  ): Promise<{ prizeId: string; reason: LuckyWheelPauseReason }[]> {
    if (config.budget === null && !config.published.some(hasLimits)) return [];
    if (tx !== undefined) await this.deps.store.lock(scope, WHEEL_ECONOMICS_LOCK, tx);
    const now = this.deps.clock.now();
    const usage = await this.deps.store.usage(
      scope,
      await this.deps.store.periodsAt(scope, now, tx),
      config.budget?.currency ?? null,
      config.published,
      tx,
    );
    return pausedPrizes(config.published, config.budget, usage);
  }

  /**
   * Room for a reward won before the wheel paused instead: such an award was recorded over its
   * quota and holds nothing yet. Judged by the limits published NOW, since raising them is how the
   * owner puts it right, in the day and month it was won in. The caller holds the lock.
   */
  async hasRoom(scope: TenantContext, award: LiveWheelAward, tx: TransactionScope) {
    const config = await this.deps.store.config(scope, tx, 'share');
    const published = config?.published.find(({ id }) => id === award.prize.id);
    const usage = await this.deps.store.usage(
      scope,
      await this.deps.store.periodsAt(scope, award.createdAt, tx),
      config?.budget?.currency ?? null,
      [award.prize],
      tx,
    );
    const limits = published ?? award.prize;
    return refusalFor(limits, config?.budget ?? null, usage) === null;
  }

  async report(scope: TenantContext, actor: ActorContext): Promise<LuckyWheelEconomics> {
    await this.deps.guard.check(scope, actor, 'settings.view');
    const { store, settings, clock } = this.deps;
    const config = (await store.config(scope)) ?? DEFAULT_WHEEL;
    const periods = await store.periodsAt(scope, clock.now());
    const currency =
      config.budget?.currency ??
      (await settings.valueOf<SalesCurrencyCode>(scope, SALES_CURRENCY_KEY));
    const usage = await store.usage(scope, periods, currency, config.published);
    return {
      dayStart: periods.dayStart.toISOString(),
      monthStart: periods.monthStart.toISOString(),
      currency,
      today: moneyUsageOf(usage.today, config.budget?.dailyMinor ?? null),
      month: moneyUsageOf(usage.month, config.budget?.monthlyMinor ?? null),
      unvaluedThisMonth: usage.unvaluedThisMonth,
      prizes: config.published.flatMap((prize) => {
        if (prize.kind === 'NONE') return [];
        const own = usage.prizes.get(prize.id);
        return [
          {
            prizeId: prize.id,
            total: countUsageOf(own?.total ?? NOTHING_HELD, prize.quota),
            today: countUsageOf(own?.today ?? NOTHING_HELD, prize.dailyQuota),
            month: countUsageOf(own?.month ?? NOTHING_HELD, prize.monthlyQuota),
          },
        ];
      }),
      paused: pausedPrizes(config.published, config.budget, usage),
    };
  }
}
