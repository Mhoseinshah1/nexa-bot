import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  pgPolicy,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { TONPAYS_V2_CALLBACK_EVENTS, type TonPaysV2CallbackEvent } from '@nexa/contracts';
import { TENANT_POLICY, TENANT_POLICY_PREDICATE } from '../row-level-security.js';
import { enumCheck, timestamptz } from './_shared.js';
import { digitalGatewayCredentials } from './digital-gateways.js';
import { paymentGatewayCredentials } from './gateways.js';

/**
 * Signed TonPays V2 evidence and its bounded inquiry-scheduling queue. The provider's
 * ISO timestamps retain PostgreSQL microsecond precision independently of worker clocks.
 */
const callbackInbox = (
  name: string,
  prefix: string,
  accounts: typeof paymentGatewayCredentials | typeof digitalGatewayCredentials,
) =>
  pgTable(
    name,
    {
      tenantId: uuid('tenant_id').notNull(),
      id: uuid('id').defaultRandom().notNull(),
      provider: text('provider').$type<'TONPAYS_V2'>().notNull().default('TONPAYS_V2'),
      providerAccountId: uuid('provider_account_id').notNull(),
      deliveryId: text('delivery_id').notNull(),
      event: text('event').$type<TonPaysV2CallbackEvent>().notNull(),
      invoiceId: text('invoice_id').notNull(),
      orderId: text('order_id').notNull(),
      payer: text('payer').notNull(),
      currency: text('currency').$type<'IRR'>().notNull(),
      requestAmount: bigint('request_amount', { mode: 'bigint' }).notNull(),
      finalAmount: bigint('final_amount', { mode: 'bigint' }).notNull(),
      paidAmount: bigint('paid_amount', { mode: 'bigint' }).notNull(),
      payerFeeAmount: bigint('payer_fee_amount', { mode: 'bigint' }).notNull(),
      merchantFeeAmount: bigint('merchant_fee_amount', { mode: 'bigint' }).notNull(),
      providerCreatedAt: timestamp('provider_created_at', {
        withTimezone: true,
        mode: 'string',
      }).notNull(),
      providerUpdatedAt: timestamp('provider_updated_at', {
        withTimezone: true,
        mode: 'string',
      }).notNull(),
      evidenceDigest: text('evidence_digest').notNull(),
      receivedAt: timestamptz('received_at').notNull(),
      nextAttemptAt: timestamptz('next_attempt_at').notNull(),
      leaseUntil: timestamptz('lease_until'),
      attempts: integer('attempts').notNull().default(0),
      scheduledAt: timestamptz('scheduled_at'),
      reviewAt: timestamptz('review_at'),
      reviewReason: text('review_reason').$type<
        'ATTEMPT_NOT_FOUND' | 'IDENTITY_MISMATCH' | 'RETRY_EXHAUSTED'
      >(),
    },
    (table) => [
      pgPolicy(TENANT_POLICY, {
        using: sql.raw(TENANT_POLICY_PREDICATE),
        withCheck: sql.raw(TENANT_POLICY_PREDICATE),
      }),
      primaryKey({ columns: [table.tenantId, table.id] }),
      foreignKey({
        name: `${prefix}_account_fk`,
        columns: [table.tenantId, table.provider, table.providerAccountId],
        foreignColumns: [accounts.tenantId, accounts.provider, accounts.id],
      }),
      unique(`${prefix}_delivery_key`).on(
        table.tenantId,
        table.providerAccountId,
        table.deliveryId,
      ),
      unique(`${prefix}_event_key`).on(
        table.tenantId,
        table.providerAccountId,
        table.invoiceId,
        table.event,
      ),
      index(`${prefix}_received_idx`).on(table.tenantId, table.receivedAt),
      index(`${prefix}_due_idx`)
        .on(table.tenantId, table.nextAttemptAt, table.id)
        .where(sql`scheduled_at IS NULL AND review_at IS NULL`),
      check(`${prefix}_provider_check`, sql`provider = 'TONPAYS_V2'`),
      check(`${prefix}_event_check`, enumCheck('event', TONPAYS_V2_CALLBACK_EVENTS)),
      check(`${prefix}_currency_check`, sql`currency = 'IRR'`),
      check(
        `${prefix}_figures_check`,
        sql`request_amount > 0 AND final_amount > 0 AND paid_amount >= 0
        AND payer_fee_amount >= 0 AND merchant_fee_amount >= 0`,
      ),
      check(
        `${prefix}_fields_check`,
        sql`length(delivery_id) BETWEEN 1 AND 128
        AND length(invoice_id) BETWEEN 1 AND 128
        AND length(order_id) BETWEEN 1 AND 20
        AND length(payer) BETWEEN 3 AND 64
        AND evidence_digest ~ '^[0-9a-f]{64}$'
        AND provider_updated_at >= provider_created_at`,
      ),
      check(
        `${prefix}_lease_check`,
        sql`attempts >= 0 AND (lease_until IS NULL OR (attempts > 0 AND scheduled_at IS NULL AND review_at IS NULL))
        AND (scheduled_at IS NULL OR review_at IS NULL)`,
      ),
      check(
        `${prefix}_review_check`,
        sql`(review_at IS NULL) = (review_reason IS NULL)
        AND (review_reason IS NULL OR review_reason IN ('ATTEMPT_NOT_FOUND','IDENTITY_MISMATCH','RETRY_EXHAUSTED'))`,
      ),
    ],
  ).enableRLS();

export const tonPaysV2CallbackInbox = callbackInbox(
  'tonpays_v2_callback_inbox',
  'tonpays_v2_callback',
  paymentGatewayCredentials,
);
/** The same evidence for the digital shop's own account. */
export const digitalTonPaysV2CallbackInbox = callbackInbox(
  'digital_tonpays_v2_callback_inbox',
  'digital_tonpays_v2_callback',
  digitalGatewayCredentials,
);
