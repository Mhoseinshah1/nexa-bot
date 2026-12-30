import {
  GROWTH_SURFACES,
  OBSERVED_FUNNEL_STAGES,
  RECOVERY_KINDS,
  type GrowthSurface,
  type ObservedFunnelStage,
  type RecoveryKind,
} from '@nexa/contracts';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  pgPolicy,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { TENANT_POLICY, TENANT_POLICY_PREDICATE } from '../row-level-security.js';
import { enumCheck, timestamptz } from './_shared.js';
import { customers } from './customers.js';
import { orders } from './orders.js';
import { botInstances, tenants } from './tenancy.js';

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

/**
 * W09, W10, W11: what the owner decided. No row, or a null, means nobody decided: nothing is
 * collected, attributed or sent. `*_since` is when a switch last went on, so a report can say from
 * when its figures are complete.
 */
export const growthSettings = pgTable(
  'growth_settings',
  {
    tenantId: tenantId().primaryKey(),
    retentionDays: integer('retention_days'),
    funnelSince: timestamptz('funnel_since'),
    attributionSince: timestamptz('attribution_since'),
    attributionWindowHours: integer('attribution_window_hours'),
    recoveryEnabled: boolean('recovery_enabled').notNull(),
    recoveryMaxMessages: integer('recovery_max_messages'),
    recoveryPerDays: integer('recovery_per_days'),
    version: integer('version').notNull(),
    updatedAt: timestamptz('updated_at').notNull(),
  },
  () => [
    check(
      'growth_settings_configured_check',
      sql`((funnel_since IS NULL AND attribution_since IS NULL) OR retention_days IS NOT NULL)
          AND (attribution_since IS NULL OR attribution_window_hours IS NOT NULL)
          AND (NOT recovery_enabled OR (recovery_max_messages IS NOT NULL AND recovery_per_days IS NOT NULL))`,
    ),
    check(
      'growth_settings_positive_check',
      sql`version >= 1 AND COALESCE(retention_days, 1) >= 1 AND COALESCE(attribution_window_hours, 1) >= 1
          AND COALESCE(recovery_max_messages, 1) >= 1 AND COALESCE(recovery_per_days, 1) >= 1`,
    ),
    tenantPolicy(),
  ],
).enableRLS();

export const purchaseRecoveryRules = pgTable(
  'purchase_recovery_rules',
  {
    tenantId: tenantId(),
    kind: text('kind').$type<RecoveryKind>().notNull(),
    digitalBot: boolean('digital_bot').notNull().default(false),
    digitalMiniApp: boolean('digital_mini_app').notNull().default(false),
    digitalWeb: boolean('digital_web').notNull().default(false),
    enabled: boolean('enabled').notNull(),
    delayMinutes: integer('delay_minutes').notNull(),
    windowMinutes: integer('window_minutes').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.kind] }),
    check('purchase_recovery_rules_kind_check', enumCheck('kind', RECOVERY_KINDS)),
    check('purchase_recovery_rules_times_check', sql`delay_minutes >= 1 AND window_minutes >= 1`),
    tenantPolicy(),
  ],
).enableRLS();

/**
 * One customer reached one stage on one day. Nothing else is kept: not what they looked at, not
 * where from. Removed after `growth_settings.retention_days`.
 */
export const funnelObservations = pgTable(
  'funnel_observations',
  {
    tenantId: tenantId(),
    customerId: uuid('customer_id').notNull(),
    stage: text('stage').$type<ObservedFunnelStage>().notNull(),
    surface: text('surface').$type<GrowthSurface>().notNull(),
    /** The UTC day, which is what makes a repeated tap one row. */
    day: date('day').notNull(),
    observedAt: timestamptz('observed_at').notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.tenantId, table.customerId, table.stage, table.surface, table.day],
    }),
    foreignKey({
      name: 'funnel_observations_customer_fk',
      columns: [table.tenantId, table.customerId],
      foreignColumns: [customers.tenantId, customers.id],
    }),
    index('funnel_observations_time_idx').on(table.tenantId, table.observedAt),
    check('funnel_observations_stage_check', enumCheck('stage', OBSERVED_FUNNEL_STAGES)),
    check('funnel_observations_surface_check', enumCheck('surface', GROWTH_SURFACES)),
    tenantPolicy(),
  ],
).enableRLS();

// No digital draft order exists before confirmation. Retain one short-lived
// eligible bot selection per customer without inventing an order or a sale.
export const digitalRecoverySelections = pgTable(
  'digital_recovery_selections',
  {
    tenantId: tenantId(),
    customerId: uuid('customer_id').notNull(),
    id: uuid('id').defaultRandom().notNull(),
    botInstanceId: uuid('bot_instance_id').notNull(),
    variantId: uuid('variant_id').notNull(),
    revision: integer('revision').notNull(),
    selectedAt: timestamptz('selected_at').notNull(),
    expiresAt: timestamptz('expires_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.customerId] }),
    uniqueIndex('digital_recovery_selections_id').on(table.tenantId, table.id),
    index('digital_recovery_selections_expiry').on(table.tenantId, table.expiresAt),
    foreignKey({
      name: 'digital_recovery_selections_customer_fk',
      columns: [table.tenantId, table.customerId],
      foreignColumns: [customers.tenantId, customers.id],
    }),
    foreignKey({
      name: 'digital_recovery_selections_bot_fk',
      columns: [table.tenantId, table.botInstanceId],
      foreignColumns: [botInstances.tenantId, botInstances.id],
    }),
    check(
      'digital_recovery_selections_window_check',
      sql`selected_at < expires_at AND revision > 0`,
    ),
    tenantPolicy(),
  ],
).enableRLS();

export const campaignLinks = pgTable(
  'campaign_links',
  {
    tenantId: tenantId(),
    id: uuid('id').notNull(),
    botInstanceId: uuid('bot_instance_id').notNull(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    active: boolean('active').notNull(),
    createdAt: timestamptz('created_at').notNull(),
    createdByAdminId: uuid('created_by_admin_id').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.id] }),
    foreignKey({
      name: 'campaign_links_bot_fk',
      columns: [table.tenantId, table.botInstanceId],
      foreignColumns: [botInstances.tenantId, botInstances.id],
    }),
    uniqueIndex('campaign_links_code_key').on(table.tenantId, table.code),
    check('campaign_links_code_check', sql`code ~ '^[a-z0-9]{10}$'`),
    tenantPolicy(),
  ],
).enableRLS();

/** A customer opened a link. Redeliveries reuse the original intake timestamp. */
export const campaignTouches = pgTable(
  'campaign_touches',
  {
    tenantId: tenantId(),
    customerId: uuid('customer_id').notNull(),
    linkId: uuid('link_id').notNull(),
    surface: text('surface').$type<GrowthSurface>().notNull(),
    touchedAt: timestamptz('touched_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.customerId, table.linkId, table.touchedAt] }),
    foreignKey({
      name: 'campaign_touches_customer_fk',
      columns: [table.tenantId, table.customerId],
      foreignColumns: [customers.tenantId, customers.id],
    }),
    foreignKey({
      name: 'campaign_touches_link_fk',
      columns: [table.tenantId, table.linkId],
      foreignColumns: [campaignLinks.tenantId, campaignLinks.id],
    }),
    index('campaign_touches_time_idx').on(table.tenantId, table.touchedAt),
    check('campaign_touches_surface_check', enumCheck('surface', GROWTH_SURFACES)),
    tenantPolicy(),
  ],
).enableRLS();

/**
 * The one campaign link a paid order counts for, written as the order settles. The order is the
 * key, so it can never count twice; the window that applied is kept with it.
 */
export const orderAttributions = pgTable(
  'order_attributions',
  {
    tenantId: tenantId(),
    orderId: uuid('order_id').notNull(),
    linkId: uuid('link_id').notNull(),
    touchedAt: timestamptz('touched_at').notNull(),
    windowHours: integer('window_hours').notNull(),
    attributedAt: timestamptz('attributed_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.orderId] }),
    foreignKey({
      name: 'order_attributions_order_fk',
      columns: [table.tenantId, table.orderId],
      foreignColumns: [orders.tenantId, orders.id],
    }),
    foreignKey({
      name: 'order_attributions_link_fk',
      columns: [table.tenantId, table.linkId],
      foreignColumns: [campaignLinks.tenantId, campaignLinks.id],
    }),
    index('order_attributions_link_idx').on(table.tenantId, table.linkId, table.attributedAt),
    tenantPolicy(),
  ],
).enableRLS();
