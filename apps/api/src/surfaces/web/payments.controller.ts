import { Body, Controller, Get, Inject, Param, Post, Query, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import {
  API_PREFIX,
  fractionToDecimalText,
  gatewayRateProvenanceOf,
  paymentAmountsOf,
  rateToDecimalText,
  COMMERCE_ERROR_CODES,
  COMPENSATION_ROUTES,
  PAYMENT_OPS_ROUTES,
  PAYMENT_ROUTES,
  classifyListSearch,
  paymentAttentionQuerySchema,
  compensationListQuerySchema,
  errors,
  paymentIdSchema,
  paymentReceiptIdSchema,
  paymentListQuerySchema,
  paymentReceiptApproveRequestSchema,
  paymentReceiptCreditRequestSchema,
  paymentReceiptRejectRequestSchema,
  paymentReconcileRequestSchema,
  paymentLateDecisionRequestSchema,
  paymentOperationRequestSchema,
  paymentReinquireRequestSchema,
  routePattern,
  type CompensationListResponse,
  type CompensationView,
  type OrderId,
  type PaymentDestinationView,
  type PaymentAttentionResponse,
  type PaymentDetailResponse,
  type PaymentGatewaySignal,
  type PaymentId,
  type PaymentListResponse,
  type PaymentReceiptListResponse,
  type PaymentReceiptView,
  type PaymentReinquireResponse,
  type PaymentResponse,
  type PaymentSummaryResponse,
  type PaymentTimelineResponse,
  type ReceiptCreditView,
  type ReceiptDisposition,
  type RefundId,
  type TenantContext,
  type UserId,
  type GatewayInvoiceView,
  type Money,
} from '@nexa/contracts';
import { CONTAINER, type Container } from '../../container.js';
import type { PublicLabels } from '../../modules/commerce/public-codes/application/public-labels.js';
import { authenticateAdmin, type adminActor } from './authenticated-request.js';
import { singleValued } from './query.js';
import { tonPaysV2InvoiceDiagnosticsOf } from './tonpays-v2-invoice-diagnostics.js';
import { decodeKeysetCursor, encodeKeysetCursor } from './keyset-cursor.js';
import type {
  PaymentCursor,
  PaymentCustomerIdentity,
  PaymentGatewaySignalRecord,
  PaymentRecord,
} from '../../modules/commerce/payments/application/ports.js';
import type { ReceiptCreditRecord } from '../../modules/commerce/payments/application/receipt-credit-ports.js';
import type {
  CompensationCursor,
  CompensationRecord,
} from '../../modules/commerce/payments/application/refund-ports.js';
import type { PaymentDestinationRecord } from '../../modules/commerce/payments/application/account-ports.js';
import type { PaymentReceiptRecord } from '../../modules/commerce/payments/application/receipt-ports.js';
import type { GatewayInvoiceRecord } from '../../modules/commerce/payments/application/gateway-invoice-ports.js';
import type { GatewayCardFacts } from '../../modules/commerce/payments/application/gateway-payment.service.js';
import {
  creditAmountDiffers,
  principalInProviderUnit,
} from '../../modules/commerce/payments/domain/credit-amount.js';
import type { PaymentSituationRead } from '../../modules/commerce/payments/application/payment.service.js';

/**
 * Payments over HTTP, at `/payments`, and the compensation list at `/compensations`.
 *
 * Reads, plus — since R12 F3 item 8 — the three dispositions of a card-to-card receipt.
 * Payment File 02 §10 said card-to-card review happens in Telegram and the Web Admin is
 * read-only for it; the owner has since decided review happens in BOTH places, and these three
 * routes are the Web Admin's half. They are thin on purpose: each calls the SAME application
 * method the Telegram panel calls (`PaymentService.confirmManualTransfer` /
 * `rejectManualTransfer`, `ReceiptDispositionService.creditToWallet`), which hold the
 * permissions, the scope-activity check, the conditional PENDING edge, the audit and the
 * idempotency. There is no second settlement path, so a decision taken here and one taken in
 * Telegram are mutually exclusive: the loser is refused `PAYMENT_STATE_INVALID` and nothing of
 * it commits.
 *
 * What stays is every read: the list with File 02 §21's diagnostic columns, the
 * current-state detail, its read-only timeline (WP17), the receipts' metadata and their bytes — which is
 * not a mutation, and which §10 says only "does not need to be" shown — and the
 * compensations. Operator refunds are not receipt review and live on their own
 * controller, unchanged.
 *
 * Authentication happens here; AUTHORIZATION does not — the services charge
 * `payments.view` and `receipts.view` themselves.
 */
@Controller(`${API_PREFIX}`)
export class PaymentsController {
  constructor(@Inject(CONTAINER) private readonly container: Container) {}

  @Get(PAYMENT_ROUTES.list)
  async list(
    @Req() request: FastifyRequest,
    @Query() raw: Record<string, unknown>,
  ): Promise<PaymentListResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    // A repeated parameter is an ARRAY, not a string — the guard every list here uses.
    const query = singleValued(raw);
    const page = paymentListQuerySchema.parse({
      workspace: query.workspace,
      chronology: query.chronology,
      ...(query.limit === undefined ? {} : { limit: query.limit }),
      ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
      ...(query.state === undefined ? {} : { state: query.state }),
      ...(query.method === undefined ? {} : { method: query.method }),
      ...(query.source === undefined ? {} : { source: query.source }),
      ...(query.customerId === undefined ? {} : { customerId: query.customerId }),
      ...(query.orderId === undefined ? {} : { orderId: query.orderId }),
      ...(query.reference === undefined ? {} : { reference: query.reference }),
      ...(query.disposition === undefined ? {} : { disposition: query.disposition }),
      ...(query.q === undefined ? {} : { q: query.q }),
      // The Payment Operations Center's facets (program §10).
      ...(query.queue === undefined ? {} : { queue: query.queue }),
      ...(query.gateway === undefined ? {} : { gateway: query.gateway }),
      ...(query.range === undefined ? {} : { range: query.range }),
      ...(query.from === undefined ? {} : { from: query.from }),
      ...(query.to === undefined ? {} : { to: query.to }),
    });
    const text = page.q === undefined ? null : classifyListSearch(page.q);
    const result = await this.container.paymentOperations.list(
      scope,
      actor,
      {
        ...(page.limit === undefined ? {} : { limit: page.limit }),
        ...(page.cursor === undefined ? {} : { cursor: paymentCursorFrom(page.cursor) }),
        search: {
          ...(page.workspace === undefined ? {} : { workspace: page.workspace }),
          chronology: page.chronology ?? 'newest',
          ...(page.state === undefined ? {} : { state: page.state }),
          ...(page.method === undefined ? {} : { method: page.method }),
          ...(page.source === undefined ? {} : { source: page.source }),
          ...(page.customerId === undefined ? {} : { customerId: page.customerId as UserId }),
          ...(page.orderId === undefined ? {} : { orderId: page.orderId as OrderId }),
          ...(page.reference === undefined ? {} : { reference: page.reference }),
          ...(page.disposition === undefined ? {} : { disposition: page.disposition }),
          ...(text === null ? {} : { text }),
          ...(page.queue === undefined ? {} : { queue: page.queue }),
          ...(page.gateway === undefined ? {} : { gatewayProvider: page.gateway }),
        },
      },
      { range: page.range, from: page.from, to: page.to },
    );
    // Who paid, as Telegram knows them — one read for the page (D7).
    // Phase 6A D0: counted toward the owner's bulk-read alert; never fails the read.
    await this.container.ownerAlerts.rowsRead(scope, actor, {
      resource: 'payments',
      rows: result.items.length,
    });
    // Snapshot the revision before projecting gateway evidence so newer
    // callbacks cannot be acknowledged on the strength of an older signal.
    const reviews = await this.container.payments.caseReviews(scope, actor, result.items);
    const identities = await this.container.payments.customerIdentities(scope, actor, result.items);
    // How each receipt left review (WP10 follow-up §5): a credited FAILED is not a rejection.
    const dispositions = await this.container.payments.receiptDispositions(
      scope,
      actor,
      result.items,
    );
    // What each gateway attempt last recorded, for the queue rows (program §10).
    const signals = await this.container.payments.gatewaySignals(scope, actor, result.items);
    // Roadmap E1: each payment's situation, from the ONE classifier, and its queues.
    const situations = await this.container.payments.situations(scope, actor, result.items);
    // PR-C: the settled orders' short codes, so a row never prints an order uuid.
    const options = await this.container.payments.operationOptions(scope, actor, result.items);
    const orderCodes = await this.orderCodes(scope, actor, result.items);
    return {
      // The LIST omits `evidenceNote`: it is an operator's own text about somebody's
      // bank transfer, and it is returned only on the detail, behind the same
      // permission. A list is the thing most likely to end up on a shared screen.
      payments: result.items.map((record) => ({
        operations: options.get(record.id) ?? [],
        ...(reviews.has(record.id) ? { caseReview: reviews.get(record.id) } : {}),
        ...toSummary(
          record,
          identities.get(record.customerId),
          dispositions.get(record.id) ?? null,
          signals.get(record.id) ?? null,
          situations.get(record.id) ?? null,
          orderCodes,
        ),
      })),
      nextCursor: result.nextCursor === null ? null : encodeKeysetCursor(result.nextCursor),
    };
  }

  /**
   * The Payment Operations Center's attention counts (program §10): per gateway route, how
   * many payments sit in each queue, over an optional created-at window. `payments.view`,
   * charged by the service. The shared read model B2 and B3 build on.
   */
  @Get(PAYMENT_OPS_ROUTES.attention)
  async attention(
    @Req() request: FastifyRequest,
    @Query() raw: Record<string, unknown>,
  ): Promise<PaymentAttentionResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const query = singleValued(raw);
    const input = paymentAttentionQuerySchema.parse({
      ...(query.range === undefined ? {} : { range: query.range }),
      ...(query.from === undefined ? {} : { from: query.from }),
      ...(query.to === undefined ? {} : { to: query.to }),
    });
    const view = await this.container.paymentOperations.attention(scope, actor, input);
    return {
      window:
        view.window === null
          ? null
          : { start: view.window.start.toISOString(), end: view.window.end.toISOString() },
      byGateway: view.byGateway.map((row) => ({
        gatewayProvider: row.gatewayProvider,
        counts: { ...row.counts },
      })),
      totals: { ...view.totals },
      generatedAt: this.container.clock.now().toISOString(),
    };
  }

  @Get('payments/:id')
  async detail(@Req() request: FastifyRequest, @Param('id') id: string): Promise<PaymentResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const [payment, destination, credit] = await Promise.all([
      this.container.payments.get(scope, actor, id),
      this.container.payments.destinationFor(scope, actor, id),
      // The receipt's credit-to-wallet disposition, when that is how it was decided (D2).
      this.container.receiptDispositions.creditFor(scope, actor, id),
    ]);
    const reviews = await this.container.payments.caseReviews(scope, actor, [payment]);
    const identities = await this.container.payments.customerIdentities(scope, actor, [payment]);
    const dispositions = await this.container.payments.receiptDispositions(scope, actor, [payment]);
    // The external gateway's side (WP11A), read only after `get` charged `payments.view`.
    const invoice =
      payment.method === 'GATEWAY'
        ? await this.container.gatewayPayments.invoiceForPayment(scope, payment.id)
        : null;
    // A card-transfer attempt's card-change and receipt lanes (§10): states only, no bytes.
    const cardFacts =
      invoice === null ? null : await this.container.gatewayPayments.cardFactsFor(scope, invoice);
    // Roadmap E1: the situation the detail's guidance card renders, and the row signal.
    const [situations, signals, options] = await Promise.all([
      this.container.payments.situations(scope, actor, [payment]),
      this.container.payments.gatewaySignals(scope, actor, [payment]),
      payment.method === 'GATEWAY' && payment.state === 'UNKNOWN'
        ? this.container.payments.operationOptions(scope, actor, [payment])
        : null,
    ]);
    return {
      payment: {
        ...toDetail(
          payment,
          invoice,
          destination,
          credit,
          identities.get(payment.customerId),
          dispositions.get(payment.id) ?? null,
          cardFacts,
          situations.get(payment.id) ?? null,
          signals.get(payment.id) ?? null,
          await this.orderCodes(scope, actor, [payment]),
        ),
        ...(reviews.has(payment.id) ? { caseReview: reviews.get(payment.id) } : {}),
        ...(options === null ? {} : { operations: options.get(payment.id) ?? [] }),
      },
    };
  }

  /** PR-C: the short codes of the orders a page of payments settles, in one read. */
  private async orderCodes(
    scope: TenantContext,
    actor: ReturnType<typeof adminActor>,
    records: readonly PaymentRecord[],
  ): Promise<ReadonlyMap<string, string | null>> {
    const labels = await this.container.publicLabels.read(scope, actor, 'payments.view', {
      orderIds: records.map((record) => record.orderId),
    });
    return labels.orders;
  }

  /**
   * Resolve an `UNKNOWN` gateway payment (`docs/tonpays-telegram-gateway-audit.md` §9.6.4).
   * The path names the payment; the body's `to` is re-decided by the service against the
   * RECORDED inquiry evidence, under the payment's lock and `payments.reconcile`.
   */
  @Post(routePattern(PAYMENT_ROUTES.reconcile, 'id'))
  async reconcile(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<PaymentResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const input = paymentReconcileRequestSchema.parse(body);
    await this.container.payments.reconcileGatewayPayment(scope, actor, id, {
      to: input.to,
      note: input.note === undefined || input.note === '' ? null : input.note,
      idempotencyKey: input.idempotencyKey,
    });
    return this.detail(request, id);
  }

  /**
   * NEXA-OWNER-BATCH-1 PR-5: an operator's decision on a LATE completion — «تحویل سرویس»
   * (`DELIVER`) or «به کیف پول» (`WALLET`), under `payments.reconcile`. The service decides
   * again under the payment's lock from the provider's RECORDED approval; either happens at
   * most once per payment, and a delivery whose conditions fail goes to the wallet instead.
   */
  @Post(routePattern(PAYMENT_ROUTES.lateDecision, 'id'))
  async lateDecision(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<PaymentResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const input = paymentLateDecisionRequestSchema.parse(body);
    await this.container.payments.decideLateCompletion(scope, actor, id, {
      choice: input.choice,
      idempotencyKey: input.idempotencyKey,
    });
    return this.detail(request, id);
  }

  /**
   * R12 F3 item 8: APPROVE a card-to-card receipt. The explicit `confirm: true` is the
   * schema's; the payment's own amount is what settles (nothing typed here decides it); the
   * service refuses a transfer with no stored receipt (`requireReceipt`).
   */
  @Post(routePattern(PAYMENT_ROUTES.receiptApprove, 'id'))
  async approveReceipt(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<PaymentResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const input = paymentReceiptApproveRequestSchema.parse(body);
    await this.container.payments.confirmManualTransfer(scope, actor, id, {
      idempotencyKey: input.idempotencyKey,
      // An audit field naming the surface the decision was taken in, plus the reviewer's own.
      note:
        input.note === undefined || input.note === ''
          ? 'Approved in the Web Admin.'
          : `Approved in the Web Admin. ${input.note}`,
      requireReceipt: true,
    });
    return this.detail(request, id);
  }

  /** R12 F3 item 8: REJECT one. The reason is mandatory — the customer is told it. */
  @Post(routePattern(PAYMENT_ROUTES.receiptReject, 'id'))
  async rejectReceipt(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<PaymentResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const input = paymentReceiptRejectRequestSchema.parse(body);
    await this.container.payments.rejectManualTransfer(scope, actor, id, {
      idempotencyKey: input.idempotencyKey,
      note: input.reason,
      requireReceipt: true,
    });
    return this.detail(request, id);
  }

  /**
   * R12 F3 item 8: CREDIT what the reviewer judged arrived to the customer's wallet — the
   * one disposition that moves an amount the payment does not name. `ReceiptDispositionService`
   * takes BOTH `receipts.review` and `users.wallet.credit`, the one credit path.
   */
  @Post(routePattern(PAYMENT_ROUTES.receiptCredit, 'id'))
  async creditReceipt(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<PaymentResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const input = paymentReceiptCreditRequestSchema.parse(body);
    await this.container.receiptDispositions.creditToWallet(scope, actor, {
      idempotencyKey: input.idempotencyKey,
      paymentId: id,
      amountMinor: BigInt(input.amountMinor),
      note: input.note ?? null,
    });
    return this.detail(request, id);
  }

  @Post(routePattern(PAYMENT_ROUTES.operate, 'id'))
  async operate(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<PaymentReinquireResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const input = paymentOperationRequestSchema.parse(body);
    return { requested: await this.container.payments.operate(scope, actor, id, input) };
  }

  /** Bring the next provider inquiry forward. A row write; nothing is decided here. */
  @Post(routePattern(PAYMENT_ROUTES.reinquire, 'id'))
  async reinquire(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<PaymentReinquireResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const input = paymentReinquireRequestSchema.parse(body);
    const requested = await this.container.payments.reinquireGatewayPayment(scope, actor, id, {
      idempotencyKey: input.idempotencyKey,
    });
    return { requested };
  }

  /**
   * What has happened to one payment, oldest first (WP17). Read-only: the service assembles
   * facts other flows recorded, and withholds — by name — each section the viewer lacks the
   * permission for.
   */
  @Get('payments/:id/timeline')
  async timeline(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
  ): Promise<PaymentTimelineResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const view = await this.container.paymentTimeline.timeline(scope, actor, id);
    return {
      // The canonical id, not the path's spelling of it (Codex review of #81).
      paymentId: view.paymentId,
      entries: [...view.entries],
      withheld: [...view.withheld],
      truncated: view.truncated,
    };
  }

  /**
   * The compensation list (Payment File 02 §21, D7): every automatic refund of an order
   * that could not be delivered, credited to the wallet. Read-only, under `payments.view`.
   */
  @Get(COMPENSATION_ROUTES.list)
  async compensations(
    @Req() request: FastifyRequest,
    @Query() raw: Record<string, unknown>,
  ): Promise<CompensationListResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const query = singleValued(raw);
    const page = compensationListQuerySchema.parse({
      ...(query.limit === undefined ? {} : { limit: query.limit }),
      ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
    });
    const result = await this.container.refunds.compensations(scope, actor, {
      ...(page.limit === undefined ? {} : { limit: page.limit }),
      ...(page.cursor === undefined ? {} : { cursor: compensationCursorFrom(page.cursor) }),
    });
    // PR-C: the payments' tracking codes and the orders' codes, never their uuids.
    const labels = await this.container.publicLabels.read(scope, actor, 'payments.view', {
      paymentIds: result.items.map((record) => record.paymentId),
      orderIds: result.items.map((record) => record.orderId),
    });
    return {
      compensations: result.items.map((record) => toCompensationView(record, labels)),
      nextCursor: result.nextCursor === null ? null : encodeKeysetCursor(result.nextCursor),
    };
  }

  /**
   * What the customer sent against one payment. Under `receipts.view`.
   *
   * Its own permission rather than `payments.view`, which is what lets the seeded
   * `receipt_reviewer` role read the evidence without holding anything that decides.
   * The records carry `fileId` and this projects it away — `toReceiptView` is the only
   * place a receipt becomes something a browser may hold.
   */
  @Get('payments/:id/receipts')
  async receipts(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
  ): Promise<PaymentReceiptListResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const records = await this.container.receipts.listForPayment(
      scope,
      actor,
      paymentIdSchema.parse(id),
    );
    return { receipts: records.map(toReceiptView) };
  }

  /**
   * The BYTES of one receipt, fetched by this process with this installation's own bot.
   *
   * Two locks on the identifier, and the second is the one that matters: the receipt is
   * read tenant-scoped, and the payment named on it is read too — so a receipt id from
   * another tenant is a not-found rather than a file. `@Res()` rather than a returned
   * value for the reason the archive download states, and because a returned `Buffer`
   * would be JSON-serialised.
   *
   * `content-disposition: attachment` and `nosniff`, deliberately. A receipt is a file a
   * customer uploaded; rendering it inline in the admin origin would make an SVG or an
   * HTML document sent as a "receipt" a script running on the admin page. The reviewer
   * opens it in their own viewer instead.
   *
   * The payment id is in the path AND checked against the row, so a reviewer cannot
   * reach a receipt by pairing it with a payment they can see.
   */
  @Get('payments/:paymentId/receipts/:receiptId/content')
  async receiptContent(
    @Req() request: FastifyRequest,
    @Res() reply: FastifyReply,
    @Param('paymentId') paymentId: string,
    @Param('receiptId') receiptId: string,
  ): Promise<void> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const { receipt } = await this.container.receipts.findForDownload(
      scope,
      actor,
      paymentReceiptIdSchema.parse(receiptId),
    );
    if (receipt.paymentId !== paymentIdSchema.parse(paymentId)) {
      throw errors.notFound(COMMERCE_ERROR_CODES.RECEIPT_NOT_FOUND, 'Unknown receipt.');
    }

    const fetched = await this.container.receiptFiles.download(scope, receipt);
    if (fetched.outcome !== 'SUCCEEDED') {
      /*
       * The honest answer, and the reason `RECEIPT_UNAVAILABLE` exists: the row is
       * intact and the bytes are not reachable. A 404 would tell the reviewer the
       * receipt does not exist, and an empty 200 would show them a blank frame.
       */
      throw errors.preconditionFailed(
        COMMERCE_ERROR_CODES.RECEIPT_UNAVAILABLE,
        'This receipt can no longer be fetched from Telegram.',
      );
    }

    await reply
      /*
       * `application/octet-stream` whatever Telegram or the customer declared. A
       * `mime_type` on a document is a string the UPLOADER chose, and echoing it would
       * let a customer pick the content type the admin origin serves.
       */
      .header('content-type', 'application/octet-stream')
      .header('x-content-type-options', 'nosniff')
      // The filename is the receipt's UUID, so it carries no quote, newline or
      // semicolon — which is what makes this header safe to assemble.
      .header('content-disposition', `attachment; filename="${receipt.id}"`)
      .header('content-length', String(fetched.bytes.byteLength))
      // A customer's bank receipt must not sit in a proxy or a browser cache.
      .header('cache-control', 'no-store')
      .send(Buffer.from(fetched.bytes));
  }
}

function paymentCursorFrom(raw: string): PaymentCursor {
  const position = decodeKeysetCursor(raw);
  return { createdAt: position.createdAt, id: position.id as PaymentId };
}

function compensationCursorFrom(raw: string): CompensationCursor {
  const position = decodeKeysetCursor(raw);
  return { createdAt: position.createdAt, id: position.id as RefundId };
}

function toGatewaySignal(signal: PaymentGatewaySignalRecord): PaymentGatewaySignal {
  const iso = (value: Date | null) => (value === null ? null : value.toISOString());
  return {
    creationState: signal.creationState as PaymentGatewaySignal['creationState'],
    creationErrorCode: signal.creationErrorCode,
    providerStatus: signal.providerStatus,
    providerPaid: signal.providerPaid,
    lastInquiryAt: iso(signal.lastInquiryAt),
    lastInquiryErrorCode: signal.lastInquiryErrorCode,
    outcome: signal.outcome as PaymentGatewaySignal['outcome'],
    lateCompletionObservedAt: iso(signal.lateCompletionObservedAt),
    reconcileInquiryRequestedAt: iso(signal.reconcileInquiryRequestedAt),
  };
}

function toSummary(
  record: PaymentRecord,
  identity: PaymentCustomerIdentity | undefined,
  receiptDisposition: ReceiptDisposition | null,
  gatewaySignal: PaymentGatewaySignalRecord | null = null,
  situation: PaymentSituationRead | null = null,
  orderCodes: ReadonlyMap<string, string | null> = new Map(),
): PaymentSummaryResponse {
  return {
    id: record.id,
    // PR-C: THE tracking code, and the settled order's code beside its id.
    code: record.code,
    orderCode: record.orderId === null ? null : (orderCodes.get(record.orderId) ?? null),
    source: record.source,
    customerId: record.customerId,
    orderId: record.orderId,
    state: record.state,
    method: record.method,
    // Text on the wire: JSON has one number type and a minor-unit amount passes 2^53.
    amount: record.amount.amountMinor.toString(),
    currency: record.amount.currency,
    reference: record.reference,
    evidenceKind: record.evidenceKind,
    confirmedAt: record.confirmedAt === null ? null : record.confirmedAt.toISOString(),
    confirmedByAdminId: record.confirmedByAdminId,
    resolvedAt: record.resolvedAt === null ? null : record.resolvedAt.toISOString(),
    resolvedByAdminId: record.resolvedByAdminId,
    customerSignalledAt:
      record.customerSignalledAt === null ? null : record.customerSignalledAt.toISOString(),
    expiresAt: record.expiresAt === null ? null : record.expiresAt.toISOString(),
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
    // Payment File 02 §21 (D7): the route, the external reference and who paid.
    gatewayProvider: record.gatewayProvider,
    externalReference: record.externalReference,
    customerTelegramUserId: identity?.telegramUserId ?? null,
    customerUsername: identity?.username ?? null,
    receiptDisposition,
    // TonPays Telegram (§9.6.7): the provider review window, when one was opened.
    providerReviewStartedAt:
      record.providerReviewStartedAt === null ? null : record.providerReviewStartedAt.toISOString(),
    providerReviewUntil:
      record.providerReviewUntil === null ? null : record.providerReviewUntil.toISOString(),
    gatewaySignal: gatewaySignal === null ? null : toGatewaySignal(gatewaySignal),
    // Roadmap E1: rendered by the Web Admin as sent; it never classifies.
    situation:
      situation === null
        ? null
        : {
            situation: situation.guide.situation,
            money: situation.guide.money,
            customer: situation.guide.customer,
            actions: [...situation.guide.actions],
            needsAction: situation.guide.needsAction,
          },
    queues: situation === null ? [] : [...situation.queues],
  };
}

/**
 * The gateway side of a payment, for an operator (WP11A). Ids, states and the provider's
 * amounts as provider metadata; never a payment link — a link is a way to pay.
 */
function toGatewayInvoiceView(
  invoice: GatewayInvoiceRecord,
  cardFacts: GatewayCardFacts | null,
  principal: Money | null = null,
): GatewayInvoiceView {
  const iso = (value: Date | null) => (value === null ? null : value.toISOString());
  const amount = (value: bigint | null) => (value === null ? null : value.toString());
  const tonPaysV2 = tonPaysV2InvoiceDiagnosticsOf(
    invoice,
    cardFacts?.tonPaysV2RefundStatus ?? null,
  );
  return {
    provider: invoice.provider,
    providerOrderId: invoice.providerOrderId,
    providerInvoiceId: invoice.providerInvoiceId,
    hintedPaymentId: invoice.hintedPaymentId,
    providerUserId: invoice.provider === 'TONPAYS_V2' ? null : invoice.providerUserId,
    creationState: invoice.creationState,
    creationErrorCode: invoice.creationErrorCode,
    providerStatus: invoice.providerStatus,
    providerPaid: invoice.providerPaid,
    lastInquiryAt: iso(invoice.lastInquiryAt),
    lastInquiryErrorCode: invoice.lastInquiryErrorCode,
    webhookStatusHint: invoice.webhookStatusHint,
    lastWebhookAt: iso(invoice.lastWebhookAt),
    webhookCount: invoice.webhookCount,
    providerUnit: invoice.providerUnit,
    ...(invoice.provider === 'TETRAPAY' ? { tetraPay: invoice.tetraPay ?? null } : {}),
    ...(tonPaysV2 === undefined ? {} : { tonPaysV2 }),
    sentAmount: invoice.sentAmount.toString(),
    // Stars (Package A): the rate the Star figure was computed at, and the charge id
    // that paid it — an identifier an operator reconciles by, never a way to pay.
    conversionRateMinor: amount(invoice.conversionRateMinor),
    // Package FX: how the figure was derived, and the whole central-rate snapshot when it
    // was — the rate, its source and times, the ratio and the effective figure per unit.
    conversionPolicy: invoice.conversionPolicy,
    fx:
      invoice.fx === null
        ? null
        : {
            quoteId: invoice.fx.quoteId,
            source: invoice.fx.source,
            baseAsset: invoice.fx.baseAsset,
            quoteCurrency: invoice.fx.quoteCurrency,
            rateMantissa: invoice.fx.rate.mantissa.toString(),
            rateScale: invoice.fx.rate.scale,
            rate: rateToDecimalText(invoice.fx.rate),
            sourceAt: iso(invoice.fx.sourceAt),
            fetchedAt: invoice.fx.fetchedAt.toISOString(),
            quoteState: invoice.fx.quoteState,
            policyVersion: invoice.fx.policyVersion,
            unitRatioMantissa: invoice.fx.unitRatio.mantissa.toString(),
            unitRatioScale: invoice.fx.unitRatio.scale,
            unitRatio: rateToDecimalText(invoice.fx.unitRatio),
            effectiveRateNumerator: invoice.fx.effectiveRate.numerator.toString(),
            effectiveRateDenominator: invoice.fx.effectiveRate.denominator.toString(),
            effectiveRate: fractionToDecimalText(
              invoice.fx.effectiveRate.numerator,
              invoice.fx.effectiveRate.denominator,
            ),
          },
    // Roadmap E5: which authority priced the attempt, at what, when — its own snapshot.
    rateProvenance: gatewayRateProvenanceOf({
      policy: invoice.conversionPolicy,
      fixedRateMinor: invoice.conversionRateMinor,
      fx:
        invoice.fx === null
          ? null
          : {
              source: invoice.fx.source,
              quoteId: invoice.fx.quoteId,
              policyVersion: invoice.fx.policyVersion,
              sourceAt: invoice.fx.sourceAt,
              fetchedAt: invoice.fx.fetchedAt,
              quoteState: invoice.fx.quoteState,
              effectiveRateText: fractionToDecimalText(
                invoice.fx.effectiveRate.numerator,
                invoice.fx.effectiveRate.denominator,
              ),
            },
      createdAt: invoice.createdAt,
    }),
    providerChargeId: invoice.providerChargeId,
    requestAmount: amount(invoice.requestAmount),
    finalAmount: amount(invoice.finalAmount),
    creditAmount: amount(invoice.creditAmount),
    outcome: invoice.outcome,
    lateCompletionObservedAt: iso(invoice.lateCompletionObservedAt),
    createdAt: invoice.createdAt.toISOString(),
    // TonPays Telegram (§10): which card is current and since when — never its number.
    cardSeq: invoice.cardSeq,
    cardReceivedAt: iso(invoice.cardReceivedAt),
    cardChangeShown: invoice.cardChangeShown,
    cardChangeCooldownUntil: iso(invoice.cardChangeCooldownUntil),
    cardChangeExhausted: invoice.cardChangeExhausted,
    latestCardChange:
      cardFacts?.latestChange == null
        ? null
        : {
            state: cardFacts.latestChange.state,
            errorCode: cardFacts.latestChange.errorCode,
            requestedAt: cardFacts.latestChange.requestedAt.toISOString(),
            decidedAt: iso(cardFacts.latestChange.decidedAt),
          },
    // Never a Telegram file id: the operator sees what happened to a receipt, not the receipt.
    receiptSubmissions: (cardFacts?.submissions ?? []).map((one) => ({
      id: one.id,
      state: one.state,
      errorCode: one.errorCode,
      providerStatus: one.providerStatus,
      receiptReceived: one.receiptReceived,
      openedReview: one.openedReview,
      createdAt: one.createdAt.toISOString(),
      decidedAt: iso(one.decidedAt),
    })),
    /*
     * R9 C1: what the provider last said the customer owes next, as it said it — never the
     * payee card of a remainder (the provider's), and never what Nexa settles.
     */
    providerNeed:
      cardFacts?.providerFacts == null
        ? null
        : {
            need: cardFacts.providerFacts.need,
            remainingAmount: amount(cardFacts.providerFacts.remainingAmount),
            remainingInvoiceId: cardFacts.providerFacts.remainingInvoiceId,
            remainingReceiptReceived: cardFacts.providerFacts.remainingReceiptReceived,
            refundAmount: amount(cardFacts.providerFacts.refundAmount),
            refundPending: cardFacts.providerFacts.refundPending,
          },
    // The refund card only as the row keeps it after the send: masked.
    latestRefund:
      cardFacts?.latestRefund == null
        ? null
        : {
            state: cardFacts.latestRefund.state,
            errorCode: cardFacts.latestRefund.errorCode,
            refundCardMasked:
              invoice.provider === 'TONPAYS_V2' ? null : cardFacts.latestRefund.refundCardMasked,
            requestedAt: cardFacts.latestRefund.requestedAt.toISOString(),
            decidedAt: iso(cardFacts.latestRefund.decidedAt),
          },
    latestCancel:
      cardFacts?.latestCancel == null
        ? null
        : {
            state: cardFacts.latestCancel.state,
            errorCode: cardFacts.latestCancel.errorCode,
            byNexa: cardFacts.latestCancel.requestedByNexa === true,
            requestedAt: cardFacts.latestCancel.requestedAt.toISOString(),
            decidedAt: iso(cardFacts.latestCancel.decidedAt),
          },
    creditAmountDiffers: creditAmountDiffers({
      creditAmount: invoice.creditAmount,
      sentAmount: invoice.sentAmount,
      principalInProviderUnit:
        principal === null ? null : principalInProviderUnit(principal, invoice.providerUnit),
      providerFinalAmount: invoice.finalAmount,
    }),
  };
}

/** A receipt record, minus the one field a browser may not hold. */
function toReceiptView(record: PaymentReceiptRecord): PaymentReceiptView {
  return {
    id: record.id,
    kind: record.kind,
    fileUniqueId: record.fileUniqueId,
    mimeType: record.mimeType,
    /*
     * `Number` is safe here and nowhere near the money rule: a receipt is bounded by
     * `PAYMENT_RECEIPT_MAX_BYTES`, twenty megabytes, which is many orders of magnitude
     * below the 2^53 that makes an amount a string on the wire.
     */
    fileSize: record.fileSize === null ? null : Number(record.fileSize),
    fileName: record.fileName,
    createdAt: record.createdAt.toISOString(),
  };
}

function toDetail(
  record: PaymentRecord,
  invoice: GatewayInvoiceRecord | null,
  destination: PaymentDestinationRecord | null,
  credit: ReceiptCreditRecord | null,
  identity: PaymentCustomerIdentity | undefined,
  receiptDisposition: ReceiptDisposition | null,
  cardFacts: GatewayCardFacts | null = null,
  situation: PaymentSituationRead | null = null,
  gatewaySignal: PaymentGatewaySignalRecord | null = null,
  orderCodes: ReadonlyMap<string, string | null> = new Map(),
): PaymentDetailResponse {
  return {
    ...toSummary(record, identity, receiptDisposition, gatewaySignal, situation, orderCodes),
    evidenceNote: record.evidenceNote,
    resolutionNote: record.resolutionNote,
    destination: destination === null ? null : toDestinationView(destination),
    receiptCredit: credit === null ? null : toReceiptCreditView(credit),
    topupCashbackPercent: record.topupCashbackPercent,
    gatewayInvoice:
      invoice === null ? null : toGatewayInvoiceView(invoice, cardFacts, record.amount),
    // Roadmap E4: the ONE breakdown, from the snapshot; the browser computes nothing.
    amounts: toAmountsView(record, credit, invoice),
    // Beside the principal, never added to it (WP18).
    customerFee:
      record.customerFee === null
        ? null
        : {
            basisPoints: record.customerFee.basisPoints,
            fee: record.customerFee.fee.amountMinor.toString(),
            payable: record.customerFee.payable.amountMinor.toString(),
          },
  };
}

/** Roadmap E4: `paymentAmountsOf` over the payment's own snapshot, as decimal strings. */
function toAmountsView(
  record: PaymentRecord,
  credit: ReceiptCreditRecord | null,
  invoice: GatewayInvoiceRecord | null,
): NonNullable<PaymentDetailResponse['amounts']> {
  const amounts = paymentAmountsOf({
    state: record.state,
    method: record.method,
    topup: record.orderId === null,
    principalMinor: record.amount.amountMinor,
    customerFee:
      record.customerFee === null
        ? null
        : {
            basisPoints: record.customerFee.basisPoints,
            feeMinor: record.customerFee.fee.amountMinor,
            payableMinor: record.customerFee.payable.amountMinor,
          },
    receiptCreditMinor: credit === null ? null : credit.amount.amountMinor,
  });
  return {
    currency: record.amount.currency,
    principal: amounts.principalMinor.toString(),
    customerFee: amounts.customerFeeMinor.toString(),
    customerFeeBasisPoints: amounts.customerFeeBasisPoints,
    payable: amounts.payableMinor.toString(),
    received: amounts.receivedMinor.toString(),
    walletCredit:
      invoice?.tetraPayAppliedWallet?.principalMinor ?? amounts.walletCreditMinor.toString(),
    walletDebit: amounts.walletDebitMinor.toString(),
    merchantNet: amounts.merchantNetMinor,
    merchantNetReason: amounts.merchantNetReason,
  };
}

/** A receipt's credit-to-wallet disposition, read-only (D2). */
function toReceiptCreditView(credit: ReceiptCreditRecord): ReceiptCreditView {
  return {
    amountMinor: credit.amount.amountMinor.toString(),
    currency: credit.amount.currency,
    walletEntryId: credit.walletEntryId,
    decidedByAdminId: credit.decidedByAdminId,
    decidedAt: credit.decidedAt.toISOString(),
    note: credit.note,
  };
}

/** One compensation, amounts as decimal strings with their currency (D7). */
function toCompensationView(record: CompensationRecord, labels: PublicLabels): CompensationView {
  return {
    refundId: record.refundId,
    paymentId: record.paymentId,
    paymentCode: labels.payments.get(record.paymentId) ?? null,
    orderId: record.orderId,
    orderCode: record.orderId === null ? null : (labels.orders.get(record.orderId) ?? null),
    customerId: record.customerId,
    customerTelegramUserId: record.customerTelegramUserId,
    customerUsername: record.customerUsername,
    principalMinor: record.principal.amountMinor.toString(),
    creditedMinor: record.credited.amountMinor.toString(),
    currency: record.credited.currency,
    reason: record.reason,
    state: record.state,
    createdAt: record.createdAt.toISOString(),
    completedAt: record.completedAt === null ? null : record.completedAt.toISOString(),
  };
}

/**
 * The snapshot, projected for a browser.
 *
 * FOUR digits, never sixteen, and no Sheba — `paymentDestinationViewSchema` states the
 * reason and this is where it is enforced. `slice(-4)` is safe because both the contract
 * and two CHECK constraints keep `card_number` at exactly sixteen digits.
 */
function toDestinationView(destination: PaymentDestinationRecord): PaymentDestinationView {
  return {
    accountId: destination.accountId,
    label: destination.label,
    bankName: destination.bankName,
    holderName: destination.holderName,
    cardLast4: destination.cardNumber.slice(-4),
    hasIban: destination.iban !== null,
  };
}
