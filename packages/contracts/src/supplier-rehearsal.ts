import { z } from 'zod';
import { SUPPLIER_SIMULATION_SCENARIOS, SUPPLIER_SIMULATION_STATES } from './digital-suppliers.js';
import { currencyCodeSchema } from './money.js';

export const SUPPLIER_REHEARSAL_ROUTE = '/virtual-services/supplier-rehearsals';
export const SUPPLIER_REHEARSAL_STATES = [
  'RESERVED',
  'STOPPED',
  'LIMIT_REACHED',
  'MANUAL_ACCEPTED',
  ...SUPPLIER_SIMULATION_STATES,
] as const;
const positive = z.string().regex(/^[1-9][0-9]{0,17}$/u);
const id = z.uuid();
const key = z.string().min(8).max(128);
const offer = z.strictObject({
  mappingId: id,
  supplierId: id,
  variantId: id,
  sku: z.string().min(1).max(120),
  unitMinor: positive,
});
const policy = {
  currency: currencyCodeSchema,
  budgetMinor: positive,
  offers: z
    .array(offer)
    .min(1)
    .max(100)
    .refine((rows) => new Set(rows.map((row) => row.mappingId)).size === rows.length),
  scenario: z.enum(SUPPLIER_SIMULATION_SCENARIOS),
  manualFallback: z.boolean(),
};
export const supplierRehearsalCommandSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('ENABLE'),
    ...policy,
    expectedRevision: id.nullable(),
    idempotencyKey: key,
  }),
  z.strictObject({
    action: z.literal('DISABLE'),
    currency: currencyCodeSchema,
    expectedRevision: id,
    idempotencyKey: key,
  }),
  z.strictObject({
    action: z.enum(['CANCEL', 'REFUND', 'INQUIRE', 'ACCEPT_MANUAL']),
    intentId: id,
    idempotencyKey: key,
  }),
]);
export type SupplierRehearsalCommand = z.infer<typeof supplierRehearsalCommandSchema>;
export const supplierRehearsalQuerySchema = z.strictObject({ cursor: id.optional() });
export const supplierRehearsalPageSchema = z.strictObject({
  policies: z.array(
    z.strictObject({
      ...policy,
      revision: id,
      enabled: z.boolean(),
      committedMinor: z.string().regex(/^[0-9]+$/u),
      effectiveAt: z.iso.datetime(),
    }),
  ),
  items: z.array(
    z.strictObject({
      intentId: id,
      supplierName: z.string(),
      sku: z.string(),
      hybrid: z.boolean(),
      quantity: z.number().int().positive(),
      totalMinor: positive,
      currency: currencyCodeSchema,
      state: z.enum(SUPPLIER_REHEARSAL_STATES),
      createdAt: z.iso.datetime(),
    }),
  ),
  nextCursor: id.nullable(),
});
export type SupplierRehearsalPage = z.infer<typeof supplierRehearsalPageSchema>;
