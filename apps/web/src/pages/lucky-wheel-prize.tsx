import { useId, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  LUCKY_WHEEL_PRIZE_KINDS,
  PRODUCT_PAGE_MAX,
  SALES_CURRENCY_CODES,
  UNLIMITED_DURATION_DAYS,
  UNLIMITED_TRAFFIC_BYTES,
  formatBasisPointsPercent,
  formatTrafficGb,
  luckyWheelPrizeSchema,
  parsePercentBasisPoints,
  parseTrafficGb,
  salesCurrencyCodeSchema,
  trafficBytesAfterEdit,
  type LuckyWheelPrize,
  type LuckyWheelPrizeKind,
  type SalesCurrencyCode,
} from '@nexa/contracts';
import { fetchProduct, fetchProducts } from '../api/client';
import { currencyLabel, formatTrafficGbText } from '../format';
import { useDebouncedValue } from '../global-search';
import { t, type WebKey } from '../i18n/web.fa';
import { latinDigits } from '../ui/jalali';
import { Banner, Button, Checkbox, Field, Input, KV, Num, Select, StateSwitch } from '../ui/kit';
import { productLabel } from '../ui/record-ref';
import { mayRequest, queryState } from '../view-state';
import { FormDialog } from './form-dialog';

export const WHEEL_PRIZE_LABELS: Record<LuckyWheelPrizeKind, WebKey> = {
  NONE: 'web.lucky_wheel_none',
  WALLET: 'web.lucky_wheel_wallet',
  VOLUME: 'web.lucky_wheel_volume',
  TIME: 'web.lucky_wheel_time',
  VOLUME_TIME: 'web.lucky_wheel_volume_time',
  INTRO_PLAN: 'web.lucky_wheel_intro_plan',
  SPECIAL_PLAN: 'web.lucky_wheel_special_plan',
  MONTHLY_PLAN: 'web.lucky_wheel_monthly_plan',
  POINTS: 'web.lucky_wheel_points',
};

const isPlan = (kind: LuckyWheelPrizeKind) =>
  kind === 'INTRO_PLAN' || kind === 'SPECIAL_PLAN' || kind === 'MONTHLY_PLAN';
const PLAN_SEARCH_DELAY_MS = 250;

function numberText(value: string): string {
  return latinDigits(value).replace(/\u066B/gu, '.');
}

function optionalText(value: number | undefined): string {
  return value === undefined ? '' : String(value);
}

function wholeNumber(value: string): number | undefined {
  return /^\d+$/u.test(value) ? Number(value) : undefined;
}

export function LuckyWheelPrizeEditor({
  row,
  currency = SALES_CURRENCY_CODES[0],
  mayViewProducts,
  onSave,
  onClose,
}: {
  row: LuckyWheelPrize | null;
  /** The shop's own, for a new amount. */
  currency?: SalesCurrencyCode | undefined;
  mayViewProducts: boolean;
  onSave: (row: LuckyWheelPrize) => void;
  onClose: () => void;
}) {
  const titleId = useId();
  const kindId = useId();
  const currencyId = useId();
  const formId = useId();
  const [values, setValues] = useState(() => {
    const limits = row === null || row.kind === 'NONE' ? undefined : row;
    const originalBytes = row !== null && 'volumeBytes' in row ? BigInt(row.volumeBytes) : null;
    return {
      kind: row?.kind ?? 'NONE',
      title: row?.title ?? '',
      chance: row === null ? '' : formatBasisPointsPercent(row.chanceBps),
      enabled: row?.enabled ?? true,
      amountMinor: row?.kind === 'WALLET' ? row.amountMinor : '',
      currency: row?.kind === 'WALLET' ? row.currency : currency,
      gib: originalBytes === null ? '' : formatTrafficGb(originalBytes),
      days: row !== null && 'days' in row ? String(row.days) : '',
      points: row?.kind === 'POINTS' ? String(row.points) : '',
      planId: row !== null && 'planId' in row ? row.planId : '',
      quota: optionalText(limits?.quota),
      dailyQuota: optionalText(limits?.dailyQuota),
      monthlyQuota: optionalText(limits?.monthlyQuota),
      worth:
        row !== null && 'accountingValue' in row ? (row.accountingValue?.amountMinor ?? '') : '',
      worthCurrency:
        (row !== null && 'accountingValue' in row ? row.accountingValue?.currency : undefined) ??
        currency,
    };
  });
  const [dirty, setDirty] = useState(false);
  const [invalid, setInvalid] = useState(false);

  function change(patch: Partial<typeof values>) {
    setValues((current) => ({ ...current, ...patch }));
    setDirty(true);
    setInvalid(false);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const submittedBytes = parseTrafficGb(values.gib);
    const volumeBytes =
      submittedBytes !== null && row !== null && 'volumeBytes' in row
        ? trafficBytesAfterEdit(BigInt(row.volumeBytes), submittedBytes)
        : submittedBytes;

    const prizeFields = {
      id: row?.id ?? crypto.randomUUID(),
      title: values.title.trim(),
      chanceBps: parsePercentBasisPoints(values.chance),
      enabled: values.enabled,
    };
    const traffic = { volumeBytes: volumeBytes?.toString() };
    const time = { days: wholeNumber(values.days) };
    const details = (() => {
      switch (values.kind) {
        case 'NONE':
          return {};
        case 'WALLET':
          return { amountMinor: values.amountMinor, currency: values.currency };
        case 'VOLUME':
          return traffic;
        case 'TIME':
          return time;
        case 'VOLUME_TIME':
          return { ...traffic, ...time };
        case 'POINTS':
          return { points: wholeNumber(values.points) };
        case 'INTRO_PLAN':
        case 'SPECIAL_PLAN':
        case 'MONTHLY_PLAN':
          return { planId: values.planId.trim(), quota: wholeNumber(values.quota) };
      }
    })();
    // Left empty is no limit and no stated value; anything else has to be a number.
    const optional = (name: string, text: string) =>
      text.trim() === '' ? {} : { [name]: wholeNumber(text.trim()) ?? Number.NaN };
    const economics =
      values.kind === 'NONE'
        ? {}
        : {
            ...(isPlan(values.kind) ? {} : optional('quota', values.quota)),
            ...optional('dailyQuota', values.dailyQuota),
            ...optional('monthlyQuota', values.monthlyQuota),
            ...(values.kind === 'WALLET' || values.worth.trim() === ''
              ? {}
              : {
                  accountingValue: {
                    amountMinor: values.worth.trim(),
                    currency: values.worthCurrency,
                  },
                }),
          };
    const parsed = luckyWheelPrizeSchema.safeParse({
      ...prizeFields,
      kind: values.kind,
      ...details,
      ...economics,
    });
    if (!parsed.success) {
      setInvalid(true);
      return;
    }
    onSave(parsed.data);
  }

  return (
    <FormDialog
      open
      title={t(row === null ? 'web.lucky_wheel_add' : 'web.lucky_wheel_edit')}
      dirty={dirty}
      onClose={onClose}
      foot={
        <Button type="submit" form={formId} variant="primary">
          {t('web.lucky_wheel_apply_row')}
        </Button>
      }
    >
      <form className="form-grid" id={formId} onSubmit={submit}>
        {invalid && (
          <div className="full">
            <Banner tone="danger">{t('web.lucky_wheel_invalid')}</Banner>
          </div>
        )}
        <Field label={t('web.lucky_wheel_row_title')} htmlFor={titleId} required>
          <Input
            id={titleId}
            required
            value={values.title}
            onChange={(event) => change({ title: event.target.value })}
          />
        </Field>
        <Field label={t('web.lucky_wheel_kind')} htmlFor={kindId}>
          <Select
            id={kindId}
            value={values.kind}
            onChange={(event) => {
              const kind = LUCKY_WHEEL_PRIZE_KINDS.find((kind) => kind === event.target.value);
              if (kind !== undefined) change({ kind });
            }}
          >
            {LUCKY_WHEEL_PRIZE_KINDS.map((kind) => (
              <option key={kind} value={kind}>
                {t(WHEEL_PRIZE_LABELS[kind])}
              </option>
            ))}
          </Select>
        </Field>
        <NumberField
          label={t('web.lucky_wheel_chance')}
          hint={t('web.lucky_wheel_chance_help')}
          mode="decimal"
          value={values.chance}
          onChange={(chance) => change({ chance })}
        />
        <Checkbox
          label={t('web.lucky_wheel_row_enabled')}
          checked={values.enabled}
          onChange={(enabled) => change({ enabled })}
        />
        {values.kind === 'WALLET' && (
          <>
            <NumberField
              label={t('web.lucky_wheel_wallet_amount')}
              value={values.amountMinor}
              onChange={(amountMinor) => change({ amountMinor })}
            />
            <Field label={t('web.lucky_wheel_wallet_currency')} htmlFor={currencyId}>
              <Select
                id={currencyId}
                value={values.currency}
                onChange={(event) =>
                  change({ currency: salesCurrencyCodeSchema.parse(event.target.value) })
                }
              >
                {SALES_CURRENCY_CODES.map((code) => (
                  <option key={code} value={code}>
                    {currencyLabel(code)}
                  </option>
                ))}
              </Select>
            </Field>
          </>
        )}
        {(values.kind === 'VOLUME' || values.kind === 'VOLUME_TIME') && (
          <NumberField
            label={t('web.lucky_wheel_volume_gib')}
            hint={t('web.lucky_wheel_service_required')}
            mode="decimal"
            value={values.gib}
            onChange={(gib) => change({ gib })}
          />
        )}
        {(values.kind === 'TIME' || values.kind === 'VOLUME_TIME') && (
          <NumberField
            label={t('web.lucky_wheel_days')}
            hint={values.kind === 'TIME' ? t('web.lucky_wheel_service_required') : undefined}
            value={values.days}
            onChange={(days) => change({ days })}
          />
        )}
        {values.kind === 'POINTS' && (
          <NumberField
            label={t('web.lucky_wheel_points_count')}
            value={values.points}
            onChange={(points) => change({ points })}
          />
        )}
        {isPlan(values.kind) && (
          <>
            {mayViewProducts ? (
              <div className="full">
                <PrizePlanPicker value={values.planId} onChange={(planId) => change({ planId })} />
              </div>
            ) : (
              <Field label={t('web.lucky_wheel_plan_id')} htmlFor={`${formId}-plan`} required>
                <Input
                  id={`${formId}-plan`}
                  dir="ltr"
                  required
                  value={values.planId}
                  onChange={(event) => change({ planId: event.target.value })}
                />
              </Field>
            )}
            <NumberField
              label={t('web.lucky_wheel_plan_quota')}
              hint={t('web.lucky_wheel_plan_quota_help')}
              value={values.quota}
              onChange={(quota) => change({ quota })}
            />
          </>
        )}
        {values.kind !== 'NONE' && (
          <>
            {!isPlan(values.kind) && (
              <NumberField
                optional
                label={t('web.lucky_wheel_quota_total')}
                hint={t('web.lucky_wheel_quota_help')}
                value={values.quota}
                onChange={(quota) => change({ quota })}
              />
            )}
            <NumberField
              optional
              label={t('web.lucky_wheel_quota_daily')}
              value={values.dailyQuota}
              onChange={(dailyQuota) => change({ dailyQuota })}
            />
            <NumberField
              optional
              label={t('web.lucky_wheel_quota_monthly')}
              value={values.monthlyQuota}
              onChange={(monthlyQuota) => change({ monthlyQuota })}
            />
            {values.kind !== 'WALLET' && (
              <NumberField
                optional
                label={t('web.lucky_wheel_worth').replace(
                  '{currency}',
                  currencyLabel(values.worthCurrency),
                )}
                hint={t('web.lucky_wheel_worth_help')}
                value={values.worth}
                onChange={(worth) => change({ worth })}
              />
            )}
          </>
        )}
      </form>
    </FormDialog>
  );
}

function NumberField({
  label,
  value,
  onChange,
  mode = 'numeric',
  hint,
  optional = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  mode?: 'numeric' | 'decimal';
  hint?: string | undefined;
  optional?: boolean;
}) {
  const id = useId();
  return (
    <Field
      label={label}
      htmlFor={id}
      required={!optional}
      {...(hint === undefined ? {} : { hint })}
    >
      <Input
        id={id}
        dir="ltr"
        inputMode={mode}
        required={!optional}
        value={value}
        onChange={(event) => onChange(numberText(event.target.value))}
      />
    </Field>
  );
}

function PrizePlanPicker({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  const selectId = useId();
  const searchId = useId();
  const [search, setSearch] = useState('');
  const title = useDebouncedValue(search.trim(), PLAN_SEARCH_DELAY_MS);
  const products = useQuery({
    queryKey: ['lucky-wheel', 'plan-options', title],
    queryFn: () =>
      fetchProducts({
        status: 'ACTIVE',
        view: 'CURRENT',
        limit: PRODUCT_PAGE_MAX,
        title,
      }),
  });
  const productState = queryState(products);
  const productPage = productState === 'ready' ? products.data : undefined;
  const activePlans = productPage?.products ?? [];
  const listedPlan = activePlans.find((product) => product.id === value);
  const selectedIsMissing = value !== '' && listedPlan === undefined;
  const selected = useQuery({
    queryKey: ['lucky-wheel', 'plan', value],
    queryFn: () => fetchProduct(value),
    enabled: productPage !== undefined && selectedIsMissing,
  });
  const selectedProduct =
    productPage !== undefined && queryState(selected) === 'ready'
      ? selected.data?.product
      : undefined;
  const plan = listedPlan ?? selectedProduct;
  return (
    <div className="form-grid">
      <Field label={t('web.lucky_wheel_plan_search')} htmlFor={searchId}>
        <Input
          id={searchId}
          value={search}
          disabled={!mayRequest(products)}
          onChange={(event) => setSearch(event.target.value)}
        />
      </Field>
      <div>
        <StateSwitch query={products}>
          <Field
            label={t('web.lucky_wheel_plan')}
            htmlFor={selectId}
            required
            {...(productPage?.nextCursor ? { hint: t('web.lucky_wheel_plan_more') } : {})}
          >
            <Select
              id={selectId}
              value={value}
              onChange={(event) => onChange(event.target.value)}
              required
            >
              <option value="">{t('web.lucky_wheel_plan_choose')}</option>
              {selectedIsMissing && (
                <option value={value}>
                  {selectedProduct !== undefined
                    ? productLabel(selectedProduct.code, selectedProduct.title)
                    : value}
                </option>
              )}
              {activePlans.map((plan) => (
                <option key={plan.id} value={plan.id}>
                  {productLabel(plan.code, plan.title)}
                </option>
              ))}
            </Select>
          </Field>
        </StateSwitch>
      </div>
      {plan !== undefined && (
        <div className="full">
          <KV
            columns
            items={[
              [
                t('web.product_duration'),
                plan.durationDays === UNLIMITED_DURATION_DAYS ? (
                  t('web.product_unlimited')
                ) : (
                  <>
                    <Num value={plan.durationDays} /> {t('web.unit_days')}
                  </>
                ),
              ],
              [
                t('web.product_traffic'),
                BigInt(plan.trafficBytes) === UNLIMITED_TRAFFIC_BYTES ? (
                  t('web.product_traffic_unlimited')
                ) : (
                  <>
                    {formatTrafficGbText(BigInt(plan.trafficBytes))} {t('web.unit_gib')}
                  </>
                ),
              ],
              [
                t('web.product_device_limit'),
                plan.deviceLimit === null ? (
                  t('web.product_devices_provider_default')
                ) : (
                  <Num value={plan.deviceLimit} />
                ),
              ],
            ]}
          />
        </div>
      )}
    </div>
  );
}
