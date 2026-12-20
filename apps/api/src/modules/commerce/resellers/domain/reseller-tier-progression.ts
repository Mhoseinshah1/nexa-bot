import type { CurrencyCode, Money } from '@nexa/contracts';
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

export function earnedTier(
  tiers: readonly RankedResellerTier[],
  current: RankedResellerTier,
  sales: SalesByCurrency,
  purchaseCurrency: CurrencyCode,
): RankedResellerTier {
  return (
    tiers.findLast(
      (tier) =>
        tier.rank > current.rank &&
        tier.minimum.currency === purchaseCurrency &&
        achieved(tier, sales),
    ) ?? current
  );
}
