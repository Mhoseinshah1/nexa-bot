import {
  CURRENCY_CODES,
  DIGITAL_INVENTORY_STATES,
  DIGITAL_PERIOD_STARTS,
  DIGITAL_VARIANT_STATES,
  SALES_CHANNELS,
} from '@nexa/contracts';
import { sql, type SQL } from 'drizzle-orm';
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
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { TENANT_POLICY, TENANT_POLICY_PREDICATE } from '../row-level-security.js';
import { enumCheck, timestamptz } from './_shared.js';
import { admins } from './identity.js';
import { customers } from './customers.js';
import { orders } from './orders.js';
import { botInstances, tenants } from './tenancy.js';

function tenantPolicy() {
  return pgPolicy(TENANT_POLICY, {
    using: sql.raw(TENANT_POLICY_PREDICATE),
    withCheck: sql.raw(TENANT_POLICY_PREDICATE),
  });
}

/**
 * The old binary may restore blanket grants during rollback. These command
 * policies enforce custody independently of ACLs while allowing archive restore
 * through its explicit tenant-verified system role.
 */
function custodyPolicies(insertCheck: SQL | null = sql`(SELECT nexa_rls_system_path())`) {
  const system = sql`(SELECT nexa_rls_system_path())`;
  const policies = [
    pgPolicy('nexa_dp_custody_update', {
      as: 'restrictive',
      for: 'update',
      using: system,
      withCheck: system,
    }),
    pgPolicy('nexa_dp_custody_delete', {
      as: 'restrictive',
      for: 'delete',
      using: system,
    }),
  ];
  if (insertCheck !== null) {
    policies.push(
      pgPolicy('nexa_dp_custody_insert', {
        as: 'restrictive',
        for: 'insert',
        withCheck: insertCheck,
      }),
    );
  }
  return policies;
}

function tenantId() {
  return uuid('tenant_id')
    .notNull()
    .references(() => tenants.id);
}

export const dpCategories = pgTable(
  'dp_categories',
  {
    tenantId: tenantId(),
    id: uuid('id').notNull(),
    parentId: uuid('parent_id'),
    parentDepth: integer('parent_depth'),
    depth: integer('depth').notNull().default(0),
    titleFa: text('title_fa').notNull(),
    titleEn: text('title_en'),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: timestamptz('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.id] }),
    unique('dp_categories_depth_key').on(table.tenantId, table.id, table.depth),
    foreignKey({
      name: 'dp_categories_parent_fk',
      columns: [table.tenantId, table.parentId, table.parentDepth],
      foreignColumns: [table.tenantId, table.id, table.depth],
    }),
    index('dp_categories_browse_idx').on(table.tenantId, table.parentId, table.sortOrder, table.id),
    check(
      'dp_categories_depth_check',
      sql`(depth = 0 AND parent_id IS NULL AND parent_depth IS NULL)
    OR (depth BETWEEN 1 AND 2 AND parent_id IS NOT NULL AND parent_depth IS NOT NULL AND parent_depth = depth - 1)`,
    ),
    tenantPolicy(),
  ],
).enableRLS();

export const dpProducts = pgTable(
  'dp_products',
  {
    tenantId: tenantId(),
    id: uuid('id').notNull(),
    categoryId: uuid('category_id').notNull(),
    titleFa: text('title_fa').notNull(),
    titleEn: text('title_en'),
    /** Shown to the customer above the variants. */
    descriptionFa: text('description_fa'),
    productPricing: jsonb('product_pricing'),
    mediaFileIds: text('media_file_ids')
      .array()
      .notNull()
      .default(sql`ARRAY[]::text[]`),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: timestamptz('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.id] }),
    foreignKey({
      name: 'dp_products_category_fk',
      columns: [table.tenantId, table.categoryId],
      foreignColumns: [dpCategories.tenantId, dpCategories.id],
    }),
    index('dp_products_browse_idx').on(table.tenantId, table.categoryId, table.sortOrder, table.id),
    check(
      'dp_products_description_check',
      sql`description_fa IS NULL OR char_length(description_fa) BETWEEN 1 AND 2000`,
    ),
    check(
      'dp_products_media_check',
      sql`cardinality(media_file_ids) <= 10 AND array_position(media_file_ids, NULL) IS NULL`,
    ),
    tenantPolicy(),
  ],
).enableRLS();

export const dpInputSchemas = pgTable(
  'dp_input_schemas',
  {
    tenantId: tenantId(),
    id: uuid('id').notNull(),
    version: integer('version').notNull(),
    fields: jsonb('fields').notNull(),
    createdAt: timestamptz('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.id, table.version] }),
    check('dp_input_schemas_shape_check', sql`version > 0 AND jsonb_typeof(fields) = 'array'`),
    tenantPolicy(),
  ],
).enableRLS();

export const dpVariants = pgTable(
  'dp_variants',
  {
    tenantId: tenantId(),
    id: uuid('id').notNull(),
    productId: uuid('product_id').notNull(),
    titleFa: text('title_fa').notNull(),
    titleEn: text('title_en'),
    durationDays: integer('duration_days'),
    periodStart: text('period_start', { enum: DIGITAL_PERIOD_STARTS })
      .notNull()
      .default('DELIVERY'),
    /** Null follows the shop's own reminder days; empty is never. */
    reminderDays: integer('reminder_days').array(),
    denomination: text('denomination'),
    region: text('region'),
    minQuantity: integer('min_quantity').notNull().default(1),
    maxQuantity: integer('max_quantity').notNull().default(1),
    priceAmount: bigint('price_amount', { mode: 'bigint' }).notNull(),
    currency: text('currency').notNull(),
    fixedStars: bigint('fixed_stars', { mode: 'bigint' }),
    costAmount: bigint('cost_amount', { mode: 'bigint' }),
    costCurrency: text('cost_currency'),
    stockSource: text('stock_source'),
    availability: jsonb('availability').notNull().default({}),
    purchaseLimits: jsonb('purchase_limits').notNull().default({}),
    formId: uuid('form_id'),
    formVersion: integer('form_version'),
    policy: jsonb('policy').notNull().default({}),
    fulfillmentPlan: jsonb('fulfillment_plan').notNull(),
    status: text('status', { enum: DIGITAL_VARIANT_STATES }).notNull().default('DRAFT'),
    publishable: boolean('publishable').notNull().default(false),
    revision: integer('revision').notNull().default(1),
    createdAt: timestamptz('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.id] }),
    foreignKey({
      name: 'dp_variants_product_fk',
      columns: [table.tenantId, table.productId],
      foreignColumns: [dpProducts.tenantId, dpProducts.id],
    }),
    foreignKey({
      name: 'dp_variants_form_fk',
      columns: [table.tenantId, table.formId, table.formVersion],
      foreignColumns: [dpInputSchemas.tenantId, dpInputSchemas.id, dpInputSchemas.version],
    }),
    index('dp_variants_product_idx').on(table.tenantId, table.productId, table.status, table.id),
    check('dp_variants_status_check', enumCheck('status', DIGITAL_VARIANT_STATES)),
    check('dp_variants_period_start_check', enumCheck('period_start', DIGITAL_PERIOD_STARTS)),
    check(
      'dp_variants_reminder_days_check',
      sql`reminder_days IS NULL OR (cardinality(reminder_days) <= 5
    AND array_position(reminder_days, NULL) IS NULL)`,
    ),
    check('dp_variants_currency_check', enumCheck('currency', CURRENCY_CODES)),
    check('dp_variants_cost_currency_check', enumCheck('cost_currency', CURRENCY_CODES)),
    check(
      'dp_variants_amounts_check',
      sql`price_amount >= 0 AND (fixed_stars IS NULL OR fixed_stars > 0)
    AND (cost_amount IS NULL) = (cost_currency IS NULL) AND (cost_amount IS NULL OR cost_amount >= 0)`,
    ),
    check(
      'dp_variants_shape_check',
      sql`revision > 0 AND min_quantity > 0 AND max_quantity >= min_quantity
    AND (form_id IS NULL) = (form_version IS NULL) AND (status <> 'PUBLISHED' OR publishable)
    AND (duration_days IS NULL OR duration_days > 0)`,
    ),
    tenantPolicy(),
  ],
).enableRLS();

export const dpActivationRecords = pgTable(
  'dp_activation_records',
  {
    tenantId: tenantId(),
    variantId: uuid('variant_id').notNull(),
    revision: integer('revision').notNull(),
    adminId: uuid('admin_id').notNull(),
    activatedAt: timestamptz('activated_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.variantId, table.revision] }),
    foreignKey({
      name: 'dp_activation_records_variant_fk',
      columns: [table.tenantId, table.variantId],
      foreignColumns: [dpVariants.tenantId, dpVariants.id],
    }),
    foreignKey({
      name: 'dp_activation_records_admin_fk',
      columns: [table.tenantId, table.adminId],
      foreignColumns: [admins.tenantId, admins.id],
    }),
    check('dp_activation_records_revision_check', sql`revision > 0`),
    tenantPolicy(),
  ],
).enableRLS();

export const dpOrderLines = pgTable(
  'dp_order_lines',
  {
    tenantId: tenantId(),
    id: uuid('id').notNull(),
    orderId: uuid('order_id').notNull(),
    businessDomain: text('business_domain', { enum: ['DIGITAL'] })
      .notNull()
      .default('DIGITAL'),
    variantId: uuid('variant_id').notNull(),
    variantRevision: integer('variant_revision').notNull(),
    productTitle: text('product_title').notNull(),
    variantTitle: text('variant_title').notNull(),
    region: text('region'),
    quantity: integer('quantity').notNull(),
    unitPriceAmount: bigint('unit_price_amount', { mode: 'bigint' }).notNull(),
    currency: text('currency').notNull(),
    starsAmount: bigint('stars_amount', { mode: 'bigint' }),
    fxSnapshot: jsonb('fx_snapshot'),
    formId: uuid('form_id'),
    formVersion: integer('form_version'),
    publicIdentifiers: jsonb('public_identifiers').notNull().default({}),
    inputsCiphertext: text('inputs_ciphertext'),
    inputsKeyId: text('inputs_key_id'),
    policy: jsonb('policy').notNull(),
    fulfillmentPlan: jsonb('fulfillment_plan').notNull(),
    termsTextHash: text('terms_text_hash').notNull(),
    botInstanceId: uuid('bot_instance_id').notNull(),
    salesChannel: text('sales_channel', { enum: SALES_CHANNELS }).notNull(),
    stockRenewalRetryAt: timestamptz('stock_renewal_retry_at'),
    resellerTierId: uuid('reseller_tier_id'),
    buyerResellerTier: jsonb('buyer_reseller_tier').$type<{ id: string; name: string }>(),
    costAmount: bigint('cost_amount', { mode: 'bigint' }),
    costCurrency: text('cost_currency'),
    createdAt: timestamptz('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.id] }),
    uniqueIndex('dp_order_lines_id_key').on(table.id),
    unique('dp_order_lines_variant_key').on(table.tenantId, table.id, table.variantId),
    foreignKey({
      name: 'dp_order_lines_order_fk',
      columns: [table.tenantId, table.orderId, table.businessDomain],
      foreignColumns: [orders.tenantId, orders.id, orders.businessDomain],
    }),
    foreignKey({
      name: 'dp_order_lines_variant_fk',
      columns: [table.tenantId, table.variantId],
      foreignColumns: [dpVariants.tenantId, dpVariants.id],
    }),
    foreignKey({
      name: 'dp_order_lines_form_fk',
      columns: [table.tenantId, table.formId, table.formVersion],
      foreignColumns: [dpInputSchemas.tenantId, dpInputSchemas.id, dpInputSchemas.version],
    }),
    foreignKey({
      name: 'dp_order_lines_bot_fk',
      columns: [table.tenantId, table.botInstanceId],
      foreignColumns: [botInstances.tenantId, botInstances.id],
    }),
    index('dp_order_lines_order_idx').on(table.tenantId, table.orderId, table.id),
    check('dp_order_lines_domain_check', sql`business_domain = 'DIGITAL'`),
    check('dp_order_lines_channel_check', enumCheck('sales_channel', SALES_CHANNELS)),
    check('dp_order_lines_currency_check', enumCheck('currency', CURRENCY_CODES)),
    check('dp_order_lines_cost_currency_check', enumCheck('cost_currency', CURRENCY_CODES)),
    check(
      'dp_order_lines_shape_check',
      sql`quantity > 0 AND variant_revision > 0 AND unit_price_amount >= 0
    AND (stars_amount IS NULL OR stars_amount > 0)
    AND (cost_amount IS NULL) = (cost_currency IS NULL) AND (cost_amount IS NULL OR cost_amount >= 0)
    AND (form_id IS NULL) = (form_version IS NULL)
    AND (inputs_ciphertext IS NULL) = (inputs_key_id IS NULL)
    AND terms_text_hash ~ '^[a-f0-9]{64}$' AND jsonb_typeof(public_identifiers) = 'object'`,
    ),
    ...custodyPolicies(),
    tenantPolicy(),
  ],
).enableRLS();

// The random tenant key is sealed, archived and rewrapped independently of each code.
export const dpInventoryDigestKeys = pgTable(
  'dp_inventory_digest_keys',
  {
    tenantId: tenantId().primaryKey(),
    digestCiphertext: text('digest_ciphertext').notNull(),
    digestKeyId: text('digest_key_id').notNull(),
  },
  () => [...custodyPolicies(null), tenantPolicy()],
).enableRLS();

export const dpInventoryItems = pgTable(
  'dp_inventory_items',
  {
    tenantId: tenantId(),
    id: uuid('id').notNull(),
    variantId: uuid('variant_id').notNull(),
    state: text('state', { enum: DIGITAL_INVENTORY_STATES }).notNull().default('AVAILABLE'),
    codeCiphertext: text('code_ciphertext').notNull(),
    codeKeyId: text('code_key_id').notNull(),
    codeDigest: text('code_digest'),
    expiresAt: timestamptz('expires_at'),
    holdVersion: integer('hold_version').notNull().default(0),
    reservedUntil: timestamptz('reserved_until'),
    reservedOrderLineId: uuid('reserved_order_line_id'),
    createdAt: timestamptz('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.id] }),
    // The unique digest and pending backfill indexes are built in online-indexes.ts.
    uniqueIndex('dp_inventory_items_id_key').on(table.id),
    unique('dp_inventory_items_variant_key').on(table.tenantId, table.id, table.variantId),
    index('dp_inventory_items_intake_idx').on(table.tenantId, table.variantId, table.id),
    foreignKey({
      name: 'dp_inventory_items_variant_fk',
      columns: [table.tenantId, table.variantId],
      foreignColumns: [dpVariants.tenantId, dpVariants.id],
    }),
    foreignKey({
      name: 'dp_inventory_items_reserved_line_fk',
      columns: [table.tenantId, table.reservedOrderLineId, table.variantId],
      foreignColumns: [dpOrderLines.tenantId, dpOrderLines.id, dpOrderLines.variantId],
    }),
    index('dp_inventory_items_available_idx').on(
      table.tenantId,
      table.variantId,
      table.state,
      table.expiresAt,
      table.id,
    ),
    check('dp_inventory_items_state_check', enumCheck('state', DIGITAL_INVENTORY_STATES)),
    check(
      'dp_inventory_items_hold_check',
      sql`hold_version >= 0 AND
    ((state = 'RESERVED' AND num_nonnulls(reserved_until, reserved_order_line_id) = 2)
      OR (state <> 'RESERVED' AND num_nonnulls(reserved_until, reserved_order_line_id) = 0))`,
    ),
    ...custodyPolicies(sql`(SELECT nexa_rls_system_path())
      OR (state = 'AVAILABLE' AND hold_version = 0 AND reserved_until IS NULL AND reserved_order_line_id IS NULL)`),
    tenantPolicy(),
  ],
).enableRLS();

export const dpAllocations = pgTable(
  'dp_allocations',
  {
    tenantId: tenantId(),
    id: uuid('id').notNull(),
    orderLineId: uuid('order_line_id').notNull(),
    itemId: uuid('item_id').notNull(),
    variantId: uuid('variant_id').notNull(),
    seq: integer('seq').notNull(),
    reason: text('reason', { enum: ['SALE', 'REPLACEMENT'] }).notNull(),
    claimId: uuid('claim_id'),
    createdAt: timestamptz('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.id] }),
    unique('dp_allocations_item_key').on(table.tenantId, table.itemId),
    unique('dp_allocations_line_seq_key').on(table.tenantId, table.orderLineId, table.seq),
    unique('dp_allocations_claim_key').on(table.tenantId, table.claimId),
    foreignKey({
      name: 'dp_allocations_line_fk',
      columns: [table.tenantId, table.orderLineId, table.variantId],
      foreignColumns: [dpOrderLines.tenantId, dpOrderLines.id, dpOrderLines.variantId],
    }),
    foreignKey({
      name: 'dp_allocations_item_fk',
      columns: [table.tenantId, table.itemId, table.variantId],
      foreignColumns: [dpInventoryItems.tenantId, dpInventoryItems.id, dpInventoryItems.variantId],
    }),
    check(
      'dp_allocations_reason_check',
      sql`seq >= 1 AND
      ((reason = 'SALE' AND claim_id IS NULL) OR (reason = 'REPLACEMENT' AND claim_id IS NOT NULL))`,
    ),
    ...custodyPolicies(),
    tenantPolicy(),
  ],
).enableRLS();

/** Delivery is an explicit entitlement. Allocation itself does not make stock revealable. */
export const dpInventoryDeliveries = pgTable(
  'dp_inventory_deliveries',
  {
    tenantId: tenantId(),
    allocationId: uuid('allocation_id').notNull(),
    deliveredAt: timestamptz('delivered_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.allocationId] }),
    foreignKey({
      name: 'dp_inventory_deliveries_allocation_fk',
      columns: [table.tenantId, table.allocationId],
      foreignColumns: [dpAllocations.tenantId, dpAllocations.id],
    }),
    ...custodyPolicies(),
    tenantPolicy(),
  ],
).enableRLS();

export const dpRevealAudits = pgTable(
  'dp_reveal_audits',
  {
    tenantId: tenantId(),
    id: uuid('id').notNull(),
    customerId: uuid('customer_id').notNull(),
    allocationId: uuid('allocation_id').notNull(),
    requestKey: text('request_key').notNull(),
    viewedAt: timestamptz('viewed_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.id] }),
    index('dp_reveal_audits_request_idx').on(table.tenantId, table.customerId, table.requestKey),
    index('dp_reveal_audits_customer_time_idx').on(
      table.tenantId,
      table.customerId,
      table.viewedAt,
    ),
    foreignKey({
      name: 'dp_reveal_audits_customer_fk',
      columns: [table.tenantId, table.customerId],
      foreignColumns: [customers.tenantId, customers.id],
    }),
    foreignKey({
      name: 'dp_reveal_audits_allocation_fk',
      columns: [table.tenantId, table.allocationId],
      foreignColumns: [dpAllocations.tenantId, dpAllocations.id],
    }),
    ...custodyPolicies(null),
    tenantPolicy(),
  ],
).enableRLS();
