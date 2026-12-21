import { z } from 'zod';
import { salesCurrencyCodeSchema } from './money.js';
import { BOT_BUTTON_AUDIENCES, botButtonAudienceSchema } from './bot-commands.js';
import { BULK_TRAFFIC_MAX_BYTES } from './bulk-operations.js';

export const LUCKY_WHEEL_ROUTES = {
  config: '/lucky-wheel',
  publish: '/lucky-wheel/publish',
} as const;

export const LUCKY_WHEEL_AUDIENCES = BOT_BUTTON_AUDIENCES;
export const LUCKY_WHEEL_PRIZE_KINDS = [
  'NONE',
  'WALLET',
  'POINTS',
  'VOLUME',
  'TIME',
  'VOLUME_TIME',
  'INTRO_PLAN',
  'SPECIAL_PLAN',
  'MONTHLY_PLAN',
] as const;
export type LuckyWheelPrizeKind = (typeof LUCKY_WHEEL_PRIZE_KINDS)[number];

export const LUCKY_WHEEL_AWARD_STATUSES = [
  'AWAITING_SERVICE',
  'DELIVERING',
  'DELIVERED',
  'NEEDS_ATTENTION',
] as const;
export type LuckyWheelAwardStatus = (typeof LUCKY_WHEEL_AWARD_STATUSES)[number];

export const LUCKY_WHEEL_CHANCE_TOTAL = 10_000;
export const LUCKY_WHEEL_MAX_PRIZES = 40;
export const LUCKY_WHEEL_COOLDOWN_MS = 24 * 60 * 60 * 1000;

/**
 * How long the wheel spins on screen before the recorded result is shown. `0` shows it at once.
 * Presentation only: the result is drawn and stored before the animation starts.
 */
export const LUCKY_WHEEL_ANIMATION_MS_DEFAULT = 2_500;
export const LUCKY_WHEEL_ANIMATION_MS_MIN = 1_000;
export const LUCKY_WHEEL_ANIMATION_MS_MAX = 5_000;
export const luckyWheelAnimationMsSchema = z.union([
  z.literal(0),
  z.number().int().min(LUCKY_WHEEL_ANIMATION_MS_MIN).max(LUCKY_WHEEL_ANIMATION_MS_MAX),
]);

const prizeFields = {
  id: z.uuid(),
  title: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[^\r\n]+$/),
  chanceBps: z.number().int().min(0).max(LUCKY_WHEEL_CHANCE_TOTAL),
  enabled: z.boolean(),
};
const positiveBigint = z
  .string()
  .regex(/^[1-9][0-9]{0,18}$/)
  .pipe(z.string().refine((value) => BigInt(value) <= 9_223_372_036_854_775_807n));
const volumeBytes = positiveBigint.refine((value) => BigInt(value) <= BULK_TRAFFIC_MAX_BYTES);
const days = z.number().int().min(1).max(365);
const planFields = { planId: z.uuid(), quota: z.number().int().min(1).max(1_000_000) };

export const luckyWheelPrizeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ ...prizeFields, kind: z.literal('NONE') }),
  z.strictObject({
    ...prizeFields,
    kind: z.literal('WALLET'),
    amountMinor: positiveBigint,
    currency: salesCurrencyCodeSchema,
  }),
  z.strictObject({
    ...prizeFields,
    kind: z.literal('POINTS'),
    points: z.number().int().min(1).max(1_000_000_000),
  }),
  z.strictObject({ ...prizeFields, kind: z.literal('VOLUME'), volumeBytes }),
  z.strictObject({ ...prizeFields, kind: z.literal('TIME'), days }),
  z.strictObject({ ...prizeFields, kind: z.literal('VOLUME_TIME'), volumeBytes, days }),
  z.strictObject({ ...prizeFields, kind: z.literal('INTRO_PLAN'), ...planFields }),
  z.strictObject({ ...prizeFields, kind: z.literal('SPECIAL_PLAN'), ...planFields }),
  z.strictObject({ ...prizeFields, kind: z.literal('MONTHLY_PLAN'), ...planFields }),
]);

export type LuckyWheelPrize = z.infer<typeof luckyWheelPrizeSchema>;
export const luckyWheelControlsSchema = z.strictObject({
  enabled: z.boolean(),
  audience: botButtonAudienceSchema,
  showPrizePreview: z.boolean(),
  showPoints: z.boolean(),
});
export const luckyWheelDraftSchema = z
  .array(luckyWheelPrizeSchema)
  .max(LUCKY_WHEEL_MAX_PRIZES)
  .refine((rows) => new Set(rows.map(({ id }) => id)).size === rows.length, 'Duplicate prize ID');
export const luckyWheelDisabledKindsSchema = z
  .array(z.enum(LUCKY_WHEEL_PRIZE_KINDS))
  .max(LUCKY_WHEEL_PRIZE_KINDS.length)
  .refine((kinds) => new Set(kinds).size === kinds.length, 'Duplicate prize kind');

export const updateLuckyWheelRequestSchema = luckyWheelControlsSchema.extend({
  version: z.number().int().nonnegative(),
  idempotencyKey: z.string().min(8).max(255),
  draft: luckyWheelDraftSchema,
  disabledKinds: luckyWheelDisabledKindsSchema,
  /** Absent keeps the stored duration: a page loaded before this field existed. */
  animationMs: luckyWheelAnimationMsSchema.optional(),
});
export const publishLuckyWheelRequestSchema = updateLuckyWheelRequestSchema.pick({
  version: true,
  idempotencyKey: true,
});

export type UpdateLuckyWheelRequest = z.infer<typeof updateLuckyWheelRequestSchema>;
export type PublishLuckyWheelRequest = z.infer<typeof publishLuckyWheelRequestSchema>;

export const luckyWheelConfigSchema = luckyWheelControlsSchema.extend({
  version: z.number().int().nonnegative(),
  draft: luckyWheelDraftSchema,
  disabledKinds: luckyWheelDisabledKindsSchema,
  published: luckyWheelDraftSchema,
  publishedVersion: z.number().int().positive().nullable(),
  animationMs: luckyWheelAnimationMsSchema,
});
export type LuckyWheelConfig = z.infer<typeof luckyWheelConfigSchema>;

export interface LuckyWheelPlanSnapshot {
  readonly productId: string;
  readonly panelId: string;
  readonly title: string;
  readonly durationDays: number;
  readonly trafficBytes: string;
  readonly deviceLimit: number | null;
}
