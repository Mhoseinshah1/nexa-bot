import { ProfitReadQueue } from './profit-read-queue.js';
import type { OwnerExportAlerts } from '../../../platform/owner-alerts/application/ports.js';
import {
  CONTROL_ERROR_CODES,
  PAYMENT_STATES,
  REPORT_COMMERCIAL_OPERATION_TYPES,
  REPORT_DRILLDOWN_PAGE_DEFAULT,
  REPORT_ENTITY_ROWS_MAX,
  REPORT_EXPORT_ROW_MAX,
  REPORT_FAILED_PAYMENT_STATES,
  REPORT_RANKING_DEPTH_MAX,
  REPORT_RANKING_TOP,
  SALE_ORDER_PURPOSES,
  SERVICE_STATES,
  WALLET_REPORT_GROUP_OF,
  dashboardSaleKindOf,
  financialGranularityFor,
  errors,
  money,
  type ResellerKind,
  type ActorContext,
  type Clock,
  type CountComparison,
  type CurrencyCode,
  type DashboardFixedWindow,
  type DashboardSaleKind,
  type DashboardSummaryResponse,
  type FinancialGranularity,
  type Money,
  type MoneyComparison,
  type OrderPurpose,
  type PaymentMethod,
  type PaymentState,
  type ReportExportFormat,
  type ReportExportKind,
  type ReportFinancialResponse,
  type ReportFailuresResponse,
  type ReportInfrastructureResponse,
  type ReportOperationGroup,
  type ReportOperationsResponse,
  type ReportOrdersResponse,
  type ReportPaymentAttemptsResponse,
  type ReportPaymentKind,
  type ReportPaymentsResponse,
  type ReportPeriodResponse,
  type ReportProductRanking,
  type ReportProductsResponse,
  type ReportRange,
  type ReportComparisonIssue,
  type ReportReferralsResponse,
  type ReportReferrerRanking,
  type ReportResellersResponse,
  type ReportServicesResponse,
  type ReportSummaryResponse,
  type DigitalSalesResponse,
  type DashboardExtras,
  type ReportBucket,
  type ReportTrendMetric,
  type ReportTrendResponse,
  type ReportWalletResponse,
  type TenantContext,
  type WalletReportGroup,
  EXPENSE_PAGE,
  expenseQuerySchema,
  CUSTOMER_PURCHASES_TOP,
  profitMissingQuerySchema,
  type BusinessDomain,
  type CustomerPurchasesReport,
  type CustomerPurchasesReportQuery,
  type ExpensePage,
  type ProfitLines,
  type ProfitMissingPage,
  type ProfitQuery,
  type ProfitReport,
} from '@nexa/contracts';
import { creditAllowanceOf, creditFigures } from '../../resellers/domain/reseller-credit.js';
import {
  profitStatement,
  profitTimelines,
  type ProfitFacts,
  type ProfitProjection,
} from './profit-statement.js';
import {
  financialStatement,
  financialFigures,
  linesOnWire,
  type BucketInput,
} from './financial-statement.js';
import {
  REPORTS_EXPORT_PERMISSION,
  REPORTS_VIEW_PERMISSION,
  type ReportAccess,
} from './report-access.js';
import type {
  BucketBounds,
  ComparisonHistoryIssue,
  CountedAmount,
  CurrencyAmount,
  ExpenseRepository,
  ExportCell,
  CustomerPurchaseReader,
  ProfitReader,
  ExportCellKind,
  ExportColumnKey,
  ExportTable,
  KeysetPosition,
  OrderRow,
  PeriodSide,
  ReportExportWriter,
  ReportPeriodResolver,
  ReportPresentationReader,
  ReportingRepository,
  ResellerRow,
  ResolvedPeriod,
  SalesCurrencyReader,
  Window,
} from './ports.js';

const DAY_MS = 86_400_000;

/** A customer counts as active on a purchase this recent (spec §4.5). */
export const ACTIVE_CUSTOMER_PURCHASE_WINDOW_MS = 30 * DAY_MS;

export interface ReportRangeRequest {
  readonly range: ReportRange;
  readonly from?: string;
  readonly to?: string;
}

export interface ReportingServiceDeps {
  /** Phase 6A D0: announces every export to the installation owner before it leaves. */
  readonly ownerAlerts?: OwnerExportAlerts;
  readonly access: ReportAccess;
  readonly repository: ReportingRepository;
  readonly periods: ReportPeriodResolver;
  readonly presentation: ReportPresentationReader;
  readonly salesCurrency: SalesCurrencyReader;
  readonly writer: ReportExportWriter;
  readonly profit: ProfitReader;
  readonly profitCapacity?: { readonly poolSize: number; readonly waitMs: number };
  readonly customerPurchases: Pick<CustomerPurchaseReader, 'period' | 'digitalSales'>;
  readonly expenses: Pick<ExpenseRepository, 'page' | 'totals'>;
  readonly clock: Clock;
}

export interface ReportExportFile {
  readonly fileName: string;
  readonly contentType: string;
  readonly bytes: Uint8Array;
}

interface Resolved {
  readonly period: ResolvedPeriod;
  readonly wire: ReportPeriodResponse;
  /** Where the current period's figures run: `[start, effectiveEnd)`. */
  readonly current: Window;
  readonly previous: Window;
}

/**
 * WP12's business reports (`docs/wp12-business-analytics-audit.md`).
 *
 * Read-only. Every method authorizes FIRST — the Super Admin rule, through `ReportAccess`
 * — then resolves the period in the tenant's own zone and calendar, then asks the
 * repository for grouped aggregates. The service never sums raw rows: what it adds up is
 * already-grouped figures (per state, per currency), which is arithmetic on a handful of
 * numbers, not an aggregation the database should have done.
 */
export class ReportingService {
  private readonly profitQueue: ProfitReadQueue | undefined;

  constructor(private readonly deps: ReportingServiceDeps) {
    const capacity = deps.profitCapacity;
    if (capacity) this.profitQueue = new ProfitReadQueue(capacity.poolSize, capacity.waitMs);
  }

  async summary(
    scope: TenantContext,
    actor: ActorContext,
    request: ReportRangeRequest,
  ): Promise<ReportSummaryResponse> {
    const r = await this.prepare(scope, actor, request, REPORTS_VIEW_PERMISSION);
    const repo = this.deps.repository;
    const current = await repo.salesTotals(scope, r.current);
    const previous = await repo.salesTotals(scope, r.previous);
    return {
      ...(await this.extraFigures(scope, r)),
      period: this.comparisonPeriod(r, await this.comparisonHistory(scope, [r])),
      sales: pair(current.sales, previous.sales),
      revenue: moneyPair(current.revenue, previous.revenue),
      grossValue: moneyPair(current.gross, previous.gross),
      discount: moneyPair(current.discount, previous.discount),
      successfulOrders: pair(current.successfulOrders, previous.successfulOrders),
      newUsers: pair(
        await repo.newCustomers(scope, r.current),
        await repo.newCustomers(scope, r.previous),
      ),
      renewals: pair(current.renewals, previous.renewals),
      activeServices: await repo.activeServices(scope),
    };
  }

  async dashboardExtras(
    scope: TenantContext,
    actor: ActorContext,
    request: ReportRangeRequest,
  ): Promise<DashboardExtras> {
    const r = await this.prepare(scope, actor, request, REPORTS_VIEW_PERMISSION);
    return this.extraFigures(scope, r);
  }

  private async extraFigures(scope: TenantContext, r: Resolved): Promise<DashboardExtras> {
    const repo = this.deps.repository;
    const newBuyers = await repo.newBuyerCounts(scope, r.current, r.previous);
    const side = async (window: Window) => ({
      services: await repo.newServices(scope, window),
      topups: await repo.topups(scope, window),
    });
    const current = await side(r.current);
    const previous = await side(r.previous);
    const now = r.period.now;
    return {
      period: r.wire,
      newBuyers,
      newServices: pair(current.services.paid, previous.services.paid),
      newTrialServices: pair(current.services.trial, previous.services.trial),
      walletTopupCount: pair(entriesOf(current.topups), entriesOf(previous.topups)),
      walletTopup: moneyPair(current.topups, previous.topups),
      activeCustomers: await repo.activeCustomers(
        scope,
        new Date(now.getTime() - ACTIVE_CUSTOMER_PURCHASE_WINDOW_MS),
        now,
      ),
    };
  }

  async trend(
    scope: TenantContext,
    actor: ActorContext,
    request: ReportRangeRequest,
    metric: ReportTrendMetric,
    currency?: CurrencyCode,
  ): Promise<ReportTrendResponse> {
    const r = await this.prepare(scope, actor, request, REPORTS_VIEW_PERMISSION);
    const repo = this.deps.repository;
    const money = metric === 'REVENUE';
    const chosen = money
      ? (currency ?? (await this.deps.salesCurrency.salesCurrency(scope)))
      : null;
    const series = (side: PeriodSide) => this.series(scope, metric, chosen, side);
    return {
      period: this.comparisonPeriod(r, await this.comparisonHistory(scope, [r])),
      metric,
      currency: chosen,
      currencies: money
        ? [
            // The effective windows, like every figure: a nominal end reaches past the cut.
            ...(await repo.revenueCurrencies(scope, [r.current, r.previous])),
          ]
        : [],
      current: await series(r.period.current),
      previous: await series(r.period.previous),
    };
  }

  /**
   * The owner's dashboard (round W, `docs/web-redesign/dashboard.md`): one request for the
   * KPI cards and the two charts, where the report pages make several.
   *
   * Not a second definition of anything. Every figure is a registered metric computed by the
   * repository methods the reports use, over windows the same resolver produces — the
   * selected period, today and this calendar month, each with its like-for-like previous
   * window — and behind the same gate, charged FIRST. The two figures whose cost no window
   * bounds (new buyers, active customers) are not here; they stay on the separate five-minute read.
   */
  async dashboard(
    scope: TenantContext,
    actor: ActorContext,
    request: ReportRangeRequest,
  ): Promise<DashboardSummaryResponse> {
    const r = await this.prepare(scope, actor, request, REPORTS_VIEW_PERMISSION);
    const repo = this.deps.repository;
    const presentation = { timezone: r.period.timezone, calendar: r.period.calendar };
    // The same instant as the selected period, so the three windows agree on "now".
    const fixed = (range: 'TODAY' | 'THIS_MONTH') =>
      r.period.range === range
        ? r
        : this.resolvedOf(this.deps.periods.resolve({ range }, r.period.now, presentation));
    const today = fixed('TODAY');
    const month = fixed('THIS_MONTH');
    const history = await this.comparisonHistory(scope, [r, today, month]);
    const currency = await this.deps.salesCurrency.salesCurrency(scope);
    const totals = new Map<string, Awaited<ReturnType<ReportingRepository['salesTotals']>>>();
    const revenue = new Map<PeriodSide, ReportBucket[]>();

    const salesIn = async (window: Window) => {
      const key = `${window.from.getTime()}:${window.to.getTime()}`;
      const known = totals.get(key);
      if (known !== undefined) return known;
      const result = await repo.salesTotals(scope, window);
      totals.set(key, result);
      return result;
    };
    const revenueIn = async (side: PeriodSide) => {
      const known = revenue.get(side);
      if (known !== undefined) return known;
      const result = await this.series(scope, 'REVENUE', currency, side);
      revenue.set(side, result);
      return result;
    };
    const fixedWindow = async (w: Resolved): Promise<DashboardFixedWindow> => {
      const now = await salesIn(w.current);
      const before = await salesIn(w.previous);
      return {
        period: this.comparisonPeriod(w, history),
        revenue: moneyPair(now.revenue, before.revenue),
        sales: pair(now.sales, before.sales),
        series: await revenueIn(w.period.current),
      };
    };

    const sales = await salesIn(r.current);
    const salesBefore = await salesIn(r.previous);
    const failed = await repo.paymentFailures(scope, r.current);
    const failedBefore = await repo.paymentFailures(scope, r.previous);
    const side = r.period.current;
    const byPurpose = await repo.salesTrendByPurpose(
      scope,
      boundariesOf(side.buckets, side.effectiveEnd),
    );
    const methods = new Map<PaymentMethod, { confirmed: number; amounts: CurrencyAmount[] }>();
    for (const group of await repo.confirmedOrderPayments(scope, r.current)) {
      const found = methods.get(group.method) ?? { confirmed: 0, amounts: [] };
      found.confirmed += group.entries;
      found.amounts.push({ currency: group.currency, amount: group.amount });
      methods.set(group.method, found);
    }
    // Discovered over the EFFECTIVE windows every total and series runs over. A nominal end
    // reaches past a running period's like-for-like cut, and would name a currency that no
    // figure on the page contains.
    const windows = [r, today, month].flatMap((w) => [w.current, w.previous]);

    return {
      period: this.comparisonPeriod(r, history),
      currency,
      currencies: [...(await repo.revenueCurrencies(scope, windows))],
      today: await fixedWindow(today),
      month: await fixedWindow(month),
      selected: {
        revenue: moneyPair(sales.revenue, salesBefore.revenue),
        sales: pair(sales.sales, salesBefore.sales),
        renewals: pair(sales.renewals, salesBefore.renewals),
        successfulOrders: pair(sales.successfulOrders, salesBefore.successfulOrders),
        discount: moneyPair(sales.discount, salesBefore.discount),
        newCustomers: pair(
          await repo.newCustomers(scope, r.current),
          await repo.newCustomers(scope, r.previous),
        ),
        failedPayments: pair(failed.failed, failedBefore.failed),
        revenueSeries: {
          current: await revenueIn(r.period.current),
          previous: await revenueIn(r.period.previous),
        },
        newCustomerSeries: await this.series(scope, 'NEW_USERS', null, r.period.current),
        salesByKind: side.buckets.map((bucket) => ({
          index: bucket.index,
          start: bucket.start.toISOString(),
          end: bucket.end.toISOString(),
          label: bucket.label,
          counts: begun(bucket, side) ? salesKindCounts(byPurpose.get(bucket.index)) : null,
        })),
        paymentMethods: [...methods.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([method, figures]) => ({
            method,
            confirmed: figures.confirmed,
            confirmedAmount: figures.amounts.map(toMoneyTotal),
          })),
      },
      activeServices: await repo.activeServices(scope),
    };
  }

  async products(
    scope: TenantContext,
    actor: ActorContext,
    request: ReportRangeRequest,
    by: ReportProductRanking,
    paging: { readonly limit?: number; readonly page?: number },
  ): Promise<ReportProductsResponse> {
    const r = await this.prepare(scope, actor, request, REPORTS_VIEW_PERMISSION);
    const { limit, page, offset } = rankingPage(paging);
    const ranked = await this.deps.repository.productRanking(
      scope,
      r.current,
      by,
      await this.deps.salesCurrency.salesCurrency(scope),
      limit,
      offset,
    );
    return {
      period: r.wire,
      by,
      page,
      limit,
      totalRows: ranked.totalRows,
      rows: ranked.rows.map((row, i) => ({
        rank: offset + i + 1,
        productId: row.productId,
        title: row.title,
        categoryName: row.categoryName,
        categoryEmoji: row.categoryEmoji,
        productStatus: row.productStatus,
        orders: row.orders,
        quantity: row.quantity,
        revenue: row.revenue.toString(),
        currency: row.currency,
      })),
    };
  }

  async services(
    scope: TenantContext,
    actor: ActorContext,
    request: ReportRangeRequest,
  ): Promise<ReportServicesResponse> {
    const r = await this.prepare(scope, actor, request, REPORTS_VIEW_PERMISSION);
    const repo = this.deps.repository;
    const created = await repo.newServices(scope, r.current);
    const createdBefore = await repo.newServices(scope, r.previous);
    const states = await repo.serviceStates(scope);
    const purposes: readonly OrderPurpose[] = REPORT_COMMERCIAL_OPERATION_TYPES;
    const now = await repo.purposeFigures(scope, r.current, purposes);
    const before = await repo.purposeFigures(scope, r.previous, purposes);
    const traffic = await repo.trafficSold(scope, r.current);
    return {
      period: this.comparisonPeriod(r, await this.comparisonHistory(scope, [r])),
      newServices: pair(created.paid, createdBefore.paid),
      newTrialServices: pair(created.trial, createdBefore.trial),
      activeServices: states.get('ACTIVE') ?? 0,
      states: SERVICE_STATES.map((state) => ({ state, count: states.get(state) ?? 0 })),
      operations: purposes.map((purpose) => {
        const a = now.find((row) => row.purpose === purpose);
        const b = before.find((row) => row.purpose === purpose);
        return {
          purpose,
          orders: pair(a?.orders ?? 0, b?.orders ?? 0),
          revenue: moneyPair(a?.revenue ?? [], b?.revenue ?? []),
        };
      }),
      trafficSoldBytes: traffic.bytes.toString(),
      unlimitedTrafficLines: traffic.unlimitedLines,
    };
  }

  async infrastructure(
    scope: TenantContext,
    actor: ActorContext,
    request: ReportRangeRequest,
  ): Promise<ReportInfrastructureResponse> {
    const r = await this.prepare(scope, actor, request, REPORTS_VIEW_PERMISSION);
    const figures = await this.deps.repository.panelFigures(
      scope,
      r.current,
      REPORT_ENTITY_ROWS_MAX + 1,
    );
    const figuresOf = (row: {
      servicesCreated: number;
      activeServices: number;
      trafficSoldBytes: bigint;
      unlimitedTrafficLines: number;
      provisioningFailures: number;
    }) => ({
      servicesCreated: row.servicesCreated,
      activeServices: row.activeServices,
      trafficSoldBytes: row.trafficSoldBytes.toString(),
      unlimitedTrafficLines: row.unlimitedTrafficLines,
      provisioningFailures: row.provisioningFailures,
    });
    return {
      period: r.wire,
      panels: figures.panels.slice(0, REPORT_ENTITY_ROWS_MAX).map((row) => ({
        panelId: row.panelId,
        panelName: row.panelName,
        providerType: row.providerType,
        ...figuresOf(row),
      })),
      providers: figures.providers.map((row) => ({
        providerType: row.providerType,
        ...figuresOf(row),
      })),
      truncated: figures.panels.length > REPORT_ENTITY_ROWS_MAX,
      locationSupported: false,
    };
  }

  async payments(
    scope: TenantContext,
    actor: ActorContext,
    request: ReportRangeRequest,
  ): Promise<ReportPaymentsResponse> {
    const r = await this.prepare(scope, actor, request, REPORTS_VIEW_PERMISSION);
    const groups = await this.deps.repository.paymentGroups(scope, r.current);
    const totals = zeroCounts();
    const totalAmounts: CurrencyAmount[] = [];
    for (const group of groups) {
      for (const state of PAYMENT_STATES) totals[state] += group.counts[state];
      addAmounts(totalAmounts, group.confirmedAmount);
    }
    return {
      period: r.wire,
      rows: groups.map((group) => ({
        method: group.method,
        provider: group.provider,
        kind: group.kind,
        ...paymentFigures(group.counts, group.confirmedAmount),
      })),
      totals: paymentFigures(totals, totalAmounts),
    };
  }

  async wallet(
    scope: TenantContext,
    actor: ActorContext,
    request: ReportRangeRequest,
  ): Promise<ReportWalletResponse> {
    const r = await this.prepare(scope, actor, request, REPORTS_VIEW_PERMISSION);
    const reasons = await this.deps.repository.walletReasons(scope, r.current);
    const groups = new Map<
      string,
      { group: WalletReportGroup; currency: CurrencyCode; entries: number; amount: bigint }
    >();
    for (const row of reasons) {
      const group = WALLET_REPORT_GROUP_OF[row.reason];
      const key = `${group}|${row.currency}`;
      const found = groups.get(key) ?? { group, currency: row.currency, entries: 0, amount: 0n };
      // A group can hold both directions (ADMINISTRATIVE); its total is signed like the
      // ledger's own balance, so a debit is never added to a credit total (RSV2-BR-019).
      found.entries += row.entries;
      found.amount += row.direction === 'CREDIT' ? row.amount : -row.amount;
      groups.set(key, found);
    }
    const balances = await this.deps.repository.walletBalances(scope);
    return {
      period: r.wire,
      reasons: reasons.map((row) => ({
        reason: row.reason,
        direction: row.direction,
        group: WALLET_REPORT_GROUP_OF[row.reason],
        currency: row.currency,
        entries: row.entries,
        amount: row.amount.toString(),
      })),
      groups: [...groups.values()].map((g) => ({
        group: g.group,
        currency: g.currency,
        entries: g.entries,
        amount: g.amount.toString(),
      })),
      balances: balances.map(toMoneyTotal),
    };
  }

  async referrals(
    scope: TenantContext,
    actor: ActorContext,
    request: ReportRangeRequest,
    by: ReportReferrerRanking,
    paging: { readonly limit?: number; readonly page?: number },
  ): Promise<ReportReferralsResponse> {
    const r = await this.prepare(scope, actor, request, REPORTS_VIEW_PERMISSION);
    const repo = this.deps.repository;
    const current = await repo.referralSignups(scope, r.current);
    const previous = await repo.referralSignups(scope, r.previous);
    const reasons = await repo.walletReasons(scope, r.current);
    const reward = (reason: string): CountedAmount[] =>
      reasons
        .filter((row) => row.reason === reason)
        .map((row) => ({ currency: row.currency, amount: row.amount, entries: row.entries }));
    const referred = await repo.referredSales(scope, r.current);
    const rankingCurrency = await this.deps.salesCurrency.salesCurrency(scope);
    const { limit, page, offset } = rankingPage(paging);
    const top = await repo.topReferrers(scope, r.current, by, rankingCurrency, limit, offset);
    return {
      period: r.wire,
      signups: pair(current.signups, previous.signups),
      convertedBuyers: current.converted,
      conversionBasisPoints: basisPoints(current.converted, current.signups),
      signupGifts: reward('REFERRAL_SIGNUP_GIFT').map(toMoneyCount),
      commissions: reward('REFERRAL_COMMISSION').map(toMoneyCount),
      commissionReversals: reward('REFERRAL_COMMISSION_REVERSAL').map(toMoneyCount),
      referredSales: referred.sales,
      referredRevenue: referred.revenue.map(toMoneyTotal),
      topReferrers: {
        by,
        rankingCurrency,
        page,
        limit,
        totalRows: top.totalRows,
        rows: top.rows.map((row, i) => ({
          rank: offset + i + 1,
          referrerId: row.referrerId,
          referrerName: row.name,
          signups: row.signups,
          convertedBuyers: row.convertedBuyers,
          revenue: row.revenue.map(toMoneyTotal),
          commission: row.commission.map(toMoneyTotal),
        })),
      },
    };
  }

  async resellers(
    scope: TenantContext,
    actor: ActorContext,
    request: ReportRangeRequest,
    kind?: ResellerKind,
  ): Promise<ReportResellersResponse> {
    const r = await this.prepare(scope, actor, request, REPORTS_VIEW_PERMISSION);
    const selling = await this.deps.salesCurrency.salesCurrency(scope);
    const rows = await this.deps.repository.resellers(
      scope,
      r.current,
      selling,
      REPORT_ENTITY_ROWS_MAX + 1,
      kind,
    );
    return {
      period: r.wire,
      truncated: rows.length > REPORT_ENTITY_ROWS_MAX,
      rows: rows.slice(0, REPORT_ENTITY_ROWS_MAX).map((row) => ({
        resellerCustomerId: row.resellerCustomerId,
        resellerName: row.name,
        kind: row.kind,
        tierName: row.tierName,
        status: row.status,
        orders: row.orders,
        sales: row.sales.map(toMoneyTotal),
        services: row.services,
        // Reseller credit was removed: no limit, only a legacy debt. A ZERO money object
        // rather than null, so a browser bundle from before the decision still parses it.
        creditLimit: { amountMinor: '0', currency: selling },
        ...((debt) => ({
          creditInUse: { amountMinor: debt.amountMinor.toString(), currency: debt.currency },
        }))(resellerDebtOf(row, selling)),
      })),
    };
  }

  async failures(
    scope: TenantContext,
    actor: ActorContext,
    request: ReportRangeRequest,
  ): Promise<ReportFailuresResponse> {
    const r = await this.prepare(scope, actor, request, REPORTS_VIEW_PERMISSION);
    const totals = await this.deps.repository.failures(scope, r.current);
    const commercial = new Set<string>(REPORT_COMMERCIAL_OPERATION_TYPES);
    const sum = (predicate: (type: string, state: string) => boolean): number =>
      totals.operations
        .filter((row) => predicate(row.type, row.state))
        .reduce((total, row) => total + row.count, 0);
    const byKind = new Map<string | null, number>();
    for (const row of totals.operations) {
      byKind.set(row.failureKind, (byKind.get(row.failureKind) ?? 0) + row.count);
    }
    return {
      period: r.wire,
      payments: { ...totals.payments, unknownNow: totals.paymentsUnknownNow },
      provisioning: {
        failed: sum((type, state) => type === 'PROVISION' && state === 'FAILED'),
        abandoned: sum((type, state) => type === 'PROVISION' && state === 'ABANDONED'),
      },
      commercialOperations: {
        failed: sum((type, state) => commercial.has(type) && state === 'FAILED'),
        abandoned: sum((type, state) => commercial.has(type) && state === 'ABANDONED'),
      },
      operationsUnknownNow: totals.operationsUnknownNow,
      byFailureKind: [...byKind.entries()]
        .map(([failureKind, count]) => ({ failureKind, count }))
        .sort(
          (a, b) => b.count - a.count || String(a.failureKind).localeCompare(String(b.failureKind)),
        ),
      ordersRefunded: totals.ordersRefunded,
    };
  }

  // --- Drill-down ---------------------------------------------------------------

  async orders(
    scope: TenantContext,
    actor: ActorContext,
    request: ReportRangeRequest,
    query: {
      readonly purpose?: OrderPurpose;
      readonly productId?: string;
      readonly limit?: number;
      readonly after?: KeysetPosition;
    },
  ): Promise<{
    readonly response: Omit<ReportOrdersResponse, 'nextCursor'>;
    readonly next: KeysetPosition | null;
  }> {
    const r = await this.prepare(scope, actor, request, REPORTS_VIEW_PERMISSION);
    const page = await this.deps.repository.orders(
      scope,
      r.current,
      {
        ...(query.purpose === undefined ? {} : { purpose: query.purpose }),
        ...(query.productId === undefined ? {} : { productId: query.productId }),
      },
      query.limit ?? REPORT_DRILLDOWN_PAGE_DEFAULT,
      query.after ?? null,
    );
    return { response: { period: r.wire, rows: page.rows.map(toOrderWire) }, next: page.next };
  }

  async paymentAttempts(
    scope: TenantContext,
    actor: ActorContext,
    request: ReportRangeRequest,
    query: {
      readonly method?: PaymentMethod;
      readonly provider?: string;
      readonly kind?: ReportPaymentKind;
      readonly state?: PaymentState;
      readonly limit?: number;
      readonly after?: KeysetPosition;
    },
  ): Promise<{
    readonly response: Omit<ReportPaymentAttemptsResponse, 'nextCursor'>;
    readonly next: KeysetPosition | null;
  }> {
    const r = await this.prepare(scope, actor, request, REPORTS_VIEW_PERMISSION);
    const page = await this.deps.repository.paymentAttempts(
      scope,
      r.current,
      {
        ...(query.method === undefined ? {} : { method: query.method }),
        ...(query.provider === undefined ? {} : { provider: query.provider }),
        ...(query.kind === undefined ? {} : { kind: query.kind }),
        ...(query.state === undefined ? {} : { state: query.state }),
      },
      query.limit ?? REPORT_DRILLDOWN_PAGE_DEFAULT,
      query.after ?? null,
    );
    return {
      response: {
        period: r.wire,
        rows: page.rows.map((row) => ({
          paymentId: row.paymentId,
          reference: row.reference,
          createdAt: row.createdAt.toISOString(),
          method: row.method,
          provider: row.provider,
          kind: row.kind,
          state: row.state,
          amount: row.amount.toString(),
          currency: row.currency,
          orderId: row.orderId,
        })),
      },
      next: page.next,
    };
  }

  async operations(
    scope: TenantContext,
    actor: ActorContext,
    request: ReportRangeRequest,
    query: {
      readonly group?: ReportOperationGroup;
      readonly limit?: number;
      readonly after?: KeysetPosition;
    },
  ): Promise<{
    readonly response: Omit<ReportOperationsResponse, 'nextCursor'>;
    readonly next: KeysetPosition | null;
  }> {
    const r = await this.prepare(scope, actor, request, REPORTS_VIEW_PERMISSION);
    const page = await this.deps.repository.failedOperations(
      scope,
      r.current,
      query.group,
      query.limit ?? REPORT_DRILLDOWN_PAGE_DEFAULT,
      query.after ?? null,
    );
    return {
      response: {
        period: r.wire,
        rows: page.rows.map((row) => ({
          operationId: row.operationId,
          serviceId: row.serviceId,
          orderId: row.orderId,
          panelId: row.panelId,
          panelName: row.panelName,
          type: row.type,
          state: row.state,
          failureKind: row.failureKind,
          completedAt: row.completedAt.toISOString(),
        })),
      },
      next: page.next,
    };
  }

  // --- Financial statement (Phase E2) -----------------------------------------------

  /**
   * The financial statement (`docs/financial-reports.md`): sales, cash from customers and
   * the wallet liability, per bucket and per currency, with the period totals that are the
   * buckets' exact sum. Same gate as every report, charged FIRST.
   */
  async financial(
    scope: TenantContext,
    actor: ActorContext,
    request: ReportRangeRequest,
    granularity?: FinancialGranularity,
  ): Promise<ReportFinancialResponse> {
    const r = await this.prepareFinancial(
      scope,
      actor,
      request,
      REPORTS_VIEW_PERMISSION,
      granularity,
    );
    const repo = this.deps.repository;
    const side = r.period.current;
    const statement = financialStatement({
      ...(await this.statementInput(scope, r)),
      opening: await repo.walletBalancesBefore(scope, side.start),
    });
    const byProduct = await repo.financialByProduct(scope, r.current, REPORT_ENTITY_ROWS_MAX);
    return {
      period: r.wire,
      granularity: r.period.granularity as FinancialGranularity,
      buckets: side.buckets.map((bucket) => ({
        index: bucket.index,
        start: bucket.start.toISOString(),
        end: bucket.end.toISOString(),
        label: bucket.label,
        lines: begun(bucket, side)
          ? (statement.buckets.get(bucket.index) ?? []).map(linesOnWire)
          : null,
      })),
      totals: statement.totals.map(linesOnWire),
      salesByChannel: (await repo.financialSalesByChannel(scope, r.current)).map((row) => ({
        method: row.method,
        provider: row.provider,
        currency: row.currency,
        orders: row.orders,
        sales: row.sales.toString(),
      })),
      cashByRoute: statement.cashByRoute.map((row) => ({
        method: row.method,
        provider: row.provider,
        kind: row.kind,
        currency: row.currency,
        payments: row.payments,
        principal: row.principal.toString(),
        customerFees: row.customerFees.toString(),
        customerPaid: row.customerPaid.toString(),
      })),
      byProduct: byProduct.rows.map((row) => ({
        productId: row.productId,
        title: row.title,
        currency: row.currency,
        orders: row.orders,
        sales: row.sales.toString(),
        refunds: row.refunds.toString(),
      })),
      byProductTruncated: byProduct.truncated,
      resellerSales: (await repo.financialResellerSales(scope, r.current)).map((row) => ({
        currency: row.currency,
        orders: row.entries,
        sales: row.amount.toString(),
      })),
      wallet: statement.wallet.map((row) => ({
        currency: row.currency,
        opening: row.opening.toString(),
        closing: row.closing.toString(),
        movements: row.movements.map((m) => ({ group: m.group, amount: m.amount.toString() })),
      })),
      providerFeeRecorded: false,
      profitSupported: false,
    };
  }

  // --- Export -------------------------------------------------------------------

  // --- Profit and loss (`packages/contracts/src/profit.ts` says how it is computed) ----

  async profit(
    scope: TenantContext,
    actor: ActorContext,
    request: ReportRangeRequest,
    query: ProfitQuery,
    signal?: AbortSignal,
  ): Promise<ProfitReport> {
    const r = await this.prepareFinancial(
      scope,
      actor,
      request,
      REPORTS_VIEW_PERMISSION,
      query.granularity,
    );
    const side = r.period.current;
    const currency = query.currency ?? (await this.deps.salesCurrency.salesCurrency(scope));
    const statement = profitStatement(
      await this.profitFacts(scope, r, { currency, section: query.section }, signal),
      currency,
      query.section,
      REPORT_ENTITY_ROWS_MAX,
    );
    return {
      period: r.wire,
      granularity: r.period.granularity as FinancialGranularity,
      section: query.section,
      currency,
      currencies: [...statement.currencies],
      totals: statement.totals,
      quality: statement.quality,
      sharedCosts: statement.sharedCosts,
      unclassifiedCredit: statement.unclassifiedCredit,
      buckets: side.buckets.map((bucket) => ({
        index: bucket.index,
        start: bucket.start.toISOString(),
        end: bucket.end.toISOString(),
        label: bucket.label,
        lines: begun(bucket, side) ? statement.lines(bucket.index) : null,
      })),
      sections: [...statement.sections],
      products: [...statement.products],
      audiences: statement.audiences.map(
        ({ key, section, title, lines, missing, incompleteNet }) => ({
          key,
          section,
          title,
          lines,
          missing,
          incompleteNet,
        }),
      ),
      categories: statement.categories.map((row) => ({
        ...row,
        title: row.title === '' ? null : row.title,
      })),
    };
  }

  private profitFacts(
    scope: TenantContext,
    r: Resolved,
    projection: ProfitProjection,
    signal?: AbortSignal,
  ): Promise<ProfitFacts> {
    const side = r.period.current;
    const read = () =>
      this.deps.profit.facts(
        scope,
        boundariesOf(side.buckets, side.effectiveEnd),
        projection,
        // Once admitted, finish the export and its required alert.
        projection === 'timeline' ? undefined : signal,
      );
    return this.profitQueue?.run(scope.tenantId, signal, read) ?? read();
  }

  async digitalSales(
    scope: TenantContext,
    actor: ActorContext,
    request: ReportRangeRequest,
  ): Promise<DigitalSalesResponse> {
    const r = await this.prepareFinancial(
      scope,
      actor,
      request,
      REPORTS_VIEW_PERMISSION,
      undefined,
    );
    const side = r.period.current;
    return {
      period: r.wire,
      digitalSales: await this.deps.customerPurchases.digitalSales(
        scope,
        boundariesOf(side.buckets, side.effectiveEnd),
      ),
    };
  }

  /** Who bought in the period, from which section and how much (`customer-purchases.ts`). */
  async customerPurchases(
    scope: TenantContext,
    actor: ActorContext,
    request: ReportRangeRequest,
    query: CustomerPurchasesReportQuery,
  ): Promise<CustomerPurchasesReport> {
    const r = await this.prepareFinancial(
      scope,
      actor,
      request,
      REPORTS_VIEW_PERMISSION,
      query.granularity,
    );
    const side = r.period.current;
    const currency = query.currency ?? (await this.deps.salesCurrency.salesCurrency(scope));
    const facts = await this.deps.customerPurchases.period(
      scope,
      boundariesOf(side.buckets, side.effectiveEnd),
      currency,
      CUSTOMER_PURCHASES_TOP,
    );
    const { vpnOnly, digitalOnly, both } = facts.buyers;
    const total = vpnOnly + digitalOnly + both;
    const net = facts.net.reduce((sum, one) => sum + one.amount, 0n);
    const of = (bucket: number, section: BusinessDomain) =>
      String(
        facts.net.find((one) => one.bucket === bucket && one.section === section)?.amount ?? 0n,
      );
    return {
      period: r.wire,
      granularity: r.period.granularity as FinancialGranularity,
      currency,
      currencies: [...facts.currencies],
      buyers: { total, vpnOnly, digitalOnly, both },
      digitalSales: facts.digitalSales,
      orders: facts.orders,
      netMinor: String(net),
      averageMinor: total === 0 ? null : String(net / BigInt(total)),
      buckets: side.buckets.map((bucket) => ({
        index: bucket.index,
        label: bucket.label,
        net: begun(bucket, side)
          ? { VPN: of(bucket.index, 'VPN'), DIGITAL: of(bucket.index, 'DIGITAL') }
          : null,
      })),
      top: facts.top,
    };
  }

  /** The orders of the period whose cost is not known, for the owner to state it. */
  async ordersWithoutCost(
    scope: TenantContext,
    actor: ActorContext,
    request: ReportRangeRequest,
    input: unknown,
  ): Promise<ProfitMissingPage> {
    const r = await this.prepare(scope, actor, request, REPORTS_VIEW_PERMISSION);
    const { section, currency, cursor } = profitMissingQuerySchema.parse(input);
    const rows = await this.deps.profit.ordersWithoutCost(
      scope,
      r.current,
      {
        section,
        currency: currency ?? (await this.deps.salesCurrency.salesCurrency(scope)),
        after: positionOf(cursor),
      },
      EXPENSE_PAGE + 1,
    );
    const page = rows.slice(0, EXPENSE_PAGE);
    return {
      items: page.map(({ cursor: _cursor, ...item }) => item),
      nextCursor: rows.length > EXPENSE_PAGE ? (page.at(-1)?.cursor ?? null) : null,
    };
  }

  async expenses(
    scope: TenantContext,
    actor: ActorContext,
    request: ReportRangeRequest,
    input: unknown,
  ): Promise<ExpensePage> {
    const r = await this.prepare(scope, actor, request, REPORTS_VIEW_PERMISSION);
    const { cursor, ...filter } = expenseQuerySchema.parse(input);
    const [rows, totals] = await Promise.all([
      this.deps.expenses.page(
        scope,
        r.current,
        { ...filter, after: positionOf(cursor) },
        EXPENSE_PAGE + 1,
      ),
      this.deps.expenses.totals(scope, r.current),
    ]);
    const page = rows.slice(0, EXPENSE_PAGE);
    return {
      period: r.wire,
      items: page.map(({ expense }) => expense),
      nextCursor: rows.length > EXPENSE_PAGE ? (page.at(-1)?.cursor ?? null) : null,
      totals: [...new Set(totals.map((row) => row.currency))].map((currency) => {
        const mine = totals.filter((row) => row.currency === currency);
        return {
          currency,
          count: mine.reduce((sum, row) => sum + row.count, 0),
          amountMinor: mine.reduce((sum, row) => sum + row.amount, 0n).toString(),
          byCategory: mine.map((row) => ({
            category: row.category,
            amountMinor: row.amount.toString(),
          })),
        };
      }),
    };
  }

  /**
   * One report, rendered to a file on the server (spec §19).
   *
   * Charged on `reports.export` and the owner role. Bounded: a result larger than
   * `REPORT_EXPORT_ROW_MAX` is REFUSED with a request to narrow the range, never cut short
   * — a truncated export is a file whose totals are wrong and nothing in it says so.
   */
  async export(
    scope: TenantContext,
    actor: ActorContext,
    request: ReportRangeRequest,
    report: ReportExportKind,
    format: ReportExportFormat,
    granularity?: FinancialGranularity,
    kind?: ResellerKind,
    signal?: AbortSignal,
  ): Promise<ReportExportFile> {
    // The financial file is bucketed as the page is, by the same resolution.
    const r =
      report === 'FINANCIAL' || report === 'PROFIT'
        ? await this.prepareFinancial(scope, actor, request, REPORTS_EXPORT_PERMISSION, granularity)
        : await this.prepare(scope, actor, request, REPORTS_EXPORT_PERMISSION);
    const presentation = { timezone: r.period.timezone, calendar: r.period.calendar };
    const table = await this.exportTable(scope, r, report, presentation, kind, signal);
    if (table.rows.length > REPORT_EXPORT_ROW_MAX) {
      throw errors.validation(
        CONTROL_ERROR_CODES.INVALID_VALUE,
        `This export has more than ${REPORT_EXPORT_ROW_MAX} rows. Choose a shorter range.`,
        { limit: REPORT_EXPORT_ROW_MAX },
      );
    }
    const bytes = format === 'csv' ? this.deps.writer.csv(table) : this.deps.writer.xlsx(table);
    await this.deps.ownerAlerts?.dataExported(scope, actor, {
      kind: 'REPORT',
      rows: table.rows.length,
      format: `${report} ${format}`,
    });
    return {
      fileName: `${exportFileStem(report, r, this.deps.periods)}.${format}`,
      contentType:
        format === 'csv'
          ? 'text/csv; charset=utf-8'
          : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      bytes,
    };
  }

  private async exportTable(
    scope: TenantContext,
    r: Resolved,
    report: ReportExportKind,
    presentation: { timezone: string; calendar: ResolvedPeriod['calendar'] },
    kind?: ResellerKind,
    signal?: AbortSignal,
  ): Promise<ExportTable> {
    const repo = this.deps.repository;
    const cap = REPORT_EXPORT_ROW_MAX + 1;
    const sheetName = report;
    switch (report) {
      case 'SALES': {
        const rows: OrderRow[] = [];
        let after: KeysetPosition | null = null;
        // Walked in pages so that no single statement is unbounded, and stopped one row
        // past the cap so an oversized export is refused rather than silently cut.
        do {
          // Sales only: a trial is a successful order but never a sale, so it has no row
          // in a file called SALES and no share of its row cap.
          const page = await repo.orders(
            scope,
            r.current,
            { purposes: SALE_ORDER_PURPOSES },
            1_000,
            after,
          );
          rows.push(...page.rows);
          after = page.next;
        } while (after !== null && rows.length < cap);
        return table(
          sheetName,
          [
            ['orderId', 'text'],
            ['settledAtLocal', 'text'],
            ['settledAtUtc', 'text'],
            ['purpose', 'text'],
            ['title', 'text'],
            ['category', 'text'],
            ['subtotal', 'money'],
            ['discount', 'money'],
            ['total', 'money'],
            ['currency', 'text'],
            ['paymentMethod', 'text'],
            ['paymentRoute', 'text'],
            ['customerId', 'text'],
          ],
          rows.map((row) => ({
            orderId: row.orderId,
            settledAtLocal: this.deps.periods.formatLocalDateTime(row.settledAt, presentation),
            settledAtUtc: row.settledAt.toISOString(),
            purpose: row.purpose,
            title: row.title,
            category: row.categoryName,
            subtotal: { amountMinor: row.subtotal, currency: row.currency },
            discount: { amountMinor: row.discount, currency: row.currency },
            total: { amountMinor: row.total, currency: row.currency },
            currency: row.currency,
            paymentMethod: row.paymentMethod,
            paymentRoute: row.paymentProvider,
            customerId: row.customerId,
          })),
        );
      }
      case 'PRODUCTS': {
        const ranked = await repo.productRanking(
          scope,
          r.current,
          'REVENUE',
          await this.deps.salesCurrency.salesCurrency(scope),
          cap,
          0,
        );
        return table(
          sheetName,
          [
            ['rank', 'number'],
            ['productId', 'text'],
            ['title', 'text'],
            ['category', 'text'],
            ['productStatus', 'text'],
            ['orders', 'number'],
            ['quantity', 'number'],
            ['revenue', 'money'],
            ['currency', 'text'],
          ],
          ranked.rows.map((row, i) => ({
            rank: i + 1,
            productId: row.productId,
            title: row.title,
            category: row.categoryName,
            productStatus: row.productStatus,
            orders: row.orders,
            quantity: row.quantity,
            revenue: { amountMinor: row.revenue, currency: row.currency },
            currency: row.currency,
          })),
        );
      }
      case 'PAYMENTS': {
        const groups = await repo.paymentGroups(scope, r.current);
        const out: Record<string, ExportCell>[] = [];
        for (const group of groups) {
          const figures = paymentFigures(group.counts, group.confirmedAmount);
          const amounts = group.confirmedAmount.length > 0 ? group.confirmedAmount : [null];
          for (const amount of amounts) {
            out.push({
              method: group.method,
              route: group.provider,
              kind: group.kind,
              attempts: figures.attempts,
              confirmed: figures.confirmed,
              failed: figures.failed,
              cancelled: figures.cancelled,
              expired: figures.expired,
              pending: figures.pending,
              unknown: figures.unknown,
              successRatePercent:
                figures.successRateBasisPoints === null
                  ? null
                  : figures.successRateBasisPoints / 100,
              confirmedAmount:
                amount === null ? null : { amountMinor: amount.amount, currency: amount.currency },
              currency: amount === null ? null : amount.currency,
            });
          }
        }
        return table(
          sheetName,
          [
            ['method', 'text'],
            ['route', 'text'],
            ['kind', 'text'],
            ['attempts', 'number'],
            ['confirmed', 'number'],
            ['failed', 'number'],
            ['cancelled', 'number'],
            ['expired', 'number'],
            ['pending', 'number'],
            ['unknown', 'number'],
            ['successRatePercent', 'number'],
            ['confirmedAmount', 'money'],
            ['currency', 'text'],
          ],
          out,
        );
      }
      case 'WALLET': {
        const reasons = await repo.walletReasons(scope, r.current);
        return table(
          sheetName,
          [
            ['reason', 'text'],
            ['group', 'text'],
            ['direction', 'text'],
            ['entries', 'number'],
            ['amount', 'money'],
            ['currency', 'text'],
          ],
          reasons.map((row) => ({
            reason: row.reason,
            group: WALLET_REPORT_GROUP_OF[row.reason],
            direction: row.direction,
            entries: row.entries,
            amount: { amountMinor: row.amount, currency: row.currency },
            currency: row.currency,
          })),
        );
      }
      case 'INFRASTRUCTURE': {
        const figures = await repo.panelFigures(scope, r.current, cap);
        return table(
          sheetName,
          [
            ['panelName', 'text'],
            ['providerType', 'text'],
            ['servicesCreated', 'number'],
            ['activeServices', 'number'],
            ['trafficSoldBytes', 'number'],
            ['unlimitedTrafficLines', 'number'],
            ['provisioningFailures', 'number'],
          ],
          figures.panels.map((row) => ({
            panelName: row.panelName,
            providerType: row.providerType,
            servicesCreated: row.servicesCreated,
            activeServices: row.activeServices,
            trafficSoldBytes: row.trafficSoldBytes,
            unlimitedTrafficLines: row.unlimitedTrafficLines,
            provisioningFailures: row.provisioningFailures,
          })),
        );
      }
      case 'REFERRALS': {
        const currency = await this.deps.salesCurrency.salesCurrency(scope);
        const top = await repo.topReferrers(scope, r.current, 'REVENUE', currency, cap, 0);
        /*
         * One row per referrer PER CURRENCY, as the screen shows them and as the resellers
         * export does. Keeping only the sales currency dropped every other amount — and
         * every amount in a previous sales currency — from the file without a trace.
         */
        const out: Record<string, ExportCell>[] = [];
        top.rows.forEach((row, i) => {
          const currencies = [
            ...new Set([...row.revenue, ...row.commission].map((a) => a.currency)),
          ].sort();
          const inCurrency = (amounts: readonly CurrencyAmount[], code: CurrencyCode): bigint =>
            amounts.find((a) => a.currency === code)?.amount ?? 0n;
          for (const code of currencies.length > 0 ? currencies : [currency]) {
            out.push({
              rank: i + 1,
              referrerId: row.referrerId,
              referrerName: row.name,
              signups: row.signups,
              convertedBuyers: row.convertedBuyers,
              revenue: { amountMinor: inCurrency(row.revenue, code), currency: code },
              commission: { amountMinor: inCurrency(row.commission, code), currency: code },
              currency: code,
            });
          }
        });
        return table(
          sheetName,
          [
            ['rank', 'number'],
            ['referrerId', 'text'],
            ['referrerName', 'text'],
            ['signups', 'number'],
            ['convertedBuyers', 'number'],
            ['revenue', 'money'],
            ['commission', 'money'],
            ['currency', 'text'],
          ],
          out,
        );
      }
      case 'RESELLERS': {
        const selling = await this.deps.salesCurrency.salesCurrency(scope);
        const rows = await repo.resellers(scope, r.current, selling, cap, kind);
        const out: Record<string, ExportCell>[] = [];
        for (const row of rows) {
          const sales = row.sales.length > 0 ? row.sales : [null];
          const debt = resellerDebtOf(row, selling);
          for (const sale of sales) {
            out.push({
              resellerCustomerId: row.resellerCustomerId,
              resellerName: row.name,
              resellerKind: row.kind,
              tierName: row.tierName,
              status: row.status,
              orders: row.orders,
              sales: sale === null ? null : { amountMinor: sale.amount, currency: sale.currency },
              currency: sale === null ? null : sale.currency,
              services: row.services,
              creditInUse: { amountMinor: debt.amountMinor, currency: debt.currency },
            });
          }
        }
        return table(
          sheetName,
          [
            ['resellerCustomerId', 'text'],
            ['resellerName', 'text'],
            ['resellerKind', 'text'],
            ['tierName', 'text'],
            ['status', 'text'],
            ['orders', 'number'],
            ['sales', 'money'],
            ['currency', 'text'],
            ['services', 'number'],
            ['creditInUse', 'money'],
          ],
          out,
        );
      }
      case 'FINANCIAL': {
        /*
         * One row per begun bucket and currency — exactly the cells the page's table shows —
         * and no total row: a spreadsheet's column sum IS the page's period total, and a
         * total row inside the data would be summed into it. The integration suite holds
         * the column sums to the displayed totals.
         */
        // An export only consumes per-bucket cells. It needs no opening
        // ledger scan, liability reconstruction or channel breakdown.
        const statement = financialFigures(await this.statementInput(scope, r));
        const side = r.period.current;
        const out: Record<string, ExportCell>[] = [];
        for (const bucket of side.buckets) {
          if (!begun(bucket, side)) continue;
          for (const lines of statement.buckets.get(bucket.index) ?? []) {
            const m = (amount: bigint): ExportCell => ({
              amountMinor: amount,
              currency: lines.currency,
            });
            out.push({
              bucket: bucket.label,
              bucketStartUtc: bucket.start.toISOString(),
              bucketEndUtc: bucket.end.toISOString(),
              currency: lines.currency,
              salesCount: lines.salesCount,
              grossSales: m(lines.grossSales),
              discounts: m(lines.discounts),
              sales: m(lines.sales),
              refundCount: lines.refundCount,
              refunds: m(lines.refunds),
              refundsToWallet: m(lines.refundsToWallet),
              refundsPaidOut: m(lines.refundsPaidOut),
              netSales: m(lines.netSales),
              externalPayments: lines.externalPayments,
              principalReceived: m(lines.principalReceived),
              customerFees: m(lines.customerFees),
              customerPaid: m(lines.customerPaid),
              receiptCredits: m(lines.receiptCredits),
              walletTopups: m(lines.walletTopups),
              walletSpending: m(lines.walletSpending),
              cashbackNet: m(lines.cashbackNet),
              commissionNet: m(lines.commissionNet),
              gifts: m(lines.gifts),
            });
          }
        }
        return table(
          sheetName,
          [
            ['bucket', 'text'],
            ['bucketStartUtc', 'text'],
            ['bucketEndUtc', 'text'],
            ['currency', 'text'],
            ['salesCount', 'number'],
            ['grossSales', 'money'],
            ['discounts', 'money'],
            ['sales', 'money'],
            ['refundCount', 'number'],
            ['refunds', 'money'],
            ['refundsToWallet', 'money'],
            ['refundsPaidOut', 'money'],
            ['netSales', 'money'],
            ['externalPayments', 'number'],
            ['principalReceived', 'money'],
            ['customerFees', 'money'],
            ['customerPaid', 'money'],
            ['receiptCredits', 'money'],
            ['walletTopups', 'money'],
            ['walletSpending', 'money'],
            ['cashbackNet', 'money'],
            ['commissionNet', 'money'],
            ['gifts', 'money'],
          ],
          out,
        );
      }
      case 'PROFIT': {
        // As FINANCIAL: a row per begun bucket and currency and no total row, so a column's sum
        // is the figure the page shows.
        const facts = await this.profitFacts(scope, r, 'timeline', signal);
        const side = r.period.current;
        const out: Record<string, ExportCell>[] = [];
        const timelines = profitTimelines(facts);
        const started = side.buckets.filter((one) => begun(one, side));
        for (const currency of timelines.currencies) {
          for (const section of ['VPN', 'DIGITAL', 'ALL'] as const) {
            for (const bucket of started) {
              const { orders, ...lines } = timelines.lines(currency, section, bucket.index);
              out.push({
                bucket: bucket.label,
                bucketStartUtc: bucket.start.toISOString(),
                bucketEndUtc: bucket.end.toISOString(),
                section,
                currency,
                orders,
                ...Object.fromEntries(
                  Object.entries(lines).map(([key, value]): [string, ExportCell] => [
                    key,
                    { amountMinor: BigInt(value ?? '0'), currency },
                  ]),
                ),
              });
            }
          }
        }
        return table(
          sheetName,
          [
            ['bucket', 'text'],
            ['bucketStartUtc', 'text'],
            ['bucketEndUtc', 'text'],
            ['section', 'text'],
            ['currency', 'text'],
            ['orders', 'number'],
            ...PROFIT_MONEY_COLUMNS.map((key) => [key, 'money'] as const),
          ],
          out,
        );
      }
      case 'EXPENSES': {
        const out: Record<string, ExportCell>[] = [];
        let after: { at: string; id: string } | null = null;
        do {
          const rows = await this.deps.expenses.page(scope, r.current, { after }, 1_000);
          for (const { expense } of rows) {
            out.push({
              incurredAtUtc: expense.incurredAt,
              title: expense.title,
              category: expense.category,
              scope: expense.scope,
              amount: { amountMinor: BigInt(expense.amountMinor), currency: expense.currency },
              currency: expense.currency,
              recordedBy: expense.recordedBy ?? '',
              state: expense.voided === null ? 'RECORDED' : 'VOIDED',
              voidReason: expense.voided?.reason ?? '',
            });
          }
          after = rows.length < 1_000 ? null : positionOf(rows.at(-1)?.cursor);
        } while (after !== null && out.length < cap);
        return table(
          sheetName,
          [
            ['incurredAtUtc', 'text'],
            ['title', 'text'],
            ['category', 'text'],
            ['scope', 'text'],
            ['amount', 'money'],
            ['currency', 'text'],
            ['recordedBy', 'text'],
            ['state', 'text'],
            ['voidReason', 'text'],
          ],
          out,
        );
      }
      default: {
        const unreachable: never = report;
        throw new Error(`unknown report ${String(unreachable)}`);
      }
    }
  }

  // --- Shared -------------------------------------------------------------------

  /**
   * The period for the financial statement: the caller's DAY/WEEK/MONTH, or the length rule
   * with an hour read as a day. Authorizes FIRST, through `prepare`.
   */
  private async prepareFinancial(
    scope: TenantContext,
    actor: ActorContext,
    request: ReportRangeRequest,
    permission: typeof REPORTS_VIEW_PERMISSION,
    granularity: FinancialGranularity | undefined,
  ): Promise<Resolved> {
    const r = await this.prepare(scope, actor, request, permission);
    const wanted = granularity ?? financialGranularityFor(r.period.current.localDays);
    if (wanted === r.period.granularity) return r;
    const presentation = { timezone: r.period.timezone, calendar: r.period.calendar };
    return this.resolvedOf(
      this.deps.periods.resolve(
        {
          range: request.range,
          ...(request.from === undefined ? {} : { from: request.from }),
          ...(request.to === undefined ? {} : { to: request.to }),
          granularity: wanted,
        },
        // The SAME instant: re-resolving must not move "now" between the two reads.
        r.period.now,
        presentation,
      ),
    );
  }

  /**
   * The statement over the current period's begun buckets (`docs/financial-reports.md`).
   * Four bucketed statements, one per kind of fact, shared by the page and exports.
   */
  private async statementInput(scope: TenantContext, r: Resolved): Promise<BucketInput> {
    const repo = this.deps.repository;
    const side = r.period.current;
    const bounds = boundariesOf(side.buckets, side.effectiveEnd);
    return {
      begunBuckets: side.buckets.filter((b) => begun(b, side)).map((b) => b.index),
      sales: await repo.financialSales(scope, bounds),
      refunds: await repo.financialRefunds(scope, bounds),
      cash: await repo.financialCash(scope, bounds),
      ledger: await repo.financialLedger(scope, bounds),
    };
  }

  private async prepare(
    scope: TenantContext,
    actor: ActorContext,
    request: ReportRangeRequest,
    permission: typeof REPORTS_VIEW_PERMISSION,
  ): Promise<Resolved> {
    /*
     * Authority FIRST: a refused caller learns nothing about the tenant's figures, nor
     * whether a range that PARSED resolves on its calendar. The HTTP surface still checks
     * the SHAPE of a request (its schema and range syntax) before this runs, so a malformed
     * request is a 400 for anyone — that says nothing about the tenant.
     */
    await this.deps.access.authorize(scope, actor, permission);
    const presentation = await this.deps.presentation.presentationFor(scope);
    const period = this.deps.periods.resolve(
      {
        range: request.range,
        ...(request.from === undefined ? {} : { from: request.from }),
        ...(request.to === undefined ? {} : { to: request.to }),
      },
      this.deps.clock.now(),
      presentation,
    );
    return this.resolvedOf(period);
  }

  private comparisonHistory(scope: TenantContext, periods: readonly Resolved[]) {
    const starts = new Map<number, Date>();
    for (const period of periods) {
      for (const window of [period.current, period.previous]) {
        starts.set(window.from.getTime(), window.from);
      }
    }
    return this.deps.repository.comparisonHistoryIssues(scope, [...starts.values()]);
  }

  private comparisonPeriod(
    resolved: Resolved,
    history: ReadonlyMap<number, ComparisonHistoryIssue>,
  ): ReportPeriodResponse {
    const { current, previous, period, wire } = resolved;
    const issue: ReportComparisonIssue | undefined =
      current.from.getTime() >= current.to.getTime()
        ? 'PERIOD_NOT_STARTED'
        : period.shorterBaseline === true
          ? 'SHORTER_BASELINE'
          : (history.get(previous.from.getTime()) ?? history.get(current.from.getTime()));
    return issue === undefined ? wire : { ...wire, comparisonIssue: issue };
  }

  /** A resolved period with its wire form and the two windows its figures run over. */
  private resolvedOf(period: ResolvedPeriod): Resolved {
    const fmt = (d: PeriodSide['startLocal']): string => this.deps.periods.formatLocalDate(d);
    const side = (s: PeriodSide) => ({
      start: s.start.toISOString(),
      end: s.end.toISOString(),
      effectiveEnd: s.effectiveEnd.toISOString(),
      startLocal: fmt(s.startLocal),
      endLocalInclusive: fmt(s.endLocalInclusive),
    });
    return {
      period,
      wire: {
        range: period.range,
        timezone: period.timezone,
        calendar: period.calendar,
        granularity: period.granularity,
        current: side(period.current),
        previous: side(period.previous),
        lengthsDiffer: period.lengthsDiffer,
        generatedAt: period.now.toISOString(),
      },
      current: { from: period.current.start, to: period.current.effectiveEnd },
      previous: { from: period.previous.start, to: period.previous.effectiveEnd },
    };
  }

  /**
   * One side of a trend: its buckets, each with its exact value.
   *
   * Each side is read only up to its own effective end: `now` for a running current
   * period, and the like-for-like cut for its previous one. Reading the previous side's
   * whole nominal span would compare today's partial series with all of yesterday.
   */
  private async series(
    scope: TenantContext,
    metric: ReportTrendMetric,
    currency: CurrencyCode | null,
    side: PeriodSide,
  ): Promise<ReportBucket[]> {
    const values = await this.deps.repository.trend(
      scope,
      metric,
      currency,
      boundariesOf(side.buckets, side.effectiveEnd),
    );
    return side.buckets.map((bucket) => ({
      index: bucket.index,
      start: bucket.start.toISOString(),
      end: bucket.end.toISOString(),
      label: bucket.label,
      // A bucket that begins at or after its side's cut is unknown, never zero: the
      // chart must not draw a collapse for hours that have not happened yet, nor for
      // the part of the previous period the current one has not reached.
      value: begun(bucket, side) ? (values.get(bucket.index) ?? 0n).toString() : null,
    }));
  }
}

/**
 * One bucket's sales by kind. Folded through `dashboardSaleKindOf`, the one classifier; a
 * purpose with no kind (a trial) cannot reach here, since the statement selects sales only,
 * and would be dropped rather than counted as one if it did.
 */
export function salesKindCounts(
  purposes: ReadonlyMap<OrderPurpose, number> | undefined,
): Record<DashboardSaleKind, number> {
  const out: Record<DashboardSaleKind, number> = { NEW: 0, RENEWAL: 0, ADDON: 0 };
  for (const [purpose, n] of purposes ?? []) {
    const kind = dashboardSaleKindOf(purpose);
    if (kind !== null) out[kind] += n;
  }
  return out;
}

/** `<instant>|<uuid>`, as a list's own cursor writes it. Anything else is no position. */
/** Where a page starts: `instant|id`, as the last row of the page before said it. */
export function positionOf(cursor: string | undefined): { at: string; id: string } | null {
  if (cursor === undefined) return null;
  const [at, id] = cursor.split('|');
  if (
    at === undefined ||
    Number.isNaN(Date.parse(at)) ||
    id === undefined ||
    !/^[0-9a-f-]{36}$/u.test(id)
  ) {
    throw errors.validation(CONTROL_ERROR_CODES.INVALID_VALUE, 'This page no longer exists.');
  }
  return { at, id };
}

const PROFIT_MONEY_COLUMNS = [
  'listed',
  'discounts',
  'refunds',
  'netRevenue',
  'revenueWithoutCost',
  'directCost',
  'gatewayFees',
  'gatewayCustomerFees',
  'gatewayActualFees',
  'gatewayEstimatedFees',
  'compensation',
  'trafficGiftCost',
  'commission',
  'rewards',
  'grossProfit',
  'expenses',
  'operatingProfit',
] as const satisfies readonly Exclude<keyof ProfitLines, 'orders'>[];

/** Whether a bucket has begun before its side's cut; one that has not is unknown, never zero. */
function begun(bucket: BucketBounds, side: PeriodSide): boolean {
  return bucket.start.getTime() < side.effectiveEnd.getTime();
}

// --- Pure helpers -----------------------------------------------------------------

function pair(current: number, previous: number): CountComparison {
  return { current, previous };
}

/** Per currency, over the union of both sides; a currency absent from one side is zero there. */
export function moneyPair(
  current: readonly CurrencyAmount[],
  previous: readonly CurrencyAmount[],
): MoneyComparison {
  const currencies = [...new Set([...current, ...previous].map((a) => a.currency))].sort();
  const amount = (list: readonly CurrencyAmount[], currency: CurrencyCode): bigint =>
    list.filter((a) => a.currency === currency).reduce((total, a) => total + a.amount, 0n);
  return currencies.map((currency) => ({
    currency,
    current: amount(current, currency).toString(),
    previous: amount(previous, currency).toString(),
  }));
}

function entriesOf(rows: readonly CountedAmount[]): number {
  return rows.reduce((total, row) => total + row.entries, 0);
}

function addAmounts(into: CurrencyAmount[], add: readonly CurrencyAmount[]): void {
  for (const a of add) {
    const index = into.findIndex((x) => x.currency === a.currency);
    if (index === -1) into.push({ ...a });
    else
      into[index] = {
        currency: a.currency,
        amount: (into[index] as CurrencyAmount).amount + a.amount,
      };
  }
}

function zeroCounts(): Record<PaymentState, number> {
  return Object.fromEntries(PAYMENT_STATES.map((state) => [state, 0])) as Record<
    PaymentState,
    number
  >;
}

/** `numerator / denominator` in basis points, rounded down; null when nothing was decided. */
export function basisPoints(numerator: number, denominator: number): number | null {
  if (denominator <= 0) return null;
  return Math.floor((numerator * 10_000) / denominator);
}

/**
 * The payment figures for one group, and THE success-rate rule: confirmed over confirmed
 * plus the money-less terminal states. PENDING and UNKNOWN are in neither term.
 */
export function paymentFigures(
  counts: Readonly<Record<PaymentState, number>>,
  confirmedAmount: readonly CurrencyAmount[],
) {
  const failedTerminal = REPORT_FAILED_PAYMENT_STATES.reduce(
    (total, state) => total + counts[state],
    0,
  );
  return {
    attempts: PAYMENT_STATES.reduce((total, state) => total + counts[state], 0),
    confirmed: counts.CONFIRMED,
    failed: counts.FAILED,
    cancelled: counts.CANCELLED,
    expired: counts.EXPIRED,
    pending: counts.PENDING,
    unknown: counts.UNKNOWN,
    successRateBasisPoints: basisPoints(counts.CONFIRMED, counts.CONFIRMED + failedTerminal),
    confirmedAmount: confirmedAmount.map(toMoneyTotal),
  };
}

function toMoneyTotal(a: CurrencyAmount): { currency: CurrencyCode; amount: string } {
  return { currency: a.currency, amount: a.amount.toString() };
}

function toMoneyCount(a: CountedAmount): {
  currency: CurrencyCode;
  amount: string;
  entries: number;
} {
  return { currency: a.currency, amount: a.amount.toString(), entries: a.entries };
}

function toOrderWire(row: OrderRow) {
  return {
    orderId: row.orderId,
    settledAt: row.settledAt.toISOString(),
    purpose: row.purpose,
    title: row.title,
    categoryName: row.categoryName,
    subtotal: row.subtotal.toString(),
    discount: row.discount.toString(),
    total: row.total.toString(),
    currency: row.currency,
    paymentMethod: row.paymentMethod,
    paymentProvider: row.paymentProvider,
    customerId: row.customerId,
  };
}

/**
 * The `width_bucket` thresholds for the buckets that begin before `cut`, the last one
 * ending at `cut` when the cut falls inside it. Bucket `i` keeps index `i`; a bucket at or
 * after the cut gets no threshold and so no row.
 */
export function boundariesOf(buckets: readonly BucketBounds[], cut: Date): Date[] {
  const begun = buckets.filter((b) => b.start.getTime() < cut.getTime());
  if (begun.length === 0) return [];
  const last = begun.at(-1) as BucketBounds;
  const end = last.end.getTime() < cut.getTime() ? last.end : cut;
  return [...begun.map((b) => b.start), end];
}

function rankingPage(paging: { readonly limit?: number; readonly page?: number }): {
  limit: number;
  page: number;
  offset: number;
} {
  const limit = paging.limit ?? REPORT_RANKING_TOP;
  const page = paging.page ?? 1;
  const offset = (page - 1) * limit;
  if (offset + limit > REPORT_RANKING_DEPTH_MAX) {
    throw errors.validation(
      CONTROL_ERROR_CODES.INVALID_VALUE,
      `A ranking is paged no deeper than ${REPORT_RANKING_DEPTH_MAX} rows.`,
      { page, limit },
    );
  }
  return { limit, page, offset };
}

function table(
  report: ReportExportKind,
  columns: readonly (readonly [ExportColumnKey, ExportCellKind])[],
  rows: readonly Record<string, ExportCell>[],
): ExportTable {
  return { report, columns: columns.map(([key, kind]) => ({ key, kind })), rows };
}

/**
 * `nexa-sales-1405-07-01-to-1405-07-30`, a single day as one date, a whole calendar month
 * as `nexa-payments-1405-07` (spec §31). Tenant-calendar dates, Latin digits, no identifier.
 */
export function exportFileStem(
  report: ReportExportKind,
  r: { readonly period: ResolvedPeriod },
  periods: Pick<ReportPeriodResolver, 'formatLocalDate'>,
): string {
  const base = `nexa-${report.toLowerCase()}`;
  const { startLocal, endLocalInclusive } = r.period.current;
  const wholeMonth = r.period.range === 'THIS_MONTH' || r.period.range === 'PREVIOUS_MONTH';
  if (wholeMonth) {
    return `${base}-${String(startLocal.year).padStart(4, '0')}-${String(startLocal.month).padStart(2, '0')}`;
  }
  const from = periods.formatLocalDate(startLocal, '-');
  const to = periods.formatLocalDate(endLocalInclusive, '-');
  return from === to ? `${base}-${from}` : `${base}-${from}-to-${to}`;
}

/**
 * A reseller's legacy debt — the ONE derivation (`reseller-credit.ts`), never a second: the
 * negative part of the balance in the SELLING currency, the only currency a debit is written
 * in. Reseller credit was removed (owner decision, 2026-10-01), so the allowance is zero, no
 * limit is reported, and a debt run up before the decision is shown as it is.
 */
function resellerDebtOf(row: ResellerRow, selling: CurrencyCode): Money {
  const { creditInUse } = creditFigures(row.balanceInSellingCurrency, creditAllowanceOf());
  return money(creditInUse, selling);
}
