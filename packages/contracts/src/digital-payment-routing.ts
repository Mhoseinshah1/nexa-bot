import { z } from 'zod';
import { PAYMENT_METHODS, PAYMENT_STATES } from './payment.js';
import { currencyCodeSchema, MAX_MONEY_AMOUNT_MINOR, moneySchema } from './money.js';
import {
  CUSTOMER_FEE_BASIS_POINTS_MAX,
  CUSTOMER_FEE_BASIS_POINTS_MIN,
  paymentGatewayRolloutAudienceSchema,
} from './payment-gateways.js';
import { PAYMENT_RECEIPT_KINDS } from './payment-receipts.js';
import { refundStateSchema } from './refunds.js';
import {
  DIGITAL_PAYMENT_METHODS,
  DIGITAL_REFUND_ATTEMPT_STATES,
  salesChannelSchema,
  type DigitalPaymentMethod,
  type SalesChannel,
} from './virtual-services.js';

export const DIGITAL_PAYMENT_ROUTES = {
  settings: '/virtual-services/payment-settings',
  payments: '/virtual-services/payments',
  receipts: '/virtual-services/payment-receipts',
  refundStatus: '/virtual-services/refunds/:refundId',
  refundPlan: '/virtual-services/refunds/plan',
  refundDispatch: '/virtual-services/refunds/dispatch',
  refundReconcile: '/virtual-services/refunds/reconcile',
  closeUncertain: '/virtual-services/payments/close-uncertain',
} as const;

const refundCommandKeySchema = z.string().min(8).max(128);
export const digitalRefundPlanRequestSchema = z.strictObject({
  orderId: z.uuid(),
  idempotencyKey: refundCommandKeySchema,
});
export const digitalRefundAttemptRequestSchema = z.strictObject({
  refundId: z.uuid(),
  attemptNumber: z.number().int().positive(),
  idempotencyKey: refundCommandKeySchema,
});
export type DigitalRefundAttemptRequest = z.infer<typeof digitalRefundAttemptRequestSchema>;

export type DigitalRefundPlanResult =
  | { readonly status: 'UNAVAILABLE' }
  | { readonly status: 'PLANNED' | 'EXISTING'; readonly refundId: string };
/** ACCEPTED records an operator command, independent of the provider's final outcome. */
export type DigitalRefundCommandResult = { readonly status: 'ACCEPTED' | 'UNAVAILABLE' };

export const digitalRefundStatusIdSchema = z.uuid();
const refundTimestamp = z.iso.datetime().nullable();
export const digitalRefundStatusSchema = z.strictObject({
  state: refundStateSchema,
  completedAt: refundTimestamp,
  attempt: z.strictObject({
    number: z.number().int().positive(),
    state: z.enum(DIGITAL_REFUND_ATTEMPT_STATES),
    requestSentAt: refundTimestamp,
    nextActionAt: refundTimestamp,
    resolvedAt: refundTimestamp,
    escalatedAt: refundTimestamp,
  }),
});
export type DigitalRefundStatus = z.infer<typeof digitalRefundStatusSchema>;

/**
 * F-03: an operator closing a digital Stars attempt that is `UNKNOWN` — Telegram was allowed to
 * charge and no charge was reported. `confirm` states that the bot's own Star transactions were
 * checked and show none; the note says how. Nothing here can mark an attempt PAID: only a charge
 * Telegram reports does that.
 */
export const closeUncertainDigitalPaymentRequestSchema = z.strictObject({
  idempotencyKey: z.string().min(8).max(255),
  paymentId: z.uuid(),
  note: z.string().trim().min(3).max(500),
  confirm: z.literal('NO_CHARGE_FOUND'),
});
export const closeUncertainDigitalPaymentResponseSchema = z.strictObject({
  closed: z.literal(true),
});
export type CloseUncertainDigitalPaymentRequest = z.infer<
  typeof closeUncertainDigitalPaymentRequestSchema
>;

// A PostgreSQL bigint in minor units. Zero maximum keeps the existing no-limit convention.
const nonnegativeMinorSchema = z
  .string()
  .refine((value) => /^\d{1,19}$/u.test(value) && BigInt(value) <= MAX_MONEY_AMOUNT_MINOR, {
    abort: true,
  })
  // SQL storage canonicalizes bigint. Use the same representation for no-op and replay checks.
  .transform((value) => BigInt(value).toString());
const thresholdSchema = z.number().int().min(0).max(100_000);
const maximumPostgresInt = 2147483647;
export const digitalPaymentMethodSchema = z.enum(DIGITAL_PAYMENT_METHODS);

export const digitalRouteSettingsSchema = z
  .strictObject({
    enabled: z.boolean(),
    rolloutAudience: paymentGatewayRolloutAudienceSchema.optional(),
    minAmountMinor: nonnegativeMinorSchema,
    maxAmountMinor: nonnegativeMinorSchema,
    boundsCurrency: currencyCodeSchema,
    customerFeeBps: z
      .number()
      .int()
      .min(CUSTOMER_FEE_BASIS_POINTS_MIN)
      .max(CUSTOMER_FEE_BASIS_POINTS_MAX),
    sortOrder: thresholdSchema,
    pendingLifetimeMinutes: z.number().int().positive().max(maximumPostgresInt),
    receiptRequired: z.boolean(),
    activateAfterPayments: thresholdSchema,
    deactivateAfterPayments: thresholdSchema,
    activateAfterAccountDays: thresholdSchema,
  })
  .superRefine((config, ctx) => {
    if (!config.enabled && config.rolloutAudience !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['rolloutAudience'],
        message: 'A rollout audience applies only to enabled digital payment routes.',
      });
    }
    const min = BigInt(config.minAmountMinor);
    const max = BigInt(config.maxAmountMinor);
    if (max !== 0n && max < min) {
      ctx.addIssue({
        code: 'custom',
        path: ['maxAmountMinor'],
        message: 'Maximum is below minimum.',
      });
    }
    if (
      config.activateAfterPayments !== 0 &&
      config.deactivateAfterPayments !== 0 &&
      config.deactivateAfterPayments <= config.activateAfterPayments
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['deactivateAfterPayments'],
        message: 'Deactivation must follow activation.',
      });
    }
  });
export type DigitalRouteSettings = z.infer<typeof digitalRouteSettingsSchema>;

export const updateDigitalRouteRequestSchema = z.strictObject({
  provider: digitalPaymentMethodSchema,
  idempotencyKey: z.string().min(8).max(128),
  settings: digitalRouteSettingsSchema,
});
export type UpdateDigitalRouteRequest = z.infer<typeof updateDigitalRouteRequestSchema>;
export const updateDigitalRouteResponseSchema = z.strictObject({ changed: z.boolean() });
export type UpdateDigitalRouteResponse = z.infer<typeof updateDigitalRouteResponseSchema>;

export const DIGITAL_LATE_PAYMENT_POLICIES = ['NATIVE_REFUND', 'REVIEW'] as const;
export type DigitalLatePaymentPolicy = (typeof DIGITAL_LATE_PAYMENT_POLICIES)[number];

interface DigitalAdapterCapability {
  /** Where NEXA can take a digital order's money by this method from start to finish. */
  readonly channels: readonly SalesChannel[];
  readonly latePaymentPolicy: DigitalLatePaymentPolicy;
  /** The checkout charges a customer fee, or waits for a receipt, as the settings can say. */
  readonly customerFee: boolean;
  readonly receipt: boolean;
}

/** No digital checkout, settlement or refund is written for these. A switch cannot add one. */
const notBuilt = {
  channels: [],
  latePaymentPolicy: 'REVIEW',
  customerFee: false,
  receipt: false,
} as const;

/**
 * What the code can do, method by method: a technical fact, not a commercial choice. The owner
 * chooses among the methods that work; this says which those are.
 *
 * Telegram Stars is the only one, and for the bot and the Mini App that is also Telegram's rule:
 * digital goods and services sold inside Telegram are paid for in Stars. Adding a method means
 * writing its checkout, settlement, late payment and refund, and checking that rule, before its
 * channels are listed here. No storefront exists outside Telegram yet.
 */
export const DIGITAL_ADAPTER_CAPABILITIES: Readonly<
  Record<DigitalPaymentMethod, DigitalAdapterCapability>
> = {
  TELEGRAM_STARS: {
    channels: ['TELEGRAM_BOT', 'TELEGRAM_MINIAPP'],
    latePaymentPolicy: 'NATIVE_REFUND',
    customerFee: false,
    receipt: false,
  },
  MANUAL_TRANSFER: notBuilt,
  TONPAYS: notBuilt,
  TONPAYS_TELEGRAM: notBuilt,
  TONPAYS_V2: notBuilt,
  NOWPAYMENTS: notBuilt,
  CENTRALPAY: notBuilt,
  TETRAPAY: notBuilt,
  RIALIT: notBuilt,
  CUSTOM: notBuilt,
  WALLET: notBuilt,
};

/** A setting the method's digital checkout cannot honour, which would silently hide the method. */
export function digitalSettingsUnsupported(
  provider: DigitalPaymentMethod,
  settings: Pick<DigitalRouteSettings, 'customerFeeBps' | 'receiptRequired'>,
): boolean {
  const { customerFee, receipt } = DIGITAL_ADAPTER_CAPABILITIES[provider];
  return (settings.customerFeeBps !== 0 && !customerFee) || (settings.receiptRequired && !receipt);
}

export const DIGITAL_ROUTE_BLOCKERS = [
  'NOT_SUPPORTED',
  'DOMAIN_DISABLED',
  'SETTINGS_UNSUPPORTED',
  'BOUNDS_CURRENCY',
  'AMOUNT_BELOW_MINIMUM',
  'AMOUNT_ABOVE_MAXIMUM',
  'PAYMENT_COUNT_BELOW_MINIMUM',
  'PAYMENT_COUNT_AT_MAXIMUM',
  'ACCOUNT_TOO_NEW',
] as const;
export type DigitalRouteBlocker = (typeof DIGITAL_ROUTE_BLOCKERS)[number];

/** One method as the administrator sees it: does it take digital payments, and where. */
export const digitalRouteStatusSchema = z.strictObject({
  provider: digitalPaymentMethodSchema,
  /** Empty: NEXA has no digital checkout for this method, so it cannot be enabled. */
  channels: z.array(salesChannelSchema),
  /** The one effective state: enabled by the owner AND able to work. */
  enabled: z.boolean(),
  /** Enabled by the owner, but with a setting its checkout cannot honour. Saving again fixes it. */
  needsCorrection: z.boolean(),
  latePaymentPolicy: z.enum(DIGITAL_LATE_PAYMENT_POLICIES),
  settings: digitalRouteSettingsSchema.nullable(),
});
export type DigitalRouteStatus = z.infer<typeof digitalRouteStatusSchema>;

export const digitalRouteListSchema = z.strictObject({
  purpose: z.literal('DIGITAL_PURCHASE'),
  businessDomain: z.literal('DIGITAL'),
  /** The `virtual_services` feature: while it is off no digital order can be placed at all. */
  salesEnabled: z.boolean(),
  routes: z.array(digitalRouteStatusSchema),
});
export type DigitalRouteList = z.infer<typeof digitalRouteListSchema>;

export const digitalFinancialPageQuerySchema = z.strictObject({
  cursor: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const digitalPaymentViewSchema = z.strictObject({
  id: z.uuid(),
  orderId: z.uuid(),
  method: z.enum(PAYMENT_METHODS),
  state: z.enum(PAYMENT_STATES),
  provider: digitalPaymentMethodSchema.nullable(),
  amount: moneySchema,
  createdAt: z.iso.datetime(),
});
export type DigitalPaymentView = z.infer<typeof digitalPaymentViewSchema>;

export const digitalReceiptViewSchema = z.strictObject({
  id: z.uuid(),
  paymentId: z.uuid(),
  kind: z.enum(PAYMENT_RECEIPT_KINDS),
  createdAt: z.iso.datetime(),
});
export type DigitalReceiptView = z.infer<typeof digitalReceiptViewSchema>;

export const digitalPaymentPageSchema = z.strictObject({
  businessDomain: z.literal('DIGITAL'),
  items: z.array(digitalPaymentViewSchema),
  nextCursor: z.uuid().nullable(),
});
export const digitalReceiptPageSchema = z.strictObject({
  businessDomain: z.literal('DIGITAL'),
  items: z.array(digitalReceiptViewSchema),
  nextCursor: z.uuid().nullable(),
});
export type DigitalPaymentPage = z.infer<typeof digitalPaymentPageSchema>;
export type DigitalReceiptPage = z.infer<typeof digitalReceiptPageSchema>;
