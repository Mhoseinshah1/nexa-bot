import { z } from 'zod';

export type WheelAction =
  | {
      test: boolean;
      action: 'MENU';
      odds: boolean;
      /** Of the odds. Absent: the first. */ page?: number;
      /** An administrator starting a simulated run, who is told so in a message of its own. */
      entering?: true;
    }
  | { test: boolean; action: 'SPIN'; version: number; token: string }
  /** One recorded result, as it stands now. */
  | { test: boolean; action: 'AWARD'; awardId: string }
  /** The services an unclaimed reward can go to. */
  | { test: boolean; action: 'CHOOSE'; awardId: string; page: number }
  /** Back to the wheel from an unclaimed reward: says what that costs, and changes nothing. */
  | { test: boolean; action: 'LEAVE'; awardId: string }
  /** The answer to that: the reward is given up. */
  | { test: boolean; action: 'FORFEIT'; awardId: string }
  /** Shows one service and asks; `SELECT` is the answer that gives it the reward. */
  | { test: boolean; action: 'PICK'; awardId: string; serviceId: string }
  | { test: boolean; action: 'SELECT'; awardId: string; serviceId: string };

const uuid = z.uuid();
export function encodeId(id: string): string {
  return Buffer.from(id.replaceAll('-', ''), 'hex').toString('base64url');
}

export function decodeId(raw: string | undefined): string | null {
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
      if (!input.odds) return input.entering === true ? `${prefix}:i` : `${prefix}:m`;
      return input.page === undefined || input.page === 0
        ? `${prefix}:o`
        : `${prefix}:o:${input.page}`;
    case 'SPIN':
      return `${prefix}:s:${input.version}:${encodeId(input.token)}`;
    case 'AWARD':
      return `${prefix}:a:${encodeId(input.awardId)}:0`;
    case 'CHOOSE':
      return `${prefix}:l:${encodeId(input.awardId)}:${input.page}`;
    case 'LEAVE':
      return `${prefix}:b:${encodeId(input.awardId)}`;
    case 'FORFEIT':
      return `${prefix}:f:${encodeId(input.awardId)}`;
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
  if (test && code === 'i' && first === undefined) {
    return { test, action: 'MENU', odds: false, entering: true };
  }
  if (code === 'o' && second === undefined) {
    const page = numberOf(first, 1_000);
    return page === null ? null : { test, action: 'MENU', odds: true, page };
  }
  if ((code === 'h' || code === 'n') && second === undefined) {
    // The history and «choose later» buttons of messages an earlier release sent. They open the
    // wheel, which shows a reward that is still unclaimed.
    return numberOf(first, 1_000_000) === null ? null : { test, action: 'MENU', odds: false };
  }
  if (code === 's') {
    const version = numberOf(first, 2_147_483_647);
    const token = decodeId(second);
    return version === null || token === null ? null : { test, action: 'SPIN', version, token };
  }
  const awardId = decodeId(first);
  if (awardId === null) return null;
  if (code === 'b' || code === 'f') {
    if (second !== undefined) return null;
    return { test, action: code === 'b' ? 'LEAVE' : 'FORFEIT', awardId };
  }
  if (code === 'a' || code === 'l') {
    const page = numberOf(second, 1_000_000);
    if (page === null) return null;
    return code === 'a'
      ? { test, action: 'AWARD', awardId }
      : { test, action: 'CHOOSE', awardId, page };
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
    ? { test: true, action: 'MENU', odds: false, entering: true }
    : null;
}
