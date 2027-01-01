import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import type { ReactElement } from 'react';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { PAYMENT_OPS_QUEUES, type PaymentAttentionResponse } from '@nexa/contracts';
import { PaymentsPage, paymentsViews, queueCountsFor } from '../../apps/web/src/pages/payments';
import { PaymentTimelineCard } from '../../apps/web/src/pages/payment-timeline';
import { resolve } from '../../apps/web/src/app';
import { t } from '../../apps/web/src/i18n/web.fa';
import { fetchPaymentAttention, fetchPayments } from '../../apps/web/src/api/client';
import { renderPage, stubApi } from './harness';
import { openFilterPanel } from './ui-helpers';

/**
 * The Payment Operations Center in the Web Admin (program §10). Fixtures go through the real
 * client and are parsed by the contract schemas, so a fixture that drifted from the wire
 * fails here.
 *
 * What this file defends: the queue chips show the SERVER's counts (never a count of the
 * rows on screen); a queue, a route and a range are sent as the list's own parameters; the
 * one command on the page is "ask again", drawn only for an UNKNOWN gateway payment and only
 * with `payments.reconcile`; and nothing on the page marks a payment paid.
 */

const ROW_ID = '019240ab-cdef-7012-8345-6789abcdef01';
const CUSTOMER_ID = '019210ab-cdef-7012-8345-6789abcdef01';

function counts(overrides: Partial<Record<(typeof PAYMENT_OPS_QUEUES)[number], number>> = {}) {
  return {
    ...Object.fromEntries(PAYMENT_OPS_QUEUES.map((queue) => [queue, 0])),
    ...overrides,
  } as PaymentAttentionResponse['totals'];
}

const ATTENTION: PaymentAttentionResponse = {
  window: null,
  byGateway: [
    { gatewayProvider: 'NOWPAYMENTS', counts: counts({ UNKNOWN: 3, MISMATCH: 2, PARTIAL: 1 }) },
    { gatewayProvider: 'TONPAYS', counts: counts({ PENDING: 4, UNKNOWN: 1 }) },
  ],
  totals: counts({ PENDING: 4, UNKNOWN: 4, MISMATCH: 2, PARTIAL: 1 }),
  generatedAt: '2026-10-03T09:00:00.000Z',
};

function gatewayRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: ROW_ID,
    customerId: CUSTOMER_ID,
    orderId: null,
    state: 'UNKNOWN',
    method: 'GATEWAY',
    amount: '1035000',
    currency: 'IRT',
    reference: 'np-ref-0001',
    evidenceKind: null,
    confirmedAt: null,
    confirmedByAdminId: null,
    resolvedAt: null,
    resolvedByAdminId: null,
    customerSignalledAt: null,
    expiresAt: null,
    createdAt: '2026-10-03T08:00:00.000Z',
    updatedAt: '2026-10-03T08:10:00.000Z',
    gatewayProvider: 'NOWPAYMENTS',
    gatewaySignal: {
      creationState: 'CREATED',
      creationErrorCode: null,
      providerStatus: 'partially_paid',
      providerPaid: false,
      lastInquiryAt: '2026-10-03T08:10:00.000Z',
      lastInquiryErrorCode: null,
      outcome: null,
      lateCompletionObservedAt: null,
      reconcileInquiryRequestedAt: null,
    },
    ...overrides,
  };
}

const routes = (rows: unknown[], attention: unknown = ATTENTION) => [
  { url: '/payments', body: { payments: rows, nextCursor: null } },
  { url: '/payment-operations/attention', body: attention },
];

const routeOf = (query: Record<string, string> = {}) => ({
  path: '/payments',
  query: new URLSearchParams(query),
});

describe('the Payment Operations Center', () => {
  it('shows each queue with the server’s count, and the selected route’s counts when one is chosen', async () => {
    stubApi(routes([gatewayRow()]));
    renderPage(<PaymentsPage route={routeOf()} denied={false} />);
    await screen.findByText('np-ref-0001');
    const group = within(openFilterPanel()).getByRole('group', {
      name: t('web.payment_ops_queue'),
    });
    const unknown = await within(group).findByRole('button', {
      name: new RegExp(t('web.payment_ops_queue_unknown')),
    });
    await waitFor(() => expect(unknown.textContent).toContain('۴'));

    expect(queueCountsFor(ATTENTION, 'NOWPAYMENTS')).toMatchObject({ UNKNOWN: 3, PENDING: 0 });
    // A route the server returned no row for has nothing in any queue — not "unknown".
    expect(queueCountsFor(ATTENTION, 'CENTRALPAY')).toEqual(counts());
    expect(queueCountsFor(undefined, null)).toBeNull();
  });

  it('sends the queue, the route and the range as the list’s own parameters, and the range to the counts', async () => {
    const api = stubApi(routes([gatewayRow()]));
    renderPage(
      <PaymentsPage
        route={routeOf({ queue: 'MISMATCH', gateway: 'NOWPAYMENTS', range: 'LAST_7_DAYS' })}
        denied={false}
      />,
    );
    await screen.findByText('np-ref-0001');
    const list = api.calls.find((call) => call.url.includes('/payments?'))?.url ?? '';
    expect(list).toContain('queue=MISMATCH');
    expect(list).toContain('gateway=NOWPAYMENTS');
    expect(list).toContain('range=LAST_7_DAYS');
    const attention = api.calls.find((call) => call.url.includes('/payment-operations/attention'));
    expect(attention?.url).toContain('range=LAST_7_DAYS');
    // The queue's meaning is said, not left to guess.
    expect(screen.getByText(t('web.payment_ops_queue_hint_mismatch'))).toBeTruthy();
  });

  it('ignores a queue, route or range the contract does not name, rather than sending it', async () => {
    const api = stubApi(routes([gatewayRow()]));
    renderPage(
      <PaymentsPage
        route={routeOf({ queue: 'FORCE_PAID', gateway: 'PAYPAL', range: 'FOREVER' })}
        denied={false}
      />,
    );
    await screen.findByText('np-ref-0001');
    const list = api.calls.find((call) => call.url.includes('/payments'))?.url ?? '';
    expect(list).not.toContain('queue=');
    expect(list).not.toContain('gateway=');
    expect(list).not.toContain('range=');
  });

  it('shows what the gateway last said on the row, by code', async () => {
    stubApi(
      routes([
        gatewayRow({
          gatewaySignal: {
            creationState: 'CREATE_UNKNOWN',
            creationErrorCode: 'TIMEOUT',
            providerStatus: null,
            providerPaid: null,
            lastInquiryAt: null,
            lastInquiryErrorCode: 'HTTP_503',
            outcome: 'LATE_COMPLETION',
            lateCompletionObservedAt: '2026-10-03T08:20:00.000Z',
            reconcileInquiryRequestedAt: null,
          },
        }),
      ]),
    );
    const { container } = renderPage(<PaymentsPage route={routeOf()} denied={false} />);
    await screen.findByText('np-ref-0001');
    expect(container.textContent).toContain('CREATE_UNKNOWN');
    // The create's own code is what makes a PROVIDER_ERROR row actionable (Codex review of #154).
    expect(container.textContent).toContain('TIMEOUT');
    expect(container.textContent).toContain('HTTP_503');
  });

  it('shows a refused create’s error code on the row, with nothing else to explain it (Codex review of #154)', async () => {
    stubApi(
      routes([
        gatewayRow({
          state: 'FAILED',
          gatewaySignal: {
            creationState: 'CREATE_FAILED',
            creationErrorCode: 'INVALID_API_KEY',
            providerStatus: null,
            providerPaid: null,
            lastInquiryAt: null,
            lastInquiryErrorCode: null,
            outcome: null,
            lateCompletionObservedAt: null,
            reconcileInquiryRequestedAt: null,
          },
        }),
      ]),
    );
    const { container } = renderPage(
      <PaymentsPage route={routeOf({ queue: 'PROVIDER_ERROR' })} denied={false} />,
    );
    await screen.findByText('np-ref-0001');
    expect(container.textContent).toContain('CREATE_FAILED');
    expect(container.textContent).toContain('INVALID_API_KEY');
  });

  it('sends from and to with a CUSTOM window, and never with a named one (Codex review of #154)', async () => {
    const api = stubApi(routes([]));
    await fetchPayments({ range: 'CUSTOM', from: '1405-07-01', to: '1405-07-10' });
    await fetchPaymentAttention({ range: 'CUSTOM', from: '1405-07-01', to: '1405-07-10' });
    await fetchPayments({ range: 'LAST_7_DAYS', from: '1405-07-01', to: '1405-07-10' });
    await fetchPaymentAttention({ range: 'TODAY', from: '1405-07-01', to: '1405-07-10' });
    const [list, attention, named, namedAttention] = api.calls.map(
      (call) => new URL(call.url, 'http://x').searchParams,
    );
    for (const params of [list, attention]) {
      expect(params?.get('range')).toBe('CUSTOM');
      expect(params?.get('from')).toBe('1405-07-01');
      expect(params?.get('to')).toBe('1405-07-10');
    }
    for (const params of [named, namedAttention]) {
      expect(params?.get('from')).toBeNull();
      expect(params?.get('to')).toBeNull();
    }
    expect(named?.get('range')).toBe('LAST_7_DAYS');
    expect(namedAttention?.get('range')).toBe('TODAY');
  });

  it('draws "ask again" only for an UNKNOWN gateway payment and only with payments.reconcile — and it sends the existing command with a key', async () => {
    const api = stubApi([
      ...routes([gatewayRow()]),
      { url: `/payments/${ROW_ID}/reinquire`, body: { requested: true } },
    ]);
    const { unmount } = renderPage(<PaymentsPage route={routeOf()} denied={false} />);
    await screen.findByText('np-ref-0001');
    expect(screen.queryByRole('button', { name: t('web.payment_reinquire') })).toBeNull();
    unmount();

    renderPage(<PaymentsPage route={routeOf()} denied={false} mayReconcile />);
    await screen.findByText('np-ref-0001');
    fireEvent.click(screen.getByRole('button', { name: t('web.payment_reinquire') }));
    await waitFor(() =>
      expect(api.calls.some((call) => call.url.includes('/reinquire'))).toBe(true),
    );
    const sent = api.calls.find((call) => call.url.includes('/reinquire'));
    expect(sent?.method).toBe('POST');
    expect((sent?.body as { idempotencyKey?: string }).idempotencyKey).toMatch(/.{8,}/u);
  });

  it('draws no "ask again" on a PENDING or a settled payment, and no control that marks one paid', async () => {
    stubApi(
      routes([
        gatewayRow({ state: 'PENDING' }),
        gatewayRow({
          id: '019240ab-cdef-7012-8345-6789abcdef02',
          reference: 'np-ref-0002',
          state: 'CONFIRMED',
          evidenceKind: 'GATEWAY_CALLBACK',
          confirmedAt: '2026-10-03T08:05:00.000Z',
        }),
      ]),
    );
    renderPage(<PaymentsPage route={routeOf()} denied={false} mayReconcile />);
    await screen.findByText('np-ref-0002');
    expect(screen.queryByRole('button', { name: t('web.payment_reinquire') })).toBeNull();
    for (const button of screen.getAllByRole('button')) {
      expect(button.textContent ?? '').not.toMatch(/پرداخت‌شده|تأیید پرداخت/u);
    }
    expect(document.body.textContent).toContain(t('web.payment_ops_no_force_paid'));
  });

  it('wires the route: the list is the workspace, with ask-again under payments.reconcile', () => {
    const resolved = resolve(routeOf(), ['payments.view', 'payments.reconcile']);
    expect(resolved.title).toBe(t('web.payment_ops_title'));
    expect((resolved.element as ReactElement<{ mayReconcile?: boolean }>).props.mayReconcile).toBe(
      true,
    );
    const viewer = resolve(routeOf(), ['payments.view']);
    expect((viewer.element as ReactElement<{ mayReconcile?: boolean }>).props.mayReconcile).toBe(
      false,
    );
  });
});

describe('the payment history’s operations entries', () => {
  const PAYMENT_ID = ROW_ID;
  const ORDER_ID = '019230ab-cdef-7012-8345-6789abcdef01';

  it('renders the gateway, order and audit entries by code, and names the ORDER and AUDIT sections it withheld', async () => {
    stubApi([
      {
        url: `/payments/${PAYMENT_ID}/timeline`,
        body: {
          paymentId: PAYMENT_ID,
          entries: [
            {
              kind: 'GATEWAY_INVOICE_REQUESTED',
              at: '2026-10-03T08:00:00.000Z',
              provider: 'NOWPAYMENTS',
              creationState: 'CREATED',
              errorCode: null,
            },
            {
              kind: 'GATEWAY_WEBHOOK_HINT',
              at: '2026-10-03T08:05:00.000Z',
              provider: 'NOWPAYMENTS',
              statusHint: 'partially_paid',
              webhookCount: 3,
            },
            {
              kind: 'GATEWAY_INQUIRY',
              at: '2026-10-03T08:06:00.000Z',
              provider: 'NOWPAYMENTS',
              providerStatus: 'partially_paid',
              providerPaid: false,
              errorCode: null,
            },
            {
              kind: 'PAYMENT_OUTCOME_UNKNOWN',
              at: '2026-10-03T08:06:00.000Z',
              reason: 'PROVIDER_AMOUNT_MISMATCH',
              providerStatus: 'partially_paid',
            },
            {
              kind: 'ORDER_FULFILMENT',
              at: '2026-10-03T08:30:00.000Z',
              orderId: ORDER_ID,
              operationType: 'PROVISION',
              operationState: 'SUCCEEDED',
            },
          ],
          withheld: ['ORDER', 'AUDIT'],
          truncated: false,
        },
      },
    ]);
    const { container } = renderPage(
      <PaymentTimelineCard paymentId={PAYMENT_ID} paymentState="UNKNOWN" />,
    );
    await screen.findByText(t('web.payment_timeline_outcome_unknown'));
    expect(container.textContent).toContain('PROVIDER_AMOUNT_MISMATCH');
    expect(container.textContent).toContain(t('web.payment_timeline_webhook'));
    expect(container.textContent).toContain('۳');
    expect(container.textContent).toContain(t('web.payment_timeline_withheld_order'));
    expect(container.textContent).toContain(t('web.payment_timeline_withheld_audit'));
    const link = container.querySelector(`a[href="/orders/${ORDER_ID}"]`);
    expect(link).not.toBeNull();
  });
});

/** W1.8 and W1.4: ten rows a page on the keyset, and the saved-filter presets the owner approved. */
describe('the payments list paging and saved filters', () => {
  it('asks the server for ten rows a page and keeps the cursor', async () => {
    const api = stubApi(routes([gatewayRow()]));
    renderPage(<PaymentsPage route={routeOf({ cursor: 'next-page' })} denied={false} />);
    await screen.findByText('np-ref-0001');
    const list = api.calls.find((call) => call.url.includes('/payments?'))?.url ?? '';
    expect(list).toContain('limit=10');
    expect(list).toContain('cursor=next-page');
  });

  it('registers the approved presets over the list’s own filter parameters', () => {
    const views = paymentsViews(routeOf({ q: '5550001', state: 'PENDING', cursor: 'c' }));
    expect(views.page).toBe('payments');
    expect(views.presets.map((one) => [t(one.name), one.state])).toEqual([
      ['نیاز به اقدام', { queue: 'NEEDS_ACTION' }],
      ['کارت‌به‌کارت در انتظار', { method: 'MANUAL_TRANSFER', state: 'PENDING' }],
      ['نتیجهٔ نامعلوم', { state: 'UNKNOWN' }],
    ]);
    // The search is part of a view; the cursor is not.
    expect(views.get()).toMatchObject({ q: '5550001', state: 'PENDING', queue: '' });
    expect(views.get()).not.toHaveProperty('cursor');
    expect(views.count).toBeUndefined();
  });

  it('applies a view as one navigation that replaces every filter and starts at page one', () => {
    window.history.replaceState(null, '', '/payments?state=FAILED&cursor=c&gateway=TONPAYS');
    const views = paymentsViews(routeOf({ state: 'FAILED', cursor: 'c', gateway: 'TONPAYS' }));
    views.set({ ...views.empty, queue: 'NEEDS_ACTION' });
    expect(window.location.search).toBe('?queue=NEEDS_ACTION');
  });
});

it('offers the row actions menu without exposing archive for an unresolved gateway attempt', async () => {
  stubApi(routes([gatewayRow()]));
  renderPage(<PaymentsPage route={routeOf()} denied={false} mayReconcile />);
  await screen.findByText('np-ref-0001');
  fireEvent.click(screen.getByText('عملیات پرداخت'));
  expect(screen.queryByText('بایگانی پرداخت')).toBeNull();
});

it('requires confirmation and sends the allowed archive command with a submission key', async () => {
  const api = stubApi([
    ...routes([gatewayRow({ state: 'FAILED', operations: ['NOTE', 'ARCHIVE'] })]),
    { url: `/payments/${ROW_ID}/operations`, body: { requested: true } },
  ]);
  renderPage(<PaymentsPage route={routeOf()} denied={false} mayReconcile />);
  await screen.findByText('np-ref-0001');
  fireEvent.click(screen.getByText(t('web.payment_actions')));
  fireEvent.click(screen.getByRole('button', { name: t('web.payment_manage_archive') }));
  expect(api.calls.some((call) => call.method === 'POST')).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: t('web.payment_manage_confirm') }));
  await screen.findByText(t('web.payment_manage_done'));
  expect(api.calls.find((call) => call.method === 'POST')?.body).toMatchObject({
    operation: 'ARCHIVE',
    confirmed: true,
    idempotencyKey: expect.any(String),
  });
});

it('requires explicit order-scoped support evidence before closing a missing invoice', async () => {
  const api = stubApi([
    ...routes([gatewayRow({ state: 'EXPIRED', operations: ['CONFIRM_ABSENCE'] })]),
    { url: `/payments/${ROW_ID}/operations`, body: { requested: true } },
  ]);
  renderPage(<PaymentsPage route={routeOf()} denied={false} mayReconcile />);
  await screen.findByText('np-ref-0001');
  fireEvent.click(screen.getByText(t('web.payment_actions')));
  fireEvent.click(screen.getByRole('button', { name: t('web.payment_manage_absence') }));
  const submit = screen.getByRole('button', { name: t('web.payment_manage_confirm') });
  const orderId = 'NX123456789012345678';
  const supportReference = 'TP-15600';
  fireEvent.change(screen.getByLabelText(t('web.payment_absence_order')), {
    target: { value: orderId },
  });
  fireEvent.change(screen.getByLabelText(t('web.payment_absence_ticket')), {
    target: { value: supportReference },
  });
  fireEvent.click(submit);
  expect(api.calls.some((call) => call.method === 'POST')).toBe(false);
  fireEvent.click(screen.getByLabelText(t('web.payment_absence_confirm')));
  fireEvent.click(submit);
  await screen.findByText(t('web.payment_manage_done'));
  expect(api.calls.find((call) => call.method === 'POST')?.body).toMatchObject({
    operation: 'CONFIRM_ABSENCE',
    confirmed: true,
    absence: { orderId, supportReference, noObligation: true },
  });
});

it('previews a mixed selection and submits only the eligible row', async () => {
  const api = stubApi([
    ...routes([
      gatewayRow({ state: 'FAILED', operations: ['ARCHIVE'] }),
      gatewayRow({
        id: '019240ab-cdef-7012-8345-6789abcdef02',
        reference: 'np-ref-0002',
        operations: ['REFRESH'],
      }),
    ]),
    { url: `/payments/${ROW_ID}/operations`, body: { requested: true } },
  ]);
  renderPage(<PaymentsPage route={routeOf()} denied={false} mayReconcile />);
  await screen.findByText('np-ref-0002');
  for (const box of screen.getAllByRole('checkbox', { name: t('web.export_select_row') }))
    fireEvent.click(box);
  const bulk = within(screen.getByRole('group', { name: t('web.payment_selected_actions') }));
  fireEvent.click(bulk.getByRole('button', { name: t('web.payment_manage_archive') }));
  await screen.findByText(t('web.payment_skip_archive'), { exact: false });
  expect(api.calls.some((call) => call.method === 'POST')).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: t('web.payment_manage_confirm') }));
  await screen.findByText(t('web.payment_manage_done'), { exact: false });
  expect(api.calls.filter((call) => call.method === 'POST')).toHaveLength(1);
});

it('asks before losing a review note by Escape, backdrop, close or Cancel', async () => {
  const api = stubApi(
    routes([
      gatewayRow({
        operations: ['NOTE'],
        caseReview: {
          status: 'OPEN',
          at: null,
          action: 'MARK_REVIEWED',
          revision: 'a'.repeat(64),
        },
      }),
    ]),
  );
  renderPage(<PaymentsPage route={routeOf()} denied={false} mayReconcile />);
  fireEvent.click(await screen.findByRole('checkbox', { name: t('web.export_select_row') }));
  const bulk = within(screen.getByRole('group', { name: t('web.payment_selected_actions') }));
  const open = bulk.getByRole('button', { name: t('web.payment_case_mark') });
  fireEvent.click(open);
  const review = screen.getByRole('dialog', { name: t('web.payment_case_mark') });
  const note = within(review).getByLabelText(t('web.payment_manage_privacy'));
  fireEvent.change(note, { target: { value: 'pending review' } });
  for (const dismiss of [
    () => fireEvent.keyDown(note, { key: 'Escape' }),
    () => fireEvent.mouseDown(review.parentElement!),
    () => fireEvent.click(within(review).getByRole('button', { name: t('web.close') })),
    () => fireEvent.click(within(review).getByRole('button', { name: t('web.money_cancel') })),
  ]) {
    dismiss();
    const ask = screen.getByRole('alertdialog', { name: t('web.unsaved_title') });
    fireEvent.click(within(ask).getByRole('button', { name: t('web.unsaved_stay') }));
    expect(note).toBeInTheDocument();
    expect(note).toHaveValue('pending review');
  }
  fireEvent.keyDown(note, { key: 'Escape' });
  fireEvent.click(screen.getByRole('button', { name: t('web.discard') }));
  expect(review).not.toBeInTheDocument();
  fireEvent.click(open);
  expect(screen.getByLabelText(t('web.payment_manage_privacy'))).toHaveValue('');
  fireEvent.click(screen.getByRole('button', { name: t('web.money_cancel') }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(api.calls.some((call) => call.method === 'POST')).toBe(false);
});

it('previews reviews independently of financial state and binds a note and current evidence to each eligible row', async () => {
  const revision = 'a'.repeat(64);
  const api = stubApi([
    ...routes([
      gatewayRow({
        operations: ['NOTE'],
        caseReview: {
          status: 'CHANGED',
          at: '2026-10-03T08:12:00.000Z',
          action: 'MARK_REVIEWED',
          revision,
        },
      }),
      gatewayRow({
        id: '019240ab-cdef-7012-8345-6789abcdef02',
        reference: 'np-ref-0002',
        operations: ['NOTE'],
        caseReview: {
          status: 'REVIEWED',
          at: '2026-10-03T08:12:00.000Z',
          action: 'REOPEN_REVIEW',
          revision: 'b'.repeat(64),
        },
      }),
    ]),
    { url: `/payments/${ROW_ID}/operations`, body: { requested: true } },
  ]);
  renderPage(<PaymentsPage route={routeOf()} denied={false} mayReconcile />);
  await screen.findByText('np-ref-0002');
  expect(screen.getByText(t('web.payment_case_changed'), { exact: false })).toBeInTheDocument();
  for (const box of screen.getAllByRole('checkbox', { name: t('web.export_select_row') }))
    fireEvent.click(box);
  const bulk = within(screen.getByRole('group', { name: t('web.payment_selected_actions') }));
  expect(bulk.getByRole('button', { name: t('web.payment_case_reopen') })).toBeInTheDocument();
  fireEvent.click(bulk.getByRole('button', { name: t('web.payment_case_mark') }));
  expect(
    screen.getByText(t('web.payment_case_already_reviewed'), { exact: false }),
  ).toBeInTheDocument();
  expect(screen.getByText(t('web.payment_case_hint'))).toBeInTheDocument();
  const submit = screen.getByRole('button', { name: t('web.payment_manage_confirm') });
  expect(submit).toBeDisabled();
  fireEvent.change(screen.getByLabelText(t('web.payment_manage_privacy')), {
    target: { value: 'reviewed today' },
  });
  expect(api.calls.some((call) => call.method === 'POST')).toBe(false);
  fireEvent.click(submit);
  await screen.findByText(t('web.payment_manage_done'), { exact: false });
  fireEvent.click(screen.getByRole('button', { name: t('web.money_cancel') }));
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(screen.queryByRole('dialog')).toBeNull();
  const sent = api.calls.filter((call) => call.method === 'POST');
  expect(sent).toHaveLength(1);
  expect(sent[0]?.body).toMatchObject({
    operation: 'MARK_REVIEWED',
    note: 'reviewed today',
    reviewRevision: revision,
    confirmed: true,
  });
});

it('does not expose review actions or status to a view-only operator even with cached data', async () => {
  stubApi(
    routes([
      gatewayRow({
        operations: ['NOTE'],
        caseReview: {
          status: 'REVIEWED',
          at: '2026-10-03T08:12:00.000Z',
          action: 'REOPEN_REVIEW',
          revision: 'b'.repeat(64),
        },
      }),
    ]),
  );
  renderPage(<PaymentsPage route={routeOf()} denied={false} />);
  await screen.findByText('np-ref-0001');
  fireEvent.click(screen.getByText(t('web.payment_actions')));
  expect(screen.queryByText(t('web.payment_case_reviewed'), { exact: false })).toBeNull();
  expect(screen.queryByText(t('web.payment_case_reopen'))).toBeNull();
});

it('closes a selected payment preview when the refreshed page refuses access', async () => {
  let queries!: QueryClient;
  function List() {
    queries = useQueryClient();
    return <PaymentsPage route={routeOf()} denied={false} mayReconcile />;
  }
  stubApi(routes([gatewayRow({ state: 'FAILED', operations: ['ARCHIVE'] })]));
  renderPage(<List />);
  fireEvent.click(await screen.findByRole('checkbox', { name: t('web.export_select_row') }));
  const group = screen.getByRole('group', { name: t('web.payment_selected_actions') });
  fireEvent.click(within(group).getByRole('button', { name: t('web.payment_manage_archive') }));
  expect(await screen.findByRole('dialog')).toBeInTheDocument();
  const api = stubApi([
    {
      url: '/payments',
      status: 403,
      body: { error: { kind: 'FORBIDDEN', code: 'denied', message: 'no', correlationId: 'c1' } },
    },
  ]);
  await act(async () => {
    await queries.invalidateQueries({ queryKey: ['payments'] });
  });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(screen.queryByRole('group', { name: t('web.payment_selected_actions') })).toBeNull();
  expect(api.calls.some((c) => c.method === 'POST')).toBe(false);
});
