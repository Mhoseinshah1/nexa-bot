import { DIGITAL_PERIOD_STARTS } from '@nexa/contracts';
import { sql } from 'drizzle-orm';
import {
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
import { dpVariants } from './digital-products.js';
import { admins } from './identity.js';
import { orders } from './orders.js';

const tenantPolicy = () =>
  pgPolicy(TENANT_POLICY, {
    using: sql.raw(TENANT_POLICY_PREDICATE),
    withCheck: sql.raw(TENANT_POLICY_PREDICATE),
  });

/**
 * The period of one delivered digital order whose product has a duration: the shop's own dates.
 *
 * No state column. Whether it is running, ended or taken back is read from its dates and from the
 * order's own delivery state, so a refund can never leave a period that still looks active.
 */
export const dpSubscriptions = pgTable(
  'dp_subscriptions',
  {
    tenantId: uuid('tenant_id').notNull(),
    orderId: uuid('order_id').notNull(),
    customerId: uuid('customer_id').notNull(),
    variantId: uuid('variant_id').notNull(),
    durationDays: integer('duration_days').notNull(),
    periodStart: text('period_start', { enum: DIGITAL_PERIOD_STARTS }).notNull(),
    deliveredAt: timestamptz('delivered_at').notNull(),
    /** Null while an operator has not confirmed the activation. */
    startsAt: timestamptz('starts_at'),
    endsAt: timestamptz('ends_at'),
    /** When these dates were last set. A reminder that was due before it is never sent late. */
    periodSetAt: timestamptz('period_set_at').notNull(),
    reminders: boolean('reminders').notNull().default(true),
    activatedByAdminId: uuid('activated_by_admin_id'),
    correctedByAdminId: uuid('corrected_by_admin_id'),
    correctedAt: timestamptz('corrected_at'),
    correctionReason: text('correction_reason'),
    createdAt: timestamptz('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.orderId] }),
    foreignKey({
      name: 'dp_subscriptions_order_fk',
      columns: [table.tenantId, table.orderId, table.customerId],
      foreignColumns: [orders.tenantId, orders.id, orders.customerId],
    }),
    foreignKey({
      name: 'dp_subscriptions_variant_fk',
      columns: [table.tenantId, table.variantId],
      foreignColumns: [dpVariants.tenantId, dpVariants.id],
    }),
    foreignKey({
      name: 'dp_subscriptions_activated_admin_fk',
      columns: [table.tenantId, table.activatedByAdminId],
      foreignColumns: [admins.tenantId, admins.id],
    }),
    foreignKey({
      name: 'dp_subscriptions_corrected_admin_fk',
      columns: [table.tenantId, table.correctedByAdminId],
      foreignColumns: [admins.tenantId, admins.id],
    }),
    index('dp_subscriptions_end_idx').on(table.tenantId, table.endsAt),
    index('dp_subscriptions_customer_idx').on(table.tenantId, table.customerId),
    check('dp_subscriptions_start_check', enumCheck('period_start', DIGITAL_PERIOD_STARTS)),
    check(
      'dp_subscriptions_shape_check',
      sql`duration_days > 0 AND (starts_at IS NULL) = (ends_at IS NULL)
          AND (starts_at IS NULL OR (starts_at >= delivered_at AND ends_at > starts_at))
          AND (period_start = 'ACTIVATION' OR starts_at IS NOT NULL)
          AND (corrected_at IS NULL) = (correction_reason IS NULL)
          AND (corrected_at IS NULL) = (corrected_by_admin_id IS NULL)`,
    ),
    tenantPolicy(),
  ],
).enableRLS();

/** One reminder of one period, written before it is queued: the reason none is sent twice. */
export const dpSubscriptionReminders = pgTable(
  'dp_subscription_reminders',
  {
    tenantId: uuid('tenant_id').notNull(),
    id: uuid('id').notNull(),
    orderId: uuid('order_id').notNull(),
    /** The end this step counted down to. Another end is another period with its own steps. */
    endsAt: timestamptz('ends_at').notNull(),
    /** Days before the end; zero is «it ended». */
    days: integer('days').notNull(),
    createdAt: timestamptz('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.id] }),
    foreignKey({
      name: 'dp_subscription_reminders_subscription_fk',
      columns: [table.tenantId, table.orderId],
      foreignColumns: [dpSubscriptions.tenantId, dpSubscriptions.orderId],
    }),
    unique('dp_subscription_reminders_step_key').on(
      table.tenantId,
      table.orderId,
      table.endsAt,
      table.days,
    ),
    check('dp_subscription_reminders_days_check', sql`days BETWEEN 0 AND 90`),
    tenantPolicy(),
  ],
).enableRLS();
