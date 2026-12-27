import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ApiApp } from '../../apps/api/src/bootstrap';
import { createApiApp, testConfig } from './harness';

/** A real production Mini App build, served through the production Nest/Fastify route. */
describe('built Mini App WebP assets over HTTP', () => {
  const root = resolve(process.cwd());
  const miniapp = join(root, 'apps/miniapp');
  const dist = mkdtempSync(join(tmpdir(), 'nexa-miniapp-webp-'));
  let api: ApiApp | undefined;
  let base: string;

  beforeAll(async () => {
    const require = createRequire(join(miniapp, 'package.json'));
    const vite = join(dirname(require.resolve('vite/package.json')), 'bin/vite.js');
    execFileSync(process.execPath, [vite, 'build', '--outDir', dist], {
      cwd: miniapp,
      env: { ...process.env, NEXA_WEB_SOURCEMAP: '0' },
      timeout: 120_000,
      stdio: 'pipe',
    });
    api = await createApiApp(testConfig({ MINIAPP_DIST_DIR: dist }));
    await api.app.listen(0, '127.0.0.1');
    const address = api.app.getHttpServer().address();
    if (address === null || typeof address === 'string') throw new Error('No HTTP address.');
    base = `http://127.0.0.1:${address.port}`;
  }, 180_000);

  afterAll(async () => {
    await api?.close();
    rmSync(dist, { recursive: true, force: true });
  });

  it.each(['vpn-globe', 'digital-box'])(
    'serves the emitted %s asset and its exact bytes',
    async (name) => {
      const matches = readdirSync(join(dist, 'assets')).filter(
        (entry) => entry.startsWith(`${name}-`) && entry.endsWith('.webp'),
      );
      expect(matches).toHaveLength(1);
      const filename = matches[0]!;
      const built = readFileSync(join(dist, 'assets', filename));
      const original = readFileSync(join(miniapp, 'src/assets', `${name}.webp`));
      expect(built).toEqual(original);
      expect(built.subarray(0, 4).toString('ascii')).toBe('RIFF');
      expect(built.subarray(8, 12).toString('ascii')).toBe('WEBP');
      const response = await fetch(`${base}/miniapp/assets/${filename}`);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe('image/webp');
      expect(response.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
      expect(response.headers.get('x-content-type-options')).toBe('nosniff');
      expect(Buffer.from(await response.arrayBuffer())).toEqual(built);
    },
  );
});
