import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SUPPORT_AI_VISION_MAX_BYTES } from '@nexa/contracts';
import { normalizeSupportJpeg } from '../../apps/api/src/infrastructure/support-images/normalize-jpeg';
import { decodePngToRgb } from '../../apps/api/src/infrastructure/qr/png-codec';
import { withinTransaction } from '../../apps/api/src/infrastructure/transaction-boundary';

const fixture = (name: string) =>
  readFile(new URL(`../fixtures/support-images/${name}`, import.meta.url));

describe('bounded support JPEG normalization', () => {
  let temp: string | undefined;
  let sandbox: string;
  beforeAll(async () => {
    temp = await mkdtemp(join(tmpdir(), 'nexa-jpeg-policy-'));
    sandbox = join(temp, 'nexa-jpeg-no-network');
    const source = fileURLToPath(
      new URL(
        '../../apps/api/src/infrastructure/support-images/jpeg-no-network.c',
        import.meta.url,
      ),
    );
    const compile = spawnSync(
      'cc',
      ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', source, '-o', sandbox],
      { encoding: 'utf8' },
    );
    if (compile.status !== 0)
      throw new Error(compile.stderr || 'Could not compile the Linux decoder guard');
  });
  afterAll(async () => {
    if (temp !== undefined) await rm(temp, { recursive: true, force: true });
  });
  const normalize = (bytes: Uint8Array) => normalizeSupportJpeg(bytes, sandbox);

  it('blocks TCP and UDP sockets in the decoder process even on loopback', () => {
    const probe = spawnSync(
      sandbox,
      [
        process.execPath,
        '--input-type=module',
        '-e',
        `
      import { createServer } from 'node:net';
      import { createSocket } from 'node:dgram';
      import { once } from 'node:events';
      const tcp = createServer();
      const udp = createSocket('udp4');
      const tcpError = once(tcp, 'error');
      const udpError = once(udp, 'error');
      tcp.listen(0, '127.0.0.1');
      udp.bind(0, '127.0.0.1');
      const results = await Promise.all([tcpError, udpError]);
      if (results.some(([error]) => error.code !== 'EPERM')) process.exitCode = 1;
    `,
      ],
      { timeout: 5000, encoding: 'utf8' },
    );
    expect(probe.status, probe.stderr).toBe(0);
  });

  it('refuses to decode if the network guard cannot start', async () => {
    const input = await fixture('synthetic-with-exif.jpg');
    await expect(normalizeSupportJpeg(input, `${sandbox}-missing`)).resolves.toEqual({
      outcome: 'SKIPPED',
      reason: 'UNSUPPORTED_TYPE',
    });
  });
  it('decodes a JPEG and emits a new opaque PNG without its private metadata', async () => {
    const input = await fixture('synthetic-with-exif.jpg');
    expect(input.includes('SYNTHETIC-EXIF-PRIVATE')).toBe(true);
    const result = await normalize(input);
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
    await expect(normalize(input.subarray(0, -30))).resolves.toMatchObject({
      outcome: 'SKIPPED',
    });
    await expect(normalize(Buffer.from('GIF89a'))).resolves.toMatchObject({
      outcome: 'SKIPPED',
    });
    await expect(normalize(await fixture('synthetic-too-wide.jpg'))).resolves.toEqual({
      outcome: 'SKIPPED',
      reason: 'TOO_LARGE',
    });
    await expect(normalize(Buffer.alloc(SUPPORT_AI_VISION_MAX_BYTES + 1))).resolves.toEqual({
      outcome: 'SKIPPED',
      reason: 'TOO_LARGE',
    });
  });

  it('never waits on a second decode or starts a decoder in a database transaction', async () => {
    const input = await fixture('synthetic-with-exif.jpg');
    await expect(withinTransaction('synthetic test', () => normalize(input))).rejects.toThrow(
      'support JPEG decoder',
    );
    const first = normalize(input);
    await expect(normalize(input)).resolves.toEqual({
      outcome: 'SKIPPED',
      reason: 'OVER_LIMIT',
    });
    await expect(first).resolves.toMatchObject({ outcome: 'NORMALIZED' });
    await expect(normalize(input)).resolves.toMatchObject({ outcome: 'NORMALIZED' });
  });
});
