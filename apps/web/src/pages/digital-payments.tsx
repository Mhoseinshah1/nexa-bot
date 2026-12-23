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
import { formatMoneyText, formatTimestamp } from '../format';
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
import { CopyIdButton } from '../ui/record-ref';
import { useUnsavedChanges } from '../ui/unsaved';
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
          <Card>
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
          {selected !== undefined &&
            (mayEdit ? (
              <DigitalSettingsEditor
                key={selected.provider}
                route={selected}
                onCancel={() => setEditing(null)}
                onSaved={(changed) => {
                  setEditing(null);
                  setSaved(changed);
                }}
              />
            ) : (
              <DigitalSettingsDetails route={selected} onClose={() => setEditing(null)} />
            ))}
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
      <DataTable<DigitalRouteStatus>
        caption={t('web.digital_payment_settings')}
        rows={routes}
        rowKey={(route) => route.provider}
        columns={[
          {
            key: 'provider',
            header: t('web.digital_payment_provider'),
            render: (route) => providerName(route.provider),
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
                <Badge tone={route.enabled ? 'ok' : 'neutral'}>
                  {t(rolloutLabels[rolloutOf(route)])}
                </Badge>
                {route.needsCorrection && <p>{t('web.digital_payment_needs_correction')}</p>}
              </>
            ),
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
                <>
                  {mayEdit && (
                    <Button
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
                    variant="default"
                    aria-label={`${t(mayEdit ? 'web.digital_payment_settings_edit' : 'web.digital_payment_details')} ${name}`}
                    disabled={editing || isPending}
                    onClick={() => edit(route.provider)}
                  >
                    {t(mayEdit ? 'web.digital_payment_edit' : 'web.digital_payment_details')}
                  </Button>
                </>
              );
            },
          },
        ]}
      />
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
    <Card title={`${t('web.digital_payment_details')} · ${providerName(route.provider)}`}>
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
          <dd>
            {t(
              route.latePaymentPolicy === 'NATIVE_REFUND'
                ? 'web.digital_payment_late_refund'
                : 'web.digital_payment_late_review',
            )}
          </dd>
        </dl>
      )}
      <Button onClick={onClose}>{t('web.digital_payment_close')}</Button>
    </Card>
  );
}

function DigitalSettingsEditor({
  route,
  onCancel,
  onSaved,
}: {
  readonly route: DigitalRouteStatus;
  readonly onCancel: () => void;
  readonly onSaved: (changed: boolean) => void;
}) {
  const [dirty, setDirty] = useState(false);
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
    <Card title={`${t('web.digital_payment_settings_edit')} · ${providerName(route.provider)}`}>
      <form className="gateways-form" onChange={() => setDirty(true)} onSubmit={submit}>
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
          <Button type="submit" disabled={save.isPending}>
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

export function DigitalPaymentRecordsPage({ denied }: { readonly denied: boolean }) {
  return (
    <DigitalFinancialPage
      title="web.digital_payments"
      empty={t('web.digital_payment_empty')}
      denied={denied}
      load={fetchDigitalPayments}
      columns={[
        'web.digital_payment_id',
        'web.digital_payment_order',
        'web.digital_payment_provider',
        'web.digital_payment_amount',
        'web.digital_payment_state',
        'web.digital_payment_recorded_at',
      ]}
      cells={(row) => [
        <CopyIdButton id={row.id} />,
        <CopyIdButton id={row.orderId} />,
        row.provider === null ? t(PAYMENT_METHOD_LABELS[row.method]) : providerName(row.provider),
        formatMoneyText(row.amount),
        t(PAYMENT_STATE_LABELS[row.state]),
        formatTimestamp(row.createdAt),
      ]}
    />
  );
}

export function DigitalReceiptRecordsPage({ denied }: { readonly denied: boolean }) {
  return (
    <DigitalFinancialPage
      title="web.digital_receipts"
      empty={t('web.digital_receipt_empty')}
      denied={denied}
      load={fetchDigitalReceipts}
      columns={[
        'web.digital_payment_receipt_id',
        'web.digital_payment_id',
        'web.digital_payment_receipt_kind',
        'web.digital_payment_recorded_at',
      ]}
      cells={(row) => [
        <CopyIdButton id={row.id} />,
        <CopyIdButton id={row.paymentId} />,
        t(PAYMENT_RECEIPT_KIND_LABELS[row.kind]),
        formatTimestamp(row.createdAt),
      ]}
    />
  );
}

function DigitalFinancialPage<Row extends { readonly id: string }>({
  title,
  empty,
  denied,
  load,
  columns,
  cells,
}: {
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
  return (
    <>
      <PageHead title={t(title)} />
      <StateSwitch
        query={result}
        denied={denied}
        isEmpty={result.data?.items.length === 0}
        empty={<Empty title={empty} />}
      >
        {result.data !== undefined && (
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
