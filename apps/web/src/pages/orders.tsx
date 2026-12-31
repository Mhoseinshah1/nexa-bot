import { titleText } from '../digits';
import { useCallback, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { keepPageWhileTurning, useKeptTotal } from '../ui/paging';
import {
  ORDER_STATES,
  UNLIMITED_DURATION_DAYS,
  UNLIMITED_TRAFFIC_BYTES,
  type CashbackState,
  type OrderCustomServiceTermsResponse,
  type OrderPricingResponse,
  type CommercialOrderPurpose,
  type OrderState,
  type OrderSummaryResponse,
  type PaymentState,
  type ServiceOperationResponse,
  paymentTrackingCode,
} from '@nexa/contracts';
import {
  fetchOrder,
  fetchOrderCustomService,
  fetchOrderPricing,
  fetchOrders,
  fetchPayments,
  fetchServiceOperations,
  fetchServices,
} from '../api/client';
import {
  currencyLabel,
  formatTimestampNumeric,
  formatTrafficGbText,
  timestampForExport,
  formatNumber,
} from '../format';
import { mayRequest, queryState } from '../view-state';
import { t, type WebKey } from '../i18n/web.fa';
import { setQueries, setQuery, useLinkHandler, type Route } from '../router';
import { ListFreshness, ListSearchBox, appliedListSearch } from '../ui/list-search';
import { ListFilterBar, type ListFilter } from '../ui/filter-bar';
import { ListExportBar, selectColumn, useRowSelection, type ExportColumn } from '../ui/row-export';
import { AttentionStrip, CardRows, KpiRow } from '../ui/redesign';
import { SavedViewsMenu } from '../ui/saved-views-menu';
import { routeViewRegistration, type ViewPreset } from '../ui/saved-views';
import { CustomerIdentityLink } from '../ui/customer-identity';
import {
  CodeText,
  CopyCodeButton,
  CopyIdButton,
  TechnicalIds,
  PanelLink,
  ProductLink,
  RecordLink,
  recordHref,
} from '../ui/record-ref';
/*
 * The SERVICES page's vocabularies, borrowed rather than copied — the same rule
 * `users.tsx` follows when it borrows this page's order maps. A second
 * `FAILED: 'danger'` here would be a second answer to what a failed provisioning
 * attempt looks like, and the two would drift the first time one of them gained a
 * state.
 */
import {
  DELIVERY_LABELS as SERVICE_DELIVERY_LABELS,
  DELIVERY_TONES as SERVICE_DELIVERY_TONES,
  OPERATION_STATE_LABELS,
  OPERATION_STATE_TONES,
  OPERATION_TYPE_LABELS,
  panelUsernameAbsence,
  STATE_LABELS as SERVICE_STATE_LABELS,
  STATE_TONES as SERVICE_STATE_TONES,
} from './services';
import { PRICE_LAYER_LABELS, PRICE_LAYER_STEPS } from './resellers';
import { CUSTOM_SERVICE_LEVEL_LABELS } from './custom-service';
import { OrderCostCard } from './costs';
import { OrderPlacement } from './order-placement';
import { ChipGroup, useListClearAll } from './commerce-parts';
import {
  Badge,
  Banner,
  Card,
  Copyable,
  CursorPager,
  DataTable,
  Empty,
  KV,
  LIST_PAGE_SIZE,
  Ltr,
  Money,
  Num,
  PageHead,
  StateSwitch,
  type Column,
  type Tone,
} from '../ui/kit';
import { ProviderText } from '../ui/technical-details';

/**
 * Orders — what a customer asked to buy, and what they were quoted for it.
 *
 * This page READS. There is no cancel, no mark-paid, no refund, no settle and no
 * fulfil, and the absence is deliberate: each is a real operator action whose meaning
 * depends on a payment record, and a button for one would be the legacy system's
 * silent-success pattern. `orders.controller.ts` has no route to call either, so this
 * is not the UI declining to offer something the server permits.
 *
 * A retry-or-reassign card lived here for one release, for an order that was paid and
 * undelivered. There is no such order any more: one that cannot be delivered is
 * refunded to the customer's wallet in the transaction that discovers it, and
 * `REFUNDED` is what this page shows for it. A control that retried one would be a
 * control for a state no row can hold.
 *
 * Every `line*` field is the SNAPSHOT taken when the order was made. That is the whole
 * reason this surface can be trusted: the legacy «محصول حذف‌شده» is what a screen that
 * joins on today's product row shows for anything since renamed or deleted, and a report
 * built on it rewrites its own history every time somebody edits a plan.
 *
 * All six states are reachable and the filter offers every one of them. `REFUNDED` is
 * now the ordinary end of an undeliverable purchase rather than a frozen label, so an
 * operator asking "what did we give back this week" is asking a question this page
 * answers.
 */

/*
 * Exported, because `/users/:id` draws this customer's orders and a second copy of
 * this map is a second answer to "what does REFUNDED look like". `panels.tsx` already
 * borrows the product and service maps the same way, for the same reason.
 */
export const STATE_LABELS: Readonly<Record<OrderState, WebKey>> = {
  DRAFT: 'web.order_state_draft',
  AWAITING_PAYMENT: 'web.order_state_awaiting_payment',
  PAID: 'web.order_state_paid',
  CANCELLED: 'web.order_state_cancelled',
  EXPIRED: 'web.order_state_expired',
  REFUNDED: 'web.order_state_refunded',
};

export const STATE_TONES: Readonly<Record<OrderState, Tone>> = {
  DRAFT: 'neutral',
  AWAITING_PAYMENT: 'warn',
  PAID: 'ok',
  CANCELLED: 'neutral',
  EXPIRED: 'neutral',
  REFUNDED: 'violet',
};

/**
 * What an order is FOR. Total over the read-side purposes, so a purpose added to the
 * contract is a compile error here rather than a blank cell. A `CUSTOM_SERVICE` order
 * (Package D) is the one with no product, and this label is what says so where the
 * product link would be.
 */
export const ORDER_PURPOSE_LABELS: Readonly<Record<CommercialOrderPurpose, WebKey>> = {
  NEW_SERVICE: 'web.purpose_new_service',
  RENEW: 'web.purpose_renew',
  ADD_TRAFFIC: 'web.purpose_add_traffic',
  ADD_TIME: 'web.purpose_add_time',
  ADD_TRAFFIC_TIME: 'web.purpose_add_traffic_time',
  ADD_DEVICES: 'web.purpose_add_devices',
  CHANGE_LOCATION: 'web.purpose_change_location',
  TRIAL: 'web.reseller_purchase_purpose_trial',
  WHEEL_PRIZE: 'web.reseller_purchase_purpose_wheel_prize',
  CUSTOM_SERVICE: 'web.purpose_custom_service',
  DIGITAL_PRODUCT: 'web.purpose_digital_product',
};

/**
 * The prop is `value` and not `state`, deliberately.
 *
 * `state-switch-contract.test.tsx` forbids `state={` anywhere in this tree, because
 * `StateSwitch` once took a computed view state and a caller that computes one has
 * already lost the distinction between loading, denied and empty. The rule is textual,
 * which is what makes it enforceable — so this component spells its prop differently
 * rather than the guard growing an exception that would also let the real mistake back
 * in.
 */
function orderStateLabel(value: OrderState, purpose: CommercialOrderPurpose): WebKey {
  if (purpose === 'WHEEL_PRIZE' && value === 'PAID') return 'web.order_state_wheel_prize';
  if (purpose === 'WHEEL_PRIZE' && value === 'REFUNDED') return 'web.order_state_wheel_undelivered';
  return STATE_LABELS[value];
}

function StateBadge({ value, purpose }: { value: OrderState; purpose: CommercialOrderPurpose }) {
  return (
    <Badge tone={STATE_TONES[value]} dot>
      {t(orderStateLabel(value, purpose))}
    </Badge>
  );
}

function Dash() {
  return <span className="faint">—</span>;
}

function Traffic({ bytes }: { bytes: string }) {
  const value = BigInt(bytes);
  if (value === UNLIMITED_TRAFFIC_BYTES) return <span>{t('web.product_unlimited')}</span>;
  return (
    <span className="nowrap">
      <Num value={formatTrafficGbText(value)} /> {t('web.unit_gib')}
    </span>
  );
}

function Duration({ days }: { days: number }) {
  if (days === UNLIMITED_DURATION_DAYS) return <span>{t('web.product_unlimited')}</span>;
  return (
    <span className="nowrap">
      <Num value={days} /> {t('web.product_days_unit')}
    </span>
  );
}

// ---------------------------------------------------------------------------
// List
// ---------------------------------------------------------------------------

/** Every URL key the order list filters on, its search included (clear-all, saved views). */
const ORDER_FILTER_KEYS = ['q', 'state', 'chronology'] as const;

/** The saved-filters menu's suggestions (W1.4), exactly the demo's for this list. */
export const ORDER_PRESETS: readonly ViewPreset[] = [
  { id: 'awaiting', name: 'web.orders_view_awaiting', state: { state: 'AWAITING_PAYMENT' } },
  { id: 'refunded', name: 'web.orders_view_refunded', state: { state: 'REFUNDED' } },
];

export function OrdersPage({ route, denied }: { route: Route; denied: boolean }) {
  const onLink = useLinkHandler();

  const appliedState = stateFromQuery(route.query.get('state'));
  const oldest = route.query.get('chronology') === 'oldest';
  /*
   * ONE search box (spec §10), in the URL as `q`: a Telegram id, an order / customer /
   * product id, an `@username`, or a product name. The old pair of internal-uuid boxes is
   * gone, and with it the commonest dead end this page had — pasting the Telegram id the
   * customer list shows into a box that wanted the internal one.
   */
  const appliedSearch = appliedListSearch(route);

  /*
   * The cursor trail, keyed by the filter it was minted under. A cursor minted under
   * one filter strands every row before it under another. Joined on `|`, which an order
   * state cannot contain; the search text is last.
   */
  const searchSignature = [appliedState ?? '', oldest ? 'oldest' : 'newest', appliedSearch].join(
    '|',
  );
  const [trail, setTrail] = useState<{ signature: string; cursors: readonly string[] }>({
    signature: searchSignature,
    cursors: [],
  });
  /*
   * A different filter starts a new trail — RESET here, not merely ignored. Ignoring it
   * let the old trail come back when the filter did: page forward, filter, clear the
   * filter, and the list reopened on page two of the unfiltered list (review of #242).
   * Setting state while rendering is React's pattern for state derived from a prop.
   */
  if (trail.signature !== searchSignature) setTrail({ signature: searchSignature, cursors: [] });
  const cursors = trail.signature === searchSignature ? trail.cursors : [];
  const cursor = cursors.length > 0 ? cursors[cursors.length - 1] : undefined;

  const orders = useQuery(
    keepPageWhileTurning({
      queryKey: ['orders', searchSignature, cursor ?? null],
      queryFn: () =>
        fetchOrders({
          limit: LIST_PAGE_SIZE,
          ...(oldest ? { chronology: 'oldest' } : {}),
          ...(cursor === undefined ? {} : { cursor }),
          ...(appliedState === null ? {} : { state: appliedState }),
          ...(appliedSearch === '' ? {} : { q: appliedSearch }),
        }),
      enabled: !denied,
    }),
  );

  // The server counts the first page only; a later page keeps the chip of the same list.
  const total = useKeptTotal(orders.data?.total, searchSignature);
  const rows = orders.data?.orders ?? [];
  const nextCursor = orders.data?.nextCursor ?? null;
  const filtering = appliedSearch !== '';

  // R12 F3 item 8: the ticked rows of this page, exported as the columns below print them.
  const orderKey = useCallback((row: OrderSummaryResponse) => row.id, []);
  const selection = useRowSelection(rows, orderKey);
  const exportColumns: readonly ExportColumn<OrderSummaryResponse>[] = [
    { header: t('web.record_code'), value: (row) => row.code ?? '' },
    { header: t('web.order_line'), value: (row) => row.lineTitle },
    { header: t('web.status'), value: (row) => t(orderStateLabel(row.state, row.purpose)) },
    { header: t('web.order_total'), value: (row) => row.totalAmount },
    { header: t('web.payment_currency'), value: (row) => row.currency },
    { header: t('web.order_customer'), value: (row) => row.customerTelegramUserId ?? '' },
    {
      header: t('web.order_created_at'),
      value: (row) =>
        row.occurredAt === null
          ? t('web.chronology_unknown')
          : timestampForExport(row.occurredAt ?? row.createdAt),
    },
    {
      header: t('web.order_expires_at'),
      value: (row) => (row.expiresAt === null ? '' : timestampForExport(row.expiresAt)),
    },
  ];

  /*
   * Demo parity: one column per field — «سرویس», «کد», وضعیت, مبلغ, مشتری, «ثبت‌شده در» and
   * «اعتبار تا» — instead of the two-line cells the redesign merged them into. The phone
   * keeps the labelled card stack of `DataTable`.
   */
  const columns: readonly Column<OrderSummaryResponse>[] = [
    {
      key: 'title',
      header: t('web.order_line'),
      render: (row) => (
        <a href={`/orders/${encodeURIComponent(row.id)}`} onClick={onLink} className="strong">
          {/* The SNAPSHOT title, not a lookup. What the customer bought. */}
          {titleText(row.lineTitle)}
        </a>
      ),
    },
    {
      // PR-C: the order's short public code, never its uuid.
      key: 'code',
      header: t('web.record_code'),
      render: (row) => <RecordLink href={recordHref.order(row.id)} id={row.id} code={row.code} />,
    },
    {
      key: 'state',
      header: t('web.status'),
      render: (row) => <StateBadge value={row.state} purpose={row.purpose} />,
    },
    {
      key: 'total',
      header: t('web.order_total'),
      align: 'end',
      render: (row) => <Money value={{ amountMinor: row.totalAmount, currency: row.currency }} />,
    },
    {
      key: 'customer',
      header: t('web.order_customer'),
      // The Telegram numeric id, never the internal uuid (spec §10).
      render: (row) => (
        <CustomerIdentityLink
          customerId={row.customerId}
          telegramUserId={row.customerTelegramUserId}
          username={row.customerUsername}
          onLink={onLink}
        />
      ),
    },
    {
      key: 'created',
      header: t('web.order_created_at'),
      render: (row) => (
        <span className="nowrap">
          {row.occurredAt === null
            ? t('web.chronology_unknown')
            : formatTimestampNumeric(row.occurredAt ?? row.createdAt)}
        </span>
      ),
    },
    {
      key: 'expires',
      header: t('web.order_expires_at'),
      render: (row) =>
        row.expiresAt === null ? (
          <Dash />
        ) : (
          <span className="nowrap">{formatTimestampNumeric(row.expiresAt)}</span>
        ),
    },
    selectColumn(selection, orderKey),
  ];

  // Hidden while the list cannot answer: a control that mints a new query key is
  // a fresh request against a question the server has just refused.
  const { searchKey, clearAll } = useListClearAll(route, ORDER_FILTER_KEYS);
  const toolbarHidden = !mayRequest(orders, denied);

  const orderFilters: ListFilter[] = [
    {
      key: 'chronology',
      label: t('web.chronology'),
      active: oldest ? t('web.chronology_oldest') : null,
      onClear: () => setQuery(route, 'chronology', null),
      control: (
        <ChipGroup
          label={t('web.chronology')}
          value={oldest ? 'oldest' : 'newest'}
          onChange={(next) => setQuery(route, 'chronology', next === 'oldest' ? next : null)}
          items={[
            { id: 'newest', label: t('web.chronology_newest') },
            { id: 'oldest', label: t('web.chronology_oldest') },
          ]}
        />
      ),
    },
    {
      key: 'state',
      label: t('web.status'),
      active: appliedState === null ? null : t(STATE_LABELS[appliedState]),
      onClear: () => setQueries(route, [['state', null]]),
      control: (
        <ChipGroup
          label={t('web.status')}
          value={appliedState ?? 'ALL'}
          onChange={(next) => setQuery(route, 'state', next === 'ALL' ? null : next)}
          items={[
            { id: 'ALL' as const, label: t('web.users_filter_all') },
            ...ORDER_STATES.map((state) => ({ id: state, label: t(STATE_LABELS[state]) })),
          ]}
        />
      ),
    },
  ];

  return (
    <>
      <PageHead
        title={t('web.orders_title')}
        // PR-10: the server's cached exact total, when available;
        // absent when it could not produce one in time, and then no chip is drawn.
        count={total?.value}
        countEstimated={total?.estimated}
        actions={<ListFreshness query={orders} hidden={toolbarHidden} />}
      />

      <Card className="ca-list">
        <div hidden={toolbarHidden}>
          <ListFilterBar
            first="search"
            label={t('web.orders_title')}
            search={
              <ListSearchBox
                key={searchKey}
                slim
                route={route}
                id="orders-search"
                // Typing or pasting searches by itself, debounced, as on /users (roadmap B4).
                autoApply
                hint={t('web.orders_search_hint')}
                hidden={toolbarHidden}
              />
            }
            filters={orderFilters}
            onClearAll={clearAll}
            savedViews={
              <SavedViewsMenu
                registration={routeViewRegistration(
                  route,
                  'orders',
                  ORDER_FILTER_KEYS,
                  ORDER_PRESETS,
                )}
              />
            }
          />
        </div>

        <StateSwitch
          query={orders}
          denied={denied}
          isEmpty={rows.length === 0}
          empty={
            filtering ? (
              <Empty
                title={t('web.orders_filter_empty')}
                hint={t('web.orders_filter_empty_hint')}
                icon="inbox"
              />
            ) : (
              <Empty
                title={t('web.orders_empty')}
                hint={t('web.orders_empty_hint')}
                icon="orders"
              />
            )
          }
        >
          <DataTable
            displayOptions
            pageSelection={selection}
            stack="labelled"
            caption={t('web.orders_title')}
            columns={columns}
            rows={rows}
            rowKey={(row) => row.id}
            dense
            sticky
            toolbar={
              <ListExportBar
                selection={selection}
                columns={exportColumns}
                filename="orders"
                allowed={!denied}
              />
            }
          />
        </StateSwitch>

        {/* A sibling of `StateSwitch`: drawn only over rows it can vouch for. */}
        {!denied && queryState(orders) === 'ready' && (
          <CursorPager
            order={oldest ? 'oldest-first' : 'newest-first'}
            shown={rows.length}
            hasPrevious={cursors.length > 0}
            hasNext={nextCursor !== null}
            onPrevious={() =>
              setTrail({ signature: searchSignature, cursors: cursors.slice(0, -1) })
            }
            onNext={() =>
              nextCursor !== null &&
              setTrail({ signature: searchSignature, cursors: [...cursors, nextCursor] })
            }
          />
        )}
      </Card>
    </>
  );
}

function stateFromQuery(raw: string | null): OrderState | null {
  return ORDER_STATES.includes(raw as OrderState) ? (raw as OrderState) : null;
}

// ---------------------------------------------------------------------------
// Detail
// ---------------------------------------------------------------------------

export function OrderDetailPage({
  id,
  denied,
  mayViewPayments,
  mayViewServices,
  mayViewCosts = false,
  mayEditCosts = false,
}: {
  id: string;
  denied: boolean;
  mayViewPayments: boolean;
  mayViewServices: boolean;
  /** What a sale cost the shop is the owner's to read. */
  mayViewCosts?: boolean;
  mayEditCosts?: boolean;
}) {
  const onLink = useLinkHandler();
  const order = useQuery({
    queryKey: ['order', id],
    queryFn: () => fetchOrder(id),
    enabled: !denied,
  });
  const row = order.data?.order;

  return (
    <>
      {row === undefined ? (
        <PageHead title={t('web.order_detail')} />
      ) : (
        <PageHead
          title={titleText(row.lineTitle)}
          // Demo parity: the h1 is the line's title and the state only; the purpose
          // («خرید سرویس جدید», …) stays in the order's details card below.
          badge={
            <span className="ca-badges">
              <StateBadge value={row.state} purpose={row.purpose} />
            </span>
          }
          meta={
            <span className="meta-links">
              <span>
                {t('web.order_customer')}{' '}
                <CustomerIdentityLink
                  customerId={row.customerId}
                  telegramUserId={row.customerTelegramUserId}
                  username={row.customerUsername}
                  onLink={onLink}
                />
              </span>
              <span>
                {t('web.record_code')}{' '}
                <span className="record-ref">
                  <CodeText code={row.code} />
                  {row.code !== null && <CopyCodeButton code={row.code} />}
                </span>
              </span>
              <span>
                {t('web.order_product')}{' '}
                {row.purpose === 'DIGITAL_PRODUCT' ? (
                  <span>{titleText(row.lineTitle)}</span>
                ) : row.productId === null ? (
                  <span className="muted">{t('web.purpose_custom_service')}</span>
                ) : (
                  <ProductLink id={row.productId} code={row.productCode} title={row.productTitle} />
                )}
              </span>
              {row.panelId !== null && (
                <span>
                  {t('web.product_panel')} <PanelLink id={row.panelId} name={row.panelName} />
                </span>
              )}
              <span>{formatTimestampNumeric(row.createdAt)}</span>
            </span>
          }
        />
      )}

      <StateSwitch query={order} denied={denied}>
        {row === undefined ? null : (
          <>
            <TechnicalIds id={row.id} />
            {row.state === 'AWAITING_PAYMENT' && (
              /*
               * The boundary, said to the operator who is looking at it: this order is
               * waiting for money and nothing on this page can take any. Saying so is
               * the alternative to a button that would pretend.
               */
              <AttentionStrip title={t('web.order_awaiting_banner_title')}>
                <span className="attn-item">{t('web.order_awaiting_banner_body')}</span>
              </AttentionStrip>
            )}

            {row.state === 'REFUNDED' && row.purpose !== 'WHEEL_PRIZE' && (
              /*
               * The other terminal outcome, said out loud: the money went back, and the
               * banner points at the two places the exact figure is recorded.
               */
              <Banner tone="info" title={t('web.order_refunded_banner_title')}>
                {t('web.order_refunded_banner_body')}
              </Banner>
            )}

            <KpiRow
              items={[
                {
                  key: 'total',
                  label: t('web.order_total'),
                  value: <Money value={{ amountMinor: row.totalAmount, currency: row.currency }} />,
                },
                {
                  key: 'discount',
                  label: t('web.order_discount'),
                  value: (
                    <Money value={{ amountMinor: row.discountAmount, currency: row.currency }} />
                  ),
                },
                {
                  key: 'quantity',
                  label: t('web.order_quantity'),
                  value: <Num value={row.lineQuantity} />,
                },
                {
                  key: 'expires',
                  label: t('web.order_expires_at'),
                  value: row.expiresAt === null ? <Dash /> : formatTimestampNumeric(row.expiresAt),
                },
              ]}
            />

            <CardRows
              rows={[
                {
                  key: 'line',
                  main: (
                    <>
                      {/*
                    The SNAPSHOT, and only the snapshot: every `line*` field was copied
                    at checkout, so a product renamed or withdrawn since cannot change
                    what this order says was bought (owner revision 6).
                  */}
                      <Card title={t('web.order_line_title')} hint={t('web.order_snapshot_hint')}>
                        <KV
                          items={[
                            [t('web.order_purpose'), t(ORDER_PURPOSE_LABELS[row.purpose])],
                            [t('web.product_title'), row.lineTitle],
                            [
                              t('web.order_category'),
                              row.lineCategoryName === null ? (
                                <span key="cat" className="muted">
                                  {t('web.order_category_unknown')}
                                </span>
                              ) : (
                                <span key="cat">
                                  {row.lineCategoryEmoji === null
                                    ? row.lineCategoryName
                                    : `${row.lineCategoryEmoji} ${row.lineCategoryName}`}
                                </span>
                              ),
                            ],
                            ...(row.purpose === 'DIGITAL_PRODUCT'
                              ? []
                              : ([
                                  [
                                    t('web.product_duration'),
                                    <Duration key="d" days={row.lineDurationDays} />,
                                  ],
                                  [
                                    t('web.product_traffic'),
                                    <Traffic key="tr" bytes={row.lineTrafficBytes} />,
                                  ],
                                  [
                                    t('web.product_device_limit'),
                                    row.lineDeviceLimit === null ? (
                                      <span key="dl">
                                        {t('web.product_devices_provider_default')}
                                      </span>
                                    ) : (
                                      <Num key="dl" value={row.lineDeviceLimit} />
                                    ),
                                  ],
                                ] satisfies [ReactNode, ReactNode][])),
                            [
                              t('web.order_unit_price'),
                              <Money
                                key="up"
                                value={{
                                  amountMinor: row.lineUnitPriceAmount,
                                  currency: row.currency,
                                }}
                              />,
                            ],
                            [t('web.order_quantity'), <Num key="q" value={row.lineQuantity} />],
                          ]}
                        />
                        <h3 className="ca-subhead">{t('web.order_totals_title')}</h3>
                        <dl className="ca-totals">
                          <div>
                            <dt>{t('web.order_subtotal')}</dt>
                            <dd>
                              <Money
                                value={{ amountMinor: row.subtotalAmount, currency: row.currency }}
                              />
                            </dd>
                          </div>
                          <div>
                            <dt>{t('web.order_discount')}</dt>
                            <dd>
                              <Money
                                value={{ amountMinor: row.discountAmount, currency: row.currency }}
                              />
                            </dd>
                          </div>
                          <div className="total">
                            <dt>{t('web.order_total')}</dt>
                            <dd>
                              <Money
                                value={{ amountMinor: row.totalAmount, currency: row.currency }}
                              />
                            </dd>
                          </div>
                        </dl>
                      </Card>
                    </>
                  ),
                  side: (
                    <Card title={t('web.order_lifecycle_title')}>
                      <KV
                        items={[
                          // The state itself is the badge beside the page title.
                          [t('web.order_created_at'), formatTimestampNumeric(row.createdAt)],
                          [
                            t('web.order_expires_at'),
                            row.expiresAt === null ? (
                              <Dash key="e" />
                            ) : (
                              formatTimestampNumeric(row.expiresAt)
                            ),
                          ],
                          [
                            t('web.order_confirmed_at'),
                            row.confirmedAt === null ? (
                              <Dash key="c" />
                            ) : (
                              formatTimestampNumeric(row.confirmedAt)
                            ),
                          ],
                          [
                            t('web.order_settled_at'),
                            row.settledAt === null ? (
                              <Dash key="st" />
                            ) : (
                              formatTimestampNumeric(row.settledAt)
                            ),
                          ],
                          [t('web.updated_at'), formatTimestampNumeric(row.updatedAt)],
                        ]}
                      />
                    </Card>
                  ),
                },
                {
                  key: 'payments',
                  main: <OrderPayments orderId={row.id} mayView={mayViewPayments} />,
                  side: (
                    <Card
                      title={t('web.order_references_title')}
                      hint={t('web.order_references_hint')}
                    >
                      <KV
                        items={[
                          [
                            t('web.order_customer'),
                            <span key="cu" className="nowrap record-ref">
                              <CustomerIdentityLink
                                customerId={row.customerId}
                                telegramUserId={row.customerTelegramUserId}
                                username={row.customerUsername}
                                onLink={onLink}
                              />
                              <CopyIdButton id={row.customerId} />
                            </span>,
                          ],
                          [
                            t('web.order_product'),
                            row.purpose === 'DIGITAL_PRODUCT' ? (
                              row.lineTitle
                            ) : row.productId === null ? (
                              <span key="pr" className="muted">
                                {t('web.purpose_custom_service')}
                              </span>
                            ) : (
                              <ProductLink
                                key="pr"
                                id={row.productId}
                                code={row.productCode}
                                title={row.productTitle}
                              />
                            ),
                          ],
                          [
                            t('web.product_panel'),
                            row.panelId === null ? (
                              <Dash key="pa" />
                            ) : (
                              <PanelLink key="pa" id={row.panelId} name={row.panelName} />
                            ),
                          ],
                        ]}
                      />
                    </Card>
                  ),
                },
                {
                  /*
                   * W4: the cards that made the main column run on alone are full-width rows
                   * under the two above (the demo's order page).
                   */
                  key: 'tail',
                  main: (
                    <div className="stack">
                      {row.purpose === 'CUSTOM_SERVICE' && <OrderCustomService orderId={row.id} />}

                      {/* Phase C3: why the new account landed on its panel. */}
                      {row.purpose === 'NEW_SERVICE' && <OrderPlacement orderId={row.id} />}

                      {row.purpose !== 'DIGITAL_PRODUCT' && (
                        <>
                          <OrderPricing orderId={row.id} />
                          <OrderService orderId={row.id} mayView={mayViewServices} />
                        </>
                      )}
                      {/* The cost API decides whether a settled trial was delivered. */}
                      {mayViewCosts && row.settledAt !== null && row.purpose !== 'WHEEL_PRIZE' && (
                        <OrderCostCard orderId={row.id} mayEdit={mayEditCosts} />
                      )}
                    </div>
                  ),
                },
              ]}
            />
          </>
        )}
      </StateSwitch>
    </>
  );
}

/**
 * What this order actually PRODUCED, and what happened when we tried to produce it.
 *
 * The order page had no route to this at all. An operator reading order
 * `01a0c54b` in production saw ten thousand toman taken, a `REFUNDED` badge and
 * nothing else: not the service row, not the five PROVISION attempts against it,
 * not the reason every one of them failed. The answer existed the whole time — one
 * `services` row and its operations — and this surface simply never asked.
 *
 * `orderId` is a filter on the services list rather than a new aggregate endpoint,
 * because `services_tenant_order_key` already makes this a one-row question and the
 * read goes through the same tenant-scoped, permission-checked service the services
 * page uses.
 *
 * `services.view` is its own permission and is decided by the caller, for the reason
 * `mayViewPayments` gives: an operator holding `orders.view` and not this one would
 * otherwise log a 403 on every order they open.
 */
function OrderService({ orderId, mayView }: { orderId: string; mayView: boolean }) {
  const onLink = useLinkHandler();
  const services = useQuery({
    queryKey: ['services', 'order', orderId],
    queryFn: () => fetchServices({ orderId, limit: 1 }),
    enabled: mayView,
  });

  if (!mayView) {
    return (
      <Card title={t('web.order_service_title')}>
        <Banner tone="info">{t('web.order_service_denied')}</Banner>
      </Card>
    );
  }

  const service = services.data?.services[0];

  return (
    <>
      <Card title={t('web.order_service_title')} hint={t('web.order_service_hint')}>
        <StateSwitch query={services}>
          {services.data === undefined ? null : service === undefined ? (
            <Empty
              variant="compact"
              title={t('web.order_service_empty')}
              hint={t('web.order_service_empty_hint')}
            />
          ) : (
            <KV
              items={[
                [
                  t('web.service_username'),
                  <a
                    key="u"
                    href={`/services/${encodeURIComponent(service.id)}`}
                    onClick={onLink}
                    className="strong"
                  >
                    <Ltr>{service.providerUsername}</Ltr>
                  </a>,
                ],
                [
                  t('web.service_state'),
                  <Badge key="s" tone={SERVICE_STATE_TONES[service.state]} dot>
                    {t(SERVICE_STATE_LABELS[service.state])}
                  </Badge>,
                ],
                [
                  t('web.service_delivery'),
                  <Badge key="d" tone={SERVICE_DELIVERY_TONES[service.deliveryState]} outline>
                    {t(SERVICE_DELIVERY_LABELS[service.deliveryState])}
                  </Badge>,
                ],
                /*
                 * The panel's own id for the account, and the most telling field on
                 * this card. NULL beside an assigned username is exactly the
                 * production shape: a name was reserved, the create never landed, and
                 * no screen said so.
                 */
                [t('web.record_code'), <CodeText key="code" code={service.code} />],
                /*
                 * «شناسهٔ کاربری در پنل» (PR-C): the panel's username once the panel holds
                 * the account. NULL beside an assigned username is exactly the production
                 * shape — a name was reserved, the create never landed — and the cell says
                 * which, the service's own page giving the history.
                 */
                [
                  t('web.service_provider_user_id'),
                  panelUsernameAbsence(service) === null ? (
                    <Copyable key="pu" value={service.providerUsername} />
                  ) : (
                    <span key="pu" className="muted">
                      {t(panelUsernameAbsence(service) ?? 'web.service_panel_username_never')}
                    </span>
                  ),
                ],
                [
                  t('web.service_provisioned_at'),
                  service.provisionedAt === null ? (
                    <Dash key="pa" />
                  ) : (
                    formatTimestampNumeric(service.provisionedAt)
                  ),
                ],
                [
                  t('web.service_delivered_at'),
                  service.deliveredAt === null ? (
                    <Dash key="da" />
                  ) : (
                    formatTimestampNumeric(service.deliveredAt)
                  ),
                ],
                [
                  t('web.service_terminated_at'),
                  service.terminatedAt === null ? (
                    <Dash key="ta" />
                  ) : (
                    formatTimestampNumeric(service.terminatedAt)
                  ),
                ],
              ]}
            />
          )}
        </StateSwitch>
      </Card>

      {service === undefined ? null : <OrderServiceOperations serviceId={service.id} />}
    </>
  );
}

/**
 * Every attempt against that service, newest first, with the reason it failed.
 *
 * `failureMessage` is the INTERNAL reason and belongs here: `ACTIVATION_INCOMPLETE`
 * names a panel an operator can go and finish configuring, and saying so is this
 * surface's whole job. The customer is told something else entirely — the committed
 * refund and their new balance — and the two must not converge. A customer shown a
 * refusal code learns nothing they can act on; an operator shown only «خطایی رخ داد»
 * has no way to find the panel that caused it.
 *
 * The bound travels with the rows, so the truncation notice states what the server
 * actually applied rather than a constant this page imported.
 */
function OrderServiceOperations({ serviceId }: { serviceId: string }) {
  const operations = useQuery({
    queryKey: ['service-operations', serviceId],
    queryFn: () => fetchServiceOperations(serviceId),
  });

  return (
    <Card title={t('web.service_operations_title')} hint={t('web.service_operations_hint')}>
      <StateSwitch query={operations}>
        {operations.data === undefined ? null : operations.data.operations.length === 0 ? (
          <Empty variant="compact" title={t('web.service_operations_empty')} />
        ) : (
          <>
            <DataTable
              stack="labelled"
              caption={t('web.service_operations_title')}
              columns={OPERATION_COLUMNS}
              rows={operations.data.operations}
              rowKey={(op) => op.id}
              dense
            />
            {operations.data.hasMore && (
              <p className="muted small">
                {t('web.service_operations_truncated')} <Num value={operations.data.limit} />
              </p>
            )}
          </>
        )}
      </StateSwitch>
    </Card>
  );
}

/*
 * Five columns, not the services page's seven. `scheduledAt` and `createdAt` answer
 * "when is the next attempt due", which is a question about a live operation; an
 * order page is read after the fact, and the four facts that matter there are what
 * was attempted, how it ended, how many times, and why.
 */
const OPERATION_COLUMNS: readonly Column<ServiceOperationResponse>[] = [
  {
    key: 'type',
    header: t('web.operation_type'),
    render: (op) => t(OPERATION_TYPE_LABELS[op.type]),
  },
  {
    key: 'state',
    header: t('web.operation_state'),
    render: (op) => (
      <Badge tone={OPERATION_STATE_TONES[op.state]} dot>
        {t(OPERATION_STATE_LABELS[op.state])}
      </Badge>
    ),
  },
  {
    key: 'attempts',
    header: t('web.operation_attempts'),
    render: (op) => <Num value={op.attempts} />,
  },
  {
    key: 'completed',
    header: t('web.operation_completed_at'),
    render: (op) =>
      op.completedAt === null ? (
        <Dash />
      ) : (
        <span className="nowrap">{formatTimestampNumeric(op.completedAt)}</span>
      ),
  },
  {
    key: 'failure',
    header: t('web.operation_failure'),
    // The adapter's own words, or the refusal the provisioner classified. It is what
    // tells a panel refusing a duplicate apart from a panel nobody finished setting up.
    wrap: true,
    render: (op) =>
      op.failureMessage === null ? (
        <Dash />
      ) : (
        <ProviderText summary={'web.err_provider_operation'} text={op.failureMessage} />
      ),
  },
];

/**
 * The payments against one order.
 *
 * A separate query rather than a field on the order, because a payment is a
 * FIRST-CLASS record and not a property of an order — the one structural thing the
 * research settles outright, with 124,196 legacy payments against 74,860 orders. An
 * order can have a refused attempt and a confirmed one, and both are facts.
 *
 * It shows the state, the method and the amount, and NOTHING about a service. An
 * operator reading a PAID order here learns that the money arrived; what happens next
 * is a later phase's to announce, through its own surface.
 */
function OrderPayments({ orderId, mayView }: { orderId: string; mayView: boolean }) {
  const onLink = useLinkHandler();
  const payments = useQuery({
    queryKey: ['payments', 'order', orderId],
    queryFn: () => fetchPayments({ orderId }),
    // Not merely hidden: an operator without `payments.view` makes no request at all,
    // so reading an order does not log a 403 against them on every open.
    enabled: mayView,
  });

  if (!mayView) {
    return (
      <Card title={t('web.order_payments_title')}>
        <Banner tone="info">{t('web.order_payments_denied')}</Banner>
      </Card>
    );
  }

  return (
    <Card title={t('web.order_payments_title')}>
      <StateSwitch query={payments}>
        {payments.data === undefined ? null : payments.data.payments.length === 0 ? (
          <Empty variant="compact" title={t('web.order_payments_empty')} />
        ) : (
          <ul className="ca-rows">
            {payments.data.payments.map((one) => (
              <li key={one.id}>
                <a href={`/payments/${encodeURIComponent(one.id)}`} onClick={onLink}>
                  <Ltr>{paymentTrackingCode(one)}</Ltr>
                </a>
                <Badge tone="neutral">{t(PAYMENT_STATE_LABELS[one.state])}</Badge>
                <Money value={{ amountMinor: one.amount, currency: one.currency }} />
              </li>
            ))}
          </ul>
        )}
        {/*
          A financial list that silently stopped at a page boundary is the legacy
          reporting defect in miniature: the operator reads it as the whole history.
          One open transfer per order and one confirmed payment make more than a page
          unlikely, but "unlikely" is not "shown", so the truncation is NAMED and the
          full list is one link away rather than paged again here.
        */}
        {payments.data?.nextCursor == null ? null : (
          <Banner tone="info">{t('web.order_payments_truncated')}</Banner>
        )}
      </StateSwitch>
    </Card>
  );
}

/**
 * The payment states, labelled HERE as well as on the payments page.
 *
 * A second map rather than an import, because importing a page into a page is how two
 * surfaces come to share a rendering decision neither owns. Both read the same FROZEN
 * `PAYMENT_STATES`, so a state added to the contract is a compile error in both.
 */
const PAYMENT_STATE_LABELS: Readonly<Record<PaymentState, WebKey>> = {
  PENDING: 'web.payment_state_pending',
  CONFIRMED: 'web.payment_state_confirmed',
  FAILED: 'web.payment_state_failed',
  CANCELLED: 'web.payment_state_cancelled',
  EXPIRED: 'web.payment_state_expired',
  UNKNOWN: 'web.payment_state_unknown',
};

// ---------------------------------------------------------------------------
// Pricing (WP8)
// ---------------------------------------------------------------------------

/**
 * The cashback state, and the fourth answer the wire can give: `null`.
 *
 * Null is not "none" — a quote with no cashback has no block at all. It is a DRAFT's
 * promise, which is only recorded when the order is confirmed, so the label says that
 * rather than borrowing `PENDING`'s "waiting for delivery" for an order nobody has
 * confirmed.
 */
const CASHBACK_STATE_LABELS: Readonly<Record<CashbackState, WebKey>> = {
  PENDING: 'web.cashback_state_pending',
  EARNED: 'web.cashback_state_earned',
  VOID: 'web.cashback_state_void',
};

const CASHBACK_STATE_TONES: Readonly<Record<CashbackState, Tone>> = {
  PENDING: 'warn',
  EARNED: 'ok',
  VOID: 'neutral',
};

/**
 * How this order's price was reached: the code entered, each promotional adjustment in
 * the order the engine applied it, the redemptions confirmation recorded, and the
 * cashback the quote promised with what has become of it.
 *
 * Its own read (`GET /orders/:id/pricing`) rather than fields on the order, for the
 * reason the contract gives: a list of fifty orders has no business joining three more
 * tables. The adjustments come from the STORED quote, so they are what the customer was
 * charged even if a rule has since been retuned — the snapshot rule every `line*` field
 * on this page follows.
 *
 * `orders.view` is what the page itself requires, and it is what the server charges for
 * this read, so there is no separate permission to decide here.
 */
function OrderPricing({ orderId }: { orderId: string }) {
  const pricing = useQuery({
    queryKey: ['order-pricing', orderId],
    queryFn: () => fetchOrderPricing(orderId),
  });

  return (
    <Card title={t('web.order_pricing_title')} hint={t('web.order_pricing_hint')}>
      <StateSwitch query={pricing}>
        {pricing.data === undefined ? null : <OrderPricingBody pricing={pricing.data} />}
      </StateSwitch>
    </Card>
  );
}

/**
 * What a custom order was priced by (Package D, brief D6): the location, the volume and
 * the days the customer typed, the two rules' prices and levels, and the three figures
 * that follow. Its own read, `GET /orders/:id/custom-service`, from the order's own
 * snapshot — editing or deleting a rule since rewrites nothing here.
 */
function OrderCustomService({ orderId }: { orderId: string }) {
  const custom = useQuery({
    queryKey: ['order-custom-service', orderId],
    queryFn: () => fetchOrderCustomService(orderId),
  });
  const terms = custom.data?.terms;

  return (
    <Card title={t('web.order_custom_service_title')} hint={t('web.order_custom_service_hint')}>
      <StateSwitch query={custom}>
        {terms === undefined ? null : terms === null ? (
          <p className="muted">{t('web.order_custom_service_none')}</p>
        ) : (
          <CustomServiceTerms terms={terms} />
        )}
      </StateSwitch>
    </Card>
  );
}

function CustomServiceTerms({ terms }: { terms: OrderCustomServiceTermsResponse }) {
  const money = (amountMinor: string) => (
    <Money value={{ amountMinor, currency: terms.currency }} />
  );
  return (
    <KV
      items={[
        [t('web.custom_service_location'), terms.locationLabel],
        [t('web.product_panel'), <Copyable key="pa" value={terms.panelId} />],
        [t('web.custom_service_volume'), <Traffic key="v" bytes={terms.trafficBytes} />],
        [t('web.custom_service_days'), <Duration key="d" days={terms.durationDays} />],
        [t('web.custom_service_price_per_gb'), money(terms.pricePerGbAmount)],
        [t('web.custom_service_price_per_day'), money(terms.pricePerDayAmount)],
        [t('web.custom_service_volume_price'), money(terms.volumeAmount)],
        [t('web.custom_service_time_price'), money(terms.timeAmount)],
        [t('web.custom_service_base_price'), money(terms.baseAmount)],
        [
          t('web.custom_service_volume_rule'),
          <span key="vr">
            {t(CUSTOM_SERVICE_LEVEL_LABELS[terms.volumeRuleLevel])}{' '}
            <Copyable value={terms.volumeRuleId} />
          </span>,
        ],
        [
          t('web.custom_service_time_rule'),
          <span key="tr">
            {t(CUSTOM_SERVICE_LEVEL_LABELS[terms.timeRuleLevel])}{' '}
            <Copyable value={terms.timeRuleId} />
          </span>,
        ],
      ]}
    />
  );
}

function OrderPricingBody({ pricing }: { pricing: OrderPricingResponse }) {
  const money = (amountMinor: string) => (
    <Money value={{ amountMinor, currency: pricing.currency }} />
  );
  const adjustmentColumns: readonly Column<OrderPricingResponse['adjustments'][number]>[] = [
    { key: 'label', header: t('web.order_pricing_rule'), render: (row) => row.label },
    {
      key: 'before',
      header: t('web.order_pricing_before'),
      render: (row) => money(row.amountBefore),
    },
    {
      key: 'after',
      header: t('web.order_pricing_after'),
      render: (row) => money(row.amountAfter),
    },
  ];
  const redemptionColumns: readonly Column<OrderPricingResponse['redemptions'][number]>[] = [
    {
      key: 'rule',
      header: t('web.order_pricing_rule'),
      render: (row) => <Copyable value={row.discountId} />,
    },
    { key: 'amount', header: t('web.order_pricing_amount'), render: (row) => money(row.amount) },
    {
      key: 'at',
      header: t('web.order_pricing_redeemed_at'),
      render: (row) => <span className="nowrap">{formatTimestampNumeric(row.createdAt)}</span>,
    },
  ];
  const cashback = pricing.cashback;

  return (
    <>
      {pricing.reseller !== null && (
        <ResellerTerms terms={pricing.reseller} currency={pricing.currency} />
      )}

      <KV
        items={[
          [
            t('web.order_pricing_code'),
            pricing.discountCode === null ? (
              <span key="c" className="muted">
                {t('web.order_pricing_no_code')}
              </span>
            ) : (
              <Ltr key="c">{pricing.discountCode}</Ltr>
            ),
          ],
        ]}
      />

      <h3 className="ca-subhead">{t('web.order_pricing_adjustments')}</h3>
      {pricing.adjustments.length === 0 ? (
        <p className="muted">{t('web.order_pricing_no_adjustments')}</p>
      ) : (
        <DataTable
          stack="labelled"
          caption={t('web.order_pricing_adjustments')}
          columns={adjustmentColumns}
          rows={pricing.adjustments}
          // Position, not rule id: a quote may carry a step with no rule, and the steps
          // are an ordered list whose order IS the information.
          rowKey={(row) => String(pricing.adjustments.indexOf(row))}
        />
      )}

      <h3 className="ca-subhead">{t('web.order_pricing_redemptions')}</h3>
      {pricing.redemptions.length === 0 ? (
        <p className="muted">{t('web.order_pricing_no_redemptions')}</p>
      ) : (
        <DataTable
          stack="labelled"
          caption={t('web.order_pricing_redemptions')}
          columns={redemptionColumns}
          rows={pricing.redemptions}
          rowKey={(row) => `${row.discountId}:${row.createdAt}`}
          dense
        />
      )}

      <h3 className="ca-subhead">{t('web.order_cashback_title')}</h3>
      {cashback === null ? (
        <p className="muted">{t('web.order_cashback_none')}</p>
      ) : (
        <>
          <KV
            items={[
              [t('web.order_pricing_rule'), cashback.label],
              [
                t('web.order_cashback_percent'),
                <span key="p" className="nowrap">
                  <Num value={formatNumber(cashback.percent)} /> {t('web.discount_percent_unit')}
                </span>,
              ],
              [t('web.order_cashback_promised'), money(cashback.promisedAmount)],
              [
                t('web.order_cashback_state'),
                cashback.state === null ? (
                  <Badge key="s" tone="neutral">
                    {t('web.cashback_state_draft')}
                  </Badge>
                ) : (
                  <Badge key="s" tone={CASHBACK_STATE_TONES[cashback.state]}>
                    {t(CASHBACK_STATE_LABELS[cashback.state])}
                  </Badge>
                ),
              ],
              [t('web.order_cashback_earned'), money(cashback.earnedAmount)],
              [t('web.order_cashback_reversed'), money(cashback.reversedAmount)],
              [t('web.order_cashback_unrecovered'), money(cashback.unrecoveredAmount)],
            ]}
          />
          {cashback.unrecoveredAmount !== '0' && (
            /*
             * Said, because the figure alone invites the wrong action. A reversal the
             * wallet could not cover is RECORDED and never collected — there is no debt
             * to chase, and an operator reading a bare number might go looking for one.
             */
            <Banner tone="warn">{t('web.order_cashback_unrecovered_note')}</Banner>
          )}
        </>
      )}
    </>
  );
}

/**
 * What a reseller's purchase was, as confirmation froze it (`docs/wp9-reseller-audit.md`
 * R4, R9): the tier by the name it had then, which layer set the price and by how much,
 * and the four figures that follow — list, the reseller's cost, the promotion taken off
 * that cost, and the sale.
 *
 * The MARGIN is list less cost and is never a discount: it is drawn here, apart from the
 * adjustments table below, because folding it into the discounts is the one confusion
 * the plan's governing line forbids. The order's subtotal above is already the reseller's
 * cost; the line keeps the catalogue's list price.
 *
 * Every figure is the snapshot's. Nothing here is re-derived from the tier as it is now,
 * which may have changed since.
 *
 * The snapshot carries no currency of its own on the wire, so the amounts are drawn in
 * the ORDER's currency — the one they were computed in, since the reseller layer prices
 * the order's own subtotal.
 */
function ResellerTerms({
  terms,
  currency,
}: {
  terms: NonNullable<OrderPricingResponse['reseller']>;
  currency: OrderPricingResponse['currency'];
}) {
  const money = (amountMinor: string) => <Money value={{ amountMinor, currency }} />;
  const step = PRICE_LAYER_STEPS[terms.layer];
  return (
    <>
      <h3 className="ca-subhead">{t('web.order_reseller_title')}</h3>
      <KV
        items={[
          [
            t('web.order_reseller_customer'),
            <RecordLink
              key="r"
              href={recordHref.customer(terms.resellerCustomerId)}
              id={terms.resellerCustomerId}
              code={null}
            />,
          ],
          [t('web.reseller_tier'), terms.tierName],
          [
            t('web.order_reseller_layer'),
            <span key="l">
              {/* Round 4 PR-G: a tier's table price is not a rate, and says so. */}
              {t(
                terms.fixedPrice
                  ? 'web.order_reseller_layer_fixed'
                  : PRICE_LAYER_LABELS[terms.layer],
              )}
              {step !== null && (
                <>
                  {' '}
                  <Ltr>{step}</Ltr>
                </>
              )}
            </span>,
          ],
          [
            t('web.reseller_percent'),
            terms.percent === null ? (
              <Dash key="p" />
            ) : (
              <span key="p" className="nowrap">
                <Num value={formatNumber(terms.percent)} /> {t('web.discount_percent_unit')}
              </span>
            ),
          ],
          [t('web.order_reseller_list'), money(terms.listAmount)],
          [t('web.order_reseller_cost'), money(terms.costAmount)],
          [t('web.order_reseller_promotion'), money(terms.promotionAmount)],
          [t('web.order_reseller_sale'), money(terms.saleAmount)],
          [t('web.order_reseller_margin'), money(terms.marginAmount)],
          [t('web.order_reseller_currency'), currencyLabel(currency)],
          [
            t('web.order_reseller_bot'),
            terms.botInstanceId === null ? (
              <Dash key="b" />
            ) : (
              <Copyable key="b" value={terms.botInstanceId} />
            ),
          ],
          [t('web.order_reseller_recorded_at'), formatTimestampNumeric(terms.createdAt)],
        ]}
      />
      <p className="muted small">{t('web.order_reseller_margin_note')}</p>
    </>
  );
}
