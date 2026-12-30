import { fileURLToPath } from 'node:url';
import { createServer, connect, type Server, type Socket } from 'node:net';
import { randomBytes } from 'node:crypto';
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from 'pg';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BACKUP_PART_MAX_BYTES, PLATFORM_ERROR_CODES, type BackupManifest } from '@nexa/contracts';
import { planArchiveParts } from '../../apps/api/src/modules/platform/backup/infrastructure/archive-parts';
import { createTestContext, testConfig, type TestContext } from './harness';
import { SEED_IDS } from '../../apps/api/src/infrastructure/persistence/seed';
import { checksumFile } from '../../apps/api/src/modules/platform/backup/infrastructure/archive';
import { PostgresDatabaseTools } from '../../apps/api/src/modules/platform/backup/infrastructure/pg-tools';
import { FilesystemBackupWorkspaces } from '../../apps/api/src/modules/platform/backup/infrastructure/workspace';
import { BackupService } from '../../apps/api/src/modules/platform/backup/application/backup.service';
import { cmdRun, pointAtInstallation } from '../../apps/api/src/backup.cli';
import type { DeliveryAttempt } from '../../apps/api/src/modules/platform/backup/application/ports';
import {
  BACKUP_TABLE_DATA_EXCLUSIONS,
  manifestExclusions,
} from '../../apps/api/src/modules/platform/backup/infrastructure/backup-exclusions';

/**
 * The backup pipeline against a real PostgreSQL, a real `pg_dump` and a real
 * `pg_restore`.
 *
 * This file exists because the unit tests cannot prove the one claim that
 * matters: that the artifact can be turned back into a database. Everything
 * here goes through the real tools, the real archive format and the real
 * partial unique index — no fake stands in for any of them.
 */

function urlFor(database: string): string {
  const url = new URL(testConfig().DATABASE_URL);
  url.pathname = `/${database}`;
  return url.toString();
}

async function maintenance<T>(fn: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: urlFor('postgres') });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

async function databaseExists(name: string): Promise<boolean> {
  return maintenance(async (client) => {
    const result = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
    return result.rowCount === 1;
  });
}

/** The compiled migrator's path, as the container resolves it. */
const MIGRATOR = fileURLToPath(
  new URL('../../apps/api/src/infrastructure/persistence/migrate.ts', import.meta.url),
);

describe('backup against a real database', () => {
  let context: TestContext;
  let workDir: string;
  /** Every delivery attempt, so "was it delivered" is a fact and not a spy. */
  let delivered: { kind: 'document' | 'message'; caption: string; bytes: number }[];
  let nextDelivery: DeliveryAttempt;
  let deliveryConfigured: boolean;

  beforeAll(async () => {
    context = await createTestContext();
  }, 60_000);

  afterAll(async () => {
    await context.close();
    await rm(workDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await context.reset();
    workDir = await mkdtemp(join(tmpdir(), 'nexa-backup-it-'));
    delivered = [];
    nextDelivery = { state: 'SUCCEEDED', detail: null };
    deliveryConfigured = true;
  });

  /**
   * A service wired to the REAL tools, archive and repository.
   *
   * Only the Telegram transport is substituted, and only because delivering to
   * Telegram from a test would need an account and a network. Everything it
   * records — the caption, the byte count, whether a document or a message went
   * — is asserted from the artifact on disk, so the substitution cannot hide a
   * pipeline that delivered the wrong thing.
   */
  function service(
    overrides: {
      leaseOwner?: string;
      workDir?: string;
      partBytes?: number;
      verifyServer?: { host: string; port: string };
      tools?: PostgresDatabaseTools;
    } = {},
  ): BackupService {
    const config = testConfig();
    const tools =
      overrides.tools ??
      new PostgresDatabaseTools({
        databaseUrl: config.DATABASE_URL,
        verifyServer: overrides.verifyServer,
        dumpTimeoutMs: 120_000,
        restoreTimeoutMs: 120_000,
        // The migrator this release ships. Only ever used to migrate a restored
        // CANDIDATE forward; no case here exercises it, and it is required rather
        // than optional so a process that could need it cannot be built without one.
        migratorEntrypoint: MIGRATOR,
      });
    return new BackupService({
      // NEXA-BACKUP-DELIVERY: a resend's pause never really waits in a test.
      sleep: async () => {},
      runs: context.container.backupRuns,
      tools,
      archiver: context.container.backupArchiver,
      workspaces: new FilesystemBackupWorkspaces(overrides.workDir ?? workDir),
      delivery: {
        get configured() {
          return deliveryConfigured;
        },
        async sendDocument(input) {
          // Read the bytes that would go over the wire, so the "no plaintext is
          // ever delivered" assertion is about the actual file rather than
          // about a path string. A part of a split archive is a RANGE (E4).
          const whole = await readFile(input.archivePath);
          const bytes =
            input.range === undefined ? whole : whole.subarray(input.range.start, input.range.end);
          delivered.push({ kind: 'document', caption: input.caption, bytes: bytes.length });
          deliveredBodies.push(bytes);
          return nextDelivery.state === 'SUCCEEDED'
            ? { ...nextDelivery, messageId: delivered.length }
            : nextDelivery;
        },
        async sendMessage(text) {
          delivered.push({ kind: 'message', caption: text, bytes: 0 });
          return nextDelivery;
        },
      },
      clock: context.container.clock,
      ids: context.container.ids,
      installationId: () => 'integration-installation',
      // The REAL recorder and the seeded tenant, so a failed run's condition is
      // written to the real `operational_events` table with its real dedupe and
      // recovery semantics rather than to a fake that agrees with itself.
      opsLog: context.container.opsLog,
      quietOpsLog: context.container.opsLog,
      scope: () => ({ tenantId: SEED_IDS.tenantA as never, botInstanceId: null }),
      logger: { info() {}, warn() {}, error() {} },
      leaseOwner: overrides.leaseOwner ?? `test:${randomBytes(4).toString('hex')}`,
      parts: {
        plan: (input) =>
          planArchiveParts({ ...input, partBytes: overrides.partBytes ?? BACKUP_PART_MAX_BYTES }),
      },
      restoreCommand: 'botctl restore --target <db> <parts>',
    });
  }

  const deliveredBodies: Buffer[] = [];

  it('dumps, checksums, encrypts, restores into a scratch database and delivers', async () => {
    const outcome = await service().run('MANUAL');
    expect(outcome.kind).toBe('COMPLETED');
    if (outcome.kind !== 'COMPLETED') throw new Error('unreachable');
    const run = outcome.run;

    expect(run.state).toBe('SUCCEEDED');
    expect(run.stage).toBe('CLEANUP');
    // A real dump of a real migrated database is not small, and is certainly
    // not zero — the failure that would restore perfectly and hold nothing.
    expect(Number(run.dumpBytes)).toBeGreaterThan(10_000);
    expect(run.checksum).toMatch(/^[0-9a-f]{64}$/);
    expect(run.verifiedAt).not.toBeNull();
    expect(run.deliveryState).toBe('SUCCEEDED');
    expect(run.cleanupOk).toBe(true);
    expect(delivered).toHaveLength(1);
    expect(delivered[0]?.kind).toBe('document');
  }, 180_000);

  it('delivers ciphertext, never the plaintext dump', async () => {
    const outcome = await service().run('MANUAL');
    if (outcome.kind !== 'COMPLETED') throw new Error('unreachable');
    const body = deliveredBodies.at(-1);
    expect(body).toBeDefined();
    if (body === undefined) throw new Error('unreachable');

    // A pg_dump custom-format archive begins with the literal ASCII `PGDMP`.
    // If the plaintext had been delivered — or written through the encryption —
    // this signature would be at the front of the delivered bytes.
    expect(body.subarray(0, 5).toString('ascii')).not.toBe('PGDMP');
    expect(body.subarray(0, 8).toString('ascii')).toBe('NEXABAK1');
    // And nowhere else in it either: this catches an archive that concatenated
    // the plaintext after a header rather than encrypting it.
    expect(body.includes(Buffer.from('PGDMP', 'ascii'))).toBe(false);
    // Table names from this schema are in the dump. None may be readable in the
    // delivered artifact.
    expect(body.includes(Buffer.from('panel_credentials', 'ascii'))).toBe(false);
    expect(body.includes(Buffer.from('operational_events', 'ascii'))).toBe(false);
  }, 180_000);

  it('leaves no plaintext dump on disk and drops the scratch database', async () => {
    const outcome = await service().run('MANUAL');
    if (outcome.kind !== 'COMPLETED') throw new Error('unreachable');
    const run = outcome.run;

    await expect(stat(join(workDir, run.id, 'dump.pgcustom'))).rejects.toThrow();
    await expect(stat(join(workDir, run.id, 'verify.pgcustom'))).rejects.toThrow();
    // The archive is deliberately retained; the plaintext is not.
    await expect(stat(join(workDir, run.id, 'archive.nxb'))).resolves.toBeDefined();

    const scratches = await maintenance(async (client) => {
      const result = await client.query(
        "SELECT datname FROM pg_database WHERE datname LIKE 'nexa_verify_%'",
      );
      return result.rows;
    });
    expect(scratches).toEqual([]);
    expect(run.cleanupOk).toBe(true);
  }, 180_000);

  it('produces an archive the operator restore path turns back into a database', async () => {
    // v0.9.7: rows in a table whose DATA the dump leaves out, and in the dedupe ledger,
    // which it never leaves out.
    await context.container.database.db.execute(sql`
      INSERT INTO admin_login_throttle
        (tenant_id, subject_kind, subject, failed_count, window_started_at, updated_at)
      VALUES (${SEED_IDS.tenantA}::uuid, 'USERNAME', 'someone', 3, now(), now())
    `);
    // A snapshot taken before redemption must not reissue the ticket on restore.
    // Keep the session itself for Telegram launch replay protection.
    const sessionId = context.container.ids.uuid();
    const customerId = context.container.ids.uuid();
    await context.container.database.db.execute(sql`
      INSERT INTO customers (id, tenant_id, telegram_user_id, first_name, status)
      VALUES (${customerId}, ${SEED_IDS.tenantA}, '700901', 'Backup', 'ACTIVE')
    `);
    await context.container.database.db.execute(sql`
      INSERT INTO miniapp_sessions
        (id, tenant_id, bot_instance_id, customer_id, telegram_user_id, init_data_hash,
         token_hash, auth_date, created_at, expires_at)
      VALUES (${sessionId}, ${SEED_IDS.tenantA}, ${SEED_IDS.botA1}, ${customerId}, '700901',
              repeat('a',64), repeat('b',64), now(), now(), now() + interval '1 hour')
    `);
    await context.container.database.db.execute(sql`
      INSERT INTO miniapp_download_grants (tenant_id, session_id, service_id, ticket_hash, proof, expires_at)
      VALUES (${SEED_IDS.tenantA}, ${sessionId}, ${context.container.ids.uuid()},
              repeat('c',64), repeat('d',64), now() + interval '90 seconds')
    `);
    const dedupeId = '01900000-0000-7000-8000-0000000b0001';
    await context.container.database.db.execute(sql`
      INSERT INTO processed_messages (consumer, message_id, processed_at)
      VALUES ('backup-test', ${dedupeId}::uuid, now())
    `);
    const outcome = await service().run('MANUAL');
    if (outcome.kind !== 'COMPLETED') throw new Error('unreachable');
    const run = outcome.run;

    const restoreDir = await mkdtemp(join(tmpdir(), 'nexa-restore-it-'));
    const target = `nexa_restore_${randomBytes(6).toString('hex')}`;
    try {
      const dumpPath = join(restoreDir, 'dump.pgcustom');
      const opened = await context.container.backupArchiver.open({
        archivePath: join(workDir, run.id, 'archive.nxb'),
        dumpPath,
      });

      // The checksum recorded on the run, the checksum in the manifest, and the
      // checksum of the bytes that came out are all the same number. That is
      // the whole claim the manifest makes, checked end to end.
      const actual = await checksumFile(dumpPath);
      expect(actual.checksum).toBe(run.checksum);
      expect(opened.manifest.checksum).toBe(run.checksum);
      // v0.9.7: exactly the closed list, each entry with the reason a restorer reads.
      expect(opened.manifest.exclusions).toEqual(manifestExclusions());
      expect(opened.manifest.exclusions.length).toBe(BACKUP_TABLE_DATA_EXCLUSIONS.length);
      for (const entry of opened.manifest.exclusions)
        expect(entry.reason.length).toBeGreaterThan(40);
      expect(opened.manifest.installationId).toBe('integration-installation');

      await maintenance((client) => client.query(`CREATE DATABASE "${target}"`));
      await context.container.backupTools.restoreInto({ database: target }, dumpPath);

      // The restored database holds the real schema, not a plausible-looking
      // subset: every table the application knows about must be there.
      const restored = new Client({ connectionString: urlFor(target) });
      await restored.connect();
      try {
        const tables = await restored.query(
          "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name",
        );
        const names = tables.rows.map((row: { table_name: string }) => row.table_name);
        for (const required of [
          'tenants',
          'admins',
          'panels',
          'panel_credentials',
          'outbox_messages',
          // Looks transient, is load-bearing: this is what stands between a
          // redelivered outbox message and a duplicated effect. A backup that
          // "tidied" it away would restore an installation that repeats work.
          'processed_messages',
          'backup_runs',
        ]) {
          expect(names).toContain(required);
        }

        // v0.9.7: the SCHEMA is complete — every table, column, index, constraint and
        // trigger of the live database is in the restored one, the excluded tables
        // included; only their rows are absent.
        const catalog = async (client: Client) => {
          const q = async (text: string) =>
            (await client.query<{ x: string }>(text)).rows.map((row) => row.x).sort();
          return {
            columns: await q(
              "SELECT table_name || '.' || column_name || ':' || data_type AS x FROM information_schema.columns WHERE table_schema = 'public'",
            ),
            indexes: await q("SELECT indexname AS x FROM pg_indexes WHERE schemaname = 'public'"),
            constraints: await q(
              "SELECT conrelid::regclass::text || '.' || conname AS x FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = 'public'",
            ),
            triggers: await q(
              "SELECT tgrelid::regclass::text || '.' || tgname AS x FROM pg_trigger WHERE NOT tgisinternal",
            ),
          };
        };
        const live = new Client({ connectionString: testConfig().DATABASE_URL });
        await live.connect();
        try {
          const expected = await catalog(live);
          expect(expected.columns.length).toBeGreaterThan(1000);
          expect(await catalog(restored)).toEqual(expected);
        } finally {
          await live.end();
        }
        for (const entry of BACKUP_TABLE_DATA_EXCLUSIONS) {
          const rows = await restored.query(`SELECT count(*)::int AS n FROM ${entry.table}`);
          expect(rows.rows[0], `${entry.table} restored with data`).toEqual({ n: 0 });
        }
        const session = await restored.query('SELECT 1 FROM miniapp_sessions WHERE id = $1', [
          sessionId,
        ]);
        expect(session.rowCount).toBe(1);
        // The dedupe ledger is never on the list.
        const ledger = await restored.query(
          'SELECT 1 FROM processed_messages WHERE message_id = $1',
          [dedupeId],
        );
        expect(ledger.rowCount).toBe(1);
      } finally {
        await restored.end();
      }
    } finally {
      await maintenance((client) =>
        client.query(`DROP DATABASE IF EXISTS "${target}" WITH (FORCE)`),
      );
      await rm(restoreDir, { recursive: true, force: true });
    }
  }, 180_000);

  /**
   * A TCP relay standing in for the `backup-verify` service: a second address that reaches a
   * PostgreSQL server, counting every connection made through it. The relay is the only way
   * the test can tell WHERE the verification connected — the server behind it is the suite's
   * own, which is what CI has — and the compose test holds what the real service is.
   */
  async function relayToDatabase(): Promise<{
    server: Server;
    port: number;
    connections: () => number;
    close: () => Promise<void>;
  }> {
    const target = new URL(testConfig().DATABASE_URL);
    let count = 0;
    const open = new Set<Socket>();
    const server = createServer((socket) => {
      count += 1;
      const upstream = connect(Number(target.port || '5432'), target.hostname);
      open.add(socket);
      open.add(upstream);
      const close = () => {
        socket.destroy();
        upstream.destroy();
        open.delete(socket);
        open.delete(upstream);
      };
      socket.pipe(upstream).pipe(socket);
      for (const side of [socket, upstream]) {
        side.on('error', close);
        side.on('close', close);
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('no relay address');
    return {
      server,
      port: address.port,
      connections: () => count,
      close: () =>
        new Promise<void>((resolve) => {
          for (const side of open) side.destroy();
          server.close(() => resolve());
        }),
    };
  }

  /** The scratch databases on the cluster now (a shared CI cluster may hold others'). */
  const scratchDatabases = async (): Promise<Set<string>> =>
    maintenance(async (client) => {
      const result = await client.query<{ datname: string }>(
        "SELECT datname FROM pg_database WHERE datname LIKE 'nexa_verify_%'",
      );
      return new Set(result.rows.map((row) => row.datname));
    });

  it('v0.9.7: runs the verification on the dedicated server it is given', async () => {
    const before = await scratchDatabases();
    const relay = await relayToDatabase();
    try {
      const outcome = await service({
        verifyServer: { host: '127.0.0.1', port: String(relay.port) },
      }).run('MANUAL');
      expect(outcome.kind).toBe('COMPLETED');
      if (outcome.kind !== 'COMPLETED') return;
      expect(outcome.run.verifiedAt).not.toBeNull();
      // CREATE DATABASE, the emptiness check, pg_restore, the two inspections, DROP: every
      // one of them through the verification server's address.
      expect(relay.connections()).toBeGreaterThanOrEqual(6);
      // Its scratch database was dropped there too.
      expect(await scratchDatabases()).toEqual(before);
      expect(delivered.filter((d) => d.kind === 'document').length).toBeGreaterThan(0);
    } finally {
      await relay.close();
    }
  }, 180_000);

  it('v0.9.7: a verification server that cannot be reached fails the run; it never falls back to the live one', async () => {
    const before = await scratchDatabases();
    const relay = await relayToDatabase();
    const port = relay.port;
    await relay.close();
    const outcome = await service({ verifyServer: { host: '127.0.0.1', port: String(port) } }).run(
      'MANUAL',
    );
    if (outcome.kind !== 'COMPLETED') throw new Error(outcome.kind);
    expect(outcome.run.state).toBe('FAILED');
    expect(outcome.run.stage).toBe('VERIFY_RESTORE');
    expect(outcome.run.failureCode).toBe(PLATFORM_ERROR_CODES.BACKUP_VERIFICATION_FAILED);
    expect(outcome.run.verifiedAt).toBeNull();
    // Nothing was delivered: DELIVER is reachable only from a VERIFY_RESTORE that passed.
    expect(delivered).toEqual([]);
    // And nothing was created on the live server in its place.
    expect(await scratchDatabases()).toEqual(before);
  }, 180_000);

  it('refuses the live database as a restore target, by NAME and before anything else', async () => {
    const live = new PostgresDatabaseTools({
      databaseUrl: testConfig().DATABASE_URL,
      dumpTimeoutMs: 60_000,
      restoreTimeoutMs: 60_000,
      // The migrator this release ships. Only ever used to migrate a restored
      // CANDIDATE forward; no case here exercises it, and it is required rather
      // than optional so a process that could need it cannot be built without one.
      migratorEntrypoint: MIGRATOR,
    });
    // The MESSAGE, not only the code. The live database also has tables, so the
    // emptiness check below would refuse it too and produce the same code — a
    // falsification run proved that deleting the live-target guard entirely
    // left this test green. The two refusals mean different things and only one
    // of them is the catastrophe guard, so the test names which fired.
    await expect(
      live.restoreInto({ database: live.databaseName }, '/nonexistent'),
    ).rejects.toMatchObject({
      code: 'backup.unsafe_restore_target',
      message: expect.stringContaining('that is the database this installation is running on'),
    });
  });

  it('refuses a restore target that already holds tables', async () => {
    const target = `nexa_populated_${randomBytes(6).toString('hex')}`;
    await maintenance((client) => client.query(`CREATE DATABASE "${target}"`));
    const client = new Client({ connectionString: urlFor(target) });
    await client.connect();
    try {
      await client.query('CREATE TABLE something (id int)');
    } finally {
      await client.end();
    }
    try {
      await expect(
        context.container.backupTools.restoreInto({ database: target }, '/nonexistent'),
      ).rejects.toMatchObject({ code: 'backup.unsafe_restore_target' });
    } finally {
      await maintenance((c) => c.query(`DROP DATABASE IF EXISTS "${target}" WITH (FORCE)`));
    }
  }, 60_000);

  it('fails the run and delivers nothing when the archive cannot be restored', async () => {
    // The archive is intact; the DUMP inside it is not a dump. This is the
    // shape a corrupted or truncated backup takes when the encryption is fine,
    // and it must not be delivered as though it were a backup.
    const broken = service();
    const tools = new PostgresDatabaseTools({
      databaseUrl: testConfig().DATABASE_URL,
      dumpTimeoutMs: 60_000,
      restoreTimeoutMs: 60_000,
      // The migrator this release ships. Only ever used to migrate a restored
      // CANDIDATE forward; no case here exercises it, and it is required rather
      // than optional so a process that could need it cannot be built without one.
      migratorEntrypoint: MIGRATOR,
    });
    // Replace only `dump`, so everything downstream is the real implementation
    // operating on a genuinely unrestorable file.
    const sabotaged = Object.create(tools) as PostgresDatabaseTools & {
      dump: (destination: string) => Promise<{ databaseName: string; pgDumpVersion: string }>;
    };
    sabotaged.dump = async (destination: string) => {
      await writeFile(destination, Buffer.from('this is not a pg_dump custom archive'));
      return { databaseName: tools.databaseName, pgDumpVersion: 'pg_dump (PostgreSQL) 16.13' };
    };
    (broken as any).deps.tools = sabotaged;

    const outcome = await broken.run('MANUAL');
    if (outcome.kind !== 'COMPLETED') throw new Error('unreachable');
    expect(outcome.run.state).toBe('FAILED');
    expect(outcome.run.stage).toBe('VERIFY_RESTORE');
    expect(outcome.run.verifiedAt).toBeNull();
    expect(delivered).toEqual([]);
    // The unproven archive is gone, not left on disk where it would look like a
    // backup somebody could rely on.
    await expect(stat(join(workDir, outcome.run.id, 'archive.nxb'))).rejects.toThrow();
    // And the scratch database it created is gone too.
    expect(await databaseExists(outcome.run.stage)).toBe(false);
  }, 180_000);

  it('lets exactly one of several concurrent starts hold the installation', async () => {
    // The real constraint, exercised concurrently: a partial unique index over
    // `state = 'RUNNING'`. Four callers, distinct lease owners — which is what
    // separate worker replicas look like.
    const services = [0, 1, 2, 3].map((n) => service({ leaseOwner: `replica-${String(n)}` }));
    const outcomes = await Promise.all(services.map((s) => s.run('SCHEDULED')));

    const completedRuns = outcomes.filter((o) => o.kind === 'COMPLETED');
    const busy = outcomes.filter((o) => o.kind === 'BUSY');
    expect(completedRuns).toHaveLength(1);
    expect(busy).toHaveLength(3);

    // And the database agrees: exactly one row was ever created, so the losers
    // did not leave half-started runs behind.
    const rows = await context.container.backupRuns.latest(50);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.state).toBe('SUCCEEDED');
    // Only one dump was taken, so only one delivery happened.
    expect(delivered).toHaveLength(1);
  }, 300_000);

  it('reports the actual holder when it reports BUSY', async () => {
    const now = context.container.clock.now();
    const claim = await context.container.backupRuns.start({
      id: context.container.ids.uuid(),
      trigger: 'MANUAL',
      leaseOwner: 'holder',
      now,
    });
    expect(claim.claimed).toBe(true);

    const second = await service().run('SCHEDULED');
    expect(second.kind).toBe('BUSY');
    if (second.kind !== 'BUSY') throw new Error('unreachable');
    if (!claim.claimed) throw new Error('unreachable');
    expect(second.holder.id).toBe(claim.run.id);
    expect(second.holder.leaseOwner).toBe('holder');
  });

  it('releases a lock whose owner stopped reporting, by failing the run', async () => {
    const stale = new Date(context.container.clock.now().getTime() - 60 * 60 * 1000);
    const claim = await context.container.backupRuns.start({
      id: context.container.ids.uuid(),
      trigger: 'SCHEDULED',
      leaseOwner: 'a-process-that-died',
      now: stale,
    });
    if (!claim.claimed) throw new Error('unreachable');

    const outcome = await service().run('MANUAL');
    // The new run got the lock...
    expect(outcome.kind).toBe('COMPLETED');
    if (outcome.kind !== 'COMPLETED') throw new Error('unreachable');
    expect(outcome.run.state).toBe('SUCCEEDED');

    // ...and the abandoned one was CLOSED, not adopted. Its workspace was left
    // in place on purpose: the process that owned it may still be writing.
    const abandoned = await context.container.backupRuns.byId(claim.run.id);
    expect(abandoned?.state).toBe('FAILED');
    expect(abandoned?.failureCode).toBe('backup.lease_expired');
    expect(abandoned?.cleanupOk).toBe(false);
  }, 180_000);

  it('reports an abandoned run rather than only logging it', async () => {
    /*
     * Review finding 3, CONFIRMED. A reclaim means a backup was under way and its
     * process died — the worker SIGKILLed mid-dump, the container evicted, the host
     * rebooted — and the only trace was a `logger.warn`. No condition, no
     * notification.
     *
     * Worse than silent: the run that does the reclaiming goes on to SUCCEED and
     * reports `backup.run_ok`, which closes a condition that was never opened. So
     * an installation that lost a backup ended up looking exactly like one that did
     * not, which is the failure mode item B exists to remove.
     *
     * The run itself succeeding is what makes this case sharp: both events land, in
     * that order, and the assertion is that the FAILURE was recorded at all.
     */
    await pointAtInstallation(context.container);
    const stale = new Date(context.container.clock.now().getTime() - 60 * 60 * 1000);
    await context.container.backupRuns.start({
      id: context.container.ids.uuid(),
      trigger: 'SCHEDULED',
      leaseOwner: 'a-process-that-died',
      now: stale,
    });

    const outcome = await context.container.backup.run('MANUAL');
    expect(outcome.kind).toBe('COMPLETED');

    const events = await context.container.database.db.execute(
      sql`SELECT code FROM operational_events WHERE code = 'backup.run_failed'`,
    );
    expect((events.rows as unknown as readonly unknown[]).length).toBe(1);
  }, 180_000);

  it('refuses a write from a run whose lease was reclaimed', async () => {
    const stale = new Date(context.container.clock.now().getTime() - 60 * 60 * 1000);
    const claim = await context.container.backupRuns.start({
      id: context.container.ids.uuid(),
      trigger: 'SCHEDULED',
      leaseOwner: 'evicted',
      now: stale,
    });
    if (!claim.claimed) throw new Error('unreachable');

    await context.container.backupRuns.reclaimStale({
      staleBefore: context.container.clock.now(),
      now: context.container.clock.now(),
    });

    // The evicted process finally finishes and tries to report success. It must
    // change nothing: the row belongs to the takeover now, and a late SUCCEEDED
    // would report a completed backup for a run that was abandoned.
    await context.container.backupRuns.finish({
      id: claim.run.id,
      leaseOwner: 'evicted',
      state: 'SUCCEEDED',
      stage: 'CLEANUP',
      now: context.container.clock.now(),
      deliveryState: 'SUCCEEDED',
      cleanupOk: true,
    });

    const row = await context.container.backupRuns.byId(claim.run.id);
    expect(row?.state).toBe('FAILED');
    expect(row?.failureCode).toBe('backup.lease_expired');
    expect(row?.deliveryState).toBe('NOT_ATTEMPTED');
  });

  it('refuses a write naming the wrong lease owner even while the run is RUNNING', async () => {
    // The lease guard ON ITS OWN, with the state guard beside it still true.
    // Without this case the two are indistinguishable: a reclaimed run is
    // FAILED, so `state = 'RUNNING'` alone rejects the late write and deleting
    // `lease_owner` from the predicate leaves the suite green — which a
    // falsification run confirmed. Here the row is genuinely still RUNNING and
    // only the owner is wrong.
    const now = context.container.clock.now();
    const claim = await context.container.backupRuns.start({
      id: context.container.ids.uuid(),
      trigger: 'MANUAL',
      leaseOwner: 'the-real-owner',
      now,
    });
    if (!claim.claimed) throw new Error('unreachable');

    await context.container.backupRuns.progress({
      id: claim.run.id,
      stage: 'DELIVER',
      leaseOwner: 'an-impostor',
      now,
    });
    await context.container.backupRuns.finish({
      id: claim.run.id,
      leaseOwner: 'an-impostor',
      state: 'SUCCEEDED',
      stage: 'CLEANUP',
      now,
      deliveryState: 'SUCCEEDED',
      cleanupOk: true,
    });

    const row = await context.container.backupRuns.byId(claim.run.id);
    expect(row?.state).toBe('RUNNING');
    expect(row?.stage).toBe('DUMP');
    expect(row?.leaseOwner).toBe('the-real-owner');
  });

  it('keeps an undelivered but verified archive a success, and an unknown outcome unknown', async () => {
    nextDelivery = { state: 'OUTCOME_UNKNOWN', detail: 'the socket closed while uploading' };
    const outcome = await service().run('SCHEDULED');
    if (outcome.kind !== 'COMPLETED') throw new Error('unreachable');

    expect(outcome.run.state).toBe('SUCCEEDED');
    expect(outcome.run.verifiedAt).not.toBeNull();
    expect(outcome.run.deliveryState).toBe('OUTCOME_UNKNOWN');
    // NEXA-BACKUP-DELIVERY: sent three times (bounded), then left unknown — never "failed".
    expect(delivered).toHaveLength(3);

    const unknown = await context.container.backupRuns.withUnknownDelivery(10);
    expect(unknown.map((row) => row.id)).toEqual([outcome.run.id]);
  }, 180_000);

  it('writes no secret into the run row', async () => {
    const outcome = await service().run('MANUAL');
    if (outcome.kind !== 'COMPLETED') throw new Error('unreachable');

    const raw = await context.container.database.db.execute(
      `SELECT row_to_json(t)::text AS body FROM backup_runs t` as never,
    );
    const body = JSON.stringify(raw);
    const config = testConfig();
    expect(body).not.toContain(config.DATABASE_URL);
    expect(body).not.toContain('PGPASSWORD');
    expect(body.toLowerCase()).not.toContain('password');
    // The KEK is base64 and would be conspicuous. Its absence is asserted
    // rather than assumed, because the run row is the one place in this feature
    // that a key id and a key could plausibly be confused for each other.
    expect(body).not.toContain(config.SECRETS_KEK ?? 'no-kek-configured');
  }, 180_000);

  it('splits an archive above the part size into ranges whose concatenation IS the verified archive (E4)', async () => {
    // A real dump of the test database, split at 32 KiB so it has several parts.
    const outcome = await service({ partBytes: 32 * 1024 }).run('MANUAL');
    if (outcome.kind !== 'COMPLETED') throw new Error('unreachable');
    const run = outcome.run;
    expect(run.state).toBe('SUCCEEDED');
    expect(run.deliveryState).toBe('SUCCEEDED');
    const documents = delivered.filter((entry) => entry.kind === 'document');
    expect(run.partCount).toBe(documents.length);
    expect(documents.length).toBeGreaterThan(1);
    // The summary, once, after the parts.
    expect(delivered.at(-1)?.kind).toBe('message');
    expect(delivered.filter((entry) => entry.kind === 'message')).toHaveLength(1);
    const archive = await readFile(join(workDir, run.id, 'archive.nxb'));
    expect(Buffer.concat(deliveredBodies.slice(-documents.length))).toEqual(archive);
    const parts = await context.container.backupRuns.parts(run.id);
    expect(parts.map((part) => part.deliveryState).every((state) => state === 'SUCCEEDED')).toBe(
      true,
    );
    expect(parts.every((part) => part.telegramMessageId !== null)).toBe(true);
  }, 180_000);

  it('stops a dump that runs past its timeout, and kills the subprocess', async () => {
    /*
     * Item M of the hardening audit: the timeout branch in `pg-tools.ts` existed
     * and nothing reached it, because every test passes a generous timeout — and
     * the `binDir` hook that would make it reachable was unused.
     *
     * So this is the first exercise of the branch, through a REAL subprocess: a
     * `pg_dump` on `binDir` that sleeps far longer than the timeout allows. The
     * tool must reject rather than hang, classify it as `BACKUP_TOOL_FAILED`, and
     * say how long it waited — and it must take the child with it. A dump left
     * running holds a `pg_dump` connection to the database after the run that
     * started it has given up, which is the version of this that looks fine in
     * the application and shows up as a backend nobody can account for.
     */
    const bin = await mkdtemp(join(tmpdir(), 'nexa-fake-bin-'));
    try {
      const fake = join(bin, 'pg_dump');
      const pidFile = join(bin, 'pid');
      /*
       * The pid file path is BAKED INTO the script rather than passed in the
       * environment, and that is the production code asserting itself: `pg-tools`
       * builds a clean environment for the child — PATH, LC_ALL and the PG*
       * variables only — so nothing this process holds reaches it. A first version
       * of this test read `$NEXA_FAKE_PIDFILE` and got an empty path.
       *
       * The `exec` matters too: without it `sh` would be the child and `sleep` its
       * grandchild, so killing the child would leave the sleep behind. That is a
       * real property of the production code, and not the one under test here.
       */
      await writeFile(fake, `#!/bin/sh\necho "$$" > '${pidFile}'\nexec sleep 120\n`);
      await chmod(fake, 0o755);

      const tools = new PostgresDatabaseTools({
        databaseUrl: testConfig().DATABASE_URL,
        dumpTimeoutMs: 1_000,
        restoreTimeoutMs: 1_000,
        binDir: bin,
        // The migrator this release ships. Only ever used to migrate a restored
        // CANDIDATE forward; no case here exercises it, and it is required rather
        // than optional so a process that could need it cannot be built without one.
        migratorEntrypoint: MIGRATOR,
      });
      const started = Date.now();
      await expect(tools.dump(join(bin, 'out.pgcustom'))).rejects.toMatchObject({
        code: 'backup.dump_timeout',
      });
      /*
       * It gave up near its OWN deadline, not the child's and not the backstop's.
       *
       * The upper bound is what makes this a timeout test at all: without it, a
       * tool that simply waited out `sleep 120` would satisfy the rejection above.
       * And it is 4s rather than 30s deliberately — the SIGKILL backstop fires 5s
       * after SIGTERM, so a loose bound cannot tell "terminated promptly" from
       * "terminated five seconds late by the backstop". Measured: deleting the
       * `SIGTERM` leaves this case passing under a 30s bound and failing under
       * this one.
       */
      const waited = Date.now() - started;
      expect(waited).toBeGreaterThanOrEqual(900);
      expect(waited).toBeLessThan(4_000);

      // And the child is GONE. Asked of the operating system, because the point
      // is the process and not the promise: `kill(pid, 0)` throws ESRCH for a pid
      // that no longer exists.
      const pid = Number((await readFile(pidFile, 'utf8')).trim());
      expect(Number.isInteger(pid)).toBe(true);
      let alive = true;
      for (let attempt = 0; attempt < 60 && alive; attempt += 1) {
        try {
          process.kill(pid, 0);
          await new Promise((resolve) => setTimeout(resolve, 100));
        } catch {
          alive = false;
        }
      }
      expect(alive).toBe(false);
    } finally {
      await rm(bin, { recursive: true, force: true });
    }
  }, 60_000);

  it('kills a dump that ignores SIGTERM', async () => {
    /*
     * The BACKSTOP, which the case above cannot test: `sleep` dies on SIGTERM, so
     * removing the `SIGKILL` timer leaves that case green. This child traps SIGTERM
     * and keeps going, which is the state the backstop exists for — and the reason
     * it exists is that a dump still running holds a `pg_dump` connection and the
     * work directory of a run that has already been recorded as failed.
     *
     * Two rules, two cases, because one case covering both is a case that passes
     * when either is deleted.
     */
    const bin = await mkdtemp(join(tmpdir(), 'nexa-stubborn-bin-'));
    try {
      const pidFile = join(bin, 'pid');
      const fake = join(bin, 'pg_dump');
      /*
       * `trap '' TERM` ignores it outright, and no `exec`, because the shell has to
       * stay alive to do the ignoring.
       *
       * `exec >/dev/null 2>&1` after the pid is written is not tidiness. The
       * production code settles on the child's `close` event, which waits for the
       * stdio pipes to close as well as for the process to exit — so a descendant
       * still holding the inherited stdout keeps the promise pending for ever. A
       * first version of this fixture backgrounded `sleep` with the pipes
       * inherited, and the test hung for its full sixty seconds even though the
       * shell had been killed on time. `pg_dump` and `pg_restore` leave no such
       * descendant, which is why this is the fixture's problem and not the
       * product's; handing the orphan `/dev/null` is how the fixture stops lying
       * about it.
       */
      await writeFile(
        fake,
        `#!/bin/sh\ntrap '' TERM\necho "$$" > '${pidFile}'\nexec >/dev/null 2>&1\nsleep 120\n`,
      );
      await chmod(fake, 0o755);

      const tools = new PostgresDatabaseTools({
        databaseUrl: testConfig().DATABASE_URL,
        dumpTimeoutMs: 1_000,
        restoreTimeoutMs: 1_000,
        binDir: bin,
        // The migrator this release ships. Only ever used to migrate a restored
        // CANDIDATE forward; no case here exercises it, and it is required rather
        // than optional so a process that could need it cannot be built without one.
        migratorEntrypoint: MIGRATOR,
      });
      await expect(tools.dump(join(bin, 'out.pgcustom'))).rejects.toMatchObject({
        code: 'backup.dump_timeout',
      });

      const pid = Number((await readFile(pidFile, 'utf8')).trim());
      expect(Number.isInteger(pid)).toBe(true);
      // Up to 20s: SIGTERM at 1s, the backstop 5s after that, plus room for a
      // loaded runner. Without the backstop this child never dies at all.
      let alive = true;
      for (let attempt = 0; attempt < 200 && alive; attempt += 1) {
        try {
          process.kill(pid, 0);
          await new Promise((resolve) => setTimeout(resolve, 100));
        } catch {
          alive = false;
        }
      }
      expect(alive).toBe(false);
    } finally {
      await rm(bin, { recursive: true, force: true });
    }
  }, 60_000);

  /*
   * The dump watchdog (field, 2026-11-13: a manual backup read DUMP for almost two hours).
   * Three cases through the whole run: a dump that never ends (a fake `pg_dump` whose tree
   * must die), and a REAL `pg_dump` behind a REAL ACCESS EXCLUSIVE lock, once failing fast on
   * `--lock-wait-timeout` and once stopped by the watchdog with the lock it waited on recorded.
   */

  /** Holds ACCESS EXCLUSIVE on `processed_messages` until `release`, as a named session. */
  async function holdExclusiveLock(): Promise<{ release(): Promise<void>; pid: number }> {
    const client = new Client({
      connectionString: testConfig().DATABASE_URL,
      application_name: 'it-exclusive-holder',
    });
    await client.connect();
    await client.query('BEGIN');
    await client.query('LOCK TABLE processed_messages IN ACCESS EXCLUSIVE MODE');
    const pid = Number(
      (await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid,
    );
    return {
      pid,
      async release() {
        await client.query('ROLLBACK').catch(() => undefined);
        await client.end();
      },
    };
  }

  async function failureEvent(): Promise<string | null> {
    const events = await context.container.database.db.execute<{ message: string }>(
      sql`SELECT message FROM operational_events WHERE code = 'backup.run_failed'`,
    );
    return (events.rows as unknown as readonly { message: string }[])[0]?.message ?? null;
  }

  it('watchdog: a dump that never ends fails the run with backup.dump_timeout, kills its tree, tells the ops group and leaves no file', async () => {
    const bin = await mkdtemp(join(tmpdir(), 'nexa-endless-dump-'));
    try {
      // Writes a partial dump to the file it was given, starts a child of its own, and never
      // ends. `psql` is the real one, so the size and the session are read from PostgreSQL.
      await writeFile(
        join(bin, 'pg_dump'),
        [
          '#!/bin/sh',
          'if [ "$1" = "--version" ]; then echo "pg_dump (PostgreSQL) 16.1"; exit 0; fi',
          'out=""; prev=""',
          'for arg in "$@"; do if [ "$prev" = "--file" ]; then out="$arg"; fi; prev="$arg"; done',
          'printf "PGDMP partial" > "$out"',
          `echo "$$" > '${bin}/dump.pid'`,
          'sleep 600 </dev/null >/dev/null 2>&1 &',
          `echo "$!" > '${bin}/child.pid'`,
          'exec >/dev/null 2>&1',
          'while :; do sleep 1; done',
        ].join('\n'),
      );
      await writeFile(join(bin, 'psql'), '#!/bin/sh\nexec psql "$@"\n');
      await chmod(join(bin, 'pg_dump'), 0o755);
      await chmod(join(bin, 'psql'), 0o755);
      await pointAtInstallation(context.container);

      const tools = new PostgresDatabaseTools({
        databaseUrl: testConfig().DATABASE_URL,
        dumpTimeoutMs: 2_000,
        restoreTimeoutMs: 60_000,
        binDir: bin,
        migratorEntrypoint: MIGRATOR,
      });
      const outcome = await service({ tools }).run('MANUAL');
      if (outcome.kind !== 'COMPLETED') throw new Error('expected the run to finish');

      expect(outcome.run.state).toBe('FAILED');
      expect(outcome.run.stage).toBe('DUMP');
      expect(outcome.run.failureCode).toBe('backup.dump_timeout');
      expect(outcome.run.failureMessage).toContain('pg_dump did not finish within');
      // The real psql found no session for this fake, and said so rather than guessing.
      expect(outcome.run.failureMessage).toContain('no open database session');
      expect(outcome.run.cleanupOk).toBe(true);
      expect(delivered).toHaveLength(0);

      // The ops group is told, through the ordinary failed-backup condition.
      expect(await failureEvent()).toContain('backup.dump_timeout');

      // Nothing left behind: the run's directory is gone, partial dump and all.
      await expect(stat(join(workDir, outcome.run.id))).rejects.toMatchObject({ code: 'ENOENT' });

      // And the tree is dead: the fake pg_dump and the child it started.
      for (const file of ['dump.pid', 'child.pid']) {
        const pid = Number((await readFile(join(bin, file), 'utf8')).trim());
        let alive = true;
        for (let attempt = 0; attempt < 60 && alive; attempt += 1) {
          try {
            process.kill(pid, 0);
            await new Promise((resolve) => setTimeout(resolve, 100));
          } catch {
            alive = false;
          }
        }
        expect(alive).toBe(false);
      }
    } finally {
      await rm(bin, { recursive: true, force: true });
    }
  }, 60_000);

  it('watchdog: a table held ACCESS EXCLUSIVE fails the dump fast with backup.dump_lock_timeout, naming the table and its holder', async () => {
    await pointAtInstallation(context.container);
    const holder = await holdExclusiveLock();
    try {
      const tools = new PostgresDatabaseTools({
        databaseUrl: testConfig().DATABASE_URL,
        dumpTimeoutMs: 60_000,
        dumpLockWaitTimeoutMs: 1_500,
        restoreTimeoutMs: 60_000,
        migratorEntrypoint: MIGRATOR,
      });
      const started = Date.now();
      const outcome = await service({ tools }).run('MANUAL');
      if (outcome.kind !== 'COMPLETED') throw new Error('expected the run to finish');
      // Failed on the lock wait, long before the 60 s watchdog.
      expect(Date.now() - started).toBeLessThan(30_000);

      expect(outcome.run.state).toBe('FAILED');
      expect(outcome.run.failureCode).toBe('backup.dump_lock_timeout');
      expect(outcome.run.failureMessage).toContain(
        'could not take its ACCESS SHARE lock on processed_messages',
      );
      expect(outcome.run.failureMessage).toContain(
        `pid ${String(holder.pid)} "it-exclusive-holder" (AccessExclusiveLock`,
      );
      const message = await failureEvent();
      expect(message).toContain('backup.dump_lock_timeout');
      expect(message).toContain('processed_messages');
      await expect(stat(join(workDir, outcome.run.id))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await holder.release();
    }
  }, 60_000);

  it('watchdog: a dump stuck behind a lock past its deadline is stopped with the lock and its holder recorded', async () => {
    await pointAtInstallation(context.container);
    const holder = await holdExclusiveLock();
    try {
      const tools = new PostgresDatabaseTools({
        databaseUrl: testConfig().DATABASE_URL,
        dumpTimeoutMs: 3_000,
        // Longer than the watchdog, so the watchdog is what ends it.
        dumpLockWaitTimeoutMs: 60_000,
        restoreTimeoutMs: 60_000,
        migratorEntrypoint: MIGRATOR,
      });
      const outcome = await service({ tools }).run('MANUAL');
      if (outcome.kind !== 'COMPLETED') throw new Error('expected the run to finish');

      expect(outcome.run.state).toBe('FAILED');
      expect(outcome.run.failureCode).toBe('backup.dump_timeout');
      expect(outcome.run.failureMessage).toContain(
        'was waiting for AccessShareLock on processed_messages',
      );
      expect(outcome.run.failureMessage).toContain(
        `held by pid ${String(holder.pid)} "it-exclusive-holder" (AccessExclusiveLock`,
      );
      expect(await failureEvent()).toContain('pg_dump منتظر قفل جدول processed_messages بود');
      await expect(stat(join(workDir, outcome.run.id))).rejects.toMatchObject({ code: 'ENOENT' });

      // The real pg_dump's session is gone: the watchdog killed the client, and the server
      // ended its backend.
      let sessions = 1;
      for (let attempt = 0; attempt < 50 && sessions > 0; attempt += 1) {
        const rows = await context.container.database.db.execute(
          sql`SELECT 1 FROM pg_stat_activity WHERE application_name LIKE 'nexa-backup-dump-%'`,
        );
        sessions = (rows.rows as unknown as readonly unknown[]).length;
        if (sessions > 0) await new Promise((resolve) => setTimeout(resolve, 100));
      }
      expect(sessions).toBe(0);
    } finally {
      await holder.release();
    }
  }, 60_000);

  it('watchdog: the scheduler closes a run whose process died on its next tick, schedule off', async () => {
    // Before, only the next backup's START closed it, so a dead run read DUMP for hours.
    await pointAtInstallation(context.container);
    const stale = new Date(context.container.clock.now().getTime() - 60 * 60 * 1000);
    const claim = await context.container.backupRuns.start({
      id: context.container.ids.uuid(),
      trigger: 'MANUAL',
      leaseOwner: 'a-process-that-died',
      now: stale,
    });
    if (!claim.claimed) throw new Error('unreachable');

    await context.container.backupScheduler.tick();

    const abandoned = await context.container.backupRuns.byId(claim.run.id);
    expect(abandoned?.state).toBe('FAILED');
    expect(abandoned?.failureCode).toBe('backup.lease_expired');
    expect(await failureEvent()).not.toBeNull();
    // No backup was taken: the schedule is off, and closing a dead run is not a backup.
    const runs = await context.container.database.db.execute(sql`SELECT 1 FROM backup_runs`);
    expect((runs.rows as unknown as readonly unknown[]).length).toBe(1);
  }, 60_000);

  it('fails the run and delivers nothing when the work directory cannot be written', async () => {
    /*
     * Item M again: disk exhaustion was modelled for the installer and not for
     * `BACKUP_WORK_DIR`, which ADR-0025 itself says needs three artifacts on disk
     * at once.
     *
     * A real OS refusal rather than a stubbed one: the work root's parent is a
     * regular FILE, so `mkdir` inside the production workspace factory fails with
     * ENOTDIR. Not EACCES-by-chmod, which was the first attempt and proved
     * nothing — these suites run as root, root ignores directory permissions, and
     * the backup SUCCEEDED through a mode `0500` directory. A test that can only
     * pass as an unprivileged user is a test that does not run where it matters.
     *
     * ENOSPC specifically needs a size-limited filesystem, and therefore mount
     * privileges CI may not have. It was exercised by hand against a 1 MiB tmpfs
     * and the result is recorded in `docs/hardening-falsification.md`; the rule
     * this case pins is the one both share, which is that a workspace that cannot
     * be written fails the run at its FIRST stage and delivers nothing.
     *
     * What must not happen is the interesting part: a run that cannot write
     * anywhere must not report success with no artifact, and must not deliver.
     */
    const blocker = join(await mkdtemp(join(tmpdir(), 'nexa-backup-blocked-')), 'not-a-directory');
    try {
      await writeFile(blocker, 'occupying the path the work root needs');
      const outcome = await service({ workDir: join(blocker, 'runs') }).run('MANUAL');
      if (outcome.kind !== 'COMPLETED') throw new Error('unreachable');
      expect(outcome.run.state).toBe('FAILED');
      // The first stage, because nothing downstream of it could have run.
      expect(outcome.run.stage).toBe('DUMP');
      expect(outcome.run.verifiedAt).toBeNull();
      expect(outcome.run.deliveryState).toBe('NOT_ATTEMPTED');
      expect(delivered).toEqual([]);
      // And the failure is classified and described, not a raw errno left for an
      // operator to interpret on their own.
      expect(outcome.run.failureCode).not.toBeNull();
      expect(outcome.run.failureMessage).not.toBeNull();
    } finally {
      await rm(blocker, { recursive: true, force: true });
    }

    // The lease is RELEASED, which is the operationally important half: the run
    // row used to be claimed before the workspace existed and outside the
    // recorded region, so this failure left a RUNNING row holding the
    // installation's one-backup-at-a-time lock. Every later backup was then
    // refused as BUSY until the lease went stale — an installation that silently
    // stops taking backups, which for a disaster-recovery pipeline is the worst
    // available outcome. A working one, once the disk problem is gone, proves it.
    const next = await service().run('MANUAL');
    expect(next.kind).toBe('COMPLETED');
    if (next.kind !== 'COMPLETED') throw new Error('unreachable');
    expect(next.run.state).toBe('SUCCEEDED');
  }, 180_000);

  it('records what a run is attributable to, and invents no human for a scheduled one', async () => {
    /*
     * Item B of the hardening audit, and the audit's own wording was that the
     * backup module has "no ScopeContext, no ActorContext, no idempotency key, no
     * audit row". That is true, and ADR-0025 now argues each of those as a decision
     * rather than leaving the grep to speak for itself — so this case asserts the
     * SOURCE OF ACCOUNTABILITY that actually exists, which is the run row.
     *
     * The rule with teeth is the second half: a SCHEDULED run must not acquire a
     * human. Attribution is by trigger because the trigger is a fact the pipeline
     * has; an administrator id would have to be invented, and a false attribution
     * is worse than an absent one. `CLAUDE.md` forbids fabricated actors in the
     * same sentence as placeholder abstractions.
     *
     * Asserting that a ceremonial duplicate audit row DOES NOT exist is deliberate
     * too: two rows carrying the same id, times, trigger and outcome are two rows
     * that come to disagree the first time a failure lands between them.
     */
    const manual = await service().run('MANUAL');
    if (manual.kind !== 'COMPLETED') throw new Error('unreachable');
    const scheduled = await service().run('SCHEDULED');
    if (scheduled.kind !== 'COMPLETED') throw new Error('unreachable');

    // The trigger is recorded truthfully, both ways round, so the column is
    // carrying information rather than a constant.
    expect(manual.run.trigger).toBe('MANUAL');
    expect(scheduled.run.trigger).toBe('SCHEDULED');

    for (const run of [manual.run, scheduled.run]) {
      // A stable identity, and the times that bound the run. This is what an
      // operator reconciling "which backup is this Telegram document" has.
      expect(run.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(run.startedAt).toBeInstanceOf(Date);
      expect(run.finishedAt).toBeInstanceOf(Date);
      expect(run.finishedAt!.getTime()).toBeGreaterThanOrEqual(run.startedAt.getTime());
      // The PROCESS identity, which is what the architecture actually knows about
      // who took the backup. Never a person: nothing in this release knows which.
      expect(run.leaseOwner === null || typeof run.leaseOwner === 'string').toBe(true);
      expect(run.checksum).not.toBeNull();
    }

    // And no audit row was invented for either. `audit_logs` is tenant-scoped and
    // a backup is installation-wide, so a row here would have to carry a fabricated
    // scope and a fabricated actor.
    const audits = await context.container.database.db.execute(
      sql`SELECT count(*)::int AS total FROM audit_logs
          WHERE entity_id = ${manual.run.id} OR entity_id = ${scheduled.run.id}`,
    );
    expect((audits.rows as unknown as readonly { total: number }[])[0]?.total).toBe(0);
  }, 180_000);

  it('records the condition when the run comes from the CLI, not only from the worker', async () => {
    /*
     * Review finding 2, CONFIRMED. `resolveInstallationTenant` is called by
     * `main.worker.ts` and `main.monitor.ts` and by nothing else, so the backup
     * CLI's container had `installationTenantId === null` for its whole life:
     * `BackupService.report` took its "no tenant provisioned" branch and recorded
     * NOTHING.
     *
     * The consequence was specific and bad. Nightly scheduled backups fail and
     * `backup.run_failed` is open and alerted — the worker resolves its tenant, so
     * that half worked. The operator then runs `backup run`, it SUCCEEDS, and
     * `backup.run_ok` is never recorded, so `recoversDedupeKey` never fires and the
     * alert stays open. Their only way out was to wait for a scheduled run to
     * succeed. The log line they got instead said "no installation tenant is
     * provisioned", which is false on a provisioned installation.
     *
     * Driven through the exported `cmdRun` rather than the helper it calls, so the
     * CALL SITE is what this pins: removing the call fails this case.
     *
     * `context.container` is built exactly as the CLI builds one — `createContainer`
     * with no tenant resolution — which is also why no existing test could see
     * this. The other cases in this file construct their own `BackupService` with a
     * hardcoded scope.
     */
    /*
     * Its OWN context, with a writable work directory.
     *
     * `BACKUP_WORK_DIR` defaults to `/var/lib/nexa/backups`, and this case runs the
     * real pipeline through `container.backup` rather than through the local
     * `service()` helper that every other case uses — so it is the one case that
     * obeys that default. This session runs as root and can create that path; the
     * CI runner cannot, so the run FAILED at DUMP and `cmdRun` returned 1. The case
     * passed locally for a reason that had nothing to do with what it tests, which
     * is the same trap the work-directory case above records: a test that only
     * passes as root does not run where it matters.
     */
    const cliWorkDir = await mkdtemp(join(tmpdir(), 'nexa-backup-cli-'));
    const cli = await createTestContext({ BACKUP_WORK_DIR: cliWorkDir });
    try {
      await cli.reset();
      await runTheCliCase(cli.container);
    } finally {
      await cli.close();
      await rm(cliWorkDir, { recursive: true, force: true });
    }
  }, 180_000);

  /** The body of the case above, so its context can be closed whatever happens. */
  async function runTheCliCase(container: TestContext['container']): Promise<void> {
    expect(container.installationTenantId).toBeNull();

    // An open failure, recorded the way the worker's failure path records it.
    await container.opsLog.record(
      { tenantId: SEED_IDS.tenantA as never, botInstanceId: null },
      {
        code: 'backup.run_failed',
        severity: 'ERROR',
        message: 'a nightly run failed',
        dedupeKey: 'backup.run',
      },
    );

    const code = await cmdRun(container);
    expect(code).toBe(0);
    // The tenant is now known, which is what lets the recorder address anything.
    expect(container.installationTenantId).toBe(SEED_IDS.tenantA);

    // And the success was recorded against it, so the open failure is resolved.
    // By CODE, not by dedupe key: the success report carries `recoversDedupeKey`
    // and no `dedupeKey` of its own, so the recovery row's key is null. A first
    // version of this query filtered on the key and found only the failure.
    const events = await container.database.db.execute(
      sql`SELECT code, resolved_at FROM operational_events
          WHERE code IN ('backup.run_failed', 'backup.run_ok') ORDER BY code`,
    );
    const rows = events.rows as unknown as readonly { code: string; resolved_at: Date | null }[];
    const failed = rows.find((row) => row.code === 'backup.run_failed');
    const ok = rows.find((row) => row.code === 'backup.run_ok');
    expect(ok).toBeDefined();
    expect(failed?.resolved_at).not.toBeNull();
  }

  it('parses a real manifest against the frozen schema', async () => {
    const outcome = await service().run('MANUAL');
    if (outcome.kind !== 'COMPLETED') throw new Error('unreachable');
    const dir = await mkdtemp(join(tmpdir(), 'nexa-manifest-'));
    try {
      const opened = await context.container.backupArchiver.open({
        archivePath: join(workDir, outcome.run.id, 'archive.nxb'),
        dumpPath: join(dir, 'dump'),
      });
      const manifest: BackupManifest = opened.manifest;
      expect(manifest.manifestVersion).toBe(1);
      expect(manifest.dumpFormat).toBe('custom');
      expect(manifest.backupId).toBe(outcome.run.id);
      // The manifest records the SERVER version and the CLIENT version
      // separately: they differ routinely, and a restore years later needs to
      // know which way round.
      expect(manifest.postgresVersion).toMatch(/^\d+/);
      expect(manifest.pgDumpVersion).toContain('pg_dump');
      // Never a connection string, never a host.
      expect(JSON.stringify(manifest)).not.toContain('postgres://');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 180_000);
});
