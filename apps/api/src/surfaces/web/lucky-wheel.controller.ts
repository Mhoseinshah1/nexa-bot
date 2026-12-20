import { Body, Controller, Get, Inject, Post, Put, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { API_PREFIX, LUCKY_WHEEL_ROUTES } from '@nexa/contracts';
import { CONTAINER, type Container } from '../../container.js';
import { authenticateAdmin } from './authenticated-request.js';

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
}
