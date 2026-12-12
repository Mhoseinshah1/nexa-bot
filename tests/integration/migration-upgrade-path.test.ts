import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Client } from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { createDatabase } from '../../apps/api/src/infrastructure/persistence/database';
import {
  compareMigrations,
  expectedMigrations,
  migrationsFolder,
} from '../../apps/api/src/infrastructure/persistence/migration-state';
import { testConfig } from './harness';

/**
 * Plan v3 §10.2 / D13: the released schemas upgrade to this release through drizzle's own
 * migrator (which applies only journal entries newer than the last applied `when`), and
 * the previous release's code accepts the upgraded schema as `ahead` (the rollback shape).
 */
const repo = join(__dirname, '../..');
const releasedTags = ['v1.7.0', 'v1.2.0', 'v1.1.3', 'v1.0.0'];
const hasTag = (tag: string) =>
  spawnSync('git', ['rev-parse', '--verify', `refs/tags/${tag}`], { cwd: repo }).status === 0;

function releasedFolder(tag: string): string {
  const dir = mkdtempSync(join(tmpdir(), `nexa-${tag}-`));
  const archive = execFileSync('git', ['archive', '--format=tar', tag, 'apps/api/drizzle'], {
    cwd: repo,
    maxBuffer: 1 << 30,
  });
  execFileSync('tar', ['-x', '-C', dir], { input: archive });
  return join(dir, 'apps/api/drizzle');
}

describe('migration upgrade paths from released schemas', () => {
  const created: string[] = [];
  const upgradeTenant = '019290ab-cdef-7012-8345-6789abcdef01';
  const temp: string[] = [];
  const adminUrl = () => testConfig().DATABASE_URL;
  const urlOf = (name: string) => {
    const u = new URL(adminUrl());
    u.pathname = `/${name}`;
    return u.toString();
  };

  afterAll(async () => {
    const admin = new Client(adminUrl());
    await admin.connect();
    for (const name of created) await admin.query(`DROP DATABASE IF EXISTS ${name}`);
    await admin.end();
    for (const dir of temp) rmSync(dir, { recursive: true, force: true });
  });

  async function upgrade(fromTag: string) {
    const name = `nexa_upgrade_${fromTag.replace(/\W/gu, '_')}_${Date.now()}`;
    const admin = new Client(adminUrl());
    await admin.connect();
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    created.push(name);
    const released = releasedFolder(fromTag);
    temp.push(join(released, '../../..'));

    const handle = createDatabase(urlOf(name), 1);
    const applied = async () => {
      const client = new Client(urlOf(name));
      await client.connect();
      const rows = (
        await client.query<{ hash: string; created_at: string }>(
          'SELECT hash, created_at::text FROM drizzle.__drizzle_migrations',
        )
      ).rows.map((row) => ({ hash: row.hash, createdAt: Number(row.created_at) }));
      await client.end();
      return rows;
    };
    try {
      await migrate(handle.db, { migrationsFolder: released });
      expect(compareMigrations(await applied(), expectedMigrations(released)).state).toBe(
        'current',
      );
      if (fromTag === 'v1.2.0') {
        const releasedClient = new Client(urlOf(name));
        await releasedClient.connect();
        try {
          await releasedClient.query(
            `INSERT INTO tenants (id, kind, slug, display_name) VALUES ($1, 'PRIMARY', 'upgrade-test', 'Upgrade test')`,
            [upgradeTenant],
          );
          await releasedClient.query(
            `INSERT INTO setting_values (id, tenant_id, setting_key, value, version) VALUES (gen_random_uuid(), $1, 'reminders.usage_first_percent', '73', 4)`,
            [upgradeTenant],
          );
        } finally {
          await releasedClient.end();
        }
      }
      await migrate(handle.db, { migrationsFolder: migrationsFolder() });
    } finally {
      await handle.close();
    }
    return { released, applied: await applied(), url: urlOf(name) };
  }

  // CI checks out with tags (ci.yml `fetch-depth: 0`); this fails CI if a path would not run.
  it.runIf(process.env['CI'] === 'true')('has all released tags in CI, so every path runs', () => {
    expect(releasedTags.filter((tag) => !hasTag(tag))).toEqual([]);
  });

  for (const tag of releasedTags) {
    it.skipIf(!hasTag(tag))(
      `${tag} upgrades to this release and ${tag} code accepts the result`,
      async () => {
        const { released, applied, url } = await upgrade(tag);
        expect(compareMigrations(applied, expectedMigrations(migrationsFolder())).state).toBe(
          'current',
        );
        // Rolling back to the released code leaves a schema it reads as `ahead`, never `diverged`.
        expect(compareMigrations(applied, expectedMigrations(released)).state).toMatch(
          /^(ahead|current)$/u,
        );

        const client = new Client(url);
        await client.connect();
        if (tag === 'v1.2.0') {
          const settings = await client.query(
            `SELECT setting_key, value, version FROM setting_values WHERE tenant_id = $1`,
            [upgradeTenant],
          );
          expect(settings.rows).toEqual([
            { setting_key: 'reminders.usage_first_percent', value: 73, version: 4 },
          ]);
          const oldSchema = await client.query(
            `SELECT column_name FROM information_schema.columns WHERE table_name = 'payments' AND column_name = 'amount'`,
          );
          expect(oldSchema.rowCount).toBe(1);
          const handle = createDatabase(url, 1);
          try {
            await migrate(handle.db, { migrationsFolder: released });
            await migrate(handle.db, { migrationsFolder: migrationsFolder() });
          } finally {
            await handle.close();
          }
        }
        const fns = await client.query<{ name: string }>(
          `SELECT p.oid::regprocedure::text AS name FROM pg_proc p
          WHERE p.proname IN ('nexa_legacy_name_held', 'nexa_legacy_name_held_anywhere',
                              'nexa_panel_namespace_key', 'nexa_provider_usernames_in_use')`,
        );
        expect(fns.rows.map((row) => row.name).sort()).toEqual(
          [
            'nexa_legacy_name_held(uuid,text)',
            'nexa_legacy_name_held_anywhere(text)',
            'nexa_panel_namespace_key(text,text)',
            'nexa_provider_usernames_in_use(text[])',
          ].sort(),
        );
        const held = await client.query<{ held: boolean }>(
          `SELECT public.nexa_legacy_name_held(gen_random_uuid(), 'nobody') AS held`,
        );
        expect(held.rows[0]?.held).toBe(false);
        await client.end();
      },
      300_000,
    );
  }
});
