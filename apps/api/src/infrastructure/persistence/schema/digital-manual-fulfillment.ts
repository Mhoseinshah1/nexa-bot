import { sql } from 'drizzle-orm';
import {
  DIGITAL_MANUAL_CLAIM_STATES,
  DIGITAL_MANUAL_FULFILLMENT_STATES,
  DIGITAL_MANUAL_INTENT_STATES,
} from '@nexa/contracts';
import {
  check,
  foreignKey,
  index,
  integer,
  pgPolicy,
  pgTable,
  primaryKey,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { TENANT_POLICY, TENANT_POLICY_PREDICATE } from '../row-level-security.js';
import { enumCheck, timestamptz } from './_shared.js';
import { dpOrderLines } from './digital-products.js';
import { orders } from './orders.js';
import { payments } from './payments.js';
import { admins } from './identity.js';

const tenantPredicate = sql.raw(TENANT_POLICY_PREDICATE);
const system = sql`(SELECT nexa_rls_system_path())`;

const tenantPolicy = () =>
  pgPolicy(TENANT_POLICY, { using: tenantPredicate, withCheck: tenantPredicate });

/** The hand-made part of one paid order line. Settlement creates it; an operator delivers it. */
export const dpManualSteps = pgTable(
  'dp_manual_steps',
  {
    tenantId: uuid('tenant_id').notNull(),
    id: uuid('id').notNull(),
    orderId: uuid('order_id').notNull(),
    lineId: uuid('line_id').notNull(),
    paymentId: uuid('payment_id').notNull(),
    businessDomain: text('business_domain', { enum: ['DIGITAL'] })
      .notNull()
      .default('DIGITAL'),
    state: text('state', { enum: DIGITAL_MANUAL_FULFILLMENT_STATES }).notNull().default('QUEUED'),
    // `dp_manual_delivery_hours` after payment. An operator may move it later, never earlier.
    deadline: timestamptz('deadline').notNull(),
    leaseVersion: integer('lease_version').notNull().default(0),
    createdAt: timestamptz('created_at').notNull(),
    updatedAt: timestamptz('updated_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.id] }),
    unique('dp_manual_steps_line_key').on(table.tenantId, table.lineId),
    foreignKey({
      name: 'dp_manual_steps_order_fk',
      columns: [table.tenantId, table.orderId, table.businessDomain],
      foreignColumns: [orders.tenantId, orders.id, orders.businessDomain],
    }),
    foreignKey({
      name: 'dp_manual_steps_line_fk',
      columns: [table.tenantId, table.lineId],
      foreignColumns: [dpOrderLines.tenantId, dpOrderLines.id],
    }),
    foreignKey({
      name: 'dp_manual_steps_payment_fk',
      columns: [table.tenantId, table.paymentId],
      foreignColumns: [payments.tenantId, payments.id],
    }),
    index('dp_manual_steps_order_idx').on(table.tenantId, table.orderId),
    index('dp_manual_steps_window_idx').on(table.tenantId, table.state, table.deadline),
    check('dp_manual_steps_domain_check', sql`business_domain = 'DIGITAL'`),
    check('dp_manual_steps_state_check', enumCheck('state', DIGITAL_MANUAL_FULFILLMENT_STATES)),
    check(
      'dp_manual_steps_window_check',
      sql`lease_version >= 0 AND deadline > created_at AND updated_at >= created_at`,
    ),
    tenantPolicy(),
    pgPolicy('nexa_dp_manual_step_insert', { as: 'restrictive', for: 'insert', withCheck: system }),
    pgPolicy('nexa_dp_manual_step_update', {
      as: 'restrictive',
      for: 'update',
      using: system,
      withCheck: system,
    }),
    pgPolicy('nexa_dp_manual_step_delete', { as: 'restrictive', for: 'delete', using: system }),
  ],
).enableRLS();

export const dpManualClaims = pgTable(
  'dp_manual_claims',
  {
    tenantId: uuid('tenant_id').notNull(),
    stepId: uuid('step_id').notNull(),
    version: integer('version').notNull(),
    operatorId: uuid('operator_id').notNull(),
    state: text('state', { enum: DIGITAL_MANUAL_CLAIM_STATES }).notNull().default('ACTIVE'),
    createdAt: timestamptz('created_at').notNull(),
    expiresAt: timestamptz('expires_at').notNull(),
    closedAt: timestamptz('closed_at'),
    releaseReason: text('release_reason'),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.stepId, table.version] }),
    foreignKey({
      name: 'dp_manual_claims_step_fk',
      columns: [table.tenantId, table.stepId],
      foreignColumns: [dpManualSteps.tenantId, dpManualSteps.id],
    }),
    foreignKey({
      name: 'dp_manual_claims_operator_fk',
      columns: [table.tenantId, table.operatorId],
      foreignColumns: [admins.tenantId, admins.id],
    }),
    uniqueIndex('dp_manual_claims_one_active')
      .on(table.tenantId, table.stepId)
      .where(sql`state = 'ACTIVE'`),
    check('dp_manual_claims_state_check', enumCheck('state', DIGITAL_MANUAL_CLAIM_STATES)),
    check(
      'dp_manual_claims_shape_check',
      sql`version > 0 AND expires_at > created_at
    AND ((state = 'ACTIVE' AND closed_at IS NULL AND release_reason IS NULL)
      OR (state = 'RELEASED_SAFE' AND closed_at IS NOT NULL AND closed_at >= created_at AND release_reason IS NOT NULL AND char_length(btrim(release_reason)) BETWEEN 1 AND 300)
      OR (state = 'LAPSED' AND closed_at IS NOT NULL AND closed_at >= expires_at AND release_reason IS NULL)
      OR (state = 'CONCLUDED' AND closed_at IS NOT NULL AND closed_at >= created_at AND release_reason IS NULL))`,
    ),
    tenantPolicy(),
    pgPolicy('nexa_dp_manual_claim_insert', {
      as: 'restrictive',
      for: 'insert',
      withCheck: system,
    }),
    pgPolicy('nexa_dp_manual_claim_update', {
      as: 'restrictive',
      for: 'update',
      using: system,
      withCheck: system,
    }),
    pgPolicy('nexa_dp_manual_claim_delete', { as: 'restrictive', for: 'delete', using: system }),
  ],
).enableRLS();

export const dpExecutionIntents = pgTable(
  'dp_execution_intents',
  {
    tenantId: uuid('tenant_id').notNull(),
    id: uuid('id').notNull(),
    stepId: uuid('step_id').notNull(),
    claimVersion: integer('claim_version').notNull(),
    state: text('state', { enum: DIGITAL_MANUAL_INTENT_STATES }).notNull().default('COMMITTED'),
    createdAt: timestamptz('created_at').notNull(),
    resolvedAt: timestamptz('resolved_at'),
    reviewerId: uuid('reviewer_id'),
    decisionReason: text('decision_reason'),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.id] }),
    unique('dp_execution_intents_claim_key').on(table.tenantId, table.stepId, table.claimVersion),
    foreignKey({
      name: 'dp_execution_intents_claim_fk',
      columns: [table.tenantId, table.stepId, table.claimVersion],
      foreignColumns: [dpManualClaims.tenantId, dpManualClaims.stepId, dpManualClaims.version],
    }),
    foreignKey({
      name: 'dp_execution_intents_reviewer_fk',
      columns: [table.tenantId, table.reviewerId],
      foreignColumns: [admins.tenantId, admins.id],
    }),
    check('dp_execution_intents_state_check', enumCheck('state', DIGITAL_MANUAL_INTENT_STATES)),
    check(
      'dp_execution_intents_shape_check',
      sql`(state IN ('COMMITTED', 'UNCERTAIN') AND resolved_at IS NULL AND reviewer_id IS NULL AND decision_reason IS NULL)
    OR (state IN ('EXECUTED', 'NOT_EXECUTED') AND resolved_at IS NOT NULL AND resolved_at >= created_at AND reviewer_id IS NOT NULL AND decision_reason IS NOT NULL AND char_length(btrim(decision_reason)) BETWEEN 1 AND 300)`,
    ),
    tenantPolicy(),
    pgPolicy('nexa_dp_execution_intent_insert', {
      as: 'restrictive',
      for: 'insert',
      withCheck: system,
    }),
    pgPolicy('nexa_dp_execution_intent_update', {
      as: 'restrictive',
      for: 'update',
      using: system,
      withCheck: system,
    }),
    pgPolicy('nexa_dp_execution_intent_delete', {
      as: 'restrictive',
      for: 'delete',
      using: system,
    }),
  ],
).enableRLS();

/** What the customer received by hand. The text is encrypted; the note is for operators only. */
export const dpManualDeliveries = pgTable(
  'dp_manual_deliveries',
  {
    tenantId: uuid('tenant_id').notNull(),
    stepId: uuid('step_id').notNull(),
    bodyCiphertext: text('body_ciphertext').notNull(),
    bodyKeyId: text('body_key_id').notNull(),
    note: text('note'),
    deliveredByAdminId: uuid('delivered_by_admin_id').notNull(),
    deliveredAt: timestamptz('delivered_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.stepId] }),
    foreignKey({
      name: 'dp_manual_deliveries_step_fk',
      columns: [table.tenantId, table.stepId],
      foreignColumns: [dpManualSteps.tenantId, dpManualSteps.id],
    }),
    foreignKey({
      name: 'dp_manual_deliveries_admin_fk',
      columns: [table.tenantId, table.deliveredByAdminId],
      foreignColumns: [admins.tenantId, admins.id],
    }),
    check(
      'dp_manual_deliveries_note_check',
      sql`note IS NULL OR char_length(btrim(note)) BETWEEN 1 AND 500`,
    ),
    tenantPolicy(),
    pgPolicy('nexa_dp_manual_delivery_insert', {
      as: 'restrictive',
      for: 'insert',
      withCheck: system,
    }),
    pgPolicy('nexa_dp_manual_delivery_update', {
      as: 'restrictive',
      for: 'update',
      using: system,
      withCheck: system,
    }),
    pgPolicy('nexa_dp_manual_delivery_delete', { as: 'restrictive', for: 'delete', using: system }),
  ],
).enableRLS();
