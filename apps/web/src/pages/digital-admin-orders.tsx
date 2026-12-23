import { DigitalOrderState, OrderList } from './digital-parts';
import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ORDER_STATES,
  digitalAdminOrderFiltersSchema,
  type DigitalAdminOrderFilters,
  type DigitalAdminOrderRow,
  type SalesChannel,
} from '@nexa/contracts';
import {
  closeUncertainDigitalPayment,
  fetchDigitalAdminOrder,
  fetchDigitalAdminOrders,
} from '../api/client';
import { formatTimestamp } from '../format';
import { t, type WebKey } from '../i18n/web.fa';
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
import { STATE_LABELS } from './orders';
import { messageFor } from './settings';

export const DIGITAL_ADMIN_ORDERS_PATH = '/virtual-services/orders';
const CHANNEL_LABELS: Record<SalesChannel, WebKey> = {
  TELEGRAM_BOT: 'web.digital_payment_channel_bot',
  TELEGRAM_MINIAPP: 'web.digital_payment_channel_miniapp',
  EXTERNAL_WEB: 'web.digital_order_channel_external',
};

export function fulfillmentLabel(fulfillment: DigitalAdminOrderRow['fulfillment']): WebKey {
  if (fulfillment === 'DELIVERED') return 'web.digital_order_delivered';
  if (fulfillment === 'REFUND_REQUESTED') return 'web.digital_order_refund_requested';
  return 'web.digital_order_no_fulfillment';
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
    setSubmitted(next);
    setHistory([]);
  };
  const [history, setHistory] = useState<string[]>([]);
  const cursor = history.at(-1) ?? null;
  const page = useQuery({
    queryKey: ['digital-admin-orders', filters, cursor],
    queryFn: () => fetchDigitalAdminOrders(cursor, filters),
    enabled: !denied,
  });
  if (denied) return <PermissionDeniedState />;

  const items = page.data?.items;
  const nextCursor = page.data?.nextCursor;
  return (
    <>
      <PageHead title={t('web.digital_orders_title')} />
      <OrderFilters mayFilterCustomer={mayFilterCustomer} onApply={submitFilters} />
      <StateSwitch
        query={page}
        isEmpty={items?.length === 0}
        empty={<Empty title={t('web.digital_orders_empty')} />}
      >
        {items === undefined ? null : (
          <Card className="dg-card" tight>
            <OrderList items={items} />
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
    </>
  );
}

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
          <Field label={t('web.digital_order_fulfillment')} htmlFor="digital-orders-fulfillment">
            <Select id="digital-orders-fulfillment" name="fulfillment">
              <option value="">{t('web.all')}</option>
              <option value="DELIVERED">{t('web.digital_order_delivered')}</option>
              <option value="REFUND_REQUESTED">{t('web.digital_order_refund_requested')}</option>
              <option value="UNRECORDED">{t('web.digital_order_no_fulfillment')}</option>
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

export function DigitalAdminOrderDetailPage({ denied, id }: { denied: boolean; id: string }) {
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
            <UncertainPayment key={id} orderId={id} paymentId={data.uncertainPaymentId} />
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
                      render: (line) => line.productTitle,
                    },
                    {
                      key: 'variant',
                      header: t('web.digital_inventory_variant'),
                      render: (line) => line.variantTitle,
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
