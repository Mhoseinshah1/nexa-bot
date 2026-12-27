import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import {
  COMMERCE_ERROR_CODES,
  CUSTOM_GATEWAY_HEADERS,
  GATEWAY_RETURN_PATH_PREFIX,
  NOWPAYMENTS_SIGNATURE_HEADER,
  RIALIT_DELIVERY_HEADER,
  TETRAPAY_EVENT_HEADER,
  TETRAPAY_EVENT_ID_HEADER,
  TETRAPAY_SANDBOX_HEADER,
  TETRAPAY_SIGNATURE_HEADER,
  TONPAYS_DELIVERY_ID_HEADER,
  TONPAYS_SIGNATURE_HEADER,
  errors,
  type TenantContext,
} from '@nexa/contracts';
import { z } from 'zod';
import { CONTAINER, type Container } from '../../container.js';
import { DIGITAL_LANE_SEGMENT } from '../../modules/commerce/payments/application/digital-payment-lane.js';
import { GATEWAY_WEBHOOK_PATH_PREFIX } from '../../modules/commerce/payments/application/gateway-payment.service.js';
import type { TonPaysV2CallbackHeaders } from '../../modules/commerce/payments/application/tonpays-v2-callback-ingress.js';
import { rawBodyOf } from './raw-body.js';
import { browserReturnProviderOf } from './return.controller.js';
import { deliverGatewayWebhook, externalProviderOf } from './webhook.controller.js';

const tenantIdSchema = z.uuid();

/**
 * The digital shop's own callback addresses, one segment away from the VPN shop's. A callback here
 * is checked with the digital account's secret and can only find a digital invoice; the same body
 * sent to the other address is checked with the other secret and finds nothing. Everything
 * `GatewayWebhookController` and `GatewayReturnController` say about evidence holds here too.
 */
@Controller()
export class DigitalGatewayCallbackController {
  constructor(@Inject(CONTAINER) private readonly container: Container) {}

  @Post(`${GATEWAY_WEBHOOK_PATH_PREFIX}/${DIGITAL_LANE_SEGMENT}/:provider/:tenantId`)
  @HttpCode(200)
  async webhook(
    @Param('provider') segment: string,
    @Param('tenantId') tenantIdParam: string,
    @Headers() headers: TonPaysV2CallbackHeaders,
    @Req() request: unknown,
    @Body() body: unknown,
  ): Promise<{ ok: true }> {
    const tenant = tenantIdSchema.safeParse(tenantIdParam);
    if (!tenant.success) return { ok: true };
    if (segment === 'tonpays_v2') return this.tonPaysV2(tenant.data, headers, request);
    const provider = externalProviderOf(segment);
    if (provider === null) {
      throw errors.notFound(COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_NOT_FOUND, 'Unknown route.');
    }
    const one = (name: string): string | undefined => {
      const value = headers[name.toLowerCase()];
      return typeof value === 'string' ? value : undefined;
    };
    return deliverGatewayWebhook(
      this.container.digitalGatewayPayments,
      tenant.data,
      provider,
      request,
      body,
      {
        tonpaysDeliveryId: one(TONPAYS_DELIVERY_ID_HEADER),
        nowpaymentsSignature: one(NOWPAYMENTS_SIGNATURE_HEADER),
        tetrapaySignature: one(TETRAPAY_SIGNATURE_HEADER),
        tetraPayHeaders: {
          event: one(TETRAPAY_EVENT_HEADER),
          eventId: one(TETRAPAY_EVENT_ID_HEADER),
          sandbox: one(TETRAPAY_SANDBOX_HEADER),
        },
        rialitDeliveryId: one(RIALIT_DELIVERY_HEADER),
        tonpaysSignature: one(TONPAYS_SIGNATURE_HEADER),
        bridgeSignature: one(CUSTOM_GATEWAY_HEADERS.bridgeSignature),
        bridgeDeliveryId: one(CUSTOM_GATEWAY_HEADERS.deliveryId),
      },
    );
  }

  private async tonPaysV2(
    tenantId: string,
    headers: TonPaysV2CallbackHeaders,
    request: unknown,
  ): Promise<{ ok: true }> {
    const scope: TenantContext = {
      tenantId: tenantId as TenantContext['tenantId'],
      botInstanceId: null,
    };
    const result = await this.container.digitalTonPaysV2Callback
      .receive(scope, { headers, body: rawBodyOf(request) })
      .catch(() => {
        throw new ServiceUnavailableException('Webhook could not be stored.');
      });
    if (result === 'UNVERIFIED') throw new UnauthorizedException('Webhook signature not verified.');
    if (result === 'INACTIVE')
      throw new ServiceUnavailableException('Webhook could not be stored.');
    if (result === 'MALFORMED' || result === 'CONFLICT') {
      throw new BadRequestException('Invalid payment gateway notification.');
    }
    return { ok: true };
  }

  @Get(`${GATEWAY_RETURN_PATH_PREFIX}/${DIGITAL_LANE_SEGMENT}/:provider/:tenantId`)
  async browserReturn(
    @Param('provider') segment: string,
    @Param('tenantId') tenantIdParam: string,
    @Query('orderId') orderId: unknown,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    const provider = browserReturnProviderOf(segment);
    if (provider === null) {
      throw errors.notFound(COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_NOT_FOUND, 'Unknown route.');
    }
    const tenant = tenantIdSchema.safeParse(tenantIdParam);
    const shop = tenant.success
      ? (
          await this.container.digitalGatewayPayments.receiveBrowserReturn(
            tenant.data,
            provider,
            typeof orderId === 'string' ? orderId : undefined,
          )
        ).botLink
      : null;
    void reply.header('cache-control', 'no-store');
    if (shop !== null) {
      await reply.redirect(shop, 302);
      return;
    }
    await reply.status(200).send({ ok: true });
  }
}
