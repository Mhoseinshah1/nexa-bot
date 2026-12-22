import { z } from 'zod';
import { salesCurrencyCodeSchema } from './money.js';
import { BOT_BUTTON_AUDIENCES, botButtonAudienceSchema } from './bot-commands.js';
import { BULK_TRAFFIC_MAX_BYTES } from './bulk-operations.js';

export const LUCKY_WHEEL_ROUTES = {
  config: '/lucky-wheel',
  publish: '/lucky-wheel/publish',
  attention: '/lucky-wheel/attention',
  attentionRetry: '/lucky-wheel/attention/retry',
  attentionResolve: '/lucky-wheel/attention/resolve',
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

/**
 * How an operator ends the follow-up of a reward NEXA could not deliver by itself (F-04).
 *
 * - `DELIVERED_BY_HAND` — the customer has it, given outside the wheel; the note says how.
 * - `CLOSED` — it will not be delivered; the note says why. The award row stays as it was won.
 *
 * Neither moves money, traffic or time: they record what a person did.
 */
export const LUCKY_WHEEL_RESOLUTIONS = ['DELIVERED_BY_HAND', 'CLOSED'] as const;
export type LuckyWheelResolution = (typeof LUCKY_WHEEL_RESOLUTIONS)[number];

/** Why a reward waits for an operator. Anything else a delivery answered is shown as it is. */
export const LUCKY_WHEEL_ATTENTION_REASONS = [
  'QUOTA_EXHAUSTED',
  'CURRENCY_MISMATCH',
  'CUSTOMER_NOT_FOUND',
  'PLAN_UNAVAILABLE',
  'PLAN_NOT_DELIVERED',
  'PLAN_OUTCOME_UNKNOWN',
  'ORDER_UNAVAILABLE',
  'OPERATION_FAILED',
  'OPERATION_UNAVAILABLE',
] as const;
export type LuckyWheelAttentionReason = (typeof LUCKY_WHEEL_ATTENTION_REASONS)[number];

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

export const LUCKY_WHEEL_ATTENTION_PAGE_MAX = 100;
export const luckyWheelAttentionQuerySchema = z.object({
  cursor: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(LUCKY_WHEEL_ATTENTION_PAGE_MAX).default(25),
});
export const luckyWheelAttentionItemSchema = z.object({
  id: z.uuid(),
  customerId: z.uuid(),
  prize: luckyWheelPrizeSchema,
  planTitle: z.string().nullable(),
  serviceId: z.uuid().nullable(),
  reason: z.string().nullable(),
  /** The panel never answered: the reward may already be on the service. Look before giving it. */
  outcomeUnknown: z.boolean(),
  wonAt: z.iso.datetime(),
  checkedAt: z.iso.datetime(),
});
export type LuckyWheelAttentionItem = z.infer<typeof luckyWheelAttentionItemSchema>;
export const luckyWheelAttentionPageSchema = z.object({
  items: z.array(luckyWheelAttentionItemSchema),
  nextCursor: z.uuid().nullable(),
});
export type LuckyWheelAttentionPage = z.infer<typeof luckyWheelAttentionPageSchema>;

/** Asks the ordinary delivery to look again. It never draws, and never gives a reward twice. */
export const retryLuckyWheelAwardRequestSchema = z.strictObject({
  idempotencyKey: z.string().min(8).max(255),
  awardId: z.uuid(),
});
export const resolveLuckyWheelAwardRequestSchema = z.strictObject({
  idempotencyKey: z.string().min(8).max(255),
  awardId: z.uuid(),
  resolution: z.enum(LUCKY_WHEEL_RESOLUTIONS),
  note: z.string().trim().min(3).max(500),
  /** Required when `outcomeUnknown`: the operator looked at the panel first. */
  panelChecked: z.boolean().default(false),
});
export type RetryLuckyWheelAwardRequest = z.infer<typeof retryLuckyWheelAwardRequestSchema>;
export type ResolveLuckyWheelAwardRequest = z.input<typeof resolveLuckyWheelAwardRequestSchema>;
/** `BLOCKED`: nothing changed since; `reason` says what still stands in the way. */
export const luckyWheelAttentionResultSchema = z.object({
  outcome: z.enum(['DELIVERED', 'DELIVERING', 'AWAITING_SERVICE', 'BLOCKED', 'RESOLVED']),
  reason: z.string().nullable(),
});
export type LuckyWheelAttentionResult = z.infer<typeof luckyWheelAttentionResultSchema>;

export interface LuckyWheelPlanSnapshot {
  readonly productId: string;
  readonly panelId: string;
  readonly title: string;
  readonly durationDays: number;
  readonly trafficBytes: string;
  readonly deviceLimit: number | null;
}
