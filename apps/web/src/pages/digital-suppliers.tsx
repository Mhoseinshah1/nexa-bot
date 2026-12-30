import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CURRENCY_CODES,
  SUPPLIER_SIMULATION_SCENARIOS,
  type DigitalSupplierSimulation,
  digitalVariantSchema,
  type DigitalSupplierCommand,
  type DigitalSupplierPurchasePage,
} from '@nexa/contracts';
import {
  fetchDigitalCatalog,
  fetchDigitalSuppliers,
  fetchSupplierPurchases,
  reconcileSupplierPurchase,
  saveDigitalSupplier,
  simulateSupplierPurchase,
} from '../api/client';
import { currencyLabel, formatMoneyText, formatTimestamp } from '../format';
import { t } from '../i18n/web.fa';
import { useSubmissionKey, type SubmissionKey } from '../submission-key';
import { latinDigits } from '../ui/jalali';
import {
  Banner,
  Button,
  Card,
  Checkbox,
  Disclosure,
  ErrorRef,
  Field,
  Input,
  PageHead,
  PermissionDeniedState,
  Select,
  StateSwitch,
} from '../ui/kit';
import { useConfirmedClose, useUnsavedChanges } from '../ui/unsaved';
import { messageFor } from './settings';
import { SupplierReportPanel } from './supplier-report';
import { DigLink } from './digital-parts';

type Catalog = Awaited<ReturnType<typeof fetchDigitalSuppliers>>;
type Supplier = Catalog['suppliers'][number];
type Mapping = Catalog['mappings'][number];
type Purchase = DigitalSupplierPurchasePage['items'][number];
type Command = DigitalSupplierCommand extends infer T
  ? T extends unknown
    ? Omit<T, 'idempotencyKey'>
    : never
  : never;
const minor = /^(0|[1-9][0-9]{0,17})$/u;
function Failure({ error }: { readonly error: unknown }) {
  return (
    <Banner tone="danger">
      {messageFor(error)} <ErrorRef error={error} />
    </Banner>
  );
}

export function DigitalSuppliersPage({
  denied,
  mayEdit,
  mayExport,
  mayEditCosts = false,
  mayReconcile,
  mayManage,
  mayViewCatalog,
  mayViewOrders,
}: {
  readonly denied: boolean;
  readonly mayEdit: boolean;
  readonly mayExport?: boolean;
  readonly mayEditCosts?: boolean;
  readonly mayReconcile: boolean;
  readonly mayManage: boolean;
  readonly mayViewCatalog: boolean;
  readonly mayViewOrders: boolean;
}) {
  const supplierKey = useSubmissionKey();
  const mappingKey = useSubmissionKey();
  const [status, setStatus] = useState('');
  const [history, setHistory] = useState<string[]>([]);
  const [supplier, setSupplier] = useState<Supplier | 'new' | null>(null);
  const [mapping, setMapping] = useState<Mapping | 'new' | null>(null);
  const catalog = useQuery({
    queryKey: ['digital-suppliers'],
    queryFn: fetchDigitalSuppliers,
    enabled: !denied,
  });
  const purchases = useQuery({
    queryKey: ['supplier-purchases', status, history.at(-1)],
    queryFn: () => fetchSupplierPurchases(status || null, history.at(-1) ?? null),
    enabled: !denied,
  });
  if (denied) return <PermissionDeniedState />;
  return (
    <>
      <PageHead title={t('web.supplier_title')} />
      <StateSwitch query={catalog}>
        {catalog.data !== undefined && (
          <>
            <Card title={t('web.supplier_registry')}>
              {catalog.data.suppliers.map((item) => (
                <p key={item.id}>
                  {item.name} · {t(item.enabled ? 'web.supplier_enabled' : 'web.supplier_disabled')}{' '}
                  {mayEdit && (
                    <Button
                      size="sm"
                      disabled={supplier !== null}
                      onClick={() => setSupplier(item)}
                    >
                      {t('web.supplier_edit')}
                    </Button>
                  )}
                </p>
              ))}
              {mayEdit && (
                <Button disabled={supplier !== null} onClick={() => setSupplier('new')}>
                  {t('web.supplier_add')}
                </Button>
              )}
              {supplier !== null && (
                <SupplierForm
                  key={supplier === 'new' ? 'new' : supplier.id}
                  value={supplier}
                  submission={supplierKey}
                  close={() => setSupplier(null)}
                />
              )}
            </Card>
            <Card title={t('web.supplier_mappings')}>
              {catalog.data.mappings.map((item) => (
                <p key={item.id}>
                  {catalog.data?.suppliers.find((s) => s.id === item.supplierId)?.name ?? '—'} ·{' '}
                  {item.sku} · {item.currency} ·{' '}
                  {t(item.enabled ? 'web.supplier_enabled' : 'web.supplier_disabled')}{' '}
                  {mayEdit && (
                    <Button size="sm" disabled={mapping !== null} onClick={() => setMapping(item)}>
                      {t('web.supplier_edit')}
                    </Button>
                  )}
                </p>
              ))}
              {mayEdit && (
                <Button disabled={mapping !== null} onClick={() => setMapping('new')}>
                  {t('web.supplier_mapping_add')}
                </Button>
              )}
              {mapping !== null && (
                <MappingForm
                  key={mapping === 'new' ? 'new' : mapping.id}
                  value={mapping}
                  submission={mappingKey}
                  suppliers={catalog.data.suppliers}
                  mayViewCatalog={mayViewCatalog}
                  close={() => setMapping(null)}
                />
              )}
            </Card>
          </>
        )}
      </StateSwitch>
      <SupplierReportPanel
        mayReview={mayReconcile}
        mayExport={mayExport === true}
        mayViewOrders={mayViewOrders}
      />
      <Card title={t('web.supplier_purchases')}>
        <Field label={t('web.status')} htmlFor="supplier-status">
          <Select
            id="supplier-status"
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setHistory([]);
            }}
          >
            <option value="">{t('web.all')}</option>
            {(['COMMITTED', 'UNCERTAIN', 'EXECUTED', 'NOT_EXECUTED'] as const).map((s) => (
              <option key={s} value={s}>
                {t(STATUS[s])}
              </option>
            ))}
          </Select>
        </Field>
        <StateSwitch query={purchases}>
          {purchases.data !== undefined && (
            <>
              {purchases.data.items.map((row) => (
                <PurchaseRow
                  key={row.intentId}
                  row={row}
                  mayReconcile={mayReconcile}
                  mayEditCosts={mayEditCosts}
                  mayManage={mayManage}
                  mayViewOrders={mayViewOrders}
                />
              ))}
              <div className="form-actions">
                <Button
                  disabled={history.length === 0}
                  onClick={() => setHistory(history.slice(0, -1))}
                >
                  {t('web.digital_payment_previous_page')}
                </Button>
                <Button
                  disabled={purchases.data.nextCursor === null}
                  onClick={() => {
                    if (purchases.data?.nextCursor)
                      setHistory([...history, purchases.data.nextCursor]);
                  }}
                >
                  {t('web.digital_payment_next_page')}
                </Button>
              </div>
            </>
          )}
        </StateSwitch>
      </Card>
    </>
  );
}
const STATUS = {
  COMMITTED: 'web.supplier_committed',
  UNCERTAIN: 'web.supplier_uncertain',
  EXECUTED: 'web.supplier_executed',
  NOT_EXECUTED: 'web.supplier_not_executed',
} as const;
function useSave(close: () => void, key: SubmissionKey) {
  const client = useQueryClient();
  const mutation = useMutation({
    mutationFn: (command: Command) =>
      saveDigitalSupplier({
        ...command,
        idempotencyKey: key.current(command),
      } as DigitalSupplierCommand),
    onSuccess: async () => {
      key.settle();
      await client.invalidateQueries({ queryKey: ['digital-suppliers'] });
      close();
    },
    onError: (error) => key.settleOn(error),
  });
  return mutation;
}
function SupplierForm({
  value,
  submission,
  close,
}: {
  readonly value: Supplier | 'new';
  readonly submission: SubmissionKey;
  readonly close: () => void;
}) {
  const [name, setName] = useState(value === 'new' ? '' : value.name);
  const [enabled, setEnabled] = useState(value === 'new' || value.enabled);
  const [dirty, setDirty] = useState(false);
  useUnsavedChanges(dirty);
  const save = useSave(() => {
    setDirty(false);
    close();
  }, submission);
  const { requestClose, dialog } = useConfirmedClose(dirty, close);
  return (
    <>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate(
            value === 'new'
              ? { action: 'CREATE_SUPPLIER', name: name.trim(), enabled }
              : { action: 'UPDATE_SUPPLIER', id: value.id, name: name.trim(), enabled },
          );
        }}
      >
        <Field label={t('web.supplier_name')} htmlFor="supplier-name">
          <Input
            id="supplier-name"
            maxLength={120}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setDirty(true);
            }}
          />
        </Field>
        <Checkbox
          label={t('web.supplier_enabled')}
          checked={enabled}
          onChange={(v) => {
            setEnabled(v);
            setDirty(true);
          }}
        />
        {save.isError && <Failure error={save.error} />}
        <Button type="submit" disabled={save.isPending || !name.trim()}>
          {t('web.supplier_save')}
        </Button>{' '}
        <Button onClick={requestClose}>{t('web.supplier_cancel')}</Button>
      </form>
      {dialog}
    </>
  );
}
function MappingForm({
  value,
  submission,
  suppliers,
  mayViewCatalog,
  close,
}: {
  readonly value: Mapping | 'new';
  readonly submission: SubmissionKey;
  readonly suppliers: Supplier[];
  readonly mayViewCatalog: boolean;
  readonly close: () => void;
}) {
  const [supplierId, setSupplierId] = useState(value === 'new' ? '' : value.supplierId);
  const [variantId, setVariantId] = useState(value === 'new' ? '' : value.variantId);
  const [sku, setSku] = useState(value === 'new' ? '' : value.sku);
  const [currency, setCurrency] = useState<Mapping['currency']>(
    value === 'new' ? 'IRT' : value.currency,
  );
  const [quantity, setQuantity] = useState(value === 'new' ? '1' : String(value.maxQuantity));
  const [available, setAvailable] = useState(value === 'new' || value.available !== false);
  const [priority, setPriority] = useState(value === 'new' ? '100' : String(value.priority ?? 100));
  const [cap, setCap] = useState(value === 'new' ? '' : (value.maxTotalMinor ?? ''));
  const [enabled, setEnabled] = useState(value === 'new' || value.enabled);
  const [dirty, setDirty] = useState(false);
  const [pages, setPages] = useState<string[]>([]);
  useUnsavedChanges(dirty);
  const variants = useQuery({
    queryKey: ['supplier-variants', pages.at(-1)],
    queryFn: () => fetchDigitalCatalog('variants', pages.at(-1) ?? null),
    enabled: mayViewCatalog,
  });
  const save = useSave(() => {
    setDirty(false);
    close();
  }, submission);
  const { requestClose, dialog } = useConfirmedClose(dirty, close);
  const draft = {
    supplierId,
    variantId,
    sku: sku.trim(),
    currency,
    maxQuantity: Number(quantity),
    priority: Number(priority),
    available,
    maxTotalMinor: cap === '' ? null : cap,
    enabled,
  };
  const valid =
    supplierId !== '' &&
    variantId !== '' &&
    sku.trim() !== '' &&
    /^[1-9][0-9]*$/u.test(quantity) &&
    Number(quantity) <= 100000 &&
    /^[1-9][0-9]{0,3}$/u.test(priority) &&
    (cap === '' || minor.test(cap));
  return (
    <>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (valid)
            save.mutate(
              value === 'new'
                ? { action: 'CREATE_MAPPING', ...draft }
                : { action: 'UPDATE_MAPPING', id: value.id, ...draft },
            );
        }}
        onChange={() => setDirty(true)}
      >
        <Field label={t('web.supplier_name')} htmlFor="mapping-supplier">
          <Select
            id="mapping-supplier"
            value={supplierId}
            onChange={(e) => setSupplierId(e.target.value)}
          >
            <option value="">—</option>
            {suppliers.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t('web.supplier_variant')} htmlFor="mapping-variant">
          <Input
            id="mapping-variant"
            dir="ltr"
            value={variantId}
            onChange={(e) => setVariantId(e.target.value)}
          />
        </Field>
        {mayViewCatalog && (
          <StateSwitch query={variants}>
            <Field label={t('web.supplier_variant_pick')} htmlFor="mapping-variant-pick">
              <Select
                id="mapping-variant-pick"
                value=""
                onChange={(e) => setVariantId(e.target.value)}
              >
                <option value="">—</option>
                {variants.data?.items.flatMap((item) => {
                  const parsed = digitalVariantSchema.safeParse(item);
                  return parsed.success
                    ? [
                        <option key={parsed.data.id} value={parsed.data.id}>
                          {parsed.data.titleFa}
                        </option>,
                      ]
                    : [];
                })}
              </Select>
            </Field>
            <Button disabled={pages.length === 0} onClick={() => setPages(pages.slice(0, -1))}>
              {t('web.digital_payment_previous_page')}
            </Button>{' '}
            <Button
              disabled={!variants.data?.next}
              onClick={() => {
                if (variants.data?.next) setPages([...pages, variants.data.next]);
              }}
            >
              {t('web.digital_payment_next_page')}
            </Button>
          </StateSwitch>
        )}
        <Field label={t('web.supplier_sku')} htmlFor="mapping-sku">
          <Input
            id="mapping-sku"
            maxLength={120}
            value={sku}
            onChange={(e) => setSku(e.target.value)}
          />
        </Field>
        <Field label={t('web.supplier_currency')} htmlFor="mapping-currency">
          <Select
            id="mapping-currency"
            value={currency}
            onChange={(e) => setCurrency(e.target.value as Mapping['currency'])}
          >
            {CURRENCY_CODES.map((c) => (
              <option key={c} value={c}>
                {currencyLabel(c)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t('web.supplier_max_quantity')} htmlFor="mapping-quantity">
          <Input
            id="mapping-quantity"
            dir="ltr"
            inputMode="numeric"
            value={quantity}
            onChange={(e) => setQuantity(latinDigits(e.target.value))}
          />
        </Field>
        <Field label={t('web.supplier_priority')} htmlFor="mapping-priority">
          <Input
            id="mapping-priority"
            dir="ltr"
            inputMode="numeric"
            value={priority}
            onChange={(e) => setPriority(latinDigits(e.target.value))}
          />
        </Field>
        <Checkbox
          label={t('web.supplier_available')}
          checked={available}
          onChange={(v) => {
            setAvailable(v);
            setDirty(true);
          }}
        />
        <Field label={t('web.supplier_cap_minor')} htmlFor="mapping-cap">
          <Input
            id="mapping-cap"
            dir="ltr"
            inputMode="numeric"
            value={cap}
            onChange={(e) => setCap(latinDigits(e.target.value))}
          />
        </Field>
        <Checkbox
          label={t('web.supplier_enabled')}
          checked={enabled}
          onChange={(v) => {
            setEnabled(v);
            setDirty(true);
          }}
        />
        {save.isError && <Failure error={save.error} />}
        <Button type="submit" disabled={save.isPending || !valid}>
          {t('web.supplier_save')}
        </Button>{' '}
        <Button onClick={requestClose}>{t('web.supplier_cancel')}</Button>
      </form>
      {dialog}
    </>
  );
}
function PurchaseRow({
  mayEditCosts,
  row,
  mayReconcile,
  mayManage,
  mayViewOrders,
}: {
  readonly mayEditCosts: boolean;
  readonly row: Purchase;
  readonly mayReconcile: boolean;
  readonly mayManage: boolean;
  readonly mayViewOrders: boolean;
}) {
  const [amount, setAmount] = useState('');
  const [reference, setReference] = useState('');
  const [dirty, setDirty] = useState(false);
  useUnsavedChanges(dirty);
  const key = useSubmissionKey();
  const client = useQueryClient();
  const save = useMutation({
    mutationFn: () => {
      const body = { actualTotalMinor: amount, reference: reference.trim() };
      return reconcileSupplierPurchase(row.intentId, {
        ...body,
        idempotencyKey: key.current({ intentId: row.intentId, ...body }),
      });
    },
    onSuccess: async () => {
      key.settle();
      setDirty(false);
      await Promise.all([
        client.invalidateQueries({ queryKey: ['supplier-report'] }),
        client.invalidateQueries({ queryKey: ['reports'] }),
        client.invalidateQueries({
          queryKey: row.orderId === null ? ['costs', 'order'] : ['costs', 'order', row.orderId],
          refetchType: row.orderId === null ? 'none' : 'active',
        }),
        client.invalidateQueries({ queryKey: ['supplier-purchases'] }),
      ]);
    },
    onError: (error) => key.settleOn(error),
  });
  return (
    <Card>
      <p>
        {row.supplierName} · {row.sku} · {t(STATUS[row.status])}
      </p>
      <p>
        {mayViewOrders && row.orderId !== null && (
          <>
            <DigLink to={`orders/${row.orderId}`}>{t('web.order_detail')}</DigLink> ·{' '}
          </>
        )}
        {formatTimestamp(row.createdAt)}
      </p>
      <p>
        {t('web.supplier_estimated')}:{' '}
        {formatMoneyText({ amountMinor: row.estimatedTotalMinor, currency: row.currency })}
      </p>
      {mayReconcile && mayManage && (row.status === 'COMMITTED' || row.simulation != null) && (
        <Simulation row={row} />
      )}
      {row.reconciliation !== null ? (
        <p>
          {t('web.supplier_original_cost')}:{' '}
          {formatMoneyText({
            amountMinor: row.reconciliation.actualTotalMinor,
            currency: row.currency,
          })}{' '}
          · {row.reconciliation.reference}
        </p>
      ) : (
        mayReconcile &&
        mayEditCosts &&
        (row.status === 'EXECUTED' || row.status === 'NOT_EXECUTED') && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (minor.test(amount) && reference.trim()) save.mutate();
            }}
          >
            <p>{t('web.supplier_cost_notice')}</p>
            <Field
              label={`${t('web.supplier_actual_minor')} (${row.currency})`}
              htmlFor={`actual-${row.intentId}`}
            >
              <Input
                id={`actual-${row.intentId}`}
                dir="ltr"
                inputMode="numeric"
                value={amount}
                onChange={(e) => {
                  setAmount(latinDigits(e.target.value));
                  setDirty(true);
                }}
              />
            </Field>
            <Field label={t('web.supplier_reference')} htmlFor={`reference-${row.intentId}`}>
              <Input
                id={`reference-${row.intentId}`}
                maxLength={120}
                value={reference}
                onChange={(e) => {
                  setReference(e.target.value);
                  setDirty(true);
                }}
              />
            </Field>
            {save.isError && <Failure error={save.error} />}
            <Button
              type="submit"
              disabled={save.isPending || !minor.test(amount) || !reference.trim()}
            >
              {t('web.supplier_record')}
            </Button>
          </form>
        )
      )}
    </Card>
  );
}

const scenarioLabels = {
  SUCCESS: 'web.supplier_mock_ok',
  TIMEOUT: 'web.supplier_mock_timeout',
  DELAYED: 'web.supplier_mock_delayed',
  REJECTION: 'web.supplier_mock_rejected',
  THROTTLED: 'web.supplier_mock_throttled',
} as const;
const resultLabels = {
  UNKNOWN: 'web.supplier_mock_unknown',
  DELIVERY_PENDING: 'web.supplier_mock_waiting',
  DELIVERED: 'web.supplier_mock_delivered',
  REJECTED: 'web.supplier_mock_rejected',
  MANUAL_REVIEW: 'web.supplier_mock_manual',
  REFUNDED: 'web.supplier_mock_refunded',
  CANCELLED: 'web.supplier_mock_cancelled',
  RATE_LIMITED: 'web.supplier_mock_throttled',
} as const;

function Simulation({ row }: { readonly row: Purchase }) {
  type Scenario = (typeof SUPPLIER_SIMULATION_SCENARIOS)[number];
  const [scenario, setScenario] = useState<Scenario>('SUCCESS');
  const [manualFallback, setManualFallback] = useState(false);
  const client = useQueryClient();
  const key = useSubmissionKey();
  const run = useMutation({
    mutationFn: (action: DigitalSupplierSimulation['action']) => {
      const body =
        action === 'START'
          ? ({ action, scenario, manualFallback } as const)
          : ({ action } as const);
      return simulateSupplierPurchase(row.intentId, {
        ...body,
        idempotencyKey: key.current({ intentId: row.intentId, ...body }),
      });
    },
    onSuccess: async () => {
      key.settle();
      await client.invalidateQueries({ queryKey: ['supplier-purchases'] });
    },
    onError: (error) => key.settleOn(error),
  });
  const state = row.simulation;
  return (
    <Disclosure
      summary={
        <>
          {t('web.supplier_mock')}
          {state && <> · {t(resultLabels[state])}</>}
        </>
      }
    >
      <p>{t('web.supplier_mock_note')}</p>
      {state == null && (
        <>
          <Field label={t('web.supplier_mock')} htmlFor={'mock-' + row.intentId}>
            <Select
              id={'mock-' + row.intentId}
              value={scenario}
              onChange={(e) => setScenario(e.target.value as Scenario)}
            >
              {SUPPLIER_SIMULATION_SCENARIOS.map((item) => (
                <option key={item} value={item}>
                  {t(scenarioLabels[item])}
                </option>
              ))}
            </Select>
          </Field>
          <Checkbox
            label={t('web.supplier_mock_fallback')}
            checked={manualFallback}
            onChange={setManualFallback}
          />
          <Button disabled={run.isPending} onClick={() => run.mutate('START')}>
            {t('web.supplier_mock')}
          </Button>
        </>
      )}
      {(state === 'UNKNOWN' || state === 'DELIVERY_PENDING') && (
        <Button disabled={run.isPending} onClick={() => run.mutate('INQUIRE')}>
          {t('web.supplier_mock_check')}
        </Button>
      )}
      {state === 'DELIVERY_PENDING' && (
        <Button disabled={run.isPending} onClick={() => run.mutate('CANCEL')}>
          {t('web.supplier_mock_cancel')}
        </Button>
      )}
      {state === 'DELIVERED' && (
        <Button disabled={run.isPending} onClick={() => run.mutate('REFUND')}>
          {t('web.supplier_mock_refund')}
        </Button>
      )}
      {run.isError && <Failure error={run.error} />}
    </Disclosure>
  );
}
