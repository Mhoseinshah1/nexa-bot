import { staleAfterError } from '../view-state';
import { titleText } from '../digits';
import { useState } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import {
  CURRENCY_CODES,
  FINANCIAL_GRANULARITIES,
  type BusinessDomain,
  type CurrencyCode,
  type CustomerPurchasesPage,
  type CustomerPurchasesReport,
  type FinancialGranularity,
} from '@nexa/contracts';
import { fetchCustomerPurchases, fetchCustomerPurchasesReport } from '../api/client';
import { currencyLabel, formatDate, formatMoneyText, formatNumber } from '../format';
import { axisLabel } from '../dashboard-view';
import { t } from '../i18n/web.fa';
import { rangeFromRoute, rangeIsComplete } from '../report-view';
import { setQueries, useLinkHandler, type Route } from '../router';
import {
  Banner,
  BarChart,
  Button,
  Card,
  ChartCard,
  DataTable,
  Donut,
  Empty,
  FittedChart,
  Legend,
  LineChart,
  Money,
  Num,
  PageHead,
  Pills,
  Select,
  StateSwitch,
  Tabs,
  compactAxis,
  type Column,
} from '../ui/kit';
import { CodeText } from '../ui/record-ref';
import { KpiRow, QuickFilters } from '../ui/redesign';
import { fill } from './bot-buttons/canvas';
import { SubscriptionList } from './digital-subscriptions';
import { GRANULARITY_LABELS } from './profit';
import { ReportTools } from './report-tools';

/** Purchases of both sections together: one customer's, and every customer's over a period. */

const PANEL = 'users-view';
const oneOf = <T extends string>(values: readonly T[], raw: string | null): T | undefined =>
  values.find((value) => value === raw);
const orderPath = (section: BusinessDomain, id: string) =>
  `${section === 'DIGITAL' ? '/virtual-services/orders' : '/orders'}/${encodeURIComponent(id)}`;
const sum = (values: readonly string[]) => values.reduce((all, one) => all + BigInt(one), 0n);

/** `/users` has two views for whoever may read the shop's figures: the list, and what was bought. */
export function UsersViews({ route, value }: { route: Route; value: 'list' | 'purchases' }) {
  return (
    <Tabs
      label={t('web.cp_view')}
      panelId={PANEL}
      value={value}
      onChange={(next) => setQueries(route, [['view', next === 'list' ? null : next]])}
      items={[
        { id: 'list', label: t('web.users_view_list') },
        { id: 'purchases', label: t('web.users_view_purchases') },
      ]}
    />
  );
}

/** `/users?view=purchases`. */
export function CustomerPurchasesOverview({ route }: { route: Route }) {
  const selection = rangeFromRoute(route, 'LAST_30_DAYS');
  const granularity = oneOf(FINANCIAL_GRANULARITIES, route.query.get('granularity'));
  const currency = oneOf(CURRENCY_CODES, route.query.get('currency'));
  const query = useQuery({
    queryKey: ['reports', 'customer-purchases', selection, granularity ?? '', currency ?? ''],
    queryFn: ({ signal }) =>
      fetchCustomerPurchasesReport(selection, { granularity, currency }, signal),
    enabled: rangeIsComplete(selection),
  });
  const data = query.data;
  return (
    <>
      <PageHead title={t('web.users_title')} />
      <UsersViews route={route} value="purchases" />
      <div
        id={PANEL}
        role="tabpanel"
        aria-label={t('web.users_view_purchases')}
        className="cp-page"
      >
        <ReportTools
          route={route}
          selection={selection}
          compare={false}
          defaultRange="LAST_30_DAYS"
        />
        {query.isFetching && <span role="status">{t('web.list_updating')}</span>}
        <StateSwitch
          query={query}
          isEmpty={data !== undefined && data.orders === 0 && data.currencies.length === 0}
          empty={<Empty title={t('web.cp_empty')} hint={t('web.cp_empty_hint')} icon="users" />}
        >
          {data !== undefined && (
            <Overview
              data={data}
              onGranularity={(next) => setQueries(route, [['granularity', next]])}
              onCurrency={(next) => setQueries(route, [['currency', next]])}
            />
          )}
        </StateSwitch>
      </div>
    </>
  );
}

function Overview({
  data,
  onGranularity,
  onCurrency,
}: {
  data: CustomerPurchasesReport;
  onGranularity: (next: FinancialGranularity) => void;
  onCurrency: (next: CurrencyCode) => void;
}) {
  const { buyers, currency } = data;
  const money = (minor: string) => <Money value={{ amountMinor: minor, currency }} />;
  const shown = data.buckets.flatMap((one) => (one.net === null ? [] : [{ ...one, net: one.net }]));
  const series = (['VPN', 'DIGITAL'] as const).map((section, index) => ({
    name: t(`web.profit_section_${section}`),
    tone: (index + 1) as 1 | 2,
    values: shown.map((one) => Number(one.net[section])),
    texts: shown.map((one) => formatMoneyText({ amountMinor: one.net[section], currency })),
  }));
  const chart = {
    caption: t('web.cp_trend'),
    labels: shown.map((one) => axisLabel(one.label)),
    series,
    height: 260,
    axisFormat: compactAxis,
  };
  // A column cannot stand below zero: a stretch where more was returned than sold is drawn as lines.
  const negative = series.some((one) => one.values.some((value) => value < 0));
  return (
    <>
      <Card
        title={t('web.cp_summary')}
        actions={
          data.currencies.some((one) => one !== currency) ? (
            <Select
              size="sm"
              aria-label={t('web.profit_currency')}
              value={currency}
              onChange={(event) => onCurrency(event.target.value as CurrencyCode)}
            >
              {[...new Set([currency, ...data.currencies])].map((one) => (
                <option key={one} value={one}>
                  {currencyLabel(one)}
                </option>
              ))}
            </Select>
          ) : undefined
        }
      >
        <KpiRow
          items={[
            { key: 'buyers', label: t('web.cp_buyers'), value: <Num value={buyers.total} /> },
            { key: 'both', label: t('web.cp_both'), value: <Num value={buyers.both} /> },
            { key: 'orders', label: t('web.cp_orders'), value: <Num value={data.orders} /> },
            { key: 'net', label: t('web.cp_net'), value: money(data.netMinor) },
            {
              key: 'average',
              label: t('web.cp_average_buyer'),
              value: data.averageMinor === null ? '—' : money(data.averageMinor),
            },
          ]}
        />
        <p className="muted small">{t('web.cp_net_note')}</p>
      </Card>
      <div className="cp-charts">
        <ChartCard
          title={t('web.cp_trend')}
          legend={<Legend items={series.map((one) => ({ label: one.name, tone: one.tone }))} />}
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
            {(width) =>
              negative ? (
                <LineChart {...chart} width={width} signed />
              ) : (
                <BarChart {...chart} width={width} stacked />
              )
            }
          </FittedChart>
        </ChartCard>
        <Card title={t('web.cp_kinds')} className="cp-kinds">
          <Donut
            caption={t('web.cp_kinds_caption')}
            center={formatNumber(buyers.total)}
            slices={[
              { key: 'v', label: t('web.cp_only_vpn'), value: buyers.vpnOnly, tone: 1 },
              { key: 'd', label: t('web.cp_only_digital'), value: buyers.digitalOnly, tone: 2 },
              { key: 'b', label: t('web.cp_kind_both'), value: buyers.both, tone: 3 },
            ]}
          />
        </Card>
      </div>
      {data.top.length > 0 && <Top rows={data.top} currency={currency} />}
    </>
  );
}

type TopRow = CustomerPurchasesReport['top'][number];

function Top({ rows, currency }: { rows: readonly TopRow[]; currency: CurrencyCode }) {
  const follow = useLinkHandler();
  const amount = (
    key: 'vpnMinor' | 'digitalMinor' | 'netMinor',
    header: string,
  ): Column<TopRow> => ({
    key,
    header,
    align: 'end',
    render: (row) => <Money value={{ amountMinor: row[key], currency }} />,
  });
  return (
    <Card title={t('web.cp_top')} tight>
      <DataTable
        caption={t('web.cp_top')}
        rows={rows}
        rowKey={(row) => row.customerId}
        columns={[
          {
            key: 'customer',
            header: t('web.cp_customer'),
            render: (row) => (
              <a
                className="strong"
                href={`/users/${encodeURIComponent(row.customerId)}?tab=purchases`}
                onClick={follow}
              >
                <bdi>
                  {row.name ?? (row.username === null ? t('web.cp_no_name') : `@${row.username}`)}
                </bdi>
              </a>
            ),
          },
          {
            key: 'orders',
            header: t('web.cp_orders'),
            align: 'end',
            render: (row) => <Num value={row.orders} />,
          },
          amount('vpnMinor', t('web.profit_section_VPN')),
          amount('digitalMinor', t('web.profit_section_DIGITAL')),
          amount('netMinor', t('web.cp_net')),
        ]}
      />
    </Card>
  );
}

/** Customer 360's purchases tab: both sections' purchases, and the digital subscriptions. */
export function CustomerPurchasesTab({
  customerId,
  mayManageSubscriptions,
}: {
  customerId: string;
  mayManageSubscriptions: boolean;
}) {
  const [section, setSection] = useState<'ALL' | BusinessDomain>('ALL');
  const query = useInfiniteQuery({
    queryKey: ['customer-purchases', customerId, section],
    queryFn: ({ pageParam, signal }) =>
      fetchCustomerPurchases(
        customerId,
        {
          section,
          ...(pageParam === null ? {} : { cursor: pageParam }),
        },
        signal,
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
  });
  const first = query.isSuccess ? query.data.pages[0] : undefined;
  const pages = query.isSuccess || staleAfterError(query) ? query.data?.pages : undefined;
  const rows = pages?.flatMap((one) => one.items) ?? [];
  const counted = (one: BusinessDomain) =>
    first?.totals.reduce((n, row) => n + (row.section === one ? row.orders : 0), 0) ?? 0;
  const readable = (['VPN', 'DIGITAL'] as const).filter(
    (one) => !(pages?.[0]?.withheld ?? []).includes(one),
  );
  return (
    <div className="cp-page">
      {pages?.[0]?.withheld.map((one) => (
        <Banner key={one} tone="info" slim>
          {t(`web.cp_withheld_${one}`)}
        </Banner>
      ))}
      {first !== undefined && <Totals totals={first.totals} />}
      {readable.length > 0 && (
        <Card title={t('web.cp_list')} hint={t('web.cp_list_hint')} tight>
          {pages && readable.length > 1 && (
            <div className="cp-filter">
              <QuickFilters
                label={t('web.profit_section')}
                value={section}
                onChange={setSection}
                items={[
                  {
                    key: 'ALL' as const,
                    label: t('web.all'),
                    ...(first && { count: counted('VPN') + counted('DIGITAL') }),
                  },
                  ...readable.map((one) => ({
                    key: one,
                    label: t(`web.profit_section_${one}`),
                    ...(first && { count: counted(one) }),
                  })),
                ]}
              />
            </div>
          )}
          {query.isFetching && <span role="status">{t('web.list_updating')}</span>}
          <StateSwitch
            query={query}
            isEmpty={rows.length === 0}
            empty={
              <Empty
                title={t(section === 'ALL' ? 'web.cp_none' : 'web.cp_none_section')}
                icon="orders"
              />
            }
          >
            <Purchases rows={rows} disabled={!query.isSuccess} />
          </StateSwitch>
          {query.isSuccess && query.hasNextPage && (
            <div className="cp-filter">
              <Button
                disabled={query.isFetchingNextPage}
                onClick={() => void query.fetchNextPage()}
              >
                {t('web.load_more')}
              </Button>
            </div>
          )}
        </Card>
      )}
      {first !== undefined && readable.includes('DIGITAL') && counted('DIGITAL') > 0 && (
        <Card title={t('web.cp_subscriptions')}>
          <SubscriptionList
            filters={{ customerId }}
            customerColumn={false}
            mayManage={mayManageSubscriptions}
          />
        </Card>
      )}
    </div>
  );
}

/** One row of figures for each currency: two currencies are never one sum. */
function Totals({ totals }: { totals: CustomerPurchasesPage['totals'] }) {
  const currencies = [...new Set(totals.map((row) => row.currency))];
  return currencies.map((currency) => {
    const rows = totals.filter((row) => row.currency === currency);
    const netOf = (of: typeof rows) =>
      sum(of.map((row) => row.paidMinor)) - sum(of.map((row) => row.refundedMinor));
    const net = netOf(rows);
    const orders = rows.reduce((n, row) => n + row.orders, 0);
    const money = (minor: bigint) => <Money value={{ amountMinor: String(minor), currency }} />;
    const last = rows
      .map((row) => row.lastAt)
      .sort()
      .at(-1);
    return (
      <Card
        key={currency}
        title={
          currencies.length === 1
            ? t('web.cp_summary')
            : fill(t('web.cp_summary_in'), { currency: currencyLabel(currency) })
        }
      >
        <KpiRow
          items={[
            { key: 'net', label: t('web.cp_net'), value: money(net) },
            ...rows.map((row) => ({
              key: row.section,
              label: t(`web.profit_section_${row.section}`),
              value: money(netOf([row])),
            })),
            { key: 'orders', label: t('web.cp_orders'), value: <Num value={orders} /> },
            {
              key: 'average',
              label: t('web.cp_average_order'),
              value: orders === 0 ? '—' : money(net / BigInt(orders)),
            },
            {
              key: 'last',
              label: t('web.cp_last'),
              value: last === undefined ? '—' : formatDate(last),
            },
          ]}
        />
        <p className="muted small">{t('web.cp_net_note')}</p>
      </Card>
    );
  });
}

type Purchase = CustomerPurchasesPage['items'][number];

function Purchases({ rows, disabled }: { rows: readonly Purchase[]; disabled: boolean }) {
  const follow = useLinkHandler();
  const columns: readonly Column<Purchase>[] = [
    {
      key: 'title',
      header: t('web.cp_item'),
      wrap: true,
      render: (row) => (
        <>
          {disabled ? (
            titleText(row.title)
          ) : (
            <a className="strong" href={orderPath(row.section, row.orderId)} onClick={follow}>
              {titleText(row.title)}
            </a>
          )}
          <span className="muted small">
            {' '}
            {t(`web.profit_section_${row.section}`)}
            {row.quantity > 1 &&
              ` · ${fill(t('web.cp_quantity'), { n: formatNumber(row.quantity) })}`}
          </span>
        </>
      ),
    },
    {
      key: 'code',
      header: t('web.record_code'),
      render: (row) => <CodeText code={row.code} />,
    },
    { key: 'at', header: t('web.cp_date'), render: (row) => formatDate(row.settledAt) },
    {
      key: 'paid',
      header: t('web.cp_paid'),
      align: 'end',
      render: (row) => <Money value={{ amountMinor: row.paidMinor, currency: row.currency }} />,
    },
    {
      key: 'refunded',
      header: t('web.cp_refunded'),
      align: 'end',
      render: (row) =>
        row.refundedMinor === '0' ? (
          '—'
        ) : (
          <Money value={{ amountMinor: row.refundedMinor, currency: row.currency }} />
        ),
    },
  ];
  return (
    <DataTable
      caption={t('web.cp_list')}
      rows={rows}
      rowKey={(row) => row.orderId}
      columns={columns}
    />
  );
}
