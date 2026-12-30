import { useState } from 'react';
import { CURRENCY_CODES, type CurrencyCode } from '@nexa/contracts';
import { latinDigits } from '../../ui/jalali';
import { PriceFields, useDigitalRate, type PricingInput } from './pricing';
import { t } from '../../i18n/web.fa';
import { ChoiceInput, optional, optionalChoice, Text, TitleFields } from './controls';
import { Editor, type CategoryRow, type EditorBase, type ProductRow } from './editor';

const emptyTitles = { titleFa: '', titleEn: null };
const emptyCategory = { ...emptyTitles, parentId: null, sortOrder: 0 };
const emptyProduct = {
  ...emptyTitles,
  categoryId: '',
  descriptionFa: null,
  sortOrder: 0,
  mediaFileIds: [],
};

export function CategoryEditor({
  defaultParent = null,
  row,
  categories,
  ...editor
}: EditorBase & {
  defaultParent?: string | null;
  row: CategoryRow | null;
  categories: CategoryRow[];
}) {
  const initial =
    row === null
      ? { ...emptyCategory, parentId: defaultParent }
      : {
          titleFa: row.titleFa,
          titleEn: row.titleEn,
          parentId: row.parentId,
          sortOrder: row.sortOrder,
        };
  const [draft, setDraft] = useState(initial);
  const { parentId, ...editable } = draft;
  return (
    <Editor
      {...editor}
      initial={initial}
      value={draft}
      command={() =>
        row === null
          ? { action: 'CREATE_CATEGORY', draft }
          : { action: 'UPDATE_CATEGORY', id: row.id, draft: editable }
      }
    >
      <div className="grid c2">
        <TitleFields {...draft} change={(patch) => setDraft({ ...draft, ...patch })} />
        {row === null && (
          <ChoiceInput
            label={t('web.digital_parent')}
            value={parentId ?? ''}
            choices={[
              { value: '', label: t('web.digital_root') },
              ...categories
                .filter((category) => category.depth < 2)
                .map((category) => ({ value: category.id, label: category.titleFa })),
            ]}
            change={(value) => setDraft({ ...draft, parentId: value || null })}
          />
        )}
        <Text
          label={t('web.digital_sort')}
          type="number"
          value={String(draft.sortOrder)}
          change={(value) => setDraft({ ...draft, sortOrder: Number(value) })}
          required
        />
      </div>
    </Editor>
  );
}

export function ProductEditor({
  defaultCategory = '',
  row,
  categories,
  ...editor
}: EditorBase & {
  defaultCategory?: string;
  row: ProductRow | null;
  categories: CategoryRow[];
}) {
  const initial =
    row === null
      ? { ...emptyProduct, categoryId: defaultCategory }
      : {
          titleFa: row.titleFa,
          titleEn: row.titleEn,
          categoryId: row.categoryId,
          descriptionFa: row.descriptionFa,
          sortOrder: row.sortOrder,
          mediaFileIds: row.mediaFileIds,
        };
  const [draft, setDraft] = useState(initial);
  const defaults = row?.productPricing;
  const initialPrice = {
    enabled: !!defaults,
    amount: defaults?.price.amountMinor ?? '',
    currency: defaults?.price.currency ?? ('IRT' as CurrencyCode),
    input: { pricing: defaults?.pricing ?? null, discountBps: null } as PricingInput,
  };
  const [price, setPrice] = useState(initialPrice);
  const rate = useDigitalRate(
    editor.mayEdit && price.enabled && price.input.pricing?.conversion?.source === 'CENTRAL',
  );
  const [media, setMedia] = useState(initial.mediaFileIds.join('\n'));
  return (
    <Editor
      {...editor}
      initial={{ ...initial, price: initialPrice, media: initial.mediaFileIds.join('\n') }}
      value={{ ...draft, price, media }}
      command={() => {
        const payload = {
          ...draft,
          ...(price.enabled
            ? {
                productPricing: {
                  price: {
                    amountMinor: price.input.pricing ? '0' : price.amount,
                    currency: price.currency,
                  },
                  pricing: price.input.pricing,
                },
              }
            : defaults
              ? { productPricing: null }
              : {}),
          mediaFileIds: media
            .split('\n')
            .map((id) => id.trim())
            .filter(Boolean),
        };
        return row === null
          ? { action: 'CREATE_PRODUCT', draft: payload }
          : {
              action: 'UPDATE_PRODUCT',
              ...(defaults ? { expectedProductPricing: defaults } : {}),
              id: row.id,
              draft: payload,
            };
      }}
    >
      <div className="grid c2">
        <TitleFields {...draft} change={(patch) => setDraft({ ...draft, ...patch })} />
        <ChoiceInput
          label={t('web.digital_category')}
          value={draft.categoryId}
          choices={[
            optionalChoice,
            ...categories.map((category) => ({ value: category.id, label: category.titleFa })),
          ]}
          change={(categoryId) => setDraft({ ...draft, categoryId })}
        />
        <Text
          label={t('web.digital_sort')}
          type="number"
          value={String(draft.sortOrder)}
          change={(value) => setDraft({ ...draft, sortOrder: Number(value) })}
          required
        />
      </div>
      <Text
        label={t('web.digital_description')}
        value={draft.descriptionFa ?? ''}
        change={(value) => setDraft({ ...draft, descriptionFa: optional(value) })}
        multiline
      />
      {editor.mayEdit && (
        <>
          <label>
            <input
              type="checkbox"
              checked={price.enabled}
              onChange={(event) => setPrice({ ...price, enabled: event.target.checked })}
            />
            {t('web.dp_product_price')}
          </label>
          {price.enabled && (
            <div className="grid c2">
              <small>{t('web.dp_product_hint')}</small>
              <ChoiceInput
                label={t('web.digital_currency')}
                value={price.currency}
                choices={CURRENCY_CODES.map((value) => ({ value, label: value }))}
                change={(currency) => setPrice({ ...price, currency: currency as CurrencyCode })}
              />
              <PriceFields
                context={{ currency: price.currency, cost: null, rate }}
                amount={price.amount}
                input={price.input}
                change={(input) => setPrice({ ...price, input })}
              />
              {!price.input.pricing && (
                <Text
                  label={t('web.digital_price')}
                  value={price.amount}
                  required
                  change={(amount) => setPrice({ ...price, amount: latinDigits(amount) })}
                />
              )}
              {price.input.pricing?.amount === null && <small>{t('web.dp_product_cost')}</small>}
            </div>
          )}
        </>
      )}
      <Text label={t('web.digital_media')} value={media} change={setMedia} multiline />
    </Editor>
  );
}
