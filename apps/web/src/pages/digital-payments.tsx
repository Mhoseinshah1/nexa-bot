import { useState, type FormEvent, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CURRENCY_CODES,
  DIGITAL_ADAPTER_CAPABILITIES,
  digitalRouteSettingsSchema,
  type DigitalPaymentMethod,
  type DigitalRouteSettings,
  type DigitalRouteStatus,
  type SalesChannel,
} from '@nexa/contracts';
import {
  fetchDigitalPaymentRoutes,
  fetchDigitalPayments,
  fetchDigitalReceipts,
  saveDigitalPaymentRoute,
} from '../api/client';
import { formatMoneyText, formatNumber, formatTimestamp } from '../format';
import { t, type WebKey } from '../i18n/web.fa';
import {
  PAYMENT_GATEWAY_LABELS,
  PAYMENT_METHOD_LABELS,
  PAYMENT_RECEIPT_KIND_LABELS,
  PAYMENT_STATE_LABELS,
} from '../payment-labels';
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
  Ltr,
  PageHead,
  Select,
  StateSwitch,
} from '../ui/kit';
import { ConfirmDialog } from '../ui/confirm-dialog';
import { Icon, type IconName } from '../ui/icons';
import { Drawer } from '../ui/overlays';
import { SearchField } from '../ui/search-field';
import { matchesText } from '../ui/search-text';
import { Sheet } from '../ui/sheet';
import { useLinkHandler } from '../router';
import { CopyIdButton } from '../ui/record-ref';
import { useConfirmedClose, useUnsavedChanges } from '../ui/unsaved';
import { mayRequest } from '../view-state';
import { messageFor } from './settings';

const channels: Readonly<Record<SalesChannel, WebKey>> = {
  TELEGRAM_BOT: 'web.digital_payment_channel_bot',
  TELEGRAM_MINIAPP: 'web.digital_payment_channel_miniapp',
  EXTERNAL_WEB: 'web.digital_payment_channel_external',
};

function providerName(provider: DigitalPaymentMethod) {
  return t(provider === 'WALLET' ? 'web.digital_payment_wallet' : PAYMENT_GATEWAY_LABELS[provider]);
}

function ErrorBanner({ error }: { readonly error: unknown }) {
  return (
    <Banner tone="danger">
      {messageFor(error)} <ErrorRef error={error} />
    </Banner>
  );
}

export function DigitalPaymentSettingsPage({
  denied,
  mayEdit,
}: {
  readonly denied: boolean;
  readonly mayEdit: boolean;
}) {
  const [editing, setEditing] = useState<DigitalPaymentMethod | null>(null);
  const [saved, setSaved] = useState<boolean | null>(null);
  const result = useQuery({
    queryKey: ['digital-payment-routes'],
    queryFn: fetchDigitalPaymentRoutes,
    enabled: !denied,
  });
  const routes = result.data?.routes ?? [];
  const available = routes.filter((route) => route.channels.length > 0);
  const unavailable = routes.filter((route) => route.channels.length === 0);
  const selected = available.find(({ provider }) => provider === editing);
  return (
    <>
      <PageHead title={t('web.digital_payment_settings')} />
      <StateSwitch query={result} denied={denied}>
        <>
          {result.data?.salesEnabled === false && (
            <Banner slim>{t('web.digital_payment_sales_off')}</Banner>
          )}
          {saved !== null && (
            <Banner tone={saved ? 'ok' : 'info'} role="status">
              {t(saved ? 'web.saved' : 'web.digital_payment_unchanged')}
            </Banner>
          )}
          <Card className="dg-card" tight>
            <RouteTable
              routes={available}
              mayEdit={mayEdit}
              editing={editing !== null}
              edit={(provider) => {
                setSaved(null);
                setEditing(provider);
              }}
              onSaved={setSaved}
            />
          </Card>
          {selected !== undefined && (
            <RouteDrawer
              key={selected.provider}
              route={selected}
              mayEdit={mayEdit}
              onClose={() => setEditing(null)}
              onSaved={(changed) => {
                setEditing(null);
                setSaved(changed);
              }}
            />
          )}
          {unavailable.length > 0 && (
            <Card
              title={t('web.digital_payment_unavailable')}
              hint={t('web.digital_payment_unavailable_reason')}
            >
              <p>
                {unavailable
                  .map(({ provider }) => providerName(provider))
                  .join(t('web.list_separator'))}
              </p>
            </Card>
          )}
        </>
      </StateSwitch>
    </>
  );
}

/** One method's settings beside the list they came from; closing a changed form asks first. */
function RouteDrawer({
  route,
  mayEdit,
  onClose,
  onSaved,
}: {
  readonly route: DigitalRouteStatus;
  readonly mayEdit: boolean;
  readonly onClose: () => void;
  readonly onSaved: (changed: boolean) => void;
}) {
  const [dirty, setDirty] = useState(false);
  const { requestClose, dialog } = useConfirmedClose(dirty, onClose);
  const title = t(mayEdit ? 'web.digital_payment_settings_edit' : 'web.digital_payment_details');
  return (
    <>
      <Drawer open wide title={`${title} · ${providerName(route.provider)}`} onClose={requestClose}>
        <div className="dg-editor">
          {mayEdit ? (
            <DigitalSettingsEditor
              route={route}
              dirty={dirty}
              onDirty={() => setDirty(true)}
              onCancel={requestClose}
              onSaved={onSaved}
            />
          ) : (
            <DigitalSettingsDetails route={route} onClose={onClose} />
          )}
        </div>
      </Drawer>
      {dialog}
    </>
  );
}

const rolloutLabels = {
  DISABLED: 'web.payment_gateway_disabled',
  AUTHORIZED_ADMINS: 'web.payment_gateway_pilot',
  ALL: 'web.payment_gateway_active_public',
} as const;

function rolloutOf(route: DigitalRouteStatus): keyof typeof rolloutLabels {
  return route.enabled ? (route.settings?.rolloutAudience ?? 'ALL') : 'DISABLED';
}

/** What a save sends: the stored settings, without the ones this method's checkout cannot honour. */
function useSaveRoute(onSaved: (changed: boolean) => void) {
  const submission = useSubmissionKey();
  const client = useQueryClient();
  const save = useMutation({
    mutationFn: saveDigitalPaymentRoute,
    onSuccess: async ({ changed }) => {
      submission.settle();
      await client.invalidateQueries({ queryKey: ['digital-payment-routes'] });
      onSaved(changed);
    },
    onError: (error) => submission.settleOn(error),
  });
  return {
    save,
    send: (provider: DigitalPaymentMethod, settings: DigitalRouteSettings) => {
      const body = { provider, settings };
      save.mutate({ ...body, idempotencyKey: submission.current(body) });
    },
  };
}

function RouteTable({
  routes,
  mayEdit,
  editing,
  edit,
  onSaved,
}: {
  readonly routes: readonly DigitalRouteStatus[];
  readonly mayEdit: boolean;
  readonly editing: boolean;
  readonly edit: (provider: DigitalPaymentMethod) => void;
  readonly onSaved: (changed: boolean) => void;
}) {
  const [asking, setAsking] = useState<DigitalRouteStatus | null>(null);
  const [query, setQuery] = useState('');
  const [only, setOnly] = useState<'ALL' | 'ON' | 'OFF'>('ALL');
  const enabledCount = routes.filter((route) => route.enabled).length;
  const shown = routes.filter(
    (route) =>
      matchesText(query, providerName(route.provider), route.provider) &&
      (only === 'ALL' || route.enabled === (only === 'ON')),
  );
  const { save, send } = useSaveRoute(onSaved);
  const { isPending, isError, error } = save;
  const turn = ({ provider, settings }: DigitalRouteStatus, on: boolean) => {
    if (settings === null) return;
    const { rolloutAudience: _audience, ...rest } = settings;
    send(provider, {
      ...rest,
      ...supportedSettings(provider, rest),
      enabled: on,
      ...(on ? { rolloutAudience: 'ALL' as const } : {}),
    });
  };
  return (
    <>
      <div className="dg-tools gl-searchrow">
        <SearchField
          value={query}
          onChange={setQuery}
          label={t('web.digital_payment_search_method')}
        />
        <div className="lc-seg" role="group" aria-label={t('web.payment_gateway_state')}>
          {(
            [
              ['ALL', 'web.digital_payment_filter_all', routes.length],
              ['ON', 'web.digital_payment_filter_on', enabledCount],
              ['OFF', 'web.digital_payment_filter_off', routes.length - enabledCount],
            ] as const
          ).map(([value, label, total]) => (
            <button
              key={value}
              type="button"
              aria-pressed={only === value}
              onClick={() => setOnly(value)}
            >
              {t(label)} <small>{formatNumber(total)}</small>
            </button>
          ))}
        </div>
      </div>
      <DataTable<DigitalRouteStatus>
        caption={t('web.digital_payment_settings')}
        rows={shown}
        rowKey={(route) => route.provider}
        columns={[
          {
            key: 'provider',
            header: t('web.digital_payment_provider'),
            render: (route) => <b>{providerName(route.provider)}</b>,
          },
          {
            key: 'channels',
            header: t('web.digital_payment_channel'),
            render: (route) =>
              route.channels.map((channel) => t(channels[channel])).join(t('web.list_separator')),
          },
          {
            key: 'state',
            header: t('web.payment_gateway_state'),
            render: (route) => (
              <>
                <Badge dot tone={route.enabled ? 'ok' : 'neutral'}>
                  {t(rolloutLabels[rolloutOf(route)])}
                </Badge>
                {route.needsCorrection && <p>{t('web.digital_payment_needs_correction')}</p>}
              </>
            ),
          },
          {
            key: 'late',
            header: t('web.digital_payment_late_policy'),
            render: (route) => latePolicy(route),
          },
          {
            key: 'configure',
            header: t('web.digital_payment_settings'),
            render: (route) => {
              const name = providerName(route.provider);
              const verb = route.enabled
                ? 'web.digital_payment_disable'
                : 'web.digital_payment_enable';
              return (
                <div className="btn-group">
                  {mayEdit && (
                    <Button
                      size="sm"
                      aria-label={`${t(verb)} ${name}`}
                      disabled={editing || isPending}
                      onClick={() => {
                        if (route.enabled) turn(route, false);
                        // Its limits were never entered, so there is nothing to switch on yet.
                        else if (route.settings === null) edit(route.provider);
                        else setAsking(route);
                      }}
                    >
                      {t(verb)}
                    </Button>
                  )}
                  <Button
                    size="sm"
                    icon={mayEdit ? 'edit' : 'eye'}
                    variant="default"
                    aria-label={`${t(mayEdit ? 'web.digital_payment_settings_edit' : 'web.digital_payment_details')} ${name}`}
                    disabled={editing || isPending}
                    onClick={() => edit(route.provider)}
                  >
                    {t(mayEdit ? 'web.digital_payment_edit' : 'web.digital_payment_details')}
                  </Button>
                </div>
              );
            },
          },
        ]}
      />
      {shown.length === 0 && (
        <div className="dg-no" role="status">
          {t('web.digital_filter_none')}
          <Button
            size="sm"
            onClick={() => {
              setQuery('');
              setOnly('ALL');
            }}
          >
            {t('web.filters_clear_all')}
          </Button>
        </div>
      )}
      {isError && <ErrorBanner error={error} />}
      {asking !== null && (
        <ConfirmDialog
          title={providerName(asking.provider)}
          question={t('web.digital_payment_enable_question')}
          confirmLabel={t('web.digital_payment_enable')}
          cancelLabel={t('web.digital_payment_cancel')}
          onConfirm={() => {
            const route = asking;
            setAsking(null);
            turn(route, true);
          }}
          onCancel={() => setAsking(null)}
        />
      )}
    </>
  );
}

function latePolicy(route: DigitalRouteStatus): string {
  return t(
    route.latePaymentPolicy === 'NATIVE_REFUND'
      ? 'web.digital_payment_late_refund'
      : 'web.digital_payment_late_review',
  );
}

function supportedSettings(
  provider: DigitalPaymentMethod,
  settings: Pick<DigitalRouteSettings, 'customerFeeBps' | 'receiptRequired'>,
) {
  const { customerFee, receipt } = DIGITAL_ADAPTER_CAPABILITIES[provider];
  return {
    customerFeeBps: customerFee ? settings.customerFeeBps : 0,
    receiptRequired: receipt && settings.receiptRequired,
  };
}

const fields = [
  ['minAmountMinor', 'web.digital_payment_min', 'minor'],
  ['maxAmountMinor', 'web.digital_payment_max', 'minor'],
  ['customerFeeBps', 'web.digital_payment_fee', 'integer'],
  ['sortOrder', 'web.digital_payment_sort', 'integer'],
  ['pendingLifetimeMinutes', 'web.digital_payment_pending_minutes', 'integer'],
  ['activateAfterPayments', 'web.digital_payment_after_count', 'integer'],
  ['deactivateAfterPayments', 'web.digital_payment_until_count', 'integer'],
  ['activateAfterAccountDays', 'web.digital_payment_after_age', 'integer'],
] as const;

function shownFields(provider: DigitalPaymentMethod) {
  return DIGITAL_ADAPTER_CAPABILITIES[provider].customerFee
    ? fields
    : fields.filter(([key]) => key !== 'customerFeeBps');
}

function DigitalSettingsDetails({
  route,
  onClose,
}: {
  readonly route: DigitalRouteStatus;
  readonly onClose: () => void;
}) {
  const { settings } = route;
  return (
    <Card>
      {settings === null ? (
        <p>{t('web.digital_payment_not_configured')}</p>
      ) : (
        <dl>
          <dt>{t('web.digital_payment_currency')}</dt>
          <dd>
            <Ltr>{settings.boundsCurrency}</Ltr>
          </dd>
          {shownFields(route.provider).map(([key, label]) => (
            <div key={key}>
              <dt>{t(label)}</dt>
              <dd>
                <Ltr>{settings[key]}</Ltr>
              </dd>
            </div>
          ))}
          <dt>{t('web.digital_payment_late_policy')}</dt>
          <dd>{latePolicy(route)}</dd>
        </dl>
      )}
      <Button onClick={onClose}>{t('web.digital_payment_close')}</Button>
    </Card>
  );
}

function DigitalSettingsEditor({
  route,
  dirty,
  onDirty,
  onCancel,
  onSaved,
}: {
  readonly route: DigitalRouteStatus;
  readonly dirty: boolean;
  readonly onDirty: () => void;
  readonly onCancel: () => void;
  readonly onSaved: (changed: boolean) => void;
}) {
  const [invalid, setInvalid] = useState(false);
  useUnsavedChanges(dirty);
  const { save, send } = useSaveRoute(onSaved);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const rollout = form.get('rollout');
    if (rollout !== 'DISABLED' && rollout !== 'AUTHORIZED_ADMINS' && rollout !== 'ALL') {
      setInvalid(true);
      return;
    }
    const parsed = digitalRouteSettingsSchema.safeParse({
      enabled: rollout !== 'DISABLED',
      ...(rollout === 'DISABLED' ? {} : { rolloutAudience: rollout }),
      ...supportedSettings(route.provider, {
        customerFeeBps: Number(form.get('customerFeeBps') ?? 0),
        receiptRequired: form.has('receiptRequired'),
      }),
      boundsCurrency: form.get('boundsCurrency'),
      ...Object.fromEntries(
        shownFields(route.provider).map(([key, , kind]) => {
          const value = String(form.get(key) ?? '').trim();
          return [key, kind === 'minor' ? value : value === '' ? undefined : Number(value)];
        }),
      ),
    });
    setInvalid(!parsed.success);
    if (!parsed.success) return;
    send(route.provider, parsed.data);
  }

  return (
    <Card>
      <form className="gateways-form" onChange={onDirty} onSubmit={submit}>
        <fieldset disabled={save.isPending}>
          <div className="form-grid">
            <Field
              label={t('web.payment_gateway_state')}
              htmlFor="digital-payment-rollout"
              hint={t('web.payment_gateway_pilot_hint')}
            >
              <Select id="digital-payment-rollout" name="rollout" defaultValue={rolloutOf(route)}>
                {Object.entries(rolloutLabels).map(([value, label]) => (
                  <option value={value} key={value}>
                    {t(label)}
                  </option>
                ))}
              </Select>
            </Field>
            {DIGITAL_ADAPTER_CAPABILITIES[route.provider].receipt && (
              <label className="check">
                <input
                  name="receiptRequired"
                  type="checkbox"
                  defaultChecked={route.settings?.receiptRequired ?? false}
                />
                {t('web.digital_payment_receipt_required')}
              </label>
            )}
            <Field
              label={t('web.digital_payment_currency')}
              htmlFor="digital-payment-bounds-currency"
              required
            >
              <Select
                id="digital-payment-bounds-currency"
                name="boundsCurrency"
                required
                defaultValue={route.settings?.boundsCurrency ?? ''}
              >
                <option value="" disabled>
                  {t('web.digital_payment_currency')}
                </option>
                {CURRENCY_CODES.map((value) => (
                  <option value={value} key={value}>
                    {value}
                  </option>
                ))}
              </Select>
            </Field>
            {shownFields(route.provider).map(([key, label, kind]) => (
              <Field
                key={key}
                label={t(label)}
                htmlFor={`digital-payment-${key}`}
                required
                {...(key === 'maxAmountMinor' ? { hint: t('web.digital_payment_no_limit') } : {})}
              >
                <Input
                  id={`digital-payment-${key}`}
                  name={key}
                  required
                  dir="ltr"
                  type={kind === 'minor' ? 'text' : 'number'}
                  inputMode="numeric"
                  defaultValue={
                    route.settings?.[key] ?? (key === 'pendingLifetimeMinutes' ? '' : '0')
                  }
                />
              </Field>
            ))}
          </div>
        </fieldset>
        {invalid && <Banner tone="danger">{t('web.digital_payment_invalid')}</Banner>}
        {save.isError && <ErrorBanner error={save.error} />}
        <div className="form-actions">
          <Button type="submit" variant="primary" disabled={save.isPending}>
            {t('web.save')}
          </Button>
          <Button type="button" variant="default" disabled={save.isPending} onClick={onCancel}>
            {t('web.digital_payment_cancel')}
          </Button>
        </div>
      </form>
    </Card>
  );
}

type PaymentRow = Awaited<ReturnType<typeof fetchDigitalPayments>>['items'][number];
type ReceiptRow = Awaited<ReturnType<typeof fetchDigitalReceipts>>['items'][number];

const paymentTones = {
  PENDING: 'warn',
  CONFIRMED: 'ok',
} as const satisfies Partial<Record<PaymentRow['state'], string>>;
const paymentTone = (state: PaymentRow['state']) =>
  state in paymentTones ? paymentTones[state as keyof typeof paymentTones] : 'neutral';
const paymentMethod = (row: PaymentRow) =>
  row.provider === null ? t(PAYMENT_METHOD_LABELS[row.method]) : providerName(row.provider);

/**
 * The digital payments, newest first, a page at a time. The rows carry what the endpoint
 * returns and nothing more: it has no search, no filter and no product name, so none is drawn.
 */
export function DigitalPaymentRecordsPage({
  denied,
  mayViewReceipts,
  mayViewOrders,
}: {
  readonly denied: boolean;
  readonly mayViewReceipts: boolean;
  readonly mayViewOrders: boolean;
}) {
  const [chosen, setChosen] = useState<PaymentRow | null>(null);
  return (
    <>
      <DigitalFinancialPage
        title="web.digital_payments"
        empty={t('web.digital_payment_empty')}
        denied={denied}
        load={fetchDigitalPayments}
        {...(mayViewReceipts ? { sibling: receiptsLink } : {})}
        columns={[
          'web.digital_payment_record',
          'web.digital_payment_state',
          'web.digital_payment_amount',
          'web.digital_payment_recorded_at',
          'web.digital_payment_record_details',
        ]}
        cells={(row) => [
          <RecordMark icon="payments" name={paymentMethod(row)} id={row.id} />,
          <Badge dot tone={paymentTone(row.state)}>
            {t(PAYMENT_STATE_LABELS[row.state])}
          </Badge>,
          <span className="ld-amount">{formatMoneyText(row.amount)}</span>,
          <bdi dir="ltr">{formatTimestamp(row.createdAt)}</bdi>,
          <Button size="sm" icon="eye" onClick={() => setChosen(row)}>
            {t('web.digital_payment_record_details')}
          </Button>,
        ]}
      />
      {chosen !== null && (
        <Sheet title={t('web.digital_payment_record_details')} close={() => setChosen(null)}>
          <dl className="ld-info">
            <InfoLine label="web.digital_payment_state">
              <Badge dot tone={paymentTone(chosen.state)}>
                {t(PAYMENT_STATE_LABELS[chosen.state])}
              </Badge>
            </InfoLine>
            <InfoLine label="web.digital_payment_provider">{paymentMethod(chosen)}</InfoLine>
            <InfoLine label="web.digital_payment_amount">
              <b>{formatMoneyText(chosen.amount)}</b>
            </InfoLine>
            <InfoLine label="web.digital_payment_recorded_at">
              <bdi dir="ltr">{formatTimestamp(chosen.createdAt)}</bdi>
            </InfoLine>
            <InfoLine label={'web.digital_payment_order'}>
              {mayViewOrders && <OrderLink id={chosen.orderId} />}
              <CopyIdButton id={chosen.orderId} />
            </InfoLine>
            <InfoLine label="web.digital_payment_id">
              <CopyIdButton id={chosen.id} />
            </InfoLine>
          </dl>
        </Sheet>
      )}
    </>
  );
}

const receiptKindIcons = { PHOTO: 'eye', DOCUMENT: 'content' } as const satisfies Record<
  ReceiptRow['kind'],
  IconName
>;

/** Receipt METADATA: the endpoint returns no image and no amount, so neither is suggested. */
export function DigitalReceiptRecordsPage({
  denied,
  mayViewPayments,
}: {
  readonly denied: boolean;
  readonly mayViewPayments: boolean;
}) {
  return (
    <DigitalFinancialPage
      title="web.digital_receipts"
      empty={t('web.digital_receipt_empty')}
      denied={denied}
      load={fetchDigitalReceipts}
      {...(mayViewPayments ? { sibling: paymentsLink } : {})}
      columns={[
        'web.digital_payment_receipt_kind',
        'web.digital_payment_id',
        'web.digital_payment_recorded_at',
      ]}
      cells={(row) => [
        <RecordMark
          icon={receiptKindIcons[row.kind]}
          kind={row.kind}
          name={t(PAYMENT_RECEIPT_KIND_LABELS[row.kind])}
          id={row.id}
        />,
        <CopyIdButton id={row.paymentId} />,
        <bdi dir="ltr">{formatTimestamp(row.createdAt)}</bdi>,
      ]}
    />
  );
}

interface Sibling {
  readonly href: string;
  readonly label: WebKey;
  readonly icon: IconName;
}
const receiptsLink: Sibling = {
  href: '/virtual-services/payment-receipts',
  label: 'web.digital_receipts',
  icon: 'content',
};
const paymentsLink: Sibling = {
  href: '/virtual-services/payments',
  label: 'web.digital_payments',
  icon: 'payments',
};

function RecordMark({
  icon,
  kind,
  name,
  id,
}: {
  readonly icon: IconName;
  readonly kind?: ReceiptRow['kind'];
  readonly name: string;
  readonly id: string;
}) {
  return (
    <span className="ld-main">
      <span className={kind === undefined ? 'ld-ico' : `ld-ico ${kind}`} aria-hidden="true">
        <Icon name={icon} size={18} />
      </span>
      <b>{name}</b>
      <CopyIdButton id={id} />
    </span>
  );
}

function InfoLine({ label, children }: { readonly label: WebKey; readonly children: ReactNode }) {
  return (
    <div>
      <dt>{t(label)}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function OrderLink({ id }: { readonly id: string }) {
  return (
    <a href={`/virtual-services/orders/${encodeURIComponent(id)}`} onClick={useLinkHandler()}>
      {t('web.digital_payment_open_order')}
    </a>
  );
}

function DigitalFinancialPage<Row extends { readonly id: string }>({
  title,
  empty,
  denied,
  load,
  sibling,
  columns,
  cells,
}: {
  readonly sibling?: Sibling;
  readonly title: WebKey;
  readonly empty: string;
  readonly denied: boolean;
  readonly load: (cursor: string | null) => Promise<{ items: Row[]; nextCursor: string | null }>;
  readonly columns: readonly WebKey[];
  readonly cells: (row: Row) => readonly ReactNode[];
}) {
  const [history, setHistory] = useState<string[]>([]);
  const cursor = history.at(-1) ?? null;
  const result = useQuery({
    queryKey: ['digital-financial', title, cursor],
    queryFn: () => load(cursor),
    enabled: !denied,
  });
  const next = result.data?.nextCursor ?? null;
  const follow = useLinkHandler();
  return (
    <>
      <PageHead
        title={t(title)}
        {...(sibling === undefined
          ? {}
          : {
              actions: (
                <a className="btn" href={sibling.href} onClick={follow}>
                  <Icon name={sibling.icon} size={15} />
                  {t(sibling.label)}
                </a>
              ),
            })}
      />
      <StateSwitch
        query={result}
        denied={denied}
        isEmpty={result.data?.items.length === 0}
        empty={<Empty title={empty} />}
      >
        {result.data !== undefined && (
          <Card className="dg-card ld-card" tight>
            <DataTable<Row>
              caption={t(title)}
              rows={result.data.items}
              rowKey={(row) => row.id}
              columns={columns.map((column, index) => ({
                key: column,
                header: t(column),
                render: (row) => cells(row)[index],
              }))}
            />
          </Card>
        )}
      </StateSwitch>
      {mayRequest(result, denied) && (history.length > 0 || next !== null) && (
        <div className="form-actions">
          <Button
            variant="default"
            disabled={history.length === 0}
            onClick={() => setHistory(history.slice(0, -1))}
          >
            {t('web.digital_payment_previous_page')}
          </Button>
          <Button
            variant="default"
            disabled={next === null}
            onClick={() => {
              if (next !== null) setHistory([...history, next]);
            }}
          >
            {t('web.digital_payment_next_page')}
          </Button>
        </div>
      )}
    </>
  );
}
