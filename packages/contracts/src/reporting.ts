import { z } from 'zod';
import { ORDER_ORIGINS, ORDER_PURPOSES, type OrderOrigin, type OrderPurpose } from './commerce.js';
import { LEDGER_DIRECTIONS, LEDGER_REASONS, type LedgerReason } from './ledger.js';
import { CURRENCY_CODES, moneySchema } from './money.js';
import { PAYMENT_METHODS, PAYMENT_STATES } from './payment.js';
import { OPERATION_STATES, OPERATION_TYPES, SERVICE_STATES } from './provisioning.js';
import { CALENDARS } from './time.js';

/**
 * WP12 — business analytics and reports (`docs/wp12-business-analytics-audit.md`).
 *
 * Reporting only. Every figure on the wire is a named derivation from a persisted row;
 * the audit maps each one, and `METRIC_DEFINITIONS` registers each one by name. There is
 * no field here for profit, margin or cost (those are `profit.ts`, from recorded costs only), and
 * no money beside a panel, provider or
 * location — both are forbidden by the owner, and a field that does not exist cannot
 * be filled by a later convenience.
 */

// --- Ranges ---------------------------------------------------------------------

/**
 * The periods a report is asked for.
 *
 * `NAMED_PERIODS` in `time.ts` carries `ALL_TIME`, which no WP12 report offers (a
 * comparison with "the previous all time" means nothing), and lacks `CUSTOM`. A second
 * list rather than a widened first one, because `NAMED_PERIODS` is what the metric
 * registry's `supportedPeriods` speaks and a custom range is not a named period.
 */
export const REPORT_RANGES = [
  'TODAY',
  'YESTERDAY',
  'LAST_7_DAYS',
  'LAST_30_DAYS',
  'THIS_MONTH',
  'PREVIOUS_MONTH',
  'THIS_YEAR',
  'CUSTOM',
] as const;
export type ReportRange = (typeof REPORT_RANGES)[number];

/** A custom range is 1 to this many local days, inclusive of both ends. */
export const REPORT_CUSTOM_RANGE_MAX_DAYS = 731;

/**
 * A local calendar date in the TENANT's calendar: `1405-07-01` for a Jalali tenant.
 *
 * The tenant's calendar and not ISO's, because that is what the operator reads and types,
 * and the one conversion lives on the server beside the timezone it belongs with.
 */
export const reportLocalDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'a local date is YYYY-MM-DD in the tenant calendar');

export const REPORT_GRANULARITIES = ['HOUR', 'DAY', 'WEEK', 'MONTH'] as const;
export type ReportGranularity = (typeof REPORT_GRANULARITIES)[number];

/**
 * The automatic granularity, from the number of local days in the nominal period.
 *
 * One rule for presets and custom ranges alike: a day is hourly, up to 31 days daily,
 * up to six 31-day months weekly, and beyond that monthly.
 */
export function reportGranularityFor(localDays: number): ReportGranularity {
  if (localDays <= 1) return 'HOUR';
  if (localDays <= 31) return 'DAY';
  if (localDays <= 186) return 'WEEK';
  return 'MONTH';
}

/** Business analytics re-read on this cadence, never faster. Operational cards keep theirs. */
export const REPORT_REFRESH_INTERVAL_MS = 300_000;

// --- Classifiers ----------------------------------------------------------------

/**
 * Whether an order of this purpose is a SALE — money taken for a commercial operation.
 *
 * Exhaustive by `switch`, for the reason `orderPurposeCreatesService` gives: a purpose
 * added to `ORDER_PURPOSES` must be classified here before it can compile, rather than
 * fall silently into or out of revenue. A trial is never a sale — its total is zero by
 * `orders_trial_is_free_check` — and it is still a successful order.
 */
export function orderPurposeIsSale(purpose: OrderPurpose): boolean {
  switch (purpose) {
    case 'NEW_SERVICE':
    case 'RENEW':
    case 'ADD_TRAFFIC':
    case 'ADD_TIME':
    case 'ADD_TRAFFIC_TIME':
    case 'CUSTOM_SERVICE':
    case 'ADD_DEVICES':
    case 'CHANGE_LOCATION':
      return true;
    case 'TRIAL':
    case 'WHEEL_PRIZE':
      return false;
    default: {
      const unreachable: never = purpose;
      throw new Error(`unclassified order purpose ${String(unreachable)}`);
    }
  }
}

/**
 * Whether an order of this ORIGIN can be a sale (Migration P3).
 *
 * Exhaustive by `switch`, like `orderPurposeIsSale`: an origin added later is classified
 * before it compiles, never silently counted as revenue. A legacy adoption is NOT a sale
 * — the money was taken by the legacy bot, not by this installation — so every report of
 * sales, revenue, buyers, products, traffic sold, referred or reseller sales reads only
 * `SALE_ORDER_ORIGINS`, beside the purpose rule.
 */
export function orderOriginIsSale(origin: OrderOrigin): boolean {
  switch (origin) {
    case 'STANDARD':
      return true;
    case 'LEGACY_ADOPTION':
    case 'LEGACY_HISTORY':
    case 'SERVICE_ATTACHMENT':
      return false;
    default: {
      const unreachable: never = origin;
      throw new Error(`unclassified order origin ${String(unreachable)}`);
    }
  }
}

export const SALE_ORDER_ORIGINS: readonly OrderOrigin[] = ORDER_ORIGINS.filter((origin) =>
  orderOriginIsSale(origin),
);

export const SALE_ORDER_PURPOSES: readonly OrderPurpose[] = ORDER_PURPOSES.filter((purpose) =>
  orderPurposeIsSale(purpose),
);

/** The purposes a product ranking counts: a product bought or renewed, never an add-on. */
export const PRODUCT_RANKING_PURPOSES: readonly OrderPurpose[] = ['NEW_SERVICE', 'RENEW'];

/**
 * The purposes that carry traffic a customer bought. A custom service sells the volume
 * the customer typed (Package D); it is not in `PRODUCT_RANKING_PURPOSES` because there
 * is no product to rank.
 */
export const TRAFFIC_SELLING_PURPOSES: readonly OrderPurpose[] = [
  'NEW_SERVICE',
  'RENEW',
  'ADD_TRAFFIC',
  'CUSTOM_SERVICE',
];

/**
 * What a wallet ledger reason MEANS to a report.
 *
 * A `Record` over the frozen reason vocabulary, so a reason added to `LEDGER_REASONS`
 * without a group is a compile error rather than a credit silently counted as a top-up
 * or left out of every total. Classified by the reason CODE only — never the free-text
 * note (spec §13).
 */
export const WALLET_REPORT_GROUPS = [
  'TOPUP',
  'RECEIPT_CREDIT',
  'CASHBACK',
  'CASHBACK_REVERSAL',
  'GIFT',
  'REFERRAL_COMMISSION',
  'REFERRAL_COMMISSION_REVERSAL',
  'SPENDING',
  'REFUND',
  'ADMINISTRATIVE',
  /*
   * Customer 360: a balance moved between two customers by an account transfer. Its own
   * group because it is neither money in nor money out of the tenant — the pair nets to
   * zero — and counting it as ADMINISTRATIVE would read as an operator granting money.
   */
  'TRANSFER',
  /*
   * Migration P2: a legacy balance carried in at import (`MIGRATION_OPENING_BALANCE`). Its
   * own group because it is a liability the installation INHERITED, not one it incurred:
   * no money arrived (not TOPUP, not cash), nothing was sold (not SPENDING, not a sale),
   * and no operator granted it (not ADMINISTRATIVE). It is a wallet movement only, so the
   * wallet identity opening + Σ movements = closing still holds.
   */
  'OPENING_BALANCE',
  /*
   * R10 D4: a gift card redeemed (`GIFT_CARD_REDEMPTION`). Its own group, beside GIFT and
   * never TOPUP: whether a batch was sold for money or given away is the owner's question
   * (`docs/open-questions.md`), and kept apart it can be read either way without
   * reclassifying history. Not revenue: no sale and no payment stands behind the credit.
   */
  'GIFT_CARD',
  'OTHER',
] as const;
export type WalletReportGroup = (typeof WALLET_REPORT_GROUPS)[number];

export const WALLET_REPORT_GROUP_OF: Readonly<Record<LedgerReason, WalletReportGroup>> = {
  TOPUP_GATEWAY: 'TOPUP',
  TOPUP_RECEIPT: 'TOPUP',
  TOPUP_STARS: 'TOPUP',
  TOPUP_CRYPTO: 'TOPUP',
  GATEWAY_LATE_CREDIT: 'TOPUP',
  RECEIPT_CREDIT: 'RECEIPT_CREDIT',
  PURCHASE: 'SPENDING',
  PURCHASE_REVERSAL: 'REFUND',
  REFUND: 'REFUND',
  CASHBACK_GATEWAY: 'CASHBACK',
  CASHBACK_TOPUP: 'CASHBACK',
  CASHBACK_RENEWAL: 'CASHBACK',
  CASHBACK_PURCHASE: 'CASHBACK',
  CASHBACK_REVERSAL: 'CASHBACK_REVERSAL',
  REFERRAL_COMMISSION: 'REFERRAL_COMMISSION',
  REFERRAL_COMMISSION_REVERSAL: 'REFERRAL_COMMISSION_REVERSAL',
  REFERRAL_SIGNUP_GIFT: 'GIFT',
  GIFT_CARD_REDEMPTION: 'GIFT_CARD',
  START_GIFT: 'GIFT',
  LOTTERY_WIN: 'GIFT',
  LUCK_WHEEL_WIN: 'GIFT',
  ADMIN_CREDIT: 'ADMINISTRATIVE',
  ADMIN_DEBIT: 'ADMINISTRATIVE',
  MASS_CREDIT: 'ADMINISTRATIVE',
  MASS_DEBIT: 'ADMINISTRATIVE',
  CORRECTION: 'ADMINISTRATIVE',
  ACCOUNT_TRANSFER_OUT: 'TRANSFER',
  ACCOUNT_TRANSFER_IN: 'TRANSFER',
  MIGRATION_OPENING_BALANCE: 'OPENING_BALANCE',
  RESELLER_SETTLEMENT: 'OTHER',
  RESELLER_MEMBERSHIP_FEE: 'OTHER',
  // PR-6: wallet money spent on a dedicated hosted bot's monthly fee.
  HOSTED_BOT_FEE: 'SPENDING',
  CHARGEBACK: 'OTHER',
  OTHER: 'OTHER',
};

/** The reasons of one group, derived from the one map above. */
export function ledgerReasonsIn(group: WalletReportGroup): readonly LedgerReason[] {
  return LEDGER_REASONS.filter((reason) => WALLET_REPORT_GROUP_OF[reason] === group);
}

/**
 * The payment states the success rate's denominator counts as failed.
 *
 * `PAYMENT_RESOLVED_STATES` exactly — the terminal states reached WITHOUT money. PENDING
 * is not yet anything, and UNKNOWN is terminal only until reconciled, so neither is a
 * failure: counting either would lower a rate for attempts that may still succeed.
 */
export const REPORT_FAILED_PAYMENT_STATES = ['FAILED', 'CANCELLED', 'EXPIRED'] as const;

/** The operation states that are a terminal failure. UNKNOWN is not one: a READ decides. */
export const REPORT_FAILED_OPERATION_STATES = ['FAILED', 'ABANDONED'] as const;

/** The operation types that act on an existing service for money. */
export const REPORT_COMMERCIAL_OPERATION_TYPES = [
  'RENEW',
  'ADD_TRAFFIC',
  'ADD_TIME',
  'ADD_TRAFFIC_TIME',
  'ADD_DEVICES',
  'CHANGE_LOCATION',
] as const;

// --- Bounds ---------------------------------------------------------------------

export const REPORT_RANKING_TOP = 10;
export const REPORT_RANKING_PAGE_MAX = 100;
/** A ranking is paged no deeper than this many rows. */
export const REPORT_RANKING_DEPTH_MAX = 10_000;
export const REPORT_DRILLDOWN_PAGE_DEFAULT = 25;
export const REPORT_DRILLDOWN_PAGE_MAX = 100;
/** Resellers and panels are operator-created and few; a report lists this many at most. */
export const REPORT_ENTITY_ROWS_MAX = 500;
/** An export larger than this is refused, never truncated. */
export const REPORT_EXPORT_ROW_MAX = 10_000;

export const REPORT_EXPORT_FORMATS = ['csv', 'xlsx'] as const;
export type ReportExportFormat = (typeof REPORT_EXPORT_FORMATS)[number];

export const REPORT_EXPORT_KINDS = [
  'SALES',
  'PRODUCTS',
  'PAYMENTS',
  'WALLET',
  'INFRASTRUCTURE',
  'REFERRALS',
  'RESELLERS',
  // Phase E2: the financial statement, one row per bucket and currency; the columns sum to the totals.
  'FINANCIAL',
  // Profit and loss, one row per bucket; and the running costs of the period.
  'PROFIT',
  'EXPENSES',
] as const;
export type ReportExportKind = (typeof REPORT_EXPORT_KINDS)[number];

export const REPORT_TREND_METRICS = ['REVENUE', 'SALES', 'NEW_USERS', 'RENEWALS'] as const;
export type ReportTrendMetric = (typeof REPORT_TREND_METRICS)[number];

export const REPORT_PRODUCT_RANKINGS = ['COUNT', 'REVENUE'] as const;
export type ReportProductRanking = (typeof REPORT_PRODUCT_RANKINGS)[number];

export const REPORT_REFERRER_RANKINGS = ['SIGNUPS', 'BUYERS', 'REVENUE', 'COMMISSION'] as const;
export type ReportReferrerRanking = (typeof REPORT_REFERRER_RANKINGS)[number];

export const REPORT_PAYMENT_KINDS = ['ORDER', 'TOPUP'] as const;
export type ReportPaymentKind = (typeof REPORT_PAYMENT_KINDS)[number];

export const REPORT_OPERATION_GROUPS = ['PROVISION', 'COMMERCIAL'] as const;
export type ReportOperationGroup = (typeof REPORT_OPERATION_GROUPS)[number];

// --- Queries --------------------------------------------------------------------

/**
 * The period every report takes. `from` and `to` exist exactly when `range` is CUSTOM.
 *
 * Enforced here rather than left to the resolver so that a preset with a stray `from`
 * is a 400 at the edge instead of a parameter quietly ignored — an operator who typed a
 * range and got "today" would read the wrong figures without knowing it.
 */
export const reportRangeQuerySchema = z
  .object({
    range: z.enum(REPORT_RANGES),
    from: reportLocalDateSchema.optional(),
    to: reportLocalDateSchema.optional(),
  })
  .superRefine((value, context) => {
    const custom = value.range === 'CUSTOM';
    for (const key of ['from', 'to'] as const) {
      if (custom && value[key] === undefined) {
        context.addIssue({ code: 'custom', path: [key], message: `a CUSTOM range needs ${key}` });
      }
      if (!custom && value[key] !== undefined) {
        context.addIssue({
          code: 'custom',
          path: [key],
          message: `${key} is accepted only with range=CUSTOM`,
        });
      }
    }
  });
export type ReportRangeQuery = z.infer<typeof reportRangeQuerySchema>;

const pageLimit = (max: number) => z.coerce.number().int().positive().max(max).optional();
const rankingPage = z.coerce
  .number()
  .int()
  .positive()
  .max(REPORT_RANKING_DEPTH_MAX / REPORT_RANKING_TOP)
  .optional();

export const reportTrendQuerySchema = z.object({
  metric: z.enum(REPORT_TREND_METRICS),
  currency: z.enum(CURRENCY_CODES).optional(),
});

export const reportProductsQuerySchema = z.object({
  by: z.enum(REPORT_PRODUCT_RANKINGS),
  limit: pageLimit(REPORT_RANKING_PAGE_MAX),
  page: rankingPage,
});

export const reportReferralsQuerySchema = z.object({
  by: z.enum(REPORT_REFERRER_RANKINGS).optional(),
  limit: pageLimit(REPORT_RANKING_PAGE_MAX),
  page: rankingPage,
});

/** DIRECT sells through the shop's own bot; OWN_BOT has a hosted bot of their own. */
export const RESELLER_KINDS = ['DIRECT', 'OWN_BOT'] as const;
export const resellerKindSchema = z.enum(RESELLER_KINDS);
export type ResellerKind = z.infer<typeof resellerKindSchema>;
export const reportResellersQuerySchema = z.object({ kind: resellerKindSchema.optional() });

export const reportOrdersQuerySchema = z.object({
  purpose: z.enum(ORDER_PURPOSES).optional(),
  productId: z.uuid().optional(),
  limit: pageLimit(REPORT_DRILLDOWN_PAGE_MAX),
  cursor: z.string().min(1).max(200).optional(),
});

export const reportPaymentAttemptsQuerySchema = z.object({
  method: z.enum(PAYMENT_METHODS).optional(),
  // The route's code as stored. Bounded and shaped, never a free string into SQL.
  provider: z
    .string()
    .regex(/^[A-Z0-9_]{1,64}$/)
    .optional(),
  kind: z.enum(REPORT_PAYMENT_KINDS).optional(),
  state: z.enum(PAYMENT_STATES).optional(),
  limit: pageLimit(REPORT_DRILLDOWN_PAGE_MAX),
  cursor: z.string().min(1).max(200).optional(),
});

export const reportOperationsQuerySchema = z.object({
  group: z.enum(REPORT_OPERATION_GROUPS).optional(),
  limit: pageLimit(REPORT_DRILLDOWN_PAGE_MAX),
  cursor: z.string().min(1).max(200).optional(),
});

/** Phase E2: the financial statement's bucket sizes. An hour is not offered: it is a day. */
export const FINANCIAL_GRANULARITIES = ['DAY', 'WEEK', 'MONTH'] as const;
export type FinancialGranularity = (typeof FINANCIAL_GRANULARITIES)[number];

export const reportExportQuerySchema = z
  .object({
    report: z.enum(REPORT_EXPORT_KINDS),
    format: z.enum(REPORT_EXPORT_FORMATS),
    /** FINANCIAL only: the same bucket size the page shows, so the file is the page. */
    granularity: z.enum(FINANCIAL_GRANULARITIES).optional(),
    /** RESELLERS only: the page's own filter. */
    kind: resellerKindSchema.optional(),
  })
  .refine((query) => query.kind === undefined || query.report === 'RESELLERS', {
    message: 'kind is accepted only with report=RESELLERS',
    path: ['kind'],
  })
  .refine(
    (query) => query.granularity === undefined || ['FINANCIAL', 'PROFIT'].includes(query.report),
    {
      message: 'granularity is accepted only with report=FINANCIAL or PROFIT',
      path: ['granularity'],
    },
  );

// --- Responses ------------------------------------------------------------------

const minorString = z.string().regex(/^-?\d+$/, 'must be an integer string');
const count = z.number().int().nonnegative();
const iso = z.iso.datetime();

/** One side of a period, as instants AND as the tenant reads it. */
export const reportPeriodSideSchema = z.object({
  start: iso,
  end: iso,
  /**
   * Where the figures actually stop: `end`, or — for a period still in progress — the
   * instant the comparison is cut at. The previous side uses the same civil day offset
   * and local clock time where its calendar span permits it.
   */
  effectiveEnd: iso,
  /** The first local date, in the tenant calendar: `1405/07/01`. */
  startLocal: z.string(),
  /** The last local date INCLUDED, in the tenant calendar. */
  endLocalInclusive: z.string(),
});

export const REPORT_COMPARISON_ISSUES = [
  'PERIOD_NOT_STARTED',
  'SHORTER_BASELINE',
  'TENANT_HISTORY_INCOMPLETE',
  'LEGACY_BASELINE_UNVERIFIED',
] as const;
export type ReportComparisonIssue = (typeof REPORT_COMPARISON_ISSUES)[number];

export const reportPeriodSchema = z.object({
  range: z.enum(REPORT_RANGES),
  timezone: z.string(),
  calendar: z.enum(CALENDARS),
  granularity: z.enum(REPORT_GRANULARITIES),
  current: reportPeriodSideSchema,
  previous: reportPeriodSideSchema,
  /** The two periods have different nominal lengths (a 31-day month against a 30-day one). */
  lengthsDiffer: z.boolean(),
  /** Period totals remain valid as recorded; this pair cannot support a growth percentage. */
  comparisonIssue: z.enum(REPORT_COMPARISON_ISSUES).optional(),
  /** When the server computed the figures. The UI's "last updated". */
  generatedAt: iso,
});
export type ReportPeriodResponse = z.infer<typeof reportPeriodSchema>;

export const countComparisonSchema = z.object({ current: count, previous: count });
export type CountComparison = z.infer<typeof countComparisonSchema>;

/** Money compared per currency. Never summed across currencies. */
export const moneyComparisonSchema = z.array(
  z.object({
    currency: z.enum(CURRENCY_CODES),
    current: minorString,
    previous: minorString,
  }),
);
export type MoneyComparison = z.infer<typeof moneyComparisonSchema>;

export const reportSummaryResponseSchema = z.object({
  period: reportPeriodSchema,
  sales: countComparisonSchema,
  revenue: moneyComparisonSchema,
  grossValue: moneyComparisonSchema,
  discount: moneyComparisonSchema,
  successfulOrders: countComparisonSchema,
  newUsers: countComparisonSchema,
  newBuyers: countComparisonSchema,
  newServices: countComparisonSchema,
  newTrialServices: countComparisonSchema,
  renewals: countComparisonSchema,
  walletTopupCount: countComparisonSchema,
  walletTopup: moneyComparisonSchema,
  /** Gauges, now. No comparison: there is no stored history of a state. */
  activeServices: count,
  activeCustomers: count,
});
export type ReportSummaryResponse = z.infer<typeof reportSummaryResponseSchema>;

/** Slow dashboard figures only. The sales comparisons already come from the dashboard. */
export const dashboardExtrasSchema = reportSummaryResponseSchema.pick({
  period: true,
  newBuyers: true,
  newServices: true,
  newTrialServices: true,
  walletTopupCount: true,
  walletTopup: true,
  activeCustomers: true,
});
export type DashboardExtras = z.infer<typeof dashboardExtrasSchema>;

export const reportBucketSchema = z.object({
  index: count,
  start: iso,
  end: iso,
  /** The bucket as the tenant reads it: an hour, a date, a date range or a month. */
  label: z.string(),
  /** Exact, as an integer string. Null for a bucket that has not started yet. */
  value: minorString.nullable(),
});
export type ReportBucket = z.infer<typeof reportBucketSchema>;

export const reportTrendResponseSchema = z.object({
  period: reportPeriodSchema,
  metric: z.enum(REPORT_TREND_METRICS),
  /** The currency a REVENUE series is in; null for a count. */
  currency: z.enum(CURRENCY_CODES).nullable(),
  /** Every currency revenue was taken in during either period. */
  currencies: z.array(z.enum(CURRENCY_CODES)),
  current: z.array(reportBucketSchema),
  previous: z.array(reportBucketSchema),
});
export type ReportTrendResponse = z.infer<typeof reportTrendResponseSchema>;

export const reportProductRowSchema = z.object({
  rank: count,
  /** Navigation only. The title below is the SNAPSHOT the product was sold under. */
  productId: z.string(),
  title: z.string(),
  categoryName: z.string().nullable(),
  categoryEmoji: z.string().nullable(),
  /** The product's lifecycle NOW, the one current fact a history row shows. */
  productStatus: z.string().nullable(),
  orders: count,
  quantity: count,
  revenue: minorString,
  currency: z.enum(CURRENCY_CODES),
});
export type ReportProductRow = z.infer<typeof reportProductRowSchema>;

export const reportProductsResponseSchema = z.object({
  period: reportPeriodSchema,
  by: z.enum(REPORT_PRODUCT_RANKINGS),
  rows: z.array(reportProductRowSchema),
  page: count,
  limit: count,
  totalRows: count,
});
export type ReportProductsResponse = z.infer<typeof reportProductsResponseSchema>;

const moneyTotals = z.array(z.object({ currency: z.enum(CURRENCY_CODES), amount: minorString }));

export const reportServicesResponseSchema = z.object({
  period: reportPeriodSchema,
  newServices: countComparisonSchema,
  newTrialServices: countComparisonSchema,
  activeServices: count,
  states: z.array(z.object({ state: z.enum(SERVICE_STATES), count })),
  operations: z.array(
    z.object({
      purpose: z.enum(ORDER_PURPOSES),
      orders: countComparisonSchema,
      revenue: moneyComparisonSchema,
    }),
  ),
  /** Bytes of METERED traffic sold. An unlimited line is counted, never added as zero. */
  trafficSoldBytes: minorString,
  unlimitedTrafficLines: count,
});
export type ReportServicesResponse = z.infer<typeof reportServicesResponseSchema>;

/** Service, traffic and failure figures. There is deliberately no money in this shape. */
const infrastructureFigures = {
  servicesCreated: count,
  activeServices: count,
  trafficSoldBytes: minorString,
  unlimitedTrafficLines: count,
  provisioningFailures: count,
};

export const reportInfrastructureResponseSchema = z.object({
  period: reportPeriodSchema,
  panels: z.array(
    z.object({
      panelId: z.string(),
      panelName: z.string(),
      providerType: z.string(),
      ...infrastructureFigures,
    }),
  ),
  providers: z.array(z.object({ providerType: z.string(), ...infrastructureFigures })),
  truncated: z.boolean(),
  /** Always false in this release: no single location is recorded for a service. */
  locationSupported: z.literal(false),
});
export type ReportInfrastructureResponse = z.infer<typeof reportInfrastructureResponseSchema>;

const paymentFigures = {
  attempts: count,
  confirmed: count,
  failed: count,
  cancelled: count,
  expired: count,
  pending: count,
  unknown: count,
  /** confirmed / (confirmed + failed + cancelled + expired), in basis points; null on 0/0. */
  successRateBasisPoints: z.number().int().min(0).max(10_000).nullable(),
  confirmedAmount: moneyTotals,
};

export const reportPaymentsResponseSchema = z.object({
  period: reportPeriodSchema,
  rows: z.array(
    z.object({
      method: z.enum(PAYMENT_METHODS),
      /** The route code the payment was offered through, as stored; null for none. */
      provider: z.string().nullable(),
      kind: z.enum(REPORT_PAYMENT_KINDS),
      ...paymentFigures,
    }),
  ),
  totals: z.object(paymentFigures),
});
export type ReportPaymentsResponse = z.infer<typeof reportPaymentsResponseSchema>;

export const reportWalletResponseSchema = z.object({
  period: reportPeriodSchema,
  reasons: z.array(
    z.object({
      reason: z.enum(LEDGER_REASONS),
      direction: z.enum(LEDGER_DIRECTIONS),
      group: z.enum(WALLET_REPORT_GROUPS),
      currency: z.enum(CURRENCY_CODES),
      entries: count,
      amount: minorString,
    }),
  ),
  /**
   * Per group, the NET ledger effect: credits positive, debits negative, by the ledger's
   * own sign rule. SPENDING is therefore negative, and a group holding both directions
   * (ADMINISTRATIVE) nets them instead of adding a debit to a credit total.
   */
  groups: z.array(
    z.object({
      group: z.enum(WALLET_REPORT_GROUPS),
      currency: z.enum(CURRENCY_CODES),
      entries: count,
      amount: minorString,
    }),
  ),
  /** Σ signed entries up to now, per currency: the stored value customers hold. */
  balances: moneyTotals,
});
export type ReportWalletResponse = z.infer<typeof reportWalletResponseSchema>;

const moneyCountTotals = z.array(
  z.object({ currency: z.enum(CURRENCY_CODES), amount: minorString, entries: count }),
);

export const reportReferralsResponseSchema = z.object({
  period: reportPeriodSchema,
  signups: countComparisonSchema,
  /** Of THIS period's signups, how many have bought at least once, to date. */
  convertedBuyers: count,
  conversionBasisPoints: z.number().int().min(0).max(10_000).nullable(),
  signupGifts: moneyCountTotals,
  commissions: moneyCountTotals,
  commissionReversals: moneyCountTotals,
  referredSales: count,
  referredRevenue: moneyTotals,
  topReferrers: z.object({
    by: z.enum(REPORT_REFERRER_RANKINGS),
    /** The currency REVENUE and COMMISSION rankings are ordered by. */
    rankingCurrency: z.enum(CURRENCY_CODES),
    page: count,
    limit: count,
    totalRows: count,
    rows: z.array(
      z.object({
        rank: count,
        /** A link to the canonical customer page. */
        referrerId: z.string(),
        /** As the customer is named now; null when Telegram gave none. */
        referrerName: z.string().nullable().default(null),
        signups: count,
        convertedBuyers: count,
        revenue: moneyTotals,
        commission: moneyTotals,
      }),
    ),
  }),
});
export type ReportReferralsResponse = z.infer<typeof reportReferralsResponseSchema>;

export const reportResellersResponseSchema = z.object({
  period: reportPeriodSchema,
  rows: z.array(
    z.object({
      /** A link to the canonical customer page. */
      resellerCustomerId: z.string(),
      /** As the customer is named now; null when Telegram gave none. */
      resellerName: z.string().nullable().default(null),
      kind: resellerKindSchema.default('DIRECT'),
      tierName: z.string(),
      status: z.string(),
      orders: count,
      sales: moneyTotals,
      services: count,
      /**
       * Reseller credit was removed (owner decision, 2026-10-01): a ZERO amount in the
       * selling currency, never a limit. Zero rather than null so a browser bundle from
       * before the decision, which requires a money object, still parses the report; null
       * stays accepted so this schema reads both.
       */
      creditLimit: moneySchema.nullable(),
      /**
       * How far below zero the reseller's wallet is now, in the selling currency: a legacy
       * debt from before credit was removed, shown as it is. Zero for everyone else.
       */
      creditInUse: moneySchema.nullable(),
    }),
  ),
  truncated: z.boolean(),
});
export type ReportResellersResponse = z.infer<typeof reportResellersResponseSchema>;

export const reportFailuresResponseSchema = z.object({
  period: reportPeriodSchema,
  payments: z.object({ failed: count, cancelled: count, expired: count, unknownNow: count }),
  provisioning: z.object({ failed: count, abandoned: count }),
  commercialOperations: z.object({ failed: count, abandoned: count }),
  operationsUnknownNow: count,
  /** Failed operations by structured failure kind; the provider's own text is never read. */
  byFailureKind: z.array(z.object({ failureKind: z.string().nullable(), count })),
  ordersRefunded: count,
});
export type ReportFailuresResponse = z.infer<typeof reportFailuresResponseSchema>;

export const reportOrderRowSchema = z.object({
  orderId: z.string(),
  settledAt: iso,
  purpose: z.enum(ORDER_PURPOSES),
  title: z.string(),
  categoryName: z.string().nullable(),
  subtotal: minorString,
  discount: minorString,
  total: minorString,
  currency: z.enum(CURRENCY_CODES),
  paymentMethod: z.enum(PAYMENT_METHODS).nullable(),
  paymentProvider: z.string().nullable(),
  /** A link to the canonical customer page, and nothing about the customer. */
  customerId: z.string(),
});
export type ReportOrderRow = z.infer<typeof reportOrderRowSchema>;

export const reportOrdersResponseSchema = z.object({
  period: reportPeriodSchema,
  rows: z.array(reportOrderRowSchema),
  nextCursor: z.string().nullable(),
});
export type ReportOrdersResponse = z.infer<typeof reportOrdersResponseSchema>;

export const reportPaymentAttemptRowSchema = z.object({
  paymentId: z.string(),
  reference: z.string(),
  createdAt: iso,
  method: z.enum(PAYMENT_METHODS),
  provider: z.string().nullable(),
  kind: z.enum(REPORT_PAYMENT_KINDS),
  state: z.enum(PAYMENT_STATES),
  amount: minorString,
  currency: z.enum(CURRENCY_CODES),
  orderId: z.string().nullable(),
});

export const reportPaymentAttemptsResponseSchema = z.object({
  period: reportPeriodSchema,
  rows: z.array(reportPaymentAttemptRowSchema),
  nextCursor: z.string().nullable(),
});
export type ReportPaymentAttemptsResponse = z.infer<typeof reportPaymentAttemptsResponseSchema>;

export const reportOperationRowSchema = z.object({
  operationId: z.string(),
  serviceId: z.string(),
  orderId: z.string().nullable(),
  panelId: z.string(),
  panelName: z.string().nullable(),
  type: z.enum(OPERATION_TYPES),
  state: z.enum(OPERATION_STATES),
  failureKind: z.string().nullable(),
  completedAt: iso,
});

export const reportOperationsResponseSchema = z.object({
  period: reportPeriodSchema,
  rows: z.array(reportOperationRowSchema),
  nextCursor: z.string().nullable(),
});
export type ReportOperationsResponse = z.infer<typeof reportOperationsResponseSchema>;

// --- Financial statement (Phase E2) ---------------------------------------------

/**
 * Phase E2 — Financial Reports V2 (`docs/financial-reports.md`).
 *
 * A STATEMENT over the existing ledger, payment and order rows, in three sections that are
 * never added to each other:
 *
 * - **Sales** — revenue recognised when an order's money was taken (`settled_at`), whatever
 *   happened to it later. A refund is its own line on the day it COMPLETED. So a closed
 *   period never changes, and a refunded sale is a sale and a refund, never neither.
 * - **Cash from customers** — money that arrived from OUTSIDE (a confirmed non-wallet
 *   payment, or a receipt credited to a wallet), before any provider deduction, with the
 *   gateway fee the customer bore beside the principal.
 * - **Wallet** — the stored value the tenant owes, and every reason it moved.
 *
 * A wallet top-up is cash and a wallet credit, never a sale. The wallet purchase that later
 * spends it is a sale and a wallet debit, never cash. Neither is counted twice in any one
 * section, and no figure adds two sections together. There is no profit: no attributable
 * cost exists (`docs/financial-reports.md` §6), so a field for it does not exist either.
 */
/** `granularity` absent: by the period's length — a day or up to 31 days daily, then weekly, then monthly. */
export const reportFinancialQuerySchema = z.object({
  granularity: z.enum(FINANCIAL_GRANULARITIES).optional(),
});

/** The automatic financial granularity: the report one, with an hour read as a day. */
export function financialGranularityFor(localDays: number): FinancialGranularity {
  const auto = reportGranularityFor(localDays);
  return auto === 'HOUR' ? 'DAY' : auto;
}

/** One currency's lines for one bucket, or for the whole period. Never across currencies. */
export const financialLinesSchema = z.object({
  currency: z.enum(CURRENCY_CODES),
  /** Sales recognised at settlement (`finance.sales`). */
  salesCount: count,
  grossSales: minorString,
  discounts: minorString,
  sales: minorString,
  /** Refunds completed in the bucket (`finance.refunds`), all channels, and the two split. */
  refundCount: count,
  refunds: minorString,
  refundsToWallet: minorString,
  refundsPaidOut: minorString,
  /** sales − refunds (`finance.net_sales`). */
  netSales: minorString,
  /** External money confirmed in the bucket (`finance.customer_paid`). */
  externalPayments: count,
  principalReceived: minorString,
  customerFees: minorString,
  customerPaid: minorString,
  /** Receipts credited to a wallet instead of confirmed (`finance.receipt_credits`). */
  receiptCredits: minorString,
  /** Wallet movements of the bucket (`finance.wallet_liability`), each a positive magnitude. */
  walletTopups: minorString,
  walletSpending: minorString,
  /** Net of their reversals: credits − reversal debits. May be negative. */
  cashbackNet: minorString,
  commissionNet: minorString,
  gifts: minorString,
});
export type FinancialLines = z.infer<typeof financialLinesSchema>;

export const financialBucketSchema = z.object({
  index: count,
  start: iso,
  end: iso,
  label: z.string(),
  /** Null for a bucket that has not begun; otherwise one entry per currency with activity. */
  lines: z.array(financialLinesSchema).nullable(),
});
export type FinancialBucket = z.infer<typeof financialBucketSchema>;

export const reportFinancialResponseSchema = z.object({
  period: reportPeriodSchema,
  granularity: z.enum(FINANCIAL_GRANULARITIES),
  buckets: z.array(financialBucketSchema),
  /** The period's lines per currency. Each is the sum of the buckets' lines, exactly. */
  totals: z.array(financialLinesSchema),
  /** Sales by the method and route of the order's confirmed payment; null method = none needed. */
  salesByChannel: z.array(
    z.object({
      method: z.enum(PAYMENT_METHODS).nullable(),
      provider: z.string().nullable(),
      currency: z.enum(CURRENCY_CODES),
      orders: count,
      sales: minorString,
    }),
  ),
  /** External money by route and by what it paid for. */
  cashByRoute: z.array(
    z.object({
      method: z.enum(PAYMENT_METHODS),
      provider: z.string().nullable(),
      kind: z.enum(REPORT_PAYMENT_KINDS),
      currency: z.enum(CURRENCY_CODES),
      payments: count,
      principal: minorString,
      customerFees: minorString,
      customerPaid: minorString,
    }),
  ),
  /** Sales and refunds per product, by the snapshot title. Bounded by REPORT_ENTITY_ROWS_MAX. */
  byProduct: z.array(
    z.object({
      productId: z.string(),
      title: z.string(),
      currency: z.enum(CURRENCY_CODES),
      orders: count,
      sales: minorString,
      refunds: minorString,
    }),
  ),
  byProductTruncated: z.boolean(),
  /** The part of sales bought by resellers: what they were charged. */
  resellerSales: z.array(
    z.object({ currency: z.enum(CURRENCY_CODES), orders: count, sales: minorString }),
  ),
  /** The stored-value liability: opening + Σ movements = closing, per currency. */
  wallet: z.array(
    z.object({
      currency: z.enum(CURRENCY_CODES),
      opening: minorString,
      closing: minorString,
      movements: z.array(z.object({ group: z.enum(WALLET_REPORT_GROUPS), amount: minorString })),
    }),
  ),
  /**
   * What the provider kept is not recorded anywhere this installation can read: a provider
   * reports its amounts as diagnostics only (WP18), and no fee it deducted is stored. So the
   * fee the PLATFORM bore, and therefore what was net received after it, are not reported.
   */
  providerFeeRecorded: z.literal(false),
  /** No cost is attributable to a sale, so no profit is computed. */
  profitSupported: z.literal(false),
});
export type ReportFinancialResponse = z.infer<typeof reportFinancialResponseSchema>;

// --- Routes ---------------------------------------------------------------------

export const REPORT_ROUTES = {
  financial: '/reports/financial',
  summary: '/reports/summary',
  dashboardExtras: '/reports/summary/dashboard',
  trend: '/reports/trend',
  products: '/reports/products',
  services: '/reports/services',
  infrastructure: '/reports/infrastructure',
  payments: '/reports/payments',
  wallet: '/reports/wallet',
  referrals: '/reports/referrals',
  resellers: '/reports/resellers',
  failures: '/reports/failures',
  orders: '/reports/orders',
  paymentAttempts: '/reports/payment-attempts',
  operations: '/reports/operations',
  export: '/reports/export',
} as const;
