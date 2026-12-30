import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MiniAppTonPaysV2Payment } from '@nexa/contracts';
import { MiniAppApi } from '../../apps/miniapp/src/api';
import { MINIAPP_FA } from '../../apps/miniapp/src/i18n/miniapp.fa';
import { PayStatus } from '../../apps/miniapp/src/screens/pay-status';

const state = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock('../../apps/miniapp/src/app', () => ({ useApp: () => state.ctx }));

const BOT = '01900000-0000-7000-8000-00000000a001';
const PAYMENT = '01900000-0000-7000-8000-00000000a002';
const WEB = 'https://pay.tonpays.org/i/TP-MOCKINVOICE';
const TELEGRAM = 'https://t.me/TonPaysInvoiceApp?start=TP-MOCKINVOICE';
const fa = (key: keyof typeof MINIAPP_FA) => MINIAPP_FA[key];

const details = {
  status: 'pending',
  finalAmountRial: '2509250',
  paidAmountRial: '0',
  remainingAmountRial: '2509250',
  overpaymentAmountRial: null,
  rejectionCode: null,
  refundStatus: null,
} as const;
const custom = {
  ...details,
  kind: 'CUSTOM_WEB',
  destination: { cardNumber: '0000000000000000', holderName: 'آزمایشی', bankName: 'نمونه' },
  cardChangeAvailableAt: null,
  actions: {
    canCancel: true,
    canChangeCard: true,
    canSubmitReceipt: true,
    canSetRefundDestination: false,
  },
} as const;

function mount(
  tonPaysV2: MiniAppTonPaysV2Payment,
  paymentState: 'PENDING' | 'CONFIRMED' | 'EXPIRED' | 'UNKNOWN' | 'FAILED' = 'PENDING',
  chatLink?: string,
) {
  const posts: { path: string; key: string | null; body: unknown }[] = [];
  const openLink = vi.fn();
  const openTelegramLink = vi.fn();
  const clipboard = vi.fn(async (_value: string) => undefined);
  const postReply = {
    accepted: true,
  };
  const snapshot: { lastSuccessfulInquiryAt?: string } = {};
  const gateway = {
    paymentId: PAYMENT,
    orderId: null,
    provider: 'TONPAYS_V2',
    invoiceReady: true,
    payUrl: null,
    paysInChat: tonPaysV2.kind === 'CUSTOM_TELEGRAM',
    inAppInvoice: false,
    expiresAt: null,
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const path = url.replace('/miniapp/api/v1', '');
      if (init.method === 'POST') {
        posts.push({
          path,
          key: new Headers(init.headers).get('idempotency-key'),
          body: JSON.parse(String(init.body)),
        });
        return Response.json(path.endsWith('/check') ? gateway : postReply, { status: 201 });
      }
      return Response.json({
        paymentId: PAYMENT,
        method: 'GATEWAY',
        state: paymentState,
        chatLink,
        transferPending: false,
        receiptFiled: false,
        order: null,
        gateway,
        ...snapshot,
        tonPaysV2,
      });
    }),
  );
  const replace = vi.fn();
  state.ctx = {
    api: new MiniAppApi(BOT),
    me: { botLink: 'https://t.me/nexa_fixture_bot' },
    replace,
  };
  (window as unknown as { Telegram: unknown }).Telegram = {
    WebApp: { initData: 'fixture=1', openLink, openTelegramLink },
  };
  Object.defineProperty(window.navigator, 'clipboard', {
    configurable: true,
    value: { writeText: clipboard },
  });
  render(<PayStatus paymentId={PAYMENT} />);
  return { snapshot, posts, openLink, openTelegramLink, clipboard, replace };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  Reflect.deleteProperty(window.navigator, 'clipboard');
  delete (window as unknown as { Telegram?: unknown }).Telegram;
});

describe('TonPays V2 payment status in the Mini App', () => {
  it('polls a closed invoice until the worker discovers a late refund link', async () => {
    const invoice: MiniAppTonPaysV2Payment = {
      ...details,
      kind: 'HOSTED',
      webUrl: WEB,
      telegramUrl: TELEGRAM,
      status: 'rejected',
      rejectionCode: 'other',
    };
    const { snapshot, posts } = mount(invoice, 'FAILED');
    const button = await screen.findByRole('button', { name: fa('miniapp.pay_check') });
    vi.useFakeTimers();
    try {
      await act(async () => {
        fireEvent.click(button);
      });
      expect(posts).toHaveLength(1);
      expect(screen.queryByText(fa('miniapp.tonpays_refund_page'))).toBeNull();
      Object.assign(invoice, { refundUrl: WEB });
      snapshot.lastSuccessfulInquiryAt = '2026-12-28T15:00:00.000Z';
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });
      expect(screen.getByText(fa('miniapp.tonpays_refund_page'))).toBeTruthy();
      const reads = vi.mocked(fetch).mock.calls.length;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15000);
      });
      expect(vi.mocked(fetch)).toHaveBeenCalledTimes(reads);
    } finally {
      vi.useRealTimers();
    }
  });

  it('routes a rejected top-up back to the wallet without starting another charge', async () => {
    const { posts, replace } = mount(
      {
        ...details,
        kind: 'HOSTED',
        webUrl: WEB,
        telegramUrl: TELEGRAM,
        status: 'rejected',
        paidAmountRial: '55156',
        rejectionCode: 'other',
      },
      'FAILED',
    );
    expect(await screen.findByText(fa('miniapp.tonpays_rejection_other'))).toBeTruthy();
    expect(screen.queryByText(fa('miniapp.tonpays_open_web'))).toBeNull();
    expect(screen.getByRole('button', { name: fa('miniapp.pay_check') })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: fa('miniapp.home_topup') }));
    expect(replace).toHaveBeenCalledWith({ name: 'wallet' });
    expect(posts).toEqual([]);
  });

  it('shows both hosted links without claiming payment or calling a mutation on link open', async () => {
    const { posts, openLink, openTelegramLink } = mount({
      ...details,
      kind: 'HOSTED',
      webUrl: WEB,
      telegramUrl: TELEGRAM,
    });
    fireEvent.click(await screen.findByRole('button', { name: fa('miniapp.tonpays_open_web') }));
    fireEvent.click(screen.getByRole('button', { name: fa('miniapp.tonpays_open_telegram') }));
    expect(screen.getByText(fa('miniapp.tonpays_one_invoice'))).toBeTruthy();
    expect(openLink).toHaveBeenCalledWith(WEB);
    expect(openTelegramLink).toHaveBeenCalledWith(TELEGRAM);
    expect(posts).toEqual([]);
    expect(screen.queryByText(fa('miniapp.pay_confirmed'))).toBeNull();
    expect(screen.queryByText(fa('miniapp.card_number'))).toBeNull();
  });

  it('offers the first authorized card before a financial inquiry', async () => {
    const { clipboard, posts } = mount({ ...custom, status: null });
    expect(await screen.findByText(fa('miniapp.tonpays_change_card'))).toBeTruthy();
    expect(screen.getByText(fa('miniapp.change_card_warning'))).toBeTruthy();
    fireEvent.click(screen.getByText(fa('miniapp.card_copy_rial')));
    await waitFor(() => expect(clipboard).toHaveBeenCalledWith(custom.finalAmountRial));
    expect(posts).toEqual([]);
  });

  it('restores a successive switch only after the server authorizes it again', async () => {
    const invoice = {
      ...custom,
      actions: { ...custom.actions, canChangeCard: false },
      cardChangeAvailableAt: new Date(Date.now() + 2000).toISOString(),
    };
    vi.useFakeTimers();
    try {
      const { posts } = mount(invoice);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(screen.getByText(/تا امکان تعویض دوباره/u)).toBeTruthy();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });
      expect(screen.queryByText(fa('miniapp.tonpays_change_card'))).toBeNull();
      invoice.actions.canChangeCard = true;
      Object.assign(invoice, { cardChangeAvailableAt: null });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });
      expect(screen.getByText(fa('miniapp.tonpays_change_card'))).toBeTruthy();
      expect(posts).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('copies only the unpaid rial remainder and uploads the receipt to the scoped V2 endpoint', async () => {
    const { posts, clipboard } = mount({
      ...custom,
      status: 'need_action_less',
      paidAmountRial: '2369000',
      remainingAmountRial: '140250',
      actions: { ...custom.actions, canCancel: false, canChangeCard: false },
    });
    fireEvent.click(await screen.findByRole('button', { name: fa('miniapp.card_copy_rial') }));
    await waitFor(() => expect(clipboard).toHaveBeenCalledWith('140250'));
    expect(screen.getByText('0000000000000000')).toBeTruthy();
    expect(screen.queryByRole('button', { name: fa('miniapp.tonpays_change_card') })).toBeNull();
    const uploader = screen.getByLabelText(fa('miniapp.card_receipt_pick'));
    const photo = new File([Uint8Array.of(0xff, 0xd8, 0xff, 0xdb)], 'synthetic.jpg', {
      type: 'image/jpeg',
    });
    fireEvent.change(uploader, { target: { files: [photo] } });
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({
      path: `/payments/${PAYMENT}/tonpays-v2/receipt`,
      key: expect.any(String),
      body: { mimeType: 'image/jpeg', imageBase64: '/9j/2w==' },
    });
    expect(await screen.findByText(fa('miniapp.tonpays_requested'))).toBeTruthy();
    expect(screen.queryByText(fa('miniapp.pay_confirmed'))).toBeNull();
  });

  it('requires explicit review of the destination card and does not report an accepted request as paid', async () => {
    const { posts } = mount({
      ...custom,
      status: 'need_action_more',
      paidAmountRial: '3009250',
      remainingAmountRial: '-500000',
      overpaymentAmountRial: '500000',
      refundStatus: 'pending',
      actions: {
        canCancel: false,
        canChangeCard: false,
        canSubmitReceipt: false,
        canSetRefundDestination: true,
      },
    });
    const card = await screen.findByLabelText(fa('miniapp.tonpays_refund_card'));
    fireEvent.change(card, { target: { value: '۰۰۰۰ ۰۰۰۰ ۰۰۰۰ ۰۰۰۰' } });
    fireEvent.change(screen.getByLabelText(fa('miniapp.tonpays_refund_card_name')), {
      target: { value: 'آزمایشی' },
    });
    fireEvent.click(screen.getByRole('button', { name: fa('miniapp.tonpays_refund_review') }));
    expect(posts).toEqual([]);
    expect(screen.getByText('0000000000000000')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: fa('miniapp.tonpays_refund_confirm') }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({
      path: `/payments/${PAYMENT}/tonpays-v2/action`,
      key: expect.any(String),
      body: {
        kind: 'REFUND_DESTINATION',
        cardNumber: '0000000000000000',
        cardName: 'آزمایشی',
        confirmed: true,
      },
    });
    expect(await screen.findByText(fa('miniapp.tonpays_requested'))).toBeTruthy();
    expect(screen.getByText(fa('miniapp.tonpays_refund_pending'))).toBeTruthy();
    expect(screen.queryByText(fa('miniapp.tonpays_refund_paid'))).toBeNull();
  });

  it('continues a supplemental Telegram payment only via the server-selected chat', async () => {
    const link = 'https://t.me/nexa_fixture_bot?start=tp-' + PAYMENT;
    const { openTelegramLink, posts } = mount(
      {
        ...details,
        kind: 'CUSTOM_TELEGRAM',
        status: 'need_action_less',
        paidAmountRial: '250000',
        remainingAmountRial: '2259250',
      },
      'PENDING',
      link,
    );
    fireEvent.click(await screen.findByRole('button', { name: fa('miniapp.pay_go_bot') }));
    expect(openTelegramLink).toHaveBeenCalledWith(link);
    expect(screen.queryByText(fa('miniapp.tonpays_change_card'))).toBeNull();
    expect(posts).toEqual([]);
  });

  it('keeps recipient fields out of Telegram custom checkout and waits for server settlement', async () => {
    const telegramFixture = { ...custom, kind: 'CUSTOM_TELEGRAM', status: 'approved' } as const;
    const { posts } = mount(telegramFixture);
    expect(await screen.findByText(fa('miniapp.tonpays_invoice_approved'))).toBeTruthy();
    expect(screen.queryByText('0000000000000000')).toBeNull();
    expect(screen.queryByRole('button', { name: fa('miniapp.tonpays_cancel') })).toBeNull();
    expect(screen.queryByText(fa('miniapp.pay_confirmed'))).toBeNull();
    expect(posts).toEqual([]);
  });

  it('offers the merchant-side refund destination form in hosted checkout when authorized', async () => {
    mount({
      ...details,
      kind: 'HOSTED',
      status: 'need_action_more',
      paidAmountRial: '3009250',
      remainingAmountRial: '-500000',
      overpaymentAmountRial: '500000',
      webUrl: WEB,
      telegramUrl: TELEGRAM,
      actions: { canCancel: false, canSetRefundDestination: true },
    });
    expect(await screen.findByLabelText(fa('miniapp.tonpays_refund_card'))).toBeTruthy();
    expect(screen.queryByRole('button', { name: fa('miniapp.tonpays_change_card') })).toBeNull();
    expect(screen.queryByLabelText(fa('miniapp.card_receipt_pick'))).toBeNull();
  });

  it('continues displaying the independent refund result after order settlement', async () => {
    mount(
      {
        ...details,
        kind: 'HOSTED',
        status: 'approved',
        refundStatus: 'unknown',
        webUrl: WEB,
        telegramUrl: TELEGRAM,
      },
      'CONFIRMED',
    );
    expect(await screen.findByText(fa('miniapp.pay_confirmed'))).toBeTruthy();
    expect(screen.getByText(fa('miniapp.tonpays_refund_unknown'))).toBeTruthy();
    expect(screen.queryByText(fa('miniapp.tonpays_refund_paid'))).toBeNull();
  });
});

it('keeps the hosted withdrawal page and a real status check on a lapsed partial invoice', async () => {
  const { posts, openLink } = mount(
    {
      ...details,
      kind: 'CUSTOM_TELEGRAM',
      status: 'need_action_less',
      paidAmountRial: '250000',
      remainingAmountRial: '2259250',
      refundUrl: WEB,
    },
    'UNKNOWN',
  );
  expect(await screen.findByText(fa('miniapp.tonpays_short_review'))).toBeTruthy();
  expect(screen.queryByText(fa('miniapp.pay_go_bot'))).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: fa('miniapp.tonpays_refund_page') }));
  expect(openLink).toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: fa('miniapp.pay_check') }));
  await waitFor(() => expect(posts[0]?.path).toContain('/check'));
});
