import { fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  API_PREFIX,
  DIGITAL_MANUAL_FULFILLMENT_ROUTES,
  DIGITAL_REFUND_REQUEST_ROUTES,
  type DigitalManualDetail,
  type DigitalOrderRefund,
} from '@nexa/contracts';
import type { fetchDeliverySupplierOptions } from '../../apps/web/src/api/client';
import { t } from '../../apps/web/src/i18n/web.fa';
import { DigitalAdminOrderDetailPage } from '../../apps/web/src/pages/digital-admin-orders';
import {
  DigitalDeliveriesPage,
  DigitalRefundRequestsPage,
} from '../../apps/web/src/pages/digital-deliveries';
import { renderPage, stubApi } from './harness';

const id = 'a7d61c73-4f4a-453c-af41-6ee7d9d36ce2';
const orderId = 'c952d624-f107-4888-beab-4259c86808c3';
const intentId = 'e3785b6b-1c89-4d24-8c22-5d26a773749f';
const at = '2026-12-19T10:00:00.000Z';

const row = {
  id,
  state: 'QUEUED' as const,
  strategy: 'MANUAL' as const,
  deadline: '2099-01-01T00:00:00.000Z',
  leaseVersion: 1,
  leaseExpiresAt: null,
  mine: false,
  noIntentOutcome: null,
  intent: null,
  orderId,
  orderCode: 'ORD-12',
  productTitle: 'اشتراک موسیقی',
  variantTitle: 'یک‌ماهه',
  quantity: 1,
  paidAt: at,
};
const detail = (patch: Partial<DigitalManualDetail> = {}): DigitalManualDetail => ({
  ...row,
  instructionsFa: 'ایمیل مشتری را دعوت کنید.',
  publicInputs: { email: 'buyer@example.test' },
  privateInputs: null,
  hasPrivateInputs: true,
  delivered: null,
  history: [],
  ...patch,
});
const list = {
  items: [row],
  nextCursor: null,
  totals: {
    QUEUED: 1,
    CLAIMED: 0,
    EXECUTING: 0,
    RECONCILING: 2,
    DELIVERED: 5,
    REFUND_REQUESTED: 0,
    REFUNDED: 0,
  },
};
const url = `${DIGITAL_MANUAL_FULFILLMENT_ROUTES.list}/${id}`;
const open = async (
  one: DigitalManualDetail,
  mayReconcile = true,
  suppliers: Awaited<ReturnType<typeof fetchDeliverySupplierOptions>>['items'] = [],
) => {
  const api = stubApi([
    { url: DIGITAL_MANUAL_FULFILLMENT_ROUTES.list, body: list },
    { url, method: 'GET', body: one },
    { url: `${url}/suppliers`, method: 'GET', body: { items: suppliers } },
    { url, method: 'POST', body: one },
  ]);
  renderPage(<DigitalDeliveriesPage denied={false} mayReconcile={mayReconcile} mayManage />);
  fireEvent.click(
    await screen.findByRole(
      'button',
      { name: `${t('web.digital_delivery_work')} ORD-12` },
      { timeout: 5000 },
    ),
  );
  await screen.findByText(one.instructionsFa);
  return api;
};
const posted = async (api: Awaited<ReturnType<typeof open>>, body: object) =>
  vi.waitFor(() =>
    expect(api.calls.find(({ method }) => method === 'POST')).toMatchObject({ body }),
  );
const type = (label: Parameters<typeof t>[0], value: string) =>
  fireEvent.change(screen.getByLabelText(new RegExp(t(label))), { target: { value } });
const press = (label: Parameters<typeof t>[0]) =>
  fireEvent.click(screen.getByRole('button', { name: t(label) }));

describe('manual deliveries', () => {
  it('counts every state and lets an operator take a waiting order', async () => {
    const api = await open(detail());
    const open3 = screen.getByRole('button', {
      name: new RegExp(`^${t('web.digital_delivery_open')}`),
    });
    expect(open3).toHaveTextContent('۳');
    expect(screen.getByText('buyer@example.test')).toBeVisible();
    expect(screen.getByText(t('web.digital_delivery_private_hidden'))).toBeVisible();
    press('web.digital_delivery_claim');
    await posted(api, { action: 'CLAIM', idempotencyKey: expect.any(String) });
  });

  it('hands over what was delivered, from the started work only', async () => {
    const api = await open(
      detail({
        state: 'EXECUTING',
        mine: true,
        leaseVersion: 3,
        intent: { id: intentId, state: 'COMMITTED' },
        privateInputs: { password: 'only-now' },
      }),
    );
    expect(screen.getByText('only-now')).toBeVisible();
    expect(screen.queryByRole('button', { name: t('web.digital_delivery_claim') })).toBeNull();
    const complete = screen.getByRole('button', { name: t('web.digital_delivery_complete') });
    expect(complete).toBeDisabled();
    type('web.digital_delivery_text', 'CODE-1');
    fireEvent.click(complete);
    await posted(api, { action: 'COMPLETE', leaseVersion: 3, intentId, delivery: 'CODE-1' });
  });

  it('starts a selected supplier purchase using Latin digits in the request', async () => {
    const mappingId = 'c952d624-f107-4888-beab-4259c86808ce';
    const api = await open(
      detail({ state: 'CLAIMED', mine: true, leaseExpiresAt: row.deadline }),
      true,
      [{ id: mappingId, supplierName: 'تأمین‌کننده', sku: 'FIXTURE', currency: 'IRT' }],
    );
    fireEvent.change(await screen.findByLabelText(t('web.supplier_choose_optional')), {
      target: { value: mappingId },
    });
    expect(screen.getByRole('button', { name: t('web.digital_delivery_start') })).toBeDisabled();
    type('web.supplier_estimated_minor', '۹۰۰۰');
    press('web.digital_delivery_start');
    await posted(api, {
      action: 'START',
      leaseVersion: 1,
      supplier: { mappingId, estimatedTotalMinor: '9000' },
    });
  });

  it('shows another operator’s work without a way into it', async () => {
    await open(detail({ state: 'CLAIMED', leaseExpiresAt: at }));
    expect(screen.queryByRole('button', { name: t('web.digital_delivery_start') })).toBeNull();
    expect(screen.queryByRole('button', { name: t('web.digital_delivery_give_up') })).toBeNull();
  });

  it('settles an unknown outcome one way or the other, for those allowed to', async () => {
    const unknown = detail({ state: 'RECONCILING', intent: { id: intentId, state: 'UNCERTAIN' } });
    const api = await open(unknown);
    type('web.digital_delivery_settle_reason', 'پنل را دیدم');
    // Nothing was handed over, so it cannot be recorded as delivered.
    expect(screen.getByRole('button', { name: t('web.digital_delivery_was_done') })).toBeDisabled();
    press('web.digital_delivery_was_not_done');
    await posted(api, {
      action: 'RECONCILE',
      intentId,
      outcome: 'NOT_EXECUTED',
      reason: 'پنل را دیدم',
    });
  });

  it('leaves the outcome to someone who may settle it', async () => {
    await open(
      detail({ state: 'RECONCILING', intent: { id: intentId, state: 'UNCERTAIN' } }),
      false,
    );
    expect(screen.getByText(t('web.digital_delivery_settle_other'))).toBeVisible();
    expect(screen.queryByRole('button', { name: t('web.digital_delivery_was_done') })).toBeNull();
  });

  it('sends an order that will not be delivered to its refund, with a reason', async () => {
    const api = await open(detail());
    type('web.digital_delivery_give_up_reason', 'موجود نیست');
    press('web.digital_delivery_give_up');
    await posted(api, { action: 'GIVE_UP', reason: 'موجود نیست' });
  });
});

describe('refund requests', () => {
  it('needs words to decline and none to accept', async () => {
    const api = stubApi([
      {
        url: DIGITAL_REFUND_REQUEST_ROUTES.list,
        method: 'GET',
        body: {
          items: [
            {
              id,
              orderId,
              orderCode: 'ORD-12',
              productTitle: 'اشتراک موسیقی',
              reason: 'کد کار نکرد',
              state: 'REQUESTED',
              createdAt: at,
              decidedAt: null,
              decidedBy: null,
              decisionNote: null,
            },
          ],
          nextCursor: null,
        },
      },
      { url: DIGITAL_REFUND_REQUEST_ROUTES.decide, method: 'POST', body: { state: 'ACCEPTED' } },
    ]);
    renderPage(<DigitalRefundRequestsPage denied={false} />);
    expect(await screen.findByText('کد کار نکرد')).toBeVisible();
    expect(screen.getByRole('button', { name: t('web.digital_refund_decline') })).toBeDisabled();
    press('web.digital_refund_accept');
    await vi.waitFor(() =>
      expect(api.calls.find(({ method }) => method === 'POST')).toMatchObject({
        body: { requestId: id, decision: 'ACCEPT' },
      }),
    );
  });
});

describe('an order’s refund', () => {
  const owed: DigitalOrderRefund = {
    orderId,
    fulfillment: 'REFUND_REQUESTED',
    method: 'NOWPAYMENTS',
    channel: 'EXTERNAL_MANUAL',
    amountMinor: '9000',
    currency: 'IRT',
    refund: null,
  };
  const order = {
    businessDomain: 'DIGITAL',
    order: {
      id: orderId,
      code: 'ORD-12',
      state: 'PAID',
      fulfillment: 'REFUND_REQUESTED',
      createdAt: at,
      settledAt: at,
    },
    lines: [],
    uncertainPaymentId: null,
  };
  const show = async (refund: DigitalOrderRefund, routes: Parameters<typeof stubApi>[0] = []) => {
    const api = stubApi([
      { url: `/virtual-services/orders/${orderId}`, body: order },
      { url: `/virtual-services/orders/${orderId}/refund`, body: refund },
      ...routes,
    ]);
    renderPage(<DigitalAdminOrderDetailPage denied={false} id={orderId} mayRefund mayReconcile />);
    const title = await screen.findByText(t('web.digital_refund_title'));
    return { api, card: within(title.closest('section') ?? document.body) };
  };

  it('records money returned at the provider only with its reference', async () => {
    const { api, card } = await show(owed, [
      {
        url: DIGITAL_REFUND_REQUEST_ROUTES.record,
        method: 'POST',
        body: { refundId: id, channel: 'EXTERNAL_MANUAL' },
      },
    ]);
    expect(card.getByText(t('web.digital_refund_by_hand'))).toBeVisible();
    const record = card.getByRole('button', { name: t('web.digital_refund_record') });
    type('web.digital_transfer_note', 'از پنل برگشت');
    expect(record).toBeDisabled();
    type('web.digital_refund_reference', 'NP-1');
    fireEvent.click(record);
    await vi.waitFor(() =>
      expect(api.calls.find(({ method }) => method === 'POST')).toMatchObject({
        body: { orderId, externalReference: 'NP-1', note: 'از پنل برگشت' },
      }),
    );
  });

  it('shows a finished refund with nothing left to press', async () => {
    const { card } = await show({
      ...owed,
      refund: {
        id,
        state: 'COMPLETED',
        channel: 'EXTERNAL_MANUAL',
        externalReference: 'NP-1',
        note: null,
        at,
      },
    });
    expect(card.getByText('NP-1')).toBeVisible();
    expect(card.queryByRole('button')).toBeNull();
  });

  it('asks Telegram for the Stars back, by plan and then dispatch', async () => {
    const { api } = await show({ ...owed, method: 'TELEGRAM_STARS', channel: 'PROVIDER' }, [
      {
        url: '/virtual-services/refunds/plan',
        method: 'POST',
        body: { status: 'PLANNED', refundId: id },
      },
      {
        url: `/virtual-services/refunds/${id}`,
        body: {
          state: 'REQUESTED',
          completedAt: null,
          attempt: {
            number: 1,
            state: 'PLANNED',
            requestSentAt: null,
            nextActionAt: null,
            resolvedAt: null,
            escalatedAt: null,
          },
        },
      },
      { url: '/virtual-services/refunds/dispatch', method: 'POST', body: { status: 'ACCEPTED' } },
    ]);
    press('web.digital_refund_send_stars');
    await vi.waitFor(() =>
      expect(api.calls.find(({ url }) => url.endsWith('/refunds/dispatch'))).toMatchObject({
        body: { refundId: id, attemptNumber: 1 },
      }),
    );
  });

  it.each([null, at])(
    'only offers wallet compensation after recorded customer consent (%s)',
    async (consentedAt) => {
      const { api, card } = await show(
        {
          ...owed,
          method: 'TELEGRAM_STARS',
          channel: 'PROVIDER',
          starsWalletCompensation: { providerRefundId: id, consentedAt },
        },
        [
          {
            url: `/virtual-services/refunds/${id}`,
            body: {
              state: 'FAILED',
              completedAt: null,
              attempt: {
                number: 1,
                state: 'FAILED',
                requestSentAt: at,
                nextActionAt: null,
                resolvedAt: at,
                escalatedAt: null,
              },
            },
          },
          {
            url: DIGITAL_REFUND_REQUEST_ROUTES.compensateStars,
            method: 'POST',
            body: { refundId: intentId, channel: 'WALLET_CREDIT' },
          },
        ],
      );
      expect(card.queryByRole('button', { name: t('web.digital_refund_send_stars') })).toBeNull();
      if (consentedAt === null) {
        expect(card.getByText(t('web.digital_stars_wallet_waiting_consent'))).toBeVisible();
        expect(card.queryByRole('button', { name: t('web.digital_refund_to_wallet') })).toBeNull();
        return;
      }
      const button = card.getByRole('button', { name: t('web.digital_refund_to_wallet') });
      expect(button).toBeDisabled();
      type('web.digital_transfer_note', 'جبران با موافقت ثبت‌شده');
      fireEvent.click(button);
      await vi.waitFor(() =>
        expect(api.calls.find(({ method }) => method === 'POST')).toMatchObject({
          url: `${API_PREFIX}${DIGITAL_REFUND_REQUEST_ROUTES.compensateStars}`,
          body: { orderId, providerRefundId: id, note: 'جبران با موافقت ثبت‌شده' },
        }),
      );
    },
  );

  it.each([
    ['UNKNOWN', 'web.digital_refund_awaiting', true],
    ['FAILED', 'web.digital_refund_refused', false],
  ] as const)('a sent Stars refund that is %s is never sent again', async (state, words, asks) => {
    const refund = {
      id,
      state: 'AWAITING_EXTERNAL',
      channel: 'PROVIDER',
      externalReference: null,
      note: null,
      at,
    } as const;
    const { api, card } = await show(
      { ...owed, method: 'TELEGRAM_STARS', channel: 'PROVIDER', refund },
      [
        {
          url: `/virtual-services/refunds/${id}`,
          body: {
            state: 'AWAITING_EXTERNAL',
            completedAt: null,
            attempt: {
              number: 1,
              state,
              requestSentAt: at,
              nextActionAt: null,
              resolvedAt: null,
              escalatedAt: null,
            },
          },
        },
        {
          url: '/virtual-services/refunds/reconcile',
          method: 'POST',
          body: { status: 'ACCEPTED' },
        },
      ],
    );
    expect(await card.findByText(t(words))).toBeVisible();
    expect(card.queryByRole('button', { name: t('web.digital_refund_send_stars') })).toBeNull();
    const question = card.queryByRole('button', { name: t('web.digital_refund_ask') });
    if (!asks) return expect(question).toBeNull();
    fireEvent.click(question!);
    await vi.waitFor(() =>
      expect(api.calls.find(({ url }) => url.endsWith('/refunds/reconcile'))).toMatchObject({
        body: { refundId: id, attemptNumber: 1 },
      }),
    );
  });
});
