import { afterEach, describe, expect, it, vi } from 'vitest';
import { asId, type TenantContext } from '@nexa/contracts';
import {
  markOperationsIcons,
  TelegramOutboundAppearance,
} from '../../apps/api/src/modules/commerce/messaging/infrastructure/telegram-outbound-appearance';
import {
  telegramButtonMarkup,
  telegramExistingCustomEmoji,
  textMessageBody,
  withoutButtonIcons,
} from '../../apps/api/src/infrastructure/telegram/send-message';

const scope: TenantContext = {
  tenantId: asId<'TenantId'>('synthetic-tenant'),
  botInstanceId: null,
};
const botId = asId<'BotInstanceId'>('synthetic-bot');
const decoration = {
  customEmoji: new Map([['success', '1234567890123456789']] as const),
  eligible: true,
};

afterEach(() => vi.unstubAllGlobals());

describe('Telegram outbound appearance', () => {
  it('replaces an existing leading glyph and falls back after a definitive emoji refusal', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ok: false,
            error_code: 400,
            description: 'Bad Request: CUSTOM_EMOJI_INVALID',
          }),
          { status: 400 },
        ),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, result: { message_id: 1 } })));
    vi.stubGlobal('fetch', fetch);
    const log = { debug: vi.fn(), warn: vi.fn() };
    const appearance = new TelegramOutboundAppearance(
      { decorationFor: async () => decoration },
      log,
    );
    const configured = await appearance.decorationFor(scope, botId, 'OPERATIONS');
    const input = markOperationsIcons('✅ پرداخت شد', configured);
    const result = await appearance.send(
      'OPERATIONS',
      botId,
      input,
      'PLAIN_TEXT',
      configured,
      (text) => ({
        token: 'TOKEN',
        timeoutMs: 1000,
        apiBaseUrl: 'https://telegram.example.test',
        body: textMessageBody({
          chatId: '42',
          text: text.text,
          html: false,
          entities: text.entities,
        }),
      }),
    );
    expect(result.outcome).toBe('SUCCEEDED');
    expect(fetch).toHaveBeenCalledTimes(2);
    const bodies = fetch.mock.calls.map(([, request]) => JSON.parse(request.body as string));
    expect(bodies[0]).toMatchObject({
      text: '✅ پرداخت شد',
      entities: [
        { type: 'custom_emoji', offset: 0, length: 1, custom_emoji_id: '1234567890123456789' },
      ],
    });
    expect(bodies[1]).toMatchObject({ text: '✅ پرداخت شد' });
    expect(bodies[1]).not.toHaveProperty('entities');
    expect(log.warn).toHaveBeenCalledOnce();
  });

  it('asks Telegram to validate the actual ID strings and distinguishes absent from unreadable', async () => {
    const ids = ['1234567890123456789', '2234567890123456789'];
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ok: true,
            result: [{ type: 'custom_emoji', custom_emoji_id: ids[0] }],
          }),
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ok: true,
            result: { unknown: 'schema' },
          }),
        ),
      );
    vi.stubGlobal('fetch', fetch);
    const base = { token: 'TOKEN', timeoutMs: 1000, apiBaseUrl: 'https://telegram.example.test' };
    expect(await telegramExistingCustomEmoji(base, ids)).toEqual(new Set([ids[0]]));
    expect(await telegramExistingCustomEmoji(base, ids)).toBeNull();
    expect(String(fetch.mock.calls[0]?.[0]).endsWith('/getCustomEmojiStickers')).toBe(true);
    expect(JSON.parse(fetch.mock.calls[0]?.[1].body as string)).toEqual({ custom_emoji_ids: ids });
  });

  it('restores a replaced Unicode prefix without changing style, callback or row', () => {
    const buttons = [
      {
        text: 'تأیید',
        fallbackText: '✅ تأیید',
        style: 'success' as const,
        row: 1,
        data: 'confirm:1',
        iconCustomEmojiId: '1234567890123456789',
      },
    ];
    expect(telegramButtonMarkup(buttons)).toEqual([
      [
        {
          text: 'تأیید',
          style: 'success',
          callback_data: 'confirm:1',
          icon_custom_emoji_id: '1234567890123456789',
        },
      ],
    ]);
    expect(telegramButtonMarkup(withoutButtonIcons(buttons))).toEqual([
      [
        {
          text: '✅ تأیید',
          style: 'success',
          callback_data: 'confirm:1',
        },
      ],
    ]);
  });
});
