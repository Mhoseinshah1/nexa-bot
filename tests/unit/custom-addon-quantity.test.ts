import { describe, expect, it } from 'vitest';
import {
  addonQuantityAllowed,
  parseAddonQuantity,
  saveAddonRateRequestSchema,
  withAddonQuantityCap,
} from '@nexa/contracts';

describe('the amount a customer may name (W01)', () => {
  it('reads whole positive amounts in any digits and nothing else', () => {
    expect(['10', '۱۰', '١٠', ' 10 '].map(parseAddonQuantity)).toEqual([10, 10, 10, 10]);
    for (const text of ['0', '-5', '+5', '7.5', '1,000', '1e3', '10GB', '', '٫5', '9'.repeat(12)]) {
      expect(parseAddonQuantity(text), text).toBeNull();
    }
  });

  it('takes every whole amount between the bounds, whatever step an old rate stored', () => {
    const rule = { min: 5, max: 50, step: 10 };
    expect([5, 6, 11, 49, 50].every((n) => addonQuantityAllowed(rule, n))).toBe(true);
    for (const n of [0, -5, 4, 51, 5.5, Number.NaN]) {
      expect(addonQuantityAllowed(rule, n), String(n)).toBe(false);
    }
    expect(withAddonQuantityCap(rule, 30)).toMatchObject({ min: 5, max: 30 });
    expect(withAddonQuantityCap(rule, 4)).toBeNull();
  });

  it('a rate has no figure of its own: every one has to be stated', () => {
    const full = {
      kind: 'TRAFFIC',
      title: 'x',
      active: false,
      panelId: null,
      productId: null,
      unitPriceMinor: '1',
      currency: 'IRT',
      min: 1,
      max: 1,
      idempotencyKey: '12345678',
      current: null,
    };
    expect(saveAddonRateRequestSchema.safeParse(full).success).toBe(true);
    // A page loaded before the step was removed still sends one.
    expect(saveAddonRateRequestSchema.safeParse({ ...full, step: 7 }).success).toBe(true);
    for (const field of Object.keys(full)) {
      const { [field as keyof typeof full]: _gone, ...rest } = full;
      expect(saveAddonRateRequestSchema.safeParse(rest).success, field).toBe(false);
    }
  });
});
