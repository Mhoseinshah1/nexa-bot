import { expect, it } from 'vitest';
import {
  profitStatement,
  profitTimelines,
  type ProfitSaleRow,
  type ProfitFacts,
} from '../../apps/api/src/modules/commerce/reporting/application/profit-statement';

function sale(bucket: number, id: string, price: bigint): ProfitSaleRow {
  return {
    bucket,
    section: 'VPN',
    currency: 'IRT',
    itemKey: id,
    title: id,
    categoryKey: null,
    category: null,
    orders: 1,
    listed: price,
    discounts: 3n,
    paidWithoutCost: 0n,
    cost: 12n,
    estimatedCost: 12n,
    fees: -2n,
    actual: 0,
    estimated: 1,
    missing: 0,
    withoutFee: 0,
  };
}

it('indexes a large timeline once and does not consult the source again for any bucket', () => {
  let reads = 0;
  const facts = {
    sales: Array.from({ length: 3000 }, (_, i) => ({
      ...sale(i % 90, String(i % 12), 100n),
      get bucket() {
        reads++;
        return i % 90;
      },
    })),
    refunds: [],
    credits: [],
    expenses: [],
  };
  const page = profitStatement(facts, 'IRT', 'ALL');
  const before = reads;
  expect(
    Array.from({ length: 90 }, (_, i) => page.lines(i).orders).reduce((a, b) => a + b, 0),
  ).toBe(3000);
  expect(reads).toBe(before);
  expect(page.lines(99).orders).toBe(0);
});

it('keeps stable latest titles, exact ordering and export totals even for unpriced and shared facts', () => {
  const large = 90071992547409930n;
  const item = sale(0, 'first', large);
  const recent = { ...sale(2, 'first', 100n), title: 'latest' };
  const digital = {
    ...sale(1, 'other', 99n),
    section: 'DIGITAL' as const,
    currency: 'USD' as const,
    cost: 0n,
    estimatedCost: 0n,
    paidWithoutCost: 96n,
    missing: 1,
    estimated: 0,
    withoutFee: 1,
  };
  const facts: ProfitFacts = {
    sales: [item, recent, sale(0, 'second', large + 84n), digital],
    refunds: [{ ...digital, amount: 7n, amountWithoutCost: 7n }],
    credits: [
      { bucket: 1, currency: 'IRT', item: null, kind: 'REWARD', amount: 8n },
      { bucket: 2, currency: 'IRT', item: recent, kind: 'COMMISSION', amount: 4n },
      { bucket: 1, currency: 'USD', item: null, kind: 'UNCLASSIFIED', amount: 6n },
    ],
    expenses: [{ bucket: 0, scope: 'SHARED', currency: 'IRT', amount: 2n, category: 'OTHER' }],
    gifts: [{ ...item, amount: 0n, unknown: 1 }],
  };
  const timelines = profitTimelines(facts);
  expect(timelines.currencies).toEqual(['IRT', 'USD']);
  for (const currency of timelines.currencies) {
    for (const section of ['ALL', 'VPN', 'DIGITAL'] as const) {
      const page = profitStatement(facts, currency, section);
      const limited = profitStatement(facts, currency, section, 1);
      expect(limited.totals).toEqual(page.totals);
      for (const field of ['products', 'categories', 'audiences'] as const)
        expect(limited[field]).toEqual(page[field].slice(0, 1));
      for (let i = 0; i < 4; i++)
        expect(timelines.lines(currency, section, i)).toEqual(page.lines(i));
    }
  }
  const vpn = profitStatement(facts, 'IRT', 'VPN', 1);
  expect(vpn.products[0]?.title).toBe('latest');
  expect(vpn.quality.trafficGiftsWithoutCost).toBe(1);
  expect(vpn.sharedCosts).toBe('10');
  expect(vpn.totals.commission).toBe('4');
  const usd = profitStatement(facts, 'USD', 'DIGITAL');
  expect(usd.quality.missing).toBe(1);
  expect(usd.unclassifiedCredit).toBe('6');
  expect(usd.totals.revenueWithoutCost).toBe('89');
});
