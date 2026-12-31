import {
  PriceFields,
  preview,
  useDigitalRate,
  type PricingContext,
  type PricingInput,
} from './pricing';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  CURRENCY_CODES,
  DIGITAL_PERIOD_STARTS,
  type CurrencyCode,
  type DigitalPeriodStart,
} from '@nexa/contracts';
import { fetchResellerTiers } from '../../api/client';
import { t, type WebKey } from '../../i18n/web.fa';
import { latinDigits } from '../../ui/jalali';
import { Banner, Badge, Button, ConfirmDialog } from '../../ui/kit';
import {
  CatalogDateTime,
  ChoiceInput,
  optional,
  optionalChoice,
  Text,
  TitleFields,
} from './controls';
import {
  Editor,
  type CatalogChange,
  type EditorBase,
  type FormRow,
  type ProductRow,
  type VariantRow,
} from './editor';
import { formatNumber } from '../../format';

type Plan = VariantRow['fulfillmentPlan'];
type Status = VariantRow['status'];
type StatusChange = Extract<CatalogChange, { action: 'SET_VARIANT_STATUS' }>;

const statusLabels = {
  DRAFT: 'web.digital_status_draft',
  PUBLISHED: 'web.digital_status_published',
  UNPUBLISHED: 'web.digital_status_unpublished',
  ARCHIVED: 'web.digital_status_archived',
} satisfies Record<Status, WebKey>;

const statusActions = {
  PUBLISHED: 'web.digital_publish',
  UNPUBLISHED: 'web.digital_unpublish',
  ARCHIVED: 'web.digital_archive',
} satisfies Record<StatusChange['status'], WebKey>;

const planLabels = {
  INVENTORY: 'web.digital_plan_inventory',
  MANUAL: 'web.digital_plan_manual',
  INVENTORY_THEN_MANUAL: 'web.digital_plan_hybrid',
} satisfies Record<Plan['strategy'], WebKey>;

const revealLabels = {
  ALLOCATION: 'web.digital_reveal_allocation',
  COMPLETION: 'web.digital_reveal_completion',
} satisfies Record<Plan['revealAfter'], WebKey>;

const currencyChoices = CURRENCY_CODES.map((value) => ({ value, label: value }));

function variantInput(row: VariantRow | null) {
  const plan = row?.fulfillmentPlan;
  const manual = plan?.steps.find((step) => step.kind === 'MANUAL_ACTION');
  return {
    titleFa: row?.titleFa ?? '',
    titleEn: row?.titleEn ?? null,
    productId: row?.productId ?? '',
    followProduct: row?.policy.followProduct ?? false,
    denomination: row?.denomination ?? '',
    duration: String(row?.durationDays ?? ''),
    periodStart: row?.periodStart ?? ('DELIVERY' as DigitalPeriodStart),
    reminder: row?.reminderDays == null ? 'SHOP' : row.reminderDays.length === 0 ? 'OFF' : 'OWN',
    reminderDays: (row?.reminderDays ?? []).join(', '),
    region: row?.region ?? '',
    minimum: String(row?.minQuantity ?? 1),
    maximum: String(row?.maxQuantity ?? 1),
    pricing: { pricing: row?.policy.pricing ?? null, discountBps: null } as PricingInput,
    resellerOnly: row?.policy.resellerOnly ?? false,
    amount: row?.price.amountMinor ?? '',
    currency: row?.price.currency ?? ('IRT' as CurrencyCode),
    stars: row?.fixedStars ?? '',
    cost: row?.cost?.amountMinor ?? '',
    costCurrency: row?.cost?.currency ?? ('IRT' as CurrencyCode),
    form: row?.form === null || row?.form === undefined ? '' : formKey(row.form),
    starts: row?.availability.startsAt?.slice(0, 16) ?? '',
    ends: row?.availability.endsAt?.slice(0, 16) ?? '',
    limit: String(row?.purchaseLimits.perCustomer ?? ''),
    terms: row?.policy.termsFa ?? '',
    warranty: String(row?.policy.warrantyDays ?? ''),
    resellerOffers:
      row?.policy.resellerOffers?.map((offer) => ({
        tierId: offer.tierId,
        amountMinor: offer.amountMinor,
        minimum: String(offer.minQuantity ?? ''),
        compareRetail: Boolean(offer.compareRetail),
        pricing: {
          pricing: offer.pricing ?? null,
          discountBps: offer.discountBps ?? null,
        } as PricingInput,
        fixedStars: offer.fixedStars ?? '',
      })) ?? null,
    strategy: plan?.strategy ?? ('INVENTORY' as Plan['strategy']),
    reveal: plan?.revealAfter ?? ('COMPLETION' as Plan['revealAfter']),
    instructions: manual?.kind === 'MANUAL_ACTION' ? manual.instructionsFa : '',
  };
}

function formKey(ref: { id: string; version: number }): string {
  return `${ref.id}/${ref.version}`;
}

type OfferInput = NonNullable<ReturnType<typeof variantInput>['resellerOffers']>[number];

function TierOffers({
  offers,
  tiers,
  currency,
  context,
  retail,
  onChange,
}: {
  offers: OfferInput[];
  tiers: readonly { readonly id: string; readonly name: string }[];
  currency: CurrencyCode;
  context: PricingContext;
  retail: string | null;
  onChange: (offers: OfferInput[]) => void;
}) {
  const choices = tiers
    .filter((tier) => !offers.some(({ tierId }) => tierId === tier.id))
    .map(({ id, name }) => ({ value: id, label: name }));
  const change = (tierId: string, patch: Partial<OfferInput>) =>
    onChange(offers.map((offer) => (offer.tierId === tierId ? { ...offer, ...patch } : offer)));
  return (
    <>
      {offers.map((offer) => (
        <fieldset className="digital-editor-fields" key={offer.tierId}>
          <legend>{tiers.find(({ id }) => id === offer.tierId)?.name ?? offer.tierId}</legend>
          <div className="grid c2">
            <PriceFields
              context={context}
              retail={retail}
              amount={offer.amountMinor}
              input={offer.pricing}
              change={(pricing) => change(offer.tierId, { pricing })}
            />
            <Text
              label={t('web.dp_min_quantity')}
              value={offer.minimum}
              change={(v) => change(offer.tierId, { minimum: latinDigits(v) })}
            />
            <label>
              <input
                type="checkbox"
                checked={offer.compareRetail}
                onChange={(event) => change(offer.tierId, { compareRetail: event.target.checked })}
              />
              {t('web.dp_compare')}
            </label>
            {!offer.pricing.pricing && offer.pricing.discountBps === null && (
              <Text
                label={`${t('web.digital_price')} (${currency})`}
                value={offer.amountMinor}
                required
                change={(amountMinor) =>
                  change(offer.tierId, { amountMinor: latinDigits(amountMinor) })
                }
              />
            )}
            <Text
              label={t('web.digital_stars')}
              value={offer.fixedStars}
              change={(fixedStars) => change(offer.tierId, { fixedStars: latinDigits(fixedStars) })}
            />
          </div>
          <Button type="button" onClick={() => onChange(offers.filter((item) => item !== offer))}>
            {t('web.digital_reseller_remove_tier')}
          </Button>
        </fieldset>
      ))}
      {offers.length < 50 && choices.length > 0 && (
        <ChoiceInput
          label={t('web.digital_reseller_add_tier')}
          value=""
          choices={[optionalChoice, ...choices]}
          change={(tierId) => {
            if (tierId !== '')
              onChange([
                ...offers,
                {
                  tierId,
                  amountMinor: '',
                  fixedStars: '',
                  minimum: '',
                  compareRetail: false,
                  pricing: { pricing: null, discountBps: null },
                },
              ]);
          }}
        />
      )}
    </>
  );
}

export function formTitle(form: FormRow): string {
  return `${form.fields[0]?.titleFa ?? form.id} · ${versionTitle(form.version)}`;
}

function versionTitle(version: number): string {
  return t('web.digital_version').replace('{version}', formatNumber(version));
}

function formRef(key: string) {
  if (key === '') return null;
  const [id = '', version] = key.split('/');
  return { id, version: Number(version) };
}

function numberOrNull(value: string) {
  return value === '' ? null : Number(value);
}

/** Null follows the shop's own days; an empty list reminds of nothing. */
function reminderDaysOf(input: ReturnType<typeof variantInput>): number[] | null {
  if (input.duration === '' || input.reminder === 'SHOP') return null;
  if (input.reminder === 'OFF') return [];
  return [...new Set((latinDigits(input.reminderDays).match(/\d+/gu) ?? []).map(Number))].sort(
    (a, b) => b - a,
  );
}

function timeOrNull(value: string) {
  // The field explicitly displays UTC and supplies minutes without a zone.
  return value === '' ? null : `${value}:00.000Z`;
}

function fulfillment(input: ReturnType<typeof variantInput>): Plan {
  const allocation = { kind: 'ALLOCATE_INVENTORY' } as const;
  const manual = { kind: 'MANUAL_ACTION', instructionsFa: input.instructions } as const;
  switch (input.strategy) {
    case 'INVENTORY':
      return { strategy: input.strategy, steps: [allocation], revealAfter: input.reveal };
    case 'INVENTORY_THEN_MANUAL':
      return { strategy: input.strategy, steps: [allocation, manual], revealAfter: input.reveal };
    case 'MANUAL':
      return { strategy: input.strategy, steps: [manual], revealAfter: 'COMPLETION' };
  }
}

function StatusActions({
  row,
  onSubmit,
}: {
  row: VariantRow;
  onSubmit: (status: StatusChange['status']) => void;
}) {
  const [confirm, setConfirm] = useState<StatusChange['status'] | null>(null);
  const statuses: StatusChange['status'][] = [];
  if (row.status === 'PUBLISHED') statuses.push('UNPUBLISHED');
  if (row.status === 'DRAFT' || row.status === 'UNPUBLISHED') {
    if (row.publishable) statuses.push('PUBLISHED');
    statuses.push('ARCHIVED');
  }
  return (
    <>
      {statuses.map((status) => (
        <Button key={status} type="button" onClick={() => setConfirm(status)}>
          {t(statusActions[status])}
        </Button>
      ))}
      {confirm !== null && (
        <ConfirmDialog
          title={t(statusActions[confirm])}
          question={t('web.digital_status_confirm')}
          cancelLabel={t('web.unsaved_stay')}
          confirmLabel={t(statusActions[confirm])}
          onCancel={() => setConfirm(null)}
          onConfirm={() => {
            onSubmit(confirm);
            setConfirm(null);
          }}
        />
      )}
    </>
  );
}

export function VariantEditor({
  defaultProduct = '',
  row,
  products,
  forms,
  mayEditResellerOffers = false,
  ...editor
}: EditorBase & {
  defaultProduct?: string;
  row: VariantRow | null;
  products: ProductRow[];
  forms: FormRow[];
  mayEditResellerOffers?: boolean;
}) {
  const initial = { ...variantInput(row), productId: row?.productId || defaultProduct };
  if (!editor.mayEdit && row?.price.amountMinor === '0') initial.amount = '';
  const [local, setInput] = useState(initial);
  const defaults = products.find((product) => product.id === local.productId)?.productPricing;
  const input =
    local.followProduct && defaults && row?.status !== 'ARCHIVED'
      ? {
          ...local,
          amount: defaults.price.amountMinor,
          currency: defaults.price.currency,
          pricing: { pricing: defaults.pricing, discountBps: null },
        }
      : local;
  const missingDefault = input.followProduct && !defaults;
  const rate = useDigitalRate(
    editor.mayEdit &&
      (input.pricing.pricing?.conversion?.source === 'CENTRAL' ||
        !!input.resellerOffers?.some(
          (offer) => offer.pricing.pricing?.conversion?.source === 'CENTRAL',
        )),
  );
  const context = {
    currency: input.currency,
    cost: input.cost ? { amountMinor: input.cost, currency: input.costCurrency } : null,
    rate,
    retailConversion: input.pricing.pricing?.conversion ?? null,
  };
  const retail = preview(input.pricing, input.amount, context);
  const editable = row?.status !== 'PUBLISHED' && row?.status !== 'ARCHIVED';
  const mayManageOffers = editor.mayEdit && mayEditResellerOffers;
  const tiers = useQuery({
    queryKey: ['reseller-tiers'],
    queryFn: fetchResellerTiers,
    enabled: mayManageOffers,
  });
  const dirty = JSON.stringify(initial) !== JSON.stringify(input);
  const availableForms = forms.map((form) => ({ value: formKey(form), label: formTitle(form) }));
  const assignedForm = row?.form;
  if (
    assignedForm != null &&
    !availableForms.some((form) => form.value === formKey(assignedForm))
  ) {
    availableForms.push({
      value: formKey(assignedForm),
      label: versionTitle(assignedForm.version),
    });
  }

  function text(
    label: WebKey,
    key:
      | 'denomination'
      | 'duration'
      | 'region'
      | 'minimum'
      | 'maximum'
      | 'amount'
      | 'stars'
      | 'cost'
      | 'limit'
      | 'terms'
      | 'warranty'
      | 'instructions',
    options: { required?: boolean; numeric?: boolean; multiline?: boolean } = {},
  ) {
    return (
      <Text
        label={t(label)}
        value={input[key]}
        type={options.numeric ? 'number' : 'text'}
        {...(options.required === undefined ? {} : { required: options.required })}
        {...(options.multiline === undefined ? {} : { multiline: options.multiline })}
        change={(value) => setInput({ ...input, [key]: value })}
      />
    );
  }

  return (
    <>
      {row !== null && <Badge>{t(statusLabels[row.status])}</Badge>}
      {row && !row.publishable && <Banner slim>{t('web.digital_publish_blocked')}</Banner>}
      <Editor
        {...editor}
        initial={initial}
        value={input}
        canSave={editable && !missingDefault}
        actions={
          row === null || dirty
            ? undefined
            : (submit) => (
                <StatusActions
                  row={row}
                  onSubmit={(status) =>
                    submit({
                      action: 'SET_VARIANT_STATUS',
                      id: row.id,
                      expectedRevision: row.revision,
                      expectedStatus: row.status,
                      status,
                    })
                  }
                />
              )
        }
        command={() => {
          const draft = {
            titleFa: input.titleFa,
            titleEn: input.titleEn,
            productId: input.productId,
            denomination: optional(input.denomination),
            durationDays: numberOrNull(input.duration),
            periodStart: input.duration === '' ? ('DELIVERY' as const) : input.periodStart,
            reminderDays: reminderDaysOf(input),
            region: optional(input.region),
            minQuantity: Number(input.minimum),
            maxQuantity: Number(input.maximum),
            price: {
              amountMinor: input.pricing.pricing ? '0' : input.amount,
              currency: input.currency,
            },
            fixedStars: optional(input.stars),
            cost:
              input.cost === '' ? null : { amountMinor: input.cost, currency: input.costCurrency },
            form: formRef(input.form),
            availability: {
              startsAt:
                input.starts === initial.starts
                  ? (row?.availability.startsAt ?? null)
                  : timeOrNull(input.starts),
              endsAt:
                input.ends === initial.ends
                  ? (row?.availability.endsAt ?? null)
                  : timeOrNull(input.ends),
            },
            purchaseLimits: { perCustomer: numberOrNull(input.limit) },
            policy: {
              termsFa: input.terms,
              ...(input.followProduct || initial.followProduct
                ? { followProduct: input.followProduct }
                : {}),
              ...(input.pricing.pricing || row?.policy.pricing
                ? { pricing: input.pricing.pricing }
                : {}),
              ...(mayManageOffers && input.resellerOnly !== initial.resellerOnly
                ? { resellerOnly: input.resellerOnly }
                : {}),
              warrantyDays: numberOrNull(input.warranty),
              ...(mayManageOffers &&
              (JSON.stringify(initial.resellerOffers) !== JSON.stringify(input.resellerOffers) ||
                (input.currency !== initial.currency && (input.resellerOffers?.length ?? 0) > 0))
                ? {
                    resellerOffers:
                      input.resellerOffers?.map((offer) => ({
                        tierId: offer.tierId,
                        amountMinor:
                          offer.pricing.pricing || offer.pricing.discountBps !== null
                            ? '0'
                            : offer.amountMinor,
                        ...(offer.minimum ? { minQuantity: Number(offer.minimum) } : {}),
                        ...(offer.compareRetail ? { compareRetail: true as const } : {}),
                        ...(offer.pricing.pricing ? { pricing: offer.pricing.pricing } : {}),
                        ...(offer.pricing.discountBps !== null
                          ? { discountBps: offer.pricing.discountBps }
                          : {}),
                        fixedStars: optional(offer.fixedStars),
                      })) ?? null,
                  }
                : {}),
            },
            fulfillmentPlan: fulfillment(input),
          };
          return row === null
            ? { action: 'CREATE_VARIANT', draft }
            : {
                action: 'UPDATE_VARIANT',
                pricingVersion: 1,
                id: row.id,
                expectedRevision: row.revision,
                draft,
              };
        }}
      >
        <fieldset className="digital-editor-fields" disabled={!editable}>
          <div className="grid c2">
            <TitleFields {...input} change={(patch) => setInput({ ...input, ...patch })} />
            <ChoiceInput
              label={t('web.digital_product')}
              value={input.productId}
              choices={[
                optionalChoice,
                ...products.map((product) => ({ value: product.id, label: product.titleFa })),
              ]}
              change={(productId) => setInput({ ...input, productId })}
            />
            <ChoiceInput
              label={t('web.digital_form')}
              value={input.form}
              choices={[optionalChoice, ...availableForms]}
              change={(form) => setInput({ ...input, form })}
            />
            {text('web.digital_duration', 'duration', { numeric: true })}
            {text('web.digital_denomination', 'denomination')}
            {text('web.digital_region', 'region')}
            {text('web.digital_min_qty', 'minimum', { numeric: true, required: true })}
            {text('web.digital_max_qty', 'maximum', { numeric: true, required: true })}
            {editor.mayEdit && (defaults || input.followProduct) && (
              <label>
                <input
                  type="checkbox"
                  checked={input.followProduct}
                  onChange={(event) => setInput({ ...local, followProduct: event.target.checked })}
                />
                {t('web.dp_follow_product')}
              </label>
            )}
            {editor.mayEdit && missingDefault && (
              <Banner tone="warn" slim>
                {t('web.dp_missing_product_price')}
              </Banner>
            )}
            {editor.mayEdit && input.followProduct && dirty && row && (
              <Banner slim>{t('web.dp_review_product_price')}</Banner>
            )}
            <fieldset disabled={input.followProduct} className="digital-editor-fields">
              {editor.mayEdit && (
                <PriceFields
                  context={context}
                  amount={input.amount}
                  input={input.pricing}
                  change={(pricing) => setInput({ ...input, pricing })}
                />
              )}
              {!input.pricing.pricing &&
                text('web.digital_price', 'amount', { numeric: true, required: true })}
              <ChoiceInput
                label={t('web.digital_currency')}
                value={input.currency}
                choices={currencyChoices}
                change={(currency) => setInput({ ...input, currency: currency as CurrencyCode })}
              />
            </fieldset>
            {text('web.digital_stars', 'stars', { numeric: true })}
            {editor.mayEdit && (
              <>
                {text('web.digital_cost', 'cost', { numeric: true })}
                <ChoiceInput
                  label={t('web.digital_cost_currency')}
                  value={input.costCurrency}
                  choices={currencyChoices}
                  change={(costCurrency) =>
                    setInput({ ...input, costCurrency: costCurrency as CurrencyCode })
                  }
                />
              </>
            )}
            <CatalogDateTime
              label={t('web.digital_starts')}
              value={input.starts}
              change={(starts) => setInput({ ...input, starts })}
            />
            <CatalogDateTime
              label={t('web.digital_ends')}
              value={input.ends}
              change={(ends) => setInput({ ...input, ends })}
            />
            {text('web.digital_limit', 'limit', { numeric: true })}
            {text('web.digital_warranty', 'warranty', { numeric: true })}
            <ChoiceInput
              label={t('web.digital_plan')}
              value={input.strategy}
              choices={Object.entries(planLabels).map(([value, label]) => ({
                value,
                label: t(label),
              }))}
              change={(strategy) => setInput({ ...input, strategy: strategy as Plan['strategy'] })}
            />
            {input.strategy !== 'MANUAL' && (
              <ChoiceInput
                label={t('web.digital_reveal')}
                value={input.reveal}
                choices={Object.entries(revealLabels).map(([value, label]) => ({
                  value,
                  label: t(label),
                }))}
                change={(reveal) => setInput({ ...input, reveal: reveal as Plan['revealAfter'] })}
              />
            )}
          </div>
          {mayManageOffers && (
            <fieldset className="digital-editor-fields">
              <legend>{t('web.digital_reseller_offers')}</legend>
              <label>
                <input
                  type="checkbox"
                  checked={input.resellerOffers !== null}
                  onChange={(event) =>
                    setInput({
                      ...input,
                      resellerOnly: false,
                      resellerOffers: event.target.checked ? [] : null,
                    })
                  }
                />
                {t('web.digital_reseller_restrict')}
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={input.resellerOnly}
                  onChange={(event) =>
                    setInput({
                      ...input,
                      resellerOnly: event.target.checked,
                      resellerOffers: event.target.checked
                        ? (input.resellerOffers ?? [])
                        : input.resellerOffers,
                    })
                  }
                />
                {t('web.dp_reseller_only')}
              </label>
              {input.resellerOffers !== null && (
                <TierOffers
                  offers={input.resellerOffers}
                  tiers={tiers.data?.tiers ?? []}
                  currency={input.currency}
                  context={context}
                  retail={retail}
                  onChange={(resellerOffers) => setInput({ ...input, resellerOffers })}
                />
              )}
            </fieldset>
          )}
          <fieldset className="digital-editor-fields">
            <b>{t('web.dsub_editor_title')}</b>
            {input.duration === '' ? (
              <p className="muted small">{t('web.dsub_editor_none')}</p>
            ) : (
              <div className="grid c2">
                <ChoiceInput
                  label={t('web.dsub_rule')}
                  value={input.periodStart}
                  choices={DIGITAL_PERIOD_STARTS.map((value) => ({
                    value,
                    label: t(`web.dsub_rule_${value}`),
                  }))}
                  change={(periodStart) =>
                    setInput({ ...input, periodStart: periodStart as DigitalPeriodStart })
                  }
                />
                <ChoiceInput
                  label={t('web.dsub_editor_reminder')}
                  value={input.reminder}
                  choices={[
                    { value: 'SHOP', label: t('web.dsub_editor_reminder_shop') },
                    { value: 'OWN', label: t('web.dsub_editor_reminder_own') },
                    { value: 'OFF', label: t('web.dsub_remind_never') },
                  ]}
                  change={(reminder) => setInput({ ...input, reminder })}
                />
                {input.reminder === 'OWN' && (
                  <Text
                    label={t('web.dsub_editor_days')}
                    value={input.reminderDays}
                    required
                    change={(reminderDays) => setInput({ ...input, reminderDays })}
                  />
                )}
                {input.reminder === 'OWN' && (
                  <p className="muted small">{t('web.dsub_editor_days_hint')}</p>
                )}
              </div>
            )}
          </fieldset>
          {text('web.digital_terms', 'terms', { multiline: true, required: true })}
          {input.strategy !== 'INVENTORY' &&
            text('web.digital_instructions', 'instructions', { multiline: true, required: true })}
        </fieldset>
      </Editor>
    </>
  );
}
