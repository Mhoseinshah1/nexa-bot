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
  readonly supportsDigitalPurchase: boolean;
  readonly latePaymentPolicy: DigitalLatePaymentPolicy;
}

const reviewCapability = { supportsDigitalPurchase: true, latePaymentPolicy: 'REVIEW' } as const;

/**
 * Adapter capabilities for digital checkout selection. These describe what a method can
 * represent. Neither configuration nor channel permission is inferred from this catalogue.
 */
export const DIGITAL_ADAPTER_CAPABILITIES: Readonly<
  Record<DigitalPaymentMethod, DigitalAdapterCapability>
> = {
  MANUAL_TRANSFER: reviewCapability,
  TONPAYS: reviewCapability,
  TELEGRAM_STARS: { supportsDigitalPurchase: true, latePaymentPolicy: 'NATIVE_REFUND' },
  TONPAYS_TELEGRAM: reviewCapability,
  TONPAYS_V2: { supportsDigitalPurchase: false, latePaymentPolicy: 'REVIEW' },
  NOWPAYMENTS: reviewCapability,
  CENTRALPAY: reviewCapability,
  TETRAPAY: reviewCapability,
  RIALIT: reviewCapability,
  CUSTOM: reviewCapability,
  WALLET: reviewCapability,
};

export const DIGITAL_ROUTE_BLOCKERS = [
  'NOT_SUPPORTED',
  'DOMAIN_DISABLED',
  'CHANNEL_POLICY',
  'BOUNDS_CURRENCY',
  'AMOUNT_BELOW_MINIMUM',
  'AMOUNT_ABOVE_MAXIMUM',
  'PAYMENT_COUNT_BELOW_MINIMUM',
  'PAYMENT_COUNT_AT_MAXIMUM',
  'ACCOUNT_TOO_NEW',
] as const;
export type DigitalRouteBlocker = (typeof DIGITAL_ROUTE_BLOCKERS)[number];

export const digitalRouteStatusSchema = z.strictObject({
  provider: digitalPaymentMethodSchema,
  supported: z.boolean(),
  enabled: z.boolean(),
  eligible: z.boolean(),
  blockers: z.array(z.enum(DIGITAL_ROUTE_BLOCKERS)),
  latePaymentPolicy: z.enum(DIGITAL_LATE_PAYMENT_POLICIES),
  settings: digitalRouteSettingsSchema.nullable(),
});
export type DigitalRouteStatus = z.infer<typeof digitalRouteStatusSchema>;

export const digitalChannelQuerySchema = z.strictObject({ channel: salesChannelSchema });
export const digitalRouteListSchema = z.strictObject({
  channel: salesChannelSchema,
  purpose: z.literal('DIGITAL_PURCHASE'),
  businessDomain: z.literal('DIGITAL'),
  policyVersion: z.number().int().positive(),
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
