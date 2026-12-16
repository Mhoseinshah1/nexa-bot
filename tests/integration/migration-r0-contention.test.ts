import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  migrationsFolder,
  runMigrations,
} from '../../apps/api/src/infrastructure/persistence/migrate';
import { expectedMigrations } from '../../apps/api/src/infrastructure/persistence/migration-state';
import { testOwnerDatabaseUrl } from './harness';

describe('0414 writer contention on a private PostgreSQL database', () => {
  const name = `nexa_r0_lock_${randomUUID().replaceAll('-', '')}`;
  const source = migrationsFolder();
  const expected = expectedMigrations(source);
  const journalEntry = expected.find(({ tag }) => tag === '0414_r0_business_domains');
  if (journalEntry === undefined) throw new Error('0414 is missing from the migration journal');
  const target = journalEntry;
  const appName = 'nexa_test_r0_migration';
  const baseUrl = testOwnerDatabaseUrl();
  const scratch = new URL(baseUrl);
  scratch.pathname = `/${name}`;
  const migrationUrl = new URL(scratch);
  migrationUrl.searchParams.set('application_name', appName);
  const control = new Client(baseUrl);
  const admin = new Client(scratch.toString());
  const blocker = new Client(scratch.toString());
  const orderWriter = new Client(scratch.toString());
  const paymentWriter = new Client(scratch.toString());
  const builder = new Client({
    connectionString: scratch.toString(),
    application_name: 'nexa_test_r0_index',
  });
  let created = false;
  let orderId: string;
  let paymentId: string;

  beforeAll(async () => {
    await control.connect();
    await control.query(`CREATE DATABASE "${name}"`);
    created = true;
    await Promise.all(
      [admin, blocker, orderWriter, paymentWriter, builder].map((client) => client.connect()),
    );
    const prefix = await mkdtemp(join(tmpdir(), 'nexa-r0-contention-'));
    try {
      const journal = JSON.parse(await readFile(join(source, 'meta/_journal.json'), 'utf8')) as {
        entries: { tag: string }[];
      };
      journal.entries = journal.entries.slice(
        0,
        journal.entries.findIndex(({ tag }) => tag === target.tag),
      );
      await mkdir(join(prefix, 'meta'));
      await writeFile(join(prefix, 'meta/_journal.json'), JSON.stringify(journal));
      await Promise.all(
        journal.entries.map(({ tag }) =>
          copyFile(join(source, `${tag}.sql`), join(prefix, `${tag}.sql`)),
        ),
      );
      await migrate(drizzle(admin), { migrationsFolder: prefix });
    } finally {
      await rm(prefix, { recursive: true, force: true });
    }

    const tenant = randomUUID();
    const customer = randomUUID();
    const panel = randomUUID();
    const product = randomUUID();
    orderId = randomUUID();
    paymentId = randomUUID();
    await admin.query(
      "INSERT INTO tenants (id, kind, slug, display_name) VALUES ($1,'PRIMARY','r0-contention','R0')",
      [tenant],
    );
    await admin.query(
      'INSERT INTO customers (id, tenant_id, telegram_user_id) VALUES ($1,$2,7123456)',
      [customer, tenant],
    );
    await admin.query(
      "INSERT INTO panels (id,tenant_id,name,provider_type,base_url,status) VALUES ($1,$2,'R0','sanaei','https://r0.example.test','ACTIVE')",
      [panel, tenant],
    );
    await admin.query(
      `INSERT INTO products
      (id,tenant_id,title,status,duration_days,traffic_bytes,panel_id,price_amount,price_currency)
      VALUES ($1,$2,'R0','ACTIVE',30,1073741824,$3,100000,'IRT')`,
      [product, tenant, panel],
    );
    await admin.query(
      `INSERT INTO orders
      (id,tenant_id,customer_id,purpose,product_id,panel_id,line_title,line_duration_days,
       line_traffic_bytes,line_unit_price_amount,subtotal_amount,total_amount,currency,quote)
      VALUES ($1,$2,$3,'NEW_SERVICE',$4,$5,'R0',30,1073741824,100000,100000,100000,'IRT','{}')`,
      [orderId, tenant, customer, product, panel],
    );
    await admin.query(
      `INSERT INTO payments
      (id,tenant_id,customer_id,order_id,method,amount,currency,reference,expires_at,gateway_provider)
      VALUES ($1,$2,$3,$4,'MANUAL_TRANSFER',100000,'IRT','r0-contention',now()+interval '1 hour','MANUAL_TRANSFER')`,
      [paymentId, tenant, customer, orderId],
    );
  }, 120_000);

  afterAll(async () => {
    await Promise.allSettled(
      [admin, blocker, orderWriter, paymentWriter, builder].map((client) => client.end()),
    );
    if (created) await control.query(`DROP DATABASE "${name}"`);
    await control.end();
  });

  async function history() {
    return (
      await admin.query<{ hash: string }>(
        'SELECT hash FROM drizzle.__drizzle_migrations WHERE created_at = $1',
        [target.when],
      )
    ).rows;
  }

  async function assertNotApplied() {
    expect(await history()).toEqual([]);
    const { rows } = await admin.query<{ count: number }>(`
      SELECT count(*)::int AS count FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name IN ('orders','payments') AND column_name = 'business_domain'
    `);
    expect(rows[0]?.count).toBe(0);
  }

  async function writes() {
    async function write(client: Client, statement: string, id: string) {
      const started = performance.now();
      const result = await client.query(statement, [id]);
      expect(result.rowCount).toBe(1);
      return performance.now() - started;
    }
    return Promise.all([
      write(orderWriter, 'UPDATE orders SET updated_at = clock_timestamp() WHERE id = $1', orderId),
      write(
        paymentWriter,
        'UPDATE payments SET updated_at = clock_timestamp() WHERE id = $1',
        paymentId,
      ),
    ]);
  }

  async function until<T>(read: () => Promise<T | undefined>): Promise<T> {
    const end = performance.now() + 8_000;
    while (performance.now() < end) {
      const result = await read();
      if (result !== undefined) return result;
      await delay(10);
    }
    throw new Error('Timed out waiting for the PostgreSQL contention cue');
  }

  it.each([
    ['payments', 'LOCK TABLE payments IN ACCESS SHARE MODE'],
    ['service_commercial_actions', 'LOCK TABLE service_commercial_actions IN ROW EXCLUSIVE MODE'],
  ])('backs out already-acquired locks immediately when %s is busy', async (table, lock) => {
    await blocker.query('BEGIN');
    try {
      await blocker.query(lock);
      await delay(2_100); // The conflicting transaction predates the entire writer budget.
      const started = performance.now();
      await expect(runMigrations(migrationUrl.toString())).rejects.toMatchObject({
        cause: { code: '55P03', message: expect.stringContaining(table) },
      });
      const refusedMs = performance.now() - started;
      const writerMs = await writes();
      console.info('0414 NOWAIT', { table, refusedMs, writerMs });
      expect(refusedMs).toBeLessThan(2_000);
      expect(Math.max(...writerMs)).toBeLessThan(2_000);
      await assertNotApplied();
    } finally {
      await blocker.query('ROLLBACK');
    }
  });

  it.each(['timeout', 'cancel'] as const)(
    'rolls back earlier DDL and releases both writers on %s',
    async (kind) => {
      // At ddl_command_end each ALTER has already changed the catalog inside the
      // transaction. The first sleep completes and the second must share the same deadline.
      await admin.query(`
      CREATE SEQUENCE r0_alter_count;
      CREATE FUNCTION r0_slow_alter() RETURNS event_trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF current_setting('application_name') = '${appName}' THEN
          PERFORM nextval('r0_alter_count');
          PERFORM pg_sleep(0.9);
        END IF;
      END;
      $$;
      CREATE EVENT TRIGGER r0_slow_alter ON ddl_command_end
        WHEN TAG IN ('ALTER TABLE') EXECUTE FUNCTION r0_slow_alter();
    `);
      const attempt = runMigrations(migrationUrl.toString()).catch((error: unknown) => error);
      try {
        const pid = await until(async () => {
          const { rows } = await admin.query<{ pid: number }>(
            `
          SELECT pid FROM pg_stat_activity WHERE application_name = $1 AND wait_event = 'PgSleep'
        `,
            [appName],
          );
          return rows[0]?.pid;
        });
        const blockedWrites = writes();
        if (kind === 'cancel') {
          await until(async () => {
            const { rows } = await admin.query<{ count: number }>(
              `
            SELECT count(*)::int AS count FROM pg_stat_activity
            WHERE $1::integer = ANY(pg_blocking_pids(pid)) AND datname = current_database()
          `,
              [pid],
            );
            return rows[0]?.count === 2 ? true : undefined;
          });
          expect(
            (await admin.query('SELECT pg_cancel_backend($1) AS cancelled', [pid])).rows[0]
              ?.cancelled,
          ).toBe(true);
        }
        expect(await attempt).toMatchObject({
          cause: {
            code: '57014',
            message: expect.stringContaining(
              kind === 'timeout' ? 'statement timeout' : 'user request',
            ),
          },
        });
        const writerMs = await blockedWrites;
        if (kind === 'timeout') {
          const { rows } = await admin.query<{ attempts: number }>(
            'SELECT last_value::int AS attempts FROM r0_alter_count',
          );
          expect(rows[0]?.attempts).toBe(2);
        }
        console.info('0414 interruption', { kind, writerMs });
        expect(Math.max(...writerMs)).toBeLessThan(2_000);
        await assertNotApplied();
      } finally {
        await attempt;
        await admin.query(
          'DROP EVENT TRIGGER r0_slow_alter; DROP FUNCTION r0_slow_alter(); DROP SEQUENCE r0_alter_count;',
        );
      }
    },
  );

  it('retries once and recovers a cancelled online index build without duplicating history', async () => {
    await runMigrations(migrationUrl.toString());
    const migrated = [{ hash: target.hash }];
    expect(await history()).toEqual(migrated);
    const index = 'orders_tenant_domain_cursor_idx';
    await admin.query(`DROP INDEX "${index}"`);
    const state = async () =>
      (
        await admin.query<{ indisvalid: boolean; indisready: boolean }>(
          'SELECT indisvalid, indisready FROM pg_index WHERE indexrelid = to_regclass($1)',
          [index],
        )
      ).rows[0];
    await blocker.query('BEGIN');
    await blocker.query('LOCK TABLE orders IN ROW EXCLUSIVE MODE');
    const interrupted = builder
      .query(
        `
      CREATE INDEX CONCURRENTLY "${index}" ON orders (tenant_id, business_domain, id)
    `,
      )
      .catch((error: unknown) => error);
    try {
      await until(async () => ((await state())?.indisvalid === false ? true : undefined));
      const writerMs = await writes();
      console.info('0414 online build', { writerMs });
      expect(Math.max(...writerMs)).toBeLessThan(2_000);
      const { rows } = await admin.query(`
        SELECT pg_cancel_backend(pid) AS cancelled FROM pg_stat_activity
          WHERE application_name = 'nexa_test_r0_index' AND datname = current_database()
      `);
      expect(rows[0]?.cancelled).toBe(true);
      expect(await interrupted).toMatchObject({ code: '57014' });
      expect((await state())?.indisvalid).toBe(false);
    } finally {
      await blocker.query('ROLLBACK');
      await interrupted;
    }
    await runMigrations(migrationUrl.toString());
    expect(await state()).toEqual({ indisvalid: true, indisready: true });
    expect(await history()).toEqual(migrated);
  }, 120_000);
});
