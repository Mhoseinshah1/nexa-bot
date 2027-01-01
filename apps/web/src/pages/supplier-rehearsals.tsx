import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CURRENCY_CODES,
  SUPPLIER_SIMULATION_SCENARIOS,
  type CurrencyCode,
  type SupplierRehearsalCommand,
  type SupplierRehearsalPage,
} from '@nexa/contracts';
import {
  type fetchDigitalSuppliers,
  fetchSupplierRehearsals,
  saveSupplierRehearsal,
} from '../api/client';
import { currencyLabel, formatMoneyText, formatTimestamp, formatNumber } from '../format';
import { t } from '../i18n/web.fa';
import { useSubmissionKey } from '../submission-key';
import { latinDigits } from '../ui/jalali';
import {
  Banner,
  Button,
  Card,
  Checkbox,
  ErrorRef,
  Field,
  Input,
  Select,
  StateSwitch,
} from '../ui/kit';
import { useConfirmedClose, useUnsavedChanges } from '../ui/unsaved';
import { messageFor } from './settings';
import { scenarioLabels, resultLabels } from './supplier-labels';

type Catalog = Awaited<ReturnType<typeof fetchDigitalSuppliers>>;
type Policy = SupplierRehearsalPage['policies'][number];
type Draft<T> = T extends unknown ? Omit<T, 'idempotencyKey'> : never;
type IntentAction = Extract<SupplierRehearsalCommand, { intentId: string }>['action'];
const states = {
  ...resultLabels,
  RESERVED: 'web.rehearsal_reserved',
  STOPPED: 'web.rehearsal_stopped',
  LIMIT_REACHED: 'web.rehearsal_limit',
  MANUAL_ACCEPTED: 'web.rehearsal_accepted',
} as const;
const actions = {
  INQUIRE: 'web.supplier_mock_check',
  CANCEL: 'web.supplier_mock_cancel',
  REFUND: 'web.supplier_mock_refund',
  ACCEPT_MANUAL: 'web.rehearsal_accept',
} as const;
function available(state: keyof typeof states): IntentAction[] {
  switch (state) {
    case 'UNKNOWN':
      return ['INQUIRE'];
    case 'DELIVERY_PENDING':
      return ['INQUIRE', 'CANCEL'];
    case 'DELIVERED':
      return ['REFUND'];
    case 'MANUAL_REVIEW':
      return ['ACCEPT_MANUAL'];
    default:
      return [];
  }
}
const positive = /^[1-9][0-9]{0,17}$/u;

export function SupplierRehearsals({ catalog }: { readonly catalog: Catalog }) {
  const [open, setOpen] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const [currency, setCurrency] = useState<CurrencyCode>('IRT');
  const [editing, setEditing] = useState<{ policy: Policy | undefined; catalog: Catalog } | null>(
    null,
  );
  const page = useQuery({
    queryKey: ['supplier-rehearsals', history.at(-1)],
    queryFn: () => fetchSupplierRehearsals(history.at(-1)),
    enabled: open,
  });
  const client = useQueryClient();
  const key = useSubmissionKey();
  const save = useMutation({
    mutationFn: (command: Draft<SupplierRehearsalCommand>) =>
      saveSupplierRehearsal({ ...command, idempotencyKey: key.current(command) }),
    onSuccess: async () => {
      key.settle();
      setEditing(null);
      await client.invalidateQueries({ queryKey: ['supplier-rehearsals'] });
    },
    onError: (error) => key.settleOn(error),
  });
  if (!open) return <Button onClick={() => setOpen(true)}>{t('web.rehearsal_open')}</Button>;
  const policy = page.data?.policies.find((p) => p.currency === currency);
  const next = page.data?.nextCursor;
  const busy = save.isPending || editing !== null;
  return (
    <Card title={t('web.rehearsal_open')}>
      <p>{t('web.rehearsal_explain')}</p>
      <StateSwitch query={page}>
        {page.data && (
          <>
            <Field label={t('web.supplier_currency')} htmlFor="rehearsal-currency">
              <Select
                id="rehearsal-currency"
                disabled={busy}
                value={currency}
                onChange={(e) => setCurrency(e.target.value as CurrencyCode)}
              >
                {CURRENCY_CODES.map((c) => (
                  <option key={c} value={c}>
                    {currencyLabel(c)} ·{' '}
                    {t(
                      page.data?.policies.find((p) => p.currency === c)?.enabled
                        ? 'web.supplier_enabled'
                        : 'web.supplier_disabled',
                    )}
                  </option>
                ))}
              </Select>
            </Field>
            {policy && (
              <p>
                {formatTimestamp(policy.effectiveAt)} · {t(scenarioLabels[policy.scenario])} ·{' '}
                {t('web.rehearsal_committed')}{' '}
                {formatMoneyText({ amountMinor: policy.committedMinor, currency })} /{' '}
                {formatMoneyText({ amountMinor: policy.budgetMinor, currency })}
              </p>
            )}
            {editing ? (
              <EditPolicy
                {...editing}
                currency={currency}
                pending={save.isPending}
                submit={save.mutate}
                close={() => setEditing(null)}
              />
            ) : (
              <>
                <Button disabled={busy} onClick={() => setEditing({ policy, catalog })}>
                  {t('web.supplier_edit')}
                </Button>
                {policy?.enabled && (
                  <Button
                    disabled={busy}
                    onClick={() =>
                      save.mutate({
                        action: 'DISABLE',
                        currency,
                        expectedRevision: policy.revision,
                      })
                    }
                  >
                    {t('web.rehearsal_stop')}
                  </Button>
                )}
              </>
            )}
            {save.isError && (
              <Banner tone="danger">
                {messageFor(save.error)} <ErrorRef error={save.error} />
              </Banner>
            )}
            <h3>{t('web.rehearsal_results')}</h3>
            <Button disabled={busy || page.isFetching} onClick={() => void page.refetch()}>
              {t('web.rehearsal_refresh')}
            </Button>
            {page.data.items.map((row) => (
              <div key={row.intentId}>
                <p>
                  {formatTimestamp(row.createdAt)} ·{' '}
                  {t(row.hybrid ? 'web.rehearsal_hybrid' : 'web.rehearsal_auto')} ·{' '}
                  <bdi>
                    {row.supplierName} · {row.sku}
                  </bdi>{' '}
                  × {formatNumber(row.quantity)} ·{' '}
                  {formatMoneyText({ amountMinor: row.totalMinor, currency: row.currency })} ·{' '}
                  {t(states[row.state])}
                </p>
                <bdi>{row.intentId}</bdi>
                {available(row.state).map((action) => (
                  <Button
                    key={action}
                    disabled={busy}
                    onClick={() => save.mutate({ action, intentId: row.intentId })}
                  >
                    {t(actions[action])}
                  </Button>
                ))}
              </div>
            ))}
            {history.length > 0 && (
              <Button disabled={busy} onClick={() => setHistory(history.slice(0, -1))}>
                {t('web.digital_payment_previous_page')}
              </Button>
            )}
            {next && (
              <Button disabled={busy} onClick={() => setHistory([...history, next])}>
                {t('web.digital_payment_next_page')}
              </Button>
            )}
          </>
        )}
      </StateSwitch>
    </Card>
  );
}

function EditPolicy({
  catalog,
  policy,
  currency,
  pending,
  submit,
  close,
}: {
  readonly catalog: Catalog;
  readonly policy: Policy | undefined;
  readonly currency: CurrencyCode;
  readonly pending: boolean;
  readonly submit: (command: Draft<SupplierRehearsalCommand>) => void;
  readonly close: () => void;
}) {
  const eligible = catalog.mappings.filter(
    (m) =>
      m.currency === currency &&
      m.enabled &&
      m.available === true &&
      m.maxTotalMinor !== null &&
      m.maxTotalMinor !== '0' &&
      catalog.suppliers.some((s) => s.id === m.supplierId && s.enabled),
  );
  const [prices, setPrices] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      eligible.map((m) => [
        m.id,
        policy?.offers.find(
          (o) =>
            o.mappingId === m.id &&
            o.supplierId === m.supplierId &&
            o.sku === m.sku &&
            o.variantId === m.variantId,
        )?.unitMinor ?? '',
      ]),
    ),
  );
  const [budgetMinor, setBudget] = useState(policy?.budgetMinor ?? '');
  const [manualFallback, setFallback] = useState(policy?.manualFallback ?? false);
  const [scenario, setScenario] = useState<Policy['scenario']>(policy?.scenario ?? 'SUCCESS');
  const [dirty, setDirty] = useState(false);
  useUnsavedChanges(dirty);
  const { requestClose, dialog } = useConfirmedClose(dirty, close);
  const selected = eligible.filter((m) => prices[m.id]);
  const valid =
    positive.test(budgetMinor) &&
    BigInt(budgetMinor) >= BigInt(policy?.committedMinor ?? '0') &&
    selected.length > 0 &&
    selected.length <= 100 &&
    selected.every(
      (m) => positive.test(prices[m.id]!) && BigInt(prices[m.id]!) <= BigInt(m.maxTotalMinor!),
    );
  const offers = selected.map(({ id, supplierId, variantId, sku }) => ({
    mappingId: id,
    supplierId,
    variantId,
    sku,
    unitMinor: prices[id]!,
  }));
  return (
    <>
      <p>{t(eligible.length ? 'web.rehearsal_prices' : 'web.rehearsal_empty')}</p>
      <Field label={t('web.rehearsal_budget')} htmlFor="rehearsal-budget">
        <Input
          id="rehearsal-budget"
          inputMode="numeric"
          dir="ltr"
          maxLength={18}
          disabled={pending}
          value={budgetMinor}
          onChange={(e) => {
            setBudget(latinDigits(e.target.value));
            setDirty(true);
          }}
        />
      </Field>
      {eligible.map((m) => (
        <Field
          key={m.id}
          label={
            t('web.rehearsal_price') +
            ' · ' +
            (catalog.suppliers.find((s) => s.id === m.supplierId)?.name ?? '') +
            ' · ' +
            m.sku +
            ' · ' +
            t('web.supplier_variant') +
            ' ' +
            m.variantId
          }
          htmlFor={'offer-' + m.id}
        >
          <Input
            id={'offer-' + m.id}
            inputMode="numeric"
            dir="ltr"
            maxLength={18}
            value={prices[m.id] ?? ''}
            disabled={pending}
            onChange={(e) => {
              setPrices({ ...prices, [m.id]: latinDigits(e.target.value) });
              setDirty(true);
            }}
          />
        </Field>
      ))}
      <Field label={t('web.supplier_mock')} htmlFor="rehearsal-scenario">
        <Select
          id="rehearsal-scenario"
          disabled={pending}
          value={scenario}
          onChange={(e) => {
            setScenario(e.target.value as Policy['scenario']);
            setDirty(true);
          }}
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
        disabled={pending}
        onChange={(value) => {
          setFallback(value);
          setDirty(true);
        }}
      />
      {dirty && !valid && <p>{t('web.rehearsal_invalid')}</p>}
      <Button
        disabled={pending || !valid || (!dirty && policy?.enabled !== false)}
        onClick={() =>
          submit({
            action: 'ENABLE',
            expectedRevision: policy?.revision ?? null,
            currency,
            budgetMinor,
            offers,
            scenario,
            manualFallback,
          })
        }
      >
        {t('web.rehearsal_enable')}
      </Button>
      <Button disabled={pending} onClick={requestClose}>
        {t('web.digital_payment_cancel')}
      </Button>
      {dialog}
    </>
  );
}
