import { useQuery } from '@tanstack/react-query';
import { COUNTER_CAP, NAV_COUNTERS_REFRESH_MS, type NavCountersResponse } from '@nexa/contracts';
import { fetchNavCounters } from './api/client';
import { formatNumber } from './format';
import { t } from './i18n/web.fa';
import type { NavEntry } from './nav';
import { pollUnlessFinal } from './polling';

/**
 * Optional numeric badges beside navigation entries.
 *
 * A counter is keyed by the NAV entry's `id` and comes from ONE lightweight
 * summary request, `GET /nav-counters` — never from fetching a page's own data
 * to count its rows (brief §12), and never from a page of results (lead
 * decision D2: a count is a real server total or it is not shown).
 *
 * Each server counter is withheld (`null`) unless the viewer holds the
 * permission of the page its link opens, and the server decides that; the
 * sidebar draws what arrives. A zero draws nothing: a badge is something to
 * act on, and "0" beside a link is noise.
 */
export interface NavCounter {
  readonly count: number;
  /** `warn` or `danger` when the number is something to act on. */
  readonly tone?: 'warn' | 'danger';
  /**
   * `count` is a floor, not a total: a server counter reached `COUNTER_CAP`, which means
   * "this many or more". The sidebar draws it with a plus and says "or more".
   */
  readonly atLeast?: true;
  /** What the figure is made of, in words: `3 receipts waiting and 1 payment unknown`. */
  readonly detail?: string;
}

export type NavCounters = Readonly<Partial<Record<string, NavCounter>>>;

const NONE: NavCounters = {};

/**
 * What a CLOSED group's header shows: its children's counters, summed, so a waiting ticket or
 * a payment to review is not hidden by folding the group away. The most severe tone wins, and
 * a sum including a capped count is itself a floor.
 */
export function sumCounters(
  members: readonly NavEntry[],
  counters: NavCounters,
): NavCounter | undefined {
  const present = members
    .map((entry) => counters[entry.id])
    .filter((counter): counter is NavCounter => counter !== undefined && counter.count > 0);
  if (present.length === 0) return undefined;
  const tones = present.map((counter) => counter.tone);
  const tone = tones.includes('danger') ? 'danger' : tones.includes('warn') ? 'warn' : undefined;
  return {
    count: present.reduce((sum, counter) => sum + counter.count, 0),
    ...(tone === undefined ? {} : { tone }),
    ...(present.some((counter) => counter.atLeast === true) ? { atLeast: true as const } : {}),
    // One waiting page keeps its own words; a sum over several pages has no single name.
    ...(present.length === 1 && present[0]?.detail !== undefined
      ? { detail: present[0].detail }
      : {}),
  };
}

/**
 * Which server counter sits beside which link, and how loud it is.
 *
 * `/services` carries two: services UNRECONCILED (a create whose answer was
 * lost — a READ decides, and it is the louder) and refund requests awaiting
 * action. Both are acted on from that page, so the badge is their sum, only as
 * loud as its loudest part. A counter at `COUNTER_CAP` means "that many or
 * more", so a sum that includes one is a floor too; either is marked `atLeast`
 * and drawn with a plus, never as an exact figure.
 */
export function navCountersFrom(response: NavCountersResponse): NavCounters {
  const c = response.counters;
  const out: Record<string, NavCounter> = {};
  const put = (
    id: string,
    count: number | null,
    tone: 'warn' | 'danger' | undefined,
    atLeast: boolean,
    detail?: string,
  ) => {
    if (count === null || count <= 0) return;
    out[id] = {
      count,
      ...(tone === undefined ? {} : { tone }),
      ...(atLeast ? { atLeast: true as const } : {}),
      ...(detail === undefined ? {} : { detail }),
    };
  };
  const one = (id: string, count: number | null, tone?: 'warn' | 'danger') =>
    put(id, count, tone, capped(count));
  one('inbox', c.openConditions, 'warn');
  // A ticket waiting for support is something to act on: the demo's yellow badge, not a grey one.
  one('tickets', c.ticketsAwaitingSupport, 'warn');
  one('panels', c.unhealthyPanels, 'danger');
  // Two things wait on an operator at /payments: UNKNOWN outcomes and card-to-card receipts to
  // decide (R12 F3 item 8). The badge is their sum; a counter at its cap makes the sum a floor.
  if (c.paymentsUnknown !== null || c.receiptsAwaitingReview !== null) {
    put(
      'payments',
      (c.paymentsUnknown ?? 0) + (c.receiptsAwaitingReview ?? 0),
      'warn',
      capped(c.paymentsUnknown) || capped(c.receiptsAwaitingReview),
      paymentsDetail(c.receiptsAwaitingReview ?? 0, c.paymentsUnknown ?? 0),
    );
  }
  // Roadmap B6: support handoffs — a person must answer, the AI has stood down.
  one('business-chats', c.businessHandoffs, 'warn');
  if (c.unreconciledServices !== null || c.refundRequestsAwaiting !== null) {
    const unreconciled = c.unreconciledServices ?? 0;
    put(
      'services',
      unreconciled + (c.refundRequestsAwaiting ?? 0),
      unreconciled > 0 ? 'danger' : undefined,
      // A sum with a floor in it is a floor.
      capped(c.unreconciledServices) || capped(c.refundRequestsAwaiting),
    );
  }
  return out;
}

/**
 * The two queues behind the payments badge, by name. They are disjoint on the server (a receipt
 * waits on a payment that is still open; an UNKNOWN payment has left that state), so the sum
 * counts nothing twice.
 */
function paymentsDetail(receipts: number, unknown: number): string {
  const key =
    receipts > 0 && unknown > 0
      ? 'web.count_payments_both'
      : receipts > 0
        ? 'web.count_payments_receipts'
        : 'web.count_payments_unknown';
  const figure = (count: number) =>
    capped(count)
      ? t('web.nav_counter_at_least_spoken').replace('{count}', formatNumber(count))
      : formatNumber(count);
  return t(key).replace('{receipts}', figure(receipts)).replace('{unknown}', figure(unknown));
}

/** A server counter at its cap: "this many or more". */
function capped(count: number | null): boolean {
  return count !== null && count >= COUNTER_CAP;
}

/**
 * The shell's counters: one request a minute per tab (`NAV_COUNTERS_REFRESH_MS`),
 * shared by every page because the query key is. A refusal, or a response this
 * bundle cannot parse, stops the polling (`pollUnlessFinal`); on any failure the
 * sidebar simply draws no badges — a counter is never guessed.
 */
export function useNavCounters(): NavCounters {
  const query = useQuery({
    queryKey: ['nav-counters'],
    queryFn: fetchNavCounters,
    refetchInterval: pollUnlessFinal(NAV_COUNTERS_REFRESH_MS),
    select: navCountersFrom,
  });
  // A failed re-read keeps the previous answer in the cache; the sidebar does not
  // keep drawing it as though it were current.
  return query.isError ? NONE : (query.data ?? NONE);
}
