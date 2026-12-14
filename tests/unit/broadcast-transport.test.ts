import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { money, type TenantContext } from '@nexa/contracts';
import { broadcastBodyIssues } from '../../apps/api/src/modules/commerce/broadcasts/application/broadcast.service';
import {
  broadcastTelegramButton,
  classify,
  classifyPin,
  TelegramBroadcastTransport,
} from '../../apps/api/src/modules/commerce/broadcasts/infrastructure/telegram-broadcast.transport';

import { TelegramOutboundAppearance } from '../../apps/api/src/modules/commerce/messaging/infrastructure/telegram-outbound-appearance';

/**
 * The broadcast transport (round N): the operator's RAW body rendered against the explicit
 * placeholder catalogue, wrapped in the tenant's template, and Telegram's answers kept apart
 * — a 429 is not an unknown outcome, a blocked chat is not a refusal, a dead token is the bot.
 */

const scope = {
  tenantId: '01900000-0000-7000-8000-000000000001',
  botInstanceId: null,
} as never as TenantContext;

describe('classify', () => {
  it('keeps the four outcomes apart', () => {
    expect(
      classify({ outcome: 'SUCCEEDED', messageId: 1, file: { fileId: 'F', fileUniqueId: 'U' } }),
    ).toEqual({
      outcome: 'SENT',
      fileId: 'F',
      // Round N close: the delivered message's id, kept for the pin.
      messageId: 1,
    });
    expect(
      classify({
        outcome: 'FAILED_RETRYABLE',
        errorCode: 'telegram.rate_limited',
        errorMessage: 'Too Many Requests',
        retryAfterMs: 7000,
      }),
    ).toEqual({ outcome: 'RATE_LIMITED', retryAfterMs: 7000 });
    // A 429 without retry_after is still a rate limit, never an unknown outcome.
    expect(
      classify({
        outcome: 'FAILED_RETRYABLE',
        errorCode: 'telegram.rate_limited',
        errorMessage: 'x',
      }),
    ).toEqual({ outcome: 'RATE_LIMITED' });
    expect(
      classify({
        outcome: 'FAILED_RETRYABLE',
        errorCode: 'telegram.server_error.502',
        errorMessage: 'x',
      }),
    ).toEqual({ outcome: 'UNKNOWN', errorCode: 'telegram.server_error.502' });
    expect(
      classify({
        outcome: 'FAILED_PERMANENT',
        errorCode: 'telegram.rejected.403',
        errorMessage: 'Forbidden: bot was blocked by the user',
      }),
    ).toEqual({ outcome: 'UNREACHABLE', errorCode: 'telegram.rejected.403' });
    expect(
      classify({
        outcome: 'FAILED_PERMANENT',
        errorCode: 'telegram.rejected.400',
        errorMessage: 'Bad Request: chat not found',
      }),
    ).toEqual({ outcome: 'UNREACHABLE', errorCode: 'telegram.rejected.400' });
    expect(
      classify({
        outcome: 'FAILED_PERMANENT',
        errorCode: 'telegram.rejected.400',
        errorMessage: 'Bad Request: wrong file identifier',
      }),
    ).toEqual({ outcome: 'REFUSED', errorCode: 'telegram.rejected.400' });
    expect(
      classify({
        outcome: 'FAILED_PERMANENT',
        errorCode: 'telegram.rejected.401',
        errorMessage: 'x',
      }),
    ).toEqual({ outcome: 'BOT_UNAVAILABLE', errorCode: 'telegram.rejected.401' });
  });
});

describe('classify on a forward or copy (D2-F1)', () => {
  const failed = (errorCode: string, errorMessage: string) =>
    ({ outcome: 'FAILED_PERMANENT', errorCode, errorMessage }) as const;

  it('does not call a recipient unreachable for an answer that may name the source chat', () => {
    for (const message of ['Bad Request: chat not found', 'Bad Request: PEER_ID_INVALID']) {
      // A refusal: FAILED, per bot, re-queueable once the bot can reach the source.
      expect(classify(failed('telegram.rejected.400', message), { sourced: true })).toEqual({
        outcome: 'REFUSED',
        errorCode: 'telegram.rejected.400',
      });
      // A composed message names one chat: the same answer is the recipient's.
      expect(classify(failed('telegram.rejected.400', message), { sourced: false })).toEqual({
        outcome: 'UNREACHABLE',
        errorCode: 'telegram.rejected.400',
      });
    }
  });

  it.each([
    'Forbidden: bot is not a member of the channel chat',
    'Forbidden: bot was kicked from the channel chat',
    'Forbidden: not enough rights to access the source',
    'Forbidden',
  ])('keeps a sourced 403 reviewable when the recipient is not identified (%s)', (message) => {
    expect(classify(failed('telegram.rejected.403', message), { sourced: true })).toEqual({
      outcome: 'REFUSED',
      errorCode: 'telegram.rejected.403',
    });
  });

  it('keeps the answers that can only be about the recipient unreachable', () => {
    for (const [code, message] of [
      ['telegram.rejected.403', 'Forbidden: bot was blocked by the user'],
      ['telegram.rejected.403', 'Forbidden: user is deactivated'],
      ['telegram.rejected.403', "Forbidden: bot can't initiate conversation with a user"],
    ] as const) {
      expect(classify(failed(code, message), { sourced: true })).toEqual({
        outcome: 'UNREACHABLE',
        errorCode: code,
      });
    }
    // And a bot that cannot authenticate is still the bot, sourced or not.
    expect(classify(failed('telegram.rejected.401', 'Unauthorized'), { sourced: true })).toEqual({
      outcome: 'BOT_UNAVAILABLE',
      errorCode: 'telegram.rejected.401',
    });
  });
});

describe('TelegramBroadcastTransport', () => {
  it('keeps the selected colour and restores the saved fallback without an icon', () => {
    const customEmojiId = '4996984691283199142';
    const button = {
      label: 'ادامه',
      action: 'CATALOG' as const,
      customEmojiId,
      customEmojiFallback: '⚡️',
      style: 'success' as const,
    };
    expect(broadcastTelegramButton(button, { customEmoji: new Map(), eligible: true })).toEqual({
      text: 'ادامه',
      data: 'bc:CATALOG',
      iconCustomEmojiId: customEmojiId,
      fallbackText: '⚡️ ادامه',
      style: 'success',
    });
    expect(broadcastTelegramButton(button)).toEqual({
      text: '⚡️ ادامه',
      data: 'bc:CATALOG',
      style: 'success',
    });
  });

  it('validates raw text and caption emoji while rejecting malformed markers', () => {
    for (const kind of ['TEXT', 'VIDEO'] as const) {
      expect(broadcastBodyIssues(kind, '🎁 سلام {icon:1234567890123456789:✅}')).toEqual([]);
      expect(broadcastBodyIssues(kind, 'سلام {icon:not-an-id:✅}')).toEqual([
        'UNKNOWN_ICON:icon:not-an-id:✅',
      ]);
    }
  });

  it('gates direct URL and callback icons on the sending bot’s keyboard capability', () => {
    const customEmojiId = '1234567890123456789';
    const buttons = [
      { label: 'سایت', url: 'https://example.test', customEmojiId },
      { label: 'ادامه', action: 'CATALOG' as const, customEmojiId },
    ];
    const eligible = { customEmoji: new Map(), eligible: true };
    const noKeyboard = { ...eligible, keyboard: { customEmoji: new Map(), eligible: false } };
    expect(buttons.map((button) => broadcastTelegramButton(button, eligible))).toEqual([
      {
        text: 'سایت',
        url: 'https://example.test',
        iconCustomEmojiId: customEmojiId,
        fallbackText: 'سایت',
      },
      {
        text: 'ادامه',
        data: 'bc:CATALOG',
        iconCustomEmojiId: customEmojiId,
        fallbackText: 'ادامه',
      },
    ]);
    expect(buttons.map((button) => broadcastTelegramButton(button, noKeyboard))).toEqual([
      { text: 'سایت', url: 'https://example.test' },
      { text: 'ادامه', data: 'bc:CATALOG' },
    ]);
  });
  let server: Server;
  let base: string;
  /** When set, the fake Bot API answers 400 with this description. */
  let refuseWith: string | null = null;
  let refuseRichOnly = false;
  let refuseButtonIconOnly = false;
  const received: { path: string; contentType: string; body: string }[] = [];

  beforeAll(async () => {
    server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        received.push({
          path: request.url ?? '',
          contentType: String(request.headers['content-type'] ?? ''),
          body,
        });
        response.setHeader('content-type', 'application/json');
        if (
          refuseWith !== null &&
          (!refuseRichOnly || (request.url ?? '').endsWith('/sendRichMessage')) &&
          (!refuseButtonIconOnly || body.includes('icon_custom_emoji_id'))
        ) {
          response.statusCode = 400;
          response.end(JSON.stringify({ ok: false, error_code: 400, description: refuseWith }));
          return;
        }
        response.end(
          JSON.stringify({
            ok: true,
            result: { message_id: 9, video: { file_id: 'VID', file_unique_id: 'VU' } },
          }),
        );
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const transport = () =>
    new TelegramBroadcastTransport(
      // The tenant's wrapper: a header around the operator's own text.
      { render: async (_scope, _key, values) => `📣\n${String(values.message)}` },
      { tokenForBotInstance: async () => 'TOKEN' },
      base,
      2_000,
    );

  it('sends an eligible broadcast marker as UTF-16 text and caption entities', async () => {
    received.length = 0;
    const appearance = new TelegramOutboundAppearance(
      {
        decorationFor: async () => ({
          customEmoji: new Map([['success', '1234567890123456789']]),
          eligible: true,
        }),
      },
      { debug: () => undefined, warn: () => undefined },
    );
    const t = new TelegramBroadcastTransport(
      { render: async () => '' },
      { tokenForBotInstance: async () => 'TOKEN' },
      base,
      2_000,
      undefined,
      undefined,
      undefined,
      appearance,
    );
    for (const kind of ['TEXT', 'VIDEO'] as const) {
      const outcome = await t.deliver(scope, {
        chatId: '42',
        botInstanceId: 'bot',
        rendered: {
          contentKind: kind,
          text: '🎁 سلام {icon:success} {icon:9876543210987654321:🧪}',
          buttons: [{ label: '✅ ادامه', action: 'CATALOG', appearanceSlot: 'success' }],
          source: null,
        },
        media: kind === 'TEXT' ? null : { kind: 'FILE_ID', fileId: 'VID' },
      });
      expect(outcome.outcome).toBe('SENT');
    }
    const entity = {
      type: 'custom_emoji',
      offset: '🎁 سلام '.length,
      length: '✅'.length,
      custom_emoji_id: '1234567890123456789',
    };
    const direct = {
      type: 'custom_emoji',
      offset: '🎁 سلام ✅ '.length,
      length: '🧪'.length,
      custom_emoji_id: '9876543210987654321',
    };
    const replyMarkup = {
      inline_keyboard: [
        [
          {
            text: 'ادامه',
            callback_data: 'bc:CATALOG',
            icon_custom_emoji_id: '1234567890123456789',
          },
        ],
      ],
    };
    expect(JSON.parse(received[0]?.body ?? '{}')).toMatchObject({
      text: '🎁 سلام ✅ 🧪',
      entities: [entity, direct],
      reply_markup: replyMarkup,
    });
    expect(JSON.parse(received[1]?.body ?? '{}')).toMatchObject({
      caption: '🎁 سلام ✅ 🧪',
      caption_entities: [entity, direct],
      reply_markup: replyMarkup,
    });
    expect(JSON.parse(received[1]?.body ?? '{}')).not.toHaveProperty('parse_mode');

    received.length = 0;
    refuseWith = 'Bad Request: CUSTOM_EMOJI_ID_INVALID';
    refuseButtonIconOnly = true;
    try {
      const copied = await t.deliver(scope, {
        chatId: '42',
        botInstanceId: 'bot',
        rendered: {
          contentKind: 'COPY',
          text: '',
          buttons: [{ label: 'سایت', url: 'https://example.test', appearanceSlot: 'success' }],
          source: { chatId: '@source', messageId: 7 },
        },
        media: null,
      });
      expect(copied.outcome).toBe('SENT');
      expect(received.map((call) => call.path)).toEqual([
        '/botTOKEN/copyMessage',
        '/botTOKEN/copyMessage',
      ]);
      expect(JSON.parse(received[1]?.body ?? '{}')).toMatchObject({
        from_chat_id: '@source',
        message_id: 7,
        reply_markup: { inline_keyboard: [[{ text: '✅ سایت', url: 'https://example.test' }]] },
      });
      expect(received[1]?.body).not.toContain('icon_custom_emoji_id');
    } finally {
      refuseWith = null;
      refuseButtonIconOnly = false;
    }
  });

  it('renders the catalogue placeholders for the recipient, drops what is absent, and wraps it', async () => {
    const result = await transport().render(scope, {
      contentKind: 'TEXT',
      body: 'سلام {firstName}\nموجودی: {walletBalance}\n@{username}',
      facts: { firstName: 'Sara', username: null, walletBalance: money(125_000n, 'IRT') },
      buttons: [],
      source: null,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rendered.text.startsWith('📣\nسلام Sara\n')).toBe(true);
    expect(result.rendered.text).not.toContain('{username}');
    expect(result.rendered.text).not.toContain('{walletBalance}');
  });

  it('refuses a caption Telegram would refuse, before any request', async () => {
    const result = await transport().render(scope, {
      contentKind: 'PHOTO',
      body: 'x'.repeat(1100),
      facts: { firstName: null, username: null, walletBalance: null },
      buttons: [],
      source: null,
    });
    expect(result).toEqual({ ok: false, errorCode: 'broadcast.caption_over_bound' });
  });

  it('sends a text with URL buttons, a video by file_id and a video by upload', async () => {
    received.length = 0;
    const t = transport();
    const text = await t.deliver(scope, {
      chatId: '42',
      botInstanceId: 'bot',
      rendered: {
        contentKind: 'TEXT',
        text: 'hi',
        buttons: [{ label: 'Go', url: 'https://example.test' }],
        source: null,
      },
      media: null,
    });
    expect(text.outcome).toBe('SENT');
    expect(received[0]?.path).toBe('/botTOKEN/sendMessage');
    expect(JSON.parse(received[0]?.body ?? '{}')).toMatchObject({
      chat_id: '42',
      text: 'hi',
      reply_markup: { inline_keyboard: [[{ text: 'Go', url: 'https://example.test' }]] },
    });
    expect(JSON.parse(received[0]?.body ?? '{}')).not.toHaveProperty('parse_mode');

    await t.deliver(scope, {
      chatId: '42',
      botInstanceId: 'bot',
      rendered: { contentKind: 'VIDEO', text: 'cap', buttons: [], source: null },
      media: { kind: 'FILE_ID', fileId: 'VID' },
    });
    expect(received[1]?.path).toBe('/botTOKEN/sendVideo');
    expect(JSON.parse(received[1]?.body ?? '{}')).toMatchObject({ video: 'VID', caption: 'cap' });

    const upload = await t.deliver(scope, {
      chatId: '42',
      botInstanceId: 'bot',
      rendered: { contentKind: 'VIDEO', text: '', buttons: [], source: null },
      media: {
        kind: 'BYTES',
        bytes: new Uint8Array([0, 0, 0, 0, 0x66, 0x74, 0x79, 0x70]),
        fileName: 'v.mp4',
        mimeType: 'video/mp4',
      },
    });
    expect(received[2]?.contentType).toContain('multipart/form-data');
    expect(received[2]?.body).toContain('name="video"; filename="v.mp4"');
    // The handle Telegram gave the uploaded video is what later recipients are sent.
    expect(upload).toEqual({ outcome: 'SENT', fileId: 'VID', messageId: 9 });
  });

  /**
   * R5C-2 B2/B3. A broadcast TEXT with «دکمه‌های داخل پیام» on goes through the shared rich
   * blocks — its buttons inside the message and a hand-written table as a table block — and
   * with it off (or unreadable) it is the ordinary message with the table as plain lines.
   * MUTATION: sending the ordinary body whatever the switch says fails the rich test;
   * dropping `plainTableText` from the ordinary body fails the fallback test.
   */
  describe('R5C-2: tables and buttons inside the bubble', () => {
    const TABLE_TEXT = '📣\n| سرویس | قیمت |\n| --- | --- |\n| طلایی | ۲۵۰ |';
    const textRequest = {
      chatId: '42',
      botInstanceId: 'bot',
      rendered: {
        contentKind: 'TEXT' as const,
        text: TABLE_TEXT,
        buttons: [{ label: 'Go', url: 'https://example.test' }],
        source: null,
      },
      media: null,
    };
    const withRich = (
      mode: () => Promise<{ enabled: boolean; premiumEmoji: boolean }>,
      appearance?: TelegramOutboundAppearance,
    ) =>
      new TelegramBroadcastTransport(
        { render: async (_scope, _key, values) => `📣\n${String(values.message)}` },
        { tokenForBotInstance: async () => 'TOKEN' },
        base,
        2_000,
        undefined,
        { modeFor: mode, now: () => new Date('2026-10-21T12:00:00Z') },
        undefined,
        appearance,
      );

    it('on: one sendRichMessage with the table block and the buttons inside it', async () => {
      received.length = 0;
      const result = await withRich(async () => ({ enabled: true, premiumEmoji: false })).deliver(
        scope,
        textRequest,
      );
      expect(result.outcome).toBe('SENT');
      expect(received).toHaveLength(1);
      expect(received[0]?.path).toBe('/botTOKEN/sendRichMessage');
      const body = JSON.parse(received[0]?.body ?? '{}') as {
        rich_message: { blocks: { type: string; buttons?: unknown[] }[]; is_rtl: boolean };
      };
      expect(body.rich_message.is_rtl).toBe(true);
      expect(body.rich_message.blocks.map((block) => block.type)).toEqual([
        'paragraph',
        'table',
        'buttons',
      ]);
      expect(body).not.toHaveProperty('reply_markup');
      expect(body.rich_message.blocks[2]?.buttons).toEqual([
        { text: 'Go', url: 'https://example.test' },
      ]);
    });

    it('keeps configured buttons in the rich bubble while rich custom emoji is disabled', async () => {
      received.length = 0;
      const appearance = new TelegramOutboundAppearance(
        {
          decorationFor: async () => ({
            customEmoji: new Map([['success', '1234567890123456789']]),
            eligible: true,
          }),
        },
        { debug: () => undefined, warn: () => undefined },
      );
      const t = withRich(async () => ({ enabled: true, premiumEmoji: false }), appearance);
      const result = await t.deliver(scope, {
        ...textRequest,
        rendered: {
          ...textRequest.rendered,
          buttons: [
            {
              label: '✅ Go',
              url: 'https://example.test',
              appearanceSlot: 'success',
            },
          ],
        },
      });
      expect(result.outcome).toBe('SENT');
      expect(received).toHaveLength(1);
      expect(received[0]?.path).toBe('/botTOKEN/sendRichMessage');
      const body = JSON.parse(received[0]?.body ?? '{}');
      expect(body.rich_message.blocks.at(-1)).toMatchObject({
        type: 'buttons',
        buttons: [{ text: '✅ Go', url: 'https://example.test' }],
      });
      expect(body).not.toHaveProperty('reply_markup');
    });

    it('off, or unreadable: the ordinary message, the table as plain lines', async () => {
      for (const mode of [
        async () => ({ enabled: false, premiumEmoji: false }),
        async (): Promise<{ enabled: boolean; premiumEmoji: boolean }> => {
          throw new Error('flags unreadable');
        },
      ]) {
        received.length = 0;
        await withRich(mode).deliver(scope, textRequest);
        expect(received[0]?.path).toBe('/botTOKEN/sendMessage');
        const body = JSON.parse(received[0]?.body ?? '{}') as { text: string };
        expect(body.text).toBe('📣\nسرویس | قیمت\nطلایی | ۲۵۰');
        expect(body).toHaveProperty('reply_markup');
      }
    });

    it('a refused rich broadcast that the ordinary resend delivers is recorded like a refused screen', async () => {
      received.length = 0;
      const recorded: { code: string; dedupeKey?: string; context?: unknown; sent: number }[] = [];
      const t = new TelegramBroadcastTransport(
        { render: async (_scope, _key, values) => `📣\n${String(values.message)}` },
        { tokenForBotInstance: async () => 'TOKEN' },
        base,
        2_000,
        undefined,
        {
          modeFor: async () => ({ enabled: true, premiumEmoji: false }),
          now: () => new Date('2026-10-21T12:00:00Z'),
        },
        {
          record: async (
            _scope: unknown,
            event: { code: string; dedupeKey?: string; context?: unknown },
          ) => {
            recorded.push({ ...event, sent: received.length });
            return {} as never;
          },
        } as never,
      );
      refuseWith = 'Bad Request: rich_message is invalid';
      refuseRichOnly = true;
      let result;
      try {
        result = await t.deliver(scope, textRequest);
      } finally {
        refuseWith = null;
        refuseRichOnly = false;
      }
      expect(result.outcome).toBe('SENT');
      expect(recorded).toHaveLength(1);
      expect(recorded[0]?.code).toBe('telegram.rich_message_refused');
      expect(recorded[0]?.dedupeKey).toContain('telegram.rich_message_refused:bot');
      expect(recorded[0]?.context).toMatchObject({
        botInstanceId: 'bot',
        errorCode: 'telegram.rejected.400',
      });
      // Recorded BEFORE the ordinary resend: only the rich request had been sent.
      expect(recorded[0]?.sent).toBe(1);
      expect(received).toHaveLength(2);
    });

    it('a 400 on the rich request is resent once the ordinary way', async () => {
      received.length = 0;
      refuseWith = 'Bad Request: rich_message is invalid';
      try {
        await withRich(async () => ({ enabled: true, premiumEmoji: false })).deliver(
          scope,
          textRequest,
        );
      } finally {
        refuseWith = null;
      }
      expect(received.map((one) => one.path)).toEqual([
        '/botTOKEN/sendRichMessage',
        '/botTOKEN/sendMessage',
      ]);
    });
  });

  /*
   * Round N close (§C): the Bot API 10.3 shapes. `forwardMessage(chat_id, from_chat_id,
   * message_id)` takes no `reply_markup`; `copyMessage` takes the same three and an inline
   * keyboard; `pinChatMessage(chat_id, message_id, disable_notification)`.
   */
  it('D2-F1: a "chat not found" on a copy is a refusal, on a text it is the recipient', async () => {
    const t = transport();
    refuseWith = 'Bad Request: chat not found';
    try {
      const copied = await t.deliver(scope, {
        chatId: '42',
        botInstanceId: 'bot',
        rendered: {
          contentKind: 'COPY',
          text: '',
          buttons: [],
          source: { chatId: '-1001234567890', messageId: 42 },
        },
        media: null,
      });
      expect(copied).toEqual({ outcome: 'REFUSED', errorCode: 'telegram.rejected.400' });
      const text = await t.deliver(scope, {
        chatId: '42',
        botInstanceId: 'bot',
        rendered: { contentKind: 'TEXT', text: 'سلام', buttons: [], source: null },
        media: null,
      });
      expect(text).toEqual({ outcome: 'UNREACHABLE', errorCode: 'telegram.rejected.400' });
    } finally {
      refuseWith = null;
    }
  });

  it('forwards and copies a source message by chat id and message id, and pins by message id', async () => {
    received.length = 0;
    const t = transport();
    const source = { chatId: '-1001234567890', messageId: 42 };
    const forwarded = await t.deliver(scope, {
      chatId: '42',
      botInstanceId: 'bot',
      rendered: { contentKind: 'FORWARD', text: '', buttons: [], source },
      media: null,
    });
    expect(forwarded).toEqual({ outcome: 'SENT', fileId: 'VID', messageId: 9 });
    expect(received[0]?.path).toBe('/botTOKEN/forwardMessage');
    expect(JSON.parse(received[0]?.body ?? '{}')).toEqual({
      chat_id: '42',
      from_chat_id: '-1001234567890',
      message_id: 42,
    });

    await t.deliver(scope, {
      chatId: '42',
      botInstanceId: 'bot',
      rendered: {
        contentKind: 'COPY',
        text: '',
        buttons: [{ label: 'Go', url: 'https://example.test' }],
        source,
      },
      media: null,
    });
    expect(received[1]?.path).toBe('/botTOKEN/copyMessage');
    expect(JSON.parse(received[1]?.body ?? '{}')).toEqual({
      chat_id: '42',
      from_chat_id: '-1001234567890',
      message_id: 42,
      reply_markup: { inline_keyboard: [[{ text: 'Go', url: 'https://example.test' }]] },
    });

    const pinned = await t.pin(scope, { chatId: '42', botInstanceId: 'bot', messageId: 9 });
    expect(pinned).toEqual({ outcome: 'PINNED' });
    expect(received[2]?.path).toBe('/botTOKEN/pinChatMessage');
    expect(JSON.parse(received[2]?.body ?? '{}')).toEqual({
      chat_id: '42',
      message_id: 9,
      disable_notification: true,
    });

    // Rendering a sourced kind renders nothing and refuses buttons on a FORWARD.
    const facts = { firstName: null, username: null, walletBalance: null };
    expect(
      await t.render(scope, {
        contentKind: 'FORWARD',
        body: '',
        facts,
        buttons: [{ label: 'x', url: 'https://example.test' }],
        source,
      }),
    ).toEqual({ ok: false, errorCode: 'broadcast.source_content_invalid' });
    expect(
      await t.render(scope, { contentKind: 'COPY', body: '', facts, buttons: [], source }),
    ).toEqual({ ok: true, rendered: { contentKind: 'COPY', text: '', buttons: [], source } });
    expect(
      await t.render(scope, { contentKind: 'COPY', body: '', facts, buttons: [], source: null }),
    ).toEqual({ ok: false, errorCode: 'broadcast.source_required' });
  });

  it('keeps a pin’s three outcomes apart, and a rate-limited pin is that attempt’s failure', () => {
    expect(classifyPin({ outcome: 'SUCCEEDED', messageId: null })).toEqual({ outcome: 'PINNED' });
    expect(
      classifyPin({
        outcome: 'FAILED_RETRYABLE',
        errorCode: 'telegram.server_error.502',
        errorMessage: 'x',
      }),
    ).toEqual({ outcome: 'UNKNOWN', errorCode: 'telegram.server_error.502' });
    // One attempt only: a 429 does not hold the bot and is never retried.
    expect(
      classifyPin({
        outcome: 'FAILED_RETRYABLE',
        errorCode: 'telegram.rate_limited',
        errorMessage: 'x',
        retryAfterMs: 5000,
      }),
    ).toEqual({ outcome: 'FAILED', errorCode: 'telegram.rate_limited' });
    expect(
      classifyPin({
        outcome: 'FAILED_PERMANENT',
        errorCode: 'telegram.rejected.400',
        errorMessage: 'Bad Request: not enough rights',
      }),
    ).toEqual({ outcome: 'FAILED', errorCode: 'telegram.rejected.400' });
  });

  it('answers BOT_UNAVAILABLE without a request when the bot has no token', async () => {
    received.length = 0;
    const t = new TelegramBroadcastTransport(
      { render: async () => 'x' },
      { tokenForBotInstance: async () => null },
      base,
      2_000,
    );
    const result = await t.deliver(scope, {
      chatId: '42',
      botInstanceId: 'bot',
      rendered: { contentKind: 'TEXT', text: 'x', buttons: [], source: null },
      media: null,
    });
    expect(result).toEqual({ outcome: 'BOT_UNAVAILABLE', errorCode: 'broadcast.no_bot' });
    expect(received).toHaveLength(0);
  });
});
