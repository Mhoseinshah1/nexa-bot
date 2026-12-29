import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import {
  DIGITAL_SHOP_ROUTES,
  MINIAPP_API_PREFIX,
  CATALOG_ART_HEADER,
  VARIANT_ART_HEADER,
  MINIAPP_ERROR_CODES,
  digitalShopPayRequestSchema,
  digitalShopQuerySchema,
  errors,
  miniAppCursorQuerySchema,
  type DigitalPaymentMethod,
  type DigitalShopOrderDetail,
  type MiniAppCardInstruction,
  type MiniAppGatewayAttempt,
  type PaymentId,
  type SalesChannel,
} from '@nexa/contracts';
import { z } from 'zod';
import { CONTAINER, type Container } from '../../container.js';
import { digitalOrderConfirmSchema } from '../../modules/commerce/digital-orders/application/digital-order-confirm.service.js';
import { mayAskDigitalRefund } from '../../modules/commerce/digital-shop/application/digital-shop.service.js';
import type { GatewayAttemptView } from '../../modules/commerce/payments/application/gateway-payment.service.js';
import { chooseTonPaysLink } from '../../modules/commerce/payments/domain/tonpays.js';
import {
  miniAppCall,
  miniAppKey,
  notFound,
  parseWith,
  type MiniAppCall,
} from './miniapp-request.js';
import { attemptWire, instructionWire, providerCardWire } from './projections.js';
import { receiptInput } from './receipt-input.js';

const SHOP = { gated: true, shop: true } as const;
const confirmBody = digitalOrderConfirmSchema.omit({ idempotencyKey: true });
const id = z.uuid();
const channelOf = (call: MiniAppCall): SalesChannel =>
  call.context.outsideTelegram ? 'EXTERNAL_WEB' : 'TELEGRAM_MINIAPP';

/**
 * The digital shop for its customer: the same routes in the Mini App and at the shop's web
 * address. Which of the two a request comes from is a fact of its session, and it alone decides
 * how an order is priced and paid: in Stars inside Telegram, by the shop's own accounts outside.
 */
@Controller(MINIAPP_API_PREFIX)
export class MiniAppDigitalOrdersController {
  constructor(@Inject(CONTAINER) private readonly container: Container) {}

  @Get(DIGITAL_SHOP_ROUTES.catalog)
  @Header('Cache-Control', 'no-store')
  async catalog(@Req() request: FastifyRequest, @Query() query: unknown) {
    const call = await miniAppCall(this.container, request, SHOP);
    const result = await this.container.digitalShop.catalog(
      call.context.scope,
      channelOf(call),
      parseWith(digitalShopQuerySchema, query),
      call.context.customer.id,
    );
    return request.headers[CATALOG_ART_HEADER] === '1'
      ? {
          ...result,
          products: await this.container.miniAppAppearance.decorate(
            call.context.scope,
            call.context.botInstanceId,
            'digital',
            result.products,
          ),
        }
      : result;
  }

  @Get(DIGITAL_SHOP_ROUTES.product)
  @Header('Cache-Control', 'no-store')
  async product(
    @Req() request: FastifyRequest,
    @Param('productId') productId: string,
    @Query('compare') compare?: string,
  ) {
    const call = await miniAppCall(this.container, request, SHOP);
    const result = await this.container.digitalShop.product(
      call.context.scope,
      channelOf(call),
      parseWith(id, productId),
      call.context.customer.id,
      compare === '1',
    );
    return request.headers[CATALOG_ART_HEADER] === '1'
      ? (
          await this.container.miniAppAppearance.decorate(
            call.context.scope,
            call.context.botInstanceId,
            'digital',
            [result],
            request.headers[VARIANT_ART_HEADER] === '1',
          )
        )[0]!
      : result;
  }

  @Post(DIGITAL_SHOP_ROUTES.confirm)
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  async confirm(@Req() request: FastifyRequest, @Body() body: unknown) {
    const call = await miniAppCall(this.container, request, SHOP);
    return this.container.digitalOrderConfirm.confirm(
      call.context.scope,
      call.actor,
      call.context.customer.id,
      {
        ...parseWith(confirmBody, body),
        idempotencyKey: miniAppKey(request, call, 'digital-confirm'),
      },
      call.context.outsideTelegram,
    );
  }

  @Get(DIGITAL_SHOP_ROUTES.orders)
  @Header('Cache-Control', 'no-store')
  async orders(@Req() request: FastifyRequest, @Query() query: unknown) {
    const call = await miniAppCall(this.container, request, SHOP);
    const { cursor } = parseWith(miniAppCursorQuerySchema, query);
    const result = await this.container.digitalShop.orders(
      call.context.scope,
      call.context.customer.id,
      cursor,
    );
    return request.headers[CATALOG_ART_HEADER] === '1'
      ? {
          ...result,
          items: await this.container.miniAppAppearance.decorateOrders(
            call.context.scope,
            call.context.botInstanceId,
            result.items,
          ),
        }
      : result;
  }

  @Get(DIGITAL_SHOP_ROUTES.order)
  @Header('Cache-Control', 'no-store')
  async order(
    @Req() request: FastifyRequest,
    @Param('orderId') orderId: string,
    @Query('reviewStatus') reviewStatus?: string,
  ): Promise<DigitalShopOrderDetail> {
    const call = await miniAppCall(this.container, request, SHOP);
    const { scope, customer } = call.context;
    const { latestPaymentId, ...found } = await this.container.digitalShop.order(
      scope,
      customer.id,
      parseWith(id, orderId),
    );
    const [[request_], subscription, warranty] = await Promise.all([
      this.container.digitalRefundDesk.forOrder(scope, orderId),
      this.container.digitalSubscriptions.forOrder(scope, orderId),
      this.container.digitalWarrantyTickets.forOrder(scope, orderId),
    ]);
    return {
      ...found,
      order:
        request.headers[CATALOG_ART_HEADER] === '1'
          ? (
              await this.container.miniAppAppearance.decorateOrders(
                scope,
                call.context.botInstanceId,
                [found.order],
              )
            )[0]!
          : found.order,
      payment:
        latestPaymentId === null
          ? null
          : await this.payment(call, latestPaymentId, reviewStatus === '1'),
      refundRequest:
        request_ === undefined
          ? null
          : {
              state: request_.state,
              reason: request_.reason,
              createdAt: request_.createdAt,
              decisionNote: request_.decisionNote,
            },
      mayRequestRefund: mayAskDigitalRefund(found.order, request_?.state),
      subscription,
      warrantyUntil: warranty.until?.toISOString() ?? null,
      mayClaimWarranty: warranty.mayClaim,
    };
  }

  /** A payment of an order whose owner the caller has already established. */
  private async payment(
    call: MiniAppCall,
    paymentId: string,
    includeReview: boolean,
  ): Promise<DigitalShopOrderDetail['payment']> {
    const { scope, customer } = call.context;
    // Stars attempts are the Stars lane's to read, every other payment the shop's own lane's.
    const lane = this.container.digitalGatewayPayments;
    const attempt =
      (await this.container.digitalStarsAttempts.attemptFor(scope, customer.id, paymentId)) ??
      (await lane.attemptFor(scope, customer.id, paymentId));
    const payment =
      attempt?.payment ??
      (await this.container.digitalPaymentService.paymentForCustomer(
        scope,
        call.actor,
        customer.id,
        paymentId,
      ));
    if (payment === null) return null;
    const payable =
      payment.state === 'PENDING' &&
      payment.providerReviewUntil === null &&
      payment.expiresAt !== null &&
      payment.expiresAt > this.container.clock.now() &&
      (attempt === null || attempt.invoice.outcome === null);
    const instruction =
      payment.method === 'MANUAL_TRANSFER' && payable
        ? await this.container.digitalPaymentService.pendingTransferInstructionForCustomer(
            scope,
            customer.id,
            payment.id,
          )
        : null;
    let transfer: MiniAppCardInstruction | null =
      instruction === null ? null : instructionWire(instruction);
    let gateway: MiniAppGatewayAttempt | null = null;
    let receiptFiled = false;
    if (attempt !== null) {
      const stars = attempt.invoice.provider === 'TELEGRAM_STARS';
      gateway = {
        ...attemptWire(
          attempt,
          payable &&
            stars &&
            (await this.container.digitalStarsInvoice.offersInApp(call.context, attempt)),
        ),
        // Outside Telegram the customer goes to the provider's own page, whichever provider.
        ...(stars ? {} : { paysInChat: false, payUrl: payable ? webPayUrl(attempt) : null }),
      };
      if (payable) transfer = providerCardWire(attempt);
      const facts = stars ? null : await lane.cardFactsFor(scope, attempt.invoice);
      receiptFiled = (facts?.submissions.length ?? 0) > 0;
    } else if (payment.method === 'MANUAL_TRANSFER') {
      receiptFiled = await this.container.digitalReceipts.filedForCustomer(
        scope,
        call.actor,
        customer.id,
        payment.id as PaymentId,
      );
    }
    return {
      id: payment.id,
      method: (payment.method === 'GATEWAY'
        ? payment.gatewayProvider
        : payment.method) as DigitalPaymentMethod,
      state: payment.state,
      receiptFiled,
      ...(includeReview ? { underReview: payment.providerReviewUntil !== null } : {}),
      gateway:
        gateway && (!payable || receiptFiled)
          ? { ...gateway, payUrl: null, inAppInvoice: false }
          : gateway,
      transfer: receiptFiled ? null : transfer,
    };
  }

  @Get(DIGITAL_SHOP_ROUTES.methods)
  @Header('Cache-Control', 'no-store')
  async methods(@Req() request: FastifyRequest, @Param('orderId') orderId: string) {
    const call = await this.webCall(request);
    return {
      items: await this.container.digitalWebCheckout.methodsFor(
        call.context.scope,
        call.context.customer.id,
        parseWith(id, orderId),
      ),
    };
  }

  @Post(DIGITAL_SHOP_ROUTES.pay)
  @HttpCode(200)
  async pay(
    @Req() request: FastifyRequest,
    @Param('orderId') orderId: string,
    @Body() body: unknown,
  ) {
    const call = await this.webCall(request);
    return this.container.digitalWebCheckout.pay(
      call.context.scope,
      call.actor,
      call.context.customer.id,
      {
        orderId: parseWith(id, orderId),
        method: parseWith(digitalShopPayRequestSchema, body).method,
        idempotencyKey: miniAppKey(request, call, 'digital-pay'),
      },
    );
  }

  /** The order given up: here for the web, and with its Stars attempt inside Telegram. */
  @Post(DIGITAL_SHOP_ROUTES.cancel)
  @HttpCode(200)
  async cancel(@Req() request: FastifyRequest, @Param('orderId') orderId: string) {
    const call = await miniAppCall(this.container, request, SHOP);
    const { scope, customer, outsideTelegram } = call.context;
    const { order, latestPaymentId } = await this.container.digitalShop.order(
      scope,
      customer.id,
      parseWith(id, orderId),
    );
    if (order.channel === 'EXTERNAL_WEB') {
      return this.container.digitalWebCheckout.cancel(scope, call.actor, customer.id, order.id);
    }
    if (outsideTelegram || latestPaymentId === null) throw notFound();
    return this.container.digitalOrderCancellation.cancel(
      scope,
      call.actor,
      customer.id,
      { orderId: order.id, paymentId: latestPaymentId },
      miniAppKey(request, call, 'digital-cancel'),
    );
  }

  /** Brings the provider's inquiry forward. It settles nothing itself. */
  @Post(DIGITAL_SHOP_ROUTES.check)
  @HttpCode(200)
  async check(@Req() request: FastifyRequest, @Param('orderId') orderId: string) {
    const call = await this.webCall(request);
    const { attempt } = await this.ownPayment(call, orderId);
    if (attempt === null) throw notFound();
    await this.container.digitalGatewayPayments.requestCheck(call.context.scope, attempt);
    return { ok: true };
  }

  /** A transfer's receipt: for the shop's own reviewer, or sent on to the provider. */
  @Post(DIGITAL_SHOP_ROUTES.receipt)
  @HttpCode(200)
  async receipt(
    @Req() request: FastifyRequest,
    @Param('orderId') orderId: string,
    @Body() body: unknown,
  ) {
    const call = await this.webCall(request);
    const image = receiptInput(body);
    const { paymentId, attempt } = await this.ownPayment(call, orderId);
    const idempotencyKey = miniAppKey(request, call, 'digital-receipt');
    if (attempt === null) {
      await this.container.digitalReceiptUploads.submit(call.context, call.actor, {
        paymentId,
        ...image,
        idempotencyKey,
      });
      return { accepted: true };
    }
    const accepted = await this.container.digitalProviderReceipts.submit(call.context, call.actor, {
      paymentId,
      ...image,
      idempotencyKey,
    });
    if (!accepted) {
      throw errors.conflict(
        MINIAPP_ERROR_CODES.MINIAPP_RECEIPT_REFUSED,
        'This payment takes no receipt now.',
        { reason: 'NOT_EXPECTED' },
      );
    }
    return { accepted: true };
  }

  @Post(DIGITAL_SHOP_ROUTES.starsInvoice)
  @HttpCode(200)
  async starsInvoice(@Req() request: FastifyRequest, @Param('orderId') orderId: string) {
    const call = await miniAppCall(this.container, request, SHOP);
    if (call.context.outsideTelegram) throw notFound();
    const { latestPaymentId } = await this.container.digitalShop.order(
      call.context.scope,
      call.context.customer.id,
      parseWith(id, orderId),
    );
    if (latestPaymentId === null) throw notFound();
    return this.container.digitalStarsInvoice.linkFor(call.context, call.actor, latestPaymentId);
  }

  /** Opens a support ticket about the order, or answers with the one that is open. */
  @Post(DIGITAL_SHOP_ROUTES.warranty)
  @HttpCode(200)
  async warranty(
    @Req() request: FastifyRequest,
    @Param('orderId') orderId: string,
    @Body() body: unknown,
  ) {
    const call = await miniAppCall(this.container, request, SHOP);
    const { scope, customer, botInstanceId } = call.context;
    return this.container.digitalWarrantyTickets.ask(
      scope,
      call.actor,
      { id: customer.id, botInstanceId },
      parseWith(id, orderId),
      body,
    );
  }

  @Post(DIGITAL_SHOP_ROUTES.refund)
  @HttpCode(200)
  async refund(
    @Req() request: FastifyRequest,
    @Param('orderId') orderId: string,
    @Body() body: unknown,
  ) {
    const call = await miniAppCall(this.container, request, SHOP);
    return this.container.digitalRefundDesk.ask(
      call.context.scope,
      call.actor,
      call.context.customer.id,
      parseWith(id, orderId),
      body,
    );
  }

  @Post(DIGITAL_SHOP_ROUTES.revealDelivery)
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async revealDelivery(@Req() request: FastifyRequest, @Param('orderId') orderId: string) {
    const call = await miniAppCall(this.container, request, SHOP);
    return this.container.digitalShop.revealDelivery(
      call.context.scope,
      call.actor,
      call.context.customer.id,
      parseWith(id, orderId),
    );
  }

  /** The one door to paying outside Stars: a session outside Telegram, and nothing else. */
  private async webCall(request: FastifyRequest): Promise<MiniAppCall> {
    const call = await miniAppCall(this.container, request, SHOP);
    if (!call.context.outsideTelegram) throw notFound();
    return call;
  }

  private async ownPayment(call: MiniAppCall, orderId: string) {
    const { scope, customer } = call.context;
    const { latestPaymentId } = await this.container.digitalShop.order(
      scope,
      customer.id,
      parseWith(id, orderId),
    );
    if (latestPaymentId === null) throw notFound();
    return {
      paymentId: latestPaymentId,
      attempt: await this.container.digitalGatewayPayments.attemptFor(
        scope,
        customer.id,
        latestPaymentId,
      ),
    };
  }
}

function webPayUrl({ invoice }: GatewayAttemptView): string | null {
  return invoice.creationState === 'CREATED'
    ? (chooseTonPaysLink('WEB', invoice)?.url ?? null)
    : null;
}
