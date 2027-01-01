import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RESELLER_API_PREFIX,
  RESELLER_PANEL_ROUTES,
  type MiniAppGatewayAttempt,
} from '@nexa/contracts';
import { t } from '../../apps/web/src/i18n/web.fa';
import { TopupCard } from '../../apps/web/src/reseller/pages/wallet-topup';
import { renderPage, stubApi } from './harness';

const routes = RESELLER_PANEL_ROUTES;
const paymentId = 'c0c00000-0000-7000-8000-000000000001';
const paymentUrl = `${RESELLER_API_PREFIX}${routes.payment.replace(':paymentId', paymentId)}`;
const amount = { amountMinor: '250000', currency: 'IRT' } as const;
const webUrl = 'https://pay.tonpays.org/i/TP-HOSTED-FIXTURE';
const telegramUrl = 'https://t.me/TonPaysInvoiceApp?start=TP-HOSTED-FIXTURE';
type GatewayFixture = Omit<MiniAppGatewayAttempt, 'inAppInvoice'>;

const attempt = {
  paymentId,
  orderId: null,
  provider: 'TONPAYS_V2',
  invoiceReady: true,
  payUrl: null,
  paysInChat: false,
  expiresAt: '2026-12-22T13:00:00.000Z',
} satisfies GatewayFixture;

const hosted = {
  kind: 'HOSTED',
  status: 'pending',
  finalAmountRial: '2509251',
  paidAmountRial: '0',
  remainingAmountRial: '2509251',
  overpaymentAmountRial: null,
  rejectionCode: null,
  refundStatus: null,
  webUrl,
  telegramUrl,
};

function openTopup(status: { readonly body: unknown }, supplied: GatewayFixture = attempt) {
  const api = stubApi([
    {
      url: `${RESELLER_API_PREFIX}${routes.wallet}`,
      method: 'GET',
      body: { balance: amount, presets: [amount], minimum: null, maximum: null },
    },
    {
      url: `${RESELLER_API_PREFIX}${routes.walletTopupQuote}`,
      method: 'POST',
      body: {
        outcome: 'ROUTES',
        amount,
        routes: [
          {
            provider: supplied.provider,
            kind: 'GATEWAY',
            name: 'TonPays',
            paysInChat: false,
            giftPercent: 0,
          },
        ],
      },
    },
    {
      url: `${RESELLER_API_PREFIX}${routes.walletTopup}`,
      method: 'POST',
      body: { kind: 'GATEWAY', attempt: supplied },
    },
    { ...status, url: paymentUrl, method: 'GET' },
  ]);
  renderPage(<TopupCard />);
  return api;
}

async function submitTopup() {
  const group = await screen.findByRole('group', { name: t('web.rp_topup_amount') });
  fireEvent.click(within(group).getByRole('button'));
  fireEvent.click(screen.getByRole('button', { name: t('web.rp_topup_continue') }));
  fireEvent.click(await screen.findByRole('radio', { name: 'TonPays' }));
  fireEvent.click(screen.getByRole('button', { name: t('web.rp_topup_pay') }));
}

const pending = {
  paymentId,
  method: 'GATEWAY',
  state: 'PENDING',
  transferPending: false,
  receiptFiled: false,
  gateway: attempt,
  order: null,
};

beforeEach(() => window.history.replaceState(null, '', '/r/wallet'));
afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('reseller wallet Hosted TonPays V2', () => {
  it('reads the private view for an already-created attempt and shows both links and exact rials', async () => {
    const api = openTopup({ body: { ...pending, tonPaysV2: hosted } });
    await submitTopup();
    const web = await screen.findByRole('link', { name: t('web.rp_topup_gateway_open') });
    expect(web).toHaveAttribute('href', webUrl);
    expect(web).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.getByRole('link', { name: t('web.rp_topup_v2_open_telegram') })).toHaveAttribute(
      'href',
      telegramUrl,
    );
    expect(screen.getByText('2,509,251 ریال')).toBeInTheDocument();
    expect(api.calls.some((item) => item.url === paymentUrl && item.method === 'GET')).toBe(true);
    expect(screen.queryByText(t('web.rp_topup_v2_confirmed'))).not.toBeInTheDocument();
  });

  it('does not present a Custom payload in the botless reseller wallet', async () => {
    const { webUrl: _web, telegramUrl: _telegram, ...figures } = hosted;
    openTopup({
      body: {
        ...pending,
        tonPaysV2: {
          ...figures,
          kind: 'CUSTOM_WEB',
          destination: { cardNumber: '0000000000000000', holderName: null, bankName: null },
          cardChangeAvailableAt: null,
          actions: {
            canCancel: true,
            canChangeCard: true,
            canSubmitReceipt: true,
            canSetRefundDestination: true,
          },
        },
      },
    });
    await submitTopup();
    expect(await screen.findByText(t('web.rp_topup_v2_unavailable'))).toBeInTheDocument();
    expect(screen.queryByText('0000000000000000')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: t('web.rp_topup_gateway_open') })).toBeNull();
  });

  it('keeps the existing gateway’s immediate generic link and skips the V2 owner read', async () => {
    const legacy = {
      ...attempt,
      provider: 'TONPAYS',
      payUrl: 'https://legacy.example.test/pay',
    } satisfies GatewayFixture;
    const api = openTopup({ body: null }, legacy);
    await submitTopup();
    expect(
      await screen.findByRole('link', { name: t('web.rp_topup_gateway_open') }),
    ).toHaveAttribute('href', legacy.payUrl);
    expect(api.calls.every((item) => item.url !== paymentUrl)).toBe(true);
  });
});
