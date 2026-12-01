import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemJobActor, type CorrelationId, type UserId } from '@nexa/contracts';
import { DrizzleCustomerRepository } from '../../apps/api/src/modules/commerce/customers/infrastructure/drizzle-customer.repository';
import {
  services as renderServices,
  serviceListButton,
} from '../../apps/api/src/surfaces/telegram/runtime/service-card-flow';
import { openNxpkg, type NxpkgPackage } from '../../apps/api/src/infrastructure/nxpkg';
import { LegacyCleanupScheduler } from '../../apps/api/src/modules/platform/legacy-compaction/application/legacy-cleanup.scheduler';
import { LegacyCompactionExecutor } from '../../apps/api/src/modules/platform/legacy-compaction/application/legacy-compaction.executor';
import {
  DrizzleLegacyCompactionRepository,
  ownerMaintenanceConnector,
} from '../../apps/api/src/modules/platform/legacy-compaction/infrastructure/drizzle-legacy-compaction.repository';
import {
  MigrationRig,
  rigExecutor,
  withAfterPhase,
  type RigLogLine,
} from '../support/legacy-migration-rig';
import {
  adminActorFor,
  createAdmin,
  createTestContext,
  tenantA,
  tenantB,
  testConfig,
  type TestContext,
} from './harness';

const fixtures =
  process.env['MIRZA_COMPAT_FIXTURE_DIR'] ?? join(__dirname, '../fixtures/nxpkg/v1.5');
const panelCodes = ['syn-a', 'syn-b'] as const;
const actor = () => systemJobActor('legacy-cleanup', randomUUID() as CorrelationId);

/** The encrypted package here comes from Python, not the TypeScript test writer. */
describe('current Mirza converter through migration and automatic cleanup', () => {
  let ctx: TestContext;
  let rig: MigrationRig;
  let work: string;
  let pkg: NxpkgPackage;
  let keyFileText: string;
  const path = join(fixtures, 'synthetic-keyfile.nxpkg');
  const logs: RigLogLine[] = [];

  beforeAll(async () => {
    work = await mkdtemp(join(tmpdir(), 'mirza-compatibility-'));
    keyFileText = await readFile(join(fixtures, 'synthetic-keyfile.nxkey'), 'utf8');
    pkg = await openNxpkg(
      path,
      { keyFileText },
      {
        workDir: work,
        maxPayloadBytes: 64 * 1024 * 1024,
        maxFiles: 1000,
        maxFileBytes: 32 * 1024 * 1024,
      },
    );
    expect(await pkg.readJson('source/catalog.json')).toMatchObject({
      synthetic_marker: expect.stringMatching(/^SYNTHETIC mirza2nexa fixture /u),
    });
    const migrationRoot = join(work, 'imports');
    await mkdir(migrationRoot);
    ctx = await createTestContext({
      PANEL_HTTP_ALLOW_LOOPBACK: 'true',
      LEGACY_MIGRATION_ENABLED: 'true',
      LEGACY_MIGRATION_WORK_DIR: migrationRoot,
      BACKUP_WORK_DIR: join(work, 'backups'),
    });
    rig = new MigrationRig(ctx, migrationRoot);
  }, 120_000);

  afterAll(async () => {
    await pkg?.close();
    await rig?.closePanels();
    await ctx?.close();
    if (work) await rm(work, { recursive: true, force: true });
  });

  const db = () => ctx.container.database.db;
  async function records(file: string): Promise<Record<string, unknown>[]> {
    const out: Record<string, unknown>[] = [];
    for await (const row of pkg.iterJsonl(`records/${file}.jsonl`)) out.push(row);
    return out;
  }

  async function activeState() {
    const {
      customers,
      customersDigest,
      walletEntries,
      ledgerSum,
      ledgerDigest,
      debts,
      services,
      servicesDigest,
      orders,
      payments,
      provisioningOperations,
    } = await rig.migratedState();
    return {
      customers,
      customersDigest,
      walletEntries,
      ledgerSum,
      ledgerDigest,
      debts,
      services,
      servicesDigest,
      orders,
      payments,
      provisioningOperations,
      referrals: await rig.count('referrals'),
      resellers: await rig.count('resellers'),
    };
  }

  async function storedHistory() {
    return (
      await db().execute<{
        idempotency_key: string;
        record_type: string;
        payload: Record<string, unknown>;
        customer_id: string | null;
      }>(sql`
        SELECT idempotency_key, record_type, payload, customer_id
        FROM legacy_history_records
        WHERE tenant_id = ${tenantA.tenantId}
        ORDER BY idempotency_key
      `)
    ).rows;
  }

  const settings = async () =>
    (
      await db().execute(sql`SELECT setting_key, value, version FROM setting_values
      WHERE tenant_id = ${tenantA.tenantId} ORDER BY setting_key`)
    ).rows;

  function automaticCleanup() {
    const container = ctx.container;
    const repository = new DrizzleLegacyCompactionRepository(
      ctx.applicationDatabase.db,
      ownerMaintenanceConnector(testConfig().DATABASE_URL, { lockTimeoutMs: 5_000 }),
    );
    const logger = { info() {}, warn() {}, error() {} };
    const backupId = randomUUID();
    return new LegacyCompactionExecutor({
      repository,
      automatic: new LegacyCleanupScheduler({
        repository,
        service: container.legacyCompaction,
        backupDestination: async () => 'DEDICATED_CHAT',
        opsLog: container.opsLog,
        clock: container.clock,
        intervalMs: 0,
        actor,
        logger,
      }),
      uow: container.uow,
      audit: container.audit,
      opsLog: container.opsLog,
      scopeActivity: container.tenants,
      clock: container.clock,
      // The external backup/delivery port is the only substitute for compaction.
      backup: {
        run: async () =>
          ({
            kind: 'COMPLETED',
            run: { id: backupId, state: 'SUCCEEDED', verifiedAt: container.clock.now() },
          }) as never,
      },
      backupParts: async () => [
        {
          backupId,
          partNumber: 1,
          filename: 'synthetic.7z.001',
          bytes: 1n,
          sha256: 'a'.repeat(64),
          deliveryState: 'SUCCEEDED',
          deliveryAttemptedAt: container.clock.now(),
          telegramMessageId: 1n,
          deliveryDetail: null,
        },
      ],
      quiesced: async () => (await container.recoveryRequests.installationLock()) !== null,
      actor,
      leaseOwner: 'test:converter-cleanup',
      batchSize: 5,
      tickIntervalMs: 60_000,
      logger,
    });
  }

  it('resumes real converter output and preserves carried history without changing money or services', async () => {
    const oracle = JSON.parse(
      await readFile(join(__dirname, '../fixtures/mirza-scenarios/converter-healthy.json'), 'utf8'),
    ) as {
      panel_accounts: Record<'syn-a' | 'syn-b', string[]>;
      expected: {
        customers_created: number;
        expires_at: string;
        visible: Record<string, string[]>;
        not_visible: Record<string, { owner: string; outcome: string }>;
        wallet: Record<string, string>;
      };
    };
    await rig.freshTenant({
      rp1: oracle.panel_accounts['syn-a'],
      rp2: oracle.panel_accounts['syn-b'],
    });
    ctx.container.setInstallationTenant(tenantA.tenantId);
    expect(await activeState()).toMatchObject({ payments: 0, services: 0 });
    await ctx.container.settingsService.set(tenantA, rig.owner, {
      key: 'sales.payment_window_minutes',
      value: 25,
      expectedVersion: null,
      idempotencyKey: rig.key(),
    });
    const originalSettings = await settings();
    expect(originalSettings).toContainEqual(
      expect.objectContaining({
        setting_key: 'sales.payment_window_minutes',
        value: 25,
      }),
    );

    const executor = rigExecutor(ctx, { lines: logs });
    const bindings = [
      { codePanel: panelCodes[0], panelId: rig.panels.rp1.id },
      { codePanel: panelCodes[1], panelId: rig.panels.rp2.id },
    ];
    const id = await rig.upload(path);
    await rig.setKey(id, { keyFileText });
    await executor.tick();
    expect(await rig.detail(id)).toMatchObject({ status: 'VERIFIED' });
    await rig.bind(id, bindings);
    await rig.requestDryRun(id);
    await executor.tick();
    expect(await rig.detail(id), JSON.stringify(logs)).toMatchObject({ status: 'DRY_RUN_DONE' });
    await rig.approve(id);

    const interrupted = rigExecutor(ctx, {
      importer: (importer) =>
        withAfterPhase(importer, (phase) => {
          if (phase === 'openings')
            throw new Error('synthetic interruption after opening balances');
        }),
    });
    await interrupted.tick();
    expect(await rig.detail(id)).toMatchObject({ status: 'APPLYING' });
    expect(await rig.count('wallet_entries')).toBeGreaterThan(0);
    await expect(ctx.container.uow.run(tenantB, async () => undefined)).rejects.toMatchObject({
      code: 'recovery.quiesced',
    });
    await executor.tick();
    const completed = await rig.detail(id);
    await expect(ctx.container.uow.run(tenantB, async () => undefined)).resolves.toBeUndefined();
    expect(completed, JSON.stringify(logs)).toMatchObject({
      status: 'COMPLETED',
      applyReport: {
        balanceReconciliation: {
          verdict: 'RECONCILED',
          differences: {
            BALANCE_DIFFERS: 0,
            MISSING_IN_NEXA: 0,
            AGENT_CREDIT_IN_WALLET: 0,
          },
        },
      },
    });

    const source = (
      JSON.parse(await readFile(join(fixtures, 'expected.json'), 'utf8')) as {
        source: {
          users: number;
          positive: number;
          positive_sum: number;
          payments: number;
          invoices: number;
        };
      }
    ).source;
    const before = await activeState();
    expect(before).toMatchObject({
      customers: source.users,
      walletEntries: source.positive,
      ledgerSum: String(source.positive_sum),
      orders: source.invoices,
      services: source.invoices,
      provisioningOperations: 0,
    });
    expect(before.payments).toBeGreaterThan(0);
    expect(before.referrals).toBeGreaterThan(0);
    expect(before.resellers).toBeGreaterThan(0);
    expect(await rig.count('payments', "source <> 'MIRZA' OR order_id IS NOT NULL")).toBe(0);
    expect(
      await rig.count('payments', "state NOT IN ('CONFIRMED', 'FAILED', 'CANCELLED', 'EXPIRED')"),
    ).toBe(0);
    const services = await db().execute<{
      username: string;
      owner_id: string;
      source_ref: string;
      service_state: string;
      order_origin: string;
    }>(sql`
      SELECT s.provider_username AS username, c.telegram_user_id AS owner_id, s.source_ref,
             s.state AS service_state, o.origin AS order_origin
      FROM services s
      JOIN customers c ON c.id = s.customer_id AND c.tenant_id = s.tenant_id
      JOIN orders o ON o.id = s.order_id AND o.tenant_id = s.tenant_id
      WHERE s.tenant_id = ${tenantA.tenantId}
    `);
    const adopted = services.rows.filter((service) => service.order_origin === 'LEGACY_ADOPTION');
    expect(adopted).toHaveLength(Object.values(oracle.expected.visible).flat().length);
    for (const service of services.rows) {
      if (service.order_origin === 'LEGACY_ADOPTION') {
        expect(oracle.expected.visible[service.owner_id]).toContain(service.username);
        expect(service.service_state).toBe('ACTIVE');
      } else {
        expect(service.order_origin).toBe('LEGACY_HISTORY');
        expect(service.service_state).toBe('TERMINATED');
        expect(
          oracle.expected.not_visible[service.source_ref.replace(/^invoice:/u, '')]?.owner,
        ).toBe(service.owner_id);
      }
    }
    expect(await settings()).toEqual(originalSettings);
    expect(rig.providerWrites()).toEqual([]);
    const rows = await storedHistory();
    const historyByKey = new Map(rows.map((row) => [row.idempotency_key, row]));
    const customers = await db().execute<{ id: string; telegram_user_id: string }>(sql`
      SELECT id, telegram_user_id FROM customers WHERE tenant_id = ${tenantA.tenantId}
    `);
    const customerIds = new Map(customers.rows.map((row) => [row.telegram_user_id, row.id]));
    expect(customerIds.size).toBe(oracle.expected.customers_created);
    const repo = new DrizzleCustomerRepository(ctx.applicationDatabase.db);
    for (const [telegramId, id] of customerIds) {
      const expected = oracle.expected.visible[telegramId] ?? [];
      const customer = await repo.findById(tenantA, id as UserId);
      expect(customer).not.toBeNull();
      const page = await ctx.container.provisioning.pageForCustomer(tenantA, id as UserId, 1);
      expect(page.items.map((row) => row.providerUsername).sort(), telegramId).toEqual(expected);
      expect(page.count).toBe(expected.length);
      const reply = await renderServices(ctx.container.botRuntime, tenantA, customer!, 1);
      expect(reply.key).toBe(expected.length === 0 ? 'bot.service.list_empty' : 'bot.service.list');
      for (const service of page.items) {
        expect(service.expiresAt?.toISOString()).toBe(oracle.expected.expires_at);
        expect(service.subscriptionUrl).toContain(`/sub/${service.providerUsername}/seeded-token-`);
        const button = serviceListButton(service, ctx.container.clock.now());
        expect(reply.buttons).toContainEqual(button);
      }
    }
    const wallets = await db().execute<{ owner: string; total: string }>(sql`
      SELECT c.telegram_user_id AS owner, SUM(CASE WHEN w.direction = 'CREDIT' THEN w.amount ELSE -w.amount END)::text AS total
        FROM wallet_entries w JOIN customers c ON c.tenant_id = w.tenant_id AND c.id = w.customer_id
       WHERE w.tenant_id = ${tenantA.tenantId} GROUP BY c.telegram_user_id
    `);
    expect(Object.fromEntries(wallets.rows.map(({ owner, total }) => [owner, total]))).toEqual(
      oracle.expected.wallet,
    );
    for (const [file, type, field] of [
      ['archive/invoice_carried', 'archive_row', 'inboundid'],
      ['archive/service_other_carried', 'archive_row', 'id_invoice'],
      ['archive/reagent_report_carried', 'archive_row', 'gift_milestone'],
      ['configuration/setting_carried', 'configuration_row', 'zz_future_column'],
    ] as const) {
      const carried = await records(file);
      expect(carried.length, file).toBeGreaterThan(0);
      expect(
        carried.some(
          (record) => typeof (record['fields'] as Record<string, unknown>)[field] === 'string',
        ),
        file,
      ).toBe(true);
      for (const record of carried) {
        const row = historyByKey.get(String(record['idempotency_key']));
        expect(row, file).toMatchObject({
          record_type: type,
          payload: {
            carry: 'supplement',
            fields: record['fields'],
            provenance: record['provenance'],
          },
        });
        if (type === 'archive_row') {
          const customer = record['customer'] as { relation: string; telegram_user_id: string };
          if (customer.relation === 'CUSTOMER_IMPORTED') {
            const linked = customerIds.get(customer.telegram_user_id);
            expect(linked, file).toBeDefined();
            expect(row?.customer_id, file).toBe(linked);
          } else {
            expect(row?.customer_id, file).toBeNull();
          }
        }
      }
    }
    expect(rows.filter((row) => row.record_type === 'payment')).toHaveLength(source.payments);
    expect(rows.filter((row) => row.record_type === 'referral')).toHaveLength(
      (await records('engagement/referrals')).length,
    );
    expect(rows.filter((row) => row.record_type === 'agent_state')).toHaveLength(
      (await records('agents/state')).length,
    );
    expect(rows.some((row) => row.record_type === 'wheel_result')).toBe(true);

    const cleanup = automaticCleanup();
    const unsettled = await db().execute<{
      id: string;
      key: string;
      version: number;
      outcome: string;
    }>(sql`
      SELECT id, invoice_key AS key, version, outcome FROM legacy_service_candidates
       WHERE tenant_id = ${tenantA.tenantId} AND review_state NOT IN ('KEPT_AS_HISTORY', 'ADOPTED')
    `);
    expect(Object.fromEntries(unsettled.rows.map((row) => [row.key, row.outcome]))).toEqual(
      Object.fromEntries(
        Object.entries(oracle.expected.not_visible).map(([key, row]) => [key, row.outcome]),
      ),
    );
    expect(await cleanup.tick()).toBeNull();
    expect(await storedHistory()).toEqual(rows);
    for (const candidate of unsettled.rows) {
      await ctx.container.legacyServiceReview.decide(tenantA, rig.owner, candidate.id, {
        decision: 'KEEP_AS_HISTORY',
        expectedVersion: candidate.version,
        idempotencyKey: rig.key(),
        reason: 'Reviewed synthetic ended or excluded test invoice',
      });
    }
    expect(await cleanup.tick()).toMatchObject({
      state: 'COMPLETED',
      reason: 'INITIAL',
      vacuumedAt: expect.any(Date),
    });
    const remaining = await storedHistory();
    const retainedTypes = new Set([
      'configuration_row',
      'payment',
      'referral',
      'agent_state',
      'service_operation',
    ]);
    const retained = rows.filter(
      (row) => row.payload['carry'] === 'supplement' || retainedTypes.has(row.record_type),
    );
    const remainingByKey = new Map(remaining.map((row) => [row.idempotency_key, row]));
    for (const record of retained) {
      expect(remainingByKey.get(record.idempotency_key), record.idempotency_key).toEqual(record);
    }
    expect(remaining.some((row) => row.record_type === 'wheel_result')).toBe(false);
    expect(
      JSON.stringify(remaining.filter((row) => row.record_type === 'configuration_row')),
    ).not.toContain('SYNSECRET');
    expect(await settings()).toEqual(originalSettings);
    expect(await activeState()).toEqual(before);
    expect(await cleanup.tick()).toBeNull();
    expect(await storedHistory()).toEqual(remaining);

    const archive = retained.find(
      (row) => row.record_type === 'archive_row' && row.customer_id !== null,
    );
    if (!archive?.customer_id) throw new Error('fixture has no customer-linked supplement');
    const c = ctx.container;
    const configuration = await c.legacyRecordsRead.list(tenantA, rig.owner, {
      type: 'configuration_row',
    });
    expect(configuration.items).toContainEqual(
      expect.objectContaining({
        payload: expect.objectContaining({
          source_table: 'setting',
          fields: expect.objectContaining({ zz_future_column: 'future' }),
        }),
      }),
    );
    expect(
      (
        await c.legacyHistoryRead.forCustomer(tenantA, rig.owner, archive.customer_id, {
          type: 'archive_row',
        })
      ).items,
    ).toEqual(expect.arrayContaining([expect.objectContaining({ payload: archive.payload })]));
    const hostedOwner = adminActorFor(
      await createAdmin(c, tenantB, {
        username: 'owner-compatibility-hosted',
        roleKeys: ['owner'],
      }),
    );
    expect(
      (await c.legacyRecordsRead.list(tenantB, hostedOwner, { type: 'configuration_row' })).items,
    ).toEqual([]);
    await expect(c.legacyMigration.detail(tenantB, hostedOwner, id)).rejects.toMatchObject({
      kind: 'NOT_FOUND',
    });
    await expect(
      c.legacyMigration.beginUpload(tenantB, hostedOwner, { fileName: 'synthetic.nxpkg' }),
    ).rejects.toMatchObject({ kind: 'PERMISSION_DENIED' });
    await c.uow.run(tenantB, async ({ tx }) => {
      expect(
        (
          await tx.execute(
            sql`SELECT id FROM legacy_history_records WHERE tenant_id = ${tenantA.tenantId}`,
          )
        ).rows,
      ).toEqual([]);
    });

    const replay = await rig.upload(path);
    await rig.setKey(replay, { keyFileText });
    await executor.tick();
    await rig.bind(replay, bindings);
    await rig.requestDryRun(replay);
    await executor.tick();
    expect(await rig.detail(replay)).toMatchObject({
      status: 'DRY_RUN_FAILED',
      errorCode: 'FRESH_TARGET_NOT_EMPTY',
    });
    expect(await activeState()).toEqual(before);
    expect(await storedHistory()).toEqual(remaining);
  }, 120_000);
});
