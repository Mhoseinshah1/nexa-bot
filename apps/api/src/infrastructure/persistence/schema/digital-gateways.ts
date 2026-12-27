/**
 * Database schema — the digital shop's own gateway accounts, and where its card transfers go.
 *
 * One part of `../schema.ts`, which re-exports every part; import from there.
 */
import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  pgPolicy,
  pgTable,
  primaryKey,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { PAYMENT_GATEWAY_PROVIDERS } from '@nexa/contracts';
import { TENANT_POLICY, TENANT_POLICY_PREDICATE } from '../row-level-security.js';
import { enumCheck, timestamptz } from './_shared.js';
import { payments } from './payments.js';
import { tenants } from './tenancy.js';

const tenantPolicy = () =>
  pgPolicy(TENANT_POLICY, {
    using: sql.raw(TENANT_POLICY_PREDICATE),
    withCheck: sql.raw(TENANT_POLICY_PREDICATE),
  });

/**
 * One digital-shop account per provider, encrypted at rest exactly as `payment_gateway_credentials`
 * is and with the same columns, so one store class reads either. A separate table and not a column
 * on that one: an older release, which knows no such column, must never pick up a digital key for
 * an ordinary payment.
 */
export const digitalGatewayCredentials = pgTable(
  'digital_gateway_credentials',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    provider: text('provider').notNull(),
    apiKeyCiphertext: text('api_key_ciphertext').notNull(),
    apiKeyKeyId: text('api_key_key_id').notNull(),
    apiKeySetAt: timestamptz('api_key_set_at').notNull(),
    webhookSecretCiphertext: text('webhook_secret_ciphertext'),
    webhookSecretKeyId: text('webhook_secret_key_id'),
    webhookSecretSetAt: timestamptz('webhook_secret_set_at'),
    tonPaysV2PreviousWebhookSecretCiphertext: text('tonpays_v2_previous_webhook_secret_ciphertext'),
    tonPaysV2PreviousWebhookSecretKeyId: text('tonpays_v2_previous_webhook_secret_key_id'),
    tonPaysV2PreviousWebhookSecretUntil: timestamptz('tonpays_v2_previous_webhook_secret_until'),
    lastCheckAt: timestamptz('last_check_at'),
    lastCheckResult: text('last_check_result'),
    verifyKeyCiphertext: text('verify_key_ciphertext'),
    verifyKeyKeyId: text('verify_key_key_id'),
    verifyKeySetAt: timestamptz('verify_key_set_at'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (table) => [
    check(
      'digital_gateway_credentials_provider_check',
      enumCheck('provider', PAYMENT_GATEWAY_PROVIDERS),
    ),
    check(
      'digital_gateway_credentials_shape_check',
      sql`num_nonnulls(webhook_secret_ciphertext, webhook_secret_key_id, webhook_secret_set_at) IN (0, 3)
          AND num_nonnulls(tonpays_v2_previous_webhook_secret_ciphertext,
            tonpays_v2_previous_webhook_secret_key_id, tonpays_v2_previous_webhook_secret_until) IN (0, 3)
          AND num_nonnulls(verify_key_ciphertext, verify_key_key_id, verify_key_set_at) IN (0, 3)
          AND (last_check_at IS NULL) = (last_check_result IS NULL)
          AND (last_check_result IS NULL OR length(last_check_result) BETWEEN 1 AND 64)`,
    ),
    uniqueIndex('digital_gateway_credentials_tenant_provider_key').on(
      table.tenantId,
      table.provider,
    ),
    unique('digital_gateway_credentials_account_key').on(table.tenantId, table.provider, table.id),
    tenantPolicy(),
  ],
).enableRLS();

/** The card a digital order's transfer was sent to, copied when it was shown and never changed. */
export const dpPaymentDestinations = pgTable(
  'dp_payment_destinations',
  {
    tenantId: uuid('tenant_id').notNull(),
    paymentId: uuid('payment_id').notNull(),
    bankName: text('bank_name').notNull(),
    holderName: text('holder_name').notNull(),
    cardNumber: text('card_number').notNull(),
    iban: text('iban'),
    createdAt: timestamptz('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.paymentId] }),
    foreignKey({
      name: 'dp_payment_destinations_payment_fk',
      columns: [table.tenantId, table.paymentId],
      foreignColumns: [payments.tenantId, payments.id],
    }),
    check(
      'dp_payment_destinations_shape_check',
      sql`card_number ~ '^[0-9]{16}$' AND (iban IS NULL OR iban ~ '^IR[0-9]{24}$')`,
    ),
    tenantPolicy(),
  ],
).enableRLS();
