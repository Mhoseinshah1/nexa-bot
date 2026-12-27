import { useId, useState } from 'react';
import {
  CURRENCY_CODES,
  customerPurchaseFilterSchema,
  type CustomerPurchaseFilter,
} from '@nexa/contracts';
import { t } from '../i18n/web.fa';
import { DateField } from './date-field';
import { latinDigits } from './jalali';
import { Button, Field, Input, Select } from './kit';

export function PurchaseFilterForm({
  initial,
  onApply,
  disabled = false,
}: {
  initial: CustomerPurchaseFilter | undefined;
  onApply: (value: CustomerPurchaseFilter) => void;
  disabled?: boolean;
}) {
  const fromId = useId();
  const beforeId = useId();
  const [from, setFrom] = useState(initial?.from?.slice(0, 10) ?? '');
  const [before, setBefore] = useState(initial?.before?.slice(0, 10) ?? '');
  const [minCount, setMinCount] = useState(initial?.minCount?.toString() ?? '');
  const [maxCount, setMaxCount] = useState(initial?.maxCount?.toString() ?? '');
  const [currency, setCurrency] = useState<string>(initial?.currency ?? '');
  const [minMinor, setMinMinor] = useState(initial?.minMinor ?? '');
  const [maxMinor, setMaxMinor] = useState(initial?.maxMinor ?? '');
  const [invalid, setInvalid] = useState(false);
  const apply = () => {
    const count = (value: string) =>
      value === '' ? null : /^\d+$/u.test(value) ? Number(value) : NaN;
    const date = (value: string, original: string | null | undefined) =>
      value === '' ? null : original?.slice(0, 10) === value ? original : `${value}T00:00:00.000Z`;
    const result = customerPurchaseFilterSchema.safeParse({
      from: date(from, initial?.from),
      before: date(before, initial?.before),
      minCount: count(minCount),
      maxCount: count(maxCount),
      currency: currency || null,
      minMinor: minMinor || null,
      maxMinor: maxMinor || null,
    });
    setInvalid(!result.success);
    if (result.success) onApply(result.data);
  };
  return (
    <div>
      <Field label={t('web.users_purchase_from')} htmlFor={fromId}>
        <DateField id={fromId} disabled={disabled} value={from} onChange={setFrom} />
      </Field>
      <Field label={t('web.users_purchase_before')} htmlFor={beforeId}>
        <DateField id={beforeId} disabled={disabled} value={before} onChange={setBefore} />
      </Field>
      <label>
        {t('web.users_purchase_count_min')}
        <Input
          disabled={disabled}
          inputMode="numeric"
          value={minCount}
          onChange={(e) => setMinCount(latinDigits(e.target.value))}
        />
      </label>
      <label>
        {t('web.users_purchase_count_max')}
        <Input
          disabled={disabled}
          inputMode="numeric"
          value={maxCount}
          onChange={(e) => setMaxCount(latinDigits(e.target.value))}
        />
      </label>
      <label>
        {t('web.users_purchase_currency')}
        <Select disabled={disabled} value={currency} onChange={(e) => setCurrency(e.target.value)}>
          <option value="">—</option>
          {CURRENCY_CODES.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </Select>
      </label>
      <label>
        {t('web.users_purchase_amount_min')}
        <Input
          disabled={disabled}
          inputMode="numeric"
          value={minMinor}
          onChange={(e) => setMinMinor(latinDigits(e.target.value))}
        />
      </label>
      <label>
        {t('web.users_purchase_amount_max')}
        <Input
          disabled={disabled}
          inputMode="numeric"
          value={maxMinor}
          onChange={(e) => setMaxMinor(latinDigits(e.target.value))}
        />
      </label>
      {invalid && <p role="alert">{t('web.users_purchase_invalid')}</p>}
      <Button type="button" disabled={disabled} size="sm" onClick={apply}>
        {t('web.users_purchase_apply')}
      </Button>
    </div>
  );
}
