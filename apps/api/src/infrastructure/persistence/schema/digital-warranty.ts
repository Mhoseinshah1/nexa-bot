import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  pgPolicy,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { TENANT_POLICY, TENANT_POLICY_PREDICATE } from '../row-level-security.js';
import { enumCheck, timestamptz } from './_shared.js';
import { dpOrderLines } from './digital-products.js';

const states = ['SUBMITTED'] as const;

export const dpWarrantyClaims = pgTable(
  'dp_warranty_claims',
  {
    tenantId: uuid('tenant_id').notNull(),
    id: uuid('id').notNull(),
    orderLineId: uuid('order_line_id').notNull(),
    state: text('state', { enum: states }).notNull(),
    submittedAt: timestamptz('submitted_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.id] }),
    foreignKey({
      name: 'dp_warranty_claims_line_fk',
      columns: [table.tenantId, table.orderLineId],
      foreignColumns: [dpOrderLines.tenantId, dpOrderLines.id],
    }),
    uniqueIndex('dp_warranty_claims_open_line_key')
      .on(table.tenantId, table.orderLineId)
      .where(sql`state = 'SUBMITTED'`),
    check('dp_warranty_claims_state_check', enumCheck('state', states)),
    pgPolicy(TENANT_POLICY, {
      using: sql.raw(TENANT_POLICY_PREDICATE),
      withCheck: sql.raw(TENANT_POLICY_PREDICATE),
    }),
  ],
).enableRLS();
