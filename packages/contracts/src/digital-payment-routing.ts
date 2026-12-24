import { z } from 'zod';
import { PAYMENT_STATES } from './payment.js';
import { currencyCodeSchema, MAX_MONEY_AMOUNT_MINOR, moneySchema } from './money.js';
import {
  CUSTOMER_FEE_BASIS_POINTS_MAX,
  PAYMENT_GATEWAY_API_KEY_MAX_LENGTH,
  tonPaysPaymentLinkSchema,
  CUSTOMER_FEE_BASIS_POINTS_MIN,
  paymentGatewayRolloutAudienceSchema,
} from './payment-gateways.js';
import { normaliseCustomGatewayBaseUrl } from './custom-gateway.js';
import { PAYMENT_RECEIPT_KINDS } from './payment-receipts.js';
import { refundStateSchema } from './refunds.js';
import {
  DIGITAL_FULFILLMENT_STATES,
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
  paymentsExport: '/virtual-services/payments/export',
  receiptsExport: '/virtual-services/payment-receipts/export',
  refundStatus: '/virtual-services/refunds/:refundId',
  refundPlan: '/virtual-services/refunds/plan',
  refundDispatch: '/virtual-services/refunds/dispatch',
  refundReconcile: '/virtual-services/refunds/reconcile',
  closeUncertain: '/virtual-services/payments/close-uncertain',
  secret: '/virtual-services/payment-settings/secret',
  check: '/virtual-services/payment-settings/check',
  reviewReceipt: '/virtual-services/payments/review',
} as const;

const refundCommandKeySchema = z.string().min(8).max(128);
/** An operator's word on a card transfer to the shop's own card. */
export const digitalTransferReviewRequestSchema = z.strictObject({
  paymentId: z.uuid(),
  decision: z.enum(['APPROVE', 'REJECT']),
  note: z.string().trim().min(1).max(300),
  idempotencyKey: refundCommandKeySchema,
});
export type DigitalTransferReviewRequest = z.infer<typeof digitalTransferReviewRequestSchema>;
export const digitalTransferReviewResponseSchema = z.strictObject({
  state: z.enum(['CONFIRMED', 'FAILED']),
});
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

export const digitalRefundPlanResultSchema = z.union([
  z.strictObject({ status: z.literal('UNAVAILABLE') }),
  z.strictObject({ status: z.enum(['PLANNED', 'EXISTING']), refundId: z.uuid() }),
]);
export type DigitalRefundPlanResult = z.infer<typeof digitalRefundPlanResultSchema>;
/** ACCEPTED records an operator command, independent of the provider's final outcome. */
export const digitalRefundCommandResultSchema = z.strictObject({
  status: z.enum(['ACCEPTED', 'UNAVAILABLE']),
});
export type DigitalRefundCommandResult = z.infer<typeof digitalRefundCommandResultSchema>;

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

/** The card a digital order's transfer goes to: the shop's own, never the ordinary accounts. */
export const digitalReceivingAccountSchema = z.strictObject({
  bankName: z.string().trim().min(1).max(64),
  holderName: z.string().trim().min(1).max(96),
  cardNumber: z.string().regex(/^[0-9]{16}$/u),
  iban: z
    .string()
    .regex(/^IR[0-9]{24}$/u)
    .nullable(),
});

/**
 * What a provider needs besides its secrets. Each field belongs to the providers that use it
 * (`DIGITAL_CONFIG_FIELDS`); one sent for another provider is refused, never kept unused.
 */
export const digitalGatewayConfigSchema = z.strictObject({
  displayName: z.string().trim().min(1).max(64).optional(),
  instructions: z.string().trim().min(1).max(500).optional(),
  receivingAccount: digitalReceivingAccountSchema.optional(),
  /** The merchant's own bridge (custom gateway). */
  endpointBaseUrl: z
    .string()
    .refine((value) => normaliseCustomGatewayBaseUrl(value) === value)
    .optional(),
  /** Which page of the provider the customer opens (TonPays). */
  tonpaysPaymentLink: tonPaysPaymentLinkSchema.optional(),
});
export type DigitalGatewayConfig = z.infer<typeof digitalGatewayConfigSchema>;

export const DIGITAL_CONFIG_FIELDS: Readonly<
  Record<DigitalPaymentMethod, readonly (keyof DigitalGatewayConfig)[]>
> = {
  MANUAL_TRANSFER: ['displayName', 'instructions', 'receivingAccount'],
  TONPAYS: ['displayName', 'instructions', 'tonpaysPaymentLink'],
  TELEGRAM_STARS: [],
  TONPAYS_TELEGRAM: ['displayName', 'instructions'],
  TONPAYS_V2: ['displayName', 'instructions'],
  NOWPAYMENTS: ['displayName', 'instructions'],
  CENTRALPAY: ['displayName', 'instructions'],
  TETRAPAY: ['displayName', 'instructions'],
  RIALIT: ['displayName', 'instructions'],
  CUSTOM: ['displayName', 'instructions', 'endpointBaseUrl'],
  WALLET: [],
};

export const updateDigitalRouteRequestSchema = z.strictObject({
  provider: digitalPaymentMethodSchema,
  idempotencyKey: z.string().min(8).max(128),
  settings: digitalRouteSettingsSchema,
  /** Absent: what is stored stays. */
  config: digitalGatewayConfigSchema.optional(),
});

/** A secret goes in and never comes out: the page only learns when it was set. */
export const DIGITAL_GATEWAY_SECRETS = ['API_KEY', 'WEBHOOK_SECRET', 'VERIFY_KEY'] as const;
export type DigitalGatewaySecret = (typeof DIGITAL_GATEWAY_SECRETS)[number];
export const setDigitalGatewaySecretRequestSchema = z.strictObject({
  provider: digitalPaymentMethodSchema,
  secret: z.enum(DIGITAL_GATEWAY_SECRETS),
  value: z.string().trim().min(1).max(PAYMENT_GATEWAY_API_KEY_MAX_LENGTH),
  idempotencyKey: z.string().min(8).max(128),
});
export const setDigitalGatewaySecretResponseSchema = z.strictObject({ setAt: z.iso.datetime() });
export type SetDigitalGatewaySecretRequest = z.infer<typeof setDigitalGatewaySecretRequestSchema>;

/** Asks the provider whether the stored key works. No invoice is created and no money moves. */
export const checkDigitalGatewayRequestSchema = z.strictObject({
  provider: digitalPaymentMethodSchema,
});
export const checkDigitalGatewayResponseSchema = z.strictObject({
  result: z.string().min(1).max(64),
  at: z.iso.datetime(),
});
export type CheckDigitalGatewayResponse = z.infer<typeof checkDigitalGatewayResponseSchema>;

/** What an enabled method still needs before a customer can pay with it. */
export const DIGITAL_SETUP_GAPS = [
  'API_KEY',
  'WEBHOOK_SECRET',
  'VERIFY_KEY',
  'RECEIVING_ACCOUNT',
  'ENDPOINT',
  'PUBLIC_ADDRESS',
  'EXCHANGE_RATE',
] as const;
export type DigitalSetupGap = (typeof DIGITAL_SETUP_GAPS)[number];
export type UpdateDigitalRouteRequest = z.infer<typeof updateDigitalRouteRequestSchema>;
export const updateDigitalRouteResponseSchema = z.strictObject({ changed: z.boolean() });
export type UpdateDigitalRouteResponse = z.infer<typeof updateDigitalRouteResponseSchema>;

export const DIGITAL_LATE_PAYMENT_POLICIES = ['NATIVE_REFUND', 'REVIEW'] as const;
export type DigitalLatePaymentPolicy = (typeof DIGITAL_LATE_PAYMENT_POLICIES)[number];

/** How the money of a digital order is taken, checked and given back. */
export interface DigitalAdapterCapability {
  /** `STARS` through the bot; `INVOICE` at the provider; `TRANSFER` to a card; `WALLET` from the balance. */
  readonly checkout: 'STARS' | 'INVOICE' | 'TRANSFER' | 'WALLET';
  readonly latePaymentPolicy: DigitalLatePaymentPolicy;
  /** The checkout charges a customer fee, or waits for a receipt, as the settings can say. */
  readonly customerFee: boolean;
  readonly receipt: boolean;
  /**
   * `PROVIDER`: NEXA asks the provider and follows the answer. `WALLET`: back to the balance it
   * came from. `RECORDED`: the provider has no refund call NEXA can make, so an operator returns
   * the money there and records it here.
   */
  readonly refund: 'PROVIDER' | 'WALLET' | 'RECORDED';
}

const invoice = {
  checkout: 'INVOICE',
  latePaymentPolicy: 'REVIEW',
  customerFee: true,
  receipt: false,
  refund: 'RECORDED',
} as const;

/**
 * What the code can do, method by method. A technical fact, and never a rule about where a method
 * may be offered: that is `digitalMethodPermittedOn`, asked at the checkout.
 */
export const DIGITAL_ADAPTER_CAPABILITIES: Readonly<
  Record<DigitalPaymentMethod, DigitalAdapterCapability>
> = {
  TELEGRAM_STARS: {
    checkout: 'STARS',
    latePaymentPolicy: 'NATIVE_REFUND',
    customerFee: false,
    receipt: false,
    refund: 'PROVIDER',
  },
  MANUAL_TRANSFER: {
    checkout: 'TRANSFER',
    latePaymentPolicy: 'REVIEW',
    customerFee: true,
    receipt: true,
    refund: 'RECORDED',
  },
  TONPAYS: invoice,
  TONPAYS_TELEGRAM: invoice,
  TONPAYS_V2: invoice,
  NOWPAYMENTS: invoice,
  CENTRALPAY: invoice,
  TETRAPAY: invoice,
  RIALIT: invoice,
  CUSTOM: invoice,
  WALLET: {
    checkout: 'WALLET',
    latePaymentPolicy: 'REVIEW',
    customerFee: false,
    receipt: false,
    refund: 'WALLET',
  },
};

/**
 * The platform rule, in one place and asked only at the checkout: digital goods sold inside
 * Telegram (a bot or a Mini App) are paid for in Telegram Stars, which exist nowhere else. The
 * shop's web address is outside Telegram, and takes every other method.
 */
export function digitalMethodPermittedOn(
  provider: DigitalPaymentMethod,
  channel: SalesChannel,
): boolean {
  return (provider === 'TELEGRAM_STARS') !== (channel === 'EXTERNAL_WEB');
}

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
  'SETUP_INCOMPLETE',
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
  /** Where the shop may offer it. */
  channels: z.array(salesChannelSchema),
  /** The one effective state: enabled by the owner AND completely set up. */
  enabled: z.boolean(),
  /** Enabled by the owner, but with a setting its checkout cannot honour. Saving again fixes it. */
  needsCorrection: z.boolean(),
  /** What is still missing. Empty when it could take a payment. */
  missing: z.array(z.enum(DIGITAL_SETUP_GAPS)),
  secrets: z.array(
    z.strictObject({
      secret: z.enum(DIGITAL_GATEWAY_SECRETS),
      required: z.boolean(),
      setAt: refundTimestamp,
    }),
  ),
  /** The address to register at the provider; null when it takes none, or has no key yet. */
  callbackUrl: z.string().nullable(),
  lastCheck: checkDigitalGatewayResponseSchema.nullable(),
  config: digitalGatewayConfigSchema,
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

export const DIGITAL_FINANCIAL_SORTS = ['NEWEST', 'OLDEST', 'AMOUNT_DESC', 'AMOUNT_ASC'] as const;
const day = z.iso.date().refine((value) => !value.startsWith('0000-'));
const financialFilters = {
  /** An order or payment code, a customer's Telegram id, username or name, or a product title. */
  q: z.string().trim().min(1).max(120).optional(),
  state: z.enum(PAYMENT_STATES).optional(),
  method: digitalPaymentMethodSchema.optional(),
  /** Only payments the provider reported after their order had closed. */
  late: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
  from: day.optional(),
  through: day.optional(),
  sort: z.enum(DIGITAL_FINANCIAL_SORTS).default('NEWEST'),
};
export const digitalFinancialExportQuerySchema = z.strictObject(financialFilters);
export const digitalFinancialPageQuerySchema = z.strictObject({
  ...financialFilters,
  cursor: z.string().min(1).max(120).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
export type DigitalFinancialPageQuery = z.infer<typeof digitalFinancialPageQuerySchema>;
export type DigitalFinancialFilters = Partial<
  Pick<DigitalFinancialPageQuery, 'q' | 'state' | 'method' | 'late' | 'from' | 'through' | 'sort'>
>;

/** Whose payment it is and what for, beside the ids: one page never sends a reader to another. */
const financialSubject = {
  orderId: z.uuid(),
  orderCode: z.string().nullable(),
  productTitle: z.string(),
  orderAmount: moneySchema,
  customer: z.strictObject({
    id: z.uuid(),
    telegramUserId: z.string(),
    name: z.string().nullable(),
  }),
  method: digitalPaymentMethodSchema,
  state: z.enum(PAYMENT_STATES),
  /** Where the order's delivery stands; null before it is paid. */
  fulfillment: z.enum(DIGITAL_FULFILLMENT_STATES).nullable(),
};

export const digitalPaymentViewSchema = z.strictObject({
  id: z.uuid(),
  code: z.string(),
  ...financialSubject,
  amount: moneySchema,
  /** The provider said it was paid after it had closed: the money is there and nothing was sold. */
  paidLate: z.boolean(),
  receipts: z.number().int().nonnegative(),
  createdAt: z.iso.datetime(),
});
export type DigitalPaymentView = z.infer<typeof digitalPaymentViewSchema>;

export const digitalReceiptViewSchema = z.strictObject({
  id: z.uuid(),
  paymentId: z.uuid(),
  paymentCode: z.string(),
  kind: z.enum(PAYMENT_RECEIPT_KINDS),
  ...financialSubject,
  createdAt: z.iso.datetime(),
});
export type DigitalReceiptView = z.infer<typeof digitalReceiptViewSchema>;

export const digitalPaymentPageSchema = z.strictObject({
  businessDomain: z.literal('DIGITAL'),
  items: z.array(digitalPaymentViewSchema),
  nextCursor: z.string().nullable(),
});
export const digitalReceiptPageSchema = z.strictObject({
  businessDomain: z.literal('DIGITAL'),
  items: z.array(digitalReceiptViewSchema),
  nextCursor: z.string().nullable(),
});
export type DigitalPaymentPage = z.infer<typeof digitalPaymentPageSchema>;
export type DigitalReceiptPage = z.infer<typeof digitalReceiptPageSchema>;
