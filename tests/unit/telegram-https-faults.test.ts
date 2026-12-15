import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer, type Server } from 'node:https';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { afterEach, describe, expect, it } from 'vitest';
import { telegramSend } from '../../apps/api/src/infrastructure/telegram/send-message';
import { bridgeTls } from '../support/fake-custom-bridge';

const token = 'SYNTHETIC_HTTPS_TOKEN';
const body = { text: 'SYNTHETIC_PRIVATE_TEXT' };

describe('Telegram over a local HTTPS socket', () => {
  let server: Server | undefined;
  let originalTrust: string[] | undefined;

  afterEach(async () => {
    if (originalTrust !== undefined) {
      setDefaultCACertificates(originalTrust);
      originalTrust = undefined;
    }
    const active = server;
    server = undefined;
    if (active !== undefined) {
      await new Promise<void>((resolve, reject) => {
        active.close((error) => (error === undefined ? resolve() : reject(error)));
        active.closeAllConnections();
      });
    }
  });

  async function send(
    handle: (request: IncomingMessage, response: ServerResponse) => void,
    options: { trust?: false; timeoutMs?: number } = {},
  ) {
    const { ca, cert, key } = bridgeTls();
    if (options.trust !== false) {
      originalTrust = getCACertificates('default');
      setDefaultCACertificates([...originalTrust, ca]);
    }
    const local = createServer({ cert, key }, handle);
    server = local;
    await new Promise<void>((resolve, reject) => {
      local.once('error', reject);
      local.listen(0, '127.0.0.1', resolve);
    });
    const address = local.address();
    if (address === null || typeof address === 'string')
      throw new Error('Missing local HTTPS port');
    return telegramSend({
      token,
      body,
      apiBaseUrl: `https://127.0.0.1:${address.port}`,
      timeoutMs: options.timeoutMs ?? 3_000,
    });
  }

  it('records an untrusted certificate without exposing the URL, token or body', async () => {
    let requests = 0;
    const result = await send(
      () => {
        requests += 1;
      },
      { trust: false },
    );
    expect(result).toMatchObject({
      outcome: 'FAILED_RETRYABLE',
      errorCode: 'telegram.unreachable',
      transportObservation: {
        stage: 'BEFORE_RESPONSE_HEADERS',
        networkCodes: ['UNABLE_TO_VERIFY_LEAF_SIGNATURE'],
      },
    });
    expect(requests).toBe(0);
    const observation = JSON.stringify(result);
    expect(observation).not.toContain('127.0.0.1');
    expect(observation).not.toContain(token);
    expect(observation).not.toContain(body.text);
  });

  it('makes one request when the peer resets before response headers', async () => {
    let requests = 0;
    const result = await send((request) => {
      requests += 1;
      request.socket.destroy();
    });
    expect(result).toMatchObject({
      outcome: 'FAILED_RETRYABLE',
      errorCode: 'telegram.unreachable',
      transportObservation: { stage: 'BEFORE_RESPONSE_HEADERS', aborted: false },
    });
    expect(requests).toBe(1);
  });

  it('aborts a request already received by the peer without transmitting it again', async () => {
    let requests = 0;
    const result = await send(
      () => {
        requests += 1;
      },
      { timeoutMs: 1_000 },
    );
    expect(result).toMatchObject({
      outcome: 'FAILED_RETRYABLE',
      errorCode: 'telegram.unreachable',
      transportObservation: { stage: 'BEFORE_RESPONSE_HEADERS', aborted: true },
    });
    expect(requests).toBe(1);
  });

  it('keeps a truncated success body uncertain and makes one request', async () => {
    let requests = 0;
    const result = await send((_request, reply) => {
      requests += 1;
      reply.writeHead(200, { 'content-type': 'application/json' });
      reply.end('{"ok":');
    });
    expect(result).toMatchObject({
      outcome: 'FAILED_RETRYABLE',
      errorCode: 'telegram.unreadable_response',
      transportObservation: { stage: 'RESPONSE_BODY', aborted: false },
    });
    expect(requests).toBe(1);
  });

  it.each([
    { status: 429, expected: { errorCode: 'telegram.rate_limited', retryAfterMs: 44_000 } },
    { status: 503, expected: { errorCode: 'telegram.server_error.503' } },
  ])(
    'preserves the meaning of HTTP $status with no transport retry',
    async ({ status, expected }) => {
      let requests = 0;
      const result = await send((_request, reply) => {
        requests += 1;
        reply.writeHead(status, { 'content-type': 'application/json' });
        reply.end(
          JSON.stringify({ ok: false, error_code: status, parameters: { retry_after: 44 } }),
        );
      });
      expect(result).toMatchObject({ outcome: 'FAILED_RETRYABLE', ...expected });
      if (status === 503) expect(result).not.toHaveProperty('retryAfterMs');
      expect(requests).toBe(1);
    },
  );
});
