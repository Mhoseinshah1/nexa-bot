import { describe, expect, it } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { SUPPORT_AI_AUTO_OUTCOMES, type PERMISSION_KEYS } from '@nexa/contracts';
import {
  AUTO_OUTCOME_LABELS,
  SUPPORT_ANALYTICS_RANGES,
  SupportAnalyticsPage,
} from '../../apps/web/src/pages/support-analytics';
import { t } from '../../apps/web/src/i18n/web.fa';
import { formatNumber } from '../../apps/web/src/format';
import { NAV, navPermitted, resolve } from '../../apps/web/src/app';
import { HANDOFF_LABELS } from '../../apps/web/src/pages/handoff-labels';
import { renderPage, stubApi } from './harness';

/**
 * TB10 — the support analytics page. Fixtures go through the real API client and are parsed
 * by the contract's schema, so a fixture that drifts from the server fails here.
 *
 * What this file defends: the page asks for the range in the address (a preset, never a
 * range it invented), draws every figure the server sends under its own label, shows NO
 * money figure and says why (OQ-TB-07), and asks nothing without `support_ai.configure`.
 */

const analytics = (overrides: Record<string, unknown> = {}) => ({
  period: {
    range: 'LAST_7_DAYS',
    start: '2026-09-28T20:30:00.000Z',
    end: '2026-10-05T20:30:00.000Z',
  },
  conversationsNow: [
    { state: 'AI_ACTIVE', count: 7 },
    { state: 'HUMAN_ACTIVE', count: 3 },
    { state: 'HANDOFF_REQUIRED', count: 2 },
    { state: 'PAUSED', count: 0 },
  ],
  handoffsByReason: [
    { reason: 'HANDOFF_TOPIC', count: 4 },
    { reason: 'LOW_CONFIDENCE', count: 1 },
  ],
  auto: {
    sent: 11,
    handedOff: 5,
    dropped: 2,
    pending: 1,
    byOutcome: [
      { outcome: 'sent', count: 11 },
      { outcome: 'guard_handoff_topic', count: 4 },
    ],
  },
  assist: { requested: 9, sent: 6, discarded: 2, superseded: 0, failed: 1, open: 0 },
  providerRuns: [
    {
      provider: 'OPENAI',
      outcome: 'OK',
      runs: 30,
      p50LatencyMs: 1200,
      p95LatencyMs: 4100,
      inputTokens: 81234,
      outputTokens: 9123,
    },
    {
      provider: 'ANTHROPIC',
      outcome: 'TIMEOUT',
      runs: 2,
      p50LatencyMs: 20000,
      p95LatencyMs: 20000,
      inputTokens: 0,
      outputTokens: 0,
    },
  ],
  learningByState: [
    { state: 'PENDING', count: 3 },
    { state: 'APPROVED', count: 1 },
    { state: 'REJECTED', count: 0 },
  ],
  knowledgeBySource: [{ source: 'NEXA_BUILD', state: 'APPROVED', enabled: true, count: 12 }],
  aiFailures: [
    { operation: 'AUTO_DECISION', provider: 'OPENAI', failureClass: 'schema_invalid', runs: 3 },
  ],
  ...overrides,
});

const route = (query = '') => ({
  path: '/support-analytics',
  query: new URLSearchParams(query),
});

const analyticsCalls = (api: ReturnType<typeof stubApi>) =>
  api.calls.filter((call) => call.url.includes('/support-ai/analytics'));

describe('the support analytics page', () => {
  it('distinguishes model routes, estimate coverage, and inferred Business outcomes', async () => {
    stubApi([
      {
        url: '/support-ai/analytics',
        body: analytics({
          businessOutcomes: {
            eligible: 2,
            asOf: '2026-10-10T00:00:00.000Z',
            observationHours: 72,
            counts: [
              { outcome: 'INFERRED_RESOLVED', count: 1 },
              { outcome: 'UNRESOLVED', count: 1 },
            ],
            recordedCost: {
              recordedCalls: 2,
              pricedCalls: 2,
              sessionsWithRecordedCalls: 2,
              confirmedAiSessions: 0,
              totalEstimatedUsdMicros: '40',
            },
          },
          attemptCosts: [
            {
              channel: 'BUSINESS',
              route: 'TECHNICAL',
              recordedCalls: 2,
              pricedCalls: 1,
              pricedSubsetUsdMicros: '40',
              totalEstimatedUsdMicros: null,
            },
            {
              channel: 'OTHER',
              route: 'CONFIGURED',
              recordedCalls: 3,
              pricedCalls: 2,
              unbilledCalls: 1,
              pricedSubsetUsdMicros: '60',
              totalEstimatedUsdMicros: '60',
            },
          ],
        }),
      },
    ]);
    renderPage(<SupportAnalyticsPage route={route()} denied={false} />);
    const report = await screen.findByRole('table', { name: t('web.sa_attempt_costs') });
    expect(within(report).getByText(t('web.sa_attempt_cost_technical'))).toBeVisible();
    expect(within(report).getByText('1 / 2')).toBeVisible();
    expect(within(report).getByText('40')).toBeVisible();
    expect(within(report).getByText('—')).toBeVisible();
    expect(within(report).getByText('2 / 2')).toBeVisible();
    expect(within(report).getByText(new RegExp(t('web.sai_cost_unbilled'), 'u'))).toHaveTextContent(
      '1',
    );
    expect(screen.getByText(t('web.sa_business_outcomes_eligible'))).toBeVisible();
    expect(screen.getByText(t('web.sa_business_cost_per_session'))).toBeVisible();
  });
  it('shows budget and price fallbacks with the total number of automatic handoffs in each channel', async () => {
    stubApi([
      {
        url: '/support-ai/analytics',
        body: analytics({
          budgetHandoffs: {
            business: { total: 15, limitReached: 4, priceUnverified: 3 },
            ticket: { total: 20, limitReached: 2, priceUnverified: 6 },
          },
        }),
      },
    ]);
    renderPage(<SupportAnalyticsPage route={route()} denied={false} />);
    const table = await screen.findByRole('table', { name: t('web.sa_budget_handoffs') });
    const business = within(table).getByRole('row', { name: /گفتگوی حساب تجاری/u });
    const ticket = within(table).getByRole('row', { name: /تیکت/u });
    expect(
      within(business)
        .getAllByRole('cell')
        .slice(1)
        .map((cell) => cell.textContent),
    ).toEqual([formatNumber(4), formatNumber(3), formatNumber(15)]);
    expect(
      within(ticket)
        .getAllByRole('cell')
        .slice(1)
        .map((cell) => cell.textContent),
    ).toEqual([formatNumber(2), formatNumber(6), formatNumber(20)]);
  });

  it.each([true, false])(
    'renders exact Ticket cost coverage and only complete estimates (%s)',
    async (priced) => {
      stubApi([
        {
          url: '/support-ai/analytics',
          body: analytics({
            ticketOutcomes: {
              eligible: 9,
              asOf: '2026-10-05T20:30:00.000Z',
              observationHours: 72,
              counts: [],
              recordedCost: {
                recordedCalls: 7,
                pricedCalls: priced ? 7 : 6,
                ticketsWithRecordedCalls: 3,
                confirmedAiTickets: 2,
                totalEstimatedUsdMicros: priced ? '30' : null,
              },
            },
          }),
        },
      ]);
      renderPage(<SupportAnalyticsPage route={route()} denied={false} />);
      expect(await screen.findByText(t('web.sa_ticket_cost_coverage_hint'))).toBeTruthy();
      expect(screen.getByText(t('web.sa_ticket_cost_calls'))).toBeTruthy();
      expect(screen.getByText(t('web.sa_ticket_cost_linked_tickets'))).toBeTruthy();
      expect(screen.getByText(t('web.sa_ticket_cost_confirmed_tickets'))).toBeTruthy();
      if (priced) {
        expect(screen.getByText('$0.000030')).toBeTruthy();
        expect(screen.getByTitle('$0.000030 / 3').textContent).toBe('$0.000010');
        expect(screen.getByTitle('$0.000030 / 2').textContent).toBe('$0.000015');
      } else {
        expect(screen.queryByText('$0.000030')).toBeNull();
        expect(screen.getAllByText(t('web.sa_ticket_cost_unknown')).length).toBeGreaterThanOrEqual(
          3,
        );
      }
    },
  );

  it('shows phase coverage and unknown percentiles from J0 timing evidence', async () => {
    stubApi([
      {
        url: '/support-ai/analytics',
        body: analytics({
          businessLatency: {
            queue: { eligible: 8, measured: 3, p50Ms: 120, p95Ms: 280 },
            outbound: { eligible: 4, measured: 0, p50Ms: null, p95Ms: null },
          },
        }),
      },
    ]);
    renderPage(<SupportAnalyticsPage route={route()} denied={false} />);
    const table = await screen.findByRole('table', { name: t('web.sa_business_latency') });
    const queue = within(table).getByRole('row', { name: /اولین دریافت کار/u });
    expect(queue.textContent).toContain(`${formatNumber(3)} / ${formatNumber(8)}`);
    expect(within(queue).getByText(formatNumber(280))).toBeTruthy();
    const outbound = within(table).getByRole('row', { name: /پذیرش پیام در تلگرام/u });
    expect(outbound.textContent).toContain(`${formatNumber(0)} / ${formatNumber(4)}`);
    expect(within(outbound).getAllByText('—')).toHaveLength(2);
  });

  it('draws the REAL handoff reasons and outcomes when sent, the folded wire ones otherwise (PR #248 follow-up)', async () => {
    const folded = {
      handoffsByReason: [{ reason: 'LOOP_GUARD', count: 3 }],
      auto: {
        sent: 0,
        handedOff: 3,
        dropped: 1,
        pending: 0,
        byOutcome: [{ outcome: 'guard_consecutive', count: 3 }],
      },
    };
    stubApi([
      {
        url: '/support-ai/analytics',
        body: analytics({
          ...folded,
          handoffsByReasonDetail: [
            { reason: 'NO_PROGRESS', count: 2 },
            { reason: 'LOOP_GUARD', count: 1 },
          ],
          auto: {
            ...folded.auto,
            byOutcomeDetail: [
              { outcome: 'guard_no_progress', count: 2 },
              { outcome: 'guard_consecutive', count: 1 },
              { outcome: 'no_action', count: 1 },
            ],
          },
        }),
      },
    ]);
    const { unmount } = renderPage(<SupportAnalyticsPage route={route()} denied={false} />);
    expect(await screen.findByText(t(HANDOFF_LABELS.NO_PROGRESS))).toBeTruthy();
    expect(screen.getByText(t(AUTO_OUTCOME_LABELS.guard_no_progress))).toBeTruthy();
    expect(screen.getByText(t(AUTO_OUTCOME_LABELS.no_action))).toBeTruthy();
    unmount();
    // An older replica sends no detail: the folded list is drawn, never a failed page.
    stubApi([{ url: '/support-ai/analytics', body: analytics(folded) }]);
    renderPage(<SupportAnalyticsPage route={route()} denied={false} />);
    expect(await screen.findByText(t(HANDOFF_LABELS.LOOP_GUARD))).toBeTruthy();
    expect(screen.queryByText(t(HANDOFF_LABELS.NO_PROGRESS))).toBeNull();
  });

  it('asks for the range in the address, and the last seven days by default', async () => {
    const api = stubApi([{ url: '/support-ai/analytics', body: analytics() }]);
    renderPage(<SupportAnalyticsPage route={route()} denied={false} />);
    await screen.findByText(t('web.sa_conversations_now'));
    const params = new URL(analyticsCalls(api)[0]!.url, 'http://x').searchParams;
    expect(params.get('range')).toBe('LAST_7_DAYS');
    expect(params.get('from')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: t('web.report_range_this_month') }));
    expect(new URLSearchParams(window.location.search).get('range')).toBe('THIS_MONTH');
  });

  it('sends a preset taken from the address as it is', async () => {
    const api = stubApi([{ url: '/support-ai/analytics', body: analytics() }]);
    renderPage(<SupportAnalyticsPage route={route('range=TODAY')} denied={false} />);
    await screen.findByText(t('web.sa_conversations_now'));
    expect(new URL(analyticsCalls(api)[0]!.url, 'http://x').searchParams.get('range')).toBe(
      'TODAY',
    );
  });

  it('draws every figure under its own label, and never an internal enum', async () => {
    stubApi([{ url: '/support-ai/analytics', body: analytics() }]);
    renderPage(<SupportAnalyticsPage route={route()} denied={false} />);
    await screen.findByText(t('web.sa_conversations_now'));
    // Conversations now, by state, in words.
    expect(screen.getAllByText(t('web.bchat_state_handoff_required')).length).toBeGreaterThan(0);
    // Handoffs by reason, in words.
    expect(screen.getByText(t('web.bchat_handoff_topic'))).toBeTruthy();
    expect(screen.getByText(t('web.bchat_handoff_low_confidence'))).toBeTruthy();
    // Automatic replies: the guard that failed, in words.
    expect(screen.getByText(t('web.sa_auto_guard_handoff_topic'))).toBeTruthy();
    // Program §12: why the AI's calls failed, by class, in words.
    const failures = screen.getByRole('table', { name: t('web.sai_ai_failures') });
    expect(within(failures).getByText(t('web.sai_failure_schema_invalid'))).toBeTruthy();
    expect(within(failures).getByText(t('web.sai_operation_auto_decision'))).toBeTruthy();
    expect(failures.textContent).not.toContain('schema_invalid');
    // Provider runs: percentiles and tokens in the row of their provider and outcome.
    const table = screen.getByRole('table', { name: t('web.sa_runs_title') });
    const rows = within(table).getAllByRole('row');
    const openai = rows.find((row) => within(row).queryByText(t('web.sai_provider_openai')))!;
    expect(within(openai).getByText(formatNumber(81234))).toBeTruthy();
    expect(within(openai).getByText(formatNumber(4100))).toBeTruthy();
    // Learning and knowledge.
    expect(screen.getByText(t('web.sk_cand_pending'))).toBeTruthy();
    expect(screen.getByText(t('web.sk_source_nexa_build'))).toBeTruthy();
    for (const raw of ['HANDOFF_REQUIRED', 'guard_handoff_topic', 'NEXA_BUILD', 'TIMEOUT']) {
      expect(screen.queryByText(raw)).toBeNull();
    }
  });

  it('composes as the demo: «بازه» beside the pills, bars scaled to the largest, one colour per outcome', async () => {
    stubApi([{ url: '/support-ai/analytics', body: analytics() }]);
    const view = renderPage(<SupportAnalyticsPage route={route()} denied={false} />);
    await screen.findByText(t('web.sa_conversations_now'));
    // DIFFS support-analytics #2: the label is drawn beside the period pills.
    const range = view.container.querySelector('.sa-range') as HTMLElement;
    expect(within(range).getByText(t('web.sa_range'))).toBeTruthy();
    // DIFFS support-analytics #3: in every bar card the longest bar is full.
    for (const dist of Array.from(view.container.querySelectorAll('.dist'))) {
      const widths = Array.from(dist.querySelectorAll('rect')).map((rect) =>
        Number(rect.getAttribute('width')),
      );
      expect(Math.max(...widths)).toBe(100);
    }
    // DIFFS support-analytics #4: the automatic outcomes do not share one colour.
    const auto = screen.getByText(t('web.sa_auto_guard_handoff_topic')).closest('.dist')!;
    const tones = new Set(
      Array.from(auto.querySelectorAll('rect')).map((rect) => rect.getAttribute('class')),
    );
    expect(tones.size).toBeGreaterThan(1);
  });

  it('shows no cost and says why: tokens, not a price nobody approved (OQ-TB-07)', async () => {
    stubApi([{ url: '/support-ai/analytics', body: analytics() }]);
    const view = renderPage(<SupportAnalyticsPage route={route()} denied={false} />);
    await screen.findByText(t('web.sa_cost_title'));
    expect(screen.getByText(t('web.sa_cost_hint'))).toBeTruthy();
    // No currency anywhere on the page.
    expect(view.container.querySelector('.money')).toBeNull();
    expect(view.container.textContent).not.toMatch(/تومان|ریال|USD|\$/u);
  });

  it('says «no permission» and asks the server nothing without the key', () => {
    const api = stubApi([]);
    renderPage(<SupportAnalyticsPage route={route()} denied />);
    expect(screen.getByText(t('web.no_permission'))).toBeTruthy();
    expect(api.calls).toHaveLength(0);
  });

  it('names every automatic outcome, and offers only presets', () => {
    for (const outcome of SUPPORT_AI_AUTO_OUTCOMES) {
      expect(t(AUTO_OUTCOME_LABELS[outcome]), outcome).not.toBe(outcome);
    }
    expect(SUPPORT_ANALYTICS_RANGES).not.toContain('CUSTOM');
  });

  it('is served at /support-analytics on support_ai.configure only', () => {
    const at = (permissions: readonly (typeof PERMISSION_KEYS)[number][]) =>
      resolve({ path: '/support-analytics', query: new URLSearchParams() }, permissions)
        .element as { props: { denied: boolean } };
    expect(at([]).props.denied).toBe(true);
    expect(at(['business_chats.view', 'support_ai.assist']).props.denied).toBe(true);
    expect(at(['support_ai.configure']).props.denied).toBe(false);
    const entry = NAV.find((item) => item.id === 'support-analytics')!;
    expect(entry.path).toBe('/support-analytics');
    expect(navPermitted(entry, ['support_ai.configure'], [])).toBe(true);
    expect(navPermitted(entry, ['business_chats.view'], [])).toBe(false);
  });
});

describe('PR-3: head, period line and the cards row by row', () => {
  it('keeps the period as one muted line, the intro in a fold, and the range as chips', async () => {
    stubApi([{ url: '/support-ai/analytics', body: analytics() }]);
    const { container } = renderPage(<SupportAnalyticsPage route={route()} denied={false} />);
    await screen.findByText(t('web.sa_conversations_now'));
    const chips = screen.getByRole('group', { name: t('web.sa_range') });
    // Exactly one range chip is pressed: the default one.
    expect(
      within(chips)
        .getAllByRole('button')
        .filter((chip) => chip.getAttribute('aria-pressed') === 'true'),
    ).toHaveLength(1);
    expect(container.textContent).toContain(t('web.sa_period_from'));
    expect(screen.getByText(t('web.sa_about_fold'))).toBeTruthy();
    // «now» and «learning» share one row of equal height.
    const row = screen.getByText(t('web.sa_conversations_now')).closest('.card-row');
    expect(row?.textContent).toContain(t('web.sa_learning'));
  });
});
