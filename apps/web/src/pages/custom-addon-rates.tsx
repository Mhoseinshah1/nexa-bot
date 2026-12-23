import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  SALES_CURRENCY_CODES,
  addonRateCeiling,
  type AddonRate,
  type AddonRateKind,
  type SalesCurrencyCode,
} from '@nexa/contracts';
import { fetchAddonRates, fetchPanels, fetchProducts, saveAddonRate } from '../api/client';
import { formatNumber } from '../format';
import { t, type WebKey } from '../i18n/web.fa';
import { useSubmissionKey } from '../submission-key';
import { Drawer } from '../ui/overlays';
import { useConfirmedClose } from '../ui/unsaved';
import { queryState } from '../view-state';
import {
  Badge,
  Banner,
  Button,
  Card,
  DataTable,
  Empty,
  Field,
  Money,
  RowActions,
  StateSwitch,
  ToggleRow,
  useToast,
  useUnsavedChanges,
  type Column,
} from '../ui/kit';
import { ErrorRef } from '../ui/technical-details';
import { DeleteCatalogItem } from '../ui/delete-catalog-item';
import { SaveBar } from './editor-layout';
import { everyPage } from './extra-devices';
import { messageFor } from './settings';

const CURRENCY_LABEL: Readonly<Record<SalesCurrencyCode, WebKey>> = {
  IRT: 'web.currency_irt',
  IRR: 'web.currency_irr',
};

/** Every figure starts empty and the rate starts off: nothing here suggests a price or a limit. */
const EMPTY = {
  title: '',
  active: false,
  panelId: '',
  productId: '',
  price: '',
  currency: 'IRT' as SalesCurrencyCode,
  min: '',
  max: '',
};
type Form = typeof EMPTY;

const formOf = (rate: AddonRate): Form => ({
  title: rate.title,
  active: rate.active,
  panelId: rate.panelId ?? '',
  productId: rate.productId ?? '',
  price: rate.unitPriceMinor,
  currency: rate.currency,
  min: String(rate.min),
  max: String(rate.max),
});

const whole = (raw: string): number | null =>
  /^[1-9][0-9]{0,8}$/u.test(raw.trim()) ? Number(raw.trim()) : null;

/**
 * W01: the price of one GB (or one day) and the amounts a customer may choose, for every panel and
 * product or for one. The packages above it are untouched. The server checks every rule again.
 */
export function CustomAddonRates({
  kind,
  denied,
  mayEdit,
  mayViewPanels,
}: {
  kind: AddonRateKind;
  denied: boolean;
  mayEdit: boolean;
  mayViewPanels: boolean;
}) {
  const queries = useQueryClient();
  const notify = useToast();
  const submission = useSubmissionKey();
  const rates = useQuery({
    queryKey: ['service-addon-rates'],
    queryFn: fetchAddonRates,
    enabled: !denied,
  });
  const [open, setOpen] = useState(false);
  // The names of the panels and products, read only when something on the screen needs them.
  const scoped =
    open || (rates.data?.rates ?? []).some((one) => one.panelId !== null || one.productId !== null);
  const panels = useQuery({
    queryKey: ['panels', 'extra-devices-scope'],
    queryFn: () =>
      everyPage(async (cursor) => {
        const page = await fetchPanels({ limit: 100, ...(cursor === null ? {} : { cursor }) });
        return { items: page.panels, nextCursor: page.nextCursor };
      }),
    enabled: scoped && !denied && mayViewPanels,
    retry: false,
  });
  const products = useQuery({
    queryKey: ['products', 'extra-devices-scope'],
    queryFn: () =>
      everyPage(async (cursor) => {
        const page = await fetchProducts({ limit: 100, ...(cursor === null ? {} : { cursor }) });
        return { items: page.products, nextCursor: page.nextCursor };
      }),
    enabled: scoped && !denied,
    retry: false,
  });

  const [editing, setEditing] = useState<AddonRate | null>(null);
  const [form, setForm] = useState<Form>(EMPTY);
  const dirty = JSON.stringify(form) !== JSON.stringify(editing === null ? EMPTY : formOf(editing));
  useUnsavedChanges(open && dirty);

  const start = (rate: AddonRate | null) => {
    setEditing(rate);
    setForm(rate === null ? EMPTY : formOf(rate));
    save.reset();
    setOpen(true);
  };
  const { requestClose, dialog } = useConfirmedClose(dirty, () => setOpen(false));

  const refresh = () => {
    void queries.invalidateQueries({ queryKey: ['service-addon-rates'] });
  };

  const min = whole(form.min);
  const max = whole(form.max);
  const priceValid = /^[1-9][0-9]{0,18}$/u.test(form.price.trim());
  const rangeValid = min !== null && max !== null && max >= min && max <= addonRateCeiling(kind);

  const save = useMutation({
    mutationFn: () => {
      const fields = {
        kind,
        title: form.title.trim(),
        active: form.active,
        panelId: form.panelId === '' ? null : form.panelId,
        productId: form.productId === '' ? null : form.productId,
        unitPriceMinor: form.price.trim(),
        currency: form.currency,
        min: min ?? 0,
        max: max ?? 0,
        current: editing === null ? null : { id: editing.id, version: editing.version },
      };
      return saveAddonRate({ ...fields, idempotencyKey: submission.current(fields) });
    },
    onSuccess: () => {
      submission.settle();
      notify({ tone: 'ok', message: t('web.addon_rate_saved') });
      setOpen(false);
      refresh();
    },
    onError: (error) => submission.settleOn(error),
  });

  /** On and off from the list. The version read makes a change made meanwhile a refusal. */
  const toggle = useMutation({
    mutationFn: ({ id, version, updatedAt: _updatedAt, step: _step, ...rate }: AddonRate) => {
      const fields = { ...rate, active: !rate.active, current: { id, version } };
      return saveAddonRate({ ...fields, idempotencyKey: submission.current(fields) });
    },
    onSuccess: () => {
      submission.settle();
      notify({ tone: 'ok', message: t('web.addon_rate_saved') });
      refresh();
    },
    onError: (error) => {
      submission.settleOn(error);
      notify({ tone: 'danger', message: messageFor(error), error });
      refresh();
    },
  });
  const busy = save.isPending || toggle.isPending;

  const unit = t(kind === 'TRAFFIC' ? 'web.unit_gib' : 'web.unit_days');
  const rows = (rates.data?.rates ?? []).filter((rate) => rate.kind === kind);
  const panelName = (id: string | null) =>
    id === null
      ? t('web.extra_devices_scope_all_panels')
      : (panels.data?.find((one) => one.id === id)?.name ?? id);
  const productName = (id: string | null) =>
    id === null
      ? t('web.extra_devices_scope_all_products')
      : (products.data?.find((one) => one.id === id)?.title ??
        (products.isSuccess ? t('web.addon_rate_scope_deleted') : id));

  const columns: readonly Column<AddonRate>[] = [
    {
      key: 'title',
      header: t('web.extra_devices_rate_title'),
      render: (rate) => <span className="strong">{rate.title}</span>,
    },
    {
      key: 'price',
      header: t(kind === 'TRAFFIC' ? 'web.addon_rate_price_gb' : 'web.addon_rate_price_day'),
      render: (rate) => (
        <Money value={{ amountMinor: rate.unitPriceMinor, currency: rate.currency }} />
      ),
    },
    {
      key: 'range',
      header: t('web.addon_rate_range'),
      render: (rate) =>
        t('web.addon_rate_range_value')
          .replace('{min}', formatNumber(rate.min))
          .replace('{max}', formatNumber(rate.max))
          .replace('{unit}', unit),
    },
    {
      key: 'scope',
      header: t('web.extra_devices_scope'),
      render: (rate) => (
        <span className="small">
          {panelName(rate.panelId)} / {productName(rate.productId)}
        </span>
      ),
    },
    {
      key: 'status',
      header: t('web.addon_rate_status'),
      render: (rate) => (
        <Badge tone={rate.active ? 'ok' : 'neutral'}>
          {t(rate.active ? 'web.addon_rate_on' : 'web.addon_rate_off')}
        </Badge>
      ),
    },
    {
      key: 'actions',
      header: '',
      render: (rate) =>
        mayEdit && (
          <RowActions>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => start(rate)}>
              {t('web.extra_devices_edit')}
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => toggle.mutate(rate)}>
              {t(rate.active ? 'web.extra_devices_disable' : 'web.extra_devices_enable')}
            </Button>
            <DeleteCatalogItem
              kind="rate"
              id={rate.id}
              title={rate.title}
              size="sm"
              disabled={busy}
              onDeleted={refresh}
            />
          </RowActions>
        ),
    },
  ];

  const text = (field: 'title' | 'price' | 'min' | 'max') => (
    <input
      id={`addon-rate-${field}`}
      value={form[field]}
      maxLength={field === 'title' ? 120 : 19}
      {...(field === 'title' ? {} : { dir: 'ltr', inputMode: 'numeric' as const })}
      onChange={(event) => setForm({ ...form, [field]: event.target.value })}
    />
  );

  return (
    <>
      <Card
        title={t('web.addon_rate_title')}
        actions={
          mayEdit && (
            <Button size="sm" icon="plus" onClick={() => start(null)}>
              {t('web.addon_rate_new')}
            </Button>
          )
        }
      >
        <p className="muted small">{t('web.addon_rate_hint')}</p>
        <StateSwitch
          query={rates}
          denied={denied}
          isEmpty={queryState(rates) === 'ready' && rows.length === 0}
          empty={<Empty title={t('web.addon_rate_empty')} />}
        >
          <DataTable
            stack="labelled"
            columns={columns}
            rows={rows}
            rowKey={(rate) => rate.id}
            caption={t('web.addon_rate_title')}
          />
        </StateSwitch>
      </Card>
      {mayEdit && (
        <Drawer
          open={open}
          onClose={requestClose}
          wide
          title={t(editing === null ? 'web.addon_rate_new' : 'web.addon_rate_edit')}
          foot={
            <SaveBar dirty={dirty}>
              <Button
                variant="primary"
                size="sm"
                icon="check"
                disabled={save.isPending || form.title.trim() === '' || !priceValid || !rangeValid}
                onClick={() => save.mutate()}
              >
                {t('web.extra_devices_save')}
              </Button>
            </SaveBar>
          }
        >
          <div className="form-grid">
            <Field label={t('web.extra_devices_rate_title')} htmlFor="addon-rate-title">
              {text('title')}
            </Field>
            <Field
              label={t(kind === 'TRAFFIC' ? 'web.addon_rate_price_gb' : 'web.addon_rate_price_day')}
              htmlFor="addon-rate-price"
            >
              {text('price')}
            </Field>
            <Field label={t('web.extra_devices_currency')} htmlFor="addon-rate-currency">
              <select
                id="addon-rate-currency"
                value={form.currency}
                onChange={(event) =>
                  setForm({ ...form, currency: event.target.value as SalesCurrencyCode })
                }
              >
                {SALES_CURRENCY_CODES.map((code) => (
                  <option key={code} value={code}>
                    {t(CURRENCY_LABEL[code])}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={`${t('web.addon_rate_min')} (${unit})`} htmlFor="addon-rate-min">
              {text('min')}
            </Field>
            <Field label={`${t('web.addon_rate_max')} (${unit})`} htmlFor="addon-rate-max">
              {text('max')}
            </Field>
            <Field
              label={t('web.extra_devices_scope_panel')}
              hint={t('web.addon_rate_scope_hint')}
              htmlFor="addon-rate-panel"
            >
              <select
                id="addon-rate-panel"
                value={form.panelId}
                onChange={(event) => setForm({ ...form, panelId: event.target.value })}
              >
                <option value="">{t('web.extra_devices_scope_all_panels')}</option>
                {(panels.data ?? []).map((one) => (
                  <option key={one.id} value={one.id}>
                    {one.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t('web.extra_devices_scope_product')} htmlFor="addon-rate-product">
              <select
                id="addon-rate-product"
                value={form.productId}
                onChange={(event) => setForm({ ...form, productId: event.target.value })}
              >
                <option value="">{t('web.extra_devices_scope_all_products')}</option>
                {(products.data ?? []).map((one) => (
                  <option key={one.id} value={one.id}>
                    {one.title}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <ToggleRow
            title={t('web.addon_rate_active')}
            description={t('web.addon_rate_active_hint')}
            checked={form.active}
            onChange={(active) => setForm({ ...form, active })}
          />
          {save.error !== null && (
            <Banner tone="danger">
              {messageFor(save.error)}
              <ErrorRef error={save.error} />
            </Banner>
          )}
        </Drawer>
      )}
      {dialog}
    </>
  );
}
