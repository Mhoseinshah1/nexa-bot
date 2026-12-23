import {
  LUCKY_WHEEL_ANIMATION_MS_DEFAULT,
  LUCKY_WHEEL_ANIMATION_MS_MAX,
  LUCKY_WHEEL_ANIMATION_MS_MIN,
  LUCKY_WHEEL_AUDIENCES,
  LUCKY_WHEEL_AWARD_STATUSES,
  LUCKY_WHEEL_RESOLUTIONS,
  LUCKY_WHEEL_TEST_SCENARIOS,
  type LuckyWheelPlanSnapshot,
  type LuckyWheelPrize,
  type LuckyWheelPrizeKind,
  type LuckyWheelResolution,
  type LuckyWheelTestScenario,
  type SalesCurrencyCode,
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
import { enumCheck, nullableEnumCheck, timestamptz } from './_shared.js';
import { admins } from './identity.js';
import { customers } from './customers.js';
import { services } from './services.js';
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

export const luckyWheelConfigs = pgTable(
  'lucky_wheel_configs',
  {
    tenantId: tenantId().primaryKey(),
    version: integer('version').notNull().default(0),
    draft: jsonb('draft').$type<LuckyWheelPrize[]>().notNull().default([]),
    disabledKinds: jsonb('disabled_kinds').$type<LuckyWheelPrizeKind[]>().notNull().default([]),
    published: jsonb('published').$type<LuckyWheelPrize[]>().notNull().default([]),
    publishedPlans: jsonb('published_plans')
      .$type<Record<string, LuckyWheelPlanSnapshot>>()
      .notNull()
      .default({}),
    publishedVersion: integer('published_version'),
    enabled: boolean('enabled').notNull().default(false),
    audience: text('audience')
      .$type<(typeof LUCKY_WHEEL_AUDIENCES)[number]>()
      .notNull()
      .default('ADMINS_ONLY'),
    showPrizePreview: boolean('show_prize_preview').notNull().default(true),
    showPoints: boolean('show_points').notNull().default(true),
    animationMs: integer('animation_ms').notNull().default(LUCKY_WHEEL_ANIMATION_MS_DEFAULT),
    /** W04: what the wheel may promise in the shop's day and month. Null: the owner set no limit. */
    budgetDailyMinor: bigint('budget_daily_minor', { mode: 'bigint' }),
    budgetMonthlyMinor: bigint('budget_monthly_minor', { mode: 'bigint' }),
    budgetCurrency: text('budget_currency').$type<SalesCurrencyCode>(),
  },
  (table) => [
    tenantPolicy(),
    check(
      'lucky_wheel_configs_animation_check',
      sql`${table.animationMs} = 0 OR ${table.animationMs} BETWEEN ${sql.raw(String(LUCKY_WHEEL_ANIMATION_MS_MIN))} AND ${sql.raw(String(LUCKY_WHEEL_ANIMATION_MS_MAX))}`,
    ),
    check(
      'lucky_wheel_configs_budget_check',
      sql`(budget_currency IS NULL) = (budget_daily_minor IS NULL AND budget_monthly_minor IS NULL)
        AND coalesce(budget_daily_minor, 1) > 0 AND coalesce(budget_monthly_minor, 1) > 0`,
    ),
    check('lucky_wheel_configs_audience_check', enumCheck('audience', LUCKY_WHEEL_AUDIENCES)),
    check(
      'lucky_wheel_configs_publication_check',
      sql`NOT enabled OR ${table.publishedVersion} IS NOT NULL`,
    ),
  ],
).enableRLS();

export const luckyWheelAwards = pgTable(
  'lucky_wheel_awards',
  {
    tenantId: tenantId(),
    id: uuid('id').notNull(),
    customerId: uuid('customer_id').notNull(),
    token: uuid('token').notNull(),
    prizeId: uuid('prize_id').notNull(),
    publishedVersion: integer('published_version').notNull(),
    prize: jsonb('prize').$type<LuckyWheelPrize>().notNull(),
    planSnapshot: jsonb('plan_snapshot').$type<LuckyWheelPlanSnapshot>(),
    status: text('status').$type<(typeof LUCKY_WHEEL_AWARD_STATUSES)[number]>().notNull(),
    serviceId: uuid('service_id'),
    operationIds: uuid('operation_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    reason: text('reason'),
    createdAt: timestamptz('created_at').notNull(),
    checkedAt: timestamptz('checked_at').notNull(),
    /** F-04: an operator's decision, once. The status the delivery left is kept beside it. */
    resolution: text('resolution').$type<LuckyWheelResolution>(),
    /** W04: only a stated non-delivery gives the reserved quota and budget back. */
    nonDeliveryConfirmed: boolean('non_delivery_confirmed').notNull().default(false),
    resolutionNote: text('resolution_note'),
    resolvedAt: timestamptz('resolved_at'),
    resolvedByAdminId: uuid('resolved_by_admin_id'),
  },
  (table) => [
    tenantPolicy(),
    primaryKey({ columns: [table.tenantId, table.id] }),
    unique('lucky_wheel_awards_token_key').on(table.tenantId, table.customerId, table.token),
    index('lucky_wheel_awards_customer_idx').on(
      table.tenantId,
      table.customerId,
      table.createdAt,
      table.id,
    ),
    index('lucky_wheel_awards_period_idx')
      .on(table.tenantId, table.createdAt)
      .where(sql`prize->>'kind' <> 'NONE'`),
    index('lucky_wheel_awards_quota_idx').on(table.tenantId, table.prizeId),
    index('lucky_wheel_awards_delivery_idx').on(
      table.tenantId,
      table.status,
      table.checkedAt,
      table.id,
    ),
    index('lucky_wheel_awards_attention_idx')
      .on(table.tenantId, table.id)
      .where(sql`status = 'NEEDS_ATTENTION' AND resolution IS NULL`),
    check('lucky_wheel_awards_status_check', enumCheck('status', LUCKY_WHEEL_AWARD_STATUSES)),
    check(
      'lucky_wheel_awards_resolution_check',
      nullableEnumCheck('resolution', LUCKY_WHEEL_RESOLUTIONS),
    ),
    check(
      'lucky_wheel_awards_resolved_check',
      sql`(resolution IS NULL) = (resolved_at IS NULL)
        AND (resolution IS NULL) = (resolved_by_admin_id IS NULL)
        AND (resolution IS NULL) = (resolution_note IS NULL)`,
    ),
    check(
      'lucky_wheel_awards_non_delivery_check',
      sql`NOT non_delivery_confirmed OR resolution IS NOT DISTINCT FROM 'CLOSED'`,
    ),
    // Only a reward no delivery ever began for can be given up.
    check(
      'lucky_wheel_awards_forfeited_check',
      sql`status <> 'FORFEITED'
        OR (cardinality(operation_ids) = 0 AND service_id IS NULL AND resolution IS NULL)`,
    ),
    foreignKey({
      name: 'lucky_wheel_awards_resolver_fk',
      columns: [table.tenantId, table.resolvedByAdminId],
      foreignColumns: [admins.tenantId, admins.id],
    }),
    foreignKey({
      name: 'lucky_wheel_awards_customer_fk',
      columns: [table.tenantId, table.customerId],
      foreignColumns: [customers.tenantId, customers.id],
    }),
    foreignKey({
      name: 'lucky_wheel_awards_service_fk',
      columns: [table.tenantId, table.serviceId],
      foreignColumns: [services.tenantId, services.id],
    }),
  ],
).enableRLS();

/** A refused spin must still remember which earlier award its callback showed. */
export const luckyWheelWaitReceipts = pgTable(
  'lucky_wheel_wait_receipts',
  {
    tenantId: tenantId(),
    customerId: uuid('customer_id').notNull(),
    token: uuid('token').notNull(),
    publishedVersion: integer('published_version').notNull(),
    awardToken: uuid('award_token').notNull(),
  },
  (table) => [
    tenantPolicy(),
    primaryKey({ columns: [table.tenantId, table.customerId, table.token] }),
    index('lucky_wheel_wait_receipts_award_idx').on(
      table.tenantId,
      table.customerId,
      table.awardToken,
    ),
    foreignKey({
      name: 'lucky_wheel_wait_receipts_award_fk',
      columns: [table.tenantId, table.customerId, table.awardToken],
      foreignColumns: [
        luckyWheelAwards.tenantId,
        luckyWheelAwards.customerId,
        luckyWheelAwards.token,
      ],
    }),
  ],
).enableRLS();

export const luckyWheelPoints = pgTable(
  'lucky_wheel_points',
  {
    tenantId: tenantId(),
    awardId: uuid('award_id').notNull(),
    customerId: uuid('customer_id').notNull(),
    points: bigint('points', { mode: 'bigint' }).notNull(),
    createdAt: timestamptz('created_at').notNull(),
  },
  (table) => [
    tenantPolicy(),
    primaryKey({ columns: [table.tenantId, table.awardId] }),
    index('lucky_wheel_points_customer_idx').on(table.tenantId, table.customerId, table.createdAt),
    check('lucky_wheel_points_positive', sql`${table.points} > 0`),
    foreignKey({
      name: 'lucky_wheel_points_award_fk',
      columns: [table.tenantId, table.awardId],
      foreignColumns: [luckyWheelAwards.tenantId, luckyWheelAwards.id],
    }),
    foreignKey({
      name: 'lucky_wheel_points_customer_fk',
      columns: [table.tenantId, table.customerId],
      foreignColumns: [customers.tenantId, customers.id],
    }),
  ],
).enableRLS();

/** Test awards have no references to commercial customers, services, orders or wallet. */
export const luckyWheelTestAwards = pgTable(
  'lucky_wheel_test_awards',
  {
    tenantId: tenantId(),
    id: uuid('id').notNull(),
    adminId: uuid('admin_id').notNull(),
    token: uuid('token').notNull(),
    publishedVersion: integer('published_version').notNull(),
    prize: jsonb('prize').$type<LuckyWheelPrize>().notNull(),
    planSnapshot: jsonb('plan_snapshot').$type<LuckyWheelPlanSnapshot>(),
    status: text('status').$type<(typeof LUCKY_WHEEL_AWARD_STATUSES)[number]>().notNull(),
    serviceId: uuid('service_id'),
    scenario: text('scenario').$type<LuckyWheelTestScenario>(),
    createdAt: timestamptz('created_at').notNull(),
  },
  (table) => [
    tenantPolicy(),
    primaryKey({ columns: [table.tenantId, table.id] }),
    unique('lucky_wheel_test_awards_token_key').on(table.tenantId, table.adminId, table.token),
    index('lucky_wheel_test_awards_admin_idx').on(
      table.tenantId,
      table.adminId,
      table.createdAt,
      table.id,
    ),
    check('lucky_wheel_test_awards_status_check', enumCheck('status', LUCKY_WHEEL_AWARD_STATUSES)),
    check(
      'lucky_wheel_test_awards_scenario_check',
      nullableEnumCheck('scenario', LUCKY_WHEEL_TEST_SCENARIOS),
    ),
    foreignKey({
      name: 'lucky_wheel_test_awards_admin_fk',
      columns: [table.tenantId, table.adminId],
      foreignColumns: [admins.tenantId, admins.id],
    }),
  ],
).enableRLS();

export const luckyWheelTestEffects = pgTable(
  'lucky_wheel_test_effects',
  {
    tenantId: tenantId(),
    awardId: uuid('award_id').notNull(),
    component: text('component').notNull(),
    value: jsonb('value').$type<Record<string, string>>().notNull(),
    createdAt: timestamptz('created_at').notNull(),
  },
  (table) => [
    tenantPolicy(),
    primaryKey({ columns: [table.tenantId, table.awardId, table.component] }),
    foreignKey({
      name: 'lucky_wheel_test_effects_award_fk',
      columns: [table.tenantId, table.awardId],
      foreignColumns: [luckyWheelTestAwards.tenantId, luckyWheelTestAwards.id],
    }),
  ],
).enableRLS();
