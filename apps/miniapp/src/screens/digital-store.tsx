import { useState, useSyncExternalStore, type ReactNode } from 'react';
import {
  MINIAPP_DIGITAL_ROUTES,
  miniAppDigitalCatalogSchema,
  miniAppDigitalOrderSchema,
  miniAppDigitalOrdersSchema,
  type MiniAppDigitalCatalogQuery,
  type MiniAppDigitalOrder,
} from '@nexa/contracts';
import type { MiniAppApi } from '../api.js';
import { useApp } from '../app.js';
import { dateTime, money } from '../format.js';
import { t } from '../i18n/t.js';
import {
  appendPage,
  Button,
  Card,
  Loading,
  Ltr,
  Row,
  useLoad,
  useReloadWhenVisible,
} from '../ui.js';
import { DigitalOrderReveal } from './digital-order-reveal.js';

export function DigitalStoreLinks() {
  const { navigate } = useApp();
  return (
    <div className="actions">
      <Button onClick={() => navigate({ name: 'digital-catalog' })}>
        {t('miniapp.digital_catalog')}
      </Button>
      <Button onClick={() => navigate({ name: 'digital-orders' })}>
        {t('miniapp.digital_orders')}
      </Button>
    </div>
  );
}

function useSessionIdentity(api: MiniAppApi) {
  return useSyncExternalStore(api.subscribeSession, api.getSessionContext);
}

export function DigitalCatalog({
  category,
  product,
}: {
  category: string | null;
  product: string | null;
}) {
  const { api, navigate } = useApp();
  const context = useSessionIdentity(api);
  if (context === null) return null;
  return (
    <main className="page">
      <h1 className="title">{t('miniapp.digital_catalog')}</h1>
      {product === null ? (
        <>
          <CatalogPages
            api={api}
            key={`${context}/categories/${category ?? ''}`}
            kind="category"
            parentId={category}
            title={t('miniapp.digital_categories')}
            onPick={(id) => navigate({ name: 'digital-catalog', category: id })}
          />
          {category !== null && (
            <CatalogPages
              api={api}
              key={`${context}/products/${category}`}
              kind="product"
              parentId={category}
              title={t('miniapp.digital_products')}
              onPick={(id) => navigate({ name: 'digital-catalog', product: id })}
            />
          )}
        </>
      ) : (
        <CatalogPages
          api={api}
          key={`${context}/variants/${product}`}
          kind="variant"
          parentId={product}
          title={t('miniapp.digital_variants')}
        />
      )}
    </main>
  );
}

type DigitalOrderSummary = Omit<MiniAppDigitalOrder, 'allocations' | 'nextAllocation'>;

export function DigitalOrders() {
  const { api, navigate } = useApp();
  const context = useSessionIdentity(api);
  if (context === null) return null;
  return (
    <main className="page">
      <h1 className="title">{t('miniapp.digital_orders')}</h1>
      <DigitalPages<DigitalOrderSummary>
        key={context}
        api={api}
        read={(after) =>
          api.get(MINIAPP_DIGITAL_ROUTES.orders, {}, miniAppDigitalOrdersSchema, params(after))
        }
        empty={t('miniapp.digital_orders_empty')}
        renderItem={(item) => (
          <Card>
            <Row label={t('miniapp.digital_product')} value={item.product} />
            <Row label={t('miniapp.digital_status')} value={t(labelFor(item))} />
            <Button onClick={() => navigate({ name: 'digital-order', orderId: item.id })}>
              {t('miniapp.digital_order_detail')}
            </Button>
          </Card>
        )}
      />
    </main>
  );
}

export function DigitalOrderDetail({ orderId }: { orderId: string }) {
  const { api } = useApp();
  const context = useSessionIdentity(api);
  if (context === null) return null;
  return <OrderDetail key={`${context}/${orderId}`} api={api} orderId={orderId} />;
}

function OrderDetail({ api, orderId }: { api: MiniAppApi; orderId: string }) {
  const [after, setAfter] = useState<string | null>(null);
  const { loaded, reload } = useLoad(
    () =>
      api.get(MINIAPP_DIGITAL_ROUTES.order, { orderId }, miniAppDigitalOrderSchema, params(after)),
    [api, orderId, after],
  );
  useReloadWhenVisible(reload);
  return (
    <main className="page">
      <h1 className="title">{t('miniapp.digital_order_detail')}</h1>
      <Loading loaded={loaded} reload={reload}>
        {(order) => (
          <>
            <Card>
              {order.orderCode !== null && (
                <Row
                  label={t('miniapp.digital_order_reference')}
                  value={<Ltr>{order.orderCode}</Ltr>}
                />
              )}
              <Row label={t('miniapp.digital_product')} value={order.product} />
              <Row label={t('miniapp.digital_variant')} value={order.variant} />
              <Row
                label={t('miniapp.digital_quantity')}
                value={order.quantity.toLocaleString('fa-IR')}
              />
              <Row label={t('miniapp.digital_total')} value={money(order.total)} />
              <Row label={t('miniapp.digital_created')} value={dateTime(order.createdAt)} />
              <Row label={t('miniapp.digital_status')} value={t(labelFor(order))} />
              <Button onClick={reload}>{t('miniapp.digital_refresh')}</Button>
            </Card>
            {after !== null && (
              <Button onClick={() => setAfter(null)}>
                {t('miniapp.digital_delivery_first_page')}
              </Button>
            )}
            {order.allocations.map((id) => (
              <DigitalOrderReveal key={id} api={api} orderId={order.id} allocationId={id} />
            ))}
            {order.nextAllocation !== null && order.nextAllocation !== after && (
              <Button onClick={() => setAfter(order.nextAllocation)}>
                {t('miniapp.digital_delivery_next_page')}
              </Button>
            )}
          </>
        )}
      </Loading>
    </main>
  );
}

function labelFor(order: DigitalOrderSummary): Parameters<typeof t>[0] {
  switch (order.state) {
    case 'DRAFT':
      return 'miniapp.digital_status_draft';
    case 'AWAITING_PAYMENT':
      return 'miniapp.digital_status_awaiting';
    case 'PAID':
      if (order.fulfillment === 'REFUND_REQUESTED')
        return 'miniapp.digital_status_refund_requested';
      return order.fulfillment === 'DELIVERED'
        ? 'miniapp.digital_status_delivered'
        : 'miniapp.digital_status_paid';
    case 'CANCELLED':
      return 'miniapp.digital_status_cancelled';
    case 'EXPIRED':
      return 'miniapp.digital_status_expired';
    case 'REFUNDED':
      return 'miniapp.digital_status_refunded';
  }
}

function params(after: string | null, fields: Record<string, string> = {}) {
  const query = new URLSearchParams(fields);
  if (after !== null) query.set('after', after);
  const text = query.toString();
  return text === '' ? undefined : text;
}

function CatalogPages({
  api,
  kind,
  parentId,
  title,
  onPick,
}: {
  api: MiniAppApi;
  kind: MiniAppDigitalCatalogQuery['kind'];
  parentId: string | null;
  title: string;
  onPick?: (id: string) => void;
}) {
  const fields: Record<string, string> = parentId === null ? { kind } : { kind, parentId };
  return (
    <section className="section">
      <h2 className="step-title">{title}</h2>
      <DigitalPages
        api={api}
        read={(after) =>
          api.get(
            MINIAPP_DIGITAL_ROUTES.catalog,
            {},
            miniAppDigitalCatalogSchema,
            params(after, fields),
          )
        }
        empty={t('miniapp.digital_catalog_empty')}
        renderItem={(item) =>
          onPick === undefined ? (
            <Card>
              <Row label={item.title} value={money(item.price)} />
            </Card>
          ) : (
            <button type="button" className="step-item" onClick={() => onPick(item.id)}>
              {item.title}
            </button>
          )
        }
      />
    </section>
  );
}

function DigitalPages<T extends { id: string }>({
  api,
  read,
  empty,
  renderItem,
}: {
  api: MiniAppApi;
  read: (
    after: string | null,
  ) => Promise<{ items: readonly T[]; next: string | null; enabled?: boolean }>;
  empty: string;
  renderItem: (item: T) => ReactNode;
}) {
  const [after, setAfter] = useState<string | null>(null);
  const [earlier, setEarlier] = useState<readonly T[]>([]);
  const { loaded, reload } = useLoad(() => read(after), [api, after]);
  const pending = loaded.state === 'ready' && loaded.data.next === after;
  return (
    <Loading loaded={loaded} reload={reload}>
      {(data) => {
        if (data.enabled === false) return <p>{t('miniapp.digital_catalog_closed')}</p>;
        const items = appendPage(earlier, data.items);
        return (
          <>
            {items.length === 0 && <p>{empty}</p>}
            {items.length > 0 && (
              <ul className="step-list">
                {items.map((item) => (
                  <li key={item.id}>{renderItem(item)}</li>
                ))}
              </ul>
            )}
            {data.next !== null && (
              <Button
                disabled={pending}
                onClick={() => {
                  setEarlier(items);
                  setAfter(data.next);
                }}
              >
                {t('miniapp.store_more')}
              </Button>
            )}
          </>
        );
      }}
    </Loading>
  );
}
