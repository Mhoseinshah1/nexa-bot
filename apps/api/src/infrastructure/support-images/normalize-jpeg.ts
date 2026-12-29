import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { inspectQrBackgroundPng, SUPPORT_AI_VISION_MAX_BYTES } from '@nexa/contracts';
import { assertOutsideTransaction } from '../transaction-boundary.js';

type JpegNormalization =
  | { readonly outcome: 'NORMALIZED'; readonly bytes: Buffer }
  | {
      readonly outcome: 'SKIPPED';
      readonly reason: 'UNSUPPORTED_TYPE' | 'TOO_LARGE' | 'OVER_LIMIT';
    };

const LINUX_PRLIMIT = '/usr/bin/prlimit';
const JPEG_NETWORK_SANDBOX = '/usr/local/bin/nexa-jpeg-no-network';
const addressSpaceLimit = 2_147_483_648; // Includes V8's virtual address reservations.
const writableDataLimit = 384 * 1024 * 1024;
const timeoutMs = 5_000;
const workerFile = fileURLToPath(new URL('./jpeg-worker.mjs', import.meta.url));
let active = false;

/** Normalize a local copy. Pixel privacy requires a separate authorization decision. */
export async function normalizeSupportJpeg(
  bytes: Uint8Array,
  networkSandbox = JPEG_NETWORK_SANDBOX,
  catalog = false,
): Promise<JpegNormalization> {
  assertOutsideTransaction('The support JPEG decoder');
  if (bytes.byteLength > SUPPORT_AI_VISION_MAX_BYTES)
    return { outcome: 'SKIPPED', reason: 'TOO_LARGE' };
  if (active) return { outcome: 'SKIPPED', reason: 'OVER_LIMIT' };
  active = true;
  try {
    return await new Promise<JpegNormalization>((resolve) => {
      const child = execFile(
        LINUX_PRLIMIT,
        [
          `--as=${addressSpaceLimit}`,
          `--data=${writableDataLimit}`,
          '--core=0',
          '--',
          networkSandbox,
          process.execPath,
          '--max-old-space-size=64',
          workerFile,
          ...(catalog ? ['catalog'] : []),
        ],
        {
          env: { MALLOC_ARENA_MAX: '2', VIPS_CONCURRENCY: '1' },
          cwd: '/',
          encoding: 'buffer',
          maxBuffer: SUPPORT_AI_VISION_MAX_BYTES,
          timeout: timeoutMs,
          killSignal: 'SIGKILL',
        },
        (error, stdout) => {
          if (
            error === null &&
            (catalog
              ? stdout.length > 0 && stdout.length <= 196608
              : inspectQrBackgroundPng(stdout).ok)
          ) {
            resolve({ outcome: 'NORMALIZED', bytes: stdout });
            return;
          }
          resolve({
            outcome: 'SKIPPED',
            reason:
              error?.code === 3 || error?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
                ? 'TOO_LARGE'
                : 'UNSUPPORTED_TYPE',
          });
        },
      );
      // The decoder can exit before it has consumed stdin. The exit result is authoritative.
      child.stdin?.on('error', () => undefined);
      child.stdin?.end(bytes);
    });
  } finally {
    active = false;
  }
}
