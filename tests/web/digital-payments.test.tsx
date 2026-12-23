import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  API_PREFIX,
  DIGITAL_PAYMENT_ROUTES,
  type DigitalRouteList,
  type DigitalRouteSettings,
  type DigitalRouteStatus,
} from '@nexa/contracts';
import { t } from '../../apps/web/src/i18n/web.fa';
import {
  DigitalPaymentRecordsPage,
  DigitalPaymentSettingsPage,
  DigitalReceiptRecordsPage,
} from '../../apps/web/src/pages/digital-payments';
import { renderPage, stubApi } from './harness';

const settings: DigitalRouteSettings = {
  enabled: true,
  minAmountMinor: '10',
  maxAmountMinor: '0',
  boundsCurrency: 'IRT',
  customerFeeBps: 0,
  sortOrder: 1,
  pendingLifetimeMinutes: 45,
  receiptRequired: false,
  activateAfterPayments: 0,
  deactivateAfterPayments: 0,
  activateAfterAccountDays: 0,
};
const stars: DigitalRouteStatus = {
  provider: 'TELEGRAM_STARS',
  channels: ['TELEGRAM_BOT', 'TELEGRAM_MINIAPP'],
  enabled: true,
  needsCorrection: false,
  latePaymentPolicy: 'NATIVE_REFUND',
  settings,
};
const bot: DigitalRouteList = {
  businessDomain: 'DIGITAL',
  purpose: 'DIGITAL_PURCHASE',
  salesEnabled: true,
  routes: [
    stars,
    {
      provider: 'WALLET',
      channels: [],
      enabled: false,
      needsCorrection: false,
      latePaymentPolicy: 'REVIEW',
      settings: null,
    },
  ],
};
const off = (patch: Partial<DigitalRouteStatus> = {}): DigitalRouteList => ({
  ...bot,
  routes: [{ ...stars, enabled: false, settings: { ...settings, enabled: false }, ...patch }],
});

describe('digital payment admin', () => {
  const name = t('web.payment_gateway_provider_telegram_stars');
  const button = (label: Parameters<typeof t>[0]) =>
    screen.findByRole('button', { name: `${t(label)} ${name}` });

  it('gives each working method one state, and says which methods cannot take digital payments', async () => {
    stubApi([{ url: DIGITAL_PAYMENT_ROUTES.settings, body: { ...bot, salesEnabled: false } }]);
    renderPage(<DigitalPaymentSettingsPage denied={false} mayEdit={false} />);
    const table = await screen.findByRole('table', { name: t('web.digital_payment_settings') });
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((cell) => cell.textContent),
    ).toEqual([
      t('web.digital_payment_provider'),
      t('web.digital_payment_channel'),
      t('web.payment_gateway_state'),
      t('web.digital_payment_late_policy'),
      t('web.digital_payment_settings'),
    ]);
    expect(within(table).getByText(t('web.payment_gateway_active_public'))).toBeVisible();
    // Listed by name with the technical reason, and never with a switch that would do nothing.
    expect(within(table).queryByText(t('web.digital_payment_wallet'))).toBeNull();
    expect(screen.getByText(t('web.digital_payment_wallet'))).toBeVisible();
    expect(screen.getByText(t('web.digital_payment_unavailable_reason'))).toBeVisible();
    expect(screen.getByText(t('web.digital_payment_sales_off'))).toBeVisible();
    // A reader sees the details and changes nothing.
    expect(
      screen.queryByRole('button', { name: `${t('web.digital_payment_disable')} ${name}` }),
    ).toBeNull();
    fireEvent.click(await button('web.digital_payment_details'));
    expect(screen.getByText(t('web.digital_payment_pending_minutes'))).toBeVisible();
  });

  it('switches a method off at once, and on after one question', async () => {
    const api = stubApi([
      { url: DIGITAL_PAYMENT_ROUTES.settings, method: 'GET', body: bot },
      { url: DIGITAL_PAYMENT_ROUTES.settings, method: 'POST', body: { changed: true } },
    ]);
    const page = renderPage(<DigitalPaymentSettingsPage denied={false} mayEdit />);
    fireEvent.click(await button('web.digital_payment_disable'));
    await screen.findByText(t('web.saved'));
    expect(api.calls.find(({ method }) => method === 'POST')).toMatchObject({
      body: { provider: 'TELEGRAM_STARS', settings: { ...settings, enabled: false } },
    });
    page.unmount();

    // Stored with a fee the Stars checkout cannot charge: it says so, and enabling corrects it.
    const again = stubApi([
      {
        url: DIGITAL_PAYMENT_ROUTES.settings,
        method: 'GET',
        body: off({
          needsCorrection: true,
          settings: { ...settings, customerFeeBps: 25, receiptRequired: true },
        }),
      },
      { url: DIGITAL_PAYMENT_ROUTES.settings, method: 'POST', body: { changed: true } },
    ]);
    renderPage(<DigitalPaymentSettingsPage denied={false} mayEdit />);
    fireEvent.click(await button('web.digital_payment_enable'));
    expect(screen.getByText(t('web.digital_payment_needs_correction'))).toBeVisible();
    expect(again.calls.some(({ method }) => method === 'POST')).toBe(false);
    const dialog = screen.getByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: t('web.digital_payment_enable') }));
    await screen.findByText(t('web.saved'));
    expect(again.calls.find(({ method }) => method === 'POST')).toMatchObject({
      body: { settings: { ...settings, rolloutAudience: 'ALL' } },
    });
  });

  it('asks for the limits first when a method was never set up', async () => {
    const api = stubApi([
      { url: DIGITAL_PAYMENT_ROUTES.settings, method: 'GET', body: off({ settings: null }) },
    ]);
    renderPage(<DigitalPaymentSettingsPage denied={false} mayEdit />);
    fireEvent.click(await button('web.digital_payment_enable'));
    expect(screen.getByLabelText(new RegExp(t('web.digital_payment_currency')))).toBeVisible();
    // Neither can be honoured by this method, so neither is offered.
    expect(
      screen.queryByLabelText(new RegExp(t('web.digital_payment_receipt_required'))),
    ).toBeNull();
    expect(screen.queryByText(t('web.digital_payment_fee'))).toBeNull();
    expect(api.calls.every(({ method }) => method === 'GET')).toBe(true);
  });

  it('submits saved domain fields and displays an unchanged result explicitly', async () => {
    const api = stubApi([
      { url: DIGITAL_PAYMENT_ROUTES.settings, method: 'GET', body: bot },
      { url: DIGITAL_PAYMENT_ROUTES.settings, method: 'POST', body: { changed: false } },
    ]);
    renderPage(<DigitalPaymentSettingsPage denied={false} mayEdit />);
    const starsName = t('web.payment_gateway_provider_telegram_stars');
    fireEvent.click(
      await screen.findByRole('button', {
        name: `${t('web.digital_payment_settings_edit')} ${starsName}`,
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: t('web.save') }));
    await screen.findByText(t('web.digital_payment_unchanged'));
    expect(api.calls.find(({ method }) => method === 'POST')).toMatchObject({
      body: {
        provider: 'TELEGRAM_STARS',
        settings: bot.routes[0]?.settings,
        idempotencyKey: expect.any(String),
      },
    });
  });

  it('offers the separate admin-only rollout mode for a digital payment route', async () => {
    const api = stubApi([
      { url: DIGITAL_PAYMENT_ROUTES.settings, method: 'GET', body: bot },
      { url: DIGITAL_PAYMENT_ROUTES.settings, method: 'POST', body: { changed: true } },
    ]);
    renderPage(<DigitalPaymentSettingsPage denied={false} mayEdit />);
    const starsName = t('web.payment_gateway_provider_telegram_stars');
    fireEvent.click(
      await screen.findByRole('button', {
        name: `${t('web.digital_payment_settings_edit')} ${starsName}`,
      }),
    );
    fireEvent.change(screen.getByRole('combobox', { name: t('web.payment_gateway_state') }), {
      target: { value: 'AUTHORIZED_ADMINS' },
    });
    fireEvent.click(screen.getByRole('button', { name: t('web.save') }));
    await screen.findByText(t('web.saved'));
    expect(api.calls.find(({ method }) => method === 'POST')).toMatchObject({
      body: {
        provider: 'TELEGRAM_STARS',
        settings: { enabled: true, rolloutAudience: 'AUTHORIZED_ADMINS' },
      },
    });
  });

  it('renders only the two safe projections and follows the financial cursor', async () => {
    const id = 'a7d61c73-4f4a-453c-af41-6ee7d9d36ce2';
    const orderId = 'c952d624-f107-4888-beab-4259c86808c3';
    const receiptId = 'e3785b6b-1c89-4d24-8c22-5d26a773749f';
    const createdAt = '2026-12-19T10:00:00.000Z';
    const api = stubApi([
      {
        url: DIGITAL_PAYMENT_ROUTES.payments,
        body: {
          businessDomain: 'DIGITAL',
          items: [
            {
              id,
              orderId,
              method: 'GATEWAY',
              state: 'PENDING',
              provider: 'TELEGRAM_STARS',
              amount: { amountMinor: '100', currency: 'IRT' },
              createdAt,
            },
          ],
          nextCursor: id,
        },
      },
      {
        url: `${DIGITAL_PAYMENT_ROUTES.payments}?cursor=${id}`,
        body: { businessDomain: 'DIGITAL', items: [], nextCursor: null },
      },
      {
        url: DIGITAL_PAYMENT_ROUTES.receipts,
        body: {
          businessDomain: 'DIGITAL',
          items: [{ id: receiptId, paymentId: id, kind: 'PHOTO', createdAt }],
          nextCursor: null,
        },
      },
    ]);
    renderPage(
      <>
        <DigitalPaymentRecordsPage denied={false} mayViewOrders mayViewReceipts={false} />
        <DigitalReceiptRecordsPage denied={false} mayViewPayments={false} />
      </>,
    );
    const payments = await screen.findByRole('table', { name: t('web.digital_payments') });
    const receipts = await screen.findByRole('table', { name: t('web.digital_receipts') });
    expect(
      within(payments).getAllByRole('button', { name: t('web.copy_internal_id') }),
    ).toHaveLength(1);
    // The order's id is with the payment's details, beside the way to the order.
    fireEvent.click(
      within(payments).getByRole('button', { name: t('web.digital_payment_record_details') }),
    );
    const details = screen.getByRole('dialog', { name: t('web.digital_payment_record_details') });
    expect(
      within(details).getAllByRole('button', { name: t('web.copy_internal_id') }),
    ).toHaveLength(2);
    expect(
      within(details).getByRole('link', { name: t('web.digital_payment_open_order') }),
    ).toHaveAttribute('href', `/virtual-services/orders/${orderId}`);
    fireEvent.click(within(details).getByRole('button', { name: t('web.close') }));
    expect(
      within(receipts).getAllByRole('button', { name: t('web.copy_internal_id') }),
    ).toHaveLength(2);
    expect(screen.queryByText(id)).toBeNull();
    expect(screen.queryByText(orderId)).toBeNull();
    expect(screen.queryByText(receiptId)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: t('web.digital_payment_next_page') }));
    expect(await screen.findByText(t('web.digital_payment_empty'))).toBeVisible();
    expect(api.calls.map(({ url }) => url)).toContain(
      `${API_PREFIX}${DIGITAL_PAYMENT_ROUTES.payments}?cursor=${id}`,
    );
  });

  it('keeps stale settings and offers retry on a transient error, then hides them on refusal', async () => {
    const url = DIGITAL_PAYMENT_ROUTES.settings;
    const tableName = t('web.digital_payment_settings');
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    stubApi([{ url, body: bot }]);
    render(
      <QueryClientProvider client={client}>
        <DigitalPaymentSettingsPage denied={false} mayEdit />
      </QueryClientProvider>,
    );
    expect(await screen.findByRole('table', { name: tableName })).toBeVisible();

    stubApi([{ url, status: 503, body: {} }]);
    await act(() => client.invalidateQueries({ queryKey: ['digital-payment-routes'] }));
    expect(await screen.findByText(t('web.refresh_failed'))).toBeVisible();
    expect(screen.getByRole('table', { name: tableName })).toBeVisible();

    stubApi([{ url, status: 403, body: {} }]);
    fireEvent.click(screen.getByRole('button', { name: t('web.retry') }));
    expect(await screen.findByText(t('web.no_permission'))).toBeVisible();
    expect(screen.queryByRole('table', { name: tableName })).toBeNull();
    expect(screen.queryByRole('button', { name: t('web.retry') })).toBeNull();
  });

  it('does not request financial projections or route configuration when the page is denied', () => {
    const api = stubApi([]);
    renderPage(
      <>
        <DigitalPaymentSettingsPage denied mayEdit={false} />
        <DigitalPaymentRecordsPage denied mayViewOrders={false} mayViewReceipts={false} />
        <DigitalReceiptRecordsPage denied mayViewPayments={false} />
      </>,
    );
    expect(screen.getAllByText(t('web.no_permission'))).toHaveLength(3);
    expect(api.calls).toEqual([]);
  });
});
