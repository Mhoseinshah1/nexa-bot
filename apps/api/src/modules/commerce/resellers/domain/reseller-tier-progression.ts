import type { CurrencyCode, Money, ResellerPromotionState, ResellerStatus } from '@nexa/contracts';
import type { SalesByCurrency } from './monthly-minimum.js';

export interface RankedResellerTier {
  readonly id: string;
  readonly name: string;
  readonly rank: number;
  readonly minimum: Money;
  readonly changedAt: Date;
}

function achieved(tier: RankedResellerTier, sales: SalesByCurrency): boolean {
  return (sales.get(tier.minimum.currency) ?? 0n) >= tier.minimum.amountMinor;
}

/** Ranked tiers are ascending. A completed month may move standing down one configured rank. */
export function monthEndTier(
  tiers: readonly RankedResellerTier[],
  current: RankedResellerTier,
  sales: SalesByCurrency,
): RankedResellerTier {
  const lower = tiers.findLast((tier) => tier.rank < current.rank);
  return lower !== undefined && !achieved(current, sales) ? lower : current;
}

/**
 * The first instant whose sales count toward a promotion in the running month.
 *
 * `assignedAt` is when an administrator last chose the tier (or reactivated the reseller); an
 * automatic move never sets it. A manual change is prospective, so sales made before it can
 * never be what undoes it — not in the sweep, and not at the reseller's next small order.
 */
export function promotionCountsFrom(assignedAt: Date, monthStart: Date): Date {
  return assignedAt > monthStart ? assignedAt : monthStart;
}

/** The highest tier the sales have earned. `purchaseCurrency` narrows it to one currency. */
export function earnedTier(
  tiers: readonly RankedResellerTier[],
  current: RankedResellerTier,
  sales: SalesByCurrency,
  purchaseCurrency?: CurrencyCode,
): RankedResellerTier {
  return (
    tiers.findLast(
      (tier) =>
        tier.rank > current.rank &&
        (purchaseCurrency === undefined || tier.minimum.currency === purchaseCurrency) &&
        achieved(tier, sales),
    ) ?? current
  );
}

/** W03: the one answer to "why has this reseller not moved up?". Pure; it decides nothing. */
export function promotionState(input: {
  readonly status: ResellerStatus;
  readonly tiers: readonly RankedResellerTier[];
  readonly current: RankedResellerTier | undefined;
  readonly monthPending: boolean;
  /** Sales that count (`promotionCountsFrom`), and the whole month's. */
  readonly counted: SalesByCurrency;
  readonly month: SalesByCurrency;
}): ResellerPromotionState {
  const { status, tiers, current, counted, month } = input;
  if (status !== 'ACTIVE') return 'NOT_ACTIVE';
  if (current === undefined) return 'TIER_UNRANKED';
  const higher = tiers.filter((tier) => tier.rank > current.rank);
  if (higher.length === 0) return 'HIGHEST_TIER';
  if (input.monthPending) return 'MONTH_EVALUATION_PENDING';
  if (earnedTier(tiers, current, counted) !== current) return 'PROMOTION_DUE';
  if (earnedTier(tiers, current, month) !== current) return 'SALES_BEFORE_ASSIGNMENT';
  const soldAtAll = [...month.values()].some((amount) => amount > 0n);
  const soldInAHigherCurrency = higher.some(
    (tier) => (month.get(tier.minimum.currency) ?? 0n) > 0n,
  );
  return soldAtAll && !soldInAHigherCurrency ? 'SALES_IN_OTHER_CURRENCY' : 'BELOW_THRESHOLD';
}
