import { z } from 'zod';

export type WheelAction =
  | { test: boolean; action: 'MENU'; odds: boolean }
  | { test: boolean; action: 'SPIN'; version: number; token: string }
  | { test: boolean; action: 'HISTORY'; page: number }
  | { test: boolean; action: 'AWARD'; awardId: string; page: number }
  | { test: boolean; action: 'SELECT'; awardId: string; serviceId: string };

const uuid = z.uuid();
function encodeId(id: string): string {
  return Buffer.from(id.replaceAll('-', ''), 'hex').toString('base64url');
}

function decodeId(raw: string | undefined): string | null {
  if (raw === undefined || !/^[\w-]{22}$/.test(raw)) return null;
  const hex = Buffer.from(raw, 'base64url').toString('hex');
  const id = hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
  return uuid.safeParse(id).success && encodeId(id) === raw ? id : null;
}

function numberOf(raw: string | undefined, max: number): number | null {
  if (raw === undefined || !/^(?:0|[1-9][0-9]{0,9})$/.test(raw)) return null;
  const value = Number(raw);
  return value <= max ? value : null;
}

export function wheelCallbackData(input: WheelAction): string {
  const prefix = input.test ? 'wlt' : 'wl';
  switch (input.action) {
    case 'MENU':
      return `${prefix}:${input.odds ? 'o' : 'm'}`;
    case 'SPIN':
      return `${prefix}:s:${input.version}:${encodeId(input.token)}`;
    case 'HISTORY':
      return `${prefix}:h:${input.page}`;
    case 'AWARD':
      return `${prefix}:a:${encodeId(input.awardId)}:${input.page}`;
    case 'SELECT':
      return `${prefix}:c:${encodeId(input.awardId)}:${encodeId(input.serviceId)}`;
  }
}

export function parseWheelCallback(data: string): WheelAction | null {
  const [prefix, code, first, second, extra] = data.split(':');
  if ((prefix !== 'wl' && prefix !== 'wlt') || extra !== undefined) return null;
  const test = prefix === 'wlt';
  if ((code === 'm' || code === 'o') && first === undefined) {
    return { test, action: 'MENU', odds: code === 'o' };
  }
  if (code === 'h' && second === undefined) {
    const page = numberOf(first, 1_000_000);
    return page === null ? null : { test, action: 'HISTORY', page };
  }
  if (code === 's') {
    const version = numberOf(first, 2_147_483_647);
    const token = decodeId(second);
    return version === null || token === null ? null : { test, action: 'SPIN', version, token };
  }
  const awardId = decodeId(first);
  if (awardId === null) return null;
  if (code === 'a') {
    const page = numberOf(second, 1_000_000);
    return page === null ? null : { test, action: 'AWARD', awardId, page };
  }
  if (code === 'c') {
    const serviceId = decodeId(second);
    return serviceId === null ? null : { test, action: 'SELECT', awardId, serviceId };
  }
  return null;
}

export function wheelActionOf(update: unknown): WheelAction | null {
  const shaped = update as {
    message?: { text?: unknown };
    callback_query?: { data?: unknown };
  } | null;
  const data = shaped?.callback_query?.data;
  if (typeof data === 'string') return parseWheelCallback(data);
  const text = shaped?.message?.text;
  return typeof text === 'string' && /^\/wheel_test(?:@[a-zA-Z0-9_]+)?\s*$/.test(text)
    ? { test: true, action: 'MENU', odds: true }
    : null;
}
