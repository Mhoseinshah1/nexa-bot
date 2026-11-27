import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import {
  TETRAPAY_ENVIRONMENTS,
  TETRAPAY_SANDBOX_PURPOSES,
  TETRAPAY_SANDBOX_STATES,
  type TetraPayEvidence,
  type TetraPayPartialDecision,
} from '@nexa/contracts';
import { enumCheck, timestamptz } from './_shared.js';
import { tenants } from './tenancy.js';

/** Test attempts have no customer, wallet, production payment, order or service foreign key. */
export const tetraPaySandboxAttempts = pgTable(
  'tetrapay_sandbox_attempts',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    id: uuid('id').notNull(),
    environment: text('environment').notNull().default('SANDBOX'),
    purpose: text('purpose').notNull(),
    state: text('state').notNull(),
    amountRial: bigint('amount_rial', { mode: 'bigint' }).notNull(),
    currency: text('currency').notNull().default('IRR'),
    botInstanceId: uuid('bot_instance_id').notNull(),
    orderId: text('order_id').notNull(),
    providerToken: text('provider_token'),
    paymentUrl: text('payment_url'),
    botPaymentUrl: text('bot_payment_url'),
    allowPartial: boolean('allow_partial').notNull(),
    evidence: jsonb('evidence').$type<TetraPayEvidence>(),
    errorCode: text('error_code'),
    createdAt: timestamptz('created_at').notNull(),
    retainedUntil: timestamptz('retained_until').notNull(),
    nextCheckAt: timestamptz('next_check_at'),
    claimedUntil: timestamptz('claimed_until'),
    decisionId: uuid('decision_id'),
    decision: text('decision').$type<TetraPayPartialDecision>(),
  },
  (table) => [
    primaryKey({ name: 'tetrapay_sandbox_attempts_pk', columns: [table.tenantId, table.id] }),
    unique('tetrapay_sandbox_attempts_order_key').on(table.tenantId, table.orderId),
    unique('tetrapay_sandbox_attempts_token_key').on(table.tenantId, table.providerToken),
    index('tetrapay_sandbox_attempts_due_idx').on(table.tenantId, table.nextCheckAt),
    index('tetrapay_sandbox_attempts_created_idx').on(table.tenantId, table.createdAt, table.id),
    check('tetrapay_sandbox_attempts_environment_check', sql`environment = 'SANDBOX'`),
    check('tetrapay_sandbox_attempts_amount_check', sql`currency = 'IRR' AND amount_rial > 0`),
    check(
      'tetrapay_sandbox_attempts_purpose_check',
      enumCheck('purpose', TETRAPAY_SANDBOX_PURPOSES),
    ),
    check('tetrapay_sandbox_attempts_state_check', enumCheck('state', TETRAPAY_SANDBOX_STATES)),
    check(
      'tetrapay_sandbox_attempts_decision_check',
      sql`(decision IS NOT NULL AND decision_id IS NOT NULL AND decision IN ('accept', 'reject')) OR (decision_id IS NULL AND decision IS NULL)`,
    ),
  ],
);

export const tetraPayWebhookDeliveries = pgTable(
  'tetrapay_webhook_deliveries',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    environment: text('environment').notNull(),
    eventId: text('event_id').notNull(),
    receivedAt: timestamptz('received_at').notNull(),
  },
  (table) => [
    primaryKey({
      name: 'tetrapay_webhook_deliveries_pk',
      columns: [table.tenantId, table.environment, table.eventId],
    }),
    check(
      'tetrapay_webhook_deliveries_environment_check',
      enumCheck('environment', TETRAPAY_ENVIRONMENTS),
    ),
  ],
);

/** Official Sandbox and Production each have their own request quota. */
export const tetraPaySandboxCallBudgets = pgTable(
  'tetrapay_sandbox_call_budgets',
  {
    tenantId: uuid('tenant_id')
      .primaryKey()
      .references(() => tenants.id),
    windowStartedAt: timestamptz('window_started_at').notNull(),
    used: integer('used').notNull(),
    retryAt: timestamptz('retry_at'),
  },
  () => [check('tetrapay_sandbox_call_budgets_used_check', sql`used >= 0`)],
);
