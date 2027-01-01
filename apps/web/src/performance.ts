import type { QueryClient, Query } from '@tanstack/react-query';

// No raw paths, query keys, payloads, user identifiers or DOM nodes enter a sample.
const routes = new Set([
  '/users',
  '/customer-tags',
  '/settings',
  '/tickets',
  '/business-chats',
  '/payments',
  '/nav-counters',
  '/system/diagnostics',
  '/system/readiness',
  '/payment-operations/attention',
  '/reports/products',
  '/reports/failures',
  '/reports/summary',
  '/reports/profit',
  '/reports/profit/orders-without-cost',
  '/reports/financial',
  '/reports/orders',
  '/reports/trend',
  '/reports/services',
  '/reports/payments',
  '/reports/wallet',
  '/reports/expenses',
  '/reports/infrastructure',
  '/reports/resellers',
  '/reports/referrals',
  '/growth/report',
  '/costs/rules',
  '/reports/summary/dashboard',
  '/reports/digital-sales',
  '/reports/customer-purchases',
  '/dashboard/summary',
  '/dashboard/operations',
  '/ops-log',
  '/virtual-services/subscriptions',
  '/notification-center/summary',
  '/incidents/banner',
  '/orders',
  '/services',
  '/products',
  '/search',
]);
const pages = new Set([
  '/',
  '/users',
  '/reports',
  '/services',
  '/tickets',
  '/payments',
  '/system',
  '/orders',
  '/virtual-services/subscriptions',
  '/settings',
]);
const group = (path: string) =>
  pages.has(path) ? path : /^\/users\/[^/]+$/u.test(path) ? '/users/:id' : 'other';

interface Sample {
  at: number;
}
interface Read extends Sample {
  route: string;
  ms: number;
  head?: number;
  bytes?: number;
  error: boolean;
  aborted: boolean;
}
interface Visit extends Sample {
  page: string;
  again: boolean;
  reads: number;
  feedback?: number;
  table?: number;
  first?: number;
  last?: number;
}
interface Intent extends Sample {
  kind: 'code' | 'data';
  used: boolean;
  bytes?: number;
}
interface Observation extends Sample {
  kind: string;
  value: number;
}
const WINDOW = 15 * 60_000;
function append<T extends Sample>(series: T[], item: T) {
  series.push(item);
  if (series.length > 256) series.shift();
  return item;
}

function state() {
  return {
    reads: [] as Read[],
    visits: [] as Visit[],
    intents: [] as Intent[],
    events: [] as Observation[],
    queries: [] as (Sample & { repeat: boolean })[],
    seen: new Set<string>(),
    supported: new Set<string>(),
    warmed: new WeakMap<object, Intent>(),
    prefetched: new WeakMap<Query, Intent>(),
    click: undefined as number | undefined,
    claimed: new WeakSet<PerformanceEntry>(),
    imports: 0,
    overlapping: false,
  };
}
let current: ReturnType<typeof state> | undefined;

export function observePanel(client: QueryClient) {
  const session = state();
  current = session;
  const previous = new WeakMap<Query, number>();
  const stop = client.getQueryCache().subscribe((event) => {
    const q = event.query;
    if (event.type === 'observerAdded') {
      const warm = session.prefetched.get(q);
      if (warm && (q.state.fetchStatus === 'fetching' || !q.isStale())) warm.used = true;
    }
    if (event.type !== 'updated' || event.action.type !== 'fetch') return;
    const at = performance.now();
    const last = previous.get(q);
    previous.set(q, at);
    append(session.queries, { at, repeat: last !== undefined && at - last < 5000 });
  });
  const click = (event: MouseEvent) => {
    session.click =
      event.target instanceof Element &&
      event.target.closest('a[href]') &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.shiftKey &&
      !event.altKey
        ? performance.now()
        : undefined;
  };
  document.addEventListener('click', click, true);
  const observers: PerformanceObserver[] = [];
  if (typeof PerformanceObserver !== 'undefined') {
    for (const kind of ['longtask', 'layout-shift', 'event']) {
      if (!PerformanceObserver.supportedEntryTypes?.includes(kind)) continue;
      try {
        const observer = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            const shift = entry as PerformanceEntry & { value?: number; hadRecentInput?: boolean };
            if (shift.hadRecentInput || (entry.duration < 100 && kind === 'event')) continue;
            append(session.events, {
              at: entry.startTime,
              kind,
              value: shift.value ?? entry.duration,
            });
          }
        });
        observer.observe({ type: kind, ...(kind === 'event' ? { durationThreshold: 100 } : {}) });
        session.supported.add(kind);
        observers.push(observer);
      } catch {
        /* Partial support is reported as unavailable. */
      }
    }
  }
  return () => {
    stop();
    document.removeEventListener('click', click, true);
    observers.forEach((observer) => observer.disconnect());
    if (current === session) current = undefined;
  };
}

// A single, short-lived observer per navigation. Measure rendered rows/cards,
// not download completion. Do not retain or inspect their contents.
export function observeVisit(client: QueryClient, path: string) {
  const session = current;
  if (!session) return undefined;
  const page = group(path);
  const now = performance.now();
  const clicked =
    session.click !== undefined && now - session.click < 3000 ? session.click : undefined;
  session.click = undefined;
  const visit = append<Visit>(session.visits, {
    at: clicked ?? now,
    page,
    again: session.seen.has(page),
    reads: 0,
    ...(clicked === undefined ? {} : { feedback: now - clicked }),
  });
  session.seen.add(page);
  const main = document.getElementById('main');
  if (!main || page === 'other') return undefined;
  let frame = 0;
  let done = false;
  const inspect = () => {
    frame = 0;
    const elapsed = performance.now() - visit.at;
    if (main.querySelector('table.tbl tbody tr')) visit.table ??= elapsed;
    if (page !== '/') {
      if (visit.table !== undefined) finish();
      return;
    }
    if (main.querySelector('.dash-kgrid,.dash-ops,.dash-services,.dash-empty-period'))
      visit.first ??= elapsed;
    if (
      visit.first !== undefined &&
      !main.querySelector('.skel,.dash-pending') &&
      client.isFetching({ type: 'active' }) === 0
    ) {
      visit.last = elapsed;
      finish();
    }
  };
  const schedule = () => {
    if (!done && !frame) frame = requestAnimationFrame(inspect);
  };
  const observer = new MutationObserver(schedule);
  const unsubscribe = client.getQueryCache().subscribe((event) => {
    if (event.type === 'updated' && page === '/') schedule();
  });
  const cutoff = window.setTimeout(finish, 30_000);
  function finish() {
    if (done) return;
    done = true;
    observer.disconnect();
    unsubscribe();
    window.clearTimeout(cutoff);
    cancelAnimationFrame(frame);
  }
  observer.observe(main, { childList: true, subtree: true });
  schedule();
  return finish;
}

let preparing: Intent | undefined;
export function prepareRead<T>(
  client: QueryClient,
  key: readonly unknown[],
  load: () => Promise<T>,
) {
  const session = current;
  const query = client.getQueryCache().find({ queryKey: key });
  if (!session || !query) return load();
  const intent = append<Intent>(session.intents, {
    kind: 'data',
    used: false,
    at: performance.now(),
  });
  session.prefetched.set(query, intent);
  // Only the synchronous start of the query is tagged. Never span an await.
  preparing = intent;
  try {
    return load();
  } finally {
    preparing = undefined;
  }
}

export function usedCode(page: object) {
  const intent = current?.warmed.get(page);
  if (intent) intent.used = true;
}
export function prepareCode(page: object) {
  const session = current;
  if (!session) return undefined;
  const intent = append<Intent>(session.intents, {
    kind: 'code',
    used: false,
    at: performance.now(),
  });
  session.warmed.set(page, intent);
  if (++session.imports > 1) session.overlapping = true;
  return () => {
    const ambiguous = session.overlapping;
    if (--session.imports === 0) session.overlapping = false;
    // Resource Timing cannot attribute a parallel dependency graph to a single intent.
    if (ambiguous || session !== current || !performance.getEntriesByType) return;
    for (const entry of performance.getEntriesByType('resource') as PerformanceResourceTiming[]) {
      if (
        entry.startTime < intent.at ||
        session.claimed.has(entry) ||
        !entry.name.startsWith(location.origin + '/assets/') ||
        !entry.name.endsWith('.js')
      )
        continue;
      session.claimed.add(entry);
      intent.bytes = (intent.bytes ?? 0) + entry.transferSize;
    }
  };
}

export function beginRead(path: string) {
  const session = current;
  if (!session) return undefined;
  const route = path.split('?', 1)[0] ?? '';
  if (!routes.has(route)) return undefined;
  const intent = preparing;
  const at = performance.now();
  const visit = session.visits.at(-1);
  if (visit) visit.reads += 1;
  return (response: Response | undefined, error: boolean, aborted: boolean) => {
    if (session !== current) return;
    const sample = append<Read>(session.reads, {
      at,
      route,
      ms: performance.now() - at,
      error,
      aborted,
    });
    // Resolve the browser's entry transiently. A full buffer, blocked timing or
    // an ambiguous match is missing data, never a zero-byte response.
    if (!response?.url || !performance.getEntriesByName) return;
    const matches = performance
      .getEntriesByName(response.url, 'resource')
      .filter((entry) => entry.startTime >= at - 1);
    const entry = matches.length === 1 ? (matches[0] as PerformanceResourceTiming) : undefined;
    if (!entry || session.claimed.has(entry)) return;
    session.claimed.add(entry);
    if (entry.responseStart > 0) sample.head = entry.responseStart - entry.startTime;
    sample.bytes = entry.transferSize;
    if (intent) intent.bytes = entry.transferSize;
  };
}

export function localPerformance() {
  const session = current;
  if (!session) return undefined;
  const now = performance.now();
  const recent = (sample: Sample) => now - sample.at < WINDOW;
  return {
    reads: session.reads.filter(recent),
    visits: session.visits.filter(recent),
    intents: session.intents.filter(recent),
    events: session.events.filter(recent),
    queries: session.queries.filter(recent),
    supported: [...session.supported],
  };
}
