import { readdir } from 'node:fs/promises';
import { RECOVERY_ACTIVE_DESTRUCTIVE_STATES, TENANT_RESTORE_ACTIVE_STATES } from '@nexa/contracts';
import type { PoolClient } from 'pg';
import type { ExpectedMigration, MigrationVerdict } from './migration-state.js';
import { MigrationPreflightError } from './preflight.js';
import {
  releaseRestoreExclusionSessionLock,
  tryTakeRestoreExclusionSessionLock,
} from './restore-exclusion.js';

const R0_MIGRATION = '0414_r0_business_domains';
const r0Constraints = [
  'orders_business_domain_check',
  'orders_business_domain_purpose_check',
  'payments_business_domain_check',
  'payments_digital_order_required_check',
  'payments_order_business_domain_fk',
];
const r0Indexes = [
  'orders_tenant_domain_cursor_idx',
  'payments_tenant_domain_cursor_idx',
  'orders_tenant_vpn_paid_settled_idx',
  'payments_tenant_vpn_resolved_source_idx',
];

/** A fully completed schema does not reopen a maintenance window on an ordinary retry. */
export async function r0OnlineWorkComplete(client: PoolClient): Promise<boolean> {
  const { rows } = await client.query<{ complete: boolean }>(
    `SELECT (
       SELECT COUNT(*) FROM pg_catalog.pg_constraint
       WHERE connamespace = 'public'::regnamespace AND convalidated AND conname = ANY($1::text[])
     ) = cardinality($1::text[]) AND (
       SELECT COUNT(*) FROM pg_catalog.pg_index i
       JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
       WHERE c.relnamespace = 'public'::regnamespace AND i.indisvalid AND i.indisready
         AND c.relname = ANY($2::text[])
     ) = cardinality($2::text[]) AS complete`,
    [r0Constraints, r0Indexes],
  );
  return rows[0]?.complete === true;
}

export function hasR0Migration(migrations: readonly ExpectedMigration[]): boolean {
  return migrations.some(({ tag }) => tag === R0_MIGRATION);
}

export function r0MigrationPending(verdict: MigrationVerdict): boolean {
  return verdict.state === 'behind' && verdict.missing.includes(R0_MIGRATION);
}

function refuse(reason: string): never {
  const action =
    reason === 'DATABASE_CONNECTIONS_NOT_DRAINED'
      ? ' Close ingress, drain all application roles and close other database clients before retrying.'
      : ' Keep ingress closed and verify Recovery state before retrying.';
  throw new MigrationPreflightError(`R0 maintenance admission refused (${reason}).${action}`);
}

export async function checkR0RecoveryJournal(directory: string): Promise<void> {
  let files: string[];
  try {
    files = await readdir(directory);
  } catch {
    refuse('RECOVERY_WORKSPACE_UNAVAILABLE');
  }
  if (files.some((name) => /^\.?cutover-/i.test(name))) refuse('PENDING_CUTOVER_JOURNAL');
}

// Each relation is required exactly when the verified ledger includes its creator.
const recoveryRelations = [
  {
    name: 'public.recovery_requests',
    migration: '0029_recovery_requests',
    query:
      'SELECT EXISTS (SELECT 1 FROM public.recovery_requests WHERE state = ANY($1::text[])) AS active',
    states: RECOVERY_ACTIVE_DESTRUCTIVE_STATES,
  },
  {
    name: 'public.tenant_restores',
    migration: '0329_tenant_archive',
    query:
      'SELECT EXISTS (SELECT 1 FROM public.tenant_restores WHERE state = ANY($1::text[])) AS active',
    states: TENANT_RESTORE_ACTIVE_STATES,
  },
  {
    name: 'public.legacy_nxpkg_imports',
    migration: '0241_legacy_nxpkg_imports',
    query:
      'SELECT EXISTS (SELECT 1 FROM public.legacy_nxpkg_imports WHERE status = ANY($1::text[])) AS active',
    states: ['APPROVED', 'APPLYING'],
  },
] as const;

async function checkRecoveryRelations(
  client: PoolClient,
  appliedMigrationTags: ReadonlySet<string>,
): Promise<void> {
  const { rows } = await client.query<{ name: string; kind: string | null }>(
    `SELECT name, relation.relkind AS kind
     FROM unnest($1::text[]) AS names(name)
     LEFT JOIN pg_catalog.pg_class AS relation ON relation.oid = pg_catalog.to_regclass(name)`,
    [recoveryRelations.map(({ name }) => name)],
  );
  for (const { name, migration, query, states } of recoveryRelations) {
    const expected = appliedMigrationTags.has(migration);
    if (rows.find((relation) => relation.name === name)?.kind !== (expected ? 'r' : null)) {
      refuse('RECOVERY_SCHEMA_MISMATCH');
    }
    if (!expected) continue;
    const active = await client.query<{ active: boolean }>(query, [states]);
    if (active.rows[0]?.active !== false) refuse('ACTIVE_RECOVERY_OR_IMPORT');
  }
}

/** Use the same connection for the advisory lock and every migration statement. */
export async function withR0UpdateRecovery<T>(
  client: PoolClient,
  databaseUrl: string,
  directory: string,
  appliedMigrationTags: ReadonlySet<string>,
  run: () => Promise<T>,
): Promise<T> {
  await checkR0RecoveryJournal(directory);
  let locked = false;
  try {
    try {
      await client.query("SET statement_timeout = '2500ms'");
      // Refuse rather than admit if the supplied connection would filter a different tenant.
      await client.query('SET row_security = off');
      locked = await tryTakeRestoreExclusionSessionLock(client);
      if (!locked) refuse('RECOVERY_CONFIRMATION_LOCK_BUSY');
      const { rows } = await client.query<{
        database: string;
        read_only: boolean;
        undrained: boolean;
      }>(
        `SELECT current_database() AS database,
           pg_is_in_recovery() AS read_only,
           EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
                     AND backend_type='client backend' AND pid<>pg_backend_pid()) AS undrained`,
      );
      const state = rows[0];
      const expected = decodeURIComponent(new URL(databaseUrl).pathname.slice(1));
      if (!expected || state?.database !== expected || state.read_only) refuse('DATABASE_IDENTITY');
      await checkRecoveryRelations(client, appliedMigrationTags);
      if (state.undrained) refuse('DATABASE_CONNECTIONS_NOT_DRAINED');
      await checkR0RecoveryJournal(directory);
      await client.query('RESET row_security');
      await client.query('RESET statement_timeout');
    } catch (error) {
      if (error instanceof MigrationPreflightError) throw error;
      refuse('RECOVERY_STATE_UNAVAILABLE');
    }
    return await run();
  } finally {
    if (locked) await releaseRestoreExclusionSessionLock(client).catch(() => undefined);
  }
}
