import { MAX_MONEY_AMOUNT_MINOR, money, type DigitalFormField, type Money } from '@nexa/contracts';
import {
  digitalTermsTextHash,
  type CheckoutVariant,
} from '../../digital-orders/application/digital-order-confirm.service.js';
import { supportsDigitalCheckoutPlan } from '../../digital-fulfillment/domain/checkout-plan.js';

export interface DigitalTelegramOffer {
  readonly id: string;
  readonly revision: number;
  readonly title: string;
  readonly quantity: number;
  readonly min: number;
  readonly max: number;
  readonly total: Money;
  readonly starsAmount: string;
  readonly terms: string;
  readonly termsHash: string;
  readonly form: CheckoutVariant['form'];
  readonly fields: readonly DigitalFormField[];
}

const buttonFields = new Set<DigitalFormField['kind']>([
  'REGION',
  'SINGLE_SELECT',
  'ACKNOWLEDGMENT',
  'QUANTITY',
]);

/** Telegram collects only public inputs offered as buttons. Other forms need a suitable surface. */
export function digitalTelegramOffer(
  variant: CheckoutVariant,
  fields: readonly DigitalFormField[],
  at: Date,
  selected: number | null,
): DigitalTelegramOffer | null {
  const { startsAt, endsAt } = variant.availability;
  const max = Math.min(variant.maxQuantity, 100_000);
  const quantity = selected ?? variant.minQuantity;
  if (
    variant.status !== 'PUBLISHED' ||
    !variant.publishable ||
    !supportsDigitalCheckoutPlan(variant.fulfillmentPlan) ||
    variant.fixedStars === null ||
    (startsAt !== null && at.getTime() < Date.parse(startsAt)) ||
    (endsAt !== null && at.getTime() >= Date.parse(endsAt)) ||
    fields.some(
      (field) => field.classification !== 'PUBLIC_IDENTIFIER' || !buttonFields.has(field.kind),
    ) ||
    !Number.isSafeInteger(quantity) ||
    quantity < variant.minQuantity ||
    quantity > max
  )
    return null;

  const amount = BigInt(variant.price.amountMinor) * BigInt(quantity);
  const stars = BigInt(variant.fixedStars) * BigInt(quantity);
  if (
    amount <= 0n ||
    amount > MAX_MONEY_AMOUNT_MINOR ||
    stars <= 0n ||
    stars > BigInt(Number.MAX_SAFE_INTEGER)
  )
    return null;
  return {
    id: variant.id,
    revision: variant.revision,
    title: variant.titleFa,
    quantity,
    min: variant.minQuantity,
    max,
    total: money(amount, variant.price.currency),
    starsAmount: stars.toString(),
    terms: variant.policy.termsFa,
    termsHash: digitalTermsTextHash(variant.policy.termsFa),
    form: variant.form,
    fields,
  };
}
