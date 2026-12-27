import { z } from 'zod';
import { currencyCodeSchema } from './money.js';
import { REFUND_CHANNELS, REFUND_STATES } from './refunds.js';
import {
  DIGITAL_FULFILLMENT_STATES,
  DIGITAL_PAYMENT_METHODS,
  DIGITAL_REFUND_REQUEST_STATES,
} from './virtual-services.js';

export const DIGITAL_REFUND_REQUEST_ROUTES = {
  list: '/virtual-services/refund-requests',
  decide: '/virtual-services/refund-requests/decide',
  /** What is owed on one order, and how it can be given back. */
  order: '/virtual-services/orders/:id/refund',
  record: '/virtual-services/refunds/record',
  compensateStars: '/virtual-services/refunds/stars-wallet-compensation',
} as const;

const key = z.string().min(8).max(128);
const words = z.string().trim().min(3).max(500);

/** The customer's own words. The order is named by the address, never by the body. */
export const digitalRefundAskSchema = z.strictObject({ reason: words });

export const digitalRefundRequestSchema = z.strictObject({
  id: z.uuid(),
  orderId: z.uuid(),
  orderCode: z.string().nullable(),
  productTitle: z.string(),
  reason: z.string(),
  state: z.enum(DIGITAL_REFUND_REQUEST_STATES),
  createdAt: z.iso.datetime(),
  decidedAt: z.iso.datetime().nullable(),
  decidedBy: z.string().nullable(),
  decisionNote: z.string().nullable(),
});
export type DigitalRefundRequest = z.infer<typeof digitalRefundRequestSchema>;
export const digitalRefundRequestListQuerySchema = z.strictObject({
  state: z.enum(DIGITAL_REFUND_REQUEST_STATES).optional(),
  cursor: z.string().min(1).max(120).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
export type DigitalRefundRequestListQuery = z.infer<typeof digitalRefundRequestListQuerySchema>;
export const digitalRefundRequestListSchema = z.strictObject({
  items: z.array(digitalRefundRequestSchema),
  nextCursor: z.string().nullable(),
});
export type DigitalRefundRequestList = z.infer<typeof digitalRefundRequestListSchema>;
export const digitalRefundDecisionSchema = z.strictObject({
  requestId: z.uuid(),
  decision: z.enum(['ACCEPT', 'DECLINE']),
  /** The customer reads it. Required to decline. */
  note: words.optional(),
  idempotencyKey: key,
});

export const digitalRefundDecidedSchema = z.strictObject({
  state: z.enum(['ACCEPTED', 'DECLINED']),
});
export const digitalRefundRecordedSchema = z.strictObject({
  refundId: z.uuid(),
  channel: z.enum(REFUND_CHANNELS),
});

/**
 * How an order's money goes back: `PROVIDER` (Telegram Stars, dispatched here), `WALLET_CREDIT`
 * (it was paid from the wallet) or `EXTERNAL_MANUAL` (an operator returned it at the provider or
 * the bank, and records that they did). No provider but Telegram offers this shop a refund call.
 */
export const digitalOrderRefundSchema = z.strictObject({
  orderId: z.uuid(),
  starsWalletCompensation: z
    .strictObject({
      providerRefundId: z.uuid(),
      consentedAt: z.iso.datetime().nullable(),
    })
    .optional(),
  fulfillment: z.enum(DIGITAL_FULFILLMENT_STATES).nullable(),
  method: z.enum(DIGITAL_PAYMENT_METHODS).nullable(),
  channel: z.enum(REFUND_CHANNELS).nullable(),
  amountMinor: z.string().nullable(),
  currency: currencyCodeSchema.nullable(),
  refund: z
    .strictObject({
      id: z.uuid(),
      state: z.enum(REFUND_STATES),
      channel: z.enum(REFUND_CHANNELS),
      externalReference: z.string().nullable(),
      note: z.string().nullable(),
      at: z.iso.datetime(),
    })
    .nullable(),
});
export type DigitalOrderRefund = z.infer<typeof digitalOrderRefundSchema>;
/** «پول را برگرداندم»: the whole payment, once. The channel is the payment's, never a choice. */
export const digitalRefundRecordSchema = z.strictObject({
  orderId: z.uuid(),
  externalReference: z.string().trim().min(1).max(140).optional(),
  note: words,
  idempotencyKey: key,
});

export const digitalStarsWalletCompensationSchema = z.strictObject({
  orderId: z.uuid(),
  providerRefundId: z.uuid(),
  note: words,
  idempotencyKey: key,
});
