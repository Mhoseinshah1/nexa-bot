import { appendFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DrizzleRickpanelUsageRepository } from '../../apps/api/src/modules/commerce/provisioning/infrastructure/drizzle-rickpanel-usage.repository';
import { DrizzleServiceRepository } from '../../apps/api/src/modules/commerce/provisioning/infrastructure/drizzle-service.repository';
import { DrizzlePanelRepository } from '../../apps/api/src/modules/platform/panels/infrastructure/drizzle-panel.repository';
import { startFakeRickpanel } from '../support/fake-rickpanel';
import {
  adminActorFor,
  createAdmin,
  createTestContainer,
  createTestContext,
  tenantA,
  testConfig,
  validatePanelConnection,
  type TestContext,
} from './harness';
import { paidOrder, resolveCustomer, rickPanel, seedFleet, setBucket } from './usage-sync-fixtures';

describe('RickPanel bulk usage application', () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await createTestContext({ PANEL_HTTP_ALLOW_LOOPBACK: 'true' });
    await ctx.reset();
  }, 120_000);
  afterAll(async () => {
    await ctx?.close();
  });

  it('writes only matching, unchanged service rows and keeps usage history in the same transaction', async () => {
    const provider = await startFakeRickpanel({ host: '127.0.0.2' });
    try {
      const owner = adminActorFor(
        await createAdmin(ctx.container, tenantA, {
          username: 'owner-bulk-usage',
          roleKeys: ['owner'],
        }),
      );
      const panelId = await rickPanel(ctx, tenantA, owner, provider, 'bulk');
      const now = Date.now();
      const start = new Date(now - 1_000);
      const old = new Date(now - 86_400_000);
      const oneAndAHalfHoursAgo = new Date(now - 5_400_000);
      const names = await seedFleet(ctx, tenantA.tenantId, panelId, {
        count: 4,
        prefix: 'bulk',
        createdBefore: old,
      });
      const repo = new DrizzleRickpanelUsageRepository();
      const prepared = await ctx.container.database.withClient(async (client) => {
        const panel = await client.query<{ updated_at: Date }>(
          'SELECT updated_at FROM panels WHERE id = $1',
          [panelId],
        );
        // These records changed after the observation, belong to a different allowance,
        // or are already known to be missing. Only the first record is admissible.
        await client.query(
          'UPDATE services SET updated_at = $1, usage_synced_at = $2 WHERE provider_username = $3',
          [new Date(now), oneAndAHalfHoursAgo, names[1]],
        );
        await client.query(
          'UPDATE services SET traffic_limit_bytes = 100 WHERE provider_username = $1',
          [names[2]],
        );
        await client.query(
          'UPDATE services SET missing_on_panel_at = $1, usage_synced_at = $2 WHERE provider_username = $3',
          [old, oneAndAHalfHoursAgo, names[3]],
        );
        return panel.rows[0]!.updated_at;
      });
      const users = names.map((name, index) => ({
        providerUsername: name,
        state: 'active' as const,
        usage: {
          usedBytes: BigInt(100 + index),
          totalBytes: 53_687_091_200n,
          expiresAt: null,
          lastSeen: { kind: 'UNSUPPORTED' as const },
        },
      }));
      const written = await ctx.container.uow.run(tenantA, (tx) =>
        repo.recordPage(tenantA, panelId, prepared, users, start, new Date(now), true, tx),
      );
      expect(written).toBe(1);
      await ctx.container.database.withClient(async (client) => {
        const services = await client.query(
          'SELECT provider_username, traffic_used_bytes, updated_at FROM services WHERE panel_id = $1 ORDER BY provider_username',
          [panelId],
        );
        expect(services.rows.map((row) => row.traffic_used_bytes)).toEqual([100n, 0n, 0n, 0n]);
        const snapshots = await client.query(
          'SELECT used_bytes FROM service_usage_snapshots WHERE tenant_id = $1',
          [tenantA.tenantId],
        );
        expect(snapshots.rows.map((row) => row.used_bytes)).toEqual([100n]);
      });
      // Let bulk cover normally stale accounts, while retaining authoritative single
      // account checks for the very stale and those already known to be missing.
      const single = new DrizzleServiceRepository(ctx.container.database.db);
      const due = await ctx.container.uow.run(tenantA, (tx) =>
        single.listUsageSyncDue(
          tenantA,
          new Date(now - 3_600_000),
          10,
          tx,
          new Date(now - 7_200_000),
        ),
      );
      expect(due.map((row) => row.providerUsername)).toEqual([names[2], names[3]]);
    } finally {
      await provider.close();
    }
  });

  it('serves a burst of 30 paid orders while bulk authentication waits at the quota floor', async () => {
    await ctx.reset();
    const panel = await startFakeRickpanel({ host: '127.0.0.2' });
    const worker = createTestContainer(
      testConfig({
        PANEL_HTTP_ALLOW_LOOPBACK: 'true',
        RICKPANEL_BULK_USAGE_SYNC_ENABLED: 'true',
        PANEL_PROBE_TENANT_LIMIT: '100',
        PANEL_PROBE_TENANT_WINDOW_MS: '300000',
      }),
      'provisioner',
    );
    const loop = worker.rickpanelUsageLoop;
    if (loop === null) throw new Error('Fixture requires the bulk usage loop');
    const takeBudget = DrizzlePanelRepository.prototype.takeProbeBudget;
    let blocked!: () => void;
    const backgroundWaiting = new Promise<void>((resolve) => (blocked = resolve));
    const budget = vi
      .spyOn(DrizzlePanelRepository.prototype, 'takeProbeBudget')
      .mockImplementation(async function (this: DrizzlePanelRepository, ...args) {
        const decision = await takeBudget.call(this, ...args);
        if (args[4] !== undefined && args[4] > 0 && !decision.permitted) blocked();
        return decision;
      });
    let scan: Promise<void> | undefined;
    try {
      worker.setInstallationTenant(tenantA.tenantId);
      const owner = adminActorFor(
        await createAdmin(ctx.container, tenantA, {
          username: 'owner-bulk-burst',
          roleKeys: ['owner'],
        }),
      );
      const panelId = await rickPanel(ctx, tenantA, owner, panel, 'bulk-burst');
      await validatePanelConnection(ctx.container, tenantA, panelId);
      await seedFleet(ctx, tenantA.tenantId, panelId, {
        count: 200,
        prefix: 'bulkburst',
        createdBefore: new Date(Date.now() - 86_400_000),
      });
      const buyer = await resolveCustomer(ctx, tenantA, '910931');
      const orders = [];
      for (let index = 0; index < 30; index += 1) {
        orders.push(
          await paidOrder(ctx, tenantA, owner, {
            panelId,
            customerId: buyer,
            key: `bulk-burst-${index}`,
          }),
        );
      }
      await setBucket(ctx, tenantA.tenantId, 40, new Date());
      scan = loop.tick();
      await Promise.race([
        backgroundWaiting,
        scan.then(() => {
          throw new Error('Bulk scan did not reach its quota floor');
        }),
      ]);
      expect(panel.requests).toHaveLength(0);
      const startedAt = performance.now();
      for (const _order of orders) {
        expect(await worker.provisioner.runOnce(tenantA)).toMatchObject({
          kind: 'ATTEMPTED',
          operationType: 'PROVISION',
          outcome: 'SUCCEEDED',
        });
      }
      const elapsedMs = Math.round(performance.now() - startedAt);
      const services = new DrizzleServiceRepository(ctx.container.database.db);
      for (const order of orders) {
        expect((await services.findByOrderId(tenantA, order))?.state).toBe('ACTIVE');
      }
      expect(panel.createCalls()).toBe(orders.length);
      const grants = panel.requests.filter((request) => request.path === '/api/admin/token').length;
      expect(grants).toBe(1);
      expect(panel.requests.some((request) => request.path.startsWith('/api/users?'))).toBe(false);
      const report = process.env.NEXA_BULK_PRIORITY_REPORT;
      if (report !== undefined && report !== '') {
        appendFileSync(report, `${JSON.stringify({ paid: orders.length, grants, elapsedMs })}\n`);
      }
    } finally {
      budget.mockRestore();
      await loop.stop();
      await scan?.catch(() => undefined);
      await worker.shutdown();
      await panel.close();
    }
  }, 120_000);
});
