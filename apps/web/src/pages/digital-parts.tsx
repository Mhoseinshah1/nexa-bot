import { titleText } from '../digits';
import { useState, type ReactNode } from 'react';
import { useLinkHandler } from '../router';
import { formatTimestamp } from '../format';
import { Badge, Button, DataTable, Money, Num, Progress, type Column } from '../ui/kit';
import { CustomerIdentityLink } from '../ui/customer-identity';
import { RecordLink } from '../ui/record-ref';
import { Icon, type IconName } from '../ui/icons';
import { t, type WebKey } from '../i18n/web.fa';
import { formatNumber } from '../format';
import { matchesText } from '../ui/search-text';
import { SearchField } from '../ui/search-field';
import { STATE_LABELS } from './orders';

import type { DigitalAdminOrderListRow, DigitalAdminOrderRow } from '@nexa/contracts';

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

export const digitalBase = '/virtual-services/';
export function Mark({ name }: { name: IconName }) {
  return (
    <span className="dg-mark">
      <Icon name={name} size={16} />
    </span>
  );
}
export function DigLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <a className="btn sm dg-link" href={digitalBase + to} onClick={useLinkHandler()}>
      {children}
      <Icon name="chevronLeft" size={13} />
    </a>
  );
}
export function Clear({ reset }: { reset: () => void }) {
  return (
    <div className="dg-no" role="status">
      {t('web.digital_none_found')}
      <Button size="sm" onClick={reset}>
        {t('web.digital_filters_clear')}
      </Button>
    </div>
  );
}
// Missing on an old API is different from an explicitly absent order-time title.
export function DigitalTitle({ title }: { title: string | null | undefined }) {
  if (title !== undefined && title !== null && title.trim() !== '') return titleText(title);
  return (
    <>
      {t('web.purpose_digital_product')}
      {title !== undefined && (
        <>
          {' · '}
          <span className="muted small">{t('web.orders_digital_no_title')}</span>
        </>
      )}
    </>
  );
}

/** Why a digital row has no figure here: withheld for want of a permission, or not recorded. */
export function Withheld({
  order,
  field,
}: {
  order: Pick<DigitalAdminOrderListRow, 'restricted'>;
  field: 'TOTAL' | 'CUSTOMER';
}) {
  const restricted = order.restricted?.includes(field) === true;
  return (
    <span
      className="muted small"
      title={t(
        restricted ? 'web.orders_digital_restricted_hint' : 'web.orders_digital_missing_hint',
      )}
    >
      {t(
        restricted
          ? 'web.orders_digital_restricted'
          : field === 'TOTAL'
            ? 'web.orders_digital_no_total'
            : 'web.orders_digital_no_customer',
      )}
    </span>
  );
}

/**
 * Digital orders. `full` adds what was sold, to whom and for how much: the server sends each under
 * its own permission, and says which it withheld.
 */
export function OrderList({
  items,
  full = false,
}: {
  items: readonly DigitalAdminOrderListRow[];
  full?: boolean;
}) {
  const follow = useLinkHandler();
  const sold: readonly Column<DigitalAdminOrderListRow>[] = [
    {
      key: 'product',
      header: t('web.digital_inventory_product'),
      render: (order) => (
        <a href={`${digitalBase}orders/${encodeURIComponent(order.id)}`} onClick={follow}>
          <DigitalTitle title={order.lineTitle} />
        </a>
      ),
    },
    {
      key: 'customer',
      header: t('web.order_customer'),
      render: (order) =>
        order.customer === undefined ? (
          <Withheld order={order} field="CUSTOMER" />
        ) : (
          <span className="order-user">
            <CustomerIdentityLink
              customerId={order.customer.id}
              telegramUserId={order.customer.telegramUserId}
              username={order.customer.username}
              onLink={follow}
            />
          </span>
        ),
    },
    {
      key: 'total',
      header: t('web.order_total'),
      render: (order) =>
        order.total === undefined ? (
          <Withheld order={order} field="TOTAL" />
        ) : (
          <Money value={order.total} />
        ),
    },
  ];
  const columns: readonly Column<DigitalAdminOrderListRow>[] = [
    {
      key: 'order',
      header: t('web.digital_order_reference'),
      render: (order) => (
        <RecordLink
          href={`${digitalBase}orders/${encodeURIComponent(order.id)}`}
          id={order.id}
          code={order.code}
          copy={false}
        />
      ),
    },
    ...(full ? sold : []),
    {
      key: 'state',
      header: t('web.status'),
      render: (order) => <DigitalOrderState value={order.state} />,
    },
    {
      key: 'fulfillment',
      header: t('web.digital_order_fulfillment'),
      render: (order) => t(fulfillmentLabel(order.fulfillment)),
    },
    {
      key: 'createdAt',
      header: t('web.order_created_at'),
      render: (order) => <bdi dir="ltr">{formatTimestamp(order.createdAt)}</bdi>,
    },
  ];
  return (
    <DataTable
      caption={t('web.digital_orders_title')}
      columns={columns}
      rows={items}
      rowKey={(order) => order.id}
    />
  );
}
export function DigitalOrderState({ value }: { value: DigitalAdminOrderRow['state'] }) {
  return (
    <Badge dot tone={value === 'PAID' ? 'ok' : value === 'AWAITING_PAYMENT' ? 'warn' : 'neutral'}>
      {t(STATE_LABELS[value])}
    </Badge>
  );
}
export type StockItem = { id: string; title: string; productTitle: string; availableCount: number };

const byAvailability = (a: StockItem, b: StockItem) => a.availableCount - b.availableCount;

/** The five variants closest to running out, each a link to its stock. */
export function StockPreview({ items }: { items: readonly StockItem[] }) {
  const follow = useLinkHandler();
  const all = [...items].sort(byAvailability);
  const max = Math.max(1, ...all.map((item) => item.availableCount));
  return (
    <div className="dg-panel dg-stock">
      <div className="dg-stock-stats">
        <span>
          {t('web.digital_stock_total')}{' '}
          <b>
            <Num value={all.reduce((sum, item) => sum + item.availableCount, 0)} />
          </b>
        </span>
        <span>
          {t('web.digital_stock_out')}{' '}
          <b>
            <Num value={all.filter((item) => item.availableCount === 0).length} />
          </b>
        </span>
      </div>
      {all.slice(0, 5).map((item) => (
        <a
          key={item.id}
          className="dg-stock-mini"
          href={`${digitalBase}inventory?variant=${encodeURIComponent(item.id)}`}
          onClick={follow}
        >
          <div>
            <b>{titleText(item.productTitle)}</b>
            <small>{titleText(item.title)}</small>
          </div>
          <div className="dg-stock-meter">
            {item.availableCount === 0 ? (
              <Badge tone="danger">{t('web.digital_stock_out')}</Badge>
            ) : (
              <>
                <b>
                  <Num value={item.availableCount} />
                </b>
                <Progress
                  tone="ok"
                  value={item.availableCount}
                  max={max}
                  label={titleText(`${item.productTitle} ${item.title}`)}
                />
              </>
            )}
          </div>
          <span className="dg-end">
            <Icon name="chevronLeft" size={14} />
          </span>
        </a>
      ))}
    </div>
  );
}

/** Every variant's stock. The endpoint returns the whole list, so the search and the counts are over all of it. */
export function StockTable({
  items,
  manage,
}: {
  items: readonly StockItem[];
  manage?: ((item: StockItem) => void) | undefined;
}) {
  const [query, setQuery] = useState('');
  const [onlyOut, setOnlyOut] = useState(false);
  const missing = items.filter((item) => item.availableCount === 0).length;
  const shown = items.filter(
    (item) =>
      matchesText(query, item.title, item.productTitle) && (!onlyOut || item.availableCount === 0),
  );
  const columns: readonly Column<StockItem>[] = [
    {
      key: 'product',
      header: t('web.digital_inventory_product'),
      render: (item) => <b>{titleText(item.productTitle)}</b>,
    },
    {
      key: 'variant',
      header: t('web.digital_inventory_variant'),
      render: (item) => titleText(item.title),
    },
    {
      key: 'count',
      header: t('web.digital_inventory_available'),
      render: (item) => <Num value={item.availableCount} />,
    },
    {
      key: 'state',
      header: t('web.status'),
      render: (item) => (
        <Badge dot tone={item.availableCount === 0 ? 'danger' : 'ok'}>
          {t(item.availableCount === 0 ? 'web.digital_stock_out' : 'web.digital_stock_in')}
        </Badge>
      ),
    },
    ...(manage === undefined
      ? []
      : [
          {
            key: 'actions',
            header: t('web.rule_actions'),
            render: (item: StockItem) => (
              <Button size="sm" icon="plus" onClick={() => manage(item)}>
                {t('web.digital_stock_add')}
              </Button>
            ),
          },
        ]),
  ];
  return (
    <>
      <div className="dg-tools gl-searchrow">
        <SearchField label={t('web.digital_stock_search')} value={query} onChange={setQuery} />
        <div className="lc-seg" role="group" aria-label={t('web.digital_inventory_available')}>
          <button type="button" aria-pressed={!onlyOut} onClick={() => setOnlyOut(false)}>
            {t('web.digital_payment_filter_all')} <small>{formatNumber(items.length)}</small>
          </button>
          <button type="button" aria-pressed={onlyOut} onClick={() => setOnlyOut(true)}>
            {t('web.digital_stock_out')} <small>{formatNumber(missing)}</small>
          </button>
        </div>
      </div>
      {shown.length === 0 ? (
        <Clear
          reset={() => {
            setQuery('');
            setOnlyOut(false);
          }}
        />
      ) : (
        <DataTable
          caption={t('web.digital_inventory_title')}
          columns={columns}
          rows={shown}
          rowKey={(item) => item.id}
        />
      )}
    </>
  );
}
