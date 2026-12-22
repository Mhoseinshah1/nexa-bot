import { afterEach, describe, expect, it } from 'vitest';
import {
  canDeleteUser,
  canDisableUser,
  canEnableUser,
  providerDescriptor,
  type ProviderServiceTarget,
  type ProviderUserRef,
  type SanaeiActivation,
} from '@nexa/contracts';
import { SafeHttpClient } from '../../apps/api/src/infrastructure/net/safe-http';
import {
  CLIENT_DELETE_PATH,
  CLIENT_DISABLE_PATH,
  CLIENT_ENABLE_PATH,
  SanaeiAdapter,
} from '../../apps/api/src/modules/platform/providers/infrastructure/sanaei.adapter';
import { CANARY, startFake3xUi, type Behaviour, type Fake3xUi } from '../support/fake-3xui';

/**
 * W15: suspend, resume and terminate on 3X-UI v3.7.0, against the fake panel on a real socket.
 *
 * The fake reproduces what was read at commit `f727d04f6522bb94a8fb52e8352fdcafb51c11e1`. It is
 * not a real panel: the operations stay undeclared until one has accepted them
 * (`docs/providers/sanaei-3xui.md`), and the first test holds that.
 *
 * MUTATION (each reverted, the named test failed, restored):
 *  - the identity comparison removed -> 'never touches a client this installation did not make';
 *  - the read-back removed -> 'does not take the panel’s word';
 *  - the version check removed -> 'writes nothing on another release'.
 */

let fake: Fake3xUi | null = null;
afterEach(async () => {
  await fake?.close();
  fake = null;
});

const MINE: ProviderUserRef = {
  username: 'nx-mine',
  subscriptionRef: 'sub-mine',
  clientId: '11111111-1111-4111-8111-111111111111',
};
const adapter = new SanaeiAdapter();
const WRITES = [CLIENT_ENABLE_PATH, CLIENT_DISABLE_PATH, CLIENT_DELETE_PATH];

async function start(mode: 'token' | 'session' = 'token') {
  fake = await startFake3xUi({
    tokens: { [CANARY.token]: 'admin' },
    username: CANARY.username,
    password: CANARY.password,
  });
  const panel = fake;
  for (const [email, subId, id] of [
    [MINE.username, MINE.subscriptionRef, MINE.clientId],
    ['nx-neighbour', 'sub-other', '22222222-2222-4222-8222-222222222222'],
  ] as const) {
    panel.putClient({ id, email, subId, totalGB: 100, expiryTime: 0, up: 3, down: 4 });
  }
  const target: ProviderServiceTarget = {
    baseUrl: panel.baseUrl,
    credentials:
      mode === 'token'
        ? { shape: 'OPAQUE_TOKEN', token: CANARY.token }
        : {
            shape: 'USERNAME_PASSWORD',
            username: CANARY.username,
            password: CANARY.password,
          },
    activation: { subscriptionDomain: 'sub.example.test', inboundId: 1 } as SanaeiActivation,
  };
  const http = new SafeHttpClient({
    allowLoopback: true,
    totalTimeoutMs: 2_000,
    maxResponseBytes: 64 * 1024,
    maxRetries: 0,
  }).forBase(panel.baseUrl);
  const run = (
    operation: 'suspendUser' | 'resumeUser' | 'terminateUser',
    ref: ProviderUserRef = MINE,
  ) => adapter[operation](target, http, ref);
  const writes = () =>
    panel.requests.filter(
      ({ method, path }) =>
        method === 'POST' && WRITES.some((route) => path.startsWith(`/${route}`)),
    );
  const during = (behaviour: Behaviour) => panel.setBehaviour(behaviour);
  return { panel, run, writes, during };
}

describe('W15: 3X-UI suspend, resume and terminate', () => {
  it('stays undeclared: no surface or operation may reach it yet', () => {
    const declared = providerDescriptor('sanaei')?.capabilities ?? [];
    for (const capability of ['DISABLE_USER', 'ENABLE_USER', 'DELETE_USER'] as const) {
      expect(declared).not.toContain(capability);
      expect(adapter.supports(capability)).toBe(false);
    }
    expect([canDisableUser(adapter), canEnableUser(adapter), canDeleteUser(adapter)]).toEqual([
      false,
      false,
      false,
    ]);
  });

  it.each(['token', 'session'] as const)(
    'suspends, resumes and terminates one client and leaves its neighbour alone (%s)',
    async (mode) => {
      const { panel, run, writes } = await start(mode);
      const neighbour = panel.clients.get('nx-neighbour');
      expect(await run('suspendUser')).toMatchObject({
        ok: true,
        found: true,
        usage: { usedBytes: 7n, totalBytes: 100n },
      });
      expect(panel.clients.get(MINE.username)?.enable).toBe(false);
      expect(await run('resumeUser')).toMatchObject({ ok: true, found: true });
      expect(panel.clients.get(MINE.username)?.enable).toBe(true);
      expect(await run('terminateUser')).toEqual({ ok: true, wasPresent: true });
      expect(panel.clients.has(MINE.username)).toBe(false);
      expect(panel.clients.get('nx-neighbour')).toEqual(neighbour);
      expect(writes()).toHaveLength(3);
      for (const { headers, body } of writes()) {
        expect(body).not.toContain('nx-neighbour');
        // The session's writes carry the CSRF token; a bearer token needs none.
        expect(headers['x-csrf-token'] === undefined).toBe(mode === 'token');
      }
    },
  );

  it('is safe to replay: the same end, and a confirmed absence the second time', async () => {
    const { panel, run, writes } = await start();
    await run('suspendUser');
    expect(await run('suspendUser')).toMatchObject({ ok: true, found: true });
    expect(panel.clients.get(MINE.username)?.enable).toBe(false);
    await run('terminateUser');
    const before = writes().length;
    expect(await run('terminateUser')).toEqual({ ok: true, wasPresent: false });
    expect(await run('suspendUser')).toEqual({ ok: true, found: false });
    expect(await run('resumeUser')).toEqual({ ok: true, found: false });
    expect(writes(), 'an absent client is never written to').toHaveLength(before);
  });

  it('writes nothing on another release', async () => {
    const { run, writes, during } = await start();
    during('version-3.8.0');
    for (const operation of ['suspendUser', 'resumeUser', 'terminateUser'] as const) {
      expect(await run(operation)).toMatchObject({ ok: false, failure: 'UNSUPPORTED_CAPABILITY' });
    }
    expect(writes()).toHaveLength(0);
  });

  it('never touches a client this installation did not make, whatever its name', async () => {
    const { panel, run, writes } = await start();
    for (const ref of [
      { ...MINE, subscriptionRef: 'sub-else' },
      { ...MINE, clientId: '33333333-3333-4333-8333-333333333333' },
    ]) {
      for (const operation of ['suspendUser', 'terminateUser'] as const) {
        expect(await run(operation, ref)).toMatchObject({ ok: false, failure: 'PROVIDER_REFUSED' });
      }
    }
    expect(writes()).toHaveLength(0);
    expect(panel.clients.size).toBe(2);
  });

  it.each(['manage-partial', 'manage-lies'] as const)(
    'does not take the panel’s word for a change it did not finish (%s)',
    async (behaviour) => {
      const { panel, run, during } = await start();
      during(behaviour);
      expect(await run('suspendUser')).toMatchObject({ ok: false, failure: 'PROVIDER_ERROR' });
      expect(await run('terminateUser')).toMatchObject({ ok: false, failure: 'PROVIDER_ERROR' });
      expect(panel.clients.has(MINE.username)).toBe(true);
      // Asked again once the panel has recovered, it finishes.
      during('healthy');
      expect(await run('suspendUser')).toMatchObject({ ok: true, found: true });
      expect(await run('terminateUser')).toEqual({ ok: true, wasPresent: true });
    },
  );

  it('reports a lost answer as a failure, never as done, and sends the write once', async () => {
    const { run, writes, during } = await start();
    during('manage-lost-reply');
    const lost = await run('terminateUser');
    expect(lost.ok).toBe(false);
    expect(writes()).toHaveLength(1);
    // What reconciliation then reads is a confirmed absence.
    during('healthy');
    expect(await run('terminateUser')).toEqual({ ok: true, wasPresent: false });
  });

  it('does not read a refused lookup, or a failing one, as absence', async () => {
    const { run, writes, during } = await start();
    for (const behaviour of ['get-fails', 'traffic-500'] as const) {
      during(behaviour);
      expect(await run('terminateUser')).toMatchObject({ ok: false, failure: 'PROVIDER_ERROR' });
    }
    expect(writes()).toHaveLength(0);
  });
});
