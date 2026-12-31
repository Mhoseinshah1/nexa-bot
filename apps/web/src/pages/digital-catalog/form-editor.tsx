import { useId, useState } from 'react';
import type { DigitalFormField } from '@nexa/contracts';
import { t, type WebKey } from '../../i18n/web.fa';
import { Button } from '../../ui/kit';
import { CheckField } from '../editor-layout';
import { ChoiceInput, optional, optionalChoice, Text, TitleFields } from './controls';
import { Editor, type EditorBase, type FormRow } from './editor';
import { formatNumber } from '../../format';

const kinds = {
  SHORT_TEXT: 'web.digital_kind_short',
  LONG_TEXT: 'web.digital_kind_long',
  NUMBER: 'web.digital_kind_number',
  SINGLE_SELECT: 'web.digital_kind_select',
  EMAIL: 'web.digital_kind_email',
  TELEGRAM_USERNAME: 'web.digital_kind_tg_username',
  TELEGRAM_ID: 'web.digital_kind_tg_id',
  GAME_PLAYER_ID: 'web.digital_kind_player',
  REGION: 'web.digital_kind_region',
  QUANTITY: 'web.digital_kind_quantity',
  ACKNOWLEDGMENT: 'web.digital_kind_ack',
} satisfies Record<DigitalFormField['kind'], WebKey>;

type PlayerId = NonNullable<DigitalFormField['playerId']>;
const characterLabels = {
  DIGITS: 'web.digital_pattern_digits',
  ALPHANUMERIC: 'web.digital_pattern_alnum',
  ALPHANUMERIC_DASH: 'web.digital_pattern_dash',
} satisfies Record<PlayerId['characters'], WebKey>;

function newField(): DigitalFormField {
  return {
    key: '',
    titleFa: '',
    titleEn: null,
    helpFa: null,
    helpEn: null,
    kind: 'SHORT_TEXT',
    classification: 'PUBLIC_IDENTIFIER',
    required: true,
    requiresWhen: null,
    options: [],
    playerId: null,
  };
}

function choiceField(kind: DigitalFormField['kind']) {
  return kind === 'SINGLE_SELECT' || kind === 'REGION';
}

function FieldEditor({
  field,
  prior,
  change,
}: {
  field: DigitalFormField;
  prior: DigitalFormField[];
  change: (patch: Partial<DigitalFormField>) => void;
}) {
  const requiredId = useId();
  const dependencies = prior.filter(
    (candidate) =>
      choiceField(candidate.kind) &&
      candidate.required &&
      candidate.requiresWhen === null &&
      candidate.key !== '' &&
      candidate.options.some((option) => option.value !== ''),
  );
  const target = dependencies.find((candidate) => candidate.key === field.requiresWhen?.key);
  return (
    <>
      <Text
        label={t('web.digital_key')}
        value={field.key}
        change={(key) => change({ key })}
        required
      />
      <TitleFields {...field} change={change} />
      <Text
        label={t('web.digital_help_fa')}
        value={field.helpFa ?? ''}
        change={(value) => change({ helpFa: optional(value) })}
      />
      <Text
        label={t('web.digital_help_en')}
        value={field.helpEn ?? ''}
        change={(value) => change({ helpEn: optional(value) })}
      />
      <ChoiceInput
        label={t('web.digital_kind')}
        value={field.kind}
        choices={Object.entries(kinds).map(([value, label]) => ({ value, label: t(label) }))}
        change={(value) => {
          const kind = value as DigitalFormField['kind'];
          change({
            kind,
            options: choiceField(kind) ? field.options : [],
            playerId:
              kind === 'GAME_PLAYER_ID' ? { characters: 'ALPHANUMERIC', min: 1, max: 64 } : null,
            classification: kind === 'EMAIL' ? 'PERSONAL' : field.classification,
            required: kind === 'ACKNOWLEDGMENT' || field.required,
          });
        }}
      />
      <ChoiceInput
        label={t('web.digital_classification')}
        value={field.classification}
        choices={[
          ...(field.kind === 'EMAIL'
            ? []
            : [{ value: 'PUBLIC_IDENTIFIER', label: t('web.digital_public_id') }]),
          { value: 'PERSONAL', label: t('web.digital_personal') },
        ]}
        change={(value) => change({ classification: value as DigitalFormField['classification'] })}
      />
      <CheckField
        id={requiredId}
        label={t('web.digital_required')}
        checked={field.required}
        disabled={field.kind === 'ACKNOWLEDGMENT'}
        onChange={(required) => change({ required })}
      />
      {dependencies.length > 0 && (
        <ChoiceInput
          label={t('web.digital_condition')}
          value={field.requiresWhen?.key ?? ''}
          choices={[
            optionalChoice,
            ...dependencies.map((candidate) => ({
              value: candidate.key,
              label: candidate.titleFa || candidate.key,
            })),
          ]}
          change={(key) => change({ requiresWhen: key === '' ? null : { key, equals: '' } })}
        />
      )}
      {target !== undefined && (
        <ChoiceInput
          label={t('web.digital_condition_value')}
          value={field.requiresWhen?.equals ?? ''}
          choices={[
            optionalChoice,
            ...target.options
              .filter((option) => option.value !== '')
              .map((option) => ({ value: option.value, label: option.titleFa || option.value })),
          ]}
          change={(equals) => change({ requiresWhen: { key: target.key, equals } })}
        />
      )}
      {field.playerId !== null && (
        <PlayerIdEditor value={field.playerId} change={(playerId) => change({ playerId })} />
      )}
      {choiceField(field.kind) && (
        <OptionsEditor options={field.options} change={(options) => change({ options })} />
      )}
    </>
  );
}

function PlayerIdEditor({ value, change }: { value: PlayerId; change: (value: PlayerId) => void }) {
  return (
    <>
      <ChoiceInput
        label={t('web.digital_pattern')}
        value={value.characters}
        choices={Object.entries(characterLabels).map(([key, label]) => ({
          value: key,
          label: t(label),
        }))}
        change={(characters) =>
          change({ ...value, characters: characters as PlayerId['characters'] })
        }
      />
      <Text
        label={t('web.digital_min_length')}
        value={String(value.min)}
        type="number"
        change={(min) => change({ ...value, min: Number(min) })}
        required
      />
      <Text
        label={t('web.digital_max_length')}
        value={String(value.max)}
        type="number"
        change={(max) => change({ ...value, max: Number(max) })}
        required
      />
    </>
  );
}

function OptionsEditor({
  options,
  change,
}: {
  options: DigitalFormField['options'];
  change: (options: DigitalFormField['options']) => void;
}) {
  return (
    <>
      {options.map((option, index) => {
        function update(patch: Partial<typeof option>) {
          change(
            options.map((other, position) => (position === index ? { ...other, ...patch } : other)),
          );
        }
        // The input state follows this ordered option after a deletion.
        return (
          <fieldset key={index}>
            <legend>
              {t('web.digital_option').replace('{position}', formatNumber(index + 1))}
            </legend>
            <Text
              label={t('web.digital_value')}
              value={option.value}
              change={(value) => update({ value })}
              required
            />
            <TitleFields {...option} change={update} />
            <Button
              type="button"
              onClick={() => change(options.filter((_other, position) => position !== index))}
            >
              {t('web.digital_remove_option')}
            </Button>
          </fieldset>
        );
      })}
      <Button
        type="button"
        disabled={options.length >= 40}
        onClick={() => change([...options, { value: '', titleFa: '', titleEn: null }])}
      >
        {t('web.digital_add_option')}
      </Button>
    </>
  );
}

export function FormEditor({ row, ...editor }: EditorBase & { row: FormRow | null }) {
  const [fields, setFields] = useState(() => row?.fields ?? [newField()]);
  return (
    <Editor
      {...editor}
      initial={row?.fields ?? [newField()]}
      value={fields}
      submitLabel={row === null ? 'web.digital_save' : 'web.digital_save_version'}
      command={() =>
        row === null
          ? { action: 'CREATE_FORM', fields }
          : { action: 'REVISE_FORM', id: row.id, expectedVersion: row.version, fields }
      }
    >
      {fields.map((field, index) => (
        <fieldset key={index} className="digital-editor-group">
          <legend>{t('web.digital_field').replace('{position}', formatNumber(index + 1))}</legend>
          <div className="grid c2">
            <FieldEditor
              field={field}
              prior={fields.slice(0, index)}
              change={(patch) =>
                setFields(
                  fields.map((entry, position) =>
                    position === index ? { ...entry, ...patch } : entry,
                  ),
                )
              }
            />
          </div>
          <Button
            type="button"
            disabled={fields.length <= 1}
            onClick={() => setFields(fields.filter((_entry, position) => position !== index))}
          >
            {t('web.digital_remove_field')}
          </Button>
        </fieldset>
      ))}
      <Button
        type="button"
        disabled={fields.length >= 30}
        onClick={() => setFields([...fields, newField()])}
      >
        {t('web.digital_add_field')}
      </Button>
    </Editor>
  );
}
