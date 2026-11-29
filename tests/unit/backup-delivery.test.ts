import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer as createNetServer } from 'node:net';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  TelegramBackupDelivery,
  type TelegramBackupDeliveryOptions,
} from '../../apps/api/src/modules/platform/backup/infrastructure/telegram-backup-delivery';

/**
 * Backup delivery, against a real socket.
 *
 * A real server rather than a stubbed `fetch`, for the same reason the provider
 * suite uses one: the behaviour under test is the CLASSIFICATION of what comes
 * back, and half the cases here are things a stub cannot produce honestly — a
 * body that stops mid-JSON, a connection destroyed after the request is read, a
 * redirect. Stubbing `fetch` would be asserting against the fixture's idea of
 * those, not against Node's.
 *
 * The one rule every case serves: an outcome nobody observed is recorded as
 * unobserved. This transport moves an encrypted database, so a wrong guess in
 * either direction is expensive — "failed" strands a backup that arrived,
 * "succeeded" reports one that did not.
 */

const TOKEN = '1234567890:AAFAKE-token-value-not-a-real-one';

type Handler = (request: IncomingMessage, response: ServerResponse) => void;

describe('backup delivery to Telegram', () => {
  let server: Server;
  let baseUrl: string;
  let handler: Handler;
  let requests: { url: string; method: string }[];
  let dir: string;
  let archivePath: string;

  beforeAll(async () => {
    server = createServer((request, response) => {
      requests.push({ url: request.url ?? '', method: request.method ?? '' });
      handler(request, response);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('no address');
    baseUrl = `http://127.0.0.1:${String(address.port)}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(async () => {
    requests = [];
    handler = (_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: true, result: { message_id: 1 } }));
    };
    dir = await mkdtemp(join(tmpdir(), 'nexa-delivery-'));
    archivePath = join(dir, 'archive.nxb');
    await writeFile(archivePath, Buffer.from('NEXABAK1 pretend ciphertext'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  function delivery(
    overrides: {
      chatId?: string;
      token?: string;
      timeoutMs?: number;
      threadId?: number;
      captionEmoji?: TelegramBackupDeliveryOptions['captionEmoji'];
    } = {},
  ) {
    return new TelegramBackupDelivery({
      apiBaseUrl: baseUrl,
      token: overrides.token ?? TOKEN,
      chatId: overrides.chatId ?? '-1001234567890',
      ...(overrides.threadId === undefined ? {} : { messageThreadId: overrides.threadId }),
      timeoutMs: overrides.timeoutMs ?? 5_000,
      ...(overrides.captionEmoji === undefined ? {} : { captionEmoji: overrides.captionEmoji }),
    });
  }

  /** The multipart body of the next request, as text, then a canned answer. */
  function capture(answer: { status: number; body: unknown }): { body: () => string } {
    let text = '';
    handler = (request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        text = Buffer.concat(chunks).toString('utf8');
        response.writeHead(answer.status, { 'content-type': 'application/json' });
        response.end(JSON.stringify(answer.body));
      });
    };
    return { body: () => text };
  }

  const send = () =>
    delivery().sendDocument({ archivePath, filename: 'b.nxb', caption: 'NEXA BACKUP' });

  it('reports SUCCEEDED only when Telegram says ok', async () => {
    await expect(send()).resolves.toEqual({ state: 'SUCCEEDED', detail: null, messageId: 1 });
    expect(requests[0]?.url).toContain('/sendDocument');
  });

  it.each([400, 502])(
    'keeps the encrypted part and retries the caption only after a definitive rejection (%d)',
    async (status) => {
      const bodies: string[] = [];
      handler = (request, response) => {
        const chunks: Buffer[] = [];
        request.on('data', (chunk: Buffer) => chunks.push(chunk));
        request.on('end', () => {
          bodies.push(Buffer.concat(chunks).toString('utf8'));
          const first = bodies.length === 1;
          response.writeHead(first ? status : 200, { 'content-type': 'application/json' });
          response.end(
            JSON.stringify(
              first
                ? { ok: false, error_code: status, description: 'CUSTOM_EMOJI_INVALID' }
                : { ok: true, result: { message_id: 2 } },
            ),
          );
        });
      };
      const entity = {
        type: 'custom_emoji' as const,
        offset: 5,
        length: 1,
        custom_emoji_id: '5368324170671202286',
      };
      const result = await delivery({
        threadId: 123,
        captionEmoji: async () => [entity],
      }).sendDocument({ archivePath, filename: 'b.nxb', caption: 'تیتر\n✅ بکاپ' });
      expect(bodies[0]).toContain(`name="caption_entities"\r\n\r\n${JSON.stringify([entity])}`);
      for (const body of bodies) {
        expect(body).toContain('name="message_thread_id"\r\n\r\n123');
        expect(body).toContain('تیتر\n✅ بکاپ');
        expect(body).toContain('NEXABAK1 pretend ciphertext');
      }
      if (status === 400) {
        expect(bodies).toHaveLength(2);
        expect(bodies[1]).not.toContain('caption_entities');
        expect(result).toMatchObject({ state: 'SUCCEEDED', messageId: 2 });
      } else {
        expect(bodies).toHaveLength(1);
        expect(result.state).toBe('OUTCOME_UNKNOWN');
      }
    },
  );

  // E4: the message id is what proves a part is in the group; the local copy waits for it.
  it('records the message id Telegram answered, and none when the answer carries none', async () => {
    capture({ status: 200, body: { ok: true, result: { message_id: 4242 } } });
    expect(await send()).toEqual({ state: 'SUCCEEDED', detail: null, messageId: 4242 });
    capture({ status: 200, body: { ok: true, result: {} } });
    const without = await send();
    expect(without).toEqual({ state: 'SUCCEEDED', detail: null, messageId: null });
    capture({ status: 200, body: { ok: true, result: { message_id: 'x' } } });
    expect(await send()).toEqual({ state: 'SUCCEEDED', detail: null, messageId: null });
  });

  // E4: one part of a split archive is a byte RANGE of the one file, sent as the document.
  it('sends exactly the bytes of the requested range as the document', async () => {
    await writeFile(archivePath, Buffer.from('AAAAABBBBBCCC'));
    const seen = capture({ status: 200, body: { ok: true, result: { message_id: 2 } } });
    const result = await delivery().sendDocument({
      archivePath,
      filename: 'b.7z.002',
      caption: 'part 2',
      range: { start: 5, end: 10 },
    });
    expect(result).toEqual({ state: 'SUCCEEDED', detail: null, messageId: 2 });
    const body = seen.body();
    expect(body).toContain('filename="b.7z.002"');
    expect(body).toContain('\r\n\r\nBBBBB\r\n');
    expect(body).not.toContain('AAAAA');
    expect(body).not.toContain('CCC');
  });

  it('treats a parsed rejection as definitive', async () => {
    handler = (_request, response) => {
      response.writeHead(400, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({ ok: false, error_code: 400, description: 'Bad Request: chat not found' }),
      );
    };
    const result = await send();
    // Telegram considered it and said no. The same bytes would be refused the
    // same way, so there is nothing ambiguous to preserve.
    expect(result.state).toBe('FAILED_DEFINITIVE');
    expect(result.detail).toContain('chat not found');
  });

  it('treats a 5xx as unobserved rather than as a failure', async () => {
    handler = (_request, response) => {
      response.writeHead(502, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: false, description: 'Bad Gateway' }));
    };
    const result = await send();
    // A 5xx can follow a write that landed. Recording it as failed would file a
    // delivered backup as undelivered; recording it as retryable would license a
    // resend of a document the group may already hold.
    expect(result.state).toBe('OUTCOME_UNKNOWN');
  });

  it('treats a 429 as unobserved, not as an invitation to resend', async () => {
    handler = (_request, response) => {
      response.writeHead(429, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          ok: false,
          description: 'Too Many Requests',
          parameters: { retry_after: 30 },
        }),
      );
    };
    const result = await send();
    // The one case that most looks like "retry me". Telegram's rate limiter can
    // reject a request whose upload it already accepted, and this transport is
    // not entitled to decide that about a forty-megabyte document.
    expect(result.state).toBe('OUTCOME_UNKNOWN');
    expect(result.detail).toContain('429');
  });

  it('treats a 2xx whose body will not parse as unobserved', async () => {
    handler = (_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('{"ok": tr');
    };
    const result = await send();
    // Accepted, and we cannot read the verdict — which is exactly the state.
    expect(result.state).toBe('OUTCOME_UNKNOWN');
  });

  // PR #238 review N4: the D1 defect in this lane's own copy of the call.
  it.each([
    ['no ok field', { description: 'proxy says hi' }],
    ['a JSON null', null],
    ['a bare value', 'ok'],
  ])('treats a 2xx whose body is not a Bot API answer (%s) as unobserved', async (_l, body) => {
    handler = (_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    expect((await send()).state).toBe('OUTCOME_UNKNOWN');
  });

  it('still treats a 2xx that SAYS ok:false as definitive', async () => {
    handler = (_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: false, error_code: 400, description: 'no' }));
    };
    expect((await send()).state).toBe('FAILED_DEFINITIVE');
  });

  it('treats a dropped connection as unobserved', async () => {
    handler = (request, response) => {
      request.resume();
      request.on('end', () => response.socket?.destroy());
    };
    const result = await send();
    // The upload may well have completed on Telegram's side while our socket
    // died waiting for the response.
    expect(result.state).toBe('OUTCOME_UNKNOWN');
  });

  it('treats a timeout as unobserved', async () => {
    handler = (request) => {
      request.resume();
      // Never answers. The abort fires first.
    };
    const result = await delivery({ timeoutMs: 300 }).sendDocument({
      archivePath,
      filename: 'b.nxb',
      caption: 'NEXA BACKUP',
    });
    expect(result.state).toBe('OUTCOME_UNKNOWN');
  });

  it('never follows a redirect, because the token is in the path', async () => {
    // The redirect points back at THIS server, so following it leaves evidence.
    // Pointing it at an unresolvable host instead made the test unfalsifiable:
    // `redirect: 'follow'` then failed on DNS, produced the same
    // OUTCOME_UNKNOWN, and recorded the same single request — so the mutation
    // survived. The second request has to be observable for its absence to mean
    // anything.
    handler = (request, response) => {
      if ((request.url ?? '').includes('/redirected')) {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ ok: true }));
        return;
      }
      response.writeHead(302, { location: `${baseUrl}/redirected` });
      response.end();
    };
    const result = await send();
    // `redirect: 'error'` makes this a transport failure rather than a second
    // request carrying the bot token to wherever the redirect pointed.
    expect(result.state).toBe('OUTCOME_UNKNOWN');
    expect(requests).toHaveLength(1);
    expect(requests.some((entry) => entry.url.includes('/redirected'))).toBe(false);
  });

  it('is definitive, not ambiguous, when nothing was ever sent', async () => {
    const result = await delivery().sendDocument({
      archivePath: join(dir, 'does-not-exist.nxb'),
      filename: 'b.nxb',
      caption: 'NEXA BACKUP',
    });
    // No bytes left this host, so there is no ambiguity to preserve. The
    // distinction matters: an OUTCOME_UNKNOWN here would leave an operator
    // wondering whether a backup that was never sent might be in the group.
    expect(result.state).toBe('FAILED_DEFINITIVE');
    expect(requests).toHaveLength(0);
  });

  it('puts no token in any outcome it reports', async () => {
    const cases: (() => Promise<{ detail: string | null }>)[] = [
      async () => {
        handler = (_request, response) => {
          response.writeHead(400, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ ok: false, description: `bad ${TOKEN}`.slice(0, 5) }));
        };
        return send();
      },
      async () => {
        handler = (request, response) => {
          request.resume();
          request.on('end', () => response.socket?.destroy());
        };
        return send();
      },
      async () =>
        delivery().sendDocument({
          archivePath: join(dir, 'missing.nxb'),
          filename: 'b.nxb',
          caption: 'c',
        }),
    ];
    for (const run of cases) {
      const result = await run();
      // The token is in the request PATH, so a detail built from a URL — which
      // is the natural thing for a transport error to carry — would put the bot
      // credential in the run row and in the operator's terminal.
      expect(result.detail ?? '').not.toContain(TOKEN);
      expect(result.detail ?? '').not.toContain('AAFAKE');
      expect(result.detail ?? '').not.toContain('/bot');
    }
  });

  it('is not configured without both a chat and a token', () => {
    expect(delivery().configured).toBe(true);
    expect(delivery({ chatId: '' }).configured).toBe(false);
    expect(delivery({ token: '' }).configured).toBe(false);
  });

  it('sends a plain message with previews disabled', async () => {
    const result = await delivery().sendMessage('NEXA BACKUP\nRETAINED: /var/lib/nexa/backups');
    expect(result.state).toBe('SUCCEEDED');
    expect(requests[0]?.url).toContain('/sendMessage');
  });

  // Spec §13.1: the operations group's «💾 بکاپ‌ها» topic is a THREAD in the group chat.
  it('posts into the forum topic it was given, and only then', async () => {
    const threaded = capture({ status: 200, body: { ok: true, result: { message_id: 1 } } });
    await delivery({ threadId: 42 }).sendDocument({
      archivePath,
      filename: 'b.nxb',
      caption: 'NEXA BACKUP',
    });
    expect(threaded.body()).toMatch(/name="message_thread_id"\r\n\r\n42\r\n/);

    const plain = capture({ status: 200, body: { ok: true, result: { message_id: 1 } } });
    await delivery().sendMessage('NEXA BACKUP');
    // The environment's dedicated chat has always been posted to directly.
    expect(plain.body()).not.toContain('message_thread_id');
  });

  it('flags a deleted topic on a definitive refusal, so the router may recreate it', async () => {
    const gone = {
      ok: false,
      error_code: 400,
      description: 'Bad Request: message thread not found',
    };
    capture({ status: 400, body: gone });
    const threaded = await delivery({ threadId: 42 }).sendDocument({
      archivePath,
      filename: 'b.nxb',
      caption: 'c',
    });
    expect(threaded).toMatchObject({ state: 'FAILED_DEFINITIVE', topicMissing: true });

    // Without a thread there is no topic to be missing.
    capture({ status: 400, body: gone });
    const direct = await send();
    expect(direct.state).toBe('FAILED_DEFINITIVE');
    expect(direct).not.toHaveProperty('topicMissing');

    // And a 5xx is never "the topic is gone": the document may have landed.
    capture({ status: 502, body: { ok: false, description: 'message thread not found' } });
    const unknown = await delivery({ threadId: 42 }).sendDocument({
      archivePath,
      filename: 'b.nxb',
      caption: 'c',
    });
    expect(unknown.state).toBe('OUTCOME_UNKNOWN');
  });
  /*
   * NEXA-BACKUP-DELIVERY. The owner's 197 MB archive: part 1 (45 MB) ended «The request did
   * not complete: fetch failed» — `fetch`'s bundled undici cut the request at its own 300 s
   * headers/body timeout, under a 10-minute BACKUP_DELIVERY_TIMEOUT_MS, and the cause was
   * thrown away. These pin the transport that replaced it.
   */
  describe('the real cause, and no hidden timer (NEXA-BACKUP-DELIVERY)', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('waits past 300 s for a slow Telegram, up to BACKUP_DELIVERY_TIMEOUT_MS only', async () => {
      // Telegram reads the whole upload, then takes its time storing the file.
      let answer: (() => void) | null = null;
      handler = (request, response) => {
        request.resume();
        request.on('end', () => {
          answer = () => {
            response.writeHead(200, { 'content-type': 'application/json' });
            response.end(JSON.stringify({ ok: true, result: { message_id: 77 } }));
          };
        });
      };
      // The clock is fake for timers only: sockets and the file stream run for real.
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      let settled = false;
      const pending = delivery({ timeoutMs: 600_000 })
        .sendDocument({ archivePath, filename: 'b.7z.001', caption: 'part 1' })
        .then((result) => {
          settled = true;
          return result;
        });
      await vi.waitFor(() => expect(answer).not.toBeNull(), { timeout: 5_000 });
      // Five minutes and one second with no answer: undici's default would have given up.
      await vi.advanceTimersByTimeAsync(301_000);
      expect(settled).toBe(false);
      answer!();
      await expect(pending).resolves.toEqual({ state: 'SUCCEEDED', detail: null, messageId: 77 });
    });

    it('gives up at its own deadline, says which one, and calls it unknown', async () => {
      handler = (request) => {
        request.resume();
      };
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const pending = delivery({ timeoutMs: 600_000 }).sendDocument({
        archivePath,
        filename: 'b.nxb',
        caption: 'c',
      });
      await vi.waitFor(() => expect(requests).toHaveLength(1), { timeout: 5_000 });
      await vi.advanceTimersByTimeAsync(600_001);
      const result = await pending;
      expect(result).toMatchObject({ state: 'OUTCOME_UNKNOWN', reason: 'DEADLINE_EXCEEDED' });
      expect(result.detail).toContain('BACKUP_DELIVERY_TIMEOUT_MS');
      expect(result.detail).toContain('600 s');
    });

    it('records a connection reset mid-upload with its code, never a bare «fetch failed»', async () => {
      // A part big enough that the reset lands while the body is still being written.
      await writeFile(archivePath, Buffer.alloc(8 * 1024 * 1024, 7));
      handler = (request) => {
        let seen = 0;
        request.on('data', (chunk: Buffer) => {
          seen += chunk.length;
          if (seen > 256 * 1024) request.socket.destroy();
        });
      };
      const result = await send();
      expect(result.state).toBe('OUTCOME_UNKNOWN');
      expect(result).toMatchObject({ reason: 'CONNECTION_RESET' });
      expect(result.detail).toMatch(/ECONNRESET|EPIPE/);
      expect(result.detail).toMatch(/bytes written/);
      expect(result.detail).not.toContain('fetch failed');
      expect(result.detail).not.toContain(TOKEN);
    });

    it('calls a refused connection definitive: not one byte reached Telegram', async () => {
      const closed = createNetServer();
      await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
      const address = closed.address();
      if (address === null || typeof address === 'string') throw new Error('no address');
      await new Promise<void>((resolve) => closed.close(() => resolve()));
      const result = await new TelegramBackupDelivery({
        apiBaseUrl: `http://127.0.0.1:${String(address.port)}`,
        token: TOKEN,
        chatId: '-100',
        timeoutMs: 5_000,
      }).sendDocument({ archivePath, filename: 'b.nxb', caption: 'c' });
      expect(result).toMatchObject({ state: 'FAILED_DEFINITIVE', reason: 'CONNECT_FAILED' });
      expect(result.detail).toContain('ECONNREFUSED');
    });

    it("streams the part with an exact Content-Length, and reads Telegram's retry_after", async () => {
      await writeFile(archivePath, Buffer.alloc(3 * 1024 * 1024, 1));
      let length = '';
      let received = 0;
      handler = (request, response) => {
        length = String(request.headers['content-length']);
        request.on('data', (chunk: Buffer) => {
          received += chunk.length;
        });
        request.on('end', () => {
          response.writeHead(429, { 'content-type': 'application/json' });
          response.end(
            JSON.stringify({
              ok: false,
              description: 'Too Many Requests',
              parameters: { retry_after: 42 },
            }),
          );
        });
      };
      const result = await delivery().sendDocument({
        archivePath,
        filename: 'b.7z.002',
        caption: 'part 2',
        range: { start: 1024 * 1024, end: 3 * 1024 * 1024 },
      });
      expect(Number(length)).toBe(received);
      expect(received).toBeGreaterThan(2 * 1024 * 1024);
      expect(result).toMatchObject({
        state: 'OUTCOME_UNKNOWN',
        reason: 'RATE_LIMITED',
        retryAfterMs: 42_000,
      });
    });
  });
});
