import { PgLegacyImportProcessLock } from '../../modules/platform/legacy-importer/infrastructure/pg-legacy-import-process-lock.js';

/**
 * The tenant's legacy-import process lease, held for the whole of a writing mode (`apply`,
 * `correct`): one repair, import or adoption lane per tenant at a time, process-wide. A
 * second process is refused at once (REPAIR_INTERLOCK) rather than queued, and a lease lost
 * mid-run (the session ended) is reported to `run`, which stops before its next write. The
 * CLI and its tests use this one function, so the concurrency tests exercise what runs.
 */
export async function withRepairLease<T>(
  databaseAppUrl: string,
  tenantId: string,
  run: (leaseLost: () => boolean) => Promise<T>,
): Promise<T> {
  const lease = await new PgLegacyImportProcessLock(databaseAppUrl).tryAcquire(tenantId);
  if (lease === null) throw new Error('REPAIR_INTERLOCK');
  try {
    return await run(lease.isLost);
  } finally {
    await lease.release();
  }
}
