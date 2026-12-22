import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type { ResellerPromotionResponse, ResellerPromotionState } from '@nexa/contracts';
import { fetchResellerPromotion } from '../api/client';
import { formatTimestamp } from '../format';
import { t, type WebKey } from '../i18n/web.fa';
import { Banner, Card, KV, Money, Progress, StateSwitch, type Tone } from '../ui/kit';

const STATE_TEXT: Readonly<Record<ResellerPromotionState, WebKey>> = {
  NOT_ACTIVE: 'web.reseller_promotion_not_active',
  TIER_UNRANKED: 'web.reseller_promotion_tier_unranked',
  HIGHEST_TIER: 'web.reseller_promotion_highest_tier',
  MONTH_EVALUATION_PENDING: 'web.reseller_promotion_month_pending',
  PROMOTION_DUE: 'web.reseller_promotion_due',
  SALES_BEFORE_ASSIGNMENT: 'web.reseller_promotion_before_assignment',
  SALES_IN_OTHER_CURRENCY: 'web.reseller_promotion_other_currency',
  BELOW_THRESHOLD: 'web.reseller_promotion_below',
};

/** The ones an administrator can put right, or should at least notice. */
const STATE_TONE: Readonly<Partial<Record<ResellerPromotionState, Tone>>> = {
  TIER_UNRANKED: 'warn',
  SALES_BEFORE_ASSIGNMENT: 'warn',
  SALES_IN_OTHER_CURRENCY: 'warn',
};

type WireAmount = NonNullable<ResellerPromotionResponse['achieved']>;

function Amount({ value }: { value: WireAmount | null }) {
  return value === null ? (
    <>{t('web.reseller_promotion_none')}</>
  ) : (
    <Money value={{ amountMinor: value.amount, currency: value.currency }} />
  );
}

/**
 * W03: «وضعیت ارتقای سطح» — where a reseller stands on the way to the next tier and the one
 * reason they have not moved. Everything is the API's answer; nothing here decides or writes.
 */
export function ResellerPromotionCard({ customerId }: { customerId: string }) {
  const query = useQuery({
    queryKey: ['reseller-promotion', customerId],
    queryFn: () => fetchResellerPromotion(customerId),
  });
  const data = query.data;
  return (
    <Card title={t('web.reseller_promotion_title')} hint={t('web.reseller_promotion_hint')}>
      <StateSwitch query={query}>{data !== undefined && <Standing data={data} />}</StateSwitch>
    </Card>
  );
}

function Standing({ data }: { data: ResellerPromotionResponse }) {
  const { next } = data;
  const facts: [ReactNode, ReactNode][] = [[t('web.reseller_promotion_tier'), data.tier.name]];
  if (next !== null) {
    facts.push(
      [t('web.reseller_promotion_next'), next.name],
      [t('web.reseller_promotion_threshold'), <Amount key="threshold" value={next.threshold} />],
      [t('web.reseller_promotion_achieved'), <Amount key="achieved" value={data.achieved} />],
      [t('web.reseller_promotion_remaining'), <Amount key="remaining" value={data.remaining} />],
    );
  }
  if (data.state === 'SALES_BEFORE_ASSIGNMENT') {
    facts.push(
      [t('web.reseller_promotion_month'), <Amount key="month" value={data.monthAchieved} />],
      [t('web.reseller_promotion_counted_from'), formatTimestamp(data.countedFrom)],
    );
  }
  for (const sale of data.otherCurrencySales) {
    facts.push([
      t('web.reseller_promotion_other_sales'),
      <Amount key={sale.currency} value={sale} />,
    ]);
  }
  return (
    <>
      <Banner tone={STATE_TONE[data.state] ?? 'info'}>{t(STATE_TEXT[data.state])}</Banner>
      <KV items={facts} />
      {next?.threshold != null && data.achieved !== null && (
        <Progress
          value={BigInt(data.achieved.amount)}
          max={BigInt(next.threshold.amount)}
          label={t('web.reseller_promotion_bar')}
        />
      )}
      {data.unrankedTiers.length > 0 && (
        <p className="muted small">
          {t('web.reseller_promotion_unranked_tiers').replace(
            '{tiers}',
            data.unrankedTiers.map(({ name }) => name).join(t('web.list_separator')),
          )}
        </p>
      )}
      {data.mixedCurrencies && (
        <Banner tone="warn">{t('web.reseller_promotion_mixed_currencies')}</Banner>
      )}
    </>
  );
}
