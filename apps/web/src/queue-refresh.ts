import type { QueryClient, Query } from '@tanstack/react-query';
import { NAV_COUNTERS_REFRESH_MS, type SessionResponse } from '@nexa/contracts';
import { finalAnswer } from './polling';

const families = {
  payments: [
    'payments',
    'payment',
    'payment-attention',
    'payment-receipts',
    'payment-timeline',
    'refunds',
  ],
  tickets: ['tickets', 'ticket'],
  chats: ['business-chats', 'business-chat'],
} as const;
type Family = keyof typeof families;
const known = (value: unknown): value is Family =>
  typeof value === 'string' && Object.hasOwn(families, value);
const familyOf = (query: Query) =>
  (Object.keys(families) as Family[]).find((group) =>
    families[group].some((name) => name === query.queryKey[0]),
  );
const counter = (query: Query) => query.queryKey[0] === 'nav-counters';

// Compare only in memory. The opaque review binding identifies a server session
// even when the same administrator signs back in. Never persist it in history.
export function sameAccess(a: SessionResponse, b: SessionResponse) {
  return (
    a.admin.id === b.admin.id &&
    a.appearanceReviewSession === b.appearanceReviewSession &&
    a.impersonation?.ownerUsername === b.impersonation?.ownerUsername &&
    sameSet(a.admin.roleKeys, b.admin.roleKeys) &&
    sameSet(a.permissions, b.permissions)
  );
}
function sameSet(a: string[], b: string[]) {
  if (a === b) return true;
  const set = new Set(b);
  return a.length === b.length && a.every((value) => set.has(value));
}

/** A notification is only a hint. Check this tab's session before re-reading
 * mounted queries. No row, key, credential or amount is a message payload. */
export function watchQueues(client: QueryClient, access: SessionResponse) {
  const cache = client.getQueryCache();
  const dirty = new Set<Family>();
  const trailing = new WeakSet<Query>();
  let disposed = false;
  let returning = false;
  let channel: BroadcastChannel | undefined;
  const current = () => {
    const now = client.getQueryData<SessionResponse | null>(['session']);
    return now && sameAccess(access, now);
  };
  const reread = (select: (query: Query) => boolean, afterChange = false) => {
    void client.refetchQueries(
      {
        type: 'active',
        predicate: (q) => {
          if (!select(q) || finalAnswer(q.state.error)) return false;
          // A read already in flight can predate the change. Join it, then do
          // one follow-up read however many hints arrived in the meantime.
          if (afterChange && q.state.fetchStatus === 'fetching') trailing.add(q);
          return true;
        },
      },
      { cancelRefetch: false },
    );
  };
  const verify = () => reread((q) => q.queryKey[0] === 'session');
  const visibility = () => {
    if (document.visibilityState === 'hidden') returning = true;
    // The session observer already asks on focus. Join that read.
    else if (returning) verify();
  };
  document.addEventListener('visibilitychange', visibility);
  if (access.appearanceReviewSession && typeof BroadcastChannel !== 'undefined') {
    try {
      // Channels already live in a single origin. An older server without
      // the session binding falls back to visibility and counter refreshes.
      channel = new BroadcastChannel('nexa.queues.v1:' + access.appearanceReviewSession);
      channel.onmessage = ({ data }: MessageEvent<unknown>) => {
        if (!known(data) || !current()) return;
        dirty.add(data);
        if (document.visibilityState !== 'hidden') verify();
      };
    } catch {
      // Storage partitioning can forbid channels. Focus still works.
    }
  }

  const writes = client.getMutationCache().subscribe((event) => {
    if (event.type !== 'updated' || event.action.type !== 'success') return;
    const group = event.mutation.meta?.['queue'];
    if (!known(group) || !current()) return;
    channel?.postMessage(group);
    if (group !== 'payments') reread(counter, true);
  });
  const reads = cache.subscribe((event) => {
    if (
      event.type === 'updated' &&
      event.query.state.fetchStatus === 'idle' &&
      (event.action.type === 'success' || event.action.type === 'error') &&
      trailing.delete(event.query)
    ) {
      const query = event.query;
      queueMicrotask(() => {
        if (!disposed && current() && document.visibilityState !== 'hidden')
          reread((q) => q === query);
      });
    }
    if (
      event.type !== 'updated' ||
      event.action.type !== 'success' ||
      document.visibilityState === 'hidden' ||
      !current()
    )
      return;
    if (event.query.queryKey[0] === 'session' && (returning || dirty.size)) {
      const focus = returning;
      const changed = new Set(dirty);
      returning = false;
      dirty.clear();
      reread((q) => {
        const group = familyOf(q);
        if (!group && !counter(q)) return false;
        // A queue can replace a row without changing its count.
        return (focus && q.isStale()) || (group ? changed.has(group) : changed.size > 0);
      }, changed.size > 0);
    } else if (counter(event.query) && !returning) {
      const updated = event.query.state.dataUpdatedAt;
      // Use the existing counter clock, even when the number stayed the same.
      // Avoid doubling a mount, a ten-second chat read or a just-settled write.
      const listOpen = cache.find({ queryKey: ['payments'], type: 'active' }) !== undefined;
      reread(
        (q) =>
          (q.queryKey[0] !== 'payment-attention' || listOpen) &&
          !!familyOf(q) &&
          q.isStale() &&
          updated - q.state.dataUpdatedAt >= NAV_COUNTERS_REFRESH_MS - 1000,
      );
    }
  });
  return () => {
    disposed = true;
    reads();
    writes();
    channel?.close();
    document.removeEventListener('visibilitychange', visibility);
  };
}
