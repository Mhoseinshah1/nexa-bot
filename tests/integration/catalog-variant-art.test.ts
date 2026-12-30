import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  botInstanceIdSchema,
  CATALOG_ART_HEADER,
  MINIAPP_PATH,
  VARIANT_ART_HEADER,
  DIGITAL_SHOP_ROUTES,
  MINIAPP_API_PREFIX,
  miniAppPath,
  digitalShopProductSchema,
} from '@nexa/contracts';
import { encodeRgbPng } from '../../apps/api/src/infrastructure/qr/png-codec';
import * as decoder from '../../apps/api/src/infrastructure/support-images/normalize-jpeg';
import { compileJpegNetworkGuard } from '../fixtures/support-images/jpeg-network-guard';
import { DigitalWorld } from '../support/digital-world';
import { SEED_IDS, tenantA } from './harness';

describe('digital variant artwork', () => {
  let world: DigitalWorld;
  let guard: Awaited<ReturnType<typeof compileJpegNetworkGuard>>;
  beforeAll(async () => {
    guard = await compileJpegNetworkGuard();
    world = await DigitalWorld.start();
    await world.ctx.reset();
    await world.open();
  }, 120000);
  afterAll(async () => {
    vi.restoreAllMocks();
    await guard?.dispose();
    await world?.close();
  });
  it('negotiates the variant separately and preserves product art after variant removal', async () => {
    // The production container installs this executable in /usr/local/bin.
    // Use the same isolated decoder with the test build of its network guard.
    const normalize = decoder.normalizeSupportJpeg;
    vi.spyOn(decoder, 'normalizeSupportJpeg').mockImplementation((bytes, _sandbox, catalog) =>
      normalize(bytes, guard.path, catalog),
    );
    const sample = await world.variant('test');
    const art = world.ctx.container.miniAppAppearance;
    const bot = botInstanceIdSchema.parse(SEED_IDS.botA1);
    const save = (
      expectedVersion: number,
      variant: boolean,
      image: { mimeType: 'image/jpeg' | 'image/png'; contentBase64: string } | null,
    ) =>
      art.saveCatalog(tenantA, world.owner, bot, 'digital', {
        expectedVersion,
        idempotencyKey: randomUUID(),
        change: {
          kind: 'assign',
          replace: true,
          category: false,
          ...(variant ? { variant: true as const } : {}),
          ids: [variant ? sample.variantId : sample.productId],
          image,
        },
      });
    const list = async () =>
      (await art.catalog(tenantA, world.owner, bot, 'digital', true)).entries.find(
        (e) => e.id === sample.variantId,
      );
    expect(
      (await art.catalog(tenantA, world.owner, bot, 'digital')).entries.some(
        (e) => e.id === sample.variantId,
      ),
    ).toBe(false);
    const jpeg = await readFile(
      new URL('../fixtures/support-images/synthetic-with-exif.jpg', import.meta.url),
    );
    await save(0, false, { mimeType: 'image/jpeg', contentBase64: jpeg.toString('base64') });
    const inherited = (await list())?.inherited;
    expect(inherited).toMatch(/^[a-f0-9]{64}$/u);
    await save(1, true, {
      mimeType: 'image/png',
      contentBase64: Buffer.from(
        encodeRgbPng({ width: 8, height: 8, rgb: Buffer.alloc(8 * 8 * 3, 210) }),
      ).toString('base64'),
    });
    const digest = (await list())?.digest;
    expect(digest).toMatch(/^[a-f0-9]{64}$/u);
    expect(digest).not.toBe(inherited);
    const fetchArt = (validator: string, id: string = bot) =>
      world.api.app
        .getHttpAdapter()
        .getInstance()
        .inject({
          method: 'GET',
          url: `${MINIAPP_PATH}/${id}/catalog-images/digital/${digest}`,
          headers: { 'if-none-match': validator },
        } as never);
    const tag = `"${digest}"`;
    const served = await fetchArt(`"${inherited}"`);
    expect(served.statusCode).toBe(200);
    expect(served.headers.etag).toBe(tag);
    expect(served.headers['cache-control']).toBe('private, no-cache, must-revalidate');
    const hit = await fetchArt(tag);
    expect(hit.statusCode).toBe(304);
    expect(hit.body).toBe('');
    expect(hit.headers.etag).toBe(tag);
    expect((await fetchArt(tag, SEED_IDS.botB1)).statusCode).toBe(404);
    const token = await world.session(89253211);
    const product = async (enabled: boolean) => {
      const response = await world.api.app
        .getHttpAdapter()
        .getInstance()
        .inject({
          method: 'GET',
          url:
            MINIAPP_API_PREFIX +
            miniAppPath(DIGITAL_SHOP_ROUTES.product, { productId: sample.productId }),
          headers: {
            authorization: 'Bearer ' + token,
            [CATALOG_ART_HEADER]: '1',
            ...(enabled ? { [VARIANT_ART_HEADER]: '1' } : {}),
          },
        } as never);
      expect(response.statusCode).toBe(200);
      return digitalShopProductSchema.parse(response.json());
    };
    expect((await product(false)).variants[0]).not.toHaveProperty('imageDigest');
    expect(await product(true)).toMatchObject({
      artwork: [inherited],
      variants: [{ imageDigest: digest }],
    });
    const orderId = await world.order(token, sample);
    const orders = () => art.decorateOrders(tenantA, bot, [{ id: orderId }]);
    expect((await orders())[0]?.artwork).toEqual([digest, inherited]);
    const setVisibility = (expectedVersion: number, enabled: boolean) =>
      art.saveCatalog(tenantA, world.owner, bot, 'digital', {
        expectedVersion,
        idempotencyKey: randomUUID(),
        change: { kind: 'visibility', enabled },
      });
    await setVisibility(2, false);
    expect((await fetchArt(tag)).statusCode).toBe(404);
    await setVisibility(3, true);
    expect((await fetchArt('*')).statusCode).toBe(304);
    await save(4, true, null);
    expect((await fetchArt(tag)).statusCode).toBe(404);
    expect((await product(true)).variants[0]).not.toHaveProperty('imageDigest');
    expect((await orders())[0]?.artwork).toEqual([inherited]);
  }, 60000);
});
