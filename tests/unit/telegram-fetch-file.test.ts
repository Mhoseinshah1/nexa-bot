import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PAYMENT_RECEIPT_MAX_BYTES, TONPAYS_TELEGRAM_RECEIPT_MAX_BYTES } from '@nexa/contracts';
import {
  isSafeFilePath,
  telegramFetchFile,
} from '../../apps/api/src/infrastructure/telegram/fetch-file';

/**
 * Fetching a receipt's bytes, against a real socket.
 *
 * The bound is the point. `PAYMENT_RECEIPT_MAX_BYTES` is a promise about what this
 * process will ALLOCATE, and a check that runs after the whole body is buffered is not
 * that promise — a response that omits or understates its size would have already done
 * the damage by the time it was refused. Both cases below serve more than the cap and
 * both must come back UNAVAILABLE.
 */
describe('fetching a receipt file', () => {
  let telegram: Server;
  let base = '';
  let oversizedResponseClosed: Promise<boolean> | null = null;
  let describedFileRequested = false;

  beforeAll(async () => {
    telegram = createServer((request, response) => {
      const url = request.url ?? '';
      if (url.includes('/getFile')) {
        /*
         * The id travels in the BODY, as production sends it, and the answered path
         * echoes it — so a case can steer the SECOND leg, which is the one under test,
         * while still going through the real first one.
         */
        const chunks: Buffer[] = [];
        request.on('data', (chunk: Buffer) => chunks.push(chunk));
        request.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8');
          const requested = (JSON.parse(body) as { file_id: string }).file_id;
          response.writeHead(200, { 'content-type': 'application/json' });
          if (requested === 'oversized-description') {
            oversizedResponseClosed = new Promise((resolve) => {
              response.once('close', () => resolve(!response.writableEnded));
            });
            response.write(
              '{"ok":true,"result":{"file_path":"photos/oversized-description"},"padding":"',
            );
            response.write('x'.repeat(32 * 1024));
            return;
          }
          response.end(JSON.stringify({ ok: true, result: { file_path: `photos/${requested}` } }));
        });
        return;
      }
      if (url.endsWith('oversized-description')) describedFileRequested = true;
      if (url.includes('oversize-declared')) {
        // A declared length past the cap. The body is never sent, because the refusal
        // happens on the header — which is the cheap half of the bound.
        response.writeHead(200, {
          'content-type': 'application/octet-stream',
          'content-length': String(PAYMENT_RECEIPT_MAX_BYTES + 1_000),
        });
        response.end(Buffer.alloc(1_024));
        return;
      }
      if (url.includes('oversize-chunked')) {
        /*
         * No `content-length` at all, which is the case the header check cannot see:
         * chunked, and larger than the cap. Keep the response open after the overflow.
         * This tests early termination independently of how far the socket buffered
         * the sender's writes before the receiver could process them.
         */
        response.writeHead(200, { 'content-type': 'application/octet-stream' });
        let sent = 0;
        const chunk = Buffer.alloc(1_024 * 1_024);
        const overflow = PAYMENT_RECEIPT_MAX_BYTES + 1;
        oversizedResponseClosed = new Promise((resolve) => {
          response.once('close', () => resolve(!response.writableEnded));
        });
        const pump = (): void => {
          while (sent < overflow && !response.destroyed) {
            const bytes = chunk.subarray(0, Math.min(chunk.byteLength, overflow - sent));
            sent += bytes.byteLength;
            if (!response.write(bytes)) {
              response.once('drain', pump);
              return;
            }
          }
        };
        pump();
        return;
      }
      if (url.includes('eleven-megabytes')) {
        // Under the receipt default (20 MiB), over a TonPays Telegram receipt's 10 MB: no
        // declared length, chunked, so only the RUNNING bound can refuse it (TPTG-09).
        response.writeHead(200, { 'content-type': 'image/jpeg' });
        let sent = 0;
        const chunk = Buffer.alloc(256 * 1_024);
        const pump = (): void => {
          while (sent < 11_000_000) {
            if (response.writableEnded || response.destroyed) return;
            sent += chunk.byteLength;
            if (!response.write(chunk)) {
              response.once('drain', pump);
              return;
            }
          }
          if (!response.writableEnded) response.end();
        };
        pump();
        return;
      }
      response.writeHead(200, { 'content-type': 'image/jpeg' });
      response.end(Buffer.from([1, 2, 3, 4, 5]));
    });
    await new Promise<void>((resolve) => telegram.listen(0, '127.0.0.1', resolve));
    const address = telegram.address();
    if (address === null || typeof address === 'string') throw new Error('no address');
    base = `http://127.0.0.1:${String(address.port)}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => {
      telegram.close(() => resolve());
      /*
       * `close` stops accepting and then waits for every open socket, and two of them
       * outlive their request: `fetch` keeps its connection alive after a response, and
       * the aborted transfer below leaves one half-written. Destroying them is what
       * makes this teardown finish at all — CI timed the hook out at 10s where this
       * machine happened to win the race against undici's keep-alive expiry.
       */
      telegram.closeAllConnections();
    });
  });

  const fetchFile = (fileId: string) =>
    telegramFetchFile({
      token: 'test-token',
      apiBaseUrl: base,
      fileBaseUrl: base,
      timeoutMs: 20_000,
      fileId,
    });

  it('returns the bytes and the declared type for an ordinary file', async () => {
    const result = await fetchFile('ordinary');
    expect(result.outcome).toBe('SUCCEEDED');
    if (result.outcome !== 'SUCCEEDED') return;
    expect(Array.from(result.bytes)).toStrictEqual([1, 2, 3, 4, 5]);
    expect(result.mimeType).toBe('image/jpeg');
  });

  it('refuses a file whose declared length is past the cap', async () => {
    // The server is asked for the oversize path through `file_path`, so the getFile leg
    // is the same one production takes.
    const result = await fetchFile('oversize-declared');
    expect(result.outcome).toBe('UNAVAILABLE');
  });

  it('aborts an oversized getFile description before requesting the file', async () => {
    oversizedResponseClosed = null;
    describedFileRequested = false;
    await expect(fetchFile('oversized-description')).resolves.toEqual({
      outcome: 'UNAVAILABLE',
      reason: 'getFile description too large',
    });
    expect(await oversizedResponseClosed).toBe(true);
    expect(describedFileRequested).toBe(false);
  });

  it('refuses a chunked body past the cap, and stops reading it', async () => {
    oversizedResponseClosed = null;
    const result = await fetchFile('oversize-chunked');

    expect(result).toMatchObject({ outcome: 'UNAVAILABLE', tooLarge: true });
    expect(await oversizedResponseClosed, 'the client aborted an unfinished response').toBe(true);
  });

  it('TPTG-09: a caller-supplied bound (a TonPays Telegram receipt, 10 MB) refuses while streaming, and the default is unchanged', async () => {
    const bounded = await telegramFetchFile({
      token: 'test-token',
      apiBaseUrl: base,
      fileBaseUrl: base,
      timeoutMs: 20_000,
      fileId: 'eleven-megabytes',
      maxBytes: TONPAYS_TELEGRAM_RECEIPT_MAX_BYTES,
    });
    expect(bounded.outcome).toBe('UNAVAILABLE');
    // Without the caller's bound, the receipt default applies and the same file is fetched.
    const unbounded = await fetchFile('eleven-megabytes');
    expect(unbounded.outcome).toBe('SUCCEEDED');
  });

  it('refuses a file path that could leave the file host', () => {
    for (const bad of ['/etc/passwd', '../secrets', 'a/../../b', 'http://evil.test/x', 'a\\b']) {
      expect(isSafeFilePath(bad), bad).toBe(false);
    }
    expect(isSafeFilePath('photos/file_42.jpg')).toBe(true);
  });
});
