import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { describe, it, expect } from 'vitest';
import { runInstalledMigration } from '../../apps/api/src/infrastructure/persistence/migrate';
import { migrateOnce, testConfig } from './harness';

describe('the installed R0 updater migration', () => {
  it('refuses incomplete R0 with cutover evidence, held confirmation lock or undrained DB', async () => {
    const { DATABASE_URL } = testConfig();
    await migrateOnce(DATABASE_URL);
    const recovery = await mkdtemp(join(tmpdir(), 'nexa-r0-recovery-'));
    const journal = join(recovery, 'cutover-unreadable.json');
    let lockOwner: Client | undefined;
    async function sql(statement: string, values: readonly string[] = []) {
      const connection = new Client(DATABASE_URL);
      await connection.connect();
      try {
        return await connection.query(statement, [...values]);
      } finally {
        await connection.end();
      }
    }
    const indexName = 'payments_tenant_vpn_resolved_source_idx';
    const indexState = () =>
      sql('SELECT indisvalid FROM pg_index WHERE indexrelid = to_regclass($1)', [indexName]);
    await sql(`DROP INDEX ${indexName}`);
    try {
      await writeFile(journal, 'an unreadable pending journal');
      await expect(runInstalledMigration(DATABASE_URL, recovery, false)).rejects.toThrow(
        'PENDING_CUTOVER_JOURNAL',
      );
      expect((await indexState()).rows).toEqual([]);
      await rm(journal);
      await expect(
        runInstalledMigration(DATABASE_URL, join(recovery, 'missing'), false),
      ).rejects.toThrow('RECOVERY_WORKSPACE_UNAVAILABLE');

      lockOwner = new Client(DATABASE_URL);
      await lockOwner.connect();
      const lockSql = 'SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS held';
      const params = ['nexa:restore-exclusion:v1'];
      expect((await lockOwner.query(lockSql, params)).rows[0]?.held).toBe(true);
      await expect(runInstalledMigration(DATABASE_URL, recovery, true)).rejects.toThrow(
        'RECOVERY_CONFIRMATION_LOCK_BUSY',
      );
      await lockOwner.query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', params);
      await expect(runInstalledMigration(DATABASE_URL, recovery, false)).rejects.toThrow(
        'DATABASE_CONNECTIONS_NOT_DRAINED',
      );
      await lockOwner.end();
      lockOwner = undefined;

      const id = randomUUID();
      const owner = await sql("SELECT id FROM tenants WHERE kind = 'PRIMARY'");
      const tenant = owner.rows[0]?.id ?? randomUUID();
      const createdTenant = owner.rows.length === 0;
      if (createdTenant) {
        await sql(
          "INSERT INTO tenants (id,kind,slug,display_name) VALUES ($1,'PRIMARY','recovery-drill','R0 drill')",
          [tenant],
        );
      }
      try {
        await sql(
          `INSERT INTO recovery_requests(id,tenant_id,source,state,stage,created_at,updated_at)
           VALUES ($1,$2,'UPLOAD','RESTORE_REQUESTED','CUTOVER',now(),now())`,
          [id, tenant],
        );
        await expect(runInstalledMigration(DATABASE_URL, recovery, false)).rejects.toThrow(
          'ACTIVE_RECOVERY_OR_IMPORT',
        );
        expect((await indexState()).rows).toEqual([]);
      } finally {
        await sql('DELETE FROM recovery_requests WHERE id = $1', [id]);
        if (createdTenant) await sql('DELETE FROM tenants WHERE id = $1', [tenant]);
      }

      await runInstalledMigration(DATABASE_URL, recovery, true);
      expect((await indexState()).rows).toEqual([]);
      await runInstalledMigration(DATABASE_URL, recovery, false);
      expect((await indexState()).rows).toEqual([{ indisvalid: true }]);
    } finally {
      await lockOwner?.end();
      await rm(journal, { force: true });
      // Restore the shared disposable integration fixture even after an assertion fails.
      await runInstalledMigration(DATABASE_URL, recovery, false);
      await rm(recovery, { recursive: true, force: true });
    }
  }, 120_000);
});

describe('the installed migrator fresh-database classification', () => {
  it('refuses a pending journal or a Nexa schema without a ledger before initializing', async () => {
    const { DATABASE_URL } = testConfig();
    const adminUrl = new URL(DATABASE_URL);
    adminUrl.pathname = '/postgres';
    const admin = new Client(adminUrl.toString());
    const database = `nexa_r0_fresh_${randomUUID().replaceAll('-', '')}`;
    const url = new URL(adminUrl);
    url.pathname = `/${database}`;
    const recovery = await mkdtemp(join(tmpdir(), 'nexa-r0-fresh-'));
    const journal = join(recovery, 'cutover-unreadable.json');
    await admin.connect();
    try {
      await admin.query(`CREATE DATABASE ${database}`);
      await writeFile(journal, '{}');
      await expect(runInstalledMigration(url.toString(), recovery, false)).rejects.toThrow(
        'PENDING_CUTOVER_JOURNAL',
      );
      await rm(journal);
      const db = new Client(url.toString());
      await db.connect();
      try {
        expect((await db.query("SELECT to_regclass('public.orders') AS orders")).rows).toEqual([
          { orders: null },
        ]);
        await db.query('CREATE TABLE tenants (id uuid PRIMARY KEY)');
        await expect(runInstalledMigration(url.toString(), recovery, false)).rejects.toThrow(
          'without an applied migration ledger',
        );
        await db.query('DROP TABLE tenants');
      } finally {
        await db.end();
      }
      await runInstalledMigration(url.toString(), recovery, true);
      await runInstalledMigration(url.toString(), recovery, false);
      const initialized = new Client(url.toString());
      await initialized.connect();
      try {
        expect(
          (await initialized.query("SELECT to_regclass('public.orders') AS orders")).rows,
        ).toEqual([{ orders: 'orders' }]);
      } finally {
        await initialized.end();
      }
    } finally {
      await admin.query(`DROP DATABASE IF EXISTS ${database}`);
      await admin.end();
      await rm(recovery, { recursive: true, force: true });
    }
  }, 120_000);
});
