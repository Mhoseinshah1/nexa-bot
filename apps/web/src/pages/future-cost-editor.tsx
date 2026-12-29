import { useId, useState } from 'react';
import { futureCostRulesSchema, type FutureCostRules } from '@nexa/contracts';
import { t, type WebKey } from '../i18n/web.fa';
import { formatNumber } from '../format';
import { latinDigits } from '../ui/jalali';
import { Checkbox, Field, Input } from '../ui/kit';

const options = [
  ['sales', 'web.estimate_sales'],
  ['time', 'web.estimate_time'],
  ['trial', 'web.estimate_trial'],
  ['gift', 'web.estimate_gift'],
] as const satisfies readonly (readonly [Exclude<keyof FutureCostRules, 'rateToman'>, WebKey])[];

export function futureCostSummary(value: unknown) {
  const result = futureCostRulesSchema.safeParse(value);
  if (!result.success) return t('web.settings_invalid_value');
  const rules = result.data;
  const selected = options.filter(([key]) => rules[key]).map(([, label]) => t(label));
  if (!selected.length) return t('web.disabled');
  const rate =
    rules.sales || rules.gift || rules.trial
      ? [t('web.estimate_unit_rate').replace('{rate}', formatNumber(rules.rateToman))]
      : [];
  return [...selected, ...rate].join(' · ');
}

export function FutureCostEditor({
  value,
  onChange,
  disabled,
}: {
  value: unknown;
  onChange: (value: unknown) => void;
  disabled: boolean;
}) {
  const id = useId();
  // SettingEditor is keyed by the server version and remounted when a draft is discarded.
  const [draft, setDraft] = useState(() => {
    const basis = futureCostRulesSchema.safeParse(value);
    return basis.success ? { ...basis.data, rateToman: String(basis.data.rateToman) } : null;
  });
  if (!draft) return <p role="alert">{t('web.settings_invalid_value')}</p>;
  const edit = (next: NonNullable<typeof draft>) => {
    setDraft(next);
    const optional = !(next.sales || next.trial || next.gift);
    const rate = optional && next.rateToman === '' ? '0' : next.rateToman;
    onChange({
      ...next,
      rateToman: /^[0-9]+$/u.test(rate) ? Number(rate) : null,
    });
  };
  return (
    <div className="stack">
      {options.map(([key, label]) => (
        <Checkbox
          key={key}
          label={t(label)}
          checked={draft[key]}
          disabled={disabled}
          onChange={(checked) => edit({ ...draft, [key]: checked })}
        />
      ))}
      <Field
        label={t('web.estimate_rate')}
        hint={t('web.estimate_rate_hint')}
        htmlFor={id}
        required={draft.sales || draft.trial || draft.gift}
      >
        <Input
          id={id}
          dir="ltr"
          inputMode="numeric"
          disabled={disabled}
          maxLength={10}
          value={draft.rateToman}
          onChange={(event) => edit({ ...draft, rateToman: latinDigits(event.target.value) })}
        />
      </Field>
    </div>
  );
}
