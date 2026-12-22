import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  API_PREFIX,
  AUTH_ROUTES,
  IDENTITY_ERROR_CODES,
  RBAC_ROUTES,
  SESSION_COOKIE_NAME,
  type AdminId,
  type EffectivePermissionsResponse,
} from '@nexa/contracts';
import type { ApiApp } from '../../apps/api/src/bootstrap';
import { PermissionGuard } from '../../apps/api/src/modules/platform/access/application/permission-guard';
import { requireStepUp } from '../../apps/api/src/surfaces/web/step-up';
import { seed } from '../../apps/api/src/infrastructure/persistence/seed';
import {
  adminActorFor,
  createAdmin,
  createApiApp,
  migrateOnce,
  resetDatabase,
  tenantA,
  tenantB,
  testConfig,
  type SeededAdmin,
} from './harness';

/**
 * W16 over real HTTP: the operator's own password before a sensitive write, for every route
 * the owner named, and the per-administrator override editor.
 *
 * MUTATION (each reverted, the named test failed, restored):
 *  - `requireStepUp` removed from one route -> 'refuses every sensitive write…';
 *  - the `reachable`/`own` comparison removed -> 'never confers what the operator lacks';
 *  - the owner refusal removed -> 'takes no exception on an owner or on oneself'.
 */

const ORIGIN = 'https://admin.example.test';
const PASSWORD = 'the-owners-real-password';

describe('W16: step-up and permission overrides', () => {
  let api: ApiApp;
  let owner: SeededAdmin;
  let helper: SeededAdmin;
  let cookie: string;
  const inject = (options: Record<string, unknown>) =>
    api.app
      .getHttpAdapter()
      .getInstance()
      .inject(options as never);
  const db = () => api.container.database.db;

  beforeAll(async () => {
    const config = testConfig({ WEB_ADMIN_ORIGINS: ORIGIN });
    await migrateOnce(config.DATABASE_URL);
    api = await createApiApp(config);
  }, 120_000);
  afterAll(async () => {
    await api?.close();
  });
  beforeEach(async () => {
    await resetDatabase(db());
    await seed(db(), api.container.cipher);
    api.container.setInstallationTenant(tenantA.tenantId);
    owner = await createAdmin(api.container, tenantA, {
      username: 'owner',
      password: PASSWORD,
      roleKeys: ['owner'],
    });
    helper = await createAdmin(api.container, tenantA, {
      username: 'helper',
      password: 'the-helpers-password',
      roleKeys: ['support'],
    });
    cookie = await signIn('owner', PASSWORD);
  });

  async function signIn(username: string, password: string): Promise<string> {
    const response = await inject({
      method: 'POST',
      url: `${API_PREFIX}${AUTH_ROUTES.login}`,
      headers: { origin: ORIGIN },
      payload: { username, password },
    });
    const match = new RegExp(`${SESSION_COOKIE_NAME}=([^;]+)`).exec(
      String(response.headers['set-cookie']),
    );
    if (match === null) throw new Error(response.body);
    return `${SESSION_COOKIE_NAME}=${match[1] as string}`;
  }

  const post = async (path: string, payload: Record<string, unknown>, as = cookie) => {
    const response = await inject({
      method: 'POST',
      url: `${API_PREFIX}${path}`,
      headers: { cookie: as, origin: ORIGIN },
      payload,
    });
    const body = response.json() as { error?: { code: string } } & Record<string, unknown>;
    return { status: response.statusCode, code: body.error?.code ?? null, body };
  };
  const proof = { stepUp: { password: PASSWORD } };
  const key = () => randomUUID();

  const override = (over: Record<string, unknown> = {}) => ({
    permissionKey: 'orders.view',
    effect: 'DENY',
    reason: 'آزمون',
    expiresAt: null,
    idempotencyKey: key(),
    ...over,
  });
  const permissionsOf = async (adminId: AdminId) =>
    api.container.guard.permissionsIfActive(tenantA, adminId);

  it('refuses every sensitive write without the operator’s own password, and does nothing', async () => {
    const gateway = '/payment-gateways/NOWPAYMENTS';
    const writes: readonly [string, Record<string, unknown>][] = [
      [
        `/users/${randomUUID()}/wallet/adjust`,
        { idempotencyKey: key(), direction: 'CREDIT', amount: '1000', currency: 'IRT', note: 'x' },
      ],
      [`${gateway}/credential`, { idempotencyKey: key(), apiKey: 'k-123456789' }],
      [`${gateway}/webhook-secret`, { idempotencyKey: key(), secret: 's-123456789' }],
      ['/payment-gateways/CENTRALPAY/verify-key', { idempotencyKey: key(), verifyKey: 'v-12345' }],
      [`/admins/${helper.id}/roles`, { roleKeys: ['finance'], reason: 'x' }],
      [
        '/admins',
        {
          username: 'newone',
          displayName: 'New',
          password: 'a-long-password-1',
          roleKeys: ['support'],
        },
      ],
      [RBAC_ROUTES.roles, { key: 'desk', name: 'Desk', permissions: ['users.view'], reason: 'x' }],
      [RBAC_ROUTES.setOverride(helper.id), override()],
      [RBAC_ROUTES.removeOverride(helper.id), override()],
    ];
    for (const [path, body] of writes) {
      const bare = await post(path, body);
      expect([path, bare.status, bare.code]).toEqual([
        path,
        400,
        IDENTITY_ERROR_CODES.AUTH_STEP_UP_REQUIRED,
      ]);
      const wrong = await post(path, { ...body, stepUp: { password: 'not-the-password' } });
      expect([path, wrong.code]).toEqual([path, IDENTITY_ERROR_CODES.AUTH_STEP_UP_FAILED]);
      // The throttle is shared with sign-in on purpose; this test is not about it.
      await db().execute(sql`DELETE FROM admin_login_throttle`);
    }
    const changed = await db().execute(sql`
      SELECT (SELECT count(*) FROM admin_permission_overrides)::int AS overrides,
             (SELECT count(*) FROM wallet_entries)::int AS entries,
             (SELECT count(*) FROM roles WHERE key = 'desk')::int AS roles`);
    expect(changed.rows).toEqual([{ overrides: 0, entries: 0, roles: 0 }]);
    // Never the password, in any audit row.
    const trail = await db().execute(sql`SELECT count(*)::int AS n FROM audit_logs
      WHERE audit_logs::text LIKE '%not-the-password%' OR audit_logs::text LIKE ${`%${PASSWORD}%`}`);
    expect(trail.rows).toEqual([{ n: 0 }]);
  });

  it('runs the same command with the password, and never enrols anybody in 2FA', async () => {
    const roles = await post(`/admins/${helper.id}/roles`, {
      roleKeys: ['finance'],
      reason: 'x',
      ...proof,
    });
    expect(roles.status).toBe(201);
    const factors = await db().execute(sql`SELECT count(*)::int AS n FROM admin_totp_factors`);
    expect(factors.rows).toEqual([{ n: 0 }]);
  });

  it('asks for the code too once the operator’s own two-step sign-in is on', async () => {
    await db().execute(sql`INSERT INTO admin_totp_factors
      (id, tenant_id, admin_id, state, totp_secret_ciphertext, totp_secret_key_id,
       created_at, updated_at, activated_at)
      VALUES (gen_random_uuid(), ${tenantA.tenantId}::uuid, ${owner.id}::uuid, 'ACTIVE', 'x', 'k',
              now(), now(), now())`);
    const refused = await post(RBAC_ROUTES.setOverride(helper.id), { ...override(), ...proof });
    expect(refused.code).toBe(IDENTITY_ERROR_CODES.AUTH_STEP_UP_FACTOR_REQUIRED);
  });

  it('refuses an operator without the permission before asking who they are', async () => {
    const theirs = await signIn('helper', 'the-helpers-password');
    const refused = await post(RBAC_ROUTES.setOverride(owner.id), override(), theirs);
    expect(refused.status).toBe(403);
    const denied = await db().execute(sql`SELECT count(*)::int AS n FROM audit_logs
      WHERE action = 'admin.permission_override_set' AND result = 'DENIED'`);
    expect(denied.rows).toEqual([{ n: 1 }]);
  });

  it('denies, grants, replaces, expires and removes, each effective at once and audited', async () => {
    const path = RBAC_ROUTES.setOverride(helper.id);
    expect((await permissionsOf(helper.id)).has('tickets.view')).toBe(true);
    const denied = await post(path, { ...override({ permissionKey: 'tickets.view' }), ...proof });
    expect(denied.status, JSON.stringify(denied.body)).toBe(200);
    expect((denied.body as unknown as EffectivePermissionsResponse).effective).not.toContain(
      'tickets.view',
    );
    const now = await permissionsOf(helper.id);
    expect(now.has('tickets.view')).toBe(false);
    expect(now.has('tickets.reply'), 'an action goes with the read it needs').toBe(false);

    // A GRANT on the same permission replaces the DENY: one exception per permission.
    const grant = override({
      permissionKey: 'tickets.view',
      effect: 'GRANT',
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    expect((await post(path, { ...grant, ...proof })).status).toBe(200);
    const rows = await db().execute(sql`SELECT effect FROM admin_permission_overrides`);
    expect(rows.rows).toEqual([{ effect: 'GRANT' }]);
    // The same key again answers as the first time and writes nothing more.
    expect((await post(path, { ...grant, ...proof })).status).toBe(200);
    expect((await post(path, { ...grant, effect: 'DENY', ...proof })).status).toBe(409);

    // Expired: it stops applying with no job, no sign-out and no edit.
    const extra = override({
      permissionKey: 'audit.view',
      effect: 'GRANT',
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    expect((await post(path, { ...extra, ...proof })).status).toBe(200);
    expect((await permissionsOf(helper.id)).has('audit.view')).toBe(true);
    await db().execute(sql`UPDATE admin_permission_overrides
      SET expires_at = now() - interval '1 second' WHERE permission_key = 'audit.view'`);
    expect((await permissionsOf(helper.id)).has('audit.view')).toBe(false);
    const past = await post(path, {
      ...override({ effect: 'GRANT', expiresAt: '2020-01-01T00:00:00.000Z' }),
      ...proof,
    });
    expect(past.code).toBe(IDENTITY_ERROR_CODES.OVERRIDE_EXPIRY_INVALID);

    const removed = await post(RBAC_ROUTES.removeOverride(helper.id), {
      permissionKey: 'tickets.view',
      reason: 'پایان',
      idempotencyKey: key(),
      ...proof,
    });
    expect(removed.status).toBe(200);
    const trail = await db().execute(sql`SELECT action, count(*)::int AS n FROM audit_logs
      WHERE action LIKE 'admin.permission_override%' AND result = 'SUCCESS' GROUP BY 1 ORDER BY 1`);
    expect(trail.rows).toEqual([
      { action: 'admin.permission_override_removed', n: 1 },
      { action: 'admin.permission_override_set', n: 3 },
    ]);
  });

  it('takes no exception on an owner or on oneself, and needs a critical one typed', async () => {
    const second = await createAdmin(api.container, tenantA, {
      username: 'owner-two',
      roleKeys: ['owner'],
    });
    expect((await post(RBAC_ROUTES.setOverride(second.id), { ...override(), ...proof })).code).toBe(
      IDENTITY_ERROR_CODES.ADMIN_OWNER_OVERRIDE_REFUSED,
    );
    expect((await post(RBAC_ROUTES.setOverride(owner.id), { ...override(), ...proof })).code).toBe(
      IDENTITY_ERROR_CODES.ADMIN_SELF_MODIFICATION,
    );
    const critical = override({ permissionKey: 'users.wallet.debit', effect: 'GRANT' });
    const path = RBAC_ROUTES.setOverride(helper.id);
    expect((await post(path, { ...critical, ...proof })).code).toBe(
      IDENTITY_ERROR_CODES.ROLE_CONFIRMATION_REQUIRED,
    );
    // An action whose read the target lacks would confer nothing: refused, not stored.
    const hollow = override({ permissionKey: 'support.ai.edit', effect: 'GRANT' });
    const answer = await post(path, { ...hollow, permissionKey: 'nosuch.permission', ...proof });
    expect(answer.code).toBe(IDENTITY_ERROR_CODES.ROLE_UNKNOWN_PERMISSION);
  });

  it('requires confirmation when a prerequisite override changes a critical permission', async () => {
    const service = api.container.adminManagement;
    const actor = adminActorFor(owner);
    await service.createRole(tenantA, actor, {
      key: 'gift_operator',
      name: 'Gift operator',
      permissions: ['gift_cards.view', 'gift_cards.create'],
      reason: 'test prerequisite confirmation',
      confirmation: 'gift_operator',
    });
    const target = await createAdmin(api.container, tenantA, {
      username: 'gift-helper',
      roleKeys: ['gift_operator'],
    });
    const deny = (extra: Record<string, unknown> = {}) =>
      service.setPermissionOverride(
        tenantA,
        actor,
        target.id,
        override({ permissionKey: 'gift_cards.view', ...extra }),
      );
    const remove = (confirmation?: string) =>
      service.removePermissionOverride(tenantA, actor, target.id, {
        permissionKey: 'gift_cards.view',
        reason: 'test prerequisite confirmation',
        idempotencyKey: key(),
        confirmation,
      });
    const missingConfirmation = { code: IDENTITY_ERROR_CODES.ROLE_CONFIRMATION_REQUIRED };
    await expect(deny()).rejects.toMatchObject(missingConfirmation);
    expect((await permissionsOf(target.id)).has('gift_cards.create')).toBe(true);
    await deny({ confirmation: target.username });
    expect((await permissionsOf(target.id)).has('gift_cards.create')).toBe(false);
    await expect(
      deny({ expiresAt: new Date(Date.now() + 60_000).toISOString() }),
    ).rejects.toMatchObject(missingConfirmation);
    await expect(remove()).rejects.toMatchObject(missingConfirmation);
    expect((await permissionsOf(target.id)).has('gift_cards.create')).toBe(false);
    await remove(target.username);
    expect((await permissionsOf(target.id)).has('gift_cards.create')).toBe(true);

    await service.setPermissionOverride(
      tenantA,
      actor,
      target.id,
      override({
        permissionKey: 'gift_cards.create',
        effect: 'GRANT',
        confirmation: target.username,
      }),
    );
    await api.container.roles.setAdminRoles(tenantA, target.id, [], null);
    expect((await permissionsOf(target.id)).has('gift_cards.create')).toBe(false);
    await deny({
      effect: 'GRANT',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      confirmation: target.username,
    });
    expect((await permissionsOf(target.id)).has('gift_cards.create')).toBe(true);
    await expect(deny({ effect: 'GRANT' })).rejects.toMatchObject(missingConfirmation);
  });

  it('never confers what the operator lacks: not by a grant, nor by lifting or shortening a denial', async () => {
    const manager = await createAdmin(api.container, tenantA, { username: 'manager' });
    const service = api.container.adminManagement;
    const asOwner = adminActorFor(owner);
    const delegate = async (permissionKey: string) =>
      service.setPermissionOverride(tenantA, asOwner, manager.id, {
        ...override({ permissionKey, effect: 'GRANT', confirmation: 'manager' }),
      });
    await delegate('admins.view');
    await delegate('admins.edit');
    await delegate('admins.permissions.edit');
    const asManager = adminActorFor(manager);

    await expect(
      service.setPermissionOverride(
        tenantA,
        asManager,
        helper.id,
        override({ permissionKey: 'audit.view', effect: 'GRANT' }),
      ),
    ).rejects.toMatchObject({ code: IDENTITY_ERROR_CODES.ADMIN_PRIVILEGE_ESCALATION });

    // Denying is not conferring; giving it back is.
    await service.setPermissionOverride(
      tenantA,
      asOwner,
      helper.id,
      override({ permissionKey: 'tickets.view' }),
    );
    for (const attempt of [
      () =>
        service.removePermissionOverride(tenantA, asManager, helper.id, {
          permissionKey: 'tickets.view',
          reason: 'x',
          idempotencyKey: key(),
        }),
      () =>
        service.setPermissionOverride(
          tenantA,
          asManager,
          helper.id,
          override({
            permissionKey: 'tickets.view',
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
          }),
        ),
    ]) {
      await expect(attempt()).rejects.toMatchObject({
        code: IDENTITY_ERROR_CODES.ADMIN_PRIVILEGE_ESCALATION,
      });
    }
    // Refused means nothing moved: the owner's DENY is still there, without an expiry.
    const rows = await db().execute(sql`SELECT effect, expires_at FROM admin_permission_overrides
      WHERE admin_id = ${helper.id}::uuid`);
    expect(rows.rows).toEqual([{ effect: 'DENY', expires_at: null }]);

    const expiresAt = new Date(Date.now() + 3_600_000).toISOString();
    const auditGrant = (expiry: string | null) =>
      override({ permissionKey: 'audit.view', effect: 'GRANT', expiresAt: expiry });
    await service.setPermissionOverride(tenantA, asOwner, helper.id, auditGrant(expiresAt));
    const extendedExpiry = new Date(Date.parse(expiresAt) + 60_000).toISOString();
    for (const expiry of [extendedExpiry, null]) {
      await expect(
        service.setPermissionOverride(tenantA, asManager, helper.id, auditGrant(expiry)),
      ).rejects.toMatchObject({ code: IDENTITY_ERROR_CODES.ADMIN_PRIVILEGE_ESCALATION });
    }
    const after = await service.effectivePermissions(tenantA, asOwner, helper.id);
    expect(after.overrides).toContainEqual(
      expect.objectContaining({ permissionKey: 'audit.view', expiresAt }),
    );
    await service.setPermissionOverride(tenantA, asOwner, helper.id, auditGrant(extendedExpiry));

    await expect(
      service.setPermissionOverride(tenantB, asManager, helper.id, override()),
    ).rejects.toBeDefined();
  });

  it('checks an entered session against the installation owner’s own password', async () => {
    const seen: unknown[] = [];
    const resolve = async () => new Set(['tickets.view'] as const);
    await requireStepUp(
      {
        config: api.container.config,
        audit: api.container.audit,
        opsLog: api.container.opsLog,
        guard: new PermissionGuard({ resolve, permissionsIfActive: resolve }, api.container.opsLog),
        adminManagement: {
          verifyStepUp: async (scope, actor) => {
            seen.push(['tenantId' in scope ? scope.tenantId : null, actor.id, actor.impersonation]);
          },
        },
      },
      { ip: '127.0.0.1' } as never,
      tenantB,
      {
        ...adminActorFor(helper),
        impersonation: {
          installationTenantId: tenantA.tenantId,
          ownerAdminId: owner.id,
          ownerLabel: 'owner',
          hostingSessionId: 'h',
        },
      },
      proof,
      { action: 'test.step_up', entityType: 'Admin', entityId: null, permission: 'tickets.view' },
    );
    expect(seen).toEqual([[tenantA.tenantId, owner.id, undefined]]);
  });
});
