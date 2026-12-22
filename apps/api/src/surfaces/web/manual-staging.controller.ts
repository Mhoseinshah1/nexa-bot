import { Body, Controller, Get, Header, HttpCode, Inject, Param, Post, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { API_PREFIX, DIGITAL_MANUAL_STAGING_ROUTES } from '@nexa/contracts';
import { CONTAINER, type Container } from '../../container.js';
import { authenticateAdmin } from './authenticated-request.js';

@Controller(API_PREFIX)
export class ManualStagingController {
  constructor(@Inject(CONTAINER) private readonly container: Container) {}

  @Get(DIGITAL_MANUAL_STAGING_ROUTES.status)
  @Header('Cache-Control', 'no-store')
  async status(@Req() request: FastifyRequest, @Param('stepId') stepId: string) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.manualStaging.status(scope, actor, stepId);
  }

  @Post(DIGITAL_MANUAL_STAGING_ROUTES.command)
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async command(
    @Req() request: FastifyRequest,
    @Param('stepId') stepId: string,
    @Body() input: unknown,
  ) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.manualStaging.command(scope, actor, stepId, input);
  }
}
