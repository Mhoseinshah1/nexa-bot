import { titleText } from '../digits';
import { DigitalOrderState, OrderList } from './digital-parts';
import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  DIGITAL_FULFILLMENT_STATES,
  ORDER_STATES,
  digitalAdminOrderFiltersSchema,
  type DigitalAdminOrderFilters,
  type DigitalAdminOrderPage,
  type DigitalAdminOrderRow,
  type DigitalOrderRefund,
  type SalesChannel,
} from '@nexa/contracts';
import {
  closeUncertainDigitalPayment,
  compensateDigitalStarsRefund,
  dispatchDigitalStarsRefund,
  fetchDigitalOrderRefund,
  fetchDigitalStarsRefund,
  planDigitalStarsRefund,
  reconcileDigitalStarsRefund,
  recordDigitalRefund,
  fetchDigitalAdminOrder,
  fetchDigitalAdminOrders,
} from '../api/client';
import { formatMoneyText, formatNumber, formatTimestamp } from '../format';
import { t, type WebKey } from '../i18n/web.fa';
import { useScrollHold } from '../ui/scroll-hold';
import { useSubmissionKey } from '../submission-key';
import { DateField } from '../ui/date-field';
import {
  Banner,
  Button,
  Card,
  Empty,
  ErrorRef,
  Field,
  Input,
  Num,
  PageHead,
  PermissionDeniedState,
  Select,
  StateSwitch,
  DataTable,
  KV,
} from '../ui/kit';
import { CodeText } from '../ui/record-ref';
import { OrderCostCard } from './costs';
import { STATE_LABELS } from './orders';
import { messageFor } from './settings';

export const DIGITAL_ADMIN_ORDERS_PATH = '/virtual-services/orders';
const CHANNEL_LABELS: Record<SalesChannel, WebKey> = {
  TELEGRAM_BOT: 'web.digital_payment_channel_bot',
  TELEGRAM_MINIAPP: 'web.digital_payment_channel_miniapp',
  EXTERNAL_WEB: 'web.digital_order_channel_external',
};

export function fulfillmentLabel(fulfillment: DigitalAdminOrderRow['fulfillment']): WebKey {
  switch (fulfillment) {
    case 'AWAITING_DELIVERY':
      return 'web.digital_order_awaiting_delivery';
    case 'PARTIALLY_DELIVERED':
      return 'web.digital_order_partly_delivered';
    case 'DELIVERED':
      return 'web.digital_order_delivered';
    case 'REFUND_REQUESTED':
      return 'web.digital_order_refund_requested';
    case null:
      return 'web.digital_order_no_fulfillment';
  }
}

export function DigitalAdminOrdersPage({
  denied,
  mayFilterCustomer,
}: {
  denied: boolean;
  mayFilterCustomer: boolean;
}) {
  const [submitted, setSubmitted] = useState<DigitalAdminOrderFilters>({});
  const filters = mayFilterCustomer ? submitted : { ...submitted, customerTelegramId: undefined };
  const submitFilters = (next: DigitalAdminOrderFilters) => {
    place.release();
    setSubmitted(next);
    setHistory([]);
  };
  const [history, setHistory] = useState<string[]>([]);
  const cursor = history.at(-1) ?? null;
  const [totals, setTotals] = useState<DigitalAdminOrderPage['totals'] | null>(null);
  // The switch sits over the list it empties: the page keeps its place while the next one is read.
  const place = useScrollHold('main', filters.fulfillment);
  const page = useQuery({
    queryKey: ['digital-admin-orders', filters, cursor],
    queryFn: () => fetchDigitalAdminOrders(cursor, filters),
    enabled: !denied,
  });
  if (denied) return <PermissionDeniedState />;

  const items = page.data?.items;
  // Kept while the next answer is read: the same filters count the same orders.
  if (page.data !== undefined && page.data.totals !== totals) setTotals(page.data.totals);
  const nextCursor = page.data?.nextCursor;
  return (
    <>
      <PageHead title={t('web.digital_orders_title')} />
      <div className="stack">
        <OrderFilters
          mayFilterCustomer={mayFilterCustomer}
          onApply={(next) =>
            submitFilters({
              ...next,
              ...(filters.fulfillment === undefined ? {} : { fulfillment: filters.fulfillment }),
            })
          }
        />
        <div>
          <DeliverySwitch
            totals={totals}
            chosen={filters.fulfillment}
            choose={(fulfillment) => {
              const { fulfillment: _previous, ...rest } = submitted;
              submitFilters({ ...rest, ...(fulfillment === undefined ? {} : { fulfillment }) });
              place.hold();
            }}
          />
        </div>
      </div>
      <StateSwitch
        query={page}
        isEmpty={items?.length === 0}
        empty={<Empty title={t('web.digital_orders_empty')} />}
      >
        {items === undefined ? null : (
          <Card className="dg-card" tight>
            <OrderList items={items} full />
          </Card>
        )}
      </StateSwitch>
      <div className="row">
        {history.length === 0 ? null : (
          <Button onClick={() => setHistory((previous) => previous.slice(0, -1))}>
            {t('web.digital_payment_previous_page')}
          </Button>
        )}
        {nextCursor == null ? null : (
          <Button onClick={() => setHistory((previous) => [...previous, nextCursor])}>
            {t('web.digital_payment_next_page')}
          </Button>
        )}
      </div>
      {place.spacer}
    </>
  );
}

const DELIVERY_STATES = [...DIGITAL_FULFILLMENT_STATES, 'UNRECORDED'] as const;

/** Where delivery stands, with how many orders the filters above hold in each. */
function DeliverySwitch({
  totals,
  chosen,
  choose,
}: {
  totals: DigitalAdminOrderPage['totals'] | null;
  chosen: DigitalAdminOrderFilters['fulfillment'];
  choose: (state: DigitalAdminOrderFilters['fulfillment']) => void;
}) {
  const count = (state: DigitalAdminOrderFilters['fulfillment']) =>
    totals === null ? null : state === undefined ? sum(Object.values(totals)) : totals[state];
  return (
    <div className="lc-seg gl-states" role="group" aria-label={t('web.digital_order_fulfillment')}>
      {[undefined, ...DELIVERY_STATES].map((state) => (
        <button
          key={state ?? 'ALL'}
          type="button"
          aria-pressed={chosen === state}
          onClick={() => choose(state)}
        >
          {t(
            state === undefined
              ? 'web.all'
              : fulfillmentLabel(state === 'UNRECORDED' ? null : state),
          )}{' '}
          {count(state) !== null && <small>{formatNumber(count(state) ?? 0)}</small>}
        </button>
      ))}
    </div>
  );
}
const sum = (values: readonly number[]) => values.reduce((total, one) => total + one, 0);

function OrderFilters({
  mayFilterCustomer,
  onApply,
}: {
  mayFilterCustomer: boolean;
  onApply: (filters: DigitalAdminOrderFilters) => void;
}) {
  const [from, setFrom] = useState('');
  const [through, setThrough] = useState('');
  const [invalid, setInvalid] = useState(false);

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = Object.fromEntries(
      Array.from(new FormData(event.currentTarget).entries()).filter(([, value]) => value !== ''),
    );
    const result = digitalAdminOrderFiltersSchema.safeParse({
      ...text,
      ...(from === '' ? {} : { from }),
      ...(through === '' ? {} : { through }),
    });
    setInvalid(!result.success);
    if (result.success) onApply(result.data);
  }

  return (
    <Card className="dg-order-filter">
      <form
        onSubmit={apply}
        onReset={() => {
          setFrom('');
          setThrough('');
          setInvalid(false);
          onApply({});
        }}
      >
        <div className="row">
          <Field label={t('web.digital_order_reference')} htmlFor="digital-orders-code">
            <Input id="digital-orders-code" name="code" dir="ltr" maxLength={8} />
          </Field>
          <Field label={t('web.digital_inventory_product')} htmlFor="digital-orders-product">
            <Input id="digital-orders-product" name="product" maxLength={120} />
          </Field>
          <Field label={t('web.status')} htmlFor="digital-orders-state">
            <Select id="digital-orders-state" name="state">
              <option value="">{t('web.all')}</option>
              {ORDER_STATES.map((state) => (
                <option key={state} value={state}>
                  {t(STATE_LABELS[state])}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t('web.digital_order_pricing')} htmlFor="digital-orders-pricing">
            <Select id="digital-orders-pricing" name="pricing">
              <option value="">{t('web.all')}</option>
              <option value="RESELLER_TIER">{t('web.digital_order_pricing_reseller')}</option>
              <option value="RETAIL">{t('web.digital_order_pricing_retail')}</option>
            </Select>
          </Field>
          {mayFilterCustomer ? (
            <Field label={t('web.digital_order_customer_filter')} htmlFor="digital-orders-customer">
              <Input
                id="digital-orders-customer"
                name="customerTelegramId"
                dir="ltr"
                inputMode="numeric"
                maxLength={19}
              />
            </Field>
          ) : null}
          <Field label={t('web.digital_orders_from_utc')} htmlFor="digital-orders-from">
            <DateField
              id="digital-orders-from"
              value={from}
              onChange={setFrom}
              label={t('web.digital_orders_from_utc')}
            />
          </Field>
          <Field label={t('web.digital_orders_through_utc')} htmlFor="digital-orders-through">
            <DateField
              id="digital-orders-through"
              value={through}
              onChange={setThrough}
              label={t('web.digital_orders_through_utc')}
            />
          </Field>
        </div>
        {invalid ? (
          <Banner tone="warn" role="alert">
            {t('web.digital_orders_filter_invalid')}
          </Banner>
        ) : null}
        <div className="row">
          <Button type="submit" variant={'primary'}>
            {t('web.filters_show_result')}
          </Button>
          <Button type="reset">{t('web.filters_clear_all')}</Button>
        </div>
      </form>
    </Card>
  );
}

export function DigitalAdminOrderDetailPage({
  denied,
  id,
  mayRefund,
  mayReconcile,
  mayViewCosts = false,
  mayEditCosts = false,
}: {
  denied: boolean;
  id: string;
  /** The owner's alone, as on every other order. */
  mayViewCosts?: boolean;
  mayEditCosts?: boolean;
  /** `digital.refunds.manage` */
  mayRefund: boolean;
  /** `digital.reconcile` */
  mayReconcile: boolean;
}) {
  const detail = useQuery({
    queryKey: ['digital-admin-order', id],
    queryFn: () => fetchDigitalAdminOrder(id),
    enabled: !denied,
  });
  if (denied) return <PermissionDeniedState />;

  const data = detail.data;
  return (
    <>
      <PageHead title={t('web.order_detail')} />
      <StateSwitch query={detail}>
        {data === undefined ? null : (
          <>
            <Card>
              <KV
                columns
                items={[
                  [t('web.digital_order_reference'), <CodeText key="c" code={data.order.code} />],
                  [t('web.status'), <DigitalOrderState key="s" value={data.order.state} />],
                  [t('web.digital_order_fulfillment'), t(fulfillmentLabel(data.order.fulfillment))],
                  [t('web.order_created_at'), formatTimestamp(data.order.createdAt)],
                  [
                    t('web.order_settled_at'),
                    data.order.settledAt === null ? '—' : formatTimestamp(data.order.settledAt),
                  ],
                ]}
              />
            </Card>
            {mayRefund && (
              <OrderRefund key={`refund-${id}`} orderId={id} mayReconcile={mayReconcile} />
            )}
            <UncertainPayment key={id} orderId={id} paymentId={data.uncertainPaymentId} />
            {mayViewCosts && data.order.settledAt !== null && (
              <OrderCostCard orderId={id} mayEdit={mayEditCosts} />
            )}
            <Card title={t('web.digital_order_lines')}>
              {data.lines.length === 0 ? (
                <Empty title={t('web.digital_order_no_lines')} />
              ) : (
                <DataTable
                  caption={t('web.digital_order_lines')}
                  rows={data.lines.map((line, index) => ({ ...line, key: String(index) }))}
                  rowKey={(line) => line.key}
                  columns={[
                    {
                      key: 'product',
                      header: t('web.digital_inventory_product'),
                      render: (line) => titleText(line.productTitle),
                    },
                    {
                      key: 'variant',
                      header: t('web.digital_inventory_variant'),
                      render: (line) => titleText(line.variantTitle),
                    },
                    {
                      key: 'quantity',
                      header: t('web.order_quantity'),
                      render: (line) => <Num value={line.quantity} />,
                    },
                    {
                      key: 'channel',
                      header: t('web.digital_payment_channel'),
                      render: (line) => t(CHANNEL_LABELS[line.channel]),
                    },
                  ]}
                />
              )}
            </Card>
          </>
        )}
      </StateSwitch>
    </>
  );
}

const REFUND_CHANNEL: Readonly<Record<NonNullable<DigitalOrderRefund['channel']>, WebKey>> = {
  PROVIDER: 'web.digital_refund_by_stars',
  WALLET_CREDIT: 'web.digital_refund_by_wallet',
  EXTERNAL_MANUAL: 'web.digital_refund_by_hand',
};

/**
 * The money an order is owed back. The way is the payment's own: Telegram returns Stars, a wallet
 * payment goes back to the wallet, and any other is returned by a person who records it here.
 */
function OrderRefund({ orderId, mayReconcile }: { orderId: string; mayReconcile: boolean }) {
  const client = useQueryClient();
  const queryKey = ['digital-order-refund', orderId];
  const query = useQuery({ queryKey, queryFn: () => fetchDigitalOrderRefund(orderId) });
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const submission = useSubmissionKey();
  const refresh = () => void client.invalidateQueries({ queryKey });
  const record = useMutation({
    mutationFn: recordDigitalRefund,
    onSuccess: () => {
      submission.settle();
      refresh();
    },
    onError: (error) => submission.settleOn(error, { onConflict: refresh }),
  });
  const stars = useMutation({
    mutationFn: async () => {
      const plan = await planDigitalStarsRefund({
        orderId,
        idempotencyKey: submission.current({ orderId, step: 'plan' }),
      });
      if (plan.status === 'UNAVAILABLE') return plan;
      const { attempt } = await fetchDigitalStarsRefund(plan.refundId);
      const body = { refundId: plan.refundId, attemptNumber: attempt.number };
      return dispatchDigitalStarsRefund({
        ...body,
        idempotencyKey: `digital-stars:${plan.refundId}:${String(attempt.number)}`,
      });
    },
    onSuccess: () => {
      submission.settle();
      refresh();
    },
    onError: (error) => submission.settleOn(error, { onConflict: refresh }),
  });
  const data = query.data;
  const wallet = data?.starsWalletCompensation;
  const sent =
    data?.channel === 'PROVIDER' ? (wallet?.providerRefundId ?? data.refund?.id ?? null) : null;
  const compensate = useMutation({
    mutationFn: compensateDigitalStarsRefund,
    onSuccess: () => {
      submission.settle();
      refresh();
      void client.invalidateQueries({ queryKey: ['digital-admin-order', orderId] });
    },
    onError: (error) => submission.settleOn(error, { onConflict: refresh }),
  });
  const attempt = useQuery({
    queryKey: ['digital-stars-refund', sent],
    queryFn: () => fetchDigitalStarsRefund(sent ?? ''),
    enabled: sent !== null && data?.refund?.state !== 'COMPLETED',
  });
  const ask = useMutation({
    mutationFn: reconcileDigitalStarsRefund,
    onSettled: () => {
      submission.settle();
      refresh();
      void attempt.refetch();
    },
  });
  if (data === undefined || data.channel === null) {
    return query.isError ? (
      <Banner tone="danger">
        {messageFor(query.error)} <ErrorRef error={query.error} />
      </Banner>
    ) : null;
  }
  const owed = data.fulfillment === 'REFUND_REQUESTED' && data.refund?.state !== 'COMPLETED';
  if (!owed && data.refund === null) return null;
  const failure = record.error ?? stars.error ?? attempt.error ?? ask.error ?? compensate.error;
  const step = attempt.data?.attempt;
  const byHand = data.channel === 'EXTERNAL_MANUAL';
  const ready = note.trim().length >= 3 && (!byHand || reference.trim() !== '');
  return (
    <Card title={t('web.digital_refund_title')}>
      <KV
        columns
        items={[
          [t('web.digital_refund_way'), t(REFUND_CHANNEL[data.channel])],
          [
            t('web.digital_payment_amount'),
            data.amountMinor === null || data.currency === null
              ? '—'
              : formatMoneyText({ amountMinor: data.amountMinor, currency: data.currency }),
          ],
          ...(data.refund === null
            ? []
            : ([
                [
                  t('web.status'),
                  t(
                    data.refund.state === 'COMPLETED'
                      ? 'web.digital_delivery_refunded'
                      : data.refund.state === 'FAILED'
                        ? 'web.digital_refund_failed_state'
                        : 'web.digital_refund_in_progress',
                  ),
                ],
                [t('web.digital_payment_recorded_at'), formatTimestamp(data.refund.at)],
                [t('web.digital_refund_reference'), data.refund.externalReference ?? '—'],
              ] as [string, string][])),
        ]}
      />
      {owed && step !== undefined && step.state !== 'PLANNED' && (
        <Banner tone={step.state === 'FAILED' ? 'danger' : 'info'}>
          {t(
            step.state === 'FAILED' ? 'web.digital_refund_refused' : 'web.digital_refund_awaiting',
          )}
        </Banner>
      )}
      {owed && mayReconcile && (step?.state === 'IN_FLIGHT' || step?.state === 'UNKNOWN') && (
        <Button
          disabled={ask.isPending}
          onClick={() => {
            const body = { refundId: sent ?? '', attemptNumber: step.number };
            ask.mutate({ ...body, idempotencyKey: submission.current({ ...body, step: 'ask' }) });
          }}
        >
          {t('web.digital_refund_ask')}
        </Button>
      )}
      {owed &&
        wallet === undefined &&
        data.channel === 'PROVIDER' &&
        (sent === null || step?.state === 'PLANNED') && (
          <Button variant="primary" disabled={stars.isPending} onClick={() => stars.mutate()}>
            {t('web.digital_refund_send_stars')}
          </Button>
        )}
      {owed &&
        wallet !== undefined &&
        (wallet.consentedAt === null ? (
          <Banner tone="info">{t('web.digital_stars_wallet_waiting_consent')}</Banner>
        ) : (
          <form
            className="form-grid"
            onSubmit={(event) => {
              event.preventDefault();
              if (note.trim().length < 3) return;
              const body = {
                orderId,
                providerRefundId: wallet.providerRefundId,
                note: note.trim(),
              };
              compensate.mutate({ ...body, idempotencyKey: submission.current(body) });
            }}
          >
            <p>
              {t('web.digital_stars_wallet_consent_at')} {formatTimestamp(wallet.consentedAt)}
            </p>
            <Field label={t('web.digital_transfer_note')} htmlFor="digital-stars-wallet-note">
              <Input
                id="digital-stars-wallet-note"
                value={note}
                maxLength={500}
                onChange={(event) => setNote(event.target.value)}
              />
            </Field>
            <Button
              type="submit"
              variant="primary"
              disabled={note.trim().length < 3 || compensate.isPending}
            >
              {t('web.digital_refund_to_wallet')}
            </Button>
          </form>
        ))}
      {owed && data.channel !== 'PROVIDER' && (
        <form
          className="form-grid"
          onSubmit={(event) => {
            event.preventDefault();
            if (!ready) return;
            const body = {
              orderId,
              note: note.trim(),
              ...(byHand ? { externalReference: reference.trim() } : {}),
            };
            record.mutate({ ...body, idempotencyKey: submission.current(body) });
          }}
        >
          {byHand && (
            <Field
              label={t('web.digital_refund_reference')}
              htmlFor="digital-refund-reference"
              hint={t('web.digital_refund_reference_hint')}
            >
              <Input
                id="digital-refund-reference"
                dir="ltr"
                value={reference}
                maxLength={140}
                onChange={(event) => setReference(event.target.value)}
              />
            </Field>
          )}
          <Field label={t('web.digital_transfer_note')} htmlFor="digital-refund-note">
            <Input
              id="digital-refund-note"
              value={note}
              maxLength={500}
              onChange={(event) => setNote(event.target.value)}
            />
          </Field>
          <Button type="submit" variant="primary" disabled={!ready || record.isPending}>
            {t(byHand ? 'web.digital_refund_record' : 'web.digital_refund_to_wallet')}
          </Button>
        </form>
      )}
      {stars.data?.status === 'UNAVAILABLE' && (
        <Banner tone="warn">{t('web.digital_refund_unavailable')}</Banner>
      )}
      {failure !== null && (
        <Banner tone="danger">
          {messageFor(failure)} <ErrorRef error={failure} />
        </Banner>
      )}
    </Card>
  );
}

/**
 * F-03: a Stars payment Telegram was allowed to take and never reported. The operator says what
 * they looked at and that no charge was there; the server closes the order and frees its stock.
 * Nothing here can mark it paid.
 */
function UncertainPayment({ orderId, paymentId }: { orderId: string; paymentId: string | null }) {
  const [note, setNote] = useState('');
  const [checked, setChecked] = useState(false);
  const submission = useSubmissionKey();
  const client = useQueryClient();
  const refresh = () => {
    void client.invalidateQueries({ queryKey: ['digital-admin-order', orderId] });
    void client.invalidateQueries({ queryKey: ['digital-admin-orders'] });
  };
  const close = useMutation({
    mutationFn: closeUncertainDigitalPayment,
    onSuccess: () => {
      submission.settle();
      refresh();
    },
    onError: (error) => submission.settleOn(error, { onConflict: refresh }),
  });
  if (close.isSuccess) {
    return (
      <Banner tone="ok" role="status">
        {t('web.digital_order_uncertain_closed')}
      </Banner>
    );
  }
  if (paymentId === null) return null;
  const command = { paymentId, note: note.trim(), confirm: 'NO_CHARGE_FOUND' as const };
  const ready = checked && command.note.length >= 3 && !close.isPending;
  return (
    <Card title={t('web.digital_order_uncertain')}>
      <Banner tone="warn">{t('web.digital_order_uncertain_help')}</Banner>
      <form
        className="form-grid"
        onSubmit={(event) => {
          event.preventDefault();
          if (ready) close.mutate({ ...command, idempotencyKey: submission.current(command) });
        }}
      >
        <Field label={t('web.digital_order_uncertain_note')} htmlFor="digital-uncertain-note">
          <Input
            id="digital-uncertain-note"
            value={note}
            maxLength={500}
            disabled={close.isPending}
            onChange={(event) => setNote(event.target.value)}
          />
        </Field>
        <label className="row">
          <input
            type="checkbox"
            checked={checked}
            disabled={close.isPending}
            onChange={(event) => setChecked(event.target.checked)}
          />
          {t('web.digital_order_uncertain_checked')}
        </label>
        <Button type="submit" variant="danger" disabled={!ready}>
          {t('web.digital_order_uncertain_close')}
        </Button>
      </form>
      {close.isError ? (
        <Banner tone="danger">
          {messageFor(close.error)} <ErrorRef error={close.error} />
        </Banner>
      ) : null}
    </Card>
  );
}
