import { persianDigits } from '../../apps/web/src/digits';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CUSTOMER_PURCHASE_ROUTES,
  COST_ROUTES,
  PROFIT_ROUTES,
  customerPurchasesPageSchema,
  customerPurchasesReportSchema,
  expensePageSchema,
  profitMissingPageSchema,
  profitReportSchema,
} from '@nexa/contracts';
import { t } from '../../apps/web/src/i18n/web.fa';
import { currencyLabel } from '../../apps/web/src/format';
import {
  CustomerPurchasesOverview,
  CustomerPurchasesTab,
} from '../../apps/web/src/pages/customer-purchases';
import {
  DigitalSalesCard,
  useDigitalSalesMetrics,
  DigitalSalesMetrics,
} from '../../apps/web/src/pages/digital-sales-metrics';
import { ExpensesTab, ProfitTab } from '../../apps/web/src/pages/profit';
import { renderPage, stubApi } from './harness';

/** Fixtures pass the contract the server answers with, so a shape it never sends fails here. */
const NOW = '2026-09-25T08:30:00.000Z';
const side = {
  start: '2026-09-23T20:30:00.000Z',
  end: '2026-09-25T20:30:00.000Z',
  effectiveEnd: NOW,
  startLocal: '1405/07/02',
  endLocalInclusive: '1405/07/03',
};
const PERIOD = {
  range: 'LAST_7_DAYS',
  timezone: 'Asia/Tehran',
  calendar: 'jalali',
  granularity: 'DAY',
  current: side,
  previous: side,
  lengthsDiffer: false,
  generatedAt: NOW,
};
const [vpnOrder, digitalOrder, customerId] = [
  '01890a5d-ac96-774b-bcce-b302099a8057',
  '01890a5d-ac96-774b-bcce-b302099a8058',
  '01890a5d-ac96-774b-bcce-b302099a8059',
];
const route = (query = '') => ({ path: '/reports', query: new URLSearchParams(query) });
const selection = { range: 'LAST_7_DAYS' } as const;
const figuresOf = (caption: string) =>
  screen.getByRole('table', { name: `${caption} — ${t('web.chart_table')}`, hidden: true });
const selected = (name: string) => screen.findByRole('dialog', { name });

afterEach(() => {
  vi.restoreAllMocks();
});

describe('profit and loss', () => {
  const lines = (netRevenue: string, operatingProfit: string) => ({
    orders: 3,
    listed: '1000000',
    discounts: '100000',
    refunds: '0',
    netRevenue,
    revenueWithoutCost: '200000',
    directCost: '300000',
    gatewayFees: '-1000',
    commission: '0',
    rewards: '0',
    grossProfit: '401000',
    expenses: '500000',
    operatingProfit,
  });
  const report = profitReportSchema.parse({
    period: PERIOD,
    granularity: 'DAY',
    section: 'ALL',
    currency: 'IRT',
    currencies: ['IRT'],
    totals: lines('900000', '-99000'),
    quality: { actual: 1, estimated: 1, missing: 1, estimatedCost: '120000', ordersWithoutFee: 0 },
    sharedCosts: null,
    unclassifiedCredit: '0',
    buckets: [0, 1, 2].map((index) => ({
      index,
      start: NOW,
      end: NOW,
      label: `1405/07/0${index + 1}`,
      lines: index === 2 ? null : lines('450000', index === 0 ? '-150000' : '51000'),
    })),
    sections: [{ section: 'VPN', lines: lines('900000', '401000') }],
    products: [
      {
        key: 'p',
        section: 'VPN',
        title: 'یک‌ماهه',
        category: null,
        lines: lines('900000', '401000'),
        missing: 1,
      },
    ],
    categories: [],
  });
  const missing = profitMissingPageSchema.parse({
    items: [
      {
        orderId: digitalOrder,
        code: 'AB12CD34',
        section: 'DIGITAL',
        purpose: 'DIGITAL_PRODUCT',
        title: 'اشتراک موسیقی',
        settledAt: NOW,
        currency: 'IRT',
        paidMinor: '200000',
      },
    ],
    nextCursor: null,
  });
  const show = (mayEdit: boolean, kind?: 'TIME' | 'TRIAL' | 'GIFT') => {
    const api = stubApi([
      { url: PROFIT_ROUTES.report, body: report },
      {
        url: COST_ROUTES.previewEstimates,
        method: 'POST',
        body: {
          count: kind ? 500 : 2,
          trafficBytes: kind === 'TIME' ? '0' : '1073741824',
          costToman: kind === 'TIME' ? '0' : kind ? '4500' : '3000',
          fingerprint: 'a'.repeat(64),
          more: Boolean(kind),
        },
      },
      {
        url: COST_ROUTES.estimateHistory,
        method: 'GET',
        body: {
          items: [
            {
              id: vpnOrder,
              kind: 'GIFT',
              recordedBy: vpnOrder,
              recordedAt: NOW,
              start: side.start,
              end: side.effectiveEnd,
              count: 2,
              rateToman: 3500,
              costToman: '7000',
              trafficBytes: '2147483648',
            },
          ],
        },
      },
      { url: COST_ROUTES.applyEstimates, method: 'POST', body: { id: vpnOrder } },
      { url: PROFIT_ROUTES.missing, body: missing },
    ]);
    renderPage(
      <ProfitTab route={route()} selection={selection} mayEdit={mayEdit} exports={() => null} />,
    );
    return api;
  };

  it('binds confirmation to the selected report period and invalidates preview when the rate changes', async () => {
    const api = show(true);
    fireEvent.click(await screen.findByText(t('web.estimate_title')));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.queryByText(t('web.estimate_apply'))).toBeNull();
    expect(dialog.getByRole('textbox')).toHaveValue('0');
    expect(dialog.getByText(t('web.estimate_preview'))).toBeDisabled();
    fireEvent.change(dialog.getByRole('textbox'), { target: { value: '3000' } });
    fireEvent.click(dialog.getByText(t('web.estimate_preview')));
    await dialog.findByText(t('web.estimate_apply'));
    expect(api.calls.find((c) => c.url.includes(COST_ROUTES.previewEstimates))?.body).toEqual({
      start: side.start,
      end: side.effectiveEnd,
      rateToman: 3000,
    });
    fireEvent.change(dialog.getByRole('textbox'), { target: { value: '۳۵۰۰' } });
    expect(dialog.queryByText(t('web.estimate_apply'))).toBeNull();
    fireEvent.click(dialog.getByText(t('web.estimate_preview')));
    fireEvent.click(await dialog.findByText(t('web.estimate_apply')));
    await waitFor(() =>
      expect(api.calls.find((c) => c.url.includes(COST_ROUTES.applyEstimates))?.body).toMatchObject(
        { rateToman: 3500, fingerprint: 'a'.repeat(64), confirmed: true },
      ),
    );
  });

  it.each(['TIME', 'TRIAL', 'GIFT'] as const)(
    'requires a separate confirmed preview for %s',
    async (kind) => {
      const api = show(true, kind);
      fireEvent.click(await screen.findByText(t('web.estimate_title')));
      const dialog = within(await screen.findByRole('dialog'));
      fireEvent.change(dialog.getByRole('textbox'), { target: { value: '3000' } });
      fireEvent.click(dialog.getByText(t('web.estimate_preview')));
      await dialog.findByText(t('web.estimate_apply'));
      fireEvent.change(dialog.getByRole('combobox'), { target: { value: kind } });
      expect(dialog.queryByText(t('web.estimate_apply'))).toBeNull();
      if (kind === 'TIME') {
        expect(dialog.queryByRole('textbox')).toBeNull();
        expect(dialog.getByText(t('web.estimate_zero'))).toBeVisible();
      } else {
        expect(dialog.getByRole('textbox')).toHaveValue('0');
        expect(dialog.getByText(t('web.estimate_preview'))).toBeDisabled();
        fireEvent.change(dialog.getByRole('textbox'), { target: { value: '4500' } });
      }
      fireEvent.click(dialog.getByText(t('web.estimate_preview')));
      await dialog.findByText(t('web.estimate_more'));
      const applied = () => api.calls.filter((c) => c.url.includes(COST_ROUTES.applyEstimates));
      expect(applied()).toHaveLength(0);
      fireEvent.click(dialog.getByText(t('web.estimate_apply')));
      await waitFor(() => expect(applied()).toHaveLength(1));
      expect(applied()[0]?.body).toMatchObject({
        kind,
        confirmed: true,
        start: side.start,
        end: side.effectiveEnd,
        rateToman: kind === 'TIME' ? 0 : 4500,
        fingerprint: 'a'.repeat(64),
        idempotencyKey: expect.any(String),
      });
    },
  );

  it('opens the estimate history without writing anything', async () => {
    const api = show(true);
    fireEvent.click(await screen.findByText(t('web.estimate_history')));
    const dialog = within(await screen.findByRole('dialog'));
    expect(await dialog.findByText(t('web.estimate_gift'))).toBeVisible();
    expect(dialog.getByText('۳٬۵۰۰')).toBeInTheDocument();
    expect(api.calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('lists delivered trials even without sales and removes a documented zero after saving', async () => {
    const trial = {
      orderId: vpnOrder,
      section: 'VPN',
      purpose: 'TRIAL',
      title: 'پلن نمونه',
      code: 'TRIAL123',
      settledAt: NOW,
      currency: 'IRT',
      paidMinor: '0',
    };
    const missingPage = profitMissingPageSchema.parse({ items: [trial], nextCursor: null });
    const data = {
      ...report,
      totals: { ...report.totals, orders: 0, operatingProfit: '0', netRevenue: '0' },
      quality: { ...report.quality, actual: 0, estimated: 0, missing: 1 },
    };
    const api = stubApi([
      { url: PROFIT_ROUTES.report, body: data },
      { url: PROFIT_ROUTES.missing, body: missingPage },
      {
        url: COST_ROUTES.observations.replace(':orderId', vpnOrder),
        method: 'POST',
        body: { id: customerId },
      },
    ]);
    renderPage(<ProfitTab route={route()} selection={selection} mayEdit exports={() => null} />);
    expect(await screen.findByText(t('web.profit_missing_title'))).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: t('web.profit_missing_list') }));
    const drawer = within(await selected(t('web.profit_missing_list')));
    expect(await drawer.findByRole('link')).toHaveAttribute('href', `/orders/${vpnOrder}`);
    expect(drawer.getByText(t('web.report_purpose_trial'))).toBeVisible();
    fireEvent.click(drawer.getByRole('button', { name: t('web.profit_state_cost') }));
    const form = within(await screen.findByRole('dialog', { name: /TRIAL123/u }));
    const submit = form.getByRole('button', { name: t('web.save') });
    const amount = form.getByLabelText(t('web.profit_state_cost_amount'), { exact: false });
    fireEvent.change(amount, { target: { value: '۰' } });
    expect(submit).toBeDisabled();
    fireEvent.change(form.getByLabelText(t('web.profit_state_cost_reference'), { exact: false }), {
      target: { value: 'TR-1' },
    });
    expect(submit).toBeEnabled();
    // The following reads reflect the server's new count and list.
    missingPage.items.length = 0;
    data.quality.actual = 1;
    data.quality.missing = 0;
    fireEvent.click(submit);
    expect(await drawer.findByText(t('web.profit_missing_done'))).toBeVisible();
    expect(api.calls.filter((c) => c.method === 'POST').map((c) => c.body)).toEqual([
      expect.objectContaining({
        amountMinor: '0',
        currency: 'IRT',
        evidence: 'STATEMENT',
        component: 'PROVIDER',
        reference: 'TR-1',
        observedAt: NOW,
      }),
    ]);
    expect(drawer.queryByRole('link')).toBeNull();
    await waitFor(() => expect(screen.queryByText(t('web.profit_missing_title'))).toBeNull());
    expect(screen.queryByRole('button', { name: t('web.profit_missing_list') })).toBeNull();
  });

  it.each([
    { estimated: 3, missing: 0, ratio: '100%', progress: '100' },
    { estimated: 2, missing: 1, ratio: '66.7%', progress: '67' },
  ])(
    'assesses a sale and two trials together at $ratio coverage',
    async ({ estimated, missing, ratio, progress }) => {
      stubApi([
        {
          url: PROFIT_ROUTES.report,
          body: {
            ...report,
            totals: { ...report.totals, orders: 1 },
            quality: { ...report.quality, actual: 0, estimated, missing },
          },
        },
      ]);
      renderPage(<ProfitTab route={route()} selection={selection} mayEdit exports={() => null} />);
      const bar = await screen.findByRole('progressbar', {
        name: t('web.profit_quality_estimated'),
      });
      expect(bar).toHaveAttribute('aria-valuenow', progress);
      expect(bar.parentElement).toHaveTextContent(persianDigits(ratio));
    },
  );

  it('says what is not in the profit, and a loss is a loss', async () => {
    show(true);
    await screen.findByText(t('web.profit_missing_title'));
    const result = document.querySelector('.pl-result') as HTMLElement;
    expect(result.textContent).toContain('۹۹٬۰۰۰');
    expect(result.textContent).toMatch(/[-−]\s*۹۹٬۰۰۰|۹۹٬۰۰۰\s*[-−]/u);
    // The day that has not begun is not drawn as a day of nothing.
    const chart = figuresOf(t('web.profit_trend'));
    expect(within(chart).queryByText('۰۷/۰۳')).toBeNull();
    expect(within(chart).getByText('۰۷/۰۲')).toBeTruthy();
  });

  it('lets only the owner of the settings state a missing cost', async () => {
    show(false);
    fireEvent.click(await screen.findByRole('button', { name: t('web.profit_missing_list') }));
    const drawer = within(await selected(t('web.profit_missing_list')));
    expect(drawer.getByText(t('web.profit_missing_help'))).toBeVisible();
    const link = await drawer.findByRole('link');
    expect(link.getAttribute('href')).toBe(`/virtual-services/orders/${digitalOrder}`);
    expect(drawer.queryByRole('button', { name: t('web.profit_state_cost') })).toBeNull();
    expect(screen.queryByText(t('web.estimate_title'))).toBeNull();
    expect(screen.queryByText(t('web.estimate_history'))).toBeNull();
    expect(screen.queryByRole('button', { name: t('web.expense_add') })).toBeNull();
  });
});

describe('running costs', () => {
  it('voids with a reason and keeps the voided row on the page', async () => {
    const one = {
      id: vpnOrder,
      title: 'اجاره سرور',
      category: 'INFRASTRUCTURE',
      scope: 'SHARED',
      amountMinor: '500000',
      currency: 'IRT',
      incurredAt: NOW,
      recordedAt: NOW,
      recordedBy: 'owner',
      voided: null,
    };
    const api = stubApi([
      {
        url: PROFIT_ROUTES.expenses,
        body: expensePageSchema.parse({
          period: PERIOD,
          items: [
            one,
            {
              ...one,
              id: digitalOrder,
              title: 'تبلیغ',
              voided: { at: NOW, by: 'owner', reason: 'تکراری' },
            },
          ],
          nextCursor: null,
          totals: [
            {
              currency: 'IRT',
              count: 1,
              amountMinor: '500000',
              byCategory: [{ category: 'INFRASTRUCTURE', amountMinor: '500000' }],
            },
          ],
        }),
      },
      { url: PROFIT_ROUTES.voidExpense, method: 'POST', body: { id: vpnOrder } },
    ]);
    renderPage(<ExpensesTab selection={selection} mayEdit exports={null} />);
    expect(await screen.findByText('باطل شده: تکراری')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: t('web.expense_void') }));
    const dialog = within(await screen.findByRole('dialog'));
    const confirm = dialog.getByRole('button', { name: t('web.expense_void') });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(dialog.getByRole('textbox'), { target: { value: 'اشتباه ثبت شد' } });
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(api.calls.some((call) => call.url.includes(PROFIT_ROUTES.voidExpense))).toBe(true),
    );
    const sent = api.calls.find((call) => call.url.includes(PROFIT_ROUTES.voidExpense));
    expect(sent?.body).toMatchObject({ id: vpnOrder, reason: 'اشتباه ثبت شد' });
  });
});

describe('customer purchases', () => {
  const page = customerPurchasesPageSchema.parse({
    items: [
      {
        orderId: digitalOrder,
        code: 'AB12CD34',
        section: 'DIGITAL',
        title: 'اشتراک موسیقی · یک‌ماهه',
        quantity: 2,
        settledAt: NOW,
        currency: 'IRT',
        paidMinor: '700000',
        refundedMinor: '100000',
      },
      {
        orderId: vpnOrder,
        code: 'EF56GH78',
        section: 'VPN',
        title: 'یک‌ماهه',
        quantity: 1,
        settledAt: NOW,
        currency: 'IRT',
        paidMinor: '300000',
        refundedMinor: '0',
      },
    ],
    nextCursor: null,
    totals: [
      { section: 'VPN', currency: 'IRT', orders: 1, paidMinor: '300000', refundedMinor: '0' },
      {
        section: 'DIGITAL',
        currency: 'IRT',
        orders: 1,
        paidMinor: '700000',
        refundedMinor: '100000',
      },
    ].map((row) => ({ ...row, lastAt: NOW })),
    withheld: [],
  });
  const url = CUSTOMER_PURCHASE_ROUTES.customer(customerId);

  it('puts both sections in one list, each linked to its own order page', async () => {
    stubApi([
      { url, body: page },
      {
        url: '/virtual-services/subscriptions',
        body: {
          items: [],
          nextCursor: null,
          totals: { PENDING: 0, ACTIVE: 0, ENDING: 0, ENDED: 0, CANCELLED: 0 },
        },
      },
    ]);
    renderPage(<CustomerPurchasesTab customerId={customerId} mayManageSubscriptions={false} />);
    const digital = await screen.findByRole('link', { name: /اشتراک موسیقی/u });
    expect(digital.getAttribute('href')).toBe(`/virtual-services/orders/${digitalOrder}`);
    expect(screen.getByRole('link', { name: 'یک‌ماهه' }).getAttribute('href')).toBe(
      `/orders/${vpnOrder}`,
    );
    const figures = document.querySelector('.kpi-row')?.textContent ?? '';
    for (const text of ['۹۰۰٬۰۰۰', '۳۰۰٬۰۰۰', '۶۰۰٬۰۰۰', '۴۵۰٬۰۰۰'])
      expect(figures).toContain(text);
    expect(screen.getByText(t('web.cp_subscriptions'))).toBeTruthy();
  });

  it('names a section the viewer may not read, and asks for none of its subscriptions', async () => {
    const api = stubApi([
      {
        url,
        body: {
          ...page,
          items: page.items.slice(1),
          totals: page.totals.slice(0, 1),
          withheld: ['DIGITAL'],
        },
      },
    ]);
    renderPage(<CustomerPurchasesTab customerId={customerId} mayManageSubscriptions={false} />);
    expect(await screen.findByText(t('web.cp_withheld_DIGITAL'))).toBeTruthy();
    expect(screen.queryByText(t('web.cp_subscriptions'))).toBeNull();
    expect(api.calls.some((call) => call.url.includes('subscriptions'))).toBe(false);
  });

  const overview = (net: { VPN: string; DIGITAL: string }) =>
    customerPurchasesReportSchema.parse({
      period: PERIOD,
      granularity: 'DAY',
      currency: 'IRT',
      currencies: ['IRT'],
      buyers: { total: 4, vpnOnly: 2, digitalOnly: 1, both: 1 },
      orders: 6,
      netMinor: '1000000',
      averageMinor: '250000',
      digitalSales: {
        buyers: 2,
        totals: [
          {
            currency: 'IRT',
            orders: 1,
            paidMinor: '500000',
            refundedMinor: '100000',
            netMinor: '400000',
          },
          { currency: 'USD', orders: 1, paidMinor: '10000', refundedMinor: '0', netMinor: '10000' },
        ],
      },
      buckets: [
        { index: 0, label: '1405/07/02', net: { VPN: '300000', DIGITAL: '100000' } },
        { index: 1, label: '1405/07/03', net },
      ],
      top: [
        {
          customerId,
          name: null,
          username: 'mina',
          orders: 3,
          vpnMinor: '400000',
          digitalMinor: '100000',
          netMinor: '500000',
        },
      ],
    });

  it('shows who bought from what, and leads to the customer', async () => {
    stubApi([
      {
        url: CUSTOMER_PURCHASE_ROUTES.report,
        body: overview({ VPN: '500000', DIGITAL: '100000' }),
      },
    ]);
    renderPage(<CustomerPurchasesOverview route={route('view=purchases')} />);
    const link = await screen.findByRole('link', { name: '@mina' });
    expect(link.getAttribute('href')).toBe(`/users/${customerId}?tab=purchases`);
    const kinds = document.querySelector('.cp-kinds .donut-legend')?.textContent ?? '';
    for (const key of ['web.cp_only_vpn', 'web.cp_only_digital', 'web.cp_kind_both'] as const) {
      expect(kinds).toContain(t(key));
    }
    expect(document.querySelector('.cp-charts rect.bar, .cp-charts .bar')).not.toBeNull();
  });

  it('draws a day that returned more than it sold below zero, not as a short column', async () => {
    stubApi([
      {
        url: CUSTOMER_PURCHASE_ROUTES.report,
        body: overview({ VPN: '-500000', DIGITAL: '100000' }),
      },
    ]);
    renderPage(<CustomerPurchasesOverview route={route('view=purchases')} />);
    await screen.findByRole('link', { name: '@mina' });
    expect(document.querySelector('.cp-charts .bar')).toBeNull();
    expect(figuresOf(t('web.cp_trend')).textContent).toMatch(/[-−]\s*۵۰۰٬۰۰۰|۵۰۰٬۰۰۰\s*[-−]/u);
  });

  it('shows digital net sales by native currency from the compact owner report', async () => {
    const report = customerPurchasesReportSchema.parse({
      period: PERIOD,
      granularity: 'DAY',
      currency: 'IRT',
      currencies: ['IRT', 'USD'],
      buyers: { total: 4, vpnOnly: 2, digitalOnly: 1, both: 1 },
      orders: 6,
      netMinor: '1000000',
      averageMinor: '250000',
      digitalSales: {
        buyers: 2,
        totals: [
          {
            currency: 'IRT',
            orders: 1,
            paidMinor: '500000',
            refundedMinor: '100000',
            netMinor: '400000',
          },
          {
            currency: 'USD',
            orders: 1,
            paidMinor: '10000',
            refundedMinor: '0',
            netMinor: '10000',
          },
        ],
      },
      buckets: [
        { index: 0, label: '1405/07/02', net: { VPN: '300000', DIGITAL: '125000' } },
        { index: 1, label: '1405/07/03', net: { VPN: '400000', DIGITAL: '275000' } },
      ],
      top: [],
    });
    const api = stubApi([
      {
        url: CUSTOMER_PURCHASE_ROUTES.digitalSales,
        body: { period: PERIOD, digitalSales: report.digitalSales },
      },
    ]);
    renderPage(<DigitalSalesMetrics selection={selection} />);

    expect(await screen.findByText(t('web.digital_sales_metrics'))).toBeTruthy();
    expect(await screen.findByRole('table', { name: t('web.digital_sales_metrics') })).toBeTruthy();
    expect(document.body.textContent).toContain('۴۰۰٬۰۰۰');
    expect(document.body.textContent).toContain('۱۰۰٫۰۰');
    expect(document.body.textContent).toContain('۵۰۰٬۰۰۰');
    expect(document.body.textContent).toContain('۱۰۰٬۰۰۰');
    expect(document.body.textContent).toContain(currencyLabel('IRT'));
    expect(document.body.textContent).toContain('USD');
    expect(document.body.textContent).toContain('۲');
    expect(
      api.calls.filter((call) => call.url.includes(CUSTOMER_PURCHASE_ROUTES.digitalSales)).length,
    ).toBe(1);
  });

  it('marks digital metrics unavailable when the report response has no digital section', async () => {
    const report = { ...overview({ VPN: '500000', DIGITAL: '0' }), digitalSales: undefined };
    vi.useFakeTimers({ shouldAdvanceTime: true });
    function LiveCard() {
      const query = useDigitalSalesMetrics(selection, true, true);
      return <DigitalSalesCard query={query} />;
    }
    const api = stubApi([
      {
        url: CUSTOMER_PURCHASE_ROUTES.digitalSales,
        body: { period: PERIOD, digitalSales: report.digitalSales },
      },
    ]);
    renderPage(<LiveCard />);

    expect(await screen.findByText(t('web.digital_sales_unavailable'))).toBeTruthy();
    expect(screen.queryByText(t('web.digital_sales_buyers'))).toBeNull();
    await vi.advanceTimersByTimeAsync(125_000);
    expect(api.calls).toHaveLength(1);
    vi.useRealTimers();
  });
});

it('aborts only the superseded profit read when the section changes', async () => {
  const requests: AbortSignal[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, options) => {
    if (!options?.signal) throw Error('missing signal');
    const signal = options.signal;
    requests.push(signal);
    return new Promise<Response>((_, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    });
  });
  const tab = (section: string) => (
    <ProfitTab
      route={route('section=' + section)}
      selection={selection}
      mayEdit={false}
      exports={() => null}
    />
  );
  const view = renderPage(tab('VPN'));
  await waitFor(() => expect(requests).toHaveLength(1));
  view.rerender(tab('DIGITAL'));
  await waitFor(() => expect(requests).toHaveLength(2));
  expect(requests.map((r) => r.aborted)).toEqual([true, false]);
  view.unmount();
  expect(requests[1]?.aborted).toBe(true);
});
