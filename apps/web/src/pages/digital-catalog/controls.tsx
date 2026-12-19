import { useId, type HTMLInputTypeAttribute } from 'react';
import { t, type WebKey } from '../../i18n/web.fa';
import { DateField } from '../../ui/date-field';
import { Field, Input, Select, Textarea } from '../../ui/kit';

export interface Choice {
  readonly value: string;
  readonly label: string;
}

export function Text({
  label,
  value,
  change,
  required = false,
  type = 'text',
  multiline = false,
}: {
  label: WebKey;
  value: string;
  change: (value: string) => void;
  required?: boolean;
  type?: HTMLInputTypeAttribute;
  multiline?: boolean;
}) {
  const id = useId();
  return (
    <Field label={t(label)} htmlFor={id} required={required}>
      {multiline ? (
        <Textarea
          id={id}
          value={value}
          required={required}
          onChange={(e) => change(e.target.value)}
        />
      ) : (
        <Input
          id={id}
          value={value}
          type={type}
          required={required}
          onChange={(e) => change(e.target.value)}
        />
      )}
    </Field>
  );
}

export function ChoiceInput({
  label,
  value,
  choices,
  change,
}: {
  label: WebKey;
  value: string;
  choices: readonly Choice[];
  change: (value: string) => void;
}) {
  const id = useId();
  return (
    <Field label={t(label)} htmlFor={id}>
      <Select id={id} value={value} onChange={(e) => change(e.target.value)}>
        {choices.map((choice) => (
          <option value={choice.value} key={choice.value}>
            {choice.label}
          </option>
        ))}
      </Select>
    </Field>
  );
}

export function CatalogDateTime({
  label,
  value,
  change,
}: {
  label: WebKey;
  value: string;
  change: (value: string) => void;
}) {
  const id = useId();
  return (
    <Field label={t(label)} htmlFor={id}>
      <DateField mode="datetime" id={id} value={value} onChange={change} />
    </Field>
  );
}

export function TitleFields({
  titleFa,
  titleEn,
  change,
}: {
  titleFa: string;
  titleEn: string | null;
  change: (patch: { titleFa: string } | { titleEn: string | null }) => void;
}) {
  return (
    <>
      <Text
        label="web.digital_title_fa"
        value={titleFa}
        change={(titleFa) => change({ titleFa })}
        required
      />
      <Text
        label="web.digital_title_en"
        value={titleEn ?? ''}
        change={(titleEn) => change({ titleEn: optional(titleEn) })}
      />
    </>
  );
}

export function optional(value: string): string | null {
  return value.trim() === '' ? null : value;
}

export const optionalChoice = { value: '', label: t('web.digital_none') };
