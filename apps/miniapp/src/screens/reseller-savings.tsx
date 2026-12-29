import { formatLatinPercent, type MiniAppResellerSavings } from '@nexa/contracts';
import { money } from '../format.js';
import { t } from '../i18n/t.js';

export function ResellerSavings({
  value,
  compact = false,
}: {
  compact?: boolean;
  value?: MiniAppResellerSavings | undefined;
}) {
  if (value === undefined) return null;
  const percent = formatLatinPercent(
    BigInt(value.saved.amountMinor),
    BigInt(value.listPrice.amountMinor),
  );
  if (percent === null) return null;
  if (compact)
    return (
      <span className="reseller-savings muted">{t('miniapp.reseller_short', { percent })}</span>
    );
  return (
    <span className="reseller-savings muted">
      <s>{t('miniapp.reseller_base_price', { price: money(value.listPrice) })}</s>
      <span>{t('miniapp.reseller_your_price', { price: money(value.resellerPrice) })}</span>
      <span>{t('miniapp.reseller_saved', { amount: money(value.saved), percent })}</span>
    </span>
  );
}
