import { Body, Controller, Get, Inject, Param, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import {
  API_PREFIX,
  MINIAPP_APPEARANCE_IMAGE_TYPES,
  MINIAPP_APPEARANCE_ROUTES,
  PLATFORM_ERROR_CODES,
  botInstanceIdSchema,
  errors,
  miniAppImageSlotSchema,
  saveMiniAppAppearanceSchema,
} from '@nexa/contracts';
import { CONTAINER, type Container } from '../../container.js';
import { authenticateAdmin } from './authenticated-request.js';

@Controller(API_PREFIX)
export class AdminMiniAppAppearanceController {
  constructor(@Inject(CONTAINER) private readonly container: Container) {}

  @Get(MINIAPP_APPEARANCE_ROUTES.design)
  async view(@Req() request: FastifyRequest, @Param('botInstanceId') id: string) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.miniAppAppearance.view(scope, actor, botInstanceIdSchema.parse(id));
  }

  @Post(MINIAPP_APPEARANCE_ROUTES.design)
  async save(
    @Req() request: FastifyRequest,
    @Param('botInstanceId') id: string,
    @Body() body: unknown,
  ) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.miniAppAppearance.save(
      scope,
      actor,
      botInstanceIdSchema.parse(id),
      saveMiniAppAppearanceSchema.parse(body),
    );
  }

  @Get(MINIAPP_APPEARANCE_ROUTES.adminImage)
  async image(
    @Req() request: FastifyRequest,
    @Param('botInstanceId') id: string,
    @Param('slot') slot: string,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const image = await this.container.miniAppAppearance.imageForAdmin(
      scope,
      actor,
      botInstanceIdSchema.parse(id),
      miniAppImageSlotSchema.parse(slot),
    );
    if (image === null || !MINIAPP_APPEARANCE_IMAGE_TYPES.includes(image.mimeType)) {
      throw errors.notFound(PLATFORM_ERROR_CODES.TENANT_NOT_FOUND, 'Mini App image not found.');
    }
    await reply
      .header('Cache-Control', 'no-store')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Security-Policy', "default-src 'none'; sandbox")
      .type(image.mimeType)
      .send(Buffer.from(image.bytes));
  }
}
