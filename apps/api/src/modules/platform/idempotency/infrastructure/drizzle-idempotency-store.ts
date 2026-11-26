import { createHash } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import {
  errors,
  PLATFORM_ERROR_CODES,
  type IdGenerator,
  type IdempotencyNamespace,
  type IdempotencyRecord,
  type IdempotencyStore,
  type ScopeContext,
} from '@nexa/contracts';
import type { Database } from '../../../../infrastructure/persistence/database.js';
import { requestIdempotency } from '../../../../infrastructure/persistence/schema.js';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import { scopeRef, scopeTenantId } from '../../../../infrastructure/persistence/unit-of-work.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';

/**
 * Durable idempotency.
 *
 * Telegram retries webhooks, BullMQ redelivers jobs, and payment gateways
 * double-post callbacks. Every command that changes state carries a key; a
 * replay returns the first result instead of doing the work twice.
 *
 * A key reused with a DIFFERENT payload is rejected rather than treated as a
 * replay. That combination is always a caller bug, and silently returning the
 * old result would hide it — the legacy system has no idempotency, no payment
 * record and no dedupe anywhere, which is why a duplicate callback there is
 * indistinguishable from a second purchase.
 */
export function hashRequest(payload: unknown): string {
  return createHash('sha256').update(stableStringify(payload)).digest('hex');
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`;
}

/** Records per INSERT: 6 parameters a row. */
const IDEMPOTENCY_INSERT_CHUNK = 5000;
/** Keys per `IN (…)` read. */
const IDEMPOTENCY_READ_CHUNK = 10_000;

@ScopeBound()
export class DrizzleIdempotencyStore implements IdempotencyStore {
  constructor(
    private readonly db: Database,
    private readonly ids: IdGenerator,
  ) {}

  async find<TResult>(
    scope: ScopeContext,
    namespace: IdempotencyNamespace,
    key: string,
    requestHash: string,
    tx?: unknown,
  ): Promise<IdempotencyRecord<TResult> | null> {
    const executor = (tx as TransactionScope | undefined)?.tx ?? this.db;
    const [row] = await executor
      .select()
      .from(requestIdempotency)
      .where(
        and(
          eq(requestIdempotency.scopeRef, scopeRef(scope, namespace)),
          eq(requestIdempotency.key, key),
        ),
      )
      .limit(1);

    if (!row) return null;

    if (row.requestHash !== requestHash) {
      throw errors.conflict(
        PLATFORM_ERROR_CODES.IDEMPOTENCY_PAYLOAD_MISMATCH,
        `Idempotency key "${key}" was already used with a different request payload. ` +
          'Reusing a key for different input is a bug, not a retry.',
        { key },
      );
    }

    return {
      key: row.key,
      requestHash: row.requestHash,
      result: row.result as TResult,
      createdAt: row.createdAt,
    };
  }

  /**
   * `find` for many keys of one namespace in one read. A key used with a DIFFERENT request
   * payload is answered `'PAYLOAD_MISMATCH'` instead of thrown — the bulk caller decides per
   * key what `find`'s CONFLICT would have meant; a key never used is not in the map.
   */
  async findMany<TResult>(
    scope: ScopeContext,
    namespace: IdempotencyNamespace,
    requests: readonly { readonly key: string; readonly requestHash: string }[],
  ): Promise<ReadonlyMap<string, IdempotencyRecord<TResult> | 'PAYLOAD_MISMATCH'>> {
    const ref = scopeRef(scope, namespace);
    const wanted = new Map(requests.map((r) => [r.key, r.requestHash]));
    const out = new Map<string, IdempotencyRecord<TResult> | 'PAYLOAD_MISMATCH'>();
    const keys = [...wanted.keys()];
    for (let i = 0; i < keys.length; i += IDEMPOTENCY_READ_CHUNK) {
      const rows = await this.db
        .select()
        .from(requestIdempotency)
        .where(
          and(
            eq(requestIdempotency.scopeRef, ref),
            inArray(requestIdempotency.key, keys.slice(i, i + IDEMPOTENCY_READ_CHUNK)),
          ),
        );
      for (const row of rows) {
        out.set(
          row.key,
          row.requestHash !== wanted.get(row.key)
            ? 'PAYLOAD_MISMATCH'
            : {
                key: row.key,
                requestHash: row.requestHash,
                result: row.result as TResult,
                createdAt: row.createdAt,
              },
        );
      }
    }
    return out;
  }

  /**
   * `remember` for many keys of one namespace (each named once), in multi-row inserts. The
   * answer is the set of keys THIS call stored; a key missing from it already had a record
   * (`remember`'s FALSE).
   */
  async rememberMany<TResult>(
    scope: ScopeContext,
    namespace: IdempotencyNamespace,
    entries: readonly {
      readonly key: string;
      readonly requestHash: string;
      readonly result: TResult;
    }[],
    tx?: unknown,
  ): Promise<ReadonlySet<string>> {
    const executor = (tx as TransactionScope | undefined)?.tx ?? this.db;
    const ref = scopeRef(scope, namespace);
    const tenantId = scopeTenantId(scope);
    const stored = new Set<string>();
    for (let i = 0; i < entries.length; i += IDEMPOTENCY_INSERT_CHUNK) {
      const rows = await executor
        .insert(requestIdempotency)
        .values(
          entries.slice(i, i + IDEMPOTENCY_INSERT_CHUNK).map((entry) => ({
            id: this.ids.uuid(),
            scopeRef: ref,
            tenantId,
            key: entry.key,
            requestHash: entry.requestHash,
            result: entry.result as Record<string, unknown>,
          })),
        )
        .onConflictDoNothing()
        .returning({ key: requestIdempotency.key });
      for (const row of rows) stored.add(row.key);
    }
    return stored;
  }

  async remember<TResult>(
    scope: ScopeContext,
    namespace: IdempotencyNamespace,
    key: string,
    requestHash: string,
    result: TResult,
    tx?: unknown,
  ): Promise<boolean> {
    const executor = (tx as TransactionScope | undefined)?.tx ?? this.db;

    // `RETURNING` is what makes the conflict observable. `onConflictDoNothing`
    // alone reports the same silence for "stored" and "somebody else already
    // had this key", and the second is a concurrent duplicate the caller has to
    // abandon — its `find` ran before the other request committed, so it saw
    // nothing and did the work too.
    const stored = await executor
      .insert(requestIdempotency)
      .values({
        id: this.ids.uuid(),
        scopeRef: scopeRef(scope, namespace),
        tenantId: scopeTenantId(scope),
        key,
        requestHash,
        result: result as Record<string, unknown>,
      })
      .onConflictDoNothing()
      .returning({ id: requestIdempotency.id });

    return stored.length > 0;
  }
}
