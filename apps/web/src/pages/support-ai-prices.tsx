import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  SUPPORT_AI_PROVIDERS,
  supportAiPricePutSchema,
  type SupportAiPricePut,
  type SupportAiPriceView,
  type SupportAiProvider,
} from '@nexa/contracts';
import { ApiError, appendSupportAiPrice, fetchSupportAiPrices } from '../api/client';
import { formatTimestamp } from '../format';
import { t, type WebKey } from '../i18n/web.fa';
import { useSubmissionKey } from '../submission-key';
import { DateField } from '../ui/date-field';
import {
  Banner,
  Card,
  DataTable,
  Disclosure,
  Empty,
  ErrorRef,
  Field,
  Ltr,
  StateSwitch,
  useToast,
  type Column,
} from '../ui/kit';
import { messageFor } from './settings';

const queryKey = ['support-ai-prices'] as const;
const tokenFields = {
  inputMicrosPerMillion: 'web.sai_prices_input',
  outputMicrosPerMillion: 'web.sai_prices_output',
  cachedInputMicrosPerMillion: 'web.sai_prices_cache_read',
  cacheWriteMicrosPerMillion: 'web.sai_prices_cache_write',
  cacheWriteFiveMinuteMicrosPerMillion: 'web.sai_prices_cache_5m',
  cacheWriteOneHourMicrosPerMillion: 'web.sai_prices_cache_1h',
} as const;

function tokenInputs(fields: readonly (keyof typeof tokenFields)[], prefix = '') {
  return fields.map((name) => (
    <Field key={name} label={t(tokenFields[name])} htmlFor={`support-price-${prefix}${name}`}>
      <input
        id={`support-price-${prefix}${name}`}
        name={`${prefix}${name}`}
        inputMode="numeric"
        dir="ltr"
      />
    </Field>
  ));
}
const allRates = Object.keys(tokenFields) as (keyof typeof tokenFields)[];

export function SupportAiPriceCard({
  providerLabels,
}: {
  readonly providerLabels: Readonly<Record<SupportAiProvider, WebKey>>;
}) {
  const columns: readonly Column<SupportAiPriceView>[] = [
    {
      key: 'provider',
      header: t('web.sai_provider'),
      render: (row) => t(providerLabels[row.provider]),
    },
    { key: 'model', header: t('web.sai_model'), render: (row) => <Ltr>{row.model}</Ltr> },
    {
      key: 'effective',
      header: t('web.sai_prices_effective'),
      render: (row) => formatTimestamp(row.effectiveFrom),
    },
    {
      key: 'input',
      header: t('web.sai_prices_input'),
      render: (row) => <Ltr>{row.rates.inputMicrosPerMillion}</Ltr>,
    },
    {
      key: 'output',
      header: t('web.sai_prices_output'),
      render: (row) => <Ltr>{row.rates.outputMicrosPerMillion}</Ltr>,
    },
  ];

  const cache = useQueryClient();
  const prices = useQuery({ queryKey, queryFn: fetchSupportAiPrices, retry: false });
  const submission = useSubmissionKey();
  const toast = useToast();
  const [invalid, setInvalid] = useState(false);
  const [effectiveFrom, setEffectiveFrom] = useState('');
  const append = useMutation({
    mutationFn: appendSupportAiPrice,
    onSuccess: () => {
      submission.settle();
      toast({ tone: 'ok', message: t('web.saved') });
      void cache.invalidateQueries({ queryKey });
    },
    onError: (error) =>
      submission.settleOn(error, {
        onConflict: () => {
          void cache.invalidateQueries({ queryKey });
        },
      }),
  });
  const submit = (data: FormData) => {
    const read = (field: string) => String(data.get(field) ?? '').trim();
    const optionalInt = (field: string) => (read(field) === '' ? null : Number(read(field)));
    const rates = (prefix = '') =>
      Object.fromEntries(allRates.map((key) => [key, read(`${prefix}${key}`) || null]));
    const scheduled = effectiveFrom === '' ? null : new Date(effectiveFrom);
    if (scheduled !== null && !Number.isFinite(scheduled.getTime())) {
      setInvalid(true);
      return;
    }
    const candidate = {
      provider: read('provider'),
      model: read('model'),
      rates: rates(),
      ...(scheduled === null ? {} : { effectiveFrom: scheduled.toISOString() }),
      imageInputTokens: optionalInt('image'),
      audioMicrosPerMinute: read('audio') || null,
      longPrompt:
        read('longThreshold') === '' && allRates.every((key) => read(`long_${key}`) === '')
          ? null
          : { thresholdTokens: optionalInt('longThreshold'), rates: rates('long_') },
    };
    const validated = supportAiPricePutSchema.safeParse({
      ...candidate,
      idempotencyKey: submission.current(candidate),
    });
    setInvalid(!validated.success);
    if (validated.success) append.mutate(validated.data satisfies SupportAiPricePut);
  };
  if (prices.error instanceof ApiError && prices.error.status === 403) return null;
  const rows = prices.data?.rows ?? [];
  return (
    <Card title={t('web.sai_prices')} hint={t('web.sai_prices_hint')}>
      <StateSwitch
        query={prices}
        isEmpty={rows.length === 0}
        empty={<Empty title={t('web.sai_prices_empty')} icon="activity" />}
      >
        <DataTable
          caption={t('web.sai_prices')}
          columns={columns}
          rows={rows}
          rowKey={(row) => row.id}
          dense
        />
      </StateSwitch>
      {prices.isSuccess && (
        <Disclosure summary={t('web.sai_prices_add')}>
          <form
            className="stack"
            onSubmit={(event) => {
              event.preventDefault();
              submit(new FormData(event.currentTarget));
            }}
          >
            <Field htmlFor="support-price-provider" label={t('web.sai_provider')}>
              <select id="support-price-provider" name="provider" defaultValue="OPENAI">
                {SUPPORT_AI_PROVIDERS.map((provider) => (
                  <option value={provider} key={provider}>
                    {t(providerLabels[provider])}
                  </option>
                ))}
              </select>
            </Field>
            <Field htmlFor="support-price-model" label={t('web.sai_model')}>
              <input id="support-price-model" name="model" dir="ltr" required />
            </Field>
            <Field
              htmlFor="support-price-effectiveFrom"
              label={t('web.sai_prices_effective')}
              hint={t('web.sai_prices_effective_hint')}
            >
              <DateField
                id="support-price-effectiveFrom"
                mode="datetime"
                value={effectiveFrom}
                onChange={setEffectiveFrom}
              />
            </Field>
            {tokenInputs(allRates.slice(0, 2))}
            <Disclosure summary={t('web.sai_prices_optional')}>
              {tokenInputs(allRates.slice(2))}
              <Field htmlFor="support-price-image" label={t('web.sai_prices_image_tokens')}>
                <input id="support-price-image" name="image" inputMode="numeric" dir="ltr" />
              </Field>
              <Field htmlFor="support-price-audio" label={t('web.sai_prices_audio')}>
                <input id="support-price-audio" name="audio" inputMode="numeric" dir="ltr" />
              </Field>
            </Disclosure>
            <Disclosure summary={t('web.sai_prices_long')}>
              <Field
                htmlFor="support-price-longThreshold"
                label={t('web.sai_prices_long_threshold')}
              >
                <input
                  id="support-price-longThreshold"
                  name="longThreshold"
                  inputMode="numeric"
                  dir="ltr"
                />
              </Field>
              {tokenInputs(allRates, 'long_')}
            </Disclosure>
            {invalid && <Banner tone="warn">{t('web.sai_prices_invalid')}</Banner>}
            {append.error !== null && (
              <Banner tone="danger">
                {messageFor(append.error)} <ErrorRef error={append.error} />
              </Banner>
            )}
            <button type="submit" className="btn primary" disabled={append.isPending}>
              {t('web.save')}
            </button>
          </form>
        </Disclosure>
      )}
    </Card>
  );
}
