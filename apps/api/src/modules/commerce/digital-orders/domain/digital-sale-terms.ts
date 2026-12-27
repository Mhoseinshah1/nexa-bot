import type { DigitalVariant } from '@nexa/contracts';

export interface DigitalSaleTerms {
  readonly price: DigitalVariant['price'];
  readonly fixedStars: DigitalVariant['fixedStars'];
  readonly tierId: string | null;
}

export function digitalSaleTerms(
  variant: DigitalVariant,
  tierId: string | null,
): DigitalSaleTerms | null {
  const offers = variant.policy.resellerOffers;
  if (tierId === null || offers == null) {
    return { price: variant.price, fixedStars: variant.fixedStars, tierId: null };
  }
  const offer = offers.find((candidate) => candidate.tierId === tierId);
  if (offer === undefined) return null;
  return {
    price: { ...variant.price, amountMinor: offer.amountMinor },
    fixedStars: offer.fixedStars,
    tierId,
  };
}
