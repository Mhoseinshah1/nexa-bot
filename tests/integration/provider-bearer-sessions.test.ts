import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { Redis } from 'ioredis';
import {
  PROVIDER_FAILURE_RETRYABLE,
  operationFailureOutcome,
  type ProviderHttpRequest,
  type ProviderHttpResult,
  type ProviderTarget,
} from '@nexa/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  ProviderBearerSessions,
  bearerLogin,
} from '../../apps/api/src/modules/platform/providers/infrastructure/provider-bearer-sessions';
import { RedisProviderDiagnostics } from '../../apps/api/src/modules/platform/providers/infrastructure/redis-provider-diagnostics';
import { MarzbanAdapter } from '../../apps/api/src/modules/platform/providers/infrastructure/marzban.adapter';
import { RickpanelAdapter } from '../../apps/api/src/modules/platform/providers/infrastructure/rickpanel.adapter';

const clients = [0, 1].map(
  () =>
    new Redis(process.env.REDIS_URL ?? 'redis://127.0.0.1:6379', {
      lazyConnect: true,
      maxRetriesPerRequest: 0,
      commandTimeout: 1_000,
    }),
);
const installationKey = Buffer.from('f7'.repeat(32), 'hex');
const testScope = () => ({
  tenantId: randomUUID(),
  panelId: randomUUID(),
  credentialRevision: '1',
});

it('shares bounded provider counters across processes without exposing another tenant', async () => {
  let now = Date.UTC(2026, 4, 4, 9);
  const first = new RedisProviderDiagnostics(clients[0]!, () => now);
  const second = new RedisProviderDiagnostics(clients[1]!, () => now);
  const tenant = randomUUID();
  const otherTenant = randomUUID();
  try {
    first.count(tenant, 'loginRequests');
    second.count(tenant, 'bulkRequests', 10);
    second.count(otherTenant, 'loginRequests', 2);
    const finish = first.startCycle(tenant, 30_000);
    await Promise.all([first.flush(), second.flush()]);

    expect(await second.read(tenant, 7)).toMatchObject({
      loginRequests: 1,
      bulkRequests: 10,
      activeBulkCycles: 1,
      queuedUsageReads: 7,
      latestUsageAt: null,
    });
    expect(await second.read(otherTenant, null)).toMatchObject({
      loginRequests: 2,
      bulkRequests: 0,
      activeBulkCycles: 0,
      queuedUsageReads: null,
    });

    now += 2_000;
    await finish({ written: 400, complete: false });
    await first.flush();
    expect(await second.read(tenant, 0)).toMatchObject({
      activeBulkCycles: 0,
      synchronizedUsers: 400,
      incompleteCycles: 1,
      lastCycleDurationMs: 2_000,
      latestUsageAt: new Date(now).toISOString(),
    });

    const stoppedReplicaCycle = second.startCycle(tenant, 1_000);
    now += 3_600_000;
    expect(await first.read(tenant, 0)).toMatchObject({
      bulkRequests: 0,
      synchronizedUsers: 0,
      activeBulkCycles: 0,
      lastCycleDurationMs: 2_000,
    });
    await stoppedReplicaCycle({ written: 0, complete: false });
  } finally {
    await Promise.all([first.close(), second.close()]);
  }
});

it('keeps TonPays V2 callback outcomes scoped by tenant and hour outside panel counters', async () => {
  let now = Date.UTC(2026, 11, 20, 10, 15);
  const first = new RedisProviderDiagnostics(clients[0]!, () => now);
  const second = new RedisProviderDiagnostics(clients[1]!, () => now);
  const tenant = randomUUID();
  const otherTenant = randomUUID();
  try {
    expect(await first.readTonPaysV2CallbackTraffic(tenant)).toBeNull();
    first.countTonPaysV2Callback(tenant, 'accepted');
    first.countTonPaysV2Callback(tenant, 'invalid');
    second.countTonPaysV2Callback(tenant, 'invalid');
    second.countTonPaysV2Callback(tenant, 'duplicate');
    second.countTonPaysV2Callback(otherTenant, 'accepted');
    first.count(tenant, 'loginRequests');
    await Promise.all([first.flush(), second.flush()]);

    expect(await second.readTonPaysV2CallbackTraffic(tenant)).toEqual({
      windowStartedAt: '2026-12-20T10:00:00.000Z',
      accepted: 1,
      invalid: 2,
      duplicate: 1,
    });
    expect(await second.readTonPaysV2CallbackTraffic(otherTenant)).toMatchObject({
      accepted: 1,
      invalid: 0,
      duplicate: 0,
    });
    const panel = await second.read(tenant, null);
    expect(panel).toMatchObject({ loginRequests: 1 });
    expect(panel).not.toHaveProperty('invalid');

    now += 3_600_000;
    expect(await first.readTonPaysV2CallbackTraffic(tenant)).toBeNull();
  } finally {
    await Promise.all([first.close(), second.close()]);
  }
});

const panel = (authenticationScope = testScope()): ProviderTarget => ({
  baseUrl: 'https://synthetic-panel.example.test/',
  credentials: { shape: 'USERNAME_PASSWORD', username: 'operator', password: 'synthetic-secret' },
  authenticationScope,
});
const reply = (status: number, bodyText = ''): ProviderHttpResult => ({
  ok: true,
  status,
  headers: {},
  setCookie: [],
  bodyText,
});
const pair = (securityRevision = () => 'default') =>
  [
    new ProviderBearerSessions(clients[0]!, installationKey, 2_000, securityRevision),
    new ProviderBearerSessions(clients[1]!, installationKey, 2_000, securityRevision),
  ] as const;
const read = { method: 'GET' } as const;

beforeAll(async () => {
  await Promise.all(clients.map((client) => client.connect()));
});
afterAll(() => {
  clients.forEach((client) => client.disconnect());
});

describe('distributed provider bearer sessions', () => {
  it('shares the RickPanel block-list grant between replica reads and writes', async () => {
    const [first, second] = pair();
    const a = new RickpanelAdapter({}, first);
    const b = new RickpanelAdapter({}, second);
    const target = panel();
    const send = vi.fn(async (request: ProviderHttpRequest): Promise<ProviderHttpResult> => {
      if (request.method === 'POST') {
        return reply(200, JSON.stringify({ access_token: 'synthetic-blocks', expires_in: 120 }));
      }
      if (request.path === 'api/subscription/categories') {
        return reply(
          200,
          JSON.stringify([{ key: 'test', name: 'Test', assets: [], sort_order: 0 }]),
        );
      }
      return reply(
        200,
        JSON.stringify({ categories: ['test'], inherited: [], effective: ['test'] }),
      );
    });
    expect(await a.blockCategories(target, { send })).toMatchObject({ ok: true });
    expect(await b.userBlocks(target, { send }, 'subscriber', ['test'])).toMatchObject({
      ok: true,
    });
    expect(send.mock.calls.map(([request]) => request.method)).toEqual(['POST', 'GET', 'PUT']);
  });

  it.each(['rickpanel', 'marzban'] as const)(
    'bounds a %s health probe with a rejected bearer',
    async (provider) => {
      const [sessions] = pair();
      const adapter =
        provider === 'rickpanel'
          ? new RickpanelAdapter({}, sessions)
          : new MarzbanAdapter(sessions);
      let grants = 0;
      const send = vi.fn(async (request: ProviderHttpRequest): Promise<ProviderHttpResult> => {
        if (request.method === 'POST') {
          grants += 1;
          return reply(
            200,
            JSON.stringify({ access_token: `synthetic-probe-${grants}`, expires_in: 120 }),
          );
        }
        return request.headers?.['authorization'] === 'Bearer synthetic-probe-1'
          ? reply(401)
          : reply(200, '{"version":"0.8.4"}');
      });
      expect(await adapter.probe(panel(), { send })).toMatchObject({ ok: true, degraded: false });
      expect(send.mock.calls.map(([request]) => request.method)).toEqual([
        'POST',
        'GET',
        'POST',
        'GET',
      ]);
      expect(send).toHaveBeenCalledTimes(adapter.descriptor.maxRequestsPerProbe);
    },
  );

  it('makes one grant across replicas and stores ciphertext rather than the token or credentials', async () => {
    const [a, b] = pair();
    const target = panel();
    const token = 'synthetic-token-never-persisted-in-plaintext';
    const login = vi.fn(async () => bearerLogin(token, 60));
    const results = await Promise.all(
      Array.from({ length: 40 }, (_, index) =>
        (index % 2 === 0 ? a : b).open('rickpanel', target, login),
      ),
    );
    expect(login).toHaveBeenCalledTimes(1);
    expect(results.every((item) => item.ok && item.token === token)).toBe(true);
    const keys = await clients[0]!.keys('nexa:provider-session:v1:*');
    expect(keys.length).toBeGreaterThan(0);
    const stored = (await clients[0]!.mget(...keys)).join(' ');
    for (const forbidden of [token, 'synthetic-secret', 'synthetic-panel', 'operator']) {
      expect(stored).not.toContain(forbidden);
      expect(keys.join(' ')).not.toContain(forbidden);
    }
  });

  it('isolates tenant, panel, provider, endpoint, credential changes and egress policy changes', async () => {
    let policy = 'a';
    const [manager] = pair(() => policy);
    const scope = testScope();
    const target = panel(scope);
    const login = vi.fn(async () => bearerLogin('scoped-token', 120));
    for (const other of [
      target,
      panel({ ...scope, tenantId: randomUUID() }),
      panel({ ...scope, panelId: randomUUID() }),
      panel({ ...scope, credentialRevision: '2' }),
      { ...target, baseUrl: 'https://second-panel.example.test' },
      {
        ...target,
        credentials: { shape: 'USERNAME_PASSWORD', username: 'operator', password: 'rotated' },
      } as const,
    ]) {
      await manager.open('rickpanel', other, login);
    }
    await manager.open('marzban', target, login);
    policy = 'b';
    await manager.open('rickpanel', target, login);
    expect(login).toHaveBeenCalledTimes(8);
  });

  it('refreshes one safe read and prevents a stale 401 from evicting the replacement', async () => {
    const [a, b] = pair();
    const target = panel();
    let token = 'first';
    const login = vi.fn(async () => bearerLogin(token, 120));
    const first = await a.open('rickpanel', target, login);
    const stale = await b.open('rickpanel', target, login);
    if (!first.ok || !stale.ok) throw new Error('fixture authentication failed');
    token = 'replacement';
    const request = vi.fn(async (sentToken: string) => reply(sentToken === token ? 200 : 401));
    expect((await first.send(read, request)).status).toBe(200);
    expect((await stale.send(read, request)).status).toBe(200);
    expect(request.mock.calls.map(([sent]) => sent)).toEqual([
      'first',
      'replacement',
      'first',
      'replacement',
    ]);
    expect(login).toHaveBeenCalledTimes(2);
  });

  it.each(['rickpanel', 'marzban'] as const)(
    'defers a %s mutation rejected by a cached bearer without replaying it immediately',
    async (provider) => {
      const [a, b] = pair();
      const target = panel();
      let token = 'one';
      const login = vi.fn(async () => bearerLogin(token, 60));
      await a.open(provider, target, login);
      const cached = await b.open(provider, target, login);
      if (!cached.ok) throw new Error('fixture authentication failed');
      const forbidden = vi.fn(async () => reply(403));
      expect((await cached.send(read, forbidden)).status).toBe(403);
      await a.open(provider, target, login);
      expect(login).toHaveBeenCalledTimes(1);

      token = 'replacement';
      const mutate = vi.fn(async (sent: string) => reply(sent === token ? 200 : 401));
      const write = { method: 'POST', effect: 'WRITE' } as const;
      const refused = await cached.send(write, mutate);
      expect(refused).toEqual({ ok: false, failure: 'UNREACHABLE', status: 401 });
      if (refused.ok) throw new Error('the stale bearer must be refused');
      expect(PROVIDER_FAILURE_RETRYABLE[refused.failure]).toBe(true);
      expect(operationFailureOutcome(refused.failure, 'PROVISION')).toBe('FAILED');
      expect(mutate).toHaveBeenCalledTimes(1);
      expect(login).toHaveBeenCalledTimes(1);

      const nextAttempt = await a.open(provider, target, login);
      if (!nextAttempt.ok) throw new Error('the next attempt must obtain fresh authentication');
      expect((await nextAttempt.send(write, mutate)).status).toBe(200);
      expect(mutate.mock.calls.map(([sent]) => sent)).toEqual(['one', 'replacement']);
      expect(login).toHaveBeenCalledTimes(2);
    },
  );

  it.each(['opaque', 'header.e30.signature'])(
    'bounds reuse of a token without expiry metadata (%s)',
    async (token) => {
      const [a, b] = pair();
      const target = panel();
      const keysBefore = new Set(await clients[0]!.keys('nexa:provider-session:v1:*'));
      const login = vi.fn(async () => bearerLogin(token, undefined));
      const shared = await Promise.all([
        a.open('rickpanel', target, login),
        b.open('rickpanel', target, login),
      ]);
      expect(shared).toMatchObject([
        { ok: true, token },
        { ok: true, token },
      ]);
      expect(login).toHaveBeenCalledTimes(1);
      const [key] = (await clients[0]!.keys('nexa:provider-session:v1:*')).filter(
        (key) => !keysBefore.has(key) && !key.endsWith(':lease'),
      );
      expect(key).toBeDefined();
      const remaining = await clients[0]!.pttl(key!);
      expect(remaining).toBeGreaterThan(285_000);
      expect(remaining).toBeLessThanOrEqual(300_000);
    },
  );

  it('uses earlier JWT expiry and cools down rejected grants', async () => {
    const [a, b] = pair();
    const jwtTarget = panel();
    const claims = Buffer.from(
      JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 30 }),
    ).toString('base64url');
    const keysBefore = new Set(await clients[0]!.keys('nexa:provider-session:v1:*'));
    const jwt = vi.fn(async () => bearerLogin(`header.${claims}.signature`, 120));
    await a.open('rickpanel', jwtTarget, jwt);
    await b.open('rickpanel', jwtTarget, jwt);
    expect(jwt).toHaveBeenCalledTimes(1);
    const [key] = (await clients[0]!.keys('nexa:provider-session:v1:*')).filter(
      (key) => !keysBefore.has(key) && !key.endsWith(':lease'),
    );
    expect(key).toBeDefined();
    const remaining = await clients[0]!.pttl(key!);
    expect(remaining).toBeGreaterThan(0);
    expect(remaining).toBeLessThan(30_000);
    const login = vi.fn(
      async () => ({ ok: false, failure: 'AUTHENTICATION_FAILED', status: 403 }) as const,
    );
    const blocked = panel();
    expect(await a.open('rickpanel', blocked, login)).toEqual({
      ok: false,
      failure: 'AUTHENTICATION_FAILED',
      status: 403,
    });
    expect(await b.open('rickpanel', blocked, login)).toEqual({
      ok: false,
      failure: 'UNREACHABLE',
      status: null,
    });
    expect(login).toHaveBeenCalledTimes(1);
  });

  it('does not reuse a bearer that the grant says expires immediately', async () => {
    const [a, b] = pair();
    const target = panel();
    const login = vi.fn(async () => bearerLogin('immediately-expired', 0));
    await a.open('rickpanel', target, login);
    await b.open('rickpanel', target, login);
    expect(login).toHaveBeenCalledTimes(2);
  });

  it('returns a bounded failure during loss of Redis without launching independent grants', async () => {
    const store = {
      get: vi.fn().mockRejectedValue(new Error('unavailable')),
      set: vi.fn(),
      eval: vi.fn(),
    };
    const manager = new ProviderBearerSessions(store, installationKey, 2_000);
    const login = vi.fn(async () => bearerLogin('opaque', 60));
    expect(await manager.open('rickpanel', panel(), login)).toEqual({
      ok: false,
      failure: 'UNREACHABLE',
      status: null,
    });
    expect(login).not.toHaveBeenCalled();
  });

  it('bounds a local waiter while the lease owner is already sending a grant', async () => {
    const manager = new ProviderBearerSessions(clients[0]!, installationKey, 15_000);
    const target = panel();
    let entered!: () => void;
    let admit!: () => void;
    const loginStarted = new Promise<void>((resolve) => (entered = resolve));
    const available = new Promise<void>((resolve) => (admit = resolve));
    const backgroundLogin = vi.fn(async () => {
      entered();
      await available;
      return bearerLogin('background-token', 60);
    });
    const foregroundLogin = vi.fn(async () => bearerLogin('foreground-token', 60));
    const background = manager.open('rickpanel', target, backgroundLogin);
    try {
      await loginStarted;
      const foreground = await Promise.race([
        manager.open('rickpanel', target, foregroundLogin),
        sleep(6_500, 'wait exceeded bound', { ref: false }),
      ]);
      expect(foreground).toEqual({ ok: false, failure: 'UNREACHABLE', status: null });
      expect(foregroundLogin).not.toHaveBeenCalled();
    } finally {
      admit();
      await background;
    }
    expect(await background).toMatchObject({ ok: true, token: 'background-token' });
    expect(await manager.open('rickpanel', target, foregroundLogin)).toMatchObject({
      ok: true,
      token: 'background-token',
    });
    expect(backgroundLogin).toHaveBeenCalledTimes(1);
    expect(foregroundLogin).not.toHaveBeenCalled();
  });

  it('lets foreground replicas acquire while background authentication waits for admission', async () => {
    const [local, remote] = pair();
    const target = panel();
    let entered!: () => void;
    let admit!: () => void;
    const admitted = new Promise<void>((resolve) => (entered = resolve));
    const available = new Promise<void>((resolve) => (admit = resolve));
    const backgroundLogin = vi.fn(async () => bearerLogin('background-token', undefined));
    const foregroundLogin = vi.fn(async () => bearerLogin('foreground-token', undefined));
    const background = local.open('rickpanel', target, backgroundLogin, async () => {
      entered();
      await available;
    });
    try {
      await admitted;
      const exact = await Promise.all(
        Array.from({ length: 30 }, (_, index) =>
          (index % 2 === 0 ? local : remote).open('rickpanel', target, foregroundLogin),
        ),
      );
      expect(exact.every((value) => value.ok && value.token === 'foreground-token')).toBe(true);
      expect(foregroundLogin).toHaveBeenCalledTimes(1);
      expect(backgroundLogin).not.toHaveBeenCalled();
    } finally {
      admit();
    }
    expect(await background).toMatchObject({ ok: true, token: 'foreground-token' });
    expect(backgroundLogin).not.toHaveBeenCalled();
  });

  it('reclaims an abandoned lease and fences the late grant from using stale credentials', async () => {
    const expired = new ProviderBearerSessions(clients[0]!, installationKey, 250, () => 'default');
    const [, current] = pair();
    const target = panel();
    let started!: () => void;
    let resume!: () => void;
    const caught = new Promise<void>((resolve) => (started = resolve));
    const pause = new Promise<void>((resolve) => (resume = resolve));
    const former = expired.open('rickpanel', target, async () => {
      started();
      await pause;
      return { ok: false, failure: 'AUTHENTICATION_FAILED', status: 401 };
    });
    const login = vi.fn(async () => bearerLogin('new-owner-token', undefined));
    try {
      await caught;
      expect(await current.open('rickpanel', target, login)).toMatchObject({
        ok: true,
        token: 'new-owner-token',
      });
      expect(login).toHaveBeenCalledTimes(1);
    } finally {
      resume();
    }
    expect(await former).toMatchObject({ ok: true, token: 'new-owner-token' });
    expect(await expired.open('rickpanel', target, login)).toMatchObject({
      ok: true,
      token: 'new-owner-token',
    });
    expect(login).toHaveBeenCalledTimes(1);
  });
});
