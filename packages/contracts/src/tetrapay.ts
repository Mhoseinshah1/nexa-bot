import { z } from 'zod';
import { publicCodeSchema } from './public-code.js';

/**
 * TetraPay (Tetra98), as its published API documentation describes it
 * (`https://tetra98.com/docs`, v1; `docs/tetrapay-gateway-audit.md`).
 *
 * Every value here is either read off that documentation or is a Nexa product decision, and the
 * two are labelled. The v1 OpenAPI specification defines the request and response shapes.
 * The provider’s public documentation also describes Sandbox and its retention window.
 */

/** The two documented v1 endpoints. The adapter selects one fixed origin. */
export const TETRAPAY_BASE_URL = 'https://api.tetra98.com/api/v1';
export const TETRAPAY_SANDBOX_BASE_URL = 'https://api.sandbox.tetra98.com/api/v1';
export const TETRAPAY_SANDBOX_RETENTION_MS = 12 * 60 * 60_000;
export const TETRAPAY_ENVIRONMENTS = ['PRODUCTION', 'SANDBOX'] as const;
export type TetraPayEnvironment = (typeof TETRAPAY_ENVIRONMENTS)[number];

/** Documented: `POST /payments` creates a payment `{ amount, order_id, callback_url }`. */
export const TETRAPAY_CREATE_PATH = '/payments';
/**
 * Documented: `POST /payments/{token}/verify` — the SETTLEMENT authority. `GET /payments/{token}`
 * is a read-only status inquiry for display.
 */
export const TETRAPAY_VERIFY_PATH_SUFFIX = '/verify';

/** Documented: `Authorization: Bearer <api_key>`. The key is never logged or echoed. */
export const TETRAPAY_AUTHORIZATION_SCHEME = 'Bearer';

/** Documented: the webhook's signature header, `t=<unix>,v1=<hex>`. */
export const TETRAPAY_SIGNATURE_HEADER = 'x-tetrapay-signature';
/** Documented: stable across retries of one event; used only to deduplicate. */
export const TETRAPAY_EVENT_ID_HEADER = 'x-tetrapay-event-id';
/** Documented: the largest clock difference, in seconds, between `t` and now. */
export const TETRAPAY_WEBHOOK_TOLERANCE_SECONDS = 300;
/** Documented: the payment method a paid link reports. Metadata for the operations log. */
export const TETRAPAY_METHODS = ['online', 'card'] as const;
export type TetraPayMethod = (typeof TETRAPAY_METHODS)[number];

/** Documented: the statuses a payment reports. */
export const TETRAPAY_STATUSES = ['created', 'pending', 'paid', 'expired'] as const;
export type TetraPayStatus = (typeof TETRAPAY_STATUSES)[number];

/**
 * Documented: `order_id` is 1-64 characters of `[A-Za-z0-9_.:-]`, and `callback_url` for
 * Telegram is `https://t.me/<bot_username>?start=<param>`.
 */
export const TETRAPAY_ORDER_ID_MAX_LENGTH = 64;
/** Documented event identity and Sandbox marker. */
export const TETRAPAY_EVENT_HEADER = 'x-tetrapay-event';
export const TETRAPAY_PAID_EVENT = 'payment.paid';
export const TETRAPAY_UNDERPAID_EVENT = 'payment.underpaid';
export const TETRAPAY_SANDBOX_HEADER = 'x-tetrapay-sandbox';
export const TETRAPAY_ORDER_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,64}$/u;

/**
 * The documented provider error codes (§9). Named `..._PROVIDER_ERRORS`, not `..._ERROR_CODES`, on
 * purpose: these are a PROVIDER's words stored on an attempt, not codes this API raises, so they
 * are not an API error catalogue the Web Admin's error-text table must cover (it labels them
 * through `PROVIDER_CODE_LABELS` instead). Carried as `{ "error": { "code", "message", ... } }`. */
export const TETRAPAY_PROVIDER_ERRORS = [
  'UNAUTHORIZED',
  'GATEWAY_SUSPENDED',
  'SANDBOX_DISABLED',
  'NO_METHOD_AVAILABLE',
  'NOT_FOUND',
  'ORDER_CONFLICT',
  'NOT_UNDERPAID',
  'AMOUNT_OUT_OF_RANGE',
  'INVALID_CALLBACK',
  'INVALID_WEBHOOK',
  'WEBHOOK_NOT_CONFIGURED',
  'RATE_LIMITED',
  'DAILY_LIMIT_REACHED',
  'VALIDATION',
  'UNSUPPORTED_MEDIA_TYPE',
  'BAD_JSON',
  'INTERNAL',
] as const;
export type TetraPayProviderError = (typeof TETRAPAY_PROVIDER_ERRORS)[number];

/** The prefix Nexa puts on a TetraPay code it stores, so no code collides with another route's. */
export const TETRAPAY_CODE_PREFIX = 'tetrapay.';

/**
 * The codes that describe the MERCHANT'S configuration, never the customer's payment: they open
 * an operational condition for the operator and the customer is told the method is unavailable.
 * `GATEWAY_SUSPENDED` refuses a CREATE only (§9): the inquiry and verify keep working.
 */
export const TETRAPAY_CONFIGURATION_ERRORS: readonly TetraPayProviderError[] = [
  'UNAUTHORIZED',
  'GATEWAY_SUSPENDED',
  'SANDBOX_DISABLED',
  'NO_METHOD_AVAILABLE',
  'INVALID_CALLBACK',
  'INVALID_WEBHOOK',
  'WEBHOOK_NOT_CONFIGURED',
  'UNSUPPORTED_MEDIA_TYPE',
  'BAD_JSON',
];

/** The code stored when a create is refused for being outside the provider's range. */
export const TETRAPAY_AMOUNT_OUT_OF_RANGE_STORED = `${TETRAPAY_CODE_PREFIX}AMOUNT_OUT_OF_RANGE`;
/** The code stored for the daily limit, which hides the route until 00:00 Tehran. */
export const TETRAPAY_DAILY_LIMIT_STORED = `${TETRAPAY_CODE_PREFIX}DAILY_LIMIT_REACHED`;

/**
 * Nexa decision: the Tehran midnight that ends a daily-limit hiding. Iran has used a fixed
 * UTC+03:30 offset since 2022; the zone is named rather than the offset so a change in the
 * tz database is followed.
 */
export const TETRAPAY_DAILY_LIMIT_TIME_ZONE = 'Asia/Tehran';

/**
 * Documented: 60 requests a minute per key. Nexa stays below it across every replica, with a
 * floor reserved for creates, exactly as every inquiry route does.
 */
export const TETRAPAY_DOCUMENTED_REQUESTS_PER_MINUTE = 60;
export const TETRAPAY_CALL_BUDGET_PER_MINUTE = 50;
export const TETRAPAY_INQUIRY_BUDGET_PER_MINUTE = 40;

/**
 * Nexa decision: an attempt lives seventy minutes from the creation of the internal payment,
 * the rule every inquiry route shares, so a late completion means the same thing on each. How
 * long the individual provider link remains valid is reported as `expires_at`. A verify that
 * reports `paid` after this deadline goes through the late-credit decision of the route.
 */
export const TETRAPAY_ATTEMPT_LIFETIME_MINUTES = 70;

/**
 * Nexa decision: the provider's amount unit. Every TetraPay amount is in RIAL as a numeric
 * string and Nexa sells in Toman (`IRT`) or Rial (`IRR`); the one helper that converts is
 * `domain/tetrapay.ts` (x10 out, /10 in, a non-multiple of ten refused).
 */
export const TETRAPAY_AMOUNT_UNIT = 'IRR' as const;

/** The start-parameter prefix of the `callback_url` the bot answers with the payment's status. */
export const TETRAPAY_START_PARAM_PREFIX = 'tp-';

export const TETRAPAY_PARTIAL_DECISIONS = ['accept', 'reject'] as const;
export type TetraPayPartialDecision = (typeof TETRAPAY_PARTIAL_DECISIONS)[number];
export const TETRAPAY_SANDBOX_PURPOSES = ['WALLET_TOPUP', 'PURCHASE', 'RENEWAL'] as const;
export const TETRAPAY_SANDBOX_STATES = [
  'CREATING',
  'OPEN',
  'PAID',
  'EXPIRED',
  'PURGED',
  'REFUSED',
  'UNKNOWN',
] as const;

const rial = z.string().regex(/^(0|[1-9][0-9]{0,17})$/u);
const idempotencyKey = z.string().min(8).max(128);
const stamp = z.iso.datetime();

export const tetraPayFiguresSchema = z.object({
  amountRial: rial,
  payableRial: rial,
  receivedRial: rial.nullable(),
  netRial: rial,
  feeTotalRial: rial,
  feePayerRial: rial,
  feeMerchantRial: rial,
});
export type TetraPayFigures = z.infer<typeof tetraPayFiguresSchema>;

export const tetraPayEvidenceSchema = z.object({
  status: z.enum(TETRAPAY_STATUSES),
  figures: tetraPayFiguresSchema.nullable(),
  method: z.enum(TETRAPAY_METHODS).nullable(),
  paidAt: stamp.nullable(),
  expiresAt: stamp.nullable(),
  verifiedBefore: z.boolean().nullable(),
  partial: z.boolean(),
  underpaid: z
    .object({
      receivedRial: rial,
      shortfallRial: rial,
      netIfAcceptedRial: rial,
      feeIfAcceptedRial: rial,
      decideBy: stamp,
    })
    .nullable(),
});
export type TetraPayEvidence = z.infer<typeof tetraPayEvidenceSchema>;

export const tetraPaySettingsRequestSchema = z.object({
  idempotencyKey,
  environment: z.enum(TETRAPAY_ENVIRONMENTS),
  perPaymentWebhook: z.boolean(),
});
export const tetraPaySandboxCreateRequestSchema = z.object({
  idempotencyKey,
  purpose: z.enum(TETRAPAY_SANDBOX_PURPOSES),
  amountRial: rial.refine((value) => value !== '0'),
  botInstanceId: z.uuid(),
  allowPartial: z.boolean().default(false),
});
export const tetraPayReadRequestSchema = z.object({
  operation: z.enum(['status', 'verify']),
});
export const tetraPayPartialRequestSchema = z.object({
  idempotencyKey,
  decision: z.enum(TETRAPAY_PARTIAL_DECISIONS),
});

export const tetraPaySandboxAttemptViewSchema = z.object({
  id: z.uuid(),
  environment: z.literal('SANDBOX'),
  purpose: z.enum(TETRAPAY_SANDBOX_PURPOSES),
  state: z.enum(TETRAPAY_SANDBOX_STATES),
  amountRial: rial,
  paymentUrl: z.url().nullable(),
  botPaymentUrl: z.url().nullable(),
  evidence: tetraPayEvidenceSchema.nullable(),
  errorCode: z.string().nullable(),
  createdAt: stamp,
  retainedUntil: stamp,
  testCreditRial: rial.nullable(),
  testEntitlement: z.boolean(),
});
export type TetraPaySandboxAttemptView = z.infer<typeof tetraPaySandboxAttemptViewSchema>;

export const tetraPayStatusResponseSchema = z.union([
  z.object({ kind: z.literal('OBSERVED'), evidence: tetraPayEvidenceSchema }),
  z.object({
    kind: z.enum(['NOT_FOUND', 'RATE_LIMITED', 'CONFIGURATION', 'FAILED']),
    code: z.string(),
  }),
]);

export const tetraPayConsoleSchema = z.object({
  environment: z.enum(TETRAPAY_ENVIRONMENTS),
  perPaymentWebhook: z.boolean(),
  sandboxWebhookUrl: z.url().nullable(),
  bots: z.array(z.object({ id: z.uuid(), username: z.string() })),
  attempts: z.array(tetraPaySandboxAttemptViewSchema),
  productionUnderpayments: z.array(
    z.object({
      paymentId: z.uuid(),
      paymentCode: publicCodeSchema.nullable(),
      walletTopup: z.boolean(),
      evidence: tetraPayEvidenceSchema,
      canAccept: z.boolean(),
      decision: z.enum(TETRAPAY_PARTIAL_DECISIONS).nullable(),
      responseCode: z.string().nullable(),
    }),
  ),
});
export type TetraPayConsole = z.infer<typeof tetraPayConsoleSchema>;

export const TETRAPAY_ADMIN_ROUTES = {
  console: '/payment-gateways/tetrapay/v1',
  settings: '/payment-gateways/tetrapay/v1/settings',
  sandbox: '/payment-gateways/tetrapay/v1/sandbox',
  sandboxRead: (id: string) =>
    `/payment-gateways/tetrapay/v1/sandbox/${encodeURIComponent(id)}/read`,
  sandboxPartial: (id: string) =>
    `/payment-gateways/tetrapay/v1/sandbox/${encodeURIComponent(id)}/partial`,
  productionStatus: (id: string) =>
    `/payment-gateways/tetrapay/v1/production/${encodeURIComponent(id)}/status`,
  productionPartial: (id: string) =>
    `/payment-gateways/tetrapay/v1/production/${encodeURIComponent(id)}/partial`,
} as const;
