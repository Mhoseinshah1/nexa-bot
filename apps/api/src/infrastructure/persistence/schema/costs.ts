import {
  COST_BASES,
  COST_COMPONENTS,
  COST_EVIDENCE_KINDS,
  COST_LINE_BASES,
  COST_LINE_COMPONENTS,
  COST_LINE_SOURCES,
  COST_SUBJECTS,
  CURRENCY_CODES,
  RULE_COST_COMPONENTS,
  type CostBasis,
  type CostComponent,
  type CostEvidenceKind,
  type CostFx,
  type CostLineBasis,
  type CostLineComponent,
  type CostLineSource,
  type CostSubject,
  type CurrencyCode,
  type RuleCostComponent,
} from '@nexa/contracts';
import { sql } from 'drizzle-orm';
import {
  bigint,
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
import { admins } from './identity.js';
import { orders } from './orders.js';
import { provisioningOperations } from './provisioning.js';
import { tenants } from './tenancy.js';

function tenantPolicy() {
  return pgPolicy(TENANT_POLICY, {
    using: sql.raw(TENANT_POLICY_PREDICATE),
    withCheck: sql.raw(TENANT_POLICY_PREDICATE),
  });
}

function tenantId() {
  return uuid('tenant_id')
    .notNull()
    .references(() => tenants.id);
}

/*
 * W12, first part. All four are append-only in the database (`nexa_reject_mutation`): a changed
 * cost is a new rule, a wrong charge is a later observation that names it.
 */

/** What the owner says something costs, from a moment on. No row is a default: absent is unknown. */
export const costRules = pgTable(
  'cost_rules',
  {
    tenantId: tenantId(),
    id: uuid('id').notNull(),
    subject: text('subject').$type<CostSubject>().notNull(),
    /** A product or a panel. No foreign key: the statement outlives what it was about. */
    subjectId: uuid('subject_id').notNull(),
    component: text('component').$type<RuleCostComponent>().notNull(),
    basis: text('basis').$type<CostBasis>().notNull(),
    /** Null withdraws the statement from `effective_from` on. */
    amount: bigint('amount', { mode: 'bigint' }),
    currency: text('currency').$type<CurrencyCode>().notNull(),
    effectiveFrom: timestamptz('effective_from').notNull(),
    note: text('note'),
    recordedAt: timestamptz('recorded_at').notNull(),
    recordedByAdminId: uuid('recorded_by_admin_id').notNull(),
  },
  (table) => [
    tenantPolicy(),
    primaryKey({ columns: [table.tenantId, table.id] }),
    index('cost_rules_subject_idx').on(
      table.tenantId,
      table.subject,
      table.subjectId,
      table.component,
      table.effectiveFrom,
    ),
    check('cost_rules_subject_check', enumCheck('subject', COST_SUBJECTS)),
    check('cost_rules_component_check', enumCheck('component', RULE_COST_COMPONENTS)),
    check('cost_rules_basis_check', enumCheck('basis', COST_BASES)),
    check('cost_rules_currency_check', enumCheck('currency', CURRENCY_CODES)),
    check('cost_rules_amount_check', sql`amount IS NULL OR amount >= 0`),
    check('cost_rules_effective_check', sql`effective_from >= recorded_at`),
    foreignKey({
      name: 'cost_rules_admin_fk',
      columns: [table.tenantId, table.recordedByAdminId],
      foreignColumns: [admins.tenantId, admins.id],
    }),
  ],
).enableRLS();

/** That one settled sale was looked at, and what was known then. */
export const orderCostSnapshots = pgTable(
  'order_cost_snapshots',
  {
    tenantId: tenantId(),
    orderId: uuid('order_id').notNull(),
    status: text('status').$type<'UNKNOWN' | 'PARTIAL' | 'RECORDED'>().notNull(),
    capturedAt: timestamptz('captured_at').notNull(),
  },
  (table) => [
    tenantPolicy(),
    primaryKey({ columns: [table.tenantId, table.orderId] }),
    index('order_cost_snapshots_captured_idx').on(table.tenantId, table.capturedAt),
    check(
      'order_cost_snapshots_status_check',
      enumCheck('status', ['UNKNOWN', 'PARTIAL', 'RECORDED']),
    ),
    foreignKey({
      name: 'order_cost_snapshots_order_fk',
      columns: [table.tenantId, table.orderId],
      foreignColumns: [orders.tenantId, orders.id],
    }),
  ],
).enableRLS();

export const orderCostLines = pgTable(
  'order_cost_lines',
  {
    tenantId: tenantId(),
    orderId: uuid('order_id').notNull(),
    lineNo: integer('line_no').notNull(),
    component: text('component').$type<CostLineComponent>().notNull(),
    source: text('source').$type<CostLineSource>().notNull(),
    ruleId: uuid('rule_id'),
    basis: text('basis').$type<CostLineBasis>().notNull(),
    unitAmount: bigint('unit_amount', { mode: 'bigint' }).notNull(),
    currency: text('currency').$type<CurrencyCode>().notNull(),
    /** Null: what was sold has no such quantity. */
    amount: bigint('amount', { mode: 'bigint' }),
    /** In the order's currency. Null: no rate was known. */
    convertedAmount: bigint('converted_amount', { mode: 'bigint' }),
    fx: jsonb('fx').$type<CostFx>(),
  },
  (table) => [
    tenantPolicy(),
    primaryKey({ columns: [table.tenantId, table.orderId, table.lineNo] }),
    check('order_cost_lines_component_check', enumCheck('component', COST_LINE_COMPONENTS)),
    check('order_cost_lines_source_check', enumCheck('source', COST_LINE_SOURCES)),
    check('order_cost_lines_basis_check', enumCheck('basis', COST_LINE_BASES)),
    check('order_cost_lines_currency_check', enumCheck('currency', CURRENCY_CODES)),
    check(
      'order_cost_lines_shape_check',
      sql`(source = 'RULE') = (rule_id IS NOT NULL) AND unit_amount >= 0
        AND coalesce(amount, 0) >= 0 AND coalesce(converted_amount, 0) >= 0
        AND (converted_amount IS NULL OR amount IS NOT NULL)`,
    ),
    foreignKey({
      name: 'order_cost_lines_snapshot_fk',
      columns: [table.tenantId, table.orderId],
      foreignColumns: [orderCostSnapshots.tenantId, orderCostSnapshots.orderId],
    }),
    foreignKey({
      name: 'order_cost_lines_rule_fk',
      columns: [table.tenantId, table.ruleId],
      foreignColumns: [costRules.tenantId, costRules.id],
    }),
  ],
).enableRLS();

/** A completed traffic grant without an order, independently of sales and refunds. */
export const trafficGiftCosts = pgTable(
  'traffic_gift_costs',
  {
    tenantId: tenantId(),
    operationId: uuid('operation_id').notNull(),
    completedAt: timestamptz('completed_at').notNull(),
    trafficBytes: bigint('traffic_bytes', { mode: 'bigint' }).notNull(),
    currency: text('currency').$type<CurrencyCode>().notNull(),
    amount: bigint('amount', { mode: 'bigint' }),
    ruleIds: jsonb('rule_ids').$type<string[]>().notNull(),
    fxByRule: jsonb('fx_by_rule').$type<Readonly<Record<string, CostFx>>>().default({}).notNull(),
  },
  (table) => [
    tenantPolicy(),
    primaryKey({ columns: [table.tenantId, table.operationId] }),
    foreignKey({
      name: 'traffic_gift_costs_operation_fk',
      columns: [table.tenantId, table.operationId],
      foreignColumns: [provisioningOperations.tenantId, provisioningOperations.id],
    }),
    index('traffic_gift_costs_tenant_completed_idx').on(table.tenantId, table.completedAt),
    check('traffic_gift_costs_currency_check', enumCheck('currency', CURRENCY_CODES)),
    check('traffic_gift_costs_amount_check', sql`traffic_bytes > 0 AND coalesce(amount, 0) >= 0`),
  ],
).enableRLS();

// A missing gift cost may have a frozen, unknown snapshot. Never replace that evidence.
export const trafficGiftEstimates = pgTable(
  'traffic_gift_estimates',
  {
    tenantId: tenantId(),
    operationId: uuid('operation_id').notNull(),
    batchId: uuid('batch_id').notNull(),
    recordedAt: timestamptz('recorded_at').notNull(),
    trafficBytes: bigint('traffic_bytes', { mode: 'bigint' }).notNull(),
    unitAmount: bigint('unit_amount', { mode: 'bigint' }).notNull(),
    currency: text('currency').$type<'IRT' | 'IRR'>().notNull(),
    amount: bigint('amount', { mode: 'bigint' }).notNull(),
  },
  (table) => [
    tenantPolicy(),
    primaryKey({ columns: [table.tenantId, table.operationId] }),
    foreignKey({
      name: 'traffic_gift_estimates_operation_fk',
      columns: [table.tenantId, table.operationId],
      foreignColumns: [provisioningOperations.tenantId, provisioningOperations.id],
    }),
    check('traffic_gift_estimates_currency_check', enumCheck('currency', ['IRT', 'IRR'])),
    check(
      'traffic_gift_estimates_amount_check',
      sql`traffic_bytes > 0 AND unit_amount > 0 AND amount >= 0`,
    ),
  ],
).enableRLS();

/** What was really charged for one sale, read from evidence after it settled. */
export const orderCostObservations = pgTable(
  'order_cost_observations',
  {
    tenantId: tenantId(),
    id: uuid('id').notNull(),
    orderId: uuid('order_id').notNull(),
    component: text('component').$type<CostComponent>().notNull(),
    /** Null: a correction that withdraws what it names. */
    amount: bigint('amount', { mode: 'bigint' }),
    currency: text('currency').$type<CurrencyCode>().notNull(),
    convertedAmount: bigint('converted_amount', { mode: 'bigint' }),
    fx: jsonb('fx').$type<CostFx>(),
    evidence: text('evidence').$type<CostEvidenceKind>().notNull(),
    reference: text('reference').notNull(),
    note: text('note'),
    observedAt: timestamptz('observed_at').notNull(),
    recordedAt: timestamptz('recorded_at').notNull(),
    recordedByAdminId: uuid('recorded_by_admin_id').notNull(),
    supersedesId: uuid('supersedes_id'),
  },
  (table) => [
    tenantPolicy(),
    primaryKey({ columns: [table.tenantId, table.id] }),
    index('order_cost_observations_order_idx').on(table.tenantId, table.orderId, table.recordedAt),
    // One correction per charge, so there is always one latest word.
    uniqueIndex('order_cost_observations_supersedes_key')
      .on(table.tenantId, table.supersedesId)
      .where(sql`supersedes_id IS NOT NULL`),
    // The same invoice line is one charge, however often it is typed in.
    uniqueIndex('order_cost_observations_evidence_key')
      .on(table.tenantId, table.orderId, table.component, table.evidence, table.reference)
      .where(sql`supersedes_id IS NULL`),
    check('order_cost_observations_component_check', enumCheck('component', COST_COMPONENTS)),
    check('order_cost_observations_evidence_check', enumCheck('evidence', COST_EVIDENCE_KINDS)),
    check('order_cost_observations_currency_check', enumCheck('currency', CURRENCY_CODES)),
    check(
      'order_cost_observations_shape_check',
      sql`(amount IS NOT NULL OR supersedes_id IS NOT NULL) AND coalesce(amount, 0) >= 0
        AND coalesce(converted_amount, 0) >= 0
        AND (converted_amount IS NULL OR amount IS NOT NULL)`,
    ),
    foreignKey({
      name: 'order_cost_observations_order_fk',
      columns: [table.tenantId, table.orderId],
      foreignColumns: [orders.tenantId, orders.id],
    }),
    foreignKey({
      name: 'order_cost_observations_supersedes_fk',
      columns: [table.tenantId, table.supersedesId],
      foreignColumns: [table.tenantId, table.id],
    }),
    foreignKey({
      name: 'order_cost_observations_admin_fk',
      columns: [table.tenantId, table.recordedByAdminId],
      foreignColumns: [admins.tenantId, admins.id],
    }),
  ],
).enableRLS();
