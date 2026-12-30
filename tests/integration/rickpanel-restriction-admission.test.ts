import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RICKPANEL_RESTRICTION_LOCK_LOST_CODE,
  type ActorContext,
  type TenantContext,
} from '@nexa/contracts';
import { DrizzleServiceRepository } from '../../apps/api/src/modules/commerce/provisioning/infrastructure/drizzle-service.repository';
import { blockedCategoryRef } from '../../apps/api/src/modules/platform/providers/application/blocked-category-update';
import { RICKPANEL_LOCK_APPLICATION_NAME } from '../../apps/api/src/modules/platform/providers/infrastructure/pg-blocked-category-lock';
import { startFakeRickpanel, type FakeRickpanel } from '../support/fake-rickpanel';
import {
  adminActorFor,
  createAdmin,
  createTestContainer,
  createTestContext,
  tenantA,
  tenantB,
  testConfig,
  validatePanelConnection,
  type TestContext,
} from './harness';
import {
  bucketTokens,
  paidOrder,
  resolveCustomer,
  rickPanel,
  seedFleet,
  setBucket,
} from './usage-sync-fixtures';

const config = {
  PANEL_HTTP_ALLOW_LOOPBACK: 'true',
  PANEL_HTTP_TIMEOUT_MS: '1500',
  PANEL_PROBE_TENANT_WINDOW_MS: '86400000',
};
const category = 'streaming';
const catalog = [{ key: category, name: category, assets: [], sort_order: 0 }];
const restrictions = (categories: string[]) => ({
  categories,
  inherited: ['inherited'],
  effective: [...categories, 'inherited'],
});

function serveRestrictions(provider: FakeRickpanel) {
  const accounts = new Map<string, string[]>();
  provider.intercept = ({ method, path, body }) => {
    if (path === '/api/subscription/categories') return { status: 200, body: catalog };
    if (!path.endsWith('/blocks')) return null;
    if (method === 'PUT')
      accounts.set(path, (JSON.parse(body) as { categories: string[] }).categories);
    return { status: 200, body: restrictions(accounts.get(path) ?? ['unknown']) };
  };
}

describe('RickPanel restriction admission across tenant-scoped application replicas', () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await createTestContext(config);
  }, 120_000);
  beforeEach(async () => {
    await ctx.reset();
    ctx.container.setInstallationTenant(tenantA.tenantId);
  });
  afterAll(async () => ctx?.close());

  async function fixture(scope: TenantContext, provider: FakeRickpanel, prefix: string) {
    const actor = adminActorFor(
      await createAdmin(ctx.container, scope, { username: `owner-${prefix}`, roleKeys: ['owner'] }),
    );
    const panelId = await rickPanel(ctx, scope, actor, provider, prefix);
    await validatePanelConnection(ctx.container, scope, panelId);
    await ctx.container.panelSettings.set(
      scope,
      actor,
      panelId,
      'panel.rickpanel.customer_blocks',
      {
        value: true,
        expectedVersion: null,
        idempotencyKey: 'restrictions-opt-in',
      },
    );
    await seedFleet(ctx, scope.tenantId, panelId, { count: 1, prefix, createdBefore: new Date(0) });
    const row = await ctx.container.database.db.execute<{ id: string }>(sql`
      SELECT id FROM services WHERE tenant_id = ${scope.tenantId} AND panel_id = ${panelId}
    `);
    const id = row.rows[0]?.id;
    if (id === undefined) throw new Error('Missing RickPanel service fixture');
    const repo = new DrizzleServiceRepository(ctx.container.database.db);
    const service = await repo.findById(scope, id);
    if (service === null) throw new Error('Missing RickPanel service record');
    return { service, actor, panelId };
  }

  it('keeps half the shared capacity available to actual paid provisioning during a burst', async () => {
    const upstream = await startFakeRickpanel({ host: '127.0.0.2' });
    const reseller = await startFakeRickpanel({ host: '127.0.0.3' });
    const replica = createTestContainer(testConfig(config), 'api');
    try {
      replica.setInstallationTenant(tenantA.tenantId);
      serveRestrictions(upstream);
      serveRestrictions(reseller);
      const primary = await fixture(tenantA, upstream, 'burst');
      // A local fake is reachable only from its own installation. Keep the
      // databases and budgets shared, switching the test installation only for B's dial.
      ctx.container.setInstallationTenant(tenantB.tenantId);
      const hosted = await fixture(tenantB, reseller, 'hosted').finally(() => {
        ctx.container.setInstallationTenant(tenantA.tenantId);
      });
      const customerId = await resolveCustomer(ctx, tenantA, '901827');
      const orderId = await paidOrder(ctx, tenantA, primary.actor, {
        customerId,
        panelId: primary.panelId,
        key: 'paid-restriction-burst',
      });

      const primaryLookup = (actor: ActorContext, target = ctx.container) =>
        target.serviceBlocks.access(tenantA, actor, null, primary.service.id);
      const catalogReads = () =>
        upstream.requests.filter(({ path }) => path === '/api/subscription/categories').length;
      await Promise.all(
        Array.from({ length: 12 }, () =>
          ctx.container.serviceBlocks.offered(tenantA, primary.service),
        ),
      );
      expect(catalogReads()).toBe(1);
      expect(await replica.serviceBlocks.offered(tenantA, primary.service)).toBe(true);
      expect(catalogReads()).toBe(2);

      const afterExpiry = vi
        .spyOn(ctx.container.clock, 'now')
        .mockReturnValue(new Date(Date.now() + 61_000));
      try {
        expect(await ctx.container.serviceBlocks.offered(tenantA, primary.service)).toBe(true);
        expect(catalogReads()).toBe(3);
      } finally {
        afterExpiry.mockRestore();
      }
      await setBucket(ctx, tenantA.tenantId, 100, new Date());
      await setBucket(ctx, tenantB.tenantId, 100, new Date());
      const restrictCallsBefore = upstream.requests.length;
      const responses = await Promise.all(
        Array.from({ length: 96 }, (_, index) =>
          primaryLookup(primary.actor, index % 2 ? replica : ctx.container),
        ),
      );
      expect(responses.filter(({ outcome }) => outcome === 'READY')).toHaveLength(50);
      expect(responses.filter(({ outcome }) => outcome === 'BUSY')).toHaveLength(46);
      const providerRequests = upstream.requests.slice(restrictCallsBefore);
      expect(providerRequests.map(({ method, path }) => [method, path])).toEqual(
        Array.from({ length: 50 }, () => [
          'GET',
          `/api/user/${primary.service.providerUsername}/blocks`,
        ]),
      );
      expect(catalogReads()).toBe(3);
      const reserve = Math.floor((await bucketTokens(ctx, tenantA.tenantId)) ?? -1);
      expect(reserve).toBe(50);
      const blockedWrite = await replica.serviceBlocks.access(
        tenantA,
        primary.actor,
        null,
        primary.service.id,
        {
          category,
          blocked: true,
          idempotencyKey: 'blocked-by-reserve',
        },
      );
      expect(blockedWrite).toEqual({ outcome: 'BUSY' });
      expect(upstream.requests.length - restrictCallsBefore).toBe(50);

      // A different tenant still has its own bucket, scope and provider connection.
      replica.setInstallationTenant(tenantB.tenantId);
      try {
        expect(
          await replica.serviceBlocks.access(
            tenantB,
            hosted.actor,
            hosted.service.customerId,
            hosted.service.id,
          ),
        ).toMatchObject({ outcome: 'READY' });
      } finally {
        replica.setInstallationTenant(tenantA.tenantId);
      }

      await expect(
        replica.serviceBlocks.access(
          tenantB,
          hosted.actor,
          hosted.service.customerId,
          primary.service.id,
        ),
      ).rejects.toMatchObject({ kind: 'NOT_FOUND' });

      expect(await ctx.container.provisioner.runOnce(tenantA)).toMatchObject({
        kind: 'ATTEMPTED',
        operationType: 'PROVISION',
        outcome: 'SUCCEEDED',
      });
      expect(
        await new DrizzleServiceRepository(ctx.container.database.db).findByOrderId(
          tenantA,
          orderId,
        ),
      ).toMatchObject({ state: 'ACTIVE' });
      const paidRemaining = Math.floor((await bucketTokens(ctx, tenantA.tenantId)) ?? -1);
      expect(paidRemaining).toBe(49);

      // Once the bucket refills above the floor, legitimate restriction use resumes.
      await setBucket(ctx, tenantA.tenantId, 51, new Date());
      expect(await primaryLookup(primary.actor)).toMatchObject({ outcome: 'READY' });

      // A durable Telegram selector reaches the same result on another replica without discovery,
      // including when that replica's metadata expired and the protected floor has been reached.
      await setBucket(ctx, tenantA.tenantId, 51, new Date());
      const telegram = {
        categoryRef: blockedCategoryRef(category),
        blocked: true,
        idempotencyKey: 'telegram-expired-replay',
      };
      const beforeMutation = upstream.requests.length;
      const changed = await replica.serviceBlocks.access(
        tenantA,
        primary.actor,
        null,
        primary.service.id,
        telegram,
      );
      expect(changed).toMatchObject({ outcome: 'CHANGED' });
      expect(upstream.requests.slice(beforeMutation).map(({ method }) => method)).toEqual([
        'GET',
        'PUT',
        'GET',
      ]);
      const expired = vi
        .spyOn(ctx.container.clock, 'now')
        .mockReturnValue(new Date(Date.now() + 122_000));
      try {
        expect(
          await ctx.container.serviceBlocks.access(
            tenantA,
            primary.actor,
            null,
            primary.service.id,
            telegram,
          ),
        ).toEqual(changed);
        expect(upstream.requests.length - beforeMutation).toBe(3);
        expect(Math.floor((await bucketTokens(ctx, tenantA.tenantId)) ?? -1)).toBe(50);
      } finally {
        expired.mockRestore();
      }

      // Deliberately create a conflicting username via a different tenant's panel.
      await seedFleet(ctx, tenantB.tenantId, hosted.panelId, {
        count: 1,
        prefix: 'burst',
        createdBefore: new Date(0),
      });
      const beforeConflict = upstream.requests.length;
      expect(await ctx.container.serviceBlocks.offered(tenantA, primary.service)).toBe(false);
      expect(await replica.serviceBlocks.offered(tenantA, primary.service, false)).toBe(false);
      expect(await primaryLookup(primary.actor)).toEqual({ outcome: 'UNAVAILABLE' });
      expect(upstream.requests.length).toBe(beforeConflict);
      console.info('RickPanel budget burst', {
        readAttempts: 96,
        readAdmitted: 50,
        readBusy: 46,
        mutationBusy: 1,
        providerRequests: providerRequests.length,
        reserve,
        paidAdmitted: 1,
        paidRemaining,
      });
    } finally {
      await replica.shutdown();
      await Promise.all([upstream.close(), reseller.close()]);
    }
  });

  it('returns UNCONFIRMED, reads back safely and records lock loss during a provider PUT', async () => {
    const upstream = await startFakeRickpanel({ host: '127.0.0.2' });
    try {
      const { service, actor } = await fixture(tenantA, upstream, 'lockloss');
      let entered!: () => void;
      const putStarted = new Promise<void>((resolve) => {
        entered = resolve;
      });
      let categories = ['unknown'];
      upstream.intercept = ({ method, path, body }) => {
        if (path === '/api/subscription/categories') return { status: 200, body: catalog };
        if (!path.endsWith('/blocks')) return null;
        if (method === 'PUT') {
          categories = (JSON.parse(body) as { categories: string[] }).categories;
          entered();
          return 'hang';
        }
        return { status: 200, body: restrictions(categories) };
      };
      const command = { category, blocked: true, idempotencyKey: 'lock-loss-put' };
      const change = ctx.container.serviceBlocks.access(tenantA, actor, null, service.id, command);
      await Promise.race([
        putStarted,
        change.then((outcome) => {
          throw new Error(`PUT did not start: ${outcome.outcome}`);
        }),
      ]);
      const terminated = await ctx.container.database.db.execute<{ killed: boolean }>(sql`
        SELECT pg_terminate_backend(pid, 2000) AS killed FROM pg_stat_activity
        WHERE datname = current_database() AND application_name = ${RICKPANEL_LOCK_APPLICATION_NAME}
      `);
      expect(terminated.rows).toEqual([{ killed: true }]);
      expect(await change).toEqual({ outcome: 'UNCONFIRMED' });
      const methods = () =>
        upstream.requests
          .filter(({ path }) => path.endsWith('/blocks'))
          .map(({ method }) => method);
      expect(methods()).toEqual(['GET', 'PUT', 'GET']);
      expect(categories).toEqual(['unknown', category]);
      await setBucket(ctx, tenantA.tenantId, 50, new Date());
      const expired = vi
        .spyOn(ctx.container.clock, 'now')
        .mockReturnValue(new Date(Date.now() + 61_000));
      try {
        expect(
          await ctx.container.serviceBlocks.access(tenantA, actor, null, service.id, command),
        ).toEqual({ outcome: 'UNCONFIRMED' });
        expect(methods()).toEqual(['GET', 'PUT', 'GET']);
        expect(Math.floor((await bucketTokens(ctx, tenantA.tenantId)) ?? -1)).toBe(50);
      } finally {
        expired.mockRestore();
      }
      const audit = await ctx.container.database.db.execute<{ observed: string[] }>(sql`
        SELECT after -> 'observedCategories' AS observed FROM audit_logs
        WHERE entity_id = ${service.id} AND action = 'service.rickpanel_blocks' AND result = 'FAILED'
      `);
      expect(audit.rows).toEqual([{ observed: ['unknown', category] }]);
      const events = await ctx.container.database.db.execute<{ code: string }>(sql`
        SELECT code FROM operational_events
        WHERE tenant_id = ${tenantA.tenantId} AND code = ${RICKPANEL_RESTRICTION_LOCK_LOST_CODE}
      `);
      expect(events.rows).toEqual([{ code: RICKPANEL_RESTRICTION_LOCK_LOST_CODE }]);
    } finally {
      await upstream.close();
    }
  });
});
