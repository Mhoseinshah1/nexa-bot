import { staleAfterError } from '../view-state';
import { persianDigits, titleText } from '../digits';
import { useScrollHold } from '../ui/scroll-hold';
import { useDeferredValue, useId, useState, type ReactNode } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CURRENCY_CODES,
  HISTORICAL_COST_KINDS,
  historicalCostInputSchema,
  type HistoricalCostKind,
  type HistoricalCostInput,
  type HistoricalCostHistory,
  EXPENSE_CATEGORIES,
  EXPENSE_SCOPES,
  FINANCIAL_GRANULARITIES,
  PROFIT_SECTIONS,
  type CurrencyCode,
  type Expense,
  type ExpenseCategory,
  type ExpenseScope,
  type FinancialGranularity,
  type ProfitLines,
  type ProfitMissingPage,
  type ProfitReport,
  type ProfitSection,
} from '@nexa/contracts';
import {
  ApiError,
  previewHistoricalCosts,
  fetchHistoricalCostHistory,
  applyHistoricalCosts,
  fetchExpenses,
  fetchOrdersWithoutCost,
  fetchProfit,
  recordCostObservation,
  recordExpense,
  voidExpense,
  type ReportRangeSelection,
} from '../api/client';
import {
  formatTrafficGbText,
  formatTimestamp,
  currencyLabel,
  formatDate,
  formatMoneyText,
  formatNumber,
  formatPercent,
} from '../format';
import { axisLabel } from '../dashboard-view';
import { t, type WebKey } from '../i18n/web.fa';
import { setQueries, useLinkHandler, type Route } from '../router';
import { formatInstantIn, rangeIsComplete } from '../report-view';
import { useSubmissionKey } from '../submission-key';
import {
  Badge,
  Banner,
  BarChart,
  Button,
  Card,
  ChartCard,
  DataTable,
  Donut,
  Empty,
  Field,
  FittedChart,
  Input,
  KV,
  Legend,
  LineChart,
  Money,
  Num,
  Pills,
  Progress,
  Select,
  StateSwitch,
  compactAxis,
  useToast,
  type Column,
  type Tone,
} from '../ui/kit';
import type { SeriesTone } from '../ui/charts';
import { DateField } from '../ui/date-field';
import { Drawer, Modal } from '../ui/overlays';
import { CodeText } from '../ui/record-ref';
import { AttentionStrip, KpiRow, QuickFilters } from '../ui/redesign';
import { ErrorRef } from '../ui/technical-details';
import { SearchField } from '../ui/search-field';
import { fill } from './bot-buttons/canvas';
import { minorOf } from './costs';
import { messageFor } from './settings';

const KEY = 'reports';
export const GRANULARITY_LABELS: Readonly<Record<FinancialGranularity, WebKey>> = {
  DAY: 'web.finance_daily',
  WEEK: 'web.profit_weekly',
  MONTH: 'web.finance_monthly',
};
const oneOf = <T extends string>(values: readonly T[], raw: string | null): T | undefined =>
  values.find((value) => value === raw);
const negated = (minor: string) =>
  minor === '0' ? minor : minor.startsWith('-') ? minor.slice(1) : `-${minor}`;
const ratio = (part: bigint, whole: bigint): string =>
  whole <= 0n ? '—' : formatPercent(Math.round(Number((part * 10_000n) / whole) / 10) / 10);

/** `/reports?tab=profit`. Every figure is the server's; the page draws and never adds. */
export function ProfitTab({
  route,
  selection,
  mayEdit,
  exports,
}: {
  route: Route;
  selection: ReportRangeSelection;
  /** The owner's, with the permission every setting takes. */
  mayEdit: boolean;
  exports: (granularity: FinancialGranularity | undefined) => ReactNode;
}) {
  const section = oneOf(PROFIT_SECTIONS, route.query.get('section')) ?? 'ALL';
  const granularity = oneOf(FINANCIAL_GRANULARITIES, route.query.get('granularity'));
  const currency = oneOf(CURRENCY_CODES, route.query.get('currency'));
  const scope = JSON.stringify([selection, section, currency]);
  const view = JSON.stringify([scope, granularity]);
  const position = useScrollHold('main', granularity, scope);
  const [history, setHistory] = useState(false);
  const [estimate, setEstimate] = useState<ProfitReport['period']['current'] | null>(null);
  const [missing, setMissing] = useState(false);
  const [adding, setAdding] = useState<CurrencyCode | null>(null);
  const [previousView, setPreviousView] = useState(view);
  if (previousView !== view) {
    setPreviousView(view);
    setMissing(false);
    setEstimate(null);
  }
  const query = useQuery({
    queryKey: [KEY, 'profit', selection, section, granularity ?? 'AUTO', currency ?? 'SALES'],
    queryFn: ({ signal }) => fetchProfit(selection, { section, granularity, currency }, signal),
    enabled: rangeIsComplete(selection),
  });
  const data =
    rangeIsComplete(selection) && (query.isSuccess || staleAfterError(query))
      ? query.data
      : undefined;
  const quiet =
    data !== undefined &&
    data.totals.orders === 0 &&
    data.totals.netRevenue === '0' &&
    data.totals.operatingProfit === '0' &&
    data.quality.missing === 0 &&
    (data.quality.trafficGiftsWithoutCost ?? 0) === 0 &&
    data.currencies.length <= 1;
  return (
    <div className="pl-page">
      <div className="pl-bar">
        <QuickFilters
          label={t('web.profit_section')}
          value={section}
          onChange={(next) => {
            position.release();
            setQueries(route, [['section', next === 'ALL' ? null : next]]);
          }}
          items={PROFIT_SECTIONS.map((key) => ({ key, label: t(`web.profit_section_${key}`) }))}
        />
        {data !== undefined && data.currencies.some((one) => one !== data.currency) && (
          <Select
            size="sm"
            aria-label={t('web.profit_currency')}
            value={data.currency}
            onChange={(event) => setQueries(route, [['currency', event.target.value]])}
          >
            {[...new Set([data.currency, ...data.currencies])].map((one) => (
              <option key={one} value={one}>
                {currencyLabel(one)}
              </option>
            ))}
          </Select>
        )}
        <span className="pl-bar-end">
          {mayEdit &&
            data &&
            (section === 'VPN' || section === 'ALL') &&
            query.isSuccess &&
            !query.isFetching &&
            rangeIsComplete(selection) && (
              <Button size="sm" onClick={() => setEstimate(data.period.current)}>
                {t('web.estimate_title')}
              </Button>
            )}
          {mayEdit && (section === 'VPN' || section === 'ALL') && (
            <Button size="sm" onClick={() => setHistory(true)}>
              {t('web.estimate_history')}
            </Button>
          )}
          {mayEdit && history && <EstimateHistory close={() => setHistory(false)} />}
          {mayEdit && estimate && (
            <EstimateCosts
              period={estimate}
              close={() => setEstimate(null)}
              current={
                query.isSuccess &&
                !query.isFetching &&
                data?.period.current.start === estimate.start &&
                data.period.current.end === estimate.end
              }
            />
          )}
          {query.isFetching && <span role="status">{t('web.list_updating')}</span>}
          {data && query.isSuccess && !query.isFetching && exports(data.granularity)}
          {mayEdit && data && query.isSuccess && !query.isFetching && (
            <Button
              size="sm"
              variant="primary"
              icon="plus"
              onClick={() => setAdding(data.currency)}
            >
              {t('web.expense_add')}
            </Button>
          )}
        </span>
      </div>
      {data && (
        <p className="muted small">
          {t('web.dashboard_updated_at')}{' '}
          {formatInstantIn(data.period.generatedAt, data.period.timezone, data.period.calendar)}
        </p>
      )}
      <StateSwitch
        query={query}
        isEmpty={quiet}
        empty={
          <Empty title={t('web.profit_empty')} hint={t('web.profit_empty_hint')} icon="reports" />
        }
      >
        {data === undefined ? null : (
          <Report
            data={data}
            onMissing={query.isSuccess && !query.isFetching ? () => setMissing(true) : undefined}
            onGranularity={(next) => {
              position.hold();
              setQueries(route, [['granularity', next]]);
            }}
          />
        )}
      </StateSwitch>
      {position.spacer}
      {missing && data !== undefined && (
        <MissingCosts
          selection={selection}
          section={section}
          currency={data.currency}
          mayEdit={mayEdit && query.isSuccess}
          onClose={() => setMissing(false)}
        />
      )}
      {adding !== null && <ExpenseForm currency={adding} onClose={() => setAdding(null)} />}
    </div>
  );
}

function Report({
  data,
  onMissing,
  onGranularity,
}: {
  data: ProfitReport;
  onMissing: (() => void) | undefined;
  onGranularity: (next: FinancialGranularity) => void;
}) {
  const { totals, quality, currency } = data;
  const m = (minor: string) => <Money value={{ amountMinor: minor, currency }} />;
  const text = (minor: string) => formatMoneyText({ amountMinor: minor, currency });
  const whole = data.section === 'ALL';
  const shown = data.buckets.filter((bucket) => bucket.lines !== null);
  const series = (key: keyof ProfitLines) => ({
    values: shown.map((bucket) => Number(bucket.lines?.[key] ?? 0)),
    texts: shown.map((bucket) => text(String(bucket.lines?.[key] ?? '0'))),
  });
  return (
    <>
      {quality.missing > 0 && (
        <AttentionStrip
          title={t('web.profit_missing_title')}
          items={[
            {
              key: 'missing',
              label: t('web.profit_missing'),
              count: quality.missing,
            },
          ]}
        >
          <span className="small">{t('web.profit_missing_note')}</span>
          <Button size="sm" disabled={!onMissing} onClick={onMissing}>
            {t('web.profit_missing_list')}
          </Button>
        </AttentionStrip>
      )}
      {(quality.ordersWithoutFee > 0 ||
        (quality.trafficGiftsWithoutCost ?? 0) > 0 ||
        (quality.ordersWithoutCompensationAmount ?? 0) > 0) && (
        <Banner tone="warn">{t('web.profit_partial_evidence')}</Banner>
      )}
      <Card title={t('web.profit_result')} className="pl-result">
        <KpiRow
          items={[
            { key: 'net', label: t('web.profit_net_revenue'), value: m(totals.netRevenue) },
            { key: 'cost', label: t('web.profit_direct_cost'), value: m(totals.directCost) },
            { key: 'gross', label: t('web.profit_gross'), value: m(totals.grossProfit) },
            { key: 'expenses', label: t('web.profit_expenses'), value: m(totals.expenses) },
            {
              key: 'operating',
              label: t(whole ? 'web.profit_operating' : 'web.profit_section_operating'),
              value: m(totals.operatingProfit),
            },
          ]}
        />
        {data.sharedCosts !== null && data.sharedCosts !== '0' && (
          <p className="muted small">
            {fill(t('web.profit_shared_note'), { amount: text(data.sharedCosts) })}
          </p>
        )}
      </Card>
      {shown.length > 1 && (
        <ChartCard
          title={t('web.profit_trend')}
          legend={
            <Legend
              items={[
                { label: t('web.profit_net_revenue'), tone: 1 },
                { label: t('web.profit_operating'), tone: 2 },
              ]}
            />
          }
          actions={
            <Pills
              value={data.granularity}
              onChange={onGranularity}
              items={FINANCIAL_GRANULARITIES.map((id) => ({
                id,
                label: t(GRANULARITY_LABELS[id]),
              }))}
            />
          }
        >
          <FittedChart>
            {(width) => (
              <LineChart
                caption={t('web.profit_trend')}
                labels={shown.map((bucket) => axisLabel(bucket.label))}
                width={width}
                height={250}
                gradient
                signed
                axisFormat={compactAxis}
                series={[
                  { name: t('web.profit_net_revenue'), tone: 1, ...series('netRevenue') },
                  { name: t('web.profit_operating'), tone: 2, ...series('operatingProfit') },
                ]}
              />
            )}
          </FittedChart>
        </ChartCard>
      )}
      <div className="pl-two">
        <Card title={t('web.profit_steps')}>
          <Steps totals={totals} whole={whole} money={m} />
        </Card>
        <div className="pl-side">
          <Quality data={data} money={m} />
          {data.sections.length > 0 && <Sections data={data} money={m} />}
          <CostSplit totals={totals} text={text} />
        </div>
      </div>
      <Products data={data} money={m} />
    </>
  );
}

type MoneyOf = (minor: string) => ReactNode;

/** From what was sold to what was left, one line per thing taken off. */
function Steps({ totals, whole, money }: { totals: ProfitLines; whole: boolean; money: MoneyOf }) {
  const rows: readonly (readonly [WebKey, string, 'plus' | 'minus' | 'sum', WebKey?])[] = [
    ['web.profit_listed', totals.listed, 'plus'],
    ['web.profit_discounts', totals.discounts, 'minus'],
    ['web.profit_refunds', totals.refunds, 'minus'],
    ['web.profit_net_revenue', totals.netRevenue, 'sum'],
    ['web.profit_without_cost', totals.revenueWithoutCost, 'minus'],
    ['web.profit_direct_cost', totals.directCost, 'minus'],
    ['web.profit_gross', totals.grossProfit, 'sum'],
    ['web.profit_fees', totals.gatewayFees, 'minus', 'web.profit_fees_hint'],
    ['web.profit_commission', totals.commission, 'minus'],
    ['web.profit_rewards', totals.rewards, 'minus'],
    ['web.profit_compensation', totals.compensation ?? '0', 'minus'],
    ['web.profit_traffic_gifts', totals.trafficGiftCost ?? '0', 'minus'],
    ['web.profit_expenses', totals.expenses, 'minus'],
    [
      whole ? 'web.profit_operating' : 'web.profit_section_operating',
      totals.operatingProfit,
      'sum',
    ],
  ];
  return (
    <table className="pl-steps">
      <caption className="visually-hidden">{t('web.profit_steps')}</caption>
      <tbody>
        {rows.map(([label, value, kind, hint]) => (
          <tr key={label} className={kind === 'sum' ? 'sum' : undefined}>
            <th scope="row">
              {t(label)}
              {hint !== undefined && <span className="muted small">{t(hint)}</span>}
            </th>
            <td>{money(kind === 'minus' ? negated(value) : value)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Quality({ data, money }: { data: ProfitReport; money: MoneyOf }) {
  const { quality, totals } = data;
  // Free trials are assessed for costs but excluded from commercial order counts.
  const assessed = quality.actual + quality.estimated + quality.missing;
  const rows: readonly (readonly [WebKey, number, Tone & ('ok' | 'info' | 'warn')])[] = [
    ['web.profit_quality_actual', quality.actual, 'ok'],
    ['web.profit_quality_estimated', quality.estimated, 'info'],
    ['web.profit_quality_missing', quality.missing, 'warn'],
  ];
  return (
    <Card title={t('web.profit_quality')}>
      <div className="pl-quality">
        {rows.map(([label, count, tone]) => (
          <div key={label}>
            <span>
              <Badge dot tone={tone}>
                {t(label)}
              </Badge>
              <span className="muted small">
                {fill(t('web.profit_quality_orders'), { n: formatNumber(count) })}
              </span>
              <b className="num">{ratio(BigInt(count), BigInt(assessed))}</b>
            </span>
            <Progress label={t(label)} value={count} max={Math.max(1, assessed)} tone={tone} />
          </div>
        ))}
      </div>
      <KV
        items={[
          [t('web.profit_estimated_cost'), money(quality.estimatedCost)],
          [t('web.profit_no_fee'), <Num key="fee" value={quality.ordersWithoutFee} />],
          [t('web.profit_customer_fees'), money(totals.gatewayCustomerFees ?? '0')],
          [t('web.profit_actual_fees'), money(totals.gatewayActualFees ?? '0')],
          [t('web.profit_estimated_fees'), money(totals.gatewayEstimatedFees ?? '0')],
          [
            t('web.profit_gifts_unknown'),
            <Num key="gifts" value={quality.trafficGiftsWithoutCost ?? 0} />,
          ],
          [
            t('web.profit_compensation_unknown'),
            <Num key="compensation" value={quality.ordersWithoutCompensationAmount ?? 0} />,
          ],
          ...(data.unclassifiedCredit === '0'
            ? []
            : ([[t('web.profit_unclassified'), money(data.unclassifiedCredit)]] as [
                string,
                ReactNode,
              ][])),
        ]}
      />
      <p className="muted small">{t('web.profit_wallet_note')}</p>
    </Card>
  );
}

/** What the costs were made of. A part that gave money back is no share of them. */
function CostSplit({ totals, text }: { totals: ProfitLines; text: (minor: string) => string }) {
  const slices = (
    [
      ['web.profit_direct_cost', totals.directCost],
      ['web.profit_expenses', totals.expenses],
      ['web.profit_fees', totals.gatewayFees],
      ['web.profit_commission', totals.commission],
      ['web.profit_rewards', totals.rewards],
    ] as const
  ).flatMap(([label, minor], index) =>
    BigInt(minor) > 0n
      ? [{ key: label, label: t(label), value: Number(minor), tone: (index + 1) as SeriesTone }]
      : [],
  );
  if (slices.length < 2) return null;
  return (
    <Card title={t('web.profit_cost_split')} className="pl-split">
      <Donut
        caption={t('web.profit_cost_split')}
        slices={slices}
        center=""
        format={(value) => text(String(value))}
      />
    </Card>
  );
}

function Sections({ data, money }: { data: ProfitReport; money: MoneyOf }) {
  return (
    <Card title={t('web.profit_sections')} tight>
      <DataTable
        caption={t('web.profit_sections')}
        rows={data.sections}
        rowKey={(row) => row.section}
        columns={[
          {
            key: 'section',
            header: t('web.profit_section'),
            render: (row) => <b>{t(`web.profit_section_${row.section}`)}</b>,
          },
          {
            key: 'orders',
            header: t('web.profit_orders'),
            align: 'end',
            render: (row) => <Num value={row.lines.orders} />,
          },
          {
            key: 'net',
            header: t('web.profit_net_revenue'),
            align: 'end',
            render: (row) => money(row.lines.netRevenue),
          },
          {
            key: 'profit',
            header: t('web.profit_section_operating'),
            align: 'end',
            render: (row) => <b>{money(row.lines.operatingProfit)}</b>,
          },
        ]}
      />
    </Card>
  );
}

type Group = ProfitReport['products'][number] | ProfitReport['categories'][number];

function Products({ data, money }: { data: ProfitReport; money: MoneyOf }) {
  const [by, setBy] = useState<'products' | 'categories' | 'audiences'>('products');
  // Let React commit the statement before constructing a large breakdown.
  // Defer readiness only, never a previous filter's financial data.
  const ready = useDeferredValue(true, false);
  const rows: readonly Group[] = data[by] ?? [];
  if (!ready && rows.length > 40) return <p role="status">{t('web.list_updating')}</p>;
  const labels = {
    products: 'web.profit_by_product',
    categories: 'web.profit_by_category',
    audiences: 'web.profit_by_audience',
  } as const;
  const columns: readonly Column<Group>[] = [
    {
      key: 'title',
      header: t(labels[by]),
      render: (row) => (
        <>
          <b>{row.title === null ? t('web.profit_no_category') : titleText(row.title)}</b>
          {data.section === 'ALL' && (
            <span className="muted small"> {t(`web.profit_section_${row.section}`)}</span>
          )}
        </>
      ),
      wrap: true,
    },
    {
      key: 'orders',
      header: t('web.profit_orders'),
      align: 'end',
      render: (row) => <Num value={row.lines.orders} />,
    },
    {
      key: 'net',
      header: t('web.profit_net_revenue'),
      align: 'end',
      render: (row) => money(row.lines.netRevenue),
    },
    {
      key: 'cost',
      header: t('web.profit_direct_cost'),
      align: 'end',
      render: (row) => money(row.lines.directCost),
    },
    {
      key: 'gross',
      header: t('web.profit_gross'),
      align: 'end',
      render: (row) => <b>{money(row.lines.grossProfit)}</b>,
    },
    {
      key: 'operating',
      header: t('web.profit_operating'),
      align: 'end',
      render: (row) => (
        <>
          {money(row.lines.operatingProfit)}
          {row.missing === 0 &&
            row.incompleteNet !== true &&
            BigInt(row.lines.operatingProfit) < 0n && (
              <Badge tone="danger">{t('web.profit_loss')}</Badge>
            )}
        </>
      ),
    },
    {
      key: 'margin',
      header: t('web.profit_margin'),
      align: 'end',
      // Of the revenue whose cost is known: the rest is in neither figure.
      render: (row) =>
        ratio(
          BigInt(row.lines.grossProfit),
          BigInt(row.lines.netRevenue) - BigInt(row.lines.revenueWithoutCost),
        ),
    },
    {
      key: 'quality',
      header: t('web.profit_cost_state'),
      render: (row) =>
        row.missing === 0 && row.incompleteNet === true ? (
          <Badge tone="warn">{t('web.profit_net_incomplete')}</Badge>
        ) : row.missing === 0 ? (
          <Badge tone="ok">{t('web.profit_cost_complete')}</Badge>
        ) : (
          <Badge tone="warn">
            {fill(t('web.profit_cost_missing_n'), { n: formatNumber(row.missing) })}
          </Badge>
        ),
    },
  ];
  if (rows.length === 0) return null;
  return (
    <Card
      title={t('web.profit_products')}
      tight
      actions={
        <Pills
          value={by}
          onChange={setBy}
          items={[
            { id: 'products', label: t('web.profit_by_product') },
            { id: 'categories', label: t('web.profit_by_category') },
            ...(data.audiences?.length
              ? [{ id: 'audiences' as const, label: t('web.profit_by_audience') }]
              : []),
          ]}
        />
      }
    >
      <DataTable
        stack
        caption={t('web.profit_products')}
        rows={rows}
        rowKey={(row) => row.key}
        columns={columns}
      />
    </Card>
  );
}

type MissingOrder = ProfitMissingPage['items'][number];

function MissingCosts({
  selection,
  section,
  currency,
  mayEdit,
  onClose,
}: {
  selection: ReportRangeSelection;
  section: ProfitSection;
  currency: CurrencyCode;
  mayEdit: boolean;
  onClose: () => void;
}) {
  const follow = useLinkHandler();
  const [chosen, setChosen] = useState<MissingOrder | null>(null);
  const page = useInfiniteQuery({
    queryKey: [KEY, 'profit-missing', selection, section, currency],
    queryFn: ({ pageParam, signal }) =>
      fetchOrdersWithoutCost(
        selection,
        { section, currency, cursor: pageParam ?? undefined },
        signal,
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
  });
  const rows = page.data?.pages.flatMap((one) => one.items) ?? [];
  const columns: readonly Column<MissingOrder>[] = [
    {
      key: 'order',
      header: t('web.dsub_order'),
      render: (row) => (
        <a
          href={
            row.section === 'DIGITAL'
              ? `/virtual-services/orders/${row.orderId}`
              : `/orders/${row.orderId}`
          }
          onClick={follow}
        >
          {row.code === null ? t('web.digital_payment_open_order') : <CodeText code={row.code} />}
        </a>
      ),
    },
    {
      key: 'title',
      header: t('web.dsub_product'),
      render: (row) =>
        row.purpose === 'TRIAL' ? (
          <>
            {titleText(row.title)} <Badge tone="neutral">{t('web.report_purpose_trial')}</Badge>
          </>
        ) : (
          row.title
        ),
      wrap: true,
    },
    {
      key: 'day',
      header: t('web.expense_day'),
      render: (row) => <bdi dir="ltr">{formatDate(row.settledAt)}</bdi>,
    },
    {
      key: 'paid',
      header: t('web.cost_paid'),
      align: 'end',
      render: (row) => <Money value={{ amountMinor: row.paidMinor, currency: row.currency }} />,
    },
    ...(mayEdit
      ? [
          {
            key: 'actions',
            header: t('web.rule_actions'),
            render: (row: MissingOrder) => (
              <Button
                disabled={!page.isSuccess || page.isFetching}
                size="sm"
                onClick={() => setChosen(row)}
              >
                {t('web.profit_state_cost')}
              </Button>
            ),
          },
        ]
      : []),
  ];
  return (
    <Drawer open wide title={t('web.profit_missing_list')} onClose={onClose}>
      <div className="stack">
        <p className="muted">{t('web.profit_missing_help')}</p>
        <StateSwitch
          query={page}
          isEmpty={rows.length === 0}
          empty={<Empty title={t('web.profit_missing_done')} icon="check" />}
        >
          <DataTable
            stack
            caption={t('web.profit_missing_list')}
            rows={rows}
            rowKey={(row) => row.orderId}
            columns={columns}
          />
        </StateSwitch>
        {page.hasNextPage && (
          <Button disabled={page.isFetchingNextPage} onClick={() => void page.fetchNextPage()}>
            {t('web.load_more')}
          </Button>
        )}
      </div>
      {mayEdit && chosen !== null && page.isSuccess && (
        <StateCost order={chosen} onClose={() => setChosen(null)} />
      )}
    </Drawer>
  );
}

const estimateLabels: Record<HistoricalCostKind, WebKey> = {
  SALES: 'web.estimate_sales',
  TIME: 'web.estimate_time',
  TRIAL: 'web.estimate_trial',
  GIFT: 'web.estimate_gift',
};

const historyKey = ['costs', 'estimate-history'] as const;
function EstimateHistory({ close }: { close: () => void }) {
  const page = useQuery({
    queryKey: historyKey,
    queryFn: ({ signal }) => fetchHistoricalCostHistory(signal),
  });
  const rows = page.data?.items ?? [];
  const columns: Column<HistoricalCostHistory['items'][number]>[] = [
    {
      key: 'kind',
      header: t('web.estimate_kind'),
      render: (row) => t(estimateLabels[row.kind]),
      wrap: true,
    },
    {
      key: 'date',
      header: t('web.estimate_recorded'),
      render: (row) => formatTimestamp(row.recordedAt),
    },
    { key: 'count', header: t('web.estimate_items'), render: (row) => formatNumber(row.count) },
    {
      key: 'volume',
      header: t('web.estimate_volume'),
      render: (row) => formatTrafficGbText(BigInt(row.trafficBytes)),
    },
    {
      key: 'rate',
      header: t('web.estimate_rate'),
      render: (row) => (row.kind === 'TIME' ? '—' : formatNumber(row.rateToman)),
    },
    {
      key: 'cost',
      header: t('web.estimate_total'),
      render: (row) => <Money value={{ amountMinor: row.costToman, currency: 'IRT' }} />,
    },
  ];
  return (
    <Drawer open wide title={t('web.estimate_history')} onClose={close}>
      <p className="muted small">{t('web.estimate_history_hint')}</p>
      <StateSwitch
        query={page}
        isEmpty={page.data !== undefined && !rows.length}
        empty={<Empty title={t('web.estimate_history_empty')} />}
      >
        <DataTable
          stack
          caption={t('web.estimate_history')}
          columns={columns}
          rows={rows}
          rowKey={(row) => row.id}
          detail={{
            label: t('web.estimate_window'),
            render: (row) => (
              <KV
                items={[
                  [
                    t('web.estimate_window'),
                    <bdi key="window" dir="ltr">
                      {formatTimestamp(row.start)} – {formatTimestamp(row.end)}
                    </bdi>,
                  ],
                  [
                    t('web.estimate_actor'),
                    <bdi key="admin" dir="ltr">
                      {row.recordedBy}
                    </bdi>,
                  ],
                ]}
              />
            ),
          }}
        />
      </StateSwitch>
    </Drawer>
  );
}

function EstimateCosts({
  period,
  current,
  close,
}: {
  current: boolean;
  period: ProfitReport['period']['current'];
  close: () => void;
}) {
  const [kind, setKind] = useState<HistoricalCostKind>('SALES');
  const kindId = useId();
  const [rate, setRate] = useState('0');
  const id = useId();
  const client = useQueryClient();
  const notify = useToast();
  const submission = useSubmissionKey();
  const input: HistoricalCostInput = {
    ...(kind === 'SALES' ? {} : { kind }),
    start: period.start,
    end: period.effectiveEnd,
    rateToman: kind === 'TIME' ? 0 : Number(minorOf(rate, 'IRT')),
  };
  const preview = useMutation({ mutationFn: previewHistoricalCosts });
  const save = useMutation({
    mutationFn: applyHistoricalCosts,
    onSuccess: () => {
      submission.settle();
      notify({ tone: 'ok', message: t('web.estimate_saved') });
      void client.invalidateQueries({ queryKey: historyKey });
      void client.invalidateQueries({ queryKey: [KEY] });
      void client.invalidateQueries({ queryKey: ['costs', 'order'] });
      close();
    },
    onError: (error) => {
      submission.settleOn(error);
      preview.reset();
    },
  });
  const result = preview.data;
  const apply = () => {
    if (!current || !result || !preview.variables) return;
    const command = {
      ...preview.variables,
      confirmed: true as const,
      fingerprint: result.fingerprint,
    };
    save.mutate({ ...command, idempotencyKey: submission.current(command) });
  };
  const busy = preview.isPending || save.isPending;
  return (
    <Modal
      open
      title={t('web.estimate_title')}
      onClose={() => {
        if (!busy) close();
      }}
      foot={
        result && result.count > 0 ? (
          <Button variant="primary" disabled={!current || busy} onClick={apply}>
            {t('web.estimate_apply')}
          </Button>
        ) : (
          <Button
            disabled={!current || busy || !historicalCostInputSchema.safeParse(input).success}
            onClick={() => {
              save.reset();
              preview.mutate(input);
            }}
          >
            {t('web.estimate_preview')}
          </Button>
        )
      }
    >
      <div className="stack">
        <p>
          {fill(t('web.estimate_range'), {
            start: persianDigits(period.startLocal),
            end: persianDigits(period.endLocalInclusive),
          })}
        </p>
        <p className="muted small">{t('web.estimate_note')}</p>
        <Field label={t('web.estimate_kind')} htmlFor={kindId}>
          <Select
            id={kindId}
            value={kind}
            disabled={busy}
            onChange={(event) => {
              const selected = HISTORICAL_COST_KINDS.find(
                (candidate) => candidate === event.target.value,
              );
              if (!selected) return;
              preview.reset();
              save.reset();
              setRate('0');
              setKind(selected);
            }}
          >
            {HISTORICAL_COST_KINDS.map((key) => (
              <option key={key} value={key}>
                {t(estimateLabels[key])}
              </option>
            ))}
          </Select>
        </Field>
        {kind === 'TIME' ? (
          <Banner tone="info">{t('web.estimate_zero')}</Banner>
        ) : (
          <Field
            label={t('web.estimate_rate')}
            hint={t('web.estimate_rate_hint')}
            htmlFor={id}
            required
          >
            <Input
              id={id}
              dir="ltr"
              inputMode="numeric"
              value={rate}
              disabled={busy}
              maxLength={10}
              onChange={(e) => {
                preview.reset();
                save.reset();
                setRate(e.target.value);
              }}
            />
          </Field>
        )}
        {result && (
          <div role="status">
            <p>
              {fill(t('web.estimate_count'), {
                count: formatNumber(result.count),
                volume: formatTrafficGbText(BigInt(result.trafficBytes)),
              })}
            </p>
            <p>
              {t('web.estimate_total')}{' '}
              <Money value={{ amountMinor: result.costToman, currency: 'IRT' }} />
            </p>
            {result.more && <Banner tone="warn">{t('web.estimate_more')}</Banner>}
          </div>
        )}
        {preview.isError && (
          <Banner tone="danger">
            {messageFor(preview.error)} <ErrorRef error={preview.error} />
          </Banner>
        )}
        {save.isError && (
          <Banner tone="danger">
            {t('web.estimate_refresh')} <ErrorRef error={save.error} />
          </Banner>
        )}
      </div>
    </Modal>
  );
}

/** The whole of one order's cost, stated from the owner's own books. */
function StateCost({ order, onClose }: { order: MissingOrder; onClose: () => void }) {
  const id = useId();
  const client = useQueryClient();
  const notify = useToast();
  const submission = useSubmissionKey();
  const [amount, setAmount] = useState('');
  const [reference, setReference] = useState('');
  const amountMinor = minorOf(amount, order.currency);
  const ready = amountMinor !== null && reference.trim() !== '';
  const save = useMutation({
    mutationFn: () => {
      const body = {
        component: order.section === 'DIGITAL' ? ('PROCUREMENT' as const) : ('PROVIDER' as const),
        amountMinor,
        currency: order.currency,
        evidence: 'STATEMENT' as const,
        reference: reference.trim(),
        observedAt: order.settledAt,
      };
      return recordCostObservation(order.orderId, {
        ...body,
        idempotencyKey: submission.current({ orderId: order.orderId, ...body }),
      });
    },
    onSuccess: () => {
      submission.settle();
      notify({ tone: 'ok', message: t('web.profit_state_cost_saved') });
      void client.invalidateQueries({ queryKey: ['costs', 'order', order.orderId] });
      void client.invalidateQueries({ queryKey: [KEY] });
      onClose();
    },
    onError: (error) => submission.settleOn(error),
  });
  return (
    <Modal
      open
      title={fill(t('web.profit_state_cost_of'), { code: order.code ?? order.title })}
      onClose={onClose}
      foot={
        <Button variant="primary" disabled={!ready || save.isPending} onClick={() => save.mutate()}>
          {t('web.save')}
        </Button>
      }
    >
      <div className="stack">
        <AmountField
          id={`${id}-amount`}
          label={t('web.profit_state_cost_amount')}
          value={amount}
          currency={order.currency}
          onChange={setAmount}
        />
        <Field label={t('web.profit_state_cost_reference')} htmlFor={`${id}-reference`} required>
          <Input
            id={`${id}-reference`}
            maxLength={200}
            value={reference}
            onChange={(event) => setReference(event.target.value)}
          />
        </Field>
        <p className="muted small">{t('web.profit_state_cost_partly')}</p>
        {save.isError && (
          <Banner tone="danger">
            {messageFor(save.error)} <ErrorRef error={save.error} />
          </Banner>
        )}
      </div>
    </Modal>
  );
}

function AmountField({
  id,
  label,
  value,
  currency,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  currency: CurrencyCode;
  onChange: (value: string) => void;
}) {
  const minor = minorOf(value, currency);
  return (
    <Field
      label={`${label} (${currencyLabel(currency)})`}
      htmlFor={id}
      required
      {...(minor === null ? {} : { hint: formatMoneyText({ amountMinor: minor, currency }) })}
    >
      <Input
        id={id}
        dir="ltr"
        inputMode="decimal"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </Field>
  );
}

// --- Running costs --------------------------------------------------------------

/** `/reports?tab=expenses` */
export function ExpensesTab({
  selection,
  mayEdit,
  exports,
}: {
  selection: ReportRangeSelection;
  mayEdit: boolean;
  exports: ReactNode;
}) {
  const [category, setCategory] = useState<ExpenseCategory | 'ALL'>('ALL');
  const [search, setSearch] = useState('');
  const [adding, setAdding] = useState(false);
  const [voiding, setVoiding] = useState<Expense | null>(null);
  const page = useInfiniteQuery({
    queryKey: [KEY, 'expenses', selection, category, search.trim()],
    queryFn: ({ pageParam, signal }) =>
      fetchExpenses(
        selection,
        {
          category: category === 'ALL' ? undefined : category,
          search: search.trim() === '' ? undefined : search.trim(),
          cursor: pageParam ?? undefined,
        },
        signal,
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    enabled: rangeIsComplete(selection),
  });
  const rows = page.data?.pages.flatMap((one) => one.items) ?? [];
  const totals = page.isSuccess ? (page.data.pages[0]?.totals ?? []) : [];
  const columns: readonly Column<Expense>[] = [
    {
      key: 'title',
      header: t('web.expense_name'),
      render: (row) => (
        <>
          <b>{titleText(row.title)}</b>
          <span className="muted small"> {t(`web.expense_cat_${row.category}`)}</span>
        </>
      ),
      wrap: true,
    },
    {
      key: 'day',
      header: t('web.expense_day'),
      render: (row) => <bdi dir="ltr">{formatDate(row.incurredAt)}</bdi>,
    },
    {
      key: 'scope',
      header: t('web.expense_scope'),
      render: (row) => t(`web.profit_section_${row.scope}`),
    },
    {
      key: 'amount',
      header: t('web.expense_amount'),
      align: 'end',
      render: (row) => <Money value={{ amountMinor: row.amountMinor, currency: row.currency }} />,
    },
    { key: 'by', header: t('web.expense_by'), render: (row) => row.recordedBy ?? '—' },
    {
      key: 'state',
      header: t('web.status'),
      render: (row) =>
        row.voided !== null ? (
          <Badge tone="neutral">
            {fill(t('web.expense_voided'), { reason: row.voided.reason })}
          </Badge>
        ) : mayEdit ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={!page.isSuccess || page.isFetching}
            onClick={() => setVoiding(row)}
          >
            {t('web.expense_void')}
          </Button>
        ) : (
          '—'
        ),
      wrap: true,
    },
  ];
  return (
    <div className="pl-page">
      <Card
        title={t('web.expense_title')}
        hint={t('web.expense_hint')}
        actions={
          <>
            {page.isSuccess && !page.isFetching && rangeIsComplete(selection) && exports}
            {mayEdit && page.isSuccess && !page.isFetching && rangeIsComplete(selection) && (
              <Button size="sm" variant="primary" icon="plus" onClick={() => setAdding(true)}>
                {t('web.expense_add')}
              </Button>
            )}
          </>
        }
      >
        <div className="stack">
          {totals.map((total) => {
            const [top] = total.byCategory;
            return (
              <KpiRow
                key={total.currency}
                items={[
                  {
                    key: 'total',
                    label: t('web.expense_total'),
                    value: (
                      <Money value={{ amountMinor: total.amountMinor, currency: total.currency }} />
                    ),
                  },
                  {
                    key: 'count',
                    label: t('web.expense_count'),
                    value: <Num value={total.count} />,
                  },
                  {
                    key: 'top',
                    label: t('web.expense_top'),
                    value: top === undefined ? '—' : t(`web.expense_cat_${top.category}`),
                  },
                ]}
              />
            );
          })}
          <QuickFilters
            label={t('web.expense_category')}
            value={category}
            onChange={setCategory}
            items={[
              { key: 'ALL' as const, label: t('web.all') },
              ...EXPENSE_CATEGORIES.map((key) => ({ key, label: t(`web.expense_cat_${key}`) })),
            ]}
          />
          <SearchField label={t('web.expense_search')} value={search} onChange={setSearch} />
          <StateSwitch
            query={page}
            isEmpty={rows.length === 0}
            empty={
              <Empty
                title={t('web.expense_empty')}
                hint={t('web.expense_empty_hint')}
                icon="inbox"
              />
            }
          >
            <DataTable
              stack
              caption={t('web.expense_title')}
              rows={rows}
              rowKey={(row) => row.id}
              columns={columns}
            />
          </StateSwitch>
          {page.hasNextPage && (
            <Button disabled={page.isFetchingNextPage} onClick={() => void page.fetchNextPage()}>
              {t('web.load_more')}
            </Button>
          )}
        </div>
      </Card>
      {totals
        .filter((total) => total.byCategory.length > 1)
        .map((total) => (
          <ChartCard key={total.currency} title={t('web.expense_by_category')}>
            <FittedChart>
              {(width) => (
                <BarChart
                  caption={t('web.expense_by_category')}
                  labels={total.byCategory.map((row) => t(`web.expense_cat_${row.category}`))}
                  width={width}
                  axisFormat={compactAxis}
                  series={[
                    {
                      name: t('web.profit_expenses'),
                      tone: 4,
                      values: total.byCategory.map((row) => Number(row.amountMinor)),
                      texts: total.byCategory.map((row) =>
                        formatMoneyText({ amountMinor: row.amountMinor, currency: total.currency }),
                      ),
                    },
                  ]}
                />
              )}
            </FittedChart>
          </ChartCard>
        ))}
      {adding && (
        <ExpenseForm currency={totals[0]?.currency ?? 'IRT'} onClose={() => setAdding(false)} />
      )}
      {voiding !== null && <VoidExpense row={voiding} onClose={() => setVoiding(null)} />}
    </div>
  );
}

function ExpenseForm({
  currency: initial,
  onClose,
}: {
  currency: CurrencyCode;
  onClose: () => void;
}) {
  const id = useId();
  const client = useQueryClient();
  const notify = useToast();
  const submission = useSubmissionKey();
  const [title, setTitle] = useState('');
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState<CurrencyCode>(initial);
  const [category, setCategory] = useState<ExpenseCategory>('INFRASTRUCTURE');
  const [scope, setScope] = useState<ExpenseScope>('SHARED');
  const [day, setDay] = useState('');
  const amountMinor = minorOf(amount, currency);
  const ready =
    title.trim().length >= 2 && amountMinor !== null && amountMinor !== '0' && day !== '';
  const save = useMutation({
    mutationFn: () => {
      const body = {
        title: title.trim(),
        category,
        scope,
        amountMinor: amountMinor ?? '0',
        currency,
        day,
      };
      return recordExpense({ ...body, idempotencyKey: submission.current(body) });
    },
    onSuccess: () => {
      submission.settle();
      notify({ tone: 'ok', message: t('web.expense_saved') });
      void client.invalidateQueries({ queryKey: [KEY] });
      onClose();
    },
    onError: (error) => submission.settleOn(error),
  });
  const refusedDay =
    save.error instanceof ApiError && save.error.details?.['reason'] === 'EXPENSE_DAY';
  return (
    <Modal
      open
      title={t('web.expense_add')}
      onClose={onClose}
      foot={
        <Button variant="primary" disabled={!ready || save.isPending} onClick={() => save.mutate()}>
          {t('web.save')}
        </Button>
      }
    >
      <div className="stack">
        <Field label={t('web.expense_name')} htmlFor={`${id}-title`} required>
          <Input
            id={`${id}-title`}
            maxLength={120}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
          />
        </Field>
        <div className="grid c2">
          <AmountField
            id={`${id}-amount`}
            label={t('web.expense_amount')}
            value={amount}
            currency={currency}
            onChange={setAmount}
          />
          <Choice
            label={t('web.cost_currency')}
            value={currency}
            onChange={setCurrency}
            items={CURRENCY_CODES.map((code) => [code, currencyLabel(code)] as const)}
          />
          <Field label={t('web.expense_day')} htmlFor={`${id}-day`} required>
            <DateField
              id={`${id}-day`}
              label={t('web.expense_day')}
              value={day}
              onChange={setDay}
              required
            />
          </Field>
          <Choice
            label={t('web.expense_category')}
            value={category}
            onChange={setCategory}
            items={EXPENSE_CATEGORIES.map((key) => [key, t(`web.expense_cat_${key}`)] as const)}
          />
          <Choice
            label={t('web.expense_scope')}
            value={scope}
            onChange={setScope}
            items={EXPENSE_SCOPES.map((key) => [key, t(`web.profit_section_${key}`)] as const)}
          />
        </div>
        {category === 'INFRASTRUCTURE' && (
          <Banner tone="warn" slim>
            {t('web.expense_double')}
          </Banner>
        )}
        {save.isError && (
          <Banner tone="danger">
            {refusedDay ? t('web.expense_day_refused') : messageFor(save.error)}{' '}
            <ErrorRef error={save.error} />
          </Banner>
        )}
      </div>
    </Modal>
  );
}

function Choice<T extends string>({
  label,
  value,
  items,
  onChange,
}: {
  label: string;
  value: T;
  items: readonly (readonly [T, string])[];
  onChange: (value: T) => void;
}) {
  const id = useId();
  return (
    <Field label={label} htmlFor={id}>
      <Select
        id={id}
        value={value}
        onChange={(event) => {
          const next = items.find(([key]) => key === event.target.value);
          if (next !== undefined) onChange(next[0]);
        }}
      >
        {items.map(([key, text]) => (
          <option key={key} value={key}>
            {text}
          </option>
        ))}
      </Select>
    </Field>
  );
}

function VoidExpense({ row, onClose }: { row: Expense; onClose: () => void }) {
  const id = useId();
  const client = useQueryClient();
  const notify = useToast();
  const submission = useSubmissionKey();
  const [reason, setReason] = useState('');
  const save = useMutation({
    mutationFn: () => {
      const body = { id: row.id, reason: reason.trim() };
      return voidExpense({ ...body, idempotencyKey: submission.current(body) });
    },
    onSuccess: () => {
      submission.settle();
      notify({ tone: 'ok', message: t('web.expense_void_done') });
      void client.invalidateQueries({ queryKey: [KEY] });
      onClose();
    },
    onError: (error) => submission.settleOn(error),
  });
  return (
    <Modal
      open
      danger
      title={t('web.expense_void')}
      onClose={onClose}
      foot={
        <Button
          variant="danger"
          disabled={reason.trim().length < 3 || save.isPending}
          onClick={() => save.mutate()}
        >
          {t('web.expense_void')}
        </Button>
      }
    >
      <div className="stack">
        <p>{fill(t('web.expense_void_question'), { title: row.title })}</p>
        <p className="muted small">{t('web.expense_void_help')}</p>
        <Field label={t('web.expense_void_reason')} htmlFor={id} required>
          <Input
            id={id}
            maxLength={300}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </Field>
        {save.isError && (
          <Banner tone="danger">
            {messageFor(save.error)} <ErrorRef error={save.error} />
          </Banner>
        )}
      </div>
    </Modal>
  );
}
