import { Controller, Get, Inject, Param, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import {
  MINIAPP_APPEARANCE_IMAGE_ROUTE,
  CATALOG_ASSET_ROUTE,
  artShopSchema,
  MINIAPP_APPEARANCE_IMAGE_TYPES,
  MINIAPP_ERROR_CODES,
  MINIAPP_PATH,
  VIRTUAL_SERVICES_FLAG,
  errors,
  miniAppImageDigestSchema,
  miniAppImageSlotSchema,
} from '@nexa/contracts';
import { CONTAINER, type Container } from '../../container.js';

function matchesValidator(reply: FastifyReply, digest: string): boolean {
  const value = reply.request.headers['if-none-match'];
  if (!value) return false;
  const tag = `"${digest}"`;
  return (
    value.trim() === '*' ||
    value.split(',').some((item) => {
      const candidate = item.trim();
      return candidate === tag || candidate === 'W/' + tag;
    })
  );
}

// Call only after checking the live bot, scope, visibility and current digest.
function artworkHeaders(reply: FastifyReply, digest: string) {
  reply
    .header('Cache-Control', 'private, no-cache, must-revalidate')
    .header('ETag', `"${digest}"`)
    .header('X-Content-Type-Options', 'nosniff')
    .header('Content-Security-Policy', "default-src 'none'; sandbox");
}

/** Published shop artwork is served by its live bot, purpose and content digest. */
@Controller(MINIAPP_PATH)
export class MiniAppAppearanceAssetsController {
  constructor(@Inject(CONTAINER) private readonly container: Container) {}

  @Get(CATALOG_ASSET_ROUTE)
  async catalogImage(
    @Param('botInstanceId') id: string,
    @Param('shop') kind: string,
    @Param('digest') digest: string,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    const shop = artShopSchema.parse(kind);
    const { bot, scope } = await this.container.miniApp.sessions.liveBot(
      id,
      'mini_app',
      shop === 'digital' ? VIRTUAL_SERVICES_FLAG.key : undefined,
    );
    const bytes = await this.container.miniAppAppearance.catalogImage(
      scope,
      bot.id,
      shop,
      miniAppImageDigestSchema.parse(digest),
      matchesValidator(reply, digest),
    );
    if (!bytes)
      throw errors.notFound(MINIAPP_ERROR_CODES.MINIAPP_NOT_FOUND, 'Catalogue image not found.');
    artworkHeaders(reply, digest);
    if (bytes === 'NOT_MODIFIED') await reply.code(304).send();
    else await reply.type('image/png').send(bytes);
  }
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
    artworkHeaders(reply, digest);
    if (matchesValidator(reply, digest)) await reply.code(304).send();
    else await reply.type(image.mimeType).send(Buffer.from(image.bytes));
  }
}
