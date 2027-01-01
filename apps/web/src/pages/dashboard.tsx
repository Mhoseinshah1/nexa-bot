import { persianDigits } from '../digits';
import { DashboardRangeDialog } from './dashboard-range';
import { DashRail } from '../workspace';
import { DigitalSalesCard, useDigitalSalesMetrics } from './digital-sales-metrics';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  DASHBOARD_OPERATIONS_REFRESH_MS,
  DASHBOARD_SUMMARY_REFRESH_MS,
  REPORT_PRODUCT_RANKINGS,
  type CurrencyCode,
  type DashboardOperationsResponse,
  type DashboardSummaryResponse,
  type MoneyComparison,
  type PaymentMethod,
  type ReportPeriodResponse,
  type ReportProductRanking,
  type ReportComparisonIssue,
  type PermissionKey,
} from '@nexa/contracts';
import {
  fetchDashboardOperations,
  fetchDashboardSummary,
  fetchOpsLog,
  fetchReadiness,
  fetchReportFailures,
  fetchReportProducts,
  fetchDashboardExtras,
  type ReportRangeSelection,
} from '../api/client';
import {
  DASHBOARD_PRESET_RANGES,
  REVENUE_TITLES,
  axisLabel,
  chartMoneyText,
  chartMoneyTexts,
  chartMoneyValue,
  compareFromRoute,
  countValues,
  dashboardSelection,
  kpiDelta,
  moneyRow,
  presetOf,
  type DeltaSense,
} from '../dashboard-view';
import { currencyLabel, formatMoney, formatNumber, formatTimestamp } from '../format';
import { t, type WebKey } from '../i18n/web.fa';
import { pollUnlessFinal } from '../polling';
import { BUSINESS_REFRESH_MS, REPORT_COMPARISON_LABELS, rangeIsComplete } from '../report-view';
import { setQueries, useLinkHandler, type Route } from '../router';
import {
  BarChart,
  compactAxis,
  Badge,
  Card,
  ChartCard,
  DataTable,
  Donut,
  Empty,
  IconButton,
  KV,
  Legend,
  LineChart,
  Money,
  Num,
  PageHead,
  Pills,
  Skeleton,
  StateSwitch,
  type Column,
  type DistributionSlice,
  type PeriodPreset,
  type Tone,
  Quantity,
  Ltr,
} from '../ui/kit';
import { useBoxWidth } from '../ui/box-width';
import { AreaSpark, type SeriesTone } from '../ui/charts';
import type { QueryView } from '../view-state';
import { mayRequest, queryState, shownData } from '../view-state';
import { formatInstantIn } from '../report-view';
import { AttentionQueueCard } from './dashboard-attention';
import { DashboardControls, KpiCard, SectionLabel, ShareBar } from './dashboard-parts';
import { opsCodeLabel } from '../ops-code-labels';
import { dependencyLabel } from '../readiness-labels';
import { TechnicalDetails } from '../ui/technical-details';
import { SEVERITY_LABELS } from './alerts';

/** How many open conditions the attention card draws before it counts the rest. */
const ATTENTION_SHOWN = 6;

/** The compact product ranking: the reference's five, with the full list one click away. */
const TOP_PRODUCTS_SHOWN = 5;

/** Readiness and the attention list are read together, so they share one cadence. */
const LIVE_REFRESH_MS = 15_000;

const NO_ROUTE: Route = { path: '/', query: new URLSearchParams() };

/**
 * The dashboard (`docs/web-redesign/dashboard.md`).
 *
 * Every figure on it is a real figure from a real endpoint. The business figures
 * are the owner's — `GET /dashboard/summary`, WP12's reports resolved in the
 * tenant's timezone and calendar and computed by server aggregates over persisted
 * orders, payments and customers — and the operational ones come from
 * `GET /dashboard/operations`, each section computed only for a viewer holding the
 * permission of the page it summarises. A dashboard that invents a KPI is the
 * single most damaging thing this product could ship, since a KPI is exactly the
 * kind of number nobody re-derives before acting on it; so a figure without a
 * trustworthy source is not drawn at all (24-hour traffic is the named case).
 *
 * The owner revisions still hold:
 *
 *   - **Revision 1** — no abbreviated money. Every amount is `<Money>` or
 *     `formatMoney` over the exact minor-unit string.
 *   - **Revision 2** — the breakdown is by PANEL, not by location.
 *   - **Revision 3** — "needs attention" is open management conditions only.
 *
 * Cadence: the business summary once a minute, the operational gauges every
 * thirty seconds, readiness and the attention list every fifteen, and the three
 * report cards at the reports' own five minutes. Switching the period asks
 * again; switching the comparison does not — it is a drawing choice over figures
 * already held.
 */
export function DashboardPage({
  permissions,
  route = NO_ROUTE,
  superAdmin = false,
  digitalSections,
}: {
  permissions: readonly PermissionKey[];
  route?: Route;
  digitalSections?: ReactNode;
  /** The owner holding `reports.view`: the business figures are drawn as well. */
  superAdmin?: boolean;
}) {
  const mayViewPanels = permissions.includes('panels.view');
  const mayViewServices = permissions.includes('services.view');
  const mayViewOps = permissions.includes('opslog.view');
  const selection = dashboardSelection(route);
  const compare = compareFromRoute(route);
  const complete = rangeIsComplete(selection);
  const [picking, setPicking] = useState(!complete);
  const digitalSales = useDigitalSalesMetrics(selection, superAdmin, true);

  const readiness = useQuery({
    queryKey: ['readiness'],
    queryFn: ({ signal }) => fetchReadiness(signal),
    refetchInterval: pollUnlessFinal(LIVE_REFRESH_MS),
  });

  const summary = useQuery({
    queryKey: ['dashboard', 'summary', selection],
    queryFn: ({ signal }) => fetchDashboardSummary(selection, signal),
    enabled: superAdmin && complete,
    refetchInterval: pollUnlessFinal(DASHBOARD_SUMMARY_REFRESH_MS),
  });

  /*
   * One request for every operational section. The server computes only the
   * sections this viewer may see and answers `null` for the rest, so a viewer
   * holding neither permission is not asked at all.
   */
  const operations = useQuery({
    queryKey: ['dashboard', 'operations'],
    queryFn: ({ signal }) => fetchDashboardOperations(signal),
    enabled: mayViewPanels || mayViewServices,
    refetchInterval: pollUnlessFinal(DASHBOARD_OPERATIONS_REFRESH_MS),
  });

  /**
   * `MANAGEMENT_CONDITIONS`, not `MANAGEMENT`: every row on a card headed "needs
   * attention" has to be something an operator can still act on, and the wider
   * scope carries one-shot records that open and are never resolved. The card
   * polls because it is the one thing on the page that must not be a photograph —
   * `refetchOnWindowFocus` is off, and a wall display must see an incident start
   * and end.
   */
  const alerts = useQuery({
    queryKey: ['ops-log', 'management-conditions', 'open'],
    queryFn: ({ signal }) => fetchOpsLog({ scope: 'MANAGEMENT_CONDITIONS', open: true }, signal),
    enabled: mayViewOps,
    refetchInterval: pollUnlessFinal(LIVE_REFRESH_MS),
  });

  const client = useQueryClient();
  const shownSummary = shownData(summary, queryState(summary), summary.data);
  // A complete custom range may still be rejected. Borrow only clock and calendar
  // for the picker, never TODAY's figures for the selected period.
  const needsCalendar = !complete || (summary.isError && !shownSummary);
  const calendar = useQuery({
    queryKey: ['dashboard', 'summary', { range: 'TODAY' }],
    queryFn: ({ signal }) => fetchDashboardSummary({ range: 'TODAY' }, signal),
    enabled: superAdmin && picking && needsCalendar,
  });
  const pickerSummary = !needsCalendar
    ? shownSummary
    : shownData(calendar, queryState(calendar), calendar.data);
  const shownOperations = shownData(operations, queryState(operations), operations.data);

  const choosePreset = (preset: PeriodPreset) => {
    const range = DASHBOARD_PRESET_RANGES[preset];
    if (range === 'CUSTOM') {
      setPicking(true);
      return;
    }
    setQueries(route, [
      ['range', range],
      ['from', null],
      ['to', null],
    ]);
  };

  const periodEmpty =
    superAdmin &&
    complete &&
    shownSummary !== undefined &&
    summary.isSuccess &&
    periodHasNothing(shownSummary) &&
    digitalSales.isSuccess &&
    calendarWindow(shownSummary.period) === calendarWindow(digitalSales.data.period) &&
    digitalSales.data?.digitalSales?.totals.length === 0;

  // The shell keeps one scroller for every page, so a page left half-way down used to open
  // the dashboard at that offset: its title and the header's controls sat above the fold,
  // under the top bar, and the live page looked as if it had none (v0.7.2). The dashboard
  // opens at its top.
  useLayoutEffect(() => {
    const scroller = document.getElementById('main');
    if (scroller !== null) scroller.scrollTop = 0;
  }, []);

  return (
    <>
      <PageHead
        title={t('web.dashboard_title')}
        // Redesign PR-2: the intro is a fold at the foot of the page, not a subtitle; the
        // freshness line sits in the actions row beside the refresh. No count chip: nothing
        // on this page is a list with a server total.
        freshness={
          <LastUpdated
            summary={superAdmin ? shownSummary : undefined}
            operations={shownOperations}
          />
        }
        {...(superAdmin
          ? {
              actions: (
                <DashboardControls
                  value={presetOf(selection.range)}
                  onChange={choosePreset}
                  compare={compare}
                  onCompareChange={(next) => setQueries(route, [['compare', next ? null : '0']])}
                  custom={
                    <button
                      className="btn sm db-applied"
                      type="button"
                      onClick={() => setPicking(true)}
                    >
                      {complete ? (
                        <bdi dir="ltr">{persianDigits(`${selection.from} – ${selection.to}`)}</bdi>
                      ) : (
                        t('web.db_choose')
                      )}
                    </button>
                  }
                  refresh={
                    /*
                     * Re-asks every business figure now, as `main`'s business section did.
                     * Withheld after a final answer: pressing it would only be refused again
                     * (`mayRequest`).
                     */
                    mayRequest(summary, !complete) ? (
                      <IconButton
                        icon="refresh"
                        label={t('web.report_refresh')}
                        variant="default"
                        size="sm"
                        className="dash-refresh"
                        onClick={() => {
                          void client.invalidateQueries({ queryKey: ['dashboard'] });
                          void client.invalidateQueries({ queryKey: ['reports'] });
                        }}
                      />
                    ) : undefined
                  }
                />
              ),
            }
          : {})}
      />

      {/*
       * Attention first (roadmap B6): what waits for a person, before any figure about the
       * business. Drawn for whoever holds a permission one of its rows is counted under.
       */}
      <AttentionQueueCard permissions={permissions} />
      {superAdmin && picking && needsCalendar && !pickerSummary && (
        <StateSwitch query={calendar}>{null}</StateSwitch>
      )}
      {superAdmin && picking && pickerSummary && (
        <DashboardRangeDialog
          route={route}
          close={() => setPicking(false)}
          summary={pickerSummary}
          from={selection.from ?? ''}
          to={selection.to ?? ''}
        />
      )}
      {superAdmin ? <DashRail digital={digitalSections} /> : digitalSections}

      {periodEmpty ? (
        <EmptyPeriodCard />
      ) : (
        superAdmin &&
        (complete ? (
          <BusinessKpis query={summary} data={shownSummary} compare={compare} />
        ) : (
          <Card title={t('web.dashboard_business')}>
            <Empty title={t('web.dashboard_custom_needed')} icon="calendar" variant="compact" />
          </Card>
        ))
      )}

      {superAdmin && shownSummary && (
        <div className="db-live">
          <span /> {t('web.db_live')}
        </div>
      )}
      <OperationsKpis
        query={operations}
        data={shownOperations}
        asked={mayViewPanels || mayViewServices}
        summary={superAdmin ? shownSummary : undefined}
      />

      {!periodEmpty && (
        <>
          {superAdmin && complete && summary.isPending && (
            <div className="dash-charts dash-pending-charts" aria-hidden="true">
              <div className="card" />
              <div className="card" />
            </div>
          )}
          {superAdmin && shownSummary !== undefined && (
            <div className="dash-charts">
              <RevenueChart data={shownSummary} compare={compare} />
              <SalesByKindChart data={shownSummary} />
            </div>
          )}

          {superAdmin && complete && <DigitalSalesCard query={digitalSales} />}

          {superAdmin && complete && (
            <div className="dash-row">
              <PaymentMethods query={summary} data={shownSummary} />
              <TopProducts selection={selection} />
              <FailureSummary selection={selection} />
            </div>
          )}

          {superAdmin && complete && (
            <OtherFigures
              selection={selection}
              compare={compare}
              summary={summary.isSuccess ? shownSummary : undefined}
            />
          )}
        </>
      )}

      <SectionLabel>{t('web.dashboard_operations')}</SectionLabel>
      <div className="dash-row">
        {mayViewPanels && <FleetCard query={operations} data={shownOperations} />}
        <SystemStatusCard query={readiness} />
        {mayViewOps && <AttentionCard query={alerts} />}
      </div>
    </>
  );
}

/**
 * Whether the SERVER says the selected period recorded nothing: no sale, no revenue in any
 * currency, no confirmed payment, no failed payment, no new customer and no renewal. Only
 * the summary's own figures decide it — never a value this page computed — and a single
 * non-zero figure keeps the full layout, so nothing the server counted is ever hidden.
 */
export function periodHasNothing(summary: DashboardSummaryResponse): boolean {
  const s = summary.selected;
  return (
    s.sales.current === 0 &&
    s.revenue.every((row) => BigInt(row.current) === 0n) &&
    s.paymentMethods.every((row) => row.confirmed === 0) &&
    s.failedPayments.current === 0 &&
    s.newCustomers.current === 0 &&
    s.renewals.current === 0
  );
}

/** The demo's empty dashboard card: the chart icon, the sentence and why. */
function EmptyPeriodCard() {
  return (
    <section className="card dash-empty-period">
      <Empty title={t('web.chart_empty')} hint={t('web.dashboard_methods_empty')} icon="reports" />
    </section>
  );
}

/**
 * The system's dependencies as a grid of small service cards: the dependency's name, its
 * state as a pill, and its timing when it reported one (`latencyMs` is optional on the wire).
 */
function SystemStatusCard({
  query,
}: {
  query: QueryView & {
    data?:
      | {
          dependencies: readonly {
            name: string;
            status: string;
            latencyMs?: number | undefined;
          }[];
        }
      | undefined;
  };
}) {
  const dependencies = query.data?.dependencies ?? [];
  return (
    <Card title={t('web.system_status')} className="dash-system">
      <StateSwitch
        query={query}
        isEmpty={dependencies.length === 0}
        empty={<Empty title={t('web.chart_empty')} icon="system" variant="compact" />}
      >
        <ul className="dash-services">
          {dependencies.map((dependency) => {
            const up = dependency.status === 'up';
            return (
              <li key={dependency.name} className={up ? 'up' : 'down'}>
                {/* C1: the Persian name; the raw name stays, muted, in the foot line. */}
                <span className="dash-service-name">{dependencyLabel(dependency.name)}</span>
                <Badge tone={up ? 'ok' : 'danger'}>{up ? t('web.up') : t('web.down')}</Badge>
                {/*
                 * `latencyMs` is OPTIONAL on the wire, not nullable: a dependency that reports
                 * no timing omits it, and guarding on `null` once rendered "undefined ms".
                 */}
                <span className="dash-service-foot foot">
                  {dependency.latencyMs === undefined
                    ? dependency.name
                    : `${dependency.name} · ${formatNumber(dependency.latencyMs)} ms`}
                </span>
              </li>
            );
          })}
        </ul>
      </StateSwitch>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Page head
// ---------------------------------------------------------------------------

/**
 * When the figures on screen were computed — by the server, not by this tab.
 * The business summary carries the tenant's timezone and calendar, so its time
 * is drawn in them; the operational gauges carry only an instant.
 */
function LastUpdated({
  summary,
  operations,
}: {
  summary: DashboardSummaryResponse | undefined;
  operations: DashboardOperationsResponse | undefined;
}) {
  const text =
    summary !== undefined
      ? formatInstantIn(
          summary.period.generatedAt,
          summary.period.timezone,
          summary.period.calendar,
        )
      : operations !== undefined
        ? formatTimestamp(operations.generatedAt)
        : null;
  if (text === null) return null;
  return (
    <span className="dash-updated">
      {t('web.dashboard_updated_at')} <Quantity>{text}</Quantity>
    </span>
  );
}

// ---------------------------------------------------------------------------
// Business KPIs (owner)
// ---------------------------------------------------------------------------

/** A delta only while comparison is on; the figure itself never depends on it. */
function deltaIf(
  compare: boolean,
  current: bigint,
  previous: bigint,
  sense: DeltaSense,
  caption?: string,
  issue?: ReportComparisonIssue,
) {
  if (!compare) return {};
  if (issue !== undefined) {
    return {
      delta: { text: t('web.report_comparison_unavailable'), direction: 'neutral' as const },
      caption: t(REPORT_COMPARISON_LABELS[issue]),
    };
  }
  const delta = kpiDelta(current, previous, sense);
  return caption === undefined ? { delta } : { delta, caption };
}

/** The headline amount in the tenant's currency, exact, with its unit apart. */
function moneyHeadline(rows: MoneyComparison, currency: CurrencyCode) {
  const row = moneyRow(rows, currency);
  const { amount, unit } = formatMoney({ amountMinor: row.current, currency });
  return { row, amount, unit };
}

/** Other currencies taken in a window, each exact. Nothing is ever summed across them. */
function OtherCurrencies({ rows, currency }: { rows: MoneyComparison; currency: CurrencyCode }) {
  const others = rows.filter((row) => row.currency !== currency && row.current !== '0');
  if (others.length === 0) return null;
  return (
    <span className="dash-amounts">
      {t('web.dashboard_other_currencies')}
      {others.map((row) => (
        <Money key={row.currency} value={{ amountMinor: row.current, currency: row.currency }} />
      ))}
    </span>
  );
}

function BusinessKpis({
  query,
  data,
  compare,
}: {
  query: QueryView;
  data: DashboardSummaryResponse | undefined;
  compare: boolean;
}) {
  if (data === undefined) {
    return (
      <Card title={t('web.dashboard_business')} className={query.isPending ? 'dash-pending' : ''}>
        <StateSwitch query={query}>{null}</StateSwitch>
      </Card>
    );
  }
  const currency = data.currency;
  const s = data.selected;
  const amount = moneyHeadline(s.revenue, currency);
  const title = t(
    (
      {
        today: 'web.dashboard_today_sales',
        yesterday: 'web.db_yesterday',
        '7d': 'web.db_week',
        '30d': 'web.db_30',
        month: 'web.dashboard_month_sales',
        custom: 'web.db_custom',
      } as const
    )[presetOf(data.period.range)],
  );
  const failed = s.failedPayments;
  const current = data.period.current;
  const comparison =
    data.period.range === 'TODAY'
      ? t('web.dashboard_vs_yesterday')
      : data.period.range === 'THIS_MONTH'
        ? t('web.dashboard_vs_last_month')
        : t('web.db_previous');
  const kinds = s.salesByKind.map((x) => x.counts);
  const salesTrend = kinds.map((c) => (c === null ? null : c.NEW + c.RENEWAL + c.ADDON));
  const fresh = kinds.reduce((total, x) => total + (x?.NEW ?? 0), 0);
  return (
    <StateSwitch query={query}>
      <div className="dash-kgrid" aria-live="polite">
        <KpiCard
          size="hero"
          label={title}
          icon="zap"
          value={amount.amount}
          unit={amount.unit}
          {...deltaIf(
            compare,
            BigInt(amount.row.current),
            BigInt(amount.row.previous),
            'up-good',
            comparison,
            data.period.comparisonIssue,
          )}
          meta={
            <span className="db-period">
              <bdi dir="ltr">{persianDigits(current.startLocal)}</bdi>
              {current.startLocal !== current.endLocalInclusive && (
                <>
                  {' '}
                  {t('web.report_range_to')}{' '}
                  <bdi dir="ltr">{persianDigits(current.endLocalInclusive)}</bdi>
                </>
              )}
            </span>
          }
          lines={<OtherCurrencies rows={s.revenue} currency={currency} />}
          chart={
            <AreaSpark
              size="hero"
              values={s.revenueSeries.current.map((b) => chartMoneyValue(b.value, currency))}
              label={title}
            />
          }
        />
        <KpiCard
          size="card"
          label={t('web.dashboard_period_sales')}
          icon="orders"
          value={formatNumber(s.sales.current)}
          {...deltaIf(
            compare,
            BigInt(s.sales.current),
            BigInt(s.sales.previous),
            'up-good',
            comparison,
            data.period.comparisonIssue,
          )}
          meta={compare ? undefined : t('web.db_selected')}
          chart={
            <AreaSpark
              size="card"
              tone={2}
              values={salesTrend}
              label={t('web.dashboard_period_sales')}
            />
          }
        />
        <div className="dash-mini">
          <KpiCard
            size="tile"
            label={t('web.db_new_sub')}
            icon="services"
            value={formatNumber(fresh)}
            chart={
              <AreaSpark
                values={kinds.map((c) => c?.NEW ?? null)}
                tone={2}
                label={t('web.db_new_sub')}
              />
            }
          />
          <KpiCard
            size="tile"
            label={t('web.dashboard_new_customers')}
            icon="users"
            value={formatNumber(s.newCustomers.current)}
            {...deltaIf(
              compare,
              BigInt(s.newCustomers.current),
              BigInt(s.newCustomers.previous),
              'up-good',
              undefined,
              data.period.comparisonIssue,
            )}
            chart={
              <AreaSpark
                values={countValues(s.newCustomerSeries.map((b) => b.value))}
                label={t('web.dashboard_new_customers')}
                tone={2}
              />
            }
          />
          <KpiCard
            size="tile"
            label={t('web.dashboard_renewals')}
            icon="refresh"
            value={formatNumber(s.renewals.current)}
            {...deltaIf(
              compare,
              BigInt(s.renewals.current),
              BigInt(s.renewals.previous),
              'up-good',
              undefined,
              data.period.comparisonIssue,
            )}
            chart={
              <AreaSpark
                values={s.salesByKind.map((b) => (b.counts === null ? null : b.counts.RENEWAL))}
                label={t('web.dashboard_renewals')}
                tone={2}
              />
            }
          />
          {/* Up is BAD here; the card is outlined only while there is something to look at. */}
          <KpiCard
            size="tile"
            label={t('web.dashboard_failed_payments')}
            icon="alert"
            value={formatNumber(failed.current)}
            {...(failed.current > 0 ? { tone: 'alert' as const } : {})}
            {...deltaIf(
              compare,
              BigInt(failed.current),
              BigInt(failed.previous),
              'up-bad',
              undefined,
              data.period.comparisonIssue,
            )}
          />
        </div>
      </div>
    </StateSwitch>
  );
}

// ---------------------------------------------------------------------------
// Operational KPIs
// ---------------------------------------------------------------------------

const HEALTH_LABELS: Readonly<Record<string, WebKey>> = {
  HEALTHY: 'web.health_healthy',
  DEGRADED: 'web.health_degraded',
  UNREACHABLE: 'web.health_unreachable',
  AUTH_FAILED: 'web.health_auth_failed',
  DISABLED: 'web.health_disabled',
  UNCHECKED: 'web.health_unchecked',
};

export const HEALTH_TONES: Readonly<Record<string, Tone>> = {
  HEALTHY: 'ok',
  DEGRADED: 'warn',
  UNREACHABLE: 'danger',
  AUTH_FAILED: 'danger',
  DISABLED: 'neutral',
  UNCHECKED: 'neutral',
};

/** The health states named under the fleet figure: a probe said something is wrong. */
const TROUBLED_HEALTH: readonly string[] = ['DEGRADED', 'UNREACHABLE', 'AUTH_FAILED'];

function OperationsKpis({
  query,
  data,
  asked,
  summary,
}: {
  query: QueryView;
  data: DashboardOperationsResponse | undefined;
  /** Whether this viewer's operations were asked for at all. */
  asked: boolean;
  summary: DashboardSummaryResponse | undefined;
}) {
  if (asked && data === undefined && queryState(query) === 'loading') {
    // Match the height of the live cards instead of reserving six table rows.
    return (
      <div key="pending" className="card dash-pending-ops" aria-hidden="true">
        <Skeleton rows={2} />
      </div>
    );
  }
  if (asked && data === undefined) {
    return (
      <Card title={t('web.dashboard_operations')}>
        <StateSwitch query={query}>{null}</StateSwitch>
      </Card>
    );
  }
  const expiring = data?.expiring ?? null;
  const fleet = data?.panels ?? null;
  const provisioning = data?.provisioning ?? null;
  if (expiring === null && fleet === null && provisioning === null && summary === undefined) {
    return null;
  }
  const troubled = (fleet?.health ?? []).filter(
    (row) => row.count > 0 && TROUBLED_HEALTH.includes(row.state),
  );
  const healthy = fleet?.health.find((row) => row.state === 'HEALTHY')?.count ?? 0;
  const unchecked = fleet?.health.find((row) => row.state === 'UNCHECKED')?.count ?? 0;
  const down = troubled.some((row) => row.state !== 'DEGRADED');
  const needsReview =
    provisioning === null ? 0 : provisioning.unknown + provisioning.unreconciledServices;
  const cards = [expiring, fleet, provisioning, summary ?? null].filter((x) => x !== null).length;
  return (
    <div className={`dash-ops n${cards}`}>
      {expiring !== null && (
        <KpiCard
          size="card"
          label={`${t('web.dashboard_expiring')} (${formatNumber(expiring.withinDays)} ${t('web.dashboard_days')})`}
          icon="clock"
          value={formatNumber(expiring.count)}
          meta={t('web.dashboard_expiring_hint')}
        />
      )}
      {fleet !== null && (
        <KpiCard
          size="card"
          label={t('web.dashboard_active_panels')}
          icon="panels"
          // Healthy, not merely enabled: a panel can be active and unreachable, or never probed.
          value={formatNumber(healthy)}
          unit={t('web.dashboard_panels_healthy_of').replace('{n}', formatNumber(fleet.active))}
          {...(down
            ? { tone: 'alert' as const }
            : troubled.length > 0
              ? { tone: 'warn' as const }
              : {})}
          meta={
            troubled.length === 0 && unchecked === 0 ? (
              t('web.dashboard_panels_ok')
            ) : (
              <span>
                {[
                  ...troubled,
                  ...(unchecked > 0 ? [{ state: 'UNCHECKED' as const, count: unchecked }] : []),
                ].map((row, index) => (
                  <span key={row.state}>
                    {index > 0 && ' · '}
                    <Num value={row.count} />{' '}
                    {t(HEALTH_LABELS[row.state] ?? 'web.health_unchecked')}
                  </span>
                ))}
              </span>
            )
          }
        />
      )}
      {provisioning !== null && (
        <KpiCard
          size="card"
          label={t('web.dashboard_queue')}
          icon="layers"
          value={formatNumber(provisioning.queued)}
          unit={t('web.dashboard_queue_waiting')}
          {...(needsReview > 0 ? { tone: 'warn' as const } : {})}
          meta={
            needsReview === 0 ? (
              t('web.dashboard_queue_clear')
            ) : (
              <span>
                <Num value={provisioning.unknown} /> {t('web.dashboard_queue_unknown')} ·{' '}
                <Num value={provisioning.unreconciledServices} />{' '}
                {t('web.dashboard_queue_unreconciled')}
              </span>
            )
          }
        />
      )}
      {summary !== undefined && (
        <KpiCard
          size="card"
          label={t('web.dashboard_active_services')}
          icon="services"
          value={formatNumber(summary.activeServices)}
          meta={t('web.dashboard_now')}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Charts (owner)
// ---------------------------------------------------------------------------

/** Whether a series holds nothing but zeros and gaps: no figure was recorded in the period. */
function nothingRecorded(values: readonly (string | number | null)[]): boolean {
  return values.every((value) => value === null || Number(value) === 0);
}

/** The demo's chart empty state (`web.chart_empty`), with what was not recorded as its hint. */
function ChartNothing({ hint }: { hint?: string }) {
  return (
    <Empty
      title={t('web.chart_empty')}
      {...(hint === undefined ? {} : { hint })}
      icon="reports"
      variant="compact"
    />
  );
}

function RevenueChart({ data, compare }: { data: DashboardSummaryResponse; compare: boolean }) {
  const currency = data.currency;
  const issue = data.period.comparisonIssue;
  const showPrevious = compare && issue === undefined;
  const series = data.selected.revenueSeries;
  const title = t(REVENUE_TITLES[data.period.granularity]);
  const current = t('web.dashboard_this_period');
  const previous = t('web.dashboard_previous_period');
  const total = moneyRow(data.selected.revenue, currency);
  const box = useBoxWidth(760);
  const empty =
    nothingRecorded(series.current.map((b) => b.value)) &&
    (!showPrevious || nothingRecorded(series.previous.map((b) => b.value)));
  return (
    <ChartCard
      className="dash-revenue"
      title={title}
      hint={
        <>
          {t('web.dashboard_period_total')}{' '}
          <Money value={{ amountMinor: total.current, currency }} />
          {compare && issue !== undefined && <> · {t(REPORT_COMPARISON_LABELS[issue])}</>}
        </>
      }
      legend={
        <Legend
          items={[
            { label: current, tone: 1 },
            ...(showPrevious ? [{ label: previous, dashed: true }] : []),
          ]}
        />
      }
    >
      <div ref={box.ref} className="dash-chart-box">
        {empty ? (
          <ChartNothing />
        ) : (
          <LineChart
            gradient
            tight
            axisFormat={compactAxis}
            width={box.width}
            height={box.width < 560 ? 220 : 250}
            labels={series.current.map((bucket) => axisLabel(bucket.label))}
            caption={`${title} — ${currencyLabel(currency)}`}
            format={(value) => chartMoneyText(value, currency)}
            series={[
              {
                name: current,
                tone: 1,
                values: series.current.map((b) => chartMoneyValue(b.value, currency)),
                texts: chartMoneyTexts(
                  series.current.map((b) => b.value),
                  currency,
                ),
              },
              ...(showPrevious
                ? [
                    {
                      name: previous,
                      dashed: true,
                      values: series.previous.map((b) => chartMoneyValue(b.value, currency)),
                      texts: chartMoneyTexts(
                        series.previous.map((b) => b.value),
                        currency,
                      ),
                    },
                  ]
                : []),
            ]}
          />
        )}
      </div>
      <p className="faint small">
        {t('web.dashboard_amounts_in')} {currencyLabel(currency)}
        {data.currencies.some((code) => code !== currency) && (
          <> · {t('web.report_trend_other_currencies')}</>
        )}
      </p>
    </ChartCard>
  );
}

const SALE_KINDS = ['NEW', 'RENEWAL', 'ADDON'] as const;

const KIND_LABELS: Readonly<Record<(typeof SALE_KINDS)[number], WebKey>> = {
  NEW: 'web.dashboard_kind_new',
  RENEWAL: 'web.dashboard_kind_renewal',
  ADDON: 'web.dashboard_kind_addon',
};

const KIND_TONES: Readonly<Record<(typeof SALE_KINDS)[number], SeriesTone>> = {
  NEW: 1,
  RENEWAL: 2,
  ADDON: 4,
};

function SalesByKindChart({ data }: { data: DashboardSummaryResponse }) {
  const buckets = data.selected.salesByKind;
  const box = useBoxWidth(360);
  const empty = buckets.every(
    (bucket) => bucket.counts === null || SALE_KINDS.every((kind) => bucket.counts?.[kind] === 0),
  );
  return (
    <ChartCard
      className="dash-orders"
      title={t('web.dashboard_orders_chart')}
      hint={t('web.dashboard_orders_chart_hint')}
      legend={
        <Legend
          items={SALE_KINDS.map((kind) => ({
            label: t(KIND_LABELS[kind]),
            tone: KIND_TONES[kind],
          }))}
        />
      }
    >
      <div ref={box.ref} className="dash-chart-box">
        {empty ? (
          <ChartNothing />
        ) : (
          <BarChart
            stacked
            tight
            width={box.width}
            height={250}
            ticks={[0, 0.25, 0.5, 0.75, 1]}
            labels={buckets.map((bucket) => axisLabel(bucket.label))}
            caption={t('web.dashboard_orders_chart')}
            series={SALE_KINDS.map((kind) => ({
              name: t(KIND_LABELS[kind]),
              tone: KIND_TONES[kind],
              values: buckets.map((bucket) =>
                bucket.counts === null ? null : bucket.counts[kind],
              ),
            }))}
          />
        )}
      </div>
    </ChartCard>
  );
}

// ---------------------------------------------------------------------------
// Secondary business cards (owner)
// ---------------------------------------------------------------------------

const METHOD_LABELS: Readonly<Record<PaymentMethod, WebKey>> = {
  WALLET: 'web.payment_method_wallet',
  MANUAL_TRANSFER: 'web.payment_method_manual',
  GATEWAY: 'web.payment_method_gateway',
};

const METHOD_TONES: Readonly<Record<PaymentMethod, SeriesTone>> = {
  WALLET: 2,
  MANUAL_TRANSFER: 3,
  GATEWAY: 1,
};

function PaymentMethods({
  query,
  data,
}: {
  query: QueryView;
  data: DashboardSummaryResponse | undefined;
}) {
  const confirmed = (data?.selected.paymentMethods ?? []).filter((row) => row.confirmed > 0);
  return (
    <Card title={t('web.dashboard_methods')} hint={t('web.dashboard_methods_hint')}>
      <StateSwitch
        query={query}
        isEmpty={confirmed.length === 0}
        empty={<ChartNothing hint={t('web.dashboard_methods_empty')} />}
      >
        <Donut
          shares={false}
          caption={t('web.dashboard_methods')}
          slices={confirmed.map((row) => ({
            key: row.method,
            label: t(METHOD_LABELS[row.method]),
            value: row.confirmed,
            tone: METHOD_TONES[row.method],
          }))}
        />
        <KV
          items={confirmed.map((row) => [
            t(METHOD_LABELS[row.method]),
            <span key={row.method} className="dash-amounts">
              {row.confirmedAmount.map((amount) => (
                <Money
                  key={amount.currency}
                  value={{ amountMinor: amount.amount, currency: amount.currency }}
                />
              ))}
            </span>,
          ])}
        />
      </StateSwitch>
    </Card>
  );
}

const RANKING_LABELS: Readonly<Record<ReportProductRanking, WebKey>> = {
  COUNT: 'web.report_rank_by_count',
  REVENUE: 'web.report_rank_by_revenue',
};

/** The reports' own ranking, at their five-minute cadence, with the full list one click away. */
function TopProducts({ selection }: { selection: ReportRangeSelection }) {
  const [by, setBy] = useState<ReportProductRanking>('REVENUE');
  const products = useQuery({
    queryKey: ['reports', 'products', selection, by, 1, TOP_PRODUCTS_SHOWN],
    queryFn: ({ signal }) =>
      fetchReportProducts(selection, { by, limit: TOP_PRODUCTS_SHOWN, page: 1 }, signal),
    refetchInterval: pollUnlessFinal(BUSINESS_REFRESH_MS),
  });
  const onLink = useLinkHandler();
  const rows = products.data?.rows ?? [];
  const columns: Column<(typeof rows)[number]>[] = [
    {
      key: 'title',
      header: t('web.dashboard_col_product'),
      render: (r) => (
        <span dir="auto">
          <Num value={r.rank} />. {r.title}
        </span>
      ),
      wrap: true,
    },
    {
      key: 'orders',
      header: t('web.dashboard_col_orders'),
      render: (r) => <Num value={r.orders} />,
      align: 'end',
    },
    {
      key: 'revenue',
      header: t('web.report_col_revenue'),
      render: (r) => <Money value={{ amountMinor: r.revenue, currency: r.currency }} />,
      align: 'end',
    },
  ];
  return (
    <Card
      className="dash-top"
      title={t('web.dashboard_top_products')}
      actions={
        <a className="btn sm" href="/reports?tab=products" onClick={onLink}>
          {t('web.report_view_all')}
        </a>
      }
    >
      <Pills
        value={by}
        onChange={setBy}
        items={REPORT_PRODUCT_RANKINGS.map((r) => ({ id: r, label: t(RANKING_LABELS[r]) }))}
      />
      <StateSwitch
        query={products}
        isEmpty={rows.length === 0}
        empty={<ChartNothing hint={t('web.report_products_empty')} />}
      >
        <DataTable
          dense
          columns={columns}
          rows={rows}
          rowKey={(r) => `${r.productId}|${r.title}|${r.currency}`}
          caption={t('web.dashboard_top_products')}
        />
      </StateSwitch>
    </Card>
  );
}

/** One bordered figure in a card's grid of small tiles: its label, then the number. */
function MiniTile({ label, value }: { label: ReactNode; value: ReactNode }) {
  return (
    <div className="dash-tile">
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function FailureSummary({ selection }: { selection: ReportRangeSelection }) {
  const failures = useQuery({
    queryKey: ['reports', 'failures', selection],
    queryFn: ({ signal }) => fetchReportFailures(selection, signal),
    refetchInterval: pollUnlessFinal(BUSINESS_REFRESH_MS),
  });
  const data = failures.data;
  return (
    <Card title={t('web.report_failures_title')} hint={t('web.report_failures_hint')}>
      <StateSwitch query={failures}>
        {data !== undefined && (
          <dl className="dash-tiles">
            <MiniTile
              label={t('web.report_failed_payments')}
              value={<Num value={data.payments.failed} />}
            />
            <MiniTile
              label={t('web.report_failed_provisioning')}
              value={<Num value={data.provisioning.failed + data.provisioning.abandoned} />}
            />
            <MiniTile
              label={t('web.report_failed_commercial')}
              value={
                <Num
                  value={data.commercialOperations.failed + data.commercialOperations.abandoned}
                />
              }
            />
            <MiniTile
              label={t('web.report_orders_refunded')}
              value={<Num value={data.ordersRefunded} />}
            />
            <MiniTile
              label={t('web.report_unknown_now')}
              value={<Num value={data.payments.unknownNow + data.operationsUnknownNow} />}
            />
          </dl>
        )}
      </StateSwitch>
    </Card>
  );
}

// Snapshots taken at different instants of the same business day are compatible.
// A change of timezone, calendar or either comparison window is not.
function calendarWindow(period: ReportPeriodResponse) {
  return JSON.stringify([
    period.timezone,
    period.calendar,
    period.current.start,
    period.current.end,
    period.previous.start,
    period.previous.end,
  ]);
}

/**
 * The report figures the dashboard summary deliberately does not carry. New
 * buyers and active customers are scans no window bounds, so they stay on
 * `/reports/summary/dashboard` and its five-minute cadence; the rest were on `main`'s
 * dashboard and stay reachable here. Movements are uncoloured — a report figure
 * has no business opinion.
 */
function OtherFigures({
  selection,
  compare,
  summary,
}: {
  selection: ReportRangeSelection;
  compare: boolean;
  summary: DashboardSummaryResponse | undefined;
}) {
  const report = useQuery({
    queryKey: ['reports', 'dashboard-extras', selection],
    queryFn: ({ signal }) => fetchDashboardExtras(selection, signal),
    refetchInterval: pollUnlessFinal(BUSINESS_REFRESH_MS),
  });
  const onLink = useLinkHandler();
  const snapshot = shownData(report, queryState(report), report.data);
  const windowKey = summary && calendarWindow(summary.period);
  const mismatch = snapshot && windowKey && calendarWindow(snapshot.period) !== windowKey;
  const data = mismatch ? undefined : snapshot;
  const retried = useRef<string | undefined>(undefined);
  const { refetch, isFetching } = report;
  useEffect(() => {
    if (
      !mismatch ||
      !windowKey ||
      isFetching ||
      !snapshot ||
      !summary ||
      snapshot.period.generatedAt > summary.period.generatedAt ||
      retried.current === windowKey
    )
      return;
    retried.current = windowKey;
    void refetch();
  }, [mismatch, windowKey, isFetching, snapshot, summary, refetch]);
  const selected = summary?.selected;
  const count = (value: { current: number; previous: number }): ReactNode => (
    <span className="dash-figure">
      <Num value={value.current} />
      {compare && (
        <span className="faint small num signed">
          {kpiDelta(BigInt(value.current), BigInt(value.previous), 'neutral').text}
        </span>
      )}
    </span>
  );
  const money = (rows: MoneyComparison): ReactNode =>
    rows.length === 0 ? (
      <Num value={0} />
    ) : (
      <span className="dash-amounts">
        {rows.map((row) => (
          <Money key={row.currency} value={{ amountMinor: row.current, currency: row.currency }} />
        ))}
      </span>
    );
  return (
    <Card
      title={t('web.dashboard_other_figures')}
      hint={
        data
          ? t('web.dashboard_other_figures_hint') +
            ' · ' +
            formatInstantIn(data.period.generatedAt, data.period.timezone, data.period.calendar)
          : t('web.dashboard_other_figures_hint')
      }
      actions={
        <a className="btn sm" href="/reports" onClick={onLink}>
          {t('web.report_open_reports')}
        </a>
      }
    >
      {summary && selected && (
        <>
          <p className="small muted">
            {t('web.dashboard_updated_at')}{' '}
            {formatInstantIn(
              summary.period.generatedAt,
              summary.period.timezone,
              summary.period.calendar,
            )}
          </p>
          <KV
            items={[
              [
                t('web.report_kpi_successful_orders'),
                selected.successfulOrders ? count(selected.successfulOrders) : '—',
              ],
              [t('web.dashboard_discount'), selected.discount ? money(selected.discount) : '—'],
            ]}
          />
        </>
      )}
      <StateSwitch query={report}>
        {mismatch && (
          <p role="status">
            {t(isFetching ? 'web.list_updating' : 'web.dashboard_period_changed')}
          </p>
        )}
        {data !== undefined && (
          <div className="dash-figures">
            <KV
              items={[
                [t('web.report_kpi_new_services'), count(data.newServices)],
                [t('web.dashboard_trial_services'), count(data.newTrialServices)],
                [t('web.dashboard_new_buyers'), count(data.newBuyers)],
              ]}
            />
            <KV
              items={[
                [t('web.dashboard_active_customers'), <Num key="a" value={data.activeCustomers} />],
                [t('web.report_kpi_topup'), money(data.walletTopup)],
                [t('web.dashboard_topup_count'), count(data.walletTopupCount)],
              ]}
            />
          </div>
        )}
      </StateSwitch>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Operational cards
// ---------------------------------------------------------------------------

/**
 * The fleet by health and by provider: exact server counts, every panel that is
 * not ARCHIVED counted once (`dashboard.md` §3). A section the server withheld —
 * the session's permission list can be a minute old — says so rather than
 * drawing an empty fleet.
 */
function FleetCard({
  query,
  data,
}: {
  query: QueryView;
  data: DashboardOperationsResponse | undefined;
}) {
  const onLink = useLinkHandler();
  const fleet = data?.panels ?? null;
  return (
    <Card
      title={t('web.dashboard_panel_distribution')}
      hint={t('web.dashboard_panel_distribution_hint')}
      actions={
        <a className="btn sm" href="/panels" onClick={onLink}>
          {t('web.nav_panels')}
        </a>
      }
    >
      <StateSwitch
        query={query}
        denied={data !== undefined && fleet === null}
        isEmpty={fleet !== null && fleet.total === 0}
        empty={<Empty title={t('web.dashboard_no_panels')} icon="panels" variant="compact" />}
      >
        {fleet !== null && (
          <>
            <ShareBar slices={healthSlices(fleet.health)} />
            <h3 className="dash-sub">{t('web.dashboard_by_provider')}</h3>
            <ShareBar slices={providerSlices(fleet.providers)} />
          </>
        )}
      </StateSwitch>
    </Card>
  );
}

/**
 * What actually wants an operator's attention (revision 3): management-scope
 * conditions still OPEN — never "everything not finished".
 */
function AttentionCard({
  query,
}: {
  query: {
    isPending: boolean;
    isError: boolean;
    refetch: () => unknown;
    // REQUIRED though it may be `undefined`, so a refusal is judged here as it is
    // everywhere else on the page.
    error: unknown;
    data:
      | {
          events: readonly {
            id: string;
            code: string;
            severity: string;
            message: string;
            /* The ORDERING column (`first_seen_at DESC`), which is the one drawn. */
            firstSeenAt: string;
          }[];
          /* Whether the server held more open conditions than this page. */
          nextCursor: object | null;
        }
      | undefined;
  };
}) {
  const onLink = useLinkHandler();
  const events = query.data?.events ?? [];
  // The SERVER's cursor, never a length comparison.
  const truncated = query.data?.nextCursor != null;

  return (
    <Card
      title={t('web.dashboard_attention')}
      hint={t('web.dashboard_attention_hint')}
      actions={
        <a className="btn sm" href="/notification-center?filter=open" onClick={onLink}>
          {t('web.nav_alerts')}
        </a>
      }
    >
      <StateSwitch
        query={query}
        isEmpty={events.length === 0}
        empty={
          <Empty
            title={t('web.dashboard_nothing_to_do')}
            hint={t('web.dashboard_nothing_to_do_hint')}
            icon="check"
            variant="compact"
          />
        }
      >
        <ul className="side-list">
          {events.slice(0, ATTENTION_SHOWN).map((event) => (
            <li key={event.id}>
              <Badge tone={severityTone(event.severity)}>
                {/* Persian when the severity is known; an unknown one stays as sent. */}
                {(SEVERITY_LABELS as Readonly<Record<string, WebKey | undefined>>)[
                  event.severity
                ] === undefined ? (
                  <Ltr>{event.severity}</Ltr>
                ) : (
                  t((SEVERITY_LABELS as Readonly<Record<string, WebKey>>)[event.severity]!)
                )}
              </Badge>
              {/*
                W6: the code's Persian name. The event's own message names WHICH panel or
                payment it is about, so it stays — under the technical-details disclosure.
              */}
              <span className="grow" title={event.code}>
                {opsCodeLabel(event.code)}
                <TechnicalDetails lines={[event.message]} />
              </span>
              {/* FIRST seen: the column the list is ordered by, labelled as such. */}
              <span className="faint small nowrap" title={t('web.first_seen')}>
                {formatTimestamp(event.firstSeenAt)}
              </span>
            </li>
          ))}
        </ul>
        {(events.length > ATTENTION_SHOWN || truncated) && (
          // How many were not drawn; when the page was full the number is a FLOOR,
          // and it counts the cursor — the server proving one more exists.
          <p className="faint small">
            {truncated
              ? t('web.dashboard_more_conditions_partial')
              : t('web.dashboard_more_conditions')}{' '}
            <Num value={Math.max(events.length - ATTENTION_SHOWN, 0) + (truncated ? 1 : 0)} />
          </p>
        )}
      </StateSwitch>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Aggregation
// ---------------------------------------------------------------------------

/**
 * The fleet by health state, biggest share first, from the server's exact counts.
 * Exported so a test can assert the claim rather than the pixels.
 */
export function healthSlices(
  health: readonly { state: string; count: number }[],
): DistributionSlice[] {
  return health
    .filter((row) => row.count > 0)
    .map((row) => ({
      key: row.state,
      label: t(HEALTH_LABELS[row.state] ?? 'web.health_unchecked'),
      count: row.count,
      tone: HEALTH_TONES[row.state] ?? 'neutral',
    }))
    .sort((a, b) => b.count - a.count);
}

/** The fleet by provider. One row per PANEL, whatever it serves (revision 2). */
export function providerSlices(
  providers: readonly { providerType: string; providerName: string; count: number }[],
): DistributionSlice[] {
  return providers
    .filter((row) => row.count > 0)
    .map((row) => ({
      key: row.providerType,
      label: row.providerName,
      count: row.count,
      tone: 'info' as Tone,
    }))
    .sort((a, b) => b.count - a.count);
}

export function severityTone(severity: string): Tone {
  if (severity === 'CRITICAL' || severity === 'ERROR') return 'danger';
  if (severity === 'WARN') return 'warn';
  return 'neutral';
}
