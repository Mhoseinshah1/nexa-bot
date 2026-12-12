import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { SUPPORT_AI_VISION_MAX_BYTES } from '@nexa/contracts';
import { normalizeSupportJpeg } from '../../apps/api/src/infrastructure/support-images/normalize-jpeg';
import { decodePngToRgb } from '../../apps/api/src/infrastructure/qr/png-codec';
import { withinTransaction } from '../../apps/api/src/infrastructure/transaction-boundary';

const fixture = (name: string) =>
  readFile(new URL(`../fixtures/support-images/${name}`, import.meta.url));

describe('bounded support JPEG normalization', () => {
  it('decodes a JPEG and emits a new opaque PNG without its private metadata', async () => {
    const input = await fixture('synthetic-with-exif.jpg');
    expect(input.includes('SYNTHETIC-EXIF-PRIVATE')).toBe(true);
    const result = await normalizeSupportJpeg(input);
    expect(result.outcome).toBe('NORMALIZED');
    if (result.outcome !== 'NORMALIZED') throw new Error('Expected an opaque raster');
    expect(result.bytes.includes('SYNTHETIC-EXIF-PRIVATE')).toBe(false);
    expect(decodePngToRgb(result.bytes, 'STATIC_SCREENSHOT')).toMatchObject({
      width: 128,
      height: 128,
    });
  });

  it('refuses truncated, oversized and disguised input without returning bytes', async () => {
    const input = await fixture('synthetic-with-exif.jpg');
    await expect(normalizeSupportJpeg(input.subarray(0, -30))).resolves.toMatchObject({
      outcome: 'SKIPPED',
    });
    await expect(normalizeSupportJpeg(Buffer.from('GIF89a'))).resolves.toMatchObject({
      outcome: 'SKIPPED',
    });
    await expect(normalizeSupportJpeg(await fixture('synthetic-too-wide.jpg'))).resolves.toEqual({
      outcome: 'SKIPPED',
      reason: 'TOO_LARGE',
    });
    await expect(
      normalizeSupportJpeg(Buffer.alloc(SUPPORT_AI_VISION_MAX_BYTES + 1)),
    ).resolves.toEqual({ outcome: 'SKIPPED', reason: 'TOO_LARGE' });
  });

  it('never waits on a second decode or starts a decoder in a database transaction', async () => {
    const input = await fixture('synthetic-with-exif.jpg');
    await expect(
      withinTransaction('synthetic test', () => normalizeSupportJpeg(input)),
    ).rejects.toThrow('support JPEG decoder');
    const first = normalizeSupportJpeg(input);
    await expect(normalizeSupportJpeg(input)).resolves.toEqual({
      outcome: 'SKIPPED',
      reason: 'OVER_LIMIT',
    });
    await expect(first).resolves.toMatchObject({ outcome: 'NORMALIZED' });
    await expect(normalizeSupportJpeg(input)).resolves.toMatchObject({ outcome: 'NORMALIZED' });
  });
});
