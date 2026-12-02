import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  fetchPricePreview,
  fetchResellerAddonPrices,
  fetchServiceAddons,
  saveResellerAddonPrices,
  type ResellerAddonPriceTarget,
} from '../api/client';
import { t } from '../i18n/web.fa';
import { ErrorRef } from '../ui/technical-details';
import { latinDigits } from '../ui/jalali';
import { Banner, Button, Card, Money } from '../ui/kit';
import { messageFor } from './settings';
import { tierPriceAmountOf } from './reseller-tier-prices';

export function ResellerAddonPrices({
  target,
  mayEdit,
  onDirtyChange,
}: {
  target: ResellerAddonPriceTarget;
  mayEdit: boolean;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const [kind, setKind] = useState<'ADD_TRAFFIC' | 'ADD_TIME'>('ADD_TRAFFIC');
  const [cursor, setCursor] = useState<string>();
  const [previewId, setPreviewId] = useState<string>();
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [review, setReview] = useState(false);
  const [submissionKey, setSubmissionKey] = useState('');
  const queryClient = useQueryClient();
  const catalog = useQuery({
    queryKey: ['reseller-addon-catalog', kind, cursor],
    queryFn: () =>
      fetchServiceAddons({ kind, limit: 25, ...(cursor === undefined ? {} : { cursor }) }),
  });
  const addons = catalog.data?.addons ?? [];
  const ids = addons.map((addon) => addon.id);
  const key = ['reseller-addon-prices', target.kind, target.id, ids];
  const rules = useQuery({
    queryKey: key,
    queryFn: () => fetchResellerAddonPrices(target, ids),
    enabled: ids.length > 0,
  });
  const previewKey = ['reseller-addon-preview', target.id, kind, previewId];
  const preview = useQuery({
    queryKey: previewKey,
    queryFn: () =>
      fetchPricePreview({ purpose: kind, addonId: previewId ?? '', customerId: target.id }),
    enabled: target.kind === 'individual' && previewId !== undefined && ids.includes(previewId),
  });
  const dirty = Object.keys(edits).length > 0;
  const changes = addons.flatMap<Parameters<typeof saveResellerAddonPrices>[1]['prices'][number]>(
    (addon) => {
      const edit = edits[addon.id];
      if (edit === undefined) return [];
      const amount = latinDigits(edit).trim() === '0' ? '0' : tierPriceAmountOf(edit);
      if (amount === null) return [{ addonId: addon.id, price: null }];
      if (
        amount === 'INVALID' ||
        addon.priceCurrency === null ||
        addon.priceAmount === null ||
        addon.status !== 'ACTIVE' ||
        BigInt(amount) > BigInt(addon.priceAmount)
      )
        return [];
      return [
        {
          addonId: addon.id,
          price: { amountMinor: amount, currency: addon.priceCurrency },
          ...(amount === '0' ? { authorizeZero: true } : {}),
        },
      ];
    },
  );
  const save = useMutation({
    retry: false,
    mutationFn: () =>
      saveResellerAddonPrices(target, { idempotencyKey: submissionKey, prices: changes }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: key });
      await queryClient.invalidateQueries({ queryKey: previewKey });
      setEdits({});
      setReview(false);
      onDirtyChange(false);
    },
  });
  const queryError = catalog.error ?? rules.error;
  return (
    <Card title={t('web.addon_prices_title')}>
      <div className="stack">
        <p>{t('web.addon_prices_precedence')}</p>
        <div className="btn-group">
          <Button
            size="sm"
            disabled={dirty || kind === 'ADD_TRAFFIC'}
            onClick={() => {
              setKind('ADD_TRAFFIC');
              setCursor(undefined);
            }}
          >
            {t('web.addon_prices_traffic')}
          </Button>
          <Button
            size="sm"
            disabled={dirty || kind === 'ADD_TIME'}
            onClick={() => {
              setKind('ADD_TIME');
              setCursor(undefined);
            }}
          >
            {t('web.addon_prices_time')}
          </Button>
        </div>
        {queryError !== null && (
          <Banner tone="danger">
            {messageFor(queryError)}
            <ErrorRef error={queryError} />
          </Banner>
        )}
        {(catalog.isPending || (ids.length > 0 && rules.isPending)) && <p>{t('web.loading')}</p>}
        {catalog.isSuccess && ids.length === 0 && <p>{t('web.addon_prices_empty')}</p>}
        {rules.isSuccess &&
          addons.map((addon) => {
            const price = rules.data.items.find((row) => row.addonId === addon.id);
            const own = (target.kind === 'tier' ? price?.tier : price?.individual) ?? null;
            const inherited = target.kind === 'individual' ? price?.tier : null;
            const list =
              addon.priceAmount === null || addon.priceCurrency === null
                ? null
                : { amountMinor: addon.priceAmount, currency: addon.priceCurrency };
            const unavailable = addon.status !== 'ACTIVE' || list === null;
            return (
              <div className="field" key={addon.id}>
                <label htmlFor={`addon-price-${addon.id}`}>{addon.title}</label>
                {list !== null && (
                  <p>
                    {t('web.addon_prices_standard')} <Money value={list} />
                  </p>
                )}
                {unavailable && <p>{t('web.addon_prices_unavailable')}</p>}
                {own !== null ? (
                  <p>
                    {t('web.addon_prices_fixed')} <Money value={own} />
                  </p>
                ) : (
                  <p>
                    {t('web.addon_prices_inherited')}{' '}
                    {inherited != null && <Money value={inherited} />}
                  </p>
                )}
                {!unavailable && target.kind === 'tier' && price?.tierEffective != null && (
                  <p>
                    {t('web.addon_prices_tier_effective')} <Money value={price.tierEffective} />{' '}
                    {price.tierRule === 'FIXED'
                      ? t('web.addon_prices_tier_rule')
                      : price.tierRule === 'PERCENTAGE'
                        ? t('web.reseller_pricing_percentage')
                        : t('web.addon_prices_standard')}
                  </p>
                )}
                {!unavailable && target.kind === 'individual' && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      setPreviewId((before) => (before === addon.id ? undefined : addon.id))
                    }
                  >
                    {t('web.addon_prices_effective')}
                  </Button>
                )}
                {previewId === addon.id && preview.isPending && <p>{t('web.loading')}</p>}
                {previewId === addon.id && preview.isError && (
                  <Banner tone="danger">
                    {messageFor(preview.error)}
                    <ErrorRef error={preview.error} />
                  </Banner>
                )}
                {previewId === addon.id && preview.data !== undefined && (
                  <p>
                    {t('web.addon_prices_effective')}{' '}
                    <Money value={preview.data.quote.finalAmount} />{' '}
                    {preview.data.quote.trace.some(({ step }) => step === 'USER_OVERRIDE')
                      ? t('web.addon_prices_individual_rule')
                      : preview.data.quote.trace.some(({ step }) => step === 'TIER_PRICE')
                        ? t('web.addon_prices_tier_rule')
                        : t('web.addon_prices_standard')}
                  </p>
                )}
                {mayEdit && unavailable && own !== null && (
                  <Button
                    size="sm"
                    disabled={review || save.isPending}
                    onClick={() => {
                      setEdits((before) => ({ ...before, [addon.id]: '' }));
                      onDirtyChange(true);
                    }}
                  >
                    {t('web.addon_prices_remove')}
                  </Button>
                )}
                {mayEdit && !unavailable && (
                  <input
                    className="input"
                    id={`addon-price-${addon.id}`}
                    dir="ltr"
                    inputMode="numeric"
                    disabled={review || save.isPending}
                    value={edits[addon.id] ?? own?.amountMinor ?? ''}
                    onChange={(event) => {
                      const value = event.target.value;
                      setEdits((before) => ({ ...before, [addon.id]: value }));
                      onDirtyChange(true);
                    }}
                  />
                )}
              </div>
            );
          })}
        {dirty && changes.length !== Object.keys(edits).length && (
          <Banner tone="danger">{t('web.addon_prices_invalid')}</Banner>
        )}
        {save.isError && (
          <Banner tone="danger">
            {messageFor(save.error)}
            <ErrorRef error={save.error} />
          </Banner>
        )}
        {save.isSuccess && !dirty && (
          <Banner tone="ok">
            {t(save.data.updated === 0 ? 'web.addon_prices_unchanged' : 'web.addon_prices_saved')}
          </Banner>
        )}
        {review && (
          <Banner tone="warn">
            <p>{t('web.addon_prices_confirm')}</p>
            <ul>
              {changes.map((change) => (
                <li key={change.addonId}>
                  {addons.find((addon) => addon.id === change.addonId)?.title}{' '}
                  {change.price === null ? (
                    t('web.addon_prices_inherited')
                  ) : (
                    <Money value={change.price} />
                  )}
                </li>
              ))}
            </ul>
          </Banner>
        )}
        <div className="btn-group">
          {dirty && (
            <Button
              disabled={save.isPending}
              onClick={() => {
                setEdits({});
                setReview(false);
                onDirtyChange(false);
              }}
            >
              {t('web.addon_prices_discard')}
            </Button>
          )}
          {dirty && !review && (
            <Button
              disabled={changes.length !== Object.keys(edits).length}
              onClick={() => {
                setSubmissionKey(crypto.randomUUID());
                setReview(true);
              }}
            >
              {t('web.addon_prices_review')}
            </Button>
          )}
          {review && (
            <Button disabled={save.isPending} onClick={() => save.mutate()}>
              {t('web.addon_prices_save')}
            </Button>
          )}
          {cursor !== undefined && (
            <Button disabled={dirty} onClick={() => setCursor(undefined)}>
              {t('web.addon_prices_first_page')}
            </Button>
          )}
          {catalog.data?.nextCursor != null && (
            <Button
              disabled={dirty}
              onClick={() => setCursor(catalog.data?.nextCursor ?? undefined)}
            >
              {t('web.addon_prices_next_page')}
            </Button>
          )}
        </div>
      </div>
    </Card>
  );
}
