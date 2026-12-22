import type {
  LuckyWheelBudget,
  LuckyWheelCountUsage,
  LuckyWheelMoneyUsage,
  LuckyWheelPauseReason,
  LuckyWheelPrize,
} from '@nexa/contracts';

/** Won rewards of one prize in one span: not yet known to be given, given, and given back. */
export interface Held<Amount> {
  readonly reserved: Amount;
  readonly delivered: Amount;
  readonly released: Amount;
}

export interface WheelUsage {
  readonly prizes: ReadonlyMap<
    string,
    {
      readonly total: Held<number>;
      readonly today: Held<number>;
      readonly month: Held<number>;
    }
  >;
  /** Money of the currency asked about, and only that one. */
  readonly today: Held<bigint>;
  readonly month: Held<bigint>;
  /** Rewards of this month in neither: no value was ever given, or it is in another currency. */
  readonly unvaluedThisMonth: number;
}

export const NOTHING_HELD: Held<number> = { reserved: 0, delivered: 0, released: 0 };
export const NOTHING_SPENT: Held<bigint> = { reserved: 0n, delivered: 0n, released: 0n };

/** What a prize costs the shop in `currency`; null when nobody has said, never zero instead. */
export function prizeValue(prize: LuckyWheelPrize, currency: string): bigint | null {
  if (prize.kind === 'NONE') return 0n;
  const value = prize.kind === 'WALLET' ? prize : prize.accountingValue;
  return value?.currency === currency ? BigInt(value.amountMinor) : null;
}

export function hasLimits(prize: LuckyWheelPrize): boolean {
  return (
    prize.kind !== 'NONE' &&
    (prize.quota !== undefined ||
      prize.dailyQuota !== undefined ||
      prize.monthlyQuota !== undefined)
  );
}

const taken = (held: Held<number>) => held.reserved + held.delivered;
const spent = (held: Held<bigint>) => held.reserved + held.delivered;

/** What stops ONE more of this prize, or null when it can be promised. */
export function refusalFor(
  prize: LuckyWheelPrize,
  budget: LuckyWheelBudget | null,
  usage: WheelUsage,
): LuckyWheelPauseReason | null {
  if (prize.kind === 'NONE') return null;
  const own = usage.prizes.get(prize.id);
  const full = (limit: number | undefined, held: Held<number> | undefined) =>
    limit !== undefined && taken(held ?? NOTHING_HELD) >= limit;
  if (full(prize.quota, own?.total)) return 'PRIZE_QUOTA';
  if (full(prize.dailyQuota, own?.today)) return 'PRIZE_DAILY_QUOTA';
  if (full(prize.monthlyQuota, own?.month)) return 'PRIZE_MONTHLY_QUOTA';
  if (budget === null) return null;
  const value = prizeValue(prize, budget.currency);
  if (value === null) return 'VALUE_MISSING';
  const over = (limit: string | null, held: Held<bigint>) =>
    limit !== null && spent(held) + value > BigInt(limit);
  if (over(budget.dailyMinor, usage.today)) return 'DAILY_BUDGET';
  if (over(budget.monthlyMinor, usage.month)) return 'MONTHLY_BUDGET';
  return null;
}

/**
 * Every prize that could be drawn and could not be given. One of them pauses the whole table: the
 * published odds are a promise, and drawing around a prize would quietly change them.
 */
export function pausedPrizes(
  published: readonly LuckyWheelPrize[],
  budget: LuckyWheelBudget | null,
  usage: WheelUsage,
): { prizeId: string; reason: LuckyWheelPauseReason }[] {
  return published.flatMap((prize) => {
    const reason = prize.chanceBps > 0 ? refusalFor(prize, budget, usage) : null;
    return reason === null ? [] : [{ prizeId: prize.id, reason }];
  });
}

export function countUsageOf(held: Held<number>, limit: number | undefined): LuckyWheelCountUsage {
  return {
    ...held,
    limit: limit ?? null,
    remaining: limit === undefined ? null : Math.max(0, limit - taken(held)),
  };
}

export function moneyUsageOf(held: Held<bigint>, limit: string | null): LuckyWheelMoneyUsage {
  const left = limit === null ? null : BigInt(limit) - spent(held);
  return {
    limit,
    reserved: held.reserved.toString(),
    delivered: held.delivered.toString(),
    released: held.released.toString(),
    remaining: left === null ? null : (left < 0n ? 0n : left).toString(),
  };
}
