import { readZip } from '../support/zip-reader';
import { createHash, createHmac } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EMPTY_PRODUCT_DISPLAY,
  MINIAPP_API_PREFIX,
  MINIAPP_ROUTES,
  miniAppOrderSchema,
  miniAppPath,
  miniAppServiceDetailSchema,
  miniAppServicesResponseSchema,
  money,
  type ActorContext,
  type BotInstanceId,
  type PanelId,
  type ProductCategoryId,
  type ProductId,
  type UserId,
} from '@nexa/contracts';
import { REDACTED } from '../../apps/api/src/infrastructure/redaction';
import { withDatabaseScope } from '../../apps/api/src/infrastructure/persistence/database-scope';
import { miniAppDownloadGrants } from '../../apps/api/src/infrastructure/persistence/schema';
import type { ApiApp } from '../../apps/api/src/bootstrap';
import { DrizzleProductRepository } from '../../apps/api/src/modules/commerce/catalog/infrastructure/drizzle-product.repository';
import { startFakeMarzban, type FakeMarzban } from '../support/fake-marzban';
import { startFakeRickpanel, type FakeRickpanel } from '../support/fake-rickpanel';
import {
  createApiApp,
  adminActorFor,
  createAdmin,
  createTestContext,
  SEED_IDS,
  tenantA,
  tenantB,
  testConfig,
  validatePanelConnection,
  type TestContext,
} from './harness';

/**
 * R11 A4: the mini app for a service on a «فقط فایل، بدون لینک ساب» panel. The API must not
 * even SEND the link: the detail payload has no `subscriptionUrl`, says no QR is available,
 * and the QR route answers as it does for a service with no link. The option cannot be set
 * on a Marzban panel through the service (it hands over no files), so the column is written
 * directly here: this file is about the mini app's rule, not the setting's.
 */

const BOT_A1 = SEED_IDS.botA1 as BotInstanceId;
const TOKEN_A1 = '000000:seed-token-acme-1';
const GIB = 1024n ** 3n;

function initDataFor(user: { id: number; first_name: string }): string {
  const fields: Record<string, string> = {
    query_id: `q-${String(user.id)}-${String(Math.random()).slice(2, 10)}`,
    user: JSON.stringify(user),
    auth_date: String(Math.floor(Date.now() / 1000)),
  };
  const check = Object.keys(fields)
    .sort()
    .map((field) => `${field}=${fields[field]}`)
    .join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(TOKEN_A1).digest();
  const hash = createHmac('sha256', secret).update(check).digest('hex');
  return new URLSearchParams({ ...fields, hash }).toString();
}

describe('the mini app on a files-only panel', () => {
  let ctx: TestContext;
  let api: ApiApp;
  let env: Record<string, string>;
  let documents = 0;
  let telegram: Server;
  let panel: FakeMarzban | FakeRickpanel | undefined;
  let owner: ActorContext;
  let keySeq = 0;
  const distDir = mkdtempSync(join(tmpdir(), 'nexa-miniapp-fo-'));
  const inject = (options: Record<string, unknown>) =>
    api.app
      .getHttpAdapter()
      .getInstance()
      .inject(options as never);
  const key = () => `mini-fo-key-${String((keySeq += 1)).padStart(6, '0')}-abcdef`;

  beforeAll(async () => {
    telegram = createServer((request: IncomingMessage, response: ServerResponse) => {
      const album = request.url?.endsWith('/sendMediaGroup');
      if (album || request.url?.endsWith('/sendDocument')) documents++;
      request.on('data', () => undefined);
      request.on('end', () => {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({
            ok: true,
            result: album ? [{ message_id: 11 }, { message_id: 12 }] : { message_id: 11 },
          }),
        );
      });
    });
    await new Promise<void>((resolve) => telegram.listen(0, '127.0.0.1', resolve));
    const address = telegram.address();
    if (address === null || typeof address === 'string') throw new Error('no address');
    mkdirSync(join(distDir, 'assets'));
    writeFileSync(join(distDir, 'index.html'), '<!doctype html><title>mini</title>');
    env = {
      MINIAPP_DIST_DIR: distDir,
      PANEL_HTTP_ALLOW_LOOPBACK: 'true',
      TELEGRAM_API_BASE_URL: `http://127.0.0.1:${String(address.port)}`,
    };
    ctx = await createTestContext(env);
    api = await createApiApp(testConfig(env));
  }, 120_000);

  afterAll(async () => {
    await api?.close();
    await ctx?.close();
    await new Promise<void>((resolve) => telegram.close(() => resolve()));
    rmSync(distDir, { recursive: true, force: true });
  });

  afterEach(async () => {
    await panel?.close();
    panel = undefined;
  });

  beforeEach(async () => {
    await ctx.reset();
    ctx.container.setInstallationTenant(tenantA.tenantId);
    api.container.setInstallationTenant(tenantA.tenantId);
    owner = adminActorFor(
      await createAdmin(ctx.container, tenantA, { username: 'mini-fo-owner', roleKeys: ['owner'] }),
    );
    const current = await ctx.container.featureFlagResolver.resolve(tenantA, 'mini_app');
    await ctx.container.featureFlags.set(tenantA, owner, {
      key: 'mini_app',
      enabled: true,
      expectedVersion: current.version,
      idempotencyKey: key(),
      reason: 'mini-app files-only test',
    });
  });

  const call = (
    token: string,
    route: string,
    params: Record<string, string> = {},
    post?: unknown,
    requestKey = key(),
  ) =>
    inject({
      method: post === undefined ? 'GET' : 'POST',
      url: `${MINIAPP_API_PREFIX}${miniAppPath(route, params)}`,
      headers: {
        authorization: `Bearer ${token}`,
        ...(post === undefined ? {} : { 'idempotency-key': requestKey }),
      },
      ...(post === undefined ? {} : { payload: post }),
    });

  async function sessionFor(telegramId: number): Promise<string> {
    const minted = await inject({
      method: 'POST',
      url: `${MINIAPP_API_PREFIX}${miniAppPath(MINIAPP_ROUTES.session, { botInstanceId: BOT_A1 })}`,
      payload: { initData: initDataFor({ id: telegramId, first_name: 'سارا' }) },
    });
    expect(minted.statusCode, minted.body).toBe(201);
    return (JSON.parse(minted.body) as { token: string }).token;
  }

  async function deliveredService(providerType: 'marzban' | 'rickpanel' = 'marzban'): Promise<{
    token: string;
    serviceId: string;
    panelId: string;
    customerId: UserId;
  }> {
    const options = { host: '127.0.0.2' };
    const rickpanel = providerType === 'rickpanel';
    panel = rickpanel ? await startFakeRickpanel(options) : await startFakeMarzban(options);
    const activation = rickpanel
      ? {}
      : { proxyProtocols: ['vless'], inboundTags: { vless: ['VLESS TCP'] } };
    const created = await ctx.container.panels.create(tenantA, owner, {
      name: providerType,
      providerType,
      baseUrl: panel.baseUrl,
      credentials: { username: panel.username, password: panel.password },
      activation,
      idempotencyKey: key(),
    });
    const panelId = created.view.panel.id;
    await validatePanelConnection(ctx.container, tenantA, panelId);
    const products = new DrizzleProductRepository(ctx.container.database.db);
    const made = await products.create(tenantA, {
      id: ctx.container.ids.uuid() as ProductId,
      draft: {
        title: 'پلن پایه',
        description: null,
        audience: 'EVERYONE',
        sortOrder: 10,
        panelId: panelId as PanelId,
        categoryId: SEED_IDS.categoryA as ProductCategoryId,
        specification: { durationDays: 30, trafficBytes: 50n * GIB, deviceLimit: null },
        price: money(250_000n, 'IRT'),
        display: EMPTY_PRODUCT_DISPLAY,
      },
      now: ctx.container.clock.now(),
    });
    await products.setStatus(tenantA, made.id, 'INACTIVE', 'ACTIVE', ctx.container.clock.now());

    const token = await sessionFor(700901);
    const rows = await ctx.container.database.db.execute<{ id: string }>(
      sql`SELECT id FROM customers WHERE tenant_id = ${tenantA.tenantId} AND telegram_user_id = '700901'`,
    );
    const customerId = rows.rows[0]?.id as UserId;
    await ctx.container.wallet.adjust(tenantA, owner, customerId, {
      idempotencyKey: key(),
      direction: 'CREDIT',
      amountMinor: 1_000_000n,
      currency: 'IRT',
      note: 'fixture',
    });
    const order = miniAppOrderSchema.parse(
      JSON.parse((await call(token, MINIAPP_ROUTES.orders, {}, { productId: made.id })).body),
    );
    await call(token, MINIAPP_ROUTES.orderPayWallet, { orderId: order.id }, {});
    await ctx.container.provisionerLoop.tick();
    const serviceId = miniAppServicesResponseSchema.parse(
      JSON.parse((await call(token, MINIAPP_ROUTES.services)).body),
    ).items[0]?.id as string;
    return { token, serviceId, panelId, customerId };
  }

  const setFilesOnly = (panelId: string, value: boolean) =>
    ctx.container.database.db.execute(
      sql`UPDATE panels SET files_only_delivery = ${value} WHERE id = ${panelId}`,
    );

  it('control: with the option off the detail carries the link and offers its QR', async () => {
    const { token, serviceId } = await deliveredService();
    const response = await call(token, MINIAPP_ROUTES.service, { serviceId });
    expect(response.statusCode, response.body).toBe(200);
    const detail = miniAppServiceDetailSchema.parse(JSON.parse(response.body));
    expect(detail.subscriptionUrl).not.toBeNull();
    expect(detail.qr).toBe(true);
    expect(JSON.parse(response.body)).not.toHaveProperty('connectionFiles');
    expect((await call(token, MINIAPP_ROUTES.serviceQr, { serviceId })).statusCode).toBe(200);
  });

  it('sends no link at all, offers no QR, and the QR route answers not found', async () => {
    const { token, serviceId, panelId } = await deliveredService();
    const stored = await ctx.container.database.db.execute<{ subscription_url: string }>(
      sql`SELECT subscription_url FROM services WHERE id = ${serviceId}`,
    );
    const url = stored.rows[0]?.subscription_url ?? '-';
    expect(url).not.toBe('-');
    await setFilesOnly(panelId, true);

    const response = await call(token, MINIAPP_ROUTES.service, { serviceId });
    expect(response.statusCode, response.body).toBe(200);
    // Not only the field: the string itself is nowhere in the bytes sent to the client.
    expect(response.body).not.toContain(url);
    expect(response.body).not.toContain(url.split('/').at(-1) ?? '-');
    const detail = miniAppServiceDetailSchema.parse(JSON.parse(response.body));
    expect(detail.subscriptionUrl).toBeNull();
    expect(detail.qr).toBe(false);
    expect(detail.connectionFiles).toBe('UNAVAILABLE');
    expect((await call(token, MINIAPP_ROUTES.serviceQr, { serviceId })).statusCode).toBe(404);

    const list = await call(token, MINIAPP_ROUTES.services);
    expect(list.body).not.toContain(url);
  }, 60_000);

  it('honours a grant after an API restart and spends it across replicas', async () => {
    const { token, serviceId, panelId } = await deliveredService('rickpanel');
    await ctx.container.panels.update(tenantA, owner, panelId, {
      filesOnlyDelivery: true,
      idempotencyKey: key(),
    });
    const rickpanel = panel as FakeRickpanel;
    // The automatic delivery read the files already. Begin a fresh provider window.
    expect(rickpanel.filesCalls()).toBeGreaterThan(0);
    rickpanel.forgetFileReads();
    const issue = async () => {
      const result = await call(token, MINIAPP_ROUTES.serviceFilesGrant, { serviceId }, {});
      expect(result.headers['cache-control']).toContain('no-store');
      return JSON.parse(result.body) as { token: string; secret: string };
    };
    const redeem = (payload: unknown, instance = api) =>
      instance.app
        .getHttpAdapter()
        .getInstance()
        .inject({
          method: 'POST',
          url: MINIAPP_API_PREFIX + MINIAPP_ROUTES.serviceFilesRedeem,
          payload,
        } as never);
    const issued = await issue();
    expect(rickpanel.filesCalls()).toBe(0);
    const db = ctx.applicationDatabase.db;
    const visible = () => db.select().from(miniAppDownloadGrants);
    expect(await withDatabaseScope(tenantB, visible)).toEqual([]);
    expect(
      await withDatabaseScope(tenantB, () => db.delete(miniAppDownloadGrants).returning()),
    ).toEqual([]);
    const stored = await withDatabaseScope(tenantA, visible);
    expect(stored).toEqual([
      {
        tenantId: tenantA.tenantId,
        serviceId,
        sessionId: expect.any(String),
        expiresAt: expect.any(Date),
        proof: expect.stringMatching(/^[a-f0-9]{64}$/),
        ticketHash: createHash('sha256').update(issued.token).digest('hex'),
      },
    ]);
    await api.close();
    api = await createApiApp(testConfig(env));
    api.container.setInstallationTenant(tenantA.tenantId);
    expect((await redeem(issued)).statusCode).toBe(200);
    const audit = await ctx.container.database.db.execute(sql`
      SELECT action, "before", "after" FROM audit_logs
      WHERE tenant_id = ${tenantA.tenantId} AND entity_id = ${serviceId}
        AND action LIKE 'miniapp.download.%' ORDER BY action`);
    expect(audit.rows).toEqual([
      {
        action: 'miniapp.download.issue',
        before: null,
        after: { sessionId: REDACTED, expiresAt: stored[0]?.expiresAt.toISOString() },
      },
      { action: 'miniapp.download.spend', before: { sessionId: REDACTED }, after: null },
    ]);
    const limited = await issue();
    expect(rickpanel.filesCalls()).toBe(1);
    const refusal = await redeem(limited);
    expect(refusal.statusCode).toBe(429);
    expect(JSON.parse(refusal.body)).toMatchObject({
      error: { code: 'miniapp.rate_limited', details: { retryAfterSeconds: expect.any(Number) } },
    });
    expect((await redeem(limited)).statusCode).toBe(404);
    rickpanel.forgetFileReads();
    const second = await createApiApp(testConfig(env));
    try {
      second.container.setInstallationTenant(tenantA.tenantId);
      const before = rickpanel.filesCalls();
      const wrong = await issue();
      expect((await redeem({ ...wrong, secret: '000000' }, second)).statusCode).toBe(404);
      expect((await redeem(wrong)).statusCode).toBe(404);
      const valid = await issue();
      const results = await Promise.all([redeem(valid), redeem(valid, second)]);
      expect(results.map((r) => r.statusCode).sort()).toEqual([200, 404]);
      expect(rickpanel.filesCalls() - before).toBe(1);
    } finally {
      await second.close();
    }
  }, 90_000);

  it('spends a browser grant once, with a separate PIN and current ownership', async () => {
    const { token, serviceId, panelId, customerId } = await deliveredService('rickpanel');
    await ctx.container.panels.update(tenantA, owner, panelId, {
      filesOnlyDelivery: true,
      idempotencyKey: key(),
    });
    const grant = async () => {
      const result = await call(token, MINIAPP_ROUTES.serviceFilesGrant, { serviceId }, {});
      expect(result.headers['cache-control']).toContain('no-store');
      return JSON.parse(result.body) as { token: string; secret: string };
    };
    const redeem = (payload: unknown) =>
      inject({
        method: 'POST',
        url: MINIAPP_API_PREFIX + MINIAPP_ROUTES.serviceFilesRedeem,
        payload,
      });
    const denied = await call(
      await sessionFor(700902),
      MINIAPP_ROUTES.serviceFilesGrant,
      { serviceId },
      {},
    );
    expect(denied.statusCode).toBe(404);
    const altered = await grant();
    await ctx.container.database.db.execute(sql`
      UPDATE miniapp_download_grants SET expires_at = expires_at + interval '1 minute'
      WHERE tenant_id = ${tenantA.tenantId}`);
    expect((await redeem(altered)).statusCode).toBe(404);
    const wrong = await grant();
    expect((await redeem({ ...wrong, secret: '000000' })).statusCode).toBe(404);
    expect((await redeem(wrong)).statusCode).toBe(404);
    const now = new Date();
    const clock = vi.spyOn(api.container.clock, 'now').mockReturnValue(now);
    try {
      const expired = await grant();
      clock.mockReturnValue(new Date(now.getTime() + 90_000));
      expect((await redeem(expired)).statusCode).toBe(404);
    } finally {
      clock.mockRestore();
    }
    (panel as FakeRickpanel).forgetFileReads();
    const stale = await grant();
    const valid = await grant();
    expect((await redeem(stale)).statusCode).toBe(404);
    const results = await Promise.all([redeem(valid), redeem(valid)]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 404]);
    expect(results.find((r) => r.statusCode === 200)?.headers['content-type']).toBe(
      'application/zip',
    );
    const changed = await grant();
    await ctx.container.customers.block(tenantA, owner, {
      customerId,
      reason: 'fixture',
      idempotencyKey: key(),
    });
    expect((await redeem(changed)).statusCode).toBe(403);
  }, 60_000);

  it('refuses an already issued grant after service ownership changes', async () => {
    const { token, serviceId, panelId, customerId } = await deliveredService('rickpanel');
    await ctx.container.panels.update(tenantA, owner, panelId, {
      filesOnlyDelivery: true,
      idempotencyKey: key(),
    });
    const issued = await call(token, MINIAPP_ROUTES.serviceFilesGrant, { serviceId }, {});
    expect(issued.headers['cache-control']).toContain('no-store');
    await sessionFor(700902);
    await ctx.container.database.db.transaction(async (tx) => {
      const recipients = await tx.execute<{ id: string }>(sql`
        SELECT id FROM customers WHERE tenant_id = ${tenantA.tenantId} AND telegram_user_id = '700902'`);
      const recipient = recipients.rows[0]?.id;
      await tx.execute(sql`
        INSERT INTO service_ownership_transfers
          (id, tenant_id, service_id, from_customer_id, to_customer_id, bot_instance_id,
           idempotency_key, actor_type, correlation_id)
        VALUES (${ctx.container.ids.uuid()}, ${tenantA.tenantId}, ${serviceId}, ${customerId},
          ${recipient}, ${BOT_A1}, ${key()}, 'CUSTOMER', 'test-zip-transfer')`);
      await tx.execute(sql`UPDATE services SET customer_id = ${recipient} WHERE id = ${serviceId}`);
    });
    const response = await inject({
      method: 'POST',
      url: MINIAPP_API_PREFIX + MINIAPP_ROUTES.serviceFilesRedeem,
      payload: JSON.parse(issued.body),
    });
    expect(response.statusCode).toBe(404);
  }, 60_000);

  it('offers the bot action after expiry even without a stored link', async () => {
    const { token, serviceId, panelId } = await deliveredService('rickpanel');
    await ctx.container.panels.update(tenantA, owner, panelId, {
      filesOnlyDelivery: true,
      idempotencyKey: key(),
    });

    const detail = async () => {
      const response = await call(token, MINIAPP_ROUTES.service, { serviceId });
      expect(response.statusCode, response.body).toBe(200);
      return miniAppServiceDetailSchema.parse(JSON.parse(response.body));
    };
    expect(await detail()).toMatchObject({
      state: 'ACTIVE',
      connectionFiles: 'TELEGRAM',
      connectionFilesDownload: true,
      subscriptionUrl: null,
      qr: false,
      qrKinds: [],
    });

    const rickpanel = panel as FakeRickpanel;
    rickpanel.forgetFileReads();
    const foreign = await call(await sessionFor(700902), MINIAPP_ROUTES.serviceFilesZip, {
      serviceId,
    });
    expect(foreign.statusCode).toBe(404);
    expect(rickpanel.filesCalls()).toBe(0);
    const denied = await call(
      await sessionFor(700902),
      MINIAPP_ROUTES.serviceFilesSend,
      { serviceId },
      {},
    );
    expect(denied.statusCode).toBe(404);
    expect(rickpanel.filesCalls()).toBe(0);
    const download = await call(token, MINIAPP_ROUTES.serviceFilesZip, { serviceId });
    expect(download.statusCode).toBe(200);
    expect(download.headers['content-type']).toBe('application/zip');
    expect(download.headers['cache-control']).toBe('no-store, private');
    expect(download.rawPayload.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));

    const zipped = readZip(download.rawPayload);
    const limited = await call(token, MINIAPP_ROUTES.serviceFiles, { serviceId });
    expect(limited.statusCode, limited.body).toBe(429);
    expect(JSON.parse(limited.body)).toMatchObject({ error: { code: 'miniapp.rate_limited' } });
    rickpanel.forgetFileReads();
    const single = await call(token, MINIAPP_ROUTES.serviceFiles, { serviceId });
    expect(single.statusCode).toBe(200);
    const form = await new Response(Uint8Array.from(single.rawPayload), {
      headers: { 'content-type': String(single.headers['content-type']) },
    }).formData();
    const originals = form.getAll('file') as File[];
    expect(originals.length).toBe(2);
    expect(JSON.parse(await originals[0]!.text())).toHaveProperty('outbounds');
    expect(await originals[1]!.text()).toMatch(/^vless:/);
    for (const file of originals)
      expect(zipped.get(file.name)).toEqual(Buffer.from(await file.arrayBuffer()));
    rickpanel.forgetFileReads();
    const sentBefore = documents;
    const requestKey = key();
    const send = () =>
      call(token, MINIAPP_ROUTES.serviceFilesSend, { serviceId }, { chatId: '700902' }, requestKey);
    const sent = await send();
    expect(sent.statusCode, sent.body).toBe(200);
    expect(JSON.parse(sent.body)).toEqual({ delivered: true });
    expect(documents).toBeGreaterThan(sentBefore);
    const sentAfter = documents;
    expect(JSON.parse((await send()).body)).toEqual({ delivered: true });
    expect(documents).toBe(sentAfter);
    await ctx.container.database.db.execute(
      sql`UPDATE services SET state = 'EXPIRED', subscription_url = NULL WHERE id = ${serviceId}`,
    );
    expect(await detail()).toMatchObject({ state: 'EXPIRED', connectionFiles: 'TELEGRAM' });

    // A legacy Files-only panel can have the customer action switched off.
    const policy = {
      delivery: { mode: 'CARD_WITH_QR' },
      actions: { SUBSCRIPTION_FILES: { customerEnabled: false } },
    };
    await ctx.container.database.db.execute(sql`
      INSERT INTO panel_policies (tenant_id, panel_id, policy)
      VALUES (${tenantA.tenantId}, ${panelId}, ${JSON.stringify(policy)}::jsonb)
    `);
    expect(await detail()).toMatchObject({
      connectionFiles: 'UNAVAILABLE',
      subscriptionUrl: null,
      qr: false,
      qrKinds: [],
    });
  }, 60_000);

  it('withholds status from unauthenticated, foreign, or blocked customers', async () => {
    const { token, serviceId, panelId, customerId } = await deliveredService('rickpanel');
    await setFilesOnly(panelId, true);

    const unauthenticated = await inject({
      method: 'GET',
      url: `${MINIAPP_API_PREFIX}${miniAppPath(MINIAPP_ROUTES.service, { serviceId })}`,
    });
    const foreign = await call(await sessionFor(700902), MINIAPP_ROUTES.service, { serviceId });
    await ctx.container.customers.block(tenantA, owner, {
      customerId,
      reason: 'fixture',
      idempotencyKey: key(),
    });
    const blocked = await call(token, MINIAPP_ROUTES.service, { serviceId });

    expect(unauthenticated.statusCode).toBe(401);
    expect(foreign.statusCode).toBe(404);
    expect(blocked.statusCode).toBe(403);
    for (const response of [unauthenticated, foreign, blocked]) {
      expect(JSON.parse(response.body)).not.toHaveProperty('connectionFiles');
      expect(JSON.parse(response.body)).not.toHaveProperty('subscriptionUrl');
    }
  }, 60_000);

  // ---- «نوع بارکد» --------------------------------------------------------------------

  const setQr = (panelId: string, kind: string, minutes = 360) =>
    ctx.container.database.db.execute(
      sql`UPDATE panels SET qr_kind = ${kind}, singbox_interval_minutes = ${minutes} WHERE id = ${panelId}`,
    );

  it('offers the QRs the panel is set to, and draws only those', async () => {
    const { token, serviceId, panelId } = await deliveredService();
    const kindsOf = async () =>
      miniAppServiceDetailSchema.parse(
        JSON.parse((await call(token, MINIAPP_ROUTES.service, { serviceId })).body),
      ).qrKinds;
    const qr = (kind: string) =>
      call(token, MINIAPP_ROUTES.serviceQrKind, { serviceId, kind }).then((r) => r.statusCode);

    expect(await kindsOf()).toEqual(['SUB_LINK']);
    expect(await qr('SUB_LINK')).toBe(200);
    expect(await qr('SINGBOX')).toBe(404);

    await setQr(panelId, 'SINGBOX', 90);
    expect(await kindsOf()).toEqual(['SINGBOX']);
    expect(await qr('SINGBOX')).toBe(200);
    expect(await qr('SUB_LINK')).toBe(404);
    // The unnamed route draws the first QR on offer.
    expect((await call(token, MINIAPP_ROUTES.serviceQr, { serviceId })).statusCode).toBe(200);

    await setQr(panelId, 'BOTH');
    expect(await kindsOf()).toEqual(['SUB_LINK', 'SINGBOX']);
    expect(await qr('SUB_LINK')).toBe(200);
    expect(await qr('SINGBOX')).toBe(200);
    expect(await qr('OTHER')).toBe(404);
  }, 60_000);

  it('files-only wins over every QR kind: no kinds, no link, every QR route not found', async () => {
    const { token, serviceId, panelId } = await deliveredService();
    await setFilesOnly(panelId, true);
    for (const kind of ['SUB_LINK', 'SINGBOX', 'BOTH']) {
      await setQr(panelId, kind);
      const response = await call(token, MINIAPP_ROUTES.service, { serviceId });
      const detail = miniAppServiceDetailSchema.parse(JSON.parse(response.body));
      expect(detail.qrKinds, kind).toEqual([]);
      expect(detail.qr, kind).toBe(false);
      expect(detail.subscriptionUrl, kind).toBeNull();
      expect(response.body, kind).not.toContain('sing-box');
      for (const route of ['SUB_LINK', 'SINGBOX']) {
        expect(
          (await call(token, MINIAPP_ROUTES.serviceQrKind, { serviceId, kind: route })).statusCode,
          `${kind}/${route}`,
        ).toBe(404);
      }
      expect((await call(token, MINIAPP_ROUTES.serviceQr, { serviceId })).statusCode, kind).toBe(
        404,
      );
    }
  }, 60_000);
});
