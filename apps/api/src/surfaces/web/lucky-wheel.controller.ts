import { Body, Controller, Get, HttpCode, Inject, Post, Put, Query, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { API_PREFIX, LUCKY_WHEEL_ROUTES, type LuckyWheelTestResult } from '@nexa/contracts';
import { CONTAINER, type Container } from '../../container.js';
import { testedCustomerText } from '../telegram/runtime/lucky-wheel-test-text.js';
import { authenticateAdmin } from './authenticated-request.js';
import { singleValued } from './query.js';

@Controller(API_PREFIX)
export class LuckyWheelController {
  constructor(@Inject(CONTAINER) private readonly container: Container) {}

  @Get(LUCKY_WHEEL_ROUTES.config)
  async read(@Req() request: FastifyRequest) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.luckyWheelAdmin.read(scope, actor);
  }

  @Put(LUCKY_WHEEL_ROUTES.config)
  async update(@Req() request: FastifyRequest, @Body() body: unknown) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.luckyWheelAdmin.update(scope, actor, body);
  }

  @Post(LUCKY_WHEEL_ROUTES.publish)
  async publish(@Req() request: FastifyRequest, @Body() body: unknown) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.luckyWheelAdmin.publish(scope, actor, body);
  }

  @Get(LUCKY_WHEEL_ROUTES.economics)
  async economics(@Req() request: FastifyRequest) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.luckyWheelEconomics.report(scope, actor);
  }

  @Post(LUCKY_WHEEL_ROUTES.test)
  @HttpCode(200)
  async test(@Req() request: FastifyRequest, @Body() body: unknown): Promise<LuckyWheelTestResult> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const { award, ...result } = await this.container.luckyWheelTest.run(scope, actor, body);
    const copy = this.container.luckyWheelCopy(scope);
    const customerText = await testedCustomerText(copy, award, this.container.clock.now());
    return { ...result, customerText };
  }

  @Get(LUCKY_WHEEL_ROUTES.attention)
  async attention(@Req() request: FastifyRequest, @Query() query: Record<string, unknown>) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.luckyWheelAttention.list(scope, actor, singleValued(query));
  }

  @Post(LUCKY_WHEEL_ROUTES.attentionRetry)
  @HttpCode(200)
  async retry(@Req() request: FastifyRequest, @Body() body: unknown) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.luckyWheelAttention.retry(scope, actor, body);
  }

  @Post(LUCKY_WHEEL_ROUTES.attentionResolve)
  @HttpCode(200)
  async resolve(@Req() request: FastifyRequest, @Body() body: unknown) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.luckyWheelAttention.resolve(scope, actor, body);
  }
}
