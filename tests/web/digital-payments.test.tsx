import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { API_PREFIX, DIGITAL_PAYMENT_ROUTES, type DigitalRouteList } from '@nexa/contracts';
import { t } from '../../apps/web/src/i18n/web.fa';
import {
  DigitalPaymentRecordsPage,
  DigitalPaymentSettingsPage,
  DigitalReceiptRecordsPage,
} from '../../apps/web/src/pages/digital-payments';
import { renderPage, stubApi } from './harness';

const bot: DigitalRouteList = {
  businessDomain: 'DIGITAL',
  channel: 'TELEGRAM_BOT',
  policyVersion: 1,
  purpose: 'DIGITAL_PURCHASE',
  routes: [
    {
      provider: 'TELEGRAM_STARS',
      supported: true,
      enabled: true,
      eligible: true,
      latePaymentPolicy: 'NATIVE_REFUND',
      blockers: [],
      settings: {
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
      },
    },
    {
      provider: 'WALLET',
      supported: true,
      enabled: false,
      eligible: false,
      latePaymentPolicy: 'REVIEW',
      blockers: ['DOMAIN_DISABLED', 'CHANNEL_POLICY'],
      settings: null,
    },
  ],
};

describe('digital payment admin', () => {
  it('distinguishes preview and wallet refusal, and loads the immutable policy for the selected channel', async () => {
    const stars = bot.routes[0]!;
    stubApi([
      { url: `${DIGITAL_PAYMENT_ROUTES.settings}?channel=TELEGRAM_BOT`, body: bot },
      {
        url: `${DIGITAL_PAYMENT_ROUTES.settings}?channel=EXTERNAL_WEB`,
        body: {
          ...bot,
          channel: 'EXTERNAL_WEB',
          routes: [{ ...stars, eligible: false, blockers: ['CHANNEL_POLICY'] }],
        },
      },
    ]);
    renderPage(<DigitalPaymentSettingsPage denied={false} mayEdit={false} />);
    const table = await screen.findByRole('table', { name: t('web.digital_payment_settings') });
    const starsName = t('web.payment_gateway_provider_telegram_stars');
    const details = t('web.digital_payment_details');
    const starsRow = within(table)
      .getByRole('button', { name: `${details} ${starsName}` })
      .closest('tr')!;
    expect(within(starsRow).getByText(t('web.digital_payment_eligible_yes'))).toBeVisible();
    const walletRow = within(table)
      .getByRole('button', { name: `${details} ${t('web.digital_payment_wallet')}` })
      .closest('tr')!;
    expect(within(walletRow).getByText(t('web.digital_payment_block_channel'))).toBeVisible();
    expect(screen.getByText(t('web.digital_payment_policy_preview'))).toBeVisible();

    fireEvent.change(screen.getByLabelText(t('web.digital_payment_channel')), {
      target: { value: 'EXTERNAL_WEB' },
    });
    await waitFor(() => {
      const row = screen.getByRole('button', { name: `${details} ${starsName}` }).closest('tr')!;
      expect(within(row).getByText(t('web.digital_payment_block_channel'))).toBeVisible();
    });
    expect(
      screen.queryByRole('button', { name: new RegExp(t('web.digital_payment_settings_edit')) }),
    ).toBeNull();
    fireEvent.click(
      screen.getByRole('button', { name: `${t('web.digital_payment_details')} ${starsName}` }),
    );
    expect(screen.getByText(t('web.digital_payment_pending_minutes'))).toBeVisible();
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
        <DigitalPaymentRecordsPage denied={false} />
        <DigitalReceiptRecordsPage denied={false} />
      </>,
    );
    const payments = await screen.findByRole('table', { name: t('web.digital_payments') });
    const receipts = await screen.findByRole('table', { name: t('web.digital_receipts') });
    expect(
      within(payments).getAllByRole('button', { name: t('web.copy_internal_id') }),
    ).toHaveLength(2);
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
    expect(screen.queryByLabelText(t('web.digital_payment_channel'))).toBeNull();
    expect(screen.queryByRole('button', { name: t('web.retry') })).toBeNull();
  });

  it('does not request financial projections or route configuration when the page is denied', () => {
    const api = stubApi([]);
    renderPage(
      <>
        <DigitalPaymentSettingsPage denied mayEdit={false} />
        <DigitalPaymentRecordsPage denied />
        <DigitalReceiptRecordsPage denied />
      </>,
    );
    expect(screen.getAllByText(t('web.no_permission'))).toHaveLength(3);
    expect(api.calls).toEqual([]);
  });
});
