import { z } from 'zod';
import { currencyCodeSchema } from './money.js';

export const DIGITAL_SUPPLIER_ROUTES = {
  catalog: '/virtual-services/suppliers',
  options: '/virtual-services/deliveries/:stepId/suppliers',
  purchases: '/virtual-services/supplier-purchases',
  simulate: '/virtual-services/supplier-purchases/:intentId/simulation',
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
      orderId: id,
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
