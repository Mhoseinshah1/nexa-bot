import {
  CURRENCY_CODES,
  EXPENSE_CATEGORIES,
  EXPENSE_SCOPES,
  type CurrencyCode,
  type ExpenseCategory,
  type ExpenseScope,
} from '@nexa/contracts';
import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  foreignKey,
  index,
  pgPolicy,
  pgTable,
  primaryKey,
  text,
  uuid,
} from 'drizzle-orm/pg-core';
import { TENANT_POLICY, TENANT_POLICY_PREDICATE } from '../row-level-security.js';
import { enumCheck, timestamptz } from './_shared.js';
import { admins } from './identity.js';
import { tenants } from './tenancy.js';

/**
 * A running cost the owner recorded: a server's rent, an advert, a salary. A row's amount, date and
 * words are never changed; a wrong one is voided with a reason and recorded again.
 */
export const operatingExpenses = pgTable(
  'operating_expenses',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    id: uuid('id').notNull(),
    title: text('title').notNull(),
    category: text('category').$type<ExpenseCategory>().notNull(),
    scope: text('scope').$type<ExpenseScope>().notNull(),
    amount: bigint('amount', { mode: 'bigint' }).notNull(),
    currency: text('currency').$type<CurrencyCode>().notNull(),
    /** The start of the shop-local day it belongs to. */
    incurredAt: timestamptz('incurred_at').notNull(),
    recordedAt: timestamptz('recorded_at').notNull(),
    recordedByAdminId: uuid('recorded_by_admin_id').notNull(),
    voidedAt: timestamptz('voided_at'),
    voidedByAdminId: uuid('voided_by_admin_id'),
    voidReason: text('void_reason'),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.id] }),
    index('operating_expenses_incurred_idx').on(table.tenantId, table.incurredAt, table.id),
    foreignKey({
      name: 'operating_expenses_recorded_admin_fk',
      columns: [table.tenantId, table.recordedByAdminId],
      foreignColumns: [admins.tenantId, admins.id],
    }),
    foreignKey({
      name: 'operating_expenses_voided_admin_fk',
      columns: [table.tenantId, table.voidedByAdminId],
      foreignColumns: [admins.tenantId, admins.id],
    }),
    check('operating_expenses_category_check', enumCheck('category', EXPENSE_CATEGORIES)),
    check('operating_expenses_scope_check', enumCheck('scope', EXPENSE_SCOPES)),
    check('operating_expenses_currency_check', enumCheck('currency', CURRENCY_CODES)),
    check(
      'operating_expenses_shape_check',
      sql`amount > 0 AND char_length(btrim(title)) BETWEEN 2 AND 120
          AND (voided_at IS NULL) = (void_reason IS NULL)
          AND (voided_at IS NULL) = (voided_by_admin_id IS NULL)`,
    ),
    pgPolicy(TENANT_POLICY, {
      using: sql.raw(TENANT_POLICY_PREDICATE),
      withCheck: sql.raw(TENANT_POLICY_PREDICATE),
    }),
  ],
).enableRLS();
