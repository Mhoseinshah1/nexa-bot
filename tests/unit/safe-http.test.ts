import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { brotliCompressSync, deflateSync, gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SafeHttpClient } from '../../apps/api/src/infrastructure/net/safe-http';

/**
 * The outbound client, against a real server on a real socket.
 *
 * Deterministic and local: a `node:http` server on an ephemeral loopback port,
 * never a public third-party panel. CI must not depend on somebody else's
 * Marzban being up, and a test that reaches the internet is a test that fails
 * for reasons unrelated to the code.
 *
 * Loopback is normally REFUSED by the URL policy — the API runs in a container
 * where loopback is itself — so every client here is built with
 * `allowLoopback: true`. That option exists for exactly this, and the
 * production container never sets it.
 */
interface Route {
  (path: string): {
    status: number;
    headers?: Record<string, string>;
    body?: string;
    /** Sent as-is (already encoded), instead of `body`. */
    raw?: Buffer;
    /** Hold the socket open without answering, to exercise the deadline. */
    hang?: boolean;
    /** Write forever, to exercise the size cap. */
    flood?: boolean;
    /** Read the request, then kill the connection without answering (WP15 G6). */
    reset?: boolean;
  };
}

let server: Server;
let base: string;
let route: Route = () => ({ status: 200, body: '{"ok":true}' });

beforeAll(async () => {
  server = createServer((request, response) => {
    const plan = route(request.url ?? '/');
    if (plan.hang === true) return; // never answers; the client's deadline must fire
    if (plan.reset === true) {
      request.resume();
      request.on('end', () => request.socket.destroy());
      return;
    }
    if (plan.flood === true) {
      response.writeHead(200, { 'content-type': 'application/octet-stream' });
      const chunk = 'x'.repeat(64 * 1024);
      const pump = (): void => {
        while (response.write(chunk)) {
          /* until the client gives up */
        }
      };
      response.on('drain', pump);
      pump();
      return;
    }
    response.writeHead(plan.status, { 'content-type': 'application/json', ...plan.headers });
    response.end(plan.raw ?? plan.body ?? '');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('no port');
  base = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  server.close();
});

const client = (overrides: Partial<ConstructorParameters<typeof SafeHttpClient>[0]> = {}) =>
  new SafeHttpClient({
    allowLoopback: true,
    totalTimeoutMs: 2_000,
    maxResponseBytes: 256 * 1024,
    maxRetries: 0,
    ...overrides,
  });

describe('the outbound client — the happy path', () => {
  it('sends a GET and returns status, headers and a bounded body', async () => {
    route = () => ({ status: 200, body: '{"version":"0.8.4"}' });
    const result = await client().send(base, { method: 'GET', path: '/api/system' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.status).toBe(200);
    expect(result.bodyText).toBe('{"version":"0.8.4"}');
    expect(result.headers['content-type']).toContain('application/json');
  });

  it('sends a form POST, which is what a panel login is', async () => {
    let seen = '';
    route = (path) => {
      seen = path;
      return { status: 200, body: '{"token":"t"}' };
    };
    const result = await client().send(base, {
      method: 'POST',
      path: 'api/admin/token',
      body: { kind: 'form', value: { username: 'admin', password: 'pw' } },
    });
    expect(result.ok).toBe(true);
    expect(seen).toBe('/api/admin/token');
  });

  it('resolves a relative path against the base without letting it escape the host', async () => {
    // `..` cannot change the host — that is a property of URL resolution — but
    // it is asserted rather than assumed, because the whole design rests on an
    // adapter being unable to choose its own destination.
    const result = await client().send(base, { method: 'GET', path: '../../../etc/passwd' });
    expect(result.ok).toBe(true);
  });
});

describe('the outbound client — what an adapter cannot do', () => {
  it('refuses an absolute URL in the path', async () => {
    // An adapter naming its own host is the thing the design removes. Refused
    // rather than resolved, so a compromised or careless adapter cannot reach
    // the metadata service by returning a URL instead of a path.
    for (const path of [
      'http://169.254.169.254/latest/meta-data/',
      'https://evil.example.com/x',
      '//evil.example.com/x',
      'file:///etc/passwd',
    ]) {
      const result = await client().send(base, { method: 'GET', path });
      expect(result.ok, path).toBe(false);
      if (result.ok) continue;
      expect(result.failure).toBe('BLOCKED_TARGET');
    }
  });

  it('refuses a path that leaves the base origin by any spelling', async () => {
    // The absolute-URL test above passes with the prefix check alone, which is
    // why it did not protect this. WHATWG URL treats a backslash as a slash for
    // special schemes, so each of these resolves to another host while matching
    // neither `^scheme:` nor a leading `//`. `forBase`'s contract is that an
    // adapter cannot address another host, and the credential travels with the
    // request.
    //
    // The escape targets are deliberately LOOPBACK, which this client's policy
    // allows. Pointing them at a public host would let the address policy
    // refuse them and the test would pass with the origin assertion deleted —
    // which is exactly what the first version of it did.
    const elsewhere = `127.0.0.1:${Number(new URL(base).port) + 1}`;
    for (const path of [
      `\\\\${elsewhere}/x`,
      `\\/${elsewhere}`,
      `/\\${elsewhere}`,
      `\\\\${elsewhere}\\api\\admin\\token`,
    ]) {
      const result = await client().send(base, { method: 'GET', path });
      expect(result.ok, path).toBe(false);
      if (result.ok) continue;
      expect(result.failure, path).toBe('BLOCKED_TARGET');
    }
  });

  it('refuses a base the policy would refuse', async () => {
    const result = await client().send('http://169.254.169.254', { method: 'GET', path: '/' });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.failure).toBe('BLOCKED_TARGET');
  });
});

describe('the outbound client — resolution', () => {
  it('refuses a NAME that resolves to a forbidden address', async () => {
    // This is the rebinding defence's observable half. `localhost` passes every
    // check that can be made on the URL as written — it is a name, not a
    // literal — and is refused only after resolution shows it points at
    // loopback. A client that trusted the URL check alone would connect.
    const strict = new SafeHttpClient({
      allowLoopback: false,
      totalTimeoutMs: 2_000,
      maxResponseBytes: 1024,
      maxRetries: 0,
    });
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('no port');
    const result = await strict.send(`http://localhost:${address.port}`, {
      method: 'GET',
      path: '/',
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.failure).toBe('BLOCKED_TARGET');
  });

  it('reports a name that resolves to nothing as unreachable, not as blocked', async () => {
    // The distinction is what an operator acts on: "your DNS is wrong" and
    // "we refuse to call that" are different problems with different remedies.
    const result = await client().send('https://nexa-does-not-exist.invalid', {
      method: 'GET',
      path: '/',
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.failure).toBe('UNREACHABLE');
  });
});

describe('the outbound client — bounds', () => {
  it('gives up on a server that never answers, and does so within the deadline', async () => {
    route = () => ({ status: 200, hang: true });
    const started = Date.now();
    const result = await client({ totalTimeoutMs: 600 }).send(base, {
      method: 'GET',
      path: '/hang',
    });
    const elapsed = Date.now() - started;
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.failure).toBe('TIMEOUT');
    // BOUNDED, not merely eventual. A deadline that fires at some point is not
    // a deadline; this asserts it fired near the one configured.
    expect(elapsed).toBeLessThan(3_000);
  });

  it('stops reading a response that will not stop arriving', async () => {
    // Enforced WHILE reading. A cap applied to a completed buffer has already
    // spent the memory it was meant to protect, and a panel that streams
    // forever would take the worker down before the check ran.
    route = () => ({ status: 200, flood: true });
    const result = await client({ maxResponseBytes: 32 * 1024 }).send(base, {
      method: 'GET',
      path: '/flood',
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.failure).toBe('MALFORMED_RESPONSE');
  });

  it('never follows a redirect', async () => {
    // A 30x from an operator-configured panel is either a misconfiguration to
    // fix or somebody moving the request to a host the policy already refused.
    // Following it would re-open every question the policy answers, one hop
    // later — and the credentials would already be on the wire.
    route = () => ({
      status: 302,
      headers: { location: 'http://169.254.169.254/latest/meta-data/' },
      body: '',
    });
    const result = await client().send(base, { method: 'GET', path: '/redirect' });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.failure).toBe('MALFORMED_RESPONSE');
    expect(result.status).toBe(302);
  });
});

describe('the outbound client — retry', () => {
  it('does not retry by default', async () => {
    let calls = 0;
    route = () => {
      calls += 1;
      return { status: 401, body: '{"detail":"bad credentials"}' };
    };
    await client().send(base, { method: 'GET', path: '/api/system' });
    expect(calls).toBe(1);
  });

  it('never retries a deterministic failure, however many retries are allowed', async () => {
    // An authentication probe retried on a schedule is a credential-stuffing
    // loop pointed at the operator's own panel, and several panels lock an
    // account after enough of them. A 4xx reaches the adapter as a RESULT, so
    // the client sees a successful exchange here — the rule that matters is
    // that a refused CONNECTION to a blocked target is not retried either.
    let calls = 0;
    route = () => {
      calls += 1;
      return { status: 401, body: '{}' };
    };
    const result = await client({ maxRetries: 3 }).send(base, { method: 'GET', path: '/x' });
    expect(result.ok).toBe(true);
    expect(calls).toBe(1);

    const blocked = await client({ maxRetries: 3 }).send('http://169.254.169.254', {
      method: 'GET',
      path: '/',
    });
    expect(blocked.ok).toBe(false);
  });

  /*
   * WP15 H4. A write that timed out may have been applied; repeating it is the operation
   * layer's decision, never the transport's. A read that timed out changed nothing.
   */
  it('retries a read on a transient failure and never a write', async () => {
    let calls = 0;
    route = () => {
      calls += 1;
      return { status: 200, hang: true };
    };
    for (const method of ['POST', 'PUT', 'DELETE'] as const) {
      calls = 0;
      const result = await client({ maxRetries: 2, totalTimeoutMs: 150 }).send(base, {
        method,
        path: '/api/user',
        ...(method === 'DELETE' ? {} : { body: { kind: 'json' as const, value: {} } }),
      });
      expect(result.ok, method).toBe(false);
      if (!result.ok) expect(result.failure).toBe('TIMEOUT');
      expect(calls, `${method} was sent more than once`).toBe(1);
    }
    calls = 0;
    await client({ maxRetries: 2, totalTimeoutMs: 150 }).send(base, { method: 'GET', path: '/x' });
    expect(calls, 'a read is retried within its budget').toBe(3);
  });

  /*
   * WP15 G6. A connection that dies after a write was sent is the one failure where the
   * panel may have acted and said nothing, so it is TIMEOUT with the detail that says so —
   * never UNREACHABLE, which the operation layer treats as safe to replay.
   */
  it('reports a write whose connection reset after sending as ambiguous, and sends it once', async () => {
    let calls = 0;
    route = () => {
      calls += 1;
      return { status: 200, reset: true };
    };
    for (const method of ['POST', 'PUT', 'DELETE'] as const) {
      calls = 0;
      const result = await client({ maxRetries: 2 }).send(base, {
        method,
        path: '/api/user',
        ...(method === 'DELETE' ? {} : { body: { kind: 'json' as const, value: {} } }),
      });
      expect(result.ok, method).toBe(false);
      if (result.ok) continue;
      expect(result.failure, method).toBe('TIMEOUT');
      expect(result.detail, method).toBe('CONNECTION_LOST_AFTER_SEND');
      expect(calls, `${method} was replayed by the transport`).toBe(1);
    }
  });

  it('retries a read whose connection reset, and reports it as the socket failure it was', async () => {
    let calls = 0;
    route = () => {
      calls += 1;
      return { status: 200, reset: true };
    };
    const result = await client({ maxRetries: 2 }).send(base, { method: 'GET', path: '/x' });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.failure).toBe('UNREACHABLE');
      expect(result.detail).toBeUndefined();
    }
    expect(calls, 'a read is retried within its budget').toBe(3);

    // A POST the adapter declared a READ — a token exchange — is a read here too.
    calls = 0;
    await client({ maxRetries: 2 }).send(base, {
      method: 'POST',
      effect: 'READ',
      path: '/api/admin/token',
      body: { kind: 'form', value: { username: 'u' } },
    });
    expect(calls).toBe(3);
  });

  it('keeps a write that never connected as unreachable: nothing was sent', async () => {
    const result = await client({ maxRetries: 2, totalTimeoutMs: 500 }).send('http://127.0.0.1:9', {
      method: 'POST',
      path: '/',
      body: { kind: 'json', value: {} },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.failure).toBe('UNREACHABLE');
      expect(result.detail).toBeUndefined();
    }
  });

  it('marks a write that timed out after connecting as lost after send', async () => {
    route = () => ({ status: 200, hang: true });
    const result = await client({ totalTimeoutMs: 150 }).send(base, {
      method: 'PUT',
      path: '/api/user/x',
      body: { kind: 'json', value: {} },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.failure).toBe('TIMEOUT');
      expect(result.detail).toBe('CONNECTION_LOST_AFTER_SEND');
    }
  });

  it('bounds the attempts it does make', async () => {
    // A closed port is transient by classification, so it is the one thing a
    // retry budget applies to — and the budget is spent, not exceeded.
    const started = Date.now();
    const result = await client({ maxRetries: 2, totalTimeoutMs: 500 }).send('http://127.0.0.1:9', {
      method: 'GET',
      path: '/',
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.failure).toBe('UNREACHABLE');
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});

describe('what the client tells its caller', () => {
  it('reports a status number and never a body or a header on failure', async () => {
    // The failure shape has no free-text field at all, which is what stops a
    // `WWW-Authenticate` header or an echoed request body reaching a log, an
    // audit row or an operator's screen. Asserted structurally: the object has
    // exactly these keys.
    route = () => ({
      status: 401,
      headers: { 'www-authenticate': 'Basic realm="panel"', 'set-cookie': 'session=secret' },
      body: '{"password":"hunter2"}',
    });
    const result = await client().send('http://169.254.169.254', { method: 'GET', path: '/' });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(Object.keys(result).sort()).toEqual(['failure', 'ok', 'status']);
    expect(JSON.stringify(result)).not.toContain('hunter2');
  });
});

describe('the outbound client — content encoding (Round 6)', () => {
  const json = '{"ok":true,"price":"1035500"}';
  const get = (overrides: Partial<ConstructorParameters<typeof SafeHttpClient>[0]> = {}) =>
    client(overrides).forBase(base).send({ method: 'GET', path: '/x' });

  it('offers gzip, deflate and br', async () => {
    let offered = '';
    const original = server.listeners('request')[0] as (...args: unknown[]) => void;
    server.removeAllListeners('request');
    server.on('request', (request, response) => {
      offered = String(request.headers['accept-encoding']);
      response.end('{}');
    });
    try {
      await get();
    } finally {
      server.removeAllListeners('request');
      server.on('request', original);
    }
    expect(offered).toBe('gzip, deflate, br');
  });

  it('parses a gzip body even though the content type says nothing of it', async () => {
    route = () => ({ status: 200, headers: { 'content-encoding': 'gzip' }, raw: gzipSync(json) });
    const result = await get();
    expect(result).toMatchObject({ ok: true, bodyText: json });
  });

  it('parses a br body', async () => {
    route = () => ({
      status: 200,
      headers: { 'content-encoding': 'br' },
      raw: brotliCompressSync(json),
    });
    expect(await get()).toMatchObject({ ok: true, bodyText: json });
  });

  it('parses a deflate body, and a chain applied in order', async () => {
    route = () => ({
      status: 200,
      headers: { 'content-encoding': 'deflate' },
      raw: deflateSync(json),
    });
    expect(await get()).toMatchObject({ ok: true, bodyText: json });
    route = () => ({
      status: 200,
      headers: { 'content-encoding': 'deflate, gzip' },
      raw: gzipSync(deflateSync(json)),
    });
    expect(await get()).toMatchObject({ ok: true, bodyText: json });
  });

  it('refuses a body whose DECOMPRESSED size passes the cap, though the wire size is tiny', async () => {
    const bomb = gzipSync(Buffer.alloc(8 * 1024 * 1024, 0x61));
    expect(bomb.length).toBeLessThan(64 * 1024);
    route = () => ({ status: 200, headers: { 'content-encoding': 'gzip' }, raw: bomb });
    const result = await get({ maxResponseBytes: 256 * 1024 });
    expect(result).toMatchObject({ ok: false, failure: 'MALFORMED_RESPONSE', status: 200 });
  });

  it('refuses an encoding it cannot decode, with a failure and the status', async () => {
    route = () => ({
      status: 200,
      headers: { 'content-encoding': 'zstd' },
      raw: Buffer.from(json),
    });
    expect(await get()).toMatchObject({ ok: false, failure: 'MALFORMED_RESPONSE', status: 200 });
  });

  it('refuses a body that claims gzip and is not', async () => {
    route = () => ({
      status: 200,
      headers: { 'content-encoding': 'gzip' },
      raw: Buffer.from(json),
    });
    expect(await get()).toMatchObject({ ok: false, failure: 'MALFORMED_RESPONSE' });
  });

  it('still reads an uncompressed body', async () => {
    route = () => ({ status: 200, body: json });
    expect(await get()).toMatchObject({ ok: true, bodyText: json });
  });
});

describe('the outbound client — per-panel binding (R10 C2)', () => {
  it('honours a SHORTER per-panel deadline than the installation timeout', async () => {
    route = () => ({ status: 200, hang: true });
    const started = performance.now();
    const result = await client({ totalTimeoutMs: 5_000 })
      .forBase(base, { timeoutMs: 200 })
      .send({ method: 'GET', path: '/hang' });
    const elapsed = performance.now() - started;
    expect(result).toMatchObject({ ok: false, failure: 'TIMEOUT' });
    expect(elapsed).toBeLessThan(2_000);
  });

  it('never WIDENS the installation timeout: a longer per-panel value is clamped to it', async () => {
    route = () => ({ status: 200, hang: true });
    const started = performance.now();
    const result = await client({ totalTimeoutMs: 250 })
      .forBase(base, { timeoutMs: 30_000 })
      .send({ method: 'GET', path: '/hang' });
    const elapsed = performance.now() - started;
    expect(result).toMatchObject({ ok: false, failure: 'TIMEOUT' });
    // Without the clamp this would wait thirty seconds and the test would time out.
    expect(elapsed).toBeLessThan(2_000);
  });

  it('sends a json-text body byte for byte, with a JSON content type', async () => {
    const seen: { body: string; contentType: string | undefined }[] = [];
    const echo = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        seen.push({
          body: Buffer.concat(chunks).toString('utf8'),
          contentType: request.headers['content-type'],
        });
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end('{}');
      });
    });
    echo.listen(0, '127.0.0.1');
    await once(echo, 'listening');
    const address = echo.address();
    if (address === null || typeof address === 'string') throw new Error('no port');
    try {
      // Key order, spacing and a big number a second JSON.stringify would not reproduce.
      const text = '{"b":"1","a":  2,"n":"18446744073709551615","fa":"سلام"}';
      const result = await client()
        .forBase(`http://127.0.0.1:${address.port}`)
        .send({ method: 'POST', path: '/x', body: { kind: 'json-text', text } });
      expect(result.ok).toBe(true);
      expect(seen).toEqual([{ body: text, contentType: 'application/json; charset=utf-8' }]);
    } finally {
      echo.closeAllConnections();
      echo.close();
    }
  });

  it('sends a file as multipart: bytes unchanged, and no field can forge a header', async () => {
    let received = Buffer.alloc(0);
    let type = '';
    const echo = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        received = Buffer.concat(chunks);
        type = request.headers['content-type'] ?? '';
        response.end('{}');
      });
    });
    echo.listen(0, '127.0.0.1');
    await once(echo, 'listening');
    const address = echo.address();
    if (address === null || typeof address === 'string') throw new Error('no port');
    try {
      const bytes = new Uint8Array([0, 255, 13, 10, 45, 45, 1]);
      await client()
        .forBase(`http://127.0.0.1:${address.port}`)
        .send({
          method: 'POST',
          path: '/x',
          body: {
            kind: 'multipart',
            parts: [
              { name: 'message', value: 'سلام\r\nدوم' },
              {
                name: 'files',
                fileName: 'a"\r\nX-Evil: 1.png',
                contentType: 'image/png',
                bytes,
              },
            ],
          },
        });
      const boundary = /^multipart\/form-data; boundary=(nexa-[0-9a-f-]+)$/.exec(type)?.[1];
      expect(boundary).toBeDefined();
      expect(received.includes(Buffer.from(bytes))).toBe(true);
      const text = received.toString('utf8');
      expect(text).toContain('سلام\r\nدوم');
      expect(text).toContain('filename="a___X-Evil: 1.png"');
      expect(text.split(`--${boundary}`)).toHaveLength(4);
      expect(text).not.toMatch(/\r\nX-Evil/);
    } finally {
      echo.closeAllConnections();
      echo.close();
    }
  });

  it('returns the bytes of a file answer, and refuses one above its limit', async () => {
    const raw = Buffer.from([0, 1, 254, 255]);
    route = () => ({ status: 200, raw });
    const http = client().forBase(base);
    const small = await http.send({ method: 'GET', path: '/f', file: { maxBytes: 16 } });
    expect(small.ok && [...small.bodyBytes!]).toEqual([0, 1, 254, 255]);
    expect(small.ok && small.bodyText).toBe('');
    route = () => ({ status: 200, raw: Buffer.alloc(64) });
    const large = await http.send({ method: 'GET', path: '/f', file: { maxBytes: 16 } });
    expect(large.ok).toBe(false);
  });
});
