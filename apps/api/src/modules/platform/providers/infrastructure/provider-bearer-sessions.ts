import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
  randomUUID,
} from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type {
  ProviderFailureResult,
  ProviderHttpClient,
  ProviderHttpRequest,
  ProviderHttpResult,
  ProviderTarget,
} from '@nexa/contracts';
import type { Redis } from 'ioredis';

type BearerProvider = 'rickpanel' | 'marzban';

export type BearerLogin =
  | { readonly ok: true; readonly token: string; readonly expiresInSeconds?: number }
  | ProviderFailureResult;

type Session = {
  readonly ok: true;
  readonly token: string;
  readonly version?: string;
  readonly expiresAt?: number;
  readonly cached?: true;
};
type Login = () => Promise<BearerLogin>;
type AdmitLogin = () => Promise<void>;
type SessionResult = Session | ProviderFailureResult;
export type ProviderSessionObservation =
  | 'hit'
  | 'miss'
  | 'login'
  | 'refresh'
  | 'rate-limited'
  | 'unavailable'
  | 'bulk-read'
  | 'account-read';
type Observe = (event: ProviderSessionObservation) => void;
type ReadObservation = Extract<ProviderSessionObservation, 'bulk-read' | 'account-read'>;

const MAX_LIFETIME_MS = 24 * 60 * 60_000;
const UNKNOWN_LIFETIME_MS = 5 * 60_000;
const WAIT_MS = 5_000;
const FALLBACK_FAILURE = { ok: false, failure: 'UNREACHABLE', status: null } as const;
const REJECTED_CACHED_BEARER = { ok: false, failure: 'UNREACHABLE', status: 401 } as const;

function sharedResult(result: SessionResult): SessionResult {
  if (result.ok) return { ...result, cached: true };
  return result.failure === 'AUTHENTICATION_FAILED' ||
    result.failure === 'AUTHENTICATION_REQUIRES_INTERACTION'
    ? FALLBACK_FAILURE
    : result;
}

// Cluster-compatible keys share the same hash tag. Only the lease owner can publish or release.
const PUBLISH = `
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
redis.call('PSETEX', KEYS[2], ARGV[2], ARGV[3])
return 1`;
const DELETE_IF_CURRENT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end
return 0`;
const REJECT_IF_CURRENT = `
if string.sub(redis.call('GET', KEYS[1]) or '', 1, 36) ~= ARGV[1] then return 0 end
if ARGV[2] == '' then return redis.call('DEL', KEYS[1]) end
redis.call('PSETEX', KEYS[1], 5000, ARGV[2])
return 1`;

function jwtExpiry(token: string): number | null {
  const pieces = token.split('.');
  const claims = pieces[1];
  if (pieces.length !== 3 || !claims || !/^[A-Za-z0-9_-]+$/.test(claims)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(claims, 'base64url').toString('utf8')) as {
      exp?: unknown;
    } | null;
    const seconds = parsed?.exp;
    return typeof seconds === 'number' && Number.isSafeInteger(seconds) ? seconds * 1000 : null;
  } catch {
    return null;
  }
}

/** An unsigned claim supplies an upper bound for retention, never evidence of authorization. */
function usableFor(session: Extract<BearerLogin, { ok: true }>, started: number): number {
  const expiration = jwtExpiry(session.token);
  const declared = session.expiresInSeconds;
  const lifetime = Math.min(
    expiration === null ? Infinity : expiration - started,
    declared === undefined ? Infinity : declared * 1000,
  );
  if (!Number.isFinite(lifetime)) {
    return Math.max(0, started + UNKNOWN_LIFETIME_MS - Date.now());
  }
  if (lifetime <= 0) return 0;
  const skew = Math.min(30_000, Math.max(1000, lifetime * 0.1));
  return Math.max(0, Math.floor(Math.min(MAX_LIFETIME_MS, started + lifetime - skew - Date.now())));
}

export function bearerLogin(token: string, expiresIn: unknown): BearerLogin {
  if (token.length > 16_384 || !/^[A-Za-z0-9._~+/-]+=*$/.test(token)) {
    return { ok: false, failure: 'MALFORMED_RESPONSE', status: 200 };
  }
  return typeof expiresIn === 'number' && Number.isSafeInteger(expiresIn) && expiresIn >= 0
    ? { ok: true, token, expiresInSeconds: expiresIn }
    : { ok: true, token };
}

/**
 * Redis stores short-lived, authenticated ciphertext only. A compare-and-delete uses the
 * specific session version seen by the request. Failure to reach Redis does not cause every
 * replica to start making password grants. Callers already handle a bounded transient failure.
 */
export class ProviderBearerSessions {
  private readonly indexKey: Buffer;
  private readonly encryptionKey: Buffer;
  private readonly pending = new Map<string, Promise<SessionResult>>();

  constructor(
    private readonly redis: Pick<Redis, 'get' | 'set' | 'eval'>,
    installationKey: Buffer,
    private readonly leaseMs: number,
    private readonly securityRevision: () => string = () => '',
    private readonly observe: (
      provider: BearerProvider,
      event: ProviderSessionObservation,
      tenantId: string,
    ) => void = () => undefined,
  ) {
    const derive = (purpose: string) =>
      Buffer.from(
        hkdfSync('sha256', installationKey, '', `nexa/provider-session/v1/${purpose}`, 32),
      );
    this.indexKey = derive('identity');
    this.encryptionKey = derive('payload');
  }

  private cacheKey(provider: BearerProvider, target: ProviderTarget): string | null {
    const scope = target.authenticationScope;
    if (scope === undefined || target.credentials.shape !== 'USERNAME_PASSWORD') return null;
    const partition = createHmac('sha256', this.indexKey)
      .update(
        JSON.stringify([
          provider,
          new URL(target.baseUrl).href.replace(/\/+$/, ''),
          scope.tenantId,
          scope.panelId,
          scope.credentialRevision,
          this.securityRevision(),
          target.credentials.username,
          target.credentials.password,
        ]),
      )
      .digest('hex');
    return `nexa:provider-session:v1:{${partition}}`;
  }

  /** For the standalone repair image: use a current bearer without any grant or refresh. */
  async openCached(
    provider: BearerProvider,
    target: ProviderTarget,
  ): Promise<ProviderFailureResult | OpenBearerSession> {
    const key = this.cacheKey(provider, target);
    const cached = key === null ? null : await this.get(key);
    if (cached?.ok !== true) return { ok: false, failure: 'AUTHENTICATION_FAILED', status: null };
    return {
      ok: true,
      token: cached.token,
      send: (request, send) =>
        request.method === 'GET' && request.effect !== 'WRITE'
          ? send(cached.token)
          : Promise.resolve({ ok: false, failure: 'BLOCKED_TARGET', status: null }),
    };
  }

  async open(
    provider: BearerProvider,
    target: ProviderTarget,
    login: Login,
    admitLogin?: AdmitLogin,
  ): Promise<ProviderFailureResult | OpenBearerSession> {
    const scope = target.authenticationScope;
    if (scope === undefined || target.credentials.shape !== 'USERNAME_PASSWORD') {
      await admitLogin?.();
      const auth = await login();
      return auth.ok
        ? { ok: true, token: auth.token, send: (_request, send) => send(auth.token) }
        : auth;
    }
    const key = this.cacheKey(provider, target)!;
    const observe: Observe = (event) => this.observe(provider, event, scope.tenantId);
    const acquire = () => this.acquire(key, login, observe, admitLogin);
    let active = await acquire();
    if (!active.ok) return active;
    let refreshUsed = false;
    return {
      ok: true,
      token: active.token,
      send: async (request, send, allowRefresh = true, reportAuthenticationFailure) => {
        const dispatch = async (token: string) => {
          if (request.readObservation !== undefined) {
            observe(request.readObservation);
          } else if (request.method === 'GET' && request.path !== undefined) {
            if (/^\/?api\/users(?:\?|$)/.test(request.path)) observe('bulk-read');
            if (/^\/?api\/user\/[^/?#]+(?:\?|$)/.test(request.path)) observe('account-read');
          }
          const result = await send(token);
          if (result.status === 429) observe('rate-limited');
          return result;
        };
        const asked = active;
        if (!asked.ok) return asked;
        const result = await dispatch(asked.token);
        if (result.status !== 401) return result;
        if (asked.version !== undefined) await this.invalidate(key, asked.version, refreshUsed);
        const read = request.method === 'GET' && request.effect !== 'WRITE';
        if (!allowRefresh || !read || refreshUsed) {
          // A rejected cached bearer says nothing about the password grant. Leave the
          // rejected request to the existing retry policy and never replay a write here.
          if (read) reportAuthenticationFailure?.(REJECTED_CACHED_BEARER);
          return asked.cached === true ? REJECTED_CACHED_BEARER : result;
        }
        refreshUsed = true;
        observe('refresh');
        active = await acquire();
        if (!active.ok) {
          reportAuthenticationFailure?.(active);
          return active;
        }
        const refreshed = active;
        const retry = await dispatch(refreshed.token);
        if (retry.status === 401) {
          if (refreshed.version !== undefined) await this.invalidate(key, refreshed.version, true);
          reportAuthenticationFailure?.(REJECTED_CACHED_BEARER);
          if (refreshed.cached === true) return REJECTED_CACHED_BEARER;
        }
        return retry;
      },
    };
  }

  private async acquire(
    key: string,
    login: Login,
    observe: Observe,
    admitLogin?: AdmitLogin,
  ): Promise<SessionResult> {
    if (admitLogin !== undefined) {
      try {
        const stored = await this.get(key);
        if (stored !== null) {
          observe('hit');
          return stored;
        }
      } catch {
        observe('unavailable');
        return FALLBACK_FAILURE;
      }
      // Background pacing and admission may wait for the foreground reserve to refill.
      // Wait before joining either single-flight and recheck the cache afterwards.
      await admitLogin();
    }

    const existing = this.pending.get(key);
    if (existing !== undefined) {
      const timer = new AbortController();
      try {
        const result = await Promise.race([
          existing,
          sleep(WAIT_MS, null, { signal: timer.signal, ref: false }),
        ]);
        if (result !== null) return sharedResult(result);
        observe('unavailable');
        return FALLBACK_FAILURE;
      } finally {
        timer.abort();
      }
    }
    const work = this.acquireShared(key, login, observe).finally(() => this.pending.delete(key));
    this.pending.set(key, work);
    return work;
  }

  private async acquireShared(key: string, login: Login, observe: Observe): Promise<SessionResult> {
    const lease = `${key}:lease`;
    const owner = randomUUID();
    const waitUntil = Date.now() + WAIT_MS;
    let observedMiss = false;
    try {
      do {
        const stored = await this.get(key);
        if (stored !== null) {
          observe('hit');
          return stored;
        }
        if (!observedMiss) observe('miss');
        observedMiss = true;
        if ((await this.redis.set(lease, owner, 'PX', this.leaseMs, 'NX')) === 'OK') {
          try {
            // The previous owner may have published between our GET and SET.
            const current = await this.get(key);
            if (current !== null) return current;
            observe('login');
            const started = Date.now();
            const result = await login();
            if (result.ok) {
              const ttl = usableFor(result, started);
              if (ttl === 0) {
                return (await this.redis.get(lease)) === owner
                  ? { ok: true, token: result.token }
                  : ((await this.get(key)) ?? FALLBACK_FAILURE);
              }
              const version = randomUUID();
              const published = await this.redis.eval(
                PUBLISH,
                2,
                lease,
                key,
                owner,
                ttl,
                this.seal(key, version, {
                  ok: true,
                  token: result.token,
                  expiresAt: Date.now() + ttl,
                }),
              );
              return published === 1
                ? { ok: true, token: result.token, version }
                : ((await this.get(key)) ?? FALLBACK_FAILURE);
            }

            const delay =
              result.status === 429
                ? 30_000
                : result.failure === 'AUTHENTICATION_FAILED'
                  ? 60_000
                  : 4_000;
            if (result.status === 429) observe('rate-limited');
            const published = await this.redis.eval(
              PUBLISH,
              2,
              lease,
              key,
              owner,
              delay + Math.floor(Math.random() * 1000),
              this.seal(key, randomUUID(), result),
            );
            return published === 1 ? result : ((await this.get(key)) ?? FALLBACK_FAILURE);
          } finally {
            await this.redis.eval(DELETE_IF_CURRENT, 1, lease, owner).catch(() => undefined);
          }
        }
        await sleep(40 + Math.round(Math.random() * 80));
      } while (Date.now() < waitUntil);
    } catch {
      // Cache/read errors carry Redis commands and must never be logged.
    }
    observe('unavailable');
    return FALLBACK_FAILURE;
  }

  private async invalidate(key: string, version: string, cooldown: boolean): Promise<void> {
    const refusal = { ok: false, failure: 'AUTHENTICATION_FAILED', status: 401 } as const;
    await this.redis
      .eval(
        REJECT_IF_CURRENT,
        1,
        key,
        version,
        cooldown ? this.seal(key, randomUUID(), refusal) : '',
      )
      .catch(() => undefined);
  }

  private seal(key: string, version: string, result: SessionResult): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.encryptionKey, iv);
    cipher.setAAD(Buffer.from(`${key}:${version}`));
    const bytes = Buffer.concat([cipher.update(JSON.stringify(result)), cipher.final()]);
    return version + Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString('base64url');
  }

  private async get(key: string): Promise<SessionResult | null> {
    const value = await this.redis.get(key);
    if (value === null || value.length > 24_000) return null;
    try {
      const version = value.slice(0, 36);
      const bytes = Buffer.from(value.slice(36), 'base64url');
      const cipher = createDecipheriv('aes-256-gcm', this.encryptionKey, bytes.subarray(0, 12));
      cipher.setAAD(Buffer.from(`${key}:${version}`));
      cipher.setAuthTag(bytes.subarray(12, 28));
      const decoded = Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]);
      const result = JSON.parse(decoded.toString('utf8')) as SessionResult;
      if (!result.ok) {
        // The cooldown defers a grant. Definitive authentication failure requires a live reply.
        return sharedResult(result);
      }
      return result.expiresAt !== undefined && result.expiresAt > Date.now()
        ? { ...result, version, cached: true }
        : null;
    } catch {
      // A corrupt or copied record can never authorize a request.
      return null;
    }
  }
}

export interface OpenBearerSession {
  readonly ok: true;
  readonly token: string;
  send(
    request: Pick<ProviderHttpRequest, 'method' | 'effect'> & {
      readonly path?: string;
      readonly readObservation?: ReadObservation;
    },
    send: (token: string) => Promise<ProviderHttpResult>,
    allowRefresh?: boolean,
    reportAuthenticationFailure?: (failure: ProviderFailureResult) => void,
  ): Promise<ProviderHttpResult>;
}

export function openBearerSession(
  sessions: ProviderBearerSessions | undefined,
  provider: BearerProvider,
  target: ProviderTarget,
  login: Login,
): Promise<ProviderFailureResult | OpenBearerSession> {
  if (sessions !== undefined) return sessions.open(provider, target, login);
  return login().then((auth) =>
    auth.ok ? { ok: true, token: auth.token, send: (_request, send) => send(auth.token) } : auth,
  );
}

export async function authenticatedHttp(
  sessions: ProviderBearerSessions | undefined,
  provider: BearerProvider,
  target: ProviderTarget,
  http: ProviderHttpClient,
  login: Login,
): Promise<
  | ProviderFailureResult
  | { readonly ok: true; readonly token: string; readonly http: ProviderHttpClient }
> {
  const session = await openBearerSession(sessions, provider, target, login);
  if (!session.ok) {
    http.reportAuthenticationFailure?.(session);
    return session;
  }
  const authorization = `Bearer ${session.token}`;
  return {
    ok: true,
    token: session.token,
    http: {
      send: (request) =>
        request.headers?.['authorization'] === authorization
          ? session.send(
              request,
              (token) =>
                http.send({
                  ...request,
                  headers: { ...request.headers, authorization: `Bearer ${token}` },
                }),
              true,
              (failure) => http.reportAuthenticationFailure?.(failure),
            )
          : http.send(request),
    },
  };
}
