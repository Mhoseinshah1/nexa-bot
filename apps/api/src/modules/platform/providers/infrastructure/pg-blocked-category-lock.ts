import { Client } from 'pg';

const BLOCKED_CATEGORIES_LOCK_CLASS = 0x4243;
const BLOCKED_CATEGORY_ALIAS_LOCK_CLASS = 0x4241;
export const RICKPANEL_LOCK_APPLICATION_NAME = 'nexa-rickpanel-restriction-lock';
export const RICKPANEL_LOCK_CONNECTION_LIMIT = 4;
const SESSION_TIMEOUT_MS = 3_000;

/**
 * Bound dedicated sessions per process and serialize replacement writes across replicas.
 * A session lock does not expire while a provider request is in flight.
 */
export class PgBlockedCategoryLock {
  private active = 0;

  constructor(
    private readonly databaseUrl: string,
    private readonly limit = RICKPANEL_LOCK_CONNECTION_LIMIT,
  ) {}

  async run<T>(
    upstreamBaseUrl: string,
    subject: { readonly kind: 'user' | 'admin'; readonly username: string },
    work: (holdsLock: () => Promise<boolean>) => Promise<T>,
  ): Promise<T | null> {
    if (this.active >= this.limit) return null;
    this.active += 1;
    try {
      const url = new URL(upstreamBaseUrl);
      const alias = JSON.stringify([subject.kind, subject.username]);
      const identity = JSON.stringify([
        url.origin,
        url.pathname.replace(/\/+$/, ''),
        subject.kind,
        subject.username,
      ]);
      return await this.withConnection(alias, identity, work);
    } finally {
      this.active -= 1;
    }
  }

  private async withConnection<T>(
    alias: string,
    identity: string,
    work: (holdsLock: () => Promise<boolean>) => Promise<T>,
  ): Promise<T | null> {
    const client = new Client({
      connectionString: this.databaseUrl,
      application_name: RICKPANEL_LOCK_APPLICATION_NAME,
      keepAlive: true,
      connectionTimeoutMillis: SESSION_TIMEOUT_MS,
      query_timeout: SESSION_TIMEOUT_MS,
    });
    let lost = false;
    const markLost = () => {
      lost = true;
    };
    client.on('error', markLost);
    client.on('end', markLost);
    const holdsLock = async () => {
      if (lost) return false;
      try {
        // Check both locks on this backend. A successful SELECT alone does not prove
        // ownership, for example behind a transaction-pooling proxy.
        const result = await client.query<{ held: number }>(
          `SELECT count(*)::int AS held FROM pg_locks
             WHERE pid = pg_backend_pid() AND locktype = 'advisory' AND granted AND objsubid = 2
               AND ((classid = $1::oid AND objid = hashtext($2)::oid)
                 OR (classid = $3::oid AND objid = hashtext($4)::oid))`,
          [BLOCKED_CATEGORY_ALIAS_LOCK_CLASS, alias, BLOCKED_CATEGORIES_LOCK_CLASS, identity],
        );
        if (result.rows[0]?.held !== 2) markLost();
      } catch {
        markLost();
      }
      return !lost;
    };
    try {
      try {
        await client.connect();
        // Serialize the same account name across DNS aliases as well as each panel URL.
        for (const [lockClass, key] of [
          [BLOCKED_CATEGORY_ALIAS_LOCK_CLASS, alias],
          [BLOCKED_CATEGORIES_LOCK_CLASS, identity],
        ]) {
          const result = await client.query<{ locked: boolean }>(
            'SELECT pg_try_advisory_lock($1::integer, hashtext($2)) AS locked',
            [lockClass, key],
          );
          if (result.rows[0]?.locked !== true || lost) return null;
        }
      } catch {
        return null;
      }
      if (!(await holdsLock())) return null;
      return await work(holdsLock);
    } finally {
      // A half-open peer must not hold the permit waiting for a graceful shutdown.
      let deadline: ReturnType<typeof setTimeout> | undefined;
      const forceDisconnect = new Promise<void>((resolve) => {
        deadline = setTimeout(() => {
          client.connection.stream.destroy();
          resolve();
        }, SESSION_TIMEOUT_MS);
      });
      try {
        await Promise.race([client.end().catch(() => undefined), forceDisconnect]);
      } finally {
        clearTimeout(deadline);
        // Closing the transport releases both locks, including after a timed-out query.
        client.connection.stream.destroy();
      }
    }
  }
}
