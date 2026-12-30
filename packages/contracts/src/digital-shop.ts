import { miniAppImageDigestSchema, productArtworkSchema } from './miniapp-appearance.js';
import { digitalShopSubscriptionSchema } from './digital-subscriptions.js';
import { z } from 'zod';
import { currencyCodeSchema } from './money.js';
import { digitalFormFieldSchema } from './digital-catalog.js';
import { digitalRefundRequestSchema } from './digital-refund-requests.js';
import { miniAppCardInstructionSchema, miniAppGatewayAttemptSchema } from './miniapp.js';
import { orderStateSchema } from './commerce.js';
import { paymentStateSchema } from './payment.js';
import {
  DIGITAL_FULFILLMENT_STATES,
  DIGITAL_PAYMENT_METHODS,
  SALES_CHANNELS,
} from './virtual-services.js';

/**
 * The customer's side of the digital shop, under `MINIAPP_API_PREFIX`. One set of routes serves
 * the Mini App and the shop's web address; the session says which, never the request.
 */
export const DIGITAL_SHOP_ROUTES = {
  /** Telegram Login at the shop's web address, exchanged for a session of its own kind. */
  webSession: '/bots/:botInstanceId/web-session',
  webLogin: '/bots/:botInstanceId/web-login',
  catalog: '/digital-shop',
  product: '/digital-shop/products/:productId',
  confirm: '/digital-orders/confirm',
  orders: '/digital-orders',
  order: '/digital-orders/:orderId',
  methods: '/digital-orders/:orderId/methods',
  pay: '/digital-orders/:orderId/pay',
  cancel: '/digital-orders/:orderId/cancel',
  check: '/digital-orders/:orderId/check',
  receipt: '/digital-orders/:orderId/receipt',
  starsInvoice: '/digital-orders/:orderId/stars-invoice',
  refund: '/digital-orders/:orderId/refund-request',
  warranty: '/digital-orders/:orderId/warranty-request',
  revealCode: '/digital-orders/:orderId/allocations/:allocationId/reveal',
  revealDelivery: '/digital-orders/:orderId/delivery/reveal',
} as const;

const money = z.strictObject({ amountMinor: z.string(), currency: currencyCodeSchema });
/**
 * What one unit costs where it is being sold: Stars inside Telegram, money on the web. The other
 * price is not sent, so neither surface can point at the other.
 */
export const digitalShopPriceSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('STARS'), stars: z.string() }),
  z.strictObject({ kind: z.literal('MONEY'), money }),
]);
export type DigitalShopPrice = z.infer<typeof digitalShopPriceSchema>;

export const digitalShopQuerySchema = z.strictObject({
  q: z.string().trim().min(1).max(80).optional(),
  categoryId: z.uuid().optional(),
  cursor: z.string().min(1).max(120).optional(),
});
export type DigitalShopQuery = z.infer<typeof digitalShopQuerySchema>;
export const digitalShopCatalogSchema = z.strictObject({
  channel: z.enum(SALES_CHANNELS),
  /** False: the shop takes no new order now. Earlier orders stay reachable. */
  open: z.boolean(),
  categories: z.array(
    z.strictObject({ id: z.uuid(), parentId: z.uuid().nullable(), title: z.string() }),
  ),
  products: z.array(
    z.strictObject({
      id: z.uuid(),
      title: z.string(),
      categoryId: z.uuid(),
      artwork: productArtworkSchema.optional(),
      fromPrice: digitalShopPriceSchema,
      available: z.boolean(),
    }),
  ),
  nextCursor: z.string().nullable(),
});
export type DigitalShopCatalog = z.infer<typeof digitalShopCatalogSchema>;

export const digitalShopVariantSchema = z.strictObject({
  imageDigest: miniAppImageDigestSchema.optional(),
  id: z.uuid(),
  title: z.string(),
  revision: z.number().int().positive(),
  region: z.string().nullable(),
  denomination: z.string().nullable(),
  durationDays: z.number().int().nullable(),
  price: digitalShopPriceSchema,
  minQuantity: z.number().int().positive(),
  /** The most one order may take now: the product's own limit, and the stock there is. */
  maxQuantity: z.number().int().nonnegative(),
  available: z.boolean(),
  /** True: handed over at once. False: an operator prepares it after payment. */
  instant: z.boolean(),
  terms: z.string(),
  termsTextHash: z.string(),
  resellerOffer: z.literal(true).optional(),
  priceBound: z.literal(true).optional(),
  retailComparison: money.optional(),
  warrantyDays: z.number().int().nullable(),
  form: z
    .strictObject({
      id: z.uuid(),
      version: z.number().int().positive(),
      fields: z.array(digitalFormFieldSchema),
    })
    .nullable(),
});
export type DigitalShopVariant = z.infer<typeof digitalShopVariantSchema>;
export const digitalShopProductSchema = z.strictObject({
  artwork: productArtworkSchema.optional(),
  id: z.uuid(),
  title: z.string(),
  description: z.string().nullable(),
  variants: z.array(digitalShopVariantSchema),
});
export type DigitalShopProduct = z.infer<typeof digitalShopProductSchema>;

export const digitalOrderConfirmationSchema = z.strictObject({
  orderId: z.uuid(),
  lineId: z.uuid(),
  paymentId: z.uuid().nullable(),
  expiresAt: z.iso.datetime(),
  starsAmount: z.string().nullable(),
});

export const digitalShopOrderSchema = z.strictObject({
  artwork: productArtworkSchema.optional(),
  id: z.uuid(),
  code: z.string().nullable(),
  state: orderStateSchema,
  fulfillment: z.enum(DIGITAL_FULFILLMENT_STATES).nullable(),
  /** The money of this order was given back. */
  refunded: z.boolean(),
  productTitle: z.string(),
  variantTitle: z.string(),
  quantity: z.number().int().positive(),
  channel: z.enum(SALES_CHANNELS),
  price: digitalShopPriceSchema,
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime().nullable(),
});
export type DigitalShopOrder = z.infer<typeof digitalShopOrderSchema>;
export const digitalShopOrderListSchema = z.strictObject({
  items: z.array(digitalShopOrderSchema),
  nextCursor: z.string().nullable(),
});
export type DigitalShopOrderList = z.infer<typeof digitalShopOrderListSchema>;

export const digitalShopPaymentSchema = z.strictObject({
  id: z.uuid(),
  method: z.enum(DIGITAL_PAYMENT_METHODS),
  state: paymentStateSchema,
  receiptFiled: z.boolean(),
  /** Opt-in only. Older clients parse this payload strictly. */
  underReview: z.boolean().optional(),
  gateway: miniAppGatewayAttemptSchema.nullable(),
  transfer: miniAppCardInstructionSchema.nullable(),
});
export const digitalShopOrderDetailSchema = z.strictObject({
  order: digitalShopOrderSchema,
  /** The latest attempt to pay it, whatever became of it. */
  payment: digitalShopPaymentSchema.nullable(),
  /** What may be opened, by a separate audited request each. */
  codes: z.array(z.strictObject({ allocationId: z.uuid() })),
  handDelivered: z.boolean(),
  terms: z.string(),
  refundRequest: digitalRefundRequestSchema
    .pick({ state: true, reason: true, createdAt: true, decisionNote: true })
    .nullable(),
  mayRequestRefund: z.boolean(),
  /**
   * The three below are optional so that a client built before them still reads this answer. Absent
   * is «not said»; null is «this order has none».
   */
  subscription: digitalShopSubscriptionSchema.nullable().optional(),
  /** Until when a warranty request is accepted; null when it is not covered. */
  warrantyUntil: z.iso.datetime().nullable().optional(),
  mayClaimWarranty: z.boolean().optional(),
});
/**
 * A warranty request is a support ticket about the order. One open ticket per order: asked again
 * while it is open, the answer names that ticket.
 */
export const DIGITAL_WARRANTY_REASONS = ['broken', 'stopped', 'other'] as const;
export const digitalWarrantyAskSchema = z.strictObject({
  reason: z.enum(DIGITAL_WARRANTY_REASONS),
  /** The customer's own words, added below the reason. */
  note: z.string().trim().min(1).max(1000).optional(),
  idempotencyKey: z.string().min(8).max(128),
});
export type DigitalWarrantyReason = (typeof DIGITAL_WARRANTY_REASONS)[number];
export const digitalWarrantyAskedSchema = z.strictObject({ ticketId: z.uuid() });
export type DigitalShopOrderDetail = z.infer<typeof digitalShopOrderDetailSchema>;

export const digitalShopMethodSchema = z.strictObject({
  method: z.enum(DIGITAL_PAYMENT_METHODS),
  displayName: z.string().nullable(),
  instructions: z.string().nullable(),
  feeBasisPoints: z.number().int().nonnegative(),
  checkout: z.enum(['STARS', 'INVOICE', 'TRANSFER', 'WALLET']),
});
export const digitalShopMethodsSchema = z.strictObject({ items: z.array(digitalShopMethodSchema) });
export type DigitalShopMethods = z.infer<typeof digitalShopMethodsSchema>;
export const digitalShopPayRequestSchema = z.strictObject({
  method: z.enum(DIGITAL_PAYMENT_METHODS),
});
export const digitalShopPayResponseSchema = z.strictObject({ paymentId: z.uuid() });
export const digitalShopDoneSchema = z.object({}).loose();
export const digitalShopRevealSchema = z.object({ code: z.string() });
export const digitalShopDeliverySchema = z.strictObject({ text: z.string() });

/** Telegram Login's answer, as Telegram signed it. Verified on the server with the bot's token. */
export const telegramLoginSchema = z
  .object({
    id: z.number().int().positive(),
    auth_date: z.number().int().positive(),
    hash: z.string().regex(/^[0-9a-f]{64}$/u),
  })
  .catchall(z.union([z.string().max(1024), z.number(), z.boolean()]))
  .refine((fields) => Object.keys(fields).length <= 20);
export type TelegramLogin = z.infer<typeof telegramLoginSchema>;
export const digitalShopWebLoginSchema = z.strictObject({ url: z.url() });
