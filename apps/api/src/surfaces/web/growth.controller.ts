import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { API_PREFIX, GROWTH_ROUTES } from '@nexa/contracts';
import { CONTAINER, type Container } from '../../container.js';
import { authenticateAdmin } from './authenticated-request.js';
import { singleValued } from './query.js';

const linkIdSchema = z.uuid();

/** W09, W10, W11. Owner only, charged by `GrowthService` before it reads anything. */
@Controller(API_PREFIX)
export class GrowthController {
  constructor(@Inject(CONTAINER) private readonly container: Container) {}

  @Get(GROWTH_ROUTES.settings)
  async settings(@Req() request: FastifyRequest) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.growth.settings(scope, actor);
  }

  @Post(GROWTH_ROUTES.settings)
  @HttpCode(200)
  async saveSettings(@Req() request: FastifyRequest, @Body() body: unknown) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.growth.saveSettings(scope, actor, body);
  }

  @Get(GROWTH_ROUTES.report)
  async report(@Req() request: FastifyRequest, @Query() query: Record<string, unknown>) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.growth.report(scope, actor, singleValued(query));
  }

  @Get(GROWTH_ROUTES.links)
  async links(@Req() request: FastifyRequest) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.growth.links(scope, actor);
  }

  @Post(GROWTH_ROUTES.links)
  @HttpCode(200)
  async createLink(@Req() request: FastifyRequest, @Body() body: unknown) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.growth.createLink(scope, actor, body);
  }

  @Post(GROWTH_ROUTES.link)
  @HttpCode(200)
  async setLink(
    @Req() request: FastifyRequest,
    @Param('linkId') linkId: string,
    @Body() body: unknown,
  ) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.growth.setLink(scope, actor, linkIdSchema.parse(linkId), body);
  }
}
