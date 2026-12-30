import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  CATALOG_IMAGE_MAX_SIDE,
  MINIAPP_APPEARANCE_IMAGE_MAX_BYTES,
  inspectQrBackgroundPng,
  SUPPORT_AI_VISION_MAX_BYTES,
} from '@nexa/contracts';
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
  const maxBytes = catalog ? MINIAPP_APPEARANCE_IMAGE_MAX_BYTES : SUPPORT_AI_VISION_MAX_BYTES;
  if (bytes.byteLength > maxBytes) return { outcome: 'SKIPPED', reason: 'TOO_LARGE' };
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
          ...(catalog ? ['catalog', String(CATALOG_IMAGE_MAX_SIDE), String(maxBytes)] : []),
        ],
        {
          env: { MALLOC_ARENA_MAX: '2', VIPS_CONCURRENCY: '1' },
          cwd: '/',
          encoding: 'buffer',
          maxBuffer: maxBytes,
          timeout: timeoutMs,
          killSignal: 'SIGKILL',
        },
        (error, stdout) => {
          if (
            error === null &&
            (catalog
              ? stdout.length > 0 && stdout.length <= maxBytes
              : inspectQrBackgroundPng(stdout).ok)
          ) {
            resolve({ outcome: 'NORMALIZED', bytes: stdout });
            return;
          }
          if (error?.code === 3 || error?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
            resolve({ outcome: 'SKIPPED', reason: 'TOO_LARGE' });
            return;
          }
          // Exit 2 is the decoder's explicit rejection of unreadable input.
          // Sandbox failure, a killed worker or missing output can be retried.
          resolve({
            outcome: 'SKIPPED',
            reason: catalog && error?.code !== 2 ? 'OVER_LIMIT' : 'UNSUPPORTED_TYPE',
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
