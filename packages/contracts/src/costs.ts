import { z } from 'zod';
import { currencyCodeSchema } from './money.js';
import { FX_SOURCES, type FxSource } from './fx.js';
import { PAYMENT_GATEWAY_PROVIDERS } from './payment-gateways.js';

/**
 * W12, first part: what a sale cost the shop, as evidence.
 *
 * Nothing here is a profit figure and nothing here moves money. The owner states costs; settlement
 * copies the ones in force onto the order, once; what was really charged is added later as an
 * observation. A cost nobody stated is UNKNOWN and is never read as zero.
 */
export const COST_ROUTES = {
  estimateHistory: '/costs/estimates/history',
  previewEstimates: '/costs/estimates/preview',
  applyEstimates: '/costs/estimates/apply',
  rules: '/costs/rules',
  order: '/costs/orders/:orderId',
  observations: '/costs/orders/:orderId/observations',
} as const;

/**
 * What was paid for. They add up; two statements of ONE component do not — the product's own
 * replaces its panel's.
 *
 * - `PROCUREMENT` — buying the thing that was sold.
 * - `SUPPLIER` — what the reseller or wholesaler behind it charges on top.
 * - `PROVIDER` — the panel, server or traffic it runs on.
 * - `PAYMENT_FEE` — the provider charge, observed or estimated at settlement.
 * - `COMPENSATION` — an incremental cost, beyond the principal refunded or wallet reward recorded.
 */
export const COST_COMPONENTS = [
  'PROCUREMENT',
  'SUPPLIER',
  'PROVIDER',
  'PAYMENT_FEE',
  'COMPENSATION',
] as const;
export type CostComponent = (typeof COST_COMPONENTS)[number];
export const RULE_COST_COMPONENTS = ['PROCUREMENT', 'SUPPLIER', 'PROVIDER'] as const;
export type RuleCostComponent = (typeof RULE_COST_COMPONENTS)[number];
export const COST_LINE_COMPONENTS = [...RULE_COST_COMPONENTS, 'PAYMENT_FEE'] as const;
export type CostLineComponent = (typeof COST_LINE_COMPONENTS)[number];
export const COST_LINE_SOURCES = [
  'RULE',
  'DIGITAL_VARIANT',
  'GATEWAY_SETTING',
  'HISTORICAL_ESTIMATE',
  'TRAFFIC_SETTING',
] as const;
export type CostLineSource = (typeof COST_LINE_SOURCES)[number];

export const GATEWAY_COST_RATES_SETTING = 'costs.gateway_fee_rates' as const;
export const gatewayCostRatesSchema = z.partialRecord(
  z.enum(PAYMENT_GATEWAY_PROVIDERS),
  z.strictObject({
    basisPoints: z.number().int().min(0).max(10_000),
    basis: z.enum(['INITIAL', 'FINAL']),
  }),
);
export type GatewayCostRates = z.infer<typeof gatewayCostRatesSchema>;

export const COST_SUBJECTS = ['PRODUCT', 'PANEL'] as const;
export type CostSubject = (typeof COST_SUBJECTS)[number];

/** What the stated amount is for. `PER_GB` and `PER_DAY` use what the order sold. */
export const COST_BASES = ['PER_ORDER', 'PER_GB', 'PER_DAY'] as const;
export type CostBasis = (typeof COST_BASES)[number];
/** Also `PER_UNIT`: a digital variant's own cost, taken with its quantity from the order line. */
export const COST_LINE_BASES = [
  ...COST_BASES,
  'PER_UNIT',
  'PERCENT_INITIAL',
  'PERCENT_FINAL',
] as const;
export type CostLineBasis = (typeof COST_LINE_BASES)[number];

const MAX_MINOR = 9_223_372_036_854_775_807n;
export const costAmountSchema = z
  .string()
  .regex(/^(?:0|[1-9][0-9]{0,18})$/)
  .refine((value) => BigInt(value) <= MAX_MINOR);

export const FUTURE_COST_RULES_SETTING = 'costs.future_estimates' as const;
const trafficRateToman = z.number().int().min(0).max(1_000_000_000);
export const futureCostRulesSchema = z
  .strictObject({
    sales: z.boolean(),
    time: z.boolean(),
    trial: z.boolean(),
    gift: z.boolean(),
    rateToman: trafficRateToman,
  })
  .refine((value) => value.rateToman > 0 || !(value.sales || value.trial || value.gift), {
    path: ['rateToman'],
    message: 'Enter a positive rate before enabling volume charges.',
  });
export type FutureCostRules = z.infer<typeof futureCostRulesSchema>;
export const HISTORICAL_COST_KINDS = ['SALES', 'TIME', 'TRIAL', 'GIFT'] as const;
export type HistoricalCostKind = (typeof HISTORICAL_COST_KINDS)[number];

// A bounded batch identified by the exact eligible order set and its frozen volumes.
export const HISTORICAL_COST_BATCH = 500;
export const historicalCostInputSchema = z
  .strictObject({
    start: z.iso.datetime(),
    end: z.iso.datetime(),
    rateToman: trafficRateToman.default(0),
    kind: z.enum(HISTORICAL_COST_KINDS).optional(),
  })
  .refine((value) => (value.kind === 'TIME' ? value.rateToman === 0 : value.rateToman > 0), {
    path: ['rateToman'],
    message: 'Time-only extensions cost zero. Traffic requires an explicit positive rate.',
  });
export const historicalCostApplySchema = historicalCostInputSchema.safeExtend({
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  confirmed: z.literal(true),
  idempotencyKey: z.string().min(8).max(200),
});
export const historicalCostPreviewSchema = z.strictObject({
  count: z.number().int().nonnegative(),
  trafficBytes: z.string().regex(/^\d+$/),
  costToman: z.string().regex(/^\d+$/),
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  more: z.boolean(),
});
export const historicalCostHistorySchema = z.strictObject({
  items: z.array(
    historicalCostPreviewSchema.pick({ count: true, trafficBytes: true, costToman: true }).extend({
      id: z.uuid(),
      recordedAt: z.iso.datetime(),
      recordedBy: z.string(),
      kind: z.enum(HISTORICAL_COST_KINDS),
      rateToman: z.number().int().nonnegative(),
      start: z.iso.datetime(),
      end: z.iso.datetime(),
    }),
  ),
});
export type HistoricalCostHistory = z.infer<typeof historicalCostHistorySchema>;
export type HistoricalCostInput = z.infer<typeof historicalCostInputSchema>;
export type HistoricalCostApply = z.infer<typeof historicalCostApplySchema>;
export type HistoricalCostPreview = z.infer<typeof historicalCostPreviewSchema>;

/** The rate one foreign amount was turned into the order's currency by, kept with the figure. */
export const costFxSchema = z.object({
  base: currencyCodeSchema,
  quote: currencyCodeSchema,
  mantissa: z.string(),
  scale: z.number().int().min(0).max(8),
  /** `UNIT`: two units of one money (toman and rial), exact by definition. */
  source: z.enum([...FX_SOURCES, 'UNIT']),
  fetchedAt: z.iso.datetime().nullable(),
  quoteId: z.string().nullable(),
});
export type CostFx = z.infer<typeof costFxSchema>;
export type CostFxSource = FxSource | 'UNIT';

/** One statement of one cost, from a moment on. Append-only: a change is a new version. */
export const costRuleSchema = z.object({
  id: z.uuid(),
  subject: z.enum(COST_SUBJECTS),
  subjectId: z.uuid(),
  subjectTitle: z.string().nullable(),
  component: z.enum(RULE_COST_COMPONENTS),
  basis: z.enum(COST_BASES),
  /** Null: from here on the cost is not known, which is not the same as zero. */
  amountMinor: costAmountSchema.nullable(),
  currency: currencyCodeSchema,
  effectiveFrom: z.iso.datetime(),
  /** The one a sale made now would take. */
  inForce: z.boolean(),
  note: z.string().nullable(),
  recordedAt: z.iso.datetime(),
  recordedBy: z.uuid(),
});
export type CostRule = z.infer<typeof costRuleSchema>;

export const COST_RULES_PAGE_MAX = 100;
export const costRulesQuerySchema = z.object({
  subject: z.enum(COST_SUBJECTS).optional(),
  subjectId: z.uuid().optional(),
  cursor: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(COST_RULES_PAGE_MAX).default(50),
});
export const costRulesPageSchema = z.object({
  items: z.array(costRuleSchema),
  nextCursor: z.uuid().nullable(),
});
export type CostRulesPage = z.infer<typeof costRulesPageSchema>;

const note = z.string().trim().min(1).max(500);
export const recordCostRuleRequestSchema = z.strictObject({
  idempotencyKey: z.string().min(8).max(255),
  subject: z.enum(COST_SUBJECTS),
  subjectId: z.uuid(),
  component: z.enum(RULE_COST_COMPONENTS),
  basis: z.enum(COST_BASES),
  amountMinor: costAmountSchema.nullable(),
  currency: currencyCodeSchema,
  /** Absent: from now. Never in the past: a sale already made keeps the cost it was made with. */
  effectiveFrom: z.iso.datetime().optional(),
  note: note.optional(),
});
export type RecordCostRuleRequest = z.infer<typeof recordCostRuleRequestSchema>;

/**
 * - `NOT_CAPTURED` — settled before cost capture existed, or not settled at all.
 * - `UNKNOWN` — captured, and no cost was stated for what was sold.
 * - `PARTIAL` — some of it could not be computed or turned into the order's currency.
 * - `RECORDED` — every stated cost is there, in the order's currency.
 */
export const ORDER_COST_STATUSES = ['NOT_CAPTURED', 'UNKNOWN', 'PARTIAL', 'RECORDED'] as const;
export type OrderCostStatus = (typeof ORDER_COST_STATUSES)[number];

export const COST_EVIDENCE_KINDS = ['INVOICE', 'STATEMENT', 'PROVIDER_REPORT'] as const;
export type CostEvidenceKind = (typeof COST_EVIDENCE_KINDS)[number];

export const orderCostObservationSchema = z.object({
  id: z.uuid(),
  component: z.enum(COST_COMPONENTS),
  /** Null: a correction that withdraws the one it replaces. */
  amountMinor: costAmountSchema.nullable(),
  currency: currencyCodeSchema,
  /** In the order's currency; null when no rate was known when it was recorded. */
  convertedMinor: costAmountSchema.nullable(),
  fx: costFxSchema.nullable(),
  evidence: z.enum(COST_EVIDENCE_KINDS),
  reference: z.string(),
  note: z.string().nullable(),
  observedAt: z.iso.datetime(),
  recordedAt: z.iso.datetime(),
  recordedBy: z.uuid(),
  supersedesId: z.uuid().nullable(),
  /** Only on a reconciled purchase or its revisions. Corrections retain the purchase currency. */
  supplier: z.object({ currency: currencyCodeSchema, mayCorrect: z.boolean() }).optional(),
  /** No later correction replaces it. */
  current: z.boolean(),
});
export type OrderCostObservation = z.infer<typeof orderCostObservationSchema>;

export const orderCostSchema = z.object({
  orderId: z.uuid(),
  status: z.enum(ORDER_COST_STATUSES),
  capturedAt: z.iso.datetime().nullable(),
  currency: currencyCodeSchema,
  /** The costs in force when the order settled. Never changed afterwards. */
  lines: z.array(
    z.object({
      component: z.enum(COST_LINE_COMPONENTS),
      source: z.enum(COST_LINE_SOURCES),
      ruleId: z.uuid().nullable(),
      basis: z.enum(COST_LINE_BASES),
      unitMinor: costAmountSchema,
      currency: currencyCodeSchema,
      /** Null when what was sold has no such quantity: unlimited traffic at a price per GB. */
      amountMinor: costAmountSchema.nullable(),
      convertedMinor: costAmountSchema.nullable(),
      fx: costFxSchema.nullable(),
    }),
  ),
  observations: z.array(orderCostObservationSchema),
  /**
   * One figure per component, in the order's currency: what was really charged where that is
   * recorded, otherwise what was stated at settlement. Never both. Null is not known.
   */
  effective: z.array(
    z.object({
      component: z.enum(COST_COMPONENTS),
      basis: z.enum(['ACTUAL', 'ESTIMATE']),
      convertedMinor: costAmountSchema.nullable(),
    }),
  ),
  /**
   * The order's other money, each read from its own record so that none is taken for a cost or
   * counted twice: `paid` is already `listed` less `discount`, and a refund, cashback and
   * commission are movements of their own.
   */
  movements: z.object({
    listedMinor: costAmountSchema,
    discountMinor: costAmountSchema,
    paidMinor: costAmountSchema,
    refundedMinor: costAmountSchema,
    /** Net of what was taken back; may be negative only if more was reversed than credited. */
    cashbackMinor: z.string(),
    commissionMinor: z.string(),
    /** What the customer paid on top for the gateway. Not a cost of the shop. */
    customerFeeMinor: costAmountSchema,
  }),
  profit: z
    .object({
      grossMinor: z.string().nullable(),
      netMinor: z.string().nullable(),
    })
    .optional(),
});
export type OrderCost = z.infer<typeof orderCostSchema>;

/** Both writes answer with the row they added. */
export const recordedCostSchema = z.object({ id: z.uuid() });

export const recordCostObservationRequestSchema = z
  .strictObject({
    idempotencyKey: z.string().min(8).max(255),
    component: z.enum(COST_COMPONENTS),
    amountMinor: costAmountSchema.nullable(),
    currency: currencyCodeSchema,
    evidence: z.enum(COST_EVIDENCE_KINDS),
    /** The invoice, statement line or report the amount is read from. */
    reference: z.string().trim().min(1).max(200),
    observedAt: z.iso.datetime(),
    note: note.optional(),
    /** The observation this corrects. Without it, one more charge of the same kind. */
    supersedesId: z.uuid().optional(),
  })
  .refine(
    ({ amountMinor, supersedesId }) => amountMinor !== null || supersedesId !== undefined,
    'Only a correction can withdraw an amount',
  );
export type RecordCostObservationRequest = z.infer<typeof recordCostObservationRequestSchema>;
