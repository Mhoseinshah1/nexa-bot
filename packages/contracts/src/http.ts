import { customerPurchaseFilterSchema } from './customer-purchases.js';
import { resellerKindSchema } from './reporting.js';
import { TETRAPAY_ENVIRONMENTS } from './tetrapay.js';
import { z } from 'zod';
import {
  ADMIN_KINDS,
  adminChangeReasonSchema,
  adminDisplayNameSchema,
  stepUpSchema,
} from './identity.js';
import {
  DELIVERY_OUTCOMES,
  NOTIFICATION_KINDS,
  NOTIFICATION_STATUSES,
  NOTIFICATION_TRANSPORTS,
} from './notifications.js';
import { uuidV7Schema } from './ids.js';
import {
  providerUsernameLookupSchema,
  USERNAME_PREFIX_MAX_LENGTH,
  USERNAME_STRATEGIES,
  USERNAME_TEMPLATE_MAX_LENGTH,
} from './service-username.js';
import { paymentAccountInputSchema } from './payment-accounts.js';
import {
  PANEL_QR_KINDS,
  normalizeSingboxCustomName,
  SINGBOX_INTERVAL_MAX_MINUTES,
  SINGBOX_NAME_MODES,
  SINGBOX_INTERVAL_MIN_MINUTES,
} from './panel-qr.js';
import { REFUND_REFUSAL_REASONS, refundChannelSchema, refundStateSchema } from './refunds.js';
import {
  serviceRefundRequestStateSchema,
  serviceRefundRequestOriginSchema,
  serviceRefundIneligibilityReasonSchema,
  isServiceRefundRejectionReason,
} from './service-refund-requests.js';
import {
  PAYMENT_GATEWAY_SORT_MAX,
  PAYMENT_GATEWAY_SORT_MIN,
  PAYMENT_GATEWAY_API_KEY_MAX_LENGTH,
  PAYMENT_GATEWAY_THRESHOLD_MAX,
  PAYMENT_ROUTE_UNOFFERABLE_REASONS,
  paymentGatewayProviderSchema,
  paymentGatewayRolloutAudienceSchema,
  paymentGatewayStatusSchema,
  tonPaysPaymentLinkSchema,
  tonPaysV2ModeSchema,
  tonPaysV2SourceSchema,
  tonPaysV2WebOriginSchema,
  tonPaysV2ReturnUrlSchema,
  topupCashbackPercentSchema,
  customerFeeBasisPointsSchema,
} from './payment-gateways.js';
import { PAYMENT_RECEIPT_KINDS, RECEIPT_DISPOSITIONS } from './payment-receipts.js';
import {
  GATEWAY_INVOICE_CREATION_STATES,
  GATEWAY_INVOICE_OUTCOMES,
  gatewayInvoiceViewSchema,
} from './gateway-invoices.js';
import {
  paymentOpsQueueSchema,
  paymentOpsWindowShape,
  refinePaymentOpsWindow,
} from './payment-operations.js';
import { paymentSituationViewSchema } from './payment-situations.js';
import { paymentAmountsViewSchema } from './payment-amounts.js';
import { NOWPAYMENTS_IPN_SECRET_MAX_LENGTH } from './nowpayments.js';
import { CENTRALPAY_VERIFY_KEY_MAX_LENGTH } from './centralpay.js';
import {
  CUSTOM_GATEWAY_IP_ALLOWLIST_MAX,
  normaliseAllowlistEntry,
  normaliseCustomGatewayBaseUrl,
} from './custom-gateway.js';
import { CUSTOMER_STATUSES, telegramUserIdSchema } from './customer.js';
import { listSearchQuerySchema } from './list-search.js';
import { DEFAULT_RECORD_SOURCE, recordSourceSchema } from './record-source.js';
import {
  CASHBACK_PERCENT_MAX,
  CASHBACK_PERCENT_MIN,
  CASHBACK_RULE_STATUSES,
  CASHBACK_STATES,
  DISCOUNTABLE_PURPOSES,
  DISCOUNT_CODE_MAX_LENGTH,
  DISCOUNT_CODE_MIN_LENGTH,
  DISCOUNT_KINDS,
  DISCOUNT_LABEL_MAX_LENGTH,
  DISCOUNT_PERCENTAGE_MAX,
  DISCOUNT_PERCENTAGE_MIN,
  DISCOUNT_PRIORITY_MAX,
  DISCOUNT_PRIORITY_MIN,
  DISCOUNT_REFUSAL_REASONS,
  DISCOUNT_STATUSES,
  DISCOUNT_TYPES,
  REFERRAL_COMMISSION_SCOPES,
  REFERRAL_COMMISSION_STATES,
  REFERRAL_TRIGGERS,
  RESELLER_GRANTABLE_OPERATIONS,
  RESELLER_GRANT_KINDS,
  RESELLER_MAX_CREDIT_LIMIT_MINOR,
  RESELLER_OVERRIDE_MODES,
  RESELLER_PRICE_LAYERS,
  RESELLER_PRICING_MODES,
  RESELLER_STATUSES,
  RESELLER_TIER_GRANTS_MAX,
  RESELLER_TIER_NAME_MAX,
  RESELLER_TIER_PRICES_PAGE_MAX,
  RESELLER_TIER_PRICES_WRITE_MAX,
  RESELLER_ENTITLEMENT_DIMENSIONS,
  RESELLER_GRANT_DIMENSION,
  RESELLER_MINIMUM_SOURCES,
  RESELLER_MINIMUM_STATES,
  RESELLER_MONTHLY_MINIMUM_MAX_MINOR,
  TRIAL_LIMIT_MAX,
  TRIAL_LIMIT_MIN,
} from './promotions.js';
import { priceQuoteWireSchema } from './pricing.js';
import {
  CUSTOM_SERVICE_LABEL_MAX_LENGTH,
  CUSTOM_SERVICE_MAX_DAYS,
  CUSTOM_SERVICE_MAX_VOLUME_UNITS,
  CUSTOM_SERVICE_RULE_DIMENSIONS,
  CUSTOM_SERVICE_RULE_LEVELS,
  parseCustomServiceVolume,
} from './custom-service.js';
import { parseTrafficGb, TRAFFIC_GB_PATTERN } from './traffic-input.js';
import {
  MAX_DEVICE_LIMIT,
  DEVICE_ADDON_MAX_QUANTITY,
  serviceAddonAmountMatchesKind,
  MAX_DURATION_DAYS,
  MAX_TRAFFIC_BYTES,
  PRODUCT_AUDIENCES,
  PRODUCT_CATEGORY_NAME_MAX_LENGTH,
  PRODUCT_CATEGORY_STATUSES,
  PRODUCT_CATEGORY_VISIBILITIES,
  PRODUCT_DESCRIPTION_MAX_LENGTH,
  PRODUCT_DESCRIPTION_CAPTURE_STATES,
  PRODUCT_LIST_VIEWS,
  PRODUCT_SORT_MAX,
  PRODUCT_SORT_MIN,
  PRODUCT_STATUSES,
  PRODUCT_TITLE_MAX_LENGTH,
  SERVICE_ADDON_KINDS,
  SERVICE_ADDON_STATUSES,
  SERVICE_ADDON_TITLE_MAX_LENGTH,
  productCategoryEmojiSchema,
} from './catalog.js';
import { ORDER_PURPOSES, ORDER_STATES } from './commerce.js';
import { businessDomainSchema } from './business-domain.js';
import { ACTOR_TYPES, SOURCE_SURFACES } from './actor.js';
import {
  OPERATION_STATES,
  OPERATION_TYPES,
  SERVICE_DELIVERY_STATES,
  SERVICE_STATES,
} from './provisioning.js';
import { LEDGER_DIRECTIONS, LEDGER_REASONS } from './ledger.js';
import { RECORD_SOURCES, WALLET_HISTORY_IMPORT_ORIGINS } from './record-source.js';
import {
  PAYMENT_AMOUNT_MAX_MINOR,
  PAYMENT_EVIDENCE_KINDS,
  PAYMENT_METHODS,
  PAYMENT_RESOLVED_STATES,
  PAYMENT_STATES,
} from './payment.js';
import {
  CUSTOMER_NOTIFICATION_KINDS,
  CUSTOMER_NOTIFICATION_STATES,
} from './customer-notifications.js';
import { CURRENCY_CODES, MAX_MONEY_AMOUNT_MINOR, salesCurrencyCodeSchema } from './money.js';
import { AUDIT_RESULTS, OPERATIONAL_SEVERITIES } from './ports.js';
import {
  PANEL_SETTING_SOURCES,
  SETTING_CLASSIFICATIONS,
  SETTING_CONSUMERS,
  SETTING_MUTABILITIES,
  SETTING_SOURCES,
  ZERO_MEANINGS,
} from './settings.js';
import { FEATURE_FLAG_SOURCES, FLAG_BLAST_RADII } from './features.js';
import {
  FX_QUOTE_SIDE,
  fxBaseAssetSchema,
  fxFallbackSourceSchema,
  fxQuoteStateSchema,
  fxSourceSchema,
  starsPricingModeSchema,
} from './fx.js';
import { PLACEHOLDER_TYPES, TEMPLATE_FORMATS, TEMPLATE_REVISION_ACTIONS } from './templates.js';
import {
  PANEL_BALANCING_GROUP_MAX_LENGTH,
  PANEL_BALANCING_GROUP_PATTERN,
  PANEL_BALANCING_STRATEGIES,
  PANEL_PLACEMENT_DECIDERS,
  PANEL_PLACEMENT_EXCLUSIONS,
  PANEL_BASE_URL_MAX_LENGTH,
  PANEL_DRAIN_REASON_MAX_LENGTH,
  PANEL_DRAIN_REASON_MIN_LENGTH,
  PANEL_HEALTH_VIEWS,
  PANEL_INELIGIBILITY_REASONS,
  PANEL_NAME_MAX_LENGTH,
  PANEL_PAGE_MAX,
  PANEL_NAME_MIN_LENGTH,
  PANEL_STATUSES,
} from './panels.js';
import {
  CREDENTIAL_SHAPES,
  PROVIDER_ANNOUNCEABLE_CAPABILITIES,
  PROVIDER_CAPABILITIES,
  PROVIDER_FAILURE_KINDS,
  PROVIDER_TYPES,
} from './provider.js';
import { CALENDARS, isStorableInstant } from './time.js';
import { capabilityRegistryEntrySchema } from './panel-advanced.js';
import {
  SUPPORT_FAQ_STATUSES,
  TENANT_MEDIA_MAX_BYTES,
  TENANT_MEDIA_PURPOSES,
  productDisplayFeaturesSchema,
  productDisplayLocationsSchema,
  productServiceLocationLabelSchema,
  serviceLastConnectionSchema,
  supportFaqInputSchema,
  supportFaqStatusSchema,
  tenantMediaMimeTypeSchema,
} from './customer-ux.js';
import {
  BACKUP_DELIVERY_REASONS,
  BACKUP_DELIVERY_STATES,
  BACKUP_RUN_STATES,
  BACKUP_STAGES,
  BACKUP_TRIGGERS,
  BACKUP_DELIVERY_DESTINATIONS,
  BACKUP_SCHEDULE_SOURCES,
  BACKUP_ARCHIVE_FORMATS,
  BACKUP_ARCHIVE_PASSWORD_MAX_LENGTH,
  BACKUP_ARCHIVE_PASSWORD_MIN_LENGTH,
} from './backup.js';
import {
  RECOVERY_CONFIRMATION_PHRASE,
  RECOVERY_FAILURE_CODES,
  RECOVERY_SOURCES,
  RECOVERY_STAGES,
  RECOVERY_STATES,
  recoveryRestoreTestSchema,
  recoveryVerificationSchema,
  uploadedArtifactSchema,
} from './recovery.js';

/**
 * The HTTP seam.
 *
 * These schemas are the single source of truth for API shapes. The server
 * validates responses against them and the web admin parses with them, so a
 * change to a shape is a type error in BOTH at once rather than a runtime
 * surprise in one.
 */

export const API_PREFIX = '/api/admin/v1';

/**
 * The SERVER pattern for a route whose client builder URL-encodes its argument.
 *
 * ## The defect this exists to make unrepeatable
 *
 * Every route builder here calls `encodeURIComponent`, which is correct and must stay:
 * a real account id, a provider name or a payment reference has to survive a slash or a
 * space. But a controller that reused a builder to DECLARE its route —
 * `@Post(PAYMENT_GATEWAY_ROUTES.update(':provider'))` — got `%3Aprovider`, a literal
 * path segment. Nest then registered `/payment-gateways/%3Aprovider`, the real URL
 * matched nothing, and the operator was told `Cannot POST
 * /api/admin/v1/payment-gateways/MANUAL_TRANSFER`.
 *
 * Nine routes were registered that way and none of them worked. It reached a real
 * staging server because every test either called the service directly or stubbed
 * `fetch` — neither of which touches Nest's route table. `route-registration.test.ts`
 * is the test that does.
 *
 * ## Why derive rather than write the pattern out
 *
 * A hand-written `'payment-gateways/:provider'` beside a builder that produces
 * `/payment-gateways/${id}` is two statements of one path, and the next rename moves
 * one of them. This calls the SAME builder with a token `encodeURIComponent` leaves
 * untouched, then substitutes the parameter — so the pattern cannot drift from the URL
 * the client requests, because it is made of it.
 *
 * ## It fails at boot rather than quietly
 *
 * If a builder ever transforms its argument beyond encoding, the token will not appear
 * in the output and this THROWS. A decorator runs at module load, so that is a process
 * that refuses to start — which is the failure an operator can act on, unlike a route
 * that silently is not there.
 */
export function routePattern(build: (value: string) => string, param: string): string {
  /*
   * Unreserved characters only (`A-Z a-z 0-9 - _ . ! ~ * ' ( )`), so
   * `encodeURIComponent` returns it unchanged. Distinctive enough that it cannot
   * collide with a real segment of a path in this file.
   */
  const token = 'nexaRoutePatternParam';
  const built = build(token);
  if (!built.includes(token)) {
    throw new Error(
      `routePattern: the builder for ':${param}' did not pass its argument through ` +
        `verbatim (got ${built}). A builder that transforms its argument cannot be ` +
        'reused to declare a server route.',
    );
  }
  return built.replace(token, `:${param}`);
}

export const dependencyStatusSchema = z.object({
  name: z.string(),
  status: z.enum(['up', 'down']),
  detail: z.string().optional(),
  latencyMs: z.number().nonnegative().optional(),
  /**
   * Whether this dependency being down makes the process NOT READY.
   *
   * Reported rather than implied, because the two are not the same question and
   * conflating them produced a real availability gap: Redis is probed, and Redis
   * stores nothing. `createRedis` is constructed, handed to this probe, exported
   * and closed — four references — and the only command issued anywhere is
   * `ping`. Every piece of admission, rate-limit and idempotency state is in
   * PostgreSQL, on purpose: `login_throttle` writes down why, that an attacker
   * must not be able to clear their own counter by waiting out a cache eviction.
   *
   * So a Redis outage used to fail the API's healthcheck and could roll a release
   * back, for a dependency that holds no state and that nothing reads. That is a
   * self-inflicted outage, and `docs/hardening-audit.md` § F records it as an
   * argument against depending on Redis rather than for it.
   *
   * An administrator still SEES it down — the detail is the point of the
   * authenticated endpoint — and the load balancer is no longer told the process
   * cannot serve traffic it can serve.
   *
   * Optional so an older client parses a newer response; absent means required,
   * which is the safe reading.
   */
  required: z.boolean().optional(),
});
export type DependencyStatus = z.infer<typeof dependencyStatusSchema>;

/** Liveness: is the process running. Deliberately says nothing about dependencies. */
export const healthLiveResponseSchema = z.object({
  status: z.literal('ok'),
  uptimeSeconds: z.number().nonnegative(),
});
export type HealthLiveResponse = z.infer<typeof healthLiveResponseSchema>;

/**
 * Readiness: can this process serve traffic. 200 or 503, and nothing else.
 *
 * Deliberately minimal, and it used to carry the dependency list. This endpoint
 * is anonymous — it has to be, because the thing asking is a load balancer or a
 * container orchestrator with no credentials — and what it answered told that
 * anonymous caller which dependencies the deployment has, what each one is
 * called, how long each took to answer, how many migrations are applied, how far
 * behind the outbox relay is, and a classification of the current failure. That
 * is a description of the system's internals, served fastest at exactly the
 * moment it is broken.
 *
 * A load balancer needs the status code. It has never needed the reasons.
 *
 * The detail did not disappear: `systemReadinessResponseSchema` carries it to
 * an authenticated Web Admin session.
 */
export const healthReadyResponseSchema = z.object({
  status: z.enum(['ok', 'degraded']),
});
export type HealthReadyResponse = z.infer<typeof healthReadyResponseSchema>;

/**
 * Readiness with its reasons, for an operator who has signed in.
 *
 * Authentication is the whole gate, and no new permission guards it. What this
 * exposes is the shape of the deployment rather than any tenant's data, every
 * administrator needs it when something is wrong, and a permission nobody can
 * be denied is a permission that exists to be looked at rather than enforced.
 */
export const systemReadinessResponseSchema = z.object({
  status: z.enum(['ok', 'degraded']),
  dependencies: z.array(dependencyStatusSchema),
});
export type SystemReadinessResponse = z.infer<typeof systemReadinessResponseSchema>;

const providerCounter = z.number().int().nonnegative();
export const providerDiagnosticsSchema = z.object({
  windowStartedAt: z.iso.datetime(),
  loginRequests: providerCounter,
  sessionHits: providerCounter,
  sessionMisses: providerCounter,
  tokenRefreshes: providerCounter,
  cacheUnavailable: providerCounter,
  bulkRequests: providerCounter,
  individualLookups: providerCounter,
  synchronizedUsers: providerCounter,
  incompleteCycles: providerCounter,
  rateLimits: providerCounter,
  activeBulkCycles: providerCounter,
  queuedUsageReads: providerCounter.nullable(),
  lastCycleDurationMs: providerCounter.nullable(),
  latestUsageAt: z.iso.datetime().nullable(),
});
export type ProviderDiagnostics = z.infer<typeof providerDiagnosticsSchema>;

/**
 * What the background panel monitor is actually configured to do.
 *
 * Read-only, and it exists because the alternative is a screen that PRINTS a
 * cadence. The shipped default is three minutes; a deployment can set anything
 * the schema accepts, and an admin panel that renders "every 3 minutes" from a
 * constant in its own bundle would be stating a number the installation may not
 * be running. That is the legacy statistics screen counting CONFIGURED panels
 * and calling them connected, in a new place.
 *
 * The two ceilings are computed SERVER-side by the same functions the monitor's
 * own capacity conditions use. Recomputing them in the browser would be a
 * second implementation of the arithmetic, free to disagree with the one that
 * decides whether an alarm fires.
 */
export const monitorProfileSchema = z.object({
  enabled: z.boolean(),
  tickMs: z.number().int().positive(),
  healthyIntervalMs: z.number().int().positive(),
  retryableIntervalMs: z.number().int().positive(),
  nonRetryableIntervalMs: z.number().int().positive(),
  batchSize: z.number().int().positive(),
  concurrency: z.number().int().positive(),
  tenantsPerTick: z.number().int().positive(),
  probeTenantLimit: z.number().int().positive(),
  probeTenantWindowMs: z.number().int().positive(),
  probeCooldownMs: z.number().int().positive(),
  budgetReservePercent: z.number().int().nonnegative(),
  /** The constant a surface calls a result stale against. */
  freshForMs: z.number().int().positive(),
  /** The most panels ONE tenant's probe budget could keep inside that window. */
  tenantFreshPanelCeiling: z.number().int().nonnegative(),
  /** The most the scheduler could START on across the whole installation. */
  installationFreshPanelCeiling: z.number().int().nonnegative(),
  /**
   * The most TENANTS the fairness rotation can reach inside one freshness
   * window — a third bound, independent of the two panel ceilings above.
   *
   * A hundred tenants of one panel each is a hundred panels: comfortably under
   * the installation ceiling, and still more tenants than the rotation can
   * visit, so their panels go stale with nothing to say so. Reported because
   * it is the bound that was invisible.
   */
  tenantTurnCeiling: z.number().int().nonnegative(),
  /**
   * Whether the installation is CURRENTLY over that ceiling.
   *
   * The condition itself lives in `operational_events` under `SYSTEM_SCOPE`
   * with a null tenant, where the tenant-scoped `GET /ops-log` reader cannot
   * reach it under any scope. Reported here because this response is already
   * installation-scoped, so it is the one surface that can answer without
   * weakening that reader's isolation.
   */
  schedulerCapacityExceeded: z.boolean(),
  /** Best-effort, tenant-scoped counters for the shared bearer adapters and RickPanel reads. */
  providerDiagnostics: providerDiagnosticsSchema.nullable().optional(),
});
export type MonitorProfile = z.infer<typeof monitorProfileSchema>;

export const monitorProfileResponseSchema = z.object({ monitor: monitorProfileSchema });
export type MonitorProfileResponse = z.infer<typeof monitorProfileResponseSchema>;

// --- Operational diagnostics (WP16) ---------------------------------------------------

/**
 * What is stuck, and where, for an operator (`docs/wp16-admin-ops-audit.md` D2).
 *
 * READ-ONLY and tenant-scoped. It moves nothing, and every remedy it points to is an
 * existing single-entity action with its own state machine — a service's reconcile or
 * retry-provision, reached by opening the service. There is no "force", no "mark done"
 * and no bulk action here, by the owner's rule.
 *
 * The outbox half shows the calling tenant's own messages only: a platform message
 * (`tenant_id` NULL) is not a tenant operator's to see. No payload and no actor is
 * returned; `lastError` is truncated and has URLs replaced before it leaves the server.
 */
export const SYSTEM_DIAGNOSTICS_SAMPLE_MAX = 20;

/** Why a provisioning operation is listed as stuck. Derived from its row, never stored. */
export const STUCK_OPERATION_REASONS = [
  /** A mutation whose outcome was lost; the service waits for a RECONCILE (a READ). */
  'UNKNOWN_OUTCOME',
  /** Claimed by a worker whose lease has run out. The sweeps re-home it. */
  'LEASE_EXPIRED',
  /** Waiting for another attempt after at least one failure. */
  'RETRYING',
  /** Terminal for more than ten minutes and the customer has not been answered. */
  'UNANNOUNCED',
] as const;
export type StuckOperationReason = (typeof STUCK_OPERATION_REASONS)[number];

/** How long a terminal operation may wait for its announcement before it is listed. */
export const UNANNOUNCED_GRACE_MS = 10 * 60 * 1000;

export const systemDiagnosticsResponseSchema = z.object({
  generatedAt: z.iso.datetime(),
  outbox: z.object({
    /** Unpublished messages of this tenant. */
    pending: z.number().int().nonnegative(),
    oldestPendingAt: z.iso.datetime().nullable(),
    /** Unpublished messages that have failed at least once. */
    failing: z.number().int().nonnegative(),
    /**
     * Unpublished messages that reached `DELIVERY_MAX_FAILED_ATTEMPTS` (WP20). They are no
     * longer retried automatically and are kept as evidence; they are counted in `failing`
     * too.
     */
    exhausted: z.number().int().nonnegative(),
    /** The oldest failing messages, at most `SYSTEM_DIAGNOSTICS_SAMPLE_MAX`. */
    failingSample: z.array(
      z.object({
        id: z.string(),
        eventType: z.string(),
        aggregateType: z.string(),
        attempts: z.number().int(),
        occurredAt: z.iso.datetime(),
        lastError: z.string().nullable(),
        /** When the relay tries it next; null once it is exhausted (WP20). */
        nextAttemptAt: z.iso.datetime().nullable(),
        exhausted: z.boolean(),
      }),
    ),
  }),
  provisioning: z.object({
    counts: z.object({
      UNKNOWN_OUTCOME: z.number().int().nonnegative(),
      LEASE_EXPIRED: z.number().int().nonnegative(),
      RETRYING: z.number().int().nonnegative(),
      UNANNOUNCED: z.number().int().nonnegative(),
    }),
    /** The oldest stuck operations across the four reasons, at most the sample maximum. */
    sample: z.array(
      z.object({
        operationId: z.string(),
        serviceId: z.string(),
        type: z.enum(OPERATION_TYPES),
        state: z.enum(OPERATION_STATES),
        reason: z.enum(STUCK_OPERATION_REASONS),
        attempts: z.number().int(),
        nextAttemptAt: z.iso.datetime().nullable(),
        createdAt: z.iso.datetime(),
        updatedAt: z.iso.datetime(),
      }),
    ),
  }),
});
export type SystemDiagnosticsResponse = z.infer<typeof systemDiagnosticsResponseSchema>;

/**
 * Build metadata. Requires an authenticated session.
 *
 * Version, commit, build time, Node version and environment are not secrets and
 * they are not for strangers either: together they name the exact revision an
 * attacker would go and read, and the Node build whose advisories they would
 * check first. An administrator sees it; an anonymous caller does not.
 */
export const healthInfoResponseSchema = z.object({
  name: z.string(),
  version: z.string(),
  commit: z.string(),
  buildTime: z.string(),
  nodeVersion: z.string(),
  environment: z.string(),
});
export type HealthInfoResponse = z.infer<typeof healthInfoResponseSchema>;

export const errorResponseSchema = z.object({
  error: z.object({
    kind: z.string(),
    code: z.string(),
    message: z.string(),
    details: z.record(z.string(), z.unknown()).optional(),
    correlationId: z.string(),
  }),
});
export type ErrorResponse = z.infer<typeof errorResponseSchema>;

export const HEALTH_ROUTES = {
  live: '/health/live',
  ready: '/health/ready',
  info: '/health/info',
} as const;

export const CORRELATION_ID_HEADER = 'x-correlation-id';
export const TELEGRAM_SECRET_TOKEN_HEADER = 'x-telegram-bot-api-secret-token';

/**
 * The Telegram update, parsed at the boundary.
 *
 * Deliberately MINIMAL. This is not an attempt to model Telegram's `Update`,
 * which is large, versioned by somebody else, and mostly irrelevant to a phase
 * that handles one command. It states only what this installation actually
 * depends on, and lets everything else through untouched.
 *
 * It exists because `@Body() update: Update` is a TypeScript type and nothing
 * more: at runtime the body was whatever was posted. Every other command on
 * this codebase is parsed at the boundary, and this one was not — so a body
 * with no `update_id` reached the write path and was keyed as the literal
 * string `unknown`, collapsing every malformed update from one bot onto a
 * single idempotency key.
 *
 * `update_id` is an integer in Telegram's own schema. It is required and
 * checked as one here, so a string, a float or an object is refused before
 * anything is written rather than being coerced into a key.
 */
export const telegramUpdateSchema = z
  .object({
    update_id: z.number().int(),
  })
  // Unknown keys pass through: Telegram adds fields without asking, and a
  // strict object here would reject valid traffic on their release schedule
  // rather than on ours.
  //
  // That covers a whole new top-level update KIND as well (Bot API 10.2's `subscription`):
  // the webhook routes by the presence of the keys it knows, so a kind it does not know
  // matches no route and is answered with a success and ignored.
  // `tests/unit/telegram-unknown-update-kinds.test.ts` fails if this becomes `.strict()`.
  .passthrough();
export type TelegramUpdate = z.infer<typeof telegramUpdateSchema>;

// ---------------------------------------------------------------------------
// Web Admin authentication and administration
// ---------------------------------------------------------------------------

/**
 * These schemas are the seam. The server parses requests with them and
 * validates responses against them; the web admin parses responses with the
 * same objects. A shape change is a type error in both at once — which is the
 * mechanism that stops the two surfaces drifting the way the legacy system's
 * did, with four admin roles on one side and seven on the other.
 */

export const loginRequestSchema = z.object({
  username: z.string().min(1).max(64),
  password: z.string().min(1).max(1024),
});
export type LoginRequest = z.infer<typeof loginRequestSchema>;

/** The admin as any authenticated surface may see them. Never a password field. */
export const adminSummarySchema = z.object({
  id: z.string(),
  username: z.string(),
  displayName: z.string(),
  status: z.enum(['ACTIVE', 'DISABLED']),
  /**
   * Phase 6B: `HOST` is the installation owner's principal in a hosted tenant, listed
   * read-only as «میزبان». Absent from older answers, which read as `OPERATOR`.
   */
  kind: z.enum(ADMIN_KINDS).optional(),
  telegramUserId: z.string().nullable(),
  roleKeys: z.array(z.string()),
  createdAt: z.string(),
  lastLoginAt: z.string().nullable(),
});
export type AdminSummary = z.infer<typeof adminSummarySchema>;

/**
 * The login response.
 *
 * It carries NO session credential. The token exists only in the `Set-Cookie`
 * header, which is `HttpOnly`, so page script cannot read it.
 *
 * An earlier version also returned the token in this body, on the reasoning
 * that a non-browser client would want one. That handed the same bearer
 * credential to every script running on the admin page and undid most of what
 * `HttpOnly` buys: one XSS, one `fetch('/auth/login')` away from a token that
 * outlives the page. A CLI or API credential is a separate surface with its own
 * lifetime, scope and revocation — not this cookie leaked through a JSON field.
 *
 * `expiresAt` stays: it is metadata about the session, not a way to use it.
 */
export const loginResponseSchema = z.object({
  expiresAt: z.string(),
  admin: adminSummarySchema,
  /** Resolved server-side. The UI uses it to hide chrome — never to authorize. */
  permissions: z.array(z.string()),
});
export type LoginResponse = z.infer<typeof loginResponseSchema>;

/** An optional precondition on appearance workbench writes, never an authentication credential. */
export const APPEARANCE_REVIEW_SESSION_HEADER = 'x-nexa-appearance-review-session';

export const sessionResponseSchema = z.object({
  admin: adminSummarySchema,
  permissions: z.array(z.string()),
  expiresAt: z.string(),
  appearanceReviewSession: z
    .string()
    .regex(/^[0-9a-f]{64}$/u)
    .optional(),
  /**
   * Phase 6B «ورود به پنل»: set when this session is the installation owner's, entered into a
   * hosted tenant (the banner «در حال مشاهده به‌عنوان میزبان» and «خروج»). Null otherwise.
   */
  impersonation: z.object({ ownerUsername: z.string() }).nullable().optional(),
});
export type SessionResponse = z.infer<typeof sessionResponseSchema>;

export const logoutResponseSchema = z.object({ ok: z.literal(true) });
export type LogoutResponse = z.infer<typeof logoutResponseSchema>;

export const changePasswordRequestSchema = z.object({
  currentPassword: z.string().min(1).max(1024),
  newPassword: z.string().min(12).max(1024),
});
export type ChangePasswordRequest = z.infer<typeof changePasswordRequestSchema>;

export const createAdminRequestSchema = z.object({
  username: z.string().min(3).max(64),
  displayName: adminDisplayNameSchema,
  password: z.string().min(12).max(1024),
  roleKeys: z.array(z.string()).min(1),
  telegramUserId: z
    .string()
    .regex(/^[0-9]{1,20}$/)
    .nullable()
    .optional(),
  /*
   * OPTIONAL, and what it buys is the difference between a retry and a second
   * command.
   *
   * Create is the one administrator write with no natural no-op: if it commits
   * and the response is lost, the caller's retry finds the username taken and
   * is told the creation FAILED — for an account that exists, holding a
   * credential the operator chose and now believes was never set. `setRoles`
   * and `setStatus` carry the same option for redelivered Telegram updates;
   * here the redeliverer is the browser's own retry policy.
   *
   * Optional rather than required so that a caller with no retry of its own —
   * the bootstrap CLI, a test — is not made to invent one.
   */
  idempotencyKey: z.string().min(8).max(255).optional(),
});
export type CreateAdminRequest = z.infer<typeof createAdminRequestSchema>;

export const setAdminStatusRequestSchema = z.object({
  status: z.enum(['ACTIVE', 'DISABLED']),
  reason: adminChangeReasonSchema,
});
export type SetAdminStatusRequest = z.infer<typeof setAdminStatusRequestSchema>;

export const setAdminRolesRequestSchema = z.object({
  roleKeys: z.array(z.string()),
  reason: adminChangeReasonSchema,
});
export type SetAdminRolesRequest = z.infer<typeof setAdminRolesRequestSchema>;

/**
 * Connect, replace or remove an administrator's Telegram binding.
 *
 * `null` removes it. The id is validated with `telegramUserIdSchema` — the one
 * definition of a Telegram numeric id this product has, shared with the
 * webhook that resolves identity from it and the installer that binds the
 * first owner — so a username, an `@handle` or a signed number is refused at
 * the wire, before the service refuses it again.
 *
 * This route exists because an installation can already hold an owner with no
 * binding (v0.2.5 created them that way), and the only other way to bind an
 * administrator, `/link`, has to be sent by an administrator who is already
 * bound. Without it the first Telegram administrator of such an installation
 * could only be made by editing the database.
 */
export const setAdminTelegramBindingRequestSchema = z.object({
  telegramUserId: telegramUserIdSchema.nullable(),
  reason: adminChangeReasonSchema,
});
export type SetAdminTelegramBindingRequest = z.infer<typeof setAdminTelegramBindingRequestSchema>;

export const adminListResponseSchema = z.object({ admins: z.array(adminSummarySchema) });
export type AdminListResponse = z.infer<typeof adminListResponseSchema>;

/**
 * A new password for an administrator who is NOT the caller.
 *
 * No `currentPassword`, and that is why the service refuses a caller who names
 * themselves: `changePasswordRequestSchema` above requires the current one, and
 * that proof of possession is the whole difference between changing your own
 * password and an operator resetting somebody else's. A route that accepted both
 * would let anybody holding `admins.edit` and a hijacked session replace their own
 * credential without knowing it.
 *
 * The same twelve-character floor as every other password this product accepts —
 * one definition, so an operator-set credential cannot be weaker than a
 * self-chosen one.
 */
export const resetAdminPasswordRequestSchema = z.object({
  newPassword: z.string().min(12).max(1024),
  reason: adminChangeReasonSchema,
  /**
   * Phase D2 review: the ACTING operator's own step-up. Setting somebody's password is
   * taking their account; holding `admins.edit` and a session must not be enough.
   */
  stepUp: stepUpSchema,
});
export type ResetAdminPasswordRequest = z.infer<typeof resetAdminPasswordRequestSchema>;

/**
 * What the reset did, which is two facts and not one.
 *
 * `sessionsRevoked` is reported because the operator's question after resetting a
 * compromised credential is "is that person still logged in", and a response that
 * said only "ok" would leave them guessing. It is the count the revocation
 * actually returned, never an assumption that there was one.
 */
export const resetAdminPasswordResponseSchema = z.object({
  admin: adminSummarySchema,
  sessionsRevoked: z.number().int().nonnegative(),
});
export type ResetAdminPasswordResponse = z.infer<typeof resetAdminPasswordResponseSchema>;

/**
 * One live session, as an operator may see it.
 *
 * Exactly the columns `admin_sessions` holds and nothing composed: no device
 * name, no browser, no location. The row records an IP and a user agent because
 * the request carried them, and both are nullable because a request may not; a
 * surface that rendered "Chrome on Windows in Tehran" would be inventing three
 * facts out of one header the client chose to send.
 *
 * There is no token, no token hash and no prefix of either. A session identifier
 * is here only so that a future single-session revocation has something to name,
 * and it is the row's id — never the credential.
 */
export const adminSessionSummarySchema = z.object({
  id: z.string(),
  issuedAt: z.string(),
  expiresAt: z.string(),
  /** NOT NULL on the row: every session is touched when it is created. */
  lastSeenAt: z.string(),
  ip: z.string().nullable(),
  userAgent: z.string().nullable(),
  /** True for the session making this request, so an operator can tell it apart. */
  current: z.boolean(),
});
export type AdminSessionSummary = z.infer<typeof adminSessionSummarySchema>;

export const adminSessionListResponseSchema = z.object({
  sessions: z.array(adminSessionSummarySchema),
});
export type AdminSessionListResponse = z.infer<typeof adminSessionListResponseSchema>;

/** Revoking every session an administrator holds. A reason, like every admin write. */
export const revokeAdminSessionsRequestSchema = z.object({ reason: adminChangeReasonSchema });
export type RevokeAdminSessionsRequest = z.infer<typeof revokeAdminSessionsRequestSchema>;

export const revokeAdminSessionsResponseSchema = z.object({
  revoked: z.number().int().nonnegative(),
});
export type RevokeAdminSessionsResponse = z.infer<typeof revokeAdminSessionsResponseSchema>;

export const roleSummarySchema = z.object({
  key: z.string(),
  name: z.string(),
  isSystem: z.boolean(),
  permissions: z.array(z.string()),
});
export type RoleSummary = z.infer<typeof roleSummarySchema>;

export const roleListResponseSchema = z.object({ roles: z.array(roleSummarySchema) });
export type RoleListResponse = z.infer<typeof roleListResponseSchema>;

/** Routes, relative to `API_PREFIX`. One place, so the client cannot guess. */
export const AUTH_ROUTES = {
  login: '/auth/login',
  logout: '/auth/logout',
  session: '/auth/session',
  password: '/auth/password',
  /** Phase 6B: redeem a «ورود به پنل» token on the hosted domain (`hostedEnterRedeemRequestSchema`). */
  enter: '/auth/enter',
} as const;

export const ADMIN_ROUTES = {
  list: '/admins',
  create: '/admins',
  status: (id: string) => `/admins/${id}/status`,
  roles: (id: string) => `/admins/${id}/roles`,
  telegram: (id: string) => `/admins/${id}/telegram`,
  password: (id: string) => `/admins/${id}/password`,
  sessions: (id: string) => `/admins/${id}/sessions`,
  revokeSessions: (id: string) => `/admins/${id}/sessions/revoke`,
  rolesCatalog: '/roles',
} as const;

// ---------------------------------------------------------------------------
// The control plane
// ---------------------------------------------------------------------------

/**
 * Timestamps cross this seam as ISO-8601 strings in UTC.
 *
 * JSON has no date type, so the alternative is a number whose unit nobody
 * states. The legacy log group mixes Jalali and Gregorian in one stream, which
 * is the same mistake one layer up: Jalali is a display concern and this is a
 * wire format.
 */
const isoTimestamp = z.iso.datetime().refine((v) => isStorableInstant(new Date(v)), {
  // `z.iso.datetime()` is a SHAPE check, not a range one. It accepts
  // `0000-01-01T00:00:00Z`, which parses, reaches the driver, and raises
  // `22008` — a 500 on a bad request, on the endpoint the round that guarded
  // the other two cited as already correct. The rule is `time.ts`'s, so all
  // three cursors now fail the same way for the same reason.
  message: 'Not an instant this API can store.',
});
const nullableIsoTimestamp = isoTimestamp.nullable();

export const resolvedSettingSchema = z.object({
  key: z.string(),
  value: z.unknown(),
  source: z.enum(SETTING_SOURCES),
  /**
   * The stored row's version, or null when there is genuinely no row.
   *
   * A row whose value no longer parses reports `source: 'DEFAULT'` — the
   * default is what is in force — but still reports ITS OWN version, because
   * that is what a caller must state to overwrite it. Reporting null there made
   * the key permanently unwritable: the write took its first-write branch, the
   * insert conflicted with the row that was there all along, and every reload
   * returned null again.
   */
  version: z.number().int().positive().nullable(),
  updatedAt: nullableIsoTimestamp,
  updatedByAdminId: z.string().nullable(),
  description: z.string(),
  /** What `0`, empty or absent means for THIS key. Returned with every read. */
  zeroMeaning: z.enum(ZERO_MEANINGS),
  mutability: z.enum(SETTING_MUTABILITIES),
  classification: z.enum(SETTING_CLASSIFICATIONS),
  configures: z.string().nullable(),
  /**
   * Whether anything in this release reads the value.
   *
   * On the wire so the admin can say "stored, and nothing consumes it yet"
   * without holding its own list of which keys those are — a list that would go
   * stale on the release a consumer lands, and go stale silently.
   */
  consumer: z.enum(SETTING_CONSUMERS),
  /**
   * A row exists whose value no longer parses against its declaration, so the
   * default is in force. A surface should say so rather than present the
   * default as a deliberate choice, and submitting a valid value repairs it.
   */
  storedValueInvalid: z.boolean(),
});
export type ResolvedSettingResponse = z.infer<typeof resolvedSettingSchema>;

export const settingListResponseSchema = z.object({ settings: z.array(resolvedSettingSchema) });
export type SettingListResponse = z.infer<typeof settingListResponseSchema>;

export const setSettingRequestSchema = z.object({
  value: z.unknown(),
  /**
   * The version the caller read. Required, and null means "I read this as
   * unset". An optional expectation becomes an omitted one, and an omitted one
   * is last-writer-wins with extra steps.
   */
  expectedVersion: z.number().int().positive().nullable(),
  idempotencyKey: z.string().min(8).max(255),
});
export type SetSettingRequest = z.infer<typeof setSettingRequestSchema>;

/**
 * What a setting write answers with.
 *
 * The persisted row AND whether it changed anything. `docs/conventions.md`
 * requires that a no-op says it was a no-op: three unrelated legacy subsystems
 * report success for writes that touched nothing, and one of them answered
 * "✅ updated" three times in a row while a product stayed broken
 * (SOURCE_BUG-002). A response that cannot express "nothing changed" cannot
 * comply with that rule however carefully the service computes it.
 */
export const settingWriteResponseSchema = z.object({
  setting: resolvedSettingSchema,
  changed: z.boolean(),
});
export type SettingWriteResponse = z.infer<typeof settingWriteResponseSchema>;

/**
 * Track 3 §2: one PANEL-scoped setting (`settingScope(key) === 'PANEL'`) as one panel holds
 * it. The tenant setting's shape with the panel named and the source narrowed to the two a
 * panel key can have — the registry default, or a row for this panel. The same version
 * rule: a row whose value no longer parses reports `DEFAULT` with ITS OWN version.
 */
export const resolvedPanelSettingSchema = resolvedSettingSchema.extend({
  panelId: z.string(),
  source: z.enum(PANEL_SETTING_SOURCES),
});
export type ResolvedPanelSettingResponse = z.infer<typeof resolvedPanelSettingSchema>;

export const panelSettingListResponseSchema = z.object({
  settings: z.array(resolvedPanelSettingSchema),
});
export type PanelSettingListResponse = z.infer<typeof panelSettingListResponseSchema>;

/** The request is the tenant setting's: a value, the version read, and a key. */
export const setPanelSettingRequestSchema = setSettingRequestSchema;
export type SetPanelSettingRequest = z.infer<typeof setPanelSettingRequestSchema>;

export const panelSettingWriteResponseSchema = z.object({
  setting: resolvedPanelSettingSchema,
  changed: z.boolean(),
});
export type PanelSettingWriteResponse = z.infer<typeof panelSettingWriteResponseSchema>;

export const featureFlagSchema = z.object({
  key: z.string(),
  enabled: z.boolean(),
  source: z.enum(FEATURE_FLAG_SOURCES),
  version: z.number().int().positive().nullable(),
  updatedAt: nullableIsoTimestamp,
  updatedByAdminId: z.string().nullable(),
  reason: z.string().nullable(),
  description: z.string(),
  /**
   * How far a toggle reaches. Descriptive: since WP-A2 no toggle is refused for want of a
   * typed key or a reason (ADR-0019, "Amended by WP-A2").
   */
  blastRadius: z.enum(FLAG_BLAST_RADII),
  /**
   * The settings this flag governs, each marked inert when the flag is off.
   *
   * Travelling together is the point: in the legacy system the flag and its
   * threshold sit on different screens, and the flag being off silently makes
   * the value do nothing (CBR-007, GSR-008).
   */
  configuration: z.array(resolvedSettingSchema.extend({ inert: z.boolean() })),
});
export type FeatureFlagResponse = z.infer<typeof featureFlagSchema>;

/**
 * `total` (R11 A1): how many flags the server holds for the tenant — the figure a counted pager
 * may print (the list is not cursor-paged, so a page cannot count its own rows). Optional on the
 * wire so an older server's answer still parses; a client draws no «of N» without it.
 */
export const featureFlagListResponseSchema = z.object({
  flags: z.array(featureFlagSchema),
  total: z.number().int().nonnegative().optional(),
});
export type FeatureFlagListResponse = z.infer<typeof featureFlagListResponseSchema>;

export const featureFlagWriteResponseSchema = z.object({
  flag: featureFlagSchema,
  changed: z.boolean(),
});
export type FeatureFlagWriteResponse = z.infer<typeof featureFlagWriteResponseSchema>;

export const setFeatureFlagRequestSchema = z.object({
  enabled: z.boolean(),
  expectedVersion: z.number().int().positive().nullable(),
  idempotencyKey: z.string().min(8).max(255),
  /**
   * The flag's own key, typed by the operator. RETIRED by WP-A2: no toggle asks for it
   * and the server ignores it. Still accepted, so a client built before the change keeps
   * working rather than failing on an unknown field.
   */
  confirmKey: z.string().optional(),
  /**
   * An optional note for the audit row. WP-A2 removed it from the ordinary toggle; the
   * audit row records actor, time and action whether or not one is given. Trimmed, and a
   * blank one is no reason at all rather than a refusal.
   */
  reason: z.string().trim().max(500).optional(),
});
export type SetFeatureFlagRequest = z.infer<typeof setFeatureFlagRequestSchema>;

export const placeholderSchema = z.object({
  token: z.string(),
  type: z.enum(PLACEHOLDER_TYPES),
  description: z.string(),
  required: z.boolean(),
  repeatable: z.boolean(),
});

export const templateViewSchema = z.object({
  key: z.string(),
  locale: z.string(),
  description: z.string(),
  format: z.enum(TEMPLATE_FORMATS),
  placeholders: z.array(placeholderSchema),
  maxLength: z.number().int().positive(),
  /** The body in force — what a customer would actually receive. */
  body: z.string(),
  /**
   * The tenant's RAW override, if stored, whether or not it is applied.
   * This is what the edit field is populated from. Never a rendered string.
   */
  overrideBody: z.string().nullable(),
  defaultBody: z.string(),
  source: z.enum(['DEFAULT', 'TENANT']),
  overrideSuppressed: z.boolean(),
  version: z.number().int().positive().nullable(),
  revision: z.number().int().positive().nullable(),
  updatedAt: nullableIsoTimestamp,
  updatedByAdminId: z.string().nullable(),
});
export type TemplateViewResponse = z.infer<typeof templateViewSchema>;

/**
 * `total` (R11 A1): how many texts the server holds for the tenant — the figure the counted pager
 * prints («1–10 of 732»). The catalogue is returned whole, so a client could count it, but the
 * Web Admin states only totals the server sent. Optional so an older server's answer still parses.
 */
export const templateListResponseSchema = z.object({
  templates: z.array(templateViewSchema),
  total: z.number().int().nonnegative().optional(),
});
export type TemplateListResponse = z.infer<typeof templateListResponseSchema>;

/**
 * What a template write answers with.
 *
 * The same rule as a setting write: the persisted view, the revision it
 * produced, and whether anything actually changed. Re-saving an identical body
 * is a no-op and says so, rather than answering "saved" and writing a duplicate
 * revision.
 */
export const templateWriteResponseSchema = z.object({
  template: templateViewSchema,
  revision: z.number().int().positive(),
  changed: z.boolean(),
});
export type TemplateWriteResponse = z.infer<typeof templateWriteResponseSchema>;

export const setTemplateRequestSchema = z.object({
  body: z.string().min(1),
  expectedVersion: z.number().int().positive().nullable(),
  /**
   * The revision the caller read, alongside the version.
   *
   * BOTH, because a version alone does not identify a row here. A revert
   * DELETES the override, and the next save inserts a fresh row at version 1 —
   * so an administrator holding a stale version 1 could state it, match the new
   * row's version 1, and silently overwrite work done after the revert. The
   * version check was doing exactly what it was written to do and could not
   * see the difference.
   *
   * `revision` cannot restart: it is `max(template_revisions.revision) + 1`
   * over an append-only table that the revert does not touch, and the revert is
   * itself a revision. Carrying it makes the expectation name a point in the
   * key's history rather than a position in one row's lifetime.
   */
  expectedRevision: z.number().int().positive().nullable(),
  idempotencyKey: z.string().min(8).max(255),
});
export type SetTemplateRequest = z.infer<typeof setTemplateRequestSchema>;

export const revertTemplateRequestSchema = z.object({
  expectedVersion: z.number().int().positive(),
  /** See `setTemplateRequestSchema.expectedRevision`. */
  expectedRevision: z.number().int().positive(),
  idempotencyKey: z.string().min(8).max(255),
});
export type RevertTemplateRequest = z.infer<typeof revertTemplateRequestSchema>;

export const previewTemplateRequestSchema = z.object({
  /** The body on screen, so a preview shows what is being edited. */
  body: z.string(),
  /**
   * Sample values supplied by the caller, never taken from their own account.
   *
   * TEXT, because a preview form is text fields, and coerced server-side to
   * each placeholder's declared type by `coerceTemplateValues`. Accepting
   * `string | number` here instead made a `NUMBER` placeholder rejected on
   * every attempt from the admin screen and made `DATETIME` and `MONEY` ones
   * impossible to supply at all: the field could only send a string, and the
   * validator only accepted a `Date` or a `Money`.
   */
  values: z
    .record(
      z.string().max(200),
      // BOUNDED. The values reach `coerceTemplateValues`, and an unbounded one
      // was a way for any `templates.view` holder to hand the server a
      // megabyte to parse as a number.
      z.string().max(1_000),
    )
    .optional(),
});
export type PreviewTemplateRequest = z.infer<typeof previewTemplateRequestSchema>;

export const previewTemplateResponseSchema = z.object({
  rendered: z.string(),
  unresolved: z.array(z.string()),
});
export type PreviewTemplateResponse = z.infer<typeof previewTemplateResponseSchema>;

export const templateRevisionSchema = z.object({
  revision: z.number().int().positive(),
  action: z.enum(TEMPLATE_REVISION_ACTIONS),
  /** The body a SET stored. Null for a REVERT, which stores none. */
  body: z.string().nullable(),
  createdAt: isoTimestamp,
  createdByAdminId: z.string().nullable(),
});
export type TemplateRevisionResponse = z.infer<typeof templateRevisionSchema>;

export const templateRevisionListResponseSchema = z.object({
  revisions: z.array(templateRevisionSchema),
});
export type TemplateRevisionListResponse = z.infer<typeof templateRevisionListResponseSchema>;

export const operationalEventSchema = z.object({
  id: z.string(),
  code: z.string(),
  severity: z.enum(OPERATIONAL_SEVERITIES),
  message: z.string(),
  context: z.record(z.string(), z.unknown()).nullable(),
  occurrenceCount: z.number().int().positive(),
  firstSeenAt: isoTimestamp,
  lastSeenAt: isoTimestamp,
  correlationId: z.string().nullable(),
  recoversCode: z.string().nullable(),
  /** Set when the condition cleared. The row is never removed either way. */
  resolvedAt: nullableIsoTimestamp,
  resolvedByEventId: z.string().nullable(),
});
export type OperationalEventResponse = z.infer<typeof operationalEventSchema>;

export const operationalEventListResponseSchema = z.object({
  events: z.array(operationalEventSchema),
  /**
   * The cursor for the next (older) page, or `null` on the last one.
   *
   * Returned by the server, which is the only party that can know. A surface
   * comparing `rows.length` against the size it asked for cannot tell a full
   * last page from a full page with more behind it, so it offers an "older"
   * page that does not exist and the operator lands on the empty state — a
   * false "no open alerts" in the subsystem whose stated rule is that silence
   * is the one outcome it may not produce.
   *
   * It carries `(first_seen_at, id)` — the IMMUTABLE pair — and the list is
   * ordered by it, `DESC` on both. Not `last_seen_at`: every repeat occurrence
   * of a deduped condition rewrites that, so a row below the cursor that
   * recurred jumped above it and appeared on no later page. `lastSeenAt` above
   * is still the latest occurrence and is what the screen displays; it is
   * metadata, not a traversal key.
   *
   * So this list is ordered by when a condition FIRST appeared. A
   * most-recently-active ordering is a different view with its own pagination
   * semantics for a mutable key, and is deliberately not bought by weakening
   * this one.
   */
  nextCursor: z.object({ at: isoTimestamp, id: z.string() }).nullable(),
});
export type OperationalEventListResponse = z.infer<typeof operationalEventListResponseSchema>;

export const notificationSchema = z.object({
  id: z.string(),
  kind: z.enum(NOTIFICATION_KINDS),
  status: z.enum(NOTIFICATION_STATUSES),
  templateKey: z.string(),
  attemptCount: z.number().int().nonnegative(),
  maxAttempts: z.number().int().positive(),
  createdAt: isoTimestamp,
  lastAttemptAt: nullableIsoTimestamp,
  completedAt: nullableIsoTimestamp,
  correlationId: z.string().nullable(),
});
export type NotificationResponse = z.infer<typeof notificationSchema>;

export const notificationListResponseSchema = z.object({
  notifications: z.array(notificationSchema),
  /**
   * The cursor for the next (older) page, or `null` on the last one.
   *
   * Returned rather than derived by the caller, so a surface cannot tell a
   * full page from the last one by guessing at the page size — the mistake
   * that had the alerts pager offering an "older" page that did not exist.
   */
  nextCursor: z.object({ at: isoTimestamp, id: z.string() }).nullable(),
  /** Every message of this shop, by status: not of the page, and not of the status asked for. */
  totals: z
    .record(z.enum(NOTIFICATION_STATUSES), z.number().int().nonnegative())
    .nullable()
    .default(null),
});
/**
 * The bounded page size a notification list accepts.
 *
 * A schema rather than `Number(query.limit)` followed by a clamp. The clamp
 * carried `NaN` straight through — `Math.min(Math.max(NaN, 1), 200)` is `NaN` —
 * and into the SQL `LIMIT`, where it surfaced as an internal error rather than
 * a bad request. Fractional, infinite, zero and negative spellings were
 * silently rewritten rather than refused, so a caller could not tell a
 * misspelled request from an honoured one.
 */
export const notificationListQuerySchema = z
  .object({
    limit: z.coerce.number().int().positive().max(200).optional(),
    status: z.enum(NOTIFICATION_STATUSES).optional(),
    /**
     * The keyset cursor: the `createdAt` of the oldest intent already shown,
     * and its id.
     *
     * BOTH, because `created_at` is not unique — a `Clock.now()` is captured
     * once per transaction, so several intents share one microsecond — and a
     * strict comparison on the timestamp alone skips the rest of a group that
     * straddles a page boundary. Those rows then appear on no page at all,
     * which is the defect the operational log had to fix for the same reason.
     *
     * Before this existed, the repository accepted `before` and the controller
     * never parsed it, so the newest page was the ONLY page: past fifty intents
     * the older ones were unreachable from the Web Admin unless their UUID was
     * already known.
     */
    before: isoTimestamp.optional(),
    /**
     * Validated as an ID, not as any string under 64 characters.
     *
     * `beforeId=oops` used to reach the repository, which compares it against a
     * PostgreSQL `uuid` column — so a malformed cursor became a driver error and
     * a 500 where the caller had sent a bad query parameter and deserved a 400.
     */
    beforeId: uuidV7Schema.optional(),
  })
  .refine((query) => (query.before === undefined) === (query.beforeId === undefined), {
    // BOTH halves or neither. A timestamp without its tie-break is the cursor
    // bug this pair exists to avoid, and the controller silently dropped a
    // lone half and answered 200 with the NEWEST page — so a paging client
    // whose cursor was truncated looped on page one instead of being told.
    message: 'before and beforeId must be supplied together.',
    path: ['beforeId'],
  });

/**
 * The page size a notification list uses when the caller names none.
 *
 * Shared, because the controller has to know the size it asked for in order to
 * decide whether `nextCursor` is set, and the service applies the same default
 * when it clamps. Two spellings of "50" would make the pager offer a page that
 * is not there, or hide one that is.
 */
export const NOTIFICATION_PAGE_DEFAULT = 50;
export type NotificationListQuery = z.infer<typeof notificationListQuerySchema>;

export type NotificationListResponse = z.infer<typeof notificationListResponseSchema>;

export const deliveryAttemptSchema = z.object({
  attemptNumber: z.number().int().positive(),
  transport: z.enum(NOTIFICATION_TRANSPORTS),
  outcome: z.enum(DELIVERY_OUTCOMES),
  startedAt: isoTimestamp,
  finishedAt: isoTimestamp,
  errorCode: z.string().nullable(),
  errorMessage: z.string().nullable(),
  retryAfterMs: z.number().int().nonnegative().nullable(),
});
export type DeliveryAttemptResponse = z.infer<typeof deliveryAttemptSchema>;

/**
 * A claim that was handed back without ever reaching the transport.
 *
 * The counterpart to a delivery attempt: an attempt row says what happened on
 * the wire, and one of these says that on this number nothing did. Together
 * they are what the intent's `attemptCount` is made of, so an operator reading
 * a history where the two disagree in number can see why.
 *
 * `reason` is a machine code, never a sentence — `tenant.not_active` for a
 * claim returned because the installation was stopped mid-batch, and
 * `sweep.withdrawn` for the one case that reads strangely without it: the
 * exhaustion sweep's own FAILED_PERMANENT row, retired when a hand-back showed
 * the intent had never actually spent its attempts. Without this array that row
 * is an ordinary permanent failure sitting in the history of an intent that is
 * somehow PENDING again.
 */
export const releasedClaimSchema = z.object({
  attemptNumber: z.number().int().positive(),
  releasedAt: isoTimestamp,
  reason: z.string(),
});
export type ReleasedClaimResponse = z.infer<typeof releasedClaimSchema>;

/**
 * One intent and everything that happened to it.
 *
 * The two halves are returned together and stay distinguishable, which is the
 * question the legacy system cannot answer about its own notification report
 * (UNK-LGR-015). `releasedClaims` is the third: the claims that were issued and
 * given back, which is the only thing that explains an `attemptCount` larger
 * than the attempt list under it.
 */
export const notificationDetailResponseSchema = z.object({
  notification: notificationSchema,
  attempts: z.array(deliveryAttemptSchema),
  releasedClaims: z.array(releasedClaimSchema),
});
export type NotificationDetailResponse = z.infer<typeof notificationDetailResponseSchema>;

/**
 * The test-send request.
 *
 * It carries an idempotency key because it is a state-changing command and
 * every one of those takes one — a double-clicked button, a browser retry or a
 * proxy replay must not produce two messages and two audit rows. That is a
 * different mechanism from the intent's dedupe key, which answers a different
 * question: each test IS its own question, so two deliberate tests are two
 * intents.
 */
export const sendTestNotificationRequestSchema = z.object({
  idempotencyKey: z.string().min(8).max(255),
  /**
   * Which destination to test (WP18, Codex review of #82). `OPERATIONS`, the default, is
   * the operations topic. `PAYMENTS` is where the financial log goes: the payments topic
   * when one is set, the operations topic otherwise. A payments topic that cannot be
   * tested is one discovered to be wrong on the first financial event, after its bounded
   * attempts are spent.
   */
  target: z.enum(['OPERATIONS', 'PAYMENTS']).optional(),
});
export type SendTestNotificationRequest = z.infer<typeof sendTestNotificationRequestSchema>;

/**
 * What a test send answers with.
 *
 * The intent, its REAL attempts, its returned claims, and whether this call
 * created anything. Answering with the detail shape and a hard-coded empty
 * attempt list said "nothing has been tried yet" for a replay of a key whose
 * message had already failed twice — a screen reporting a state the database
 * does not hold, which is the legacy pattern this module exists to end. A
 * replay whose claims were handed back has the same gap, so the same three
 * fields answer here as on the detail route.
 */
export const sendTestNotificationResponseSchema = z.object({
  notification: notificationSchema,
  attempts: z.array(deliveryAttemptSchema),
  releasedClaims: z.array(releasedClaimSchema),
  /** False when this call replayed an earlier one rather than queueing anything. */
  created: z.boolean(),
  replayed: z.boolean(),
});
export type SendTestNotificationResponse = z.infer<typeof sendTestNotificationResponseSchema>;

export const CONTROL_ROUTES = {
  settings: '/settings',
  setting: (key: string) => `/settings/${encodeURIComponent(key)}`,
  features: '/features',
  feature: (key: string) => `/features/${encodeURIComponent(key)}`,
  templates: '/templates',
  template: (key: string) => `/templates/${encodeURIComponent(key)}`,
  templateRevert: (key: string) => `/templates/${encodeURIComponent(key)}/revert`,
  templatePreview: (key: string) => `/templates/${encodeURIComponent(key)}/preview`,
  templateRevisions: (key: string) => `/templates/${encodeURIComponent(key)}/revisions`,
  opsLog: '/ops-log',
  notifications: '/notifications',
  notification: (id: string) => `/notifications/${encodeURIComponent(id)}`,
  notificationTest: '/notifications/test',
  /** Readiness with dependency detail. Authenticated; see the schema. */
  systemReadiness: '/system/readiness',
  /** What the background panel monitor is configured to do. Read-only. */
  systemMonitor: '/system/monitor',
  /** Outbox backlog and stuck provisioning operations. Read-only; `opslog.view`. */
  systemDiagnostics: '/system/diagnostics',
} as const;

// ---------------------------------------------------------------------------
// Panels
// ---------------------------------------------------------------------------

/**
 * The panel seam.
 *
 * The single most important thing about these schemas is what is NOT in them.
 * There is no credential field on any response — not the value, not a masked
 * form of it, not the ciphertext, not the key id. The legacy web admin rendered
 * a panel's stored password as readable text on its detail page (WEB-BR-007);
 * an operator there could read every panel credential by visiting a page.
 *
 * A masked placeholder would be worse than the omission it pretends to be. An
 * edit form populated with `********` submits `********` back, and the panel
 * password becomes eight asterisks — so the shape below reports only WHETHER a
 * credential is configured and when it was last replaced.
 */
export const panelCredentialStateSchema = z.object({
  configured: z.boolean(),
  /** Null when never set. Not a value, and not derivable into one. */
  lastReplacedAt: nullableIsoTimestamp,
});
export type PanelCredentialState = z.infer<typeof panelCredentialStateSchema>;

export const panelHealthSchema = z.object({
  state: z.enum(PANEL_HEALTH_VIEWS),
  checkedAt: nullableIsoTimestamp,
  latencyMs: z.number().int().nonnegative().nullable(),
  /** The normalized failure, never a provider message. Null when healthy. */
  failure: z.enum(PROVIDER_FAILURE_KINDS).nullable(),
  /** The upstream status, when there was one. A number discloses nothing. */
  status: z.number().int().nullable(),
  providerVersion: z.string().nullable(),
  lastHealthyAt: nullableIsoTimestamp,
  /**
   * Consecutive probes that concluded an UNUSABLE state (`UNREACHABLE`,
   * `AUTH_FAILED`), as `panel_health.unusable_streak` stores it; zero when the
   * latest probe was usable and null when the panel has never been probed.
   *
   * The failure streak an operator reads, and the same number the sales gate
   * compares with `PANEL_UNHEALTHY_AFTER_FAILURES` — never a count re-derived
   * from a history this installation does not keep.
   */
  unusableStreak: z.number().int().nonnegative().nullable(),
  /**
   * v0.9.5 PR-3: the optional capabilities the latest probe ANNOUNCED (the custom
   * bridge's `capabilities: ["files"]`). Empty when it announced none, failed, or never
   * ran. Read with `panelOffersCapability`, never on its own. Defaults to empty when
   * absent (an older server), which announces nothing — the strict reading.
   */
  announcedCapabilities: z.array(z.enum(PROVIDER_ANNOUNCEABLE_CAPABILITIES)).default([]),
  /**
   * Whether the result is old enough that an operator should not act on it.
   *
   * Computed server-side against one constant rather than sent as a threshold
   * for each client to apply differently — the legacy statistics screen counts
   * CONFIGURED panels and calls them "connected" (RSV2-BR-021), which is the
   * same class of mistake: a surface deciding for itself what a number means.
   */
  stale: z.boolean(),
});
export type PanelHealthResponse = z.infer<typeof panelHealthSchema>;

/**
 * A panel's occupancy, as the API states it.
 *
 * `services` and `reservations` are kept apart rather than summed away because
 * they resolve differently: a service leaves only when it is terminated, a
 * reservation leaves on its own when its order is paid, cancelled or expires.
 * `used` is nevertheless returned rather than left to the client to add, so no
 * surface gets its own opinion about what counts.
 */
export const panelCapacitySchema = z.object({
  /** The operator's cap, or null for no limit. Never zero: `DISABLED` says that. */
  maxServices: z.number().int().positive().nullable(),
  /** Services on this panel that occupy a slot — everything but TERMINATED. */
  services: z.number().int().nonnegative(),
  /** Slots held for an order that has neither settled nor lapsed. */
  reservations: z.number().int().nonnegative(),
  used: z.number().int().nonnegative(),
  /** `maxServices - used`, floored at zero; null when there is no cap. */
  available: z.number().int().nonnegative().nullable(),
});
export type PanelCapacityResponse = z.infer<typeof panelCapacitySchema>;

/**
 * Which names a panel will accept for the services sold onto it.
 *
 * Returned in full, like `activation` beside it and for the same reason: a policy an
 * operator can set and cannot read is the legacy write-only settings screen this
 * product exists to replace, where "the only way to read a price is to overwrite it".
 * None of these fields is a secret — the customer is shown the rule before they type.
 *
 * `prefix` and `template` are null unless the saved `strategy` uses them. Null is a
 * real state here and not an absence: it says this panel's generator takes no
 * configuration, which is true of `RANDOM` and `TELEGRAM_ID_RANDOM`.
 */
export const panelUsernamePolicySchema = z.object({
  /** Whether a customer may type their own name. */
  allowCustom: z.boolean(),
  /** Whether the installation may generate one. */
  allowAutomatic: z.boolean(),
  /** Which of the four presets generates it. */
  strategy: z.enum(USERNAME_STRATEGIES),
  /** The `PREFIX_RANDOM` prefix, or null under any other strategy. */
  prefix: z.string().nullable(),
  /** The `CUSTOM_TEMPLATE` template, or null under any other strategy. */
  template: z.string().nullable(),
});
export type PanelUsernamePolicyResponse = z.infer<typeof panelUsernamePolicySchema>;

/**
 * THREE STATES, SAID SEPARATELY, BECAUSE THEY ARE THREE QUESTIONS.
 *
 * A panel read used to answer two of them — `health` said whether the address
 * and credentials reach something, `capacity` said whether there is room — and a
 * screen that showed both green was read as "ready to sell". It was not. Order
 * `01a0c54b` on v0.2.8 was taken by a panel that was ACTIVE, HEALTHY and had
 * free capacity, and that had no Marzban activation configured at all: the
 * customer paid, waited seven minutes and was refunded.
 *
 * So the response now says all three, and never lets one stand in for another:
 *
 *   - `health` (beside this): can we reach it and authenticate?
 *   - `activationComplete` / `missingActivationFields`: is the provider
 *     configuration complete for THIS provider's schema?
 *   - `sellable` / `reason`: may a customer be charged for a new account on it?
 *
 * `sellable` is the one a surface may gate a sale on, and the other two exist so
 * that a `false` is actionable rather than merely disappointing. A panel is not
 * described as unhealthy when what is missing is an inbound tag.
 */
export const panelSellabilitySchema = z.object({
  /**
   * The server's verdict, from the ONE evaluator with four callers.
   *
   * Advisory in exactly the sense `PanelSalesGate` already documents: a read is
   * a snapshot, and confirmation re-decides under the panel's lock while
   * settlement re-decides again. A surface uses this to avoid offering something
   * that will be refused; nothing hangs on it.
   */
  sellable: z.boolean(),
  /** Null exactly when `sellable`. The first reason, in the evaluator's order. */
  reason: z.enum(PANEL_INELIGIBILITY_REASONS).nullable(),
  /**
   * Whether the stored `activation` parses against this provider's schema.
   *
   * Reported even when the panel is unsellable for some other reason, because an
   * operator fixing a disabled panel needs to know whether enabling it will be
   * enough. A single `reason` can only name one thing at a time.
   */
  activationComplete: z.boolean(),
  /**
   * The field paths the schema rejected, as the schema names them — never a
   * provider default invented here.
   *
   * Paths rather than a sentence, so the Web Admin can point at the input that
   * is wrong instead of printing a paragraph. Empty when `activationComplete`.
   */
  missingActivationFields: z.array(z.string()),
  /**
   * Whether a probe ever concluded something usable against the panel's CURRENT
   * identity.
   *
   * Not "recently" — see `UNVALIDATED` in `PANEL_INELIGIBILITY_REASONS` for why
   * freshness is deliberately not part of this.
   */
  connectionValidated: z.boolean(),
});
export type PanelSellability = z.infer<typeof panelSellabilitySchema>;

/**
 * Whether the operator has drained this panel (Phase C2).
 *
 * Its own field and not a `status`: a drained panel is `ACTIVE`, monitored, and
 * operable for every service already on it. `DRAINING` in the sellability reason
 * is what drain does to a sale; this is the fact itself, with who-and-why
 * available from the audit row and the why repeated here while it lasts.
 */
export const panelDrainSchema = z.object({
  draining: z.boolean(),
  /** When the current drain began. Null when not draining. */
  since: nullableIsoTimestamp,
  /** The operator's reason for the current drain. Null when not draining. */
  reason: z.string().nullable(),
});
export type PanelDrainResponse = z.infer<typeof panelDrainSchema>;

export const panelSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  providerType: z.enum(PROVIDER_TYPES),
  providerName: z.string(),
  baseUrl: z.string(),
  status: z.enum(PANEL_STATUSES),
  /**
   * Declared by the adapter's descriptor, never discovered and never stored.
   *
   * A capability read from a row is a capability that can be stale, and a stale
   * one is how an installation tries an operation the panel cannot do — or
   * refuses one it can. The descriptor is code, so it is right by construction.
   */
  capabilities: z.array(z.enum(PROVIDER_CAPABILITIES)),
  credentials: z.object({
    username: panelCredentialStateSchema,
    password: panelCredentialStateSchema,
    apiToken: panelCredentialStateSchema,
  }),
  /**
   * The stored provider configuration, returned IN FULL. Not a credential.
   *
   * `docs/conventions.md` requires a setting surface to return its current value:
   * "the only way to read a price is to overwrite it" is the legacy defect it names,
   * and this field decides where every customer's subscription link points. Writing it
   * without being able to read it meant an operator could change
   * `subscriptionDomain` to a host they chose and nothing in the system could say what
   * it had been, what it became, or what it is now — the audit records the FIELD NAMES,
   * on the stated ground that the panel read answers the rest, which was only true once
   * this field existed.
   *
   * Null when unset, which is a real and common state: a panel is connectable and
   * probeable before anybody has told it which inbound to sell from.
   *
   * It sits beside `credentials` and is shaped nothing like it, deliberately. A
   * credential leaves as three timestamps and never a value; this leaves as the value,
   * because a subscription domain and an inbound number are configuration an operator
   * copies off the panel they already administer.
   */
  activation: z.record(z.string(), z.unknown()).nullable(),
  health: panelHealthSchema,
  /**
   * How full this panel is, and how full it is allowed to get.
   *
   * Four numbers, because one would not answer the question an operator is
   * actually asking. "Used 8 of 8" does not say whether raising the cap is the
   * remedy or whether six of those eight are holds that will lapse in an hour,
   * and an operator who cannot tell those apart terminates a customer's service
   * to make room that was about to free itself.
   *
   * `available` is computed by the server and floored at zero. A cap lowered
   * below current usage is explicitly allowed — it refuses new sales and
   * terminates nothing — so the arithmetic is legitimately negative for a while,
   * and a screen reading "-3 available" is indistinguishable from a broken
   * counter. The honest number of slots left is none.
   */
  capacity: panelCapacitySchema,
  /** Which names this panel accepts. See `panelUsernamePolicySchema`. */
  usernamePolicy: panelUsernamePolicySchema,
  /** Whether this panel may be sold onto, and if not, what to fix. */
  sellability: panelSellabilitySchema,
  /** Whether the operator has stopped new allocations here. See `panelDrainSchema`. */
  drain: panelDrainSchema,
  /**
   * Phase C3: the balancing group this panel belongs to, or null for none. A panel in no
   * group is only ever sold onto through the products bound to it.
   */
  balancingGroup: z.string().nullable(),
  /**
   * R11 A4: «فقط فایل، بدون لینک ساب». When true, the subscription link of a service on this
   * panel is never shown to its customer (the bot, «سرویس‌های من», the mini app): they get the
   * connection files only. Possible only on a panel whose provider hands over files; false
   * everywhere else and by default.
   */
  filesOnlyDelivery: z.boolean(),
  /**
   * R11 A4: «نوع بارکد» — which QR a customer of this panel is shown (RickPanel only; SUB_LINK
   * everywhere else) and how often a sing-box profile refreshes itself, in minutes.
   */
  qrKind: z.enum(PANEL_QR_KINDS),
  singboxIntervalMinutes: z.number().int(),
  /** «نام پروفایل در sing-box»: DEFAULT, USERNAME or CUSTOM, and the owner's text for CUSTOM. */
  singboxNameMode: z.enum(SINGBOX_NAME_MODES),
  singboxNameCustom: z.string().nullable(),
  /** Set while the panel is deleted and recoverable. */
  deletedAt: isoTimestamp.nullable().default(null),
  createdAt: isoTimestamp,
  updatedAt: isoTimestamp,
});
export type PanelSummaryResponse = z.infer<typeof panelSummarySchema>;

/**
 * Which side of the archive to list.
 *
 * `exclude` is the working fleet and the default — an archived panel is retired
 * and does not belong in the list an operator scans every day.
 *
 * `only` exists because "not in the list" turned out to mean "gone". Archiving
 * removed a panel from the ONE browser the Web Admin has, so the Restore
 * control on its detail page was reachable only by an operator who had kept the
 * UUID. A lifecycle with an exit and no way back to the door is a dead end, and
 * the server could already answer the question.
 *
 * Deliberately two values rather than an `includeArchived` boolean: mixing
 * retired panels into the live list is a different, worse answer to a different
 * question, and it is the one an operator looking for something to restore
 * would have to filter by eye.
 */
/** `deleted`: the recoverable deletions, which neither other list shows. */
export const PANEL_LIST_ARCHIVED_MODES = ['exclude', 'only', 'deleted'] as const;
export type PanelListArchivedMode = (typeof PANEL_LIST_ARCHIVED_MODES)[number];

/**
 * The panel page, and the ONE place that says what an unreadable cursor does.
 *
 * A cursor this server cannot decode is a **400**. It never restarts the
 * traversal.
 *
 *   - absent  → the first page
 *   - valid   → the next page
 *   - anything else → 400, never a successful-looking answer
 *
 * TWO codes, because there are two bounds and saying there is one was not
 * true: a cursor longer than the `max(512)` below is `request.invalid` from
 * this schema, and everything that reaches the decoder is
 * `control.invalid_value`. Both are 400s a client can act on, and both are
 * asserted separately in `panels-http.test.ts` so the two cannot swap
 * unnoticed. The length bound lives HERE and only here — the decoder used to
 * carry a second copy of it, which could not fire and whose comment described
 * a path that no longer existed.
 *
 * This is the house rule for every cursor in this API, and `/ops-log` and
 * `/notifications` have always followed it. Panels did not: `decodeCursor`
 * returned `null` for anything unreadable, a null cursor dropped the keyset
 * predicate, and the endpoint answered 200 with page ONE. A client that
 * truncated or invented a cursor looped on the first page for ever and was
 * never told — while the Web Admin's own client docblock promised a 400 that
 * had never existed. Two defensible rules described in three places that
 * disagreed, resolved by the owner in favour of refusing.
 *
 * The old argument for restarting — that refusing a legal-but-unknown id would
 * "restart the traversal for ever rather than fail it" — is inverted
 * deliberately. Failing loudly once is strictly better than looping silently,
 * because the loop is invisible to everyone including the operator watching it.
 *
 * The list used to return every live panel of the tenant with both child rows
 * joined, so one request materialised the whole collection, sorted it and
 * serialised it on the event loop. At the stated target of tens of thousands of
 * panels that is a request any administrator can repeat. `nextCursor` is null
 * on the last page and opaque on purpose — a caller that parsed it would be
 * depending on an ordering this API has not promised.
 */
export const panelListQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(PANEL_PAGE_MAX).optional(),
  cursor: z.string().max(512).optional(),
  archived: z.enum(PANEL_LIST_ARCHIVED_MODES).optional(),
});
export type PanelListQuery = z.infer<typeof panelListQuerySchema>;

export const panelListResponseSchema = z.object({
  panels: z.array(panelSummarySchema),
  nextCursor: z.string().nullable(),
});
export type PanelListResponse = z.infer<typeof panelListResponseSchema>;

export const panelResponseSchema = z.object({ panel: panelSummarySchema });
export type PanelResponse = z.infer<typeof panelResponseSchema>;

const panelNameSchema = z.string().trim().min(PANEL_NAME_MIN_LENGTH).max(PANEL_NAME_MAX_LENGTH);

const panelBaseUrlSchema = z.string().trim().min(1).max(PANEL_BASE_URL_MAX_LENGTH);

/**
 * The credential half of a write.
 *
 * ABSENT and NULL mean different things, and that difference is the whole
 * reason this is a separate shape. Absent means "leave whatever is stored" —
 * so an operator who edits a panel's name and submits the form does not erase
 * its password by not mentioning it. Null means "remove this credential", which
 * is a deliberate act an operator has to perform on purpose.
 *
 * `.optional()` and `.nullable()` together are therefore load-bearing rather
 * than permissive, and the service branches on `undefined` versus `null`.
 */
export const panelCredentialsInputSchema = z
  .object({
    username: z.string().min(1).max(512).nullable().optional(),
    password: z.string().min(1).max(1024).nullable().optional(),
    apiToken: z.string().min(1).max(4096).nullable().optional(),
  })
  /*
   * AT LEAST ONE recognised field, present or null.
   *
   * Every field being optional made `{}` a valid credential write — and,
   * because unknown keys are stripped, so was `{ api_token: "…" }`. The
   * service then wrote a credential row with every column untouched, made
   * the panel probe-eligible, recorded a SUCCESS replacement naming no
   * credential kinds, and told the caller it had succeeded: a write that
   * changed no secret and said it had. An object that names nothing is a
   * malformed command, not a no-op. Null keeps its meaning — "remove this
   * one" — and a create that omits the object entirely still means "no
   * credentials".
   */
  .refine(
    (input) =>
      input.username !== undefined || input.password !== undefined || input.apiToken !== undefined,
    {
      message:
        'A credential write names at least one credential: username, password or apiToken. ' +
        'Null removes one; omit the object to leave them all as they are.',
    },
  );
export type PanelCredentialsInput = z.infer<typeof panelCredentialsInputSchema>;

/**
 * The per-panel provider configuration a create or an edit carries.
 *
 * Deliberately UNVALIDATED here beyond "an object, or null". The real shape is per
 * provider — `PANEL_ACTIVATION_SCHEMAS` — and this schema cannot know which provider
 * the request names on an edit, where `providerType` is absent because changing it is
 * forbidden. So the service parses it against the panel's own provider, and a second
 * opinion about the shape is deliberately not expressed here.
 *
 * Three states, exactly as `panelCredentialsInputSchema` has: absent leaves whatever is
 * stored, `null` clears it, an object replaces it. An operator renaming a panel must
 * not silently erase the subscription domain by not mentioning it.
 *
 * NOT a credential, which is why it lives on `panels.edit` rather than behind
 * `panels.credentials.rotate`: a subscription domain and an inbound number are
 * configuration an operator reads off their own panel, and `panels.activation` is
 * returned by every panel read.
 */
export const panelActivationInputSchema = z.union([
  z.record(z.string().min(1).max(64), z.unknown()),
  z.null(),
]);
export type PanelActivationInput = z.infer<typeof panelActivationInputSchema>;

/**
 * The cap, as a request states it.
 *
 * Three states, the same tri-state `activation` and every credential field use:
 * absent leaves whatever is stored, `null` removes the cap, a positive integer
 * sets one. An operator renaming a panel must not silently uncap it by not
 * mentioning the cap.
 *
 * Zero is refused rather than read as "sell nothing". `DISABLED` already means
 * that, it stops the probes, and it reads as a decision somebody made — whereas
 * a zero cap would be a second spelling that nothing else in the system
 * recognises: the panel would still be probed, still report `HEALTHY`, and the
 * catalogue would go quiet with no state anywhere naming why. The CHECK
 * constraint says the same thing one layer down.
 */
export const panelMaxServicesInputSchema = z.union([
  z.number().int().positive().max(1_000_000),
  z.null(),
]);

/**
 * The policy as a request states it, and it is ALL THREE FIELDS or none.
 *
 * Deliberately not three independent optionals. The one rule this policy has — at
 * least one mode must be enabled, which the CHECK constraint states one layer down —
 * is a rule about the pair, and a request that may carry either half alone can only be
 * validated against whatever happens to be stored. That makes a legal request illegal
 * depending on ordering: two operators each disabling the mode the other left on, both
 * accepted, and a panel nothing can be sold onto with no single request to blame.
 * Absent leaves the whole policy; present replaces the whole policy.
 *
 * NOTHING about the policy's MEANING is decided here — not the template's content and
 * not the at-least-one-mode rule. This schema settles shape and length, and
 * `PanelService.validateUsernamePolicy` settles everything else.
 *
 * The template and prefix halves have no choice: whether either can render a legal
 * name is a judgement about the whole policy — the strategy chosen beside it decides
 * which of the two is even read — and a per-field `.refine` cannot see the strategy.
 * This schema settles shape and length; `PanelService.validateUsernamePolicy` settles
 * whether the pieces describe one working generator.
 *
 * The at-least-one-mode half COULD have been decided here, and deliberately is not.
 * A `.refine` was written first and the integration case for the service's own
 * `PANEL_USERNAME_POLICY_EMPTY` then failed with `panel.request_invalid` — the boundary
 * had made the dedicated code unreachable. Two places deciding one rule is the shape
 * this repository keeps refusing: the second opinion is the one that goes stale, and a
 * code nothing can raise is a code a surface cannot map. One evaluator, three callers
 * — create, update, and the CHECK constraint one layer down.
 */
export const panelUsernamePolicyInputSchema = z.object({
  allowCustom: z.boolean(),
  allowAutomatic: z.boolean(),
  strategy: z.enum(USERNAME_STRATEGIES),
  prefix: z.string().min(1).max(USERNAME_PREFIX_MAX_LENGTH).nullable(),
  template: z.string().min(1).max(USERNAME_TEMPLATE_MAX_LENGTH).nullable(),
});
export type PanelUsernamePolicyInput = z.infer<typeof panelUsernamePolicyInputSchema>;

export const createPanelRequestSchema = z.object({
  name: panelNameSchema,
  providerType: z.enum(PROVIDER_TYPES),
  baseUrl: panelBaseUrlSchema,
  credentials: panelCredentialsInputSchema.optional(),
  activation: panelActivationInputSchema.optional(),
  maxServices: panelMaxServicesInputSchema.optional(),
  /** Absent means the default both modes on with the derived generator. */
  usernamePolicy: panelUsernamePolicyInputSchema.optional(),
  idempotencyKey: z.string().min(8).max(255),
});
export type CreatePanelRequest = z.infer<typeof createPanelRequestSchema>;

/**
 * A safe-configuration edit. Credentials are NOT here.
 *
 * Replacing a credential is a different permission (`panels.credentials.rotate`,
 * CRITICAL) from editing a name (`panels.edit`, HIGH), so it is a different
 * route. Accepting both on one endpoint would mean the endpoint had to hold the
 * higher permission, and every name change would need the right to rotate
 * credentials.
 *
 * `providerType` is absent deliberately: changing it would reinterpret the
 * stored credentials against a different protocol. Archive the panel and make a
 * new one.
 */
export const panelBalancingGroupInputSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(PANEL_BALANCING_GROUP_MAX_LENGTH)
  .regex(PANEL_BALANCING_GROUP_PATTERN);

export const updatePanelRequestSchema = z.object({
  name: panelNameSchema.optional(),
  baseUrl: panelBaseUrlSchema.optional(),
  /**
   * Here and not on a route of its own.
   *
   * Activation is the same permission as a name — `panels.edit` — and the same kind of
   * thing: configuration an operator copies off the panel they already administer.
   * Credentials are a separate route because rotating one is a different, CRITICAL
   * permission; that argument does not reach a subscription domain, and a third route
   * would be a third place to forget the tenant check.
   */
  activation: panelActivationInputSchema.optional(),
  /**
   * `panels.edit`, alongside the name — not a permission of its own.
   *
   * Lowering a cap below current usage is deliberately allowed and deliberately
   * harmless: it refuses NEW sales and terminates nothing. A limit that could
   * delete a customer's service because somebody mistyped a number is not a
   * limit, it is an outage with a form field, so this needs no more authority
   * than renaming the panel does.
   */
  maxServices: panelMaxServicesInputSchema.optional(),
  /**
   * `panels.edit`, alongside the name, and replaced as a whole.
   *
   * It decides what a customer may be offered, never what anything costs, and it is
   * read back by every panel read — so it needs no more authority than renaming does.
   */
  usernamePolicy: panelUsernamePolicyInputSchema.optional(),
  /**
   * Phase C3: put the panel in a balancing group, or take it out with `null`. `panels.edit`:
   * it decides which machine a new account may land on among the operator's own panels,
   * never what anything costs. Lower case, so two spellings cannot be two groups.
   */
  balancingGroup: panelBalancingGroupInputSchema.nullable().optional(),
  /**
   * R11 A4: switch «فقط فایل، بدون لینک ساب» on or off. `panels.edit`, alongside the name: it
   * decides what a customer is shown, never what anything costs. Refused with
   * `PANEL_FILES_ONLY_UNSUPPORTED` (on) for a panel whose provider hands over no files.
   */
  filesOnlyDelivery: z.boolean().optional(),
  /**
   * R11 A4: «نوع بارکد». `panels.edit`, alongside the name. A kind other than SUB_LINK, or a
   * changed interval, is refused with `PANEL_QR_KIND_UNSUPPORTED` for a panel that is not a
   * RickPanel. The interval is whole minutes in `[SINGBOX_INTERVAL_MIN_MINUTES,
   * SINGBOX_INTERVAL_MAX_MINUTES]`.
   */
  qrKind: z.enum(PANEL_QR_KINDS).optional(),
  singboxIntervalMinutes: z
    .number()
    .int()
    .min(SINGBOX_INTERVAL_MIN_MINUTES)
    .max(SINGBOX_INTERVAL_MAX_MINUTES)
    .optional(),
  /**
   * «نام پروفایل در sing-box». Same permission and RickPanel-only rule as `qrKind`. The custom
   * text is trimmed server-side; at most `SINGBOX_NAME_CUSTOM_MAX` characters, no line breaks,
   * empty clears it (the default behaviour).
   */
  singboxNameMode: z.enum(SINGBOX_NAME_MODES).optional(),
  singboxNameCustom: z
    .string()
    .max(400)
    .refine((text) => normalizeSingboxCustomName(text) !== undefined, {
      message: 'singbox_name_custom_invalid',
    })
    .nullable()
    .optional(),
  idempotencyKey: z.string().min(8).max(255),
});
export type UpdatePanelRequest = z.infer<typeof updatePanelRequestSchema>;

export const setPanelCredentialsRequestSchema = z.object({
  credentials: panelCredentialsInputSchema,
  idempotencyKey: z.string().min(8).max(255),
});
export type SetPanelCredentialsRequest = z.infer<typeof setPanelCredentialsRequestSchema>;

/**
 * A lifecycle transition, and — only when leaving the archive — a new name.
 *
 * The name is here because of a real dead end. `panels_tenant_name_live_key` is
 * UNIQUE `(tenant_id, name) WHERE status <> 'ARCHIVED'`, so archiving RELEASES
 * the name and another panel may take it. Restoring then puts the old row back
 * under that index and collides. `update` refuses every edit to an ARCHIVED
 * panel with `PANEL_ARCHIVED`, so the operator could not rename it out of the
 * way either: the panel could never be restored, by any sequence of requests.
 *
 * Renaming AS PART OF the restore is the resolution that does not contradict
 * the archived-edit rule — the row stops being archived in the same
 * transaction, so this is not an edit to an archived panel. It is accepted only
 * on a transition out of `ARCHIVED`; sending it with any other status is a
 * validation error rather than a silently ignored field.
 */
export const setPanelStatusRequestSchema = z.object({
  status: z.enum(PANEL_STATUSES),
  // The SAME schema create and update use. Hand-spelling the bounds here let
  // a change to `PANEL_NAME_MIN_LENGTH`/`MAX_LENGTH` apply everywhere except a
  // restore, which would then store a name the rest of the system rejects.
  name: panelNameSchema.optional(),
  idempotencyKey: z.string().min(8).max(255),
});
export type SetPanelStatusRequest = z.infer<typeof setPanelStatusRequestSchema>;

/**
 * Taking a finished panel out of sight. Three acts, from the lightest to the one with no way back:
 * ARCHIVE stops using it (`status`); DELETE hides it everywhere and RECOVER brings it back to the
 * archive; ERASE destroys the stored connection keys of a deleted panel, for good. None removes
 * a service, an order, a payment or a customer: the panel's row stays for them to name.
 */
export const PANEL_DELETION_BLOCKERS = [
  'NOT_ARCHIVED',
  /** Services on it that have not ended. */
  'LIVE_SERVICES',
  /** Unpaid or unfulfilled orders holding a place on it. */
  'OPEN_ORDERS',
  /** Products and add-ons still set to be delivered from it. */
  'PRODUCTS',
] as const;
export type PanelDeletionBlocker = (typeof PANEL_DELETION_BLOCKERS)[number];
export const panelDeletionReportSchema = z.object({
  deletedAt: z.iso.datetime().nullable(),
  deletedBy: z.string().nullable(),
  /** What stands in the way now. Empty: it can be deleted. */
  blockers: z.array(
    z.object({ kind: z.enum(PANEL_DELETION_BLOCKERS), count: z.number().int().positive() }),
  ),
  /** What stays in the records and keeps naming this panel. */
  kept: z.object({
    services: z.number().int().nonnegative(),
    orders: z.number().int().nonnegative(),
  }),
  hasCredentials: z.boolean(),
});
export type PanelDeletionReport = z.infer<typeof panelDeletionReportSchema>;
export const panelDeletionCommandSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('DELETE'),
    /** The panel's name, typed by the operator. */
    confirmName: z.string().trim().min(1).max(255),
    idempotencyKey: z.string().min(8).max(255),
  }),
  z.strictObject({
    action: z.literal('RECOVER'),
    idempotencyKey: z.string().min(8).max(255),
  }),
  z.strictObject({
    action: z.literal('ERASE_CREDENTIALS'),
    confirmName: z.string().trim().min(1).max(255),
    idempotencyKey: z.string().min(8).max(255),
  }),
]);
export type PanelDeletionCommand = z.infer<typeof panelDeletionCommandSchema>;

/**
 * A connection test.
 *
 * Idempotency-keyed like every other state-changing command, because it IS one:
 * it writes a health row and an audit entry. It is also the one operation that
 * deliberately runs against a DISABLED panel — an operator disables a panel
 * precisely because something is wrong with it, and "you may not test this
 * until you re-enable it" would make them re-enable a panel to find out whether
 * they should. It never runs against an ARCHIVED one.
 */
export const testPanelRequestSchema = z.object({
  idempotencyKey: z.string().min(8).max(255),
});
export type TestPanelRequest = z.infer<typeof testPanelRequestSchema>;

export const testPanelResponseSchema = z.object({
  panel: panelSummarySchema,
  /**
   * False when no probe was made and the panel's stored health is what came
   * back — either this call replayed an earlier one under the same idempotency
   * key, or a probe of the same configuration ran recently enough that
   * repeating it would be a way to hammer the provider.
   */
  probed: z.boolean(),
});
export type TestPanelResponse = z.infer<typeof testPanelResponseSchema>;

/**
 * Drain a panel, or let it take new business again (Phase C2). `panels.drain`.
 *
 * Idempotency-keyed like every state change. A request that asks for the state
 * the panel is already in is answered with the panel and changes nothing — and
 * writes no audit row claiming it did.
 */
export const setPanelDrainRequestSchema = z.object({
  draining: z.boolean(),
  reason: z.string().trim().min(PANEL_DRAIN_REASON_MIN_LENGTH).max(PANEL_DRAIN_REASON_MAX_LENGTH),
  idempotencyKey: z.string().min(8).max(255),
});
export type SetPanelDrainRequest = z.infer<typeof setPanelDrainRequestSchema>;

/**
 * One open operational condition about a panel, as the ops log holds it.
 *
 * Read from `operational_events` by the exact dedupe keys the monitor and the
 * capacity alerts write — never a second record of the same failure.
 */
export const panelOpenConditionSchema = z.object({
  code: z.string(),
  severity: z.enum(OPERATIONAL_SEVERITIES),
  firstSeenAt: isoTimestamp,
  lastSeenAt: isoTimestamp,
  occurrences: z.number().int().positive(),
  /**
   * Whether the condition describes the panel as it is NOW (UX batch 01, item 10).
   *
   * False for a health condition the stored health no longer produces — one left
   * open by a release whose connection test did not announce its recovery. That
   * is history awaiting its close by the next healthy probe, and the screen labels
   * it so rather than as an active provider failure. Defaulted to true for a
   * response from a server that does not send it, which is what that server meant.
   */
  current: z.boolean().default(true),
});
export type PanelOpenCondition = z.infer<typeof panelOpenConditionSchema>;

/**
 * One row of the panel health dashboard (Phase C2).
 *
 * Every number is a measurement this installation already holds; nothing is
 * estimated and nothing is a history it does not keep. `panel` is the same
 * summary the panel list returns, so health, capacity, sellability and drain are
 * computed once, by the same code, whichever screen asks.
 */
export const panelHealthRowSchema = z.object({
  panel: panelSummarySchema,
  /** Services on this panel by state, every state but TERMINATED. */
  services: z.object({
    active: z.number().int().nonnegative(),
    suspended: z.number().int().nonnegative(),
    expired: z.number().int().nonnegative(),
    pending: z.number().int().nonnegative(),
    unreconciled: z.number().int().nonnegative(),
  }),
  /** Provisioning operations against this panel that went wrong. */
  provisioning: z.object({
    /** FAILED operations completed in `[generatedAt - window, generatedAt)`. */
    failedInWindow: z.number().int().nonnegative(),
    /** Operations whose outcome is UNKNOWN right now: each waits for a read. */
    unknownOpen: z.number().int().nonnegative(),
    /** The newest FAILED operation in the window, or null. */
    lastFailureAt: nullableIsoTimestamp,
    lastFailureKind: z.enum(PROVIDER_FAILURE_KINDS).nullable(),
  }),
  /** The panel's open health and capacity conditions in the ops log. */
  conditions: z.array(panelOpenConditionSchema),
});
export type PanelHealthRow = z.infer<typeof panelHealthRowSchema>;

export const panelHealthDashboardResponseSchema = z.object({
  rows: z.array(panelHealthRowSchema),
  nextCursor: z.string().nullable(),
  generatedAt: isoTimestamp,
  /** `PANEL_HEALTH_FAILURE_WINDOW_MS`, echoed so the screen states the window it counted. */
  failureWindowMs: z.number().int().positive(),
});
export type PanelHealthDashboardResponse = z.infer<typeof panelHealthDashboardResponseSchema>;

export const PANEL_ROUTES = {
  list: '/panels',
  /** Phase C2: the live fleet with health, load and failures. `panels.view`. */
  health: '/panel-health',
  drain: (id: string) => `/panels/${encodeURIComponent(id)}/drain`,
  create: '/panels',
  detail: (id: string) => `/panels/${encodeURIComponent(id)}`,
  update: (id: string) => `/panels/${encodeURIComponent(id)}`,
  credentials: (id: string) => `/panels/${encodeURIComponent(id)}/credentials`,
  status: (id: string) => `/panels/${encodeURIComponent(id)}/status`,
  deletion: (id: string) => `/panels/${encodeURIComponent(id)}/deletion`,
  test: (id: string) => `/panels/${encodeURIComponent(id)}/test`,
  /** Track 3 §2: the panel's PANEL-scoped settings. `panels.view`; a write `panels.edit`. */
  settings: (id: string) => `/panels/${encodeURIComponent(id)}/settings`,
  setting: (id: string, key: string) =>
    `/panels/${encodeURIComponent(id)}/settings/${encodeURIComponent(key)}`,
  providers: '/providers',
} as const;

/** The provider catalogue, so a surface can populate a picker without guessing. */
export const providerDescriptorSchema = z.object({
  key: z.enum(PROVIDER_TYPES),
  canonicalName: z.string(),
  // From the frozen list, not a copy of it: a shape added to the catalogue
  // and forgotten here would be a provider the surface cannot describe.
  credentialShape: z.enum(CREDENTIAL_SHAPES),
  capabilities: z.array(z.enum(PROVIDER_CAPABILITIES)),
  requiredActivationFields: z.array(z.string()),
  /**
   * WP-A8: what the provider's adapter can do, row by row, derived from its methods AND
   * its declarations (`deriveCapabilityRegistry`). What the Web Admin shows an operator;
   * `capabilities` above stays the raw declaration list.
   */
  capabilityRegistry: z.array(capabilityRegistryEntrySchema),
});

export const providerListResponseSchema = z.object({
  providers: z.array(providerDescriptorSchema),
});
export type ProviderListResponse = z.infer<typeof providerListResponseSchema>;

// --- Customers (Phase 4A) ---------------------------------------------------

/**
 * The page and reason bounds, as CONTRACT values.
 *
 * Here rather than in the service, because a schema at the boundary may not import from
 * `apps/` — and because a bound a caller is held to is part of the interface. The service
 * clamps to the same numbers; the schema refuses past them, so an oversized request is a
 * 400 rather than a silently smaller page.
 */
export const CUSTOMER_PAGE_DEFAULT = 25;
export const CUSTOMER_PAGE_MAX = 100;
export const CUSTOMER_BLOCK_REASON_MAX_LENGTH = 500;

/**
 * One customer, as the Web Admin renders them.
 *
 * What is NOT here is the point. No message text, no order history inline, no wallet
 * balance — a list row that carried a balance would make every page a financial
 * aggregate, and a list that carried message text would put third-party prose into a
 * response an operator's browser caches.
 *
 * `telegramUserId` is a STRING, matching the column and `provider-note.ts`: every use of
 * it is identity, and a JSON number above 2^53 is a different id than the one stored.
 *
 * `blockedReason` is an OPERATOR note and is returned only to an operator — it is never
 * rendered to the customer, and `bot.blocked` declares no placeholder for it.
 */
export const customerSummarySchema = z.object({
  id: z.string(),
  /**
   * Where the row came from (owner decision 2026-10-17): drives the «از میرزا» badge. Absent on
   * the wire reads as NEXA, so a page loaded against an API that has not been updated yet keeps
   * parsing; the API always sends it.
   */
  source: recordSourceSchema.default(DEFAULT_RECORD_SOURCE),
  telegramUserId: z.string(),
  username: z.string().nullable(),
  firstName: z.string().nullable(),
  lastName: z.string().nullable(),
  languageCode: z.string().nullable(),
  status: z.enum(CUSTOMER_STATUSES),
  /*
   * `z.iso.datetime()`, not `z.string()`.
   *
   * The Web Admin hands each of these straight to `formatTimestamp`, which would
   * render a non-date string as garbage rather than refuse it — and the response
   * schema is the only thing between the wire and that call. The backup and recovery
   * shapes below already use the strict form; `z.string()` here was the loose one.
   */
  firstSeenAt: z.iso.datetime(),
  lastSeenAt: z.iso.datetime(),
  blockedAt: z.iso.datetime().nullable(),
  blockedReason: z.string().nullable(),
  /**
   * Whether `blockedReason` was written under the promise that the customer is shown it
   * (pre-release hardening V2). FALSE for a historical note an operator wrote when the Web
   * Admin said it was private; the customer is answered with the plain blocked sentence then.
   * Shown so an operator can tell the two apart (WP10G).
   */
  blockedReasonShown: z.boolean(),
  /**
   * Round N close (§D): when the customer opted out of promotional broadcasts (`/stop`),
   * null while they receive them. Read-only here: the customer decides it on Telegram, and
   * it governs MARKETING broadcasts only — never a transactional notification.
   */
  marketingOptOutAt: z.iso.datetime().nullable(),
});
export type CustomerSummaryResponse = z.infer<typeof customerSummarySchema>;

/**
 * The list query.
 *
 * `telegramUserId` is EXACT and `username` is a prefix, which is the asymmetry the
 * repository enforces and the reason is worth repeating at the boundary: a partial match
 * on a Telegram id would be a way to enumerate ids, while a username is half-remembered
 * and a prefix is what an operator actually has.
 */
export const customerSortSchema = z.enum(['newest', 'oldest', 'activity']);
export type CustomerSort = z.infer<typeof customerSortSchema>;
export type CustomerListOrder = CustomerSort | 'blocked';

export function customerListOrder(
  status: (typeof CUSTOMER_STATUSES)[number] | null | undefined,
  sort?: CustomerSort,
): CustomerListOrder {
  return sort ?? (status === 'BLOCKED' ? 'blocked' : 'newest');
}

export const customerListQuerySchema = z.object({
  purchaseFilter: z
    .string()
    .max(1000)
    .transform((value, ctx) => {
      try {
        return JSON.parse(value) as unknown;
      } catch {
        ctx.addIssue({ code: 'custom', message: 'Invalid purchase filter' });
        return z.NEVER;
      }
    })
    .pipe(customerPurchaseFilterSchema)
    .optional(),
  sort: customerSortSchema.optional(),
  limit: z.coerce.number().int().positive().max(CUSTOMER_PAGE_MAX).optional(),
  cursor: z.string().max(512).optional(),
  /** Only rows from this source (the «منبع» filter). */
  source: recordSourceSchema.optional(),
  /*
   * The CONTRACT's own Telegram-id schema, not "any short string".
   *
   * This was `z.string().max(32)`, so `?telegramUserId=12ab` was accepted, reached the
   * repository as an exact match, found nothing, and came back 200 with an empty page —
   * telling an operator that no such customer exists rather than that the identifier
   * cannot be read. Those are different answers and only one of them is true.
   *
   * It also made a comment in `apps/web/src/pages/users.tsx` false: that comment said
   * the client validates because "the server's refusal for a malformed one is a 400",
   * and the server did not refuse at all. Reusing `telegramUserIdSchema` here is what
   * makes the sentence true — one definition of what a Telegram id is, shared with the
   * webhook that resolves identity from it.
   *
   * A prefix-`username` search stays a plain bounded string: a half-remembered username
   * is exactly what an operator has, and refusing one would remove the feature.
   */
  telegramUserId: telegramUserIdSchema.optional(),
  username: z.string().max(64).optional(),
  status: z.enum(CUSTOMER_STATUSES).optional(),
  /**
   * The page's ONE free-text search (spec §10), classified by `classifyListSearch`. What it
   * matches on this list is documented in `docs/web-admin-search.md`.
   */
  q: listSearchQuerySchema.optional(),
  /**
   * Program §8: only customers carrying this tag (by its id, never its editable label). A
   * FILTER beside `status`, not a second search: charged `users.view` like `status`, and
   * an EXISTS over `customer_tag_assignments`' tenant-led index.
   */
  tag: uuidV7Schema.optional(),
});
export type CustomerListQuery = z.infer<typeof customerListQuerySchema>;

/**
 * How many rows a list holds, for the count chip in a page head (web redesign PR-10).
 *
 * Totals count the rows that match the same tenant and filters as the page.
 * Current APIs return a cached exact count when available within the query budget.
 * The estimate marker lets the Web Admin label estimates from older servers.
 */
export const listTotalSchema = z.object({
  value: z.number().int().nonnegative(),
  estimated: z.boolean(),
});
export type ListTotal = z.infer<typeof listTotalSchema>;

export const customerListResponseSchema = z.object({
  customers: z.array(customerSummarySchema),
  nextCursor: z.string().nullable(),
  /** Count chip total; absent when none could be produced in time. See `listTotalSchema`. */
  total: listTotalSchema.optional(),
});
export type CustomerListResponse = z.infer<typeof customerListResponseSchema>;

export const customerResponseSchema = z.object({ customer: customerSummarySchema });
export type CustomerResponse = z.infer<typeof customerResponseSchema>;

/**
 * Block.
 *
 * The reason is MANDATORY, trimmed and bounded (WP10G, closing OQ-WP10F-03). It is not an
 * operator note: it lands on the customer's row and is the sentence the customer is shown, so a
 * block cannot be silent. Bounded because it lands in a durable column and an audit row; an
 * over-long reason is refused here, never cut. `CustomerService` refuses the same two things
 * again, so a caller that skips this schema is refused there.
 */
export const blockCustomerRequestSchema = z.object({
  /**
   * The key, in the BODY, exactly as every other command on this surface carries it.
   *
   * Not a header. The non-negotiable is that every state-changing command takes an
   * idempotency key, and the twelve commands that already exist take it here — a
   * thirteenth that took it from `Idempotency-Key` would be the one a client forgets,
   * because nothing in the schema would say it was missing.
   */
  idempotencyKey: z.string().min(8).max(255),
  reason: z.string().trim().min(1).max(CUSTOMER_BLOCK_REASON_MAX_LENGTH),
});
export type BlockCustomerRequest = z.infer<typeof blockCustomerRequestSchema>;

/**
 * Unblock.
 *
 * Its own schema, so making the block's reason mandatory could not make the unblock's one by
 * accident. The reason here is optional: it is the audit row's justification, and the service
 * CLEARS the stored reason on an unblock rather than replacing it.
 */
export const unblockCustomerRequestSchema = z.object({
  idempotencyKey: z.string().min(8).max(255),
  reason: z.string().trim().max(CUSTOMER_BLOCK_REASON_MAX_LENGTH).optional(),
});
export type UnblockCustomerRequest = z.infer<typeof unblockCustomerRequestSchema>;

export const CUSTOMER_ROUTES = {
  list: '/users',
  detail: (id: string) => `/users/${encodeURIComponent(id)}`,
  block: (id: string) => `/users/${encodeURIComponent(id)}/block`,
  unblock: (id: string) => `/users/${encodeURIComponent(id)}/unblock`,
} as const;

// --- Products (Phase 4B) ----------------------------------------------------

export const PRODUCT_PAGE_DEFAULT = 25;
export const PRODUCT_PAGE_MAX = 100;

/**
 * One product, as the Web Admin renders it.
 *
 * `trafficBytes` and `priceAmount` are STRINGS on the wire and `bigint` in the
 * database. JSON has one number type and it is a double: a traffic allowance in bytes
 * passes 2^53 at eight petabytes, and an amount in minor units passes it at ninety
 * thousand billion Rial — both reachable, and both silently wrong rather than refused.
 * `money.ts` makes the same choice for the same reason.
 *
 * The price is two nullable fields rather than a nested object because the table stores
 * two columns and the CHECK binds them together; the application layer reassembles them
 * into one `Money`. What the wire may NOT do is carry one without the other, which is
 * why the schema refines the pair rather than trusting the caller.
 */
export const productSummarySchema = z
  .object({
    id: z.string(),
    /** `P-102` (Round 4, PR-C): the per-tenant product code shown beside the name. */
    code: z.string().nullable().default(null),
    /**
     * Where the row came from (owner decision 2026-10-17): drives the «از میرزا» badge. Absent on
     * the wire reads as NEXA, so a page loaded against an API that has not been updated yet keeps
     * parsing; the API always sends it.
     */
    source: recordSourceSchema.default(DEFAULT_RECORD_SOURCE),
    title: z.string(),
    description: z.string().nullable(),
    status: z.enum(PRODUCT_STATUSES),
    audience: z.enum(PRODUCT_AUDIENCES),
    sortOrder: z.number().int(),
    panelId: z.string().nullable(),
    /*
     * The category this product is filed under, or null.
     *
     * Null is UNCATEGORISED here — unlike the order snapshot's null, which is unknown —
     * and it is a real state an operator needs to see: such a product is refused at
     * checkout by `PRODUCT_NOT_CATEGORISED`, so a list that hid the absence would hide
     * the reason a plan cannot be sold.
     *
     * The NAME is not carried. A client that needs it joins against the category list
     * it already loads, and a second copy of the name here would go stale the moment a
     * category is renamed.
     */
    categoryId: z.string().nullable(),
    durationDays: z.number().int(),
    trafficBytes: z.string(),
    deviceLimit: z.number().int().nullable(),
    priceAmount: z.string().nullable(),
    priceCurrency: z.enum(CURRENCY_CODES).nullable(),
    /*
     * Customer-facing display data (customer UX completion §C). Marketing copy for the
     * pre-invoice and the cards; the provisioner never reads it.
     */
    displayLocations: z.array(z.string()),
    displayFeatures: z.array(z.string()),
    serviceLocationLabel: z.string().nullable(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .refine((p) => (p.priceAmount === null) === (p.priceCurrency === null), {
    message: 'A price is an amount and a currency, or it is absent.',
  });
export type ProductSummaryResponse = z.infer<typeof productSummarySchema>;

/**
 * The fields an operator writes.
 *
 * `status` is absent deliberately: a product is created INACTIVE and becomes
 * purchasable through its own command, so one call cannot publish an unpriced,
 * unfulfillable plan. The same shape serves create and edit, because the set of mutable
 * properties IS the set of writable ones — and every one of them is snapshotted onto an
 * order at confirmation, which is what makes editing safe.
 */
export const productWriteSchema = z
  .object({
    idempotencyKey: z.string().min(8).max(255),
    title: z.string().trim().min(1).max(PRODUCT_TITLE_MAX_LENGTH),
    description: z.string().trim().max(PRODUCT_DESCRIPTION_MAX_LENGTH).nullable(),
    audience: z.enum(PRODUCT_AUDIENCES),
    sortOrder: z.number().int().min(PRODUCT_SORT_MIN).max(PRODUCT_SORT_MAX),
    /*
     * A UUID, validated HERE — this is the REQUEST schema, where a caller's string
     * arrives. `products.panel_id` is a `uuid` column, so an unvalidated one reaches
     * PostgreSQL as `invalid input syntax for type uuid` and is answered 500; the
     * service's own cross-tenant panel check is never reached. The same defect the
     * order filters had, found by the same review.
     *
     * The response projection above stays `z.string()` on purpose: it renders a value
     * the database already holds, and a validator there would turn a stored row into a
     * serialization failure rather than refusing anything.
     */
    panelId: uuidV7Schema.nullable(),
    durationDays: z.number().int().min(0).max(MAX_DURATION_DAYS),
    /*
     * The traffic allowance as a person types it (WP21): GB with at most two decimals,
     * converted to bytes by `parseTrafficGb` at the boundary. NULL is "no traffic limit",
     * said explicitly; a typed `0` is refused below rather than read as unlimited.
     */
    trafficGb: z.string().trim().regex(TRAFFIC_GB_PATTERN).nullable(),
    deviceLimit: z.number().int().min(1).max(MAX_DEVICE_LIMIT).nullable(),
    /*
     * Positive when present. `products_price_positive_check` says the same thing in the
     * database; a zero price would otherwise mean "free", and `catalog.ts` is explicit
     * that free is not a concept here — an absent price means unsellable.
     */
    priceAmount: z
      .string()
      .regex(/^\d{1,19}$/u)
      .nullable(),
    priceCurrency: z.enum(CURRENCY_CODES).nullable(),
    /**
     * The category to file this product under.
     *
     * NULLABLE on the wire and required as a FIELD, which is the distinction that
     * matters: an operator must say something, and "none" is a thing they can say. It
     * produces a product no customer can reach, refused at confirmation with
     * `PRODUCT_NOT_CATEGORISED` rather than silently absent from every list — because a
     * product that vanishes teaches nobody anything, which is the rule
     * `catalog.ts` already applies to an unbound panel.
     *
     * Reassignment is this same field on an edit. It does not disturb history: an
     * order's category is snapshotted at confirmation, so moving a product changes what
     * NEW customers browse and nothing about what past ones bought.
     */
    categoryId: z.string().uuid().nullable(),
    /*
     * OPTIONAL, with no default at this layer, so a client on the previous release —
     * which sends none of the three — still writes a product. What an ABSENT field
     * means is decided by the write: a create fills the empty display, an update keeps
     * what the row already holds. Defaulting here would turn an old client's edit of a
     * price into the silent deletion of every location and feature an operator typed.
     */
    displayLocations: productDisplayLocationsSchema.optional(),
    displayFeatures: productDisplayFeaturesSchema.optional(),
    serviceLocationLabel: productServiceLocationLabelSchema.optional(),
  })
  .refine((p) => (p.priceAmount === null) === (p.priceCurrency === null), {
    message: 'A price is an amount and a currency, or it is absent.',
    path: ['priceAmount'],
  })
  .refine((p) => p.priceAmount === null || BigInt(p.priceAmount) > 0n, {
    message:
      'A price must be greater than zero. Leave it empty for a product that is not for sale.',
    path: ['priceAmount'],
  })
  .refine((p) => p.trafficGb === null || (parseTrafficGb(p.trafficGb) ?? 0n) > 0n, {
    message: 'A traffic allowance of zero is not a plan. Choose unlimited explicitly instead.',
    path: ['trafficGb'],
  })
  .refine((p) => p.trafficGb === null || (parseTrafficGb(p.trafficGb) ?? 0n) <= MAX_TRAFFIC_BYTES, {
    message: 'That traffic allowance is past any real plan.',
    path: ['trafficGb'],
  })
  /*
   * And it FITS. `price_amount` is a PostgreSQL `bigint`, and the regex above admits
   * nineteen digits — a range that runs past the column by more than an order of
   * magnitude, so `9999999999999999999` passed validation and failed the INSERT as a
   * 500. Refused at the boundary under the field's own name instead.
   *
   * The traffic allowance needs no companion rule: `MAX_TRAFFIC_BYTES` already bounds
   * it far below this.
   */
  .refine((p) => p.priceAmount === null || BigInt(p.priceAmount) <= MAX_MONEY_AMOUNT_MINOR, {
    message: 'That price is past the largest amount this system stores.',
    path: ['priceAmount'],
  });
export type ProductWriteRequest = z.infer<typeof productWriteSchema>;

export const productListQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(PRODUCT_PAGE_MAX).optional(),
  cursor: z.string().max(512).optional(),
  /** Only rows from this source (the «منبع» filter). */
  source: recordSourceSchema.optional(),
  /** The current products or the import's historical archive (`PRODUCT_LIST_VIEWS`); absent is both. */
  view: z.enum(PRODUCT_LIST_VIEWS).optional(),
  /**
   * `true`: only what a customer or a reseller could be sold today — ACTIVE, priced in the
   * currency the shop sells in, filed under an ACTIVE category and on a panel that is ACTIVE and
   * not archived. For a selector that configures future sales; a history reads by id instead.
   */
  sellable: z.literal('true').optional(),
  status: z.enum(PRODUCT_STATUSES).optional(),
  audience: z.enum(PRODUCT_AUDIENCES).optional(),
  title: z.string().max(PRODUCT_TITLE_MAX_LENGTH).optional(),
  /*
   * An id, validated HERE, for the reason the write schema above states at
   * length: `products.panel_id` is a `uuid` column, so an unvalidated string
   * reaches PostgreSQL as `invalid input syntax for type uuid` and is answered
   * 500. `serviceListQuerySchema` already carries this filter and this rule.
   */
  panelId: uuidV7Schema.optional(),
  /*
   * The category filter, and `'none'` is one of its values.
   *
   * A plain uuid could not express "the products with NO category", which is the
   * filter an operator most needs — it is the list of plans that cannot be sold until
   * they are filed somewhere. Modelled as a sentinel rather than a second boolean
   * parameter, so the two cannot be sent together and contradict each other.
   */
  categoryId: z.union([uuidV7Schema, z.literal('none')]).optional(),
});
export type ProductListQuery = z.infer<typeof productListQuerySchema>;

export const productListResponseSchema = z.object({
  products: z.array(productSummarySchema),
  nextCursor: z.string().nullable(),
});
export type ProductListResponse = z.infer<typeof productListResponseSchema>;

export const productResponseSchema = z.object({ product: productSummarySchema });
export type ProductResponse = z.infer<typeof productResponseSchema>;

/** A state change carries only its key: the target state is the route. */
export const productStatusRequestSchema = z.object({
  idempotencyKey: z.string().min(8).max(255),
});
export type ProductStatusRequest = z.infer<typeof productStatusRequestSchema>;

/**
 * Deleting a product, a package or a custom rate, which take the body above.
 *
 * Deleted for good as far as anybody administering the shop is concerned: it leaves every list and
 * selector and is never sold again. The row stays, because orders, services, costs and audit
 * records name it.
 */
export const catalogItemDeletedResponseSchema = z.object({ deleted: z.literal(true) });
export type CatalogItemDeletedResponse = z.infer<typeof catalogItemDeletedResponseSchema>;

export const PRODUCT_ROUTES = {
  list: '/products',
  create: '/products',
  detail: (id: string) => `/products/${encodeURIComponent(id)}`,
  update: (id: string) => `/products/${encodeURIComponent(id)}`,
  activate: (id: string) => `/products/${encodeURIComponent(id)}/activate`,
  deactivate: (id: string) => `/products/${encodeURIComponent(id)}/deactivate`,
  remove: (id: string) => `/products/${encodeURIComponent(id)}`,
  /** «ارسال توضیح از تلگرام»: open a capture request / read one. */
  descriptionCaptures: (id: string) => `/products/${encodeURIComponent(id)}/description-captures`,
  descriptionCapture: (id: string, captureId: string) =>
    `/products/${encodeURIComponent(id)}/description-captures/${encodeURIComponent(captureId)}`,
} as const;

export const openProductDescriptionCaptureRequestSchema = z.object({
  idempotencyKey: z.string().min(8).max(255),
});
export type OpenProductDescriptionCaptureRequest = z.infer<
  typeof openProductDescriptionCaptureRequestSchema
>;

/**
 * One capture request as the page polls it. `description` is the STORED form of the captured
 * text (`descriptionFromTelegramText`) once `state` is CAPTURED, else null; the page puts it in
 * the description field and the administrator still presses Save.
 */
export const productDescriptionCaptureSchema = z.object({
  captureId: z.string(),
  state: z.enum(PRODUCT_DESCRIPTION_CAPTURE_STATES),
  expiresAt: z.iso.datetime(),
  /** The tenant's active bots, each a link that opens its chat. */
  bots: z.array(z.object({ username: z.string(), chatUrl: z.string() })),
  description: z.string().nullable(),
});
export type ProductDescriptionCaptureResponse = z.infer<typeof productDescriptionCaptureSchema>;

// --- Product categories ------------------------------------------------------

/**
 * One category, as an operator's list renders it.
 *
 * `productCount` counts EVERY product filed under it, active or withdrawn, because the
 * question it answers is "may I delete this" and an inactive product blocks a delete
 * exactly as an active one does. It is deliberately NOT the number a customer would
 * see: customer-facing emptiness is a different predicate, decided in SQL, and a client
 * that used this count to hide a category would be the second interpretation the audit
 * forbids.
 */
export const productCategorySummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  /** Absence is ordinary. A category with no emoji renders as an ordinary category. */
  emoji: z.string().nullable(),
  status: z.enum(PRODUCT_CATEGORY_STATUSES),
  visibility: z.enum(PRODUCT_CATEGORY_VISIBILITIES),
  sortOrder: z.number().int(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type ProductCategorySummaryResponse = z.infer<typeof productCategorySummarySchema>;

/**
 * A category in the LIST, which is the only response that counts its products.
 *
 * A separate type rather than an optional field on the summary, because the alternative
 * is a single-category response carrying a `productCount` that nothing computed. Zero
 * there would be a number an operator can act on — "this is empty, I may delete it" —
 * that is not a fact about anything, and `null` would push the same decision onto every
 * client. The count is asked for where it is answered.
 */
export const productCategoryListingSchema = productCategorySummarySchema.extend({
  productCount: z.number().int(),
});
export type ProductCategoryListingResponse = z.infer<typeof productCategoryListingSchema>;

export const productCategoryListResponseSchema = z.object({
  categories: z.array(productCategoryListingSchema),
});
export type ProductCategoryListResponse = z.infer<typeof productCategoryListResponseSchema>;

export const productCategoryResponseSchema = z.object({
  category: productCategorySummarySchema,
});
export type ProductCategoryResponse = z.infer<typeof productCategoryResponseSchema>;

/**
 * The body a create or an edit sends.
 *
 * `status` and `visibility` are ABSENT, and that is the point: both move through their
 * own endpoints, so a rename cannot silently withdraw a category from sale because a
 * client sent a stale copy of a field it was not editing. It is the shape products
 * already use, where `status` is likewise not part of the write body.
 */
export const productCategoryWriteSchema = z.object({
  idempotencyKey: z.string().min(8).max(255),
  name: z.string().min(1).max(PRODUCT_CATEGORY_NAME_MAX_LENGTH),
  description: z.string().max(500).nullable(),
  emoji: productCategoryEmojiSchema.nullable(),
});
export type ProductCategoryWriteRequest = z.infer<typeof productCategoryWriteSchema>;

export const productCategoryCreateSchema = productCategoryWriteSchema.extend({
  sortOrder: z.number().int().min(0).max(100_000),
});
export type ProductCategoryCreateRequest = z.infer<typeof productCategoryCreateSchema>;

/**
 * A whole new order for the categories named.
 *
 * The WHOLE order, not a move of one — the server refuses a short match rather than
 * reordering what it recognises, so a client that sends a subset it believes complete
 * finds out instead of silently getting half of what it asked for.
 */
export const productCategoryReorderSchema = z.object({
  idempotencyKey: z.string().min(8).max(255),
  positions: z
    .array(z.object({ id: z.string().uuid(), sortOrder: z.number().int().min(0).max(100_000) }))
    .min(1)
    .max(200),
});
export type ProductCategoryReorderRequest = z.infer<typeof productCategoryReorderSchema>;

export const productCategoryAssignSchema = z.object({
  idempotencyKey: z.string().min(8).max(255),
  productId: z.string().uuid(),
});
export type ProductCategoryAssignRequest = z.infer<typeof productCategoryAssignSchema>;

/**
 * The two acknowledgements the category routes answer with.
 *
 * Declared here with every other HTTP shape rather than inline in a client, because a
 * response body that one surface parses with its own private schema is a contract only
 * that surface knows about — and `apps/web` may import `@nexa/contracts` and nothing
 * else, so there is nowhere else for them to live.
 */
export const categoryDeletedResponseSchema = z.object({ deleted: z.literal(true) });
export type CategoryDeletedResponse = z.infer<typeof categoryDeletedResponseSchema>;

export const productCategoryAssignedResponseSchema = z.object({
  productId: z.string(),
  categoryId: z.string(),
});
export type ProductCategoryAssignedResponse = z.infer<typeof productCategoryAssignedResponseSchema>;

export const PRODUCT_CATEGORY_ROUTES = {
  list: '/product-categories',
  create: '/product-categories',
  reorder: '/product-categories/reorder',
  detail: (id: string) => `/product-categories/${encodeURIComponent(id)}`,
  update: (id: string) => `/product-categories/${encodeURIComponent(id)}`,
  remove: (id: string) => `/product-categories/${encodeURIComponent(id)}`,
  activate: (id: string) => `/product-categories/${encodeURIComponent(id)}/activate`,
  deactivate: (id: string) => `/product-categories/${encodeURIComponent(id)}/deactivate`,
  show: (id: string) => `/product-categories/${encodeURIComponent(id)}/show`,
  hide: (id: string) => `/product-categories/${encodeURIComponent(id)}/hide`,
  /** Files a product under this category. The CATEGORY owns the move — see the service. */
  assign: (id: string) => `/product-categories/${encodeURIComponent(id)}/products`,
} as const;

// --- Service add-ons ---------------------------------------------------------

export const SERVICE_ADDON_PAGE_DEFAULT = 25;
export const SERVICE_ADDON_PAGE_MAX = 100;

/**
 * One configured add-on, as the Web Admin renders it.
 *
 * `trafficBytes` and `priceAmount` are decimal STRINGS on the wire for the reason
 * `productSummarySchema` gives: JSON has one number type and it is a double, and both
 * of these pass 2^53 within reach.
 *
 * The two amount fields are a union the `kind` decides between, and exactly one of them
 * is present on any row — `serviceAddonAmountMatchesKind` is the rule and the schema
 * refines it here as well, because a row whose amount sits in the field its kind does
 * not read is a row that would be sold for a quantity of nothing.
 */
export const serviceAddonSummarySchema = z
  .object({
    id: z.string(),
    kind: z.enum(SERVICE_ADDON_KINDS),
    title: z.string(),
    status: z.enum(SERVICE_ADDON_STATUSES),
    sortOrder: z.number().int(),
    trafficBytes: z.string().nullable(),
    durationDays: z.number().int().nullable(),
    /*
     * WP-A5, `ADD_DEVICES` only: the most extra users / devices one service may be sold
     * through this add-on, in total — and, for that kind, `priceAmount` is the price of
     * ONE. Null for the two package kinds.
     */
    maxQuantity: z.number().int().nullable(),
    /*
     * Where an `ADD_DEVICES` add-on applies (WP-A5): a panel, a product, both or neither.
     * Null is "every", never "none". Always null for the two package kinds.
     */
    panelId: z.string().nullable(),
    productId: z.string().nullable(),
    /** Bumped on every edit; a purchase records the version it was priced from. */
    version: z.number().int().min(1),
    priceAmount: z.string().nullable(),
    priceCurrency: z.enum(CURRENCY_CODES).nullable(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .refine((a) => (a.priceAmount === null) === (a.priceCurrency === null), {
    message: 'A price is an amount and a currency, or it is absent.',
  })
  .refine(
    (a) =>
      serviceAddonAmountMatchesKind({
        kind: a.kind,
        trafficBytes: a.trafficBytes === null ? null : 1n,
        durationDays: a.durationDays,
        maxQuantity: a.maxQuantity,
      }),
    { message: 'An add-on carries exactly the amount its kind can use.' },
  );
export type ServiceAddonSummaryResponse = z.infer<typeof serviceAddonSummarySchema>;

/**
 * The fields an operator writes.
 *
 * `status` is absent for the same reason it is absent from `productWriteSchema`: an
 * add-on is created INACTIVE and becomes purchasable through its own command, so one
 * call cannot publish an unpriced one.
 *
 * `kind` is writable on create and is rejected on edit by the service rather than by
 * this schema — changing an `ADD_TRAFFIC` into an `ADD_TIME` would leave every order
 * that already bought it describing a quantity in the wrong unit, and the orders carry
 * their own snapshot precisely so that they do not have to be re-read through this row.
 */
export const serviceAddonWriteSchema = z
  .object({
    idempotencyKey: z.string().min(8).max(255),
    kind: z.enum(SERVICE_ADDON_KINDS),
    title: z.string().trim().min(1).max(SERVICE_ADDON_TITLE_MAX_LENGTH),
    sortOrder: z.number().int().min(PRODUCT_SORT_MIN).max(PRODUCT_SORT_MAX),
    /*
     * GB with at most two decimals (WP21), converted by `parseTrafficGb`. Positive and
     * present for `ADD_TRAFFIC`, absent otherwise. Zero is not unlimited here.
     */
    trafficGb: z.string().trim().regex(TRAFFIC_GB_PATTERN).nullable(),
    durationDays: z.number().int().min(1).max(MAX_DURATION_DAYS).nullable(),
    /*
     * WP-A5, `ADD_DEVICES` only, and REQUIRED there: the most extra users / devices one
     * service may be sold through this add-on. Absent means null, which the two package
     * kinds require, so a form that predates the field still writes them unchanged.
     */
    maxQuantity: z.number().int().min(1).max(DEVICE_ADDON_MAX_QUANTITY).nullable().optional(),
    /** `ADD_DEVICES` only: the panel and/or product it applies to. Absent or null is "every". */
    panelId: uuidV7Schema.nullable().optional(),
    productId: uuidV7Schema.nullable().optional(),
    priceAmount: z
      .string()
      .regex(/^\d{1,19}$/u)
      .nullable(),
    priceCurrency: z.enum(CURRENCY_CODES).nullable(),
    /*
     * CREATE only (Round 5C-2 D2): whether the add-on is offered to customers as soon as it
     * exists. Absent means ON on the web surface; the application default stays INACTIVE for
     * a caller that does not say. An unpriced add-on is never made active by this flag - it
     * is created INACTIVE, exactly as the activate command would refuse it. An EDIT ignores
     * the field: availability changes through activate / deactivate only.
     */
    active: z.boolean().optional(),
  })
  .refine((a) => (a.priceAmount === null) === (a.priceCurrency === null), {
    message: 'A price is an amount and a currency, or it is absent.',
    path: ['priceAmount'],
  })
  .refine(
    (a) =>
      a.kind === 'ADD_DEVICES' || ((a.panelId ?? null) === null && (a.productId ?? null) === null),
    {
      message: 'Only an extra-users add-on is scoped to a panel or a product.',
      path: ['panelId'],
    },
  )
  .refine((a) => a.priceAmount === null || BigInt(a.priceAmount) > 0n, {
    message: 'A price must be greater than zero. Leave it empty for an add-on not for sale.',
    path: ['priceAmount'],
  })
  .refine((a) => a.priceAmount === null || BigInt(a.priceAmount) <= MAX_MONEY_AMOUNT_MINOR, {
    message: 'That price is past the largest amount this system stores.',
    path: ['priceAmount'],
  })
  .refine(
    (a) =>
      serviceAddonAmountMatchesKind({
        kind: a.kind,
        trafficBytes: a.trafficGb === null ? null : 1n,
        durationDays: a.durationDays,
        maxQuantity: a.maxQuantity ?? null,
      }),
    {
      message: 'An add-on carries exactly the amount its kind can use.',
      path: ['trafficGb'],
    },
  )
  .refine((a) => a.trafficGb === null || (parseTrafficGb(a.trafficGb) ?? 0n) > 0n, {
    message: 'An add-on of no traffic is not something a customer can buy.',
    path: ['trafficGb'],
  })
  .refine((a) => a.trafficGb === null || (parseTrafficGb(a.trafficGb) ?? 0n) <= MAX_TRAFFIC_BYTES, {
    message: 'That traffic amount is past any real plan.',
    path: ['trafficGb'],
  });
export type ServiceAddonWriteRequest = z.infer<typeof serviceAddonWriteSchema>;

export const serviceAddonListQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(SERVICE_ADDON_PAGE_MAX).optional(),
  cursor: z.string().max(512).optional(),
  kind: z.enum(SERVICE_ADDON_KINDS).optional(),
  status: z.enum(SERVICE_ADDON_STATUSES).optional(),
});
export type ServiceAddonListQuery = z.infer<typeof serviceAddonListQuerySchema>;

export const serviceAddonListResponseSchema = z.object({
  addons: z.array(serviceAddonSummarySchema),
  nextCursor: z.string().nullable(),
});
export type ServiceAddonListResponse = z.infer<typeof serviceAddonListResponseSchema>;

export const serviceAddonResponseSchema = z.object({ addon: serviceAddonSummarySchema });
export type ServiceAddonResponse = z.infer<typeof serviceAddonResponseSchema>;

export const SERVICE_ADDON_ROUTES = {
  list: '/service-addons',
  create: '/service-addons',
  detail: (id: string) => `/service-addons/${encodeURIComponent(id)}`,
  update: (id: string) => `/service-addons/${encodeURIComponent(id)}`,
  activate: (id: string) => `/service-addons/${encodeURIComponent(id)}/activate`,
  deactivate: (id: string) => `/service-addons/${encodeURIComponent(id)}/deactivate`,
  remove: (id: string) => `/service-addons/${encodeURIComponent(id)}`,
} as const;

// --- Discounts and cashback (WP8) -------------------------------------------

export const DISCOUNT_PAGE_DEFAULT = 25;
export const DISCOUNT_PAGE_MAX = 100;

/** A non-negative amount in minor units, as a decimal string, for the reason products use one. */
const minorAmountSchema = z.string().regex(/^\d{1,19}$/u);

/**
 * One discount rule, as the Web Admin renders it (`docs/wp8-pricing-audit.md` P3).
 *
 * `value` is whole percent for `PERCENTAGE` and minor units for `FIXED_AMOUNT`, a
 * decimal string either way. `liveRedemptions` is the count the limits are decided
 * against — redemptions whose order is still `AWAITING_PAYMENT` or `PAID` — read live
 * rather than from a counter, because the counter this table once had was never the
 * authority and always read zero.
 */
export const discountSummarySchema = z.object({
  id: z.string(),
  /**
   * Where the row came from (owner decision 2026-10-17): drives the «از میرزا» badge. Absent on
   * the wire reads as NEXA, so a page loaded against an API that has not been updated yet keeps
   * parsing; the API always sends it.
   */
  source: recordSourceSchema.default(DEFAULT_RECORD_SOURCE),
  kind: z.enum(DISCOUNT_KINDS),
  code: z.string().nullable(),
  label: z.string(),
  type: z.enum(DISCOUNT_TYPES),
  value: z.string(),
  currency: z.enum(CURRENCY_CODES).nullable(),
  appliesTo: z.array(z.enum(DISCOUNTABLE_PURPOSES)),
  productId: z.string().nullable(),
  categoryId: z.string().nullable(),
  customerId: z.string().nullable(),
  firstPurchaseOnly: z.boolean(),
  minimumSubtotalAmount: z.string().nullable(),
  startsAt: z.iso.datetime().nullable(),
  endsAt: z.iso.datetime().nullable(),
  totalRedemptionsLimit: z.number().int().nullable(),
  perCustomerLimit: z.number().int().nullable(),
  priority: z.number().int(),
  stackable: z.boolean(),
  status: z.enum(DISCOUNT_STATUSES),
  liveRedemptions: z.number().int(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type DiscountSummaryResponse = z.infer<typeof discountSummarySchema>;

/**
 * The fields an operator writes, on create and on edit.
 *
 * `status` is absent, as on every catalogue write: a rule is created INACTIVE and goes
 * live through its own command, so one call cannot publish a rule nobody has looked at.
 * `kind` and `code` are accepted on edit and REFUSED by the service if they differ — a
 * code customers have already been given must keep meaning the rule it named.
 *
 * Every rule the database also enforces is refined here too, so an operator is told
 * which field is wrong rather than receiving a constraint name.
 */
export const discountWriteSchema = z
  .object({
    idempotencyKey: z.string().min(8).max(255),
    kind: z.enum(DISCOUNT_KINDS),
    code: z
      .string()
      .trim()
      .min(DISCOUNT_CODE_MIN_LENGTH)
      .max(DISCOUNT_CODE_MAX_LENGTH)
      .regex(/^[A-Za-z0-9_-]+$/u, 'a discount code is ASCII letters, digits, hyphen or underscore')
      .nullable(),
    label: z.string().trim().min(1).max(DISCOUNT_LABEL_MAX_LENGTH),
    type: z.enum(DISCOUNT_TYPES),
    value: minorAmountSchema,
    currency: z.enum(CURRENCY_CODES).nullable(),
    appliesTo: z.array(z.enum(DISCOUNTABLE_PURPOSES)).min(1),
    productId: uuidV7Schema.nullable(),
    categoryId: uuidV7Schema.nullable(),
    customerId: uuidV7Schema.nullable(),
    firstPurchaseOnly: z.boolean(),
    minimumSubtotalAmount: minorAmountSchema.nullable(),
    startsAt: z.iso.datetime().nullable(),
    endsAt: z.iso.datetime().nullable(),
    totalRedemptionsLimit: z.number().int().positive().max(1_000_000_000).nullable(),
    perCustomerLimit: z.number().int().positive().max(1_000_000_000).nullable(),
    priority: z.number().int().min(DISCOUNT_PRIORITY_MIN).max(DISCOUNT_PRIORITY_MAX),
    stackable: z.boolean(),
  })
  .refine((d) => (d.kind === 'CODE') === (d.code !== null), {
    message: 'A code rule carries a code; an automatic rule carries none.',
    path: ['code'],
  })
  .refine(
    (d) =>
      d.type !== 'PERCENTAGE' ||
      (d.currency === null &&
        BigInt(d.value) >= BigInt(DISCOUNT_PERCENTAGE_MIN) &&
        BigInt(d.value) <= BigInt(DISCOUNT_PERCENTAGE_MAX)),
    {
      message: 'A percentage is a whole number from 1 to 100 and has no currency.',
      path: ['value'],
    },
  )
  .refine(
    (d) =>
      d.type !== 'FIXED_AMOUNT' ||
      (d.currency !== null && BigInt(d.value) > 0n && BigInt(d.value) <= MAX_MONEY_AMOUNT_MINOR),
    { message: 'A fixed amount is greater than zero and has a currency.', path: ['value'] },
  )
  .refine((d) => d.productId === null || d.categoryId === null, {
    message: 'A rule is scoped to a product or to a category, not both.',
    path: ['categoryId'],
  })
  .refine((d) => new Set(d.appliesTo).size === d.appliesTo.length, {
    message: 'Each purpose is listed once.',
    path: ['appliesTo'],
  })
  .refine(
    (d) => !d.firstPurchaseOnly || (d.appliesTo.length === 1 && d.appliesTo[0] === 'NEW_SERVICE'),
    {
      message: 'A first-purchase rule applies to new purchases only.',
      path: ['firstPurchaseOnly'],
    },
  )
  .refine(
    (d) =>
      d.minimumSubtotalAmount === null || BigInt(d.minimumSubtotalAmount) <= MAX_MONEY_AMOUNT_MINOR,
    {
      message: 'That minimum is past the largest amount this system stores.',
      path: ['minimumSubtotalAmount'],
    },
  )
  .refine(
    (d) =>
      d.startsAt === null || d.endsAt === null || Date.parse(d.startsAt) < Date.parse(d.endsAt),
    { message: 'A window ends after it starts.', path: ['endsAt'] },
  );
export type DiscountWriteRequest = z.infer<typeof discountWriteSchema>;

export const discountListQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(DISCOUNT_PAGE_MAX).optional(),
  cursor: z.string().max(512).optional(),
  /** Only rows from this source (the «منبع» filter). */
  source: recordSourceSchema.optional(),
  kind: z.enum(DISCOUNT_KINDS).optional(),
  status: z.enum(DISCOUNT_STATUSES).optional(),
});
export type DiscountListQuery = z.infer<typeof discountListQuerySchema>;

export const discountListResponseSchema = z.object({
  discounts: z.array(discountSummarySchema),
  nextCursor: z.string().nullable(),
});
export type DiscountListResponse = z.infer<typeof discountListResponseSchema>;

export const discountResponseSchema = z.object({ discount: discountSummarySchema });
export type DiscountResponse = z.infer<typeof discountResponseSchema>;

/** Activate and deactivate carry an idempotency key and nothing else. */
export const discountStatusRequestSchema = z.object({
  idempotencyKey: z.string().min(8).max(255),
});
export type DiscountStatusRequest = z.infer<typeof discountStatusRequestSchema>;

export const DISCOUNT_ROUTES = {
  list: '/discounts',
  create: '/discounts',
  detail: (id: string) => `/discounts/${encodeURIComponent(id)}`,
  update: (id: string) => `/discounts/${encodeURIComponent(id)}`,
  activate: (id: string) => `/discounts/${encodeURIComponent(id)}/activate`,
  deactivate: (id: string) => `/discounts/${encodeURIComponent(id)}/deactivate`,
} as const;

/**
 * One cashback rule (P8). Its own shape rather than a discount with a flag: cashback is
 * not a discount and shares none of its value semantics — a whole percent, always, and
 * never an amount taken off.
 */
export const cashbackRuleSummarySchema = z.object({
  id: z.string(),
  label: z.string(),
  percent: z.number().int(),
  appliesTo: z.array(z.enum(DISCOUNTABLE_PURPOSES)),
  productId: z.string().nullable(),
  categoryId: z.string().nullable(),
  startsAt: z.iso.datetime().nullable(),
  endsAt: z.iso.datetime().nullable(),
  status: z.enum(CASHBACK_RULE_STATUSES),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type CashbackRuleSummaryResponse = z.infer<typeof cashbackRuleSummarySchema>;

export const cashbackRuleWriteSchema = z
  .object({
    idempotencyKey: z.string().min(8).max(255),
    label: z.string().trim().min(1).max(DISCOUNT_LABEL_MAX_LENGTH),
    percent: z.number().int().min(CASHBACK_PERCENT_MIN).max(CASHBACK_PERCENT_MAX),
    appliesTo: z.array(z.enum(DISCOUNTABLE_PURPOSES)).min(1),
    productId: uuidV7Schema.nullable(),
    categoryId: uuidV7Schema.nullable(),
    startsAt: z.iso.datetime().nullable(),
    endsAt: z.iso.datetime().nullable(),
  })
  .refine((d) => d.productId === null || d.categoryId === null, {
    message: 'A rule is scoped to a product or to a category, not both.',
    path: ['categoryId'],
  })
  .refine((d) => new Set(d.appliesTo).size === d.appliesTo.length, {
    message: 'Each purpose is listed once.',
    path: ['appliesTo'],
  })
  .refine(
    (d) =>
      d.startsAt === null || d.endsAt === null || Date.parse(d.startsAt) < Date.parse(d.endsAt),
    { message: 'A window ends after it starts.', path: ['endsAt'] },
  );
export type CashbackRuleWriteRequest = z.infer<typeof cashbackRuleWriteSchema>;

export const cashbackRuleListQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(DISCOUNT_PAGE_MAX).optional(),
  cursor: z.string().max(512).optional(),
  status: z.enum(CASHBACK_RULE_STATUSES).optional(),
});
export type CashbackRuleListQuery = z.infer<typeof cashbackRuleListQuerySchema>;

export const cashbackRuleListResponseSchema = z.object({
  rules: z.array(cashbackRuleSummarySchema),
  nextCursor: z.string().nullable(),
});
export type CashbackRuleListResponse = z.infer<typeof cashbackRuleListResponseSchema>;

export const cashbackRuleResponseSchema = z.object({ rule: cashbackRuleSummarySchema });
export type CashbackRuleResponse = z.infer<typeof cashbackRuleResponseSchema>;

export const CASHBACK_RULE_ROUTES = {
  list: '/cashback-rules',
  create: '/cashback-rules',
  detail: (id: string) => `/cashback-rules/${encodeURIComponent(id)}`,
  update: (id: string) => `/cashback-rules/${encodeURIComponent(id)}`,
  activate: (id: string) => `/cashback-rules/${encodeURIComponent(id)}/activate`,
  deactivate: (id: string) => `/cashback-rules/${encodeURIComponent(id)}/deactivate`,
} as const;

/**
 * The operator's price preview (P12): a GET, answered by the same engine checkout uses,
 * that writes nothing, records no redemption and holds no lock.
 *
 * A product for `NEW_SERVICE` and `RENEW`, an add-on for `ADD_TRAFFIC` and `ADD_TIME` —
 * the same pairing the commercial flow prices from. `customerId` is optional; without
 * it, a rule that depends on who the customer is is reported as such rather than
 * assumed either way.
 */
export const pricePreviewQuerySchema = z
  .object({
    /*
     * The four CATALOGUE purposes, not `DISCOUNTABLE_PURPOSES`: a custom service is priced
     * from a location, a volume and days, none of which this query carries, and admitting
     * it here would make the refine below demand an add-on for one (Package D).
     */
    purpose: z.enum(RESELLER_GRANTABLE_OPERATIONS),
    productId: uuidV7Schema.optional(),
    addonId: uuidV7Schema.optional(),
    customerId: uuidV7Schema.optional(),
    code: z.string().trim().min(1).max(DISCOUNT_CODE_MAX_LENGTH).optional(),
  })
  .refine(
    (q) =>
      q.purpose === 'NEW_SERVICE' || q.purpose === 'RENEW'
        ? q.productId !== undefined && q.addonId === undefined
        : q.addonId !== undefined && q.productId === undefined,
    {
      message: 'A purchase or renewal is priced from a product; an add-on purchase from an add-on.',
    },
  );
export type PricePreviewQuery = z.infer<typeof pricePreviewQuerySchema>;

/**
 * What happened to each candidate rule.
 *
 * - `APPLIED` — in the quote.
 * - `SKIPPED` — eligible, left out by the stacking rule (`reason` is `NOT_COMBINABLE`).
 * - `INELIGIBLE` — does not apply; `reason` says why.
 * - `CUSTOMER_DEPENDENT` — the answer depends on a customer the preview was not given.
 */
export const PRICE_PREVIEW_RULE_OUTCOMES = [
  'APPLIED',
  'SKIPPED',
  'INELIGIBLE',
  'CUSTOMER_DEPENDENT',
] as const;
export type PricePreviewRuleOutcome = (typeof PRICE_PREVIEW_RULE_OUTCOMES)[number];

export const pricePreviewResponseSchema = z.object({
  quote: priceQuoteWireSchema,
  subtotalAmount: z.string(),
  discountAmount: z.string(),
  totalAmount: z.string(),
  currency: z.enum(CURRENCY_CODES),
  rules: z.array(
    z.object({
      discountId: z.string(),
      label: z.string(),
      kind: z.enum(DISCOUNT_KINDS),
      outcome: z.enum(PRICE_PREVIEW_RULE_OUTCOMES),
      reason: z.enum(DISCOUNT_REFUSAL_REASONS).nullable(),
    }),
  ),
  /** The entered code's own answer, or null when none was entered. */
  code: z
    .object({
      accepted: z.boolean(),
      reason: z.enum(DISCOUNT_REFUSAL_REASONS).nullable(),
    })
    .nullable(),
});
export type PricePreviewResponse = z.infer<typeof pricePreviewResponseSchema>;

export const PRICE_PREVIEW_ROUTE = '/pricing/preview';

/**
 * An order's pricing, for the operator (P12).
 *
 * Its own route rather than fields on `orderSummarySchema`, which every order list and
 * every order command returns: the adjustments come from the stored quote, the
 * redemptions and the cashback from their own tables, and a list of fifty orders has no
 * business joining three more tables to show a figure nobody asked for.
 *
 * `adjustments` are the quote's `PROMOTIONAL_DISCOUNT` steps, in the order applied.
 * `cashback` is null when the quote promised none; its `state` is null while the order
 * is still a draft, because a promise is only recorded at confirmation.
 */
export const orderPricingResponseSchema = z.object({
  orderId: z.string(),
  discountCode: z.string().nullable(),
  subtotalAmount: z.string(),
  discountAmount: z.string(),
  totalAmount: z.string(),
  currency: z.enum(CURRENCY_CODES),
  adjustments: z.array(
    z.object({
      ruleId: z.string().nullable(),
      label: z.string(),
      amountBefore: z.string(),
      amountAfter: z.string(),
    }),
  ),
  redemptions: z.array(
    z.object({
      discountId: z.string(),
      amount: z.string(),
      createdAt: z.iso.datetime(),
    }),
  ),
  cashback: z
    .object({
      ruleId: z.string(),
      label: z.string(),
      percent: z.number().int(),
      promisedAmount: z.string(),
      state: z.enum(CASHBACK_STATES).nullable(),
      earnedAmount: z.string(),
      reversedAmount: z.string(),
      unrecoveredAmount: z.string(),
    })
    .nullable(),
  /**
   * What a reseller's purchase was, frozen at confirmation (`docs/wp9-reseller-audit.md`
   * R9). Null for an order by an ordinary customer, and for a reseller order not yet
   * confirmed. The margin is the list amount less the reseller cost: never a discount.
   */
  reseller: z
    .object({
      resellerCustomerId: z.string(),
      tierId: z.string(),
      tierName: z.string(),
      layer: z.enum(RESELLER_PRICE_LAYERS),
      percent: z.number().int().nullable(),
      listAmount: z.string(),
      costAmount: z.string(),
      promotionAmount: z.string(),
      saleAmount: z.string(),
      marginAmount: z.string(),
      botInstanceId: z.string().nullable(),
      /**
       * Round 4 PR-G: the cost was a `FIXED_PRICE_TABLE` tier's price for the product (layer
       * `TIER`, no percent), not a rate. Absent on the wire reads as false, so a page loaded
       * against an API not yet updated keeps parsing.
       */
      fixedPrice: z.boolean().default(false),
      createdAt: z.iso.datetime(),
    })
    .nullable(),
});
export type OrderPricingResponse = z.infer<typeof orderPricingResponseSchema>;

// --- Referral (WP9) ------------------------------------------------------------

/**
 * Referral reads, for the operator (`docs/wp9-referral-audit.md` F10, F12).
 *
 * READ-ONLY by design: there is no route that writes an attribution or a commission,
 * because either would change who is owed money. Every list is keyset-paged, newest
 * first, with the tenant predicate applied before the page is cut.
 */
export const REFERRAL_PAGE_DEFAULT = 25;
export const REFERRAL_PAGE_MAX = 100;

/** One party to a referral, as the operator sees them: an id and a name to recognise. */
export const referralPartySchema = z.object({
  customerId: z.string(),
  telegramUserId: z.string(),
  displayName: z.string().nullable(),
});
export type ReferralPartyResponse = z.infer<typeof referralPartySchema>;

export const referralSummarySchema = z.object({
  id: z.string(),
  referrer: referralPartySchema,
  referee: referralPartySchema,
  trigger: z.enum(REFERRAL_TRIGGERS),
  createdAt: z.iso.datetime(),
});
export type ReferralSummaryResponse = z.infer<typeof referralSummarySchema>;

export const referralListQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(REFERRAL_PAGE_MAX).optional(),
  cursor: z.string().max(512).optional(),
  /** Only this customer's referrals, as referrer. */
  referrerId: uuidV7Schema.optional(),
});
export type ReferralListQuery = z.infer<typeof referralListQuerySchema>;

export const referralListResponseSchema = z.object({
  referrals: z.array(referralSummarySchema),
  nextCursor: z.string().nullable(),
});
export type ReferralListResponse = z.infer<typeof referralListResponseSchema>;

/**
 * One commission, with what refunds have taken back.
 *
 * `earnedAmount` is null until the order is delivered. `reversedAmount` is the sum of
 * every reversal's due and `unrecoveredAmount` the part the referrer's balance could not
 * cover, which is recorded and never collected.
 */
export const referralCommissionSummarySchema = z.object({
  id: z.string(),
  referralId: z.string(),
  orderId: z.string(),
  referrer: referralPartySchema,
  referee: referralPartySchema,
  /** The scope the referral was made under, frozen onto the commission when promised. */
  scope: z.enum(REFERRAL_COMMISSION_SCOPES),
  percent: z.number().int(),
  basisAmount: z.string(),
  promisedAmount: z.string(),
  currency: z.enum(CURRENCY_CODES),
  state: z.enum(REFERRAL_COMMISSION_STATES),
  earnedAmount: z.string().nullable(),
  reversedAmount: z.string(),
  unrecoveredAmount: z.string(),
  createdAt: z.iso.datetime(),
  earnedAt: z.iso.datetime().nullable(),
  voidedAt: z.iso.datetime().nullable(),
  /**
   * R10 D5: a PENDING commission the referrer's daily cap held back is not earned before
   * this instant (the start of the next local day). Null for every other commission. It is
   * never voided by the cap; it is earned later by the ordinary rule.
   */
  notBefore: z.iso.datetime().nullable(),
});
export type ReferralCommissionSummaryResponse = z.infer<typeof referralCommissionSummarySchema>;

export const referralCommissionListQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(REFERRAL_PAGE_MAX).optional(),
  cursor: z.string().max(512).optional(),
  state: z.enum(REFERRAL_COMMISSION_STATES).optional(),
  /** Only commissions owed to this customer. */
  referrerId: uuidV7Schema.optional(),
});
export type ReferralCommissionListQuery = z.infer<typeof referralCommissionListQuerySchema>;

export const referralCommissionListResponseSchema = z.object({
  commissions: z.array(referralCommissionSummarySchema),
  nextCursor: z.string().nullable(),
});
export type ReferralCommissionListResponse = z.infer<typeof referralCommissionListResponseSchema>;

/**
 * One customer's place in the referral graph: who referred them, their own code once they
 * have asked for it, how many they have referred, and what their commissions came to, per
 * currency. `unrecoveredAmount` is the part of `reversedAmount` their balance could not
 * cover — recorded, never collected.
 */
export const customerReferralResponseSchema = z.object({
  customerId: z.string(),
  /** Null until the customer first opens their invite: a code is recorded on first ask. */
  code: z.string().nullable(),
  referredBy: referralSummarySchema.nullable(),
  referredCount: z.number().int().nonnegative(),
  totals: z.array(
    z.object({
      currency: z.enum(CURRENCY_CODES),
      pendingAmount: z.string(),
      earnedAmount: z.string(),
      reversedAmount: z.string(),
      unrecoveredAmount: z.string(),
    }),
  ),
});
export type CustomerReferralResponse = z.infer<typeof customerReferralResponseSchema>;

export const referralReconciliationApplySchema = z.strictObject({
  digest: z.string().regex(/^[a-f0-9]{64}$/u),
  idempotencyKey: z.string().min(8).max(128),
});

export const REFERRAL_ROUTES = {
  list: '/referrals',
  commissions: '/referral-commissions',
  reconciliation: '/referral-commissions/reconciliation',
  // Under `/users`, as every per-customer route is (`CUSTOMER_ROUTES`).
  customer: (id: string) => `/users/${encodeURIComponent(id)}/referral`,
} as const;

// --- Resellers (WP9-B) -----------------------------------------------------------

/**
 * Reseller tiers and resellers, for the operator (`docs/wp9-reseller-audit.md` R11, R12).
 *
 * Reads need `resellers.view`; every write needs `resellers.edit`, carries an idempotency
 * key and is audited. A reseller is addressed by its CUSTOMER id: one row per customer.
 */
export const RESELLER_PAGE_DEFAULT = 25;
export const RESELLER_PAGE_MAX = 100;

/**
 * A credit limit on a write. Reseller credit was removed (owner decision, 2026-10-01 — no
 * reseller debt, no credit purchases), and the ONLY limit the service accepts is zero
 * (`RESELLER_DEFAULT_CREDIT_LIMIT_MINOR`).
 *
 * The schema still parses the shape a client from before the decision sent, a
 * non-negative amount up to `RESELLER_MAX_CREDIT_LIMIT_MINOR`, for one reason: the request
 * must reach the service's idempotent replay. A command that committed before the upgrade
 * and lost its response replays its original result. Anything else carrying a non-zero
 * limit is refused there, after the replay lookup, with `COMMERCE_REQUEST_INVALID`.
 */
const creditLimitSchema = z.object({
  amount: minorAmountSchema.refine((v) => BigInt(v) <= RESELLER_MAX_CREDIT_LIMIT_MINOR, {
    message: 'That credit limit is past the largest this system allows.',
  }),
  currency: z.enum(CURRENCY_CODES),
});

/**
 * A reseller rate, tier or override: a whole percent, 1–99.
 *
 * NOT 100, although the database's checks still accept it. A 100% rate prices every order
 * at zero, and a zero amount is refused by the payment and ledger checks at settlement —
 * after the customer confirmed. `resellerReductionMinor` keeps one minor unit whatever the
 * stored rate is; this stops an operator writing a rate whose every price is that floor.
 * Only the two reseller write schemas use it.
 */
const percentSchema = z.number().int().min(1).max(99);

/**
 * One grant: a kind and a subject. A null subject is "every subject of this kind"; an
 * `OPERATION` subject is an order purpose, every other subject is an id.
 */
export const resellerTierGrantSchema = z
  .object({
    kind: z.enum(RESELLER_GRANT_KINDS),
    subject: z.string().max(64).nullable(),
  })
  .refine(
    (g) =>
      g.subject === null ||
      (g.kind === 'OPERATION'
        ? (RESELLER_GRANTABLE_OPERATIONS as readonly string[]).includes(g.subject)
        : uuidV7Schema.safeParse(g.subject).success),
    {
      message: 'An operation grant names a purchase purpose; every other grant names an id.',
      path: ['subject'],
    },
  );
export type ResellerTierGrant = z.infer<typeof resellerTierGrantSchema>;

export const resellerTierSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  pricingMode: z.enum(RESELLER_PRICING_MODES),
  discountPercentage: z.number().int().nullable(),
  /** The STORED limit. Grants nothing since reseller credit was removed (2026-10-01). */
  creditLimit: z.object({ amount: z.string(), currency: z.enum(CURRENCY_CODES) }),
  grants: z.array(resellerTierGrantSchema),
  resellerCount: z.number().int().nonnegative(),
  /**
   * Monthly sales minimum, or null for none. Also the progression threshold for ranked tiers.
   */
  monthlyMinimum: z.object({ amount: z.string(), currency: z.enum(CURRENCY_CODES) }).nullable(),
  progressionRank: z.number().int().min(1).max(100).nullable().optional(),
  /**
   * Round 4 PR-G, «قیمت عادی برای محصولات بدون قیمت»: under `FIXED_PRICE_TABLE`, whether a
   * product the tier's table does not price is sold at its list price (true) or not sold to
   * the tier at all (false, the default). Read only by a price-table tier. Absent on the wire
   * reads as false, so a page loaded against an API not yet updated keeps parsing.
   */
  unpricedListFallback: z.boolean().default(false),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type ResellerTierSummaryResponse = z.infer<typeof resellerTierSummarySchema>;

export const resellerTierWriteSchema = z
  .object({
    idempotencyKey: z.string().min(8).max(255),
    name: z.string().trim().min(1).max(RESELLER_TIER_NAME_MAX),
    pricingMode: z.enum(RESELLER_PRICING_MODES),
    discountPercentage: percentSchema.nullable(),
    creditLimit: creditLimitSchema,
    /** Round 4 PR-G: see `resellerTierSummarySchema.unpricedListFallback`. Off by default. */
    unpricedListFallback: z.boolean().default(false),
  })
  .refine((t) => (t.pricingMode === 'PERCENTAGE_DISCOUNT') === (t.discountPercentage !== null), {
    message: 'A percentage discount carries a percentage; the list price carries none.',
    path: ['discountPercentage'],
  });
export type ResellerTierWriteRequest = z.infer<typeof resellerTierWriteSchema>;

// ---------------------------------------------------------------------------
// Round 4 PR-G — a tier's fixed price per product (`FIXED_PRICE_TABLE`)
// ---------------------------------------------------------------------------

/**
 * One page of a tier's price table, in the table's one order: category, then product, by
 * id — a keyset, never an offset, and never `sort_order` (an operator drags that, so it
 * cannot be a cursor key). Products with no category come last. `categoryId` narrows the
 * page to one category, which is what a bulk fill over a large category walks.
 */
export const resellerTierProductPricesQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(RESELLER_TIER_PRICES_PAGE_MAX).optional(),
  cursor: z.string().max(512).optional(),
  categoryId: uuidV7Schema.optional(),
});
export type ResellerTierProductPricesQuery = z.infer<typeof resellerTierProductPricesQuerySchema>;

/**
 * One product beside the tier's price for it. `listPrice` is the product's own price (null
 * for an unpriced product); `tierPrice` is the table's row, or null when the table does not
 * price the product. No margin is sent: it is `list − tier`, a display the page derives, and
 * what a reseller is CHARGED is the pricing boundary's answer at checkout.
 */
export const resellerTierProductPriceRowSchema = z.object({
  productId: z.string(),
  title: z.string(),
  status: z.enum(PRODUCT_STATUSES),
  categoryId: z.string().nullable(),
  categoryName: z.string().nullable(),
  listPrice: z.object({ amount: z.string(), currency: z.enum(CURRENCY_CODES) }).nullable(),
  tierPrice: z.object({ amount: z.string(), currency: z.enum(CURRENCY_CODES) }).nullable(),
  tierPriceUpdatedAt: z.iso.datetime().nullable(),
});
export type ResellerTierProductPriceRow = z.infer<typeof resellerTierProductPriceRowSchema>;

export const resellerTierProductPricesPageSchema = z.object({
  tierId: z.string(),
  items: z.array(resellerTierProductPriceRowSchema),
  nextCursor: z.string().nullable(),
});
export type ResellerTierProductPricesPage = z.infer<typeof resellerTierProductPricesPageSchema>;

/**
 * Sets or clears the tier's price of each listed product, in one transaction under the
 * tier's lock. A null price removes the row (the product becomes unpriced for the tier).
 * An amount is positive whole minor units, in the product's own list currency. Products not
 * listed are untouched: this is a set of edits, never a replacement of the whole table.
 */
export const resellerTierProductPricesWriteSchema = z
  .object({
    idempotencyKey: z.string().min(8).max(255),
    prices: z
      .array(
        z.object({
          productId: uuidV7Schema,
          price: z
            .object({
              // Positive digits only, checked before the bound: a refinement after a
              // failed regex still runs, and `BigInt('1.5')` throws.
              amount: z
                .string()
                .regex(/^[1-9]\d{0,18}$/u)
                .refine((v) => /^[1-9]\d{0,18}$/u.test(v) && BigInt(v) <= MAX_MONEY_AMOUNT_MINOR, {
                  message: 'A tier price is a positive amount this system can store.',
                }),
              currency: z.enum(CURRENCY_CODES),
            })
            .nullable(),
        }),
      )
      .min(1)
      .max(RESELLER_TIER_PRICES_WRITE_MAX),
  })
  .refine((w) => new Set(w.prices.map((p) => p.productId)).size === w.prices.length, {
    message: 'Each product is listed once.',
    path: ['prices'],
  });
export type ResellerTierProductPricesWriteRequest = z.infer<
  typeof resellerTierProductPricesWriteSchema
>;

export const resellerAddonPriceRowsSchema = z.object({
  items: z.array(
    z.object({
      addonId: z.string(),
      tier: z.object({ amountMinor: z.string(), currency: z.enum(CURRENCY_CODES) }).nullable(),
      individual: z
        .object({ amountMinor: z.string(), currency: z.enum(CURRENCY_CODES) })
        .nullable(),
      tierEffective: z
        .object({ amountMinor: z.string(), currency: z.enum(CURRENCY_CODES) })
        .nullable()
        .optional(),
      tierRule: z.enum(['FIXED', 'PERCENTAGE', 'STANDARD']).nullable().optional(),
    }),
  ),
});
export type ResellerAddonPriceRows = z.infer<typeof resellerAddonPriceRowsSchema>;

export const resellerAddonPriceResultSchema = z.object({ updated: z.number().int().nonnegative() });

export const resellerTierProductPricesWriteResponseSchema = z.object({
  tierId: z.string(),
  /** How many rows were set and how many cleared — the server's count of what it changed. */
  set: z.number().int().nonnegative(),
  cleared: z.number().int().nonnegative(),
});
export type ResellerTierProductPricesWriteResponse = z.infer<
  typeof resellerTierProductPricesWriteResponseSchema
>;

export const resellerTierGrantsWriteSchema = z
  .object({
    idempotencyKey: z.string().min(8).max(255),
    grants: z.array(resellerTierGrantSchema).max(RESELLER_TIER_GRANTS_MAX),
  })
  .refine(
    (w) => new Set(w.grants.map((g) => `${g.kind}:${g.subject ?? '*'}`)).size === w.grants.length,
    { message: 'Each grant is listed once.', path: ['grants'] },
  );
export type ResellerTierGrantsWriteRequest = z.infer<typeof resellerTierGrantsWriteSchema>;

export const resellerTierListResponseSchema = z.object({
  tiers: z.array(resellerTierSummarySchema),
});
export type ResellerTierListResponse = z.infer<typeof resellerTierListResponseSchema>;

export const resellerTierResponseSchema = z.object({ tier: resellerTierSummarySchema });
export type ResellerTierResponse = z.infer<typeof resellerTierResponseSchema>;

export const resellerSummarySchema = z.object({
  customerId: z.string(),
  /**
   * Where the row came from (owner decision 2026-10-17): drives the «از میرزا» badge. Absent on
   * the wire reads as NEXA, so a page loaded against an API that has not been updated yet keeps
   * parsing; the API always sends it.
   */
  source: recordSourceSchema.default(DEFAULT_RECORD_SOURCE),
  telegramUserId: z.string(),
  displayName: z.string().nullable(),
  kind: resellerKindSchema.default('DIRECT'),
  tier: z.object({ id: z.string(), name: z.string() }),
  status: z.enum(RESELLER_STATUSES),
  pricingMode: z.enum(RESELLER_OVERRIDE_MODES),
  discountPercentage: z.number().int().nullable(),
  /**
   * The reseller's STORED own limit, or null when the tier's is inherited. Reseller credit
   * was removed (owner decision, 2026-10-01): migration `0155_reseller_credit_removed` set
   * every one to null, and the service stores only zero or null.
   */
  creditLimit: z.object({ amount: z.string(), currency: z.enum(CURRENCY_CODES) }).nullable(),
  /** The stored own limit, else the tier's. Grants nothing; kept so stored rows read. */
  effectiveCreditLimit: z.object({ amount: z.string(), currency: z.enum(CURRENCY_CODES) }),
  /**
   * Round 11, C2: when the reseller's standing ends (null: never). The expiry sweep
   * suspends an ACTIVE reseller whose date has passed. Absent on the wire reads as none.
   */
  expiresAt: z.iso.datetime().nullable().default(null),
  /**
   * True when the CURRENT suspension was made by the expiry sweep (and not by an
   * administrator): only such a suspension is lifted by setting a later expiry date.
   */
  suspendedByExpiry: z.boolean().default(false),
  /*
   * No imported purchase cap. A legacy agent's `maxbuyagent` is a credit/limit concept, and
   * reseller credit stays removed (owner decision 2026-10-01): it lives only in the import's
   * own history (the package rows and `resellers.source_detail`), never on this wire.
   */
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type ResellerSummaryResponse = z.infer<typeof resellerSummarySchema>;

export const resellerListQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(RESELLER_PAGE_MAX).optional(),
  cursor: z.string().max(512).optional(),
  /** Only rows from this source (the «منبع» filter). */
  source: recordSourceSchema.optional(),
  status: z.enum(RESELLER_STATUSES).optional(),
  tierId: uuidV7Schema.optional(),
  /** Resellers with a bot of their own, or those without one. */
  kind: resellerKindSchema.optional(),
  /** A Telegram user id (digits) or part of a display name. */
  search: z.string().trim().min(1).max(64).optional(),
});
export type ResellerListQuery = z.infer<typeof resellerListQuerySchema>;

export const resellerListResponseSchema = z.object({
  resellers: z.array(resellerSummarySchema),
  nextCursor: z.string().nullable(),
});
export type ResellerListResponse = z.infer<typeof resellerListResponseSchema>;

const resellerTermsShape = {
  tierId: uuidV7Schema,
  pricingMode: z.enum(RESELLER_OVERRIDE_MODES),
  discountPercentage: percentSchema.nullable(),
  creditLimit: creditLimitSchema.nullable(),
};
const pricingRefinement = {
  check: (r: { pricingMode: string; discountPercentage: number | null }) =>
    (r.pricingMode === 'PERCENTAGE_DISCOUNT') === (r.discountPercentage !== null),
  message: 'A percentage override carries a percentage; any other mode carries none.',
};

export const resellerRegisterSchema = z
  .object({
    idempotencyKey: z.string().min(8).max(255),
    customerId: uuidV7Schema,
    ...resellerTermsShape,
  })
  .refine(pricingRefinement.check, {
    message: pricingRefinement.message,
    path: ['discountPercentage'],
  });
export type ResellerRegisterRequest = z.infer<typeof resellerRegisterSchema>;

export const resellerUpdateSchema = z
  .object({
    idempotencyKey: z.string().min(8).max(255),
    status: z.enum(RESELLER_STATUSES),
    ...resellerTermsShape,
    /**
     * The written reason (3 to 500 characters once trimmed). REQUIRED whenever the change
     * suspends the reseller, changes their tier or changes their credit limit — the service
     * decides that against the stored row and refuses with `RESELLER_REASON_REQUIRED`, so a
     * change of anything else (pricing override) needs none. The length is checked there too,
     * so the operator gets the Persian refusal rather than a schema 400.
     */
    reason: z.string().max(5000).optional(),
  })
  .refine(pricingRefinement.check, {
    message: pricingRefinement.message,
    path: ['discountPercentage'],
  });
export type ResellerUpdateRequest = z.infer<typeof resellerUpdateSchema>;

export const resellerResponseSchema = z.object({ reseller: resellerSummarySchema });
export type ResellerResponse = z.infer<typeof resellerResponseSchema>;

// --- Resellers, phase 2 (WP14) -------------------------------------------------------

/**
 * Read-only views of what WP9-B already defines (`docs/wp14-reseller-phase2-audit.md`).
 * Nothing here moves money, settles a debt or introduces a financial rule. Since the owner
 * removed reseller credit (2026-10-01) the credit view reports the balance and any legacy
 * debt, with an allowance that is always zero.
 */

/**
 * Why credit does or does not apply to a reseller. Reseller credit was removed (owner
 * decision, 2026-10-01 — no reseller debt, no credit purchases): the server now answers
 * `NO_LIMIT` for every reseller, and every stored limit is zero (migration
 * `0155_reseller_credit_removed`).
 *
 * The vocabulary is kept whole, deliberately. During a rolling update an old replica still
 * answers with the other values, and an old browser bundle still parses this field with
 * the old enum; a new value would break one of the two. The Web Admin draws the balance
 * only and reads nothing from this field.
 */
export const RESELLER_CREDIT_STATES = [
  'CREDIT_APPLIES',
  'RESELLER_SUSPENDED',
  'NO_LIMIT',
  'CURRENCY_MISMATCH',
] as const;
export type ResellerCreditState = (typeof RESELLER_CREDIT_STATES)[number];

/** Where the STORED limit comes from: the reseller's own, else the tier's. It grants nothing. */
export const RESELLER_LIMIT_SOURCES = ['RESELLER', 'TIER'] as const;
export type ResellerLimitSource = (typeof RESELLER_LIMIT_SOURCES)[number];

/** A signed amount in minor units, as a decimal string, with its currency. */
const signedMoneySchema = z.object({
  amount: z.string().regex(/^-?\d+$/u),
  currency: z.enum(CURRENCY_CODES),
});

export const resellerCreditStandingSchema = z.object({
  customerId: z.string(),
  status: z.enum(RESELLER_STATUSES),
  effectiveLimit: signedMoneySchema,
  limitSource: z.enum(RESELLER_LIMIT_SOURCES),
  sellingCurrency: z.enum(CURRENCY_CODES),
  credit: z.enum(RESELLER_CREDIT_STATES),
  /**
   * The wallet balance in the SELLING currency, from the ledger — the balance a purchase
   * debits. Negative only for a legacy debt run up before reseller credit was removed. Every
   * amount below is in this currency; only `effectiveLimit` keeps its own.
   */
  balance: signedMoneySchema,
  /** What settlement allows below zero: always zero (reseller credit was removed). */
  allowance: signedMoneySchema,
  /** `max(0, −balance)`: a legacy debt, left as it is and never collected. */
  creditInUse: signedMoneySchema,
  /** `balance + allowance`, so the balance: the largest purchase a wallet can pay. */
  availableToSpend: signedMoneySchema,
  /** `max(0, creditInUse − allowance)`, so the whole legacy debt. */
  overLimitBy: signedMoneySchema,
});
export type ResellerCreditStanding = z.infer<typeof resellerCreditStandingSchema>;

export const resellerCreditResponseSchema = z.object({ credit: resellerCreditStandingSchema });
export type ResellerCreditResponse = z.infer<typeof resellerCreditResponseSchema>;

export const RESELLER_PURCHASE_PAGE_DEFAULT = 25;
export const RESELLER_PURCHASE_PAGE_MAX = 100;

export const resellerPurchaseQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(RESELLER_PURCHASE_PAGE_MAX).optional(),
  cursor: z.string().max(512).optional(),
});
export type ResellerPurchaseQuery = z.infer<typeof resellerPurchaseQuerySchema>;

/**
 * One reseller purchase, as its confirmation recorded it (R9) — never re-derived from live
 * tier settings. The margin the snapshot also holds is deliberately not here
 * (`docs/wp14-reseller-phase2-audit.md` §3); it stays on the order's pricing card.
 */
export const resellerPurchaseSchema = z.object({
  orderId: z.string(),
  /** The order's CURRENT state: a refund after the sale shows here, beside the snapshot. */
  orderState: z.enum(ORDER_STATES),
  purpose: z.enum(ORDER_PURPOSES),
  confirmedAt: z.iso.datetime(),
  tierName: z.string(),
  layer: z.enum(RESELLER_PRICE_LAYERS),
  percent: z.number().int().nullable(),
  listAmount: z.string(),
  costAmount: z.string(),
  promotionAmount: z.string(),
  saleAmount: z.string(),
  currency: z.enum(CURRENCY_CODES),
});
export type ResellerPurchase = z.infer<typeof resellerPurchaseSchema>;

export const resellerPurchasePageSchema = z.object({
  purchases: z.array(resellerPurchaseSchema),
  nextCursor: z.string().nullable(),
});
export type ResellerPurchasePage = z.infer<typeof resellerPurchasePageSchema>;

/** A history panel's bound, not a log browser's. */
export const RESELLER_HISTORY_MAX = 50;

/**
 * One audited change to a reseller or a tier, from `audit_logs` — the rows of exactly that
 * entity and those actions. The before and after were redacted when they were written; the
 * actor's IP and user agent are not returned.
 */
export const resellerHistoryEntrySchema = z.object({
  id: z.string(),
  action: z.string(),
  actorType: z.enum(ACTOR_TYPES),
  actorLabel: z.string().nullable(),
  surface: z.enum(SOURCE_SURFACES),
  result: z.enum(AUDIT_RESULTS),
  occurredAt: z.iso.datetime(),
  /** The operator's written reason, when the change carried one. */
  reason: z.string().nullable(),
  before: z.record(z.string(), z.unknown()).nullable(),
  after: z.record(z.string(), z.unknown()).nullable(),
});
export type ResellerHistoryEntry = z.infer<typeof resellerHistoryEntrySchema>;

export const resellerHistoryResponseSchema = z.object({
  entries: z.array(resellerHistoryEntrySchema),
});
export type ResellerHistoryResponse = z.infer<typeof resellerHistoryResponseSchema>;

// --- Resellers, round N package D: plan controls and the monthly minimum ------------

/**
 * Per-reseller entitlement overrides, the effective-policy preview and the monthly minimum
 * (`docs/round-n-reseller-audit.md`). Writes need `resellers.edit`; the preview
 * `resellers.view`; the monthly progress `resellers.view` AND `orders.view`, because every
 * figure in it is a sum of order amounts.
 */

/** A monthly minimum: whole minor units, zero allowed (zero is "no minimum"). */
const monthlyMinimumSchema = z.object({
  amount: minorAmountSchema.refine((v) => BigInt(v) <= RESELLER_MONTHLY_MINIMUM_MAX_MINOR, {
    message: 'That minimum is past the largest this system allows.',
  }),
  currency: z.enum(CURRENCY_CODES),
});

/** A tier's minimum. Null or a zero amount: the tier has no minimum. */
export const resellerTierMinimumWriteSchema = z.object({
  idempotencyKey: z.string().min(8).max(255),
  minimum: monthlyMinimumSchema.nullable(),
  /** Omit to keep the current rank. Null excludes the tier from automatic movement. */
  progressionRank: z.number().int().min(1).max(100).nullable().optional(),
});
export type ResellerTierMinimumWriteRequest = z.infer<typeof resellerTierMinimumWriteSchema>;

/**
 * A reseller's own minimum. NULL inherits the tier's; a ZERO amount is an explicit "no
 * minimum for this reseller"; a positive amount is theirs.
 */
export const resellerMinimumWriteSchema = z.object({
  idempotencyKey: z.string().min(8).max(255),
  minimum: monthlyMinimumSchema.nullable(),
});
export type ResellerMinimumWriteRequest = z.infer<typeof resellerMinimumWriteSchema>;

/**
 * Round 11, C2: a reseller's own expiry date. NULL clears it (no expiry). A date must be in
 * the future; setting a later date on a reseller the expiry sweep suspended re-activates it,
 * and on one an administrator suspended changes nothing but the date.
 */
export const resellerExpiryWriteSchema = z.object({
  idempotencyKey: z.string().min(8).max(255),
  expiresAt: z.iso.datetime().nullable(),
});
export type ResellerExpiryWriteRequest = z.infer<typeof resellerExpiryWriteSchema>;

/**
 * One overridden dimension: the reseller's own grants of it, which REPLACE the tier's grants
 * of that whole dimension. An empty list overrides it with nothing: deny by default.
 */
export const resellerGrantOverrideSchema = z
  .object({
    dimension: z.enum(RESELLER_ENTITLEMENT_DIMENSIONS),
    grants: z.array(resellerTierGrantSchema).max(RESELLER_TIER_GRANTS_MAX),
  })
  .refine((o) => o.grants.every((g) => RESELLER_GRANT_DIMENSION[g.kind] === o.dimension), {
    message: 'Every grant of an override belongs to the dimension it overrides.',
    path: ['grants'],
  });
export type ResellerGrantOverride = z.infer<typeof resellerGrantOverrideSchema>;

/**
 * The reseller's whole override set, replaced at once. A dimension not listed inherits the
 * tier's grants; an empty `overrides` list removes every override.
 */
export const resellerGrantOverridesWriteSchema = z
  .object({
    idempotencyKey: z.string().min(8).max(255),
    overrides: z.array(resellerGrantOverrideSchema).max(RESELLER_ENTITLEMENT_DIMENSIONS.length),
  })
  .refine((w) => new Set(w.overrides.map((o) => o.dimension)).size === w.overrides.length, {
    message: 'Each dimension is overridden once.',
    path: ['overrides'],
  })
  .refine(
    (w) => {
      const all = w.overrides.flatMap((o) => o.grants.map((g) => `${g.kind}:${g.subject ?? '*'}`));
      return new Set(all).size === all.length && all.length <= RESELLER_TIER_GRANTS_MAX;
    },
    { message: 'Each grant is listed once.', path: ['overrides'] },
  );
export type ResellerGrantOverridesWriteRequest = z.infer<typeof resellerGrantOverridesWriteSchema>;

const wireMoneySchema = z.object({ amount: z.string(), currency: z.enum(CURRENCY_CODES) });

/**
 * What a reseller can actually do, and where each part of it comes from: inherited from the
 * tier, or the reseller's own override. Every answer is the server's — the grants are those
 * `decideEntitlement` reads, the layer is `resellerPriceLayer`'s — and no price is computed:
 * a reseller's price is the pricing boundary's answer at checkout.
 */
export const resellerPolicySchema = z.object({
  customerId: z.string(),
  status: z.enum(RESELLER_STATUSES),
  tier: z.object({ id: z.string(), name: z.string() }),
  dimensions: z.array(
    z.object({
      dimension: z.enum(RESELLER_ENTITLEMENT_DIMENSIONS),
      source: z.enum(['TIER', 'RESELLER']),
      tierGrants: z.array(resellerTierGrantSchema),
      /** Null: not overridden, the tier's grants apply. */
      overrideGrants: z.array(resellerTierGrantSchema).nullable(),
      effectiveGrants: z.array(resellerTierGrantSchema),
    }),
  ),
  pricing: z.object({
    tierMode: z.enum(RESELLER_PRICING_MODES),
    tierPercent: z.number().int().nullable(),
    overrideMode: z.enum(RESELLER_OVERRIDE_MODES),
    overridePercent: z.number().int().nullable(),
    layer: z.enum(RESELLER_PRICE_LAYERS),
    percent: z.number().int().nullable(),
  }),
  monthlyMinimum: z.object({
    tier: wireMoneySchema.nullable(),
    /** The reseller's own value: null inherits, zero is an explicit none. */
    own: wireMoneySchema.nullable(),
    effective: wireMoneySchema.nullable(),
    source: z.enum(RESELLER_MINIMUM_SOURCES),
  }),
  /**
   * The existing Products (one page), each with `decideEntitlement`'s answer for a NEW
   * purchase through the bot named by `botBasis`: any bot when every bot is granted, the
   * first granted bot otherwise, none when no bot is granted (every answer is then `BOT`).
   *
   * NULL when the caller does not hold `catalog.view`: product titles, statuses and ids
   * are the catalogue's, and `resellers.view` alone must not read them around
   * `ProductService.list`'s gate (Codex review of PR #115). The rest of the policy stands.
   */
  botBasis: z.enum(['ANY_BOT', 'GRANTED_BOT', 'NO_BOT']),
  products: z
    .array(
      z.object({
        productId: z.string(),
        title: z.string(),
        status: z.enum(PRODUCT_STATUSES),
        categoryId: z.string().nullable(),
        panelId: z.string().nullable(),
        allowed: z.boolean(),
        refusedDimension: z.enum(RESELLER_ENTITLEMENT_DIMENSIONS).nullable(),
      }),
    )
    .nullable(),
  /**
   * False when there are more Products than one page; the list is then the first page.
   * Also false when `products` is null.
   */
  productsComplete: z.boolean(),
});
export type ResellerPolicy = z.infer<typeof resellerPolicySchema>;
export const resellerPolicyResponseSchema = z.object({ policy: resellerPolicySchema });
export type ResellerPolicyResponse = z.infer<typeof resellerPolicyResponseSchema>;

/** The months the progress read answers, in the tenant's calendar. */
export const RESELLER_MINIMUM_PERIODS = ['THIS_MONTH', 'PREVIOUS_MONTH'] as const;
export type ResellerMinimumPeriod = (typeof RESELLER_MINIMUM_PERIODS)[number];
export const RESELLER_MINIMUM_FILTERS = ['ALL', 'ACHIEVED', 'BELOW'] as const;
export type ResellerMinimumFilter = (typeof RESELLER_MINIMUM_FILTERS)[number];
/** A progress report's bound: a policy screen, not an export. `truncated` says when it bit. */
export const RESELLER_MINIMUM_PROGRESS_MAX = 500;

export const resellerMinimumQuerySchema = z.object({
  period: z.enum(RESELLER_MINIMUM_PERIODS).optional(),
  filter: z.enum(RESELLER_MINIMUM_FILTERS).optional(),
});
export type ResellerMinimumQuery = z.infer<typeof resellerMinimumQuerySchema>;

export const resellerMinimumRowSchema = z.object({
  customerId: z.string(),
  telegramUserId: z.string(),
  displayName: z.string().nullable(),
  tier: z.object({ id: z.string(), name: z.string() }),
  status: z.enum(RESELLER_STATUSES),
  /** Null when no minimum applies. */
  minimum: wireMoneySchema.nullable(),
  source: z.enum(RESELLER_MINIMUM_SOURCES),
  /**
   * WP12's reseller sales amount in the period, in the minimum's currency (the selling
   * currency when there is no minimum): PAID sale orders with reseller terms, fully refunded
   * orders excluded, partial refunds not netted.
   */
  achieved: wireMoneySchema,
  /** `max(0, minimum − achieved)`; null when no minimum applies. */
  remaining: wireMoneySchema.nullable(),
  /** `floor(achieved × 10000 / minimum)`, uncapped; null when no minimum applies. */
  progressBasisPoints: z.number().int().nonnegative().nullable(),
  state: z.enum(RESELLER_MINIMUM_STATES),
});
export type ResellerMinimumRow = z.infer<typeof resellerMinimumRowSchema>;

export const resellerMinimumReportSchema = z.object({
  period: z.object({
    key: z.enum(RESELLER_MINIMUM_PERIODS),
    /** Half-open `[start, end)`, UTC instants. */
    start: z.iso.datetime(),
    end: z.iso.datetime(),
    /** The first and last local day, in the tenant's calendar: `1405/07/01`. */
    startLocal: z.string(),
    endLocalInclusive: z.string(),
    timezone: z.string(),
    calendar: z.enum(CALENDARS),
    /** True while the month is still running: its figures are so far. */
    running: z.boolean(),
  }),
  rows: z.array(resellerMinimumRowSchema),
  counts: z.object({
    achieved: z.number().int().nonnegative(),
    below: z.number().int().nonnegative(),
    noMinimum: z.number().int().nonnegative(),
    notActive: z.number().int().nonnegative(),
  }),
  /** True when there are more resellers than `RESELLER_MINIMUM_PROGRESS_MAX`. */
  truncated: z.boolean(),
});
export type ResellerMinimumReport = z.infer<typeof resellerMinimumReportSchema>;

/**
 * W03: why a reseller has, or has not, moved up. Exactly one is the answer, in this order:
 *
 * - `NOT_ACTIVE` — suspended: an ordinary customer, no tier movement.
 * - `TIER_UNRANKED` — the reseller's own tier has no rank, so it never moves by itself.
 * - `HIGHEST_TIER` — no ranked tier is above it.
 * - `MONTH_EVALUATION_PENDING` — the closed month is evaluated first; promotion follows.
 * - `PROMOTION_DUE` — a higher threshold is met; the next pass promotes.
 * - `SALES_BEFORE_ASSIGNMENT` — the month's sales would do, but some were made before an
 *   administrator last assigned the tier or reactivated the reseller, and do not count.
 * - `SALES_IN_OTHER_CURRENCY` — sold this month, but nothing in a higher threshold's currency.
 * - `BELOW_THRESHOLD` — simply not enough sales yet.
 */
export const RESELLER_PROMOTION_STATES = [
  'NOT_ACTIVE',
  'TIER_UNRANKED',
  'HIGHEST_TIER',
  'MONTH_EVALUATION_PENDING',
  'PROMOTION_DUE',
  'SALES_BEFORE_ASSIGNMENT',
  'SALES_IN_OTHER_CURRENCY',
  'BELOW_THRESHOLD',
] as const;
export type ResellerPromotionState = (typeof RESELLER_PROMOTION_STATES)[number];

const promotionTierSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** Null: the tier takes no part in automatic movement. */
  rank: z.number().int().nullable(),
  threshold: wireMoneySchema.nullable(),
});

export const resellerPromotionResponseSchema = z.object({
  customerId: z.string(),
  status: z.enum(RESELLER_STATUSES),
  state: z.enum(RESELLER_PROMOTION_STATES),
  tier: promotionTierSchema,
  /** The nearest ranked tier above. */
  next: promotionTierSchema.nullable(),
  /** Counted sales in `next`'s currency, and what is left to its threshold. */
  achieved: wireMoneySchema.nullable(),
  remaining: wireMoneySchema.nullable(),
  /** The whole month in the same currency, counted or not. */
  monthAchieved: wireMoneySchema.nullable(),
  otherCurrencySales: z.array(wireMoneySchema),
  periodStart: z.iso.datetime(),
  periodEnd: z.iso.datetime(),
  /** Sales before this instant do not count toward a promotion. */
  countedFrom: z.iso.datetime(),
  assignedAt: z.iso.datetime(),
  evaluatedThrough: z.iso.datetime().nullable(),
  /** Tiers of the tenant that take no part in automatic movement. */
  unrankedTiers: z.array(z.object({ id: z.string(), name: z.string() })),
  /** Ranked tiers disagree on currency: a sale in one never counts toward the other. */
  mixedCurrencies: z.boolean(),
});
export type ResellerPromotionResponse = z.infer<typeof resellerPromotionResponseSchema>;

export const RESELLER_MINIMUM_ROUTES = {
  progress: '/reseller-minimums',
} as const;

export const RESELLER_TIER_ROUTES = {
  list: '/reseller-tiers',
  create: '/reseller-tiers',
  detail: (id: string) => `/reseller-tiers/${encodeURIComponent(id)}`,
  update: (id: string) => `/reseller-tiers/${encodeURIComponent(id)}`,
  grants: (id: string) => `/reseller-tiers/${encodeURIComponent(id)}/grants`,
  history: (id: string) => `/reseller-tiers/${encodeURIComponent(id)}/history`,
  // Round N, package D.
  monthlyMinimum: (id: string) => `/reseller-tiers/${encodeURIComponent(id)}/monthly-minimum`,
  // Round 4 PR-G.
  productPrices: (id: string) => `/reseller-tiers/${encodeURIComponent(id)}/product-prices`,
} as const;

export const RESELLER_ROUTES = {
  list: '/resellers',
  register: '/resellers',
  detail: (customerId: string) => `/resellers/${encodeURIComponent(customerId)}`,
  update: (customerId: string) => `/resellers/${encodeURIComponent(customerId)}`,
  credit: (customerId: string) => `/resellers/${encodeURIComponent(customerId)}/credit`,
  purchases: (customerId: string) => `/resellers/${encodeURIComponent(customerId)}/purchases`,
  history: (customerId: string) => `/resellers/${encodeURIComponent(customerId)}/history`,
  // Round N, package D.
  policy: (customerId: string) => `/resellers/${encodeURIComponent(customerId)}/policy`,
  grants: (customerId: string) => `/resellers/${encodeURIComponent(customerId)}/grants`,
  monthlyMinimum: (customerId: string) =>
    `/resellers/${encodeURIComponent(customerId)}/monthly-minimum`,
  // Round 11, C2.
  expiry: (customerId: string) => `/resellers/${encodeURIComponent(customerId)}/expiry`,
  // W03: read-only.
  promotion: (customerId: string) => `/resellers/${encodeURIComponent(customerId)}/promotion`,
} as const;

// --- Orders ------------------------------------------------------------------

export const ORDER_PAGE_DEFAULT = 25;
export const ORDER_PAGE_MAX = 100;

/**
 * One order, as the Web Admin renders it.
 *
 * Every `line*` field is the SNAPSHOT. `productId` is here for navigation and is
 * explicitly not how the purchase is reconstructed — the product may since have been
 * renamed, re-priced or withdrawn, and the legacy «محصول حذف‌شده» is what a report that
 * joins on today's row produces. So the title an operator reads in this response is the
 * title the customer bought, not the title the plan has now.
 *
 * Amounts are decimal STRINGS for the reason `productSummarySchema` states: JSON has one
 * number type and an order total in Rial passes 2^53.
 *
 * There is deliberately no `quote` field. The trace is stored and an operator will need
 * it the day a customer disputes a number, but nothing renders it yet, and a field on the
 * wire with no reader is a field that drifts from the column behind it.
 */
const orderSummaryFields = z.object({
  occurredAt: z.iso.datetime({ offset: true }).nullable().optional(),
  id: z.string(),
  /**
   * The short public code (Round 4, PR-C; `public-code.ts`) — what every surface prints
   * instead of the uuid. Null only before the backfill reaches the row, and on a response
   * from a server before the field (defaulted on parse).
   */
  code: z.string().nullable().default(null),
  /**
   * Where the row came from (owner decision 2026-10-17): drives the «از میرزا» badge. Absent on
   * the wire reads as NEXA, so a page loaded against an API that has not been updated yet keeps
   * parsing; the API always sends it.
   */
  source: recordSourceSchema.default(DEFAULT_RECORD_SOURCE),
  customerId: z.string(),
  state: z.enum(ORDER_STATES),
  lineTitle: z.string(),
  /*
   * The category snapshot, and all three are NULLABLE together.
   *
   * Null means UNKNOWN — either an order that predates the columns, or a renewal, which
   * is not bought from a category at all. A client renders the absence as absence; it
   * must never fill it from `productId`'s current category, which would be the
   * fabrication the write path refuses, performed at read time instead.
   */
  lineCategoryId: z.string().nullable(),
  lineCategoryName: z.string().nullable(),
  lineCategoryEmoji: z.string().nullable(),
  lineUnitPriceAmount: z.string(),
  lineQuantity: z.number().int(),
  subtotalAmount: z.string(),
  discountAmount: z.string(),
  totalAmount: z.string(),
  currency: z.enum(CURRENCY_CODES),
  expiresAt: z.iso.datetime().nullable(),
  confirmedAt: z.iso.datetime().nullable(),
  /**
   * When the money arrived, and NOTHING about a service.
   *
   * `orders_settled_at_check` binds this to the settled states — `PAID` and
   * `REFUNDED` — so a non-null value here is the database's own statement that the
   * order was financially settled. A `REFUNDED` order keeps it: the money really did
   * arrive, and the refund is a second movement rather than an erasure of the first.
   */
  settledAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  /**
   * Who the order is for, as Telegram knows them (spec §10): the numeric id is the
   * operator-facing customer identity, the internal `customerId` stays for links. Defaulted
   * on PARSE like the payment summary's pair, so a response from the previous release reads
   * "not known" rather than failing. The server sends both on every list row.
   */
  customerTelegramUserId: z.string().nullable().default(null),
  customerUsername: z.string().nullable().default(null),
});
export const orderSummarySchema = z.discriminatedUnion('purpose', [
  orderSummaryFields.extend({
    purpose: z.enum(ORDER_PURPOSES),
    businessDomain: z.literal('VPN').optional(),
    /** The VPN catalog record, except for a custom service. */
    productId: z.string().nullable(),
    panelId: z.string(),
    lineDurationDays: z.number().int(),
    lineTrafficBytes: z.string(),
    lineDeviceLimit: z.number().int().nullable(),
    /** The current product and panel labels, separate from the frozen line title. */
    productCode: z.string().nullable().default(null),
    productTitle: z.string().nullable().default(null),
    panelName: z.string().nullable().default(null),
  }),
  orderSummaryFields.extend({
    purpose: z.literal('DIGITAL_PRODUCT'),
    businessDomain: z.literal('DIGITAL'),
    productId: z.null(),
    panelId: z.null(),
    lineDurationDays: z.null(),
    lineTrafficBytes: z.null(),
    lineDeviceLimit: z.null(),
    productCode: z.null().default(null),
    productTitle: z.null().default(null),
    panelName: z.null().default(null),
  }),
]);
export type OrderSummaryResponse = z.infer<typeof orderSummarySchema>;

/**
 * How an operator narrows the list.
 *
 * Exact ids and an exact state, and no free-text search: an order has no name, and what
 * an operator actually quotes from a support conversation is an id.
 */
export const orderListQuerySchema = z.object({
  chronology: z.enum(['newest', 'oldest']).optional(),
  limit: z.coerce.number().int().positive().max(ORDER_PAGE_MAX).optional(),
  cursor: z.string().max(512).optional(),
  /** Only rows from this source (the «منبع» filter). */
  source: recordSourceSchema.optional(),
  state: z.enum(ORDER_STATES).optional(),
  /*
   * Checked as IDS, not as bounded strings.
   *
   * `orders.customer_id` and `orders.product_id` are `uuid` columns, so
   * `?customerId=abc` reaches PostgreSQL as `invalid input syntax for type uuid` and is
   * answered 500 — which tells an operator nothing about what they typed and puts a
   * stack trace in the log for a typo. `customerListQuerySchema` records the same
   * defect for `telegramUserId`, where the answer was an empty page reading as "no such
   * customer"; here it is worse, because a 500 reads as "the server is broken".
   *
   * Found by this branch's own self-review, not by a test — which is why the test came
   * with the fix.
   */
  customerId: uuidV7Schema.optional(),
  productId: uuidV7Schema.optional(),
  /**
   * The page's ONE free-text search (spec §10), classified by `classifyListSearch`. What it
   * matches on this list is documented in `docs/web-admin-search.md`.
   */
  q: listSearchQuerySchema.optional(),
});
export type OrderListQuery = z.infer<typeof orderListQuerySchema>;

export const orderListResponseSchema = z.object({
  orders: z.array(orderSummarySchema),
  nextCursor: z.string().nullable(),
  /** Count chip total; absent when none could be produced in time. See `listTotalSchema`. */
  total: listTotalSchema.optional(),
});
export type OrderListResponse = z.infer<typeof orderListResponseSchema>;

/**
 * What the unified list says about a digital order, each part under the key that already
 * discloses it elsewhere:
 *
 *   - `lineTitle`: the ORDER-TIME name from `dp_order_lines`, which the digital order's own page
 *     shows under `digital.orders.view`. Null when the order has no recorded line.
 *   - `total`: `digital.payments.view`, the key the digital payment list charges for amounts.
 *   - `customer`: `users.view`, as the customer filter and search on this list already require.
 *
 * `restricted` names what was withheld for want of a permission, so a page can say "restricted"
 * instead of "missing". Every field is optional: a console built before them reads the row as is.
 */
export const DIGITAL_ORDER_RESTRICTED_FIELDS = ['TOTAL', 'CUSTOMER'] as const;
export const unifiedOrderRowSchema = z.discriminatedUnion('businessDomain', [
  z.object({ businessDomain: z.literal('VPN'), order: orderSummarySchema }),
  z.object({
    businessDomain: z.literal('DIGITAL'),
    order: z.object({
      id: z.string(),
      code: z.string().nullable(),
      state: z.enum(ORDER_STATES),
      createdAt: z.iso.datetime(),
      lineTitle: z.string().nullable().optional(),
      total: z.object({ amountMinor: z.string(), currency: z.enum(CURRENCY_CODES) }).optional(),
      customer: z
        .object({
          id: z.string(),
          telegramUserId: z.string().nullable(),
          username: z.string().nullable(),
        })
        .optional(),
      restricted: z.array(z.enum(DIGITAL_ORDER_RESTRICTED_FIELDS)).optional(),
    }),
  }),
]);
export const unifiedOrderListResponseSchema = z.object({
  orders: z.array(unifiedOrderRowSchema),
  nextCursor: z.string().nullable(),
});
export type UnifiedOrderListResponse = z.infer<typeof unifiedOrderListResponseSchema>;

export const orderResponseSchema = z.object({ order: orderSummarySchema });
export type OrderResponse = z.infer<typeof orderResponseSchema>;

/**
 * Two routes, both reads.
 *
 * No cancel, no mark-paid, no refund, no settle. Those are real operator actions and
 * every one of them belongs to a phase that has not shipped: a "mark paid" button with
 * no payment behind it is the legacy system's silent-success pattern with a nicer font.
 */
/**
 * Phase C3: why a new-service order landed on the panel it did.
 *
 * Written once, in the draft's own transaction, when balancing considered the order —
 * the flag on and the product's panel in a group. Null for every other order, which
 * went to its product's own panel by the explicit route. The candidates are the group
 * as it stood at that moment, ranked; the excluded ones say why. The FIGURES are the
 * ones the decision used, never re-read.
 */
export const orderPlacementCandidateSchema = z.object({
  panelId: z.string(),
  panelName: z.string(),
  /** 1-based rank among the eligible; null for an excluded panel. */
  rank: z.number().int().positive().nullable(),
  excluded: z.enum(PANEL_PLACEMENT_EXCLUSIONS).nullable(),
  /** The eligibility evaluator's reason, when `excluded` is `INELIGIBLE`. */
  ineligibleReason: z.enum(PANEL_INELIGIBILITY_REASONS).nullable(),
  healthy: z.boolean(),
  used: z.number().int().nonnegative(),
  maxServices: z.number().int().positive().nullable(),
  home: z.boolean(),
});
export type OrderPlacementCandidate = z.infer<typeof orderPlacementCandidateSchema>;

export const orderPlacementSchema = z.object({
  homePanelId: z.string(),
  chosenPanelId: z.string(),
  group: z.string(),
  strategy: z.enum(PANEL_BALANCING_STRATEGIES),
  decidedBy: z.enum(PANEL_PLACEMENT_DECIDERS),
  candidates: z.array(orderPlacementCandidateSchema),
  decidedAt: isoTimestamp,
});
export type OrderPlacementResponse = z.infer<typeof orderPlacementSchema>;

export const orderPlacementResponseSchema = z.object({
  placement: orderPlacementSchema.nullable(),
});
export type OrderPlacementEnvelope = z.infer<typeof orderPlacementResponseSchema>;

export const ORDER_ROUTES = {
  list: '/orders',
  unified: '/orders/unified',
  detail: (id: string) => `/orders/${encodeURIComponent(id)}`,
  /** Phase C3: the balancing decision, or `null` for an order routed explicitly. `orders.view`. */
  placement: (id: string) => `/orders/${encodeURIComponent(id)}/placement`,
  pricing: (id: string) => `/orders/${encodeURIComponent(id)}/pricing`,
  /** Package D: the custom-service terms the order was priced by, or `null` for any other order. */
  customService: (id: string) => `/orders/${encodeURIComponent(id)}/custom-service`,
} as const;

// --- Package D: the custom service (docs/package-d-custom-service-audit.md) -----------

/**
 * One custom-service price rule, as the Web Admin renders it.
 *
 * `minimum` and `maximum` are the figures an operator typed, in the dimension's unit: GB
 * with at most two decimals for VOLUME (`10.25`), whole days for TIME (`30`). The price is
 * per GB or per day, in minor units of `currency`, a decimal string for the reason
 * `productSummarySchema` gives.
 *
 * `customerId`, `resellerTierId` and `panelId` are the rule's specificity: a customer
 * (never together with a tier), else a reseller tier, else — both null — the ordinary
 * customers; a panel, else every panel.
 */
export const customServiceRuleSummarySchema = z.object({
  id: z.string(),
  dimension: z.enum(CUSTOM_SERVICE_RULE_DIMENSIONS),
  label: z.string().nullable(),
  minimum: z.string(),
  maximum: z.string(),
  unitPriceAmount: z.string(),
  currency: z.enum(CURRENCY_CODES),
  customerId: z.string().nullable(),
  resellerTierId: z.string().nullable(),
  panelId: z.string().nullable(),
  enabled: z.boolean(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type CustomServiceRuleSummaryResponse = z.infer<typeof customServiceRuleSummarySchema>;

/** The digits of a whole day count: `1` to `CUSTOM_SERVICE_MAX_DAYS`, no sign, no leading zero. */
const CUSTOM_SERVICE_DAYS_PATTERN = /^[1-9][0-9]{0,3}$/u;

/**
 * A rule as written. The bounds are validated per dimension, and the currency is not
 * taken from the client: a rule is priced in `sales.currency`, which the service reads.
 * Overlap with another enabled rule at the same specificity is decided by the service,
 * under a lock, because it depends on every other rule.
 */
export const customServiceRuleWriteSchema = z
  .object({
    idempotencyKey: z.string().min(8).max(255),
    dimension: z.enum(CUSTOM_SERVICE_RULE_DIMENSIONS),
    label: z.string().trim().min(1).max(CUSTOM_SERVICE_LABEL_MAX_LENGTH).nullable(),
    minimum: z.string().trim().min(1).max(16),
    maximum: z.string().trim().min(1).max(16),
    /** Positive: a zero price would make a dimension free, and free is not a price here. */
    unitPriceAmount: z.string().regex(/^[1-9]\d{0,18}$/u),
    customerId: uuidV7Schema.nullable(),
    resellerTierId: uuidV7Schema.nullable(),
    panelId: uuidV7Schema.nullable(),
    enabled: z.boolean(),
  })
  .refine((d) => d.customerId === null || d.resellerTierId === null, {
    message: 'A rule names a customer or a tier, not both.',
    path: ['resellerTierId'],
  })
  .superRefine((d, ctx) => {
    const bound = (text: string): bigint | null => {
      if (d.dimension === 'TIME') {
        if (!CUSTOM_SERVICE_DAYS_PATTERN.test(text)) return null;
        const days = BigInt(text);
        return days <= BigInt(CUSTOM_SERVICE_MAX_DAYS) ? days : null;
      }
      const units = parseCustomServiceVolume(text);
      // The operator's form is ASCII (Package C): a converted Persian digit is refused.
      if (units === null || !TRAFFIC_GB_PATTERN.test(text)) return null;
      return units >= 1n && units <= CUSTOM_SERVICE_MAX_VOLUME_UNITS ? units : null;
    };
    const minimum = bound(d.minimum);
    const maximum = bound(d.maximum);
    if (minimum === null) {
      ctx.addIssue({ code: 'custom', message: 'Not a valid lower bound.', path: ['minimum'] });
    }
    if (maximum === null) {
      ctx.addIssue({ code: 'custom', message: 'Not a valid upper bound.', path: ['maximum'] });
    }
    if (minimum !== null && maximum !== null && maximum < minimum) {
      ctx.addIssue({
        code: 'custom',
        message: 'The upper bound is below the lower bound.',
        path: ['maximum'],
      });
    }
  });
export type CustomServiceRuleWriteRequest = z.infer<typeof customServiceRuleWriteSchema>;

export const customServiceRuleDeleteSchema = z.object({
  idempotencyKey: z.string().min(8).max(255),
});
export type CustomServiceRuleDeleteRequest = z.infer<typeof customServiceRuleDeleteSchema>;

export const customServiceRuleListResponseSchema = z.object({
  rules: z.array(customServiceRuleSummarySchema),
});
export type CustomServiceRuleListResponse = z.infer<typeof customServiceRuleListResponseSchema>;

export const customServiceRuleResponseSchema = z.object({ rule: customServiceRuleSummarySchema });
export type CustomServiceRuleResponse = z.infer<typeof customServiceRuleResponseSchema>;

/**
 * A panel offered for custom service, and the name a customer sees it by. A panel's own
 * `name` is the operator's internal label, so a location is an explicit opt-in with its
 * own customer-facing label.
 */
export const customServiceLocationSummarySchema = z.object({
  panelId: z.string(),
  /** The operator's internal panel name, for the Web Admin only. */
  panelName: z.string(),
  label: z.string(),
  enabled: z.boolean(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type CustomServiceLocationSummaryResponse = z.infer<
  typeof customServiceLocationSummarySchema
>;

export const customServiceLocationWriteSchema = z.object({
  idempotencyKey: z.string().min(8).max(255),
  label: z.string().trim().min(1).max(CUSTOM_SERVICE_LABEL_MAX_LENGTH),
  enabled: z.boolean(),
});
export type CustomServiceLocationWriteRequest = z.infer<typeof customServiceLocationWriteSchema>;

export const customServiceLocationListResponseSchema = z.object({
  locations: z.array(customServiceLocationSummarySchema),
});
export type CustomServiceLocationListResponse = z.infer<
  typeof customServiceLocationListResponseSchema
>;

export const customServiceLocationResponseSchema = z.object({
  location: customServiceLocationSummarySchema,
});
export type CustomServiceLocationResponse = z.infer<typeof customServiceLocationResponseSchema>;

/**
 * What a custom order was priced by, as its draft recorded it (brief D6). Read from the
 * order's own snapshot, never from today's rules: editing or deleting a rule rewrites
 * nothing here.
 */
export const orderCustomServiceTermsSchema = z.object({
  panelId: z.string(),
  locationLabel: z.string(),
  volume: z.string(),
  trafficBytes: z.string(),
  durationDays: z.number().int(),
  volumeRuleId: z.string(),
  volumeRuleLevel: z.enum(CUSTOM_SERVICE_RULE_LEVELS),
  pricePerGbAmount: z.string(),
  volumeAmount: z.string(),
  timeRuleId: z.string(),
  timeRuleLevel: z.enum(CUSTOM_SERVICE_RULE_LEVELS),
  pricePerDayAmount: z.string(),
  timeAmount: z.string(),
  baseAmount: z.string(),
  currency: z.enum(CURRENCY_CODES),
});
export type OrderCustomServiceTermsResponse = z.infer<typeof orderCustomServiceTermsSchema>;

export const orderCustomServiceResponseSchema = z.object({
  terms: orderCustomServiceTermsSchema.nullable(),
});
export type OrderCustomServiceResponse = z.infer<typeof orderCustomServiceResponseSchema>;

export const CUSTOM_SERVICE_ROUTES = {
  rules: '/custom-service/rules',
  createRule: '/custom-service/rules',
  rule: (id: string) => `/custom-service/rules/${encodeURIComponent(id)}`,
  updateRule: (id: string) => `/custom-service/rules/${encodeURIComponent(id)}`,
  deleteRule: (id: string) => `/custom-service/rules/${encodeURIComponent(id)}/delete`,
  locations: '/custom-service/locations',
  saveLocation: (panelId: string) => `/custom-service/locations/${encodeURIComponent(panelId)}`,
  deleteLocation: (panelId: string) =>
    `/custom-service/locations/${encodeURIComponent(panelId)}/delete`,
} as const;

// --- Wallet and payments (Phase 4C) -----------------------------------------

/**
 * How many ledger entries and payments a page may carry.
 *
 * The same shape every other list here uses. The ledger page is a KEYSET over
 * `(createdAt, id)` and never an offset, for the reason `/panels` records: an
 * append-only table grows at the head while an operator reads it, and an offset
 * page shows them the same row twice.
 */
export const WALLET_PAGE_DEFAULT = 25;
export const WALLET_PAGE_MAX = 100;
export const PAYMENT_PAGE_DEFAULT = 25;
export const PAYMENT_PAGE_MAX = 100;

/**
 * One ledger entry, as the Web Admin renders it.
 *
 * `amount` is a STRING and `direction` is its own field, which is the ledger's
 * invariant restated on the wire: an amount is positive and the sign lives beside
 * it. A signed number here would let a client add them up and get the balance
 * wrong in exactly the way `RSV2-BR-019` records — the legacy report adds admin
 * DEBITS to the top-up total instead of subtracting them.
 *
 * `note` is an operator's bounded text and never a customer's. `actorAdminId` is
 * present only for an administrative reason; a flow-produced entry has none, and
 * that difference is the answer to "did a person do this".
 */
export const walletEntrySummarySchema = z.object({
  id: z.string(),
  customerId: z.string(),
  direction: z.enum(LEDGER_DIRECTIONS),
  reason: z.enum(LEDGER_REASONS),
  /** Minor units, always positive. A string because JSON has no bigint. */
  amount: z.string(),
  currency: z.enum(CURRENCY_CODES),
  orderId: z.string().nullable(),
  paymentId: z.string().nullable(),
  actorAdminId: z.string().nullable(),
  note: z.string().nullable(),
  createdAt: z.iso.datetime(),
});
export type WalletEntrySummaryResponse = z.infer<typeof walletEntrySummarySchema>;

/**
 * A customer's wallet: the derived balance and nothing that could disagree with it.
 *
 * `balance` is computed from the entries in the same read, so a caller cannot be
 * shown a balance from one moment and a history from another. There is no stored
 * balance to return and this response is deliberately not a place one could
 * appear.
 *
 * `entryCount` is how many entries the balance was derived FROM. It is here
 * because a balance with no idea how many facts produced it is the legacy summary
 * that left a 916,550 residual unexplained.
 */
export const walletBalanceSchema = z.object({
  customerId: z.string(),
  balanceAmount: z.string(),
  currency: z.enum(CURRENCY_CODES),
  entryCount: z.number().int().nonnegative(),
});
export type WalletBalanceResponse = z.infer<typeof walletBalanceSchema>;

export const walletResponseSchema = z.object({ wallet: walletBalanceSchema });
export type WalletResponse = z.infer<typeof walletResponseSchema>;

/**
 * One entry, wrapped, as an adjustment answers with.
 *
 * A WRAPPER rather than the bare summary, like every other response here: a top-level
 * object leaves room for a field to be added without changing the shape a client
 * destructures, and `apps/web` may not import `zod` to build one of its own.
 */
export const walletEntryResponseSchema = z.object({ entry: walletEntrySummarySchema });
export type WalletEntryResponse = z.infer<typeof walletEntryResponseSchema>;

/**
 * One movement the Mirza wallet logged before the one-time import (plan §5-3), shown BESIDE
 * the ledger rows and marked `source: 'MIRZA'`.
 *
 * It is history and nothing more: it is never part of `balanceAmount` or `entryCount`, and it
 * is returned in its own array so a client that sums `entries` still gets the balance.
 * `direction` is null when Mirza's own arithmetic does not say which way the money moved;
 * `amount` is the magnitude, and `signedAmount` the figure exactly as Mirza stored it.
 */
export const walletImportedEntrySchema = z.object({
  id: z.string(),
  customerId: z.string(),
  source: z.enum(RECORD_SOURCES),
  origin: z.enum(WALLET_HISTORY_IMPORT_ORIGINS),
  /** The Mirza id, as `source_ref`: `wallet-tx:<id>` or `wheel:<id>`. */
  sourceRef: z.string(),
  direction: z.enum(LEDGER_DIRECTIONS).nullable(),
  amount: z.string(),
  signedAmount: z.string(),
  currency: z.enum(CURRENCY_CODES),
  /** Mirza's own `type` for the movement, verbatim and bounded. */
  rawKind: z.string().nullable(),
  note: z.string().nullable(),
  occurredAt: z.iso.datetime(),
});
export type WalletImportedEntryResponse = z.infer<typeof walletImportedEntrySchema>;

export const walletEntryListQuerySchema = z.object({
  chronology: z.enum(['newest', 'oldest']).optional(),
  limit: z.coerce.number().int().positive().max(WALLET_PAGE_MAX).optional(),
  cursor: z.string().min(1).max(255).optional(),
  /** The cursor of the imported-history array (`importedNextCursor`). */
  importedCursor: z.string().min(1).max(255).optional(),
});
export type WalletEntryListQuery = z.infer<typeof walletEntryListQuerySchema>;

export const walletEntryListResponseSchema = z.object({
  entries: z.array(walletEntrySummarySchema),
  nextCursor: z.string().nullable(),
  /** Mirza history, newest first, never summed into the balance. Empty for a NEXA-only customer. */
  importedEntries: z.array(walletImportedEntrySchema).optional(),
  importedNextCursor: z.string().nullable().optional(),
  timeline: z
    .array(
      z.discriminatedUnion('kind', [
        z.object({ kind: z.literal('ledger'), entry: walletEntrySummarySchema }),
        z.object({ kind: z.literal('imported'), entry: walletImportedEntrySchema }),
      ]),
    )
    .optional(),
});
export type WalletEntryListResponse = z.infer<typeof walletEntryListResponseSchema>;

/**
 * An operator moving a customer's money by hand.
 *
 * `direction` is explicit rather than a signed amount, for the same reason the
 * ledger stores it that way. `reason` is NOT a free choice: the service maps a
 * direction to `ADMIN_CREDIT` or `ADMIN_DEBIT`, because those are the only two
 * administrative reasons a single adjustment can legitimately carry and letting a
 * caller pick from the whole vocabulary would let an admin file a debit as a
 * `PURCHASE`.
 *
 * `note` is required and bounded. The legacy system's manual adjustments record
 * the actor, target, delta and resulting balance but NOT the reason
 * (`LGR-BR-063`), which makes every historical adjustment unexplainable.
 */
export const walletAdjustRequestSchema = z.object({
  idempotencyKey: z.string().min(8).max(255),
  direction: z.enum(LEDGER_DIRECTIONS),
  /*
   * ONE total check, not a chain of refinements, and the difference is a 500.
   *
   * Chained `.refine`s on a STRING schema all run even after an earlier check has
   * failed — unlike the object-level refinements on `productWriteSchema`, which run only
   * once every field has parsed. So `z.string().regex(...).refine((v) => BigInt(v) > 0n)`
   * reaches `BigInt('abc')`, which THROWS a SyntaxError out of `safeParse` itself: not a
   * validation failure the error filter turns into a 400, but an exception that becomes
   * a 500 for what is an ordinary malformed request.
   *
   * `superRefine` with an early return is the fix: the shape is established before any
   * conversion is attempted, and every later check reads a value already known to be
   * digits.
   */
  amount: z.string().superRefine((value, ctx) => {
    if (!/^\d{1,19}$/u.test(value)) {
      ctx.addIssue({
        code: 'custom',
        message: 'An amount is digits only, in minor units.',
      });
      return;
    }
    const minor = BigInt(value);
    if (minor <= 0n) {
      ctx.addIssue({ code: 'custom', message: 'An adjustment must be greater than zero.' });
      return;
    }
    if (minor > PAYMENT_AMOUNT_MAX_MINOR) {
      ctx.addIssue({
        code: 'custom',
        message: 'That amount is past the largest this system moves.',
      });
    }
  }),
  currency: z.enum(CURRENCY_CODES),
  note: z.string().trim().min(1).max(500),
  /**
   * R4 A5: «نمایش دلیل به مشتری». When true, the customer's adjustment message quotes `note`
   * as the reason; otherwise the note stays the operator's and the message has no reason
   * line. Stored on the ledger entry with it. Defaulted, so a client from before this field
   * keeps the note private, which is what it promised.
   */
  showNoteToCustomer: z.boolean().default(false),
});
export type WalletAdjustRequest = z.infer<typeof walletAdjustRequestSchema>;

/**
 * A receipt's credit-to-wallet disposition, as the Web Admin's payment detail renders it
 * (Payment File 02 §12, `docs/payments-file02-design.md` D2). READ-ONLY: the Web Admin
 * has no card-to-card mutation (§10), and this is what it shows of one taken in Telegram.
 *
 * The amount is what the reviewer entered, which is what the `RECEIPT_CREDIT` entry
 * holds — it may differ from the payment's own amount, and that difference is the reason
 * the disposition exists. A decimal STRING of minor units with its currency beside it.
 */
export const receiptCreditViewSchema = z.object({
  amountMinor: z.string(),
  currency: z.enum(CURRENCY_CODES),
  walletEntryId: z.string(),
  decidedByAdminId: z.string(),
  decidedAt: z.iso.datetime(),
  /** The reviewer's own note, detail only, like a rejection's. */
  note: z.string().nullable(),
});
export type ReceiptCreditView = z.infer<typeof receiptCreditViewSchema>;

/** The gateway side of one payment as a queue row shows it (Payment Operations Center). */
export const paymentGatewaySignalSchema = z.object({
  creationState: z.enum(GATEWAY_INVOICE_CREATION_STATES),
  creationErrorCode: z.string().nullable(),
  providerStatus: z.string().nullable(),
  providerPaid: z.boolean().nullable(),
  lastInquiryAt: z.iso.datetime().nullable(),
  lastInquiryErrorCode: z.string().nullable(),
  outcome: z.enum(GATEWAY_INVOICE_OUTCOMES).nullable(),
  lateCompletionObservedAt: z.iso.datetime().nullable(),
  /** The last operator "ask again", when there was one. */
  reconcileInquiryRequestedAt: z.iso.datetime().nullable(),
});
export type PaymentGatewaySignal = z.infer<typeof paymentGatewaySignalSchema>;

const paymentListOperationSchema = z.enum([
  'ARCHIVE',
  'RESTORE',
  'CANCEL',
  'EXPIRE',
  'REFRESH',
  'CONFIRM_ABSENCE',
  'NOTE',
]);
// Administrative review records an observation, never a settlement. Keep it
// separate from the operations array understood by earlier Web Admin builds.
const reviewAction = z.enum(['MARK_REVIEWED', 'REOPEN_REVIEW']);
const reviewRevision = z.string().regex(/^[a-f0-9]{64}$/u);
const paymentCaseReviewSchema = z.object({
  status: z.enum(['OPEN', 'REVIEWED', 'REOPENED', 'CHANGED']),
  at: z.iso.datetime().nullable(),
  action: reviewAction,
  revision: reviewRevision,
});
export type PaymentCaseReview = z.infer<typeof paymentCaseReviewSchema>;
export const paymentOperationSchema = z.enum([
  ...paymentListOperationSchema.options,
  ...reviewAction.options,
]);
export type PaymentOperation = z.infer<typeof paymentOperationSchema>;
// A merchant-scoped 404 alone cannot attest that a missing TonPays invoice never existed.
export const paymentAbsenceSchema = z
  .object({
    orderId: z
      .string()
      .trim()
      .regex(/^NX[a-f0-9]{18}$/u),
    supportReference: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9][A-Za-z0-9._/-]{3,79}$/u),
    noObligation: z.literal(true),
  })
  .strict();
export const paymentOperationRequestSchema = z
  .object({
    operation: paymentOperationSchema,
    reviewRevision: reviewRevision.optional(),
    absence: paymentAbsenceSchema.optional(),
    confirmed: z.literal(true),
    idempotencyKey: z.string().min(8).max(255),
    note: z.string().trim().min(1).max(500).optional(),
  })
  .strict()
  .refine(
    (input) =>
      reviewAction.safeParse(input.operation).success === (input.reviewRevision !== undefined),
  )
  .refine(
    (input) =>
      (input.operation === 'NOTE' || input.reviewRevision !== undefined) ===
      (input.note !== undefined),
  )
  .refine((input) => (input.operation === 'CONFIRM_ABSENCE') === (input.absence !== undefined));
export type PaymentOperationRequest = z.infer<typeof paymentOperationRequestSchema>;

/**
 * One payment, as the Web Admin renders it.
 *
 * `orderId` nullable is the whole model on the wire: a payment that names an
 * order settles it, one that does not credits the wallet, and which a given
 * payment is, is a column rather than an inference. `UNK-PR-007` asks that
 * question of the legacy system and cannot answer it.
 *
 * What is NOT here: `evidenceNote` is an operator's own text about somebody's
 * bank transfer and is returned only on the DETAIL, behind the same permission;
 * `externalReference` is a gateway's id and no gateway ships.
 */
export const paymentSummarySchema = z.object({
  id: z.string(),
  businessDomain: businessDomainSchema.optional(),
  /**
   * The short public code (Round 4, PR-C; `public-code.ts`) — THE payment tracking code (`paymentTrackingCode`), what every surface prints
   * instead of the uuid. Null only before the backfill reaches the row, and on a response
   * from a server before the field (defaulted on parse).
   */
  code: z.string().nullable().default(null),
  /** The order's short code, when the payment settles one (PR-C). */
  orderCode: z.string().nullable().default(null),
  /**
   * Where the row came from (owner decision 2026-10-17): drives the «از میرزا» badge. Absent on
   * the wire reads as NEXA, so a page loaded against an API that has not been updated yet keeps
   * parsing; the API always sends it.
   */
  source: recordSourceSchema.default(DEFAULT_RECORD_SOURCE),
  customerId: z.string(),
  orderId: z.string().nullable(),
  state: z.enum(PAYMENT_STATES),
  method: z.enum(PAYMENT_METHODS),
  amount: z.string(),
  currency: z.enum(CURRENCY_CODES),
  /** The code the customer quotes. Generated, never customer-supplied. */
  reference: z.string(),
  evidenceKind: z.enum(PAYMENT_EVIDENCE_KINDS).nullable(),
  confirmedAt: z.iso.datetime().nullable(),
  /** Which administrator confirmed it. Frozen once set — migration 0035. */
  confirmedByAdminId: z.string().nullable(),
  /**
   * When the payment ended WITHOUT money — rejected, withdrawn or expired.
   *
   * The mirror of `confirmedAt`, and separate from it because they are different
   * facts and `payments_confirmed_check` binds the confirmation's own fields to
   * CONFIRMED. A surface that showed one field for both would have to decide which
   * meaning it carried by reading `state`, which is how a rejection comes to be
   * displayed as an approval.
   */
  resolvedAt: z.iso.datetime().nullable(),
  /**
   * Which administrator resolved it, when a person did.
   *
   * Null for an expiry — nobody decided that, a deadline did — and null for a
   * customer's own withdrawal. The distinction is the point: "who rejected this and
   * when" is the question `UNK-PR-010` records the legacy system as unable to answer
   * about an approval, and a rejection deserves the same answer.
   */
  resolvedByAdminId: z.string().nullable(),
  /**
   * When the customer said they had sent the transfer. Their CLAIM, never evidence.
   *
   * On the SUMMARY rather than the detail, because it is the field that makes the
   * pending list triageable: `docs/phase4h-audit.md` §4 measured that an operator
   * learns of a transfer from their bank rather than from the product, and a list where
   * every PENDING row looks alike is why.
   *
   * It is deliberately not folded into `state`. A customer's assertion and an
   * operator's confirmation are different facts, and a surface that could not tell them
   * apart is the legacy receipt review, where "receipt" and "payment" name one record
   * (`PRBR-004`). A signalled payment is still PENDING and still needs a human.
   */
  customerSignalledAt: z.iso.datetime().nullable(),
  expiresAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  /*
   * Payment File 02 §21 (D7): the diagnostics an operator reconciles against.
   *
   * Defaulted on PARSE rather than required, so a reader holding a response from the
   * previous release — which never sent them — reads "not known" rather than failing.
   * The server always sends all four.
   */
  /**
   * The route the payment was offered through, snapshotted when it was created. Null for
   * a wallet settlement and for a payment created before the column existed.
   */
  gatewayProvider: paymentGatewayProviderSchema.nullable().default(null),
  /** The gateway's or bank's own reference, when one was recorded. */
  externalReference: z.string().nullable().default(null),
  /** Who paid, as Telegram knows them: the id and, when they have one, the username. */
  customerTelegramUserId: z.string().nullable().default(null),
  customerUsername: z.string().nullable().default(null),
  /**
   * How a receipt left review, derived on the server (WP10 follow-up §5). A receipt
   * credited to the wallet is FAILED by state and `CREDITED_TO_WALLET` here, which is what
   * keeps it from reading as a rejection. Defaulted on parse, like the D7 fields.
   */
  receiptDisposition: z.enum(RECEIPT_DISPOSITIONS).nullable().default(null),
  /**
   * The provider review window (`docs/tonpays-telegram-gateway-audit.md` §9.6): when Nexa
   * recorded the provider's acknowledgement of the customer's receipt, and the settlement
   * deadline it opened (24 hours later, frozen). Null on every payment no provider has
   * acknowledged. A PENDING payment before `providerReviewUntil` is "in provider review".
   * Defaulted on parse, like the D7 fields.
   */
  providerReviewStartedAt: z.iso.datetime().nullable().default(null),
  providerReviewUntil: z.iso.datetime().nullable().default(null),
  operations: z.array(paymentListOperationSchema).optional(),
  caseReview: paymentCaseReviewSchema.optional(),
  /**
   * What the gateway side last recorded, for the Payment Operations Center's queue rows
   * (program §10): the creation state, the inquiry's last word and error, the outcome and a
   * late completion. Never a link, an amount the provider reported or a card. Null for a
   * payment that is not a `GATEWAY` payment. Defaulted on parse, like the D7 fields.
   */
  gatewaySignal: paymentGatewaySignalSchema.nullable().default(null),
  /**
   * Roadmap E1 (`docs/payments-under-review-ux.md`): the situation the ONE classifier
   * (`paymentSituationOf`) derived on the server — what happened, whether money probably
   * moved, what the customer should do and which existing operator actions apply. Never a
   * state: `state` above is still the answer to where the payment is. Defaulted on parse,
   * like the D7 fields, so a reader holding the previous release's response reads "not
   * known" rather than failing.
   */
  situation: paymentSituationViewSchema.nullable().default(null),
  /**
   * The Payment Operations Center queues this payment is in, from the same SQL predicates
   * the queue list and counts use. Defaulted on parse.
   */
  queues: z.array(paymentOpsQueueSchema).default([]),
});
export type PaymentSummaryResponse = z.infer<typeof paymentSummarySchema>;

/**
 * WHERE this payment's instructions told the customer to send the money.
 *
 * Read from the payment's frozen snapshot, so renaming, editing or disabling the
 * account afterwards does not change what this screen says the customer was told. That
 * immutability is the whole reason the snapshot exists, and until this shape existed
 * nothing an operator could open showed it — the `label` was documented as retained
 * for reconciliation and reached no surface. Found by the Codex review of PR #34.
 *
 * `cardLast4`, never the card number. A reviewer's question here is WHICH account a
 * transfer should have arrived in, and the label, the bank, the holder and four digits
 * answer it; the full number is on the Payment Accounts screen under
 * `payments.accounts.edit`, which is the one place it is needed and the one place it is
 * entered. Sending sixteen digits to a browser that does not need them would put a
 * card number in every operator's memory cache and error reporter.
 *
 * `hasIban` rather than the Sheba itself, for the same reason: whether the customer was
 * given one changes how a statement is read; the value does not.
 */
export const paymentDestinationViewSchema = z.object({
  accountId: uuidV7Schema,
  label: z.string(),
  bankName: z.string(),
  holderName: z.string(),
  cardLast4: z.string().regex(/^[0-9]{4}$/u),
  hasIban: z.boolean(),
});
export type PaymentDestinationView = z.infer<typeof paymentDestinationViewSchema>;

export const paymentDetailSchema = paymentSummarySchema.extend({
  /** The operator's note about the evidence. Detail only. */
  evidenceNote: z.string().nullable(),
  /**
   * Why it was rejected, in the operator's own words. Detail only, same as the
   * evidence note and for the same reason — it is one person's text about another
   * person's bank transfer.
   */
  resolutionNote: z.string().nullable(),
  /**
   * Null for a payment that never carried one: a wallet settlement, or a manual
   * transfer issued before 5A existed. Not null for "you may not see it" — the fields
   * here need no permission beyond `payments.view`, because none of them is the number.
   */
  destination: paymentDestinationViewSchema.nullable(),
  /**
   * The receipt's credit-to-wallet disposition, when that is how it was decided (D2).
   * Null for every other payment. Defaulted for the reason the summary's D7 fields are.
   */
  receiptCredit: receiptCreditViewSchema.nullable().default(null),
  /**
   * The top-up gift this payment promised, as the whole percentage snapshotted from its
   * route when it was created (D5). Null for an order payment, a wallet settlement and a
   * payment created before the column existed; `0` for a top-up through a route that
   * offered none.
   */
  topupCashbackPercent: z.number().int().nullable().default(null),
  /**
   * The external gateway's side of this payment (WP11A): the provider's ids, what its
   * inquiry last said, the last webhook hint and how the attempt ended. Null for every
   * payment that is not a `GATEWAY` payment. No payment link: a link is a way to pay,
   * and an operator diagnosing a payment needs the ids and the states.
   */
  gatewayInvoice: gatewayInvoiceViewSchema.nullable().default(null),
  /**
   * The customer's gateway fee this attempt was created with (WP18), or null: every
   * payment that is not a `GATEWAY` payment, and one created before the snapshot existed.
   * `amount` above stays the PRINCIPAL — what the order cost or the wallet receives, and
   * the refund ceiling. `payable` is what the gateway was asked for; `fee` is the
   * difference, which is not revenue and is not refundable. Minor units as strings, in
   * the payment's own currency.
   */
  customerFee: z
    .object({
      basisPoints: z.number().int(),
      fee: z.string(),
      payable: z.string(),
    })
    .nullable()
    .default(null),
  /**
   * Roadmap E4 (`docs/payment-fees-fx.md`): the payment's money as ONE breakdown —
   * principal, fee, payable, received, wallet credit and debit, and merchant net named as
   * not recorded (no refund figure: that is the refund ledger's, with its reason) — from `paymentAmountsOf` on the server. The Web
   * Admin renders it and computes nothing. Defaulted on parse for older responses.
   */
  amounts: paymentAmountsViewSchema.nullable().default(null),
});
export type PaymentDetailResponse = z.infer<typeof paymentDetailSchema>;

export const paymentListQuerySchema = z
  .object({
    workspace: z.enum(['active', 'archived', 'refund']).optional(),
    chronology: z.enum(['newest', 'oldest']).optional(),
    limit: z.coerce.number().int().positive().max(PAYMENT_PAGE_MAX).optional(),
    cursor: z.string().min(1).max(255).optional(),
    /** Only rows from this source (the «منبع» filter). */
    source: recordSourceSchema.optional(),
    state: z.enum(PAYMENT_STATES).optional(),
    /** Only payments whose receipt left review this way (WP10 follow-up §5). */
    disposition: z.enum(RECEIPT_DISPOSITIONS).optional(),
    method: z.enum(PAYMENT_METHODS).optional(),
    /* Ids, validated HERE: these reach `uuid` columns. See `orderListQuerySchema`. */
    customerId: uuidV7Schema.optional(),
    orderId: uuidV7Schema.optional(),
    /** The quotable code, matched exactly. What an operator has in front of them. */
    reference: z.string().trim().min(1).max(64).optional(),
    /**
     * The page's ONE free-text search (spec §10), classified by `classifyListSearch`. What it
     * matches on this list is documented in `docs/web-admin-search.md`.
     */
    q: listSearchQuerySchema.optional(),
    /**
     * The Payment Operations Center's facets (program §10, `payment-operations.ts`): a queue,
     * the route the payment was offered through, and a created-at window. Each narrows; none
     * is a state.
     */
    queue: paymentOpsQueueSchema.optional(),
    gateway: paymentGatewayProviderSchema.optional(),
    ...paymentOpsWindowShape,
  })
  .superRefine(refinePaymentOpsWindow);
export type PaymentListQuery = z.infer<typeof paymentListQuerySchema>;

export const paymentListResponseSchema = z.object({
  payments: z.array(paymentSummarySchema),
  nextCursor: z.string().nullable(),
});
export type PaymentListResponse = z.infer<typeof paymentListResponseSchema>;

export const paymentResponseSchema = z.object({ payment: paymentDetailSchema });
export type PaymentResponse = z.infer<typeof paymentResponseSchema>;

/**
 * An operator resolving an `UNKNOWN` gateway payment (`docs/tonpays-telegram-gateway-audit.md`
 * §9.6.4) under `payments.reconcile`. `to` is what the RECORDED inquiry evidence must
 * support — the server re-decides it under the payment's lock and refuses anything the
 * evidence does not show. The note is the operator's own, bounded.
 */
export const paymentReconcileRequestSchema = z.object({
  idempotencyKey: z.string().min(8).max(255),
  to: z.enum(['CONFIRMED', 'FAILED']),
  note: z.string().trim().max(500).optional(),
});
export type PaymentReconcileRequest = z.infer<typeof paymentReconcileRequestSchema>;

/**
 * NEXA-OWNER-BATCH-1 PR-5: an operator's decision on a LATE completion of a route with a
 * late-payment policy, under `payments.reconcile`. `DELIVER` («تحویل سرویس») delivers the
 * order's service with the same checks as the route's DELIVER policy and the same wallet
 * fallback; `WALLET` («به کیف پول») credits the payment's own amount to the wallet. The
 * server decides again under the payment's lock, from the provider's RECORDED approval, and
 * either happens at most once per payment. `confirm: true` is the explicit final step.
 */
export const paymentLateDecisionRequestSchema = z.object({
  idempotencyKey: z.string().min(8).max(255),
  choice: z.enum(['DELIVER', 'WALLET']),
  confirm: z.literal(true),
});
export type PaymentLateDecisionRequest = z.infer<typeof paymentLateDecisionRequestSchema>;

/**
 * R12 F3 item 8: approving a card-to-card receipt. `confirm: true` is the explicit final
 * confirmation (the Web Admin asks first), stated in the body so a request that omits it is
 * refused at the schema rather than executed. The server settles the payment's OWN amount —
 * nothing the client types decides how much arrives; the note is the reviewer's, optional.
 */
export const paymentReceiptApproveRequestSchema = z.object({
  idempotencyKey: z.string().min(8).max(255),
  confirm: z.literal(true),
  note: z.string().trim().max(500).optional(),
});
export type PaymentReceiptApproveRequest = z.infer<typeof paymentReceiptApproveRequestSchema>;

/** R12 F3 item 8: rejecting one. The reason is MANDATORY — the customer is told it. */
export const paymentReceiptRejectRequestSchema = z.object({
  idempotencyKey: z.string().min(8).max(255),
  reason: z.string().trim().min(1).max(500),
});
export type PaymentReceiptRejectRequest = z.infer<typeof paymentReceiptRejectRequestSchema>;

/**
 * R12 F3 item 8: crediting what the reviewer judged arrived to the customer's wallet. The
 * amount is minor units as a decimal string (bounded by the ledger on the server); `confirm:
 * true` because it moves money.
 */
export const paymentReceiptCreditRequestSchema = z.object({
  idempotencyKey: z.string().min(8).max(255),
  amountMinor: z.string().regex(/^[0-9]{1,19}$/u),
  confirm: z.literal(true),
  note: z.string().trim().max(500).optional(),
});
export type PaymentReceiptCreditRequest = z.infer<typeof paymentReceiptCreditRequestSchema>;

/** "Ask the provider again" on an `UNKNOWN` gateway payment: a database write only. */
export const paymentReinquireRequestSchema = z.object({
  idempotencyKey: z.string().min(8).max(255),
});
export type PaymentReinquireRequest = z.infer<typeof paymentReinquireRequestSchema>;

/** `requested` is false when a request was already recorded within the last minute. */
export const paymentReinquireResponseSchema = z.object({ requested: z.boolean() });
export type PaymentReinquireResponse = z.infer<typeof paymentReinquireResponseSchema>;

// --- Payment timeline (WP17) --------------------------------------------------

/**
 * The most entries one timeline returns. A longer history says `truncated: true` rather
 * than dropping entries silently. Two hundred is far above what one payment produces
 * (a handful of receipts, a few refunds, one notification per kind), so reaching it is
 * itself a signal worth showing.
 */
export const PAYMENT_TIMELINE_MAX_ENTRIES = 200;

/**
 * The parts of a payment's history that sit behind a permission OTHER than
 * `payments.view`, each the permission that already guards the same fact elsewhere:
 * receipts behind `receipts.view`, refunds behind `refunds.view`, and the wallet ledger
 * behind `users.view`, the order's settlement, fulfilment and refund behind `orders.view`,
 * and the payment's audit rows behind `audit.view` (Payment Operations Center). A section
 * the viewer may not see is WITHHELD and named in the response, so an empty history is
 * never mistaken for a complete one.
 */
export const PAYMENT_TIMELINE_SECTIONS = [
  'RECEIPTS',
  'REFUNDS',
  'WALLET',
  'ORDER',
  'AUDIT',
] as const;
export type PaymentTimelineSection = (typeof PAYMENT_TIMELINE_SECTIONS)[number];

/**
 * Every kind of entry, in the order two entries at the same instant are shown.
 *
 * Each is a fact some flow has ALREADY written; the timeline assembles, it does not
 * record. `docs/wp17-payment-phase3-audit.md` F4 names the column behind each one and how
 * truthful its timestamp is. `REFUND_CLOSED_FAILED` is timed by the refund row's
 * `updated_at`: a FAILED refund is terminal in the database (migration 0073) and only a
 * conditional write from an open state reaches it, so that is the time it failed.
 *
 * The gateway kinds (Payment Operations Center, program §10) are read from the one
 * `gateway_invoices` row, which keeps the LATEST inquiry and the LATEST webhook rather than a
 * log of each: `GATEWAY_INQUIRY` and `GATEWAY_WEBHOOK_HINT` are therefore "the last one, at
 * this time" — the webhook entry carries how many arrived — and never a fabricated series.
 * `PAYMENT_OUTCOME_UNKNOWN` is the lane's own `payment.lose_track` audit row, its machine
 * reason (a mismatch) included; `AUDIT_RECORDED` is every audit row on the payment, behind
 * `audit.view`. The order kinds are the settling order's own timestamps and the operation
 * that delivers what it bought (`PURCHASED_AS`), behind `orders.view`.
 */
export const PAYMENT_TIMELINE_KINDS = [
  'PAYMENT_CREATED',
  'GATEWAY_INVOICE_REQUESTED',
  'GATEWAY_INVOICE_CREATED',
  'CUSTOMER_SIGNALLED',
  /** R4 A1: the customer pressed «🔄 تغییر شماره کارت» and was shown another card. */
  'DESTINATION_SWITCHED',
  'RECEIPT_SUBMITTED',
  'GATEWAY_WEBHOOK_HINT',
  'GATEWAY_INQUIRY',
  /**
   * R8 A6: the gateway's rejection reasons, once per change (the
   * `gateway_invoice.provider_rejection_reasons` audit row, under `payments.view`). Tokens only.
   */
  'GATEWAY_REJECT_REASONS',
  'GATEWAY_REINQUIRE_REQUESTED',
  'PROVIDER_REVIEW_OPENED',
  'PAYMENT_OUTCOME_UNKNOWN',
  'PAYMENT_CONFIRMED',
  'PAYMENT_RESOLVED',
  'GATEWAY_OUTCOME',
  'GATEWAY_LATE_COMPLETION',
  /**
   * R8 A6: a late gateway approval credited to the wallet — the `GATEWAY_LATE_CREDIT` ledger
   * entry, behind `users.view` with the rest of the WALLET section, in place of a plain
   * `WALLET_ENTRY` for that entry.
   */
  'GATEWAY_LATE_CREDITED',
  'RECEIPT_CREDITED',
  'ORDER_SETTLED',
  'ORDER_FULFILMENT',
  'WALLET_ENTRY',
  'REFUND_REQUESTED',
  'REFUND_COMPLETED',
  'REFUND_CLOSED_FAILED',
  'ORDER_REFUNDED',
  'CUSTOMER_NOTIFIED',
  'AUDIT_RECORDED',
] as const;
export type PaymentTimelineKind = (typeof PAYMENT_TIMELINE_KINDS)[number];

const timelineAt = { at: z.iso.datetime() };
const timelineMoney = { amountMinor: z.string(), currency: z.enum(CURRENCY_CODES) };

/**
 * One entry. No free text of any kind — not the evidence note, not a resolution note,
 * not a refund reason, not a receipt caption. Those are on the detail and refund cards,
 * behind the same permissions, and a second copy is a second place for an operator's
 * words about somebody's bank transfer to leak. Administrator ids are included where
 * the detail already returns them.
 */
export const paymentTimelineEntrySchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('PAYMENT_CREATED'),
    ...timelineAt,
    method: z.enum(PAYMENT_METHODS),
    ...timelineMoney,
  }),
  z.object({ kind: z.literal('CUSTOMER_SIGNALLED'), ...timelineAt }),
  /*
   * R4 A1: one press of «🔄 تغییر شماره کارت». The accounts by id and the new card's last four
   * digits — never the account's label, which is an operator's free text, and never the
   * whole card number, which `paymentDestinationViewSchema` keeps out of this bundle.
   */
  z.object({
    kind: z.literal('DESTINATION_SWITCHED'),
    ...timelineAt,
    /** 1 for the first press, 2 for the second, … */
    sequence: z.number().int().positive(),
    fromAccountId: z.string(),
    toAccountId: z.string(),
    cardLast4: z.string().regex(/^\d{4}$/u),
  }),
  z.object({
    kind: z.literal('RECEIPT_SUBMITTED'),
    ...timelineAt,
    receiptId: z.string(),
    receiptKind: z.enum(PAYMENT_RECEIPT_KINDS),
  }),
  z.object({
    kind: z.literal('PAYMENT_CONFIRMED'),
    ...timelineAt,
    evidenceKind: z.enum(PAYMENT_EVIDENCE_KINDS),
    adminId: z.string().nullable(),
  }),
  z.object({
    kind: z.literal('PAYMENT_RESOLVED'),
    ...timelineAt,
    state: z.enum(PAYMENT_RESOLVED_STATES),
    adminId: z.string().nullable(),
  }),
  z.object({
    kind: z.literal('RECEIPT_CREDITED'),
    ...timelineAt,
    ...timelineMoney,
    adminId: z.string(),
  }),
  z.object({
    kind: z.literal('WALLET_ENTRY'),
    ...timelineAt,
    entryId: z.string(),
    direction: z.enum(LEDGER_DIRECTIONS),
    reason: z.enum(LEDGER_REASONS),
    ...timelineMoney,
  }),
  z.object({
    kind: z.literal('REFUND_REQUESTED'),
    ...timelineAt,
    refundId: z.string(),
    channel: refundChannelSchema,
    ...timelineMoney,
    /** Null for the automatic refund of an order that could not be delivered. */
    adminId: z.string().nullable(),
  }),
  z.object({
    kind: z.literal('REFUND_COMPLETED'),
    ...timelineAt,
    refundId: z.string(),
    ...timelineMoney,
    adminId: z.string().nullable(),
  }),
  z.object({
    kind: z.literal('REFUND_CLOSED_FAILED'),
    ...timelineAt,
    refundId: z.string(),
    ...timelineMoney,
  }),
  z.object({
    kind: z.literal('GATEWAY_INVOICE_REQUESTED'),
    ...timelineAt,
    provider: paymentGatewayProviderSchema,
    /** Where creating the invoice got to: `CREATED`, refused, lost or still waiting. */
    creationState: z.enum(GATEWAY_INVOICE_CREATION_STATES),
    /** The provider's documented refusal code, or Nexa's own machine note. */
    errorCode: z.string().nullable(),
  }),
  z.object({
    kind: z.literal('GATEWAY_INVOICE_CREATED'),
    ...timelineAt,
    provider: paymentGatewayProviderSchema,
    providerInvoiceId: z.string().nullable(),
  }),
  z.object({
    kind: z.literal('GATEWAY_WEBHOOK_HINT'),
    /** When the LAST webhook arrived. A hint: it schedules an inquiry and decides nothing. */
    ...timelineAt,
    provider: paymentGatewayProviderSchema,
    statusHint: z.string().nullable(),
    webhookCount: z.number().int(),
    /**
     * R9 C1: the `credit_amount` the LAST webhook reported, a decimal string in the provider's
     * own unit (`providerUnit`), or null when none was. Provider metadata: the wallet is
     * credited with the payment's principal by the inquiry, never with this. Defaulted so an
     * entry from the previous release reads "none".
     */
    creditAmount: z.string().nullable().default(null),
    providerUnit: z.string().nullable().default(null),
    /** True when `creditAmount` is neither the principal nor what Nexa invoiced (an alert). */
    creditAmountDiffers: z.boolean().default(false),
  }),
  z.object({
    kind: z.literal('GATEWAY_INQUIRY'),
    /**
     * When the LAST inquiry was answered — the only approval this installation trusts. With an
     * `errorCode` the inquiry failed, and `providerStatus`/`providerPaid` are null: the row
     * keeps an EARLIER answer's status, which is not this inquiry's result.
     */
    ...timelineAt,
    provider: paymentGatewayProviderSchema,
    providerStatus: z.string().nullable(),
    providerPaid: z.boolean().nullable(),
    errorCode: z.string().nullable(),
  }),
  z.object({
    kind: z.literal('GATEWAY_REINQUIRE_REQUESTED'),
    /**
     * One operator "ask again" that was recorded, from its audit row — one entry per request.
     * Not the invoice's request column, which the inquiry that answers it clears.
     */
    ...timelineAt,
  }),
  z.object({
    kind: z.literal('PROVIDER_REVIEW_OPENED'),
    ...timelineAt,
    /** The settlement deadline the review opened, frozen. */
    until: z.iso.datetime(),
  }),
  z.object({
    kind: z.literal('PAYMENT_OUTCOME_UNKNOWN'),
    ...timelineAt,
    /** The lane's machine reason when it was a mismatch hold; null for a lapsed review. */
    reason: z.string().nullable(),
    providerStatus: z.string().nullable(),
  }),
  z.object({
    kind: z.literal('GATEWAY_OUTCOME'),
    ...timelineAt,
    outcome: z.enum(GATEWAY_INVOICE_OUTCOMES),
  }),
  z.object({ kind: z.literal('GATEWAY_LATE_COMPLETION'), ...timelineAt }),
  z.object({
    kind: z.literal('GATEWAY_LATE_CREDITED'),
    ...timelineAt,
    entryId: z.string(),
    ...timelineMoney,
  }),
  z.object({
    kind: z.literal('GATEWAY_REJECT_REASONS'),
    /** When the gateway's reasons were first observed (or changed). */
    ...timelineAt,
    providerStatus: z.string().nullable(),
    /** The reasons that are machine tokens (`low_balance`), in the provider's order. */
    reasons: z.array(z.string().regex(/^[A-Za-z0-9_.:-]{1,64}$/u)).max(20),
    /**
     * How many reasons were prose rather than a token, and so are not carried: the timeline
     * holds no free text. The payment's detail and its audit row show them.
     */
    withheldCount: z.number().int().nonnegative(),
  }),
  z.object({ kind: z.literal('ORDER_SETTLED'), ...timelineAt, orderId: z.string() }),
  z.object({
    kind: z.literal('ORDER_FULFILMENT'),
    /** When the delivering operation ended; when it was planned, while it has not. */
    ...timelineAt,
    orderId: z.string(),
    operationType: z.enum(OPERATION_TYPES),
    operationState: z.enum(OPERATION_STATES),
  }),
  z.object({ kind: z.literal('ORDER_REFUNDED'), ...timelineAt, orderId: z.string() }),
  z.object({
    internalNote: z.string().nullable().optional(),
    kind: z.literal('AUDIT_RECORDED'),
    ...timelineAt,
    auditId: z.string(),
    /** The machine action code. Never `before`/`after`, never a note. */
    action: z.string(),
    actorType: z.enum(ACTOR_TYPES),
    /** The administrator, when an administrator acted; null for anyone else. */
    adminId: z.string().nullable(),
    result: z.enum(AUDIT_RESULTS),
  }),
  z.object({
    kind: z.literal('CUSTOMER_NOTIFIED'),
    /** When the fact was queued for the customer, not when it reached them. */
    ...timelineAt,
    notificationKind: z.enum(CUSTOMER_NOTIFICATION_KINDS),
    deliveryState: z.enum(CUSTOMER_NOTIFICATION_STATES),
    resolvedAt: z.iso.datetime().nullable(),
  }),
]);
export type PaymentTimelineEntry = z.infer<typeof paymentTimelineEntrySchema>;

export const paymentTimelineResponseSchema = z.object({
  paymentId: z.string(),
  entries: z.array(paymentTimelineEntrySchema).max(PAYMENT_TIMELINE_MAX_ENTRIES),
  withheld: z.array(z.enum(PAYMENT_TIMELINE_SECTIONS)),
  truncated: z.boolean(),
});
export type PaymentTimelineResponse = z.infer<typeof paymentTimelineResponseSchema>;

export const WALLET_ROUTES = {
  balance: (customerId: string) => `/users/${encodeURIComponent(customerId)}/wallet`,
  entries: (customerId: string) => `/users/${encodeURIComponent(customerId)}/wallet/entries`,
  adjust: (customerId: string) => `/users/${encodeURIComponent(customerId)}/wallet/adjust`,
} as const;

export const PAYMENT_ROUTES = {
  list: '/payments',
  detail: (id: string) => `/payments/${encodeURIComponent(id)}`,
  /*
   * There is no confirm and no reject here, and that is Payment File 02 §10: card-to-card
   * review is performed only in Telegram, and the Web Admin is read-only for it. The two
   * routes this contract used to name are removed rather than hidden, so a client cannot
   * reach a mutation no surface offers (D3). The Telegram surface calls the same service.
   */
  /** What a customer sent against one payment, under `receipts.view`. */
  receipts: (id: string) => `/payments/${encodeURIComponent(id)}/receipts`,
  /**
   * The BYTES of one receipt, by receipt id rather than by file id.
   *
   * Under `/payments` because that is what it belongs to, and keyed on the receipt so
   * `file_id` never leaves this process: it is what `getFile` takes, it is bot-scoped,
   * and handing it to a browser would let anything achieving script execution on the
   * admin page fetch the file from Telegram with the installation's own bot. That is
   * the rule `bot_instance.bot_token` has had since Phase 0, applied to the identifier
   * that stands in for it.
   */
  receiptContent: (paymentId: string, receiptId: string) =>
    `/payments/${encodeURIComponent(paymentId)}/receipts/${encodeURIComponent(receiptId)}/content`,
  /**
   * What has happened to one payment, assembled from facts already recorded (WP17).
   * Read-only, under `payments.view`, with the receipt, refund and wallet sections each
   * behind their own permission — `paymentTimelineResponseSchema`.
   */
  timeline: (id: string) => `/payments/${encodeURIComponent(id)}/timeline`,
  /**
   * Resolving an `UNKNOWN` gateway payment from the provider's RECORDED answer
   * (`docs/tonpays-telegram-gateway-audit.md` §9.6.4), under `payments.reconcile`. This is
   * not the card-to-card confirm the comment above excludes: the operator chooses nothing
   * the inquiry evidence does not already show, and the server re-decides it under the lock.
   */
  reconcile: (id: string) => `/payments/${encodeURIComponent(id)}/reconcile`,
  /** NEXA-OWNER-BATCH-1 PR-5: an operator delivers a late completion, or credits it to the wallet. */
  lateDecision: (id: string) => `/payments/${encodeURIComponent(id)}/late-decision`,
  operate: (id: string) => `/payments/${encodeURIComponent(id)}/operations`,
  /** Bring the next provider inquiry of an `UNKNOWN` gateway payment forward: a row write only. */
  reinquire: (id: string) => `/payments/${encodeURIComponent(id)}/reinquire`,
  /*
   * R12 F3 item 8 (owner decision: card-to-card review happens in BOTH places — this reverses
   * Payment File 02 §10's "Telegram only"). The three dispositions of a card-to-card receipt,
   * each through the SAME application method the Telegram panel calls
   * (`PaymentService.confirmManualTransfer`, `rejectManualTransfer`,
   * `ReceiptDispositionService.creditToWallet`): no parallel settlement, the same permissions
   * (`receipts.review`; the credit also `users.wallet.credit`), the same audit, the same
   * idempotency namespace and the same conditional PENDING edge, so a decision taken here and
   * one taken in Telegram are mutually exclusive and the loser is told which won.
   */
  receiptApprove: (id: string) => `/payments/${encodeURIComponent(id)}/receipt/approve`,
  receiptReject: (id: string) => `/payments/${encodeURIComponent(id)}/receipt/reject`,
  receiptCredit: (id: string) => `/payments/${encodeURIComponent(id)}/receipt/credit`,
} as const;

/**
 * One receipt as the browser receives it. `PaymentReceiptView`'s wire form.
 *
 * `fileId` is absent, and `packages/contracts/src/payment-receipts.ts` states why at
 * length. `fileSize` is a NUMBER here rather than a string: a receipt is bounded by
 * `PAYMENT_RECEIPT_MAX_BYTES` and so cannot reach the range that makes `Money` a string
 * on the wire — the rule is about values that can exceed 2^53, not about every integer.
 */
export const paymentReceiptViewSchema = z.object({
  id: uuidV7Schema,
  kind: z.enum(PAYMENT_RECEIPT_KINDS),
  fileUniqueId: z.string(),
  mimeType: z.string().nullable(),
  fileSize: z.number().int().nonnegative().nullable(),
  fileName: z.string().nullable(),
  createdAt: z.iso.datetime(),
});

export const paymentReceiptListResponseSchema = z.object({
  receipts: z.array(paymentReceiptViewSchema),
});
export type PaymentReceiptListResponse = z.infer<typeof paymentReceiptListResponseSchema>;

// --- Manual-transfer accounts -------------------------------------------------

/**
 * One configured destination, as the Web Admin renders it.
 *
 * The card number and the Sheba are returned IN FULL, and that is deliberate rather than
 * an oversight in a codebase that refuses to return a panel credential. They are not
 * secrets: this installation PUBLISHES them, to every customer who chooses to pay out of
 * band, and an operator who cannot read the value cannot check it against their bank.
 * `docs/conventions.md` states the rule directly — a setting surface returns its current
 * value, and "the only way to read a price is to overwrite it" is the legacy defect it
 * names.
 *
 * The masking the Web Admin applies in its LIST is presentation: an operator's screen in
 * a shared office is a different threat from a response body, and the edit form shows the
 * whole number because that is where it is checked.
 */
export const paymentAccountSchema = z.object({
  id: z.string(),
  label: z.string(),
  bankName: z.string(),
  holderName: z.string(),
  cardNumber: z.string(),
  iban: z.string().nullable(),
  enabled: z.boolean(),
  /** At most one per tenant, and it is always enabled. Both are database constraints. */
  isDefault: z.boolean(),
  sortOrder: z.number().int(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type PaymentAccountView = z.infer<typeof paymentAccountSchema>;

/**
 * Every account this tenant has, with no cursor.
 *
 * The one list in this API that is not a keyset page, because
 * `PAYMENT_ACCOUNT_MAX_PER_TENANT` makes it complete by construction. A paginated
 * configuration screen silently omits the row an operator is looking for; a bound the
 * create path enforces does not.
 */
export const paymentAccountListResponseSchema = z.object({
  accounts: z.array(paymentAccountSchema),
});
export type PaymentAccountListResponse = z.infer<typeof paymentAccountListResponseSchema>;

export const paymentAccountResponseSchema = z.object({ account: paymentAccountSchema });
export type PaymentAccountResponse = z.infer<typeof paymentAccountResponseSchema>;

/**
 * A create, which carries the fields plus the two decisions that are not fields.
 *
 * `enabled` and `makeDefault` are separate from `paymentAccountInputSchema` because they
 * are not properties of the account — they are the tenant's disposition towards it, and
 * the update path changes each through its own endpoint so that "I edited a card number"
 * and "I changed where money goes" are two different audit rows.
 *
 * The FIRST enabled account a tenant creates becomes the default whether or not
 * `makeDefault` is set, and the service says why: a tenant with one account and no
 * default has a manual-transfer button that refuses, which is a configuration screen
 * that looks complete and is not.
 */
export const createPaymentAccountRequestSchema = paymentAccountInputSchema.extend({
  idempotencyKey: z.string().min(8).max(255),
  enabled: z.boolean(),
  makeDefault: z.boolean(),
});
export type CreatePaymentAccountRequest = z.input<typeof createPaymentAccountRequestSchema>;

/**
 * An edit of the account's own fields, and only those.
 *
 * It cannot enable, disable or promote — those are the endpoints below. Every field is
 * required rather than patchable, because a partial write of a payment destination is how
 * a card number ends up beside the wrong holder name: the form shows all four, the
 * operator retypes the card and the holder stays as it was. The surface submits what it
 * rendered.
 *
 * Editing does NOT touch any payment already issued against this account. That is the
 * whole purpose of `payment_destinations`, and it is enforced by a trigger rather than by
 * this comment.
 */
export const updatePaymentAccountRequestSchema = paymentAccountInputSchema.extend({
  idempotencyKey: z.string().min(8).max(255),
});
export type UpdatePaymentAccountRequest = z.input<typeof updatePaymentAccountRequestSchema>;

/**
 * Enabling or disabling one account.
 *
 * Disabling the DEFAULT is refused with `PAYMENT_ACCOUNT_DISABLED` rather than silently
 * promoting somebody else: which account money should arrive in next is the operator's
 * decision, and a system that picks one for them has made a financial choice nobody
 * recorded.
 */
export const setPaymentAccountEnabledRequestSchema = z.object({
  idempotencyKey: z.string().min(8).max(255),
  enabled: z.boolean(),
});
export type SetPaymentAccountEnabledRequest = z.infer<typeof setPaymentAccountEnabledRequestSchema>;

/** Promoting one account to be the destination new payments are issued against. */
export const setDefaultPaymentAccountRequestSchema = z.object({
  idempotencyKey: z.string().min(8).max(255),
});
export type SetDefaultPaymentAccountRequest = z.infer<typeof setDefaultPaymentAccountRequestSchema>;

export const PAYMENT_ACCOUNT_ROUTES = {
  list: '/payment-accounts',
  create: '/payment-accounts',
  update: (id: string) => `/payment-accounts/${encodeURIComponent(id)}`,
  enabled: (id: string) => `/payment-accounts/${encodeURIComponent(id)}/enabled`,
  makeDefault: (id: string) => `/payment-accounts/${encodeURIComponent(id)}/default`,
} as const;

// --- Refunds -----------------------------------------------------------------

/**
 * One refund, as the Web Admin renders it beneath the payment it reverses.
 *
 * The amount is a decimal STRING of minor units with its currency beside it, for the
 * reason every other amount in this API is: JSON has no bigint and a `number` is the
 * float the money model refuses, silently, above 2^53.
 *
 * Both actor fields and both timestamps are here, and that is the whole point of the
 * shape: a refund nobody can attribute is the legacy `/admin/logs`, a free-text sentence
 * with no entity and no before/after. `completedByAdminId` is null until somebody
 * completes it, which for the manual channel is the only thing that makes the money
 * actually gone.
 */
export const refundSchema = z.object({
  id: z.string(),
  paymentId: z.string(),
  orderId: z.string().nullable(),
  customerId: z.string(),
  state: refundStateSchema,
  channel: refundChannelSchema,
  amountMinor: z.string(),
  currency: z.enum(CURRENCY_CODES),
  reason: z.string(),
  requestedByAdminId: z.string().nullable(),
  completedByAdminId: z.string().nullable(),
  /** The bank reference or note an operator recorded when the money actually left. */
  externalReference: z.string().nullable(),
  completionNote: z.string().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  completedAt: z.iso.datetime().nullable(),
});
export type RefundView = z.infer<typeof refundSchema>;

/**
 * A payment's refunds, with the server's own arithmetic beside them.
 *
 * `refundableMinor` travels WITH the list rather than being recomputed by the browser,
 * because the browser would be a second opinion about how much money is left to give
 * back — and the one that disagrees is the one an operator acts on. The server's figure
 * is derived inside a transaction under a lock; this field is a render of that.
 *
 * `refundable` is false for a payment that cannot be refunded AT ALL — never settled,
 * or a method this release has no channel for — which is a different fact from a
 * refundable amount of zero, and a surface that conflated them would offer a button for
 * a gateway payment nobody can reverse.
 */
export const refundListResponseSchema = z.object({
  refunds: z.array(refundSchema),
  paidMinor: z.string(),
  consumedMinor: z.string(),
  refundableMinor: z.string(),
  currency: z.enum(CURRENCY_CODES),
  refundable: z.boolean(),
  /**
   * Roadmap E3 (`docs/refund-audit.md`): WHY `refundable` is false — the same reason the
   * write path refuses with (`REFUND_NOT_PERMITTED`'s `reason`), from the one decision
   * (`RefundService.refusalFor`). Null when the payment can be refunded. A surface names the
   * reason and what exists instead, rather than a sentence listing every possibility.
   * Defaulted on parse, so a reader holding the previous release's response reads "not said".
   */
  refusalReason: z.enum(REFUND_REFUSAL_REASONS).nullable().default(null),
});
export type RefundListResponse = z.infer<typeof refundListResponseSchema>;

export const refundResponseSchema = z.object({ refund: refundSchema });
export type RefundResponse = z.infer<typeof refundResponseSchema>;

/**
 * One compensation: a refund this installation made AUTOMATICALLY, to the customer's
 * wallet, because what they paid for could not be delivered (Payment File 02 §13 and
 * §21, `docs/payments-file02-design.md` D7).
 *
 * A read of `refunds` with reason `UNDELIVERABLE` and channel `WALLET_CREDIT` joined to
 * the payment and the customer — not a second record. `principalMinor` is the payment's
 * own amount and `creditedMinor` the refund's; the two are equal for every compensation
 * `RefundService.refundUndeliverable` writes, and both are shown because §21 asks for
 * both and a difference would be the thing an operator needs to see.
 */
export const compensationSchema = z.object({
  refundId: z.string(),
  paymentId: z.string(),
  /** PR-C: the payment's tracking code and the order's short code, printed instead of uuids. */
  paymentCode: z.string().nullable().default(null),
  orderId: z.string().nullable(),
  orderCode: z.string().nullable().default(null),
  customerId: z.string(),
  customerTelegramUserId: z.string().nullable(),
  customerUsername: z.string().nullable(),
  principalMinor: z.string(),
  creditedMinor: z.string(),
  currency: z.enum(CURRENCY_CODES),
  reason: z.string(),
  state: refundStateSchema,
  createdAt: z.iso.datetime(),
  completedAt: z.iso.datetime().nullable(),
});
export type CompensationView = z.infer<typeof compensationSchema>;

export const COMPENSATION_PAGE_DEFAULT = 25;
export const COMPENSATION_PAGE_MAX = 100;

/** Keyset paging over `(created_at, id)`, newest-last, the shape every list here uses. */
export const compensationListQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(COMPENSATION_PAGE_MAX).optional(),
  cursor: z.string().min(1).max(255).optional(),
});
export type CompensationListQuery = z.infer<typeof compensationListQuerySchema>;

export const compensationListResponseSchema = z.object({
  compensations: z.array(compensationSchema),
  nextCursor: z.string().nullable(),
});
export type CompensationListResponse = z.infer<typeof compensationListResponseSchema>;

/** Read-only, under `payments.view`. There is no write: a compensation is automatic. */
export const COMPENSATION_ROUTES = {
  list: '/compensations',
} as const;

export const REFUND_ROUTES = {
  /** Every refund against one payment, plus what is left to refund. */
  list: (paymentId: string) => `/payments/${encodeURIComponent(paymentId)}/refunds`,
  /** Requests one. The amount is bounded server-side; this body is a proposal. */
  request: (paymentId: string) => `/payments/${encodeURIComponent(paymentId)}/refunds`,
  /** Records that the external transfer actually happened. The manual channel's second step. */
  complete: (refundId: string) => `/refunds/${encodeURIComponent(refundId)}/completion`,
  /** Abandons a refund, releasing its amount back to the refundable balance. */
  fail: (refundId: string) => `/refunds/${encodeURIComponent(refundId)}/failure`,
} as const;

// --- Payment gateways --------------------------------------------------------

/**
 * One configured payment route, as the Web Admin renders it.
 *
 * `provider` is the identity — there is no id, because a route is `(tenant, provider)`
 * and `payment-gateways.ts` records why. `settlesVia` and `requiresCredentials` are
 * echoed from the descriptor rather than stored, so the screen can say what a route
 * actually does without the client holding a copy of the catalogue.
 *
 * Nothing sensitive is in here, and nothing can be: this release stores no credential
 * for any route, and the field does not exist to omit. When one does, it will follow the
 * panels rule — the projection selects a set-at timestamp and never a ciphertext, and
 * never a masked stand-in either, because `********` can be resubmitted as a password.
 *
 * The amounts are STRINGS. `bigint` has no JSON form, and `MoneyWire` is the shape this
 * API already uses for every other amount; a `number` here would be the float the money
 * model refuses, silently, above 2^53.
 */
export const paymentGatewaySchema = z.object({
  provider: paymentGatewayProviderSchema,
  status: paymentGatewayStatusSchema,
  rolloutAudience: paymentGatewayRolloutAudienceSchema.optional(),
  tetraPayEnvironment: z.enum(TETRAPAY_ENVIRONMENTS).optional(),
  /** `null` means the product's own name for this route, which is what a fresh row holds. */
  displayName: z.string().nullable(),
  instructions: z.string().nullable(),
  /**
   * The bounds, in minor units as decimal STRINGS, with `0` meaning unbounded.
   *
   * Strings because JSON has no bigint and a `number` here is the float the money model
   * refuses, silently, above 2^53. One `currency` for both, because both are in the
   * installation's `sales.currency` — a route does not carry a denomination of its own,
   * and `payment-gateways.ts` records why one would be a second denomination with no
   * conversion to reach it.
   */
  minAmountMinor: z.string(),
  maxAmountMinor: z.string(),
  /*
   * `salesCurrencyCodeSchema`, NOT `CURRENCY_CODES`.
   *
   * A route's bounds are compared against an amount denominated in `sales.currency`,
   * which is one of two codes — and `money.ts` records why that constant exists: the
   * products form once offered all five, three of which the store cannot sell in, and
   * Codex found it. Widening this field would put the same defect on this screen.
   */
  currency: salesCurrencyCodeSchema,
  eligibility: z.object({
    activateAfterPayments: z.number().int(),
    deactivateAfterPayments: z.number().int(),
    activateAfterAccountDays: z.number().int(),
  }),
  sortOrder: z.number().int(),
  /**
   * The top-up gift this route promises, a whole percentage of a top-up's principal
   * (Payment File 02 §17, D5). `0` is no gift. Each top-up SNAPSHOTS it when created, so
   * changing it here changes only top-ups created afterwards.
   */
  topupCashbackPercent: z.number().int(),
  /**
   * The customer's gateway fee in basis points (WP18): `525` is 5.25 %, `0` is none. Only
   * a route that settles through `GATEWAY` can carry one. Each attempt SNAPSHOTS it when
   * created. Defaulted on parse for a response from the previous release.
   */
  customerFeeBasisPoints: z.number().int().default(0),
  /** Per purpose (customer UX completion §D/§F): what the route may be offered FOR. */
  allowServicePurchase: z.boolean(),
  allowWalletTopup: z.boolean(),
  /**
   * R11 B7: whether the route is offered only to customers with a verified phone number.
   * Applied only while `phone_verification` is on. Defaulted on parse for a response from
   * the previous release.
   */
  requiresVerifiedPhone: z.boolean().default(false),
  /** The TONPAYS route's payment link (bot or web); `TELEGRAM_BOT` on every other route and on a response from the previous release. */
  tonpaysPaymentLink: tonPaysPaymentLinkSchema.default('TELEGRAM_BOT'),
  tonpaysV2Mode: tonPaysV2ModeSchema.optional(),
  tonpaysV2Source: tonPaysV2SourceSchema.optional(),
  tonpaysV2WebOrigin: tonPaysV2WebOriginSchema.nullable().optional(),
  tonpaysV2ReturnUrl: tonPaysV2ReturnUrlSchema.nullable().optional(),
  /**
   * The route's credential STATE (WP11A), never its value.
   *
   * `required` is the descriptor's `requiresCredentials`; `setAt` is when the API key was
   * last replaced, or null when none is stored. There is no masked stand-in: a
   * `********` a form can echo back is a value somebody can resubmit as the key, which is
   * the rule panels already follow. The screen says "configured" from `setAt` alone.
   */
  credential: z
    .object({
      required: z.boolean(),
      setAt: z.iso.datetime().nullable(),
      /**
       * A route whose provider SIGNS its webhooks (`webhookSecret` in the descriptor,
       * NOWPayments' IPN secret): whether one is required and when it was last replaced.
       * The same rule as the key — a set-at time, never a value, never a masked stand-in.
       */
      webhookSecretRequired: z.boolean().default(false),
      /**
       * Whether the route can STORE a webhook secret at all (`webhookSecret` in the descriptor).
       * True beside `webhookSecretRequired` for NOWPayments, and alone for TetraPay, whose
       * secret is optional: the route is enabled without one and its webhook is then only an
       * unauthenticated hint.
       */
      webhookSecretSupported: z.boolean().default(false),
      webhookSecretSetAt: z.iso.datetime().nullable().default(null),
      /**
       * The operator's last credential check against the provider (a read-only call made
       * with the stored key): when, and its machine result — `ok`, or the classified code.
       * Never a body, a header or the key.
       */
      lastCheckAt: z.iso.datetime().nullable().default(null),
      lastCheckResult: z.string().nullable().default(null),
      /**
       * A route whose provider authorises its inquiry with a SEPARATE key (`verifyKey` in
       * the descriptor, CentralPay's verify key): whether one is required and when it was
       * last replaced. A set-at time, never a value, never a masked stand-in.
       */
      verifyKeyRequired: z.boolean().default(false),
      verifyKeySetAt: z.iso.datetime().nullable().default(null),
    })
    // Defaulted, like the D7 fields: a response from the previous release has neither.
    .default({
      required: false,
      setAt: null,
      webhookSecretRequired: false,
      webhookSecretSupported: false,
      webhookSecretSetAt: null,
      lastCheckAt: null,
      lastCheckResult: null,
      verifyKeyRequired: false,
      verifyKeySetAt: null,
    }),
  /**
   * The URL this installation sends the gateway as its webhook, GENERATED and never
   * typed (WP11A §14). Null for a route that takes no callback, or while the installation
   * has no registered public origin — in which case the gateway is asked without one and
   * reconciliation alone decides. Shown for diagnostics only.
   */
  callbackUrl: z.string().nullable().default(null),
  /**
   * The username of the bot a `returnToBot` route's `callback_url` points at (TetraPay), read
   * from the stored bot and never typed here: a second source could disagree with the bot that
   * actually serves the customer. Null for every other route, or while no active bot has one.
   */
  botUsername: z.string().nullable().default(null),
  /**
   * `TEMPORARILY_UNAVAILABLE` (TetraPay's daily limit): until when the provider's `DAILY_LIMIT_REACHED`
   * hides the route (00:00 Tehran), or null. Informational; the route returns by itself.
   */
  hiddenUntil: z.iso.datetime().nullable().default(null),
  /**
   * Round 10 C1: an `operatorEndpoint` route's bridge (the custom gateway): the `https://` base
   * URL the operator configured and the callback IP allow-list (empty: no address check). Not a
   * secret, so shown as stored. Null for every other route, and from the previous release.
   */
  endpoint: z
    .object({
      baseUrl: z.string().nullable(),
      ipAllowlist: z.array(z.string()),
    })
    .nullable()
    .default(null),
  /**
   * A `FIXED_RATE` route's conversion (Package A): `rateRequired` says the form shows the
   * field and enabling needs it; `rateMinor` is the stored rate — sales-currency minor
   * units per provider unit (Stars: Toman per Star) — as a decimal string, or null.
   */
  conversion: z
    .object({
      rateRequired: z.boolean(),
      rateMinor: z.string().nullable(),
    })
    .default({ rateRequired: false, rateMinor: null }),
  /*
   * The descriptor's `settlesVia` is NOT here, and `requiresCredentials` is only as
   * `credential.required` above (WP11A), which the key form needs.
   *
   * They were, and nothing read them: with one operable route `settlesVia` always says
   * the same thing and there is no credential field to gate. `PAYMENT_GATEWAY_DESCRIPTORS`
   * is where they live and a unit test is what consumes them; a response field with no
   * reader is the placeholder abstraction the conventions refuse, and the i18n checker
   * found the label for one of them rendering nowhere. They land with the second route,
   * which is what makes either of them worth showing.
   */
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type PaymentGatewayView = z.infer<typeof paymentGatewaySchema>;

/**
 * Every route this tenant has, in display order, with no cursor.
 *
 * Complete by construction for a stronger reason than the account list's: the roster is
 * bounded by `PAYMENT_GATEWAY_PROVIDERS`, so it cannot exceed the number of routes this
 * release can operate. `WEB-BR-012` reads the same shape off the legacy panel — a fixed
 * roster with no Add Gateway.
 */
export const paymentGatewayListResponseSchema = z.object({
  gateways: z.array(paymentGatewaySchema),
  /**
   * Whether ANY route can fund a wallet top-up, and why each route cannot.
   *
   * The bot hides «💰 افزایش موجودی» when no route is offered for `WALLET_TOPUP`; this is
   * the same decision before the customer's own thresholds, so the operator can see why the
   * button is gone. `available` is true when at least one route has no blocker; `routes`
   * lists every route's blockers, empty for a route that can take top-ups. Null from the
   * previous release, which did not send it, so nothing is drawn rather than a guess.
   */
  walletTopup: z
    .object({
      available: z.boolean(),
      routes: z.array(
        z.object({
          provider: paymentGatewayProviderSchema,
          blockers: z.array(z.enum(PAYMENT_ROUTE_UNOFFERABLE_REASONS)),
        }),
      ),
    })
    .nullable()
    .default(null),
});
export type PaymentGatewayListResponse = z.infer<typeof paymentGatewayListResponseSchema>;

export const paymentGatewayResponseSchema = z.object({ gateway: paymentGatewaySchema });
export type PaymentGatewayResponse = z.infer<typeof paymentGatewayResponseSchema>;

/**
 * An edit of one route's own configuration.
 *
 * Every field is required rather than patchable, for the reason
 * `updatePaymentAccountRequestSchema` states: the form shows all of them, so the surface
 * submits what it rendered. A partial write of an eligibility triple is how a route ends
 * up with a show-after count somebody meant to clear.
 *
 * The amounts arrive as decimal STRINGS of minor units, matching every other amount this
 * API accepts. There is no currency field: a route is denominated in the installation's
 * `sales.currency`, and `payment-gateways.ts` records why a per-route currency would be
 * a second denomination with no conversion to reach it.
 *
 * It cannot switch the route on or off — that is the endpoint below, so that "I changed
 * the limits" and "I stopped accepting this route" are two different audit rows.
 */
export const updatePaymentGatewayRequestSchema = z.object({
  idempotencyKey: z.string().min(8).max(255),
  /*
   * The two text fields carry no length bound HERE, and that is deliberate.
   *
   * `paymentGatewayConfigSchema` bounds both, and it is what every caller runs — the
   * controller parses this shape and then that one, precisely so the RULES live in one
   * place. Restating a maximum here would be a second number to keep in step, and the
   * one that drifts is the one nobody tests.
   */
  displayName: z.union([z.string(), z.null()]).optional(),
  instructions: z.union([z.string(), z.null()]).optional(),
  minAmountMinor: z.string().regex(/^[0-9]{1,19}$/u),
  maxAmountMinor: z.string().regex(/^[0-9]{1,19}$/u),
  eligibility: z.object({
    activateAfterPayments: z.number().int().min(0).max(PAYMENT_GATEWAY_THRESHOLD_MAX),
    deactivateAfterPayments: z.number().int().min(0).max(PAYMENT_GATEWAY_THRESHOLD_MAX),
    activateAfterAccountDays: z.number().int().min(0).max(PAYMENT_GATEWAY_THRESHOLD_MAX),
  }),
  sortOrder: z.number().int().min(PAYMENT_GATEWAY_SORT_MIN).max(PAYMENT_GATEWAY_SORT_MAX),
  /** The top-up gift, 0–100 (D5). Required, like every other field this form renders. */
  topupCashbackPercent: topupCashbackPercentSchema,
  /**
   * The customer's gateway fee in basis points, 0–10000 (WP18). An INTEGER on the wire —
   * the Web Admin turns a typed `5.25` into `525` with `parsePercentBasisPoints`, so no
   * decimal rate ever crosses the boundary as a float. Absent keeps the stored rate.
   */
  customerFeeBasisPoints: customerFeeBasisPointsSchema.optional(),
  /** Optional on the wire for the previous release's client; `paymentGatewayConfigSchema` defaults both to true. */
  allowServicePurchase: z.boolean().optional(),
  allowWalletTopup: z.boolean().optional(),
  /** R11 B7: the route's verified-phone requirement. Absent keeps the stored switch. */
  requiresVerifiedPhone: z.boolean().optional(),
  /** The TONPAYS route's payment link. Absent keeps the stored choice. */
  tonpaysPaymentLink: tonPaysPaymentLinkSchema.optional(),
  tonpaysV2Mode: tonPaysV2ModeSchema.optional(),
  tonpaysV2Source: tonPaysV2SourceSchema.optional(),
  tonpaysV2WebOrigin: tonPaysV2WebOriginSchema.nullable().optional(),
  tonpaysV2ReturnUrl: tonPaysV2ReturnUrlSchema.nullable().optional(),
  /**
   * A `FIXED_RATE` route's rate (Package A): sales-currency minor units per provider unit,
   * a positive whole number as a decimal string, or null to clear. Absent keeps the
   * stored rate.
   */
  providerUnitRateMinor: z.union([z.string().regex(/^[1-9][0-9]{0,18}$/u), z.null()]).optional(),
});
export type UpdatePaymentGatewayRequest = z.infer<typeof updatePaymentGatewayRequestSchema>;

/**
 * Change who may start new payments through a route. Existing attempts use their own lifecycle.
 * Omit the audience to keep compatibility with status-only clients. Such clients cannot promote
 * an active pilot to public availability with an ACTIVE request.
 */
export const setPaymentGatewayStatusRequestSchema = z
  .object({
    idempotencyKey: z.string().min(8).max(255),
    status: paymentGatewayStatusSchema,
    rolloutAudience: paymentGatewayRolloutAudienceSchema.optional(),
  })
  .refine((value) => value.status === 'ACTIVE' || value.rolloutAudience === undefined, {
    path: ['rolloutAudience'],
    message: 'A rollout audience applies only to active payment gateways.',
  });
export type SetPaymentGatewayStatusRequest = z.infer<typeof setPaymentGatewayStatusRequestSchema>;

/**
 * Replacing a route's API key (WP11A). Write-only: the response is the route view,
 * which carries the credential's set-at time and never the key. There is no "clear" —
 * a route is switched off with the status command, and a key is only ever REPLACED.
 *
 * Trimmed at the ends only; a key's inner characters are the provider's business.
 * Printable ASCII, because a header value outside it is not a key any HTTP client can
 * send, and refusing it here is kinder than a create that fails with a header error.
 */
export const setPaymentGatewayCredentialRequestSchema = z.object({
  idempotencyKey: z.string().min(8).max(255),
  confirmOpenObligations: z.literal(true).optional(),
  apiKey: z
    .string()
    .transform((value) => value.trim())
    .pipe(
      z
        .string()
        .min(1)
        .max(PAYMENT_GATEWAY_API_KEY_MAX_LENGTH)
        .regex(/^[\x21-\x7E]+$/u, { message: 'must be printable ASCII with no spaces' }),
    ),
});
export type SetPaymentGatewayCredentialRequest = z.input<
  typeof setPaymentGatewayCredentialRequestSchema
>;

/**
 * Replacing a route's webhook signing secret (NOWPayments' IPN secret,
 * `docs/nowpayments-gateway-audit.md` §5.6). Write-only, exactly like the key: the response
 * is the route view with the secret's set-at time, never the secret, and there is no clear.
 * Refused for a route whose provider does not sign its webhooks.
 */
export const setPaymentGatewayWebhookSecretRequestSchema = z.object({
  idempotencyKey: z.string().min(8).max(255),
  secret: z
    .string()
    .transform((value) => value.trim())
    .pipe(
      z
        .string()
        .min(1)
        .max(NOWPAYMENTS_IPN_SECRET_MAX_LENGTH)
        .regex(/^[\x21-\x7E]+$/u, { message: 'must be printable ASCII with no spaces' }),
    ),
});
export type SetPaymentGatewayWebhookSecretRequest = z.input<
  typeof setPaymentGatewayWebhookSecretRequestSchema
>;

/**
 * Replacing a route's separate INQUIRY key (CentralPay's verify key,
 * `docs/centralpay-gateway-audit.md` §3). Write-only, exactly like the API key: the response
 * is the route view with the key's set-at time, never the key, and there is no clear.
 * Refused for a route whose provider has no separate inquiry key.
 */
export const setPaymentGatewayVerifyKeyRequestSchema = z.object({
  idempotencyKey: z.string().min(8).max(255),
  verifyKey: z
    .string()
    .transform((value) => value.trim())
    .pipe(
      z
        .string()
        .min(1)
        .max(CENTRALPAY_VERIFY_KEY_MAX_LENGTH)
        .regex(/^[\x21-\x7E]+$/u, { message: 'must be printable ASCII with no spaces' }),
    ),
});
export type SetPaymentGatewayVerifyKeyRequest = z.input<
  typeof setPaymentGatewayVerifyKeyRequestSchema
>;

/**
 * The operator's credential check: one read-only call to the provider with the stored key,
 * made by the API outside any transaction and recorded on the route (`lastCheckAt`,
 * `lastCheckResult`). It moves no money and changes no route state.
 */
export const checkPaymentGatewayCredentialRequestSchema = z.object({
  idempotencyKey: z.string().min(8).max(255),
});
export type CheckPaymentGatewayCredentialRequest = z.infer<
  typeof checkPaymentGatewayCredentialRequestSchema
>;

/**
 * Round 10 C1: pointing an `operatorEndpoint` route (the custom gateway) at its bridge
 * (`docs/protocols/custom-gateway.md` §1). `baseUrl` is `https://` only, with no userinfo, query
 * or fragment (`normaliseCustomGatewayBaseUrl`); `ipAllowlist` is up to 32 IPv4/IPv6 addresses
 * or CIDRs the bridge's callbacks may come from, empty for no address check. Refused by the
 * server while the route is ACTIVE (disable, change, test, enable), and audited. Whether the
 * HOST may be contacted at all is the installation's URL policy, decided by the server.
 */
export const setPaymentGatewayEndpointRequestSchema = z.object({
  idempotencyKey: z.string().min(8).max(255),
  baseUrl: z.string().transform((value, ctx) => {
    const normalised = normaliseCustomGatewayBaseUrl(value);
    if (normalised === null) {
      ctx.addIssue({ code: 'custom', message: 'must be an https:// URL with no query' });
      return z.NEVER;
    }
    return normalised;
  }),
  ipAllowlist: z
    .array(z.string())
    .max(CUSTOM_GATEWAY_IP_ALLOWLIST_MAX)
    .transform((entries, ctx) => {
      const normalised: string[] = [];
      for (const entry of entries) {
        const one = normaliseAllowlistEntry(entry);
        if (one === null) {
          ctx.addIssue({ code: 'custom', message: 'must be an IP address or a CIDR' });
          return z.NEVER;
        }
        if (!normalised.includes(one)) normalised.push(one);
      }
      return normalised;
    }),
});
export type SetPaymentGatewayEndpointRequest = z.input<
  typeof setPaymentGatewayEndpointRequestSchema
>;

export const PAYMENT_GATEWAY_ROUTES = {
  list: '/payment-gateways',
  update: (provider: string) => `/payment-gateways/${encodeURIComponent(provider)}`,
  status: (provider: string) => `/payment-gateways/${encodeURIComponent(provider)}/status`,
  credential: (provider: string) => `/payment-gateways/${encodeURIComponent(provider)}/credential`,
  webhookSecret: (provider: string) =>
    `/payment-gateways/${encodeURIComponent(provider)}/webhook-secret`,
  check: (provider: string) => `/payment-gateways/${encodeURIComponent(provider)}/check`,
  verifyKey: (provider: string) => `/payment-gateways/${encodeURIComponent(provider)}/verify-key`,
  /** Round 10 C1: an `operatorEndpoint` route's bridge URL and callback allow-list. */
  endpoint: (provider: string) => `/payment-gateways/${encodeURIComponent(provider)}/endpoint`,
} as const;

// --- Central exchange rates (package FX) ----------------------------------------------

/** One source's recent history, for the operator's diagnostics. Never a body or a URL. */
export const fxSourceStatusSchema = z.object({
  source: fxSourceSchema,
  /** The per-source switch (`fx.source_*_enabled`). A disabled source is never called. */
  enabled: z.boolean(),
  lastSuccessAt: z.iso.datetime().nullable(),
  lastFailureAt: z.iso.datetime().nullable(),
  /** The machine code of the last failure: a failure kind, `rate_limited`, `outlier`, ... */
  lastFailureCode: z.string().nullable(),
  /** Set after a rate-limit answer: the source is not asked again before this. */
  retryAfter: z.iso.datetime().nullable(),
  consecutiveFailures: z.number().int(),
});
export type FxSourceStatus = z.infer<typeof fxSourceStatusSchema>;

/** The quote in force, as the FX section shows it. Decimal strings, never numbers. */
export const fxQuoteViewSchema = z.object({
  quoteId: z.string(),
  source: fxSourceSchema,
  /** Quote-currency minor units per base unit, as decimal text. */
  rate: z.string(),
  rateMantissa: z.string(),
  rateScale: z.number().int(),
  sourceAt: z.iso.datetime().nullable(),
  fetchedAt: z.iso.datetime(),
  ageSeconds: z.number().int(),
  policyVersion: z.number().int(),
});
export type FxQuoteView = z.infer<typeof fxQuoteViewSchema>;

/**
 * The FX section of the payment settings: the feature's state, the sources, the quote
 * in force and its freshness, and — for the Stars route — the mode, the ratio and the
 * Toman per Star they produce. Everything an operator needs to answer "what would a
 * Star cost right now, and where does that figure come from".
 */
export const fxStatusResponseSchema = z.object({
  enabled: z.boolean(),
  baseAsset: fxBaseAssetSchema,
  quoteCurrency: salesCurrencyCodeSchema,
  side: z.literal(FX_QUOTE_SIDE),
  primarySource: fxSourceSchema,
  fallbackSource: fxFallbackSourceSchema,
  freshTtlSeconds: z.number().int(),
  maxStaleSeconds: z.number().int(),
  /** `fx.min_agreeing_sources`. */
  minAgreeingSources: z.number().int(),
  /** `fx.accept_single_source`. */
  acceptSingleSource: z.boolean(),
  state: fxQuoteStateSchema,
  quote: fxQuoteViewSchema.nullable(),
  lastAttemptAt: z.iso.datetime().nullable(),
  lastErrorCode: z.string().nullable(),
  sources: z.array(fxSourceStatusSchema),
  stars: z.object({
    pricingMode: starsPricingModeSchema,
    /** `stars.per_usdt` as stored; `0` means not set. */
    starsPerUsdt: z.string(),
    /** The route's fixed rate, minor units per Star, or null when none is stored. */
    fixedRateMinor: z.string().nullable(),
    /**
     * Sales-currency minor units per ONE Star under the CENTRAL rate and the ratio, to four
     * places; null when there is no usable quote or no ratio. Informational: the figure an
     * attempt uses is decided in its own transaction.
     */
    centralRatePerStar: z.string().nullable(),
  }),
  policyVersion: z.number().int(),
});
export type FxStatusResponse = z.infer<typeof fxStatusResponseSchema>;

/**
 * What an operator's manual refresh did. `outcome` is the service's own word for it:
 * a quote was fetched, the primary failed and the fallback answered, every source
 * failed (the previous quote, if any, stays), the feature is off, or another replica
 * was already refreshing. The status afterwards travels with it.
 */
export const FX_REFRESH_OUTCOMES = [
  'REFRESHED',
  'REFRESHED_BY_FALLBACK',
  'FAILED',
  'DISABLED',
  'BUSY',
] as const;
export const fxRefreshResponseSchema = z.object({
  outcome: z.enum(FX_REFRESH_OUTCOMES),
  /**
   * WHY, as a machine code, whenever a source did not price the pair: the first failure
   * or rejection of the pass (`<source>:<code>`), so a `FAILED` — and a fallback answer —
   * is a diagnosis an operator can make. Null when the primary answered.
   */
  reason: z.string().nullable(),
  status: fxStatusResponseSchema,
});
export type FxRefreshResponse = z.infer<typeof fxRefreshResponseSchema>;

export const FX_ROUTES = {
  status: '/fx/status',
  refresh: '/fx/refresh',
} as const;

// --- Support FAQ and tenant media (customer UX completion §J, §I) --------------

export const supportFaqSchema = z.object({
  id: z.string(),
  question: z.string(),
  answer: z.string(),
  status: z.enum(SUPPORT_FAQ_STATUSES),
  sortOrder: z.number().int(),
  version: z.number().int(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type SupportFaqResponse = z.infer<typeof supportFaqSchema>;

export const supportFaqListSchema = z.object({ items: z.array(supportFaqSchema) });
export type SupportFaqListResponse = z.infer<typeof supportFaqListSchema>;

export const createSupportFaqRequestSchema = supportFaqInputSchema.extend({
  idempotencyKey: z.string().min(8).max(255),
});
export type CreateSupportFaqRequest = z.infer<typeof createSupportFaqRequestSchema>;

/** `expectedVersion` is required: the FAQ editor is a control-plane editor and keeps that convention. */
export const updateSupportFaqRequestSchema = supportFaqInputSchema.extend({
  idempotencyKey: z.string().min(8).max(255),
  expectedVersion: z.number().int().min(1),
});
export type UpdateSupportFaqRequest = z.infer<typeof updateSupportFaqRequestSchema>;

export const setSupportFaqStatusRequestSchema = z.object({
  idempotencyKey: z.string().min(8).max(255),
  status: supportFaqStatusSchema,
  expectedVersion: z.number().int().min(1),
});
export type SetSupportFaqStatusRequest = z.infer<typeof setSupportFaqStatusRequestSchema>;

export const SUPPORT_FAQ_ROUTES = {
  list: '/support/faqs',
  create: '/support/faqs',
  update: (id: string) => `/support/faqs/${encodeURIComponent(id)}`,
  status: (id: string) => `/support/faqs/${encodeURIComponent(id)}/status`,
} as const;

/** What the Web Admin sees of a media slot: never the bytes, which are served to Telegram only. */
export const tenantMediaSchema = z.object({
  purpose: z.enum(TENANT_MEDIA_PURPOSES),
  mimeType: tenantMediaMimeTypeSchema,
  byteLength: z.number().int(),
  sha256: z.string(),
  version: z.number().int(),
  updatedAt: z.iso.datetime(),
});
export type TenantMediaResponse = z.infer<typeof tenantMediaSchema>;

export const tenantMediaStateSchema = z.object({ media: tenantMediaSchema.nullable() });
export type TenantMediaStateResponse = z.infer<typeof tenantMediaStateSchema>;

/*
 * Base64 in JSON, bounded at the schema by the DECODED size: a bound on the encoded
 * string alone would let a padded payload through. The service decodes and re-checks
 * the bytes against the declared type before storing.
 */
export const uploadTenantMediaRequestSchema = z.object({
  idempotencyKey: z.string().min(8).max(255),
  mimeType: tenantMediaMimeTypeSchema,
  contentBase64: z
    .string()
    .regex(/^[A-Za-z0-9+/]+={0,2}$/u)
    .refine((value) => Math.floor((value.length * 3) / 4) <= TENANT_MEDIA_MAX_BYTES + 3, {
      message: `at most ${TENANT_MEDIA_MAX_BYTES} bytes`,
    }),
});
export type UploadTenantMediaRequest = z.infer<typeof uploadTenantMediaRequestSchema>;

export const clearTenantMediaRequestSchema = z.object({
  idempotencyKey: z.string().min(8).max(255),
});
export type ClearTenantMediaRequest = z.infer<typeof clearTenantMediaRequestSchema>;

export const TENANT_MEDIA_ROUTES = {
  detail: (purpose: string) => `/media/${encodeURIComponent(purpose)}`,
  upload: (purpose: string) => `/media/${encodeURIComponent(purpose)}`,
  clear: (purpose: string) => `/media/${encodeURIComponent(purpose)}/clear`,
} as const;

// --- Services ----------------------------------------------------------------

export const SERVICE_PAGE_MAX = 100;

/**
 * One provisioned service, as the Web Admin renders it.
 *
 * `docs/phase4h-audit.md` §7 measured why this shape did not exist: `permissions.ts`
 * has declared `services.view`, `services.edit`, `services.terminate` and
 * `services.transfer` since Phase 2, three seeded roles carry the first two, services
 * have been real rows since 4D — and there was no `SERVICE_ROUTES` and no screen. The
 * same defect class as Codex C5 on PR #29, where `receipt_reviewer` could not open the
 * payment its own name refers to.
 *
 * ## Three fields are deliberately ABSENT, and that is the design
 *
 * `subscriptionRef`, `providerClientId` and `subscriptionUrl` are NOT here. All three
 * are bearer capabilities: the ref and the URL fetch a working configuration, and the
 * client id is what a customer's configuration authenticates with. `ADR-0023`'s panel
 * rule is the same rule one aggregate over — a credential travels ONE way — and an
 * operator list is the worst possible place to break it, because it would hand every
 * customer's live configuration to anybody with `services.view`, in bulk, over a
 * single request.
 *
 * `hasSubscription` is a boolean for the reason `archiveAvailable` is one on a backup
 * run: the surface needs to know whether the thing exists, and nothing about the
 * operator's job needs its value. A masked stand-in is refused for the reason ADR-0023
 * gives about passwords — `********` is a value somebody can try to resubmit.
 *
 * `providerUsername` IS here. It is not a secret: it is the handle an operator types
 * into a panel to find the account, which is the whole point of having this screen,
 * and it is already visible to any operator with panel access.
 *
 * ## Delivery is its own axis and stays separate
 *
 * `state` and `deliveryState` are two fields because they are two facts, and 4D's
 * `recordDelivery` exists precisely so a failed Telegram send cannot move a service out
 * of `ACTIVE`. Collapsing them into one status would make a provisioned account whose
 * message bounced look unprovisioned, and the obvious remedy for that is to provision
 * it again — a second paid-for account on somebody's panel.
 */
export const serviceSummarySchema = z.object({
  id: z.string(),
  /**
   * The short public code (Round 4, PR-C; `public-code.ts`) — what every surface prints
   * instead of the uuid. Null only before the backfill reaches the row, and on a response
   * from a server before the field (defaulted on parse).
   */
  code: z.string().nullable().default(null),
  /**
   * Where the row came from (owner decision 2026-10-17): drives the «از میرزا» badge. Absent on
   * the wire reads as NEXA, so a page loaded against an API that has not been updated yet keeps
   * parsing; the API always sends it.
   */
  source: recordSourceSchema.default(DEFAULT_RECORD_SOURCE),
  customerId: z.string(),
  orderId: z.string(),
  panelId: z.string(),
  /** Null for a custom service (Package D) and for a trial since R1: neither was a product. */
  productId: z.string().nullable(),
  /** R1: a free trial (`services.is_trial`), issued from a panel's trial configuration. */
  isTrial: z.boolean(),
  state: z.enum(SERVICE_STATES),
  /** The handle an operator types into the panel. Not a credential. */
  providerUsername: z.string(),
  /** The panel's own id for the account, once a create has succeeded. */
  providerUserId: z.string().nullable(),
  /**
   * WHETHER a subscription exists, never what it is.
   *
   * A boolean rather than the URL, because the URL is a bearer capability and this is
   * a list an operator can page through. See the docblock.
   */
  hasSubscription: z.boolean(),
  expiresAt: z.iso.datetime().nullable(),
  /** Minor-unit-style text: a byte count passes 2^53 and JSON has one number type. */
  trafficLimitBytes: z.string(),
  trafficUsedBytes: z.string(),
  /**
   * The device / connection limit this service is entitled to (WP-A5): the plan's own,
   * raised by every extra-users purchase the panel applied. Null when none is recorded.
   */
  deviceLimit: z.number().int().nullable(),
  /** When usage was last read BACK from the panel. Null means never. */
  usageSyncedAt: z.iso.datetime().nullable(),
  deliveryState: z.enum(SERVICE_DELIVERY_STATES),
  deliveredAt: z.iso.datetime().nullable(),
  provisionedAt: z.iso.datetime().nullable(),
  terminatedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  /**
   * When the service was ORIGINALLY bought (Track 3 §3), and the instant `GET /services` orders
   * by, newest first. For a service this installation made it is `createdAt`. For one carried
   * over from the previous bot it is the purchase date that bot recorded, never the moment of
   * the import — which is what `createdAt` holds for an adopted live service. Defaulted on parse
   * like the identity pair below, so a response from the previous release reads "not known";
   * the server sends it on every row.
   */
  originalStartedAt: z.iso.datetime().nullable().default(null),
  occurredAt: z.iso.datetime({ offset: true }).nullable().optional(),
  /**
   * Who the service is for, as Telegram knows them (spec §10): the numeric id is the
   * operator-facing customer identity, the internal `customerId` stays for links. Defaulted
   * on PARSE like the payment summary's pair, so a response from the previous release reads
   * "not known" rather than failing. The server sends both on every list row.
   */
  customerTelegramUserId: z.string().nullable().default(null),
  customerUsername: z.string().nullable().default(null),
  /**
   * Program §13: where the service is, as the panel's location configuration names it.
   * Null when it was never moved and its panel has no initial location recorded.
   * Defaulted on parse, like the identity pair above.
   */
  locationLabel: z.string().nullable().default(null),
  /**
   * PR-C: what the order, panel and product ids name — the order's code, the panel's name,
   * and the product's code and title — so the service shows «P-102 · name» and never a uuid.
   */
  orderCode: z.string().nullable().default(null),
  panelName: z.string().nullable().default(null),
  productCode: z.string().nullable().default(null),
  productTitle: z.string().nullable().default(null),
  /** PR-C: the customer's name as Telegram gave it (first and last), beside the numeric id. */
  customerDisplayName: z.string().nullable().default(null),
  /**
   * R4 A2: when a live panel check last found this service's account MISSING on its panel
   * (the panel answered twice that it does not exist); null while it is there or was never
   * found missing. A FLAG, not a state: nothing about the money, the order or the service's
   * state machine moves. The customer's «سرویس‌های من» hides it; the operator sees it as
   * «روی پنل نیست». Cleared by the next read that finds the account. Defaulted on parse.
   */
  missingOnPanelAt: z.iso.datetime().nullable().default(null),
});
export type ServiceSummaryResponse = z.infer<typeof serviceSummarySchema>;

/**
 * The detail, which adds only what a LIST has no business carrying.
 *
 * `deliveryAttempts` and `deliveryNextAttemptAt` answer "why has this customer not had
 * their link", which is the question that brings an operator to one service. They are
 * not on the summary because a column of attempt counters invites reading the list as
 * a queue, and the queue is the worker's.
 *
 * It adds NO credential. The absence in the summary is not a paging optimisation.
 */
/**
 * What an operator may do to this service RIGHT NOW, and why not when they may not.
 *
 * Phase 6A. The list is computed server-side against the same three authorities the
 * write paths check — `SERVICE_MACHINE`'s legal states, the panel's declared
 * capabilities, and whether an operation of that type is already open — so a surface
 * cannot draw a button the request would refuse, and cannot invent a reason for one it
 * does not draw.
 *
 * It is NOT the authorization. Every action re-checks its permission and all three
 * conditions inside its own request; this exists so the screen can say "this panel
 * cannot disable users" instead of a greyed-out button with no explanation, which is
 * the legacy system's whole style of refusal.
 */
export const SERVICE_OPERATOR_ACTIONS = [
  'SYNC_USAGE',
  'RESEND_CONFIG',
  /*
   * A new subscription link, minted by the panel and sent to the customer through the
   * delivery lane. Plans `ROTATE_SUBSCRIPTION`. Operator-only in this release: a
   * customer self-service rotation needs its own entitlement rule, which is WP6's.
   */
  'ROTATE_LINK',
  'RETRY_PROVISION',
  'RECONCILE',
  'SUSPEND',
  'RESUME',
  'TERMINATE',
  /*
   * Program §13 (the Service Operations Center): an operator's FREE grant of traffic or
   * time to one service, and an operator's move of one service to another configured
   * location of its panel. Each takes input (an amount, a target) and a reason, so each
   * has its own request rather than the bare idempotency key the eight above take. All
   * three plan the same provisioning operation a purchase plans (`ADD_TRAFFIC`,
   * `ADD_TIME`, `CHANGE_LOCATION`); no provider write path is added.
   */
  'ADD_TRAFFIC',
  'ADD_TIME',
  'CHANGE_LOCATION',
] as const;
export type ServiceOperatorAction = (typeof SERVICE_OPERATOR_ACTIONS)[number];

/**
 * Why an action is not offered. One of these, never a sentence.
 *
 * A code rather than prose because the surface renders it in Persian from its own
 * catalogue, and because the three that matter are genuinely different jobs:
 * `STATE` is the customer's or the lifecycle's, `CAPABILITY` and `PANEL_NOT_OPERABLE`
 * are the operator's panel configuration, and `IN_PROGRESS` is transient and worth
 * waiting out. `NO_CONFIGURATION` and `NO_CONTACT` are delivery's two: nothing to send,
 * and nobody to send it to.
 */
export const SERVICE_ACTION_BLOCKERS = [
  'STATE',
  'CAPABILITY',
  'PANEL_NOT_OPERABLE',
  'IN_PROGRESS',
  'NO_CONFIGURATION',
  'NO_CONTACT',
  /*
   * Program §13. `UNLIMITED`: a grant in a dimension the service has no limit in (no
   * expiry, or unlimited traffic) — there is nothing to add to. `NO_TARGET`: no other
   * configured location of this panel is offered for this service's product.
   */
  'UNLIMITED',
  'NO_TARGET',
] as const;
export type ServiceActionBlocker = (typeof SERVICE_ACTION_BLOCKERS)[number];

export const serviceActionAvailabilitySchema = z.object({
  action: z.enum(SERVICE_OPERATOR_ACTIONS),
  available: z.boolean(),
  /** Null exactly when `available` is true. */
  blocker: z.enum(SERVICE_ACTION_BLOCKERS).nullable(),
});
export type ServiceActionAvailability = z.infer<typeof serviceActionAvailabilitySchema>;

export const serviceDetailSchema = serviceSummarySchema.extend({
  lastConnection: serviceLastConnectionSchema.optional(),
  blockManagement: z.literal(true).optional(),
  deliveryAttempts: z.number().int(),
  deliveryNextAttemptAt: z.iso.datetime().nullable(),
  /**
   * Every action, available or not, with its blocker. The full list rather than the
   * available subset: a surface that received only what it may do could not tell an
   * action that is unavailable from one this release does not have, and the difference
   * is what an operator is trying to find out.
   */
  actions: z.array(serviceActionAvailabilitySchema),
  /**
   * Owner rule 2026-10-18: a service the one-time import attached keeps what the customer
   * originally bought, for display and history — the original product's name and price, read
   * from the archived invoice the service's `source_ref` names. Display only: never a price
   * anything charges, renews at or refunds. Null for every other service (and for an imported
   * one whose archive row carries neither); absent from a server before this field.
   */
  original: z
    .object({ productName: z.string().nullable(), price: wireMoneySchema.nullable() })
    .nullable()
    .optional(),
});
export type ServiceDetailResponse = z.infer<typeof serviceDetailSchema>;

/**
 * Which part of a service's life the list shows (Track 3 §3, the «فعال | پایان‌یافته | همه» tabs).
 *
 * `LIVE` is every state that is not terminal and `ENDED` is the terminal states, both DERIVED
 * from `SERVICE_TERMINAL_STATES` rather than listed, so a state added later is classified by
 * the state machine and not by this enum. `EXPIRED` is live: renewal is the product.
 *
 * `ALL` is the same as leaving it out, and leaving it out is the default, so a caller from the
 * previous release (the order page's one-row lookup, a panel's services) keeps its answer. The
 * Web Admin's services page sends `LIVE` when its URL names no tab.
 */
export const SERVICE_LIST_LIFECYCLES = ['LIVE', 'ENDED', 'ALL'] as const;
export type ServiceListLifecycle = (typeof SERVICE_LIST_LIFECYCLES)[number];

export const serviceListQuerySchema = z.object({
  chronology: z.enum(['newest', 'oldest']).optional(),
  limit: z.coerce.number().int().positive().max(SERVICE_PAGE_MAX).optional(),
  cursor: z.string().min(1).max(255).optional(),
  /** The lifecycle tab; absent means `ALL`. See `SERVICE_LIST_LIFECYCLES`. */
  lifecycle: z.enum(SERVICE_LIST_LIFECYCLES).optional(),
  /** Only rows from this source (the «منبع» filter). */
  source: recordSourceSchema.optional(),
  state: z.enum(SERVICE_STATES).optional(),
  deliveryState: z.enum(SERVICE_DELIVERY_STATES).optional(),
  /* Ids, validated HERE: these reach `uuid` columns. See `orderListQuerySchema`. */
  customerId: uuidV7Schema.optional(),
  /**
   * The order that bought the service. At most one row can match.
   *
   * Added so the Web Admin order page can show what its order produced. It had
   * no route to that at all: an operator reading a REFUNDED order saw the money
   * and nothing about the service, the provisioning attempt or why it failed.
   */
  orderId: uuidV7Schema.optional(),
  panelId: uuidV7Schema.optional(),
  /*
   * The name a customer quotes, matched EXACTLY.
   *
   * The one handle a support conversation actually contains: a customer writes "my
   * account nx-7f3a91 stopped working", and until this existed every surface in this
   * product could operate that service and none could find it. The two ways in were
   * the internal uuid, which appears nowhere outside this admin's own URLs, and the
   * customer — if the operator could work out which customer that was.
   *
   * `providerUsernameLookupSchema` folds ASCII case and admits the legacy shape as
   * well as the current one; see its docblock for why it is exact rather than a
   * prefix, and why a prefix here would be an enumeration of a panel's accounts.
   */
  providerUsername: providerUsernameLookupSchema.optional(),
  /**
   * The page's ONE free-text search (spec §10), classified by `classifyListSearch`. What it
   * matches on this list is documented in `docs/web-admin-search.md`.
   */
  q: listSearchQuerySchema.optional(),
  /*
   * Program §13, the workspace's three further filters. The product the service was
   * bought as; the location it is in (a panel location KEY, as stored on the service);
   * and services that EXPIRE within the next N hours (not already expired), decided
   * against the server's clock.
   */
  productId: uuidV7Schema.optional(),
  locationKey: z.string().trim().min(1).max(120).optional(),
  expiringWithinHours: z.coerce
    .number()
    .int()
    .min(1)
    .max(24 * 366)
    .optional(),
});
export type ServiceListQuery = z.infer<typeof serviceListQuerySchema>;

export const serviceListResponseSchema = z.object({
  services: z.array(serviceSummarySchema),
  nextCursor: z.string().nullable(),
  /** Count chip total; absent when none could be produced in time. See `listTotalSchema`. */
  total: listTotalSchema.optional(),
});
export type ServiceListResponse = z.infer<typeof serviceListResponseSchema>;

export const serviceResponseSchema = z.object({ service: serviceDetailSchema });
export type ServiceResponse = z.infer<typeof serviceResponseSchema>;

/**
 * One operation against a service, as the Web Admin renders it.
 *
 * The answer to "what has been attempted on this service and how did it go", which is
 * the other half of the question that brings an operator to a service detail. Without
 * it the screen can say a service is `UNRECONCILED` and nothing about why.
 *
 * `failureMessage` is the ADAPTER's own text and is included: it is what distinguishes
 * a panel refusing a duplicate from a panel that was unreachable, and an operator can
 * act on that difference. It is not a credential and the adapters do not put response
 * bodies in it.
 */
export const serviceOperationSchema = z.object({
  id: z.string(),
  type: z.enum(OPERATION_TYPES),
  state: z.enum(OPERATION_STATES),
  attempts: z.number().int(),
  failureMessage: z.string().nullable(),
  scheduledAt: z.iso.datetime().nullable(),
  startedAt: z.iso.datetime().nullable(),
  completedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
});
export type ServiceOperationResponse = z.infer<typeof serviceOperationSchema>;

/**
 * A service's recent operations, with the bound that produced them.
 *
 * `operations` alone was the whole response, and a client reading fifty rows could not
 * tell whether there had been fifty-one. The Web Admin's copy filled the gap with an
 * opinion — that a service with dozens of operations is itself the problem — which a
 * service renewing monthly for two years falsifies, and which was never a measurement
 * anyway. A truncated list that reads like a complete one is the defect the
 * administrator roster was fixed for in WP1.
 *
 * So the bound travels with the rows: `limit` is what was asked for and `hasMore` is
 * whether the server found one beyond it. Both are facts about THIS response, so a
 * surface can state the bound it is actually subject to rather than a constant it
 * imported.
 */
export const serviceOperationsResponseSchema = z.object({
  operations: z.array(serviceOperationSchema),
  /** How many rows this response was bounded to. Not a constant a client may assume. */
  limit: z.number().int().positive(),
  /**
   * Whether the server saw at least one older operation than the last row here.
   *
   * Measured by reading `limit + 1` and discarding the extra, which is how every paged
   * read in this repository answers the same question without a second COUNT.
   */
  hasMore: z.boolean(),
});
export type ServiceOperationsResponse = z.infer<typeof serviceOperationsResponseSchema>;

/**
 * The word an operator types to terminate a service.
 *
 * A typed phrase rather than a second button, for the reason
 * `RECOVERY_CONFIRMATION_PHRASE` gives: terminate DELETES the account on somebody's
 * panel and the customer keeps their paid-for order, so the confirmation has to cost
 * more than a mis-click. Compared after trimming and in full — a near-miss is not a
 * confirmation.
 */
export const SERVICE_TERMINATE_CONFIRMATION = 'TERMINATE';

/** Every service action but terminate: an idempotency key and nothing else. */
export const serviceActionRequestSchema = z.object({
  idempotencyKey: z.string().min(8).max(255),
});
export type ServiceActionRequest = z.infer<typeof serviceActionRequestSchema>;

/**
 * Program §13: an operator's free grant to ONE service. `trafficGb` (typed in GB, at most
 * two decimals) for `ADD_TRAFFIC`, `durationDays` for `ADD_TIME`; a reason is mandatory —
 * it is free service, and the audit row is where "why" is answered later.
 */
export const SERVICE_GRANT_DURATION_MAX_DAYS = 365;
export const SERVICE_OPERATOR_REASON_MAX_LENGTH = 300;
export const serviceGrantRequestSchema = z.discriminatedUnion('kind', [
  z
    .object({
      idempotencyKey: z.string().min(8).max(255),
      kind: z.literal('ADD_TRAFFIC'),
      trafficGb: z.string().regex(TRAFFIC_GB_PATTERN),
      reason: z.string().trim().min(1).max(SERVICE_OPERATOR_REASON_MAX_LENGTH),
    })
    .strict(),
  z
    .object({
      idempotencyKey: z.string().min(8).max(255),
      kind: z.literal('ADD_TIME'),
      durationDays: z.number().int().min(1).max(SERVICE_GRANT_DURATION_MAX_DAYS),
      reason: z.string().trim().min(1).max(SERVICE_OPERATOR_REASON_MAX_LENGTH),
    })
    .strict(),
]);
export type ServiceGrantRequest = z.infer<typeof serviceGrantRequestSchema>;

/** Program §13: an operator's move of one service to a configured location of its panel. */
export const serviceChangeLocationRequestSchema = z
  .object({
    idempotencyKey: z.string().min(8).max(255),
    locationId: uuidV7Schema,
    reason: z.string().trim().min(1).max(SERVICE_OPERATOR_REASON_MAX_LENGTH),
  })
  .strict();
export type ServiceChangeLocationRequest = z.infer<typeof serviceChangeLocationRequestSchema>;

/**
 * The locations an operator may move this service to: its panel's enabled targets for its
 * product, other than where it is. The customer's cooldown and rolling limit are NOT
 * applied to an operator's move — they ration what a customer may ask for, not what the
 * installation may do — and no price is charged.
 */
export const serviceLocationTargetsResponseSchema = z.object({
  current: z.object({ key: z.string(), label: z.string() }).nullable(),
  targets: z.array(z.object({ id: z.string(), locationKey: z.string(), label: z.string() })),
});
export type ServiceLocationTargetsResponse = z.infer<typeof serviceLocationTargetsResponseSchema>;

export const serviceTerminateRequestSchema = serviceActionRequestSchema.extend({
  /** The phrase, exactly. See `SERVICE_TERMINATE_CONFIRMATION`. */
  confirm: z.string().max(64),
});
export type ServiceTerminateRequest = z.infer<typeof serviceTerminateRequestSchema>;

/**
 * What an action answers with: the service as it now is, and the operation it planned.
 *
 * BOTH, and neither is redundant. The service is what the screen redraws — a row left
 * showing its pre-action state is the defect `AdminsSection` had before Phase 3D, where
 * a suspended administrator kept reading as active. The operation is the evidence the
 * work was ACCEPTED and not completed: `state` is `PLANNED`, the provider has not been
 * called, and a surface that reported success would be claiming an effect that has not
 * happened yet. `operation` is null only for the actions that plan none — a resend
 * sends a message and writes a delivery row.
 */
export const serviceActionResponseSchema = z.object({
  service: serviceDetailSchema,
  operation: serviceOperationSchema.nullable(),
});
export type ServiceActionResponse = z.infer<typeof serviceActionResponseSchema>;

/**
 * The routes.
 *
 * Phase 6A adds the writes. The read-only note that stood here said terminate needed
 * "the operator-initiated half of a flow whose customer half 4E built" and that a
 * transfer had no stated rule. The first is what 6A built. The second was settled by the
 * owner in Package F (`docs/package-f-service-transfer-audit.md`): the order, the payment
 * and the link stay as they are and only ownership moves — and what Package F built is the
 * CUSTOMER's transfer, from the bot. There is still NO transfer route here:
 * `services.transfer` is the operator's key, no operator transfer was asked for, and it
 * remains a declared permission with no endpoint. Each customer transfer is in the audit
 * log as `service.transfer`.
 *
 * Each action is its own path rather than one `POST /operations` taking a type, because
 * the permission differs — terminate charges `services.terminate` and the rest charge
 * `services.edit` — and a single route would make that mapping a runtime switch inside
 * a handler instead of a property of the URL.
 */
export const SERVICE_ROUTES = {
  list: '/services',
  detail: (id: string) => `/services/${encodeURIComponent(id)}`,
  operations: (id: string) => `/services/${encodeURIComponent(id)}/operations`,
  syncUsage: (id: string) => `/services/${encodeURIComponent(id)}/sync-usage`,
  resend: (id: string) => `/services/${encodeURIComponent(id)}/resend`,
  retryProvision: (id: string) => `/services/${encodeURIComponent(id)}/retry-provision`,
  reconcile: (id: string) => `/services/${encodeURIComponent(id)}/reconcile`,
  suspend: (id: string) => `/services/${encodeURIComponent(id)}/suspend`,
  resume: (id: string) => `/services/${encodeURIComponent(id)}/resume`,
  terminate: (id: string) => `/services/${encodeURIComponent(id)}/terminate`,
  /** `ROTATE_LINK`: a new subscription link, minted by the panel. `services.edit`. */
  rotateLink: (id: string) => `/services/${encodeURIComponent(id)}/rotate-link`,
  /** Program §13: a free traffic or time grant to one service. `services.grant`. */
  grant: (id: string) => `/services/${encodeURIComponent(id)}/grant`,
  /** Program §13: an operator's location move. `services.edit`. */
  changeLocation: (id: string) => `/services/${encodeURIComponent(id)}/change-location`,
  locationTargets: (id: string) => `/services/${encodeURIComponent(id)}/location-targets`,
} as const;

// --- Service refund requests (WP19) --------------------------------------------

/**
 * One customer refund request, as the Web Admin renders it.
 *
 * The smallest durable fallback for a request whose Telegram card was never delivered
 * (brief §2.10): the row is the record, and this is a render of it. Amounts are decimal
 * STRINGS of minor units, like every money field on this seam. `remainingMinor` is the
 * server's own figure for what the source payment still has to give back, read at the
 * moment of the response; a browser never computes it.
 *
 * `operationState` is the deletion's, when one was planned: an EXECUTING request whose
 * deletion is `UNKNOWN` is the one an operator has to look at, and it says so rather than
 * implying progress.
 */
export const serviceRefundRequestSchema = z.object({
  id: z.string(),
  serviceId: z.string(),
  serviceUsername: z.string().nullable(),
  customerId: z.string(),
  customerTelegramUserId: z.string().nullable(),
  customerUsername: z.string().nullable(),
  paymentId: z.string(),
  orderId: z.string(),
  state: serviceRefundRequestStateSchema,
  /** Item 11: a customer's filing, or an operator's own delete-and-refund. */
  origin: serviceRefundRequestOriginSchema,
  /** The customer's reason; `null` for an operator's delete-and-refund, which has none. */
  reason: z.string().nullable(),
  principalMinor: z.string(),
  remainingMinor: z.string(),
  currency: z.enum(CURRENCY_CODES),
  approvedAmountMinor: z.string().nullable(),
  refundId: z.string().nullable(),
  operationId: z.string().nullable(),
  operationState: z.string().nullable(),
  decidedByAdminId: z.string().nullable(),
  decidedAt: z.iso.datetime().nullable(),
  rejectionReason: z.string().nullable(),
  failureKind: z.string().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  resolvedAt: z.iso.datetime().nullable(),
});
export type ServiceRefundRequestView = z.infer<typeof serviceRefundRequestSchema>;

export const SERVICE_REFUND_REQUEST_PAGE_MAX = 100;

export const serviceRefundRequestListQuerySchema = z
  .object({
    state: serviceRefundRequestStateSchema.optional(),
    /**
     * `true`: every request in `SERVICE_REFUND_REQUEST_ATTENTION_STATES`, as ONE stream
     * under one cursor. Never beside `state`.
     */
    attention: z.enum(['true']).optional(),
    limit: z.coerce.number().int().positive().max(SERVICE_REFUND_REQUEST_PAGE_MAX).optional(),
    /**
     * The keyset cursor, newest first: the `createdAt` of the oldest request already shown,
     * and its id to break ties. Without it a state with more than one page of requests had
     * its oldest ones on no page at all — and the oldest undecided request is the one an
     * operator most needs to see.
     */
    before: z.iso.datetime().optional(),
    beforeId: uuidV7Schema.optional(),
  })
  .refine((query) => (query.before === undefined) === (query.beforeId === undefined), {
    // Both halves or neither: a timestamp without its tie-break skips rows sharing it.
    message: 'before and beforeId must be supplied together.',
    path: ['beforeId'],
  })
  .refine((query) => query.state === undefined || query.attention === undefined, {
    // Two filters naming states would be two answers to "which states".
    message: 'state and attention are exclusive.',
    path: ['attention'],
  });
export type ServiceRefundRequestListQuery = z.infer<typeof serviceRefundRequestListQuerySchema>;

export const serviceRefundRequestListResponseSchema = z.object({
  requests: z.array(serviceRefundRequestSchema),
  /** The cursor for the next (older) page, or `null` on the last one. Returned, never guessed. */
  nextCursor: z.object({ at: z.iso.datetime(), id: z.string() }).nullable(),
});
export type ServiceRefundRequestListResponse = z.infer<
  typeof serviceRefundRequestListResponseSchema
>;

export const serviceRefundRequestResponseSchema = z.object({
  request: serviceRefundRequestSchema,
});
export type ServiceRefundRequestResponse = z.infer<typeof serviceRefundRequestResponseSchema>;

/**
 * Approve: the amount, as a decimal string of minor units, and `confirm: true` — the one
 * destructive confirmation the brief requires, stated in the body so a request that
 * omits it is refused at the schema rather than executed.
 */
export const serviceRefundApproveRequestSchema = z.object({
  idempotencyKey: z.string().min(8).max(255),
  amountMinor: z.string().regex(/^[0-9]{1,19}$/u),
  confirm: z.literal(true),
});
export type ServiceRefundApproveRequest = z.infer<typeof serviceRefundApproveRequestSchema>;

export const serviceRefundRejectRequestSchema = z.object({
  idempotencyKey: z.string().min(8).max(255),
  // Trimmed, in code points, as the service and the database count it (Codex review of #83, round 8).
  reason: z.string().refine(isServiceRefundRejectionReason, {
    message: 'A rejection needs a reason of 1 to 500 characters.',
  }),
});
export type ServiceRefundRejectRequest = z.infer<typeof serviceRefundRejectRequestSchema>;

/**
 * Item 11 (`docs/ux1-delete-service-refund.md`): what the delete-and-refund modal shows
 * before the operator types an amount — the bound and the destination, the server's own
 * figures. `eligible: false` names why a refund cannot be offered (no paid source, nothing
 * left, a customer request already standing, a service that cannot be deleted now); the
 * operator may still delete only.
 */
export const serviceDeleteRefundQuoteSchema = z.object({
  serviceId: z.string(),
  serviceUsername: z.string(),
  customerId: z.string(),
  customerTelegramUserId: z.string().nullable(),
  customerUsername: z.string().nullable(),
  customerDisplayName: z.string().nullable(),
  eligible: z.boolean(),
  reason: serviceRefundIneligibilityReasonSchema.nullable(),
  /** The source payment's principal and what it still has to give back, or null. */
  principalMinor: z.string().nullable(),
  remainingMinor: z.string().nullable(),
  currency: z.enum(CURRENCY_CODES).nullable(),
  paymentId: z.string().nullable(),
});
export type ServiceDeleteRefundQuote = z.infer<typeof serviceDeleteRefundQuoteSchema>;

/**
 * Item 11: delete the service and credit `amountMinor` to the customer's wallet once the
 * deletion is confirmed. `confirm: true` is the explicit final confirmation, required by the
 * schema; the idempotency key makes a double click or a retry the same command.
 */
export const serviceDeleteWithRefundRequestSchema = z.object({
  idempotencyKey: z.string().min(8).max(255),
  amountMinor: z.string().regex(/^[0-9]{1,19}$/u),
  confirm: z.literal(true),
});
export type ServiceDeleteWithRefundRequest = z.infer<typeof serviceDeleteWithRefundRequestSchema>;

/**
 * Reads need `refunds.view`; the two decisions need `refunds.issue` AND
 * `services.terminate`, because an approval both moves money and deletes an account.
 */
export const SERVICE_REFUND_REQUEST_ROUTES = {
  list: '/service-refund-requests',
  /**
   * Item 11: an operator's «حذف سرویس و بازگشت وجه». GET reads what the modal's summary
   * shows; POST deletes and refunds. Both charge `refunds.issue` AND `services.terminate`.
   */
  deleteWithRefund: (serviceId: string) =>
    `/services/${encodeURIComponent(serviceId)}/delete-with-refund`,
  forService: (serviceId: string) => `/services/${encodeURIComponent(serviceId)}/refund-requests`,
  approve: (id: string) => `/service-refund-requests/${encodeURIComponent(id)}/approve`,
  reject: (id: string) => `/service-refund-requests/${encodeURIComponent(id)}/reject`,
} as const;

// --- Backup and disaster recovery -------------------------------------------

/**
 * One backup run, as the Web Admin renders it.
 *
 * Every field here is a FACT the pipeline recorded, and the shape refuses to
 * collapse two of them. `state` says whether the run completed; `verifiedAt`
 * says whether a real `pg_restore` into a real empty database succeeded; and
 * `deliveryState` says what is known about Telegram — which, for
 * `OUTCOME_UNKNOWN`, is nothing. A single `status: 'ok'` would be three
 * different lies depending on which one was false.
 *
 * What is NOT here is as deliberate: no workspace path, no archive path, no
 * `keyId`, no connection string. `checksum` is a digest and is included because
 * it is what makes an archive verifiable by hand years later.
 * `archiveAvailable` is a boolean rather than a path — the surface needs to know
 * whether a download button will work, and does not need to know where the file
 * is.
 */
export const backupRunSummarySchema = z.object({
  id: z.string(),
  trigger: z.enum(BACKUP_TRIGGERS),
  state: z.enum(BACKUP_RUN_STATES),
  stage: z.enum(BACKUP_STAGES),
  startedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
  /** Bytes, as strings: these are `bigint` columns and JSON has no bigint. */
  dumpBytes: z.string().nullable(),
  archiveBytes: z.string().nullable(),
  checksum: z.string().nullable(),
  verifiedAt: z.iso.datetime().nullable(),
  deliveryState: z.enum(BACKUP_DELIVERY_STATES),
  deliveryAttemptedAt: z.iso.datetime().nullable(),
  /**
   * WHETHER the delivery recorded a detail, never the detail.
   *
   * `backup_runs.delivery_detail` is an `Error.message` from the Telegram
   * transport, and its commonest value is an ENOENT naming the absolute path of
   * an encrypted archive. That is the same uncontrolled-string class
   * `failureCode` below exists to keep out of this response, and it was let
   * through one field away from the rule that excludes it.
   */
  deliveryDetailPresent: z.boolean(),
  /**
   * WHY the delivery ended where it did, as a code (NEXA-BACKUP-DELIVERY) — the part of the
   * detail an operator acts on, without the detail. A `LOCAL_ONLY_*` reason is a run kept on
   * this server BY DESIGN (a Mirza import's backups, a server-move member), never a failure.
   * Null on a delivered run, and on a run from before the reason was recorded.
   */
  deliveryReason: z.enum(BACKUP_DELIVERY_REASONS).nullable(),
  /**
   * Whether «ارسال دوبارهٔ بخش‌های نرسیده» applies: a finished, verified installation run
   * whose archive is still on this host, that was not kept local by design, and some part of
   * which carries no Telegram message id. Decided by the server; the button only follows it.
   */
  redeliverable: z.boolean(),
  /**
   * The failure CODE, and never the failure MESSAGE.
   *
   * `backup_runs.failure_message` holds an arbitrary `error.message` — the same
   * uncontrolled string Architecture Hardening finding 18 kept out of the
   * operator channel. It is kept out of this response for the same reason: a
   * code plus the stage is what makes an alert actionable, and the message is in
   * the log with a correlation id where an operator with shell access can read
   * it and a browser cannot.
   */
  failureCode: z.string().nullable(),
  cleanupOk: z.boolean(),
  /**
   * How many artefacts cleanup could not remove. Never their paths.
   *
   * The paths are absolute locations of undeleted PLAINTEXT dumps. An operator
   * needs to know that some remain — which this says — and where they are is a
   * question for the operational log and the host, not for a body any
   * `backup.view` holder can read.
   */
  cleanupLeftovers: z.number().int().nonnegative(),
  /** Whether the encrypted archive is still on this host and downloadable. */
  archiveAvailable: z.boolean(),
  /** The container (E4). A run before this release is `NXB`. */
  archiveFormat: z.enum(BACKUP_ARCHIVE_FORMATS),
  /** How many parts the archive was delivered in, or null before it was split. */
  partCount: z.number().int().nonnegative().nullable(),
  /** How many parts carry a recorded Telegram message id. */
  partsDelivered: z.number().int().nonnegative(),
  /** Each part's own delivery outcome, in order (E4). Never a path, never a message id. */
  parts: z.array(
    z.object({
      partNumber: z.number().int().positive(),
      bytes: z.string(),
      sha256: z.string(),
      deliveryState: z.enum(BACKUP_DELIVERY_STATES),
      /** Why this part is where it is (a code), or null when delivered / never tried. */
      deliveryReason: z.enum(BACKUP_DELIVERY_REASONS).nullable(),
      /** How many times this part was sent, the automatic resends included. */
      attempts: z.number().int().nonnegative(),
    }),
  ),
  /** The summary message's outcome, or null when none was owed or sent. */
  summaryDeliveryState: z.enum(BACKUP_DELIVERY_STATES).nullable(),
  /**
   * How long each stage took, in milliseconds, by stage. Null on a run from before it was
   * recorded; a stage the run did not reach is absent from the object.
   */
  phaseDurationsMs: z
    .partialRecord(z.enum(BACKUP_STAGES), z.number().int().nonnegative())
    .nullable(),
});
export type BackupRunSummary = z.infer<typeof backupRunSummarySchema>;

export const backupHistoryResponseSchema = z.object({
  runs: z.array(backupRunSummarySchema),
  /** Opaque keyset cursor for the next page, or null at the end. */
  nextCursor: z.string().nullable(),
});
export type BackupHistoryResponse = z.infer<typeof backupHistoryResponseSchema>;

export const backupRunDetailResponseSchema = z.object({ run: backupRunSummarySchema });
export type BackupRunDetailResponse = z.infer<typeof backupRunDetailResponseSchema>;

/**
 * What the backup section reports about the installation as a whole.
 *
 * `lastSucceededAt` is the same value the scheduler derives its next due time
 * from, so an operator and the scheduler cannot disagree about when the last
 * good backup was. `scheduleEnabled` is reported because a green history with
 * the schedule switched off is the shape that reads as healthy and is not.
 */
export const backupStatusResponseSchema = z.object({
  /** The EFFECTIVE schedule: the Web Admin's stored value, else the environment's. */
  scheduleEnabled: z.boolean(),
  intervalMs: z.number().int().positive(),
  /** The once-a-day time (`HH:MM`, Asia/Tehran) in force, or null when the interval governs. */
  dailyTime: z.string().nullable(),
  /** Where each effective schedule value came from (spec §13.2). */
  scheduleSource: z.object({
    enabled: z.enum(BACKUP_SCHEDULE_SOURCES),
    interval: z.enum(BACKUP_SCHEDULE_SOURCES),
    dailyTime: z.enum(BACKUP_SCHEDULE_SOURCES),
  }),
  /** Where the next run's archive would be delivered, as configured now (spec §13.1). */
  deliveryDestination: z.enum(BACKUP_DELIVERY_DESTINATIONS),
  lastSucceededAt: z.iso.datetime().nullable(),
  /** The run currently holding the installation's backup lock, if any. */
  running: backupRunSummarySchema.nullable(),
  /** How many runs carry an unresolved `OUTCOME_UNKNOWN` delivery. */
  unknownDeliveries: z.number().int().nonnegative(),
  /** Whether a destructive recovery currently refuses new durable writes. */
  quiesced: z.boolean(),
  /**
   * Whether an owner-set backup password is stored (E4), and since when. NEVER the password:
   * once stored it is not shown again. Without one, archives stay in the keyring `NXB` format.
   */
  archivePassword: z.object({
    configured: z.boolean(),
    setAt: z.iso.datetime().nullable(),
  }),
  /**
   * The backup volume (Round 8, B3): free and total bytes, what the next run needs, and
   * whether free space is below that. Null where the directory does not exist yet. Bytes are
   * strings because the wire carries no bigint.
   */
  disk: z
    .object({
      freeBytes: z.string(),
      totalBytes: z.string().nullable(),
      requiredBytes: z.string(),
      low: z.boolean(),
    })
    .nullable()
    .optional(),
});
export type BackupStatusResponse = z.infer<typeof backupStatusResponseSchema>;

/**
 * Sets (or replaces) the owner's backup password (E4).
 *
 * Typed twice, and behind the account-password step-up: whoever sets
 * it decides what every future archive opens with. Stored with `SecretCipher`; the response
 * says only that it is set. A replaced password is kept (superseded, never shown) so the
 * archives it sealed still open on this server.
 */
export const setBackupArchivePasswordRequestSchema = z
  .object({
    idempotencyKey: z.string().min(8).max(255),
    password: z
      .string()
      .min(BACKUP_ARCHIVE_PASSWORD_MIN_LENGTH)
      .max(BACKUP_ARCHIVE_PASSWORD_MAX_LENGTH),
    confirmation: z.string().max(BACKUP_ARCHIVE_PASSWORD_MAX_LENGTH),
    stepUp: stepUpSchema,
  })
  .refine((value) => value.password === value.confirmation, {
    message: 'The two passwords do not match.',
    path: ['confirmation'],
  });
export type SetBackupArchivePasswordRequest = z.infer<typeof setBackupArchivePasswordRequestSchema>;

export const setBackupArchivePasswordResponseSchema = z.object({
  archivePassword: z.object({ configured: z.literal(true), setAt: z.iso.datetime() }),
});
export type SetBackupArchivePasswordResponse = z.infer<
  typeof setBackupArchivePasswordResponseSchema
>;

/**
 * The verify request's optional body (E4): the password of an uploaded 7-Zip archive.
 * Absent for a `.nxb`, and for a 7-Zip archive this installation's own stored passwords
 * open. Used for this one verification, never stored and never echoed.
 */
export const recoveryVerifyRequestSchema = z
  .object({
    archivePassword: z.string().min(1).max(BACKUP_ARCHIVE_PASSWORD_MAX_LENGTH).optional(),
  })
  .default({});
export type RecoveryVerifyRequest = z.infer<typeof recoveryVerifyRequestSchema>;

export const runBackupRequestSchema = z.object({
  idempotencyKey: z.string().min(8).max(255),
});
export type RunBackupRequest = z.infer<typeof runBackupRequestSchema>;

/**
 * What a "run backup now" press produced.
 *
 * `BUSY` is a first-class outcome and not an error, because one backup at a time
 * is the installation's invariant and a second presser being told "already
 * running, since 09:14" is that invariant working. Modelling it as a 409 would
 * make the surface render a failure for a correct answer.
 */
export const runBackupResponseSchema = z.object({
  outcome: z.enum(['COMPLETED', 'BUSY']),
  run: backupRunSummarySchema,
});
export type RunBackupResponse = z.infer<typeof runBackupResponseSchema>;

/** «ارسال دوبارهٔ بخش‌های نرسیده»: re-deliver the parts of one run that did not arrive. */
export const redeliverBackupRequestSchema = z.object({
  idempotencyKey: z.string().min(8).max(255),
});
export type RedeliverBackupRequest = z.infer<typeof redeliverBackupRequestSchema>;

/**
 * What the press produced. `DELIVERED`: every part now carries a Telegram message id.
 * `NOT_DELIVERED`: some part still does not — the run's parts say which and why. `BUSY`:
 * another re-delivery of this run is in flight. Never an error for an honest answer.
 */
export const redeliverBackupResponseSchema = z.object({
  outcome: z.enum(['DELIVERED', 'NOT_DELIVERED', 'BUSY']),
  run: backupRunSummarySchema,
});
export type RedeliverBackupResponse = z.infer<typeof redeliverBackupResponseSchema>;

/**
 * One recovery request, as the Web Admin renders it.
 *
 * The failure is a CODE from the frozen `RECOVERY_FAILURE_CODES` vocabulary and
 * never a message, for the reason that enum's own docblock gives.
 * `displacedDatabase` is the name the outgoing database was renamed to, present
 * only after a cutover — it is not a secret (it is on the operator's own
 * server, and they need it to roll back by hand) and it is the one piece of
 * state that tells an operator whether production is the old database or the
 * new one.
 */
export const recoveryRequestSummarySchema = z.object({
  id: z.string(),
  source: z.enum(RECOVERY_SOURCES),
  state: z.enum(RECOVERY_STATES),
  stage: z.enum(RECOVERY_STAGES),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  /** Who started it. A label captured at the time, so a rename cannot rewrite it. */
  requestedBy: z.string().nullable(),
  /** The backup this recovery is of, when the artifact identified itself. */
  backupId: z.string().nullable(),
  artifactChecksum: z.string().nullable(),
  failureCode: z.enum(RECOVERY_FAILURE_CODES).nullable(),
  correlationId: z.string().nullable(),
  upload: uploadedArtifactSchema.nullable(),
  verification: recoveryVerificationSchema.nullable(),
  restoreTest: recoveryRestoreTestSchema.nullable(),
  /** Set once a confirmation was accepted; the phrase itself is never stored. */
  confirmedAt: z.iso.datetime().nullable(),
  confirmationExpiresAt: z.iso.datetime().nullable(),
  /** The pre-restore backup this recovery took, once it has one. */
  preRestoreBackupId: z.string().nullable(),
  cutoverAt: z.iso.datetime().nullable(),
  displacedDatabase: z.string().nullable(),
  finishedAt: z.iso.datetime().nullable(),
});
export type RecoveryRequestSummary = z.infer<typeof recoveryRequestSummarySchema>;

export const recoveryListResponseSchema = z.object({
  recoveries: z.array(recoveryRequestSummarySchema),
  nextCursor: z.string().nullable(),
});
export type RecoveryListResponse = z.infer<typeof recoveryListResponseSchema>;

export const recoveryDetailResponseSchema = z.object({
  recovery: recoveryRequestSummarySchema,
});
export type RecoveryDetailResponse = z.infer<typeof recoveryDetailResponseSchema>;

/**
 * Whether this release can restore an archive at all, and from where.
 *
 * A capability document rather than a set of assumptions baked into the
 * surface. `foreignInstallationSupported` is `false` and is REPORTED rather
 * than omitted, so the Web Admin can say «پشتیبانی نمی‌شود» in the place an
 * operator would look for it instead of leaving the absence to be interpreted
 * as an oversight. `docs/disaster-recovery-audit.md` § D-10.
 */
export const recoveryCapabilitiesResponseSchema = z.object({
  uploadEnabled: z.boolean(),
  maxUploadBytes: z.number().int().positive(),
  /**
   * True: an archive from another installation restores when it was made with a backup
   * password (it carries its own keys, wrapped by that password). A keyring `.nxb` from
   * another installation is still refused (`recovery.archive_foreign_key`).
   */
  foreignInstallationSupported: z.boolean(),
  /** The phrase the server will compare against. The surface shows it; it never decides it. */
  confirmationPhrase: z.literal(RECOVERY_CONFIRMATION_PHRASE),
  confirmationTtlMs: z.number().int().positive(),
});
export type RecoveryCapabilitiesResponse = z.infer<typeof recoveryCapabilitiesResponseSchema>;

export const startRecoveryFromRunRequestSchema = z.object({
  backupId: z.string(),
  idempotencyKey: z.string().min(8).max(255),
});
export type StartRecoveryFromRunRequest = z.infer<typeof startRecoveryFromRunRequestSchema>;

export const BACKUP_ROUTES = {
  status: '/backups/status',
  history: '/backups',
  detail: (id: string) => `/backups/${encodeURIComponent(id)}`,
  run: '/backups/run',
  /** «ارسال دوبارهٔ بخش‌های نرسیده» for one run (NEXA-BACKUP-DELIVERY). */
  redeliver: (id: string) => `/backups/${encodeURIComponent(id)}/redeliver`,
  download: (id: string) => `/backups/${encodeURIComponent(id)}/archive`,
  /** One part of a split 7-Zip archive (E4); `part` is 1-based. */
  downloadPart: (id: string, part: number) =>
    `/backups/${encodeURIComponent(id)}/archive?part=${String(part)}`,
  archivePassword: '/backups/archive-password',
} as const;

export const RECOVERY_ROUTES = {
  capabilities: '/recoveries/capabilities',
  list: '/recoveries',
  /**
   * The upload. A raw `application/octet-stream` body, streamed to disk.
   *
   * Not multipart: this endpoint takes exactly one file and no fields, so a
   * multipart parser would be a dependency and an attack surface bought to
   * decode a wrapper around the only thing being sent. The ceiling is enforced
   * on the STREAM by the server's own counter rather than by a declared
   * `content-length`, because a chunked request declares none.
   */
  upload: '/recoveries/upload',
  fromRun: '/recoveries/from-run',
  detail: (id: string) => `/recoveries/${encodeURIComponent(id)}`,
  confirm: (id: string) => `/recoveries/${encodeURIComponent(id)}/confirm`,
  /** NEXA-FIX-RESTORE-SECRETS §2.3: the same request's restore test, again. */
  retest: (id: string) => `/recoveries/${encodeURIComponent(id)}/retest`,
  /** §2.3 «ادامه؛ این‌ها را دوباره وارد می‌کنم». */
  acknowledgeUnreadable: (id: string) =>
    `/recoveries/${encodeURIComponent(id)}/acknowledge-unreadable`,
  /** The Web Admin's attention strip: secrets a restore cleared and not yet re-entered. */
  secretReentry: '/secret-reentry',
} as const;

// --- Trials: the override, the reset and the operator's view (WP6-B) --------
//
// ADR-0015 is the policy and `docs/wp6-audit.md` §7 the design. The limit and the used
// count are separate numbers, `remaining` is derived, and `0` means zero, never
// unlimited.

export const TRIAL_OVERRIDE_PAGE_DEFAULT = 25;
export const TRIAL_OVERRIDE_PAGE_MAX = 100;
export const TRIAL_RESET_PAGE_DEFAULT = 25;
export const TRIAL_RESET_PAGE_MAX = 100;
/** How many customers a reset preview names. A sample, not the list. */
export const TRIAL_RESET_PREVIEW_SAMPLE = 10;
export const TRIAL_ADMIN_REASON_MAX_LENGTH = 500;

const trialLimitSchema = z.number().int().min(TRIAL_LIMIT_MIN).max(TRIAL_LIMIT_MAX);

/**
 * One customer's trial allowance, as the ONE evaluator computes it.
 *
 * `override` is the stored value, echoed, or null when the customer inherits the
 * global default — a screen that could not say which is ADR-0015's "write-only
 * setting". `featureEnabled` is here because an allowance on an installation that offers
 * no trial is a number nobody can use, and saying so is cheaper than an operator
 * discovering it from a customer. Since F5 it means "at least one panel has its trial
 * switched on" — the `trials` flag it used to echo is retired, and a panel's own trial is
 * the switch. The name is kept so the shape does not change under a client.
 */
export const trialAllowanceSchema = z.object({
  customerId: z.string(),
  featureEnabled: z.boolean(),
  globalLimit: trialLimitSchema,
  override: z.object({ limit: trialLimitSchema, setAt: z.iso.datetime() }).nullable(),
  effectiveLimit: trialLimitSchema,
  used: z.number().int().nonnegative(),
  remaining: z.number().int().nonnegative(),
});
export type TrialAllowanceResponse = z.infer<typeof trialAllowanceSchema>;

export const trialAllowanceResponseSchema = z.object({ trial: trialAllowanceSchema });
export type CustomerTrialResponse = z.infer<typeof trialAllowanceResponseSchema>;

/** Set, or replace, a customer's custom limit. The reason lands in the audit row. */
export const setTrialOverrideRequestSchema = z.object({
  idempotencyKey: z.string().min(8).max(255),
  limit: trialLimitSchema,
  reason: z.string().trim().max(TRIAL_ADMIN_REASON_MAX_LENGTH).optional(),
});
export type SetTrialOverrideRequest = z.infer<typeof setTrialOverrideRequestSchema>;

/**
 * Remove a customer's custom limit. It is REMOVED, never set to the default's value, so
 * a later change to the default applies to them again (ADR-0015).
 */
export const removeTrialOverrideRequestSchema = z.object({
  idempotencyKey: z.string().min(8).max(255),
  reason: z.string().trim().max(TRIAL_ADMIN_REASON_MAX_LENGTH).optional(),
});
export type RemoveTrialOverrideRequest = z.infer<typeof removeTrialOverrideRequestSchema>;

/** The customer as a trial list names them: identity, not a profile. */
const trialCustomerSchema = z.object({
  id: z.string(),
  telegramUserId: telegramUserIdSchema,
  username: z.string().nullable(),
  firstName: z.string().nullable(),
  status: z.enum(CUSTOMER_STATUSES),
});

/** "Customers with custom trial limits" — ADR-0015's administrative view. */
export const trialOverrideRowSchema = z.object({
  customer: trialCustomerSchema,
  limit: trialLimitSchema,
  used: z.number().int().nonnegative(),
  remaining: z.number().int().nonnegative(),
  setAt: z.iso.datetime(),
});
export type TrialOverrideRowResponse = z.infer<typeof trialOverrideRowSchema>;

export const trialOverrideListQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(TRIAL_OVERRIDE_PAGE_MAX).optional(),
  cursor: z.string().min(1).max(255).optional(),
});
export type TrialOverrideListQuery = z.infer<typeof trialOverrideListQuerySchema>;

export const trialOverrideListResponseSchema = z.object({
  overrides: z.array(trialOverrideRowSchema),
  nextCursor: z.string().nullable(),
});
export type TrialOverrideListResponse = z.infer<typeof trialOverrideListResponseSchema>;

/**
 * A global reset's dry run (ADR-0010 steps 1 and 2).
 *
 * `affectedGrants` is the number the operator types back to confirm; the execute
 * request carries it and is refused if the reset would stamp any other number.
 */
/**
 * The identity of the SET of grants a preview described (Codex, PR #65).
 *
 * An MD5 over the counted grant ids in id order — not a secret, a set identity. A count
 * alone lets a preview authorise a different reset: one previewed grant released and
 * another customer's claimed leaves the number unchanged. The confirmation carries this
 * back, and the server refuses a reset whose stamped set hashes to anything else.
 */
export const trialResetFingerprintSchema = z.string().regex(/^[0-9a-f]{32}$/);

export const trialResetPreviewResponseSchema = z.object({
  preview: z.object({
    affectedGrants: z.number().int().nonnegative(),
    affectedCustomers: z.number().int().nonnegative(),
    fingerprint: trialResetFingerprintSchema,
    sample: z.array(
      z.object({ customer: trialCustomerSchema, grants: z.number().int().positive() }),
    ),
  }),
});
export type TrialResetPreviewResponse = z.infer<typeof trialResetPreviewResponseSchema>;

/**
 * The confirmed reset. The reason is REQUIRED: this changes every customer's allowance
 * at once, and ADR-0010 asks a destructive action for a reason, not a checkbox.
 */
export const executeTrialResetRequestSchema = z.object({
  idempotencyKey: z.string().min(8).max(255),
  expectedGrants: z.number().int().positive(),
  /** The preview's `fingerprint`, so the confirmation binds to the set, not the count. */
  expectedFingerprint: trialResetFingerprintSchema,
  reason: z.string().trim().min(1).max(TRIAL_ADMIN_REASON_MAX_LENGTH),
});
export type ExecuteTrialResetRequest = z.infer<typeof executeTrialResetRequestSchema>;

/** ADR-0010 step 5: the recorded result. */
export const trialResetSchema = z.object({
  id: z.string(),
  actorAdminId: z.string(),
  reason: z.string(),
  affectedGrants: z.number().int().positive(),
  affectedCustomers: z.number().int().positive(),
  createdAt: z.iso.datetime(),
});
export type TrialResetSummaryResponse = z.infer<typeof trialResetSchema>;

export const trialResetResponseSchema = z.object({ reset: trialResetSchema });
export type TrialResetResponse = z.infer<typeof trialResetResponseSchema>;

export const trialResetListQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(TRIAL_RESET_PAGE_MAX).optional(),
  cursor: z.string().min(1).max(255).optional(),
});
export type TrialResetListQuery = z.infer<typeof trialResetListQuerySchema>;

export const trialResetListResponseSchema = z.object({
  resets: z.array(trialResetSchema),
  nextCursor: z.string().nullable(),
});
export type TrialResetListResponse = z.infer<typeof trialResetListResponseSchema>;

export const TRIAL_ROUTES = {
  allowance: (customerId: string) => `/users/${encodeURIComponent(customerId)}/trial`,
  setOverride: (customerId: string) => `/users/${encodeURIComponent(customerId)}/trial/override`,
  removeOverride: (customerId: string) =>
    `/users/${encodeURIComponent(customerId)}/trial/override/remove`,
  overrides: '/trials/overrides',
  resetPreview: '/trials/reset/preview',
  resets: '/trials/resets',
} as const;
