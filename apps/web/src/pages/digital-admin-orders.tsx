import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { DigitalAdminOrderRow, SalesChannel } from '@nexa/contracts';
import { fetchDigitalAdminOrder, fetchDigitalAdminOrders } from '../api/client';
import { formatTimestamp } from '../format';
import { t, type WebKey } from '../i18n/web.fa';
import { Button, Card, Empty, Num, PageHead, PermissionDeniedState, StateSwitch } from '../ui/kit';
import { CodeText, RecordLink } from '../ui/record-ref';
import { STATE_LABELS } from './orders';

export const DIGITAL_ADMIN_ORDERS_PATH = '/virtual-services/orders';
const CHANNEL_LABELS: Record<SalesChannel, WebKey> = {
  TELEGRAM_BOT: 'web.digital_payment_channel_bot',
  TELEGRAM_MINIAPP: 'web.digital_payment_channel_miniapp',
  EXTERNAL_WEB: 'web.digital_order_channel_external',
};

function fulfillmentLabel(fulfillment: DigitalAdminOrderRow['fulfillment']): WebKey {
  if (fulfillment === 'DELIVERED') return 'web.digital_order_delivered';
  if (fulfillment === 'REFUND_REQUESTED') return 'web.digital_order_refund_requested';
  return 'web.digital_order_no_fulfillment';
}

export function DigitalAdminOrdersPage({ denied }: { denied: boolean }) {
  const [history, setHistory] = useState<string[]>([]);
  const cursor = history.at(-1) ?? null;
  const page = useQuery({
    queryKey: ['digital-admin-orders', cursor],
    queryFn: () => fetchDigitalAdminOrders(cursor),
    enabled: !denied,
  });
  if (denied) return <PermissionDeniedState />;

  const items = page.data?.items;
  const nextCursor = page.data?.nextCursor;
  return (
    <>
      <PageHead title={t('web.digital_orders_title')} />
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
