import { z } from 'zod';
import { MAX_DURATION_DAYS, MAX_TRAFFIC_BYTES } from './catalog.js';
import { MAX_MONEY_AMOUNT_MINOR, moneySchema, salesCurrencyCodeSchema } from './money.js';
import { BYTES_PER_GB } from './traffic-input.js';

/**
 * W01: extra traffic by the GB and extra time by the day, in the amount the customer names.
 *
 * It sits beside the fixed packages and replaces none of them. A rate is the owner's: it is
 * created inactive, has no default price or bound, and says for which panel and product
 * it is. The customer sends an amount and never a price.
 */
export const ADDON_RATE_ROUTES = {
  list: '/service-addon-rates',
  save: '/service-addon-rates',
  remove: (id: string) => `/service-addon-rates/${encodeURIComponent(id)}`,
} as const;

export const ADDON_RATE_KINDS = ['TRAFFIC', 'TIME'] as const;
export type AddonRateKind = (typeof ADDON_RATE_KINDS)[number];

/** W02: the switch for buying both at once, off until the owner turns it on. */
export const COMBINED_ADDON_FLAG = 'combined_service_addon';

export const ADDON_RATE_MAX_TRAFFIC_GB = Number(MAX_TRAFFIC_BYTES / BYTES_PER_GB);

/** The most one rate of a kind may ever sell at once: the system's own bound, not a policy. */
export function addonRateCeiling(kind: AddonRateKind): number {
  return kind === 'TRAFFIC' ? ADDON_RATE_MAX_TRAFFIC_GB : MAX_DURATION_DAYS;
}

/**
 * The increment between two amounts a customer may name: one whole GB, one whole day.
 *
 * It was the owner's to set until v1.11.0 and is not any more. A rate stored with a larger one is
 * read with this instead, and is stored with this at its next save. The field stays on the wire,
 * always this, for a page that was open across the update; a saved one is read and ignored. An
 * order already made keeps the amount and the price it was made with.
 */
export const ADDON_QUANTITY_STEP = 1;

export interface AddonQuantityRule {
  readonly min: number;
  readonly max: number;
}

/** Whether an amount is a whole number from `min` to `max`. */
export function addonQuantityAllowed(rule: AddonQuantityRule, quantity: number): boolean {
  return Number.isSafeInteger(quantity) && quantity >= rule.min && quantity <= rule.max;
}

/** The same rule with a lower ceiling; null when nothing is left to choose. */
export function withAddonQuantityCap(
  rule: AddonQuantityRule,
  cap: number,
): AddonQuantityRule | null {
  const max = Math.min(rule.max, Math.floor(cap));
  return max < rule.min ? null : { min: rule.min, max };
}

/**
 * A typed amount in Persian, Arabic-Indic or ASCII digits, or null. Whole and positive: a sign, a
 * decimal, a separator or a unit is not read as a smaller number.
 */
export function parseAddonQuantity(text: string): number | null {
  const ascii = text
    .trim()
    .replace(/[۰-۹]/gu, (digit) => String(digit.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/gu, (digit) => String(digit.charCodeAt(0) - 0x0660));
  return /^[1-9][0-9]{0,8}$/u.test(ascii) ? Number(ascii) : null;
}

const rateFields = {
  kind: z.enum(ADDON_RATE_KINDS),
  title: z.string().trim().min(1).max(120),
  active: z.boolean(),
  /** Null on either: every panel, every product. The most specific active rate applies. */
  panelId: z.uuid().nullable(),
  productId: z.uuid().nullable(),
  /** For one GB or one day. */
  unitPriceMinor: z
    .string()
    .regex(/^[1-9][0-9]{0,18}$/)
    .refine((value) => BigInt(value) <= MAX_MONEY_AMOUNT_MINOR),
  currency: salesCurrencyCodeSchema,
  min: z.number().int().positive(),
  max: z.number().int().positive(),
};

export const addonRateSchema = z.object({
  ...rateFields,
  /** `ADDON_QUANTITY_STEP`, always. */
  step: z.number().int().positive(),
  id: z.uuid(),
  version: z.number().int().positive(),
  updatedAt: z.iso.datetime(),
});
export type AddonRate = z.infer<typeof addonRateSchema>;
export const addonRateListSchema = z.object({ rates: z.array(addonRateSchema) });
export type AddonRateListResponse = z.infer<typeof addonRateListSchema>;
/** More than any shop needs, and few enough to list without paging. */
export const ADDON_RATES_MAX = 200;

export const saveAddonRateRequestSchema = z
  .strictObject({
    ...rateFields,
    /** Read from a page older than `ADDON_QUANTITY_STEP`, and ignored. */
    step: z.number().int().positive().optional(),
    idempotencyKey: z.string().min(8).max(255),
    /** Null creates one. Otherwise the version that was read. */
    current: z.strictObject({ id: z.uuid(), version: z.number().int().positive() }).nullable(),
  })
  .refine(({ kind, max }) => max <= addonRateCeiling(kind), {
    path: ['max'],
    message: 'That is more than one service can hold.',
  })
  .refine(({ min, max }) => max >= min, {
    path: ['max'],
    message: 'The maximum cannot be less than the minimum.',
  });
export type SaveAddonRateRequest = z.infer<typeof saveAddonRateRequestSchema>;

/** What a customer may choose for one service, as every surface shows it. */
export const customAddonRangeSchema = z.object({
  unitPrice: moneySchema,
  min: z.number().int().positive(),
  max: z.number().int().positive(),
  /** `ADDON_QUANTITY_STEP`, always. */
  step: z.number().int().positive(),
});
export type CustomAddonRange = z.infer<typeof customAddonRangeSchema>;
