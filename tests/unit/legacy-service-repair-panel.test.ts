import { describe, expect, it } from 'vitest';
import type { Container } from '../../apps/api/src/container';
import {
  NAMES_PER_CHUNK,
  SINGLE_USER_READ,
  emptyPanelRequestCounts,
  inventoryFor,
  readPanelNames,
  type NeededNames,
} from '../../apps/api/src/maintenance/legacy-service-repair/panel';
import { readOnlyRickpanelHttp } from '../../apps/api/src/modules/platform/providers/infrastructure/rickpanel-inventory';

/**
 * RickPanel blocker: the repair's ONLY panel request is `GET api/user/{name}`. These run the
 * real `readPanelNames`, `RickpanelInventoryReader.findAccount` and `readOnlyRickpanelHttp`
 * over a fake wire (no database, no network) and pin: zero list requests, no login, fail
 * closed, chunking, the facts each account carries, and that an unread name is never absent.
 */
type Answer =
  | {
      ok: true;
      status: number;
      headers: Record<string, string>;
      setCookie: string[];
      bodyText: string;
    }
  | { ok: false; failure: string; status: null };
interface FakeAccount {
  readonly username: string;
  readonly [field: string]: unknown;
}
const BASE = 'https://panel.example.test';
const answer = (status: number, body: unknown): Answer => ({
  ok: true,
  status,
  headers: {},
  setCookie: [],
  bodyText: typeof body === 'string' ? body : JSON.stringify(body),
});

function fakePanel(
  options: {
    accounts?: readonly FakeAccount[];
    sensitive?: boolean;
    fail?: (path: string) => Answer | null;
    login?: 'cached' | 'network';
    defect?: 'list' | null;
  } = {},
) {
  const {
    accounts = [],
    sensitive = false,
    fail = () => null,
    login = 'cached',
    defect = null,
  } = options;
  const wire: string[] = [];
  const leases: string[] = [];
  const client = {
    async send(request: { method: string; path: string }): Promise<Answer> {
      wire.push(`${request.method} ${request.path}`);
      const forced = fail(request.path);
      if (forced !== null) return forced;
      const single = /^\/?api\/user\/([^/?#]+)$/u.exec(request.path);
      if (request.method !== 'GET' || single === null) return answer(200, { users: [], total: 0 });
      const asked = decodeURIComponent(single[1] ?? '');
      const exact = accounts.find((one) => one.username === asked);
      const folded = sensitive
        ? []
        : accounts.filter((one) => one.username.toLowerCase() === asked.toLowerCase());
      const hit = exact ?? (folded.length === 1 ? folded[0] : undefined);
      if (hit === undefined) return answer(404, { detail: 'User not found' });
      return answer(200, {
        status: 'active',
        created_at: '2026-01-01T00:00:01Z',
        data_limit: 1,
        used_traffic: 0,
        expire: 0,
        ...hit,
      });
    },
  };
  const container = {
    clock: { now: () => new Date('2026-12-01T00:00:00Z') },
    rickpanelInventorySource: (opts: unknown) => {
      expect(opts).toEqual({ inventoryGetOnly: true });
      return {
        async withReadSession(
          _scope: unknown,
          panelId: string,
          fn: (session: unknown) => Promise<unknown>,
          wrap: (inner: typeof client) => typeof client,
        ) {
          leases.push(panelId);
          const wired = readOnlyRickpanelHttp(wrap(client) as never);
          const http = {
            // The cached-bearer session answers from the cache; `network` stands for a session
            // that would log in over the wire, which the allowlist must stop.
            exchangeToken: (form: never) =>
              login === 'cached'
                ? Promise.resolve(answer(200, { access_token: 'cached' }))
                : wired.exchangeToken(form),
            readUser: (bearer: string, name: string) =>
              defect === 'list' ? wired.listUsersPage(bearer, 0, 10) : wired.readUser(bearer, name),
            listUsersPage: wired.listUsersPage,
          };
          const target = {
            baseUrl: BASE,
            credentials: { shape: 'USERNAME_PASSWORD', username: 'u', password: 'p' },
          };
          const value = await fn({ target, http, now: () => 0 });
          return { ok: true, value, load: {}, refusedWrites: 0 };
        },
      };
    },
  } as unknown as Container;
  return { wire, leases, container };
}

const needed = (names: Record<string, string[]>): NeededNames =>
  new Map(Object.entries(names).map(([name, spellings]) => [name, new Set(spellings)]));
const scope = { tenantId: 't', botInstanceId: null } as never;

describe('readPanelNames', () => {
  it('sends only single-user GETs, never the list, and reports the counts', async () => {
    const panel = fakePanel({
      accounts: [{ username: 'Read_User', subscription_url: '/sub/abcdefgh12' }],
    });
    const counts = emptyPanelRequestCounts();
    const out = await readPanelNames(
      panel.container,
      scope,
      'p1',
      needed({ read_user: ['Read_User'], gone_user: [] }),
      counts,
    );
    expect(out).not.toBeNull();
    expect(panel.wire.filter((line) => !/^GET \/?api\/user\/[^/?#]+$/u.test(line))).toEqual([]);
    expect(panel.wire.filter((line) => /api\/users/u.test(line))).toEqual([]);
    expect(counts.singleUser).toBe(panel.wire.length);
    expect([counts.list, counts.other, counts.blocked, counts.blockedList]).toEqual([0, 0, 0, 0]);
    expect([...out!.queried].sort()).toEqual(['gone_user', 'read_user']);
    const found = out!.accounts.get('read_user') ?? [];
    // Case-insensitive panel: both spellings answer the same account, kept once.
    expect(found).toHaveLength(1);
    expect(found[0]?.exact).toBe('Read_User');
    expect(found[0]?.subscriptionUrl).toBe(`${BASE}/sub/abcdefgh12`);
    expect(found[0]?.createdAt).toBe(Date.parse('2026-01-01T00:00:01Z'));
    expect(out!.accounts.has('gone_user')).toBe(false);
  });

  it('keeps two exact spellings on a case-sensitive panel apart (CASE_COLLISION input)', async () => {
    const panel = fakePanel({
      sensitive: true,
      accounts: [{ username: 'Dup_User' }, { username: 'dup_user' }],
    });
    const out = await readPanelNames(
      panel.container,
      scope,
      'p1',
      needed({ dup_user: ['Dup_User'] }),
      emptyPanelRequestCounts(),
    );
    expect((out!.accounts.get('dup_user') ?? []).map((one) => one.exact).sort()).toEqual([
      'Dup_User',
      'dup_user',
    ]);
  });

  it('takes created_at as time evidence only with a UTC offset', async () => {
    for (const created_at of ['2026-01-01 00:00:01', '2026-01-01T00:00:01', null, 1767225601]) {
      const panel = fakePanel({ accounts: [{ username: 'x_user', created_at }] });
      const out = await readPanelNames(
        panel.container,
        scope,
        'p1',
        needed({ x_user: [] }),
        emptyPanelRequestCounts(),
      );
      expect(out!.accounts.get('x_user')?.[0]?.createdAt).toBeNull();
    }
  });

  it('stops a list request before the wire, counts it, and fails the read', async () => {
    const panel = fakePanel({ accounts: [{ username: 'a_user' }], defect: 'list' });
    const counts = emptyPanelRequestCounts();
    const out = await readPanelNames(panel.container, scope, 'p1', needed({ a_user: [] }), counts);
    expect(out).toBeNull();
    expect(panel.wire).toEqual([]);
    expect([counts.blocked, counts.blockedList, counts.list]).toEqual([1, 1, 0]);
  });

  it('stops a login (POST token) before the wire: cached bearer only', async () => {
    const panel = fakePanel({ accounts: [{ username: 'a_user' }], login: 'network' });
    const counts = emptyPanelRequestCounts();
    const out = await readPanelNames(panel.container, scope, 'p1', needed({ a_user: [] }), counts);
    expect(out).toBeNull();
    expect(panel.wire).toEqual([]);
    expect([counts.blocked, counts.blockedList]).toEqual([1, 0]);
  });

  for (const [label, failed] of [
    ['500', answer(500, {})],
    ['429', answer(429, {})],
    ['transport', { ok: false, failure: 'TRANSPORT_ERROR', status: null }],
    ['malformed', answer(200, 'not json')],
    ['another name', answer(200, { username: 'other_user' })],
  ] as const) {
    it(`fails the whole read closed when one lookup fails (${label})`, async () => {
      const panel = fakePanel({
        accounts: [{ username: 'a_user' }, { username: 'b_user' }],
        fail: (path) => (/b_user/u.test(path) ? (failed as Answer) : null),
      });
      const out = await readPanelNames(
        panel.container,
        scope,
        'p1',
        needed({ a_user: [], b_user: [] }),
        emptyPanelRequestCounts(),
      );
      expect(out).toBeNull();
    });
  }

  it('reads in chunks of NAMES_PER_CHUNK, one gate lease each; one failed chunk fails all', async () => {
    expect(NAMES_PER_CHUNK).toBe(250);
    const names: Record<string, string[]> = {};
    for (let n = 0; n < 600; n += 1) names[`u${String(n).padStart(4, '0')}`] = [];
    const panel = fakePanel({ accounts: [{ username: 'u0001' }] });
    const counts = emptyPanelRequestCounts();
    const out = await readPanelNames(panel.container, scope, 'p1', needed(names), counts);
    expect(panel.leases).toHaveLength(3);
    expect(out!.queried.size).toBe(600);
    expect([counts.names, counts.singleUser]).toEqual([600, 600]);
    const broken = fakePanel({ fail: (path) => (/u0520/u.test(path) ? answer(500, {}) : null) });
    expect(
      await readPanelNames(broken.container, scope, 'p1', needed(names), emptyPanelRequestCounts()),
    ).toBeNull();
  });
});

describe('the allowlist and the unread-name rule', () => {
  it('admits exactly one path segment under api/user', () => {
    for (const path of ['api/user/a', 'api/user/A_b-1', 'api/user/%D8%A7'])
      expect(SINGLE_USER_READ.test(path)).toBe(true);
    for (const path of [
      'api/users',
      'api/users?offset=0',
      'api/user/a/files',
      'api/user/a/revoke_sub',
      'api/user/a/usage',
      'api/user/a?x=1',
      'api/user/a#x',
      'api/user/',
      'api/admin/token',
      'sub/abc',
    ])
      expect(SINGLE_USER_READ.test(path)).toBe(false);
  });

  it('never hands a proof an inventory for a name the read did not ask about', () => {
    const read = { accounts: new Map(), queried: new Set(['asked_user']) };
    expect(inventoryFor(read, 'asked_user')).toBe(read.accounts);
    expect(inventoryFor(read, 'other_user')).toBeNull();
    expect(inventoryFor(null, 'asked_user')).toBeNull();
  });
});
