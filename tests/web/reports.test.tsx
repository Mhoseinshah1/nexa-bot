import { describe, expect, it, vi, afterEach } from 'vitest';
import type { ReactElement } from 'react';
import { onlineManager, useQuery } from '@tanstack/react-query';
import { ReportRefresh } from '../../apps/web/src/pages/report-tools';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import {
  OWNER_ROLE_KEY,
  reportFailuresResponseSchema,
  reportOrdersResponseSchema,
  reportProductsResponseSchema,
  reportReferralsResponseSchema,
  reportSummaryResponseSchema,
  reportTrendResponseSchema,
  PROVIDER_FAILURE_KINDS,
  CUSTOMER_PURCHASE_ROUTES,
  customerPurchasesReportSchema,
} from '@nexa/contracts';
import { NAV, navPermitted, resolve } from '../../apps/web/src/app';
import { DashboardPage } from '../../apps/web/src/pages/dashboard';
import { ReferralsPage } from '../../apps/web/src/pages/referrals';
import { ReportsPage, formatInstantIn } from '../../apps/web/src/pages/business';
import { TrendChart } from '../../apps/web/src/ui/trend-chart';
import {
  BUSINESS_REFRESH_MS,
  describeChange,
  formatBasisPoints,
  formatRate,
  isSuperAdmin,
  rangeFromRoute,
  failureKindKey,
} from '../../apps/web/src/report-view';
import { reportExportUrl } from '../../apps/web/src/api/client';
import { t } from '../../apps/web/src/i18n/web.fa';
import { renderPage, stubApi } from './harness';

/**
 * WP12 in the Web Admin (`docs/wp12-business-analytics-audit.md`).
 *
 * Fixtures go through the contract schemas the server writes with, so a shape the page
 * reads and the server does not send fails here. The business section is the owner's
 * only: every assertion that it is hidden is paired with one that nothing was fetched.
 */

const route = (query = '') => ({ path: '/', query: new URLSearchParams(query) });

const PERIOD = {
  range: 'TODAY',
  timezone: 'Asia/Tehran',
  calendar: 'jalali',
  granularity: 'HOUR',
  current: {
    start: '2026-09-24T20:30:00.000Z',
    end: '2026-09-25T20:30:00.000Z',
    effectiveEnd: '2026-09-25T08:30:00.000Z',
    startLocal: '1405/07/03',
    endLocalInclusive: '1405/07/03',
  },
  previous: {
    start: '2026-09-23T20:30:00.000Z',
    end: '2026-09-24T20:30:00.000Z',
    effectiveEnd: '2026-09-24T08:30:00.000Z',
    startLocal: '1405/07/02',
    endLocalInclusive: '1405/07/02',
  },
  lengthsDiffer: false,
  generatedAt: '2026-09-25T08:30:00.000Z',
};

const count = (current: number, previous: number) => ({ current, previous });
const irt = (current: string, previous: string) => [{ currency: 'IRT', current, previous }];

const SUMMARY = reportSummaryResponseSchema.parse({
  period: PERIOD,
  sales: count(6, 3),
  revenue: irt('177000', '0'),
  grossValue: irt('197000', '0'),
  discount: irt('20000', '0'),
  successfulOrders: count(7, 3),
  newUsers: count(2, 2),
  newBuyers: count(2, 1),
  newServices: count(2, 0),
  newTrialServices: count(1, 0),
  renewals: count(1, 0),
  walletTopupCount: count(1, 0),
  walletTopup: irt('60000', '30000'),
  activeServices: 3,
  activeCustomers: 3,
});

const bucket = (index: number, label: string, value: string | null) => ({
  index,
  start: new Date(Date.UTC(2026, 8, 24, 20, 30) + index * 3_600_000).toISOString(),
  end: new Date(Date.UTC(2026, 8, 24, 21, 30) + index * 3_600_000).toISOString(),
  label,
  value,
});

const TREND = reportTrendResponseSchema.parse({
  period: PERIOD,
  metric: 'REVENUE',
  currency: 'IRT',
  currencies: ['IRT'],
  current: [bucket(0, '00:00', '0'), bucket(1, '01:00', '80000'), bucket(2, '02:00', null)],
  previous: [bucket(0, '00:00', '5000'), bucket(1, '01:00', '7000'), bucket(2, '02:00', '0')],
});

const PRODUCTS = reportProductsResponseSchema.parse({
  period: PERIOD,
  by: 'REVENUE',
  page: 1,
  limit: 10,
  totalRows: 1,
  rows: [
    {
      rank: 1,
      productId: '019210ab-cdef-7012-8345-6789abcdef01',
      title: 'Plan A',
      categoryName: 'ویژه',
      categoryEmoji: null,
      productStatus: 'INACTIVE',
      orders: 2,
      quantity: 2,
      revenue: '110000',
      currency: 'IRT',
    },
  ],
});

const FAILURES = reportFailuresResponseSchema.parse({
  period: PERIOD,
  payments: { failed: 1, cancelled: 0, expired: 0, unknownNow: 0 },
  provisioning: { failed: 1, abandoned: 0 },
  commercialOperations: { failed: 0, abandoned: 0 },
  operationsUnknownNow: 0,
  byFailureKind: [{ failureKind: 'PROVIDER_ERROR', count: 1 }],
  ordersRefunded: 1,
});

const BUSINESS_ROUTES = [
  { url: '/reports/summary', body: SUMMARY },
  { url: '/reports/trend', body: TREND },
  { url: '/reports/products', body: PRODUCTS },
  { url: '/reports/failures', body: FAILURES },
  { url: '/system/readiness', body: { status: 'ok', dependencies: [] } },
];

afterEach(() => {
  vi.useRealTimers();
});

describe('who sees business reports', () => {
  it('is the owner holding reports.view, and nobody else', () => {
    expect(isSuperAdmin(['owner'], ['reports.view'])).toBe(true);
    // A finance role holds the permission and is not the owner.
    expect(isSuperAdmin(['finance'], ['reports.view', 'reports.export'])).toBe(false);
    // An owner whose permission was overridden away is refused like the server refuses.
    expect(isSuperAdmin(['owner'], [])).toBe(false);
  });

  it('draws the Reports link for the owner only', () => {
    const reports = NAV.find((entry) => entry.id === 'reports');
    if (reports === undefined) throw new Error('no reports nav entry');
    expect(navPermitted(reports, ['reports.view'], ['owner'])).toBe(true);
    expect(navPermitted(reports, ['reports.view'], ['finance'])).toBe(false);
  });

  it('keeps a non-owner dashboard free of business figures and business requests', async () => {
    const api = stubApi(BUSINESS_ROUTES);
    renderPage(<DashboardPage permissions={['reports.view']} route={route()} superAdmin={false} />);
    await screen.findByText('وضعیت سامانه');
    expect(screen.queryByText('گزارش کسب‌وکار')).toBeNull();
    expect(api.calls.some((call) => call.url.includes('/reports/'))).toBe(false);
  });

  it('answers /reports for a non-owner with the owner-only notice, and fetches nothing', async () => {
    const api = stubApi(BUSINESS_ROUTES);
    const resolved = resolve(
      { path: '/reports', query: new URLSearchParams() },
      ['reports.view'],
      ['finance'],
    );
    const view = renderPage(resolved.element as never);
    expect(
      await within(view.container).findByText('این گزارش فقط برای مالک است.'),
    ).toBeInTheDocument();
    expect(api.calls.some((call) => call.url.includes('/reports/'))).toBe(false);
  });
});

/*
 * The owner's dashboard itself — its KPIs, period control, charts and the three report
 * cards it keeps (top products, failures, the remaining summary figures) — is covered in
 * `dashboard.test.tsx`, beside the page it tests.
 */

describe('the report range and cadence', () => {
  it('does not announce success when the refresh is paused offline', async () => {
    const fetch = vi.fn(async () => 1);
    function ActiveReport() {
      useQuery({ queryKey: ['reports', 'profit'], queryFn: fetch });
      return <ReportRefresh tab="profit" />;
    }
    const view = renderPage(<ActiveReport />);
    const refresh = await screen.findByRole('button', { name: t('web.report_refresh') });
    try {
      onlineManager.setOnline(false);
      fireEvent.click(refresh);
      await screen.findByRole('button', { name: t('web.word_retry') });
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(screen.queryByText(t('web.report_refreshed'))).toBeNull();
    } finally {
      view.unmount();
      onlineManager.setOnline(true);
    }
  });

  it('joins a pending report read and allows only one manual refresh at a time', async () => {
    let finish!: () => void;
    const fetch = vi.fn(
      () =>
        new Promise<number>((resolve) => {
          finish = () => resolve(1);
        }),
    );
    function ActiveReport() {
      useQuery({ queryKey: ['reports', 'profit'], queryFn: fetch });
      return <ReportRefresh tab="profit" />;
    }
    const view = renderPage(<ActiveReport />);
    const busy = () => screen.getByRole('button', { name: t('web.report_refreshing') });
    await waitFor(() => expect(busy()).toBeDisabled());
    fireEvent.click(busy());
    expect(fetch).toHaveBeenCalledTimes(1);
    finish();
    fireEvent.click(await screen.findByRole('button', { name: t('web.report_refresh') }));
    expect(busy()).toBeDisabled();
    fireEvent.click(busy());
    expect(fetch).toHaveBeenCalledTimes(2);
    finish();
    await screen.findByRole('button', { name: t('web.report_refreshed') });
    view.unmount();
  });

  it('reads a range from the URL, and falls back on anything unknown', () => {
    expect(rangeFromRoute(route('range=LAST_7_DAYS'), 'TODAY')).toEqual({ range: 'LAST_7_DAYS' });
    expect(rangeFromRoute(route('range=nonsense'), 'TODAY')).toEqual({ range: 'TODAY' });
    expect(rangeFromRoute(route('range=CUSTOM&from=1405-07-01&to=bad'), 'TODAY')).toEqual({
      range: 'CUSTOM',
      from: '1405-07-01',
    });
  });

  it('re-reads report figures every five minutes, not faster', () => {
    expect(BUSINESS_REFRESH_MS).toBe(300_000);
  });
});

describe('the trend chart', () => {
  it('draws both periods and names both in the readout', () => {
    renderPage(
      <TrendChart
        current={TREND.current}
        previous={TREND.previous}
        format={(v) => v}
        caption="درآمد"
      />,
    );
    fireEvent.mouseEnter(screen.getByTestId('trend-slot-1'));
    const readout = document.querySelector('.trend-readout') as HTMLElement;
    expect(readout.textContent).toContain('دورهٔ جاری');
    expect(readout.textContent).toContain('80000');
    expect(readout.textContent).toContain('دورهٔ قبل');
    expect(readout.textContent).toContain('7000');
    // A bucket that has not started is a gap, shown as a dash, never as zero.
    fireEvent.mouseEnter(screen.getByTestId('trend-slot-2'));
    expect(document.querySelector('.trend-readout')?.textContent).toContain('02:00: —');
    expect(document.querySelectorAll('path.trend-line.current').length).toBeGreaterThan(0);
    expect(document.querySelectorAll('path.trend-line.previous').length).toBeGreaterThan(0);
    // No inline style anywhere: the production policy is style-src 'self'.
    expect(document.querySelector('[style]')).toBeNull();
  });

  it('draws the demo trend: a value axis with grid lines, the dates, the area, one legend', () => {
    renderPage(
      <TrendChart
        current={TREND.current}
        previous={TREND.previous}
        format={(v) => v}
        axisFormat={(v) => `v${String(v)}`}
        caption="درآمد"
      />,
    );
    const texts = [...document.querySelectorAll('svg text')].map((one) => one.textContent);
    // Zero to a nice ceiling over the largest value (80000 → 100000), five ticks.
    for (const tick of ['v0', 'v25000', 'v50000', 'v75000', 'v100000']) {
      expect(texts, tick).toContain(tick);
    }
    expect(document.querySelectorAll('svg line.grid-line')).toHaveLength(4);
    // The current period's own labels under the plot.
    expect(texts).toContain('۰۰:۰۰');
    expect(texts).toContain('۰۲:۰۰');
    // The current period's area, filled; never the previous period's.
    expect(document.querySelectorAll('path.trend-area')).toHaveLength(1);
    // The card's legend names the periods; the chart draws no second legend under itself.
    expect(document.querySelector('figcaption')).toBeNull();
  });
});

describe('report formatting', () => {
  it('never lets percentage math lie', () => {
    expect(describeChange(0n, 0n)).toEqual({ kind: 'none' });
    expect(describeChange(5n, 0n)).toEqual({ kind: 'new' });
    expect(describeChange(0n, 5n)).toEqual({ kind: 'change', basisPoints: -10_000n });
    expect(formatBasisPoints(1_250n)).toBe('+۱۲٫۵٪');
    expect(formatBasisPoints(-4_000n)).toBe('−۴۰٪');
    expect(formatRate(null)).toBe('—');
    expect(formatRate(5_000)).toBe('۵۰٪');
  });

  it('renders instants in the tenant zone and the Jalali calendar', () => {
    expect(formatInstantIn('2026-09-25T08:30:00Z', 'Asia/Tehran', 'jalali')).toBe(
      '۱۴۰۵/۰۷/۰۳ ۱۲:۰۰',
    );
    // One minute before Tehran midnight, and one after: the date moves in Tehran's terms.
    expect(formatInstantIn('2026-09-25T20:29:00Z', 'Asia/Tehran', 'jalali')).toBe(
      '۱۴۰۵/۰۷/۰۳ ۲۳:۵۹',
    );
    expect(formatInstantIn('2026-09-25T20:31:00Z', 'Asia/Tehran', 'jalali')).toBe(
      '۱۴۰۵/۰۷/۰۴ ۰۰:۰۱',
    );
  });

  it('renders instants in the tenant calendar, Gregorian for a Gregorian tenant', () => {
    expect(formatInstantIn('2026-09-25T08:30:00Z', 'Asia/Tehran', 'gregorian')).toBe(
      '۲۰۲۶/۰۹/۲۵ ۱۲:۰۰',
    );
    expect(formatInstantIn('2026-09-25T20:31:00Z', 'Asia/Tehran', 'gregorian')).toBe(
      '۲۰۲۶/۰۹/۲۶ ۰۰:۰۱',
    );
  });

  it('points the export buttons at the server, with the selected range', () => {
    const url = reportExportUrl(
      { range: 'CUSTOM', from: '1405-07-01', to: '1405-07-30' },
      'SALES',
      'xlsx',
    );
    expect(url).toBe(
      '/api/admin/v1/reports/export?range=CUSTOM&from=1405-07-01&to=1405-07-30&report=SALES&format=xlsx',
    );
  });
});

describe('the Reports page', () => {
  it('shows digital net sales on the legacy sales tab', async () => {
    const digital = customerPurchasesReportSchema.parse({
      period: PERIOD,
      granularity: 'DAY',
      currency: 'IRT',
      currencies: ['IRT'],
      buyers: { total: 1, vpnOnly: 0, digitalOnly: 1, both: 0 },
      orders: 1,
      netMinor: '250000',
      averageMinor: '250000',
      digitalSales: {
        buyers: 1,
        totals: [
          {
            currency: 'IRT',
            orders: 1,
            paidMinor: '250000',
            refundedMinor: '0',
            netMinor: '250000',
          },
        ],
      },
      buckets: [{ index: 0, label: '1405/07/03', net: { VPN: '0', DIGITAL: '250000' } }],
      top: [],
    });
    stubApi([
      ...BUSINESS_ROUTES,
      { url: '/reports/orders', body: { period: PERIOD, rows: [], nextCursor: null } },
      {
        url: CUSTOMER_PURCHASE_ROUTES.digitalSales,
        body: { period: PERIOD, digitalSales: digital.digitalSales },
      },
    ]);
    renderPage(
      <ReportsPage
        route={{ path: '/reports', query: new URLSearchParams('range=TODAY') }}
        denied={false}
      />,
    );
    expect(await screen.findByText(t('web.digital_sales_metrics'))).toBeInTheDocument();
    await waitFor(() => expect(document.body.textContent).toContain('۲۵۰٬۰۰۰'));
  });

  it('offers CSV and XLSX exports on the sales tab', async () => {
    stubApi([
      ...BUSINESS_ROUTES,
      { url: '/reports/orders', body: { period: PERIOD, rows: [], nextCursor: null } },
    ]);
    renderPage(
      <ReportsPage
        route={{ path: '/reports', query: new URLSearchParams('range=TODAY') }}
        denied={false}
        mayExport
      />,
    );
    const csv = await screen.findByRole('link', { name: 'خروجی CSV' });
    expect(csv.getAttribute('href')).toContain('report=SALES&format=csv');
    expect(screen.getByRole('link', { name: 'خروجی Excel' }).getAttribute('href')).toContain(
      'format=xlsx',
    );
  });
  it('marks the KPI tiles that explain themselves with the demo ⓘ, six in the first row', async () => {
    stubApi([
      ...BUSINESS_ROUTES,
      { url: '/reports/orders', body: { period: PERIOD, rows: [], nextCursor: null } },
    ]);
    renderPage(
      <ReportsPage
        route={{ path: '/reports', query: new URLSearchParams('range=TODAY') }}
        denied={false}
      />,
    );
    await waitFor(() => expect(document.querySelector('.report-kpis')).not.toBeNull());
    const grid = document.querySelector('.report-kpis') as HTMLElement;
    expect(grid).toHaveClass('report-kpis-six');
    const marked = (label: string) =>
      within(grid).getByText(label).parentElement?.querySelector('svg.report-kpi-info') != null;
    // A tile with a hint carries the mark; the explanation is the tile's tooltip.
    expect(marked(t('web.report_kpi_sales'))).toBe(true);
    expect(marked(t('web.report_kpi_active_services'))).toBe(true);
    // A tile without one does not.
    expect(marked(t('web.report_kpi_new_users'))).toBe(false);
    expect(marked(t('web.report_kpi_renewals'))).toBe(false);
  });
});

describe('report exports and paging (WP12 review)', () => {
  const ORDERS_ROUTE = {
    url: '/reports/orders',
    body: reportOrdersResponseSchema.parse({
      period: PERIOD,
      rows: [
        {
          orderId: '019210ab-cdef-7012-8345-6789abcdef02',
          settledAt: '2026-09-25T08:00:00.000Z',
          purpose: 'NEW_SERVICE',
          title: 'Plan A',
          categoryName: null,
          subtotal: '50000',
          discount: '0',
          total: '50000',
          currency: 'IRT',
          paymentMethod: 'WALLET',
          paymentProvider: null,
          customerId: '019210ab-cdef-7012-8345-6789abcdef03',
        },
      ],
      nextCursor: 'CURSOR-FROM-THIS-MONTH',
    }),
  };
  const reportsRoute = (query: string) => ({ path: '/reports', query: new URLSearchParams(query) });

  it('draws the export links only for an owner who also holds reports.export, through the app wiring', async () => {
    const api = stubApi([...BUSINESS_ROUTES, ORDERS_ROUTE]);
    const viewer = renderPage(
      resolve(reportsRoute('range=TODAY'), ['reports.view'], [OWNER_ROLE_KEY])
        .element as ReactElement,
    );
    await waitFor(() =>
      expect(api.calls.some((c) => c.url.includes('/reports/orders'))).toBe(true),
    );
    expect(screen.queryByRole('link', { name: 'خروجی CSV' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'خروجی Excel' })).toBeNull();
    viewer.unmount();

    renderPage(
      resolve(reportsRoute('range=TODAY'), ['reports.view', 'reports.export'], [OWNER_ROLE_KEY])
        .element as ReactElement,
    );
    expect(await screen.findByRole('link', { name: 'خروجی CSV' })).toBeTruthy();
  });

  it('opens an order from its product title and the range is a set of quick-filter chips (PR-2)', async () => {
    stubApi([...BUSINESS_ROUTES, ORDERS_ROUTE]);
    renderPage(
      resolve(reportsRoute('range=TODAY'), ['reports.view'], [OWNER_ROLE_KEY])
        .element as ReactElement,
    );
    const title = await screen.findByRole('link', { name: 'Plan A' });
    expect(title).toHaveAttribute('href', '/orders/019210ab-cdef-7012-8345-6789abcdef02');
    // The customer link stays; the separate order link («سفارش») does not.
    expect(screen.queryByRole('link', { name: 'سفارش' })).toBeNull();
    // V5: the period is one row of choices on the page.
    const range = screen.getByRole('group', { name: t('web.report_range_label') });
    expect(
      within(range).getByRole('button', { name: t('web.report_period_today') }),
    ).toHaveAttribute('aria-pressed', 'true');
  });

  it('keeps the active purpose chip in place while replacing tall order rows on mobile', async () => {
    stubApi([...BUSINESS_ROUTES, ORDERS_ROUTE]);
    const sales = (range: string) => (
      <main id="main">
        <ReportsPage route={reportsRoute(range)} denied={false} />
      </main>
    );
    const page = renderPage(sales('range=TODAY'));
    await screen.findByRole('link', { name: 'Plan A' });
    const main = screen.getByRole('main');
    const chips = screen.getByRole('group', { name: t('web.report_col_purpose') });
    const chip = within(chips).getByRole('button', { name: t('web.report_purpose_trial') });
    // The loading state would clamp scrollTop to 1501, moving this chip by 98px.
    main.scrollTop = 1599;
    Object.defineProperties(main, {
      clientHeight: { value: 800 },
      scrollHeight: { value: 2301 },
    });
    fireEvent.click(chip);
    expect(chip).toHaveAttribute('aria-pressed', 'true');
    expect(chips.closest('.card')).toHaveClass('report-orders');
    expect(chips.nextElementSibling).toHaveClass('skel');
    expect(main.querySelector('.scroll-hold')).toHaveAttribute('height', '98');
    expect(screen.queryByRole('link', { name: 'Plan A' })).toBeNull();
    page.rerender(sales('range=YESTERDAY'));
    expect(main.querySelector('.scroll-hold')).toBeNull();
    expect(main).not.toHaveClass('no-scroll-anchor');
  });

  it('starts the orders drill-down over when the range changes, never paging the new range with an old cursor', async () => {
    const api = stubApi([...BUSINESS_ROUTES, ORDERS_ROUTE]);
    const page = renderPage(
      <ReportsPage route={reportsRoute('range=THIS_MONTH')} denied={false} />,
    );
    fireEvent.click(await screen.findByRole('button', { name: t('web.page_next') }));
    await waitFor(() =>
      expect(api.calls.some((c) => c.url.includes('cursor=CURSOR-FROM-THIS-MONTH'))).toBe(true),
    );

    page.rerender(<ReportsPage route={reportsRoute('range=TODAY')} denied={false} />);
    await waitFor(() =>
      expect(
        api.calls.some((c) => c.url.includes('/reports/orders') && c.url.includes('range=TODAY')),
      ).toBe(true),
    );
    const today = api.calls.filter(
      (c) => c.url.includes('/reports/orders') && c.url.includes('range=TODAY'),
    );
    expect(today.every((c) => !c.url.includes('cursor='))).toBe(true);
  });

  it('shows the applied custom dates when the route moves to another custom range', async () => {
    stubApi([...BUSINESS_ROUTES, ORDERS_ROUTE]);
    const custom = (from: string, to: string) => reportsRoute(`range=CUSTOM&from=${from}&to=${to}`);
    const page = renderPage(
      <ReportsPage route={custom('1405-07-01', '1405-07-10')} denied={false} />,
    );
    const from = () => screen.getByLabelText(t('web.word_from')) as HTMLInputElement;
    const to = () => screen.getByLabelText(t('web.word_until')) as HTMLInputElement;
    // V5: the applied dates are on the button that opens them.
    fireEvent.click(await screen.findByRole('button', { name: /1405\/07\/01/u }));
    await waitFor(() => expect(from().value).toBe('1405-07-01'));

    // History brings a different custom range into the same mounted page.
    page.rerender(<ReportsPage route={custom('1405-06-01', '1405-06-31')} denied={false} />);
    await waitFor(() => expect(from().value).toBe('1405-06-01'));
    expect(to().value).toBe('1405-06-31');
  });
});

describe('referral analytics', () => {
  const REFERRALS = reportReferralsResponseSchema.parse({
    period: PERIOD,
    signups: count(4, 2),
    convertedBuyers: 1,
    conversionBasisPoints: 2_500,
    signupGifts: [{ currency: 'IRT', amount: '4000', entries: 2 }],
    commissions: [{ currency: 'IRT', amount: '3000', entries: 1 }],
    commissionReversals: [],
    referredSales: 4,
    referredRevenue: [{ currency: 'IRT', amount: '145000' }],
    topReferrers: {
      by: 'SIGNUPS',
      rankingCurrency: 'IRT',
      page: 1,
      limit: 10,
      totalRows: 1,
      rows: [
        {
          rank: 1,
          referrerId: '019210ab-cdef-7012-8345-6789abcdef99',
          signups: 4,
          convertedBuyers: 1,
          revenue: [{ currency: 'IRT', amount: '145000' }],
          commission: [{ currency: 'IRT', amount: '3000' }],
        },
      ],
    },
  });
  const LISTS = [
    { url: '/referrals', body: { referrals: [], nextCursor: null } },
    { url: '/referral-commissions', body: { commissions: [], nextCursor: null } },
    { url: '/reports/referrals', body: REFERRALS },
  ];

  it('lives inside the Referral page, for the owner, with Top Referrers linked by id only', async () => {
    stubApi(LISTS);
    renderPage(
      <ReferralsPage
        route={{ path: '/referrals', query: new URLSearchParams() }}
        denied={false}
        mayViewBanner={false}
        mayEditBanner={false}
        superAdmin
      />,
    );
    const title = await screen.findByText('تحلیل معرفی');
    const card = title.closest('section') as HTMLElement;
    await waitFor(() => expect(card.textContent).toContain('۲۵٪'));
    expect(card.textContent).toContain('۱۴۵٬۰۰۰');
    const link = within(card).getByRole('link', { name: 'abcdef99' });
    expect(link.getAttribute('href')).toBe('/users/019210ab-cdef-7012-8345-6789abcdef99');
  });

  /*
   * The Top Referrers pager pages by offset: «بعدی» while a later page holds a
   * row, never on the last page — exactly full, ten of ten, included.
   */
  it('offers the next Top Referrers page only while one holds a row', async () => {
    for (const [totalRows, nextOffered] of [
      [10, false],
      [11, true],
    ] as const) {
      stubApi([
        ...LISTS.slice(0, 2),
        {
          url: '/reports/referrals',
          body: { ...REFERRALS, topReferrers: { ...REFERRALS.topReferrers, totalRows } },
        },
      ]);
      const page = renderPage(
        <ReferralsPage
          route={{ path: '/referrals', query: new URLSearchParams() }}
          denied={false}
          mayViewBanner={false}
          mayEditBanner={false}
          superAdmin
        />,
      );
      const card = (await screen.findByText('تحلیل معرفی')).closest('section') as HTMLElement;
      const next = await within(card).findByRole('button', { name: t('web.page_next_aria') });
      await waitFor(() => expect(card.textContent).toContain('۱۴۵٬۰۰۰'));
      expect((next as HTMLButtonElement).disabled, `${totalRows} rows`).toBe(!nextOffered);
      const previous = within(card).getByRole('button', { name: t('web.page_previous_aria') });
      expect((previous as HTMLButtonElement).disabled, 'page 1 has no previous').toBe(true);
      page.unmount();
    }
  });

  it('is absent, and never asked for, without the owner role', async () => {
    const api = stubApi(LISTS);
    renderPage(
      <ReferralsPage
        route={{ path: '/referrals', query: new URLSearchParams() }}
        denied={false}
        mayViewBanner={false}
        mayEditBanner={false}
      />,
    );
    await waitFor(() => expect(api.calls.some((c) => c.url.includes('/referrals'))).toBe(true));
    expect(screen.queryByText('تحلیل معرفی')).toBeNull();
    expect(api.calls.some((c) => c.url.includes('/reports/referrals'))).toBe(false);
  });
});

describe('report failure kinds in Persian', () => {
  const reportsRoute = (query: string) => ({ path: '/reports', query: new URLSearchParams(query) });

  it('names every provider failure kind, all different, and never blanks an unknown one', () => {
    const names = PROVIDER_FAILURE_KINDS.map((kind) => {
      const key = failureKindKey(kind);
      expect(key).not.toBeNull();
      return t(key as Parameters<typeof t>[0]);
    });
    expect(names.every((name) => name.length > 0 && !/[A-Z_]{4,}/u.test(name))).toBe(true);
    expect(new Set(names).size).toBe(names.length);
    expect(failureKindKey(null)).toBe('web.report_fk_none');
    // A kind this build does not know: the caller shows the raw key.
    expect(failureKindKey('SOMETHING_NEW')).toBeNull();
  });

  it('shows the «خطاها» tab’s kinds by their Persian name, with the raw key as the title', async () => {
    stubApi(BUSINESS_ROUTES);
    renderPage(
      <ReportsPage route={reportsRoute('tab=failures&range=THIS_MONTH')} denied={false} />,
    );
    const name = await screen.findByText(t('web.report_fk_provider_error'));
    expect(name.closest('li')).toHaveAttribute('title', 'PROVIDER_ERROR');
    expect(screen.queryByText('PROVIDER_ERROR')).toBeNull();
  });
});
