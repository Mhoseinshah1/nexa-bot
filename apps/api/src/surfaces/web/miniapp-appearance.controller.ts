import { Body, Controller, Get, Inject, Param, Post, Query, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import {
  API_PREFIX,
  CATALOG_ART_ROUTE,
  artShopSchema,
  miniAppImageDigestSchema,
  saveCatalogArtSchema,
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

  @Get(CATALOG_ART_ROUTE)
  async catalog(
    @Req() request: FastifyRequest,
    @Param('botInstanceId') id: string,
    @Param('shop') shop: string,
    @Query('preview') preview?: string,
  ) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.miniAppAppearance.catalog(
      scope,
      actor,
      botInstanceIdSchema.parse(id),
      artShopSchema.parse(shop),
      preview === '1',
    );
  }
  @Get(CATALOG_ART_ROUTE + '/:digest')
  async catalogImage(
    @Req() request: FastifyRequest,
    @Param('botInstanceId') id: string,
    @Param('shop') shop: string,
    @Param('digest') digest: string,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const bytes = await this.container.miniAppAppearance.adminCatalogImage(
      scope,
      actor,
      botInstanceIdSchema.parse(id),
      artShopSchema.parse(shop),
      miniAppImageDigestSchema.parse(digest),
    );
    if (!bytes)
      throw errors.notFound(PLATFORM_ERROR_CODES.TENANT_NOT_FOUND, 'Catalogue image not found.');
    await reply
      .header('Cache-Control', 'no-store')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Security-Policy', "default-src 'none'; sandbox")
      .type('image/png')
      .send(bytes);
  }

  @Post(CATALOG_ART_ROUTE)
  async saveCatalog(
    @Req() request: FastifyRequest,
    @Param('botInstanceId') id: string,
    @Param('shop') shop: string,
    @Body() body: unknown,
  ) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.miniAppAppearance.saveCatalog(
      scope,
      actor,
      botInstanceIdSchema.parse(id),
      artShopSchema.parse(shop),
      saveCatalogArtSchema.parse(body),
    );
  }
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
