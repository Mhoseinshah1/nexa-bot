import { QueryClient, QueryObserver, useQueryClient } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import { SessionProvider } from '../../apps/web/src/session-provider';
import { useSessionSnapshot } from '../../apps/web/src/session-snapshot';
import { act, renderHook, waitFor } from '@testing-library/react';
import { sameAccess, watchQueues } from '../../apps/web/src/queue-refresh';
import { appearanceReviewSessionFixture } from './harness';

it('rejects a replaced session, account or access level even on the same origin', () => {
  const a = appearanceReviewSessionFixture();
  expect(sameAccess(a, { ...a, permissions: a.permissions.slice().reverse() })).toBe(true);
  expect(sameAccess(a, { ...a, appearanceReviewSession: 'b'.repeat(64) })).toBe(false);
  expect(sameAccess(a, { ...a, permissions: [] })).toBe(false);
  expect(sameAccess(a, { ...a, admin: { ...a.admin, id: 'another' } })).toBe(false);
});

it('revalidates only visible queues after session confirmation, even with an unchanged badge', async () => {
  const client = new QueryClient();
  const session = appearanceReviewSessionFixture();
  let next = session;
  const read = vi.fn(async () => ['server']);
  const other = vi.fn(async () => true);
  const counters = vi.fn(async () => ({ count: 1 }));
  const stops = [
    new QueryObserver(client, { queryKey: ['session'], queryFn: async () => next }).subscribe(
      () => undefined,
    ),
    new QueryObserver(client, { queryKey: ['payments'], queryFn: read }).subscribe(() => undefined),
    new QueryObserver(client, { queryKey: ['settings'], queryFn: other }).subscribe(
      () => undefined,
    ),
    new QueryObserver(client, { queryKey: ['nav-counters'], queryFn: counters }).subscribe(
      () => undefined,
    ),
  ];
  await waitFor(() => expect(client.getQueryData(['session'])).toEqual(session));
  const stop = watchQueues(client, session);
  const returnToTab = () => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    Reflect.deleteProperty(document, 'visibilityState');
    document.dispatchEvent(new Event('visibilitychange'));
  };
  try {
    returnToTab();
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    expect(counters).toHaveBeenCalledTimes(2);
    expect(other).toHaveBeenCalledTimes(1);
    next = { ...session, permissions: [] };
    returnToTab();
    await waitFor(() => expect(client.getQueryData(['session'])).toEqual(next));
    expect(read).toHaveBeenCalledTimes(2);
  } finally {
    stop();
    stops.forEach((unsubscribe) => unsubscribe());
    client.clear();
  }
});

it('isolates late results after a role change and after signing back in', () => {
  const session = appearanceReviewSessionFixture();
  const view = renderHook(() => ({ client: useQueryClient(), session: useSessionSnapshot() }), {
    wrapper: ({ children }) => <SessionProvider>{children}</SessionProvider>,
  });
  const first = view.result.current.client;
  act(() => {
    first.setQueryData(['session'], session);
  });
  expect(view.result.current.client).toBe(first);
  act(() => {
    first.setQueryData(['session'], { ...session, permissions: [] });
  });
  const second = view.result.current.client;
  expect(second).not.toBe(first);
  expect(view.result.current.session?.permissions).toEqual([]);
  act(() => {
    first.setQueryData(['customers'], ['late']);
  });
  expect(second.getQueryData(['customers'])).toBeUndefined();
  act(() => {
    second.setQueryData(['session'], null);
  });
  act(() => {
    second.setQueryData(['session'], session);
  });
  expect(view.result.current.client).not.toBe(second);
  view.unmount();
});

it('coalesces repeated remote hints arriving during an older read into one follow-up', async () => {
  const client = new QueryClient();
  const session = appearanceReviewSessionFixture();
  client.setQueryData(['session'], session);
  let deliver: ((e: { data: string }) => void) | undefined;
  vi.stubGlobal(
    'BroadcastChannel',
    class {
      set onmessage(fn: typeof deliver) {
        deliver = fn;
      }
      close() {}
    },
  );
  let finish: (value: string) => void = () => undefined;
  const slow = new Promise<string>((resolve) => {
    finish = resolve;
  });
  const read = vi.fn(async () => 'new').mockReturnValueOnce(slow);
  const a = new QueryObserver(client, {
    queryKey: ['session'],
    queryFn: async () => session,
    staleTime: Infinity,
  }).subscribe(() => undefined);
  const b = new QueryObserver(client, { queryKey: ['tickets'], queryFn: read }).subscribe(
    () => undefined,
  );
  const stop = watchQueues(client, session);
  try {
    deliver?.({ data: 'tickets' });
    deliver?.({ data: 'tickets' });
    await waitFor(() => expect(client.isFetching({ queryKey: ['session'] })).toBe(0));
    expect(read).toHaveBeenCalledTimes(1);
    finish('old');
    await waitFor(() => expect(client.getQueryData(['tickets'])).toBe('new'));
    expect(read).toHaveBeenCalledTimes(2);
  } finally {
    stop();
    a();
    b();
    client.clear();
    vi.unstubAllGlobals();
  }
});
