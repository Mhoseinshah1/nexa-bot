import type { ProviderHttpClient, ProviderHttpRequest, ProviderHttpResult } from '@nexa/contracts';
import { describe, expect, it, vi } from 'vitest';
import { updateBlockedCategory } from '../../apps/api/src/modules/platform/providers/application/blocked-category-update';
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
