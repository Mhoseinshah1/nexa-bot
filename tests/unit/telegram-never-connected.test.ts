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
