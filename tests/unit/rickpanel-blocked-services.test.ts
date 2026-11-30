import {
  panelBlockAdminCommandSchema,
  serviceBlockWriteSchema,
  type ProviderHttpClient,
  type ProviderHttpRequest,
  type ProviderHttpResult,
} from '@nexa/contracts';
import { describe, expect, it, vi } from 'vitest';
import {
  updateBlockedCategories,
  updateBlockedCategory,
} from '../../apps/api/src/modules/platform/providers/application/blocked-category-update';
import { RickpanelAdapter } from '../../apps/api/src/modules/platform/providers/infrastructure/rickpanel.adapter';

const target = {
  baseUrl: 'https://rickpanel.example.test/',
  credentials: { shape: 'USERNAME_PASSWORD', username: 'operator', password: 'test-password' },
} as const;
const ok = <T>(value: T) => ({ ok: true as const, value });
const state = {
  categories: ['unknown-upstream-key'],
  inherited: ['admin-key'],
  effective: ['unknown-upstream-key', 'admin-key'],
};
const response = (status: number, value: unknown): ProviderHttpResult => ({
  ok: true,
  status,
  bodyText: JSON.stringify(value),
  headers: {},
  setCookie: [],
});

function client(...answers: ProviderHttpResult[]) {
  const send = vi.fn(async (_request: ProviderHttpRequest) => {
    const next = answers.shift();
    if (next === undefined) throw new Error('Unexpected provider request');
    return next;
  });
  return { send } satisfies ProviderHttpClient;
}

describe('RickPanel Blocked Services wire contract', () => {
  const token = response(200, { access_token: 'test-bearer' });
  const adapter = new RickpanelAdapter();
  it('discovers dynamic keys from the documented array and refuses malformed success', async () => {
    const sample = [{ key: 'new-application', name: 'Label', assets: [], sort_order: 7 }];
    const http = client(token, response(200, sample));
    expect(await adapter.blockCategories(target, http)).toEqual(ok(sample));
    expect(http.send.mock.calls[1]?.[0]).toMatchObject({
      method: 'GET',
      path: 'api/subscription/categories',
      headers: { authorization: 'Bearer test-bearer' },
    });
    expect(
      await adapter.blockCategories(target, client(token, response(200, { categories: sample }))),
    ).toMatchObject({
      ok: false,
      failure: 'MALFORMED_RESPONSE',
    });
  });

  it('sends the user replacement as a JSON array, including an explicit empty array', async () => {
    const http = client(token, response(200, state));
    expect(await adapter.userBlocks(target, http, 'subscriber-1', [])).toEqual(ok(state));
    expect(http.send.mock.calls[1]?.[0]).toMatchObject({
      method: 'PUT',
      effect: 'WRITE',
      path: 'api/user/subscriber-1/blocks',
      body: { kind: 'json', value: { categories: [] } },
    });
  });

  it('targets the calling admin and preserves the provider refusal', async () => {
    const http = client(token, response(403, { detail: 'untrusted text' }));
    expect(await adapter.adminBlocks(target, http, ['new-application'])).toEqual({
      ok: false,
      failure: 'PROVIDER_REFUSED',
      status: 403,
    });
    expect(http.send.mock.calls[1]?.[0]).toMatchObject({
      method: 'PUT',
      path: 'api/admin/operator/blocks',
    });
  });

  it.each([401, 404])(
    'keeps HTTP %s available for capability and access checks',
    async (status) => {
      expect(
        await adapter.blockCategories(
          target,
          client(token, response(status, { detail: 'ignored' })),
        ),
      ).toMatchObject({ ok: false, status });
    },
  );
});

it('rejects empty, repeated or mixed changes and requires explicit global confirmation', () => {
  const single = { category: 'known', blocked: true };
  for (const value of [
    { changes: [] },
    { changes: [single, single] },
    { ...single, changes: [] },
  ]) {
    expect(serviceBlockWriteSchema.safeParse(value).success).toBe(false);
  }
  expect(serviceBlockWriteSchema.safeParse(single).success).toBe(true);
  const global = { changes: [single], idempotencyKey: 'test-key' };
  expect(panelBlockAdminCommandSchema.safeParse(global).success).toBe(false);
  expect(panelBlockAdminCommandSchema.safeParse({ ...global, confirmGlobal: true }).success).toBe(
    true,
  );
});

describe('batch category replacement', () => {
  const changes = [
    { category: 'chosen-off', blocked: false },
    { category: 'chosen-on', blocked: true },
  ];
  const before = {
    ...state,
    categories: [...state.categories, 'chosen-off', 'concurrent-unrelated'],
  };
  const expected = ['unknown-upstream-key', 'concurrent-unrelated', 'chosen-on'];

  it('uses a single write after the fresh read and verifies the complete personal list', async () => {
    const after = { ...before, categories: expected };
    const read = vi.fn().mockResolvedValueOnce(ok(before)).mockResolvedValueOnce(ok(after));
    const replace = vi.fn().mockResolvedValue(ok(after));
    const result = await updateBlockedCategories({
      changes,
      read,
      replace,
      holdsLock: async () => true,
    });
    expect(result).toEqual({ outcome: 'CHANGED', state: after });
    expect(read).toHaveBeenCalledTimes(2);
    expect(replace.mock.calls).toEqual([[expected]]);
    expect(read.mock.invocationCallOrder[0]).toBeLessThan(replace.mock.invocationCallOrder[0]!);
    expect(replace.mock.invocationCallOrder[0]).toBeLessThan(read.mock.invocationCallOrder[1]!);
  });

  it('avoids a false success when a requested unblock became inherited during the write', async () => {
    const after = {
      ...before,
      categories: expected,
      inherited: [...before.inherited, 'chosen-off'],
    };
    const read = vi.fn().mockResolvedValueOnce(ok(before)).mockResolvedValueOnce(ok(after));
    const replace = vi.fn().mockResolvedValue(ok(after));
    expect(
      await updateBlockedCategories({ changes, read, replace, holdsLock: async () => true }),
    ).toEqual({ outcome: 'UNCONFIRMED' });
    expect(replace).toHaveBeenCalledTimes(1);
  });

  it.each([
    [{ ...before, inherited: [...before.inherited, 'chosen-on'] }, 'LOCKED'],
    [{ ...before, cooldown: { 'chosen-on': 61 } }, 'RATE_LIMITED'],
  ] as const)(
    'keeps the whole batch unapplied when a fresh read finds a new lock',
    async (current, outcome) => {
      const replace = vi.fn();
      expect(
        await updateBlockedCategories({
          changes,
          read: async () => ok(current),
          replace,
          holdsLock: async () => true,
        }),
      ).toEqual({ outcome, state: current });
      expect(replace).not.toHaveBeenCalled();
    },
  );
});

describe('one blocked category replacement', () => {
  it('keeps unknown personal keys, excludes inherited keys and reconciles a lost response', async () => {
    const replacement = [...state.categories, 'new-application'];
    const after = { ...state, categories: replacement };
    const read = vi.fn().mockResolvedValueOnce(ok(state)).mockResolvedValueOnce(ok(after));
    const replace = vi.fn().mockResolvedValue({ ok: false, failure: 'UNKNOWN', status: null });
    expect(
      await updateBlockedCategory({
        category: 'new-application',
        blocked: true,
        read,
        replace,
        holdsLock: async () => true,
      }),
    ).toEqual({ outcome: 'CHANGED', state: after });
    expect(replace.mock.calls).toEqual([[replacement]]);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('reads numeric cooldown after 429 without replaying the replacement', async () => {
    const after = { ...state, cooldown: { 'new-application': 63 } };
    const read = vi.fn().mockResolvedValueOnce(ok(state)).mockResolvedValueOnce(ok(after));
    const replace = vi.fn().mockResolvedValue({ ok: false, failure: 'RATE_LIMITED', status: 429 });
    expect(
      await updateBlockedCategory({
        category: 'new-application',
        blocked: true,
        read,
        replace,
        holdsLock: async () => true,
      }),
    ).toEqual({ outcome: 'RATE_LIMITED', state: after });
    expect(replace).toHaveBeenCalledTimes(1);
  });

  it.each([
    [true, false, false],
    [true, true, false],
  ])(
    'never confirms a PUT if the lock is lost during the write or readback (%s %s %s)',
    async (...checks) => {
      const after = { ...state, categories: [...state.categories, 'new-application'] };
      const read = vi.fn().mockResolvedValueOnce(ok(state)).mockResolvedValueOnce(ok(after));
      const replace = vi.fn().mockResolvedValue(ok(after));
      const holdsLock = vi.fn(async () => checks.shift() ?? false);
      expect(
        await updateBlockedCategory({
          category: 'new-application',
          blocked: true,
          read,
          replace,
          holdsLock,
        }),
      ).toEqual({ outcome: 'LOCK_LOST', observed: after });
      expect(read).toHaveBeenCalledTimes(2);
      expect(replace).toHaveBeenCalledTimes(1);
    },
  );

  it('cannot report even an unchanged state after losing the lock during the fresh GET', async () => {
    const replace = vi.fn();
    expect(
      await updateBlockedCategory({
        category: 'unknown-upstream-key',
        blocked: true,
        read: async () => ok(state),
        replace,
        holdsLock: async () => false,
      }),
    ).toEqual({ outcome: 'LOCK_LOST', observed: state });
    expect(replace).not.toHaveBeenCalled();
  });

  it('clears only the selected admin category and respects an uneditable account', async () => {
    const before = { categories: ['selected', 'legacy'], editable: true };
    const after = { ...before, categories: ['legacy'] };
    const replace = vi.fn().mockResolvedValue(ok(after));
    const input = { category: 'selected', blocked: false, replace, holdsLock: async () => true };
    const read = vi.fn().mockResolvedValueOnce(ok(before)).mockResolvedValueOnce(ok(after));
    expect(await updateBlockedCategory({ ...input, read })).toEqual({
      outcome: 'CHANGED',
      state: after,
    });
    expect(replace).toHaveBeenCalledExactlyOnceWith(['legacy']);
    expect(
      await updateBlockedCategory({
        ...input,
        read: async () => ok({ ...before, editable: false }),
      }),
    ).toMatchObject({ outcome: 'LOCKED' });
    expect(replace).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['admin-key', false, true, 'LOCKED'],
    ['unknown-upstream-key', true, true, 'UNCHANGED'],
    ['new-application', true, false, 'LOCK_LOST'],
  ] as const)('refuses unnecessary writes for %s', async (category, blocked, held, outcome) => {
    const replace = vi.fn();
    expect(
      await updateBlockedCategory({
        category,
        blocked,
        read: async () => ok(state),
        replace,
        holdsLock: async () => held,
      }),
    ).toMatchObject({ outcome });
    expect(replace).not.toHaveBeenCalled();
  });
});
