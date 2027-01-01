import { persianDigits } from '../digits';
import { Disclosure } from '../ui/kit';
import { useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  REPORT_REFRESH_INTERVAL_MS,
  supportAutoOutcomeCountsOf,
  supportHandoffCountsOf,
  type BusinessHandoffReason,
  type ReportRange,
  type SupportAiAutoOutcome,
  type SupportAnalyticsResponse,
} from '@nexa/contracts';
import {
  fetchSupportAnalytics,
  fetchSupportHandoffQuestions,
  fetchSupportKnowledgeGaps,
} from '../api/client';
import { formatTimestamp, formatNumber, formatPercent } from '../format';
import { t, type WebKey } from '../i18n/web.fa';
import { REPORT_RANGE_LABELS, rangeFromRoute, rangeIsComplete } from '../report-view';
import { setQuery, useLinkHandler, type Route } from '../router';
import { CardRows, QuickFilters } from '../ui/redesign';
import {
  Badge,
  Banner,
  Card,
  DataTable,
  Distribution,
  Empty,
  KV,
  Num,
  PageHead,
  StatCard,
  StateSwitch,
  type Column,
} from '../ui/kit';
import { TICKET_OUTCOME_LABELS } from './support-ticket-outcome-labels';
import { supportUsageEstimate } from './support-ai-models';
import { BUSINESS_STATE_LABELS } from './business-chats';
import { SAI_AUTO_TOPIC_LABELS } from './support-ai';
import { HANDOFF_LABELS } from './handoff-labels';
import {
  OPERATION_LABELS,
  OUTCOME_LABELS,
  OUTCOME_TONES,
  SUPPORT_AI_PROVIDER_LABELS,
} from './support-ai';
import { FAILURE_CLASS_ACTIONS, FAILURE_CLASS_LABELS } from './support-ai-failure';
import {
  CANDIDATE_STATE_LABELS,
  KNOWLEDGE_SOURCE_LABELS,
  KNOWLEDGE_STATE_LABELS,
} from './support-knowledge';

/**
 * TB10 — support analytics (program §40, §46). One read, `GET /support-ai/analytics`, charged
 * `support_ai.configure` by the server; this page only draws what arrives.
 *
 * Two of the figures are SNAPSHOTS (who holds each conversation now, the knowledge base now)
 * and are labelled so; everything else is counted in the chosen period, half-open. There is
 * no cost figure: `OQ-TB-07` is open, and a price this page invented would be a number
 * nobody approved. Tokens are shown instead, and the page says why.
 */

/** The presets offered; a CUSTOM range in the address is honoured but not offered here. */
export const SUPPORT_ANALYTICS_RANGES: readonly ReportRange[] = [
  'TODAY',
  'YESTERDAY',
  'LAST_7_DAYS',
  'LAST_30_DAYS',
  'THIS_MONTH',
  'PREVIOUS_MONTH',
];

const DEFAULT_RANGE: ReportRange = 'LAST_7_DAYS';

/** Every automatic outcome in words: the guard that failed, or why nothing was done. */
export const AUTO_OUTCOME_LABELS: Readonly<Record<SupportAiAutoOutcome, WebKey>> = {
  sent: 'web.sa_auto_sent',
  sent_clarifying: 'web.sa_auto_sent_clarifying',
  dropped_mode: 'web.sa_auto_dropped_mode',
  dropped_epoch: 'web.sa_auto_dropped_epoch',
  dropped_state: 'web.sa_auto_dropped_state',
  dropped_coalesced: 'web.sa_auto_dropped_coalesced',
  dropped_connection: 'web.sa_auto_dropped_connection',
  dropped_scope: 'web.sa_auto_dropped_scope',
  guard_content: 'web.sa_auto_guard_content',
  guard_customer_blocked: 'web.sa_auto_guard_customer_blocked',
  guard_consecutive: 'web.sa_auto_guard_consecutive',
  guard_window: 'web.sa_auto_guard_window',
  guard_decision: 'web.sa_auto_guard_decision',
  guard_handoff_topic: 'web.sa_auto_guard_handoff_topic',
  guard_human_requested: 'web.sa_auto_guard_human_requested',
  guard_topic_allowlist: 'web.sa_auto_guard_topic_allowlist',
  guard_identity: 'web.sa_auto_guard_identity',
  guard_account_review: 'web.sa_auto_guard_account_review',
  guard_confidence: 'web.sa_auto_guard_confidence',
  guard_reply_bounds: 'web.sa_auto_guard_reply_bounds',
  guard_grounding: 'web.sa_auto_guard_grounding',
  guard_clarifying_limit: 'web.sa_auto_guard_clarifying_limit',
  handoff_ai_requested: 'web.sa_auto_handoff_ai_requested',
  handoff_output_invalid: 'web.sa_auto_handoff_output_invalid',
  handoff_ai_unavailable: 'web.sa_auto_handoff_ai_unavailable',
  handoff_stale: 'web.sa_auto_handoff_stale',
  guard_no_progress: 'web.sa_auto_guard_no_progress',
  guard_repeated_advice: 'web.sa_auto_guard_repeated_advice',
  guard_inbound_flood: 'web.sa_auto_guard_inbound_flood',
  no_action: 'web.sa_auto_no_action',
  guard_output_policy: 'web.sa_auto_guard_output_policy',
  guard_refusal_abuse: 'web.sa_auto_guard_refusal_abuse',
  sent_link: 'web.sa_auto_sent_link',
  guard_tool_scope: 'web.sa_auto_guard_tool_scope',
  guard_tool_rate_limit: 'web.sa_auto_guard_tool_rate_limit',
  sent_payment_delivered: 'web.sa_auto_sent_payment_delivered',
  sent_payment_ask: 'web.sa_auto_sent_payment_ask',
  handoff_payment_checked: 'web.sa_auto_handoff_payment_checked',
  sent_unsupported_content: 'web.sa_auto_sent_unsupported_content',
};

export function SupportAnalyticsPage({
  route,
  denied,
  mayReadText = false,
}: {
  route: Route;
  denied: boolean;
  /** `business_chats.view`: the customers' own words behind a handoff (the server checks it too). */
  mayReadText?: boolean;
}) {
  const chosen = rangeFromRoute(route, DEFAULT_RANGE);
  const selection = rangeIsComplete(chosen) ? chosen : { range: DEFAULT_RANGE };
  const analytics = useQuery({
    queryKey: ['support-analytics', selection],
    queryFn: () => fetchSupportAnalytics(selection),
    enabled: !denied,
    refetchInterval: REPORT_REFRESH_INTERVAL_MS,
  });
  const data = denied ? undefined : analytics.data;

  return (
    <>
      <PageHead title={t('web.sa_title')} />
      {/* Demo parity (DIFFS support-analytics #2): the range label beside the chips, no rule under them. */}
      {!denied && (
        <Card className="sa-range-card" tight>
          <div className="sa-range">
            <span className="sa-range-label">{t('web.sa_range')}</span>
            <QuickFilters
              label={t('web.sa_range')}
              value={selection.range}
              onChange={(range) => setQuery(route, 'range', range)}
              items={SUPPORT_ANALYTICS_RANGES.map((range) => ({
                key: range,
                label: t(REPORT_RANGE_LABELS[range]),
              }))}
            />
            {data !== undefined && (
              <p className="muted small">
                {`${t('web.sa_period_from')} ${formatTimestamp(data.period.start)} ${t('web.sa_period_to')} ${formatTimestamp(data.period.end)}`}
              </p>
            )}
          </div>
        </Card>
      )}
      <StateSwitch query={analytics} denied={denied}>
        {data !== undefined && <AnalyticsBody data={data} mayReadText={mayReadText} />}
      </StateSwitch>
    </>
  );
}

/**
 * The automatic outcomes' bars take a colour each (demo parity, DIFFS support-analytics #4), in
 * the chart series' order, so neighbouring outcomes are told apart at a glance.
 */
const OUTCOME_BAR_TONES = ['info', 'ok', 'violet', 'warn', 'danger', 'teal'] as const;

function TenantBudgetCard({ budget }: { budget: NonNullable<SupportAnalyticsResponse['budget']> }) {
  type Period = Omit<(typeof budget.periods)[number], 'cadence'> & {
    readonly cadence: 'DAY' | 'MONTH' | 'TECHNICAL';
  };
  const periods: readonly Period[] =
    budget.technicalDay === undefined
      ? budget.periods
      : [...budget.periods, { ...budget.technicalDay, cadence: 'TECHNICAL' }];
  const labels = {
    DAY: 'web.sa_budget_day',
    MONTH: 'web.sa_budget_month',
    TECHNICAL: 'web.sa_budget_technical_day',
  } as const;
  const formatMicros = (value: string) => new Intl.NumberFormat('fa-IR').format(BigInt(value));
  const columns: Column<Period>[] = [
    {
      key: 'period',
      header: t('web.sa_budget_period'),
      render: ({ cadence, startsOn }) => (
        <>
          {t(labels[cadence])} · <bdi>{persianDigits(startsOn)}</bdi>
        </>
      ),
    },
    {
      key: 'configured',
      header: t('web.sa_budget_configured'),
      render: (period) => formatMicros(period.configuredCapMicros),
    },
    {
      key: 'counted',
      header: t('web.sa_budget_counted'),
      render: (period) => formatMicros(period.countedSpendMicros),
    },
    {
      key: 'reserved',
      header: t('web.sa_budget_reserved'),
      render: (period) => formatMicros(period.reservedMicros),
    },
  ];
  return (
    <Card title={t('web.sa_budget_title')} hint={t('web.sa_budget_hint')}>
      <p className="muted small">
        <bdi>{budget.timezone}</bdi> · {formatTimestamp(budget.asOf)}
      </p>
      <DataTable
        caption={t('web.sa_budget_title')}
        rows={periods}
        rowKey={(period) => period.cadence}
        columns={columns}
      />
    </Card>
  );
}

function AttemptCostCard({
  rows,
}: {
  rows: NonNullable<SupportAnalyticsResponse['attemptCosts']>;
}) {
  const channel = {
    BUSINESS: 'web.sa_attempt_cost_business',
    TICKET: 'web.sa_attempt_cost_ticket',
    OTHER: 'web.sa_attempt_cost_other',
  } as const;
  const route = {
    TECHNICAL: 'web.sa_attempt_cost_technical',
    CONFIGURED: 'web.sa_attempt_cost_configured',
  } as const;
  const micros = new Intl.NumberFormat('en-US');
  return (
    <Card title={t('web.sa_attempt_costs')} hint={t('web.sa_attempt_costs_hint')}>
      <DataTable
        caption={t('web.sa_attempt_costs')}
        rows={rows}
        rowKey={(row) => `${row.channel}/${row.route}`}
        columns={[
          {
            key: 'channel',
            header: t('web.sa_attempt_cost_channel'),
            render: (row) => t(channel[row.channel]),
          },
          {
            key: 'route',
            header: t('web.sa_attempt_cost_route'),
            render: (row) => t(route[row.route]),
          },
          {
            key: 'coverage',
            header: t('web.sa_attempt_cost_coverage'),
            render: (row) => {
              const unbilledCalls = row.unbilledCalls ?? 0;
              const billableCalls = row.recordedCalls - unbilledCalls;
              return (
                <>
                  {billableCalls === 0
                    ? '—'
                    : `${micros.format(row.pricedCalls)} / ${micros.format(billableCalls)}`}
                  {unbilledCalls > 0 && (
                    <span className="muted">
                      {' '}
                      · {t('web.sai_cost_unbilled')} {micros.format(unbilledCalls)}
                    </span>
                  )}
                </>
              );
            },
          },
          {
            key: 'priced',
            header: t('web.sa_attempt_cost_priced'),
            render: (row) => <bdi>{micros.format(BigInt(row.pricedSubsetUsdMicros))}</bdi>,
          },
          {
            key: 'total',
            header: t('web.sa_ticket_cost_total'),
            render: (row) => (
              <bdi>
                {row.totalEstimatedUsdMicros === null
                  ? '—'
                  : micros.format(BigInt(row.totalEstimatedUsdMicros))}
              </bdi>
            ),
          },
        ]}
      />
    </Card>
  );
}

function AnalyticsBody({
  data,
  mayReadText,
}: {
  data: SupportAnalyticsResponse;
  mayReadText: boolean;
}) {
  const resolution = resolutionPercent(data);
  return (
    <div className="stack sa-body">
      <div className="stat-grid" aria-label={t('web.sa_auto')}>
        <StatCard
          icon="send"
          label={t('web.sa_auto_sent_total')}
          value={<Num value={data.auto.sent} />}
        />
        <StatCard
          icon="user"
          label={t('web.sa_auto_handed_off_total')}
          value={<Num value={data.auto.handedOff} />}
        />
        <StatCard
          icon="clock"
          label={t('web.sa_auto_dropped_total')}
          value={<Num value={data.auto.dropped} />}
        />
        <StatCard
          icon="edit"
          label={t('web.sa_assist_requested')}
          value={<Num value={data.assist.requested} />}
        />
        <StatCard
          icon="check"
          label={t('web.sa_resolution_rate')}
          value={
            resolution === null ? (
              '—'
            ) : (
              <>
                <Num value={formatPercent(resolution)} />
              </>
            )
          }
        />
        <StatCard
          icon="activity"
          label={t('web.sa_tokens_total')}
          value={<Num value={tokenTotal(data)} />}
        />
      </div>

      {data.quality && <QualityCard quality={data.quality} />}
      <Disclosure className="r3-stat-help" summary={t('web.r3_stats_help')}>
        <dl>
          <div>
            <dt>{t('web.r3_stats_drop')}</dt>
            <dd>{t('web.sa_auto_dropped_hint')}</dd>
          </div>
          <div>
            <dt>{t('web.r3_stats_rate')}</dt>
            <dd>{t('web.sa_resolution_rate_hint')}</dd>
          </div>
          <div>
            <dt>{t('web.r3_stats_tokens')}</dt>
            <dd>{t('web.sa_tokens_hint')}</dd>
          </div>
        </dl>
      </Disclosure>
      {data.budget !== undefined && <TenantBudgetCard budget={data.budget} />}
      {data.attemptCosts !== undefined && data.attemptCosts.length > 0 && (
        <AttemptCostCard rows={data.attemptCosts} />
      )}
      <CardRows
        rows={[
          {
            key: 'now',
            main: (
              <Card title={t('web.sa_conversations_now')} hint={t('web.sa_snapshot_hint')}>
                <Distribution
                  scale="max"
                  slices={data.conversationsNow.map((row) => ({
                    key: row.state,
                    label: t(BUSINESS_STATE_LABELS[row.state]),
                    count: row.count,
                    tone: row.state === 'HANDOFF_REQUIRED' ? 'danger' : 'info',
                  }))}
                />
              </Card>
            ),
            side: (
              <Card title={t('web.sa_learning')} hint={t('web.sa_learning_hint')}>
                <Distribution
                  scale="max"
                  slices={data.learningByState.map((row) => ({
                    key: row.state,
                    label: t(CANDIDATE_STATE_LABELS[row.state]),
                    count: row.count,
                    tone:
                      row.state === 'APPROVED'
                        ? 'ok'
                        : row.state === 'REJECTED'
                          ? 'violet'
                          : 'info',
                  }))}
                />
              </Card>
            ),
          },
        ]}
      />

      <HandoffReasonsCard data={data} mayReadText={mayReadText} />
      <KnowledgeGapsCard mayReadText={mayReadText} />

      <CardRows
        rows={[
          {
            key: 'auto',
            main: (
              <Card title={t('web.sa_auto')} hint={t('web.sa_auto_hint')}>
                <KV
                  items={[
                    [t('web.sa_auto_sent_total'), <Num key="s" value={data.auto.sent} />],
                    [
                      t('web.sa_auto_handed_off_total'),
                      <Num key="h" value={data.auto.handedOff} />,
                    ],
                    [t('web.sa_auto_dropped_total'), <Num key="d" value={data.auto.dropped} />],
                    [t('web.sa_auto_pending'), <Num key="p" value={data.auto.pending} />],
                  ]}
                />
                {supportAutoOutcomeCountsOf(data).length > 0 && (
                  <Distribution
                    scale="max"
                    slices={supportAutoOutcomeCountsOf(data).map((row, index) => ({
                      key: row.outcome,
                      label: t(AUTO_OUTCOME_LABELS[row.outcome]),
                      count: row.count,
                      tone: OUTCOME_BAR_TONES[index % OUTCOME_BAR_TONES.length] ?? 'info',
                    }))}
                  />
                )}
              </Card>
            ),
            side: (
              <Card title={t('web.sa_assist')} hint={t('web.sa_assist_hint')}>
                <KV
                  items={[
                    [t('web.sa_assist_requested'), <Num key="r" value={data.assist.requested} />],
                    [t('web.sa_assist_sent'), <Num key="s" value={data.assist.sent} />],
                    [t('web.sa_assist_discarded'), <Num key="d" value={data.assist.discarded} />],
                    // L1: replaced by a newer request, counted apart from what operators discarded.
                    [t('web.sa_assist_superseded'), <Num key="x" value={data.assist.superseded} />],
                    [t('web.sa_assist_failed'), <Num key="f" value={data.assist.failed} />],
                    [t('web.sa_assist_open'), <Num key="o" value={data.assist.open} />],
                  ]}
                />
              </Card>
            ),
          },
        ]}
      />

      {data.ticketOutcomes !== undefined && <TicketOutcomesCard data={data.ticketOutcomes} />}
      {data.businessLatency !== undefined && <BusinessLatencyCard data={data.businessLatency} />}
      {data.businessFeedback !== undefined && <BusinessFeedbackCard data={data.businessFeedback} />}
      {data.businessOutcomes !== undefined && (
        <Card title={t('web.sa_business_outcomes')} hint={t('web.sa_business_outcomes_hint')}>
          <p className="muted small">{formatTimestamp(data.businessOutcomes.asOf)}</p>
          <KV
            items={[
              [
                t('web.sa_business_outcomes_eligible'),
                <Num key="business-cohort" value={data.businessOutcomes.eligible} />,
              ],
              ...data.businessOutcomes.counts.map<[ReactNode, ReactNode]>(({ outcome, count }) => [
                t(TICKET_OUTCOME_LABELS[outcome]),
                <Num key={outcome} value={count} />,
              ]),
            ]}
          />
          {data.businessOutcomes.recordedCost !== undefined && (
            <SessionRecordedCost
              recorded={data.businessOutcomes.recordedCost}
              sessions={data.businessOutcomes.recordedCost.sessionsWithRecordedCalls}
              confirmations={data.businessOutcomes.recordedCost.confirmedAiSessions}
              channel="BUSINESS"
            />
          )}
        </Card>
      )}
      {data.handoffQuality !== undefined && <HandoffQualityCard data={data.handoffQuality} />}
      {data.budgetHandoffs !== undefined && <BudgetHandoffsCard data={data.budgetHandoffs} />}
      <ProviderRunsCard rows={data.providerRuns} />
      <AiFailuresCard rows={data.aiFailures} />

      <KnowledgeCard rows={data.knowledgeBySource} />
    </div>
  );
}

function TicketOutcomesCard({
  data,
}: {
  data: NonNullable<SupportAnalyticsResponse['ticketOutcomes']>;
}) {
  return (
    <Card title={t('web.sa_ticket_outcomes')} hint={t('web.sa_ticket_outcomes_hint')}>
      <p className="muted small">{formatTimestamp(data.asOf)}</p>
      <KV
        items={[[t('web.sa_ticket_outcomes_total'), <Num key="total" value={data.eligible} />]]}
      />
      {data.recordedCost !== undefined && (
        <SessionRecordedCost
          recorded={data.recordedCost}
          sessions={data.recordedCost.ticketsWithRecordedCalls}
          confirmations={data.recordedCost.confirmedAiTickets}
          channel="TICKET"
        />
      )}
      <Distribution
        scale="max"
        slices={data.counts.map(({ outcome, count }) => ({
          key: outcome,
          label: t(TICKET_OUTCOME_LABELS[outcome]),
          count,
          tone: outcome === 'CONFIRMED_RESOLVED_AI' ? 'ok' : 'info',
        }))}
      />
    </Card>
  );
}

function SessionRecordedCost({
  recorded,
  sessions,
  confirmations,
  channel,
}: {
  readonly recorded: {
    readonly totalEstimatedUsdMicros: string | null;
    readonly pricedCalls: number;
    readonly recordedCalls: number;
  };
  readonly sessions: number;
  readonly confirmations: number;
  readonly channel: 'BUSINESS' | 'TICKET';
}) {
  const business = channel === 'BUSINESS';
  const total = recorded.totalEstimatedUsdMicros;
  const ratio = (count: number) =>
    total === null || count === 0
      ? undefined
      : `${supportUsageEstimate(total)} / ${formatNumber(count)}`;
  const estimate = (divisor: number) =>
    total === null || divisor === 0
      ? t('web.sa_ticket_cost_unknown')
      : supportUsageEstimate(((BigInt(total) + BigInt(divisor) / 2n) / BigInt(divisor)).toString());

  return (
    <>
      <p className="muted small">
        {t(business ? 'web.sa_business_cost_coverage_hint' : 'web.sa_ticket_cost_coverage_hint')}
      </p>
      <KV
        items={[
          [
            t('web.sa_ticket_cost_calls'),
            <span key="calls">
              <Num value={recorded.pricedCalls} /> / <Num value={recorded.recordedCalls} />
            </span>,
          ],
          [t('web.sa_ticket_cost_total'), <bdi key="total">{estimate(1)}</bdi>],
          [
            t(
              business
                ? 'web.sa_business_cost_linked_sessions'
                : 'web.sa_ticket_cost_linked_tickets',
            ),
            <Num key="linked" value={sessions} />,
          ],
          [
            t(
              business
                ? 'web.sa_business_cost_confirmed_sessions'
                : 'web.sa_ticket_cost_confirmed_tickets',
            ),
            <Num key="confirmed" value={confirmations} />,
          ],
          [
            t(business ? 'web.sa_business_cost_per_session' : 'web.sa_ticket_cost_per_ticket'),
            <span key="per-ticket" title={ratio(sessions)}>
              <bdi>{estimate(sessions)}</bdi>
            </span>,
          ],
          [
            t(
              business
                ? 'web.sa_business_cost_per_confirmation'
                : 'web.sa_ticket_cost_per_confirmation',
            ),
            <span key="per-confirmation" title={ratio(confirmations)}>
              <bdi>{estimate(confirmations)}</bdi>
            </span>,
          ],
        ]}
      />
    </>
  );
}

function BusinessFeedbackCard({
  data,
}: {
  data: NonNullable<SupportAnalyticsResponse['businessFeedback']>;
}) {
  return (
    <Card title={t('web.sa_business_feedback')} hint={t('web.sa_business_feedback_hint')}>
      <KV
        items={[
          [t('web.sa_feedback_positive'), <Num key="positive" value={data.positive} />],
          [t('web.sa_feedback_negative'), <Num key="negative" value={data.negative} />],
          [t('web.sa_feedback_offered'), <Num key="offered" value={data.offered} />],
        ]}
      />
    </Card>
  );
}

function HandoffQualityCard({
  data,
}: {
  data: NonNullable<SupportAnalyticsResponse['handoffQuality']>;
}) {
  const metric = (
    name: WebKey,
    get: (counts: typeof data.business) => readonly [number, number],
  ) => ({ name, business: get(data.business), ticket: get(data.ticket) });
  const operatorLabelled = (counts: typeof data.business) =>
    counts.operatorCorrect + counts.operatorUnnecessary;
  const rows = [
    metric('web.sa_handoff_correct_ratio', (c) => [
      c.mandatoryCorrect + c.budgetFallback + c.operatorCorrect,
      c.total,
    ]),
    metric('web.sa_handoff_unnecessary_ratio', (c) => [c.operatorUnnecessary, operatorLabelled(c)]),
    metric('web.sa_handoff_coverage', (c) => [operatorLabelled(c), c.operatorEligible]),
    metric('web.sa_handoff_unlabelled', (c) => [c.operatorUnlabelled, c.operatorEligible]),
    metric('web.sa_handoff_mandatory', (c) => [c.mandatoryCorrect, c.total]),
    metric('web.sa_handoff_budget', (c) => [c.budgetFallback, c.total]),
    metric('web.sa_handoff_provider', (c) => [c.providerFallback, c.total]),
    metric('web.sa_handoff_transport', (c) => [c.transportFallback, c.total]),
  ];
  const fraction = ([numerator, denominator]: readonly [number, number]) => (
    <span dir="ltr">
      <Num value={numerator} /> / <Num value={denominator} />
    </span>
  );
  const columns: readonly Column<(typeof rows)[number]>[] = [
    { key: 'name', header: t('web.sa_handoff_quality_metric'), render: (row) => t(row.name) },
    {
      key: 'business',
      header: t('web.sa_budget_handoffs_business'),
      render: (row) => fraction(row.business),
    },
    {
      key: 'ticket',
      header: t('web.sa_budget_handoffs_ticket'),
      render: (row) => fraction(row.ticket),
    },
  ];
  return (
    <Card title={t('web.sa_handoff_quality')} hint={t('web.sa_handoff_quality_hint')}>
      <DataTable
        caption={t('web.sa_handoff_quality')}
        rows={rows}
        columns={columns}
        rowKey={(row) => row.name}
        dense
      />
    </Card>
  );
}

function BudgetHandoffsCard({
  data,
}: {
  data: NonNullable<SupportAnalyticsResponse['budgetHandoffs']>;
}) {
  const rows = [
    { key: 'web.sa_budget_handoffs_business', ...data.business },
    { key: 'web.sa_budget_handoffs_ticket', ...data.ticket },
  ] as const;
  const columns: readonly Column<(typeof rows)[number]>[] = [
    { key: 'channel', header: t('web.sai_usage_channel'), render: (row) => t(row.key) },
    {
      key: 'limit',
      header: t('web.sa_budget_handoffs_limit'),
      render: (row) => <Num value={row.limitReached} />,
    },
    {
      key: 'price',
      header: t('web.sa_budget_handoffs_price'),
      render: (row) => <Num value={row.priceUnverified} />,
    },
    {
      key: 'total',
      header: t('web.sa_budget_handoffs_total'),
      render: (row) => <Num value={row.total} />,
    },
  ];
  return (
    <Card title={t('web.sa_budget_handoffs')} hint={t('web.sa_budget_handoffs_hint')}>
      <DataTable
        caption={t('web.sa_budget_handoffs')}
        columns={columns}
        rows={rows}
        rowKey={(row) => row.key}
        dense
      />
    </Card>
  );
}

function BusinessLatencyCard({
  data,
}: {
  data: NonNullable<SupportAnalyticsResponse['businessLatency']>;
}) {
  const rows = [
    { label: 'web.sa_business_queue', ...data.queue },
    { label: 'web.sa_business_outbound', ...data.outbound },
  ] as const;
  const columns: readonly Column<(typeof rows)[number]>[] = [
    { key: 'phase', header: t('web.sa_business_latency_phase'), render: (row) => t(row.label) },
    {
      key: 'coverage',
      header: t('web.sa_business_latency_coverage'),
      render: (row) => (
        <>
          <Num value={row.measured} /> / <Num value={row.eligible} />
        </>
      ),
    },
    {
      key: 'p50',
      header: t('web.sa_p50'),
      render: (row) => (row.p50Ms === null ? '—' : <Num value={row.p50Ms} />),
    },
    {
      key: 'p95',
      header: t('web.sa_p95'),
      render: (row) => (row.p95Ms === null ? '—' : <Num value={row.p95Ms} />),
    },
  ];
  return (
    <Card title={t('web.sa_business_latency')} hint={t('web.sa_business_latency_hint')}>
      <DataTable
        caption={t('web.sa_business_latency')}
        columns={columns}
        rows={rows}
        rowKey={(row) => row.label}
        dense
      />
    </Card>
  );
}

/** Program §12: why the AI's failed calls failed, by class — counts only, never text. */
function AiFailuresCard({ rows }: { rows: SupportAnalyticsResponse['aiFailures'] }) {
  type Row = SupportAnalyticsResponse['aiFailures'][number];
  const columns: readonly Column<Row>[] = [
    {
      key: 'class',
      header: t('web.sai_failure_reason'),
      render: (row) => t(FAILURE_CLASS_LABELS[row.failureClass]),
    },
    {
      key: 'action',
      header: t('web.sai_failure_what_to_do'),
      wrap: true,
      render: (row) => t(FAILURE_CLASS_ACTIONS[row.failureClass]),
    },
    {
      key: 'operation',
      header: t('web.sai_diag_operation'),
      render: (row) => t(OPERATION_LABELS[row.operation]),
    },
    {
      key: 'provider',
      header: t('web.sai_provider'),
      render: (row) => t(SUPPORT_AI_PROVIDER_LABELS[row.provider]),
    },
    { key: 'runs', header: t('web.sa_runs'), render: (row) => <Num value={row.runs} /> },
  ];
  return (
    <Card id="sa-ai-failures" title={t('web.sai_ai_failures')} hint={t('web.sai_ai_failures_hint')}>
      {rows.length === 0 ? (
        <Empty title={t('web.sai_ai_failures_empty')} icon="activity" />
      ) : (
        <DataTable
          caption={t('web.sai_ai_failures')}
          columns={columns}
          rows={rows}
          rowKey={(row) => `${row.operation}:${row.provider}:${row.failureClass}`}
        />
      )}
    </Card>
  );
}

function ProviderRunsCard({ rows }: { rows: SupportAnalyticsResponse['providerRuns'] }) {
  type Row = SupportAnalyticsResponse['providerRuns'][number];
  const columns: readonly Column<Row>[] = [
    {
      key: 'provider',
      header: t('web.sai_provider'),
      render: (row) => t(SUPPORT_AI_PROVIDER_LABELS[row.provider]),
    },
    {
      key: 'outcome',
      header: t('web.sa_outcome'),
      render: (row) => (
        <Badge tone={OUTCOME_TONES[row.outcome]}>{t(OUTCOME_LABELS[row.outcome])}</Badge>
      ),
    },
    { key: 'runs', header: t('web.sa_runs'), render: (row) => <Num value={row.runs} /> },
    { key: 'p50', header: t('web.sa_p50'), render: (row) => <Num value={row.p50LatencyMs} /> },
    { key: 'p95', header: t('web.sa_p95'), render: (row) => <Num value={row.p95LatencyMs} /> },
    {
      key: 'input',
      header: t('web.sai_input_tokens'),
      render: (row) => <Num value={row.inputTokens} />,
    },
    {
      key: 'output',
      header: t('web.sai_output_tokens'),
      render: (row) => <Num value={row.outputTokens} />,
    },
  ];
  return (
    <Card title={t('web.sa_runs_title')} hint={t('web.sa_runs_hint')}>
      <Banner tone="info" title={t('web.sa_cost_title')}>
        <p>{t('web.sa_cost_hint')}</p>
      </Banner>
      {rows.length === 0 ? (
        <Empty title={t('web.sa_none_in_period')} icon="activity" />
      ) : (
        <DataTable
          caption={t('web.sa_runs_title')}
          columns={columns}
          rows={rows}
          rowKey={(row) => `${row.provider}:${row.outcome}`}
          dense
        />
      )}
    </Card>
  );
}

function KnowledgeCard({ rows }: { rows: SupportAnalyticsResponse['knowledgeBySource'] }) {
  type Row = SupportAnalyticsResponse['knowledgeBySource'][number];
  const columns: readonly Column<Row>[] = [
    {
      key: 'source',
      header: t('web.sa_source'),
      render: (row) => t(KNOWLEDGE_SOURCE_LABELS[row.source]),
    },
    {
      key: 'state',
      header: t('web.status'),
      render: (row) => t(KNOWLEDGE_STATE_LABELS[row.state]),
    },
    {
      key: 'enabled',
      header: t('web.sa_enabled'),
      render: (row) => t(row.enabled ? 'web.sa_enabled_yes' : 'web.sa_enabled_no'),
    },
    { key: 'count', header: t('web.sa_count'), render: (row) => <Num value={row.count} /> },
  ];
  return (
    <Card title={t('web.sa_knowledge')} hint={t('web.sa_snapshot_hint')}>
      {rows.length === 0 ? (
        <Empty title={t('web.sa_knowledge_empty')} icon="content" />
      ) : (
        <DataTable
          caption={t('web.sa_knowledge')}
          columns={columns}
          rows={rows}
          rowKey={(row) => `${row.source}:${row.state}:${String(row.enabled)}`}
          dense
        />
      )}
    </Card>
  );
}

/**
 * Automatic replies the AI sent, as a share of the automatic jobs that ended in either an
 * answer or a person (dropped and still-pending jobs are neither). «Answered», not «the customer
 * was satisfied»: whether a chat was RESOLVED is not recorded (`OQ-TB-09`), so the page does not
 * claim it. Null when nothing was decided in the period.
 */
export function resolutionPercent(data: Pick<SupportAnalyticsResponse, 'auto'>): number | null {
  const decided = data.auto.sent + data.auto.handedOff;
  return decided === 0 ? null : Math.round((data.auto.sent / decided) * 100);
}

/** Input plus output tokens of every provider call in the period (the provider's own counts). */
export function tokenTotal(data: Pick<SupportAnalyticsResponse, 'providerRuns'>): number {
  return data.providerRuns.reduce((sum, row) => sum + row.inputTokens + row.outputTokens, 0);
}

type Fix =
  | { readonly kind: 'link'; readonly label: WebKey; readonly path: string }
  | { readonly kind: 'scroll'; readonly label: WebKey; readonly id: string };

/**
 * The «رفع» for a handoff reason: where the owner fixes the CAUSE (a topic not enabled, a
 * confidence bar too high, no article, a provider failing). Reasons that are a person's by
 * design (money, a human asked for, an account under review) have none.
 */
export const HANDOFF_FIXES: Readonly<Partial<Record<BusinessHandoffReason, Fix>>> = {
  TOPIC_NOT_ALLOWED: { kind: 'link', label: 'web.sa_fix_topic', path: '/support-ai' },
  LOW_CONFIDENCE: { kind: 'link', label: 'web.sa_fix_confidence', path: '/support-ai' },
  INSUFFICIENT_GROUNDING: { kind: 'link', label: 'web.sa_fix_article', path: '/support-knowledge' },
  DECISION_NOT_REPLY: { kind: 'link', label: 'web.sa_fix_article', path: '/support-knowledge' },
  AI_REQUESTED: { kind: 'link', label: 'web.sa_fix_article', path: '/support-knowledge' },
  UNSUPPORTED_CONTENT: { kind: 'link', label: 'web.sa_fix_vision', path: '/support-ai' },
  AI_OUTPUT_INVALID: { kind: 'scroll', label: 'web.sa_fix_failures', id: 'sa-ai-failures' },
  AI_UNAVAILABLE: { kind: 'scroll', label: 'web.sa_fix_failures', id: 'sa-ai-failures' },
  REPLY_OUT_OF_BOUNDS: { kind: 'link', label: 'web.sa_fix_length', path: '/support-ai' },
  CLARIFYING_LIMIT: { kind: 'link', label: 'web.sa_fix_clarifying', path: '/support-ai' },
  LOOP_GUARD: { kind: 'link', label: 'web.sa_fix_limits', path: '/support-ai' },
};

/**
 * Handoffs by their REAL reason, each with its «رفع» and — for a reader who may see the
 * customers' words (`business_chats.view`) — the questions behind it, loaded only when opened.
 */
function HandoffReasonsCard({
  data,
  mayReadText,
}: {
  data: SupportAnalyticsResponse;
  mayReadText: boolean;
}) {
  const rows = supportHandoffCountsOf(data);
  const [open, setOpen] = useState<BusinessHandoffReason | null>(null);
  const onLink = useLinkHandler();
  return (
    <Card title={t('web.sa_handoffs')} hint={t('web.sa_handoffs_hint')}>
      {rows.length === 0 ? (
        <Empty title={t('web.sa_none_in_period')} icon="check" />
      ) : (
        <ul className="plain sa-reasons">
          {rows.map((row) => {
            const fix = HANDOFF_FIXES[row.reason];
            const expanded = open === row.reason;
            return (
              <li key={row.reason} className="sa-reason" data-reason={row.reason}>
                <div className="row">
                  <strong>{t(HANDOFF_LABELS[row.reason])}</strong>
                  <Badge tone="warn">
                    <Num value={row.count} />
                  </Badge>
                  <span className="spacer" />
                  {fix?.kind === 'link' && (
                    <a className="btn sm" href={fix.path} onClick={onLink}>
                      {t('web.sa_fix')}: {t(fix.label)}
                    </a>
                  )}
                  {fix?.kind === 'scroll' && (
                    <a className="btn sm" href={`#${fix.id}`}>
                      {t('web.sa_fix')}: {t(fix.label)}
                    </a>
                  )}
                  {mayReadText && (
                    <button
                      type="button"
                      className="btn sm ghost"
                      aria-expanded={expanded}
                      onClick={() => setOpen(expanded ? null : row.reason)}
                    >
                      {t(expanded ? 'web.sa_questions_hide' : 'web.sa_questions_show')}
                    </button>
                  )}
                </div>
                {expanded && <HandoffQuestions reason={row.reason} />}
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

function HandoffQuestions({ reason }: { reason: BusinessHandoffReason }) {
  const onLink = useLinkHandler();
  const questions = useQuery({
    queryKey: ['support-handoff-questions', reason],
    queryFn: () => fetchSupportHandoffQuestions(reason),
  });
  return (
    <StateSwitch
      query={questions}
      isEmpty={questions.data?.items.length === 0}
      empty={<Empty title={t('web.sa_questions_empty')} icon="message" />}
    >
      <ul className="plain sa-questions">
        {(questions.data?.items ?? []).map((item) => (
          <li key={`${item.conversationId}-${item.createdAt}`}>
            <span>{item.question ?? t('web.bchat_text_gone')}</span>{' '}
            <a
              className="small"
              href={`/business-chats/${encodeURIComponent(item.conversationId)}`}
              onClick={onLink}
            >
              {t('web.sa_open_chat')}
            </a>
          </li>
        ))}
      </ul>
    </StateSwitch>
  );
}

/**
 * The knowledge-gaps report: what customers asked that approved content did not cover,
 * clustered by what the AI said was asked, biggest first, each with «ساخت مقاله از این» (the
 * knowledge page opens its create form with the cluster's LABEL as the title; the customers'
 * own words are shown here for context and never put in an address).
 */
function KnowledgeGapsCard({ mayReadText }: { mayReadText: boolean }) {
  const onLink = useLinkHandler();
  const gaps = useQuery({
    queryKey: ['support-knowledge-gaps'],
    queryFn: fetchSupportKnowledgeGaps,
    enabled: mayReadText,
  });
  if (!mayReadText) {
    return (
      <Card title={t('web.sa_gaps')} hint={t('web.sa_gaps_hint')}>
        <Banner tone="info">{t('web.sa_gaps_denied')}</Banner>
      </Card>
    );
  }
  return (
    <Card title={t('web.sa_gaps')} hint={t('web.sa_gaps_hint')}>
      <StateSwitch
        query={gaps}
        isEmpty={gaps.data?.gaps.length === 0}
        empty={<Empty title={t('web.sa_gaps_empty')} icon="check" />}
      >
        <ul className="plain sa-gaps">
          {(gaps.data?.gaps ?? []).map((gap, index) => {
            const topic =
              gap.topic === null ? undefined : SAI_AUTO_TOPIC_LABELS[gap.topic as never];
            const title = gap.intent ?? (topic === undefined ? null : t(topic));
            return (
              <li key={`${gap.topic ?? ''}-${gap.intent ?? ''}-${index}`} className="sa-gap">
                <div className="row">
                  <strong>{gap.intent ?? t('web.sa_gap_no_label')}</strong>
                  {topic !== undefined && <Badge tone="info">{t(topic)}</Badge>}
                  <Badge tone="warn">
                    <Num value={gap.count} />
                  </Badge>
                  <span className="spacer" />
                  {title !== null && (
                    <a
                      className="btn sm"
                      href={`/support-knowledge?new=1&title=${encodeURIComponent(title)}`}
                      onClick={onLink}
                    >
                      {t('web.sa_gap_build')}
                    </a>
                  )}
                </div>
                {gap.reasons.length > 0 && (
                  <p className="muted small">
                    {gap.reasons
                      .map((reason) => t(HANDOFF_LABELS[reason]))
                      .join(t('web.list_separator'))}
                  </p>
                )}
                {gap.examples.length > 0 && (
                  <ul className="plain small">
                    {gap.examples.map((example) => (
                      <li key={example}>{example}</li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      </StateSwitch>
    </Card>
  );
}

export function QualityCard({
  quality: q,
}: {
  quality: NonNullable<SupportAnalyticsResponse['quality']>;
}) {
  const ratio = (n: number, d: number) =>
    d === 0
      ? '—'
      : formatPercent(Math.round((n * 100) / d)) +
        ' · ' +
        formatNumber(n) +
        ' / ' +
        formatNumber(d);
  return (
    <Card title={t('web.quality_title')} hint={t('web.quality_explain')}>
      <KV
        items={[
          [t('web.quality_answers'), formatNumber(q.deliveredAnswers)],
          [t('web.quality_correct'), ratio(q.feedbackCorrect, q.feedbackRated)],
          [t('web.quality_clarify'), formatNumber(q.clarifications)],
          [t('web.quality_silent'), formatNumber(q.silent)],
          [t('web.quality_stale'), formatNumber(q.staleBlocked)],
          [
            t('web.quality_handoff'),
            q.handoffMedianMs === null
              ? '—'
              : formatNumber(q.handoffMedianMs) + ' · ' + formatNumber(q.handoffSamples),
          ],
          [t('web.quality_return24'), ratio(q.returned24h, q.observed24h)],
          [t('web.quality_return72'), ratio(q.returned72h, q.observed72h)],
        ]}
      />
    </Card>
  );
}
