import { Client } from 'pg';
import type { TenantContext } from '@nexa/contracts';
import type { AutoDeleteDispatchLock } from '../application/service-auto-delete.ports.js';

/** The two-key PostgreSQL advisory lock namespace for automatic termination dispatch. */
export const AUTO_DELETE_DISPATCH_LOCK_CLASS = 0x4144;

/** A dedicated session lets the dispatch stamp commit before the network call. */
export class PgAutoDeleteDispatchLock implements AutoDeleteDispatchLock {
  constructor(private readonly databaseUrl: string) {}

  async tryAcquire(scope: TenantContext, operationId: string) {
    const client = new Client({
      connectionString: this.databaseUrl,
      keepAlive: true,
      connectionTimeoutMillis: 5_000,
      query_timeout: 5_000,
    });
    let lost = false;
    const markLost = () => {
      lost = true;
    };
    client.on('error', markLost);
    client.on('end', markLost);
    let held = false;
    try {
      await client.connect();
      const result = await client.query<{ locked: boolean }>(
        'SELECT pg_try_advisory_lock($1::int, hashtext($2::text)) AS locked',
        [AUTO_DELETE_DISPATCH_LOCK_CLASS, `${scope.tenantId}:${operationId}`],
      );
      held = result.rows[0]?.locked === true;
    } finally {
      if (!held) await client.end();
    }
    if (!held) return null;
    return {
      isLost: () => lost,
      release: () => client.end(),
    };
  }
}
