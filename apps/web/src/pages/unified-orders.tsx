import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ORDER_STATES, type OrderState, type UnifiedOrderListResponse } from '@nexa/contracts';
import { fetchUnifiedOrders } from '../api/client';
import { titleText } from '../digits';
import { formatTimestampNumeric } from '../format';
import { t } from '../i18n/web.fa';
import { setQuery, useLinkHandler, type Route } from '../router';
import { appliedListSearch, ListSearchBox } from '../ui/list-search';
import { keepPageWhileTurning } from '../ui/paging';
import {
  Badge,
  Card,
  CursorPager,
  DataTable,
  Empty,
  LIST_PAGE_SIZE,
  Money,
  PageHead,
  RoutedTabs,
  Select,
  StateSwitch,
  type Column,
} from '../ui/kit';
import { CustomerIdentityLink } from '../ui/customer-identity';
import { RecordLink } from '../ui/record-ref';
import { OrdersPage, STATE_LABELS, STATE_TONES } from './orders';

type Row = UnifiedOrderListResponse['orders'][number];

/** Preserve the complete VPN list alongside the shared view for mixed roles. */
export function OrdersLandingPage({
  route,
  mayViewVpn,
  mayViewDigital,
}: {
  route: Route;
  mayViewVpn: boolean;
  mayViewDigital: boolean;
}) {
  if (!mayViewDigital) return <OrdersPage route={route} denied={!mayViewVpn} />;
  if (!mayViewVpn) return <UnifiedOrdersPage route={route} />;
  return (
    <RoutedTabs
      route={route}
      panelId="order-domains"
      items={[
        { id: 'all', label: t('web.orders_tab_all') },
        { id: 'vpn', label: t('web.orders_tab_vpn') },
      ]}
    >
      {(tab) =>
        tab === 'vpn' ? (
          <OrdersPage route={route} denied={false} />
        ) : (
          <UnifiedOrdersPage route={route} />
        )
      }
    </RoutedTabs>
  );
}

type DigitalOrder = Extract<Row, { businessDomain: 'DIGITAL' }>['order'];

/** Why a digital row has no figure here: withheld for want of a permission, or not recorded. */
function Withheld({ order, field }: { order: DigitalOrder; field: 'TOTAL' | 'CUSTOMER' }) {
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

/** One cursor over both authorized order domains. The server decides what a digital row carries. */
export function UnifiedOrdersPage({ route }: { route: Route }) {
  const onLink = useLinkHandler();
  const rawState = route.query.get('state');
  const state = ORDER_STATES.find((value) => value === rawState);
  const oldest = route.query.get('chronology') === 'oldest';
  const search = appliedListSearch(route);
  const signature = JSON.stringify([state ?? null, oldest, search]);
  const [trail, setTrail] = useState<{ signature: string; cursors: readonly string[] }>({
    signature,
    cursors: [],
  });
  if (trail.signature !== signature) setTrail({ signature, cursors: [] });
  const cursors = trail.signature === signature ? trail.cursors : [];
  const cursor = cursors.at(-1);
  const query = useQuery(
    keepPageWhileTurning({
      queryKey: ['unified-orders', signature, cursor ?? null],
      queryFn: () =>
        fetchUnifiedOrders({
          limit: LIST_PAGE_SIZE,
          chronology: oldest ? 'oldest' : 'newest',
          ...(state === undefined ? {} : { state: state as OrderState }),
          ...(search === '' ? {} : { q: search }),
          ...(cursor === undefined ? {} : { cursor }),
        }),
    }),
  );
  const rows = query.data?.orders ?? [];
  const columns: readonly Column<Row>[] = [
    {
      key: 'title',
      header: t('web.order_line'),
      render: (row) =>
        row.businessDomain === 'VPN' ? (
          <a href={`/orders/${encodeURIComponent(row.order.id)}`} onClick={onLink}>
            {titleText(row.order.lineTitle)}
          </a>
        ) : (
          <a href={`/virtual-services/orders/${encodeURIComponent(row.order.id)}`} onClick={onLink}>
            {/* The order-time name. An order with no recorded line is still a digital product. */}
            {row.order.lineTitle == null
              ? t('web.purpose_digital_product')
              : titleText(row.order.lineTitle)}
          </a>
        ),
    },
    {
      key: 'code',
      header: t('web.record_code'),
      render: (row) => (
        <RecordLink
          href={
            row.businessDomain === 'VPN'
              ? `/orders/${encodeURIComponent(row.order.id)}`
              : `/virtual-services/orders/${encodeURIComponent(row.order.id)}`
          }
          id={row.order.id}
          code={row.order.code}
          copy={false}
        />
      ),
    },
    {
      key: 'state',
      header: t('web.status'),
      render: (row) => (
        <Badge dot tone={STATE_TONES[row.order.state]}>
          {t(STATE_LABELS[row.order.state])}
        </Badge>
      ),
    },
    {
      key: 'total',
      header: t('web.order_total'),
      render: (row) =>
        row.businessDomain === 'VPN' ? (
          <Money value={{ amountMinor: row.order.totalAmount, currency: row.order.currency }} />
        ) : row.order.total === undefined ? (
          <Withheld order={row.order} field="TOTAL" />
        ) : (
          <Money value={row.order.total} />
        ),
    },
    {
      key: 'customer',
      header: t('web.order_customer'),
      render: (row) =>
        row.businessDomain === 'VPN' ? (
          <span className="order-user">
            <CustomerIdentityLink
              customerId={row.order.customerId}
              telegramUserId={row.order.customerTelegramUserId}
              username={row.order.customerUsername}
              onLink={onLink}
            />
          </span>
        ) : row.order.customer === undefined ? (
          <Withheld order={row.order} field="CUSTOMER" />
        ) : (
          <span className="order-user">
            <CustomerIdentityLink
              customerId={row.order.customer.id}
              telegramUserId={row.order.customer.telegramUserId}
              username={row.order.customer.username}
              onLink={onLink}
            />
          </span>
        ),
    },
    {
      key: 'created',
      header: t('web.order_created_at'),
      render: (row) =>
        row.businessDomain === 'VPN' && row.order.occurredAt === null
          ? t('web.chronology_unknown')
          : formatTimestampNumeric(
              row.businessDomain === 'VPN'
                ? (row.order.occurredAt ?? row.order.createdAt)
                : row.order.createdAt,
            ),
    },
  ];
  return (
    <>
      <PageHead title={t('web.orders_title')} />
      <Card className="r3-orders">
        <div className="r3-order-tools">
          <ListSearchBox
            slim
            route={route}
            id="orders-search"
            autoApply
            hint={t('web.orders_search_hint')}
          />
          <label>
            <span>{t('web.status')}</span>
            <Select
              value={state ?? ''}
              onChange={(event) => setQuery(route, 'state', event.target.value || null)}
            >
              <option value="">{t('web.users_filter_all')}</option>
              {ORDER_STATES.map((item) => (
                <option value={item} key={item}>
                  {t(STATE_LABELS[item])}
                </option>
              ))}
            </Select>
          </label>
          <label>
            <span>{t('web.chronology')}</span>
            <Select
              value={oldest ? 'oldest' : 'newest'}
              onChange={(event) =>
                setQuery(route, 'chronology', event.target.value === 'oldest' ? 'oldest' : null)
              }
            >
              <option value="newest">{t('web.chronology_newest')}</option>
              <option value="oldest">{t('web.chronology_oldest')}</option>
            </Select>
          </label>
        </div>
        <StateSwitch
          query={query}
          denied={false}
          isEmpty={rows.length === 0}
          empty={<Empty title={t('web.orders_empty')} icon="orders" />}
        >
          <DataTable
            stack="labelled"
            caption={t('web.orders_title')}
            columns={columns}
            rows={rows}
            rowKey={(row) => row.order.id}
          />
        </StateSwitch>
        {query.data !== undefined && (
          <CursorPager
            order={oldest ? 'oldest-first' : 'newest-first'}
            shown={rows.length}
            hasPrevious={cursors.length > 0}
            hasNext={query.data.nextCursor !== null}
            onPrevious={() => setTrail({ signature, cursors: cursors.slice(0, -1) })}
            onNext={() => {
              const next = query.data?.nextCursor;
              if (next != null) setTrail({ signature, cursors: [...cursors, next] });
            }}
          />
        )}
      </Card>
    </>
  );
}
