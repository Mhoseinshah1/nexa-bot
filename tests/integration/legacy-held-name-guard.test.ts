import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ActorContext, TenantContext } from '@nexa/contracts';
import { DrizzleServiceUsernameRepository } from '../../apps/api/src/modules/commerce/provisioning/infrastructure/drizzle-service-username.repository';
import { namespaceKeyFor } from '../../apps/api/src/modules/commerce/provisioning/application/username-allocator';
import { createDatabase } from '../../apps/api/src/infrastructure/persistence/database';
import { withDatabaseScope } from '../../apps/api/src/infrastructure/persistence/database-scope';
import { TENANT_POLICY } from '../../apps/api/src/infrastructure/persistence/row-level-security';
import { startFakeRickpanel, type FakeRickpanel } from '../support/fake-rickpanel';
import { seedArchivedInvoice, seedFinishedImport } from '../support/legacy-archive-seed';
import {
  adminActorFor,
  createAdmin,
  createTestContext,
  tenantA,
  tenantB,
  testAppDatabaseUrl,
  type TestContext,
} from './harness';

/**
 * A3 / D10 (plan v3 §4.2, §10.2): a held Mirza name is refused in the physical panel
 * namespace it lives in — for every tenant on that host — and nowhere else.
 */
describe('legacy held-name guard (0355)', () => {
  let ctx: TestContext;
  let shared: FakeRickpanel;
  let independent: FakeRickpanel;
  let adminB: Awaited<ReturnType<typeof createAdmin>>;
  const panels: Record<'aShared' | 'aOwn' | 'bShared' | 'bOwn', string> = {
    aShared: '',
    aOwn: '',
    bShared: '',
    bOwn: '',
  };

  beforeAll(async () => {
    ctx = await createTestContext({ PANEL_HTTP_ALLOW_LOOPBACK: 'true' });
  });
  afterAll(async () => {
    await ctx.close();
  });

  beforeEach(async () => {
    await ctx.reset();
    await shared?.close();
    await independent?.close();
    shared = await startFakeRickpanel({ host: '127.0.0.2' });
    independent = await startFakeRickpanel({ host: '127.0.0.3' });
    const adminA = await createAdmin(ctx.container, tenantA, {
      username: 'held-a',
      roleKeys: ['owner'],
    });
    adminB = await createAdmin(ctx.container, tenantB, {
      username: 'held-b',
      roleKeys: ['owner'],
    });
    const create = async (
      scope: TenantContext,
      actor: ActorContext,
      baseUrl: string,
      key: string,
    ) =>
      (
        await ctx.container.panels.create(scope, actor, {
          name: key,
          providerType: 'rickpanel',
          baseUrl,
          credentials: { username: shared.username, password: shared.password },
          activation: {},
          idempotencyKey: `panel-${key}`,
        })
      ).view.panel.id;
    panels.aShared = await create(tenantA, adminActorFor(adminA), shared.baseUrl, 'a-shared');
    panels.aOwn = await create(tenantA, adminActorFor(adminA), independent.baseUrl, 'a-own');
    panels.bShared = await create(tenantB, adminActorFor(adminB), shared.baseUrl, 'b-shared');
    // Same host as A's own panel but another port: a different namespace (namespaceKeyFor).
    const otherPort = independent.baseUrl.replace(
      /:(\d+)$/u,
      (_m, p: string) => `:${Number(p) + 1}`,
    );
    panels.bOwn = await create(tenantB, adminActorFor(adminB), otherPort, 'b-own');

    const db = ctx.container.database.db;
    await seedFinishedImport(db, tenantA.tenantId as string, adminA.id, { rp1: panels.aShared });
    await seedArchivedInvoice(db, tenantA.tenantId as string, { key: 'h1', username: 'HeldBound' });
    await seedArchivedInvoice(db, tenantA.tenantId as string, {
      key: 'h2',
      username: 'heldnocode',
      panelCode: null,
    });
    await seedArchivedInvoice(db, tenantA.tenantId as string, {
      key: 'h3',
      username: 'neverpaid',
      status: 'unpaid',
    });
  });

  const inUse = (scope: TenantContext, panelId: string, name: string): Promise<boolean> => {
    const repo = new DrizzleServiceUsernameRepository(ctx.container.database.db);
    return ctx.container.uow.run(scope, (tx) =>
      repo.usernameInUseOnPanel(scope, panelId, name, tx),
    );
  };

  it('derives the same namespace key in SQL as the allocator', async () => {
    for (const url of [
      shared.baseUrl,
      'https://P.Example:443/x',
      'http://p.example:8080',
      'https://[::1]:2053',
    ]) {
      const { rows } = await ctx.container.database.db.execute<{ key: string }>(
        sql`SELECT public.nexa_panel_namespace_key('rickpanel', ${url}) AS key`,
      );
      expect(rows[0]?.key).toBe(namespaceKeyFor('rickpanel', url));
    }
  });

  it('refuses a held name on the bound host for every tenant sharing it, case-insensitively', async () => {
    expect(await inUse(tenantA, panels.aShared, 'heldbound')).toBe(true);
    expect(await inUse(tenantB, panels.bShared, 'heldbound')).toBe(true);
  });

  it('never affects an independent panel, in either tenant', async () => {
    expect(await inUse(tenantB, panels.bOwn, 'heldbound')).toBe(false);
    expect(await inUse(tenantA, panels.aOwn, 'heldbound')).toBe(false);
    expect(await inUse(tenantB, panels.bOwn, 'heldnocode')).toBe(false);
  });

  it('holds a code-less invoice on every panel of the importing tenant and their shared hosts', async () => {
    expect(await inUse(tenantA, panels.aOwn, 'heldnocode')).toBe(true);
    expect(await inUse(tenantB, panels.bShared, 'heldnocode')).toBe(true);
  });

  it('ignores never-paid invoices and unheld names', async () => {
    expect(await inUse(tenantA, panels.aShared, 'neverpaid')).toBe(false);
    expect(await inUse(tenantA, panels.aShared, 'free-name')).toBe(false);
  });

  it('stops holding once the latest archived status is never-paid', async () => {
    const db = ctx.container.database.db;
    // The archive is append-only: an archived row is never rewritten, not even by its owner.
    const rewrite = sql`
      UPDATE legacy_invoice_archive SET status = 'unpaid' WHERE invoice_key = 'h1'`;
    await expect(db.execute(rewrite)).rejects.toThrow();
    expect(await inUse(tenantA, panels.aShared, 'heldbound')).toBe(true);
    // A later archive run that saw the invoice become never-paid appends revision 2.
    await seedArchivedInvoice(db, tenantA.tenantId as string, {
      key: 'h1',
      username: 'HeldBound',
      status: 'unpaid',
      revision: 2,
    });
    expect(await inUse(tenantA, panels.aShared, 'heldbound')).toBe(false);
    expect(await inUse(tenantB, panels.bShared, 'heldbound')).toBe(false);
  });

  it('still blocks a lost-create reconcile through a hostname alias of the bound panel (D10)', async () => {
    // B configures A's physical panel by another hostname: allocation (namespace-scoped)
    // cannot see A's hold, but reconcile checks every importing tenant and never adopts.
    const alias = await ctx.container.panels.create(tenantB, adminActorFor(adminB), {
      name: 'b-alias',
      providerType: 'rickpanel',
      baseUrl: shared.baseUrl.replace('127.0.0.2', '127.0.0.4'),
      credentials: { username: shared.username, password: shared.password },
      activation: {},
      idempotencyKey: 'panel-b-alias',
    });
    expect(await inUse(tenantB, alias.view.panel.id, 'heldbound')).toBe(false);
    const { rows } = await ctx.container.database.db.execute<{ held: boolean; free: boolean }>(sql`
      SELECT public.nexa_legacy_name_held_anywhere('heldbound') AS held,
             public.nexa_legacy_name_held_anywhere('free-name') AS free`);
    expect(rows[0]).toEqual({ held: true, free: false });
  });

  it('runs as the application role and cannot be bypassed by RLS scope', async () => {
    // The tenant policy the application installs is on the archive (migrate.ts).
    type Secured = { rls: boolean; policies: number };
    const secured = await ctx.container.database.db.execute<Secured>(sql`
      SELECT c.relrowsecurity AS rls,
             (SELECT count(*)::int FROM pg_policy p
               WHERE p.polrelid = c.oid AND p.polname = ${TENANT_POLICY}) AS policies
        FROM pg_class c WHERE c.oid = 'public.legacy_invoice_archive'::regclass`);
    expect(secured.rows[0]).toEqual({ rls: true, policies: 1 });

    // One connection of the application's own pool: the restricted role, bound per checkout.
    const app = createDatabase(testAppDatabaseUrl(), 1);
    try {
      const countH1 = sql`
        SELECT count(*)::text AS n FROM legacy_invoice_archive WHERE invoice_key = 'h1'`;
      const archived = (scope: TenantContext) =>
        withDatabaseScope(scope, async () =>
          Number((await app.db.execute<{ n: string }>(countH1)).rows[0]?.n),
        );
      // RLS isolation: tenant A sees its archived invoice; tenant B cannot read it.
      expect(await archived(tenantA)).toBe(1);
      expect(await archived(tenantB)).toBe(0);
      // Unbound, the application role reads nothing at all.
      const unbound = sql`SELECT 1 FROM legacy_invoice_archive LIMIT 1`;
      const noTenant = { cause: { code: '42501' } };
      await expect(app.db.execute(unbound)).rejects.toMatchObject(noTenant);

      // Yet in tenant B's scope, as nexa_app, the guard still answers for A's hold on the
      // shared host: a yes/no from the definer function, never the archived row itself.
      type Answer = { role: string; held: boolean; other: boolean };
      const guard = sql`
        SELECT current_user AS role,
               public.nexa_legacy_name_held(${panels.bShared}::uuid, 'heldbound') AS held,
               public.nexa_legacy_name_held(${panels.bOwn}::uuid, 'heldbound') AS other`;
      const asB = await withDatabaseScope(
        tenantB,
        async () => (await app.db.execute<Answer>(guard)).rows[0],
      );
      expect(asB).toEqual({ role: 'nexa_app', held: true, other: false });
    } finally {
      await app.close();
    }
  });
});
