import { Controller, Get, Inject, Param, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import {
  MINIAPP_APPEARANCE_IMAGE_ROUTE,
  MINIAPP_APPEARANCE_IMAGE_TYPES,
  MINIAPP_ERROR_CODES,
  MINIAPP_PATH,
  VIRTUAL_SERVICES_FLAG,
  errors,
  miniAppImageDigestSchema,
  miniAppImageSlotSchema,
} from '@nexa/contracts';
import { CONTAINER, type Container } from '../../container.js';

/** Published shop artwork is served by its live bot, purpose and content digest. */
@Controller(MINIAPP_PATH)
export class MiniAppAppearanceAssetsController {
  constructor(@Inject(CONTAINER) private readonly container: Container) {}

  @Get(MINIAPP_APPEARANCE_IMAGE_ROUTE)
  async image(
    @Param('botInstanceId') id: string,
    @Param('slot') slot: string,
    @Param('digest') digest: string,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    const imageSlot = miniAppImageSlotSchema.parse(slot);
    const { bot, scope } = await this.container.miniApp.sessions.liveBot(
      id,
      'mini_app',
      imageSlot === 'digital' || imageSlot === 'digital-store'
        ? VIRTUAL_SERVICES_FLAG.key
        : undefined,
    );
    const image = await this.container.miniAppAppearance.publishedImage(
      scope,
      bot.id,
      imageSlot,
      miniAppImageDigestSchema.parse(digest),
    );
    if (image === null || !MINIAPP_APPEARANCE_IMAGE_TYPES.includes(image.mimeType)) {
      throw errors.notFound(MINIAPP_ERROR_CODES.MINIAPP_NOT_FOUND, 'Mini App image not found.');
    }
    await reply
      .header('Cache-Control', 'public, max-age=60')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Security-Policy', "default-src 'none'; sandbox")
      .type(image.mimeType)
      .send(Buffer.from(image.bytes));
  }
}
