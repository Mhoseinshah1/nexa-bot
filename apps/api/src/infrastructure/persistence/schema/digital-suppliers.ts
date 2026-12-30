import { CURRENCY_CODES, SUPPLIER_SIMULATION_STATES } from '@nexa/contracts';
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
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { TENANT_POLICY, TENANT_POLICY_PREDICATE } from '../row-level-security.js';
import { enumCheck, timestamptz } from './_shared.js';
import { dpExecutionIntents } from './digital-manual-fulfillment.js';
import { dpVariants } from './digital-products.js';
import { admins } from './identity.js';
import { tenants } from './tenancy.js';

const tenantPolicy = () =>
  pgPolicy(TENANT_POLICY, {
    using: sql.raw(TENANT_POLICY_PREDICATE),
    withCheck: sql.raw(TENANT_POLICY_PREDICATE),
  });

export const dpSuppliers = pgTable(
  'dp_suppliers',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    id: uuid('id').notNull(),
    name: text('name').notNull(),
    enabled: boolean('enabled').notNull(),
    createdAt: timestamptz('created_at').notNull(),
    updatedAt: timestamptz('updated_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.id] }),
    unique('dp_suppliers_name_key').on(table.tenantId, table.name),
    check('dp_suppliers_name_check', sql`char_length(btrim(${table.name})) BETWEEN 1 AND 120`),
    tenantPolicy(),
  ],
).enableRLS();

export const dpSupplierMappings = pgTable(
  'dp_supplier_mappings',
  {
    tenantId: uuid('tenant_id').notNull(),
    id: uuid('id').notNull(),
    supplierId: uuid('supplier_id').notNull(),
    variantId: uuid('variant_id').notNull(),
    sku: text('sku').notNull(),
    currency: text('currency', { enum: CURRENCY_CODES }).notNull(),
    available: boolean('available').notNull().default(true),
    priority: integer('priority').notNull().default(100),
    maxQuantity: integer('max_quantity').notNull(),
    maxTotal: bigint('max_total_minor', { mode: 'bigint' }),
    enabled: boolean('enabled').notNull(),
    createdAt: timestamptz('created_at').notNull(),
    updatedAt: timestamptz('updated_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.id] }),
    unique('dp_supplier_mappings_sku_key').on(
      table.tenantId,
      table.supplierId,
      table.variantId,
      table.sku,
    ),
    index('dp_supplier_mappings_variant_idx').on(table.tenantId, table.variantId),
    foreignKey({
      name: 'dp_supplier_mappings_supplier_fk',
      columns: [table.tenantId, table.supplierId],
      foreignColumns: [dpSuppliers.tenantId, dpSuppliers.id],
    }),
    foreignKey({
      name: 'dp_supplier_mappings_variant_fk',
      columns: [table.tenantId, table.variantId],
      foreignColumns: [dpVariants.tenantId, dpVariants.id],
    }),
    check('dp_supplier_mappings_priority_check', sql`${table.priority} BETWEEN 1 AND 9999`),
    check('dp_supplier_mappings_currency_check', enumCheck('currency', CURRENCY_CODES)),
    check(
      'dp_supplier_mappings_limits_check',
      sql`${table.maxQuantity} BETWEEN 1 AND 100000
    AND (${table.maxTotal} IS NULL OR ${table.maxTotal} >= 0)`,
    ),
    tenantPolicy(),
  ],
).enableRLS();

/** A committed manual intent is the one authority to buy. The mapping terms are frozen here. */
export const dpSupplierPurchases = pgTable(
  'dp_supplier_purchases',
  {
    tenantId: uuid('tenant_id').notNull(),
    intentId: uuid('intent_id').notNull(),
    mappingId: uuid('mapping_id').notNull(),
    supplierName: text('supplier_name').notNull(),
    sku: text('sku').notNull(),
    quantity: integer('quantity').notNull(),
    currency: text('currency', { enum: CURRENCY_CODES }).notNull(),
    simulation: text('simulation', { enum: SUPPLIER_SIMULATION_STATES }),
    estimatedTotal: bigint('estimated_total_minor', { mode: 'bigint' }).notNull(),
    createdAt: timestamptz('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.intentId] }),
    index('dp_supplier_purchases_mapping_idx').on(table.tenantId, table.mappingId),
    foreignKey({
      name: 'dp_supplier_purchases_intent_fk',
      columns: [table.tenantId, table.intentId],
      foreignColumns: [dpExecutionIntents.tenantId, dpExecutionIntents.id],
    }),
    foreignKey({
      name: 'dp_supplier_purchases_mapping_fk',
      columns: [table.tenantId, table.mappingId],
      foreignColumns: [dpSupplierMappings.tenantId, dpSupplierMappings.id],
    }),
    check(
      'dp_supplier_purchases_simulation_check',
      enumCheck('simulation', SUPPLIER_SIMULATION_STATES),
    ),
    check('dp_supplier_purchases_currency_check', enumCheck('currency', CURRENCY_CODES)),
    check(
      'dp_supplier_purchases_amount_check',
      sql`${table.quantity} BETWEEN 1 AND 100000 AND ${table.estimatedTotal} >= 0`,
    ),
    tenantPolicy(),
  ],
).enableRLS();

export const dpSupplierReconciliations = pgTable(
  'dp_supplier_reconciliations',
  {
    tenantId: uuid('tenant_id').notNull(),
    intentId: uuid('intent_id').notNull(),
    reviewerId: uuid('reviewer_id').notNull(),
    actualTotal: bigint('actual_total_minor', { mode: 'bigint' }).notNull(),
    reference: text('reference').notNull(),
    createdAt: timestamptz('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.intentId] }),
    foreignKey({
      name: 'dp_supplier_reconciliations_purchase_fk',
      columns: [table.tenantId, table.intentId],
      foreignColumns: [dpSupplierPurchases.tenantId, dpSupplierPurchases.intentId],
    }),
    foreignKey({
      name: 'dp_supplier_reconciliations_reviewer_fk',
      columns: [table.tenantId, table.reviewerId],
      foreignColumns: [admins.tenantId, admins.id],
    }),
    check('dp_supplier_reconciliations_amount_check', sql`${table.actualTotal} >= 0`),
    tenantPolicy(),
  ],
).enableRLS();
