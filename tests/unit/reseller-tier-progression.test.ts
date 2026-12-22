import { describe, expect, it } from 'vitest';
import { money, type CurrencyCode } from '@nexa/contracts';
import {
  earnedTier,
  monthEndTier,
  promotionCountsFrom,
  promotionState,
  type RankedResellerTier,
} from '../../apps/api/src/modules/commerce/resellers/domain/reseller-tier-progression';

function level(
  rank: number,
  threshold: bigint,
  currency: CurrencyCode = 'IRT',
): RankedResellerTier {
  return {
    id: String(rank),
    name: String(rank),
    rank,
    minimum: money(threshold, currency),
    changedAt: new Date('2026-10-01T00:00:00Z'),
  };
}

describe('reseller tier progression', () => {
  const lower = level(1, 1_000_000n);
  const middle = level(2, 5_000_000n);
  const upper = level(3, 10_000_000n);
  const levels = [lower, middle, upper];

  it('uses only settled sales in the threshold currency and includes the exact threshold', () => {
    expect(earnedTier(levels, lower, new Map([['IRT', 5_000_000n]]), 'IRT')).toBe(middle);
    expect(
      earnedTier(
        levels,
        lower,
        new Map([
          ['IRT', 4_999_999n],
          ['IRR', 10_000n],
        ]),
        'IRT',
      ),
    ).toBe(lower);
    expect(
      earnedTier(
        levels,
        lower,
        new Map([
          ['IRT', 10_000_000n],
          ['IRR', 10_000n],
        ]),
        'IRR',
      ),
    ).toBe(lower);
    expect(earnedTier(levels, lower, new Map([['IRT', 10_000_000n]]), 'IRT')).toBe(upper);
  });

  it('retains the tier at its threshold and otherwise moves only one step, retaining the lowest', () => {
    expect(monthEndTier(levels, upper, new Map([['IRT', 10_000_000n]]))).toBe(upper);
    expect(monthEndTier(levels, upper, new Map())).toBe(middle);
    expect(monthEndTier(levels, middle, new Map())).toBe(lower);
    expect(monthEndTier(levels, lower, new Map())).toBe(lower);
  });

  it('W03: counts a promotion from the month’s start or the last manual assignment, whichever is later', () => {
    const start = new Date('2026-12-01T00:00:00Z');
    expect(promotionCountsFrom(new Date('2026-11-20T00:00:00Z'), start)).toBe(start);
    const assigned = new Date('2026-12-05T00:00:00Z');
    expect(promotionCountsFrom(assigned, start)).toBe(assigned);
  });

  it('W03: gives exactly one reason, in a fixed order', () => {
    const enough = new Map([['IRT', 5_000_000n]] as const);
    const none = new Map<CurrencyCode, bigint>();
    const ask = (over: Partial<Parameters<typeof promotionState>[0]>) =>
      promotionState({
        status: 'ACTIVE',
        tiers: levels,
        current: lower,
        monthPending: false,
        counted: none,
        month: none,
        ...over,
      });
    expect(ask({ status: 'SUSPENDED', counted: enough })).toBe('NOT_ACTIVE');
    expect(ask({ current: undefined, counted: enough })).toBe('TIER_UNRANKED');
    expect(ask({ current: upper })).toBe('HIGHEST_TIER');
    expect(ask({ monthPending: true, counted: enough })).toBe('MONTH_EVALUATION_PENDING');
    expect(ask({ counted: enough, month: enough })).toBe('PROMOTION_DUE');
    expect(ask({ month: enough })).toBe('SALES_BEFORE_ASSIGNMENT');
    expect(ask({ month: new Map([['IRR', 5_000_000n]]) })).toBe('SALES_IN_OTHER_CURRENCY');
    expect(ask({})).toBe('BELOW_THRESHOLD');
  });
});
