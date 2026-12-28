import { z } from 'zod';
import { currencyCodeSchema } from './money.js';
import { orderPurposeSchema } from './commerce.js';
import { BUSINESS_DOMAINS } from './business-domain.js';
import { costAmountSchema } from './costs.js';
import {
  FINANCIAL_GRANULARITIES,
  REPORT_CUSTOM_RANGE_MAX_DAYS,
  reportPeriodSchema,
} from './reporting.js';

/**
 * Profit and loss, and the running costs the owner records (W12, second part).
 *
 * How it is computed, once and for every figure below:
 *
 * - Net revenue = list price − discounts − refunds. An order counts once, when it settles, whether
 *   it was paid at a gateway or from the wallet. A refund counts when it completes. A wallet
 *   top-up, transfer or withdrawal is neither revenue nor cost.
 * - An order whose cost is not known is not treated as free: its revenue is taken out before gross
 *   profit and shown on its own line.
 * - Gross profit = net revenue − revenue without a cost − direct cost − gateway fees − commission
 *   and wallet rewards.
 * - Operating profit = gross profit − recorded running costs. A cost shared by the whole shop is
 *   taken from the whole shop only; it is never divided between sections by a rule nobody chose.
 *
 * One currency at a time. Amounts are signed minor units as text.
 */
export const PROFIT_SECTIONS = ['ALL', ...BUSINESS_DOMAINS] as const;
export type ProfitSection = (typeof PROFIT_SECTIONS)[number];

export const EXPENSE_CATEGORIES = [
  'INFRASTRUCTURE',
  'DOMAINS',
  'ADVERTISING',
  'STAFF',
  'SOFTWARE',
  'OTHER',
] as const;
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];
/** What a running cost belongs to. `SHARED` is the whole shop. */
export const EXPENSE_SCOPES = ['SHARED', ...BUSINESS_DOMAINS] as const;
export type ExpenseScope = (typeof EXPENSE_SCOPES)[number];

export const PROFIT_ROUTES = {
  report: '/reports/profit',
  missing: '/reports/profit/orders-without-cost',
  expenses: '/reports/expenses',
  recordExpense: '/reports/expenses/record',
  voidExpense: '/reports/expenses/void',
} as const;

/** Beside the period's own keys (`reportRangeQuerySchema`). */
export const profitQuerySchema = z.strictObject({
  section: z.enum(PROFIT_SECTIONS).default('ALL'),
  granularity: z.enum(FINANCIAL_GRANULARITIES).optional(),
  /** Absent: the currency the shop sells in. */
  currency: currencyCodeSchema.optional(),
});
export type ProfitQuery = z.infer<typeof profitQuerySchema>;

const count = z.number().int().nonnegative();
const signed = z.string().regex(/^-?(?:0|[1-9][0-9]*)$/u);

export const profitLinesSchema = z.strictObject({
  orders: count,
  listed: signed,
  discounts: signed,
  refunds: signed,
  netRevenue: signed,
  /** Net of what was refunded of the same orders. */
  revenueWithoutCost: signed,
  directCost: signed,
  /** What the gateways charged, less what customers paid on top for the same payments. */
  gatewayFees: signed,
  gatewayCustomerFees: signed.optional(),
  gatewayActualFees: signed.optional(),
  gatewayEstimatedFees: signed.optional(),
  compensation: signed.optional(),
  trafficGiftCost: signed.optional(),
  commission: signed,
  /** Cashback and wallet gifts: money a customer can spend here later. */
  rewards: signed,
  grossProfit: signed,
  expenses: signed,
  operatingProfit: signed,
});
export type ProfitLines = z.infer<typeof profitLinesSchema>;

export const profitCostQualitySchema = z.strictObject({
  /** Orders whose every known cost is a recorded charge. */
  actual: count,
  /** Orders whose cost is, at least in part, what was stated when they settled. */
  estimated: count,
  missing: count,
  /** The part of `directCost` that is an estimate. */
  estimatedCost: signed,
  /** Orders paid at a gateway whose fee nobody recorded. */
  ordersWithoutFee: count,
  trafficGiftsWithoutCost: count.optional(),
  /** Orders with a compensation observation that has no amount in the report currency. */
  ordersWithoutCompensationAmount: count.optional(),
});

export const profitReportSchema = z.strictObject({
  period: reportPeriodSchema,
  granularity: z.enum(FINANCIAL_GRANULARITIES),
  section: z.enum(PROFIT_SECTIONS),
  currency: currencyCodeSchema,
  /** Every currency with activity in the period, so none is left out silently. */
  currencies: z.array(currencyCodeSchema),
  totals: profitLinesSchema,
  quality: profitCostQualitySchema,
  /**
   * Running costs and wallet rewards that belong to no section. They are taken from the whole shop
   * only, so a single section states them here. Null for `ALL`.
   */
  sharedCosts: signed.nullable(),
  /**
   * Gift cards redeemed and credit an operator gave: customers can spend it, and whether it was
   * sold or given is not recorded, so it is stated here and is in no figure above.
   */
  unclassifiedCredit: signed,
  buckets: z.array(
    z.strictObject({
      index: count,
      start: z.iso.datetime(),
      end: z.iso.datetime(),
      label: z.string(),
      /** Null for a bucket that has not begun. */
      lines: profitLinesSchema.nullable(),
    }),
  ),
  sections: z.array(
    z.strictObject({ section: z.enum(BUSINESS_DOMAINS), lines: profitLinesSchema }),
  ),
  products: z.array(
    z.strictObject({
      key: z.string(),
      section: z.enum(BUSINESS_DOMAINS),
      title: z.string(),
      category: z.string().nullable(),
      lines: profitLinesSchema,
      missing: count,
      incompleteNet: z.boolean().optional(),
    }),
  ),
  audiences: z
    .array(
      z.strictObject({
        key: z.string(),
        section: z.enum(BUSINESS_DOMAINS),
        title: z.string(),
        lines: profitLinesSchema,
        missing: count,
        incompleteNet: z.boolean().optional(),
      }),
    )
    .optional(),
  categories: z.array(
    z.strictObject({
      key: z.string(),
      section: z.enum(BUSINESS_DOMAINS),
      title: z.string().nullable(),
      lines: profitLinesSchema,
      missing: count,
      incompleteNet: z.boolean().optional(),
    }),
  ),
});
export type ProfitReport = z.infer<typeof profitReportSchema>;

export const profitMissingQuerySchema = z.strictObject({
  section: z.enum(PROFIT_SECTIONS).default('ALL'),
  currency: currencyCodeSchema.optional(),
  cursor: z.string().min(1).max(120).optional(),
});
export const profitMissingPageSchema = z.strictObject({
  items: z.array(
    z.strictObject({
      orderId: z.uuid(),
      code: z.string().nullable(),
      section: z.enum(BUSINESS_DOMAINS),
      purpose: z.union([orderPurposeSchema, z.literal('DIGITAL_PRODUCT')]),
      title: z.string(),
      settledAt: z.iso.datetime(),
      currency: currencyCodeSchema,
      paidMinor: signed,
    }),
  ),
  nextCursor: z.string().nullable(),
});
export type ProfitMissingPage = z.infer<typeof profitMissingPageSchema>;

export const EXPENSE_PAGE = 25;
export const expenseSchema = z.strictObject({
  id: z.uuid(),
  title: z.string(),
  category: z.enum(EXPENSE_CATEGORIES),
  scope: z.enum(EXPENSE_SCOPES),
  amountMinor: costAmountSchema,
  currency: currencyCodeSchema,
  /** The start of the shop-local day it belongs to. */
  incurredAt: z.iso.datetime(),
  recordedAt: z.iso.datetime(),
  recordedBy: z.string().nullable(),
  /** A voided cost stays on record and is in no figure. */
  voided: z
    .strictObject({ at: z.iso.datetime(), by: z.string().nullable(), reason: z.string() })
    .nullable(),
});
export type Expense = z.infer<typeof expenseSchema>;
export const expenseQuerySchema = z.strictObject({
  category: z.enum(EXPENSE_CATEGORIES).optional(),
  search: z.string().trim().min(1).max(120).optional(),
  cursor: z.string().min(1).max(120).optional(),
});
export const expensePageSchema = z.strictObject({
  period: reportPeriodSchema,
  items: z.array(expenseSchema),
  nextCursor: z.string().nullable(),
  /** Of the whole period, before the filters, without voided rows. Per currency, never added up. */
  totals: z.array(
    z.strictObject({
      currency: currencyCodeSchema,
      count,
      amountMinor: signed,
      byCategory: z.array(
        z.strictObject({ category: z.enum(EXPENSE_CATEGORIES), amountMinor: signed }),
      ),
    }),
  ),
});
export type ExpensePage = z.infer<typeof expensePageSchema>;

const key = z.string().min(8).max(128);
export const expenseRecordSchema = z.strictObject({
  title: z.string().trim().min(2).max(120),
  category: z.enum(EXPENSE_CATEGORIES),
  scope: z.enum(EXPENSE_SCOPES),
  amountMinor: costAmountSchema.refine((value) => value !== '0', 'A cost of nothing is no cost.'),
  currency: currencyCodeSchema,
  /** The day it belongs to: an ISO date, in the shop's own time zone. Not after today. */
  day: z.iso.date(),
  idempotencyKey: key,
});
export const expenseVoidSchema = z.strictObject({
  id: z.uuid(),
  reason: z.string().trim().min(3).max(300),
  idempotencyKey: key,
});
export const expenseRecordedSchema = z.strictObject({ id: z.uuid() });
/** How far back a cost may be dated: as far as a report can be asked for. */
export const EXPENSE_MAX_AGE_DAYS = REPORT_CUSTOM_RANGE_MAX_DAYS;
