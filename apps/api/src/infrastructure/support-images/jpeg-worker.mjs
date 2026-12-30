import { Buffer } from 'node:buffer';
import process from 'node:process';
import sharp from 'sharp';

const catalog = process.argv[2] === 'catalog';
// The parent can tighten, but never raise, the sandbox's hard ceilings.
/** @param {string | number | undefined} value @param {number} ceiling */
function boundedLimit(value, ceiling) {
  const limit = Number(value);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > ceiling) process.exit(1);
  return limit;
}
const maxBytes = boundedLimit(catalog ? process.argv[4] : 5 * 1024 * 1024, 5 * 1024 * 1024);
const maxSide = boundedLimit(catalog ? process.argv[3] : 2048, 2048);
const maxPixels = maxSide * maxSide;

// This entry point receives bytes over stdin, holds no credentials and emits only a fresh raster.
sharp.cache(false);
sharp.concurrency(1);
sharp.block({ operation: ['VipsForeignLoad'] });
sharp.unblock({
  operation: catalog
    ? ['VipsForeignLoadJpegBuffer', 'VipsForeignLoadPngBuffer']
    : ['VipsForeignLoadJpegBuffer'],
});

async function run() {
  /** @type {Buffer[]} */
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    if (!Buffer.isBuffer(chunk)) throw new Error('Unexpected JPEG input type');
    const bytes = chunk;
    size += bytes.length;
    if (size > maxBytes) {
      process.exitCode = 3;
      return;
    }
    chunks.push(bytes);
  }
  const input = Buffer.concat(chunks, size);
  if (!catalog && (input.length < 4 || input[0] !== 0xff || input[1] !== 0xd8)) {
    process.exitCode = 2;
    return;
  }
  const image = sharp(input, {
    failOn: 'warning',
    limitInputPixels: maxPixels,
    sequentialRead: true,
    ignoreIcc: true,
  });
  const metadata = await image.metadata();
  if (
    (metadata.format !== 'jpeg' && !(catalog && metadata.format === 'png')) ||
    !metadata.width ||
    !metadata.height ||
    (metadata.pages ?? 1) !== 1
  ) {
    process.exitCode = 2;
    return;
  }
  if (metadata.width > maxSide || metadata.height > maxSide) {
    process.exitCode = 3;
    return;
  }
  if (catalog) image.resize({ width: 448, height: 448, fit: 'inside', withoutEnlargement: true });
  const normalized = await image
    .autoOrient()
    .toColourspace('srgb')
    .png(catalog ? { palette: true, colours: 192 } : {})
    .toBuffer();
  if (normalized.length > maxBytes) {
    process.exitCode = 3;
    return;
  }
  process.stdout.write(normalized);
}

void run().catch(() => {
  // Native diagnostics can contain attacker-controlled bytes. Keep them out of the parent logs.
  process.exitCode = 2;
});
