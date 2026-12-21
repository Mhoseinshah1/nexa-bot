import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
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
import {
  TONPAYS_V2_REFUND_PROVIDER_STATES,
  TONPAYS_V2_REFUND_STATES,
  TONPAYS_V2_REFUND_UNCERTAINTY,
  type TonPaysV2RefundProviderStatus,
  type TonPaysV2RefundStatus,
  type TonPaysV2RefundUncertainty,
} from '@nexa/contracts';
import { TENANT_POLICY, TENANT_POLICY_PREDICATE } from '../row-level-security.js';
import { enumCheck, nullableEnumCheck, timestamptz } from './_shared.js';
import { gatewayInvoices } from './gateway-invoices.js';
import { paymentGatewayCredentials } from './gateways.js';
import { payments } from './payments.js';

/** Separate TonPays-managed overpayment payout. No wallet mutation or card details. */
export const tonPaysV2RefundReconciliations = pgTable(
  'tonpays_v2_refund_reconciliations',
  {
    tenantId: uuid('tenant_id').notNull(),
    paymentId: uuid('payment_id').notNull(),
    provider: text('provider').$type<'TONPAYS_V2'>().notNull().default('TONPAYS_V2'),
    providerAccountId: uuid('provider_account_id').notNull(),
    invoiceId: text('invoice_id').notNull(),
    amount: bigint('amount', { mode: 'bigint' }).notNull(),
    currency: text('currency').$type<'IRR'>().notNull(),
    source: text('source').$type<'telegram' | 'web'>(),
    webOrigin: text('web_origin'),
    status: text('status').$type<TonPaysV2RefundStatus>().notNull().default('unknown'),
    providerPublicId: bigint('provider_public_id', { mode: 'bigint' }),
    destinationRegistered: boolean('destination_registered').notNull().default(false),
    providerStatus: text('provider_status').$type<TonPaysV2RefundProviderStatus>(),
    providerUpdatedAt: timestamp('provider_updated_at', { withTimezone: true, mode: 'string' }),
    uncertainty: text('uncertainty').$type<TonPaysV2RefundUncertainty>(),
    lastCheckedAt: timestamptz('last_checked_at'),
    createdAt: timestamptz('created_at').notNull(),
    nextInquiryAt: timestamptz('next_inquiry_at'),
    leaseUntil: timestamptz('lease_until'),
    attempts: integer('attempts').notNull().default(0),
    needsReview: boolean('needs_review').notNull().default(false),
  },
  (table) => [
    pgPolicy(TENANT_POLICY, {
      using: sql.raw(TENANT_POLICY_PREDICATE),
      withCheck: sql.raw(TENANT_POLICY_PREDICATE),
    }),
    primaryKey({ columns: [table.tenantId, table.paymentId] }),
    foreignKey({
      name: 'tonpays_v2_refunds_invoice_fk',
      columns: [table.paymentId],
      foreignColumns: [gatewayInvoices.paymentId],
    }),
    foreignKey({
      name: 'tonpays_v2_refunds_payment_fk',
      columns: [table.tenantId, table.paymentId],
      foreignColumns: [payments.tenantId, payments.id],
    }),
    foreignKey({
      name: 'tonpays_v2_refunds_account_fk',
      columns: [table.tenantId, table.provider, table.providerAccountId],
      foreignColumns: [
        paymentGatewayCredentials.tenantId,
        paymentGatewayCredentials.provider,
        paymentGatewayCredentials.id,
      ],
    }),
    unique('tonpays_v2_refunds_invoice_key').on(
      table.tenantId,
      table.providerAccountId,
      table.invoiceId,
    ),
    unique('tonpays_v2_refunds_public_key').on(
      table.tenantId,
      table.providerAccountId,
      table.providerPublicId,
    ),
    index('tonpays_v2_refunds_due_idx')
      .on(table.tenantId, table.nextInquiryAt, table.paymentId)
      .where(sql`next_inquiry_at IS NOT NULL`),
    check('tonpays_v2_refunds_provider_check', sql`provider = 'TONPAYS_V2'`),
    check(
      'tonpays_v2_refunds_identity_check',
      sql`amount > 0 AND currency = 'IRR' AND length(invoice_id) BETWEEN 1 AND 128
        AND (provider_public_id IS NULL OR provider_public_id > 0)`,
    ),
    check(
      'tonpays_v2_refunds_source_check',
      sql`(source IS NULL OR source IN ('telegram','web'))
        AND (source IS NOT DISTINCT FROM 'web') = (web_origin IS NOT NULL)`,
    ),
    check('tonpays_v2_refunds_status_check', enumCheck('status', TONPAYS_V2_REFUND_STATES)),
    check(
      'tonpays_v2_refunds_provider_status_check',
      nullableEnumCheck('provider_status', TONPAYS_V2_REFUND_PROVIDER_STATES),
    ),
    check(
      'tonpays_v2_refunds_uncertainty_check',
      nullableEnumCheck('uncertainty', TONPAYS_V2_REFUND_UNCERTAINTY),
    ),
    check(
      'tonpays_v2_refunds_worker_check',
      sql`attempts >= 0
        AND (provider_status IS NULL) = (provider_updated_at IS NULL)
        AND (provider_status IS NULL OR provider_public_id IS NOT NULL)
        AND (NOT destination_registered OR provider_public_id IS NOT NULL)
        AND (status = 'unknown' OR status IS NOT DISTINCT FROM provider_status)
        AND (lease_until IS NULL OR next_inquiry_at IS NOT NULL)
        AND (status NOT IN ('paid','rejected','cancelled') OR next_inquiry_at IS NULL)
        AND (NOT needs_review OR next_inquiry_at IS NULL)`,
    ),
  ],
).enableRLS();
