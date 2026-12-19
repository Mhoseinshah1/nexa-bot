import { Body, Controller, Get, Inject, Post, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { API_PREFIX, DIGITAL_INVENTORY_PATH } from '@nexa/contracts';
import { CONTAINER, type Container } from '../../container.js';
import { authenticateAdmin } from './authenticated-request.js';

@Controller(`${API_PREFIX}${DIGITAL_INVENTORY_PATH}`)
export class DigitalInventoryController {
  constructor(@Inject(CONTAINER) private readonly container: Container) {}

  @Get()
  async list(@Req() request: FastifyRequest) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return { variants: await this.container.digitalInventory.list(scope, actor) };
  }

  @Post('preview')
  async preview(@Req() request: FastifyRequest, @Body() body: unknown) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.digitalInventory.preview(scope, actor, body);
  }

  @Post('confirm')
  async confirm(@Req() request: FastifyRequest, @Body() body: unknown) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.digitalInventory.confirm(scope, actor, body);
  }
}
