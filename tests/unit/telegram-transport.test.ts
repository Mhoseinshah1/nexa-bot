import { afterEach, describe, expect, it, vi } from 'vitest';
import { asId } from '@nexa/contracts';
import { TelegramOutboundAppearance } from '../../apps/api/src/modules/commerce/messaging/infrastructure/telegram-outbound-appearance';
import { TelegramNotificationTransport } from '../../apps/api/src/modules/control/notifications/infrastructure/telegram-transport';
import { TelegramOpsGroup } from '../../apps/api/src/modules/control/ops-group/infrastructure/telegram-ops-group';
import type { OutboundMessage } from '../../apps/api/src/modules/control/notifications/application/ports';

/**
 * How the Telegram transport classifies what comes back.
 *
 * This is the only place in the notification path where a third party decides
 * the outcome, and the retryable/permanent split is what stops a wrong chat id
 * being retried forever — the legacy log group's sixty-identical-errors failure
 * with a scheduler in front of it.
 *
 * `fetch` is stubbed rather than mocked out of a wrapper: the thing under test
 * is the reading of a real HTTP response, so a fake response object is the
 * honest fixture.
 */
describe('the Telegram notification transport', () => {
  const tokensAskedFor: string[] = [];
  const bots = {
    activeTelegramBotForTenant: async () => ({
      id: asId<'BotInstanceId'>('synthetic-bot'),
      token: 'test-token',
    }),
    tokenForBotInstance: async (_scope: unknown, id: string) => {
      tokensAskedFor.push(id);
      return 'group-bot-token';
    },
  };
  const transport = new TelegramNotificationTransport(bots, 'https://telegram.invalid', 1000);

  const message: OutboundMessage = {
    destination: { transport: 'TELEGRAM', chatId: '-100999', topicId: null },
    text: 'hello',
    html: false,
    tenantId: '01900000-0000-7000-8000-000000000001',
  };

  const respond = (status: number, body: unknown) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: status < 400, status, json: async () => body })),
    );
  };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reports a success', async () => {
    respond(200, { ok: true });
    expect(await transport.send(message)).toEqual({ outcome: 'SUCCEEDED' });
  });

  it.each([true, false])(
    'checks private authorization again after a rejected URL (%s)',
    async (canRetry) => {
      const fetch = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ ok: false, description: 'BUTTON_URL_INVALID' }), {
            status: 400,
          }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ ok: true, result: { message_id: 1 } })),
        );
      vi.stubGlobal('fetch', fetch);
      const authorizePrivateSend = vi
        .fn<NonNullable<OutboundMessage['authorizePrivateSend']>>()
        .mockResolvedValueOnce('AUTHORIZED')
        .mockResolvedValueOnce(canRetry ? 'AUTHORIZED' : 'REVOKED');
      const result = await transport.send({
        ...message,
        destination: { transport: 'TELEGRAM', chatId: '750001', topicId: null },
        authorizePrivateSend,
        buttons: [
          { text: 'Review', data: 'test-review', row: 0 },
          { text: 'Web', url: 'https://admin.example.test', row: 1 },
        ],
      });
      expect(authorizePrivateSend).toHaveBeenCalledTimes(2);
      expect(fetch).toHaveBeenCalledTimes(canRetry ? 2 : 1);
      const bodies = fetch.mock.calls.map((call) => JSON.parse(call[1]?.body as string));
      expect(bodies.every((body) => body.protect_content === true)).toBe(true);
      if (canRetry) {
        expect(bodies[1]?.reply_markup.inline_keyboard).toEqual([
          [{ text: 'Review', callback_data: 'test-review' }],
        ]);
        expect(result.outcome).toBe('SUCCEEDED');
      } else {
        expect(result).toMatchObject({
          outcome: 'FAILED_PERMANENT',
          errorCode: 'notification.private_recipient_revoked',
        });
      }
    },
  );

  it('distinguishes a stopped tenant from a revoked private reviewer', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    vi.stubGlobal('fetch', fetch);
    expect(
      await transport.send({ ...message, authorizePrivateSend: async () => 'TENANT_INACTIVE' }),
    ).toMatchObject({
      outcome: 'FAILED_RETRYABLE',
      errorCode: 'notification.private_tenant_inactive',
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('decorates legacy messages with the same bot row that supplied their token', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response(JSON.stringify({ ok: true, result: { message_id: 1 } })));
    vi.stubGlobal('fetch', fetch);
    const decorationFor = vi.fn(async () => ({
      customEmoji: new Map([['success', '1234567890123456789']] as const),
      eligible: true,
    }));
    const appearance = new TelegramOutboundAppearance(
      { decorationFor },
      {
        debug: vi.fn(),
        warn: vi.fn(),
      },
    );
    const decorated = new TelegramNotificationTransport(
      bots,
      'https://telegram.invalid',
      1000,
      appearance,
    );
    expect(await decorated.send({ ...message, text: '✅ finished' })).toEqual({
      outcome: 'SUCCEEDED',
    });
    expect(decorationFor).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: message.tenantId }),
      'synthetic-bot',
    );
    expect(String(fetch.mock.calls[0]?.[0])).toMatch(/\/bottest-token\/sendMessage$/u);
    expect(JSON.parse(fetch.mock.calls[0]?.[1]?.body as string)).toMatchObject({
      chat_id: '-100999',
      text: '✅ finished',
      entities: [{ offset: 0, custom_emoji_id: '1234567890123456789' }],
    });
  });

  it('honours the retry_after Telegram asks for', async () => {
    // Verbatim, in preference to any back-off we would have computed: Telegram
    // knows what it wants and a number we invented would be rude or slow.
    respond(429, { ok: false, description: 'Too Many Requests', parameters: { retry_after: 12 } });
    expect(await transport.send(message)).toMatchObject({
      outcome: 'FAILED_RETRYABLE',
      errorCode: 'telegram.rate_limited',
      retryAfterMs: 12_000,
    });
  });

  it('treats a rate limit with no retry_after as retryable anyway', async () => {
    respond(429, { ok: false, description: 'Too Many Requests' });
    const result = await transport.send(message);
    expect(result.outcome).toBe('FAILED_RETRYABLE');
    expect(result).not.toHaveProperty('retryAfterMs');
  });

  it('treats a server error as retryable', async () => {
    respond(502, { ok: false, description: 'Bad Gateway' });
    expect(await transport.send(message)).toMatchObject({
      outcome: 'FAILED_RETRYABLE',
      errorCode: 'telegram.server_error.502',
    });
  });

  it('treats a rejection as permanent', async () => {
    // A bad chat id, a bot that is not a member, a malformed parse mode. None
    // of these become right by being retried.
    respond(400, { ok: false, description: 'chat not found', error_code: 400 });
    expect(await transport.send(message)).toMatchObject({
      outcome: 'FAILED_PERMANENT',
      errorCode: 'telegram.rejected.400',
      errorMessage: 'chat not found',
    });
  });

  it('treats a 200 with ok:false as a rejection', async () => {
    // Telegram answers some failures with HTTP 200 and `ok: false`. Reading
    // only the status code would record these as delivered.
    respond(200, { ok: false, description: 'message is empty', error_code: 400 });
    expect(await transport.send(message)).toMatchObject({ outcome: 'FAILED_PERMANENT' });
  });

  it('treats an accepted response it cannot read as retryable, not as a rejection', async () => {
    // Telegram accepted the request and the body did not parse — a truncated
    // response, a proxy's error page under a 200. Collapsing the parse failure
    // to `{}` sent this down the permanent-rejection branch as
    // `telegram.rejected.200`, so a message that had very likely been
    // delivered was recorded as permanently failed after one attempt.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => {
          throw new SyntaxError('Unexpected end of JSON input');
        },
      })),
    );
    expect(await transport.send(message)).toMatchObject({
      outcome: 'FAILED_RETRYABLE',
      errorCode: 'telegram.unreadable_response',
    });
  });

  it('still treats an unreadable body under a 4xx as a rejection', async () => {
    // The distinction is about what the STATUS said. A 400 whose body is
    // unreadable is still a refusal, and retrying it is the repeated-identical
    // -error pattern this module exists to avoid.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: false,
        status: 400,
        json: async () => {
          throw new SyntaxError('Unexpected end of JSON input');
        },
      })),
    );
    expect(await transport.send(message)).toMatchObject({
      outcome: 'FAILED_PERMANENT',
      errorCode: 'telegram.rejected.400',
    });
  });

  it('treats an unreachable API as retryable', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('socket hang up');
      }),
    );
    expect(await transport.send(message)).toMatchObject({
      outcome: 'FAILED_RETRYABLE',
      errorCode: 'telegram.unreachable',
    });
  });

  it('fails permanently when the tenant has no bot to send from', async () => {
    const withoutBot = new TelegramNotificationTransport(
      { activeTelegramBotForTenant: async () => null, tokenForBotInstance: async () => null },
      'https://telegram.invalid',
      1000,
    );
    expect(await withoutBot.send(message)).toMatchObject({
      outcome: 'FAILED_PERMANENT',
      errorCode: 'telegram.no_bot_configured',
    });
  });

  // WP-A4: the operations log group.
  it('sends from the bot the message names, into the topic it names', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true }),
    }));
    vi.stubGlobal('fetch', fetchMock);
    await transport.send({
      ...message,
      destination: { transport: 'TELEGRAM', chatId: '-100999', topicId: 42, opsTopic: 'SYSTEM' },
      botInstanceId: '01900000-0000-7000-8000-00000000a001',
    });
    expect(tokensAskedFor).toContain('01900000-0000-7000-8000-00000000a001');
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, { body: string }];
    expect(url).toContain('/botgroup-bot-token/sendMessage');
    expect(JSON.parse(init.body)).toMatchObject({ chat_id: '-100999', message_thread_id: 42 });
  });

  it('flags a deleted topic, and only when a topic was addressed', async () => {
    respond(400, {
      ok: false,
      error_code: 400,
      description: 'Bad Request: message thread not found',
    });
    expect(
      await transport.send({
        ...message,
        destination: { transport: 'TELEGRAM', chatId: '-100999', topicId: 42 },
      }),
    ).toMatchObject({ outcome: 'FAILED_PERMANENT', topicMissing: true });
    respond(400, {
      ok: false,
      error_code: 400,
      description: 'Bad Request: message thread not found',
    });
    expect(await transport.send(message)).not.toHaveProperty('topicMissing');
  });

  it('flags a refusal of the chat itself', async () => {
    respond(403, {
      ok: false,
      error_code: 403,
      description: 'Forbidden: bot was kicked from the supergroup chat',
    });
    expect(await transport.send(message)).toMatchObject({
      outcome: 'FAILED_PERMANENT',
      chatProblem: 'BOT_REMOVED',
    });
  });

  it('refuses a destination belonging to another transport', async () => {
    expect(
      await transport.send({ ...message, destination: { transport: 'RECORDING' } }),
    ).toMatchObject({ outcome: 'FAILED_PERMANENT', errorCode: 'transport.mismatch' });
  });

  it('sets a parse mode only for an HTML template, and passes the topic through', async () => {
    const calls: { body: unknown }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: { body: string }) => {
        calls.push({ body: JSON.parse(init.body) });
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      }),
    );

    await transport.send(message);
    expect(calls[0]?.body).not.toHaveProperty('parse_mode');
    expect(calls[0]?.body).not.toHaveProperty('message_thread_id');

    // The link-preview suppression, pinned to Telegram's CURRENT field.
    // `disable_web_page_preview` is deprecated, and a deprecated parameter is
    // one release from being ignored — at which point an alert quoting a URL
    // starts rendering a preview card in the administrators' group with no
    // code change to explain it.
    expect(calls[0]?.body).toMatchObject({ link_preview_options: { is_disabled: true } });
    expect(calls[0]?.body).not.toHaveProperty('disable_web_page_preview');

    await transport.send({
      ...message,
      html: true,
      destination: { transport: 'TELEGRAM', chatId: '-100999', topicId: 7 },
    });
    expect(calls[1]?.body).toMatchObject({ parse_mode: 'HTML', message_thread_id: 7 });
  });
});

// WP-A4, Codex review #2 of PR #99: the ops group adapter carries `is_member`.
describe('the operations group adapter', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reports whether a restricted bot is still in the chat', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          result: { status: 'restricted', is_member: false, can_send_messages: true },
        }),
      })),
    );
    const adapter = new TelegramOpsGroup('https://telegram.invalid', 1000);
    expect(await adapter.botMembership('t', '-100999', '777')).toEqual({
      outcome: 'OK',
      status: 'restricted',
      isMember: false,
      canManageTopics: null,
      canSendMessages: true,
    });
  });
});
