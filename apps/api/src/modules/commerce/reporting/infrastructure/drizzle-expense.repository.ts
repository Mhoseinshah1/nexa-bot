import { sql, type SQL } from 'drizzle-orm';
import type {
  CurrencyCode,
  Expense,
  ExpenseCategory,
  ExpenseScope,
  TenantContext,
} from '@nexa/contracts';
import type { Database, Executor } from '../../../../infrastructure/persistence/database.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';
import { escapeLike } from '../../../../infrastructure/persistence/list-search.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import type { ExpenseRepository, ExpenseRow, Window } from '../application/ports.js';

interface Row {
  readonly id: string;
  readonly title: string;
  readonly category: ExpenseCategory;
  readonly scope: ExpenseScope;
  readonly amount: string;
  readonly currency: CurrencyCode;
  readonly incurred_at: string;
  readonly recorded_at: string;
  readonly recorded_by: string | null;
  readonly voided_at: string | null;
  readonly voided_by: string | null;
  readonly void_reason: string | null;
  readonly position: string;
}
const instant = (value: string) => new Date(value).toISOString();
const COLUMNS = sql`x.id, x.title, x.category, x.scope, x.amount::text AS amount, x.currency,
  x.incurred_at, x.recorded_at, x.voided_at, x.void_reason,
  (SELECT a.username FROM admins a
    WHERE a.tenant_id = x.tenant_id AND a.id = x.recorded_by_admin_id) AS recorded_by,
  (SELECT a.username FROM admins a
    WHERE a.tenant_id = x.tenant_id AND a.id = x.voided_by_admin_id) AS voided_by,
  to_char(x.incurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
    || '|' || x.id AS position`;

function toExpense(row: Row): Expense {
  return {
    id: row.id,
    title: row.title,
    category: row.category,
    scope: row.scope,
    amountMinor: row.amount,
    currency: row.currency,
    incurredAt: instant(row.incurred_at),
    recordedAt: instant(row.recorded_at),
    recordedBy: row.recorded_by,
    voided:
      row.voided_at === null || row.void_reason === null
        ? null
        : { at: instant(row.voided_at), by: row.voided_by, reason: row.void_reason },
  };
}

@ScopeBound()
export class DrizzleExpenseRepository implements ExpenseRepository {
  constructor(private readonly db: Database) {}

  private async rows<T>(executor: Executor, query: SQL): Promise<readonly T[]> {
    return (await executor.execute(query)).rows as unknown as readonly T[];
  }

  async page(
    scope: TenantContext,
    window: Window,
    filter: {
      readonly category?: ExpenseCategory | undefined;
      readonly search?: string | undefined;
      readonly after: { readonly at: string; readonly id: string } | null;
    },
    limit: number,
  ): Promise<readonly ExpenseRow[]> {
    const found = await this.rows<Row>(
      this.db,
      sql`SELECT ${COLUMNS} FROM operating_expenses x
           WHERE x.tenant_id = ${requireTenantId(scope)}
             AND x.incurred_at >= ${window.from} AND x.incurred_at < ${window.to}
             ${filter.category === undefined ? sql`` : sql`AND x.category = ${filter.category}`}
             ${
               filter.search === undefined
                 ? sql``
                 : sql`AND x.title ILIKE ${`%${escapeLike(filter.search)}%`}`
             }
             ${
               filter.after === null
                 ? sql``
                 : sql`AND (x.incurred_at, x.id) < (${filter.after.at}::timestamptz, ${filter.after.id}::uuid)`
             }
           ORDER BY x.incurred_at DESC, x.id DESC LIMIT ${limit}`,
    );
    return found.map((row) => ({ expense: toExpense(row), cursor: row.position }));
  }

  async totals(scope: TenantContext, window: Window) {
    const found = await this.rows<{
      currency: CurrencyCode;
      category: ExpenseCategory;
      n: number;
      amount: string;
    }>(
      this.db,
      sql`SELECT currency, category, count(*)::int AS n, sum(amount)::text AS amount
            FROM operating_expenses
           WHERE tenant_id = ${requireTenantId(scope)} AND voided_at IS NULL
             AND incurred_at >= ${window.from} AND incurred_at < ${window.to}
           GROUP BY 1, 2 ORDER BY 1, sum(amount) DESC, 2`,
    );
    return found.map(({ n, amount, ...row }) => ({ ...row, count: n, amount: BigInt(amount) }));
  }

  async insert(
    scope: TenantContext,
    input: {
      readonly id: string;
      readonly title: string;
      readonly category: ExpenseCategory;
      readonly scope: ExpenseScope;
      readonly amount: bigint;
      readonly currency: CurrencyCode;
      readonly incurredAt: Date;
      readonly adminId: string;
      readonly at: Date;
    },
    { tx }: TransactionScope,
  ): Promise<void> {
    await tx.execute(sql`INSERT INTO operating_expenses
      (tenant_id, id, title, category, scope, amount, currency, incurred_at, recorded_at,
       recorded_by_admin_id)
      VALUES (${requireTenantId(scope)}, ${input.id}, ${input.title}, ${input.category},
              ${input.scope}, ${input.amount}, ${input.currency}, ${input.incurredAt}, ${input.at},
              ${input.adminId})`);
  }

  async void(
    scope: TenantContext,
    input: { id: string; reason: string; adminId: string; at: Date },
    { tx }: TransactionScope,
  ): Promise<'VOIDED' | 'ALREADY' | 'ABSENT'> {
    const tenantId = requireTenantId(scope);
    const moved = await this.rows(
      tx,
      sql`UPDATE operating_expenses
             SET voided_at = ${input.at}, voided_by_admin_id = ${input.adminId},
                 void_reason = ${input.reason}
           WHERE tenant_id = ${tenantId} AND id = ${input.id} AND voided_at IS NULL
           RETURNING id`,
    );
    if (moved.length > 0) return 'VOIDED';
    const found = await this.rows(
      tx,
      sql`SELECT id FROM operating_expenses WHERE tenant_id = ${tenantId} AND id = ${input.id}`,
    );
    return found.length > 0 ? 'ALREADY' : 'ABSENT';
  }
}
