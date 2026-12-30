import { describe, expect, it } from 'vitest';
import {
  digitalPricingRuleSchema,
  digitalCatalogCommandSchema,
  digitalVariantSchema,
  digitalPrice,
  type DigitalVariant,
  type DigitalPricingRule,
  FX_QUOTE_SIDE,
  type FxQuote,
} from '@nexa/contracts';
import {
  digitalSaleTerms,
  needsDigitalRate,
} from '../../apps/api/src/modules/commerce/digital-orders/domain/digital-sale-terms';
const now = new Date('2026-12-01T00:00:00Z');
const rule: DigitalPricingRule = {
  amount: '10.01',
  conversion: { source: 'CENTRAL', asset: 'USDT', allowStale: false },
  markupBps: '500',
  fixedMinor: '100',
  feesMinor: '10',
  minimumMinor: '0',
  roundToMinor: '100',
};
const manual: DigitalPricingRule = {
  ...rule,
  conversion: {
    source: 'MANUAL',
    asset: 'USD',
    rate: '1234.99',
    asOf: '2026-11-30T00:00:00Z',
    expiresAt: '2026-12-02T00:00:00Z',
  },
};
const tierId = '11111111-1111-4111-8111-111111111111';
const offer = { tierId, amountMinor: '500', fixedStars: '99', minQuantity: 3 };
const quote: FxQuote = {
  baseAsset: 'USDT',
  quoteCurrency: 'IRT',
  source: 'WALLEX',
  sourceAt: null,
  side: FX_QUOTE_SIDE,
  rate: { mantissa: 1000n, scale: 0 },
  quoteId: 'first',
  ageSeconds: 0,
  state: 'FRESH',
  fetchedAt: now,
  policyVersion: 3,
};
const variant = (policy: Partial<DigitalVariant['policy']>) =>
  ({
    minQuantity: 1,
    price: { amountMinor: '500000', currency: 'IRT' },
    fixedStars: '60',
    cost: null,
    policy: { termsFa: 'test', warrantyDays: null, ...policy },
  }) as DigitalVariant;
describe('exact digital pricing', () => {
  it('reads legacy tier amounts but requires a single source for every new price', () => {
    const draft = {
      ...variant({}),
      productId: tierId,
      titleFa: 'گونه',
      titleEn: null,
      durationDays: null,
      denomination: null,
      region: null,
      maxQuantity: 4,
      form: null,
      availability: { startsAt: null, endsAt: null },
      purchaseLimits: { perCustomer: null },
      fulfillmentPlan: {
        strategy: 'MANUAL',
        steps: [{ kind: 'MANUAL_ACTION', instructionsFa: 'تحویل' }],
        revealAfter: 'COMPLETION',
      },
    };
    for (const source of [{ pricing: rule }, { discountBps: '100' }]) {
      const policy = { ...draft.policy, resellerOffers: [{ ...offer, ...source }] };
      expect(digitalVariantSchema.shape.policy.safeParse(policy).success).toBe(true);
      const valid = (amountMinor: string) =>
        digitalCatalogCommandSchema.safeParse({
          action: 'CREATE_VARIANT',
          idempotencyKey: 'test',
          draft: {
            ...draft,
            policy: { ...policy, resellerOffers: [{ ...offer, ...source, amountMinor }] },
          },
        }).success;
      expect(valid('0')).toBe(true);
      expect(valid('500')).toBe(false);
    }
  });
  it('does not present a zero placeholder as a comparison or discount basis', () => {
    const v = {
      ...variant({ resellerOnly: true, resellerOffers: [{ ...offer, compareRetail: true }] }),
      price: { amountMinor: '0', currency: 'IRT' as const },
    };
    expect(digitalSaleTerms(v, tierId, now, null)).toMatchObject({
      price: { amountMinor: '500' },
      fixedStars: '99',
    });
    expect(digitalSaleTerms(v, tierId, now, null)).not.toHaveProperty('comparison');
    expect(
      digitalSaleTerms(
        {
          ...v,
          policy: {
            ...v.policy,
            resellerOffers: [{ ...offer, amountMinor: '0', discountBps: '500' }],
          },
        },
        tierId,
        now,
        null,
      ),
    ).toBeNull();
    expect(digitalSaleTerms(v, null, now, null)).toBeNull();
  });
  it('rounds once after profit and fees and enforces the floor', () => {
    expect(digitalPrice(manual, 'IRT', null, null, now)?.amountMinor).toBe('13100');
    expect(
      digitalPrice({ ...manual, minimumMinor: '13210' }, 'IRT', null, null, now)?.amountMinor,
    ).toBe('13300');
    expect(
      digitalPrice(
        {
          ...manual,
          amount: '999999999999999',
          conversion: {
            source: 'MANUAL',
            asset: 'USD',
            rate: '12345',
            asOf: '2026-11-30T00:00:00Z',
            expiresAt: '2026-12-02T00:00:00Z',
          },
        },
        'IRT',
        null,
        null,
        now,
      ),
    ).toBeNull();
  });
  it('respects USD cents, USDT micro-units and local procurement costs', () => {
    expect(
      digitalPrice(
        { ...manual, amount: null },
        'IRT',
        { currency: 'USD', amountMinor: '1001' },
        null,
        now,
      )?.amountMinor,
    ).toBe('13100');
    expect(
      digitalPrice(
        { ...manual, amount: null },
        'IRT',
        { currency: 'USDT', amountMinor: '1001' },
        null,
        now,
      ),
    ).toBeNull();
    expect(
      digitalPrice(
        { ...manual, amount: null, conversion: null },
        'IRT',
        { currency: 'IRT', amountMinor: '1000' },
        null,
        now,
      )?.amountMinor,
    ).toBe('1200');
    expect(
      digitalSaleTerms(
        {
          ...variant({ pricing: { ...rule, amount: null } }),
          cost: { currency: 'USDT', amountMinor: '10010000' },
        },
        null,
        now,
        quote,
      )?.price.amountMinor,
    ).toBe('10700');
  });
  it('rejects invalid USD central, overlapping rules, unknown tiers and expired manual rates', () => {
    expect(
      digitalPricingRuleSchema.safeParse({
        ...rule,
        conversion: { source: 'CENTRAL', asset: 'USD', allowStale: true },
      }).success,
    ).toBe(false);
    expect(digitalPrice(manual, 'IRT', null, null, new Date('2026-12-02T00:00:00Z'))).toBeNull();
    for (const offers of [[offer, offer], [{ ...offer, pricing: rule, discountBps: '100' }]])
      expect(
        digitalVariantSchema.shape.policy.safeParse({
          termsFa: 't',
          warrantyDays: null,
          resellerOffers: offers,
        }).success,
      ).toBe(false);
    const v = variant({ resellerOnly: true, resellerOffers: [offer] });
    expect(digitalSaleTerms(v, null, now, quote)).toBeNull();
    expect(digitalSaleTerms(v, 'unknown', now, quote)).toBeNull();
  });
  it('keeps a tier independent of unavailable retail quotes and respects tier stars and minimums', () => {
    const v = variant({ pricing: rule, resellerOffers: [offer] });
    expect(needsDigitalRate(v, tierId)).toBe(false);
    expect(digitalSaleTerms(v, tierId, now, null)).toMatchObject({
      tierId,
      price: { amountMinor: '500' },
      minQuantity: 3,
      fixedStars: '99',
    });
    expect(digitalSaleTerms(v, null, now, null)).toBeNull();
    expect(
      digitalSaleTerms(
        variant({ resellerOffers: [{ ...offer, pricing: manual }] }),
        tierId,
        now,
        null,
      )?.price.amountMinor,
    ).toBe('13100');
  });
  it('discounts the actual FX retail amount and uses only explicitly allowed stale quotes', () => {
    const v = variant({
      pricing: rule,
      resellerOffers: [{ ...offer, compareRetail: true, discountBps: '1000' }],
    });
    expect(digitalSaleTerms(v, tierId, now, quote)).toMatchObject({
      price: { amountMinor: '9630' },
      comparison: { amountMinor: '10700' },
    });
    const stale = { ...quote, state: 'STALE_ALLOWED' as const };
    expect(digitalSaleTerms(v, tierId, now, stale)).toBeNull();
    expect(
      digitalSaleTerms(
        variant({
          pricing: { ...rule, conversion: { source: 'CENTRAL', asset: 'USDT', allowStale: true } },
        }),
        null,
        now,
        stale,
      )?.price.amountMinor,
    ).toBe('10700');
  });
});
