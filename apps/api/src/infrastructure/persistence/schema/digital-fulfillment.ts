import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  pgPolicy,
  pgTable,
  primaryKey,
  text,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { TENANT_POLICY, TENANT_POLICY_PREDICATE } from '../row-level-security.js';
import { enumCheck, timestamptz } from './_shared.js';
import { dpOrderLines } from './digital-products.js';
import { orders } from './orders.js';
import { payments } from './payments.js';

const states = ['DELIVERED', 'REFUND_REQUESTED'] as const;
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
