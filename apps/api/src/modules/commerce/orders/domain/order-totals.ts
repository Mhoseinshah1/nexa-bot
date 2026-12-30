import type { CurrencyCode, Money, PriceQuote } from '@nexa/contracts';

export interface OrderTotalsRecord {
  readonly subtotal: Money;
  readonly discount: Money;
  readonly total: Money;
  readonly currency: CurrencyCode;
  /** The full quote with its mandatory trace. A quote without one is not a quote. */
  readonly quote: PriceQuote;
}
