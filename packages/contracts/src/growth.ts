import { z } from 'zod';
import { moneySchema } from './money.js';

/**
 * W09, W10, W11: the purchase funnel, campaign links and purchase recovery.
 *
 * All three are off until the owner has said how long to keep things, how long a visit counts, how
 * often a customer may be written to. A value nobody stated is null and is never filled in.
 */
export const GROWTH_ROUTES = {
  settings: '/growth/settings',
  report: '/growth/report',
  links: '/growth/links',
  link: '/growth/links/:linkId',
} as const;

/**
 * The first three are observed as they happen, one per customer and day. The rest are read from the
 * orders and payments themselves and are never recorded a second time.
 */
export const OBSERVED_FUNNEL_STAGES = ['ENTRY', 'PRODUCT_VIEW', 'PLAN_SELECTED'] as const;
export type ObservedFunnelStage = (typeof OBSERVED_FUNNEL_STAGES)[number];
export const FUNNEL_STAGES = [
  ...OBSERVED_FUNNEL_STAGES,
  'QUOTE_CREATED',
  'CHECKOUT_ENTERED',
  'PAYMENT_STARTED',
  'PAYMENT_CONFIRMED',
  'FULFILLED',
  'ABANDONED',
] as const;
export type FunnelStage = (typeof FUNNEL_STAGES)[number];

export const GROWTH_SURFACES = ['TELEGRAM', 'MINIAPP'] as const;
export type GrowthSurface = (typeof GROWTH_SURFACES)[number];

export const RECOVERY_KINDS = ['SELECTION', 'CHECKOUT', 'EXPIRED', 'INACTIVE'] as const;
export type RecoveryKind = (typeof RECOVERY_KINDS)[number];

/** The system's own ceilings, not policies: two years, a year, and a message a day. */
export const GROWTH_RETENTION_MAX_DAYS = 730;
export const ATTRIBUTION_WINDOW_MAX_HOURS = 24 * 365;
export const RECOVERY_CAP_MAX_DAYS = 365;
const MAX_MINUTES = 60 * 24 * 365;

const count = (max: number) => z.number().int().min(1).max(max);

export const recoveryRuleSchema = z.strictObject({
  kind: z.enum(RECOVERY_KINDS),
  /** Source channels, never inherited from the existing VPN rule. */
  digitalBot: z.boolean().optional(),
  digitalMiniApp: z.boolean().optional(),
  digitalWeb: z.boolean().optional(),
  enabled: z.boolean(),
  /** From the moment it became true to the first moment a message may be sent. */
  delayMinutes: count(MAX_MINUTES),
  /** How long after that it may still be sent. Later than this it is dropped, never sent late. */
  windowMinutes: count(MAX_MINUTES),
});
export type RecoveryRule = z.infer<typeof recoveryRuleSchema>;

const settingsFields = {
  /** How long observed stages and campaign visits are kept. */
  retentionDays: count(GROWTH_RETENTION_MAX_DAYS).nullable(),
  funnelEnabled: z.boolean(),
  attributionEnabled: z.boolean(),
  /** An order counts for the last campaign link opened within this long before it was made. */
  attributionWindowHours: count(ATTRIBUTION_WINDOW_MAX_HOURS).nullable(),
  recoveryEnabled: z.boolean(),
  /** At most this many recovery messages of every kind together, in this many days. */
  recoveryMaxMessages: count(RECOVERY_CAP_MAX_DAYS).nullable(),
  recoveryPerDays: count(RECOVERY_CAP_MAX_DAYS).nullable(),
  /** A kind that is not listed has never been configured and sends nothing. */
  rules: z
    .array(recoveryRuleSchema)
    .max(RECOVERY_KINDS.length)
    .refine((rules) => new Set(rules.map(({ kind }) => kind)).size === rules.length),
};

export const growthSettingsSchema = z.object({
  ...settingsFields,
  version: z.number().int().min(0),
  /** Since when the observed stages are complete; null while they are not collected. */
  funnelCollectingSince: z.iso.datetime().nullable(),
  attributionCollectingSince: z.iso.datetime().nullable(),
});
export type GrowthSettings = z.infer<typeof growthSettingsSchema>;

/** Off, with nothing chosen: what a shop has until its owner says otherwise. */
export const GROWTH_NOT_CONFIGURED: GrowthSettings = {
  retentionDays: null,
  funnelEnabled: false,
  attributionEnabled: false,
  attributionWindowHours: null,
  recoveryEnabled: false,
  recoveryMaxMessages: null,
  recoveryPerDays: null,
  rules: [],
  version: 0,
  funnelCollectingSince: null,
  attributionCollectingSince: null,
};

export const saveGrowthSettingsRequestSchema = z
  .strictObject({
    ...settingsFields,
    /** The version that was read; 0 when nothing was saved yet. */
    version: z.number().int().min(0),
    idempotencyKey: z.string().min(8).max(255),
  })
  .refine((s) => !(s.funnelEnabled || s.attributionEnabled) || s.retentionDays !== null, {
    path: ['retentionDays'],
    message: 'Say how long to keep it before collecting it.',
  })
  .refine((s) => !s.attributionEnabled || s.attributionWindowHours !== null, {
    path: ['attributionWindowHours'],
    message: 'Say how long a visit counts before attributing orders to it.',
  })
  .refine(
    (s) => !s.recoveryEnabled || (s.recoveryMaxMessages !== null && s.recoveryPerDays !== null),
    { path: ['recoveryMaxMessages'], message: 'Say how often a customer may be written to.' },
  )
  .refine(
    (s) =>
      !s.recoveryEnabled ||
      s.rules.some(
        (r) =>
          r.enabled ||
          r.digitalBot ||
          (r.kind !== 'SELECTION' && (r.digitalMiniApp || r.digitalWeb)),
      ),
    {
      path: ['rules'],
      message: 'Switch on at least one kind of message.',
    },
  );
export type SaveGrowthSettingsRequest = z.infer<typeof saveGrowthSettingsRequestSchema>;

/**
 * `/start cmp-<code>` and the Mini App's `startapp`. Not `ref-`, so a campaign link never names a
 * referrer and a referral link never counts as a campaign.
 */
export const CAMPAIGN_START_PREFIX = 'cmp-';
export const CAMPAIGN_CODE_PATTERN = /^[a-z0-9]{10}$/u;
export function campaignCodeOf(payload: string | null | undefined): string | null {
  if (payload == null || !payload.startsWith(CAMPAIGN_START_PREFIX)) return null;
  const code = payload.slice(CAMPAIGN_START_PREFIX.length);
  return CAMPAIGN_CODE_PATTERN.test(code) ? code : null;
}

export const campaignLinkSchema = z.object({
  id: z.uuid(),
  botInstanceId: z.uuid(),
  name: z.string(),
  active: z.boolean(),
  createdAt: z.iso.datetime(),
  /** Null while the bot's public name is not known. */
  telegramUrl: z.string().nullable(),
  miniAppUrl: z.string().nullable(),
});
export type CampaignLink = z.infer<typeof campaignLinkSchema>;
export const campaignLinkListSchema = z.object({ links: z.array(campaignLinkSchema) });
export type CampaignLinkList = z.infer<typeof campaignLinkListSchema>;
export const CAMPAIGN_LINKS_MAX = 200;
export const createCampaignLinkRequestSchema = z.strictObject({
  botInstanceId: z.uuid(),
  name: z.string().trim().min(1).max(80),
  idempotencyKey: z.string().min(8).max(255),
});
export const setCampaignLinkRequestSchema = z.strictObject({
  active: z.boolean(),
  idempotencyKey: z.string().min(8).max(255),
});

/** Asked for with the period every other report takes (`reportRangeQuerySchema`). */
export const growthReportSchema = z.object({
  funnel: z.object({
    /** What was asked for, cut to where every stage was being observed. Null: nothing was. */
    from: z.iso.datetime().nullable(),
    to: z.iso.datetime().nullable(),
    collectingSince: z.iso.datetime().nullable(),
    stages: z.array(
      z.object({
        stage: z.enum(FUNNEL_STAGES),
        customers: z.number().int().min(0),
        /** Null for an observed stage, which counts people and days, not orders. */
        orders: z.number().int().min(0).nullable(),
      }),
    ),
  }),
  campaigns: z.object({
    /** Fixed: the last link opened inside the window takes the whole order. */
    model: z.literal('LAST_TOUCH'),
    windowHours: z.number().int().nullable(),
    collectingSince: z.iso.datetime().nullable(),
    /**
     * Whether the campaign CAUSED the sales. It needs a group that was held back, which nothing
     * here does, so the answer is always that it was not measured.
     */
    incremental: z.literal('NOT_MEASURED'),
    links: z.array(
      z.object({
        linkId: z.uuid(),
        name: z.string(),
        visitors: z.number().int().min(0),
        buyers: z.number().int().min(0),
        orders: z.number().int().min(0),
        /** Settled totals by currency, never added across currencies. */
        revenue: z.array(moneySchema),
        refundedOrders: z.number().int().min(0),
      }),
    ),
  }),
});
export type GrowthReport = z.infer<typeof growthReportSchema>;
