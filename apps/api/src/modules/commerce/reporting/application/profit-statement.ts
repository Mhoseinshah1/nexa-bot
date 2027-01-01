import type {
  BusinessDomain,
  CurrencyCode,
  ExpenseCategory,
  ExpenseScope,
  ProfitLines,
  ProfitSection,
} from '@nexa/contracts';

/** What was sold, as a report names it: a plan, a kind of add-on, or a digital variant. */
export interface ProfitItem {
  readonly bucket: number;
  readonly currency: CurrencyCode;
  readonly section: BusinessDomain;
  readonly itemKey: string;
  readonly title: string;
  readonly categoryKey: string | null;
  readonly category: string | null;
  readonly tierId?: string | null;
  readonly tierName?: string | null;
}

/** Settled orders of one item in one bucket. */
export interface ProfitSaleRow extends ProfitItem {
  readonly orders: number;
  readonly listed: bigint;
  readonly discounts: bigint;
  /** The part of the money whose order has no known cost. */
  readonly paidWithoutCost: bigint;
  /** Of the orders whose cost IS known. */
  readonly cost: bigint;
  readonly estimatedCost: bigint;
  readonly fees: bigint;
  readonly customerFees?: bigint;
  readonly actualFees?: bigint;
  readonly estimatedFees?: bigint;
  readonly compensation?: bigint;
  readonly unknownCompensation?: number;
  readonly actual: number;
  readonly estimated: number;
  readonly missing: number;
  readonly withoutFee: number;
}

export interface ProfitRefundRow extends ProfitItem {
  readonly amount: bigint;
  readonly amountWithoutCost: bigint;
}

/** Wallet credit given as a commission or a reward, net of what was taken back. */
export interface ProfitCreditRow {
  readonly bucket: number;
  readonly currency: CurrencyCode;
  readonly kind: 'COMMISSION' | 'REWARD' | 'UNCLASSIFIED';
  /** The order it was given for. Null: it belongs to no sale. */
  readonly item: ProfitItem | null;
  readonly amount: bigint;
}

export interface ProfitExpenseRow {
  readonly bucket: number;
  readonly currency: CurrencyCode;
  readonly scope: ExpenseScope;
  readonly category: ExpenseCategory;
  readonly amount: bigint;
}

export interface ProfitGiftRow extends ProfitItem {
  readonly amount: bigint;
  readonly unknown: number;
}

export type ProfitProjection =
  { readonly currency: CurrencyCode; readonly section: ProfitSection } | 'timeline';

export interface ProfitFacts {
  /** Eligible currencies with no rows in the selected page, before any cost filtering. */
  readonly otherCurrencies?: readonly CurrencyCode[];
  readonly sales: readonly ProfitSaleRow[];
  readonly refunds: readonly ProfitRefundRow[];
  readonly credits: readonly ProfitCreditRow[];
  readonly expenses: readonly ProfitExpenseRow[];
  readonly gifts?: readonly ProfitGiftRow[];
}

class Tally {
  orders = 0;
  listed = 0n;
  discounts = 0n;
  refunds = 0n;
  withoutCost = 0n;
  cost = 0n;
  estimatedCost = 0n;
  fees = 0n;
  customerFees = 0n;
  actualFees = 0n;
  estimatedFees = 0n;
  compensation = 0n;
  unknownCompensation = 0;
  trafficGiftCost = 0n;
  trafficGiftsWithoutCost = 0;
  commission = 0n;
  rewards = 0n;
  expenses = 0n;
  actual = 0;
  estimated = 0;
  missing = 0;
  withoutFee = 0;

  sale(row: ProfitSaleRow): void {
    this.orders += row.orders;
    this.listed += row.listed;
    this.discounts += row.discounts;
    this.withoutCost += row.paidWithoutCost;
    this.cost += row.cost;
    this.estimatedCost += row.estimatedCost;
    this.fees += row.fees;
    this.customerFees += row.customerFees ?? 0n;
    this.actualFees += row.actualFees ?? 0n;
    this.estimatedFees += row.estimatedFees ?? 0n;
    this.compensation += row.compensation ?? 0n;
    this.unknownCompensation += row.unknownCompensation ?? 0;
    this.actual += row.actual;
    this.estimated += row.estimated;
    this.missing += row.missing;
    this.withoutFee += row.withoutFee;
  }
  refund(row: ProfitRefundRow): void {
    this.refunds += row.amount;
    this.withoutCost -= row.amountWithoutCost;
  }
  credit(row: ProfitCreditRow): void {
    if (row.kind === 'COMMISSION') this.commission += row.amount;
    if (row.kind === 'REWARD') this.rewards += row.amount;
  }

  gift(row: ProfitGiftRow): void {
    this.trafficGiftCost += row.amount;
    this.trafficGiftsWithoutCost += row.unknown;
  }

  private net(): bigint {
    return this.listed - this.discounts - this.refunds;
  }

  gross(net = this.net()): bigint {
    return net - this.withoutCost - this.cost;
  }

  /** The one place the arithmetic of a profit is written. */
  lines(): ProfitLines {
    const net = this.net();
    const gross = this.gross(net);
    const costsAfterGross =
      this.fees +
      this.commission +
      this.rewards +
      this.compensation +
      this.trafficGiftCost +
      this.expenses;
    return {
      orders: this.orders,
      listed: this.listed.toString(),
      discounts: this.discounts.toString(),
      refunds: this.refunds.toString(),
      netRevenue: net.toString(),
      revenueWithoutCost: this.withoutCost.toString(),
      directCost: this.cost.toString(),
      gatewayFees: this.fees.toString(),
      gatewayCustomerFees: this.customerFees.toString(),
      gatewayActualFees: this.actualFees.toString(),
      gatewayEstimatedFees: this.estimatedFees.toString(),
      compensation: this.compensation.toString(),
      trafficGiftCost: this.trafficGiftCost.toString(),
      commission: this.commission.toString(),
      rewards: this.rewards.toString(),
      grossProfit: gross.toString(),
      expenses: this.expenses.toString(),
      operatingProfit: (gross - costsAfterGross).toString(),
    };
  }
}

export interface ProfitStatement {
  readonly currencies: readonly CurrencyCode[];
  readonly totals: ProfitLines;
  readonly quality: {
    readonly actual: number;
    readonly estimated: number;
    readonly missing: number;
    readonly estimatedCost: string;
    readonly ordersWithoutFee: number;
    readonly trafficGiftsWithoutCost: number;
    readonly ordersWithoutCompensationAmount: number;
  };
  readonly sharedCosts: string | null;
  readonly unclassifiedCredit: string;
  lines(bucket: number): ProfitLines;
  readonly sections: readonly { readonly section: BusinessDomain; readonly lines: ProfitLines }[];
  readonly products: readonly ProfitGroup[];
  readonly audiences: readonly ProfitGroup[];
  readonly categories: readonly Omit<ProfitGroup, 'category'>[];
}
interface ProfitGroup {
  readonly key: string;
  readonly section: BusinessDomain;
  readonly title: string;
  readonly category: string | null;
  readonly lines: ProfitLines;
  readonly missing: number;
  readonly incompleteNet: boolean;
}

interface Series {
  readonly total: Tally;
  readonly buckets: Map<number, Tally>;
}

function series(): Series {
  return { total: new Tally(), buckets: new Map() };
}

function bucketOf(series: Series, index: number): Tally {
  let tally = series.buckets.get(index);
  if (!tally) series.buckets.set(index, (tally = new Tally()));
  return tally;
}

function linesAt(series: Series, index: number): ProfitLines {
  return (series.buckets.get(index) ?? new Tally()).lines();
}

/**
 * Each fact visits its own bucket once. Shared expenses and unattached credits
 * belong only to ALL. For the page we need only one timeline and, on ALL,
 * the two domain totals. Exports need every timeline but no entity breakdown.
 */
function indexFacts(
  facts: ProfitFacts,
  selection?: { currency: CurrencyCode; section: ProfitSection },
) {
  const currencies = new Set<CurrencyCode>(facts.otherCurrencies);
  const seriesByKey = new Map<string, Series>();
  function of(currency: CurrencyCode, section: ProfitSection) {
    const key = currency + ':' + section;
    let value = seriesByKey.get(key);
    if (!value) seriesByKey.set(key, (value = series()));
    return value;
  }
  function collect<T extends { currency: CurrencyCode; bucket: number }>(
    rows: readonly T[],
    domain: (row: T) => BusinessDomain | null,
    add: (tally: Tally, row: T) => void,
  ) {
    for (const row of rows) {
      currencies.add(row.currency);
      if (selection && selection.currency !== row.currency) continue;
      const section = domain(row);
      if (!selection) {
        add(bucketOf(of(row.currency, 'ALL'), row.bucket), row);
        if (section) add(bucketOf(of(row.currency, section), row.bucket), row);
        continue;
      }
      if (selection.section !== 'ALL' && selection.section !== section) continue;
      const selected = of(row.currency, selection.section);
      add(selected.total, row);
      add(bucketOf(selected, row.bucket), row);
      if (selection.section === 'ALL' && section) add(of(row.currency, section).total, row);
    }
  }
  collect(
    facts.sales,
    (row) => row.section,
    (t, row) => t.sale(row),
  );
  collect(
    facts.refunds,
    (row) => row.section,
    (t, row) => t.refund(row),
  );
  collect(
    facts.credits,
    (row) => row.item?.section ?? null,
    (t, row) => t.credit(row),
  );
  collect(
    facts.expenses,
    (row) => (row.scope === 'SHARED' ? null : row.scope),
    (t, row) => {
      t.expenses += row.amount;
    },
  );
  collect(
    facts.gifts ?? [],
    (row) => row.section,
    (t, row) => t.gift(row),
  );
  return { currencies: [...currencies].sort(), of };
}

export function profitTimelines(facts: ProfitFacts) {
  const index = indexFacts(facts);
  return {
    currencies: index.currencies,
    lines: (currency: CurrencyCode, section: ProfitSection, bucket: number) =>
      linesAt(index.of(currency, section), bucket),
  };
}

/**
 * Files grouped facts into a profit and loss, for one currency and one section. Pure: the same
 * facts give the same report, and every total is the exact sum of its buckets.
 *
 * What belongs to a section is what its own orders did, and the running costs the owner put on it.
 * What belongs to none (a shared cost, a gift for joining) is in `ALL` and in no section.
 */
export function profitStatement(
  facts: ProfitFacts,
  currency: CurrencyCode,
  section: ProfitSection,
  groupLimit = Infinity,
): ProfitStatement {
  const { currencies, of: seriesOf } = indexFacts(facts, { currency, section });
  const selected = seriesOf(currency, section);
  const belongs = (item: ProfitItem) =>
    item.currency === currency && (section === 'ALL' || item.section === section);
  // One stable newest-first order for all three dimensions, without mutating the facts.
  const sales = facts.sales.filter(belongs).sort((a, b) => b.bucket - a.bucket);
  const refunds = facts.refunds.filter(belongs);
  const credits = facts.credits.filter((row) => row.currency === currency);
  const gifts = (facts.gifts ?? []).filter(belongs);
  const grouped = (
    keyOf: (item: ProfitItem) => string,
    titleOf = (item: ProfitItem) => item.title,
  ) => {
    const groups = new Map<string, { item: ProfitItem; tally: Tally }>();
    const of = (item: ProfitItem) => {
      const key = `${item.section}:${keyOf(item)}`;
      let group = groups.get(key);
      if (group === undefined) groups.set(key, (group = { item, tally: new Tally() }));
      return group.tally;
    };
    for (const row of sales) of(row).sale(row);
    for (const row of refunds) of(row).refund(row);
    for (const row of credits) {
      if (row.item && (section === 'ALL' || row.item.section === section)) of(row.item).credit(row);
    }
    for (const row of gifts) of(row).gift(row);
    // Compare exact minor units. Only format the visible groups, preserving ties.
    return [...groups]
      .map(([key, group]) => ({ key, group, gross: group.tally.gross() }))
      .sort((a, b) => (a.gross < b.gross ? 1 : a.gross > b.gross ? -1 : 0))
      .slice(0, groupLimit)
      .map(({ key, group: { item, tally: total } }) => ({
        key,
        section: item.section,
        title: titleOf(item),
        category: item.category,
        lines: total.lines(),
        missing: total.missing,
        incompleteNet:
          total.withoutFee > 0 ||
          total.unknownCompensation > 0 ||
          total.trafficGiftsWithoutCost > 0,
      }));
  };

  const all = selected.total;
  const sum = (rows: readonly { readonly amount: bigint }[]) =>
    rows.reduce((total, row) => total + row.amount, 0n);
  return {
    currencies,
    totals: all.lines(),
    quality: {
      actual: all.actual,
      estimated: all.estimated,
      missing: all.missing,
      estimatedCost: all.estimatedCost.toString(),
      ordersWithoutFee: all.withoutFee,
      trafficGiftsWithoutCost: all.trafficGiftsWithoutCost,
      ordersWithoutCompensationAmount: all.unknownCompensation,
    },
    sharedCosts:
      section === 'ALL'
        ? null
        : (
            sum(
              facts.expenses.filter((row) => row.currency === currency && row.scope === 'SHARED'),
            ) + sum(credits.filter((row) => row.item === null && row.kind !== 'UNCLASSIFIED'))
          ).toString(),
    unclassifiedCredit: sum(credits.filter((row) => row.kind === 'UNCLASSIFIED')).toString(),
    lines: (bucket) => linesAt(selected, bucket),
    sections:
      section === 'ALL'
        ? (['VPN', 'DIGITAL'] as const).map((one) => ({
            section: one,
            lines: seriesOf(currency, one).total.lines(),
          }))
        : [],
    products: grouped((item) => item.itemKey),
    audiences: grouped(
      (item) => item.tierId ?? 'REGULAR',
      (item) =>
        item.tierId == null ? 'مشتریان عادی' : (item.tierName ?? `سطح نمایندگی (${item.tierId})`),
    ),
    categories: grouped((item) => item.categoryKey ?? 'NONE').map(({ category, ...group }) => ({
      ...group,
      title: category ?? '',
    })),
  };
}
