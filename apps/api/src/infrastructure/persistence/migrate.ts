import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { NexaError, PLATFORM_ERROR_CODES } from '@nexa/contracts';
import { createDatabase, migrationDatabaseOn, type MigrationDatabase } from './database.js';
import {
  compareMigrations,
  expectedMigrations,
  migrationsFolder,
  type MigrationVerdict,
} from './migration-state.js';
import { ensureOnlineIndexes } from './online-indexes.js';
import { validateOnlineConstraints } from './online-constraints.js';
import {
  MigrationPreflightError,
  preflightMigrations,
  preflightMigrationSession,
} from './preflight.js';
import { backfillPublicCodes } from './public-code-backfill.js';
import { ensureRowLevelSecurity } from './row-level-security.js';
import {
  checkR0RecoveryJournal,
  hasR0Migration,
  r0MigrationPending,
  r0OnlineWorkComplete,
  withR0UpdateRecovery,
} from './r0-update-recovery.js';

/**
 * Applies pending migrations. Forward-only: an applied migration is never
 * edited, and a destructive change is expressed as expand/contract across two
 * releases rather than as an in-place ALTER.
 *
 * This deliberately does NOT load the full application configuration. Migrations
 * run in contexts that legitimately have no application secrets — a CI step, an
 * installer before first boot, a restore from backup — and requiring the
 * key-encryption key here would make those fail for no reason. A database URL is
 * the only thing a migration needs.
 */

// Declared beside the journal reader (`migration-state.ts`), so the preflight can read the same
// folder without importing this module, which imports it.
export { migrationsFolder };

export async function runMigrations(databaseUrl: string): Promise<void> {
  // Before the migrator, every time, whoever the caller is. `botctl update`
  // runs the preflight as its own step so it can say the update stopped
  // BEFORE migrating; this keeps the installer, CI and a developer's shell
  // under the same rule without each remembering to.
  await preflightMigrations(databaseUrl);
  const handle = createDatabase(databaseUrl, 1);
  try {
    await applyMigrations(handle);
  } finally {
    await handle.close();
  }
}

async function applyMigrations(handle: MigrationDatabase): Promise<void> {
  await migrate(handle.db, { migrationsFolder: migrationsFolder() });
  await validateOnlineConstraints(handle);
  // Row-level security on every tenant table (ADR-0037), after the migrator for the
  // same reason as the indexes below: one ACCESS EXCLUSIVE lock per table, each in its
  // own short transaction under a lock_timeout, never two hundred of them held at once.
  const secured = await ensureRowLevelSecurity(handle);
  if (secured.length > 0) console.warn(`Row-level security applied to ${secured.length} tables`);
  // AFTER the migrator, deliberately, and outside its transaction. See
  // `online-indexes.ts`: these are the indexes that must not lock the table
  // they are built on, and drizzle runs every migration inside one
  // transaction, where PostgreSQL refuses a concurrent build.
  const built = await ensureOnlineIndexes(handle);
  for (const name of built) console.warn(`Built index ${name} concurrently`);
  // Then the short public codes (PR-C) onto every row from before 0262, in keyset batches
  // of their own short transactions — never inside the migrator's one transaction, for the
  // same reason as the indexes above. Idempotent: a run with nothing to do writes nothing.
  for (const report of await backfillPublicCodes(handle)) {
    if (report.filled > 0) console.warn(`Gave ${report.filled} ${report.table} a public code`);
  }
}

/**
 * The installed updater invokes the TARGET image's CLI without extra arguments, including
 * installations still using the older botctl. Only the R0 maintenance window is guarded here.
 */
export async function runInstalledMigration(
  databaseUrl: string,
  directory: string,
  preflightOnly: boolean,
): Promise<void> {
  const migrateFromCli = async () => {
    if (preflightOnly) {
      const report = await preflightMigrations(databaseUrl);
      for (const check of report.checks) console.warn(`preflight: ${check}`);
      return;
    }
    await runMigrations(databaseUrl);
  };

  const handle = createDatabase(databaseUrl, 1);
  let established = false;
  try {
    const guarded = await handle.withClient(async (client) => {
      established = true;
      const known = expectedMigrations(migrationsFolder());
      if (!hasR0Migration(known)) return false;
      const ledger = await client.query<{ journal: string | null; has_nexa_schema: boolean }>(
        `SELECT to_regclass('drizzle.__drizzle_migrations') AS journal,
           (to_regclass('public.tenants') IS NOT NULL
            OR to_regclass('public.recovery_requests') IS NOT NULL
            OR to_regclass('public.orders') IS NOT NULL
            OR to_regclass('public.payments') IS NOT NULL) AS has_nexa_schema`,
      );
      const state = ledger.rows[0];
      const applied =
        state?.journal === null
          ? []
          : (
              await client.query<{ hash: string; created_at: string }>(
                'SELECT hash, created_at::text FROM drizzle.__drizzle_migrations ORDER BY created_at',
              )
            ).rows;
      if (applied.length === 0) {
        // An empty replacement database can appear under the live name during Recovery.
        await checkR0RecoveryJournal(directory);
        if (state?.has_nexa_schema !== false) {
          throw new MigrationPreflightError(
            'The Nexa schema exists without an applied migration ledger.',
          );
        }
        return false;
      }
      const verdict = compareMigrations(
        applied.map((row) => ({ hash: row.hash, createdAt: Number(row.created_at) })),
        known,
      );
      if (verdict.state === 'diverged') return false;
      if (verdict.state === 'behind' && applied.length !== known.length - verdict.missing.length) {
        // Drizzle would skip the missing migrations because it uses the latest applied timestamp.
        throw new MigrationPreflightError(
          'R0 maintenance admission refused (MIXED_MIGRATION_HISTORY). Verify the applied migration ledger before retrying.',
        );
      }
      // Guard the original DDL and incomplete online work, even from a later target image.
      if (!r0MigrationPending(verdict) && (await r0OnlineWorkComplete(client))) return false;
      // A newer row can contribute to the applied count without vouching for a known tag.
      const missing = new Set(verdict.state === 'behind' ? verdict.missing : []);
      const appliedTags = new Set(known.map(({ tag }) => tag).filter((tag) => !missing.has(tag)));
      await withR0UpdateRecovery(client, databaseUrl, directory, appliedTags, async () => {
        const report = await preflightMigrationSession(client, migrationsFolder());
        if (preflightOnly) {
          for (const check of report.checks) console.warn(`preflight: ${check}`);
          return;
        }
        await applyMigrations(migrationDatabaseOn(client));
      });
      return true;
    });
    if (guarded) return;
  } catch (error) {
    if (!established) await checkR0RecoveryJournal(directory);
    throw error;
  } finally {
    await handle.close();
  }
  await migrateFromCli();
}

/**
 * `migrate.js --check` — READ ONLY: is every migration this release ships applied?
 *
 * One word on stdout (`current`, `ahead`, `behind`, `none`, `diverged`), the counts on
 * stderr. The same comparison readiness makes (`compareMigrations` over the release's own
 * journal and the applied ledger), asked from the command line so `botctl cutover preflight`
 * can print it as its own line instead of folding it into "not ready". It applies nothing
 * and runs no preflight: a cutover check that migrated would be a deploy step.
 */
export async function checkMigrations(
  databaseUrl: string,
  folder: string = migrationsFolder(),
): Promise<MigrationVerdict> {
  const handle = createDatabase(databaseUrl, 1);
  try {
    const applied = await handle.appliedMigrations(Date.now() + 30_000);
    return compareMigrations(applied, expectedMigrations(folder));
  } finally {
    await handle.close();
  }
}

/** `current` and `ahead` (a rollback's shape, ADR-0022) are the schema this code needs. */
export function migrationCheckExitCode(verdict: MigrationVerdict): 0 | 1 {
  return verdict.state === 'current' || verdict.state === 'ahead' ? 0 : 1;
}

function requireDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const url = env.DATABASE_URL;
  if (!url || !url.startsWith('postgres')) {
    throw new NexaError({
      kind: 'CONFIGURATION',
      code: PLATFORM_ERROR_CODES.CONFIG_INVALID,
      message: 'DATABASE_URL must be set to a postgres:// connection string to run migrations.',
    });
  }
  return url;
}

async function main(): Promise<void> {
  const databaseUrl = requireDatabaseUrl();
  if (process.argv.includes('--check')) {
    const verdict = await checkMigrations(databaseUrl);
    process.stdout.write(`${verdict.state}\n`);
    console.warn(`migration check: ${JSON.stringify(verdict)}`);
    process.exitCode = migrationCheckExitCode(verdict);
    return;
  }
  if (process.env.NODE_ENV === 'production') {
    // All supported production compose services that invoke this CLI use the API's
    // shared Recovery volume. Keep the default in sync with the application config.
    await runInstalledMigration(
      databaseUrl,
      process.env.RECOVERY_WORK_DIR ?? '/var/lib/nexa/recovery',
      process.argv.includes('--preflight'),
    );
    console.warn(
      `Migration ${process.argv.includes('--preflight') ? 'preflight passed for' : 'applied to'} ${redact(databaseUrl)}`,
    );
    return;
  }
  if (process.argv.includes('--preflight')) {
    // The check alone. `botctl update` runs this between the backup and the
    // migration so a refusal is reported as "the update stopped before
    // migrating" rather than as a migration that failed.
    const report = await preflightMigrations(databaseUrl);
    for (const check of report.checks) console.warn(`preflight: ${check}`);
    console.warn(`Migration preflight passed for ${redact(databaseUrl)}`);
    return;
  }
  await runMigrations(databaseUrl);
  console.warn(`Migrations applied to ${redact(databaseUrl)}`);
}

function redact(url: string): string {
  return url.replace(/\/\/[^@]*@/, '//***@');
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  main().catch((error: unknown) => {
    // A refusal this code decided on is printed as the sentence it wrote, and
    // exits 2 so a caller can tell "refused before migrating" from "the
    // migration failed". Anything else is a real error and keeps its detail.
    if (error instanceof MigrationPreflightError) {
      console.error(error.message);
      process.exitCode = 2;
      return;
    }
    console.error(error instanceof NexaError ? error.message : error);
    process.exitCode = 1;
  });
}
