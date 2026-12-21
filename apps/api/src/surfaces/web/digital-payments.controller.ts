import { Body, Controller, Get, HttpCode, Inject, Post, Query, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import {
  API_PREFIX,
  DIGITAL_PAYMENT_ROUTES,
  digitalChannelQuerySchema,
  digitalFinancialPageQuerySchema,
} from '@nexa/contracts';
import { CONTAINER, type Container } from '../../container.js';
import { authenticateAdmin } from './authenticated-request.js';
import { singleValued } from './query.js';

@Controller(`${API_PREFIX}`)
export class DigitalPaymentsController {
  constructor(@Inject(CONTAINER) private readonly container: Container) {}

  @Get(DIGITAL_PAYMENT_ROUTES.settings)
  async settings(@Req() request: FastifyRequest, @Query() query: Record<string, unknown>) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const { channel } = digitalChannelQuerySchema.parse(singleValued(query));
    return this.container.digitalPayments.listSettings(scope, actor, channel);
  }

  @Post(DIGITAL_PAYMENT_ROUTES.settings)
  @HttpCode(200)
  async configure(@Req() request: FastifyRequest, @Body() body: unknown) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.digitalPayments.configure(scope, actor, body);
  }

  @Get(DIGITAL_PAYMENT_ROUTES.payments)
  async payments(@Req() request: FastifyRequest, @Query() query: Record<string, unknown>) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const page = digitalFinancialPageQuerySchema.parse(singleValued(query));
    return this.container.digitalPayments.payments(scope, actor, page);
  }

  @Post(DIGITAL_PAYMENT_ROUTES.closeUncertain)
  @HttpCode(200)
  async closeUncertain(@Req() request: FastifyRequest, @Body() body: unknown) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.digitalCheckoutReview.close(scope, actor, body);
  }

  @Get(DIGITAL_PAYMENT_ROUTES.receipts)
  async receipts(@Req() request: FastifyRequest, @Query() query: Record<string, unknown>) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const page = digitalFinancialPageQuerySchema.parse(singleValued(query));
    return this.container.digitalPayments.receipts(scope, actor, page);
  }
}
