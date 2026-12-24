import { DIGITAL_FULFILLMENT_STATES, DIGITAL_REFUND_REQUEST_STATES } from '@nexa/contracts';
import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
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
import { admins } from './identity.js';
import { orders } from './orders.js';
import { payments } from './payments.js';

const states = DIGITAL_FULFILLMENT_STATES;
const system = sql`(SELECT nexa_rls_system_path())`;

/** Settlement result and the durable queue of paid digital orders requiring PR 8 handling. */
export const dpOrderFulfillments = pgTable(
  'dp_order_fulfillments',
  {
    tenantId: uuid('tenant_id').notNull(),
    orderId: uuid('order_id').notNull(),
    customerId: uuid('customer_id').notNull(),
    orderLineId: uuid('order_line_id').notNull(),
    paymentId: uuid('payment_id').notNull(),
    businessDomain: text('business_domain', { enum: ['DIGITAL'] })
      .notNull()
      .default('DIGITAL'),
    state: text('state', { enum: states }).notNull(),
    settledAt: timestamptz('settled_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.orderId] }),
    unique('dp_order_fulfillments_payment_key').on(table.tenantId, table.paymentId),
    unique('dp_order_fulfillments_line_key').on(table.tenantId, table.orderLineId),
    foreignKey({
      name: 'dp_order_fulfillments_order_domain_fk',
      columns: [table.tenantId, table.orderId, table.businessDomain],
      foreignColumns: [orders.tenantId, orders.id, orders.businessDomain],
    }),
    foreignKey({
      name: 'dp_order_fulfillments_order_customer_fk',
      columns: [table.tenantId, table.orderId, table.customerId],
      foreignColumns: [orders.tenantId, orders.id, orders.customerId],
    }),
    foreignKey({
      name: 'dp_order_fulfillments_line_fk',
      columns: [table.tenantId, table.orderLineId],
      foreignColumns: [dpOrderLines.tenantId, dpOrderLines.id],
    }),
    foreignKey({
      name: 'dp_order_fulfillments_payment_fk',
      columns: [table.tenantId, table.paymentId],
      foreignColumns: [payments.tenantId, payments.id],
    }),
    check('dp_order_fulfillments_domain_check', sql`business_domain = 'DIGITAL'`),
    check('dp_order_fulfillments_state_check', enumCheck('state', states)),
    pgPolicy(TENANT_POLICY, {
      using: sql.raw(TENANT_POLICY_PREDICATE),
      withCheck: sql.raw(TENANT_POLICY_PREDICATE),
    }),
    pgPolicy('nexa_dp_fulfillment_insert', {
      as: 'restrictive',
      for: 'insert',
      withCheck: system,
    }),
    pgPolicy('nexa_dp_fulfillment_update', {
      as: 'restrictive',
      for: 'update',
      using: system,
      withCheck: system,
    }),
    pgPolicy('nexa_dp_fulfillment_delete', {
      as: 'restrictive',
      for: 'delete',
      using: system,
    }),
  ],
).enableRLS();

/**
 * A customer asking for their money back on a paid digital order. It moves no money: accepting it
 * starts the refund its payment method has, and declining it says why.
 */
export const dpRefundRequests = pgTable(
  'dp_refund_requests',
  {
    tenantId: uuid('tenant_id').notNull(),
    id: uuid('id').notNull(),
    orderId: uuid('order_id').notNull(),
    customerId: uuid('customer_id').notNull(),
    reason: text('reason').notNull(),
    state: text('state', { enum: DIGITAL_REFUND_REQUEST_STATES }).notNull().default('REQUESTED'),
    decidedByAdminId: uuid('decided_by_admin_id'),
    decidedAt: timestamptz('decided_at'),
    /** Shown to the customer when the request is declined. */
    decisionNote: text('decision_note'),
    createdAt: timestamptz('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.id] }),
    foreignKey({
      name: 'dp_refund_requests_order_fk',
      columns: [table.tenantId, table.orderId, table.customerId],
      foreignColumns: [orders.tenantId, orders.id, orders.customerId],
    }),
    foreignKey({
      name: 'dp_refund_requests_admin_fk',
      columns: [table.tenantId, table.decidedByAdminId],
      foreignColumns: [admins.tenantId, admins.id],
    }),
    uniqueIndex('dp_refund_requests_one_open')
      .on(table.tenantId, table.orderId)
      .where(sql`state = 'REQUESTED'`),
    index('dp_refund_requests_order_idx').on(table.tenantId, table.orderId, table.createdAt),
    check('dp_refund_requests_state_check', enumCheck('state', DIGITAL_REFUND_REQUEST_STATES)),
    check(
      'dp_refund_requests_shape_check',
      sql`char_length(btrim(reason)) BETWEEN 3 AND 500
          AND (state = 'REQUESTED') = (decided_at IS NULL)
          AND (decided_at IS NULL) = (decided_by_admin_id IS NULL)
          AND (decision_note IS NULL OR (decided_at IS NOT NULL AND char_length(btrim(decision_note)) BETWEEN 1 AND 500))`,
    ),
    pgPolicy(TENANT_POLICY, {
      using: sql.raw(TENANT_POLICY_PREDICATE),
      withCheck: sql.raw(TENANT_POLICY_PREDICATE),
    }),
  ],
).enableRLS();
