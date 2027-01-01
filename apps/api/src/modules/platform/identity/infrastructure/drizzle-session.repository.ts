import { and, desc, eq, gt, isNull, ne, sql } from 'drizzle-orm';
import {
  asId,
  type AdminId,
  type AdminSession,
  type AdminSessionId,
  type ScopeContext,
} from '@nexa/contracts';
import type { Database, Executor } from '../../../../infrastructure/persistence/database.js';
import { adminSessions } from '../../../../infrastructure/persistence/schema.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import type { SessionRepository, StoredAdminSession } from '../application/ports.js';
import {
  ScopeBound,
  withSystemScope,
} from '../../../../infrastructure/persistence/database-scope.js';

type SessionRow = typeof adminSessions.$inferSelect;

function toStored(row: SessionRow): StoredAdminSession {
  return {
    ...toSession(row),
    impersonation:
      row.impersonatedByAdminId === null || row.impersonationHostingSessionId === null
        ? null
        : {
            byAdminId: row.impersonatedByAdminId,
            hostingSessionId: row.impersonationHostingSessionId,
          },
  };
}

function toSession(row: SessionRow): AdminSession {
  return {
    id: asId<'AdminSessionId'>(row.id),
    tenantId: asId<'TenantId'>(row.tenantId),
    adminId: asId<'AdminId'>(row.adminId),
    issuedAt: row.issuedAt,
    expiresAt: row.expiresAt,
    lastSeenAt: row.lastSeenAt,
    revokedAt: row.revokedAt,
  };
}

function executorOf(db: Database, tx?: unknown): Executor {
  return (tx as TransactionScope | undefined)?.tx ?? db;
}

@ScopeBound()
export class DrizzleSessionRepository implements SessionRepository {
  constructor(private readonly db: Database) {}

  async create(
    scope: ScopeContext,
    session: {
      readonly id: AdminSessionId;
      readonly adminId: AdminId;
      readonly tokenHash: string;
      readonly issuedAt: Date;
      readonly expiresAt: Date;
      readonly ip: string | null;
      readonly userAgent: string | null;
      readonly impersonation?: { readonly byAdminId: string; readonly hostingSessionId: string };
    },
    tx?: unknown,
  ): Promise<void> {
    const tenantId = requireTenantId(scope);
    await executorOf(this.db, tx)
      .insert(adminSessions)
      .values({
        id: session.id,
        tenantId,
        adminId: session.adminId,
        tokenHash: session.tokenHash,
        issuedAt: session.issuedAt,
        expiresAt: session.expiresAt,
        lastSeenAt: session.issuedAt,
        ip: session.ip,
        userAgent: session.userAgent,
        impersonatedByAdminId: session.impersonation?.byAdminId ?? null,
        impersonationHostingSessionId: session.impersonation?.hostingSessionId ?? null,
      });
  }

  /**
   * The one deliberately unscoped read in the module.
   *
   * A token is presented before any tenant is known — the tenant is the RESULT
   * of this lookup, not an input to it. It is safe because the lookup key is a
   * 256-bit random value's hash: it cannot be guessed, enumerated or derived
   * from anything a caller knows. Every call made after this one is scoped to
   * the tenant it returns.
   */
  async findByTokenHash(tokenHash: string): Promise<StoredAdminSession | null> {
    // The system path, by name (ADR-0037): no tenant is bound yet, by definition.
    const [row] = await withSystemScope('admin session lookup by token hash', () =>
      this.db.select().from(adminSessions).where(eq(adminSessions.tokenHash, tokenHash)).limit(1),
    );
    return row ? toStored(row) : null;
  }

  async isLive(scope: ScopeContext, id: AdminSessionId, now: Date, tx?: unknown): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const [row] = await executorOf(this.db, tx)
      .select({ id: adminSessions.id })
      .from(adminSessions)
      .where(
        and(
          eq(adminSessions.tenantId, tenantId),
          eq(adminSessions.id, id),
          isNull(adminSessions.revokedAt),
          gt(adminSessions.expiresAt, now),
        ),
      )
      .limit(1)
      // FOR UPDATE, not a plain read. Without it this closes the window before
      // the check and leaves the one after it: a logout starting once this
      // query returned could commit on its own connection while the mutation
      // was still working, and the write would land after the revocation. The
      // lock makes the logout wait for this transaction, so either it gets
      // there first and this finds nothing, or the write it is racing has
      // already committed.
      .for('update');
    return row !== undefined;
  }

  async touch(id: AdminSessionId, now: Date): Promise<void> {
    // Never backwards, for the same reason `recordLogin` is not: each request
    // captures `now` before its reads, so two overlapping requests on one
    // session can reach this write in the opposite order to the one they
    // started in, and the slower earlier one would replace a newer value.
    await this.db
      .update(adminSessions)
      .set({ lastSeenAt: sql`GREATEST(${adminSessions.lastSeenAt}, ${now})` })
      // Preserve every newer instant, even a single millisecond. Equal and
      // out-of-order concurrent reads need no new tuple or index maintenance.
      .where(and(eq(adminSessions.id, id), sql`${adminSessions.lastSeenAt} < ${now}`));
  }

  async listForAdmin(
    scope: ScopeContext,
    adminId: AdminId,
    now: Date,
    limit: number,
    tx?: unknown,
  ): Promise<
    readonly {
      readonly id: AdminSessionId;
      readonly issuedAt: Date;
      readonly expiresAt: Date;
      readonly lastSeenAt: Date;
      readonly ip: string | null;
      readonly userAgent: string | null;
    }[]
  > {
    /*
     * The projection names its columns, and `token_hash` is not among them.
     *
     * `toSession` above already drops it, but this read does not go through
     * `toSession` and a `select()` with no argument would have carried it out of
     * the repository. The port's docblock says why that matters; this is where it
     * is true.
     *
     * LIVE only, decided in the WHERE and not by the caller: unrevoked and not yet
     * expired. Newest first, then bounded — an operator looking at "who is logged
     * in" wants the current ones, and the opposite order on an account with a long
     * history returns a page of dead rows.
     */
    const rows = await executorOf(this.db, tx)
      .select({
        id: adminSessions.id,
        issuedAt: adminSessions.issuedAt,
        expiresAt: adminSessions.expiresAt,
        lastSeenAt: adminSessions.lastSeenAt,
        ip: adminSessions.ip,
        userAgent: adminSessions.userAgent,
      })
      .from(adminSessions)
      .where(
        and(
          eq(adminSessions.tenantId, requireTenantId(scope)),
          eq(adminSessions.adminId, adminId),
          isNull(adminSessions.revokedAt),
          gt(adminSessions.expiresAt, now),
        ),
      )
      .orderBy(desc(adminSessions.lastSeenAt), desc(adminSessions.id))
      .limit(limit);
    return rows.map((row) => ({ ...row, id: asId<'AdminSessionId'>(row.id) }));
  }

  async revoke(id: AdminSessionId, now: Date, reason: string, tx?: unknown): Promise<void> {
    // Only an unrevoked session is revoked, so the original revocation time and
    // reason survive a second logout rather than being overwritten.
    await executorOf(this.db, tx)
      .update(adminSessions)
      .set({ revokedAt: now, revokedReason: reason })
      .where(and(eq(adminSessions.id, id), isNull(adminSessions.revokedAt)));
  }

  async revokeOwn(
    scope: ScopeContext,
    adminId: AdminId,
    id: AdminSessionId,
    now: Date,
    reason: string,
    tx?: unknown,
  ): Promise<'REVOKED' | 'ALREADY_ENDED' | 'NOT_FOUND'> {
    const tenantId = requireTenantId(scope);
    const executor = executorOf(this.db, tx);
    const ended = await executor
      .update(adminSessions)
      .set({ revokedAt: now, revokedReason: reason })
      .where(
        and(
          eq(adminSessions.tenantId, tenantId),
          eq(adminSessions.adminId, adminId),
          eq(adminSessions.id, id),
          isNull(adminSessions.revokedAt),
          gt(adminSessions.expiresAt, now),
        ),
      )
      .returning({ id: adminSessions.id });
    if (ended.length > 0) return 'REVOKED';
    // Owner-scoped in the predicate, so another administrator's session is NOT_FOUND —
    // the same answer as an id that never existed.
    const [mine] = await executor
      .select({ id: adminSessions.id })
      .from(adminSessions)
      .where(
        and(
          eq(adminSessions.tenantId, tenantId),
          eq(adminSessions.adminId, adminId),
          eq(adminSessions.id, id),
        ),
      )
      .limit(1);
    return mine === undefined ? 'NOT_FOUND' : 'ALREADY_ENDED';
  }

  async revokeOthersForAdmin(
    scope: ScopeContext,
    adminId: AdminId,
    keep: AdminSessionId,
    now: Date,
    reason: string,
    tx?: unknown,
  ): Promise<number> {
    // Live ones only, for the count's sake — the reasoning on `revokeAllForAdmin`.
    const rows = await executorOf(this.db, tx)
      .update(adminSessions)
      .set({ revokedAt: now, revokedReason: reason })
      .where(
        and(
          eq(adminSessions.tenantId, requireTenantId(scope)),
          eq(adminSessions.adminId, adminId),
          ne(adminSessions.id, keep),
          isNull(adminSessions.revokedAt),
          gt(adminSessions.expiresAt, now),
        ),
      )
      .returning({ id: adminSessions.id });
    return rows.length;
  }

  async revokeAllForAdmin(
    scope: ScopeContext,
    adminId: AdminId,
    now: Date,
    reason: string,
    tx?: unknown,
  ): Promise<number> {
    const tenantId = requireTenantId(scope);
    const rows = await executorOf(this.db, tx)
      .update(adminSessions)
      .set({ revokedAt: now, revokedReason: reason })
      .where(
        and(
          eq(adminSessions.tenantId, tenantId),
          eq(adminSessions.adminId, adminId),
          isNull(adminSessions.revokedAt),
          /*
           * Expired rows are NOT revoked, and the count is the reason.
           *
           * Sessions are retained after they expire, so an account can hold
           * dozens of rows that are unrevoked and long dead. Revoking those
           * changes nothing — an expired session is already not a session —
           * but it made the RETURNED COUNT include them, and that count is
           * what a reset and a revocation report to an operator asking "is
           * that person still signed in". `listForAdmin` above filters on the
           * same expiry, so the two disagreed on one screen: a panel showing
           * no live sessions, above a message claiming three were ended.
           *
           * The predicate here is what makes the number true. The bookkeeping
           * it gives up — a `revoked_reason` stamped on rows that expired on
           * their own — is not a fact anybody reads, and it would be a false
           * one: they were not revoked, they ran out.
           */
          gt(adminSessions.expiresAt, now),
        ),
      )
      .returning({ id: adminSessions.id });
    return rows.length;
  }

  /**
   * Removes sessions that expired long enough ago to have no forensic value.
   *
   * Keyed on `expires_at` alone, which collects revoked sessions too: revoking
   * sets `revoked_at` and leaves the original expiry, so a revoked row becomes
   * eligible on the same schedule as one that simply ran out. Deliberately not
   * "revoked and old enough" as a second branch — one condition that provably
   * covers both is worth more here than collecting revoked rows sooner.
   *
   * Bounded, because the caller drains in batches: an unbounded DELETE on a
   * table an attacker can grow is one long statement holding one connection.
   */
  async purgeExpiredBefore(cutoff: Date, limit: number): Promise<number> {
    const rows = await this.db
      .delete(adminSessions)
      .where(
        sql`ctid IN (
          SELECT ctid FROM ${adminSessions}
          WHERE ${adminSessions.expiresAt} < ${cutoff}
          LIMIT ${limit}
        )`,
      )
      .returning({ id: adminSessions.id });
    return rows.length;
  }
}
