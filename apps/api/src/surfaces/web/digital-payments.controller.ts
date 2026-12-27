import { Body, Controller, Get, HttpCode, Inject, Post, Query, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import {
  API_PREFIX,
  DIGITAL_PAYMENT_ROUTES,
  digitalFinancialExportQuerySchema,
  digitalFinancialPageQuerySchema,
  digitalTransferReviewRequestSchema,
} from '@nexa/contracts';
import { CONTAINER, type Container } from '../../container.js';
import { csvCell, csvLine } from '../../modules/platform/data-export/infrastructure/csv.js';
import { authenticateAdmin } from './authenticated-request.js';
import { singleValued } from './query.js';

@Controller(`${API_PREFIX}`)
export class DigitalPaymentsController {
  constructor(@Inject(CONTAINER) private readonly container: Container) {}

  @Get(DIGITAL_PAYMENT_ROUTES.settings)
  async settings(@Req() request: FastifyRequest) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.digitalPayments.listSettings(scope, actor);
  }

  @Post(DIGITAL_PAYMENT_ROUTES.settings)
  @HttpCode(200)
  async configure(@Req() request: FastifyRequest, @Body() body: unknown) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.digitalPayments.configure(scope, actor, body);
  }

  @Post(DIGITAL_PAYMENT_ROUTES.secret)
  @HttpCode(200)
  async setSecret(@Req() request: FastifyRequest, @Body() body: unknown) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.digitalPayments.setSecret(scope, actor, body);
  }

  @Post(DIGITAL_PAYMENT_ROUTES.check)
  @HttpCode(200)
  async check(@Req() request: FastifyRequest, @Body() body: unknown) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.digitalPayments.checkAccount(scope, actor, body);
  }

  /** The payment service of the digital lane: it cannot find, or decide, an ordinary transfer. */
  @Post(DIGITAL_PAYMENT_ROUTES.reviewReceipt)
  @HttpCode(200)
  async reviewTransfer(@Req() request: FastifyRequest, @Body() body: unknown) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const { paymentId, decision, note, idempotencyKey } =
      digitalTransferReviewRequestSchema.parse(body);
    const payments = this.container.digitalPaymentService;
    if (decision === 'REJECT') {
      await payments.rejectManualTransfer(scope, actor, paymentId, { note, idempotencyKey });
      return { state: 'FAILED' };
    }
    await payments.confirmManualTransfer(scope, actor, paymentId, {
      note,
      idempotencyKey,
      ...((await this.container.digitalPayments.receiptRequired(scope))
        ? { requireReceipt: true as const }
        : {}),
    });
    return { state: 'CONFIRMED' };
  }

  @Get(DIGITAL_PAYMENT_ROUTES.payments)
  async payments(@Req() request: FastifyRequest, @Query() query: Record<string, unknown>) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const page = digitalFinancialPageQuerySchema.parse(singleValued(query));
    return this.container.digitalPayments.payments(scope, actor, page);
  }

  @Post(DIGITAL_PAYMENT_ROUTES.closeUncertain)
  @HttpCode(200)
  async closeUncertain(@Req() request: FastifyRequest, @Body() body: unknown) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.digitalCheckoutReview.close(scope, actor, body);
  }

  @Get(DIGITAL_PAYMENT_ROUTES.receipts)
  async receipts(@Req() request: FastifyRequest, @Query() query: Record<string, unknown>) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const page = digitalFinancialPageQuerySchema.parse(singleValued(query));
    return this.container.digitalPayments.receipts(scope, actor, page);
  }

  @Get(DIGITAL_PAYMENT_ROUTES.paymentsExport)
  exportPayments(
    @Req() request: FastifyRequest,
    @Query() query: Record<string, unknown>,
    @Res() reply: FastifyReply,
  ) {
    return this.export('PAYMENTS', request, query, reply);
  }

  @Get(DIGITAL_PAYMENT_ROUTES.receiptsExport)
  exportReceipts(
    @Req() request: FastifyRequest,
    @Query() query: Record<string, unknown>,
    @Res() reply: FastifyReply,
  ) {
    return this.export('RECEIPTS', request, query, reply);
  }

  private async export(
    kind: 'PAYMENTS' | 'RECEIPTS',
    request: FastifyRequest,
    query: Record<string, unknown>,
    reply: FastifyReply,
  ): Promise<void> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const { header, rows } = await this.container.digitalPayments.exportRows(
      scope,
      actor,
      kind,
      digitalFinancialExportQuerySchema.parse(singleValued(query)),
    );
    await reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="digital-${kind.toLowerCase()}.csv"`)
      .header('cache-control', 'no-store')
      // The byte-order mark is what makes a spreadsheet read the Persian as UTF-8.
      .send(
        `\ufeff${[header, ...rows]
          .map((cells) => csvLine(cells.map((cell) => csvCell('text', cell))))
          .join('')}`,
      );
  }
}
