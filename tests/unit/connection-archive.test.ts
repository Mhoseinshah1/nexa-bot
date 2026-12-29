import { inflateRawSync } from 'node:zlib';
import { it, expect } from 'vitest';
import {
  buildZip,
  uniqueNames,
  sanitizeFileName,
} from '../../apps/api/src/modules/commerce/reseller-panel/domain/connection-files';

it('extracts every connection profile under a distinct Windows-safe name', () => {
  const long = 'س'.repeat(240) + '.ovpn';
  const names = uniqueNames(
    ['x.ovpn', 'x.ovpn', 'x (2).ovpn', 'تهران.yaml', 'X.OVPN', long, long].map((name) =>
      sanitizeFileName(name),
    ),
  );
  expect(names.slice(0, 4)).toEqual(['x.ovpn', 'x (3).ovpn', 'x (2).ovpn', 'تهران.yaml']);
  expect(new Set(names.map((name) => name.toLowerCase())).size).toBe(7);
  const archive = buildZip(
    names.map((name, i) => ({ name, bytes: Buffer.from('profile-' + String(i)) })),
  );
  let offset = 0;
  for (const [index, name] of names.entries()) {
    expect(Buffer.byteLength(name)).toBeLessThanOrEqual(255);
    expect(name.toLowerCase()).toMatch(/\.(ovpn|yaml)$/u);
    expect(archive.readUInt32LE(offset)).toBe(0x04034b50);
    const length = archive.readUInt32LE(offset + 18);
    const start = offset + 30;
    const body = start + archive.readUInt16LE(offset + 26);
    expect(archive.toString('utf8', start, body)).toBe(name);
    expect(inflateRawSync(archive.subarray(body, body + length)).toString()).toBe(
      'profile-' + String(index),
    );
    offset = body + length;
  }
  expect(archive.readUInt16LE(archive.length - 12)).toBe(names.length);
});
