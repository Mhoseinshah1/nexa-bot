import { useQuery } from '@tanstack/react-query';
import {
  convertQuoteCurrency,
  digitalPricingRuleSchema,
  digitalPrice,
  digitalDiscountMinor,
  type DigitalPricingRule,
  type DigitalMoneyInput,
  type DigitalRateView,
  type CurrencyCode,
} from '@nexa/contracts';
import { fetchFxStatus } from '../../api/client';
import { formatDate, formatMoneyText } from '../../format';
import { t } from '../../i18n/web.fa';
import { Banner } from '../../ui/kit';
import { normaliseDigits as numeric } from '../../reseller/money-input';
import { ChoiceInput, CatalogDateTime, Text } from './controls';

export type PricingInput = { pricing: DigitalPricingRule | null; discountBps: string | null };
export type PricingContext = {
  currency: CurrencyCode;
  cost: DigitalMoneyInput | null;
  rate: DigitalRateView | null;
  retailConversion?: DigitalPricingRule['conversion'];
};
const central = { source: 'CENTRAL', asset: 'USDT', allowStale: false } as const;
const nonnegative = (s: string) => /^(0|[1-9][0-9]{0,14})$/u.test(s);
const fieldLabels = {
  markupBps: 'web.dp_markup',
  fixedMinor: 'web.dp_fixed_markup',
  feesMinor: 'web.dp_fees',
  minimumMinor: 'web.dp_floor',
  roundToMinor: 'web.dp_round',
} as const;
export function useDigitalRate(enabled: boolean): DigitalRateView | null {
  const { data, isError } = useQuery({
    queryKey: ['fx-status'],
    queryFn: fetchFxStatus,
    enabled,
    retry: false,
    refetchInterval: enabled ? 15000 : false,
    staleTime: 0,
  });
  if (!enabled || isError || !data?.enabled || !data.quote || data.baseAsset !== 'USDT')
    return null;
  return { ...data.quote, currency: data.quoteCurrency, state: data.state };
}
export function preview(
  input: PricingInput,
  amount: string,
  context: PricingContext,
  retail?: string | null,
) {
  const { pricing, discountBps } = input;
  if (discountBps !== null)
    return retail && /^[1-9][0-9]{0,3}$/u.test(discountBps)
      ? digitalDiscountMinor(retail, discountBps)
      : null;
  if (!pricing) return nonnegative(amount) && amount !== '0' ? amount : null;
  const parsed = digitalPricingRuleSchema.safeParse(pricing);
  return parsed.success
    ? (digitalPrice(parsed.data, context.currency, context.cost, context.rate, new Date())
        ?.amountMinor ?? null)
    : null;
}
// Compare a whole minor-unit sale against the unmarked acquisition cost.
// Rounding the cost up to ONE minor unit preserves the strict comparison.
function comparableCost(context: PricingContext, rule: DigitalPricingRule | null) {
  const { cost, currency, rate, retailConversion } = context;
  if (!cost || !nonnegative(cost.amountMinor)) return null;
  if (cost.currency === currency || cost.amountMinor === '0') return cost.amountMinor;
  if (
    (cost.currency === 'IRR' || cost.currency === 'IRT') &&
    (currency === 'IRR' || currency === 'IRT')
  ) {
    const { mantissa, scale } = convertQuoteCurrency(
      { mantissa: BigInt(cost.amountMinor), scale: 0 },
      cost.currency,
      currency,
    );
    const divisor = 10n ** BigInt(scale);
    return ((mantissa + divisor - 1n) / divisor).toString();
  }
  const conversion = rule?.conversion ?? retailConversion;
  if (!conversion || conversion.asset !== cost.currency) return null;
  const basis = digitalPricingRuleSchema.safeParse({
    amount: null,
    conversion,
    markupBps: '0',
    fixedMinor: '0',
    feesMinor: '0',
    minimumMinor: '0',
    roundToMinor: '1',
  });
  return basis.success
    ? (digitalPrice(basis.data, currency, cost, rate, new Date())?.amountMinor ?? null)
    : null;
}

export function PriceFields({
  input,
  amount,
  context,
  retail,
  change,
}: {
  input: PricingInput;
  amount: string;
  context: PricingContext;
  retail?: string | null;
  change: (next: PricingInput) => void;
}) {
  const { pricing: rule, discountBps } = input;
  const { cost, currency, rate } = context;
  const estimated = preview(input, amount, context, retail);
  const conversion = rule?.conversion;
  const basis = comparableCost(context, rule);
  const patch = (next: Partial<DigitalPricingRule>) => {
    if (rule) change({ ...input, pricing: { ...rule, ...next } });
  };
  const kind =
    discountBps !== null ? 'DISCOUNT' : !rule ? 'FIXED' : rule.amount === null ? 'COST' : 'FX';
  const options = [
    { value: 'FIXED', label: t('web.dp_fixed') },
    { value: 'FX', label: t('web.dp_foreign') },
    retail === undefined
      ? { value: 'COST', label: t('web.dp_cost') }
      : { value: 'DISCOUNT', label: t('web.dp_discount') },
  ];
  const manual = conversion?.source === 'MANUAL' ? conversion : null;
  return (
    <>
      <ChoiceInput
        label={t('web.dp_method')}
        value={kind}
        choices={options}
        change={(mode) =>
          change({
            discountBps: mode === 'DISCOUNT' ? '' : null,
            pricing:
              mode === 'FX' || mode === 'COST'
                ? {
                    amount: mode === 'COST' ? null : '',
                    conversion: mode === 'COST' ? null : central,
                    markupBps: '0',
                    fixedMinor: '0',
                    feesMinor: '0',
                    minimumMinor: '0',
                    roundToMinor: '1',
                  }
                : null,
          })
        }
      />
      {discountBps !== null && (
        <Text
          label={t('web.dp_reduction')}
          value={discountBps}
          required
          change={(v) => change({ ...input, discountBps: numeric(v) })}
        />
      )}
      {rule && (
        <>
          {rule.amount !== null && (
            <Text
              label={t('web.dp_base')}
              value={rule.amount}
              required
              change={(v) => patch({ amount: numeric(v) })}
            />
          )}
          <ChoiceInput
            label={t('web.dp_source')}
            value={!conversion ? 'LOCAL' : manual ? manual.asset : 'CENTRAL'}
            choices={[
              ...(rule.amount === null ? [{ value: 'LOCAL', label: t('web.dp_local') }] : []),
              { value: 'CENTRAL', label: t('web.dp_central') },
              ...(['USDT', 'USD'] as const).map((value) => ({
                value,
                label: t('web.dp_manual') + ' · ' + value,
              })),
            ]}
            change={(v) =>
              patch({
                conversion:
                  v === 'LOCAL'
                    ? null
                    : v === 'CENTRAL'
                      ? central
                      : {
                          source: 'MANUAL',
                          asset: v === 'USD' ? 'USD' : 'USDT',
                          rate: '',
                          asOf: '',
                          expiresAt: '',
                        },
              })
            }
          />
          {manual && (
            <>
              <Text
                label={t('web.dp_rate') + ' · ' + currency}
                value={manual.rate}
                required
                change={(v) => patch({ conversion: { ...manual, rate: numeric(v) } })}
              />
              <CatalogDateTime
                label={t('web.dp_asof')}
                value={manual.asOf.slice(0, 16)}
                change={(v) => patch({ conversion: { ...manual, asOf: v ? v + ':00.000Z' : '' } })}
              />
              <CatalogDateTime
                label={t('web.dp_expiry')}
                value={manual.expiresAt.slice(0, 16)}
                change={(v) =>
                  patch({ conversion: { ...manual, expiresAt: v ? v + ':00.000Z' : '' } })
                }
              />
            </>
          )}
          {conversion?.source === 'CENTRAL' && (
            <>
              <label>
                <input
                  type="checkbox"
                  checked={conversion.allowStale}
                  onChange={(event) =>
                    patch({ conversion: { ...conversion, allowStale: event.target.checked } })
                  }
                />
                {t('web.dp_stale')}
              </label>
              {rate && (
                <small>
                  {rate.source} · {rate.rate} {rate.currency} · {formatDate(rate.fetchedAt)} ·{' '}
                  {t(
                    rate.state === 'FRESH'
                      ? 'web.dp_fresh'
                      : rate.state === 'STALE_ALLOWED'
                        ? 'web.dp_old'
                        : 'web.dp_unavailable',
                  )}
                </small>
              )}
            </>
          )}
          {(Object.keys(fieldLabels) as (keyof typeof fieldLabels)[]).map((field) => (
            <Text
              key={field}
              label={t(fieldLabels[field])}
              value={rule[field]}
              required
              change={(v) => patch({ [field]: numeric(v) })}
            />
          ))}
        </>
      )}
      {estimated ? (
        <>
          <p>
            {t('web.dp_preview')} · {formatMoneyText({ amountMinor: estimated, currency })}
          </p>
          {cost && nonnegative(cost.amountMinor) && basis === null && (
            <Banner tone="warn" slim>
              {t('web.dp_cost_unavailable')}
            </Banner>
          )}
          {basis !== null && BigInt(basis) > BigInt(estimated) && (
            <Banner tone="warn" slim>
              {t(retail === undefined ? 'web.dp_below_cost' : 'web.digital_reseller_below_cost')}
            </Banner>
          )}
        </>
      ) : (
        kind !== 'FIXED' && (
          <Banner tone="warn" slim>
            {t('web.dp_unavailable')}
          </Banner>
        )
      )}
    </>
  );
}
