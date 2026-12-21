import { z } from 'zod';

export type WheelAction =
  | {
      test: boolean;
      action: 'MENU';
      odds: boolean;
      /** Of the odds. Absent: the first. */ page?: number;
    }
  | { test: boolean; action: 'SPIN'; version: number; token: string }
  /** The rewards that were won. */
  | { test: boolean; action: 'HISTORY'; page: number }
  /** Every spin, won or not. */
  | { test: boolean; action: 'SPINS'; page: number }
  | { test: boolean; action: 'AWARD'; awardId: string; page: number }
  /** Shows one service and asks; `SELECT` is the answer that gives it the reward. */
  | { test: boolean; action: 'PICK'; awardId: string; serviceId: string }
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
      if (!input.odds) return `${prefix}:m`;
      return input.page === undefined || input.page === 0
        ? `${prefix}:o`
        : `${prefix}:o:${input.page}`;
    case 'SPIN':
      return `${prefix}:s:${input.version}:${encodeId(input.token)}`;
    case 'HISTORY':
      return `${prefix}:h:${input.page}`;
    case 'SPINS':
      return `${prefix}:n:${input.page}`;
    case 'AWARD':
      return `${prefix}:a:${encodeId(input.awardId)}:${input.page}`;
    case 'PICK':
      return `${prefix}:p:${encodeId(input.awardId)}:${encodeId(input.serviceId)}`;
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
  if (code === 'o' && second === undefined) {
    const page = numberOf(first, 1_000);
    return page === null ? null : { test, action: 'MENU', odds: true, page };
  }
  if ((code === 'h' || code === 'n') && second === undefined) {
    const page = numberOf(first, 1_000_000);
    return page === null ? null : { test, action: code === 'h' ? 'HISTORY' : 'SPINS', page };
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
  if (code === 'c' || code === 'p') {
    const serviceId = decodeId(second);
    const action = code === 'c' ? 'SELECT' : 'PICK';
    return serviceId === null ? null : { test, action, awardId, serviceId };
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
    ? { test: true, action: 'MENU', odds: false }
    : null;
}
