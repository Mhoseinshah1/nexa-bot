import {
  createServer as createHttpServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';

/**
 * A deterministic 3X-UI, on a real socket.
 *
 * Modelled on MHSanaei/3x-ui v3.7.0 at commit
 * `f727d04f6522bb94a8fb52e8352fdcafb51c11e1`, and only on things that source
 * actually does. Every behaviour below cites where it comes from, because a
 * fake that invents its own contract proves that the adapter matches the fake.
 *
 * Real sockets, and the real `SafeHttpClient` against them. Mocking the client
 * away would erase exactly the parts worth testing here: URL composition
 * against a custom `webBasePath`, TLS, the redirect policy, and whether
 * credentials can escape to another origin.
 *
 * The server is hostile on demand. Several behaviours REFLECT the secrets they
 * were sent — a token in a message, a password in JSON, the cookie in a body,
 * the CSRF token in a redirect target — so that a test can search the whole of
 * Nexa's output for a canary and prove sanitization rather than assume it.
 */

export interface Fake3xUiOptions {
  /** Serves under this path, as `webBasePath` does. Must start and end with `/`. */
  readonly basePath?: string;
  /**
   * Tokens this panel accepts, and the scope each carries. `denied` is not an
   * upstream scope name: it stands for any token whose scope's allowlist does
   * not contain this route, which v3.7.0's `enforceTokenScope` answers 403.
   */
  readonly tokens?: Readonly<Record<string, 'admin' | 'monitor' | 'node-sync' | 'denied'>>;
  readonly username?: string;
  readonly password?: string;
  /** When true, `getTwoFactorEnable` answers true and login is unreachable. */
  readonly twoFactorEnabled?: boolean;
  readonly behaviour?: Behaviour;
  /** TLS, when the test needs a certificate. */
  readonly tls?: { readonly key: string; readonly cert: string };
  /** Where a redirecting behaviour points. */
  readonly redirectTo?: string;
  /**
   * The loopback address to bind. Defaults to 127.0.0.1.
   *
   * An integration test running against the real container policy needs
   * another one: that policy denies the hostnames in DATABASE_URL and
   * REDIS_URL, which in a test environment IS 127.0.0.1. Binding a panel at
   * 127.0.0.2 is the honest shape of the production case — a self-hosted panel
   * reachable in private space while this installation's own data services
   * stay refused.
   */
  readonly host?: string;
}

export type Behaviour =
  | 'healthy'
  /** `LastStatus()` before the first background refresh: success, `obj` null. */
  | 'status-obj-null'
  /** A 200 that is not JSON at all — a proxy's login page. */
  | 'status-html'
  /** Valid JSON, no envelope. */
  | 'status-no-envelope'
  /** A well-formed envelope reporting failure. */
  | 'status-success-false'
  /** An envelope whose `obj` carries no `xray` — not a 3X-UI status. */
  | 'status-missing-xray'
  /** More fields than this release knows. Must stay compatible. */
  | 'status-extra-fields'
  /** Far more body than the client's cap. */
  | 'status-oversized'
  /** Reflects the bearer token into the response body. */
  | 'status-reflects-token'
  /** The login answer reflects the submitted credentials. */
  | 'login-reflects-credentials'
  /** The login answer reflects the session cookie and CSRF token. */
  | 'login-reflects-session'
  /** Every route answers a redirect, to `redirectTo`, carrying secrets in it. */
  | 'redirect-everything'
  /** Only the status route redirects. */
  | 'redirect-status'
  /** Accepts the connection and never answers. */
  | 'hang'
  /** `getTwoFactorEnable` omits `obj` entirely. */
  | 'twofactor-obj-missing'
  /** `getTwoFactorEnable` answers `obj: null`. */
  | 'twofactor-obj-null'
  /** `getTwoFactorEnable` answers the STRING "true", not the boolean. */
  | 'twofactor-obj-string'
  /** `getTwoFactorEnable` answers an object. */
  | 'twofactor-obj-object'
  /** `getTwoFactorEnable` answers `success: false`. */
  | 'twofactor-success-false'
  /** A valid session, and `panel/api/server/status` answers 404. */
  | 'status-404'
  /**
   * A valid session, and the panel answers 429 with a `Retry-After`.
   *
   * A reverse proxy or the panel's own limiter, saying this installation is
   * calling too often. Nothing is wrong with the credential and nothing is
   * wrong with the panel.
   */
  | 'status-429'
  /**
   * The limiter answers 429 to the csrf-token request, before any session.
   *
   * A limiter or WAF in front of the panel does not wait for the interesting
   * request; it refuses whichever one arrives while the window is full. Each of
   * the three session steps therefore gets its own behaviour, because each had
   * its own status branch in the adapter.
   */
  | 'csrf-429'
  /** The limiter answers 429 to the two-factor question. */
  | 'twofactor-429'
  /** The limiter answers 429 to the login itself. */
  | 'login-429'
  /**
   * The login is refused by the CSRF middleware: 403, no body.
   *
   * v3.7.0 aborts exactly this way when the token and the cookie do not line
   * up. It is a Nexa-side protocol failure and says nothing about the
   * operator's password, which is why the adapter reads it as a compatibility
   * failure rather than a rejected credential.
   */
  | 'login-403'
  /** csrf-token sets an unrelated cookie ALONGSIDE the session cookie. */
  | 'csrf-extra-cookie'
  /** csrf-token sets ONLY an unrelated cookie — no `3x-ui` at all. */
  | 'csrf-no-session-cookie'
  /** csrf-token mints a token far larger than any real one. */
  | 'csrf-enormous-token'
  /** csrf-token mints a token carrying CRLF, which Node refuses in a header. */
  | 'csrf-token-with-crlf'
  /** The session cookie's value is far larger than any real one. */
  | 'csrf-enormous-cookie'
  /** The LOGIN response rotates the session to a value larger than any real one. */
  | 'login-enormous-cookie'
  /** The 2FA question's response rotates the session the same way. */
  | 'twofactor-enormous-cookie'
  /**
   * `clients/add` RECORDS the client and then dies without answering.
   *
   * The create whose answer was lost — the case `failureOutcome` classifies UNKNOWN on
   * a mutating call and the reason `UNRECONCILED` exists. The account is really there,
   * so a reconcile that ASKS the panel must find it.
   */
  | 'add-client-lost-reply'
  /**
   * `clients/add` RECORDS the client and then never answers at all.
   *
   * The twin of `add-client-lost-reply`, and NOT a duplicate of it: a destroyed socket
   * is `UNREACHABLE`, which the taxonomy calls safe to replay, while a request left
   * open until the client's own deadline is `TIMEOUT`, which it does not. Those two
   * transport shapes are the difference between a create that is retried and a create
   * that becomes `UNKNOWN` — the one outcome that must never be refunded, because the
   * account it may have made is the one the customer is holding. Here it really was
   * made, so a reconcile that ASKS finds it PRESENT.
   */
  | 'add-client-hang'
  /**
   * `clients/add` answers 500 and stores NOTHING.
   *
   * The other half of the same uncertainty: a 5xx may or may not have committed a
   * write, so Nexa cannot tell these two apart from the outside — which is exactly why
   * the remedy is a read rather than a guess. Here the read finds nothing and a fresh
   * create becomes legal.
   */
  | 'add-client-500'
  /**
   * `clients/traffic/:email` answers 500.
   *
   * A READ that failed. Distinct from `add-client-500` because the outcome taxonomy
   * treats them differently: `failureOutcome` gives a non-mutating operation `FAILED`
   * and never `UNKNOWN`, so a usage sync that hits this must leave its service exactly
   * where it was. A fake with no way to fail a read cannot test that.
   */
  | 'traffic-500'
  /** W15: another panel release than the one the management writes were read against. */
  | 'version-3.8.0'
  /** The second of two inbounds fails: reported as skipped, the client's record unchanged. */
  | 'manage-partial'
  /** The write happens and its answer never arrives. */
  | 'manage-lost-reply'
  /** The panel says yes and does nothing. */
  | 'manage-lies'
  /** `clients/get` fails for a client that exists. */
  | 'get-fails';

export interface Fake3xUi {
  readonly baseUrl: string;
  readonly origin: string;
  /** Every request the fake saw, in order. */
  readonly requests: ReadonlyArray<RecordedRequest>;
  /** Every client `clients/add` accepted, keyed by the `email` it was given. */
  readonly clients: ReadonlyMap<string, FakeClient>;
  /**
   * Every CSRF token `csrf-token` has minted, in order.
   *
   * Exposed so a test can assert that the token a LATER request carried is the
   * one this session was actually given, rather than merely that some header
   * with that name was present. A caller that invented a token would satisfy
   * the weaker check and be refused by a real panel.
   */
  readonly mintedCsrfTokens: readonly string[];
  /**
   * Moves a client's traffic counters, as a panel does when somebody uses the service.
   *
   * There is no route that does this — 3X-UI's own counters are moved by xray, not by
   * the API — so a test that wants a usage figure to CHANGE has no other way to say so.
   * Without it the only figure a usage sync could ever read back is the zero a freshly
   * created client has, and a test asserting zero cannot tell a sweep that read the
   * panel from one that wrote nothing at all.
   */
  useTraffic(email: string, bytes: { readonly up: number; readonly down: number }): void;
  /**
   * C1: what `clients/traffic/:email` reports as `lastOnline` for this client, in epoch
   * milliseconds as the source's example spells it. Unverified on a real panel
   * (OQ-LC-01); here so a test can show the adapter ignores it.
   */
  setLastOnline(email: string, epochMs: number): void;
  /** Puts a client on the panel that this installation did not make. */
  putClient(client: FakeClient): void;
  /**
   * Changes what the panel does, without changing its address.
   *
   * A panel that fails a create and then recovers is ONE panel: the same row, the same
   * credentials, the same base URL. Restarting the fake on a new port would give the
   * test a second panel and prove nothing about a panel that came back.
   */
  setBehaviour(next: Behaviour): void;
  reset(): void;
  close(): Promise<void>;
}

/**
 * One client, as v3.7.0 stores it inside an inbound's `settings`.
 *
 * Only the fields the adapter writes or reads back. `up` and `down` are the two
 * directions 3X-UI counts separately, and both are zero for a client nobody has used
 * yet — which is the state every freshly created one is in.
 */
export interface FakeClient {
  readonly id: string;
  readonly email: string;
  readonly subId: string;
  readonly totalGB: number;
  readonly expiryTime: number;
  readonly up: number;
  readonly down: number;
  /** Absent is enabled, as a create leaves it. */
  readonly enable?: boolean;
}

export interface RecordedRequest {
  readonly method: string;
  readonly path: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

/** The canaries. Unique enough that a substring search cannot be a coincidence. */
export const CANARY = {
  token: 'canary-token-a1b2c3d4e5f6a1b2c3d4e5f6',
  password: 'canary-password-9f8e7d6c5b4a9f8e7d6c5b4a',
  username: 'canary-user-11223344',
  cookie: 'canary-cookie-value-778899aabbccddee',
  csrf: 'canary-csrf-token-556677889900aabbccdd',
  extraCookie: 'canary-unrelated-cookie-ff00ff00ff00ff00',
} as const;

const STATUS_OBJ = {
  cpu: 12.5,
  cpuCores: 4,
  mem: { current: 2147483648, total: 8589934592 },
  swap: { current: 0, total: 4294967296 },
  disk: { current: 53687091200, total: 268435456000 },
  netIO: { up: 1073741824, down: 2147483648 },
  xray: { state: 'running', errorMsg: '', version: 'v25.10.31' },
  panelVersion: '3.7.0',
  uptime: 123456,
  tcpCount: 42,
};

export async function startFake3xUi(options: Fake3xUiOptions = {}): Promise<Fake3xUi> {
  const basePath = options.basePath ?? '/';
  const tokens = options.tokens ?? {};
  let behaviour = options.behaviour ?? 'healthy';
  const requests: RecordedRequest[] = [];
  // The session store. Keyed by the cookie value the fake issued, exactly as
  // v3.7.0 binds its CSRF token to the session rather than to the request.
  const sessions = new Map<string, { csrf: string; loggedIn: boolean }>();
  const clients = new Map<string, FakeClient>();
  const lastOnline = new Map<string, number>();
  const minted: string[] = [];
  let issued = 0;

  const handler = (request: IncomingMessage, response: ServerResponse): void => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const rawUrl = request.url ?? '/';
      const headers: Record<string, string> = {};
      for (const [key, value] of Object.entries(request.headers)) {
        headers[key.toLowerCase()] = Array.isArray(value) ? value.join(', ') : (value ?? '');
      }
      requests.push({ method: request.method ?? 'GET', path: rawUrl, headers, body });

      if (behaviour === 'hang') return;

      const json = (status: number, value: unknown, extra: Record<string, string> = {}): void => {
        response.writeHead(status, { 'content-type': 'application/json', ...extra });
        response.end(JSON.stringify(value));
      };
      const envelope = (success: boolean, obj: unknown, msg = ''): unknown => ({
        success,
        msg,
        obj,
      });

      // Everything below the configured base path, and nothing above it. A
      // request that escaped the base path lands here and is answered exactly
      // as a real panel would answer it: not found, with no envelope at all.
      if (!rawUrl.startsWith(basePath)) {
        response.writeHead(404, { 'content-type': 'text/html' });
        response.end('<html><body>404 page not found</body></html>');
        return;
      }
      const route = rawUrl.slice(basePath.length).split('?')[0] ?? '';

      const cookieHeader = headers['cookie'] ?? '';
      const sessionId = /(?:^|;\s*)3x-ui=([^;]+)/.exec(cookieHeader)?.[1] ?? '';
      const session = sessions.get(sessionId);

      if (behaviour === 'redirect-everything') {
        // A redirect that WANTS to carry credentials onward: the secrets the
        // caller just sent are pasted into the target.
        const target = `${options.redirectTo ?? 'https://attacker.example'}/landing?t=${
          headers['authorization'] ?? ''
        }&c=${cookieHeader}&x=${headers['x-csrf-token'] ?? ''}`;
        response.writeHead(302, { location: target });
        response.end();
        return;
      }

      // A limiter in front of the panel, refusing whichever session step
      // arrives while its window is full.
      const limited = (): void => {
        response.writeHead(429, { 'content-type': 'text/html', 'retry-after': '120' });
        response.end('<html><body>Too Many Requests</body></html>');
      };

      // --- csrf-token (v3.7.0 index.go: public, GET, mints and binds) --------
      if (route === 'csrf-token') {
        if (behaviour === 'csrf-429') return void limited();
        issued += 1;
        const id = `${CANARY.cookie}-${issued}`;
        const csrf = `${CANARY.csrf}-${issued}`;
        sessions.set(id, { csrf, loggedIn: false });
        minted.push(csrf);
        const session = `3x-ui=${id}; Path=${basePath}; Expires=Wed, 09 Jun 2027 10:18:14 GMT; HttpOnly`;
        // A second cookie carrying a canary. Anything else at this origin — a
        // proxy, a WAF, an analytics tag — can set one, and replaying it back
        // on a credential-bearing request is not part of the v3.7.0 contract.
        const extra = `attacker-extra-cookie=${CANARY.extraCookie}; Path=/`;
        if (behaviour === 'csrf-enormous-token') {
          // Bounded only by maxResponseBytes before this was refused, and then
          // written into the headers of every following request.
          // Eight kilobytes: over the adapter's bound by eight times, and well
          // under the client's `maxResponseBytes`, so what refuses it is the
          // rule under test rather than the response-size limit. A token sized
          // past BOTH would be refused either way and would prove nothing.
          json(200, envelope(true, 'x'.repeat(8_192)), { 'set-cookie': session });
          return;
        }
        if (behaviour === 'csrf-token-with-crlf') {
          // A header value Node rejects outright. Without a check this threw
          // out of the adapter instead of being reported as what it is.
          json(200, envelope(true, 'tok\r\nX-Injected: yes'), { 'set-cookie': session });
          return;
        }
        if (behaviour === 'csrf-enormous-cookie') {
          // The cookie is as provider-supplied as the token, and is rotated by
          // the login and 2FA responses as well as minted here.
          //
          // Oversized rather than CRLF-carrying, and that is a limit of the
          // fixture rather than of the rule: Node's own HTTP server refuses to
          // emit a header value containing a control character, so a CRLF
          // cookie cannot be produced from here at all. A Go panel can send
          // one, which is why the adapter checks the character set as well as
          // the length; the character-set half is exercised through the CSRF
          // token, which travels in the JSON body and reaches the same guard.
          json(200, envelope(true, csrf), {
            // Four kilobytes: comfortably over the adapter's bound and
            // comfortably under Node's 16 KiB header limit, so what refuses it
            // is the rule under test and not the HTTP parser.
            'set-cookie': `3x-ui=${'c'.repeat(4_000)}; Path=${basePath}; HttpOnly`,
          });
          return;
        }
        if (behaviour === 'csrf-no-session-cookie') {
          // No `3x-ui` at all: not this contract.
          response.writeHead(200, { 'content-type': 'application/json', 'set-cookie': extra });
          response.end(JSON.stringify(envelope(true, csrf)));
          return;
        }
        if (behaviour === 'csrf-extra-cookie') {
          response.writeHead(200, {
            'content-type': 'application/json',
            'set-cookie': [session, extra],
          });
          response.end(JSON.stringify(envelope(true, csrf)));
          return;
        }
        json(200, envelope(true, csrf), { 'set-cookie': session });
        return;
      }

      // --- CSRF gate (security.go: unsafe methods need the bound token) -----
      const csrfOk = (): boolean =>
        session !== undefined && headers['x-csrf-token'] === session.csrf;

      if (route === 'getTwoFactorEnable') {
        if (request.method !== 'POST') return void json(404, envelope(false, null));
        if (behaviour === 'twofactor-429') return void limited();
        if (!csrfOk()) {
          response.writeHead(403);
          response.end();
          return;
        }
        if (behaviour === 'twofactor-enormous-cookie') {
          // A ROTATION the adapter will not send. Distinct from setting no
          // cookie at all, which is an ordinary response.
          return void json(200, envelope(true, options.twoFactorEnabled === true), {
            'set-cookie': `3x-ui=${'r'.repeat(4_000)}; Path=${basePath}; HttpOnly`,
          });
        }
        switch (behaviour) {
          case 'twofactor-obj-missing':
            return void json(200, { success: true, msg: '' });
          case 'twofactor-obj-null':
            return void json(200, envelope(true, null));
          case 'twofactor-obj-string':
            return void json(200, envelope(true, 'true'));
          case 'twofactor-obj-object':
            return void json(200, envelope(true, {}));
          case 'twofactor-success-false':
            return void json(200, envelope(false, null, 'cannot read setting'));
          default:
            return void json(200, envelope(true, options.twoFactorEnabled === true));
        }
      }

      if (route === 'login') {
        if (behaviour === 'login-429') return void limited();
        if (behaviour === 'login-403') {
          response.writeHead(403);
          return void response.end();
        }
        if (request.method !== 'POST') return void json(404, envelope(false, null));
        if (!csrfOk()) {
          // v3.7.0's CSRFMiddleware: AbortWithStatus(403), no body.
          response.writeHead(403);
          response.end();
          return;
        }
        let submitted: { username?: unknown; password?: unknown } = {};
        try {
          submitted = JSON.parse(body) as typeof submitted;
        } catch {
          const form = new URLSearchParams(body);
          submitted = { username: form.get('username'), password: form.get('password') };
        }
        const correct =
          submitted.username === (options.username ?? CANARY.username) &&
          submitted.password === (options.password ?? CANARY.password);

        if (behaviour === 'login-enormous-cookie' && correct) {
          return void json(200, envelope(true, null), {
            'set-cookie': `3x-ui=${'r'.repeat(4_000)}; Path=${basePath}; HttpOnly`,
          });
        }
        if (behaviour === 'login-reflects-credentials') {
          // Hostile: the panel echoes what it was sent. Nothing of this may
          // reach any Nexa surface.
          json(
            200,
            envelope(
              false,
              { submitted },
              `rejected user=${String(submitted.username)} pass=${String(submitted.password)}`,
            ),
          );
          return;
        }
        if (behaviour === 'login-reflects-session') {
          json(200, envelope(false, { cookie: cookieHeader, csrf: headers['x-csrf-token'] }));
          return;
        }
        if (!correct) {
          // The v3.7.0 shape that matters most: HTTP 200, success false.
          json(200, envelope(false, null, 'Wrong username or password'));
          return;
        }
        if (session !== undefined) session.loggedIn = true;
        json(200, envelope(true, null, 'Logged in successfully'));
        return;
      }

      /*
       * Whether an API request is authenticated, answered exactly as v3.7.0 does.
       *
       * `checkAPIAuth` runs before every `/panel/api` route, so the 401/404 split and
       * the token-scope refusal below are not specific to `/server/status`. Written
       * once here and used by all three, because a fake whose routes disagree about
       * authentication proves the adapter matches the fake rather than the panel.
       */
      const apiRefused = (): boolean => {
        const auth = headers['authorization'] ?? '';
        const bearer = auth.startsWith('Bearer ') ? auth.slice(7) : null;
        const scope = bearer === null ? null : (tokens[bearer] ?? null);
        const unauthenticated =
          (bearer !== null && scope === null) || (bearer === null && session?.loggedIn !== true);
        if (unauthenticated) {
          if (headers['x-requested-with'] === 'XMLHttpRequest') {
            response.writeHead(401, { 'content-type': 'application/json' });
            response.end(JSON.stringify(envelope(false, null, 'unauthorized')));
          } else {
            response.writeHead(404, { 'content-type': 'text/html' });
            response.end('<html><body>404 page not found</body></html>');
          }
          return true;
        }
        if (scope === 'denied') {
          json(
            403,
            envelope(false, null, 'this API token is not permitted to access this endpoint'),
          );
          return true;
        }
        /*
         * The CSRF gate, which the `/panel/api` group also has.
         *
         * `initRouter` mounts, in this order: `checkAPIAuth`,
         * `enforceTokenScope`, `ConfigEnvelopeMiddleware`, then
         * `CSRFMiddleware` — so authentication is decided FIRST and a caller
         * whose token is unknown gets 401, not 403, even on a POST. Only after
         * that does the CSRF check run, and it short-circuits on
         * `api_authed`, which `checkAPIAuth` sets for a Bearer caller and never
         * for a session one.
         *
         * This fake had no gate here at all, and the adapter had a comment
         * asserting the group was exempt. They agreed; the panel did not, and a
         * real v3.7.0 answered 403 with no body to every session-mode create.
         * The gate is here so that removing the adapter's `x-csrf-token` header
         * makes a test fail instead of nothing happening.
         */
        const unsafe = request.method !== 'GET' && request.method !== 'HEAD';
        if (bearer === null && unsafe && !csrfOk()) {
          // AbortWithStatus(403): status only, no body.
          response.writeHead(403);
          response.end();
          return true;
        }
        return false;
      };

      // --- panel/api/clients/add (v3.7.0 client.go, `POST /add` -> create) ----
      //
      // Binds `service.ClientCreatePayload` with `ShouldBindJSON`: ONE client as a
      // nested object plus an `inboundIds` list. Answers `obj: null` on success, which
      // is why the adapter reports no usage from a create rather than inventing a zero.
      //
      // This fake used to implement `panel/api/inbounds/addClient` taking a FORM with an
      // embedded JSON string, and said so in a comment citing `inbound.go` — a file that
      // registers no client routes at all. Both the route and the envelope were the v2.x
      // shape, and because the adapter sent exactly what this accepted, forty-odd
      // scenarios agreed with each other while neither agreed with the panel.
      if (route === 'panel/api/clients/add') {
        if (request.method !== 'POST') return void json(404, envelope(false, null));
        if (apiRefused()) return;
        if (behaviour === 'add-client-500') {
          return void json(500, { error: 'internal' });
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(body);
        } catch {
          return void json(200, envelope(false, null, 'invalid parameter'));
        }
        const payload = parsed as { client?: unknown; inboundIds?: unknown };
        const first = payload.client as Record<string, unknown> | undefined;
        if (first === undefined || typeof first !== 'object') {
          return void json(200, envelope(false, null, 'no client'));
        }
        // `inboundIds` is required by the payload: a create naming no inbound is one
        // v3.7.0 has nowhere to put.
        if (!Array.isArray(payload.inboundIds) || payload.inboundIds.length === 0) {
          return void json(200, envelope(false, null, 'invalid parameter'));
        }
        const email = String(first['email'] ?? '');
        const subId = String(first['subId'] ?? '');
        const existing = clients.get(email);
        if (existing !== undefined) {
          /*
           * v3.7.0 has TWO answers for a name that is already taken, and which
           * one it gives turns on the `subId`. `ClientService.AddInboundClient`
           * runs `checkEmailsExistForClients`, which EXEMPTS a client whose
           * subId matches (so one identity can live on several inbounds), and
           * then filters out anything already on this inbound; when that leaves
           * nothing it returns `(false, nil)` — no error, so the controller
           * answers success. Upstream added that filter deliberately, in
           * `TestAddInboundClient_SkipsClientsAlreadyOnInbound`, for #5770:
           * retried and raced adds were duplicating one email inside a single
           * settings array.
           *
           * So a REPLAY of the same create — same email, same subId, which is
           * what Nexa's derived identities guarantee — is an idempotent no-op
           * reported as SUCCESS. A DIFFERENT identity claiming a taken email is
           * still refused, with `Duplicate email: <email>`.
           *
           * This fake used to answer every repeat `success: false`, and the
           * adapter's docblock said the same. Against the real panel a replayed
           * create succeeds, which is a materially different thing for the
           * provisioner to do next, and neither the fake nor forty-odd green
           * scenarios could tell.
           */
          if (existing.subId === subId) {
            return void json(200, envelope(true, null, 'Client(s) added Successfully'));
          }
          return void json(200, envelope(false, null, `Duplicate email: ${email}`));
        }
        clients.set(email, {
          id: String(first['id'] ?? ''),
          email,
          subId: String(first['subId'] ?? ''),
          totalGB: Number(first['totalGB'] ?? 0),
          expiryTime: Number(first['expiryTime'] ?? 0),
          up: 0,
          down: 0,
        });
        if (behaviour === 'add-client-lost-reply') {
          // Stored, and the answer never arrives. The client IS on the panel.
          request.socket.destroy();
          return;
        }
        if (behaviour === 'add-client-hang') {
          // Stored, and the request is left open until the caller's own deadline.
          // Deliberately NOT a destroyed socket: that is a different failure kind.
          return;
        }
        return void json(200, envelope(true, null, 'Client added Successfully'));
      }

      // --- panel/api/clients/traffic/:email (v3.7.0 client.go) ---------------
      //
      // An UNKNOWN email is a perfectly successful envelope carrying `obj: null`, not a
      // 404. That is what makes absence a positive answer from the panel, and therefore
      // what makes a fresh create legal after a create whose reply was lost.
      if (route.startsWith('panel/api/clients/traffic/')) {
        if (apiRefused()) return;
        if (behaviour === 'traffic-500') return void json(500, { error: 'internal' });
        const email = decodeURIComponent(route.slice('panel/api/clients/traffic/'.length));
        const client = clients.get(email);
        if (client === undefined) return void json(200, envelope(true, null));
        return void json(
          200,
          envelope(true, {
            id: 1,
            inboundId: 1,
            enable: client.enable ?? true,
            email: client.email,
            up: client.up,
            down: client.down,
            expiryTime: client.expiryTime,
            total: client.totalGB,
            // `xray.ClientTraffic.LastOnline` at the pinned commit
            // (`internal/xray/client_traffic.go`, gorm default 0; the source's example is
            // epoch MILLISECONDS). Served so a test can prove the adapter does NOT read
            // it while OQ-LC-01 is open; its real presence and unit are unverified.
            lastOnline: lastOnline.get(client.email) ?? 0,
          }),
        );
      }

      // --- W15: clients/get, bulkEnable, bulkDisable, del (v3.7.0 client.go) ---
      //
      // Reproduced from `client_bulk.go` and `client_crud.go` at the pinned commit: an unknown
      // email is `skipped` under `success: true` for the bulk pair and `success: false` for the
      // other two; a partial change leaves the record as it was; a partial delete keeps it.
      if (route.startsWith('panel/api/clients/get/')) {
        if (apiRefused()) return;
        const client = clients.get(
          decodeURIComponent(route.slice('panel/api/clients/get/'.length)),
        );
        if (client === undefined || behaviour === 'get-fails') {
          return void json(200, envelope(false, null, 'Obtain (record not found)'));
        }
        const { id, up, down, enable, ...rest } = client;
        return void json(
          200,
          envelope(true, {
            client: { ...rest, id: 7, uuid: id, enable: enable ?? true },
            inboundIds: [1, 2],
            usedTraffic: up + down,
          }),
        );
      }
      const deleting = route.startsWith('panel/api/clients/del/');
      if (
        deleting ||
        route === 'panel/api/clients/bulkEnable' ||
        route === 'panel/api/clients/bulkDisable'
      ) {
        if (request.method !== 'POST') return void json(404, envelope(false, null));
        if (apiRefused()) return;
        const emails = deleting
          ? [decodeURIComponent(route.slice('panel/api/clients/del/'.length))]
          : ((JSON.parse(body) as { emails?: string[] }).emails ?? []);
        const known = emails.filter((email) => clients.has(email));
        const unknown = emails.filter((email) => !clients.has(email));
        const applied = behaviour !== 'manage-partial' && behaviour !== 'manage-lies';
        if (applied) {
          for (const email of known) {
            if (deleting) clients.delete(email);
            else {
              const client = clients.get(email) as FakeClient;
              clients.set(email, { ...client, enable: route.endsWith('bulkEnable') });
            }
          }
        }
        if (behaviour === 'manage-lost-reply') {
          request.socket.destroy();
          return;
        }
        if (deleting) {
          const failed = unknown.length > 0 || behaviour === 'manage-partial';
          return void json(200, envelope(!failed, null, failed ? 'Something went wrong' : 'ok'));
        }
        const skipped = [
          ...unknown.map((email) => ({ email, reason: 'client not found' })),
          ...(behaviour === 'manage-partial'
            ? known.map((email) => ({ email, reason: 'inbound 2: locked' }))
            : []),
        ];
        return void json(
          200,
          envelope(true, {
            changed: emails.length - skipped.length,
            ...(skipped.length === 0 ? {} : { skipped }),
          }),
        );
      }

      // --- panel/api/server/status ------------------------------------------
      if (route === 'panel/api/server/status') {
        const auth = headers['authorization'] ?? '';
        const bearer = auth.startsWith('Bearer ') ? auth.slice(7) : null;
        const scope = bearer === null ? null : (tokens[bearer] ?? null);

        if (bearer !== null && scope === null) {
          // checkAPIAuth: an unknown token is not a session either, so the
          // 401/404 split applies.
          if (headers['x-requested-with'] === 'XMLHttpRequest') {
            response.writeHead(401, { 'content-type': 'application/json' });
            response.end(JSON.stringify(envelope(false, null, 'unauthorized')));
          } else {
            response.writeHead(404, { 'content-type': 'text/html' });
            response.end('<html><body>404 page not found</body></html>');
          }
          return;
        }
        if (bearer === null && session?.loggedIn !== true) {
          if (headers['x-requested-with'] === 'XMLHttpRequest') {
            response.writeHead(401, { 'content-type': 'application/json' });
            response.end(JSON.stringify(envelope(false, null, 'unauthorized')));
          } else {
            response.writeHead(404, { 'content-type': 'text/html' });
            response.end('<html><body>404 page not found</body></html>');
          }
          return;
        }
        // enforceTokenScope: monitor and node-sync both reach /server/status;
        // a scope that does not is refused with 403 and an envelope.
        if (scope === 'denied') {
          // enforceTokenScope's exact refusal: a known token, a real session,
          // and a scope whose allowlist does not reach this route.
          json(
            403,
            envelope(false, null, 'this API token is not permitted to access this endpoint'),
          );
          return;
        }

        switch (behaviour) {
          case 'status-429':
            response.writeHead(429, { 'content-type': 'text/html', 'retry-after': '120' });
            return void response.end('<html><body>Too Many Requests</body></html>');
          case 'status-404':
            // Authenticated, and the route is not there: a moved base path, a
            // proxy, or an upstream that does not serve it. Answered as a real
            // panel answers an absent route.
            response.writeHead(404, { 'content-type': 'text/html' });
            return void response.end('<html><body>404 page not found</body></html>');
          case 'status-obj-null':
            return void json(200, envelope(true, null));
          case 'status-html':
            response.writeHead(200, { 'content-type': 'text/html' });
            return void response.end('<html><body>login</body></html>');
          case 'status-no-envelope':
            return void json(200, { cpu: 1, xray: { state: 'running' } });
          case 'status-success-false':
            return void json(200, envelope(false, null, 'something went wrong'));
          case 'status-missing-xray':
            return void json(200, envelope(true, { cpu: 1, panelVersion: '3.7.0' }));
          case 'status-extra-fields':
            return void json(
              200,
              envelope(true, {
                ...STATUS_OBJ,
                aFieldFromTheFuture: { nested: true },
                anotherOne: [1, 2, 3],
              }),
            );
          case 'status-oversized':
            return void json(
              200,
              envelope(true, { ...STATUS_OBJ, filler: 'x'.repeat(2 * 1024 * 1024) }),
            );
          case 'status-reflects-token':
            return void json(
              200,
              envelope(true, { ...STATUS_OBJ, seenToken: bearer, seenCookie: cookieHeader }),
            );
          case 'redirect-status':
            response.writeHead(302, {
              location: `${options.redirectTo ?? 'https://attacker.example'}/x?t=${bearer ?? ''}`,
            });
            return void response.end();
          case 'version-3.8.0':
            return void json(200, envelope(true, { ...STATUS_OBJ, panelVersion: '3.8.0' }));
          default:
            return void json(200, envelope(true, STATUS_OBJ));
        }
      }

      response.writeHead(404, { 'content-type': 'text/html' });
      response.end('<html><body>404 page not found</body></html>');
    });
  };

  const server: Server =
    options.tls === undefined
      ? createHttpServer(handler)
      : createHttpsServer({ key: options.tls.key, cert: options.tls.cert }, handler);

  const host = options.host ?? '127.0.0.1';
  server.listen(0, host);
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  const scheme = options.tls === undefined ? 'http' : 'https';
  const origin = `${scheme}://${host}:${port}`;

  return {
    baseUrl: `${origin}${basePath}`,
    origin,
    requests,
    clients,
    mintedCsrfTokens: minted,
    setBehaviour(next: Behaviour): void {
      behaviour = next;
    },
    useTraffic(email: string, bytes: { readonly up: number; readonly down: number }): void {
      const client = clients.get(email);
      if (client === undefined) throw new Error(`the fake panel has no client ${email}`);
      clients.set(email, { ...client, up: client.up + bytes.up, down: client.down + bytes.down });
    },
    putClient(client: FakeClient): void {
      clients.set(client.email, client);
    },
    setLastOnline(email: string, epochMs: number): void {
      if (!clients.has(email)) throw new Error(`the fake panel has no client ${email}`);
      lastOnline.set(email, epochMs);
    },
    reset(): void {
      requests.length = 0;
      sessions.clear();
      clients.clear();
      lastOnline.clear();
      minted.length = 0;
    },
    async close(): Promise<void> {
      server.closeAllConnections();
      server.close();
      await once(server, 'close');
    },
  };
}
