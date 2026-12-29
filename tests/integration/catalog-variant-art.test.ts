import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  botInstanceIdSchema,
  CATALOG_ART_HEADER,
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
    const save = (expectedVersion: number, variant: boolean, color: number | null) =>
      art.saveCatalog(tenantA, world.owner, bot, 'digital', {
        expectedVersion,
        idempotencyKey: randomUUID(),
        change: {
          kind: 'assign',
          replace: true,
          category: false,
          ...(variant ? { variant: true as const } : {}),
          ids: [variant ? sample.variantId : sample.productId],
          image:
            color === null
              ? null
              : {
                  mimeType: 'image/png',
                  contentBase64: Buffer.from(
                    encodeRgbPng({ width: 8, height: 8, rgb: Buffer.alloc(8 * 8 * 3, color) }),
                  ).toString('base64'),
                },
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
    await save(0, false, 70);
    const inherited = (await list())?.inherited;
    expect(inherited).toMatch(/^[a-f0-9]{64}$/u);
    await save(1, true, 210);
    const digest = (await list())?.digest;
    expect(digest).toMatch(/^[a-f0-9]{64}$/u);
    expect(digest).not.toBe(inherited);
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
    await save(2, true, null);
    expect((await product(true)).variants[0]).not.toHaveProperty('imageDigest');
    expect((await orders())[0]?.artwork).toEqual([inherited]);
  }, 60000);
});
