import {
  CURRENCY_EXPONENT,
  FX_RATE_MAX_SCALE,
  type CommercialOrderPurpose,
  type CostBasis,
  type CostComponent,
  type CostFx,
  type CurrencyCode,
  type FxQuote,
  type FutureCostRules,
  type OrderCostStatus,
} from '@nexa/contracts';

const GIB = 1024n ** 3n;
const RIALS_PER_TOMAN = 10n;

/** Up, always: a cost is never made smaller by its own arithmetic. */
function divideUp(value: bigint, by: bigint): bigint {
  return (value + by - 1n) / by;
}

/** What was sold. Null, or zero as the catalogue writes it: unlimited. */
export interface SoldQuantity {
  readonly trafficBytes: bigint | null;
  readonly days: number | null;
}

/**
 * Whether a statement says anything about what this order sold. A stated price per sale is for the
 * service itself: extra traffic or time on it is not the service bought again, and is measured only
 * by its own quantity. Extra devices and a move have no quantity a cost is stated in.
 */
export function measures(basis: CostBasis, purpose: CommercialOrderPurpose): boolean {
  switch (purpose) {
    case 'NEW_SERVICE':
    case 'RENEW':
    case 'CUSTOM_SERVICE':
      return true;
    case 'ADD_TRAFFIC':
      return basis === 'PER_GB';
    case 'ADD_TIME':
      return basis === 'PER_DAY';
    case 'ADD_TRAFFIC_TIME':
      return basis !== 'PER_ORDER';
    default:
      return false;
  }
}

export function trafficEstimateRate(rules: FutureCostRules): bigint | null {
  return Number.isSafeInteger(rules.rateToman) && rules.rateToman > 0
    ? BigInt(rules.rateToman)
    : null;
}

/**
 * A configured fallback is an estimate on this order’s frozen quantity. Absence of
 * a time charge is explicit, while missing traffic never means zero consumption.
 */
export function futureEstimate(purpose: CommercialOrderPurpose, rules: FutureCostRules) {
  const rate = trafficEstimateRate(rules);
  const unit = rate === null ? null : { basis: 'PER_GB' as const, amount: rate };
  switch (purpose) {
    case 'NEW_SERVICE':
    case 'CUSTOM_SERVICE':
    case 'RENEW':
    case 'ADD_TRAFFIC':
    case 'ADD_TRAFFIC_TIME':
      return rules.sales ? unit : null;
    case 'TRIAL':
      return rules.trial ? unit : null;
    case 'ADD_TIME':
      return rules.time ? { basis: 'PER_ORDER' as const, amount: 0n } : null;
    default:
      return null;
  }
}

/** The whole order's cost by one statement, or null when what was sold cannot be measured by it. */
export function amountFor(basis: CostBasis, unit: bigint, sold: SoldQuantity): bigint | null {
  switch (basis) {
    case 'PER_ORDER':
      return unit;
    case 'PER_GB':
      return sold.trafficBytes === null || sold.trafficBytes <= 0n
        ? null
        : divideUp(unit * sold.trafficBytes, GIB);
    case 'PER_DAY':
      return sold.days === null || sold.days <= 0 ? null : unit * BigInt(sold.days);
  }
}

export function netOrderProfit(
  gross: bigint,
  customerFee: bigint,
  fee: bigint,
  compensation: bigint,
  rewards: bigint,
) {
  return gross + customerFee - fee - compensation - rewards;
}

function quotedCost(amount: bigint, from: CurrencyCode, mantissa: bigint, scale: number) {
  return divideUp(amount * mantissa, 10n ** BigInt(CURRENCY_EXPONENT[from] + scale));
}

/** Replay a saved basis on a single principal, without consulting today's rate. */
export function costAtSnapshot(
  amount: bigint,
  from: CurrencyCode,
  to: CurrencyCode,
  fx: CostFx | null | undefined,
) {
  if (from === to) return amount;
  if (!fx || fx.base !== from || fx.quote !== to) return null;
  if (fx.source === 'UNIT') {
    const unit = convert(amount, from, to, null);
    return unit.fx?.mantissa === fx.mantissa && unit.fx.scale === fx.scale ? unit.amount : null;
  }
  if (
    from !== 'USDT' ||
    (to !== 'IRR' && to !== 'IRT') ||
    !fx.quoteId?.trim() ||
    !fx.fetchedAt ||
    !Number.isInteger(fx.scale) ||
    fx.scale < 0 ||
    fx.scale > FX_RATE_MAX_SCALE ||
    !/^[1-9]\d{0,29}$/u.test(fx.mantissa)
  )
    return null;
  return quotedCost(amount, from, BigInt(fx.mantissa), fx.scale);
}

export interface Converted {
  readonly amount: bigint | null;
  /** The rate it was converted by, kept as evidence. Null for the same currency, or none known. */
  readonly fx: CostFx | null;
}

/**
 * One amount in the order's currency. Toman and rial are one money in two units; anything else
 * needs the installation's own stored rate, and without one the answer is unknown, not a guess.
 */
export function convert(
  amount: bigint,
  from: CurrencyCode,
  to: CurrencyCode,
  quote: FxQuote | null,
): Converted {
  if (from === to) return { amount, fx: null };
  const unit = (mantissa: bigint, scale: number): CostFx => ({
    base: from,
    quote: to,
    mantissa: mantissa.toString(),
    scale,
    source: 'UNIT',
    fetchedAt: null,
    quoteId: null,
  });
  if (from === 'IRT' && to === 'IRR') {
    return { amount: amount * RIALS_PER_TOMAN, fx: unit(RIALS_PER_TOMAN, 0) };
  }
  if (from === 'IRR' && to === 'IRT') {
    return { amount: divideUp(amount, RIALS_PER_TOMAN), fx: unit(1n, 1) };
  }
  if (quote?.baseAsset !== from || quote.quoteCurrency !== to) return { amount: null, fx: null };
  const { mantissa, scale } = quote.rate;
  return {
    amount: quotedCost(amount, from, mantissa, scale),
    fx: {
      base: from,
      quote: to,
      mantissa: mantissa.toString(),
      scale,
      source: quote.source,
      fetchedAt: quote.fetchedAt.toISOString(),
      quoteId: quote.quoteId,
    },
  };
}

export function statusOf(lines: readonly { readonly converted: bigint | null }[]): OrderCostStatus {
  if (lines.length === 0) return 'UNKNOWN';
  return lines.some(({ converted }) => converted === null) ? 'PARTIAL' : 'RECORDED';
}

/**
 * One figure per component: the charges that are on record, or else what settlement stated. A
 * component is never both, which is what keeps an invoice from being added to its own estimate.
 */
export function effectiveCosts(
  lines: readonly { readonly component: CostComponent; readonly converted: bigint | null }[],
  current: readonly {
    readonly component: CostComponent;
    readonly amount: bigint | null;
    readonly converted: bigint | null;
  }[],
): { component: CostComponent; basis: 'ACTUAL' | 'ESTIMATE'; converted: bigint | null }[] {
  const sum = (rows: readonly { readonly converted: bigint | null }[]) =>
    rows.some(({ converted }) => converted === null)
      ? null
      : rows.reduce((total, row) => total + (row.converted ?? 0n), 0n);
  const charged = current.filter(({ amount }) => amount !== null);
  const components = new Set([...charged, ...lines].map(({ component }) => component));
  return [...components].sort().map((component) => {
    const actual = charged.filter((row) => row.component === component);
    return actual.length > 0
      ? { component, basis: 'ACTUAL', converted: sum(actual) }
      : {
          component,
          basis: 'ESTIMATE',
          converted: sum(lines.filter((row) => row.component === component)),
        };
  });
}
