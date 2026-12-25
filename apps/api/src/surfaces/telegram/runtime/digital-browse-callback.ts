import { z } from 'zod';
import { decodeIdPair, encodeIdPair } from './callbacks.js';

export const DIGITAL_BROWSE_PREFIX = 'd9:';
export type DigitalCheckoutTarget =
  | { kind: 'checkout-start'; id: string; revision: number }
  | { kind: 'checkout-turn'; token: string; revision: number; action: string };
export type DigitalDeliveryTarget =
  | { kind: 'deliveries'; orderId: string; after: string | null }
  | { kind: 'reveal'; orderId: string; allocationId: string };
export type DigitalBrowseTarget =
  | { kind: 'categories' | 'products' | 'variants'; parent: string | null; after: string | null }
  | { kind: 'orders'; after: string | null }
  | { kind: 'variant' | 'order'; id: string; revision: number }
  | DigitalCheckoutTarget
  | DigitalDeliveryTarget;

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

export function browseRecord(kind: 'i' | 'o' | 'b', id: string, revision: number): string {
  return `${DIGITAL_BROWSE_PREFIX}${kind}:${id}:${String(revision)}`;
}

export function checkoutTurn(token: string, revision: number, action: string): string {
  return `${DIGITAL_BROWSE_PREFIX}x:${token}:${String(revision)}:${action}`;
}

export function browseDelivery(
  kind: 'd' | 'r',
  orderId: string,
  allocation: string | null,
): string {
  const part = allocation === null ? orderId : encodeIdPair(orderId, allocation);
  return `${DIGITAL_BROWSE_PREFIX}${kind}:${part}`;
}

export function parseDigitalBrowse(data: string): DigitalBrowseTarget | null {
  if (!data.startsWith(DIGITAL_BROWSE_PREFIX) || Buffer.byteLength(data) > 64) return null;
  const [kind, part, revision, ...extra] = data.slice(DIGITAL_BROWSE_PREFIX.length).split(':');
  if (part === undefined) return null;
  if (kind === 'x') {
    const [action] = extra;
    if (
      !/^[A-Za-z0-9_-]{16}$/u.test(part) ||
      revision === undefined ||
      !/^[1-9]\d{0,7}$/u.test(revision) ||
      extra.length !== 1 ||
      action === undefined ||
      !/^(?:up|down|up10|down10|buy|skip|ack|opt\d{1,2})$/u.test(action)
    )
      return null;
    return { kind: 'checkout-turn', token: part, revision: Number(revision), action };
  }
  if (extra.length !== 0) return null;
  if (kind === 'i' || kind === 'o' || kind === 'b') {
    if (
      !uuid.safeParse(part).success ||
      revision === undefined ||
      !/^[1-9]\d{0,15}$/u.test(revision)
    )
      return null;
    const value = Number(revision);
    if (!Number.isSafeInteger(value) || (kind !== 'o' && value > 2147483647)) return null;
    const record = kind === 'b' ? 'checkout-start' : kind === 'i' ? 'variant' : 'order';
    return { kind: record, id: part, revision: value };
  }
  if (revision !== undefined) return null;
  if (kind === 'h')
    return part === '' || uuid.safeParse(part).success
      ? { kind: 'orders', after: part || null }
      : null;
  if (kind === 'd' || kind === 'r') {
    if (kind === 'd' && uuid.safeParse(part).success) {
      return { kind: 'deliveries', orderId: part, after: null };
    }
    const pair = decodeIdPair(part);
    if (
      pair === null ||
      encodeIdPair(pair.first, pair.second) !== part ||
      !uuid.safeParse(pair.first).success ||
      !uuid.safeParse(pair.second).success
    )
      return null;
    return kind === 'd'
      ? { kind: 'deliveries', orderId: pair.first, after: pair.second }
      : { kind: 'reveal', orderId: pair.first, allocationId: pair.second };
  }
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
