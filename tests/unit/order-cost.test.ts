import { describe, expect, it } from 'vitest';
import type { FxQuote } from '@nexa/contracts';
import {
  amountFor,
  convert,
  effectiveCosts,
  measures,
  statusOf,
} from '../../apps/api/src/modules/commerce/costs/domain/cost.js';

const GIB = 1024n ** 3n;
const quote = {
  baseAsset: 'USDT',
  quoteCurrency: 'IRT',
  rate: { mantissa: 1_234_567n, scale: 1 },
  source: 'nobitex',
  fetchedAt: new Date('2026-12-20T08:00:00Z'),
  quoteId: 'q-1',
} as unknown as FxQuote;

describe('the cost of what an order sold', () => {
  it('measures by the order, its traffic or its days, and never rounds a cost down', () => {
    const sold = { trafficBytes: GIB + 1n, days: 30 };
    expect(amountFor('PER_ORDER', 700n, sold)).toBe(700n);
    expect(amountFor('PER_GB', 700n, sold)).toBe(701n);
    expect(amountFor('PER_DAY', 700n, sold)).toBe(21_000n);
    expect(amountFor('PER_GB', 0n, sold)).toBe(0n);
  });

  it('says nothing about unlimited traffic or time priced by the unit', () => {
    for (const none of [0n, null]) {
      expect(amountFor('PER_GB', 700n, { trafficBytes: none, days: 30 })).toBeNull();
    }
    expect(amountFor('PER_DAY', 700n, { trafficBytes: GIB, days: 0 })).toBeNull();
  });

  it('does not buy the service again when more traffic or time is sold on it', () => {
    expect(['PER_ORDER', 'PER_GB', 'PER_DAY'].map((b) => measures(b as never, 'RENEW'))).toEqual([
      true,
      true,
      true,
    ]);
    expect(measures('PER_ORDER', 'ADD_TRAFFIC')).toBe(false);
    expect(measures('PER_GB', 'ADD_TRAFFIC')).toBe(true);
    expect(measures('PER_GB', 'ADD_TIME')).toBe(false);
    expect(measures('PER_DAY', 'ADD_TIME')).toBe(true);
    expect(measures('PER_GB', 'ADD_DEVICES')).toBe(false);
  });

  it('converts exactly, by the stored rate, or not at all', () => {
    expect(convert(15n, 'IRT', 'IRT', null)).toEqual({ amount: 15n, fx: null });
    expect(convert(15n, 'IRT', 'IRR', null).amount).toBe(150n);
    expect(convert(151n, 'IRR', 'IRT', null)).toMatchObject({
      amount: 16n,
      fx: { source: 'UNIT', mantissa: '1', scale: 1 },
    });
    // 2.5 USDT at 123456.7 toman.
    expect(convert(2_500_000n, 'USDT', 'IRT', quote)).toMatchObject({
      amount: 308_642n,
      fx: { quoteId: 'q-1', mantissa: '1234567', scale: 1, fetchedAt: '2026-12-20T08:00:00.000Z' },
    });
    for (const nothing of [
      convert(1n, 'USDT', 'IRT', null),
      convert(1n, 'USD', 'IRT', quote),
      convert(1n, 'USDT', 'IRR', quote),
    ]) {
      expect(nothing).toEqual({ amount: null, fx: null });
    }
  });

  it('calls an order without a statement unknown, never free', () => {
    expect(statusOf([])).toBe('UNKNOWN');
    expect(statusOf([{ converted: 0n }])).toBe('RECORDED');
    expect(statusOf([{ converted: 5n }, { converted: null }])).toBe('PARTIAL');
  });

  it('puts what was charged in place of what was stated, per component, and never adds the two', () => {
    const lines = [
      { component: 'PROCUREMENT' as const, converted: 100n },
      { component: 'PROVIDER' as const, converted: 30n },
    ];
    const charge = (component: 'PROCUREMENT' | 'PAYMENT_FEE', amount: bigint | null) => ({
      component,
      amount,
      converted: amount,
    });
    expect(
      effectiveCosts(lines, [
        charge('PROCUREMENT', 80n),
        charge('PROCUREMENT', 15n),
        charge('PAYMENT_FEE', 4n),
      ]),
    ).toEqual([
      { component: 'PAYMENT_FEE', basis: 'ACTUAL', converted: 4n },
      { component: 'PROCUREMENT', basis: 'ACTUAL', converted: 95n },
      { component: 'PROVIDER', basis: 'ESTIMATE', converted: 30n },
    ]);
    // A withdrawn charge leaves the statement standing.
    expect(effectiveCosts(lines, [charge('PROCUREMENT', null)])[0]).toEqual({
      component: 'PROCUREMENT',
      basis: 'ESTIMATE',
      converted: 100n,
    });
  });
});
