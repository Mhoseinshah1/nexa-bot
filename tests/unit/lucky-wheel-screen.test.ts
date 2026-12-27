import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BotInstanceId, TenantContext } from '@nexa/contracts';
import { TELEGRAM_CAPTION_MAX } from '../../apps/api/src/infrastructure/telegram/send-message';
import { TelegramCustomerMessenger } from '../../apps/api/src/modules/commerce/messaging/infrastructure/telegram-customer-messenger';
import {
  DEFAULT_WHEEL_SPIN_MP4,
  DEFAULT_WHEEL_STILL_JPEG,
} from '../../apps/api/src/surfaces/telegram/runtime/default-wheel-art';
import {
  parseWheelCallback,
  wheelCallbackData,
  type WheelAction,
} from '../../apps/api/src/surfaces/telegram/runtime/lucky-wheel-callback';
import {
  WheelReveals,
  wheelMessageOf,
} from '../../apps/api/src/surfaces/telegram/runtime/lucky-wheel-screen';

const scope = {
  tenantId: '01900000-0000-7000-8000-000000000001',
  botInstanceId: null,
} as TenantContext;
const botInstanceId = '01900000-0000-7000-8000-0000000000aa' as BotInstanceId;
const id = '00000000-0000-4000-8000-000000000001';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function messenger(text: string) {
  return new TelegramCustomerMessenger(
    { render: async () => text } as never,
    { tokenForBotInstance: async () => 'test-token' } as never,
    { record: async () => undefined } as never,
    { conditionIsOpen: async () => false } as never,
    'https://telegram.invalid',
    1_000,
  );
}

describe('editMessageMedia on the wire', () => {
  const answered = (
    result: unknown = { message_id: 7, animation: { file_id: 'f', file_unique_id: 'u' } },
  ) => {
    const request = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => new Response(JSON.stringify({ ok: true, result })));
    vi.stubGlobal('fetch', request);
    return request;
  };
  const message = {
    chatId: '10',
    messageId: 7,
    botInstanceId,
    templateKey: 'bot.wheel.spinning',
    values: {},
    kind: 'ANIMATION',
    buttons: [{ label: { kind: 'TEXT', text: 'نتیجه' }, data: 'wl:m', row: 0 }],
  } as const;

  it('uploads bytes as one named part, with the caption and keyboard as JSON', async () => {
    const request = answered();
    const sent = await messenger('در حال چرخش').editMedia(scope, {
      ...message,
      source: {
        kind: 'BYTES',
        bytes: Buffer.from('synthetic-movie'),
        fileName: 'wheel.mp4',
        mimeType: 'video/mp4',
      },
    });
    expect(sent).toMatchObject({ outcome: 'DELIVERED', file: { fileId: 'f' } });
    const [url, options] = request.mock.calls[0] ?? [];
    expect(url).toBe('https://telegram.invalid/bottest-token/editMessageMedia');
    const body = Buffer.from(options?.body as Uint8Array).toString('utf8');
    expect(body).toContain('name="file"; filename="wheel.mp4"');
    expect(body).toContain('"type":"animation","media":"attach://file","caption":"در حال چرخش"');
    expect(body).toContain('"callback_data":"wl:m"');
    expect(body).toContain('synthetic-movie');
  });

  it('names a file Telegram holds in a JSON body', async () => {
    const request = answered();
    await messenger('متن').editMedia(scope, {
      ...message,
      kind: 'PHOTO',
      source: { kind: 'FILE_ID', fileId: 'held' },
    });
    expect(JSON.parse(String(request.mock.calls[0]?.[1]?.body))).toEqual({
      chat_id: '10',
      message_id: 7,
      media: { type: 'photo', media: 'held', caption: 'متن' },
      reply_markup: { inline_keyboard: [[{ text: 'نتیجه', callback_data: 'wl:m' }]] },
    });
  });

  it('refuses a caption over the bound without asking Telegram, and sends an animation as one', async () => {
    const request = answered();
    expect(
      await messenger('ب'.repeat(TELEGRAM_CAPTION_MAX + 1)).editMedia(scope, {
        ...message,
        source: { kind: 'FILE_ID', fileId: 'held' },
      }),
    ).toEqual({ outcome: 'REFUSED', reason: 'CAPTION_OVER_BOUND' });
    expect(request).not.toHaveBeenCalled();
    await messenger('متن').sendFile(scope, {
      chatId: '10',
      botInstanceId,
      kind: 'ANIMATION',
      source: { kind: 'FILE_ID', fileId: 'held' },
    });
    expect(String(request.mock.calls[0]?.[0])).toMatch(/\/sendAnimation$/u);
    expect(JSON.parse(String(request.mock.calls[0]?.[1]?.body))).toMatchObject({
      animation: 'held',
    });
  });
});

describe('the shipped wheel pictures', () => {
  it('are what they claim to be, and small', () => {
    const movie = Buffer.from(DEFAULT_WHEEL_SPIN_MP4, 'base64');
    expect(movie.subarray(4, 8).toString('latin1')).toBe('ftyp');
    expect(movie.byteLength).toBeLessThan(100_000);
    // Silent: Telegram shows an H.264 file without a sound track as an animation.
    expect(movie.includes('mp4a')).toBe(false);
    const still = Buffer.from(DEFAULT_WHEEL_STILL_JPEG, 'base64');
    expect([...still.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
  });
});

describe('waiting reveals', () => {
  it('fires once, never after a cancel, and does not hold the process open', async () => {
    vi.useFakeTimers();
    const reveals = new WheelReveals();
    const shown = vi.fn(async () => undefined);
    expect(reveals.begin('a')).toBe(true);
    expect(reveals.has('a')).toBe(true);
    reveals.schedule('a', 2_500, shown);
    await vi.advanceTimersByTimeAsync(2_499);
    expect(shown).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(shown).toHaveBeenCalledOnce();
    expect(reveals.has('a')).toBe(false);
    reveals.schedule('b', 2_500, shown);
    reveals.cancel('b');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(shown).toHaveBeenCalledOnce();
  });

  it('shows the result directly rather than queueing without a bound', () => {
    const reveals = new WheelReveals();
    for (let index = 0; index < 1_000; index += 1) reveals.begin(String(index));
    expect(reveals.begin('one more')).toBe(false);
  });
});

describe('wheel callbacks', () => {
  it('round-trips every action inside Telegram’s 64 bytes and keeps the old ones readable', () => {
    const page = 7;
    const actions: WheelAction[] = [true, false].flatMap((test) => [
      { test, action: 'MENU', odds: false },
      { test, action: 'MENU', odds: true },
      { test, action: 'MENU', odds: true, page },
      { test, action: 'SPIN', version: 2_147_483_647, token: id },
      { test, action: 'AWARD', awardId: id },
      { test, action: 'CHOOSE', awardId: id, page: 1_000_000 },
      { test, action: 'LEAVE', awardId: id },
      { test, action: 'FORFEIT', awardId: id },
      { test, action: 'PICK', awardId: id, serviceId: id },
      { test, action: 'SELECT', awardId: id, serviceId: id },
    ]);
    for (const action of actions) {
      const data = wheelCallbackData(action);
      expect(Buffer.byteLength(data)).toBeLessThanOrEqual(64);
      expect(parseWheelCallback(data)).toEqual(action);
    }
    const entering: WheelAction = { test: true, action: 'MENU', odds: false, entering: true };
    expect(parseWheelCallback(wheelCallbackData(entering))).toEqual(entering);
    // «جوایز من», «تاریخچه» and «بعداً انتخاب می‌کنم» of messages already in a chat.
    for (const old of ['wl:h:0', 'wl:h:3', 'wl:n:0']) {
      expect(parseWheelCallback(old)).toEqual({ test: false, action: 'MENU', odds: false });
    }
    expect(parseWheelCallback('wl:o')).toEqual({ test: false, action: 'MENU', odds: true });
    for (const wrong of [
      'wl:o:-1',
      'wl:o:1:2',
      'wl:m:1',
      'wl:n',
      'wl:i',
      'wl:f',
      'wl:b:x',
      'wl:p:x:y',
      'wl:z',
    ]) {
      expect(parseWheelCallback(wrong)).toBeNull();
    }
  });
});

describe('which message the wheel may change', () => {
  const update = (patch: Record<string, unknown>, data: (string | undefined)[] = ['wl:m']) => ({
    callback_query: {
      message: {
        message_id: 5,
        date: 1,
        chat: { id: 10, type: 'private' },
        reply_markup: {
          inline_keyboard: [data.map((callback_data) => ({ text: 'x', callback_data }))],
        },
        ...patch,
      },
    },
  });
  it('is its own, still editable, private one', () => {
    expect(wheelMessageOf(update({}))).toEqual({ chatId: '10', messageId: 5, media: false });
    expect(wheelMessageOf(update({ animation: { file_id: 'x' } }))?.media).toBe(true);
    expect(wheelMessageOf(update({}, ['wl:m', 'other:1']))).toBeNull();
    expect(wheelMessageOf(update({}, ['wl:m', undefined]))).toBeNull();
    expect(wheelMessageOf(update({ reply_markup: undefined }))).toBeNull();
    expect(wheelMessageOf(update({ date: 0 }))).toBeNull();
    expect(wheelMessageOf(update({ message_id: 'x' }))).toBeNull();
    expect(wheelMessageOf(update({ chat: { id: -10, type: 'group' } }))).toBeNull();
    expect(wheelMessageOf({ message: { text: '/wheel' } })).toBeNull();
  });
});
