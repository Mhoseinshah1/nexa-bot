import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  API_PREFIX,
  AUDIENCE_ERROR_CODES,
  AUDIENCE_ROUTES,
  AUTH_ROUTES,
  BROADCAST_ROUTES,
  BULK_OPERATION_ROUTES,
  CAMPAIGN_ROUTES,
  SESSION_COOKIE_NAME,
  audienceOptionsResponseSchema,
  audiencePreviewResponseSchema,
  broadcastResponseSchema,
  bulkOperationResponseSchema,
  bulkPreviewResponseSchema,
  errorResponseSchema,
} from '@nexa/contracts';
import type { ApiApp } from '../../apps/api/src/bootstrap';
import { seed, SEED_IDS } from '../../apps/api/src/infrastructure/persistence/seed';
import {
  createApiApp,
  createAdmin,
  migrateOnce,
  resetDatabase,
  tenantA,
  testConfig,
} from './harness';
import { DrizzleBroadcastRepository } from '../../apps/api/src/modules/commerce/broadcasts/infrastructure/drizzle-broadcast.repository';
import { DrizzleBulkOperationRepository } from '../../apps/api/src/modules/commerce/bulk-operations/infrastructure/drizzle-bulk-operation.repository';
import { AudienceFixtures } from './audience-fixtures';

/**
 * The audience routes over HTTP (round N): every response parses against its contract
 * schema, a definition the contract refuses is a 400 with the audience's own code, and the
 * server — not the Web Admin — refuses a reader without `users.view`.
 */

const ORIGIN = 'https://admin.example.test';

describe('audience HTTP surface', () => {
  let api: ApiApp;
  let ownerCookie: string;
  let technicalCookie: string;

  const inject = (options: Record<string, unknown>) =>
    api.app
      .getHttpAdapter()
      .getInstance()
      .inject(options as never);

  beforeAll(async () => {
    const config = testConfig();
    await migrateOnce(config.DATABASE_URL);
    api = await createApiApp(config);
  });

  afterAll(async () => {
    await api?.close();
  });

  async function cookieFor(username: string): Promise<string> {
    const response = await inject({
      method: 'POST',
      url: `${API_PREFIX}${AUTH_ROUTES.login}`,
      headers: { origin: ORIGIN },
      payload: { username, password: `the-${username}-password` },
    });
    const header = String(response.headers['set-cookie'] ?? '');
    const match = new RegExp(`${SESSION_COOKIE_NAME}=([^;]+)`).exec(header);
    if (match === null) throw new Error(`No session cookie for ${username}: ${response.body}`);
    return `${SESSION_COOKIE_NAME}=${match[1] as string}`;
  }

  beforeEach(async () => {
    await resetDatabase(api.container.database.db);
    await seed(api.container.database.db, api.container.cipher);
    api.container.setInstallationTenant(tenantA.tenantId);
    for (const [username, role] of [
      ['owner', 'owner'],
      ['technical', 'technical'],
    ] as const) {
      await createAdmin(api.container, tenantA, {
        username,
        password: `the-${username}-password`,
        roleKeys: [role],
      });
    }
    ownerCookie = await cookieFor('owner');
    technicalCookie = await cookieFor('technical');
  });

  const post = (path: string, cookie: string, payload: unknown) =>
    inject({
      method: 'POST',
      url: `${API_PREFIX}${path}`,
      headers: { cookie, origin: ORIGIN },
      payload,
    });

  it('previews a definition and lists the builder’s options', async () => {
    const fixtures = new AudienceFixtures(
      { container: api.container } as never,
      tenantA.tenantId as string,
    );
    await fixtures.customer({ telegramUserId: '7001', botInstanceId: SEED_IDS.botA1 });
    await fixtures.tier('gold');

    const preview = await post(AUDIENCE_ROUTES.preview, ownerCookie, {
      definition: { version: 1, purchase: 'NEVER_PURCHASED' },
    });
    expect(preview.statusCode).toBe(201);
    const body = audiencePreviewResponseSchema.parse(preview.json()).preview;
    expect(body).toMatchObject({ customers: 1, reachable: 1 });

    const options = await inject({
      method: 'GET',
      url: `${API_PREFIX}${AUDIENCE_ROUTES.options}`,
      headers: { cookie: ownerCookie, origin: ORIGIN },
    });
    expect(options.statusCode).toBe(200);
    const parsed = audienceOptionsResponseSchema.parse(options.json());
    expect(parsed.currency).toBe('IRT');
    expect(parsed.resellerTiers.map((tier) => tier.name)).toEqual(['gold']);
    // Roadmap C3 (PR #245 review m5): the tenant's bots ON THE WIRE — names and status only,
    // never a token or its ciphertext, read from the raw response, not the parsed one.
    const raw = options.json() as { bots: Record<string, unknown>[] };
    expect(raw.bots.length).toBeGreaterThan(0);
    for (const bot of raw.bots)
      expect(Object.keys(bot).sort()).toEqual(['id', 'status', 'username']);
    expect(options.body).not.toMatch(/token|ciphertext/i);
  });

  it('refuses an invalid definition as a 400 with the audience code', async () => {
    const response = await post(AUDIENCE_ROUTES.preview, ownerCookie, {
      definition: { version: 1, walletBalance: { currency: 'IRT' } },
    });
    expect(response.statusCode).toBe(400);
    expect(errorResponseSchema.parse(response.json()).error.code).toBe(
      AUDIENCE_ERROR_CODES.DEFINITION_INVALID,
    );
  });

  it('refuses a caller without users.view', async () => {
    const response = await post(AUDIENCE_ROUTES.preview, technicalCookie, {
      definition: { version: 1 },
    });
    expect(response.statusCode).toBe(403);
  });

  /** An administrator holding ONLY a custom role with exactly these keys. */
  async function customCookie(username: string, permissions: readonly string[]): Promise<string> {
    const db = api.container.database.db;
    const roleId = api.container.ids.uuid();
    await db.execute(sql`
      INSERT INTO roles (id, tenant_id, key, name, is_system)
      VALUES (${roleId}, ${tenantA.tenantId}, ${username}, ${username}, false)`);
    for (const permission of permissions) {
      await db.execute(sql`
        INSERT INTO role_permissions (tenant_id, role_id, permission_key)
        VALUES (${tenantA.tenantId}, ${roleId}, ${permission})`);
    }
    const admin = await createAdmin(api.container, tenantA, {
      username,
      password: `the-${username}-password`,
    });
    await db.execute(sql`
      INSERT INTO admin_roles (tenant_id, admin_id, role_id)
      VALUES (${tenantA.tenantId}, ${admin.id}, ${roleId})`);
    return cookieFor(username);
  }

  const options = (cookie: string) =>
    inject({
      method: 'GET',
      url: `${API_PREFIX}${AUDIENCE_ROUTES.options}`,
      headers: { cookie, origin: ORIGIN },
    });

  it('only exposes purchase criteria to operators who can read both order domains', async () => {
    const definition = {
      version: 1,
      purchaseFilter: {
        from: null,
        before: null,
        minCount: 1,
        maxCount: null,
        currency: null,
        minMinor: null,
        maxMinor: null,
      },
    };
    for (const [index, orderPermission] of ['orders.view', 'digital.orders.view'].entries()) {
      const cookie = await customCookie(`one_domain_${index}`, ['users.view', orderPermission]);
      expect(
        audienceOptionsResponseSchema.parse((await options(cookie)).json()).mayUsePurchaseFilters,
      ).toBeUndefined();
      expect((await post(AUDIENCE_ROUTES.preview, cookie, { definition })).statusCode).toBe(403);
      expect(
        (await post(AUDIENCE_ROUTES.preview, cookie, { definition: { version: 1 } })).statusCode,
      ).toBe(201);
    }
    const cookie = await customCookie('both_order_domains', [
      'users.view',
      'orders.view',
      'digital.orders.view',
    ]);
    expect(
      audienceOptionsResponseSchema.parse((await options(cookie)).json()).mayUsePurchaseFilters,
    ).toBe(true);
    expect((await post(AUDIENCE_ROUTES.preview, cookie, { definition })).statusCode).toBe(201);
  });

  it('guards authoring and inspecting a broadcast that targets purchase figures', async () => {
    const cookie = await customCookie('broadcast_one_domain', [
      'users.view',
      'orders.view',
      'broadcasts.view',
      'broadcasts.send',
    ]);
    const draft = {
      idempotencyKey: 'audience-purchase-broadcast',
      title: 'Synthetic targeting',
      contentKind: 'TEXT',
      body: 'آزمایش',
      buttons: [],
      audience: {
        version: 1,
        purchaseFilter: {
          from: null,
          before: null,
          minCount: 1,
          maxCount: null,
          currency: null,
          minMinor: null,
          maxMinor: null,
        },
      },
    };
    expect((await post(BROADCAST_ROUTES.create, cookie, draft)).statusCode).toBe(403);
    const created = await post(BROADCAST_ROUTES.create, ownerCookie, draft);
    expect(created.statusCode).toBe(201);
    const { id } = broadcastResponseSchema.parse(created.json()).broadcast;
    const headers = { origin: ORIGIN, cookie };
    expect(
      (await inject({ method: 'GET', url: `${API_PREFIX}/broadcasts/${id}`, headers })).statusCode,
    ).toBe(403);
    const list = await inject({
      method: 'GET',
      url: `${API_PREFIX}${BROADCAST_ROUTES.list}`,
      headers,
    });
    expect(list.statusCode).toBe(200);
    expect(list.body).not.toContain(id);

    const original = {
      ...draft,
      idempotencyKey: 'audience-purchase-replay',
      audience: { version: 1 },
    };
    const { broadcast: legacy } = broadcastResponseSchema.parse(
      (await post(BROADCAST_ROUTES.create, cookie, original)).json(),
    );
    const { idempotencyKey: _key, ...content } = draft;
    const updated = await post(`/broadcasts/${legacy.id}/draft`, ownerCookie, {
      ...content,
      expectedVersion: legacy.version,
    });
    expect(updated.statusCode).toBe(201);
    expect((await post(BROADCAST_ROUTES.create, cookie, original)).statusCode).toBe(403);
    const denials = await api.container.database.db.execute(sql`
      SELECT entity_id, after ->> 'deniedPermission' AS permission FROM audit_logs
      WHERE tenant_id = ${tenantA.tenantId} AND action = 'broadcast.create' AND result = 'DENIED'
      ORDER BY entity_id NULLS FIRST
    `);
    expect(denials.rows).toEqual([
      { entity_id: null, permission: 'digital.orders.view' },
      { entity_id: legacy.id, permission: 'digital.orders.view' },
    ]);
  });

  it('protects standalone qualifying sales on lists, draft scans and separate counts', async () => {
    const cookie = await customCookie('lists_one_domain', [
      'users.view',
      'orders.view',
      'broadcasts.view',
      'bulk_operations.view',
      'campaigns.view',
    ]);
    const get = (path: string, session: string) =>
      inject({
        method: 'GET',
        url: `${API_PREFIX}${path}`,
        headers: { origin: ORIGIN, cookie: session },
      });
    const fixtures = new AudienceFixtures(
      { container: api.container } as never,
      tenantA.tenantId as string,
    );
    const customerId = await fixtures.customer({
      telegramUserId: '7228',
      botInstanceId: SEED_IDS.botA1,
    });
    await fixtures.order({ customerId, panelId: await fixtures.panel() });
    const definition = {
      version: 1,
      qualifyingSales: { period: '7', productIds: [], categoryIds: [] },
    };
    expect((await post(AUDIENCE_ROUTES.preview, cookie, { definition })).statusCode).toBe(403);
    const draft = broadcastResponseSchema.parse(
      (
        await post(BROADCAST_ROUTES.create, ownerCookie, {
          idempotencyKey: 'scoped-broadcast',
          title: 'Scoped',
          contentKind: 'TEXT',
          body: 'آزمایش',
          buttons: [],
          audience: definition,
        })
      ).json(),
    ).broadcast;
    const db = api.container.database.db;
    const broadcasts = new DrizzleBroadcastRepository(db);
    expect(await broadcasts.draftEmojiPage(tenantA, null, 10)).toHaveLength(1);
    expect.soft(await broadcasts.draftEmojiPage(tenantA, null, 10, true)).toEqual([]);
    const preview = audiencePreviewResponseSchema.parse(
      (await post(BROADCAST_ROUTES.preview(draft.id), ownerCookie, {})).json(),
    ).preview;
    expect(preview.customers).toBe(1);
    const launched = await post(BROADCAST_ROUTES.launch(draft.id), ownerCookie, {
      idempotencyKey: 'scoped-launch',
      mode: 'NOW',
      scheduledAt: null,
      expectedVersion: draft.version,
      expectedDefinitionHash: preview.definitionHash,
      expectedRecipients: preview.customers,
      expectedFingerprint: preview.fingerprint,
      confirmed: true,
      typedCount: null,
    });
    expect(launched.statusCode, launched.body).toBe(201);
    expect((await broadcasts.counts(tenantA, [draft.id])).get(draft.id)?.total).toBe(1);
    expect.soft((await broadcasts.counts(tenantA, [draft.id], true)).get(draft.id)?.total).toBe(0);
    const grant = { kind: 'WALLET_CREDIT', amountMinor: '1000', currency: 'IRT' };
    const bulk = bulkPreviewResponseSchema.parse(
      (await post(BULK_OPERATION_ROUTES.preview, ownerCookie, { grant, definition })).json(),
    ).preview;
    expect(bulk.count).toBe(1);
    const created = await post(BULK_OPERATION_ROUTES.create, ownerCookie, {
      idempotencyKey: 'scoped-bulk',
      stepUp: { password: 'the-owner-password' },
      grant,
      definition,
      notify: false,
      note: 'gift',
      expectedDefinitionHash: bulk.definitionHash,
      expectedCount: bulk.count,
      expectedFingerprint: bulk.fingerprint,
      expectedTotalMinor: bulk.totalLiability?.amountMinor ?? null,
      confirmed: true,
      typedCount: bulk.count,
      notBefore: null,
    });
    expect(created.statusCode, created.body).toBe(201);
    const { operation } = bulkOperationResponseSchema.parse(created.json());
    const operations = new DrizzleBulkOperationRepository(db);
    expect((await operations.counts(tenantA, [operation.id])).get(operation.id)?.total).toBe(1);
    expect
      .soft((await operations.counts(tenantA, [operation.id], true)).get(operation.id)?.total)
      .toBe(0);
    // Reuse the canonical persisted definition and its hash for a campaign draft.
    const campaignId = api.container.ids.uuid();
    await db.execute(sql`
      INSERT INTO campaigns (id, tenant_id, name, starts_at, ends_at, audience, audience_hash)
      SELECT ${campaignId}, tenant_id, 'Scoped', now(), now()+interval '1 day', audience_definition, audience_hash
      FROM broadcasts WHERE tenant_id=${tenantA.tenantId} AND id=${draft.id}`);
    for (const [path, id] of [
      [BROADCAST_ROUTES.list, draft.id],
      [BULK_OPERATION_ROUTES.list, operation.id],
      [CAMPAIGN_ROUTES.list, campaignId],
    ] as const) {
      expect((await get(`${path}/${id}`, cookie)).statusCode, path).toBe(403);
      const full = await get(path, ownerCookie);
      expect(full.statusCode, path).toBe(200);
      expect(full.body, path).toContain(id);
      const restricted = await get(path, cookie);
      expect(restricted.statusCode, path).toBe(200);
      expect.soft(restricted.body, path).not.toContain(id);
    }
  });

  // Codex R1 on PR #117: the options are the vocabulary of every consumer's form, so a role
  // that may run the action reads them without being handed the customer list.
  it('serves the options to every consuming action without users.view, and to nobody else', async () => {
    const consumers: readonly (readonly string[])[] = [
      ['broadcasts.view', 'broadcasts.send'],
      ['bulk_operations.view', 'users.wallet.mass'],
      ['bulk_operations.view', 'services.mass.grant'],
    ];
    for (const [index, permissions] of consumers.entries()) {
      const cookie = await customCookie(`consumer${index}`, permissions);
      const response = await options(cookie);
      expect(response.statusCode, permissions.join('+')).toBe(200);
      expect(audienceOptionsResponseSchema.parse(response.json()).currency).toBe('IRT');
      // The options are not the customer list: the counted sample stays on users.view.
      expect(
        (await post(AUDIENCE_ROUTES.preview, cookie, { definition: { version: 1 } })).statusCode,
      ).toBe(403);
    }
    const viewer = await customCookie('viewer', ['broadcasts.view', 'bulk_operations.view']);
    expect((await options(viewer)).statusCode).toBe(403);
  });
});
