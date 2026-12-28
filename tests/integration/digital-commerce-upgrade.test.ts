import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Client } from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { createDatabase } from '../../apps/api/src/infrastructure/persistence/database';
import { migrationsFolder } from '../../apps/api/src/infrastructure/persistence/migration-state';
import { testConfig } from './harness';

/**
 * Installing the digital commerce migrations (0448–0458) over each state this release can start
 * from: nothing, v1.11.0 (0443), the previous combined delivery (0447) and the last one (0454). The ordinary payment
 * accounts and their invoices come through byte for byte, and nothing digital is switched on or
 * given a key. A digital method switched on while it had no checkout comes out off, with an audit
 * row; Telegram Stars, which did have one, keeps its switch.
 */
const TENANT = '019290ab-cdef-7012-8345-6789abcdef02';
const url = (name: string) => {
  const target = new URL(testConfig().DATABASE_URL);
  target.pathname = `/${name}`;
  return target.toString();
};

/** What an upgrade must not touch. Columns the migrations add are left out by name. */
const ORDINARY = {
  gateways: `SELECT * FROM payment_gateways ORDER BY tenant_id, provider`,
  keys: `SELECT * FROM payment_gateway_credentials ORDER BY tenant_id, provider`,
  invoices: `SELECT to_jsonb(g) - 'payment_lane' - 'digital_account_id' - 'tonpays_v2_verification' - 'tonpays_v2_refund_url'
    AS row FROM gateway_invoices g ORDER BY payment_id`,
  payments: `SELECT to_jsonb(p) AS row FROM payments p ORDER BY id`,
  flags: `SELECT flag_key, enabled FROM feature_flag_states ORDER BY flag_key`,
};

const SEED = `
  INSERT INTO tenants (id, kind, slug, display_name)
    VALUES ('${TENANT}', 'PRIMARY', 'upgrade-digital', 'Upgrade fixture');
  INSERT INTO customers (id, tenant_id, telegram_user_id)
    VALUES ('00000000-0000-4000-8000-000000000001', '${TENANT}', 4242);
  INSERT INTO payment_gateways (tenant_id, provider, status) VALUES
    ('${TENANT}', 'TONPAYS', 'ACTIVE'), ('${TENANT}', 'NOWPAYMENTS', 'DISABLED')
    ON CONFLICT (tenant_id, provider) DO UPDATE SET status = EXCLUDED.status;
  INSERT INTO payment_gateway_credentials
    (id, tenant_id, provider, api_key_ciphertext, api_key_key_id, api_key_set_at) VALUES
    ('00000000-0000-4000-8000-000000000010', '${TENANT}', 'TONPAYS', 'sealed-1', 'k1', now()),
    ('00000000-0000-4000-8000-000000000011', '${TENANT}', 'NOWPAYMENTS', 'sealed-2', 'k1', now());
  INSERT INTO payments (id, tenant_id, customer_id, method, gateway_provider, amount, currency, reference)
    VALUES ('00000000-0000-4000-8000-000000000020', '${TENANT}',
      '00000000-0000-4000-8000-000000000001', 'GATEWAY', 'TONPAYS', 125000, 'IRT', 'upgrade-1');
  INSERT INTO gateway_invoices (payment_id, tenant_id, provider, provider_order_id, creation_state,
      provider_unit, sent_amount)
    VALUES ('00000000-0000-4000-8000-000000000020', '${TENANT}', 'TONPAYS', 'NX-upgrade-1',
      'CREATING', 'IRT', 125000);
  INSERT INTO feature_flag_states (id, tenant_id, flag_key, enabled)
    VALUES (gen_random_uuid(), '${TENANT}', 'virtual_services', false);
  INSERT INTO payment_gateway_domain_settings
      (tenant_id, provider, enabled, rollout_audience, bounds_currency, pending_lifetime_minutes,
       late_payment_policy) VALUES
    ('${TENANT}', 'TELEGRAM_STARS', true, 'ALL', 'IRT', 15, 'NATIVE_REFUND'),
    ('${TENANT}', 'WALLET', true, 'ALL', 'IRT', 15, 'REVIEW'),
    ('${TENANT}', 'NOWPAYMENTS', true, 'ALL', 'IRT', 15, 'REVIEW'),
    ('${TENANT}', 'TONPAYS_V2', false, 'AUTHORIZED_ADMINS', 'IRT', 15, 'REVIEW'),
    ('${TENANT}', 'CENTRALPAY', false, 'ALL', 'IRT', 15, 'REVIEW');
`;

describe('installing the digital commerce migrations', () => {
  const databases: string[] = [];
  const folders: string[] = [];

  afterAll(async () => {
    const admin = new Client(testConfig().DATABASE_URL);
    await admin.connect();
    for (const name of databases) await admin.query(`DROP DATABASE IF EXISTS ${name}`);
    await admin.end();
    for (const dir of folders) rmSync(dir, { recursive: true, force: true });
  });

  /** This release's own migrations up to `last`, as an installation of that release holds them. */
  function upTo(last: number): string {
    const dir = mkdtempSync(join(tmpdir(), 'nexa-upto-'));
    folders.push(dir);
    cpSync(migrationsFolder(), dir, { recursive: true });
    const file = join(dir, 'meta/_journal.json');
    const journal = JSON.parse(readFileSync(file, 'utf8')) as { entries: { idx: number }[] };
    journal.entries = journal.entries.filter(({ idx }) => idx <= last);
    writeFileSync(file, JSON.stringify(journal));
    return dir;
  }

  async function installed(
    from: number | null,
    extra: { seed: string; read: string } | null = null,
  ) {
    const name = `nexa_digital_upgrade_${String(from ?? 'clean')}_${String(Date.now())}`;
    const admin = new Client(testConfig().DATABASE_URL);
    await admin.connect();
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    databases.push(name);
    const handle = createDatabase(url(name), 1);
    const client = new Client(url(name));
    await client.connect();
    // On the old schema these columns do not exist. Require exactly null after
    // upgrade, leaving every original field in the equality comparison.
    const read = async (beforeUpgrade = false) =>
      Object.fromEntries(
        await Promise.all(
          Object.entries(ORDINARY).map(async ([key, query]) => [
            key,
            (await client.query(query)).rows.map((entry: { row?: Record<string, unknown> }) => {
              if (beforeUpgrade && key === 'payments')
                return { row: { archived_at: null, ...entry.row } };
              if (beforeUpgrade && key === 'invoices')
                return { row: { last_successful_inquiry_at: null, ...entry.row } };
              return entry;
            }),
          ]),
        ),
      ) as Record<string, unknown[]>;
    try {
      let before: Record<string, unknown[]> | null = null;
      if (from !== null) {
        await migrate(handle.db, { migrationsFolder: upTo(from) });
        await client.query(SEED);
        if (extra !== null) await client.query(extra.seed);
        before = await read(true);
      }
      await migrate(handle.db, { migrationsFolder: migrationsFolder() });
      if (from === null)
        await client.query(SEED.replace(/INSERT INTO payment_gateway_domain_settings[^;]*;/u, ''));
      const count = async (query: string) =>
        Number((await client.query<{ n: string }>(query)).rows[0]?.n);
      return {
        before,
        after: await read(),
        lanes: (
          await client.query(
            `SELECT DISTINCT payment_lane, digital_account_id FROM gateway_invoices`,
          )
        ).rows as unknown[],
        digitalKeys: await count(`SELECT count(*) AS n FROM digital_gateway_credentials`),
        digitalSettings: (
          await client.query(
            `SELECT provider, enabled, rollout_audience AS audience
               FROM payment_gateway_domain_settings ORDER BY provider`,
          )
        ).rows as unknown[],
        switchedOff: (
          await client.query(
            `SELECT entity_id, before, after FROM audit_logs
              WHERE actor_label = 'migration:0454_review_corrections' ORDER BY entity_id`,
          )
        ).rows as unknown[],
        extra: extra === null ? null : ((await client.query(extra.read)).rows as unknown[]),
        columns: (
          await client.query(`SELECT table_name, column_name, data_type, is_nullable, column_default
            FROM information_schema.columns WHERE table_schema = 'public' ORDER BY 1, 2`)
        ).rows as unknown[],
        constraints: (
          await client.query(`SELECT conrelid::regclass::text AS on_table, conname,
            pg_get_constraintdef(oid) AS rule FROM pg_constraint
            WHERE connamespace = 'public'::regnamespace ORDER BY 1, 2`)
        ).rows as unknown[],
      };
    } finally {
      await client.end();
      await handle.close();
    }
  }

  it('gives a clean install and both upgrades one schema, and leaves ordinary payments alone', async () => {
    const clean = await installed(null);
    for (const from of [443, 447]) {
      const upgraded = await installed(from);
      expect(upgraded.after, `from ${String(from)}`).toEqual(upgraded.before);
      expect(upgraded.before?.['keys']).toHaveLength(2);
      expect(upgraded).toMatchObject({
        lanes: [{ payment_lane: 'ORDINARY', digital_account_id: null }],
        digitalKeys: 0,
        digitalSettings: [
          { provider: 'CENTRALPAY', enabled: false, audience: 'ALL' },
          { provider: 'NOWPAYMENTS', enabled: false, audience: 'ALL' },
          { provider: 'TELEGRAM_STARS', enabled: true, audience: 'ALL' },
          { provider: 'TONPAYS_V2', enabled: false, audience: 'ALL' },
          { provider: 'WALLET', enabled: false, audience: 'ALL' },
        ],
        switchedOff: [
          ['NOWPAYMENTS', true, 'ALL'],
          ['TONPAYS_V2', false, 'AUTHORIZED_ADMINS'],
          ['WALLET', true, 'ALL'],
        ].map(([provider, enabled, rolloutAudience]) => ({
          entity_id: `DIGITAL:${String(provider)}`,
          before: { enabled, rolloutAudience },
          after: { enabled: false, rolloutAudience: 'ALL' },
        })),
      });
      expect(upgraded.columns).toEqual(clean.columns);
      expect(upgraded.constraints).toEqual(clean.constraints);
    }
    expect(clean).toMatchObject({ digitalKeys: 0, digitalSettings: [], switchedOff: [] });
  }, 600_000);

  it('preserves ordinary payments and existing policy choices from v1.15.0', async () => {
    const upgraded = await installed(467);
    expect(upgraded.after).toEqual(upgraded.before);
    expect(upgraded.before?.['payments']).toHaveLength(1);
    expect(upgraded.before?.['invoices']).toHaveLength(1);
    expect(upgraded.switchedOff).toEqual([]);
  }, 600_000);

  it('keeps every choice made since the last delivery, and turns nothing new on', async () => {
    const group = '00000000-0000-4000-8000-0000000000a0';
    const topic = (n: number, category: string, rest: string) =>
      `INSERT INTO ops_log_topics (id, tenant_id, group_id, chat_id, category, state,
         message_thread_id, creation_claim_token, creation_claimed_until, updated_at)
       VALUES ('00000000-0000-4000-8000-0000000000b${String(n)}', '${TENANT}', '${group}',
         '-100123', '${category}', ${rest}, '2026-12-01T00:00:00Z');`;
    const clean = await installed(null);
    const upgraded = await installed(454, {
      seed: `INSERT INTO bot_instances (id, tenant_id, username, token_ciphertext, token_key_id)
          VALUES ('${group}', '${TENANT}', 'upgrade_bot', 'sealed', 'k1');
        INSERT INTO ops_log_groups (id, tenant_id, bot_instance_id, chat_id, title, status, connected_at)
          VALUES ('${group}', '${TENANT}', '${group}', '-100123', 'Reports', 'CONNECTED', now());
        ${topic(1, 'PAYMENTS', "'READY', 77, NULL, NULL")}
        ${topic(2, 'ORDERS', "'PENDING', NULL, '00000000-0000-4000-8000-0000000000c1', '2026-12-01T00:01:00Z'")}`,
      read: `SELECT category, state, message_thread_id::int AS thread,
          creation_asked_at IS NOT NULL AS asked FROM ops_log_topics ORDER BY category`,
    });
    expect(upgraded.after).toEqual(upgraded.before);
    expect(upgraded.columns).toEqual(clean.columns);
    expect(upgraded.constraints).toEqual(clean.constraints);
    // The digital methods are as the owner left them: nothing is switched on or off again.
    expect(upgraded.digitalSettings).toEqual([
      { provider: 'CENTRALPAY', enabled: false, audience: 'ALL' },
      { provider: 'NOWPAYMENTS', enabled: true, audience: 'ALL' },
      { provider: 'TELEGRAM_STARS', enabled: true, audience: 'ALL' },
      { provider: 'TONPAYS_V2', enabled: false, audience: 'AUTHORIZED_ADMINS' },
      { provider: 'WALLET', enabled: true, audience: 'ALL' },
    ]);
    // The topics that exist keep their ids, a request that may have reached Telegram is not
    // repeated, and the migration adds no topic: the worker does, after the upgrade.
    expect(upgraded.extra).toEqual([
      { category: 'ORDERS', state: 'PENDING', thread: null, asked: true },
      { category: 'PAYMENTS', state: 'READY', thread: 77, asked: false },
    ]);
  }, 600_000);
});
