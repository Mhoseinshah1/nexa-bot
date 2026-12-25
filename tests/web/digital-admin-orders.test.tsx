import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { API_PREFIX, type PermissionKey } from '@nexa/contracts';
import { resolve } from '../../apps/web/src/app';
import { t } from '../../apps/web/src/i18n/web.fa';
import { renderPage, stubApi } from './harness';

const ORDER = {
  id: '01900000-0000-7000-8000-000000000001',
  code: '23ABCD78',
  state: 'PAID',
  fulfillment: 'REFUND_REQUESTED',
  createdAt: '2026-12-20T12:00:00.123456Z',
  settledAt: '2026-12-20T13:00:00.000Z',
};
const TOTALS = {
  AWAITING_DELIVERY: 4,
  PARTIALLY_DELIVERED: 1,
  DELIVERED: 250,
  REFUND_REQUESTED: 1,
  UNRECORDED: 0,
};
const PATH = '/virtual-services/orders';
const URL = `${API_PREFIX}/virtual-services/orders`;

function renderRoute(
  path: string,
  permissions: readonly PermissionKey[] = ['digital.orders.view'],
) {
  return renderPage(<>{resolve({ path, query: new URLSearchParams() }, permissions).element}</>);
}

afterEach(() => vi.unstubAllGlobals());

describe('virtual services overview', () => {
  it('shows permitted cards and links recent scoped orders without exposing internal IDs', async () => {
    const api = stubApi([
      {
        url: URL,
        body: { businessDomain: 'DIGITAL', items: [ORDER], nextCursor: null, totals: TOTALS },
      },
    ]);
    renderRoute('/virtual-services/overview');
    const cards = within(
      screen.getByRole('navigation', { name: t('web.navgroup_virtual_services') }),
    );
    // The orders, and the periods of the timed ones: both are read under the same permission.
    expect(cards.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([
      PATH,
      '/virtual-services/subscriptions',
    ]);
    expect(await screen.findByRole('link', { name: ORDER.code })).toHaveAttribute(
      'href',
      `${PATH}/${ORDER.id}`,
    );
    expect(screen.queryByText(ORDER.id)).not.toBeInTheDocument();
    expect(screen.getByText(t('web.digital_order_refund_requested'))).toBeInTheDocument();
    expect(api.calls.map(({ url }) => url)).toEqual([URL]);
  });

  it('does not request orders or inventory for a payment-only operator', () => {
    const api = stubApi([]);
    renderRoute('/virtual-services/overview', ['digital.payments.view']);
    const cards = within(
      screen.getByRole('navigation', { name: t('web.navgroup_virtual_services') }),
    );
    expect(cards.getAllByRole('link')).toHaveLength(1);
    expect(screen.queryByText(t('web.c360ws_latest_orders'))).not.toBeInTheDocument();
    expect(api.calls).toEqual([]);
  });
});

describe('digital admin orders', () => {
  it.each([PATH, `${PATH}/${ORDER.id}`])('denies VPN-only administrators at %s', (path) => {
    const api = stubApi([]);
    renderRoute(path, ['orders.view']);
    expect(screen.getByText(t('web.no_permission'))).toBeInTheDocument();
    expect(api.calls).toEqual([]);
  });

  it('links a paid digital order and pages the allow-listed order records only', async () => {
    const later = {
      ...ORDER,
      id: '01900000-0000-7000-8000-000000000002',
      code: null,
      state: 'AWAITING_PAYMENT',
      fulfillment: null,
    };
    const api = stubApi([
      {
        url: URL,
        body: {
          businessDomain: 'DIGITAL',
          items: [ORDER],
          nextCursor: 'next-page',
          totals: TOTALS,
        },
      },
      {
        url: `${URL}?cursor=next-page`,
        body: { businessDomain: 'DIGITAL', items: [later], nextCursor: null, totals: TOTALS },
      },
    ]);
    renderRoute(PATH);
    expect(await screen.findByRole('link', { name: ORDER.code })).toHaveAttribute(
      'href',
      `${PATH}/${ORDER.id}`,
    );
    const orders = within(screen.getByRole('table'));
    expect(orders.getByText(t('web.order_state_paid'))).toBeInTheDocument();
    expect(orders.getByText(t('web.digital_order_refund_requested'))).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: t('web.digital_payment_next_page') }));
    expect(await screen.findByRole('link', { name: t('web.record_open') })).toHaveAttribute(
      'href',
      `${PATH}/${later.id}`,
    );
    expect(screen.queryByText(later.id)).not.toBeInTheDocument();
    expect(
      within(screen.getByRole('table')).getByText(t('web.digital_order_no_fulfillment')),
    ).toBeInTheDocument();
    expect(api.calls.map((call) => call.method)).toEqual(['GET', 'GET']);
  });

  it('applies scoped filters on the first page, clears them, and hides the customer field without permission', async () => {
    const page = { businessDomain: 'DIGITAL', items: [ORDER], nextCursor: null, totals: TOTALS };
    const api = stubApi([
      { url: `${URL}?state=PAID&product=Frozen`, body: { ...page, items: [] } },
      { url: URL, body: page },
    ]);
    renderRoute(PATH);
    await screen.findByRole('link', { name: ORDER.code });
    expect(screen.queryByLabelText(t('web.digital_order_customer_filter'))).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(t('web.status')), { target: { value: 'PAID' } });
    fireEvent.change(screen.getByLabelText(t('web.digital_inventory_product')), {
      target: { value: 'Frozen' },
    });
    fireEvent.click(screen.getByRole('button', { name: t('web.filters_show_result') }));
    expect(await screen.findByText(t('web.digital_orders_empty'))).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: t('web.filters_clear_all') }));
    expect(screen.getByLabelText(t('web.status'))).toHaveValue('');
    expect(await screen.findByRole('link', { name: ORDER.code })).toBeInTheDocument();
    expect(api.calls.some(({ url }) => url === `${URL}?state=PAID&product=Frozen`)).toBe(true);
  });

  it('switches the delivery state with the server’s totals, keeping the other filters', async () => {
    const page = { businessDomain: 'DIGITAL', items: [ORDER], nextCursor: null, totals: TOTALS };
    const api = stubApi([{ url: URL, body: page }]);
    renderRoute(PATH);
    await screen.findByRole('link', { name: ORDER.code });
    const group = within(screen.getByRole('group', { name: t('web.digital_order_fulfillment') }));
    // Not the one row of the page: every order the other filters hold.
    expect(group.getByRole('button', { name: new RegExp(`^${t('web.all')}`) })).toHaveTextContent(
      '256',
    );
    const delivered = group.getByRole('button', {
      name: new RegExp(`^${t('web.digital_order_delivered')}`),
    });
    expect(delivered).toHaveTextContent('250');
    fireEvent.change(screen.getByLabelText(t('web.status')), { target: { value: 'PAID' } });
    fireEvent.click(screen.getByRole('button', { name: t('web.filters_show_result') }));
    fireEvent.click(delivered);
    await vi.waitFor(() =>
      expect(api.calls.at(-1)?.url).toBe(`${URL}?state=PAID&fulfillment=DELIVERED`),
    );
    expect(delivered).toHaveAttribute('aria-pressed', 'true');
  });

  it('renders the actual frozen line and leaves settlement and fulfillment actions absent', async () => {
    stubApi([
      {
        url: `${URL}/${ORDER.id}`,
        body: {
          businessDomain: 'DIGITAL',
          order: { ...ORDER, code: null },
          lines: [
            {
              productTitle: 'محصول آزمایشی',
              variantTitle: 'گونهٔ آزمایشی',
              quantity: 3,
              channel: 'TELEGRAM_BOT',
            },
          ],
          uncertainPaymentId: null,
        },
      },
    ]);
    renderRoute(`${PATH}/${ORDER.id}`);
    expect(await screen.findByText('محصول آزمایشی')).toBeInTheDocument();
    expect(screen.getByText('گونهٔ آزمایشی')).toBeInTheDocument();
    expect(screen.queryByText(ORDER.id)).not.toBeInTheDocument();
    expect(screen.getByText(t('web.digital_payment_channel_bot'))).toBeInTheDocument();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });

  it('closes an uncertain payment only with a note and the statement, and never offers a paid button', async () => {
    const payment = '01900000-0000-7000-8000-0000000000aa';
    const api = stubApi([
      {
        url: `${URL}/${ORDER.id}`,
        body: {
          businessDomain: 'DIGITAL',
          order: { ...ORDER, state: 'AWAITING_PAYMENT', fulfillment: null, settledAt: null },
          lines: [],
          uncertainPaymentId: payment,
        },
      },
      {
        url: `${API_PREFIX}/virtual-services/payments/close-uncertain`,
        method: 'POST',
        body: { closed: true },
      },
    ]);
    renderRoute(`${PATH}/${ORDER.id}`);
    const button = await screen.findByRole('button', {
      name: t('web.digital_order_uncertain_close'),
    });
    expect(screen.getAllByRole('button')).toEqual([button]);
    expect(button).toBeDisabled();
    fireEvent.change(screen.getByLabelText(t('web.digital_order_uncertain_note')), {
      target: { value: 'looked at the bot, nothing there' },
    });
    expect(button).toBeDisabled();
    fireEvent.click(screen.getByLabelText(t('web.digital_order_uncertain_checked')));
    fireEvent.click(button);
    expect(await screen.findByText(t('web.digital_order_uncertain_closed'))).toBeInTheDocument();
    const sent = api.calls.filter((call) => call.method === 'POST');
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).toEqual({
      paymentId: payment,
      note: 'looked at the bot, nothing there',
      confirm: 'NO_CHARGE_FOUND',
      idempotencyKey: expect.any(String),
    });
  });
});
