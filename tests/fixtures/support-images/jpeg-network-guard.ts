import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export async function compileJpegNetworkGuard() {
  const directory = await mkdtemp(join(tmpdir(), 'nexa-jpeg-policy-'));
  const path = join(directory, 'nexa-jpeg-no-network');
  const source = fileURLToPath(
    new URL(
      '../../../apps/api/src/infrastructure/support-images/jpeg-no-network.c',
      import.meta.url,
    ),
  );
  const dispose = () => rm(directory, { recursive: true, force: true });
  try {
    execFileSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', source, '-o', path]);
    return { path, dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}
