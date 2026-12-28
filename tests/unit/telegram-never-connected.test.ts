import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BotInstanceId, TenantContext } from '@nexa/contracts';
import { telegramSend } from '../../apps/api/src/infrastructure/telegram/send-message';
import { observeTelegramTransportFailure } from '../../apps/api/src/infrastructure/telegram/transport-observation';
import { TelegramCustomerMessenger } from '../../apps/api/src/modules/commerce/messaging/infrastructure/telegram-customer-messenger';

/**
 * OPS-03: "no connection was made" is PROOF that nothing was sent; everything after a
 * connection is not. Only the first may be retried, so the line between them is the test.
 */
const body = { chat_id: '1', text: 'synthetic' };
const failure = (error: unknown, stage: 'PREPARE' | 'BEFORE_RESPONSE_HEADERS' | 'RESPONSE_BODY') =>
  observeTelegramTransportFailure(error, stage, 1, false).neverConnected;
const coded = (code: string, extra: object = {}): Error =>
  Object.assign(new Error(code), { code, ...extra });

describe('what proves that no connection was made', () => {
  it.each(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'UND_ERR_CONNECT_TIMEOUT'])(
    '%s does',
    (code) => {
      const wrapped = new TypeError('fetch failed', { cause: coded(code) });
      expect(failure(wrapped, 'BEFORE_RESPONSE_HEADERS')).toBe(true);
    },
  );

  it('a timeout or an unreachable host does only when the connect call itself failed', () => {
    for (const code of ['ETIMEDOUT', 'ENETUNREACH', 'EHOSTUNREACH']) {
      expect(failure(coded(code, { syscall: 'connect' }), 'BEFORE_RESPONSE_HEADERS')).toBe(true);
      expect(failure(coded(code, { syscall: 'read' }), 'BEFORE_RESPONSE_HEADERS')).toBeUndefined();
      expect(failure(coded(code), 'BEFORE_RESPONSE_HEADERS')).toBeUndefined();
    }
  });

  it('requires proof for every leaf, including an uncoded socket failure', () => {
    expect(failure(coded('ECONNRESET', { syscall: 'connect' }), 'BEFORE_RESPONSE_HEADERS')).toBe(
      true,
    );
    expect(
      failure(coded('ECONNRESET', { syscall: 'read' }), 'BEFORE_RESPONSE_HEADERS'),
    ).toBeUndefined();
    expect(
      failure(
        new AggregateError([coded('ECONNREFUSED'), new Error('dropped')]),
        'BEFORE_RESPONSE_HEADERS',
      ),
    ).toBeUndefined();
  });

  it('every address tried must have failed to connect, not merely one of them', () => {
    const both = new AggregateError([
      coded('ENETUNREACH', { syscall: 'connect' }),
      coded('ECONNREFUSED', { syscall: 'connect' }),
    ]);
    expect(failure(both, 'BEFORE_RESPONSE_HEADERS')).toBe(true);
    const mixed = new AggregateError([coded('ECONNREFUSED'), coded('ECONNRESET')]);
    expect(failure(mixed, 'BEFORE_RESPONSE_HEADERS')).toBeUndefined();
  });

  it.each(['ECONNRESET', 'EPIPE', 'UND_ERR_SOCKET', 'UND_ERR_HEADERS_TIMEOUT'])(
    '%s never does',
    (code) => expect(failure(coded(code), 'BEFORE_RESPONSE_HEADERS')).toBeUndefined(),
  );

  it('nothing after the headers does, nor an aborted request, nor an uncoded error', () => {
    expect(failure(coded('ECONNREFUSED'), 'RESPONSE_BODY')).toBeUndefined();
    expect(failure(new Error('?'), 'BEFORE_RESPONSE_HEADERS')).toBeUndefined();
    expect(
      observeTelegramTransportFailure(coded('ECONNREFUSED'), 'BEFORE_RESPONSE_HEADERS', 1, true)
        .neverConnected,
    ).toBeUndefined();
  });
});

describe('over a real socket', () => {
  let server: Server | null = null;
  afterEach(async () => {
    vi.unstubAllGlobals();
    server?.closeAllConnections();
    await new Promise<void>((done) => (server === null ? done() : server.close(() => done())));
    server = null;
  });
  const listen = async (handler: (n: number) => 'DROP' | 'HANG' | number): Promise<string> => {
    let n = 0;
    server = createServer((request, reply) => {
      const answer = handler((n += 1));
      if (answer === 'DROP') return void request.socket.destroy();
      if (answer === 'HANG') return;
      reply.writeHead(200, { 'content-type': 'application/json' });
      reply.end(JSON.stringify({ ok: true, result: { message_id: answer } }));
    });
    await new Promise<void>((done) => server?.listen(0, '127.0.0.1', done));
    return `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  };
  const closedPort = async (): Promise<string> => {
    const url = await listen(() => 1);
    await new Promise<void>((done) => server?.close(() => done()));
    server = null;
    return url;
  };
  const send = async (apiBaseUrl: string, timeoutMs = 2_000) =>
    telegramSend({ token: 't', apiBaseUrl, timeoutMs, body });

  it('does not replay a write lost after a successful persistent request, and the next call recovers', async () => {
    const calls: number[] = [];
    const url = await listen((n) => {
      calls.push(n);
      return n === 2 ? 'DROP' : n;
    });
    expect(await send(url)).toMatchObject({ outcome: 'SUCCEEDED', messageId: 1 });
    await new Promise((resolve) => setImmediate(resolve));
    const reset = await send(url);
    expect(reset).toMatchObject({ outcome: 'FAILED_RETRYABLE', errorCode: 'telegram.unreachable' });
    expect(reset).not.toHaveProperty('transportObservation.neverConnected');
    expect(calls).toEqual([1, 2]);
    expect(await send(url)).toMatchObject({ outcome: 'SUCCEEDED', messageId: 3 });
  });

  it('keeps a slow response body uncertain after successful headers', async () => {
    server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.write('{"ok":');
    });
    await new Promise<void>((done) => server?.listen(0, '127.0.0.1', done));
    const result = await send(
      `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
      500,
    );
    expect(result).toMatchObject({
      outcome: 'FAILED_RETRYABLE',
      transportObservation: { aborted: true, stage: 'RESPONSE_BODY' },
    });
    expect(result).not.toHaveProperty('transportObservation.neverConnected');
  });

  it('a closed port is proven unsent; a dropped socket and a deadline are not', async () => {
    expect(await send(await closedPort())).toMatchObject({
      transportObservation: { networkCodes: ['ECONNREFUSED'], neverConnected: true },
    });
    const dropped = await send(await listen(() => 'DROP'));
    expect(dropped).toHaveProperty('transportObservation');
    expect(dropped).not.toHaveProperty('transportObservation.neverConnected');
    server?.close();
    const late = await send(await listen(() => 'HANG'), 150);
    expect(late).toMatchObject({ transportObservation: { aborted: true } });
    expect(late).not.toHaveProperty('transportObservation.neverConnected');
  });

  function messenger(apiBaseUrl: string, text: string) {
    const recorded: { code: string; context?: Record<string, unknown> }[] = [];
    const instance = new TelegramCustomerMessenger(
      { render: async () => text } as never,
      { tokenForBotInstance: async () => 't' } as never,
      { record: async (_scope: unknown, event: never) => void recorded.push(event) } as never,
      { conditionIsOpen: async () => false } as never,
      apiBaseUrl,
      2_000,
    );
    return { instance, recorded };
  }
  const scope = { tenantId: 't1', botInstanceId: null } as unknown as TenantContext;
  const message = {
    chatId: '1',
    botInstanceId: 'b1' as BotInstanceId,
    templateKey: 'bot.payment.expired' as never,
    values: {},
  };

  it('preserves a Bot API refusal and its retry_after inside a 200 response', async () => {
    vi.stubGlobal('fetch', async () =>
      Response.json({ ok: false, error_code: 429, parameters: { retry_after: 9 } }),
    );
    expect(await send('http://telegram.invalid')).toMatchObject({
      errorCode: 'telegram.rate_limited',
      retryAfterMs: 9000,
    });
  });

  it('the messenger says so, and names the reason to the operator', async () => {
    const m = messenger(await closedPort(), 'one part');
    expect(await m.instance.send(scope, message)).toEqual({ outcome: 'UNKNOWN', neverSent: true });
    expect(m.recorded[0]?.context).toMatchObject({
      reason: 'NOT_SENT',
      errorCode: 'telegram.unreachable',
    });
  });

  it('a second part that could not connect is NOT unsent: the customer has the first', async () => {
    let calls = 0;
    vi.stubGlobal('fetch', async () => {
      calls += 1;
      if (calls === 1) {
        return new Response(JSON.stringify({ ok: true, result: { message_id: 7 } }));
      }
      throw new TypeError('fetch failed', { cause: coded('ECONNREFUSED') });
    });
    const m = messenger('http://telegram.invalid', `${'a'.repeat(4000)}\n\n${'b'.repeat(4000)}`);
    expect(await m.instance.send(scope, message)).toEqual({ outcome: 'UNKNOWN' });
    expect(calls).toBe(2);
    expect(m.recorded[0]?.context).toMatchObject({ reason: 'UNCERTAIN' });
  });
});
