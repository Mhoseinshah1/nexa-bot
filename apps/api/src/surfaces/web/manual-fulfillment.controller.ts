import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { API_PREFIX, DIGITAL_MANUAL_FULFILLMENT_ROUTES } from '@nexa/contracts';
import { CONTAINER, type Container } from '../../container.js';
import { authenticateAdmin } from './authenticated-request.js';
import { singleValued } from './query.js';

@Controller(API_PREFIX)
export class ManualFulfillmentController {
  constructor(@Inject(CONTAINER) private readonly container: Container) {}

  @Get(DIGITAL_MANUAL_FULFILLMENT_ROUTES.list)
  @Header('Cache-Control', 'no-store')
  async list(@Req() request: FastifyRequest, @Query() query: Record<string, unknown>) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.manualFulfillment.list(scope, actor, singleValued(query));
  }

  @Get(DIGITAL_MANUAL_FULFILLMENT_ROUTES.detail)
  @Header('Cache-Control', 'no-store')
  async detail(@Req() request: FastifyRequest, @Param('stepId') stepId: string) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.manualFulfillment.detail(scope, actor, stepId);
  }

  @Post(DIGITAL_MANUAL_FULFILLMENT_ROUTES.command)
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async command(
    @Req() request: FastifyRequest,
    @Param('stepId') stepId: string,
    @Body() input: unknown,
  ) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.manualFulfillment.command(scope, actor, stepId, input);
  }
}
