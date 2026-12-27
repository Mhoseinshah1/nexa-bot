import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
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
/** What every method carries, and Stars and the wallet leave empty. */
const bare = { missing: [], secrets: [], callbackUrl: null, lastCheck: null, config: {} };
const stars: DigitalRouteStatus = {
  ...bare,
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
      ...bare,
      provider: 'WALLET',
      channels: ['EXTERNAL_WEB'],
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

const orderId = 'c952d624-f107-4888-beab-4259c86808c3';
const subject = {
  orderId,
  orderCode: 'ORD-12',
  productTitle: 'اشتراک موسیقی',
  orderAmount: { amountMinor: '90', currency: 'IRT' },
  customer: {
    id: '7d0a4b52-3f0e-4c55-9a54-4f0f2b7a1c11',
    telegramUserId: '500100',
    name: 'سارا',
  },
  state: 'PENDING',
  fulfillment: null,
};

describe('digital payment admin', () => {
  const name = t('web.payment_gateway_provider_telegram_stars');
  const button = (label: Parameters<typeof t>[0]) =>
    screen.findByRole('button', { name: `${t(label)} ${name}` });

  it('gives every method one state and says where the shop may offer it', async () => {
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
    // Stars are taken inside Telegram and everything else at the shop's web address.
    expect(within(table).getByText(t('web.digital_payment_wallet'))).toBeVisible();
    expect(within(table).getByText(t('web.digital_payment_channel_external'))).toBeVisible();
    expect(within(table).getByText(t('web.payment_gateway_disabled'))).toBeVisible();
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
    const receiptId = 'e3785b6b-1c89-4d24-8c22-5d26a773749f';
    const createdAt = '2026-12-19T10:00:00.000Z';
    const api = stubApi([
      {
        url: DIGITAL_PAYMENT_ROUTES.payments,
        body: {
          businessDomain: 'DIGITAL',
          items: [
            {
              ...subject,
              id,
              code: 'PAY-7',
              method: 'TELEGRAM_STARS',
              amount: { amountMinor: '100', currency: 'IRT' },
              paidLate: false,
              receipts: 0,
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
          items: [
            {
              ...subject,
              id: receiptId,
              paymentId: id,
              paymentCode: 'PAY-7',
              method: 'MANUAL_TRANSFER',
              kind: 'PHOTO',
              createdAt,
            },
          ],
          nextCursor: null,
        },
      },
    ]);
    renderPage(
      <>
        <DigitalPaymentRecordsPage
          denied={false}
          mayViewOrders
          mayViewReceipts={false}
          mayReview={false}
        />
        <DigitalReceiptRecordsPage denied={false} mayViewPayments={false} />
      </>,
    );
    const payments = await screen.findByRole('table', { name: t('web.digital_payments') });
    const receipts = await screen.findByRole('table', { name: t('web.digital_receipts') });
    expect(
      within(payments).queryAllByRole('button', { name: t('web.copy_internal_id') }),
    ).toHaveLength(0);
    // Who paid, for what, and the order's own amount: no second page is needed for any of them.
    expect(within(payments).getByText('سارا')).toBeVisible();
    expect(within(payments).getByText(subject.productTitle)).toBeVisible();
    expect(within(receipts).getByText('سارا')).toBeVisible();
    // The order's id is with the payment's details, beside the way to the order.
    fireEvent.click(
      within(payments).getByRole('button', {
        name: `${t('web.digital_payment_record_details')} PAY-7`,
      }),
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
    ).toHaveLength(1);
    expect(screen.queryByText(id)).toBeNull();
    expect(screen.queryByText(orderId)).toBeNull();
    expect(screen.queryByText(receiptId)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: t('web.digital_payment_next_page') }));
    expect(await screen.findByText(t('web.digital_payment_empty'))).toBeVisible();
    expect(api.calls.map(({ url }) => url)).toContain(
      `${API_PREFIX}${DIGITAL_PAYMENT_ROUTES.payments}?cursor=${id}`,
    );
  });

  it('sends a gateway its own keys, never shows one back, and says what is still missing', async () => {
    const gateway: DigitalRouteStatus = {
      ...stars,
      provider: 'NOWPAYMENTS',
      channels: ['EXTERNAL_WEB'],
      enabled: false,
      settings: { ...settings, enabled: false },
      missing: ['API_KEY'],
      secrets: [
        { secret: 'API_KEY', required: true, setAt: null },
        { secret: 'WEBHOOK_SECRET', required: true, setAt: '2026-12-19T10:00:00.000Z' },
      ],
      callbackUrl: 'https://shop.example/payments/webhook/digital/nowpayments/x',
    };
    const api = stubApi([
      { url: DIGITAL_PAYMENT_ROUTES.settings, method: 'GET', body: { ...bot, routes: [gateway] } },
      { url: DIGITAL_PAYMENT_ROUTES.secret, body: { setAt: '2026-12-20T10:00:00.000Z' } },
      { url: DIGITAL_PAYMENT_ROUTES.check, body: { result: 'ok', at: '2026-12-20T10:00:00.000Z' } },
    ]);
    renderPage(<DigitalPaymentSettingsPage denied={false} mayEdit />);
    // Switching on a method that lacks a key opens what it lacks, and sends nothing.
    const provider = t('web.payment_gateway_provider_nowpayments');
    fireEvent.click(
      await screen.findByRole('button', { name: `${t('web.digital_payment_enable')} ${provider}` }),
    );
    expect(api.calls.every(({ method }) => method === 'GET')).toBe(true);
    const keyField = screen.getByLabelText(new RegExp(`^${t('web.digital_gateway_api_key')}`));
    expect(keyField).toHaveValue('');
    expect(screen.getByText(gateway.callbackUrl ?? '')).toBeVisible();
    fireEvent.change(keyField, { target: { value: ' np-digital-key ' } });
    fireEvent.click(
      screen.getByRole('button', { name: `${t('web.save')} ${t('web.digital_gateway_api_key')}` }),
    );
    await vi.waitFor(() => expect(keyField).toHaveValue(''));
    expect(api.calls.find(({ url }) => url.endsWith(DIGITAL_PAYMENT_ROUTES.secret))).toMatchObject({
      body: { provider: 'NOWPAYMENTS', secret: 'API_KEY', value: 'np-digital-key' },
    });
    fireEvent.click(screen.getByRole('button', { name: t('web.digital_gateway_check') }));
    expect(await screen.findByText(new RegExp(t('web.digital_gateway_check_ok')))).toBeVisible();
  });

  it('searches the payments on the server, exports the same search, and reviews a transfer', async () => {
    const id = 'a7d61c73-4f4a-453c-af41-6ee7d9d36ce2';
    const api = stubApi([
      {
        url: DIGITAL_PAYMENT_ROUTES.payments,
        method: 'GET',
        body: {
          businessDomain: 'DIGITAL',
          items: [
            {
              ...subject,
              id,
              code: 'PAY-7',
              method: 'MANUAL_TRANSFER',
              amount: { amountMinor: '100', currency: 'IRT' },
              paidLate: true,
              receipts: 1,
              createdAt: '2026-12-19T10:00:00.000Z',
            },
          ],
          nextCursor: null,
        },
      },
      { url: DIGITAL_PAYMENT_ROUTES.reviewReceipt, method: 'POST', body: { state: 'CONFIRMED' } },
    ]);
    renderPage(
      <DigitalPaymentRecordsPage denied={false} mayViewOrders mayViewReceipts mayReview />,
    );
    const details = `${t('web.digital_payment_record_details')} PAY-7`;
    await screen.findByRole('button', { name: details });
    fireEvent.change(screen.getByLabelText(t('web.digital_payment_search')), {
      target: { value: 'سارا' },
    });
    fireEvent.change(screen.getByLabelText(t('web.digital_payment_provider')), {
      target: { value: 'MANUAL_TRANSFER' },
    });
    fireEvent.click(screen.getByRole('button', { name: t('web.filters_show_result') }));
    const query = `q=${encodeURIComponent('سارا')}&method=MANUAL_TRANSFER`;
    await vi.waitFor(() => expect(api.calls.at(-1)?.url).toContain(query));
    expect(screen.getByRole('link', { name: t('web.digital_payment_export') })).toHaveAttribute(
      'href',
      expect.stringContaining(`${DIGITAL_PAYMENT_ROUTES.paymentsExport}?${query}`),
    );

    fireEvent.click(await screen.findByRole('button', { name: details }));
    expect(screen.getByText(t('web.digital_payment_paid_late_help'))).toBeVisible();
    const approve = screen.getByRole('button', { name: t('web.digital_transfer_approve') });
    expect(approve).toBeDisabled();
    fireEvent.change(screen.getByLabelText(new RegExp(t('web.digital_transfer_note'))), {
      target: { value: 'در صورت‌حساب بود' },
    });
    fireEvent.click(approve);
    await vi.waitFor(() =>
      expect(api.calls.find(({ method }) => method === 'POST')).toMatchObject({
        body: { paymentId: id, decision: 'APPROVE', note: 'در صورت‌حساب بود' },
      }),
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
        <DigitalPaymentRecordsPage
          denied
          mayViewOrders={false}
          mayViewReceipts={false}
          mayReview={false}
        />
        <DigitalReceiptRecordsPage denied mayViewPayments={false} />
      </>,
    );
    expect(screen.getAllByText(t('web.no_permission'))).toHaveLength(3);
    expect(api.calls).toEqual([]);
  });
});
