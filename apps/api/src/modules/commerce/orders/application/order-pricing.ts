import {
  PRICING_PRECEDENCE,
  clampDiscount,
  money,
  zero,
  type Money,
  type PriceQuote,
  type PriceQuoteStep,
  type PriceQuoteWire,
} from '@nexa/contracts';
import type { ProductRecord } from '../../catalog/application/ports.js';
import type { OrderTotalsRecord } from './ports.js';

/**
 * The rule label a `BASE_PRICE` step carries when nothing but the list price applied.
 *
 * A constant rather than a literal at the call site: it is written into every order's
 * quote trace and read back by a support conversation, so it must be the same string
 * for every order priced this way.
 */
export const BASE_PRICE_RULE_LABEL = "The product's list price";

/**
 * The BASE of every quote: the one step Phase 4B owns.
 *
 * `PRICING_PRECEDENCE` declares six steps and this applies exactly one of them.
 * `PROMOTIONAL_DISCOUNT` is WP8's, applied on top of this by
 * `pricing/domain/pricing-engine.ts`; tiers, panel adjustments, custom formulas and
 * per-user overrides still have no rules behind them, and implementing a step with no
 * rule would put a step into the trace that says a rule fired when none did.
 *
 * What this DOES do is produce a real quote with a real trace. `pricing.ts` calls the
 * trace mandatory — "a quote without a trace is not a quote" — so the one step that
 * genuinely applied is recorded with `ruleId: null`, which the contract defines as
 * "the step applied a default". A later phase adds steps AFTER this one; it never has
 * to go back and invent the base step's provenance.
 *
 * `effect` is read from `PRICING_PRECEDENCE` rather than written as `'REPLACES'` here,
 * so a contract change to the precedence table shows up in this trace instead of
 * silently disagreeing with it.
 */
export function quoteProduct(
  product: ProductRecord,
  price: Money,
  quantity: number,
  quotedAt: Date,
): OrderTotalsRecord {
  return quoteLine(product.id, price, quantity, quotedAt);
}

/**
 * The same `BASE_PRICE` step, from a line rather than a product row (WP8 P6).
 *
 * A draft re-quoted for a discount code is priced from its OWN snapshot — the unit price
 * and quantity the customer was shown — never from today's product, which may have been
 * re-priced since. So the base has to be computable from those two facts and the product
 * id alone, and `quoteProduct` is now this with the id read off the row.
 */
export function quoteLine(
  productId: ProductRecord['id'],
  price: Money,
  quantity: number,
  quotedAt: Date,
): OrderTotalsRecord {
  const basePrecedence = PRICING_PRECEDENCE[0];
  if (basePrecedence === undefined || basePrecedence.step !== 'BASE_PRICE') {
    // The precedence table is frozen data and BASE_PRICE leads it. If that ever stops
    // being true, this engine is pricing against a table it no longer understands, and
    // failing loudly is the only honest option — a silent fallback would mint prices.
    throw new Error('PRICING_PRECEDENCE no longer begins with BASE_PRICE.');
  }

  const currency = price.currency;
  const subtotal = money(price.amountMinor * BigInt(quantity), currency);

  /*
   * Zero discount, and not a step.
   *
   * `PROMOTIONAL_DISCOUNT` is a step that did not fire, and a trace entry for a step
   * that did not fire is noise that later reads as evidence a discount was considered.
   * The clamp is still applied, because `clampDiscount` is the contract's statement
   * that a total is never negative and routing through it here means the one place
   * that computes an order total cannot be the place that forgets.
   */
  const discountMinor = clampDiscount(subtotal.amountMinor, 0n);
  const total = money(subtotal.amountMinor - discountMinor, currency);

  const step: PriceQuoteStep = {
    step: 'BASE_PRICE',
    effect: basePrecedence.effect,
    ruleId: null,
    ruleLabel: BASE_PRICE_RULE_LABEL,
    amountBefore: zero(currency),
    amountAfter: subtotal,
  };

  const quote: PriceQuote = {
    productId,
    quotedAt: quotedAt.toISOString(),
    currency,
    finalAmount: total,
    trace: [step],
  };

  return { subtotal, discount: money(discountMinor, currency), total, currency, quote };
}

/**
 * The same one step, for an add-on.
 *
 * A separate function rather than a parameter on `quoteProduct`, because the two quote
 * different THINGS and the difference shows up in the trace: `PriceQuote.productId` is
 * `null` here, which the contract already admits, and the rule label names the package
 * rather than a plan. A shared function taking "a thing with a price" would have made
 * the trace say `BASE_PRICE` with a product id that belonged to something else.
 *
 * `effect` is read from `PRICING_PRECEDENCE` for the reason `quoteProduct` states: a
 * contract change to the precedence table has to show up in this trace rather than
 * silently disagreeing with it.
 */
export const ADDON_PRICE_RULE_LABEL = "The package's list price";

export function quoteAddon(price: Money, quotedAt: Date): OrderTotalsRecord {
  const basePrecedence = PRICING_PRECEDENCE[0];
  if (basePrecedence === undefined || basePrecedence.step !== 'BASE_PRICE') {
    throw new Error('PRICING_PRECEDENCE no longer begins with BASE_PRICE.');
  }

  const currency = price.currency;
  const subtotal = money(price.amountMinor, currency);
  // The clamp, for the reason `quoteProduct` routes through it: one place computes a
  // total, so one place cannot forget that a total is never negative.
  const discountMinor = clampDiscount(subtotal.amountMinor, 0n);
  const total = money(subtotal.amountMinor - discountMinor, currency);

  const step: PriceQuoteStep = {
    step: 'BASE_PRICE',
    effect: basePrecedence.effect,
    ruleId: null,
    ruleLabel: ADDON_PRICE_RULE_LABEL,
    amountBefore: zero(currency),
    amountAfter: subtotal,
  };

  return {
    subtotal,
    discount: money(discountMinor, currency),
    total,
    currency,
    // `productId: null` — an add-on is not a product, and the contract's own type says
    // a quote may name none.
    quote: {
      productId: null,
      quotedAt: quotedAt.toISOString(),
      currency,
      finalAmount: total,
      trace: [step],
    },
  };
}

/**
 * The rule label an extra-users quote carries (WP-A5). Constant for the reason the others
 * are; the rule's own id and version are on the step and on the commercial action.
 */
export const DEVICE_ADDON_PRICE_RULE_LABEL = 'The per-user list price';

/**
 * An extra-users quote (WP-A5): `quantity` × the rate's price per user, as ONE base step.
 *
 * The step names the RULE — `ruleId` is the add-on's id — because a per-unit rate is edited
 * in place and "which price was this" must stay answerable after it is. The version it was
 * read at is snapshotted beside it on `service_commercial_actions.addon_version`. Every
 * promotion `PricingService.price` applies comes on top of this, exactly as for a package.
 */
export function quoteDeviceAddon(
  addon: { readonly id: string; readonly price: Money },
  quantity: number,
  quotedAt: Date,
): OrderTotalsRecord {
  const basePrecedence = PRICING_PRECEDENCE[0];
  if (basePrecedence === undefined || basePrecedence.step !== 'BASE_PRICE') {
    throw new Error('PRICING_PRECEDENCE no longer begins with BASE_PRICE.');
  }
  if (!Number.isSafeInteger(quantity) || quantity < 1) {
    throw new Error('an extra-users quote needs a positive whole quantity');
  }
  const currency = addon.price.currency;
  const subtotal = money(addon.price.amountMinor * BigInt(quantity), currency);
  const discountMinor = clampDiscount(subtotal.amountMinor, 0n);
  const total = money(subtotal.amountMinor - discountMinor, currency);
  const step: PriceQuoteStep = {
    step: 'BASE_PRICE',
    effect: basePrecedence.effect,
    ruleId: addon.id,
    ruleLabel: DEVICE_ADDON_PRICE_RULE_LABEL,
    amountBefore: zero(currency),
    amountAfter: subtotal,
  };
  return {
    subtotal,
    discount: money(discountMinor, currency),
    total,
    currency,
    quote: {
      productId: null,
      quotedAt: quotedAt.toISOString(),
      currency,
      finalAmount: total,
      trace: [step],
    },
  };
}

/**
 * The rule label a location change's quote carries (WP-A6). Constant for the reason the
 * others are; the configured location's id is the step's `ruleId`, and its version is on
 * the change request.
 */
export const LOCATION_CHANGE_PRICE_RULE_LABEL = "The location's move price";

/**
 * A paid location change's quote (WP-A6): the configured target's price, as ONE base step
 * naming the location it came from. Every promotion `PricingService.price` applies comes
 * on top of this, exactly as for an add-on. A free target never reaches here — a free move
 * is requested, not bought.
 */
export function quoteLocationChange(
  location: { readonly id: string; readonly price: Money },
  quotedAt: Date,
): OrderTotalsRecord {
  const basePrecedence = PRICING_PRECEDENCE[0];
  if (basePrecedence === undefined || basePrecedence.step !== 'BASE_PRICE') {
    throw new Error('PRICING_PRECEDENCE no longer begins with BASE_PRICE.');
  }
  if (location.price.amountMinor <= 0n) {
    throw new Error('a location change is quoted only for a priced target');
  }
  const currency = location.price.currency;
  const subtotal = money(location.price.amountMinor, currency);
  const discountMinor = clampDiscount(subtotal.amountMinor, 0n);
  const total = money(subtotal.amountMinor - discountMinor, currency);
  const step: PriceQuoteStep = {
    step: 'BASE_PRICE',
    effect: basePrecedence.effect,
    ruleId: location.id,
    ruleLabel: LOCATION_CHANGE_PRICE_RULE_LABEL,
    amountBefore: zero(currency),
    amountAfter: subtotal,
  };
  return {
    subtotal,
    discount: money(discountMinor, currency),
    total,
    currency,
    quote: {
      productId: null,
      quotedAt: quotedAt.toISOString(),
      currency,
      finalAmount: total,
      trace: [step],
    },
  };
}

/**
 * The rule label a trial's quote carries. Constant for the reason
 * `BASE_PRICE_RULE_LABEL` is: it is read back by a support conversation.
 */
export const TRIAL_RULE_LABEL = 'A trial: nothing is charged';

/**
 * A trial's quote: zero, with a real trace.
 *
 * `pricing.ts` calls a quote without a trace not a quote, so the one step that applied
 * is recorded — `BASE_PRICE`, replacing nothing with nothing, under a label that says
 * why. Not a discount of the product's price: a trial product usually HAS no price, and
 * a 100% `PROMOTIONAL_DISCOUNT` would put a discount on the books that no rule granted.
 *
 * `orderIsUnchargedGrant` (the `GRANT` guard) and `orders_trial_is_free_check` both require
 * the total this returns to be zero; this is the one place that produces it.
 */
export function quoteTrial(
  /** Null since R1: a trial is issued from a panel's trial configuration, not a product. */
  productId: ProductRecord['id'] | null,
  currency: Money['currency'],
  quotedAt: Date,
): OrderTotalsRecord {
  return quoteUnchargedService(productId, currency, quotedAt, TRIAL_RULE_LABEL);
}

export function quoteWheelPrize(
  productId: ProductRecord['id'],
  currency: Money['currency'],
  quotedAt: Date,
): OrderTotalsRecord {
  return quoteUnchargedService(productId, currency, quotedAt, 'A wheel prize: nothing is charged');
}

function quoteUnchargedService(
  productId: ProductRecord['id'] | null,
  currency: Money['currency'],
  quotedAt: Date,
  ruleLabel: string,
): OrderTotalsRecord {
  const basePrecedence = PRICING_PRECEDENCE[0];
  if (basePrecedence === undefined || basePrecedence.step !== 'BASE_PRICE') {
    throw new Error('PRICING_PRECEDENCE no longer begins with BASE_PRICE.');
  }
  const nothing = zero(currency);
  const step: PriceQuoteStep = {
    step: 'BASE_PRICE',
    effect: basePrecedence.effect,
    ruleId: null,
    ruleLabel,
    amountBefore: nothing,
    amountAfter: nothing,
  };
  return {
    subtotal: nothing,
    discount: nothing,
    total: nothing,
    currency,
    quote: {
      productId,
      quotedAt: quotedAt.toISOString(),
      currency,
      finalAmount: nothing,
      trace: [step],
    },
  };
}

/**
 * The quote, with every amount as a decimal string. See `priceQuoteWireSchema`.
 *
 * ONE serialiser for both places a quote leaves memory: the `orders.quote` column and
 * the operator's price preview. Two copies would be two answers to "what does a stored
 * quote look like", and the preview exists to show exactly what checkout stores.
 */
export function priceQuoteToWire(quote: PriceQuote): PriceQuoteWire {
  return {
    productId: quote.productId,
    quotedAt: quote.quotedAt,
    currency: quote.currency,
    finalAmount: {
      amountMinor: quote.finalAmount.amountMinor.toString(),
      currency: quote.finalAmount.currency,
    },
    trace: quote.trace.map((step) => ({
      step: step.step,
      effect: step.effect,
      ruleId: step.ruleId,
      ruleLabel: step.ruleLabel,
      amountBefore: {
        amountMinor: step.amountBefore.amountMinor.toString(),
        currency: step.amountBefore.currency,
      },
      amountAfter: {
        amountMinor: step.amountAfter.amountMinor.toString(),
        currency: step.amountAfter.currency,
      },
    })),
    // Written only when present, so a quote without cashback stores exactly the document
    // every quote stored before WP8.
    ...(quote.cashback === undefined
      ? {}
      : {
          cashback: {
            ruleId: quote.cashback.ruleId,
            ruleLabel: quote.cashback.ruleLabel,
            percent: quote.cashback.percent,
            amount: {
              amountMinor: quote.cashback.amount.amountMinor.toString(),
              currency: quote.cashback.amount.currency,
            },
          },
        }),
    // R10 D3: likewise only when present, so a quote it took no part in is unchanged.
    ...(quote.personalDiscount === undefined
      ? {}
      : {
          personalDiscount: {
            percent: quote.personalDiscount.percent,
            outcome: quote.personalDiscount.outcome,
            competingTotal: {
              amountMinor: quote.personalDiscount.competingTotal.amountMinor.toString(),
              currency: quote.personalDiscount.competingTotal.currency,
            },
            rule: quote.personalDiscount.rule,
          },
        }),
  };
}
