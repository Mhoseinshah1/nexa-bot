import { z } from 'zod';
import { orderStateSchema } from './commerce.js';
import { PAYMENT_STATES, paymentStateSchema } from './payment.js';
import { publicCodeSchema } from './public-code.js';
import { REFUND_STATES, refundStateSchema } from './refunds.js';

export const MINIAPP_DIGITAL_ORDER_SUPPORT_ROUTE = '/digital-orders/:orderCode/support';

export const digitalSupportOrderFactsSchema = z.strictObject({
  productTitle: z.string(),
  variantTitle: z.string(),
  region: z.string().nullable(),
  quantity: z.number().int().positive(),
  orderState: orderStateSchema,
  paymentStates: z.array(paymentStateSchema).max(PAYMENT_STATES.length),
  fulfillmentState: z.enum(['DELIVERED', 'REFUND_REQUESTED']).nullable(),
  refundStates: z.array(refundStateSchema).max(REFUND_STATES.length),
});

export const miniAppDigitalOrderSupportSchema = z.strictObject({
  businessDomain: z.literal('DIGITAL'),
  mode: z.literal('HUMAN_HANDOFF_ONLY'),
  orderCode: publicCodeSchema,
  order: digitalSupportOrderFactsSchema,
  supportUrl: z
    .string()
    .regex(/^https:\/\/t\.me\/[A-Za-z][A-Za-z0-9_]{4,31}$/u)
    .nullable(),
});

export type DigitalSupportOrderFacts = z.infer<typeof digitalSupportOrderFactsSchema>;
export type MiniAppDigitalOrderSupport = z.infer<typeof miniAppDigitalOrderSupportSchema>;
