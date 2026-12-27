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
  economics: '/lucky-wheel/economics',
  test: '/lucky-wheel/test',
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
  /** Given up by its winner before it was claimed. Final: nothing was given and nothing will be. */
  'FORFEITED',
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
const quota = z.number().int().min(1).max(1_000_000);
/** Absent: no limit of that kind. Counted by the shop's own day and month, from the spin. */
const periodLimits = { dailyQuota: quota.optional(), monthlyQuota: quota.optional() };
/**
 * What the owner says a reward that is not money costs the shop, so that it can be held against a
 * money budget. Zero is a statement ("this costs nothing"); absent is "nobody has said", which is
 * never read as zero.
 */
export const luckyWheelAccountingValueSchema = z.strictObject({
  amountMinor: z
    .string()
    .regex(/^(?:0|[1-9][0-9]{0,18})$/)
    .refine((value) => BigInt(value) <= 9_223_372_036_854_775_807n),
  currency: salesCurrencyCodeSchema,
});
export type LuckyWheelAccountingValue = z.infer<typeof luckyWheelAccountingValueSchema>;
const rewardFields = {
  ...periodLimits,
  quota: quota.optional(),
  accountingValue: luckyWheelAccountingValueSchema.optional(),
};
const planFields = { ...rewardFields, planId: z.uuid(), quota };

export const luckyWheelPrizeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ ...prizeFields, kind: z.literal('NONE') }),
  z.strictObject({
    ...prizeFields,
    kind: z.literal('WALLET'),
    amountMinor: positiveBigint,
    currency: salesCurrencyCodeSchema,
    // Its value is its amount, so it has no second one to disagree with.
    ...periodLimits,
    quota: quota.optional(),
  }),
  z.strictObject({
    ...prizeFields,
    ...rewardFields,
    kind: z.literal('POINTS'),
    points: z.number().int().min(1).max(1_000_000_000),
  }),
  z.strictObject({ ...prizeFields, ...rewardFields, kind: z.literal('VOLUME'), volumeBytes }),
  z.strictObject({ ...prizeFields, ...rewardFields, kind: z.literal('TIME'), days }),
  z.strictObject({
    ...prizeFields,
    ...rewardFields,
    kind: z.literal('VOLUME_TIME'),
    volumeBytes,
    days,
  }),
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

/** Null on either side: no limit of that kind. Never a default: only what the owner entered. */
export const luckyWheelBudgetSchema = z
  .strictObject({
    dailyMinor: positiveBigint.nullable(),
    monthlyMinor: positiveBigint.nullable(),
    currency: salesCurrencyCodeSchema,
  })
  .refine(
    ({ dailyMinor, monthlyMinor }) => dailyMinor !== null || monthlyMinor !== null,
    'A budget needs a daily or a monthly amount',
  );
export type LuckyWheelBudget = z.infer<typeof luckyWheelBudgetSchema>;

export const updateLuckyWheelRequestSchema = luckyWheelControlsSchema.extend({
  version: z.number().int().nonnegative(),
  idempotencyKey: z.string().min(8).max(255),
  draft: luckyWheelDraftSchema,
  disabledKinds: luckyWheelDisabledKindsSchema,
  /** Absent keeps the stored duration: a page loaded before this field existed. */
  animationMs: luckyWheelAnimationMsSchema.optional(),
  /** Absent keeps the stored budget; null removes it. */
  budget: luckyWheelBudgetSchema.nullable().optional(),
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
  budget: luckyWheelBudgetSchema.nullable(),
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
  /**
   * Only with `CLOSED`: the operator states that the customer received nothing and never will.
   * Closing the follow-up alone is not that statement, and keeps the reward's quota and budget.
   */
  nonDeliveryConfirmed: z.boolean().default(false),
});
export type RetryLuckyWheelAwardRequest = z.infer<typeof retryLuckyWheelAwardRequestSchema>;
export type ResolveLuckyWheelAwardRequest = z.input<typeof resolveLuckyWheelAwardRequestSchema>;
/** `BLOCKED`: nothing changed since; `reason` says what still stands in the way. */
export const luckyWheelAttentionResultSchema = z.object({
  outcome: z.enum(['DELIVERED', 'DELIVERING', 'AWAITING_SERVICE', 'BLOCKED', 'RESOLVED']),
  reason: z.string().nullable(),
});
export type LuckyWheelAttentionResult = z.infer<typeof luckyWheelAttentionResultSchema>;

/**
 * Why the wheel takes no spin just now. Any prize that could be drawn and could not be given stops
 * the whole table: leaving it out would change the odds that were published.
 */
export const LUCKY_WHEEL_PAUSE_REASONS = [
  'PRIZE_QUOTA',
  'PRIZE_DAILY_QUOTA',
  'PRIZE_MONTHLY_QUOTA',
  'DAILY_BUDGET',
  'MONTHLY_BUDGET',
  'VALUE_MISSING',
] as const;
export type LuckyWheelPauseReason = (typeof LUCKY_WHEEL_PAUSE_REASONS)[number];

/**
 * Where the rewards of one period stand. `reserved` is won and not yet known to be given —
 * a delivery whose outcome is unknown included; `released` came back by a confirmed non-delivery
 * or because the customer gave the unclaimed reward up.
 * `remaining` is the limit less reserved and delivered, never below zero; null without a limit.
 */
const usageOf = <T extends z.ZodType>(amount: T) =>
  z.object({
    limit: amount.nullable(),
    reserved: amount,
    delivered: amount,
    released: amount,
    remaining: amount.nullable(),
  });
const countUsage = usageOf(z.number().int().nonnegative());
const moneyUsage = usageOf(z.string());
export type LuckyWheelCountUsage = z.infer<typeof countUsage>;
export type LuckyWheelMoneyUsage = z.infer<typeof moneyUsage>;

export const luckyWheelEconomicsSchema = z.object({
  dayStart: z.iso.datetime(),
  monthStart: z.iso.datetime(),
  /** In the budget's currency, or the shop's when no budget is set. */
  currency: salesCurrencyCodeSchema,
  today: moneyUsage,
  month: moneyUsage,
  /** Won this month by prizes nobody gave a value: in no total above, and never counted as zero. */
  unvaluedThisMonth: z.number().int().nonnegative(),
  prizes: z.array(
    z.object({
      prizeId: z.uuid(),
      total: countUsage,
      today: countUsage,
      month: countUsage,
    }),
  ),
  paused: z.array(z.object({ prizeId: z.uuid(), reason: z.enum(LUCKY_WHEEL_PAUSE_REASONS) })),
});
export type LuckyWheelEconomics = z.infer<typeof luckyWheelEconomicsSchema>;

/** What an administrator's test pretends happened. Nothing real is read or written for it. */
export const LUCKY_WHEEL_TEST_SCENARIOS = [
  'SUCCESS',
  'PROVIDER_FAILURE',
  'UNKNOWN_RESULT',
  'BUDGET_EXHAUSTED',
  'QUOTA_EXHAUSTED',
  'NO_ELIGIBLE_SERVICE',
] as const;
export type LuckyWheelTestScenario = (typeof LUCKY_WHEEL_TEST_SCENARIOS)[number];

/** The scenarios that can happen to a prize of this kind. */
export function luckyWheelScenariosFor(kind: LuckyWheelPrizeKind): LuckyWheelTestScenario[] {
  const toService = kind === 'VOLUME' || kind === 'TIME' || kind === 'VOLUME_TIME';
  const onPanel = toService || kind.endsWith('_PLAN');
  return LUCKY_WHEEL_TEST_SCENARIOS.filter((scenario) => {
    switch (scenario) {
      case 'SUCCESS':
        return true;
      case 'PROVIDER_FAILURE':
      case 'UNKNOWN_RESULT':
        return onPanel;
      case 'BUDGET_EXHAUSTED':
      case 'QUOTA_EXHAUSTED':
        return kind !== 'NONE';
      case 'NO_ELIGIBLE_SERVICE':
        return toService;
    }
  });
}

export const testLuckyWheelRequestSchema = z
  .strictObject({
    /** One test per token: a repeated request shows the same test again. */
    token: z.uuid(),
    version: z.number().int().positive(),
    /** Null draws one at the published odds. */
    prizeId: z.uuid().nullable(),
    scenario: z.enum(LUCKY_WHEEL_TEST_SCENARIOS),
  })
  .refine(
    ({ prizeId, scenario }) => prizeId !== null || scenario === 'SUCCESS',
    'A simulated outcome needs a chosen prize',
  );
export type TestLuckyWheelRequest = z.infer<typeof testLuckyWheelRequestSchema>;
export const luckyWheelTestResultSchema = z.object({
  outcome: z.enum(['AWARD', 'PAUSED']),
  prize: luckyWheelPrizeSchema,
  status: z.enum(LUCKY_WHEEL_AWARD_STATUSES).nullable(),
  /** What a real spin would have done to the quota and the budget. */
  reservation: z.enum(['NONE', 'RESERVED', 'DELIVERED']),
  /** The words the customer would read. */
  customerText: z.string(),
});
export type LuckyWheelTestResult = z.infer<typeof luckyWheelTestResultSchema>;

export interface LuckyWheelPlanSnapshot {
  readonly productId: string;
  readonly panelId: string;
  readonly title: string;
  readonly durationDays: number;
  readonly trafficBytes: string;
  readonly deviceLimit: number | null;
}
