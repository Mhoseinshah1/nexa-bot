import { z } from 'zod';
import { decodeIdPair, encodeIdPair } from './callbacks.js';

export const DIGITAL_BROWSE_PREFIX = 'd9:';
export type DigitalBrowseTarget =
  | { kind: 'categories' | 'products' | 'variants'; parent: string | null; after: string | null }
  | { kind: 'orders'; after: string | null }
  | { kind: 'variant' | 'order'; id: string; revision: number };

const uuid = z.uuid();
const listKinds = { c: 'categories', p: 'products', v: 'variants' } as const;

export function browseList(
  kind: 'c' | 'p' | 'v',
  parent: string | null,
  after: string | null,
): string {
  const part =
    parent === null
      ? after === null
        ? ''
        : `~${after}`
      : after === null
        ? parent
        : encodeIdPair(parent, after);
  return `${DIGITAL_BROWSE_PREFIX}${kind}:${part}`;
}

export function browseOrders(after: string | null = null): string {
  return `${DIGITAL_BROWSE_PREFIX}h:${after ?? ''}`;
}

export function browseRecord(kind: 'i' | 'o', id: string, revision: number): string {
  return `${DIGITAL_BROWSE_PREFIX}${kind}:${id}:${String(revision)}`;
}

export function parseDigitalBrowse(data: string): DigitalBrowseTarget | null {
  if (!data.startsWith(DIGITAL_BROWSE_PREFIX) || Buffer.byteLength(data) > 64) return null;
  const [kind, part, revision, ...extra] = data.slice(DIGITAL_BROWSE_PREFIX.length).split(':');
  if (part === undefined || extra.length !== 0) return null;
  if (kind === 'i' || kind === 'o') {
    if (
      !uuid.safeParse(part).success ||
      revision === undefined ||
      !/^[1-9]\d{0,15}$/u.test(revision)
    )
      return null;
    const value = Number(revision);
    if (!Number.isSafeInteger(value) || (kind === 'i' && value > 2147483647)) return null;
    return { kind: kind === 'i' ? 'variant' : 'order', id: part, revision: value };
  }
  if (revision !== undefined) return null;
  if (kind === 'h')
    return part === '' || uuid.safeParse(part).success
      ? { kind: 'orders', after: part || null }
      : null;
  if (kind !== 'c' && kind !== 'p' && kind !== 'v') return null;
  if (
    kind === 'c' &&
    (part === '' || (part.startsWith('~') && uuid.safeParse(part.slice(1)).success))
  ) {
    return { kind: listKinds[kind], parent: null, after: part === '' ? null : part.slice(1) };
  }
  if (uuid.safeParse(part).success) return { kind: listKinds[kind], parent: part, after: null };
  const pair = decodeIdPair(part);
  if (
    pair === null ||
    encodeIdPair(pair.first, pair.second) !== part ||
    !uuid.safeParse(pair.first).success ||
    !uuid.safeParse(pair.second).success
  )
    return null;
  return { kind: listKinds[kind], parent: pair.first, after: pair.second };
}
