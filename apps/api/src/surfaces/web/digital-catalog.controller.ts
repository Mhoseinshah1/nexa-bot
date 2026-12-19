import { Body, Controller, Get, Inject, Param, Post, Query, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { API_PREFIX, DIGITAL_CATALOG_ROUTES } from '@nexa/contracts';
import { CONTAINER, type Container } from '../../container.js';
import { authenticateAdmin } from './authenticated-request.js';

@Controller(API_PREFIX)
export class DigitalCatalogController {
  constructor(@Inject(CONTAINER) private readonly container: Container) {}

  @Get(DIGITAL_CATALOG_ROUTES.list)
  async page(
    @Req() request: FastifyRequest,
    @Param('resource') resource: string,
    @Query() query: unknown,
  ) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.digitalCatalog.page(scope, actor, resource, query);
  }

  @Post(DIGITAL_CATALOG_ROUTES.mutate)
  async mutate(@Req() request: FastifyRequest, @Body() body: unknown) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.digitalCatalog.mutate(scope, actor, body);
  }
}
