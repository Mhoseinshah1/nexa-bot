import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  ORDER_STATES,
  digitalAdminOrderFiltersSchema,
  type DigitalAdminOrderFilters,
  type DigitalAdminOrderRow,
  type SalesChannel,
} from '@nexa/contracts';
import { fetchDigitalAdminOrder, fetchDigitalAdminOrders } from '../api/client';
import { formatTimestamp } from '../format';
import { t, type WebKey } from '../i18n/web.fa';
import { DateField } from '../ui/date-field';
import {
  Banner,
  Button,
  Card,
  Empty,
  Field,
  Input,
  Num,
  PageHead,
  PermissionDeniedState,
  Select,
  StateSwitch,
} from '../ui/kit';
import { CodeText, RecordLink } from '../ui/record-ref';
import { STATE_LABELS } from './orders';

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
          <Card>
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">{t('web.digital_order_reference')}</th>
                  <th scope="col">{t('web.status')}</th>
                  <th scope="col">{t('web.digital_order_fulfillment')}</th>
                  <th scope="col">{t('web.order_created_at')}</th>
                </tr>
              </thead>
              <tbody>
                {items.map((order) => (
                  <tr key={order.id}>
                    <td>
                      <RecordLink
                        href={`${DIGITAL_ADMIN_ORDERS_PATH}/${encodeURIComponent(order.id)}`}
                        id={order.id}
                        code={order.code}
                        copy={false}
                      />
                    </td>
                    <td>{t(STATE_LABELS[order.state])}</td>
                    <td>{t(fulfillmentLabel(order.fulfillment))}</td>
                    <td>{formatTimestamp(order.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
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
    <Card>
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
          <Button type="submit">{t('web.filters_show_result')}</Button>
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
              <dl>
                <dt>{t('web.digital_order_reference')}</dt>
                <dd>
                  <CodeText code={data.order.code} />
                </dd>
                <dt>{t('web.status')}</dt>
                <dd>{t(STATE_LABELS[data.order.state])}</dd>
                <dt>{t('web.digital_order_fulfillment')}</dt>
                <dd>{t(fulfillmentLabel(data.order.fulfillment))}</dd>
                <dt>{t('web.order_created_at')}</dt>
                <dd>{formatTimestamp(data.order.createdAt)}</dd>
                {data.order.settledAt === null ? null : (
                  <>
                    <dt>{t('web.order_settled_at')}</dt>
                    <dd>{formatTimestamp(data.order.settledAt)}</dd>
                  </>
                )}
              </dl>
            </Card>
            <Card title={t('web.digital_order_lines')}>
              {data.lines.length === 0 ? (
                <Empty title={t('web.digital_order_no_lines')} />
              ) : (
                <table className="table">
                  <thead>
                    <tr>
                      <th scope="col">{t('web.digital_inventory_product')}</th>
                      <th scope="col">{t('web.digital_inventory_variant')}</th>
                      <th scope="col">{t('web.order_quantity')}</th>
                      <th scope="col">{t('web.digital_payment_channel')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.lines.map((line, index) => (
                      <tr key={index}>
                        <td>{line.productTitle}</td>
                        <td>{line.variantTitle}</td>
                        <td>
                          <Num value={line.quantity} />
                        </td>
                        <td>{t(CHANNEL_LABELS[line.channel])}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Card>
          </>
        )}
      </StateSwitch>
    </>
  );
}
