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

export interface ProfitFacts {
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

  /** The one place the arithmetic of a profit is written. */
  lines(): ProfitLines {
    const net = this.listed - this.discounts - this.refunds;
    const gross = net - this.withoutCost - this.cost;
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

const byGross = (a: { readonly lines: ProfitLines }, b: { readonly lines: ProfitLines }) => {
  const difference = BigInt(b.lines.grossProfit) - BigInt(a.lines.grossProfit);
  return difference > 0n ? 1 : difference < 0n ? -1 : 0;
};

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
): ProfitStatement {
  const currencies = [
    ...new Set(
      [
        ...facts.sales,
        ...facts.refunds,
        ...facts.credits,
        ...facts.expenses,
        ...(facts.gifts ?? []),
      ].map((row) => row.currency),
    ),
  ].sort();
  const mine = <T extends { readonly currency: CurrencyCode }>(rows: readonly T[]) =>
    rows.filter((row) => row.currency === currency);
  const [sales, refunds, credits, expenses] = [
    mine(facts.sales),
    mine(facts.refunds),
    mine(facts.credits),
    mine(facts.expenses),
  ];
  const gifts = mine(facts.gifts ?? []);
  const tally = (wanted: ProfitSection, bucket: number | null): Tally => {
    const total = new Tally();
    const within = (row: { readonly bucket: number }) => bucket === null || row.bucket === bucket;
    const belongs = (of: BusinessDomain | null) => wanted === 'ALL' || of === wanted;
    for (const row of sales) if (within(row) && belongs(row.section)) total.sale(row);
    for (const row of refunds) if (within(row) && belongs(row.section)) total.refund(row);
    for (const row of credits) {
      if (within(row) && belongs(row.item?.section ?? null)) total.credit(row);
    }
    for (const row of expenses) {
      if (within(row) && (wanted === 'ALL' || row.scope === wanted)) total.expenses += row.amount;
    }
    for (const row of gifts) if (within(row) && belongs(row.section)) total.gift(row);
    return total;
  };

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
    const belongs = (item: ProfitItem) => section === 'ALL' || item.section === section;
    // The newest bucket names it: a product renamed inside the period shows its latest name.
    for (const row of [...sales].sort((a, b) => b.bucket - a.bucket)) {
      if (belongs(row)) of(row).sale(row);
    }
    for (const row of refunds) if (belongs(row)) of(row).refund(row);
    for (const row of credits) {
      if (row.item !== null && belongs(row.item)) of(row.item).credit(row);
    }
    for (const row of gifts) if (belongs(row)) of(row).gift(row);
    return [...groups].map(([key, { item, tally: total }]) => ({
      key,
      section: item.section,
      title: titleOf(item),
      category: item.category,
      lines: total.lines(),
      missing: total.missing,
      incompleteNet:
        total.withoutFee > 0 || total.unknownCompensation > 0 || total.trafficGiftsWithoutCost > 0,
    }));
  };

  const all = tally(section, null);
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
            sum(expenses.filter((row) => row.scope === 'SHARED')) +
            sum(credits.filter((row) => row.item === null && row.kind !== 'UNCLASSIFIED'))
          ).toString(),
    unclassifiedCredit: sum(credits.filter((row) => row.kind === 'UNCLASSIFIED')).toString(),
    lines: (bucket) => tally(section, bucket).lines(),
    sections:
      section === 'ALL'
        ? (['VPN', 'DIGITAL'] as const).map((one) => ({
            section: one,
            lines: tally(one, null).lines(),
          }))
        : [],
    products: grouped((item) => item.itemKey).sort(byGross),
    audiences: grouped(
      (item) => item.tierId ?? 'REGULAR',
      (item) =>
        item.tierId == null ? 'مشتریان عادی' : (item.tierName ?? `سطح نمایندگی (${item.tierId})`),
    ).sort(byGross),
    categories: grouped((item) => item.categoryKey ?? 'NONE')
      .map(({ category, ...group }) => ({ ...group, title: category ?? '' }))
      .sort(byGross),
  };
}
