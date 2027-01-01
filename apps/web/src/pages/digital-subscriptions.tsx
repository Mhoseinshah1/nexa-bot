import { staleAfterError } from '../view-state';
import { titleText } from '../digits';
import { memo, useMemo, useId, useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  DIGITAL_SUBSCRIPTION_STATES,
  type DigitalSubscription,
  type DigitalSubscriptionDetail,
  type DigitalSubscriptionState,
  type DigitalVariant,
} from '@nexa/contracts';
import {
  activateDigitalSubscription,
  correctDigitalSubscriptionEnd,
  fetchDigitalCatalog,
  fetchDigitalSubscription,
  fetchDigitalSubscriptions,
  digitalSubscriptionExportUrl,
  ApiError,
  setDigitalSubscriptionReminders,
} from '../api/client';
import { formatDate, formatNumber, formatTimestamp } from '../format';
import { t, type WebKey } from '../i18n/web.fa';
import { useLinkHandler, type Route } from '../router';
import { useSubmissionKey } from '../submission-key';
import {
  Badge,
  Banner,
  Button,
  Card,
  DataTable,
  Empty,
  ErrorRef,
  Field,
  Input,
  KV,
  PageHead,
  PermissionDeniedState,
  RoutedTabs,
  Select,
  StateSwitch,
  Switch,
  Timeline,
  useToast,
  type Column,
  type Tone,
} from '../ui/kit';
import { ListSearchBox, appliedListSearch, listRouteKey } from '../ui/list-search';
import { Drawer, Modal } from '../ui/overlays';
import { CodeText } from '../ui/record-ref';
import { QuickFilters } from '../ui/redesign';
import { fill } from './bot-buttons/canvas';
import { messageFor } from './settings';

const DAY_MS = 86_400_000;
export const DIGITAL_SUBSCRIPTIONS_PATH = '/virtual-services/subscriptions';

const STATE_TONES: Readonly<Record<DigitalSubscriptionState, Tone>> = {
  PENDING: 'warn',
  ACTIVE: 'ok',
  ENDING: 'warn',
  ENDED: 'neutral',
  CANCELLED: 'neutral',
};
export function SubscriptionState({ value }: { value: DigitalSubscriptionState }) {
  return (
    <Badge dot tone={STATE_TONES[value]}>
      {t(`web.dsub_state_${value}`)}
    </Badge>
  );
}

const daysText = (days: number) => fill(t('web.dsub_days'), { days: formatNumber(days) });
const running = ({ state }: DigitalSubscription) => state === 'ACTIVE' || state === 'ENDING';
function daysLeft(one: DigitalSubscription, now = Date.now()): string {
  if (one.endsAt === null || !running(one)) return '—';
  return daysText(Math.max(0, Math.ceil((Date.parse(one.endsAt) - now) / DAY_MS)));
}
const day = (at: string | null) => (at === null ? '—' : <bdi dir="ltr">{formatDate(at)}</bdi>);

const REFUSALS: Readonly<Record<string, WebKey>> = {
  START_OUT_OF_RANGE: 'web.dsub_refused_START_OUT_OF_RANGE',
  ALREADY_STARTED: 'web.dsub_refused_ALREADY_STARTED',
  CHANGED: 'web.dsub_refused_CHANGED',
  END_OUT_OF_RANGE: 'web.dsub_refused_END_OUT_OF_RANGE',
  ORDER_TAKEN_BACK: 'web.dsub_refused_ORDER_TAKEN_BACK',
};
function Failure({ error }: { error: unknown }) {
  const reason = error instanceof ApiError ? error.details?.['reason'] : undefined;
  const known = typeof reason === 'string' ? REFUSALS[reason] : undefined;
  return (
    <Banner tone="danger" role="alert">
      {known === undefined ? messageFor(error) : t(known)} <ErrorRef error={error} />
    </Banner>
  );
}

export function DigitalSubscriptionsPage({
  route,
  denied,
  mayManage,
  mayViewCatalog,
  mayViewCustomers,
}: {
  route: Route;
  denied: boolean;
  /** `digital.fulfillment.manage` */
  mayManage: boolean;
  /** `digital.catalog.view` */
  mayViewCatalog: boolean;
  mayViewCustomers: boolean;
}) {
  if (denied) return <PermissionDeniedState />;
  return (
    <>
      <PageHead title={t('web.dsub_title')} />
      {mayViewCatalog ? (
        <RoutedTabs
          route={route}
          panelId="digital-subscriptions"
          items={[
            { id: 'list', label: t('web.dsub_list') },
            { id: 'rules', label: t('web.dsub_rules') },
          ]}
        >
          {(tab) =>
            tab === 'list' ? (
              <SubscriptionPane
                route={route}
                mayManage={mayManage}
                mayViewCustomers={mayViewCustomers}
              />
            ) : (
              <Rules />
            )
          }
        </RoutedTabs>
      ) : (
        <SubscriptionPane route={route} mayManage={mayManage} mayViewCustomers={mayViewCustomers} />
      )}
    </>
  );
}

function SubscriptionPane({
  route,
  mayManage,
  mayViewCustomers,
}: {
  route: Route;
  mayManage: boolean;
  mayViewCustomers: boolean;
}) {
  const search = appliedListSearch(route);
  return (
    <SubscriptionList
      key={search}
      filters={search === '' ? {} : { search }}
      mayManage={mayManage}
      customerColumn={mayViewCustomers}
      tools={
        <ListSearchBox
          key={listRouteKey(route)}
          route={route}
          id="digital-subscriptions-search"
          hint={t(mayViewCustomers ? 'web.dsub_search_hint' : 'web.dsub_search_order_code')}
          autoApply
          slim
        />
      }
    />
  );
}

/** The subscriptions of the shop, or of one customer on their own page. */
export function SubscriptionList({
  filters,
  mayManage,
  tools,
  customerColumn = true,
}: {
  filters: { readonly search?: string; readonly customerId?: string };
  mayManage: boolean;
  tools?: React.ReactNode;
  customerColumn?: boolean;
}) {
  const [state, setState] = useState<DigitalSubscriptionState | 'ALL'>('ALL');
  const [chosen, setChosen] = useState<string | null>(null);
  const page = useInfiniteQuery({
    queryKey: ['digital-subscriptions', filters, state],
    queryFn: ({ pageParam, signal }) =>
      fetchDigitalSubscriptions(
        {
          ...filters,
          ...(state === 'ALL' ? {} : { state }),
          ...(pageParam === null ? {} : { cursor: pageParam }),
        },
        signal,
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
  });
  const totals = page.isSuccess ? page.data.pages[0]?.totals : undefined;
  const pages = page.isSuccess || staleAfterError(page) ? page.data?.pages : undefined;
  const items = useMemo(() => pages?.flatMap((one) => one.items) ?? [], [pages]);
  // A different list must never reopen an action for the previous filter.
  const scope = JSON.stringify([filters.customerId, filters.search, state]);
  const [previousScope, setScope] = useState(scope);
  if (previousScope !== scope) {
    setScope(scope);
    setChosen(null);
  }
  const count = (key: DigitalSubscriptionState) => totals?.[key] ?? 0;
  return (
    <div className="stack">
      {tools}
      <div className="row">
        {page.isSuccess && !page.isFetching ? (
          <a
            className="btn"
            href={digitalSubscriptionExportUrl({
              ...filters,
              ...(state === 'ALL' ? {} : { state }),
            })}
            download
          >
            {t('web.dsub_export')}
          </a>
        ) : (
          <Button disabled>{t('web.dsub_export')}</Button>
        )}
        {page.isFetching && <span role="status">{t('web.list_updating')}</span>}
      </div>
      <QuickFilters
        label={t('web.dsub_state')}
        value={state}
        onChange={setState}
        items={[
          {
            key: 'ALL' as const,
            label: t('web.all'),
            ...(totals === undefined
              ? {}
              : { count: DIGITAL_SUBSCRIPTION_STATES.reduce((sum, key) => sum + count(key), 0) }),
          },
          ...DIGITAL_SUBSCRIPTION_STATES.map((key) => ({
            key,
            label: t(`web.dsub_state_${key}`),
            ...(totals === undefined ? {} : { count: count(key) }),
          })),
        ]}
      />
      <StateSwitch
        query={page}
        isEmpty={items.length === 0}
        empty={<Empty title={t('web.dsub_empty')} hint={t('web.dsub_empty_hint')} />}
      >
        <SubscriptionTable
          disabled={!page.isSuccess}
          items={items}
          setChosen={setChosen}
          customerColumn={customerColumn}
        />
      </StateSwitch>
      {page.isSuccess && page.hasNextPage && (
        <div className="row">
          <Button disabled={page.isFetchingNextPage} onClick={() => void page.fetchNextPage()}>
            {t('web.load_more')}
          </Button>
        </div>
      )}
      {chosen !== null && page.isSuccess && (
        <SubscriptionDrawer
          key={chosen}
          orderId={chosen}
          mayManage={mayManage}
          onClose={() => setChosen(null)}
        />
      )}
    </div>
  );
}

// Opening a drawer or updating its local controls should not rebuild
// hundreds of settled rows. A new server page still replaces the rows.
const SubscriptionTable = memo(function SubscriptionTable({
  items,
  setChosen,
  disabled,
  customerColumn,
}: {
  items: DigitalSubscription[];
  setChosen: (id: string) => void;
  disabled: boolean;
  customerColumn: boolean;
}) {
  const columns: readonly Column<DigitalSubscription>[] = [
    {
      key: 'product',
      header: t('web.dsub_product'),
      render: (one) => (
        <button
          type="button"
          disabled={disabled}
          className="link strong"
          onClick={() => setChosen(one.orderId)}
        >
          {titleText(one.productTitle)}
        </button>
      ),
    },
    ...(customerColumn
      ? [
          {
            key: 'customer',
            header: t('web.dsub_customer'),
            render: (one: DigitalSubscription) => one.customer?.name ?? '—',
          },
        ]
      : []),
    {
      key: 'order',
      header: t('web.dsub_order'),
      render: (one) => (one.orderCode === null ? '—' : <CodeText code={one.orderCode} />),
    },
    { key: 'starts', header: t('web.dsub_starts'), render: (one) => day(one.startsAt) },
    { key: 'ends', header: t('web.dsub_ends'), render: (one) => day(one.endsAt) },
    { key: 'left', header: t('web.dsub_left'), align: 'end', render: (one) => daysLeft(one) },
    {
      key: 'reminders',
      header: t('web.dsub_reminders'),
      render: (one) => t(one.reminders ? 'web.dsub_remind_on' : 'web.dsub_remind_never'),
    },
    {
      key: 'state',
      header: t('web.dsub_state'),
      render: (one) => <SubscriptionState value={one.state} />,
    },
  ];
  return (
    <Card className="dg-card" tight>
      <DataTable
        caption={t('web.dsub_title')}
        rows={items}
        rowKey={(one) => one.orderId}
        {...(disabled
          ? {}
          : { onRowActivate: (one: DigitalSubscription) => setChosen(one.orderId) })}
        columns={columns}
      />
    </Card>
  );
});

function SubscriptionDrawer({
  orderId,
  mayManage,
  onClose,
}: {
  orderId: string;
  mayManage: boolean;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const queryKey = ['digital-subscription', orderId];
  const query = useQuery({ queryKey, queryFn: () => fetchDigitalSubscription(orderId) });
  const submission = useSubmissionKey();
  const follow = useLinkHandler();
  const [dialog, setDialog] = useState<'activate' | 'correct' | null>(null);
  const settled = (detail: DigitalSubscriptionDetail) => {
    client.setQueryData(queryKey, detail);
    void client.invalidateQueries({ queryKey: ['digital-subscriptions'] });
    setDialog(null);
  };
  const reminders = useMutation({
    mutationFn: setDigitalSubscriptionReminders,
    onSuccess: (detail) => {
      submission.settle();
      settled(detail);
    },
    onError: (error) => submission.settleOn(error),
  });
  const detail = query.data;
  const one = detail?.subscription;
  return (
    <Drawer open wide title={one?.productTitle ?? t('web.dsub_title')} onClose={onClose}>
      <StateSwitch query={query}>
        {detail === undefined || one === undefined ? null : (
          <div className="stack">
            <div className="row">
              <SubscriptionState value={one.state} />
              <a
                className="btn sm"
                href={`/virtual-services/orders/${encodeURIComponent(one.orderId)}`}
                onClick={follow}
              >
                {t('web.digital_payment_open_order')}
              </a>
              {one.customer !== null && (
                <a
                  className="btn sm"
                  href={`/users/${encodeURIComponent(one.customer.id)}`}
                  onClick={follow}
                >
                  {t('web.dsub_customer_page')}
                </a>
              )}
            </div>
            <KV
              items={[
                [t('web.dsub_customer'), one.customer?.name ?? '—'],
                [t('web.dsub_product'), titleText(`${one.productTitle} · ${one.variantTitle}`)],
                [t('web.order_quantity'), formatNumber(one.quantity)],
                [t('web.dsub_duration'), daysText(one.durationDays)],
                [t('web.dsub_rule'), t(`web.dsub_rule_${one.periodStart}`)],
                [t('web.dsub_delivered'), formatTimestamp(one.deliveredAt)],
                [
                  t('web.dsub_starts'),
                  one.startsAt === null ? t('web.dsub_not_started') : formatTimestamp(one.startsAt),
                ],
                [t('web.dsub_ends'), one.endsAt === null ? '—' : formatTimestamp(one.endsAt)],
                [t('web.dsub_left'), daysLeft(one)],
              ]}
            />
            {one.state !== 'CANCELLED' && (
              <div className="toggle-row">
                <div className="txt">
                  <b>{t('web.dsub_remind_this')}</b>
                  <span>{t('web.dsub_remind_this_hint')}</span>
                </div>
                <Switch
                  label={t('web.dsub_remind_this')}
                  checked={one.reminders}
                  disabled={!mayManage || reminders.isPending}
                  onChange={(enabled) => {
                    const body = { orderId, enabled };
                    reminders.mutate({ ...body, idempotencyKey: submission.current(body) });
                  }}
                />
              </div>
            )}
            {reminders.isError && <Failure error={reminders.error} />}
            {mayManage && one.state !== 'CANCELLED' && (
              <div className="row">
                {one.state === 'PENDING' ? (
                  <Button variant="primary" onClick={() => setDialog('activate')}>
                    {t('web.dsub_activate')}
                  </Button>
                ) : (
                  <Button onClick={() => setDialog('correct')}>{t('web.dsub_correct')}</Button>
                )}
              </div>
            )}
            <h3>{t('web.dsub_history')}</h3>
            <Timeline items={historyOf(detail)} />
          </div>
        )}
      </StateSwitch>
      {dialog === 'activate' && one !== undefined && (
        <ActivateDialog one={one} onDone={settled} onClose={() => setDialog(null)} />
      )}
      {dialog === 'correct' && one !== undefined && one.endsAt !== null && (
        <CorrectDialog
          one={one}
          endsAt={one.endsAt}
          onDone={settled}
          onStale={() => void query.refetch()}
          onClose={() => setDialog(null)}
        />
      )}
    </Drawer>
  );
}

function historyOf(detail: DigitalSubscriptionDetail) {
  const { subscription: one, correction, activatedBy, sent } = detail;
  const events: { at: string; title: string }[] = [
    { at: one.deliveredAt, title: t('web.dsub_event_delivered') },
    ...(one.startsAt === null
      ? []
      : [
          {
            at: one.startsAt,
            title:
              activatedBy === null
                ? t('web.dsub_event_started')
                : fill(t('web.dsub_event_activated'), { admin: activatedBy }),
          },
        ]),
    ...(correction === null
      ? []
      : [
          {
            at: correction.at,
            title: fill(t('web.dsub_event_corrected'), { reason: correction.reason }),
          },
        ]),
    ...sent.map(({ days, at }) => ({
      at,
      title:
        days === 0
          ? t('web.dsub_event_ended_told')
          : fill(t('web.dsub_event_reminded'), { days: formatNumber(days) }),
    })),
    ...(one.state === 'ENDED' && one.endsAt !== null
      ? [{ at: one.endsAt, title: t('web.dsub_event_ended') }]
      : []),
  ];
  return events
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .map((event, index) => ({
      key: `${event.at}-${String(index)}`,
      at: formatTimestamp(event.at),
      title: event.title,
    }));
}

function ActivateDialog({
  one,
  onDone,
  onClose,
}: {
  one: DigitalSubscription;
  onDone: (detail: DigitalSubscriptionDetail) => void;
  onClose: () => void;
}) {
  const id = useId();
  const notify = useToast();
  const submission = useSubmissionKey();
  const [now] = useState(() => Date.now());
  const [startsAt, setStartsAt] = useState(() => new Date(now).toISOString());
  const delivered = Date.parse(one.deliveredAt);
  /** Now, the days before it back to the delivery, and the delivery itself. */
  const earlier = Array.from({ length: 30 }, (_, index) => now - (index + 1) * DAY_MS)
    .filter((at) => at > delivered)
    .map((at) => new Date(at).toISOString());
  const save = useMutation({
    mutationFn: activateDigitalSubscription,
    onSuccess: (detail) => {
      submission.settle();
      notify({ tone: 'ok', message: t('web.dsub_activated') });
      onDone(detail);
    },
    onError: (error) => submission.settleOn(error),
  });
  return (
    <Modal
      open
      title={t('web.dsub_activate')}
      onClose={onClose}
      foot={
        <Button
          variant="primary"
          disabled={save.isPending}
          onClick={() => {
            const body = { orderId: one.orderId, startsAt };
            save.mutate({ ...body, idempotencyKey: submission.current(body) });
          }}
        >
          {t('web.dsub_activate_save')}
        </Button>
      }
    >
      <Field label={t('web.dsub_activate_when')} htmlFor={id}>
        <Select id={id} value={startsAt} onChange={(event) => setStartsAt(event.target.value)}>
          <option value={new Date(now).toISOString()}>{t('web.dsub_activate_now')}</option>
          {earlier.map((at) => (
            <option key={at} value={at}>
              {formatTimestamp(at)}
            </option>
          ))}
          <option value={one.deliveredAt}>
            {t('web.dsub_activate_delivery')} · {formatTimestamp(one.deliveredAt)}
          </option>
        </Select>
      </Field>
      {save.isError && <Failure error={save.error} />}
    </Modal>
  );
}

function CorrectDialog({
  one,
  endsAt,
  onDone,
  onStale,
  onClose,
}: {
  one: DigitalSubscription;
  endsAt: string;
  onDone: (detail: DigitalSubscriptionDetail) => void;
  onStale: () => void;
  onClose: () => void;
}) {
  const id = useId();
  const notify = useToast();
  const submission = useSubmissionKey();
  const [days, setDays] = useState('');
  const [reason, setReason] = useState('');
  const [now] = useState(() => Date.now());
  const added = /^\d{1,4}$/u.test(days) ? Number(days) : 0;
  // An ended period is extended from today, not from a day that is already gone.
  const next = new Date(Math.max(Date.parse(endsAt), now) + added * DAY_MS).toISOString();
  const ready = added > 0 && added <= 3650 && reason.trim().length >= 3;
  const save = useMutation({
    mutationFn: correctDigitalSubscriptionEnd,
    onSuccess: (detail) => {
      submission.settle();
      notify({ tone: 'ok', message: t('web.dsub_corrected') });
      onDone(detail);
    },
    onError: (error) => submission.settleOn(error, { onConflict: onStale }),
  });
  return (
    <Modal
      open
      title={t('web.dsub_correct')}
      onClose={onClose}
      foot={
        <Button
          variant="primary"
          disabled={!ready || save.isPending}
          onClick={() => {
            const body = {
              orderId: one.orderId,
              expectedEndsAt: endsAt,
              endsAt: next,
              reason: reason.trim(),
            };
            save.mutate({ ...body, idempotencyKey: submission.current(body) });
          }}
        >
          {t('web.save')}
        </Button>
      }
    >
      <div className="stack">
        <Field label={t('web.dsub_correct_days')} htmlFor={`${id}-days`}>
          <Input
            id={`${id}-days`}
            inputMode="numeric"
            dir="ltr"
            maxLength={4}
            value={days}
            onChange={(event) => setDays(event.target.value)}
          />
        </Field>
        <Field label={t('web.dsub_correct_reason')} htmlFor={`${id}-reason`} required>
          <Input
            id={`${id}-reason`}
            maxLength={300}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </Field>
        {added > 0 && <p>{fill(t('web.dsub_correct_result'), { date: formatDate(next) })}</p>}
        <p className="muted small">{t('web.dsub_correct_note')}</p>
        {save.isError && <Failure error={save.error} />}
      </div>
    </Modal>
  );
}

/** What each timed product promises. It is edited where the product is. */
function Rules() {
  const follow = useLinkHandler();
  const query = useInfiniteQuery({
    queryKey: ['digital-catalog', 'variants'],
    queryFn: ({ pageParam }) => fetchDigitalCatalog('variants', pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next,
  });
  const timed = (query.data?.pages.flatMap((page) => page.items) ?? []).filter(
    (row): row is DigitalVariant =>
      'durationDays' in row && row.durationDays !== null && row.status !== 'ARCHIVED',
  );
  return (
    <Card
      title={t('web.dsub_rules')}
      actions={
        <a className="btn sm" href="/virtual-services/products" onClick={follow}>
          {t('web.dsub_open_products')}
        </a>
      }
    >
      <p className="muted small">{t('web.dsub_rules_hint')}</p>
      <StateSwitch
        query={query}
        isEmpty={timed.length === 0 && !query.hasNextPage}
        empty={<Empty title={t('web.dsub_rules_empty')} />}
      >
        <DataTable
          caption={t('web.dsub_rules')}
          rows={timed}
          rowKey={(row) => row.id}
          columns={[
            { key: 'title', header: t('web.dsub_product'), render: (row) => <b>{row.titleFa}</b> },
            {
              key: 'days',
              header: t('web.dsub_duration'),
              render: (row) => daysText(row.durationDays ?? 0),
            },
            {
              key: 'start',
              header: t('web.dsub_rule'),
              render: (row) => t(`web.dsub_rule_${row.periodStart}`),
            },
            {
              key: 'reminders',
              header: t('web.dsub_reminders'),
              render: (row) =>
                row.reminderDays === null
                  ? t('web.dsub_editor_reminder_shop')
                  : row.reminderDays.length === 0
                    ? t('web.dsub_remind_never')
                    : fill(t('web.dsub_remind_days'), { days: row.reminderDays.join(' · ') }),
            },
          ]}
        />
        {query.hasNextPage && (
          <Button disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
            {t('web.load_more')}
          </Button>
        )}
      </StateSwitch>
    </Card>
  );
}
