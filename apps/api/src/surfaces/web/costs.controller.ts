import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { API_PREFIX, COST_ROUTES } from '@nexa/contracts';
import { CONTAINER, type Container } from '../../container.js';
import { authenticateAdmin } from './authenticated-request.js';
import { singleValued } from './query.js';

const orderIdSchema = z.uuid();

/** W12, first part. Owner only, charged by `CostService` before it reads anything. */
@Controller(API_PREFIX)
export class CostsController {
  constructor(@Inject(CONTAINER) private readonly container: Container) {}

  @Get(COST_ROUTES.estimateHistory)
  async estimateHistory(@Req() request: FastifyRequest) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.costs.estimateHistory(scope, actor);
  }

  @Post(COST_ROUTES.previewEstimates)
  @HttpCode(200)
  async previewEstimates(@Req() request: FastifyRequest, @Body() body: unknown) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.costs.previewEstimates(scope, actor, body);
  }
  @Post(COST_ROUTES.applyEstimates)
  @HttpCode(200)
  async applyEstimates(@Req() request: FastifyRequest, @Body() body: unknown) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.costs.applyEstimates(scope, actor, body);
  }

  @Get(COST_ROUTES.rules)
  async rules(@Req() request: FastifyRequest, @Query() query: Record<string, unknown>) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.costs.rules(scope, actor, singleValued(query));
  }

  @Post(COST_ROUTES.rules)
  @HttpCode(200)
  async recordRule(@Req() request: FastifyRequest, @Body() body: unknown) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.costs.recordRule(scope, actor, body);
  }

  @Get(COST_ROUTES.order)
  async order(@Req() request: FastifyRequest, @Param('orderId') orderId: string) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.costs.order(scope, actor, orderIdSchema.parse(orderId));
  }

  @Post(COST_ROUTES.observations)
  @HttpCode(200)
  async observe(
    @Req() request: FastifyRequest,
    @Param('orderId') orderId: string,
    @Body() body: unknown,
  ) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.costs.observe(scope, actor, orderIdSchema.parse(orderId), body);
  }
}
