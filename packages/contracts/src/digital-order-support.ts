import { z } from 'zod';
import { orderStateSchema } from './commerce.js';
import { PAYMENT_STATES, paymentStateSchema } from './payment.js';
import { publicCodeSchema } from './public-code.js';
import { REFUND_STATES, refundStateSchema } from './refunds.js';
import { DEFAULT_DIGITAL_SUPPORT_MODE, digitalSupportModeSchema } from './virtual-services.js';

export const MINIAPP_DIGITAL_ORDER_SUPPORT_ROUTE = '/digital-orders/:orderCode/support';
export const MINIAPP_DIGITAL_ORDER_TICKET_ROUTE = '/digital-orders/:orderCode/support/tickets';
export const DIGITAL_SUPPORT_POLICY_SETTING_KEY = 'support.digital.policy';

export const DIGITAL_SUPPORT_TOPICS = [
  'productInfo',
  'recommendations',
  'purchaseGuidance',
  'orderTracking',
  'deliveryStatus',
  'activationInstructions',
  'troubleshooting',
  'warrantyInfo',
  'replacementRequests',
  'paymentQuestions',
  'cancellationRequests',
  'refundQuestions',
] as const;

export const digitalSupportPolicyModeSchema = digitalSupportModeSchema.extract([
  'DISABLED',
  'HUMAN_HANDOFF_ONLY',
]);
export const digitalSupportPolicySchema = z.strictObject({
  mode: digitalSupportPolicyModeSchema,
  topics: z.record(z.enum(DIGITAL_SUPPORT_TOPICS), z.boolean()),
});
export type DigitalSupportPolicy = z.infer<typeof digitalSupportPolicySchema>;

export const DEFAULT_DIGITAL_SUPPORT_POLICY = digitalSupportPolicySchema.parse({
  mode: DEFAULT_DIGITAL_SUPPORT_MODE,
  topics: Object.fromEntries(DIGITAL_SUPPORT_TOPICS.map((topic) => [topic, false])),
});

export const digitalSupportOrderFactsSchema = z.strictObject({
  productTitle: z.string(),
  variantTitle: z.string(),
  region: z.string().nullable(),
  quantity: z.number().int().positive(),
  warrantyDays: z.number().int().positive().optional(),
  orderState: orderStateSchema,
  paymentStates: z.array(paymentStateSchema).max(PAYMENT_STATES.length),
  fulfillmentState: z.enum(['DELIVERED', 'REFUND_REQUESTED']).nullable(),
  refundStates: z.array(refundStateSchema).max(REFUND_STATES.length),
});

const digitalOrderSupportBaseSchema = z.strictObject({
  businessDomain: z.literal('DIGITAL'),
  orderCode: publicCodeSchema,
  order: digitalSupportOrderFactsSchema,
});

export const miniAppDigitalOrderSupportSchema = z.discriminatedUnion('mode', [
  digitalOrderSupportBaseSchema.extend({
    mode: z.literal('HUMAN_HANDOFF_ONLY'),
    supportUrl: z
      .string()
      .regex(/^https:\/\/t\.me\/[A-Za-z][A-Za-z0-9_]{4,31}$/u)
      .nullable(),
  }),
  digitalOrderSupportBaseSchema.extend({
    mode: z.literal('DISABLED'),
    supportUrl: z.null(),
  }),
]);

export type DigitalSupportOrderFacts = z.infer<typeof digitalSupportOrderFactsSchema>;
export type MiniAppDigitalOrderSupport = z.infer<typeof miniAppDigitalOrderSupportSchema>;
