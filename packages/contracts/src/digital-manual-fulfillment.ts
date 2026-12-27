import { z } from 'zod';
import { digitalSupplierStartSchema } from './digital-suppliers.js';
import {
  DIGITAL_MANUAL_DELIVERY_HOURS_MAX,
  DIGITAL_MANUAL_FULFILLMENT_STATES,
} from './virtual-services.js';

export const DIGITAL_MANUAL_CLAIM_STATES = [
  'ACTIVE',
  'RELEASED_SAFE',
  'LAPSED',
  'CONCLUDED',
] as const;
export const DIGITAL_MANUAL_INTENT_STATES = [
  'COMMITTED',
  'UNCERTAIN',
  'EXECUTED',
  'NOT_EXECUTED',
] as const;
export const DIGITAL_MANUAL_FULFILLMENT_ROUTES = {
  list: '/virtual-services/deliveries',
  detail: '/virtual-services/deliveries/:stepId',
  command: '/virtual-services/deliveries/:stepId',
} as const;

const key = z.string().min(8).max(128);
const leaseVersion = z.number().int().min(1).max(2147483647);
const note = z.string().trim().min(1).max(300);
/** What the customer receives: a code, an account, instructions. Encrypted where it is stored. */
const delivery = z.string().trim().min(1).max(4000);
const hours = z.number().int().min(1).max(DIGITAL_MANUAL_DELIVERY_HOURS_MAX);
export const digitalManualStepIdSchema = z.uuid();
export const digitalManualCommandSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('CLAIM'), idempotencyKey: key }),
  z.strictObject({
    action: z.literal('RELEASE'),
    leaseVersion,
    nothingDone: z.literal(true),
    reason: note,
    idempotencyKey: key,
  }),
  z.strictObject({
    action: z.literal('START'),
    leaseVersion,
    supplier: digitalSupplierStartSchema.optional(),
    idempotencyKey: key,
  }),
  z.strictObject({
    action: z.literal('COMPLETE'),
    leaseVersion,
    intentId: z.uuid(),
    delivery,
    note: note.optional(),
    idempotencyKey: key,
  }),
  /** The outside action may or may not have happened. Nobody repeats it until that is settled. */
  z.strictObject({
    action: z.literal('REPORT_UNCERTAIN'),
    leaseVersion,
    intentId: z.uuid(),
    idempotencyKey: key,
  }),
  z.strictObject({
    action: z.literal('RECONCILE'),
    intentId: z.uuid(),
    outcome: z.enum(['EXECUTED', 'NOT_EXECUTED']),
    reason: note,
    /** What was handed over; required for `EXECUTED`. */
    delivery: delivery.optional(),
    idempotencyKey: key,
  }),
  z.strictObject({
    action: z.literal('RECONCILE_UNSTARTED'),
    leaseVersion,
    evidence: z.literal('NO_COMMITTED_INTENT'),
    idempotencyKey: key,
  }),
  /** Back to the queue with a new deadline, or a later deadline for work still queued. */
  z.strictObject({ action: z.literal('REQUEUE'), hours, idempotencyKey: key }),
  /** It will not be delivered: the order goes to its refund. */
  z.strictObject({ action: z.literal('GIVE_UP'), reason: note, idempotencyKey: key }),
]);
export type DigitalManualCommand = z.infer<typeof digitalManualCommandSchema>;

export const digitalManualStatusSchema = z.strictObject({
  id: z.uuid(),
  state: z.enum(DIGITAL_MANUAL_FULFILLMENT_STATES),
  strategy: z.enum(['MANUAL', 'INVENTORY_THEN_MANUAL']),
  deadline: z.iso.datetime(),
  leaseVersion: z.number().int().min(0),
  leaseExpiresAt: z.iso.datetime().nullable(),
  /** The signed-in operator holds the work now. */
  mine: z.boolean(),
  noIntentOutcome: z.enum(['LAPSED_NO_INTENT', 'CLOSED_NO_INTENT']).nullable(),
  intent: z.strictObject({ id: z.uuid(), state: z.enum(DIGITAL_MANUAL_INTENT_STATES) }).nullable(),
});
export type DigitalManualStatus = z.infer<typeof digitalManualStatusSchema>;

const orderFacts = {
  orderId: z.uuid(),
  orderCode: z.string().nullable(),
  productTitle: z.string(),
  variantTitle: z.string(),
  quantity: z.number().int().positive(),
  paidAt: z.iso.datetime(),
};
export const digitalManualListQuerySchema = z.strictObject({
  state: z.enum(['OPEN', ...DIGITAL_MANUAL_FULFILLMENT_STATES]).default('OPEN'),
  cursor: z.string().min(1).max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
export type DigitalManualListQuery = z.infer<typeof digitalManualListQuerySchema>;
export const digitalManualListSchema = z.strictObject({
  items: z.array(z.strictObject({ ...digitalManualStatusSchema.shape, ...orderFacts })),
  nextCursor: z.string().nullable(),
  /** Every step of the shop, by state. */
  totals: z.record(z.enum(DIGITAL_MANUAL_FULFILLMENT_STATES), z.number().int().nonnegative()),
});
export type DigitalManualList = z.infer<typeof digitalManualListSchema>;

export const digitalManualDetailSchema = z.strictObject({
  ...digitalManualStatusSchema.shape,
  ...orderFacts,
  instructionsFa: z.string(),
  publicInputs: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
  /** What the buyer entered in confidence: only while the reader holds the started work. */
  privateInputs: z.record(z.string(), z.unknown()).nullable(),
  hasPrivateInputs: z.boolean(),
  delivered: z
    .strictObject({ at: z.iso.datetime(), by: z.string(), note: z.string().nullable() })
    .nullable(),
  history: z.array(
    z.strictObject({
      version: z.number().int(),
      operator: z.string(),
      state: z.enum(DIGITAL_MANUAL_CLAIM_STATES),
      startedAt: z.iso.datetime(),
      endedAt: z.iso.datetime().nullable(),
      reason: z.string().nullable(),
    }),
  ),
});
export type DigitalManualDetail = z.infer<typeof digitalManualDetailSchema>;
