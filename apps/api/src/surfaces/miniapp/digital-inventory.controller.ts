import { Controller, Inject, Param, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { digitalInventoryRevealSchema, MINIAPP_API_PREFIX } from '@nexa/contracts';
import { CONTAINER, type Container } from '../../container.js';
import { miniAppCall, miniAppKey, parseWith } from './miniapp-request.js';

@Controller(MINIAPP_API_PREFIX)
export class MiniAppDigitalInventoryController {
  constructor(@Inject(CONTAINER) private readonly container: Container) {}

  /** An authenticated paid receipt remains accessible when the digital storefront is off. */
  @Post('digital-orders/:orderId/allocations/:allocationId/reveal')
  async reveal(
    @Req() request: FastifyRequest,
    @Param() params: Record<string, unknown>,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    reply.header('cache-control', 'no-store');
    const call = await miniAppCall(this.container, request, { gated: true, shop: true });
    const target = parseWith(digitalInventoryRevealSchema, params);
    const result = await this.container.digitalInventory.reveal(call.context, call.actor, {
      ...target,
      requestKey: miniAppKey(request, call, 'digital-stock-reveal'),
    });
    await reply.send(result);
  }
}
