import { mkdir, mkdtemp, rm, stat, symlink, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { systemJobActor, type CorrelationId } from '@nexa/contracts';
import { repairArgs } from '../../../apps/api/src/maintenance/legacy-service-repair/args';
import { applyRepair } from '../../../apps/api/src/maintenance/legacy-service-repair/apply';
import { correct } from '../../../apps/api/src/maintenance/legacy-service-repair/correct';
import { generatePlan } from '../../../apps/api/src/maintenance/legacy-service-repair/plan';
import {
  readPrivateJson,
  report,
  sha256,
} from '../../../apps/api/src/maintenance/legacy-service-repair/report';
import { verify } from '../../../apps/api/src/maintenance/legacy-service-repair/verify';
import { AudienceFixtures } from '../../integration/audience-fixtures';
import {
  createAdmin,
  createTestContext,
  tenantA,
  tenantB,
  adminActorFor,
  type TestContext,
} from '../../integration/harness';
import { startFakeRickpanel } from '../../support/fake-rickpanel';

let ctx: TestContext;

beforeAll(async () => {
  ctx = await createTestContext({ PANEL_HTTP_ALLOW_LOOPBACK: 'true' });
}, 120_000);
afterAll(async () => {
  await ctx?.close();
});

it('writes private reports and rejects public or symlinked approvals', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'repair-proof-'));
  try {
    const dir = join(temp, 'reports');
    await mkdir(dir, { mode: 0o700 });
    await report(dir, 'plan', { items: [] }, []);
    const plan = join(dir, 'plan.json');
    expect((await stat(plan)).mode & 0o777).toBe(0o600);
    expect((await readPrivateJson(dir, plan)).value).toEqual({ items: [] });
    const shortcut = join(dir, 'approvals.json');
    await symlink(plan, shortcut);
    await expect(readPrivateJson(dir, shortcut)).rejects.toThrow();
    await chmod(plan, 0o644);
    await expect(readPrivateJson(dir, plan)).rejects.toThrow('Invalid private report file');
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

it('authorizes and attaches locally once, preserves money and tenant scope, and corrects without provider writes', async () => {
  await ctx.reset();
  ctx.container.setInstallationTenant(tenantA.tenantId);
  const c = { ...ctx.container, database: ctx.applicationDatabase };
  const db = ctx.container.database.db;
  const panel = await startFakeRickpanel({ host: '127.0.0.2' });
  try {
    const owner = await createAdmin(c, tenantA, {
      username: 'repair-owner-fixture',
      roleKeys: ['owner'],
    });
    const otherOwner = await createAdmin(c, tenantB, {
      username: 'repair-other-fixture',
      roleKeys: ['owner'],
    });
    const who = await new AudienceFixtures(ctx, tenantA.tenantId).customer({
      telegramUserId: '7000000199',
    });
    await new AudienceFixtures(ctx, tenantB.tenantId).customer({ telegramUserId: '7000000199' });
    const created = await c.panels.create(tenantA, adminActorFor(owner), {
      name: 'Repair fixture',
      baseUrl: panel.baseUrl,
      providerType: 'rickpanel',
      credentials: { username: panel.username, password: panel.password },
      activation: {},
      idempotencyKey: 'fixture:repair-panel',
    });
    const panelId = created.view.panel.id;
    const product = await c.legacyProducts.ensureShape(tenantA, adminActorFor(owner), {
      idempotencyKey: 'fixture:repair-shape',
      legacy: { codePanel: 'rp1', volume: '50', serviceTime: '30', timeUnit: null, isCustom: 0 },
    });
    expect(product.outcome).not.toBe('UNMAPPABLE');
    const importId = c.ids.uuid();
    const runId = c.ids.uuid();
    const t = tenantA.tenantId;
    const sum = 'a'.repeat(64);
    const key = 'abcd0001';
    await db.execute(sql`
      INSERT INTO legacy_nxpkg_imports (id, tenant_id, status, file_name, file_path, file_sha256, file_bytes,
        package_import_id, requested_by_admin_id, approved_dry_run_sha256, approved_at, approved_by_admin_id,
        apply_report, verify_report, dry_run_report, panel_bindings, finished_at, created_at, updated_at)
      VALUES (${importId}, ${t}, 'COMPLETED', 'synthetic.nxpkg', '/unavailable/synthetic.nxpkg', ${sum}, 1,
        'pkg-1', ${owner.id}, ${sum}, now(), ${owner.id},
        '{"history":[{"code":"service_ownership","count":1}]}'::jsonb,
        '{"synthetic":true,"recordCounts":[{"code":"invoice","count":1}]}'::jsonb,
        ${JSON.stringify({ cutover: { invoiceArchiveFingerprint: sum } })}::jsonb,
        ${JSON.stringify([{ codePanel: 'rp1', panelId }])}::jsonb, now(), now(), now())`);
    await db.execute(sql`
      INSERT INTO legacy_invoice_archive_runs (id, tenant_id, state, read_set_version,
        read_set_fingerprint, source_fingerprint, source_schema_hash, source_engine, synthetic,
        source_invoice_rows, source_user_rows, source_product_rows, promoted_rows, inserted_new,
        missing_in_snapshot, archive_invoices_after, started_at, verified_at, finished_at, updated_at)
      VALUES (${runId}, ${t}, 'COMPLETED', 1, ${sum}, ${sum}, ${sum}, 'SYNTHETIC_FIXTURE',
        true, 1, 1, 1, 1, 1, 0, 1, now(), now(), now(), now())`);
    await db.execute(sql`
      INSERT INTO legacy_invoice_archive (id, tenant_id, run_id, invoice_key, revision, revision_reason,
        key_shape_evidenced, raw_row, row_checksum, archive_checksum, classification, live, status,
        is_test, legacy_user_id, owner_present, username, panel_code, product_ref, price_note,
        sold_at, read_set_fingerprint, source_fingerprint, normalization_version, archived_at)
      VALUES (${c.ids.uuid()}, ${t}, ${runId}, ${key}, 1, 'FIRST_SEEN', true,
        '{"Volume":"50","Service_time":"30","is_custom":"0"}'::jsonb, ${sum}, ${sum},
        'LIVE_CANDIDATE', true, 'active', false, '7000000199', true,
        'Fixture_User', 'rp1', 'NONE', 'ABSENT', '2026-01-01T00:00:00Z'::timestamptz,
        ${sum}, ${sum}, 'legacy-invoice-archive:v1', now())`);
    await db.execute(sql`
      INSERT INTO legacy_history_records (id, tenant_id, nxpkg_import_id, package_import_id, record_type,
        idempotency_key, payload, created_at)
      VALUES (${c.ids.uuid()}, ${t}, ${importId}, 'pkg-1', 'service_ownership', 'legacy:fixture:owned',
        ${JSON.stringify({
          invoice_key: key,
          ownership_decision: 'NO_CONFLICT',
          final_owner_telegram_user_id: '7000000199',
          reason_codes: [],
        })}::jsonb, now())`);

    panel.seedUser('Fixture_User', { dataLimit: 50_000, usedTraffic: 7 });
    const coldRequests = panel.requests.length;
    const cold = await generatePlan(c, tenantA, repairArgs(['plan', '--tenant', t]), '1.2.0', null);
    expect(cold.classified).toEqual([{ key, outcome: 'INVENTORY_INCOMPLETE' }]);
    expect(panel.requests).toHaveLength(coldRequests);
    // Normal synthetic product traffic seeds the existing encrypted bearer cache. The repair
    // starts from the next request and is prohibited from sending its own token grant.
    await c.legacyPanelInventory({ inventoryRequestIntervalMs: 0 }).read(tenantA, panelId);
    const fixture = {
      username: 'Fixture_User',
      status: 'active',
      created_at: '2026-01-01T00:00:01Z',
      data_limit: 50_000,
      used_traffic: 7,
      expire: 0,
    };
    panel.intercept = (request) => {
      if (request.method !== 'GET') return null;
      // Answered, so a list walk would be visible below rather than fail.
      if (request.path.startsWith('/api/users')) {
        return { status: 200, body: { users: [fixture], total: 1 } };
      }
      const single = /^\/api\/user\/([^/?#]+)$/u.exec(request.path);
      if (single === null) return null;
      return decodeURIComponent(single[1] ?? '').toLowerCase() === 'fixture_user'
        ? { status: 200, body: fixture }
        : { status: 404, body: { detail: 'User not found' } };
    };
    const requestsBefore = panel.requests.length;
    const actor = systemJobActor('legacy-service-repair', c.ids.uuid() as CorrelationId);
    const planResult = await generatePlan(
      c,
      tenantA,
      repairArgs(['plan', '--tenant', t]),
      '1.2.0',
      null,
    );
    expect(planResult.classified).toEqual([{ key, outcome: 'PROVEN' }]);
    expect(planResult.plan.items[0]?.customerId).toBe(who);
    const plan = planResult.plan;
    const planSha256 = sha256(JSON.stringify(plan));
    const inputArgs = (ownerId: string) =>
      repairArgs([
        'apply',
        '--tenant',
        t,
        '--owner-admin-id',
        ownerId,
        '--reason',
        'synthetic approval',
        '--running-release',
        '1.2.0',
        '--plan',
        '/repair/plan.json',
        '--approvals',
        '/repair/approvals.json',
      ]);
    const run = (ownerId: string, instance = c, digest = planSha256) =>
      applyRepair({
        container: instance,
        scope: tenantA,
        actor,
        args: inputArgs(ownerId),
        plan,
        planSha256: digest,
        approvals: {
          planSha256: digest,
          ownerAdminId: ownerId,
          reason: 'synthetic approval',
          invoiceKeys: [key],
        },
        approvalsSha256: sum,
        extractSha256: null,
        leaseLost: () => false,
      });
    await expect(run(otherOwner.id)).rejects.toThrow('OWNER_REQUIRED');
    expect((await db.execute(sql`SELECT id FROM legacy_import_runs`)).rows).toEqual([]);
    const failAudit = new Proxy(c.audit, {
      get(target, property, receiver) {
        if (property !== 'record') return Reflect.get(target, property, receiver);
        return (...args: Parameters<typeof c.audit.record>) => {
          if (args[2].action === 'legacy.service_repair.adopt')
            throw new Error('injected audit failure');
          return target.record(...args);
        };
      },
    });
    await expect(
      run(owner.id, { ...c, audit: failAudit }, sha256(JSON.stringify(plan) + '\n')),
    ).rejects.toThrow('injected audit failure');
    expect((await db.execute(sql`SELECT id FROM services WHERE tenant_id = ${t}`)).rows).toEqual(
      [],
    );
    expect(
      (await db.execute(sql`SELECT id FROM service_username_reservations WHERE tenant_id = ${t}`))
        .rows,
    ).toEqual([]);
    expect(
      (
        await db.execute(sql`SELECT id FROM audit_logs WHERE tenant_id = ${t}
      AND action = 'legacy.service_repair.adopt'`)
      ).rows,
    ).toEqual([]);
    expect(
      (await db.execute(sql`SELECT status FROM legacy_import_runs WHERE tenant_id = ${t}`)).rows,
    ).toEqual([{ status: 'FAILED' }]);
    const first = await run(owner.id);
    expect(first.outcomes).toEqual([{ key, outcome: 'ADOPTED', serviceId: expect.any(String) }]);
    expect((await run(owner.id)).outcomes[0]?.outcome).toBe('ALREADY_ADOPTED');
    expect((await verify(c, tenantA, plan, planSha256, sum, [key]))[0]?.outcome).toBe('VERIFIED');
    const serviceId = first.outcomes[0]!.serviceId!;
    const correction = repairArgs([
      'correct',
      '--tenant',
      t,
      '--owner-admin-id',
      owner.id,
      '--reason',
      'synthetic correction',
      '--service-id',
      serviceId,
      '--running-release',
      '1.2.0',
    ]);
    expect(await correct(c, tenantA, actor, correction, () => false)).toMatchObject({
      outcome: 'CORRECTED',
    });
    expect(await correct(c, tenantA, actor, correction, () => false)).toMatchObject({
      outcome: 'ALREADY_CORRECTED',
    });
    expect((await run(owner.id)).outcomes[0]?.outcome).toBe('PREVIOUSLY_CORRECTED');
    const visible = await c.provisioning.pageForCustomer(tenantA, who as never, 1);
    expect(visible.items).toEqual([]);
    expect(
      (await db.execute(sql`SELECT id FROM service_username_reservations WHERE tenant_id = ${t}`))
        .rows,
    ).toEqual([]);
    expect(
      (await db.execute(sql`SELECT id FROM provisioning_operations WHERE tenant_id = ${t}`)).rows,
    ).toEqual([]);
    expect(
      (await db.execute(sql`SELECT id FROM wallet_entries WHERE tenant_id = ${t}`)).rows,
    ).toEqual([]);
    expect(panel.requests.slice(requestsBefore).length).toBeGreaterThan(0);
    expect(panel.requests.slice(requestsBefore).every((request) => request.method === 'GET')).toBe(
      true,
    );
    // Plan, apply and every replay: exact single-user reads only, never the list route.
    expect(
      panel.requests
        .slice(requestsBefore)
        .filter((request) => !/^\/api\/user\/[^/?#]+$/u.test(request.path)),
    ).toEqual([]);
    expect(panel.users.has('Fixture_User')).toBe(true);
  } finally {
    await panel.close();
  }
}, 120_000);
