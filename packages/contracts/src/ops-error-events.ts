import type { OperationalSeverity } from './ports.js';
import type { SecretPurpose } from './secrets.js';
// BEGIN phase 6A PR-2: capacity guards
import {
  CAPACITY_BOT_LIMIT_PRESSURE_CODE,
  CAPACITY_DISK_CRITICAL_CLEARED_CODE,
  CAPACITY_DISK_CRITICAL_CODE,
  CAPACITY_DISK_WARNING_CLEARED_CODE,
  CAPACITY_DISK_WARNING_CODE,
  CAPACITY_HEAVY_JOB_DEFERRED_CODE,
  CAPACITY_MEMORY_LOW_CODE,
  CAPACITY_MEMORY_OK_CODE,
  CAPACITY_WORKER_LAG_CODE,
  CAPACITY_WORKER_LAG_OK_CODE,
} from './capacity.js';
// END phase 6A PR-2
// BEGIN phase 6A PR-3: the creator panel
import { AUTO_DELETE_HELD_CODE } from './auto-delete.js';
import { HOSTING_BOT_EXPIRED_CODE } from './hosting.js';
import { RESELLER_BOT_OPS_PREFIX } from './reseller-hosted-bot-keys.js';
// END phase 6A PR-3
import {
  CUSTOMER_NOTICES_PAUSED_CODE,
  CUSTOMER_NOTICES_RESUMED_CODE,
} from './customer-notifications.js';

/**
 * FIX-04 / FIX-05 (2026-10-09) — the ONE taxonomy of reportable operational events.
 *
 * The owner's instruction: every error the bot has, wherever it happens, recorded in the
 * operations log group with enough information to act on. This file is the map that says,
 * for every operational-event code this installation records, WHAT it is (its class and
 * area), HOW it is deduplicated, and HOW it is presented in the group. It adds no second
 * pipeline: every event still goes through the one recorder (`operational_events`), the
 * one projector (`NotifyingOperationalEventRecorder`) and the one dispatcher, which already
 * own dedupe, routing to the group's topics, retries, the per-minute ceiling and the
 * preserved (dead-letter) state.
 *
 * A code is part of the schema (CLAUDE.md): the entries below never rename or split one.
 * `docs/ops-error-events.md` is the coverage matrix this table is the source of truth for,
 * and `tests/unit/ops-error-events.test.ts` scans the source for every code recorded and
 * fails when one is not classified here.
 */

// ---------------------------------------------------------------------------
// Classes — the severity policy
// ---------------------------------------------------------------------------

/**
 * The five classes an operator reads, each with one policy (`OPS_ERROR_CLASS_POLICY`).
 *
 * `SECURITY` is a CLASS, not a stored severity. `operational_events.severity` is pinned by
 * a CHECK constraint to `OPERATIONAL_SEVERITIES`, and every reader of the column (the alerts
 * page, the notification centre's rank, the gateway-health roll-up) ranks by that list — a
 * sixth stored value would be a widened vocabulary an older replica cannot read after a
 * rollback. So a security event is STORED at the severity its policy names and PRESENTED
 * as `SECURITY`: the group message prints the class, and its code routes it to the
 * SECURITY topic (`OPS_LOG_TOPIC_ROUTES`) — by its family prefix, or, for
 * `payments.gateway_webhook_unverified`, by a route of its own ahead of `payments.`. The
 * unit test pins every code here to its topic, and every SECURITY-class code to SECURITY.
 */
export const OPS_ERROR_CLASSES = ['SECURITY', 'CRITICAL', 'ERROR', 'WARN', 'INFO'] as const;
export type OpsErrorClass = (typeof OPS_ERROR_CLASSES)[number];

export interface OpsErrorClassPolicy {
  /** The severity a NEW code of this class is recorded at. */
  readonly storedSeverity: OperationalSeverity;
  /** What earns the class. */
  readonly when: string;
}

export const OPS_ERROR_CLASS_POLICY: Readonly<Record<OpsErrorClass, OpsErrorClassPolicy>> = {
  SECURITY: {
    storedSeverity: 'WARN',
    when:
      'Somebody was refused, locked out or blocked, or a privileged identity changed: an ' +
      'actionable abuse or access fact. Never a customer typing something invalid.',
  },
  CRITICAL: {
    storedSeverity: 'CRITICAL',
    when:
      'Money or data is at risk, or the installation as a whole has stopped doing its job ' +
      '(a recovery failed, a lane every customer depends on stopped).',
  },
  ERROR: {
    storedSeverity: 'ERROR',
    when:
      'An operation failed and will not succeed on its own: an operator has to look ' +
      '(a payment link could not be made, a configuration was refused, a job stalled).',
  },
  WARN: {
    storedSeverity: 'WARN',
    when:
      'Degraded or ambiguous: the outcome is UNKNOWN, a fallback is in use, or the condition ' +
      'is retried automatically. Worth reading; not yet a failure.',
  },
  INFO: {
    storedSeverity: 'INFO',
    when: 'A recovery, or a fact an operator asked to be told. Never a failure.',
  },
};

/** The class a stored severity reads as when a code names no class of its own. */
export function opsErrorClassOfSeverity(severity: OperationalSeverity): OpsErrorClass {
  return severity === 'DEBUG' ? 'INFO' : severity;
}

// ---------------------------------------------------------------------------
// Areas — the owner's list
// ---------------------------------------------------------------------------

/** The owner's FIX-05 groups, one per row family of the coverage matrix. */
export const OPS_ERROR_AREAS = [
  'PAYMENTS',
  'WALLET',
  'DELIVERY',
  'TELEGRAM',
  'USERS',
  'BOT_SETUP',
  'ORDERS',
  'NOTIFICATIONS',
  'SECURITY',
  'JOBS',
  'PANELS',
  'BACKUPS',
  'SYSTEM',
] as const;
export type OpsErrorArea = (typeof OPS_ERROR_AREAS)[number];

/**
 * How a code's occurrences collapse.
 *
 * - `CONDITION` — one row per subject, open until a recovery code closes it; announced when
 *   it opens and again when it reopens.
 * - `PER_SUBJECT` — one row per subject (a payment, a message), never recovered: each
 *   subject is its own fact.
 * - `WINDOW` — one row per subject per aggregation window (`opsAggregationKey`): a storm
 *   of the same failure is one message per window with an occurrence counter, and the
 *   next window announces again if it is still happening.
 * - `PER_OCCURRENCE` — no dedupe key: every occurrence is a row (rare, bounded facts).
 */
export const OPS_ERROR_DEDUPE_POLICIES = [
  'CONDITION',
  'PER_SUBJECT',
  'WINDOW',
  'PER_OCCURRENCE',
] as const;
export type OpsErrorDedupePolicy = (typeof OPS_ERROR_DEDUPE_POLICIES)[number];

/** Whether a code reports something going wrong, something going right again, or a fact. */
export const OPS_ERROR_KINDS = ['FAILURE', 'RECOVERY', 'FACT'] as const;
export type OpsErrorKind = (typeof OPS_ERROR_KINDS)[number];

/**
 * How the group message is laid out. `GENERIC` is `ops.notification.operational_event`;
 * `PAYMENT_LINK` is `ops.notification.payment_link_failed` (FIX-04).
 */
export const OPS_ERROR_PRESENTATIONS = ['GENERIC', 'PAYMENT_LINK'] as const;
export type OpsErrorPresentation = (typeof OPS_ERROR_PRESENTATIONS)[number];

/** The template each presentation renders, from the frozen catalogue. */
export const OPS_ERROR_PRESENTATION_TEMPLATES = {
  GENERIC: 'ops.notification.operational_event',
  PAYMENT_LINK: 'ops.notification.payment_link_failed',
} as const satisfies Record<OpsErrorPresentation, string>;

// ---------------------------------------------------------------------------
// FIX-04 — payment link creation
// ---------------------------------------------------------------------------

/**
 * A gateway's create-invoice / payment-link request ended with no link a customer can
 * use, for any reason OTHER than an unknown outcome (which keeps its own, older code,
 * `payments.gateway_create_unknown`, so an operator's existing filter still finds it).
 * One row per gateway and failure kind per aggregation window.
 */
export const PAYMENT_LINK_CREATE_FAILED_CODE = 'payments.gateway_link_create_failed';
/** R7: a TonPays webhook refused for its signature, and the verified one that closes it. */
export const TONPAYS_SIGNATURE_REJECTED_CODE = 'tonpays.webhook.signature_rejected';
export const TONPAYS_SIGNATURE_VERIFIED_CODE = 'tonpays.webhook.signature_verified';

/** The phase the FIX-04 events name. A closed list, so a group filter can rely on it. */
export const OPS_ERROR_PHASES = ['PAYMENT_LINK_CREATE'] as const;
export type OpsErrorPhase = (typeof OPS_ERROR_PHASES)[number];

/**
 * Why a payment link was not made — every FIX-04 case, as a closed vocabulary the template
 * gives one Persian line each.
 *
 * `retryable` answers "may a LATER attempt succeed with nobody changing anything?": a
 * timeout or a 5xx may, a refused API key will not. It never means "Nexa re-sends this
 * request": a create whose answer was lost is never re-sent (CLAUDE.md, TonPays rules),
 * which is why `UNKNOWN` is not retryable.
 */
export const PAYMENT_LINK_FAILURE_KINDS = {
  NO_LINK: { retryable: false },
  MALFORMED_LINK: { retryable: false },
  NO_CARD: { retryable: false },
  BAD_REQUEST: { retryable: false },
  UNAUTHORIZED: { retryable: false },
  FORBIDDEN: { retryable: false },
  CONFIGURATION: { retryable: false },
  RATE_LIMITED: { retryable: true },
  PROVIDER_ERROR: { retryable: true },
  BAD_RESPONSE: { retryable: true },
  TIMEOUT: { retryable: true },
  UNREACHABLE: { retryable: true },
  UNKNOWN: { retryable: false },
} as const satisfies Record<string, { readonly retryable: boolean }>;
export type PaymentLinkFailureKind = keyof typeof PAYMENT_LINK_FAILURE_KINDS;

/**
 * FINAL: this attempt will not produce a usable link and nothing about it is in doubt.
 * UNKNOWN: the provider may have made an invoice; nothing is re-sent and an operator may
 * have to reconcile it.
 */
export const OPS_FAILURE_CLASSIFICATIONS = ['FINAL', 'UNKNOWN'] as const;
export type OpsFailureClassification = (typeof OPS_FAILURE_CLASSIFICATIONS)[number];

/** The template placeholder that selects each kind's line (`ops.notification.payment_link_failed`). */
export const PAYMENT_LINK_CAUSE_TOKENS = {
  NO_LINK: 'causeNoLink',
  MALFORMED_LINK: 'causeMalformedLink',
  NO_CARD: 'causeNoCard',
  BAD_REQUEST: 'causeBadRequest',
  UNAUTHORIZED: 'causeUnauthorized',
  FORBIDDEN: 'causeForbidden',
  CONFIGURATION: 'causeConfiguration',
  RATE_LIMITED: 'causeRateLimited',
  PROVIDER_ERROR: 'causeProviderError',
  BAD_RESPONSE: 'causeBadResponse',
  TIMEOUT: 'causeTimeout',
  UNREACHABLE: 'causeUnreachable',
  UNKNOWN: 'causeUnknown',
} as const satisfies Record<PaymentLinkFailureKind, string>;

// ---------------------------------------------------------------------------
// FIX-05 — the codes this fix adds
// ---------------------------------------------------------------------------

/** Anti-spam blocked a customer (WP20 §3.5). SECURITY; one row per customer per window. */
export const ANTI_SPAM_CUSTOMER_BLOCKED_CODE = 'antispam.customer_blocked';

/**
 * A worker loop stopped making progress (the heartbeat's `stalledLoops`). One condition per
 * loop, closed by `JOB_LOOP_RECOVERED_CODE` when the loop is fresh again.
 */
export const JOB_LOOP_STALLED_CODE = 'job.loop_stalled';
export const JOB_LOOP_RECOVERED_CODE = 'job.loop_recovered';

/**
 * R11 A3: a process role that is crashing and being restarted by its supervisor, again and
 * again, each life shorter than `PROCESS_RUN_STABLE_AFTER_MS`. The stalled-loop watchdog
 * cannot see it: it gives no verdict in a process's first minute (v0.8.2 hotfix), so a role
 * that dies in seconds was never reported at all. One condition per role
 * (`process.restart_storm:<role>`), announced once when the Nth restart inside the window
 * is seen and closed by `PROCESS_RESTART_STORM_ENDED_CODE` when a life of that role stays
 * up for a full `PROCESS_RUN_STABLE_AFTER_MS`.
 */
export const PROCESS_RESTART_STORM_CODE = 'process.restart_storm';
export const PROCESS_RESTART_STORM_ENDED_CODE = 'process.restart_storm_ended';
/** A life that ends before this many ms is a SHORT run; one that reaches it ends the episode. */
export const PROCESS_RUN_STABLE_AFTER_MS = 60_000;
/** Restarts after short runs, inside `PROCESS_RESTART_STORM_WINDOW_MS`, that open the condition. */
export const PROCESS_RESTART_STORM_MIN_RESTARTS = 3;
/** The window those restarts must fall in, measured from the first short run of the streak. */
export const PROCESS_RESTART_STORM_WINDOW_MS = 5 * 60_000;

/**
 * An API request failed with an unhandled 5xx. The body code of the same name has always
 * been answered to the client; this records it as an operational event too. One row per
 * failure name per window.
 */
export const INTERNAL_UNHANDLED_CODE = 'internal.unhandled';

/**
 * FIX10 (audit P1-b on #268): a gateway row whose processing THREW — a local exception,
 * never a provider's answer — on `GATEWAY_ROW_FAILURE_ALERT_AFTER` consecutive passes. The
 * pass isolates such a row (backs it off and goes on), so without this an approved payment
 * whose settlement throws every time would be visible only in the worker's log. One
 * condition per row, closed by `GATEWAY_ROW_RECOVERED_CODE` when it next processes cleanly.
 */
export const GATEWAY_ROW_FAILING_CODE = 'payments.gateway_row_failing';
export const GATEWAY_ROW_RECOVERED_CODE = 'payments.gateway_row_recovered';
/** Consecutive thrown passes of one row before its condition opens. */
export const GATEWAY_ROW_FAILURE_ALERT_AFTER = 3;

/**
 * Track 3 §1: a customer opened a service card and the panel answered — TWICE, the second
 * read confirming the first — that the service's account does not exist (`found: false`,
 * a positive statement, never a failed request). The customer's tap changes nothing: the
 * service keeps its state, nothing is deleted or refunded. This condition is how an
 * operator learns of it and decides from the Web Admin.
 *
 * One condition per service (dedupe key `service.panel_account_missing:<service id>`),
 * closed by `SERVICE_PANEL_ACCOUNT_FOUND_CODE` the next time a read finds the account. A
 * timeout, a 429 or a panel that is down is never this code: those are "this installation
 * does not know", kept apart from "the panel says no" at every layer (CLAUDE.md).
 */
export const SERVICE_PANEL_ACCOUNT_MISSING_CODE = 'service.panel_account_missing';
export const SERVICE_PANEL_ACCOUNT_FOUND_CODE = 'service.panel_account_found';
export const RICKPANEL_RESTRICTION_LOCK_LOST_CODE = 'panel.rickpanel_restriction_lock_lost';

/** The original per-service paid provisioning condition. */
export const DIGITAL_REFUND_REVIEW_REQUIRED_CODE = 'digital_refund.review_required';
export const DIGITAL_REFUND_REVIEW_RESOLVED_CODE = 'digital_refund.review_resolved';

export const PROVISIONING_STALLED_CODE = 'provisioning.stalled';

export const LUCKY_WHEEL_ATTENTION_CODE = 'lucky_wheel.award_needs_attention';
export const LUCKY_WHEEL_SETTLED_CODE = 'lucky_wheel.award_settled';
/** One usage-read condition per service, recovered by a fresh successful usage read. */
export const USAGE_SYNC_FAILED_CODE = 'provisioning.usage_sync_failed';
export const USAGE_SYNC_RESTORED_CODE = 'provisioning.usage_sync_restored';
export const LEGACY_USAGE_SYNC_RESTORED_CODE = 'provisioning.legacy_usage_sync_restored';

/** Persistent condition identity used by both older and current provisioning releases. */
export function provisioningConditionKey(serviceId: string): string {
  return `${PROVISIONING_STALLED_CODE}:${serviceId}`;
}

export function usageSyncConditionKey(serviceId: string): string {
  return `${USAGE_SYNC_FAILED_CODE}:${serviceId}`;
}

/** The dedupe key of one service's `SERVICE_PANEL_ACCOUNT_MISSING_CODE` condition. */
export function servicePanelAccountMissingKey(serviceId: string): string {
  return `${SERVICE_PANEL_ACCOUNT_MISSING_CODE}:${serviceId}`;
}

/**
 * Round 4 PR-H (post-import safety): more freshly raised automatic reminders left in one
 * hour than `reminders.burst_alarm_per_hour` allows — the "burst" the cutover runbook's
 * step 18 calls an incident. ONE condition per installation, opened by the customer
 * notification lane in the transaction that counted it and closed by
 * `REMINDER_BURST_CLEARED_CODE` when an hour ends below the threshold. Routed to the ERRORS
 * topic (`OPS_LOG_TOPIC_ROUTES`). The ceiling (`reminders.max_per_minute`) keeps shaping the
 * flow while it is open; switching the reminder flags off is the operator's remedy.
 */
export const REMINDER_BURST_CODE = 'notification.reminder_burst';
export const REMINDER_BURST_CLEARED_CODE = 'notification.reminder_burst_cleared';

// ---------------------------------------------------------------------------
// Aggregation
// ---------------------------------------------------------------------------

/**
 * The aggregation window of a `WINDOW` code: an hour. A storm of one failure is one group
 * message an hour with its counter, never one per occurrence — and the row, its counter
 * and the audit evidence beside it are all kept, so nothing is lost by not posting it.
 */
export const OPS_AGGREGATION_WINDOW_MS = 60 * 60_000;

/**
 * The dedupe key of a `WINDOW` code: the subject's key plus the window it falls in. Pure,
 * so two replicas reporting the same failure in the same window collapse onto one row.
 */
export function opsAggregationKey(
  subjectKey: string,
  at: Date,
  windowMs: number = OPS_AGGREGATION_WINDOW_MS,
): string {
  return `${subjectKey}@${String(Math.floor(at.getTime() / windowMs))}`;
}

/**
 * Phase 6A D0: the owner's security alerts and the off-site backup condition. Codes are schema:
 * never renamed or split. The `auth.` and `access.` prefixes route the three alerts to the
 * SECURITY topic, `backup.` the off-site pair to BACKUPS (`OPS_LOG_TOPIC_ROUTES`).
 */
export const OWNER_ALERT_LOGIN_NEW_IP_CODE = 'auth.login_new_ip';
export const OWNER_ALERT_DATA_EXPORTED_CODE = 'access.data_exported';
export const OWNER_ALERT_BULK_READ_CODE = 'access.bulk_read';
export const BACKUP_OFFSITE_FAILED_CODE = 'backup.offsite_failed';
export const BACKUP_OFFSITE_OK_CODE = 'backup.offsite_ok';
/**
 * Owner 2026-11-11 (`backup.archive_keep_on_host` off): the operations line written once per
 * archive removed from the host because the Telegram group holds it in full. Names the run.
 */
export const BACKUP_ARCHIVE_REMOVED_AFTER_DELIVERY_CODE = 'backup.archive_removed_after_delivery';

/**
 * PR #411: a long-running role's cached tenant no longer exists and was not known to be the
 * installation's PRIMARY tenant (a hosted or reseller tenant, or one whose kind was never
 * recorded). The role is never moved onto the owner's tenant: it stops that scope and tells the
 * OWNER, on the PRIMARY tenant only, so it reaches the installation operator's group and never a
 * hosted tenant's. One condition per vanished tenant (dedupe key `<code>:<tenant id>`); there is
 * no recovery code, because a tenant that vanished does not come back to this process.
 */
export const INSTALLATION_TENANT_VANISHED_CODE = 'tenancy.cached_tenant_vanished';

/**
 * NEXA-FIX-RESTORE-SECRETS §2.6: a stored secret this installation can no longer read — its
 * ciphertext failed authenticated decryption (`platform.secret_auth_failed`) or names a key
 * this installation does not hold (`platform.secret_key_unknown`). The v0.9.9 incident: a
 * restore onto a server whose key had the same id and different material left every secret
 * unreadable, and the only signal was a worker log line every 15 seconds.
 *
 * ONE condition per tenant and secret KIND (`secretUnreadableConditionKey`), not per row: the
 * owner re-enters a kind on one page, and seven unreadable gateway keys are one thing to do.
 * Closed by `SECRET_READ_OK_CODE` when the kind reads again (the value was re-entered).
 * Raised on the Web Admin alerts page from the process that met it — never only through the
 * operations group, which may itself depend on the unreadable bot token.
 */
export const SECRET_READ_FAILED_CODE = 'secrets.read_failed';
export const SECRET_READ_OK_CODE = 'secrets.read_ok';

/**
 * The kinds an unreadable secret is reported as: one per place the owner re-enters it
 * (ربات‌ها، پنل‌ها، روش‌های پرداخت، بکاپ و بازیابی، پشتیبانی هوشمند), and `OTHER` for the
 * purposes no page re-enters (a TOTP factor, an import key, a sealed export).
 */
export const UNREADABLE_SECRET_KINDS = [
  'BOT_TOKEN',
  'PANEL_CREDENTIALS',
  'GATEWAY_KEYS',
  'BACKUP_PASSWORD',
  'SUPPORT_AI_KEY',
  'OTHER',
] as const;
export type UnreadableSecretKind = (typeof UNREADABLE_SECRET_KINDS)[number];

/** The kind a purpose is reported under. Total over `SECRET_PURPOSES`. */
export function unreadableSecretKindOf(purpose: SecretPurpose): UnreadableSecretKind {
  switch (purpose) {
    case 'bot_instance.token':
      return 'BOT_TOKEN';
    case 'panel.username':
    case 'panel.password':
    case 'panel.api_token':
      return 'PANEL_CREDENTIALS';
    case 'payment_gateway.api_key':
    case 'payment_gateway.webhook_secret':
    case 'payment_gateway.tonpays_v2_previous_webhook_secret':
    case 'payment_gateway.verify_key':
    case 'payment_gateway.refund_card':
      return 'GATEWAY_KEYS';
    case 'backup.archive_password':
      return 'BACKUP_PASSWORD';
    case 'support_ai_provider.api_key':
      return 'SUPPORT_AI_KEY';
    default:
      return 'OTHER';
  }
}

/** The dedupe key of one kind's `SECRET_READ_FAILED_CODE` condition. */
export function secretUnreadableConditionKey(kind: UnreadableSecretKind): string {
  return `${SECRET_READ_FAILED_CODE}:${kind}`;
}

// ---------------------------------------------------------------------------
// The catalogue
// ---------------------------------------------------------------------------

export interface OpsErrorEventDefinition {
  /** The exact code, or — with `prefix: true` — a family of codes built at run time. */
  readonly code: string;
  readonly prefix?: true;
  readonly area: OpsErrorArea;
  readonly kind: OpsErrorKind;
  readonly dedupe: OpsErrorDedupePolicy;
  /**
   * The class to PRESENT, when it differs from the stored severity's own reading
   * (`opsErrorClassOfSeverity`). Every security code names `SECURITY`; the rest are read
   * from the severity their producer records.
   */
  readonly eventClass?: OpsErrorClass;
  readonly presentation?: OpsErrorPresentation;
  /** The failure code a recovery closes. */
  readonly recovers?: string;
}

/**
 * v0.9.7: the operational-event codes of the automatic cleanup (below). Under
 * the catalogued `maintenance.` family; a code is part of the schema and is never renamed.
 */
export const LEGACY_CLEANUP_AWAITING_DESTINATION_CODE =
  'maintenance.legacy_cleanup_awaiting_backup_destination';
export const LEGACY_CLEANUP_DESTINATION_READY_CODE =
  'maintenance.legacy_cleanup_backup_destination_ready';
export const LEGACY_CLEANUP_RECONCILIATION_DIFFERS_CODE =
  'maintenance.legacy_cleanup_reconciliation_differs';

export const LEGACY_CLEANUP_SERVICES_UNSETTLED_CODE =
  'maintenance.legacy_cleanup_services_unsettled';

const failure = (
  code: string,
  area: OpsErrorArea,
  dedupe: OpsErrorDedupePolicy,
  extra: Partial<OpsErrorEventDefinition> = {},
): OpsErrorEventDefinition => ({ code, area, kind: 'FAILURE', dedupe, ...extra });
const recovery = (code: string, area: OpsErrorArea, recovers: string): OpsErrorEventDefinition => ({
  code,
  area,
  kind: 'RECOVERY',
  dedupe: 'PER_OCCURRENCE',
  recovers,
});
const fact = (
  code: string,
  area: OpsErrorArea,
  dedupe: OpsErrorDedupePolicy,
  extra: Partial<OpsErrorEventDefinition> = {},
): OpsErrorEventDefinition => ({ code, area, kind: 'FACT', dedupe, ...extra });

/**
 * Every operational-event code this installation records, classified. The unit test that
 * scans the source for recorded codes is what keeps this complete.
 */
export const OPS_ERROR_EVENTS: readonly OpsErrorEventDefinition[] = [
  // --- Payments: gateways, receipts, FX ---------------------------------------------------
  failure(PAYMENT_LINK_CREATE_FAILED_CODE, 'PAYMENTS', 'WINDOW', {
    presentation: 'PAYMENT_LINK',
  }),
  failure('payments.gateway_create_unknown', 'PAYMENTS', 'PER_SUBJECT', {
    presentation: 'PAYMENT_LINK',
  }),
  failure('payments.gateway_misconfigured', 'PAYMENTS', 'CONDITION'),
  recovery('payments.gateway_configured', 'PAYMENTS', 'payments.gateway_misconfigured'),
  failure('payments.gateway_late_completion', 'PAYMENTS', 'PER_SUBJECT'),
  failure('payments.tonpays_v2_late_approval_unverified', 'PAYMENTS', 'PER_SUBJECT'),
  failure('payments.gateway_identity_mismatch', 'PAYMENTS', 'PER_SUBJECT'),
  failure('payments.gateway_charge_unmatched', 'PAYMENTS', 'PER_SUBJECT'),
  // R12 F1 item 6: Telegram refunded a Stars charge outside Nexa; the operator follows it up.
  failure('payments.gateway_charge_refunded', 'PAYMENTS', 'PER_SUBJECT'),
  failure('payments.gateway_receipt_unknown', 'PAYMENTS', 'PER_SUBJECT'),
  // F-04: a won reward the wheel could not deliver by itself, open until it is delivered or an
  // operator ends its follow-up.
  failure(LUCKY_WHEEL_ATTENTION_CODE, 'DELIVERY', 'CONDITION'),
  recovery(LUCKY_WHEEL_SETTLED_CODE, 'DELIVERY', LUCKY_WHEEL_ATTENTION_CODE),
  failure('payments.gateway_card_change_unknown', 'PAYMENTS', 'PER_SUBJECT'),
  // Round 6: a customer's cancel or refund request whose answer was lost.
  failure('payments.gateway_request_unknown', 'PAYMENTS', 'PER_SUBJECT'),
  failure('payments.gateway_review_unresolved', 'PAYMENTS', 'CONDITION'),
  recovery('payments.gateway_review_reconciled', 'PAYMENTS', 'payments.gateway_review_unresolved'),
  failure('payments.gateway_webhook_unverified', 'PAYMENTS', 'CONDITION', {
    eventClass: 'SECURITY',
  }),
  recovery('payments.gateway_webhook_verified', 'PAYMENTS', 'payments.gateway_webhook_unverified'),
  // R7: a TonPays webhook whose signature did not verify against the stored secret. One
  // condition per route (rolled up, not one per request), closed by the next verified one.
  failure(TONPAYS_SIGNATURE_REJECTED_CODE, 'PAYMENTS', 'CONDITION'),
  recovery(TONPAYS_SIGNATURE_VERIFIED_CODE, 'PAYMENTS', TONPAYS_SIGNATURE_REJECTED_CODE),
  // FIX-03 (batch 2026-10-10): the provider approved and the settlement transaction refused
  // (nothing moved; asked again inside the deadline). One condition per payment, closed by
  // `payments.gateway_settlement_decided` once the lane decides that payment (settled,
  // already settled, held, failed, or recorded late) — audit P2-b on #260.
  failure('payments.gateway_settlement_failed', 'PAYMENTS', 'CONDITION'),
  recovery('payments.gateway_settlement_decided', 'PAYMENTS', 'payments.gateway_settlement_failed'),
  // FIX-03 (batch 2026-10-10): a gateway's inquiries keep failing (timeouts, 5xx, 429), so
  // approvals cannot be read. One condition per gateway, closed by its next answered inquiry.
  failure('payments.gateway_inquiry_failing', 'PAYMENTS', 'CONDITION'),
  recovery('payments.gateway_inquiry_ok', 'PAYMENTS', 'payments.gateway_inquiry_failing'),
  // FIX10 (audit P1-b on #268): one gateway row (an invoice or a receipt upload) whose
  // processing has thrown on several passes in a row. It is isolated and backed off, so
  // nothing else reports it: one condition per row, closed when the row next processes
  // without throwing.
  failure(GATEWAY_ROW_FAILING_CODE, 'PAYMENTS', 'CONDITION'),
  recovery(GATEWAY_ROW_RECOVERED_CODE, 'PAYMENTS', GATEWAY_ROW_FAILING_CODE),
  failure('payments.receipt_push_failed', 'PAYMENTS', 'CONDITION'),
  recovery('payments.receipt_push_ok', 'PAYMENTS', 'payments.receipt_push_failed'),
  failure('payments.refund_request_push_failed', 'PAYMENTS', 'CONDITION'),
  recovery('payments.refund_request_push_ok', 'PAYMENTS', 'payments.refund_request_push_failed'),
  failure('fx.quote_unavailable', 'PAYMENTS', 'CONDITION'),
  failure('fx.quote_rejected', 'PAYMENTS', 'CONDITION'),
  failure('fx.source_unavailable', 'PAYMENTS', 'CONDITION'),
  failure('fx.fallback_in_use', 'PAYMENTS', 'CONDITION'),
  failure('fx.single_source', 'PAYMENTS', 'CONDITION'),
  failure('fx.stale_quote_used', 'PAYMENTS', 'CONDITION'),

  // --- Wallet and refunds -----------------------------------------------------------------
  fact('order.refunded_undeliverable', 'WALLET', 'PER_SUBJECT'),

  // --- Delivery: provisioning, panels -----------------------------------------------------
  failure(PROVISIONING_STALLED_CODE, 'DELIVERY', 'CONDITION'),
  recovery('provisioning.delivered', 'DELIVERY', PROVISIONING_STALLED_CODE),
  failure(USAGE_SYNC_FAILED_CODE, 'DELIVERY', 'CONDITION'),
  recovery(USAGE_SYNC_RESTORED_CODE, 'DELIVERY', USAGE_SYNC_FAILED_CODE),
  recovery(LEGACY_USAGE_SYNC_RESTORED_CODE, 'DELIVERY', PROVISIONING_STALLED_CODE),
  failure('provisioning.authentication_deferred', 'DELIVERY', 'WINDOW'),
  failure(SERVICE_PANEL_ACCOUNT_MISSING_CODE, 'DELIVERY', 'CONDITION'),
  // P0b (2026-12 audit): an automatic deletion held before the panel for an operator.
  failure(AUTO_DELETE_HELD_CODE, 'DELIVERY', 'PER_SUBJECT'),
  recovery(SERVICE_PANEL_ACCOUNT_FOUND_CODE, 'DELIVERY', SERVICE_PANEL_ACCOUNT_MISSING_CODE),
  failure(RICKPANEL_RESTRICTION_LOCK_LOST_CODE, 'PANELS', 'PER_SUBJECT'),
  failure('panel.health.', 'PANELS', 'CONDITION', { prefix: true }),
  failure('panel.capacity.full', 'PANELS', 'CONDITION'),
  failure('panel.capacity.warning', 'PANELS', 'CONDITION'),
  recovery('panel.capacity.recovered', 'PANELS', 'panel.capacity.full'),
  failure('panel.monitor.tenant_budget_exceeded', 'PANELS', 'CONDITION'),
  recovery('panel.monitor.tenant_budget_ok', 'PANELS', 'panel.monitor.tenant_budget_exceeded'),
  failure('panel.monitor.scheduler_capacity_exceeded', 'PANELS', 'CONDITION'),
  recovery(
    'panel.monitor.scheduler_capacity_ok',
    'PANELS',
    'panel.monitor.scheduler_capacity_exceeded',
  ),
  failure('panel.probe.limited', 'PANELS', 'CONDITION'),
  recovery('panel.probe.ok', 'PANELS', 'panel.probe.limited'),

  // --- Telegram: sends, edits, webhook, rate limits ---------------------------------------
  failure('telegram.customer_send_failed', 'TELEGRAM', 'CONDITION'),
  recovery('telegram.customer_send_ok', 'TELEGRAM', 'telegram.customer_send_failed'),
  failure('telegram.appearance_decoration_failed', 'TELEGRAM', 'CONDITION'),
  recovery(
    'telegram.appearance_decoration_ok',
    'TELEGRAM',
    'telegram.appearance_decoration_failed',
  ),
  // R4 PR-F: a screen Telegram refused as a rich message and that was re-sent the ordinary
  // way. One row per bot per hour (`opsAggregationKey`), routed to ERRORS.
  failure('telegram.rich_message_refused', 'TELEGRAM', 'WINDOW'),
  failure('telegram.turn_failed', 'TELEGRAM', 'WINDOW'),
  failure('telegram.ops_group_update_failed', 'TELEGRAM', 'WINDOW'),
  failure('telegram.message_retention_failing', 'TELEGRAM', 'CONDITION'),
  recovery(
    'telegram.message_retention_recovered',
    'TELEGRAM',
    'telegram.message_retention_failing',
  ),
  fact('channels.membership_customer_unresolved', 'TELEGRAM', 'WINDOW', { eventClass: 'INFO' }),
  failure('channels.membership_unavailable', 'TELEGRAM', 'CONDITION'),
  recovery('channels.membership_recovered', 'TELEGRAM', 'channels.membership_unavailable'),
  failure('support.business_update_failed', 'TELEGRAM', 'WINDOW'),
  failure('support.business_connection.unusable', 'TELEGRAM', 'CONDITION'),
  recovery(
    'support.business_connection.usable',
    'TELEGRAM',
    'support.business_connection.unusable',
  ),
  failure('support.handoff_required', 'TELEGRAM', 'CONDITION'),
  recovery('support.handoff_resolved', 'TELEGRAM', 'support.handoff_required'),

  // --- Users: abuse and blocks ------------------------------------------------------------
  failure(ANTI_SPAM_CUSTOMER_BLOCKED_CODE, 'USERS', 'WINDOW', { eventClass: 'SECURITY' }),
  failure('antispam.unavailable', 'USERS', 'CONDITION', { eventClass: 'SECURITY' }),
  recovery('antispam.recovered', 'USERS', 'antispam.unavailable'),

  // --- Bot setup: token, registration, menus ----------------------------------------------
  failure('bot.token_replacement_incomplete', 'BOT_SETUP', 'CONDITION'),
  recovery('bot.token_replacement_completed', 'BOT_SETUP', 'bot.token_replacement_incomplete'),
  failure('bot.command_sync_failing', 'BOT_SETUP', 'CONDITION'),
  recovery('bot.command_sync_recovered', 'BOT_SETUP', 'bot.command_sync_failing'),
  failure('bot_menu.published_unreadable', 'BOT_SETUP', 'CONDITION'),
  recovery('bot_menu.published_readable', 'BOT_SETUP', 'bot_menu.published_unreadable'),
  failure('settings.stored_value_invalid', 'SYSTEM', 'CONDITION'),
  recovery('settings.stored_value_valid', 'SYSTEM', 'settings.stored_value_invalid'),
  // NEXA-FIX-RESTORE-SECRETS §2.6: a stored secret that no longer decrypts. One condition per
  // tenant and kind; re-entering the value closes it.
  failure(SECRET_READ_FAILED_CODE, 'SYSTEM', 'CONDITION'),
  recovery(SECRET_READ_OK_CODE, 'SYSTEM', SECRET_READ_FAILED_CODE),

  // --- Security: denials, lock-outs, administrator changes --------------------------------
  failure('access.permission_denied', 'SECURITY', 'PER_OCCURRENCE', { eventClass: 'SECURITY' }),
  failure('auth.login_locked_out', 'SECURITY', 'PER_SUBJECT', { eventClass: 'SECURITY' }),
  fact('admin.', 'SECURITY', 'PER_OCCURRENCE', { prefix: true, eventClass: 'SECURITY' }),
  // Phase 6A D0: the owner's security alerts. Recorded ONLY in the installation tenant's scope,
  // so they reach the installation operator's operations group and never a hosted tenant's.
  // A Web Admin sign-in from an address this administrator has not used before (the first
  // sign-in ever only remembers its address); any data export; one read, or one window of
  // reads, larger than the `security.bulk_read_*` settings allow.
  fact(OWNER_ALERT_LOGIN_NEW_IP_CODE, 'SECURITY', 'PER_OCCURRENCE', { eventClass: 'SECURITY' }),
  fact(OWNER_ALERT_DATA_EXPORTED_CODE, 'SECURITY', 'PER_OCCURRENCE', { eventClass: 'SECURITY' }),
  fact(OWNER_ALERT_BULK_READ_CODE, 'SECURITY', 'PER_SUBJECT', { eventClass: 'SECURITY' }),

  // --- Notifications and the outbox -------------------------------------------------------
  failure('outbox.message_exhausted', 'NOTIFICATIONS', 'PER_SUBJECT'),
  fact('notification.sweep_withdrawn', 'NOTIFICATIONS', 'PER_SUBJECT'),
  failure(REMINDER_BURST_CODE, 'NOTIFICATIONS', 'CONDITION'),
  recovery(REMINDER_BURST_CLEARED_CODE, 'NOTIFICATIONS', REMINDER_BURST_CODE),
  // R5A-2 item 5: the owner's emergency switch for automated customer messages. One condition
  // per tenant, open while the switch is on; turning it off is the recovery.
  failure(CUSTOMER_NOTICES_PAUSED_CODE, 'NOTIFICATIONS', 'CONDITION'),
  recovery(CUSTOMER_NOTICES_RESUMED_CODE, 'NOTIFICATIONS', CUSTOMER_NOTICES_PAUSED_CODE),
  fact('ops_group.topic_recreated', 'NOTIFICATIONS', 'PER_OCCURRENCE'),
  // Telegram did not say whether it created the topic: an administrator links or asks again.
  fact('ops_group.topic_unknown', 'NOTIFICATIONS', 'PER_OCCURRENCE'),

  // --- Jobs and the worker ----------------------------------------------------------------
  failure(JOB_LOOP_STALLED_CODE, 'JOBS', 'CONDITION'),
  recovery(JOB_LOOP_RECOVERED_CODE, 'JOBS', JOB_LOOP_STALLED_CODE),
  failure(PROCESS_RESTART_STORM_CODE, 'JOBS', 'CONDITION'),
  recovery(PROCESS_RESTART_STORM_ENDED_CODE, 'JOBS', PROCESS_RESTART_STORM_CODE),
  failure(INTERNAL_UNHANDLED_CODE, 'SYSTEM', 'WINDOW'),

  failure(DIGITAL_REFUND_REVIEW_REQUIRED_CODE, 'PAYMENTS', 'CONDITION'),
  recovery(DIGITAL_REFUND_REVIEW_RESOLVED_CODE, 'PAYMENTS', DIGITAL_REFUND_REVIEW_REQUIRED_CODE),

  // --- Backups and recovery ---------------------------------------------------------------
  failure('backup.run_failed', 'BACKUPS', 'CONDITION'),
  recovery('backup.run_ok', 'BACKUPS', 'backup.run_failed'),
  failure('backup.delivery_failed', 'BACKUPS', 'CONDITION'),
  recovery('backup.delivery_ok', 'BACKUPS', 'backup.delivery_failed'),
  // E4: some parts of a split archive reached Telegram and some did not — the copy that
  // left the host is incomplete. Its own condition, routed to ERRORS (`OPS_LOG_TOPIC_ROUTES`).
  failure('backup.delivery_partial', 'BACKUPS', 'CONDITION'),
  recovery('backup.delivery_partial_ok', 'BACKUPS', 'backup.delivery_partial'),
  failure('backup.cleanup_failed', 'BACKUPS', 'CONDITION'),
  recovery('backup.cleanup_ok', 'BACKUPS', 'backup.cleanup_failed'),
  // Owner 2026-11-11: an archive removed from the host because the Telegram group holds it
  // in full (`backup.archive_keep_on_host` off). One line per removal, naming the run.
  fact(BACKUP_ARCHIVE_REMOVED_AFTER_DELIVERY_CODE, 'BACKUPS', 'PER_OCCURRENCE'),
  failure('backup.disk_threshold_exceeded', 'BACKUPS', 'CONDITION'),
  recovery('backup.disk_threshold_ok', 'BACKUPS', 'backup.disk_threshold_exceeded'),
  failure('backup.interval_exceeded', 'BACKUPS', 'CONDITION'),
  recovery('backup.interval_ok', 'BACKUPS', 'backup.interval_exceeded'),
  // Phase 6A D0: the off-site (S3-compatible, write-only) copy of a verified archive did not
  // land. One installation-wide condition; the local archive is never removed because of it.
  failure(BACKUP_OFFSITE_FAILED_CODE, 'BACKUPS', 'CONDITION'),
  recovery(BACKUP_OFFSITE_OK_CODE, 'BACKUPS', BACKUP_OFFSITE_FAILED_CODE),
  failure('recovery.run_failed', 'BACKUPS', 'CONDITION'),
  recovery('recovery.run_ok', 'BACKUPS', 'recovery.run_failed'),

  // --- Incidents and the platform -------------------------------------------------
  fact('incident.', 'SYSTEM', 'CONDITION', { prefix: true }),
  fact('maintenance.', 'SYSTEM', 'CONDITION', { prefix: true }),
  // v0.9.7: the automatic cleanup after an import deletes nothing until a backup destination
  // exists (its archive must reach Telegram first). One condition per tenant, re-checked
  // daily; a destination appearing is the recovery.
  failure(LEGACY_CLEANUP_AWAITING_DESTINATION_CODE, 'SYSTEM', 'CONDITION'),
  recovery(
    LEGACY_CLEANUP_DESTINATION_READY_CODE,
    'SYSTEM',
    LEGACY_CLEANUP_AWAITING_DESTINATION_CODE,
  ),
  // v0.9.7: the finished import's balance reconciliation is missing or names a difference;
  // the cleanup waits for a person and deletes nothing.
  failure(LEGACY_CLEANUP_RECONCILIATION_DIFFERS_CODE, 'SYSTEM', 'CONDITION'),
  failure(LEGACY_CLEANUP_SERVICES_UNSETTLED_CODE, 'SYSTEM', 'CONDITION'),
  // Once per day or 30-day period: the administrator assistant's own ceiling passed 80 %.
  fact('support_ops.admin_ai_budget_warning', 'SYSTEM', 'CONDITION'),
  fact('system.ping', 'SYSTEM', 'PER_OCCURRENCE'),

  // --- BEGIN phase 6A PR-2: capacity guards (owner only; recorded on the installation tenant)
  failure(CAPACITY_BOT_LIMIT_PRESSURE_CODE, 'SYSTEM', 'WINDOW'),
  failure(CAPACITY_HEAVY_JOB_DEFERRED_CODE, 'JOBS', 'WINDOW'),
  failure(CAPACITY_DISK_WARNING_CODE, 'SYSTEM', 'CONDITION'),
  recovery(CAPACITY_DISK_WARNING_CLEARED_CODE, 'SYSTEM', CAPACITY_DISK_WARNING_CODE),
  failure(CAPACITY_DISK_CRITICAL_CODE, 'SYSTEM', 'CONDITION'),
  recovery(CAPACITY_DISK_CRITICAL_CLEARED_CODE, 'SYSTEM', CAPACITY_DISK_CRITICAL_CODE),
  failure(CAPACITY_MEMORY_LOW_CODE, 'SYSTEM', 'CONDITION'),
  recovery(CAPACITY_MEMORY_OK_CODE, 'SYSTEM', CAPACITY_MEMORY_LOW_CODE),
  failure(CAPACITY_WORKER_LAG_CODE, 'JOBS', 'CONDITION'),
  recovery(CAPACITY_WORKER_LAG_OK_CODE, 'JOBS', CAPACITY_WORKER_LAG_CODE),
  // --- END phase 6A PR-2

  // --- BEGIN phase 6A PR-3: the creator panel (owner only; recorded on the installation tenant)
  fact(HOSTING_BOT_EXPIRED_CODE, 'SYSTEM', 'PER_SUBJECT'),
  // Reseller-phase PR-6: a reseller's dedicated bot — approved, each fee debit, a short
  // wallet, a stop after the grace days and a resume. One family, Persian at the source.
  fact(RESELLER_BOT_OPS_PREFIX, 'SYSTEM', 'PER_OCCURRENCE', { prefix: true }),
  // --- END phase 6A PR-3
  // PR #411: a cached tenant that vanished and was not the installation's PRIMARY (owner only).
  failure(INSTALLATION_TENANT_VANISHED_CODE, 'SYSTEM', 'CONDITION'),
];

/** The entry for a code: its exact entry first, then the longest family prefix. */
export function opsErrorEventFor(code: string): OpsErrorEventDefinition | null {
  let best: OpsErrorEventDefinition | null = null;
  for (const entry of OPS_ERROR_EVENTS) {
    if (entry.prefix === undefined) {
      if (entry.code === code) return entry;
    } else if (
      code.startsWith(entry.code) &&
      (best === null || entry.code.length > best.code.length)
    ) {
      best = entry;
    }
  }
  return best;
}

/** The class an event is PRESENTED as: its code's own class, else its severity's. */
export function opsErrorClassOf(code: string, severity: OperationalSeverity): OpsErrorClass {
  return opsErrorEventFor(code)?.eventClass ?? opsErrorClassOfSeverity(severity);
}

/** How an event is presented in the group. Unknown codes are `GENERIC`, never refused. */
export function opsErrorPresentationOf(code: string): OpsErrorPresentation {
  return opsErrorEventFor(code)?.presentation ?? 'GENERIC';
}
