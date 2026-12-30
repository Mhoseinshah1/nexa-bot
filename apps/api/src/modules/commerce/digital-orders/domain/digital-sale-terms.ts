import {
  digitalDiscountMinor,
  digitalPrice,
  rateToDecimalText,
  type DigitalVariant,
  type FxQuote,
  type DigitalRateView,
  type DigitalPricingRule,
} from '@nexa/contracts';

export interface DigitalSaleTerms {
  readonly price: DigitalVariant['price'];
  readonly fixedStars: DigitalVariant['fixedStars'];
  readonly tierId: string | null;
  readonly minQuantity?: number;
  readonly comparison?: DigitalVariant['price'];
  readonly pricing?: {
    rule: DigitalPricingRule | null;
    rate: DigitalRateView | null;
    discountBps: string | null;
    retailMinor: string | null;
  };
}

export function needsDigitalRate(variant: DigitalVariant, tierId: string | null, compare = false) {
  const offers = variant.policy.resellerOffers;
  const offer = tierId === null ? undefined : offers?.find((o) => o.tierId === tierId);
  if ((tierId !== null && offers != null && !offer) || (variant.policy.resellerOnly && !offer))
    return false;
  return (
    offer?.pricing?.conversion?.source === 'CENTRAL' ||
    ((!offer || !!offer.discountBps || (compare && !!offer.compareRetail)) &&
      variant.policy.pricing?.conversion?.source === 'CENTRAL')
  );
}

export function digitalSaleTerms(
  variant: DigitalVariant,
  tierId: string | null,
  now: Date,
  quote: FxQuote | null,
): DigitalSaleTerms | null {
  const { resellerOffers: offers, pricing, resellerOnly } = variant.policy;
  const offer = tierId === null ? undefined : offers?.find((o) => o.tierId === tierId);
  if ((tierId !== null && offers != null && !offer) || (resellerOnly && !offer)) return null;
  const currency = variant.price.currency;
  const rate: DigitalRateView | null =
    quote?.baseAsset === 'USDT'
      ? {
          currency: quote.quoteCurrency,
          source: quote.source,
          rate: rateToDecimalText(quote.rate),
          fetchedAt: quote.fetchedAt.toISOString(),
          quoteId: quote.quoteId,
          state: quote.state,
          policyVersion: quote.policyVersion,
        }
      : null;
  const retail = pricing
    ? digitalPrice(pricing, currency, variant.cost, rate, now)
    : variant.price.amountMinor === '0'
      ? null
      : { ...variant.price, rate: null };
  // An independent tier price never falls back to retail, including during an FX outage.
  const rule = offer ? (offer.pricing ?? null) : (pricing ?? null);
  const selected = !offer
    ? retail
    : rule
      ? digitalPrice(rule, currency, variant.cost, rate, now)
      : offer.discountBps
        ? retail
          ? { ...retail, amountMinor: digitalDiscountMinor(retail.amountMinor, offer.discountBps) }
          : null
        : { amountMinor: offer.amountMinor, currency, rate: null };
  if (!selected || BigInt(selected.amountMinor) <= 0n) return null;
  return {
    price: { amountMinor: selected.amountMinor, currency },
    fixedStars: offer ? offer.fixedStars : variant.fixedStars,
    tierId: offer?.tierId ?? null,
    ...(offer?.minQuantity
      ? { minQuantity: Math.max(variant.minQuantity, offer.minQuantity) }
      : {}),
    ...(offer?.compareRetail && retail
      ? { comparison: { amountMinor: retail.amountMinor, currency } }
      : {}),
    ...(rule || offer?.discountBps
      ? {
          pricing: {
            rule: offer?.discountBps ? (pricing ?? null) : rule,
            rate: selected.rate,
            discountBps: offer?.discountBps ?? null,
            retailMinor: offer?.discountBps ? (retail?.amountMinor ?? null) : null,
          },
        }
      : {}),
  };
}
