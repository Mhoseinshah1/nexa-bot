import { Body, Controller, Get, Header, Inject, Param, Post, Query, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import {
  MINIAPP_API_PREFIX,
  MINIAPP_ERROR_CODES,
  MINIAPP_ROUTES,
  MINIAPP_RECEIPT_MAX_BYTES,
  errors,
  miniAppCursorQuerySchema,
  miniAppTonPaysV2ActionSchema,
  miniAppTonPaysV2PaymentSchema,
  orderCodeOf,
  paymentTrackingCode,
  type MiniAppGatewayAttempt,
  type MiniAppPaymentList,
  type MiniAppPaymentStatus,
  type MiniAppStarsInvoice,
  type MiniAppTonPaysV2ActionResult,
  type PaymentId,
} from '@nexa/contracts';
import { CONTAINER, type Container } from '../../container.js';
import { checkReceiptImage } from '../../modules/commerce/miniapp/domain/receipt-image.js';
import type { PaymentCursor } from '../../modules/commerce/payments/application/ports.js';
import type { OrderRecord } from '../../modules/commerce/orders/application/ports.js';
import { decodeKeysetCursor, encodeKeysetCursor } from '../web/keyset-cursor.js';
import {
  miniAppCall,
  miniAppKey,
  notFound,
  owned,
  parseWith,
  type MiniAppCall,
} from './miniapp-request.js';
import { tetrapayCallbackUrl } from '../../modules/commerce/payments/domain/tetrapay.js';
import { attemptWire, instructionWire, wire } from './projections.js';
import { receiptInput } from './receipt-input.js';

/**
 * A customer's own payments (Round 9, C5): the status of one, the "I paid" claim, the
 * receipt upload, a gateway's check, and the history list. Every read is the customer's own
 * by id AND owner; another customer's payment is the same "not found" as a missing one.
 */
@Controller(MINIAPP_API_PREFIX)
export class MiniAppPaymentsController {
  constructor(@Inject(CONTAINER) private readonly container: Container) {}

  /**
   * What the customer may know about their payment, from reads the bot already makes: the
   * payment's own state, the gateway attempt, whether a receipt was filed, and the order.
   * For a paid renewal, the same fulfilment and purchase facts used by the bot's receipt.
   */
  @Get(MINIAPP_ROUTES.payment)
  @Header('Cache-Control', 'no-store')
  async status(
    @Req() request: FastifyRequest,
    @Param('paymentId') paymentId: string,
  ): Promise<MiniAppPaymentStatus> {
    const call = await miniAppCall(this.container, request, { gated: true });
    const { scope, customer } = call.context;
    const payment = await owned(() =>
      this.container.payments.paymentForCustomer(scope, call.actor, customer.id, paymentId),
    );
    const attempt =
      payment.method === 'GATEWAY'
        ? await this.container.gatewayPayments.attemptFor(scope, customer.id, payment.id)
        : null;
    const tonPaysV2 =
      attempt?.invoice.provider === 'TONPAYS_V2'
        ? await this.container.tonPaysV2Customer.view(scope, call.actor, {
            paymentId: payment.id,
            customerId: customer.id,
            botInstanceId: call.context.botInstanceId,
          })
        : null;
    const receiptFiled =
      payment.method === 'MANUAL_TRANSFER'
        ? await this.container.receipts.filedForCustomer(
            scope,
            call.actor,
            customer.id,
            payment.id as PaymentId,
          )
        : false;
    const payable =
      payment.state === 'PENDING' &&
      payment.providerReviewUntil === null &&
      payment.expiresAt !== null &&
      payment.expiresAt > this.container.clock.now();
    const instruction =
      payable && payment.method === 'MANUAL_TRANSFER' && !receiptFiled
        ? await this.container.payments.pendingTransferInstructionForCustomer(
            scope,
            customer.id,
            payment.id,
          )
        : null;
    const gateway =
      attempt === null
        ? null
        : attemptWire(
            attempt,
            await this.container.miniApp.starsInvoice.offersInApp(call.context, attempt),
          );
    // The existing /start return handler re-reads this payment under the chat owner.
    let chatLink: string | null = null;
    if (
      payable &&
      gateway?.paysInChat &&
      gateway.invoiceReady &&
      attempt !== null &&
      attempt.invoice.botInstanceId === call.context.botInstanceId &&
      attempt.invoice.outcome === null &&
      (attempt.invoice.provider !== 'TONPAYS_V2' ||
        (tonPaysV2?.kind === 'CUSTOM_TELEGRAM' &&
          (tonPaysV2.status === null || tonPaysV2.status === 'pending') &&
          (attempt.invoice.tonPaysV2PaidAmount ?? 0n) === 0n))
    ) {
      const bot = await this.container.botInstances.findById(call.context.botInstanceId);
      if (bot !== null && /^[A-Za-z][A-Za-z0-9_]{4,31}$/u.test(bot.username)) {
        chatLink = tetrapayCallbackUrl(`https://t.me/${bot.username}`, payment.id);
      }
    }
    const order =
      payment.orderId === null
        ? null
        : await this.container.orders.orderForCustomer(scope, call.actor, {
            customerId: customer.id,
            orderId: payment.orderId,
          });
    const renewal =
      payment.state === 'CONFIRMED' && order?.purpose === 'RENEW'
        ? await this.container.miniApp.renewals.receiptForOrder(scope, customer.id, order.id)
        : null;
    const delivery = payment.state === 'CONFIRMED' ? await this.deliveryOf(call, order) : undefined;
    return {
      paymentId: payment.id,
      trackingCode: paymentTrackingCode(payment),
      ...(chatLink === null ? {} : { chatLink }),
      ...(instruction === null ? {} : { instruction: instructionWire(instruction) }),
      ...(tonPaysV2 === null
        ? {}
        : {
            lastSuccessfulInquiryAt:
              attempt?.invoice.lastSuccessfulInquiryAt?.toISOString() ?? null,
          }),
      method: payment.method,
      state: payment.state,
      transferPending: payment.method === 'MANUAL_TRANSFER' && payment.state === 'PENDING',
      receiptFiled,
      ...(renewal === null ? {} : { renewal }),
      ...(delivery === undefined ? {} : { delivery }),
      ...(tonPaysV2 === null ? {} : { tonPaysV2: miniAppTonPaysV2PaymentSchema.parse(tonPaysV2) }),
      gateway:
        gateway === null || (payable && attempt?.invoice.outcome === null)
          ? gateway
          : { ...gateway, payUrl: null, inAppInvoice: false },
      order:
        order === null
          ? null
          : {
              id: order.id,
              code: orderCodeOf(order) ?? '',
              state: order.state,
              title: order.line.title,
            },
    };
  }

  private async deliveryOf(
    call: MiniAppCall,
    order: OrderRecord | null,
  ): Promise<MiniAppPaymentStatus['delivery']> {
    if (order === null || (order.purpose !== 'NEW_SERVICE' && order.purpose !== 'CUSTOM_SERVICE')) {
      return undefined;
    }
    if (order.state !== 'PAID') return { state: 'UNAVAILABLE' };
    const { scope, customer } = call.context;
    const service = await this.container.provisioning.purchasedServiceForCustomer(
      scope,
      customer.id,
      order.id,
    );
    if (service === null || service.state === 'PENDING_PROVISION') return { state: 'PENDING' };
    if (service.state === 'UNRECONCILED') return { state: 'REVIEW' };
    if (service.state === 'TERMINATED') return { state: 'UNAVAILABLE' };
    return { state: 'READY', serviceId: service.id };
  }

  /**
   * «پرداخت را انجام دادم»: the claim is recorded and the receipt window opened, exactly the
   * bot's tap. The window belongs to THIS bot and this customer, as the bot's does.
   */
  @Post(MINIAPP_ROUTES.paymentTransferSent)
  async transferSent(@Req() request: FastifyRequest, @Param('paymentId') paymentId: string) {
    const call = await miniAppCall(this.container, request, { gated: true });
    const { scope, customer } = call.context;
    const pending = await owned(() =>
      this.container.payments.pendingTransferForCustomer(scope, customer.id, paymentId),
    );
    const { payment, receiptWindow } = await this.container.payments.signalTransferSent(
      scope,
      call.actor,
      customer.id,
      {
        idempotencyKey: `${miniAppKey(request, call, 'transfer-sent')}:pay-sent`,
        paymentId: pending.id,
        botInstanceId: call.context.botInstanceId,
      },
    );
    return {
      receiptWindowMinutes: receiptWindow?.minutes ?? null,
      reference: paymentTrackingCode(payment),
    };
  }

  /**
   * The receipt image, uploaded here (owner correction 2026-10-25) and filed by the bot's
   * own receipt service. See `MiniAppReceiptService` for the order of the checks.
   */
  @Post(MINIAPP_ROUTES.paymentReceipt)
  async receipt(
    @Req() request: FastifyRequest,
    @Param('paymentId') paymentId: string,
    @Body() body: unknown,
  ) {
    const call = await miniAppCall(this.container, request, { gated: true });
    const input = receiptInput(body);
    return this.container.miniApp.receipts.submit(call.context, call.actor, {
      paymentId,
      ...input,
      idempotencyKey: miniAppKey(request, call, 'receipt'),
    });
  }

  @Post(MINIAPP_ROUTES.paymentTonPaysV2Action)
  @Header('Cache-Control', 'no-store')
  async tonPaysV2Action(
    @Req() request: FastifyRequest,
    @Param('paymentId') paymentId: string,
    @Body() body: unknown,
  ): Promise<MiniAppTonPaysV2ActionResult> {
    const call = await miniAppCall(this.container, request, { gated: true });
    const attempt = await this.ownTonPaysV2Attempt(call, paymentId);
    const action = parseWith(miniAppTonPaysV2ActionSchema, body);
    const result = await this.container.tonPaysV2Customer.action(call.context.scope, call.actor, {
      ...attempt,
      idempotencyKey: miniAppKey(request, call, `tonpays-v2-${action.kind}`),
      action,
    });
    return { accepted: result.accepted };
  }

  @Post(MINIAPP_ROUTES.paymentTonPaysV2Receipt)
  @Header('Cache-Control', 'no-store')
  async tonPaysV2Receipt(
    @Req() request: FastifyRequest,
    @Param('paymentId') paymentId: string,
    @Body() body: unknown,
  ): Promise<MiniAppTonPaysV2ActionResult> {
    const call = await miniAppCall(this.container, request, { gated: true });
    const attempt = await this.ownTonPaysV2Attempt(call, paymentId);
    const input = receiptInput(body);
    const image = checkReceiptImage({ ...input, maxBytes: MINIAPP_RECEIPT_MAX_BYTES });
    if (image.outcome === 'REFUSED') {
      throw errors.validation(
        MINIAPP_ERROR_CODES.MINIAPP_RECEIPT_REFUSED,
        'Receipt image refused.',
        {
          reason: image.reason,
        },
      );
    }
    const result = await this.container.tonPaysV2Customer.action(call.context.scope, call.actor, {
      ...attempt,
      idempotencyKey: miniAppKey(request, call, 'tonpays-v2-receipt'),
      action: { kind: 'RECEIPT', bytes: input.bytes, declaredMimeType: image.mimeType },
    });
    return { accepted: result.accepted };
  }

  private async ownTonPaysV2Attempt(call: MiniAppCall, paymentId: string) {
    const { scope, customer, botInstanceId } = call.context;
    const attempt = await this.container.gatewayPayments.attemptFor(scope, customer.id, paymentId);
    if (attempt?.invoice.provider !== 'TONPAYS_V2') throw notFound();
    return { paymentId: attempt.payment.id, customerId: customer.id, botInstanceId };
  }

  /** A gateway's check button: brings the next inquiry forward; the worker asks the provider. */
  @Post(MINIAPP_ROUTES.paymentCheck)
  async check(
    @Req() request: FastifyRequest,
    @Param('paymentId') paymentId: string,
  ): Promise<MiniAppGatewayAttempt> {
    const call = await miniAppCall(this.container, request, { gated: true });
    const view = await this.container.gatewayPayments.attemptFor(
      call.context.scope,
      call.context.customer.id,
      paymentId,
    );
    if (
      view === null ||
      (view.invoice.provider === 'TONPAYS_V2' &&
        view.invoice.botInstanceId !== null &&
        view.invoice.botInstanceId !== call.context.botInstanceId)
    )
      throw notFound();
    await this.container.gatewayPayments.requestCheck(call.context.scope, view);
    return attemptWire(
      view,
      await this.container.miniApp.starsInvoice.offersInApp(call.context, view),
    );
  }

  /**
   * R11 B5: the Stars invoice link of the customer's own open order attempt, for
   * `Telegram.WebApp.openInvoice`. One link per attempt (a replay is the same link); refused
   * as `payGateway` refuses when the bot would not offer Stars for this order now. Paying it
   * is the bot's own Stars payment: the webhook decides, and the client reads `payment`.
   */
  @Post(MINIAPP_ROUTES.paymentStarsInvoice)
  async starsInvoice(
    @Req() request: FastifyRequest,
    @Param('paymentId') paymentId: string,
  ): Promise<MiniAppStarsInvoice> {
    const call = await miniAppCall(this.container, request, { gated: true });
    return this.container.miniApp.starsInvoice.linkFor(call.context, call.actor, paymentId);
  }

  /** The customer's own payments, newest first (owner correction 2026-10-25). Read-only. */
  @Get(MINIAPP_ROUTES.payments)
  async list(@Req() request: FastifyRequest, @Query() query: unknown): Promise<MiniAppPaymentList> {
    const call = await miniAppCall(this.container, request, { gated: true });
    const { cursor } = parseWith(miniAppCursorQuerySchema, query);
    const page = await this.container.payments.historyForCustomer(
      call.context.scope,
      call.actor,
      call.context.customer.id,
      { cursor: cursor === undefined ? null : (decodeKeysetCursor(cursor) as PaymentCursor) },
    );
    return {
      items: page.items.map((payment) => ({
        id: payment.id,
        code: payment.code,
        method: payment.method,
        state: payment.state,
        amount: wire(payment.amount),
        provider: payment.gatewayProvider,
        topup: payment.orderId === null,
        createdAt: payment.createdAt.toISOString(),
      })),
      nextCursor: page.nextCursor === null ? null : encodeKeysetCursor(page.nextCursor),
    };
  }
}
