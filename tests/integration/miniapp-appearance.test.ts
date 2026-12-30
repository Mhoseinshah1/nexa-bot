import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import * as decoder from '../../apps/api/src/infrastructure/support-images/normalize-jpeg';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  API_PREFIX,
  AUTH_ROUTES,
  DEFAULT_MINIAPP_DESIGN,
  MINIAPP_APPEARANCE_IMAGE_MAX_BYTES,
  MINIAPP_APPEARANCE_ROUTES,
  MINIAPP_PATH,
  SESSION_COOKIE_NAME,
  VIRTUAL_SERVICES_FLAG,
  type ActorContext,
  type MiniAppAppearance,
} from '@nexa/contracts';
import type { ApiApp } from '../../apps/api/src/bootstrap';
import { seed } from '../../apps/api/src/infrastructure/persistence/seed';
import { encodeRgbPng } from '../../apps/api/src/infrastructure/qr/png-codec';
import {
  SEED_IDS,
  adminActorFor,
  createAdmin,
  createApiApp,
  migrateOnce,
  resetDatabase,
  tenantA,
  testConfig,
} from './harness';

const ORIGIN = 'https://miniapp-appearance.example.test';
const designPath = (bot: string = SEED_IDS.botA1) =>
  API_PREFIX + MINIAPP_APPEARANCE_ROUTES.design.replace(':botInstanceId', bot);
const assetPath = (bot: string, slot: string, hash: string) =>
  `${MINIAPP_PATH}/${bot}/design-images/${slot}/${hash}`;
const png = (color: number) =>
  Buffer.from(encodeRgbPng({ width: 1, height: 1, rgb: Buffer.from([color, 110, 30]) }));

const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const image = (data: Buffer) => ({ mimeType: 'image/png', contentBase64: data.toString('base64') });

describe('Mini App appearance over HTTP', () => {
  let api: ApiApp;
  let ownerCookie: string;
  let ownerActor: ActorContext;
  let observerCookie: string;
  let sequence = 0;
  const key = () => `miniapp-design-save-${++sequence}`;
  const inject = (options: Record<string, unknown>) =>
    api.app
      .getHttpAdapter()
      .getInstance()
      .inject(options as never);

  beforeAll(async () => {
    const config = testConfig({ WEB_ADMIN_ORIGINS: ORIGIN });
    await migrateOnce(config.DATABASE_URL);
    api = await createApiApp(config);
  }, 120_000);

  afterAll(() => api?.close());

  async function login(username: string, password: string): Promise<string> {
    const response = await inject({
      method: 'POST',
      url: API_PREFIX + AUTH_ROUTES.login,
      headers: { origin: ORIGIN },
      payload: { username, password },
    });
    expect(response.statusCode, response.body).toBe(201);
    const match = new RegExp(`${SESSION_COOKIE_NAME}=([^;]+)`).exec(
      String(response.headers['set-cookie']),
    );
    expect(match).not.toBeNull();
    return `${SESSION_COOKIE_NAME}=${match?.[1]}`;
  }

  beforeEach(async () => {
    await resetDatabase(api.container.database.db);
    await seed(api.container.database.db, api.container.cipher);
    api.container.setInstallationTenant(tenantA.tenantId);
    const owner = await createAdmin(api.container, tenantA, {
      username: 'owner-mini-design',
      roleKeys: ['owner'],
    });
    ownerActor = adminActorFor(owner);
    const observer = await createAdmin(api.container, tenantA, {
      username: 'observer-mini-design',
      roleKeys: ['observer'],
    });
    const flag = await api.container.featureFlagResolver.resolve(tenantA, 'mini_app');
    if (!flag.enabled) {
      await api.container.featureFlags.set(tenantA, ownerActor, {
        key: 'mini_app',
        enabled: true,
        expectedVersion: flag.version,
        idempotencyKey: key(),
        reason: 'exercise published appearance assets',
      });
    }
    ownerCookie = await login(owner.username, owner.password);
    observerCookie = await login(observer.username, observer.password);
  });

  const get = (url: string, cookie?: string) =>
    inject({
      method: 'GET',
      url,
      headers: { origin: ORIGIN, ...(cookie === undefined ? {} : { cookie }) },
    });
  const conditional = (url: string, validator: string) =>
    inject({ method: 'GET', url, headers: { 'if-none-match': validator } });
  const save = (payload: Record<string, unknown>, cookie = ownerCookie, url = designPath()) =>
    inject({ method: 'POST', url, headers: { origin: ORIGIN, cookie }, payload });
  const draft = (changes: Record<string, unknown> = {}) => ({
    expectedVersion: 0,
    idempotencyKey: key(),
    design: { ...DEFAULT_MINIAPP_DESIGN, cards: 'compact' },
    images: {},
    ...changes,
  });

  it('saves ordered sections and separate images, serves exact bytes, and clears a published image', async () => {
    const open = await get(designPath(), ownerCookie);
    expect(open.json()).toMatchObject({
      version: 0,
      images: { banner: null, vpn: null, digital: null },
    });
    const unchanged = await save(draft({ design: DEFAULT_MINIAPP_DESIGN }));
    expect(unchanged.statusCode).toBe(201);
    expect(unchanged.json()).toMatchObject({ version: 0, changed: false });
    const banner = png(10);
    const vpn = png(20);
    const digital = png(30);
    const vpnStore = png(45);
    const digitalStore = png(55);
    const home = [...DEFAULT_MINIAPP_DESIGN.home].reverse().map((section) => ({
      ...section,
      enabled: section.id !== 'shortcuts',
    }));
    const command = draft({
      design: {
        ...DEFAULT_MINIAPP_DESIGN,
        home,
        dock: 'bar',
        banner: {
          title: 'پیشنهاد',
          text: 'جزئیات',
          action: { kind: 'INTERNAL', destination: 'digital' },
        },
      },
      images: {
        banner: image(banner),
        vpn: image(vpn),
        digital: image(digital),
        'vpn-store': image(vpnStore),
        'digital-store': image(digitalStore),
      },
    });
    const first = await save(command);
    expect(first.statusCode, first.body).toBe(201);
    const state = first.json() as MiniAppAppearance;
    expect(state).toMatchObject({ version: 1, changed: true, design: { home, dock: 'bar' } });
    const replay = await save(command);
    expect(replay.json()).toEqual(state);
    const stale = await save(draft());
    expect(stale.statusCode, stale.body).toBe(409);
    for (const [slot, bytes] of [
      ['banner', banner],
      ['vpn', vpn],
      ['digital', digital],
      ['vpn-store', vpnStore],
      ['digital-store', digitalStore],
    ] as const) {
      const url = assetPath(SEED_IDS.botA1, slot, digest(bytes));
      const served = await get(url);
      expect(served.statusCode, served.body).toBe(200);
      expect(served.headers['content-type']).toBe('image/png');
      expect(served.headers['x-content-type-options']).toBe('nosniff');
      expect(served.rawPayload).toEqual(bytes);
      const tag = `"${digest(bytes)}"`;
      expect(served.headers.etag).toBe(tag);
      expect(served.headers['cache-control']).toBe('private, no-cache, must-revalidate');
      const current = await conditional(url, '"other", W/' + tag);
      expect(current.statusCode).toBe(304);
      expect(current.headers.etag).toBe(tag);
      expect(current.body).toBe('');
      expect((await conditional(url, '"stale"')).rawPayload).toEqual(bytes);
    }
    const adminImage =
      API_PREFIX +
      MINIAPP_APPEARANCE_ROUTES.adminImage
        .replace(':botInstanceId', SEED_IDS.botA1)
        .replace(':slot', 'digital');
    expect((await get(adminImage)).statusCode).toBe(401);
    expect((await get(adminImage, ownerCookie)).rawPayload).toEqual(digital);

    const refreshedBanner = png(40);
    const removed = await save(
      draft({
        expectedVersion: 1,
        design: state.design,
        images: { banner: image(refreshedBanner), digital: null },
      }),
    );
    expect(removed.json()).toMatchObject({
      version: 2,
      images: { banner: { sha256: digest(refreshedBanner) }, digital: null },
    });
    expect(
      (await conditional(assetPath(SEED_IDS.botA1, 'banner', digest(banner)), '*')).statusCode,
    ).toBe(404);
    expect((await get(assetPath(SEED_IDS.botA1, 'digital', digest(digital)))).statusCode).toBe(404);
    expect((await get(assetPath(SEED_IDS.botA1, 'banner', digest(banner)))).statusCode).toBe(404);
    expect((await get(assetPath(SEED_IDS.botA1, 'vpn', digest(vpn)))).rawPayload).toEqual(vpn);
    expect(
      (await get(assetPath(SEED_IDS.botA1, 'digital-store', digest(digitalStore)))).rawPayload,
    ).toEqual(digitalStore);
    const audit = await api.container.database.db.execute(sql`
      SELECT after FROM audit_logs WHERE action = 'miniapp_appearance.save'
    `);
    expect(audit.rows).toHaveLength(2);
    expect(JSON.stringify(audit.rows)).not.toContain(banner.toString('base64'));
    expect(JSON.stringify(audit.rows)).not.toContain('contentBase64');
  });

  it('serves digital artwork in the web shop when the Telegram Mini App is disabled', async () => {
    const digital = png(80);
    const vpn = png(90);
    expect(
      (await save(draft({ images: { digital: image(digital), vpn: image(vpn) } }))).statusCode,
    ).toBe(201);
    async function setFlag(flag: 'mini_app' | typeof VIRTUAL_SERVICES_FLAG.key, enabled: boolean) {
      const current = await api.container.featureFlagResolver.resolve(tenantA, flag);
      if (current.enabled !== enabled) {
        await api.container.featureFlags.set(tenantA, ownerActor, {
          key: flag,
          enabled,
          expectedVersion: current.version,
          idempotencyKey: key(),
          reason: 'exercise web-only artwork',
        });
      }
    }
    await setFlag(VIRTUAL_SERVICES_FLAG.key, true);
    await setFlag('mini_app', false);
    const response = await get(assetPath(SEED_IDS.botA1, 'digital', digest(digital)));
    expect(response.statusCode).toBe(200);
    expect(response.rawPayload).toEqual(digital);
    expect((await get(assetPath(SEED_IDS.botA1, 'vpn', digest(vpn)))).statusCode).toBe(404);
    await setFlag(VIRTUAL_SERVICES_FLAG.key, false);
    expect((await get(assetPath(SEED_IDS.botA1, 'digital', digest(digital)))).statusCode).toBe(404);
  });

  it('keeps tenant and bot appearance separate and refuses a write without permission', async () => {
    const saved = await save(draft({ images: { banner: image(png(70)) } }));
    expect(saved.statusCode, saved.body).toBe(201);
    expect((await get(designPath(SEED_IDS.botA2), ownerCookie)).json()).toMatchObject({
      version: 0,
    });
    expect((await get(designPath(SEED_IDS.botB1), ownerCookie)).statusCode).toBe(404);
    expect((await save(draft(), ownerCookie, designPath(SEED_IDS.botB1))).statusCode).toBe(404);
    expect((await save(draft(), observerCookie)).statusCode).toBe(403);
    await api.container.database.db.execute(sql`
      UPDATE bot_instances SET status = 'ACTIVE' WHERE id = ${SEED_IDS.botA2}
    `);
    expect(
      (
        await save(
          draft({ images: { banner: image(png(90)) } }),
          ownerCookie,
          designPath(SEED_IDS.botA2),
        )
      ).statusCode,
    ).toBe(201);
    expect((await get(assetPath(SEED_IDS.botA2, 'banner', digest(png(90))))).statusCode).toBe(200);
    expect((await get(assetPath(SEED_IDS.botA2, 'banner', digest(png(70))))).statusCode).toBe(404);
    expect((await get(designPath(), ownerCookie)).json()).toMatchObject({ version: 1 });
  });

  it('scopes catalogue visibility to a bot and shop with atomic replay and stale write refusal', async () => {
    const path = designPath() + '/catalog-art/vpn';
    const input = {
      expectedVersion: 0,
      idempotencyKey: key(),
      change: { kind: 'visibility', enabled: false },
    };
    expect((await save(input, observerCookie, path)).statusCode).toBe(403);
    expect(
      (await save(input, ownerCookie, designPath(SEED_IDS.botB1) + '/catalog-art/vpn')).statusCode,
    ).toBe(404);
    for (let i = 0; i < 2; i++) {
      const response = await save(input, ownerCookie, path);
      expect(response.statusCode, response.body).toBe(201);
      expect(response.json()).toEqual({ version: 1, changed: 1 });
    }
    expect((await save({ ...input, idempotencyKey: key() }, ownerCookie, path)).statusCode).toBe(
      409,
    );
    expect((await get(path, ownerCookie)).json()).toMatchObject({ enabled: false, version: 1 });
    expect(
      (await get(designPath(SEED_IDS.botA2) + '/catalog-art/vpn', ownerCookie)).json(),
    ).toMatchObject({ enabled: true, version: 0 });
    expect((await get(designPath() + '/catalog-art/digital', ownerCookie)).json()).toMatchObject({
      enabled: true,
      version: 0,
    });
    expect((await get(designPath(), ownerCookie)).json()).toMatchObject({ version: 0 });
  });
  it('rejects oversized edges before decode and distinguishes unreadable data from unavailable workers', async () => {
    const path = designPath() + '/catalog-art/vpn';
    const upload = (bytes: Buffer, mimeType = 'image/png') =>
      save(
        {
          expectedVersion: 0,
          idempotencyKey: key(),
          change: {
            kind: 'assign',
            category: false,
            replace: true,
            ids: [SEED_IDS.botA1],
            image: { mimeType, contentBase64: bytes.toString('base64') },
          },
        },
        ownerCookie,
        path,
      );
    const worker = vi.spyOn(decoder, 'normalizeSupportJpeg');
    try {
      const jpeg = await readFile(
        new URL('../fixtures/support-images/synthetic-too-wide.jpg', import.meta.url),
      );
      for (const response of [
        await upload(jpeg, 'image/jpeg'),
        await upload(
          Buffer.from(encodeRgbPng({ width: 1, height: 4096, rgb: Buffer.alloc(4096 * 3) })),
        ),
      ]) {
        expect(response.statusCode).toBe(400);
        expect(response.json().error.details).toMatchObject({
          reason: 'IMAGE_DIMENSIONS_INVALID',
          maxSide: 2048,
        });
      }
      expect((await upload(Buffer.alloc(192 * 1024 + 1))).json().error.details.reason).toBe(
        'TOO_LARGE',
      );
      expect((await upload(png(1).subarray(0, 20))).json().error.details.reason).toBe('UNREADABLE');
      expect(worker).not.toHaveBeenCalled();
      const edge = Buffer.from(
        encodeRgbPng({ width: 2048, height: 1, rgb: Buffer.alloc(2048 * 3) }),
      );
      worker.mockResolvedValueOnce({ outcome: 'SKIPPED', reason: 'OVER_LIMIT' });
      const busy = await upload(edge);
      expect(busy.statusCode).toBe(502);
      expect(busy.json().error.code).toBe('control.image_processor_unavailable');
      worker.mockResolvedValueOnce({ outcome: 'SKIPPED', reason: 'UNSUPPORTED_TYPE' });
      expect((await upload(edge)).json().error.details.reason).toBe('UNREADABLE');
      expect((await get(path, ownerCookie)).json()).toMatchObject({ version: 0 });
    } finally {
      worker.mockRestore();
    }
  });
  it('rejects unsafe banner links and images with the wrong type or above the size bound', async () => {
    const badLink = (url: string) =>
      draft({
        design: {
          ...DEFAULT_MINIAPP_DESIGN,
          banner: { title: 'پیشنهاد', text: '', action: { kind: 'LINK', url } },
        },
      });
    expect((await save(badLink('javascript:alert(1)'))).statusCode).toBe(400);
    expect((await save(badLink('https://user:pass@example.com/'))).statusCode).toBe(400);
    expect(
      (await save(draft({ images: { banner: image(Buffer.from('<svg></svg>')) } }))).statusCode,
    ).toBe(400);
    const invalidDimensions = png(15);
    invalidDimensions.writeUInt32BE(5000, 16);
    expect((await save(draft({ images: { banner: image(invalidDimensions) } }))).statusCode).toBe(
      400,
    );
    const large = Buffer.alloc(MINIAPP_APPEARANCE_IMAGE_MAX_BYTES + 1);
    png(20).copy(large);
    expect((await save(draft({ images: { banner: image(large) } }))).statusCode).toBe(400);
    expect((await get(designPath(), ownerCookie)).json()).toMatchObject({ version: 0 });
  });
});
