import { Body, Controller, Inject, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import {
  errors,
  MINIAPP_API_PREFIX,
  MINIAPP_ERROR_CODES,
  MINIAPP_IDEMPOTENCY_HEADER,
  miniAppIdempotencyKeySchema,
} from '@nexa/contracts';
import { CONTAINER, type Container } from '../../container.js';
import { digitalOrderConfirmSchema } from '../../modules/commerce/digital-orders/application/digital-order-confirm.service.js';
import { miniAppCall, parseWith } from './miniapp-request.js';

const confirmBody = digitalOrderConfirmSchema.omit({ idempotencyKey: true });

@Controller(MINIAPP_API_PREFIX)
export class MiniAppDigitalOrdersController {
  constructor(@Inject(CONTAINER) private readonly container: Container) {}

  @Post('digital-orders/confirm')
  async confirm(
    @Req() request: FastifyRequest,
    @Body() body: unknown,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    reply.header('cache-control', 'no-store');
    const call = await miniAppCall(this.container, request, { gated: true });
    const input = confirmBody.safeParse(body);
    if (!input.success) {
      throw errors.validation(
        MINIAPP_ERROR_CODES.MINIAPP_REQUEST_INVALID,
        'The request is invalid.',
      );
    }
    await reply.send(
      await this.container.digitalOrderConfirm.confirm(
        call.context.scope,
        call.actor,
        call.context.customer.id,
        {
          ...input.data,
          idempotencyKey: parseWith(
            miniAppIdempotencyKeySchema,
            request.headers[MINIAPP_IDEMPOTENCY_HEADER],
          ),
        },
      ),
    );
  }

  @Post('digital-orders/cancel')
  async cancel(
    @Req() request: FastifyRequest,
    @Body() body: unknown,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    reply.header('cache-control', 'no-store');
    const call = await miniAppCall(this.container, request, { gated: true });
    const key = parseWith(miniAppIdempotencyKeySchema, request.headers[MINIAPP_IDEMPOTENCY_HEADER]);
    await reply.send(
      await this.container.digitalOrderCancellation.cancel(
        call.context.scope,
        call.actor,
        call.context.customer.id,
        body,
        key,
      ),
    );
  }
}
