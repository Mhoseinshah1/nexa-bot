import {
  CURRENCY_CODES,
  CUSTOMER_FEE_BASIS_POINTS_MAX,
  CUSTOMER_FEE_BASIS_POINTS_MIN,
  DIGITAL_PAYMENT_METHODS,
  DIGITAL_REFUND_ATTEMPT_STATES,
  PAYMENT_GATEWAY_ROLLOUT_AUDIENCES,
  type DigitalGatewayConfig,
  type PaymentGatewayRolloutAudience,
} from '@nexa/contracts';
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgPolicy,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { TENANT_POLICY, TENANT_POLICY_PREDICATE } from '../row-level-security.js';
import { enumCheck, timestamptz } from './_shared.js';
import { refunds } from './refunds.js';
import { tenants } from './tenancy.js';

function tenantPolicy() {
  return pgPolicy(TENANT_POLICY, {
    using: sql.raw(TENANT_POLICY_PREDICATE),
    withCheck: sql.raw(TENANT_POLICY_PREDICATE),
  });
}

/** Independent digital settings. The VPN routes continue to read payment_gateways. */
export const paymentGatewayDomainSettings = pgTable(
  'payment_gateway_domain_settings',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    provider: text('provider').notNull(),
    businessDomain: text('business_domain').notNull().default('DIGITAL'),
    enabled: boolean('enabled').notNull().default(false),
    /** A legacy binary sees a pilot as disabled and refuses new orders. */
    rolloutAudience: text('rollout_audience')
      .$type<PaymentGatewayRolloutAudience>()
      .notNull()
      .default('ALL'),
    minAmount: bigint('min_amount', { mode: 'bigint' })
      .notNull()
      .default(sql`0`),
    maxAmount: bigint('max_amount', { mode: 'bigint' })
      .notNull()
      .default(sql`0`),
    boundsCurrency: text('bounds_currency').notNull(),
    customerFeeBps: integer('customer_fee_bps').notNull().default(0),
    sortOrder: integer('sort_order').notNull().default(0),
    pendingLifetimeMinutes: integer('pending_lifetime_minutes').notNull(),
    latePaymentPolicy: text('late_payment_policy').notNull(),
    receiptRequired: boolean('receipt_required').notNull().default(false),
    activateAfterPayments: integer('activate_after_payments').notNull().default(0),
    deactivateAfterPayments: integer('deactivate_after_payments').notNull().default(0),
    activateAfterAccountDays: integer('activate_after_account_days').notNull().default(0),
    /** What this provider needs besides its secrets (`digitalGatewayConfigSchema`). */
    providerConfig: jsonb('provider_config')
      .$type<DigitalGatewayConfig>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      name: 'payment_gateway_domain_settings_pk',
      columns: [table.tenantId, table.provider, table.businessDomain],
    }),
    check('payment_gateway_domain_settings_domain_check', sql`business_domain = 'DIGITAL'`),
    check(
      'payment_gateway_domain_settings_rollout_audience_check',
      enumCheck('rollout_audience', PAYMENT_GATEWAY_ROLLOUT_AUDIENCES),
    ),
    check(
      'payment_gateway_domain_settings_pilot_enabled_check',
      sql`rollout_audience <> 'AUTHORIZED_ADMINS' OR enabled = false`,
    ),
    check(
      'payment_gateway_domain_settings_provider_check',
      enumCheck('provider', DIGITAL_PAYMENT_METHODS),
    ),
    check(
      'payment_gateway_domain_settings_currency_check',
      enumCheck('bounds_currency', CURRENCY_CODES),
    ),
    check(
      'payment_gateway_domain_settings_amount_window_check',
      sql`min_amount >= 0 AND max_amount >= 0 AND (max_amount = 0 OR max_amount >= min_amount)`,
    ),
    check(
      'payment_gateway_domain_settings_fee_check',
      sql`customer_fee_bps BETWEEN ${sql.raw(String(CUSTOMER_FEE_BASIS_POINTS_MIN))} AND ${sql.raw(String(CUSTOMER_FEE_BASIS_POINTS_MAX))}`,
    ),
    check(
      'payment_gateway_domain_settings_config_check',
      sql`jsonb_typeof(provider_config) = 'object'`,
    ),
    check('payment_gateway_domain_settings_sort_check', sql`sort_order BETWEEN 0 AND 100000`),
    check('payment_gateway_domain_settings_lifetime_check', sql`pending_lifetime_minutes > 0`),
    check(
      'payment_gateway_domain_settings_late_policy_check',
      sql`(provider = 'TELEGRAM_STARS' AND late_payment_policy = 'NATIVE_REFUND')
          OR (provider <> 'TELEGRAM_STARS' AND late_payment_policy = 'REVIEW')`,
    ),
    check(
      'payment_gateway_domain_settings_thresholds_check',
      sql`activate_after_payments BETWEEN 0 AND 100000
          AND deactivate_after_payments BETWEEN 0 AND 100000
          AND activate_after_account_days BETWEEN 0 AND 100000
          AND (activate_after_payments = 0 OR deactivate_after_payments = 0
            OR activate_after_payments < deactivate_after_payments)`,
    ),
    tenantPolicy(),
  ],
).enableRLS();

/**
 * A durable provider execution attempt belonging to a shared refund.
 * Only timing, reconciliation progress and the normalized evidence kind are stored here.
 * The provider request, its credentials, and its raw response belong outside this table.
 */
export const refundProviderAttempts = pgTable(
  'refund_provider_attempts',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    refundId: uuid('refund_id').notNull(),
    n: integer('n').notNull(),
    attemptKey: text('attempt_key').notNull(),
    state: text('state').notNull().default('PLANNED'),
    requestSentAt: timestamptz('request_sent_at'),
    responseReceivedAt: timestamptz('response_received_at'),
    responseHttpStatus: integer('response_http_status'),
    resolvedAt: timestamptz('resolved_at'),
    nextActionAt: timestamptz('next_action_at'),
    inquiryCount: integer('inquiry_count').notNull().default(0),
    escalatedAt: timestamptz('escalated_at'),
    evidenceKind: text('evidence_kind'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      name: 'refund_provider_attempts_pk',
      columns: [table.tenantId, table.refundId, table.n],
    }),
    foreignKey({
      name: 'refund_provider_attempts_refund_fk',
      columns: [table.tenantId, table.refundId],
      foreignColumns: [refunds.tenantId, refunds.id],
    }),
    uniqueIndex('refund_provider_attempts_attempt_key').on(table.attemptKey),
    uniqueIndex('refund_provider_attempts_open_or_succeeded_key')
      .on(table.tenantId, table.refundId)
      .where(sql`state IN ('PLANNED', 'IN_FLIGHT', 'SUCCEEDED', 'UNKNOWN')`),
    index('refund_provider_attempts_due_idx')
      .on(table.tenantId, table.nextActionAt, table.refundId)
      .where(sql`next_action_at IS NOT NULL AND state IN ('PLANNED', 'IN_FLIGHT', 'UNKNOWN')`),
    check('refund_provider_attempts_number_check', sql`n > 0`),
    check('refund_provider_attempts_inquiries_check', sql`inquiry_count >= 0`),
    check(
      'refund_provider_attempts_evidence_check',
      sql`evidence_kind IS NULL OR (state = 'SUCCEEDED' AND evidence_kind IN ('EXACT_TRUE', 'OUTGOING_TRANSACTION'))
          OR (state = 'FAILED' AND evidence_kind = 'PROVEN_NOT_EXECUTED')`,
    ),
    check(
      'refund_provider_attempts_key_check',
      sql`char_length(btrim(attempt_key)) BETWEEN 1 AND 160`,
    ),
    check(
      'refund_provider_attempts_state_check',
      enumCheck('state', DIGITAL_REFUND_ATTEMPT_STATES),
    ),
    check(
      'refund_provider_attempts_response_check',
      sql`(response_received_at IS NULL OR (request_sent_at IS NOT NULL AND response_received_at >= request_sent_at))
          AND (response_http_status IS NULL OR (response_http_status BETWEEN 100 AND 599
            AND response_received_at IS NOT NULL))`,
    ),
    check(
      'refund_provider_attempts_execution_check',
      sql`(state NOT IN ('IN_FLIGHT', 'SUCCEEDED', 'UNKNOWN') OR request_sent_at IS NOT NULL
            OR (state = 'SUCCEEDED' AND evidence_kind IS NOT DISTINCT FROM 'OUTGOING_TRANSACTION'))
          AND (state <> 'PLANNED' OR request_sent_at IS NULL)
          AND ((state IN ('SUCCEEDED', 'FAILED')) = (resolved_at IS NOT NULL))`,
    ),
    tenantPolicy(),
  ],
).enableRLS();

/** The authenticated customer accepted wallet credit for this immutable provider refund. */
export const digitalStarsWalletConsents = pgTable(
  'digital_stars_wallet_consents',
  {
    tenantId: uuid('tenant_id').notNull(),
    providerRefundId: uuid('provider_refund_id').notNull(),
    acceptedAt: timestamptz('accepted_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.providerRefundId] }),
    foreignKey({
      name: 'digital_stars_wallet_consents_refund_fk',
      columns: [table.tenantId, table.providerRefundId],
      foreignColumns: [refunds.tenantId, refunds.id],
    }),
    tenantPolicy(),
  ],
).enableRLS();
