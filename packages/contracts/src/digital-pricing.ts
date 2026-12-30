import { z } from 'zod';
import { parseDecimalRate } from './fx.js';
import { CURRENCY_EXPONENT, MAX_MONEY_AMOUNT_MINOR, type CurrencyCode } from './money.js';

const minor = z.string().regex(/^(0|[1-9][0-9]{0,14})$/u);
const decimal = z
  .string()
  .regex(/^(0|[1-9][0-9]{0,14})(\.[0-9]{1,8})?$/u)
  .refine((v) => (parseDecimalRate(v)?.mantissa ?? 0n) > 0n);
const conversion = z.discriminatedUnion('source', [
  z.strictObject({
    source: z.literal('CENTRAL'),
    asset: z.literal('USDT'),
    allowStale: z.boolean(),
  }),
  z.strictObject({
    source: z.literal('MANUAL'),
    asset: z.enum(['USDT', 'USD']),
    rate: decimal,
    asOf: z.iso.datetime(),
    expiresAt: z.iso.datetime(),
  }),
]);
export const digitalPricingRuleSchema = z
  .strictObject({
    // null base amount selects the variant's recorded procurement cost in minor units.
    amount: decimal.nullable(),
    conversion: conversion.nullable(),
    markupBps: z.string().regex(/^(0|[1-9][0-9]{0,6})$/u),
    fixedMinor: minor,
    feesMinor: minor,
    minimumMinor: minor,
    roundToMinor: minor.refine((v) => v !== '0'),
  })
  .superRefine(({ amount, conversion }, ctx) => {
    if (amount !== null && conversion === null)
      ctx.addIssue({ code: 'custom', message: 'Foreign base requires a rate' });
    if (
      conversion?.source === 'MANUAL' &&
      Date.parse(conversion.expiresAt) <= Date.parse(conversion.asOf)
    )
      ctx.addIssue({ code: 'custom', message: 'Manual quote expiry must follow its observation' });
  });
export type DigitalPricingRule = z.infer<typeof digitalPricingRuleSchema>;
export interface DigitalRateView {
  readonly currency: CurrencyCode;
  readonly rate: string;
  readonly source: string;
  readonly fetchedAt: string;
  readonly state: 'FRESH' | 'STALE_ALLOWED' | 'UNAVAILABLE';
  readonly quoteId: string;
  readonly policyVersion: number;
}
export interface DigitalMoneyInput {
  amountMinor: string;
  currency: CurrencyCode;
}
/** One exact formula for the admin preview and checkout. Round up once, after markup and costs. */
export function digitalPrice(
  rule: DigitalPricingRule,
  currency: CurrencyCode,
  cost: DigitalMoneyInput | null,
  quote: DigitalRateView | null,
  when: Date,
) {
  if (currency !== 'IRT' && currency !== 'IRR') return null;
  const conversion = rule.conversion;
  let numerator: bigint, denominator: bigint;
  if (rule.amount === null) {
    if (
      !cost ||
      cost.currency !== (conversion?.asset ?? currency) ||
      !minor.safeParse(cost.amountMinor).success
    )
      return null;
    numerator = BigInt(cost.amountMinor);
    denominator = 10n ** BigInt(CURRENCY_EXPONENT[cost.currency]);
  } else {
    const base = parseDecimalRate(rule.amount);
    if (!base || !conversion) return null;
    numerator = base.mantissa;
    denominator = 10n ** BigInt(base.scale);
  }
  let rate: DigitalRateView | null = null;
  if (conversion) {
    if (conversion.source === 'CENTRAL') {
      if (
        !quote ||
        quote.currency !== currency ||
        quote.state === 'UNAVAILABLE' ||
        (quote.state !== 'FRESH' && !conversion.allowStale) ||
        Date.parse(quote.fetchedAt) > when.getTime()
      )
        return null;
      rate = quote;
    } else {
      if (
        when.getTime() < Date.parse(conversion.asOf) ||
        when.getTime() >= Date.parse(conversion.expiresAt)
      )
        return null;
      rate = {
        currency,
        rate: conversion.rate,
        source: 'MANUAL',
        fetchedAt: conversion.asOf,
        state: 'FRESH',
        quoteId: conversion.asOf,
        policyVersion: 1,
      };
    }
    const parsed = parseDecimalRate(rate.rate);
    if (!parsed || parsed.mantissa <= 0n) return null;
    numerator *= parsed.mantissa;
    denominator *= 10n ** BigInt(parsed.scale);
  }
  numerator *= 10000n + BigInt(rule.markupBps);
  denominator *= 10000n;
  numerator += (BigInt(rule.fixedMinor) + BigInt(rule.feesMinor)) * denominator;
  const floor = BigInt(rule.minimumMinor) * denominator;
  const step = BigInt(rule.roundToMinor);
  const divisor = step * denominator;
  const total = (((numerator < floor ? floor : numerator) + divisor - 1n) / divisor) * step;
  if (total <= 0n || total > MAX_MONEY_AMOUNT_MINOR) return null;
  return { amountMinor: total.toString(), currency, rate };
}
export function digitalDiscountMinor(amountMinor: string, bps: string) {
  return ((BigInt(amountMinor) * (10000n - BigInt(bps)) + 9999n) / 10000n).toString();
}
