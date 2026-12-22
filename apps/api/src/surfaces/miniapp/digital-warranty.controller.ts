import { Controller, Inject, Param, Post, Req, Res } from '@nestjs/common';
import { MINIAPP_API_PREFIX, MINIAPP_ROUTES } from '@nexa/contracts';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { CONTAINER, type Container } from '../../container.js';
import { miniAppCall, miniAppKey } from './miniapp-request.js';

@Controller(MINIAPP_API_PREFIX)
export class MiniAppDigitalWarrantyController {
  constructor(@Inject(CONTAINER) private readonly container: Container) {}

  @Post(MINIAPP_ROUTES.digitalWarrantySubmit)
  async submit(
    @Req() request: FastifyRequest,
    @Param('lineId') lineId: string,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    reply.header('cache-control', 'no-store');
    const call = await miniAppCall(this.container, request, { gated: true });
    const result = await this.container.digitalWarrantySubmit.submit(call.context, call.actor, {
      lineId,
      idempotencyKey: miniAppKey(request, call, 'digital-warranty-submit'),
    });
    await reply.code(201).send(result);
  }
}
