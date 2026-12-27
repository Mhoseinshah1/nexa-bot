import { DIGITAL_WARRANTY_REASONS, type DigitalWarrantyReason } from '@nexa/contracts';
import { decodeId, encodeId } from './lucky-wheel-callback.js';

/** One tap in the digital shop. A tap names what to show or do; the services decide whether. */
export type ShopAction =
  | { readonly action: 'HOME' }
  /** Products of one category, or of the whole shop, from a position in their list. */
  | { readonly action: 'LIST'; readonly categoryId: string | null; readonly after: string | null }
  | { readonly action: 'PRODUCT'; readonly productId: string }
  | { readonly action: 'VARIANT'; readonly variantId: string; readonly quantity: number }
  /** `drawn` is when the summary was drawn: pressed twice, one summary orders once. */
  | {
      readonly action: 'BUY';
      readonly variantId: string;
      readonly quantity: number;
      readonly revision: number;
      readonly drawn: number;
      readonly offer?: string;
    }
  | { readonly action: 'ORDERS'; readonly after: string | null }
  | {
      readonly action: 'ORDER' | 'CANCEL_ASK' | 'CANCEL' | 'REFUND_ASK' | 'WARRANTY_ASK';
      readonly orderId: string;
    }
  | { readonly action: 'REFUND'; readonly orderId: string; readonly reason: RefundReason }
  | {
      readonly action: 'STARS_WALLET_CONSENT';
      readonly orderId: string;
      readonly providerRefundId: string;
    }
  | {
      readonly action: 'WARRANTY';
      readonly orderId: string;
      readonly reason: DigitalWarrantyReason;
    };

export const REFUND_REASONS = ['broken', 'late', 'mistake'] as const;
export type RefundReason = (typeof REFUND_REASONS)[number];

const ORDER_CODES = {
  ORDER: 'i',
  CANCEL_ASK: 'x',
  CANCEL: 'k',
  REFUND_ASK: 'r',
  WARRANTY_ASK: 'w',
} as const;
const MAX = 2_147_483_647;
const num = (value: number) => value.toString(36);
function numberOf(raw: string | undefined, max = MAX): number | null {
  if (raw === undefined || !/^[0-9a-z]{1,11}$/u.test(raw)) return null;
  const value = parseInt(raw, 36);
  return value <= max && num(value) === raw ? value : null;
}

/** `2|<uuid>`: the position a product list continues from. */
function packPosition(cursor: string): string {
  const [order = '', id = ''] = cursor.split('|');
  return `${num(Number(order))}:${encodeId(id)}`;
}
/** `<instant to the microsecond>|<uuid>`: the same for orders. */
function packInstant(cursor: string): string {
  const [at = '', id = ''] = cursor.split('|');
  const micros = Date.parse(at) * 1000 + Number(at.slice(-4, -1));
  return `${num(micros)}:${encodeId(id)}`;
}
function instantOf(micros: number): string {
  const text = new Date(Math.floor(micros / 1000)).toISOString();
  return `${text.slice(0, -1)}${String(micros % 1000).padStart(3, '0')}Z`;
}

export function shopCallbackData(input: ShopAction): string {
  switch (input.action) {
    case 'HOME':
      return 'ds:h';
    case 'LIST':
      return [
        'ds:l',
        input.categoryId === null ? '' : encodeId(input.categoryId),
        ...(input.after === null ? [] : [packPosition(input.after)]),
      ].join(':');
    case 'PRODUCT':
      return `ds:p:${encodeId(input.productId)}`;
    case 'VARIANT':
      return `ds:v:${encodeId(input.variantId)}:${num(input.quantity)}`;
    case 'BUY':
      return [
        'ds:b',
        encodeId(input.variantId),
        num(input.quantity),
        num(input.revision),
        num(input.drawn),
        ...(input.offer === undefined ? [] : [input.offer]),
      ].join(':');
    case 'ORDERS':
      return input.after === null ? 'ds:o' : `ds:o:${packInstant(input.after)}`;
    case 'STARS_WALLET_CONSENT':
      return `ds:f:${encodeId(input.orderId)}:${encodeId(input.providerRefundId)}`;
    case 'REFUND':
      return `ds:q:${encodeId(input.orderId)}:${num(REFUND_REASONS.indexOf(input.reason))}`;
    case 'WARRANTY':
      return `ds:g:${encodeId(input.orderId)}:${num(DIGITAL_WARRANTY_REASONS.indexOf(input.reason))}`;
    default:
      return `ds:${ORDER_CODES[input.action]}:${encodeId(input.orderId)}`;
  }
}

/** Null for anything this release did not write: `callback_data` is only what a client sent. */
export function parseShopCallback(data: string): ShopAction | null {
  const action = parse(data);
  return action !== null && shopCallbackData(action) === data ? action : null;
}

function parse(data: string): ShopAction | null {
  const [prefix, code, first, second, third, fourth, offer] = data.split(':');
  if (prefix !== 'ds') return null;
  if (code === 'h') return { action: 'HOME' };
  if (code === 'l') {
    const categoryId = first === '' ? null : decodeId(first);
    if (first !== '' && categoryId === null) return null;
    if (second === undefined) return { action: 'LIST', categoryId, after: null };
    const [order, id] = [numberOf(second), decodeId(third)];
    return order === null || id === null
      ? null
      : { action: 'LIST', categoryId, after: `${String(order)}|${id}` };
  }
  if (code === 'o') {
    if (first === undefined) return { action: 'ORDERS', after: null };
    const [micros, id] = [numberOf(first, 8.64e18), decodeId(second)];
    return micros === null || id === null || !Number.isSafeInteger(micros)
      ? null
      : { action: 'ORDERS', after: `${instantOf(micros)}|${id}` };
  }
  const id = decodeId(first);
  if (id === null) return null;
  if (code === 'p') return { action: 'PRODUCT', productId: id };
  if (code === 'v' || code === 'b') {
    const quantity = numberOf(second);
    if (quantity === null) return null;
    if (code === 'v') return { action: 'VARIANT', variantId: id, quantity };
    const [revision, drawn] = [numberOf(third), numberOf(fourth, Number.MAX_SAFE_INTEGER)];
    return revision === null ||
      drawn === null ||
      (offer !== undefined && !/^[a-f0-9]{12}$/u.test(offer))
      ? null
      : {
          action: 'BUY',
          variantId: id,
          quantity,
          revision,
          drawn,
          ...(offer === undefined ? {} : { offer }),
        };
  }
  if (code === 'f') {
    const providerRefundId = decodeId(second);
    return providerRefundId === null
      ? null
      : { action: 'STARS_WALLET_CONSENT', orderId: id, providerRefundId };
  }
  if (code === 'q') {
    const reason = REFUND_REASONS[numberOf(second) ?? REFUND_REASONS.length];
    return reason === undefined ? null : { action: 'REFUND', orderId: id, reason };
  }
  if (code === 'g') {
    const reason = DIGITAL_WARRANTY_REASONS[numberOf(second) ?? DIGITAL_WARRANTY_REASONS.length];
    return reason === undefined ? null : { action: 'WARRANTY', orderId: id, reason };
  }
  for (const [action, letter] of Object.entries(ORDER_CODES)) {
    if (letter === code) return { action: action as keyof typeof ORDER_CODES, orderId: id };
  }
  return null;
}

export function shopActionOf(update: unknown): ShopAction | null {
  const data = (update as { callback_query?: { data?: unknown } } | null)?.callback_query?.data;
  return typeof data === 'string' ? parseShopCallback(data) : null;
}
