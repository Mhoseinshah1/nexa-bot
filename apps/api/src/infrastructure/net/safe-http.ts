import { randomUUID } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns';
import { readFileSync } from 'node:fs';
import { rootCertificates } from 'node:tls';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import type { Readable, Transform } from 'node:stream';
import { request as httpRequest, type ClientRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { LookupAddress } from 'node:dns';
import { PROVIDER_FAILURE_RETRYABLE } from '@nexa/contracts';
import type {
  ProviderFailureKind,
  ProviderHttpClient,
  ProviderHttpRequest,
  ProviderMultipartPart,
  ProviderHttpResult,
} from '@nexa/contracts';
import { addressAllowed, checkUrl, type UrlPolicyOptions } from './url-policy.js';
import { assertOutsideTransaction } from '../transaction-boundary.js';

/**
 * The one way anything in this installation makes an outbound provider call.
 *
 * Built on `node:https` rather than `fetch`, and that is the load-bearing
 * decision in this file. `fetch` gives no hook on address resolution, so with
 * it the only available SSRF defence is "resolve the name, check the answer,
 * then ask fetch to resolve it again and hope it gets the same one". That gap
 * is DNS rebinding: a name whose TTL is zero answers with an allowed address
 * for the check and a forbidden one for the connection, and nothing in between
 * would notice.
 *
 * `http.request` takes a `lookup` function, which `net.connect` calls to decide
 * where the socket actually goes. Supplying one that returns a PINNED,
 * already-validated address closes the window by construction: there is no
 * second resolution to disagree with the first.
 *
 * Everything else the client enforces is here because an adapter must not be
 * able to opt out of it:
 *
 *   - a total deadline, covering DNS, connect, TLS and the whole body;
 *   - a response size cap, enforced while reading rather than after;
 *   - redirects NEVER followed;
 *   - normalized failures, so no adapter re-derives the taxonomy from a message;
 *   - bounded retry that refuses to retry a deterministic failure;
 *   - diagnostics that carry a status number and nothing else.
 */

export interface SafeHttpOptions extends UrlPolicyOptions {
  /** The whole call: DNS, connect, TLS, request, response body. */
  readonly totalTimeoutMs: number;
  /** Bytes of response body kept. Reading stops the moment this is passed. */
  readonly maxResponseBytes: number;
  /**
   * Extra attempts after the first, for TRANSIENT failures only.
   *
   * Zero by default and zero for probes. An authentication probe retried on a
   * schedule is a credential-stuffing loop pointed at the operator's own panel,
   * and several panels lock an account after enough of them — so a
   * deterministic failure is never retried whatever this says. Backoff between
   * scheduled probes is the health scheduler's job, not this client's.
   */
  readonly maxRetries: number;
  /**
   * Additional certificate authorities to trust, as PEM.
   *
   * For the self-hosted case this product is built around: a panel behind an
   * organisation's own CA presents a certificate no public trust store knows.
   * Without this the operator's only options are to disable verification —
   * which this client will not do — or to put a publicly-trusted certificate in
   * front of a machine that may not be reachable from the internet at all.
   *
   * ADDITIONAL, never instead of. The system trust store still applies, and
   * verification stays on: there is no `rejectUnauthorized: false` anywhere in
   * this file and adding one would defeat the point of the rest of it. Leaving
   * this undefined — which is the default and what production uses unless an
   * operator sets `PANEL_HTTP_CA_FILE` — means ordinary public verification.
   */
  readonly caCertificates?: readonly string[];
  /**
   * How a hostname becomes addresses. Defaults to the system resolver.
   *
   * A port, in the sense this codebase already uses for `Clock` and
   * `IdGenerator`: DNS is I/O, and I/O that a security decision depends on has
   * to be controllable or the decision cannot be tested. The pin below is the
   * case in point — it is the difference between "we checked an address" and
   * "we connected to the address we checked", and those two are
   * indistinguishable to a test unless the two resolutions can be made to
   * disagree.
   *
   * The alternatives were considered and are worse: a test cannot make the
   * SYSTEM resolver answer differently on successive queries without rewriting
   * `/etc/resolv.conf` or `/etc/hosts` mid-request, which needs root, races the
   * connection, and would not survive a CI runner. This is the smaller change.
   */
  readonly resolve?: (hostname: string) => Promise<readonly LookupAddress[] | null>;
}

/**
 * What one panel's binding may narrow (R10 C2). Only a SHORTER deadline: see `forBase`.
 */
export interface SafeHttpBinding {
  readonly tenantId?: string;
  readonly timeoutMs?: number;
}

export const DEFAULT_SAFE_HTTP: Omit<SafeHttpOptions, 'allowLoopback'> = {
  totalTimeoutMs: 10_000,
  maxResponseBytes: 512 * 1024,
  maxRetries: 0,
};

/**
 * Failures where another attempt could plausibly land differently.
 *
 * READ FROM THE CONTRACT, never restated. This was a local set of two kinds,
 * and `PROVIDER_FAILURE_RETRYABLE` already disagreed with it about two more —
 * `RATE_LIMITED`, added on this branch, and `PROVIDER_ERROR`. Nothing failed,
 * because the shipped `maxRetries` is 0 and the loop below never reaches a
 * second attempt: a divergence from a frozen specification, held dormant by a
 * constant. The next person to raise that constant would have inherited it.
 *
 * A kind added to the contract is now covered here the moment it is added,
 * which is the property a restatement cannot have.
 */
function isTransient(failure: ProviderFailureKind): boolean {
  return PROVIDER_FAILURE_RETRYABLE[failure];
}

/**
 * A Node error code, as one of our kinds.
 *
 * The default is `UNREACHABLE` rather than a generic internal failure: every
 * code that reaches here without matching is a socket-level problem, and
 * telling an operator "the panel could not be reached" is both true and
 * actionable where "an internal error occurred" is neither.
 */
function failureFromError(error: unknown, timedOut: boolean): ProviderFailureKind {
  if (timedOut) return 'TIMEOUT';
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code: unknown }).code)
      : '';
  if (code === 'ETIMEDOUT' || code === 'ESOCKETTIMEDOUT') return 'TIMEOUT';
  if (
    code.startsWith('ERR_TLS') ||
    code.startsWith('CERT_') ||
    code === 'DEPTH_ZERO_SELF_SIGNED_CERT' ||
    code === 'SELF_SIGNED_CERT_IN_CHAIN' ||
    code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' ||
    code === 'ERR_SSL_WRONG_VERSION_NUMBER' ||
    code === 'EPROTO'
  ) {
    return 'TLS_FAILED';
  }
  return 'UNREACHABLE';
}

/**
 * Every address a name resolves to, or null when it resolves to nothing.
 *
 * `all: true` matters: a name with one allowed and one forbidden address must
 * be judged on the address that will actually be dialled, and taking only the
 * first answer means the decision depends on resolver ordering.
 */
async function resolveAll(hostname: string): Promise<readonly LookupAddress[] | null> {
  return new Promise((resolve) => {
    dnsLookup(hostname, { all: true }, (error, addresses) => {
      resolve(error !== null || addresses.length === 0 ? null : addresses);
    });
  });
}

interface Attempt {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly bodyText: string;
}

/**
 * Every authority this process trusts by default, as PEM.
 *
 * `tls.rootCertificates` is the BUNDLED Mozilla set and deliberately excludes
 * anything `NODE_EXTRA_CA_CERTS` added — Node merges that file in only when it
 * builds the default context, which is exactly the context `ca` replaces. So a
 * list built from `rootCertificates` alone still silently narrows trust for any
 * installation using that variable, which is the same defect one layer down.
 *
 * Read once. An unreadable path is ignored rather than fatal: Node itself warns
 * and continues in that case, and refusing to start over a CA file that the
 * process was already running without would be a worse failure than the one it
 * prevents.
 */
let defaultTrustAnchors: readonly string[] | null = null;

function trustAnchors(): readonly string[] {
  if (defaultTrustAnchors !== null) return defaultTrustAnchors;
  const extraPath = process.env['NODE_EXTRA_CA_CERTS'];
  let extra: string[] = [];
  if (extraPath !== undefined && extraPath !== '') {
    try {
      extra = [readFileSync(extraPath, 'utf8')];
    } catch {
      extra = [];
    }
  }
  defaultTrustAnchors = [...rootCertificates, ...extra];
  return defaultTrustAnchors;
}

/**
 * One deadline for one attempt, started BEFORE anything can block.
 *
 * It used to be a `setTimeout` created inside the socket phase, which meant the
 * DNS resolution that runs first was outside it: a resolver that never answered
 * left the call open indefinitely, and `PANEL_HTTP_TIMEOUT_MS` bounded nothing
 * despite the docblock promising it covered DNS. A stalled resolver is exactly
 * the case the bound exists for, because it is the one the operator cannot see.
 *
 * `expired()` is what the socket phase reports as TIMEOUT rather than a socket
 * error, and `onExpire` lets it destroy the request it has in flight. A late
 * resolver answer after expiry is ignored, because `race` has already settled.
 */
interface Deadline {
  expired(): boolean;
  /**
   * The socket phase registers its own abort here. At most one subscriber. What it
   * returns is what the attempt settles with, so a write that was in flight keeps its
   * `CONNECTION_LOST_AFTER_SEND` rather than losing the race to a bare TIMEOUT.
   */
  onExpire(abort: () => ProviderHttpResult): void;
  /** Resolves with TIMEOUT if `work` has not settled by then. */
  race(work: Promise<ProviderHttpResult>): Promise<ProviderHttpResult>;
  cancel(): void;
}

function startDeadline(totalTimeoutMs: number): Deadline {
  let fired = false;
  let abort: (() => ProviderHttpResult) | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const expiry = new Promise<ProviderHttpResult>((resolve) => {
    timer = setTimeout(() => {
      fired = true;
      resolve(abort?.() ?? { ok: false, failure: 'TIMEOUT', status: null });
    }, totalTimeoutMs);
    timer.unref?.();
  });

  return {
    expired: () => fired,
    onExpire: (fn) => {
      abort = fn;
      // Already gone by the time the socket phase registered. Abort now, or
      // the request it just opened would outlive the deadline that fired.
      if (fired) fn();
    },
    race: (work) => Promise.race([work, expiry]),
    cancel: () => {
      if (timer !== null) clearTimeout(timer);
    },
  };
}

export class SafeHttpClient {
  constructor(private readonly options: SafeHttpOptions) {}

  /**
   * A client bound to one base URL.
   *
   * This is what an adapter receives. It cannot widen the options, cannot
   * change the base, and cannot address another host: `send` resolves the
   * adapter's PATH against the base and refuses anything absolute.
   */
  forTenant(tenantId: string): SafeHttpClient {
    if (!this.options.forTenant) return this;
    return new SafeHttpClient({ ...this.options, ...this.options.forTenant(tenantId) });
  }

  forBase(baseUrl: string, binding: SafeHttpBinding = {}): ProviderHttpClient {
    const client = binding.tenantId === undefined ? this : this.forTenant(binding.tenantId);
    /*
     * The per-panel deadline may only be SHORTER than the installation's (R10 C2).
     *
     * A panel's own timeout (the `custom` provider's `requestTimeoutMs`) is an operator
     * value on a panel row, and the installation's `PANEL_HTTP_TIMEOUT_MS` is what every
     * lease, cooldown floor and tick budget in this codebase was sized against. Taking
     * the smaller of the two keeps that true: one panel can be made to give up sooner,
     * never to hold a worker longer than any panel may.
     */
    const totalTimeoutMs =
      binding.timeoutMs === undefined
        ? this.options.totalTimeoutMs
        : Math.min(binding.timeoutMs, this.options.totalTimeoutMs);
    return {
      send: (request: ProviderHttpRequest) => client.send(baseUrl, request, totalTimeoutMs),
    };
  }

  async send(
    baseUrl: string,
    request: ProviderHttpRequest,
    totalTimeoutMs: number = this.options.totalTimeoutMs,
  ): Promise<ProviderHttpResult> {
    // Every outbound call to a panel passes through here, which is why the
    // transaction guard is here and not at each of the callers. See
    // `transaction-boundary.ts`: a probe inside a transaction would hold a
    // pooled connection and the panel's row lock for the length of somebody
    // else's TLS handshake.
    assertOutsideTransaction('A panel HTTP request');

    // An adapter states a path. An absolute URL here would be an adapter
    // choosing its own destination, which is the thing the whole design
    // removes — so it is refused rather than resolved.
    if (/^[a-z][a-z0-9+.-]*:/i.test(request.path) || request.path.startsWith('//')) {
      return { ok: false, failure: 'BLOCKED_TARGET', status: null };
    }

    let target: URL;
    let base: URL;
    try {
      base = new URL(baseUrl);
      target = new URL(request.path, baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`);
    } catch {
      return { ok: false, failure: 'BLOCKED_TARGET', status: null };
    }

    // And the ORIGIN is asserted, rather than inferred from the prefix test
    // above having refused everything that could change it.
    //
    // It could not. WHATWG URL treats a backslash as a slash for special
    // schemes, so `\\evil.com/x`, `\/evil.com` and `/\evil.com` all resolve
    // to another host while matching neither `^scheme:` nor a leading `//`.
    // Nothing reaches this with a path built from provider data today — both
    // adapters use module constants — but `forBase`'s whole contract is
    // "cannot address another host", and a contract enforced by a prefix test
    // over a parser with its own opinions is a contract enforced by luck. The
    // credential travels with the request: a Bearer token, a session cookie, or
    // the operator's panel password.
    if (target.origin !== base.origin) {
      return { ok: false, failure: 'BLOCKED_TARGET', status: null };
    }

    // The composed URL is re-checked, not just the base. `..` segments in a
    // path cannot change the host, but the scheme and the policy rules are
    // cheap to re-assert and a future caller may compose differently.
    const verdict = checkUrl(target.toString(), this.options);
    if (!verdict.allowed) return { ok: false, failure: 'BLOCKED_TARGET', status: null };

    let last: ProviderHttpResult = { ok: false, failure: 'UNREACHABLE', status: null };

    /*
     * Only a READ is ever retried here (WP15 H4, `docs/wp15-provider-hardening-audit.md`).
     *
     * A transient failure after a write was sent — a timeout, a socket that died — does
     * not say the panel did not act, and a second POST is a second account, a second
     * rotation, a second anything. Whether a write may be tried again is decided by the
     * operation layer, which knows what the write was (`IDEMPOTENT_MUTATIONS`,
     * `failureOutcome`), never by a transport loop. `PANEL_HTTP_RETRIES` is 0 today, so
     * this changes nothing that runs; it is what keeps raising that constant from
     * quietly turning into duplicate creates.
     */
    const budget = requestEffect(request) === 'READ' ? this.options.maxRetries : 0;
    for (let attempt = 0; attempt <= budget; attempt += 1) {
      const outcome = await this.attempt(verdict.url, request, totalTimeoutMs);
      if (outcome.ok) return outcome;
      last = outcome;
      if (!isTransient(outcome.failure)) break;
    }
    return last;
  }

  /**
   * One attempt, under one deadline that covers every blocking step.
   *
   * The deadline is started here rather than in `dial`, so resolution is inside
   * it. `dial`'s own result wins if it arrives first; otherwise the deadline
   * settles the attempt as TIMEOUT and aborts whatever `dial` had open.
   */
  private async attempt(
    url: URL,
    request: ProviderHttpRequest,
    totalTimeoutMs: number,
  ): Promise<ProviderHttpResult> {
    const deadline = startDeadline(totalTimeoutMs);
    try {
      return await deadline.race(this.dial(url, request, deadline));
    } finally {
      deadline.cancel();
    }
  }

  private async dial(
    url: URL,
    request: ProviderHttpRequest,
    deadline: Deadline,
  ): Promise<ProviderHttpResult> {
    const hostname = url.hostname.startsWith('[') ? url.hostname.slice(1, -1) : url.hostname;

    // Resolve ONCE, judge every answer, and keep the one that will be dialled.
    const addresses = await (this.options.resolve ?? resolveAll)(hostname);
    // The deadline may have fired while the resolver was thinking. `race` has
    // already settled the attempt, so this return value is discarded — the
    // point is to stop here rather than open a socket nobody is waiting for.
    if (deadline.expired()) return { ok: false, failure: 'TIMEOUT', status: null };
    if (addresses === null) return { ok: false, failure: 'UNREACHABLE', status: null };
    const permitted = addresses.filter(
      (entry) => addressAllowed(entry.address, this.options).allowed,
    );
    if (permitted.length === 0) return { ok: false, failure: 'BLOCKED_TARGET', status: null };
    const pinned = permitted[0]!;

    const body = encodeBody(request);
    const headers: Record<string, string> = {
      accept: 'application/json, text/plain;q=0.5, */*;q=0.1',
      // Declared, because the decoder below exists: a server that compresses without being
      // asked (Wallex does) is read the same as one that was asked.
      'accept-encoding': ACCEPT_ENCODING,
      'user-agent': 'nexa-bot',
      ...(request.headers ?? {}),
    };
    if (body !== null) {
      headers['content-type'] = body.contentType;
      headers['content-length'] = String(Buffer.byteLength(body.payload));
    }

    const secure = url.protocol === 'https:';
    const send = secure ? httpsRequest : httpRequest;

    const write = requestEffect(request) === 'WRITE';

    return new Promise<ProviderHttpResult>((resolve) => {
      let settled = false;
      let outgoing: ClientRequest | null = null;
      // Whether bytes of THIS request can have reached the panel (WP15 G6): the TCP
      // connection is up, and over TLS the handshake is done — before that nothing the
      // panel could act on has left. From here on, a failure of a WRITE is not
      // "unreachable", it is "no answer to something that may have happened".
      let connected = false;

      const finish = (result: ProviderHttpResult): void => {
        if (settled) return;
        settled = true;
        outgoing?.destroy();
        resolve(result);
      };

      /*
       * A failure, as the caller must read it.
       *
       * A READ keeps its kind: a GET lost mid-flight changed nothing and may be asked
       * again. A WRITE whose connection was up is reported as `TIMEOUT` with
       * `CONNECTION_LOST_AFTER_SEND` whatever the socket said — `ECONNRESET` after the
       * request was written is exactly the case where the panel may have created,
       * extended or deleted something, and `UNREACHABLE` is on the list of failures
       * that are safe to replay. That includes a TLS error AFTER the handshake — a bad
       * record or an alert once the request was written — because `connected` is only
       * set by `secureConnect`, and a TLS failure before it keeps its own kind.
       */
      const failed = (failure: ProviderFailureKind, status: number | null): ProviderHttpResult => {
        if (write && connected) {
          return { ok: false, failure: 'TIMEOUT', status, detail: 'CONNECTION_LOST_AFTER_SEND' };
        }
        return { ok: false, failure, status };
      };

      // The deadline started before resolution and is owned by `attempt`. All
      // this phase does is give it something to abort: a per-socket timeout
      // would not bound a server that sends a byte every few seconds forever,
      // and would not have bounded the resolver at all.
      deadline.onExpire(() => {
        const result = failed('TIMEOUT', null);
        finish(result);
        return result;
      });
      // `onExpire` fires synchronously when the deadline is already gone, so
      // the attempt can be settled before there is anything to send. Opening
      // the request anyway would leave a socket outliving its own deadline.
      if (settled) return;

      try {
        outgoing = send(
          {
            protocol: url.protocol,
            // The NAME stays the host header and the TLS server name, so
            // certificate validation is against the name the operator
            // configured. Only where the socket goes is pinned.
            host: hostname,
            ...(secure ? { servername: hostname } : {}),
            // Trusted IN ADDITION to the public roots, and only over TLS.
            //
            // `ca` REPLACES Node's default trust store rather than extending
            // it — passing only the operator's PEM made every panel with an
            // ordinary publicly-trusted certificate fail `TLS_FAILED` the
            // moment `PANEL_HTTP_CA_FILE` was set, while the comment here
            // claimed the opposite. So the list is built explicitly: every
            // anchor this process trusts by default first, then the operator's.
            //
            // Verification is never turned off; this only widens what counts
            // as a valid issuer, which is what an internal CA needs.
            ...(secure && this.options.caCertificates !== undefined
              ? { ca: [...trustAnchors(), ...this.options.caCertificates] }
              : {}),
            port: url.port === '' ? (secure ? 443 : 80) : Number(url.port),
            // No connection pool, and this is part of the pin rather than a
            // performance choice. The global agent keys sockets by host and
            // port, NOT by the address they were opened to — so a pooled socket
            // outlives the address check that authorised it, and a later
            // request to the same name would ride a connection to an address
            // this call never approved. A probe is one request every few
            // minutes; a fresh socket costs nothing worth having here.
            agent: false,
            method: request.method,
            path: `${url.pathname}${url.search}`,
            headers,
            // The pin. `net.connect` calls this instead of resolving again, so
            // the socket goes to an address that was judged allowed — there is
            // no second resolution for a rebinding attack to win.
            lookup: (_host, opts, callback) => {
              // UNREACHABLE today, and kept deliberately. `pinned` is chosen
              // from `permitted`, which is already filtered by exactly this
              // predicate, so this branch cannot fire as the code stands — a
              // mutation deleting it leaves every test green, which is stated
              // here rather than left for someone to discover and mistake for
              // covered ground.
              //
              // It earns its place against one specific future edit: a change
              // to how `pinned` is selected — picking from `addresses` rather
              // than `permitted`, say, or taking a caller-supplied address —
              // would silently hand a forbidden destination to the socket, and
              // this is the last statement before one exists.
              if (!addressAllowed(pinned.address, this.options).allowed) {
                (callback as (error: Error | null) => void)(new Error('address not allowed'));
                return;
              }
              // Two shapes, and answering with the wrong one breaks the request
              // rather than the pin. Node asks with `all: true` — happy-eyeballs
              // does, and it is on by default since Node 20 — and then requires
              // an ARRAY; the three-argument form yields
              // `ERR_INVALID_IP_ADDRESS: Invalid IP address: undefined`.
              //
              // This was wrong until the pin got a test that reaches a socket.
              // Nothing caught it because an IP-literal URL never calls `lookup`
              // at all, and every other test in this suite uses one. A panel
              // addressed by hostname — which is the ordinary case, and the only
              // case the pin exists for — failed every probe, and the operator
              // would have read it as an unreachable panel.
              if (opts !== null && typeof opts === 'object' && opts.all === true) {
                (callback as (e: Error | null, a: LookupAddress[]) => void)(null, [
                  { address: pinned.address, family: pinned.family },
                ]);
                return;
              }
              (callback as (e: Error | null, a: string, f: number) => void)(
                null,
                pinned.address,
                pinned.family,
              );
            },
          },
          (response: IncomingMessage) => {
            const code = response.statusCode ?? 0;

            // Redirects are NEVER followed. A 30x from an operator-configured
            // panel is either a misconfiguration the operator should fix — an
            // http base that redirects to https — or somebody moving the
            // request to a host the policy already refused. Following it would
            // re-open every question this file answers, one hop later.
            if (code >= 300 && code < 400) {
              response.resume();
              finish({ ok: false, failure: 'MALFORMED_RESPONSE', status: code });
              return;
            }

            const chunks: Buffer[] = [];
            let size = 0;
            const maxBytes =
              request.file === undefined
                ? this.options.maxResponseBytes
                : Math.min(request.file.maxBytes, FILE_ANSWER_MAX_BYTES);
            let overflowed = false;

            /*
             * Content-Encoding (Round 6). A provider may answer compressed whether or not it
             * was asked (Wallex answers `gzip` to a request that never offered it), and a body
             * read as UTF-8 without inflating it is not JSON. The chain is decoded here, once,
             * for every provider this client serves.
             *
             * TWO caps, because they guard different things. The wire cap (the `data` listener
             * on `response`) bounds what the peer may send; the decoded cap (the listener on
             * `source`) bounds what that expands to, which is the zip bomb: a few kilobytes of
             * gzip inflate to gigabytes. Both stop WHILE reading.
             */
            const decoders = decodersFor(response.headers['content-encoding']);
            if (decoders === null) {
              response.resume();
              finish({ ok: false, failure: 'MALFORMED_RESPONSE', status: code });
              return;
            }
            let source: Readable = response;
            for (const decoder of decoders) {
              decoder.on('error', () => {
                response.destroy();
                finish({ ok: false, failure: 'MALFORMED_RESPONSE', status: code });
              });
              source = source.pipe(decoder);
            }
            const overflow = (): void => {
              overflowed = true;
              response.destroy();
              source.destroy();
              finish({ ok: false, failure: 'MALFORMED_RESPONSE', status: code });
            };

            if (decoders.length > 0) {
              let wire = 0;
              response.on('data', (chunk: Buffer) => {
                wire += chunk.length;
                if (wire > maxBytes) overflow();
              });
            }
            source.on('data', (chunk: Buffer) => {
              size += chunk.length;
              if (size > maxBytes) {
                // Stopped WHILE reading, not after. A cap applied to a
                // completed buffer has already spent the memory it was meant
                // to protect.
                overflow();
                return;
              }
              chunks.push(chunk);
            });
            source.on('end', () => {
              if (overflowed) return;
              const collected: Record<string, string> = {};
              for (const [key, value] of Object.entries(response.headers)) {
                collected[key.toLowerCase()] = Array.isArray(value)
                  ? value.join(', ')
                  : (value ?? '');
              }
              // `Set-Cookie` is kept UNJOINED as well. It is the one header
              // that legitimately repeats, and the flattened map above cannot
              // represent that: an `Expires` attribute contains a comma, so a
              // comma-joined string cannot be split back into the cookies that
              // were actually set. A provider that authenticates with a session
              // needs the real values; `node:http` already parses them into an
              // array, so this loses nothing and invents nothing.
              const rawSetCookie = response.headers['set-cookie'];
              finish({
                ok: true,
                status: code,
                headers: collected,
                bodyText: request.file === undefined ? Buffer.concat(chunks).toString('utf8') : '',
                ...(request.file === undefined
                  ? {}
                  : { bodyBytes: new Uint8Array(Buffer.concat(chunks)) }),
                setCookie: Array.isArray(rawSetCookie)
                  ? [...rawSetCookie]
                  : rawSetCookie === undefined
                    ? []
                    : [rawSetCookie],
              });
            });
            response.on('error', (error: unknown) => {
              finish(failed(failureFromError(error, deadline.expired()), code));
            });
          },
        );
      } catch (error) {
        finish({ ok: false, failure: failureFromError(error, deadline.expired()), status: null });
        return;
      }

      outgoing.on('socket', (socket) => {
        socket.once(secure ? 'secureConnect' : 'connect', () => {
          connected = true;
        });
      });
      outgoing.on('error', (error: unknown) => {
        finish(failed(failureFromError(error, deadline.expired()), null));
      });

      if (body !== null) outgoing.write(body.payload);
      outgoing.end();
    });
  }
}

/** What this client offers. */
const ACCEPT_ENCODING = 'gzip, deflate, br';

/**
 * The decoders for a `Content-Encoding` header, in the order they must be applied, or null
 * when any named coding is one this client cannot decode. `identity` and an absent header
 * are no decoders. The header lists codings in the order they were APPLIED, so they are
 * undone in reverse.
 */
function decodersFor(header: string | string[] | undefined): Transform[] | null {
  const value = Array.isArray(header) ? header.join(',') : (header ?? '');
  const codings = value
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry !== '' && entry !== 'identity');
  const decoders: Transform[] = [];
  for (const coding of codings.reverse()) {
    if (coding === 'gzip' || coding === 'x-gzip') decoders.push(createGunzip());
    else if (coding === 'deflate') decoders.push(createInflate());
    else if (coding === 'br') decoders.push(createBrotliDecompress());
    else {
      for (const made of decoders) made.destroy();
      return null;
    }
  }
  return decoders;
}

/** READ or WRITE: what the adapter declared, else GET is a read and anything else a write. */
function requestEffect(request: ProviderHttpRequest): 'READ' | 'WRITE' {
  return request.effect ?? (request.method === 'GET' ? 'READ' : 'WRITE');
}

function encodeBody(
  request: ProviderHttpRequest,
): { readonly payload: string | Buffer; readonly contentType: string } | null {
  if (request.body === undefined) return null;
  if (request.body.kind === 'json') {
    return { payload: JSON.stringify(request.body.value), contentType: 'application/json' };
  }
  if (request.body.kind === 'json-text') {
    // Verbatim: these are the bytes the adapter signed (R10 C2). Never re-encoded.
    return { payload: request.body.text, contentType: 'application/json; charset=utf-8' };
  }
  if (request.body.kind === 'multipart') return encodeMultipart(request.body.parts);
  const form = new URLSearchParams();
  for (const [key, value] of Object.entries(request.body.value)) form.append(key, value);
  return { payload: form.toString(), contentType: 'application/x-www-form-urlencoded' };
}

/** No quote, newline or control character can leave its field and start another header. */
const headerSafe = (value: string) =>
  value.replace(/["\\\r\n\u0000-\u001f\u007f]/gu, '_').slice(0, 200);

function encodeMultipart(parts: readonly ProviderMultipartPart[]): {
  readonly payload: Buffer;
  readonly contentType: string;
} {
  const boundary = `nexa-${randomUUID()}`;
  const chunks: Buffer[] = [];
  for (const part of parts) {
    const file = 'bytes' in part;
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${headerSafe(part.name)}"` +
          (file
            ? `; filename="${headerSafe(part.fileName)}"\r\nContent-Type: ${headerSafe(part.contentType)}`
            : '') +
          '\r\n\r\n',
      ),
      file ? Buffer.from(part.bytes) : Buffer.from(part.value),
      Buffer.from('\r\n'),
    );
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return {
    payload: Buffer.concat(chunks),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

/** The most one file answer may hold, whatever the caller asks for. */
const FILE_ANSWER_MAX_BYTES = 3 * 1024 * 1024;

/** Attempts are an internal shape; exported only so tests can name it. */
export type { Attempt };
