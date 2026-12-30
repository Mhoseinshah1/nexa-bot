import { z } from 'zod';
import { costFxSchema } from './costs.js';
import { DIGITAL_MANUAL_FULFILLMENT_STATES } from './virtual-services.js';
import { currencyCodeSchema } from './money.js';

export const DIGITAL_SUPPLIER_ROUTES = {
  catalog: '/virtual-services/suppliers',
  options: '/virtual-services/deliveries/:stepId/suppliers',
  purchases: '/virtual-services/supplier-purchases',
  report: '/virtual-services/supplier-report',
  simulate: '/virtual-services/supplier-purchases/:intentId/simulation',
  review: '/virtual-services/supplier-purchases/:intentId/review',
  reconcile: '/virtual-services/supplier-purchases/:intentId/reconciliation',
} as const;

const id = z.uuid();
const label = z.string().trim().min(1).max(120);
const key = z.string().min(8).max(128);
const minor = z.string().regex(/^(0|[1-9][0-9]{0,17})$/u);
const status = z.enum(['COMMITTED', 'UNCERTAIN', 'EXECUTED', 'NOT_EXECUTED']);
const supplierDraft = { name: label, enabled: z.boolean() };
export const SUPPLIER_SIMULATION_STATES = [
  'UNKNOWN',
  'DELIVERY_PENDING',
  'DELIVERED',
  'REJECTED',
  'MANUAL_REVIEW',
  'REFUNDED',
  'CANCELLED',
  'RATE_LIMITED',
] as const;
export const SUPPLIER_SIMULATION_SCENARIOS = [
  'SUCCESS',
  'TIMEOUT',
  'DELAYED',
  'REJECTION',
  'THROTTLED',
] as const;
export const digitalSupplierSimulationSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('START'),
    scenario: z.enum(SUPPLIER_SIMULATION_SCENARIOS),
    manualFallback: z.boolean(),
    idempotencyKey: key,
  }),
  z.strictObject({ action: z.enum(['INQUIRE', 'CANCEL', 'REFUND']), idempotencyKey: key }),
]);
export type DigitalSupplierSimulation = z.infer<typeof digitalSupplierSimulationSchema>;
export type SupplierSimulationState = (typeof SUPPLIER_SIMULATION_STATES)[number];

const mappingDraft = {
  priority: z.number().int().min(1).max(9999).optional(),
  available: z.boolean().optional(),
  supplierId: id,
  variantId: id,
  sku: label,
  currency: currencyCodeSchema,
  maxQuantity: z.number().int().min(1).max(100_000),
  maxTotalMinor: minor.nullable(),
  enabled: z.boolean(),
};

export const digitalSupplierCommandSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('CREATE_SUPPLIER'), ...supplierDraft, idempotencyKey: key }),
  z.strictObject({
    action: z.literal('UPDATE_SUPPLIER'),
    id,
    ...supplierDraft,
    idempotencyKey: key,
  }),
  z.strictObject({ action: z.literal('CREATE_MAPPING'), ...mappingDraft, idempotencyKey: key }),
  z.strictObject({ action: z.literal('UPDATE_MAPPING'), id, ...mappingDraft, idempotencyKey: key }),
]);
export type DigitalSupplierCommand = z.infer<typeof digitalSupplierCommandSchema>;

export const digitalSupplierCatalogSchema = z.strictObject({
  suppliers: z.array(z.strictObject({ id, ...supplierDraft })),
  mappings: z.array(z.strictObject({ id, ...mappingDraft })),
});

export const digitalSupplierStartSchema = z.strictObject({
  mappingId: id,
  estimatedTotalMinor: minor,
});
export type DigitalSupplierStart = z.infer<typeof digitalSupplierStartSchema>;
export const digitalSupplierOptionsSchema = z.strictObject({
  items: z.array(
    z.strictObject({
      id,
      supplierName: label,
      sku: label,
      currency: currencyCodeSchema,
    }),
  ),
});

// A review acknowledges this exact cost observation, never a later correction.
export const supplierCostReviewSchema = z.strictObject({
  observationId: id,
  reference: label,
  idempotencyKey: key,
});
export type SupplierCostReview = z.infer<typeof supplierCostReviewSchema>;

export const digitalSupplierReconciliationSchema = z.strictObject({
  actualTotalMinor: minor,
  reference: label,
  idempotencyKey: key,
});
export const digitalSupplierPurchaseQuerySchema = z.strictObject({
  status: status.optional(),
  cursor: z.string().min(1).max(96).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});
export const digitalSupplierPurchasePageSchema = z.strictObject({
  items: z.array(
    z.strictObject({
      intentId: id,
      /** Redacted without digital.orders.view, as in the financial report. */
      orderId: id.nullable(),
      supplierName: label,
      sku: label,
      quantity: z.number().int().positive(),
      currency: currencyCodeSchema,
      estimatedTotalMinor: minor,
      simulation: z.enum(SUPPLIER_SIMULATION_STATES).nullable().optional(),
      status,
      createdAt: z.iso.datetime(),
      reconciliation: z.strictObject({ actualTotalMinor: minor, reference: label }).nullable(),
    }),
  ),
  nextCursor: z.string().nullable(),
});
export type DigitalSupplierPurchasePage = z.infer<typeof digitalSupplierPurchasePageSchema>;

export const supplierReportQuerySchema = z
  .strictObject({
    from: z.iso.datetime(),
    to: z.iso.datetime(),
    supplier: label.optional(),
    product: z.string().trim().min(1).max(300).optional(),
    variant: z.string().trim().min(1).max(300).optional(),
    category: z.string().trim().min(1).max(300).optional(),
    currency: currencyCodeSchema.optional(),
    buyer: z.enum(['RESELLER', 'DIRECT']).optional(),
    tier: label.optional(),
    status: status.optional(),
    delivery: z.enum(DIGITAL_MANUAL_FULFILLMENT_STATES).optional(),
    export: z.enum(['csv', 'xlsx']).optional(),
  })
  .refine(
    ({ from, to }) =>
      Date.parse(from) < Date.parse(to) && Date.parse(to) - Date.parse(from) <= 366 * 86400000,
  );
export type SupplierReportQuery = z.infer<typeof supplierReportQuerySchema>;
const amount = z.string().regex(/^-?[0-9]+$/u);
/** All of these amounts are in saleCurrency. Absent on older servers. */
const saleCosts = {
  convertedActual: amount.nullable().optional(),
  supplierFee: amount.nullable().optional(),
  directCost: amount.nullable().optional(),
  customerFee: amount.nullable().optional(),
  rewards: amount.nullable().optional(),
};
const profit = {
  net: amount.nullable().optional(),
  fxDifference: amount.nullable().optional(),
};
const reportRow = z.strictObject({
  supplierId: id.nullable().optional(),
  intentId: id,
  orderId: id.nullable(),
  createdAt: z.iso.datetime(),
  supplierName: label,
  sku: label,
  quantity: z.number().int().positive(),
  product: z.string(),
  variant: z.string(),
  category: z.string().nullable(),
  tier: z.string().nullable(),
  status,
  delivery: z.enum(DIGITAL_MANUAL_FULFILLMENT_STATES),
  currency: currencyCodeSchema,
  saleCurrency: currencyCodeSchema,
  estimated: amount,
  actual: amount.nullable(),
  reference: z.string().nullable(),
  duplicate: z.boolean(),
  sales: amount.nullable(),
  refunds: amount.nullable(),
  gatewayFee: amount.nullable(),
  compensation: amount.nullable(),
  ...saleCosts,
  actualFx: costFxSchema.nullable().optional(),
  estimateFx: costFxSchema.nullable().optional(),
  supplierFeeBasis: z.enum(['ACTUAL', 'ESTIMATE']).nullable().optional(),
  directCostBasis: z.enum(['ACTUAL', 'MIXED']).nullable().optional(),
  paymentId: id.nullable(),
  reviewedAt: z.iso.datetime().nullable(),
  /** Missing on old servers. Null for reconciliations predating order-cost posting. */
  observationId: id.nullable().optional(),
  reviewReference: z.string().nullable().optional(),
});
export type SupplierEvidenceRow = z.infer<typeof reportRow>;
export const supplierReportSchema = z.strictObject({
  rows: z.array(
    reportRow.extend({
      ...profit,
      missingCost: z.boolean().optional(),
      missingReference: z.boolean().optional(),
      variance: amount.nullable(),
      gross: amount.nullable(),
      marginBps: amount.nullable(),
      finding: z.enum([
        'MATCH',
        'MISSING',
        'DUPLICATE',
        'VARIANCE',
        'UNCERTAIN',
        'OPEN',
        'FAILED_CHARGE',
      ]),
    }),
  ),
  totals: z.array(
    z.strictObject({
      currency: currencyCodeSchema,
      saleCurrency: currencyCodeSchema.optional(),
      ...saleCosts,
      ...profit,
      supplierName: label,
      supplierId: id.nullable().optional(),
      count: z.number().int().nonnegative(),
      executed: z.number().int().nonnegative(),
      failed: z.number().int().nonnegative(),
      pending: z.number().int().nonnegative(),
      uncertain: z.number().int().nonnegative(),
      estimated: amount,
      actual: amount.nullable(),
      variance: amount.nullable(),
      sales: amount.nullable(),
      refunds: amount.nullable(),
      gatewayFee: amount.nullable(),
      compensation: amount.nullable(),
      gross: amount.nullable(),
      marginBps: amount.nullable(),
    }),
  ),
});
export type SupplierReport = z.infer<typeof supplierReportSchema>;
