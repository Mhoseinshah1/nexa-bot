import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { API_PREFIX, COST_ROUTES, type OrderCost } from '@nexa/contracts';
import { t } from '../../apps/web/src/i18n/web.fa';
import { CostRules, OrderCostCard } from '../../apps/web/src/pages/costs';
import { OrderDetailPage } from '../../apps/web/src/pages/orders';
import { order, product, renderPage, stubApi } from './harness';

const ORDER = '01920000-0000-7000-8000-000000000001';
const PRODUCT = '01920000-0000-7000-8000-000000000002';
const url = API_PREFIX + COST_ROUTES.order.replace(':orderId', ORDER);
const observe = API_PREFIX + COST_ROUTES.observations.replace(':orderId', ORDER);
const observation = {
  id: '01920000-0000-7000-8000-000000000003',
  component: 'PROCUREMENT' as const,
  amountMinor: '12500',
  currency: 'IRT' as const,
  convertedMinor: '12500',
  fx: null,
  evidence: 'INVOICE' as const,
  reference: 'INV-1',
  note: null,
  observedAt: '2026-12-20T10:00:00.000Z',
  recordedAt: '2026-12-20T10:00:00.000Z',
  recordedBy: '01920000-0000-7000-8000-000000000004',
  supersedesId: null,
  current: true,
};
const cost = (patch: Partial<OrderCost>): OrderCost => ({
  orderId: ORDER,
  status: 'UNKNOWN',
  capturedAt: '2026-12-20T10:00:00.000Z',
  currency: 'IRT',
  lines: [],
  observations: [],
  effective: [],
  movements: {
    listedMinor: '40000',
    discountMinor: '0',
    paidMinor: '40000',
    refundedMinor: '0',
    cashbackMinor: '0',
    commissionMinor: '0',
    customerFeeMinor: '0',
  },
  ...patch,
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('what a sale cost, in the Web Admin', () => {
  it('says that a cost nobody stated is unknown, and shows no form without the authority', async () => {
    stubApi([{ url, method: 'GET', body: cost({}) }]);
    renderPage(<OrderCostCard orderId={ORDER} mayEdit={false} />);
    expect(await screen.findByText(t('web.cost_status_unknown'))).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: t('web.cost_observe') })).toBeNull();
  });

  it('corrects a charge by naming it, and can say it was never paid', async () => {
    const api = stubApi([
      {
        url,
        method: 'GET',
        body: cost({
          observations: [observation],
          effective: [{ component: 'PROCUREMENT', basis: 'ACTUAL', convertedMinor: '12500' }],
        }),
      },
      { url: observe, method: 'POST', body: { id: observation.id } },
    ]);
    renderPage(<OrderCostCard orderId={ORDER} mayEdit />);
    const table = await screen.findByRole('table', { name: t('web.cost_observations') });
    fireEvent.click(within(table).getByRole('button', { name: t('web.cost_correct') }));
    const form = within(screen.getByRole('form', { name: t('web.cost_correct') }));
    const submit = form.getByRole('button', { name: t('web.cost_correct') });
    expect(submit).toBeDisabled();
    fireEvent.click(form.getByLabelText(t('web.cost_withdraw_charge')));
    fireEvent.click(submit);
    await waitFor(() => {
      expect(api.calls.find(({ method }) => method === 'POST')?.body).toMatchObject({
        component: 'PROCUREMENT',
        amountMinor: null,
        reference: 'INV-1',
        supersedesId: observation.id,
      });
    });
  });

  it('restores a withdrawn statement by correcting the current revision, never its root', async () => {
    const withdrawal = {
      ...observation,
      id: '01920000-0000-7000-8000-000000000005',
      evidence: 'STATEMENT' as const,
      amountMinor: null,
      convertedMinor: null,
      supersedesId: observation.id,
    };
    const api = stubApi([
      {
        url,
        method: 'GET',
        body: cost({ observations: [{ ...observation, current: false }, withdrawal] }),
      },
      { url: observe, method: 'POST', body: { id: '01920000-0000-7000-8000-000000000006' } },
    ]);
    renderPage(<OrderCostCard orderId={ORDER} mayEdit />);
    const table = await screen.findByRole('table', { name: t('web.cost_observations') });
    fireEvent.click(within(table).getByRole('button', { name: t('web.cost_correct') }));
    const form = within(screen.getByRole('form', { name: t('web.cost_correct') }));
    expect(form.queryByLabelText(t('web.cost_withdraw_charge'))).toBeNull();
    const submit = form.getByRole('button', { name: t('web.cost_correct') });
    expect(submit).toBeDisabled();
    fireEvent.change(form.getByLabelText(t('web.cost_amount')), { target: { value: '۳۵۰' } });
    fireEvent.click(submit);
    await waitFor(() => {
      expect(api.calls.find(({ method }) => method === 'POST')?.body).toMatchObject({
        component: 'PROCUREMENT',
        evidence: 'STATEMENT',
        amountMinor: '350',
        currency: 'IRT',
        reference: 'INV-1',
        supersedesId: withdrawal.id,
      });
    });
  });

  it.each([true, false])(
    'keeps supplier corrections within the purchase currency and grant (%s)',
    async (mayCorrect) => {
      const linked = { ...observation, supplier: { currency: 'IRT' as const, mayCorrect } };
      const api = stubApi([
        { url, method: 'GET', body: cost({ observations: [linked] }) },
        { url: observe, method: 'POST', body: { id: observation.id } },
      ]);
      renderPage(<OrderCostCard orderId={ORDER} mayEdit />);
      const table = await screen.findByRole('table', { name: t('web.cost_observations') });
      const correct = within(table).queryByRole('button', { name: t('web.cost_correct') });
      expect(screen.getByLabelText(t('web.cost_currency'))).toBeEnabled();
      if (!mayCorrect) {
        expect(correct).toBeNull();
        return;
      }
      fireEvent.click(correct!);
      const form = within(screen.getByRole('form', { name: t('web.cost_correct') }));
      const currency = form.getByLabelText(t('web.cost_currency'));
      expect(currency).toBeDisabled();
      expect(currency).toHaveValue('IRT');
      fireEvent.change(form.getByLabelText(t('web.cost_amount')), { target: { value: '300' } });
      fireEvent.click(form.getByRole('button', { name: t('web.cost_correct') }));
      await waitFor(() =>
        expect(api.calls.find(({ method }) => method === 'POST')?.body).toMatchObject({
          currency: 'IRT',
          amountMinor: '300',
          supersedesId: observation.id,
        }),
      );
    },
  );

  it('states a cost in the currency’s own units, and refuses more decimals than it has', async () => {
    const api = stubApi([
      { url: API_PREFIX + COST_ROUTES.rules, method: 'GET', body: { items: [], nextCursor: null } },
      {
        url: `${API_PREFIX}/products?limit=100&sellable=true`,
        method: 'GET',
        body: { products: [], nextCursor: 'second-page' },
      },
      {
        url: `${API_PREFIX}/products?limit=100&cursor=second-page&sellable=true`,
        method: 'GET',
        body: { products: [product({ id: PRODUCT, title: 'پلن آزمایشی' })], nextCursor: null },
      },
      { url: API_PREFIX + COST_ROUTES.rules, method: 'POST', body: { id: observation.id } },
    ]);
    renderPage(<CostRules mayEdit />);
    expect(await screen.findByText(t('web.cost_rules_empty'))).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: t('web.cost_rule_add') }));
    const field = (label: Parameters<typeof t>[0]) => screen.getByLabelText(t(label));
    await waitFor(() => expect(field('web.cost_subject')).toBeInTheDocument());
    const submit = screen.getByRole('button', { name: t('web.cost_rule_save') });
    fireEvent.change(field('web.cost_subject'), { target: { value: PRODUCT } });
    fireEvent.change(field('web.cost_currency'), { target: { value: 'USD' } });
    expect(submit).toBeDisabled();
    fireEvent.change(field('web.cost_amount'), { target: { value: '2.505' } });
    expect(submit).toBeDisabled();
    fireEvent.change(field('web.cost_amount'), { target: { value: '۲.۵' } });
    fireEvent.click(submit);
    await waitFor(() => {
      expect(api.calls.find(({ method }) => method === 'POST')?.body).toMatchObject({
        subject: 'PRODUCT',
        subjectId: PRODUCT,
        amountMinor: '250',
        currency: 'USD',
      });
    });
  });

  it('keeps the timestamp and key for an unanswered observation, and changes both for a new one', async () => {
    const api = stubApi([
      { url, method: 'GET', body: cost({}) },
      { url: observe, method: 'POST', status: 502, body: { error: { code: 'test.unanswered' } } },
    ]);
    vi.setSystemTime(new Date('2026-12-20T10:00:00.000Z'));
    renderPage(<OrderCostCard orderId={ORDER} mayEdit />);
    const form = within(await screen.findByRole('form', { name: t('web.cost_observe') }));
    const submit = form.getByRole('button', { name: t('web.cost_observe') });
    const reference = form.getByLabelText(t('web.cost_reference'));
    fireEvent.change(reference, { target: { value: 'INV-1' } });
    fireEvent.change(form.getByLabelText(t('web.cost_amount')), { target: { value: '250' } });
    const observations = () => api.calls.filter(({ method }) => method === 'POST');
    fireEvent.click(submit);
    await waitFor(() => {
      expect(observations()).toHaveLength(1);
      expect(submit).toBeEnabled();
    });
    vi.setSystemTime(new Date('2026-12-20T11:00:00.000Z'));
    fireEvent.click(submit);
    await waitFor(() => {
      expect(observations()).toHaveLength(2);
      expect(submit).toBeEnabled();
    });
    expect(observations()[1]?.body).toEqual(observations()[0]?.body);

    fireEvent.change(reference, { target: { value: 'INV-2' } });
    fireEvent.click(submit);
    await waitFor(() => expect(observations()).toHaveLength(3));
    expect(observations()[2]?.body).toMatchObject({
      reference: 'INV-2',
      observedAt: '2026-12-20T11:00:00.000Z',
    });
    expect(observations()[2]?.body).not.toMatchObject({
      idempotencyKey: (observations()[0]?.body as { idempotencyKey: string }).idempotencyKey,
    });
  });
});

describe('trial cost access after a trial leaves the missing-cost list', () => {
  function show({ view = true, edit = true, delivered = true, purpose = 'TRIAL' } = {}) {
    const trial = order({
      id: ORDER,
      state: 'PAID',
      productId: null,
      purpose,
      settledAt: observation.observedAt,
      subtotalAmount: '0',
      totalAmount: '0',
      lineUnitPriceAmount: '0',
    });
    const api = stubApi([
      { url: '/orders/' + ORDER, method: 'GET', body: { order: trial } },
      {
        url,
        method: 'GET',
        ...(delivered
          ? {
              body: cost({
                movements: { ...cost({}).movements, listedMinor: '0', paidMinor: '0' },
                observations: [
                  {
                    ...observation,
                    component: 'PROVIDER',
                    evidence: 'STATEMENT',
                    reference: 'TR-1',
                    amountMinor: '0',
                    convertedMinor: '0',
                  },
                ],
                effective: [{ component: 'PROVIDER', basis: 'ACTUAL', convertedMinor: '0' }],
              }),
            }
          : {
              status: 404,
              body: { error: { kind: 'not_found', code: 'commerce.order_not_found' } },
            }),
      },
      { url: observe, method: 'POST', body: { id: PRODUCT } },
    ]);
    renderPage(
      <OrderDetailPage
        id={ORDER}
        denied={false}
        mayViewServices={false}
        mayViewPayments={false}
        mayViewCosts={view}
        mayEditCosts={edit}
      />,
    );
    return api;
  }

  it('allows the owner to correct a recorded zero using the existing observation', async () => {
    const api = show();
    const table = within(await screen.findByRole('table', { name: t('web.cost_observations') }));
    expect(table.getByText(/TR-1/u)).toBeVisible();
    expect(table.getByText(/^0$/u)).toBeVisible();
    fireEvent.click(table.getByRole('button', { name: t('web.cost_correct') }));
    const form = within(screen.getByRole('form', { name: t('web.cost_correct') }));
    fireEvent.change(form.getByLabelText(t('web.cost_amount')), { target: { value: '۳۵۰' } });
    fireEvent.click(form.getByRole('button', { name: t('web.cost_correct') }));
    await waitFor(() =>
      expect(api.calls.filter((c) => c.method === 'POST').map((c) => c.body)).toEqual([
        expect.objectContaining({
          component: 'PROVIDER',
          amountMinor: '350',
          evidence: 'STATEMENT',
          reference: 'TR-1',
          currency: 'IRT',
          supersedesId: observation.id,
        }),
      ]),
    );
  });

  it('shows evidence but no write controls for a read-only owner', async () => {
    show({ edit: false });
    expect(await screen.findByText(/TR-1/u)).toBeVisible();
    expect(screen.queryByRole('button', { name: t('web.cost_correct') })).toBeNull();
    expect(screen.queryByRole('form', { name: t('web.cost_observe') })).toBeNull();
  });

  it('leaves no cost controls for a trial the server has not found eligible', async () => {
    const api = show({ delivered: false });
    await waitFor(() => expect(api.calls.some((c) => c.url.includes(url))).toBe(true));
    await waitFor(() => expect(screen.queryByText(t('web.cost_order_title'))).toBeNull());
    expect(screen.queryByRole('form', { name: t('web.cost_observe') })).toBeNull();
  });

  it.each([
    { view: false, purpose: 'TRIAL' },
    { view: true, purpose: 'WHEEL_PRIZE' },
  ])('never requests costs for $purpose with view=$view', async (opts) => {
    const api = show(opts);
    await screen.findByRole('heading', { level: 1, name: /پلن یک‌ماهه/u });
    expect(api.calls.some((c) => c.url.includes(url))).toBe(false);
    expect(screen.queryByText(t('web.cost_order_title'))).toBeNull();
  });
});
