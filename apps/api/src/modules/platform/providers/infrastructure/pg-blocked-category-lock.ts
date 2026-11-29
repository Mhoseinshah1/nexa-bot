import { Client } from 'pg';

const BLOCKED_CATEGORIES_LOCK_CLASS = 0x4243;
const BLOCKED_CATEGORY_ALIAS_LOCK_CLASS = 0x4241;

/**
 * Serialize replacement writes across replicas and across Nexa panel records pointing at
 * the same upstream address. A session lock does not expire while a request is in flight.
 */
export class PgBlockedCategoryLock {
  constructor(private readonly databaseUrl: string) {}

  async run<T>(
    upstreamBaseUrl: string,
    subject: { readonly kind: 'user' | 'admin'; readonly username: string },
    work: (holdsLock: () => Promise<boolean>) => Promise<T>,
  ): Promise<T | null> {
    const url = new URL(upstreamBaseUrl);
    const identity = JSON.stringify([
      url.origin,
      url.pathname.replace(/\/+$/, ''),
      subject.kind,
      subject.username,
    ]);
    const client = new Client({
      connectionString: this.databaseUrl,
      keepAlive: true,
      connectionTimeoutMillis: 3_000,
      query_timeout: 3_000,
    });
    let lost = false;
    const markLost = () => {
      lost = true;
    };
    client.on('error', markLost);
    client.on('end', markLost);
    try {
      await client.connect();
      // The provider exposes no stable identity shared by DNS aliases. Also lock the
      // subject across configured addresses so aliases cannot bypass serialization.
      const alias = await client.query<{ locked: boolean }>(
        'SELECT pg_try_advisory_lock($1::integer, hashtext($2)) AS locked',
        [BLOCKED_CATEGORY_ALIAS_LOCK_CLASS, JSON.stringify([subject.kind, subject.username])],
      );
      if (alias.rows[0]?.locked !== true || lost) return null;
      const acquired = await client.query<{ locked: boolean }>(
        'SELECT pg_try_advisory_lock($1::integer, hashtext($2)) AS locked',
        [BLOCKED_CATEGORIES_LOCK_CLASS, identity],
      );
      if (acquired.rows[0]?.locked !== true || lost) return null;
      return await work(async () => {
        if (lost) return false;
        try {
          await client.query('SELECT 1');
          return !lost;
        } catch {
          return false;
        }
      });
    } finally {
      await client.end().catch(() => undefined);
    }
  }
}
