import { z } from 'zod';
import { BUSINESS_DOMAINS } from './business-domain.js';
import type { BusinessDomain } from './business-domain.js';
import { currencyCodeSchema, MAX_MONEY_AMOUNT_MINOR } from './money.js';
import type { PermissionKey } from './permissions.js';
import { FINANCIAL_GRANULARITIES, reportPeriodSchema } from './reporting.js';

/**
 * What customers bought from the whole shop: VPN and digital purchases read together.
 *
 * A purchase is a sale as the profit report counts one: an order that settled, whether it was
 * refunded later or not, without trials, prizes and imported history. `net` is what was paid for
 * it less what was refunded. Charging the wallet buys nothing and is in no figure.
 */
export const CUSTOMER_PURCHASES_PAGE = 20;
export const CUSTOMER_PURCHASES_TOP = 10;

/** Explicit purchase aggregate over settled sales in a half-open interval. Amounts are gross,
 * in the one named currency; count covers both sections and all currencies. */
export const customerPurchaseFilterSchema = z
  .strictObject({
    from: z.iso.datetime().nullable(),
    before: z.iso.datetime().nullable(),
    minCount: z.number().int().min(0).max(2147483647).nullable(),
    maxCount: z.number().int().min(0).max(2147483647).nullable(),
    currency: currencyCodeSchema.nullable(),
    minMinor: z
      .string()
      .regex(/^(0|[1-9][0-9]*)$/u)
      .max(19)
      .nullable(),
    maxMinor: z
      .string()
      .regex(/^(0|[1-9][0-9]*)$/u)
      .max(19)
      .nullable(),
  })
  .refine((f) => f.from === null || f.before === null || Date.parse(f.from) < Date.parse(f.before))
  .refine((f) => f.minCount === null || f.maxCount === null || f.minCount <= f.maxCount)
  .refine((f) => (f.minMinor === null && f.maxMinor === null) === (f.currency === null))
  .refine(
    (f) =>
      f.minMinor === null ||
      !/^(0|[1-9][0-9]*)$/u.test(f.minMinor) ||
      BigInt(f.minMinor) <= MAX_MONEY_AMOUNT_MINOR,
  )
  .refine(
    (f) =>
      f.maxMinor === null ||
      !/^(0|[1-9][0-9]*)$/u.test(f.maxMinor) ||
      BigInt(f.maxMinor) <= MAX_MONEY_AMOUNT_MINOR,
  )
  .refine(
    (f) =>
      f.minMinor === null ||
      f.maxMinor === null ||
      !/^(0|[1-9][0-9]*)$/u.test(f.minMinor) ||
      !/^(0|[1-9][0-9]*)$/u.test(f.maxMinor) ||
      BigInt(f.minMinor) <= BigInt(f.maxMinor),
  )
  .refine(
    (f) =>
      f.from !== null ||
      f.before !== null ||
      f.minCount !== null ||
      f.maxCount !== null ||
      f.currency !== null,
  );
export type CustomerPurchaseFilter = z.infer<typeof customerPurchaseFilterSchema>;

/** The permission each section's purchases are read under: the page its rows link to. */
export const CUSTOMER_PURCHASE_PERMISSIONS: Readonly<Record<BusinessDomain, PermissionKey>> = {
  VPN: 'orders.view',
  DIGITAL: 'digital.orders.view',
};

export const CUSTOMER_PURCHASE_ROUTES = {
  /** One customer's purchases (`users.view`, and each section under its own permission). */
  customer: (id: string) => `/users/${encodeURIComponent(id)}/purchases`,
  /** Every customer's, over a period (the owner's, as every financial report). */
  report: '/reports/customer-purchases',
  /** Same owner gate and effective window, without chart or customer detail. */
  digitalSales: '/reports/digital-sales',
} as const;

const count = z.number().int().nonnegative();
const signed = z.string().regex(/^-?(?:0|[1-9][0-9]*)$/u);
const section = z.enum(BUSINESS_DOMAINS);

export const customerPurchasesQuerySchema = z.strictObject({
  section: z.enum(['ALL', ...BUSINESS_DOMAINS]).default('ALL'),
  cursor: z.string().min(1).max(120).optional(),
});
export type CustomerPurchasesQuery = z.infer<typeof customerPurchasesQuerySchema>;

export const customerPurchasesPageSchema = z.strictObject({
  items: z.array(
    z.strictObject({
      orderId: z.uuid(),
      code: z.string().nullable(),
      section,
      /** What was bought, as the order froze it. */
      title: z.string(),
      quantity: z.number().int().positive(),
      settledAt: z.iso.datetime(),
      currency: currencyCodeSchema,
      paidMinor: signed,
      refundedMinor: signed,
    }),
  ),
  nextCursor: z.string().nullable(),
  /** Over every purchase of the sections the viewer may read, whatever the filter. */
  totals: z.array(
    z.strictObject({
      section,
      currency: currencyCodeSchema,
      orders: count,
      paidMinor: signed,
      refundedMinor: signed,
      lastAt: z.iso.datetime(),
    }),
  ),
  /** Sections left out because the viewer may not read their orders. */
  withheld: z.array(section),
});
export type CustomerPurchasesPage = z.infer<typeof customerPurchasesPageSchema>;

/** Beside the period's own keys (`reportRangeQuerySchema`). */
export const customerPurchasesReportQuerySchema = z.strictObject({
  granularity: z.enum(FINANCIAL_GRANULARITIES).optional(),
  /** Absent: the currency the shop sells in. */
  currency: currencyCodeSchema.optional(),
});
export type CustomerPurchasesReportQuery = z.infer<typeof customerPurchasesReportQuerySchema>;

export const customerPurchasesReportSchema = z.strictObject({
  period: reportPeriodSchema,
  granularity: z.enum(FINANCIAL_GRANULARITIES),
  currency: currencyCodeSchema,
  /** Every currency with a purchase or refund in the period, so none is left out silently. */
  currencies: z.array(currencyCodeSchema),
  /** Customers with a purchase that settled in the period. The three kinds add up to `total`. */
  buyers: z.strictObject({ total: count, vpnOnly: count, digitalOnly: count, both: count }),
  /** Digital sales across native currencies, independent of the selected chart currency. */
  digitalSales: z
    .strictObject({
      buyers: count,
      totals: z.array(
        z.strictObject({
          currency: currencyCodeSchema,
          orders: count,
          paidMinor: signed,
          refundedMinor: signed,
          netMinor: signed,
        }),
      ),
    })
    .optional(),
  orders: count,
  /** Paid in the period less refunded in the period, as the profit report's net revenue. */
  netMinor: signed,
  /** `net` over `buyers.total`, rounded down; null when nobody bought. */
  averageMinor: signed.nullable(),
  buckets: z.array(
    z.strictObject({
      index: count,
      label: z.string(),
      /** Null for a bucket that has not begun. */
      net: z.strictObject({ VPN: signed, DIGITAL: signed }).nullable(),
    }),
  ),
  /** The customers whose purchases came to the most, largest first. */
  top: z
    .array(
      z.strictObject({
        customerId: z.uuid(),
        name: z.string().nullable(),
        username: z.string().nullable(),
        orders: count,
        vpnMinor: signed,
        digitalMinor: signed,
        netMinor: signed,
      }),
    )
    .max(CUSTOMER_PURCHASES_TOP),
});
export type CustomerPurchasesReport = z.infer<typeof customerPurchasesReportSchema>;

export const digitalSalesResponseSchema = customerPurchasesReportSchema
  .pick({ period: true, digitalSales: true })
  .required();
export type DigitalSalesResponse = z.infer<typeof digitalSalesResponseSchema>;
