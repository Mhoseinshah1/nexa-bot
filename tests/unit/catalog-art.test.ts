import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { saveCatalogArtSchema, digitalShopProductSchema } from '@nexa/contracts';
import {
  assignArtwork,
  resolveArtwork,
} from '../../apps/api/src/modules/control/miniapp-appearance/application/catalog-art';
import { encodeRgbPng } from '../../apps/api/src/infrastructure/qr/png-codec';
import { normalizeSupportJpeg } from '../../apps/api/src/infrastructure/support-images/normalize-jpeg';
import { compileJpegNetworkGuard } from '../fixtures/support-images/jpeg-network-guard';

const first = '11111111-1111-4111-8111-111111111111';
const second = '22222222-2222-4222-8222-222222222222';
const targets = [
  { id: first, title: 'one', category: false, parent: 'child' },
  { id: second, title: 'two', category: false, parent: 'child' },
  { id: 'child', title: 'category', category: true, parent: 'root' },
  { id: 'root', title: 'parent', category: true, parent: null },
];
const state = {
  version: 1,
  enabled: true,
  bindings: { ['p:' + first]: 'one', 'c:child': 'child', 'c:root': 'parent' },
};
const command = saveCatalogArtSchema.parse({
  expectedVersion: 1,
  idempotencyKey: 'test',
  change: {
    kind: 'assign',
    replace: false,
    category: false,
    ids: [first, second],
    image: { mimeType: 'image/png', contentBase64: 'AA==' },
  },
});
describe('shop product artwork', () => {
  it('keeps variant and product bindings distinct even for equal UUIDs and limits changes to owned targets', () => {
    const variant = {
      id: first,
      category: false,
      variant: true as const,
      parent: first,
      title: 'one · short',
    };
    const input = saveCatalogArtSchema.parse({
      ...command,
      change: { ...command.change, variant: true, ids: [first] },
    });
    expect(() => assignArtwork(state, targets, input, 'special')).toThrow();
    expect(() =>
      assignArtwork(
        state,
        [...targets, variant],
        saveCatalogArtSchema.parse({ ...input, change: { ...input.change, category: true } }),
        'special',
      ),
    ).toThrow();
    const result = assignArtwork(state, [...targets, variant], input, 'special');
    expect(resolveArtwork(result.next, targets)(first, first)).toEqual([
      'special',
      'one',
      'child',
      'parent',
    ]);
    expect(resolveArtwork(result.next, targets)(first)).toEqual(['one', 'child', 'parent']);
    expect(resolveArtwork(result.next, targets)(first, second)).toEqual(['one', 'child', 'parent']);
    expect(resolveArtwork({ ...result.next, enabled: false }, targets)(first, first)).toBeNull();
  });
  it('resolves nearest allowed parents, no duplicate fallback, and preserves disabled images', () => {
    expect(resolveArtwork(state, targets)(first)).toEqual(['one', 'child', 'parent']);
    expect(resolveArtwork(state, targets.slice(0, 2))(second)).toEqual([]);
    expect(resolveArtwork({ ...state, enabled: false }, targets)(first)).toBeNull();
    expect(
      resolveArtwork(
        { ...state, bindings: { 'c:child': 'same', 'c:root': 'same' } },
        targets,
      )(second),
    ).toEqual(['same']);
  });
  it('keeps existing artwork unless explicitly replacing and removes only unreferenced bytes', () => {
    const { next, changed } = assignArtwork(state, targets, command, 'one');
    expect(changed).toBe(1);
    const result = assignArtwork(
      next,
      targets,
      {
        ...command,
        expectedVersion: 2,
        change: { kind: 'assign', category: false, replace: true, ids: [first], image: null },
      },
      null,
    );
    expect(result.removed).toEqual([]);
    expect(resolveArtwork(result.next, targets)(first)).toEqual(['child', 'parent']);
    expect(resolveArtwork(result.next, targets)(second)).toEqual(['one', 'child', 'parent']);
    expect(
      assignArtwork(
        result.next,
        targets,
        {
          ...command,
          expectedVersion: 3,
          change: { kind: 'assign', category: false, replace: true, ids: [second], image: null },
        },
        null,
      ).removed,
    ).toEqual(['one']);
  });
  it('rejects stale versions and cross-scope or incomplete selections atomically', () => {
    expect(() => assignArtwork(state, targets.slice(1), command, 'two')).toThrow();
    expect(() =>
      assignArtwork(state, targets, { ...command, expectedVersion: 0 }, 'two'),
    ).toThrow();
    expect(resolveArtwork(state, targets)(first)?.[0]).toBe('one');
  });
  it('keeps strict legacy responses valid and bounds digest lists', () => {
    const original = { id: first, title: 'one', description: null, variants: [] };
    expect(digitalShopProductSchema.parse(original)).toEqual(original);
    expect(
      digitalShopProductSchema.omit({ artwork: true }).safeParse({ ...original, artwork: null })
        .success,
    ).toBe(false);
    expect(digitalShopProductSchema.safeParse({ ...original, artwork: ['x'] }).success).toBe(false);
  });
});
describe('isolated shop image decoder', () => {
  let guard: Awaited<ReturnType<typeof compileJpegNetworkGuard>>;
  beforeAll(async () => {
    guard = await compileJpegNetworkGuard();
  });
  afterAll(async () => {
    await guard?.dispose();
  });
  it('bounds decoded area and admits only one catalogue or support worker at once', async () => {
    const raster = (width: number, height: number) =>
      encodeRgbPng({ width, height, rgb: Buffer.alloc(width * height * 3) });
    const maximum = raster(2048, 2048);
    const first = normalizeSupportJpeg(maximum, guard.path, true);
    for (const catalog of [true, false]) {
      await expect(normalizeSupportJpeg(maximum, guard.path, catalog)).resolves.toEqual({
        outcome: 'SKIPPED',
        reason: 'OVER_LIMIT',
      });
    }
    const result = await first;
    if (result.outcome !== 'NORMALIZED') throw new Error(result.reason);
    expect(result.bytes.readUInt32BE(16)).toBe(448);
    expect(result.bytes.readUInt32BE(20)).toBe(448);
    for (const bytes of [raster(2049, 2), raster(2, 4096), Buffer.alloc(192 * 1024 + 1)]) {
      await expect(normalizeSupportJpeg(bytes, guard.path, true)).resolves.toEqual({
        outcome: 'SKIPPED',
        reason: 'TOO_LARGE',
      });
    }
    await expect(normalizeSupportJpeg(maximum, guard.path + '-missing', true)).resolves.toEqual({
      outcome: 'SKIPPED',
      reason: 'OVER_LIMIT',
    });
  }, 15000);
  it('resizes proportionally and refuses truncated raster data', async () => {
    const png = encodeRgbPng({ width: 200, height: 800, rgb: Buffer.alloc(200 * 800 * 3) });
    const result = await normalizeSupportJpeg(png, guard.path, true);
    if (result.outcome !== 'NORMALIZED') throw new Error(result.reason);
    expect(result.bytes.readUInt32BE(16)).toBe(112);
    expect(result.bytes.readUInt32BE(20)).toBe(448);
    expect((await normalizeSupportJpeg(png.slice(0, 60), guard.path, true)).outcome).toBe(
      'SKIPPED',
    );
  }, 15000);
});
