import { afterEach, describe, expect, it, vi } from 'vitest';
import { asId, type TenantContext } from '@nexa/contracts';
import { TelegramBusinessGateway } from '../../apps/api/src/modules/commerce/business-chats/infrastructure/telegram-business.gateway';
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
  it.each([400, 502])(
    'keeps Business text and its destination on a Telegram %s',
    async (status) => {
      const fetch = vi
        .fn()
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              ok: false,
              error_code: status,
              description: 'CUSTOM_EMOJI_INVALID',
            }),
            { status },
          ),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ ok: true, result: { message_id: 1 } })),
        );
      vi.stubGlobal('fetch', fetch);
      const appearance = new TelegramOutboundAppearance(
        { decorationFor: async () => decoration },
        { debug: vi.fn(), warn: vi.fn() },
      );
      const gateway = new TelegramBusinessGateway(
        { apiBaseUrl: 'https://telegram.example.test', timeoutMs: 1000 },
        appearance,
      );
      const text = '👋 {icon:success}\n✅ پاسخ شما';
      const result = await gateway.sendText(
        'synthetic-token',
        {
          businessConnectionId: 'synthetic-connection',
          chatId: '42',
          text,
          replyToMessageId: 9,
        },
        { scope, botInstanceId: botId },
      );
      expect(result.outcome).toBe(status === 400 ? 'SUCCEEDED' : 'FAILED_RETRYABLE');
      const bodies = fetch.mock.calls.map(([, request]) => JSON.parse(request.body as string));
      expect(bodies[0]).toMatchObject({
        text,
        chat_id: '42',
        business_connection_id: 'synthetic-connection',
        reply_parameters: { message_id: 9 },
        entities: [
          {
            type: 'custom_emoji',
            offset: '👋 {icon:success}\n'.length,
            length: 1,
            custom_emoji_id: '1234567890123456789',
          },
        ],
      });
      expect(bodies[0]).not.toHaveProperty('parse_mode');
      if (status === 400) {
        expect(bodies).toHaveLength(2);
        const { entities: _entities, ...plain } = bodies[0];
        expect(bodies[1]).toEqual(plain);
      } else {
        expect(bodies).toHaveLength(1);
      }
    },
  );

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

  it('splits extra configured stickers into the Telegram lookup limit', async () => {
    const ids = Array.from({ length: 500 }, (_, index) => String(10_000 + index));
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async (_input, request) => {
      const body = JSON.parse(String(request?.body)) as { custom_emoji_ids: string[] };
      return new Response(
        JSON.stringify({
          ok: true,
          result: body.custom_emoji_ids.map((custom_emoji_id) => ({ custom_emoji_id })),
        }),
      );
    });
    vi.stubGlobal('fetch', fetch);
    const base = { token: 'TOKEN', timeoutMs: 1000, apiBaseUrl: 'https://telegram.example.test' };
    expect(await telegramExistingCustomEmoji(base, [ids[0]!, ...ids])).toEqual(new Set(ids));
    const bodies = fetch.mock.calls.map(([, request]) => JSON.parse(String(request?.body)));
    expect(bodies.map(({ custom_emoji_ids }) => custom_emoji_ids.length)).toEqual([200, 200, 100]);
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
