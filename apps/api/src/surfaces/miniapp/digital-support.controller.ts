import { Controller, Get, Header, Inject, Param, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { MINIAPP_API_PREFIX, MINIAPP_DIGITAL_ORDER_SUPPORT_ROUTE } from '@nexa/contracts';
import { CONTAINER, type Container } from '../../container.js';
import { miniAppCall, owned } from './miniapp-request.js';

@Controller(MINIAPP_API_PREFIX)
export class MiniAppDigitalSupportController {
  constructor(@Inject(CONTAINER) private readonly container: Container) {}

  @Get(MINIAPP_DIGITAL_ORDER_SUPPORT_ROUTE)
  @Header('Cache-Control', 'no-store')
  async support(@Req() request: FastifyRequest, @Param('orderCode') orderCode: string) {
    const { context } = await miniAppCall(this.container, request, { gated: false });
    return owned(() =>
      this.container.digitalSupport.forOrder(context.scope, context.customer.id, orderCode),
    );
  }
}
