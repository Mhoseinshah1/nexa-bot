import {
  CURRENCY_CODES,
  SUPPLIER_REHEARSAL_STATES,
  SUPPLIER_SIMULATION_SCENARIOS,
  type SupplierRehearsalPage,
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
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { TENANT_POLICY, TENANT_POLICY_PREDICATE } from '../row-level-security.js';
import { enumCheck, timestamptz } from './_shared.js';
import { dpManualSteps } from './digital-manual-fulfillment.js';
import { admins } from './identity.js';

const tenantPolicy = () =>
  pgPolicy(TENANT_POLICY, {
    using: sql.raw(TENANT_POLICY_PREDICATE),
    withCheck: sql.raw(TENANT_POLICY_PREDICATE),
  });

// Only an explicit, current owner grant can admit new simulations. Editing a
// policy never resets the committed amount derived from its currency's runs.
export const dpRehearsalPolicies = pgTable(
  'dp_rehearsal_policies',
  {
    tenantId: uuid('tenant_id').notNull(),
    currency: text('currency', { enum: CURRENCY_CODES }).notNull(),
    revision: uuid('revision').notNull(),
    adminId: uuid('admin_id').notNull(),
    enabled: boolean('enabled').notNull(),
    budget: bigint('budget_minor', { mode: 'bigint' }).notNull(),
    offers: jsonb('offers').$type<SupplierRehearsalPage['policies'][number]['offers']>().notNull(),
    scenario: text('scenario', { enum: SUPPLIER_SIMULATION_SCENARIOS }).notNull(),
    manualFallback: boolean('manual_fallback').notNull(),
    effectiveAt: timestamptz('effective_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.currency] }),
    foreignKey({
      name: 'dp_rehearsal_policy_owner_fk',
      columns: [t.tenantId, t.adminId],
      foreignColumns: [admins.tenantId, admins.id],
    }),
    check('dp_rehearsal_policy_currency_check', enumCheck('currency', CURRENCY_CODES)),
    check(
      'dp_rehearsal_policy_scenario_check',
      enumCheck('scenario', SUPPLIER_SIMULATION_SCENARIOS),
    ),
    check(
      'dp_rehearsal_policy_shape_check',
      sql`budget_minor > 0 AND jsonb_array_length(offers) BETWEEN 1 AND 100`,
    ),
    tenantPolicy(),
  ],
).enableRLS();

// One isolated simulation per step, including after a claim or a policy change.
// No reference from a real purchase, financial observation or inventory entry.
export const dpRehearsals = pgTable(
  'dp_rehearsals',
  {
    tenantId: uuid('tenant_id').notNull(),
    intentId: uuid('intent_id').notNull(),
    stepId: uuid('step_id').notNull(),
    revision: uuid('revision').notNull(),
    mappingId: uuid('mapping_id').notNull(),
    supplierName: text('supplier_name').notNull(),
    sku: text('sku').notNull(),
    hybrid: boolean('hybrid').notNull(),
    quantity: integer('quantity').notNull(),
    currency: text('currency', { enum: CURRENCY_CODES }).notNull(),
    total: bigint('total_minor', { mode: 'bigint' }).notNull(),
    state: text('state', { enum: SUPPLIER_REHEARSAL_STATES }).notNull(),
    createdAt: timestamptz('created_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.intentId] }),
    unique('dp_rehearsal_step_key').on(t.tenantId, t.stepId),
    index('dp_rehearsal_due_idx').on(t.tenantId, t.state, t.intentId),
    index('dp_rehearsal_budget_idx').on(t.tenantId, t.currency, t.state),
    foreignKey({
      name: 'dp_rehearsal_step_fk',
      columns: [t.tenantId, t.stepId],
      foreignColumns: [dpManualSteps.tenantId, dpManualSteps.id],
    }),
    foreignKey({
      name: 'dp_rehearsal_policy_fk',
      columns: [t.tenantId, t.currency],
      foreignColumns: [dpRehearsalPolicies.tenantId, dpRehearsalPolicies.currency],
    }),
    check('dp_rehearsal_state_check', enumCheck('state', SUPPLIER_REHEARSAL_STATES)),
    check('dp_rehearsal_currency_check', enumCheck('currency', CURRENCY_CODES)),
    check('dp_rehearsal_terms_check', sql`total_minor > 0 AND quantity BETWEEN 1 AND 100000`),
    tenantPolicy(),
  ],
).enableRLS();
