import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import {
  API_PREFIX,
  CUSTOMER_PURCHASE_ROUTES,
  customerPurchasesReportQuerySchema,
  PROFIT_ROUTES,
  profitQuerySchema,
  REPORT_ROUTES,
  reportExportQuerySchema,
  reportFinancialQuerySchema,
  reportOperationsQuerySchema,
  reportOrdersQuerySchema,
  reportPaymentAttemptsQuerySchema,
  reportProductsQuerySchema,
  reportRangeQuerySchema,
  reportReferralsQuerySchema,
  reportResellersQuerySchema,
  reportTrendQuerySchema,
  type ReportFailuresResponse,
  type ReportFinancialResponse,
  type ReportInfrastructureResponse,
  type ReportOperationsResponse,
  type ReportOrdersResponse,
  type ReportPaymentAttemptsResponse,
  type ReportPaymentsResponse,
  type ReportProductsResponse,
  type ReportReferralsResponse,
  type ReportResellersResponse,
  type ReportServicesResponse,
  type ReportSummaryResponse,
  type ReportTrendResponse,
  type ReportWalletResponse,
} from '@nexa/contracts';
import { CONTAINER, type Container } from '../../container.js';
import { authenticateAdmin } from './authenticated-request.js';
import { singleValued } from './query.js';
import { decodeKeysetCursor, encodeKeysetCursor } from './keyset-cursor.js';
import type { ReportRangeRequest } from '../../modules/commerce/reporting/application/reporting.service.js';
import type { KeysetPosition } from '../../modules/commerce/reporting/application/ports.js';

/**
 * WP12's business reports, over HTTP (`docs/wp12-business-analytics-audit.md` §7).
 *
 * Every route but the two that record a running cost is a GET, and every one is Super Admin only. Authentication happens here;
 * AUTHORITY is charged by `ReportingService` — `reports.view` (or `reports.export`) AND the
 * owner role — before it reads anything, so hiding the page in the Web Admin protects
 * nothing and is not relied on. The tenant comes from the session, never from the request.
 */
@Controller(`${API_PREFIX}`)
export class ReportsController {
  constructor(@Inject(CONTAINER) private readonly container: Container) {}

  @Get(REPORT_ROUTES.summary)
  async summary(
    @Req() request: FastifyRequest,
    @Query() raw: Record<string, unknown>,
  ): Promise<ReportSummaryResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.reports.summary(scope, actor, rangeOf(raw));
  }

  @Get(REPORT_ROUTES.dashboardExtras)
  @Header('Cache-Control', 'no-store')
  async dashboardExtras(@Req() request: FastifyRequest, @Query() raw: Record<string, unknown>) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.reports.dashboardExtras(scope, actor, rangeOf(raw));
  }

  @Get(CUSTOMER_PURCHASE_ROUTES.digitalSales)
  @Header('Cache-Control', 'no-store')
  async digitalSales(@Req() request: FastifyRequest, @Query() raw: Record<string, unknown>) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.reports.digitalSales(scope, actor, rangeOf(raw));
  }

  @Get(REPORT_ROUTES.trend)
  async trend(
    @Req() request: FastifyRequest,
    @Query() raw: Record<string, unknown>,
  ): Promise<ReportTrendResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const query = reportTrendQuerySchema.parse(pick(raw, ['metric', 'currency']));
    return this.container.reports.trend(scope, actor, rangeOf(raw), query.metric, query.currency);
  }

  /** Phase E2: the financial statement (`docs/financial-reports.md`). */
  @Get(REPORT_ROUTES.financial)
  async financial(
    @Req() request: FastifyRequest,
    @Query() raw: Record<string, unknown>,
  ): Promise<ReportFinancialResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const query = reportFinancialQuerySchema.parse(pick(raw, ['granularity']));
    return this.container.reports.financial(scope, actor, rangeOf(raw), query.granularity);
  }

  /** Profit and loss (`packages/contracts/src/profit.ts`). */
  @Get(PROFIT_ROUTES.report)
  @Header('Cache-Control', 'no-store')
  async profit(
    @Req() request: FastifyRequest,
    @Query() raw: Record<string, unknown>,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const query = profitQuerySchema.parse(pick(raw, ['section', 'granularity', 'currency']));
    return withDisconnectSignal(reply, (signal) =>
      this.container.reports.profit(scope, actor, rangeOf(raw), query, signal),
    );
  }

  /** Who bought, from which section and how much (`customer-purchases.ts`). */
  @Get(CUSTOMER_PURCHASE_ROUTES.report)
  @Header('Cache-Control', 'no-store')
  async customerPurchases(@Req() request: FastifyRequest, @Query() raw: Record<string, unknown>) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const query = customerPurchasesReportQuerySchema.parse(pick(raw, ['granularity', 'currency']));
    return this.container.reports.customerPurchases(scope, actor, rangeOf(raw), query);
  }

  @Get(PROFIT_ROUTES.missing)
  @Header('Cache-Control', 'no-store')
  async ordersWithoutCost(@Req() request: FastifyRequest, @Query() raw: Record<string, unknown>) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.reports.ordersWithoutCost(
      scope,
      actor,
      rangeOf(raw),
      pick(raw, ['section', 'currency', 'cursor']),
    );
  }

  @Get(PROFIT_ROUTES.expenses)
  @Header('Cache-Control', 'no-store')
  async expenses(@Req() request: FastifyRequest, @Query() raw: Record<string, unknown>) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.reports.expenses(
      scope,
      actor,
      rangeOf(raw),
      pick(raw, ['category', 'search', 'cursor']),
    );
  }

  @Post(PROFIT_ROUTES.recordExpense)
  @HttpCode(200)
  async recordExpense(@Req() request: FastifyRequest, @Body() body: unknown) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.expenses.record(scope, actor, body);
  }

  @Post(PROFIT_ROUTES.voidExpense)
  @HttpCode(200)
  async voidExpense(@Req() request: FastifyRequest, @Body() body: unknown) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.expenses.void(scope, actor, body);
  }

  @Get(REPORT_ROUTES.products)
  async products(
    @Req() request: FastifyRequest,
    @Query() raw: Record<string, unknown>,
  ): Promise<ReportProductsResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const query = reportProductsQuerySchema.parse(pick(raw, ['by', 'limit', 'page']));
    return this.container.reports.products(scope, actor, rangeOf(raw), query.by, {
      ...(query.limit === undefined ? {} : { limit: query.limit }),
      ...(query.page === undefined ? {} : { page: query.page }),
    });
  }

  @Get(REPORT_ROUTES.services)
  async services(
    @Req() request: FastifyRequest,
    @Query() raw: Record<string, unknown>,
  ): Promise<ReportServicesResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.reports.services(scope, actor, rangeOf(raw));
  }

  @Get(REPORT_ROUTES.infrastructure)
  async infrastructure(
    @Req() request: FastifyRequest,
    @Query() raw: Record<string, unknown>,
  ): Promise<ReportInfrastructureResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.reports.infrastructure(scope, actor, rangeOf(raw));
  }

  @Get(REPORT_ROUTES.payments)
  async payments(
    @Req() request: FastifyRequest,
    @Query() raw: Record<string, unknown>,
  ): Promise<ReportPaymentsResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.reports.payments(scope, actor, rangeOf(raw));
  }

  @Get(REPORT_ROUTES.wallet)
  async wallet(
    @Req() request: FastifyRequest,
    @Query() raw: Record<string, unknown>,
  ): Promise<ReportWalletResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.reports.wallet(scope, actor, rangeOf(raw));
  }

  @Get(REPORT_ROUTES.referrals)
  async referrals(
    @Req() request: FastifyRequest,
    @Query() raw: Record<string, unknown>,
  ): Promise<ReportReferralsResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const query = reportReferralsQuerySchema.parse(pick(raw, ['by', 'limit', 'page']));
    return this.container.reports.referrals(scope, actor, rangeOf(raw), query.by ?? 'SIGNUPS', {
      ...(query.limit === undefined ? {} : { limit: query.limit }),
      ...(query.page === undefined ? {} : { page: query.page }),
    });
  }

  @Get(REPORT_ROUTES.resellers)
  async resellers(
    @Req() request: FastifyRequest,
    @Query() raw: Record<string, unknown>,
  ): Promise<ReportResellersResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const { kind } = reportResellersQuerySchema.parse(pick(raw, ['kind']));
    return this.container.reports.resellers(scope, actor, rangeOf(raw), kind);
  }

  @Get(REPORT_ROUTES.failures)
  async failures(
    @Req() request: FastifyRequest,
    @Query() raw: Record<string, unknown>,
  ): Promise<ReportFailuresResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.reports.failures(scope, actor, rangeOf(raw));
  }

  @Get(REPORT_ROUTES.orders)
  async orders(
    @Req() request: FastifyRequest,
    @Query() raw: Record<string, unknown>,
  ): Promise<ReportOrdersResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const query = reportOrdersQuerySchema.parse(
      pick(raw, ['purpose', 'productId', 'limit', 'cursor']),
    );
    const result = await this.container.reports.orders(scope, actor, rangeOf(raw), {
      ...(query.purpose === undefined ? {} : { purpose: query.purpose }),
      ...(query.productId === undefined ? {} : { productId: query.productId }),
      ...(query.limit === undefined ? {} : { limit: query.limit }),
      ...(query.cursor === undefined ? {} : { after: positionOf(query.cursor) }),
    });
    return { ...result.response, nextCursor: cursorOf(result.next) };
  }

  @Get(REPORT_ROUTES.paymentAttempts)
  async paymentAttempts(
    @Req() request: FastifyRequest,
    @Query() raw: Record<string, unknown>,
  ): Promise<ReportPaymentAttemptsResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const query = reportPaymentAttemptsQuerySchema.parse(
      pick(raw, ['method', 'provider', 'kind', 'state', 'limit', 'cursor']),
    );
    const result = await this.container.reports.paymentAttempts(scope, actor, rangeOf(raw), {
      ...(query.method === undefined ? {} : { method: query.method }),
      ...(query.provider === undefined ? {} : { provider: query.provider }),
      ...(query.kind === undefined ? {} : { kind: query.kind }),
      ...(query.state === undefined ? {} : { state: query.state }),
      ...(query.limit === undefined ? {} : { limit: query.limit }),
      ...(query.cursor === undefined ? {} : { after: positionOf(query.cursor) }),
    });
    return { ...result.response, nextCursor: cursorOf(result.next) };
  }

  @Get(REPORT_ROUTES.operations)
  async operations(
    @Req() request: FastifyRequest,
    @Query() raw: Record<string, unknown>,
  ): Promise<ReportOperationsResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const query = reportOperationsQuerySchema.parse(pick(raw, ['group', 'limit', 'cursor']));
    const result = await this.container.reports.operations(scope, actor, rangeOf(raw), {
      ...(query.group === undefined ? {} : { group: query.group }),
      ...(query.limit === undefined ? {} : { limit: query.limit }),
      ...(query.cursor === undefined ? {} : { after: positionOf(query.cursor) }),
    });
    return { ...result.response, nextCursor: cursorOf(result.next) };
  }

  /**
   * One report as a CSV or XLSX download.
   *
   * `@Res()` for the reason the backup download gives: a returned buffer would be
   * serialised as JSON. `attachment` and `nosniff`, and `no-store`, because a financial
   * report must not sit in a proxy or a browser cache. The file name is built on the
   * server from the report kind and tenant-calendar dates only — Latin digits and dashes —
   * which is what makes it safe inside the header.
   */
  @Get(REPORT_ROUTES.export)
  async export(
    @Req() request: FastifyRequest,
    @Res() reply: FastifyReply,
    @Query() raw: Record<string, unknown>,
  ): Promise<void> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const query = reportExportQuerySchema.parse(
      pick(raw, ['report', 'format', 'granularity', 'kind']),
    );
    const file = await withDisconnectSignal(reply, (signal) =>
      this.container.reports.export(
        scope,
        actor,
        rangeOf(raw),
        query.report,
        query.format,
        query.granularity,
        query.kind,
        signal,
      ),
    );
    await reply
      .header('content-type', file.contentType)
      .header('x-content-type-options', 'nosniff')
      .header('content-disposition', `attachment; filename="${file.fileName}"`)
      .header('content-length', String(file.bytes.byteLength))
      .header('cache-control', 'no-store')
      .send(Buffer.from(file.bytes));
  }
}

// Stop queued reads and avoid starting another window for an abandoned report.
// An admitted export and its notification always run to completion.
async function withDisconnectSignal<T>(
  reply: FastifyReply,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const pending = new AbortController();
  const disconnect = () => pending.abort();
  reply.raw.once('close', disconnect);
  if (reply.raw.destroyed) disconnect();
  try {
    return await run(pending.signal);
  } finally {
    reply.raw.off('close', disconnect);
  }
}

/** The period every report takes, proved to be single-valued and well-formed. */
function rangeOf(raw: Record<string, unknown>): ReportRangeRequest {
  const parsed = reportRangeQuerySchema.parse(pick(raw, ['range', 'from', 'to']));
  return {
    range: parsed.range,
    ...(parsed.from === undefined ? {} : { from: parsed.from }),
    ...(parsed.to === undefined ? {} : { to: parsed.to }),
  };
}

/** The named parameters only, each a single value (`singleValued`), absent ones omitted. */
function pick(raw: Record<string, unknown>, keys: readonly string[]): Record<string, string> {
  const query = singleValued(raw);
  const out: Record<string, string> = {};
  for (const key of keys) {
    const value = query[key];
    if (value !== undefined) out[key] = value;
  }
  return out;
}

function positionOf(raw: string): KeysetPosition {
  const position = decodeKeysetCursor(raw);
  return { at: position.createdAt, id: position.id };
}

function cursorOf(next: KeysetPosition | null): string | null {
  return next === null ? null : encodeKeysetCursor({ createdAt: next.at, id: next.id });
}
