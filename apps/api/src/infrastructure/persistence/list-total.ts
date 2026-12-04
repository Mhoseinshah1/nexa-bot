import { createHash } from 'node:crypto';
import { count, sql, type SQL } from 'drizzle-orm';
import { PgDialect, type PgTable } from 'drizzle-orm/pg-core';
import type { ListTotal, TenantContext } from '@nexa/contracts';
import type { Database } from './database.js';
import { withDatabaseScope } from './database-scope.js';

export const LIST_TOTAL_TIMEOUT_MS = 1_500;
const CACHE_TTL_MS = 60_000;
const FAILURE_TTL_MS = 5_000;
const MAX_CACHED_TOTALS = 512;
const MAX_CONCURRENT_COUNTS = 2;

interface CountState {
  readonly cached: Map<string, { readonly result: ListTotal | null; readonly expires: number }>;
  readonly pending: Map<string, Promise<ListTotal | null>>;
}

const states = new WeakMap<Database, CountState>();
const dialect = new PgDialect();

function poolSaturated(db: Database): boolean {
  const pool = (db as unknown as { $client?: { idleCount?: number; waitingCount?: number } })
    .$client;
  return pool?.idleCount === 0 && (pool.waitingCount ?? 0) > 0;
}

/** Exact count of the tenant's filters. A cold count may be omitted under load. */
export async function listTotal(
  db: Database,
  scope: TenantContext,
  table: PgTable,
  where: SQL,
): Promise<ListTotal | null> {
  const { sql: statement, params } = dialect.sqlToQuery(
    sql`SELECT count(*) FROM ${table} WHERE ${where}`,
  );
  const key = createHash('sha256')
    .update(JSON.stringify([scope.tenantId, statement, params]))
    .digest('hex');
  let state = states.get(db);
  if (state === undefined) {
    state = { cached: new Map(), pending: new Map() };
    states.set(db, state);
  }
  const cached = state.cached.get(key);
  if (cached !== undefined) {
    state.cached.delete(key);
    if (cached.expires > performance.now()) {
      state.cached.set(key, cached);
      return cached.result;
    }
  }
  const pending = state.pending.get(key);
  if (pending !== undefined) return pending;
  if (state.pending.size >= MAX_CONCURRENT_COUNTS || poolSaturated(db)) return null;

  const run = countWithin(db, scope, table, where);
  state.pending.set(key, run);
  try {
    const result = await run;
    state.cached.set(key, {
      result,
      expires: performance.now() + (result === null ? FAILURE_TTL_MS : CACHE_TTL_MS),
    });
    if (state.cached.size > MAX_CACHED_TOTALS) {
      const oldest = state.cached.keys().next();
      if (!oldest.done) state.cached.delete(oldest.value);
    }
    return result;
  } finally {
    state.pending.delete(key);
  }
}

async function countWithin(
  db: Database,
  scope: TenantContext,
  table: PgTable,
  where: SQL,
): Promise<ListTotal | null> {
  const deadline = performance.now() + LIST_TOTAL_TIMEOUT_MS;
  try {
    return await withDatabaseScope(scope, () =>
      db.transaction(async (tx) => {
        const remaining = Math.ceil(deadline - performance.now());
        if (remaining <= 0) return null;
        await tx.execute(sql`SET LOCAL statement_timeout = ${sql.raw(String(remaining))}`);
        await tx.execute(sql`SET LOCAL lock_timeout = 100`);
        await tx.execute(sql`SET LOCAL max_parallel_workers_per_gather = 0`);
        const [row] = await tx.select({ n: count() }).from(table).where(where);
        return row === undefined ? null : { value: row.n, estimated: false };
      }),
    );
  } catch {
    return null;
  }
}
