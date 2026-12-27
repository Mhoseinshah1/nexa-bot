import { describe, expect, it } from 'vitest';
import { customerPurchaseFilterSchema, customerListQuerySchema } from '@nexa/contracts';

const base = {
  from: null,
  before: null,
  minCount: null,
  maxCount: null,
  currency: null,
  minMinor: null,
  maxMinor: null,
};

describe('explicit customer purchase filter', () => {
  it('accepts explicit zero counts and a currency-bound minor-unit range', () => {
    const filter = { ...base, minCount: 0, currency: 'IRT', minMinor: '0', maxMinor: '100' };
    expect(customerPurchaseFilterSchema.parse(filter)).toEqual(filter);
    expect(
      customerListQuerySchema.parse({ purchaseFilter: JSON.stringify(filter) }).purchaseFilter,
    ).toEqual(filter);
  });
  it('refuses empty, malformed and contradictory bounds', () => {
    for (const filter of [
      base,
      { ...base, minMinor: '1' },
      { ...base, currency: 'IRT', minMinor: 'x' },
      { ...base, currency: 'IRT', minMinor: '2', maxMinor: '1' },
      { ...base, minCount: 3, maxCount: 2 },
      { ...base, from: '2026-01-02T00:00:00.000Z', before: '2026-01-01T00:00:00.000Z' },
    ]) {
      expect(customerPurchaseFilterSchema.safeParse(filter).success).toBe(false);
    }
    expect(customerListQuerySchema.safeParse({ purchaseFilter: '{' }).success).toBe(false);
  });
});
