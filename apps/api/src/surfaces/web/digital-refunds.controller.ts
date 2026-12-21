import { Body, Controller, Get, Header, HttpCode, Inject, Param, Post, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { API_PREFIX, DIGITAL_PAYMENT_ROUTES } from '@nexa/contracts';
import { CONTAINER, type Container } from '../../container.js';
import { authenticateAdmin } from './authenticated-request.js';

@Controller(API_PREFIX)
export class DigitalRefundsController {
  constructor(@Inject(CONTAINER) private readonly container: Container) {}

  @Get(DIGITAL_PAYMENT_ROUTES.refundStatus)
  @Header('Cache-Control', 'no-store')
  async status(@Req() request: FastifyRequest, @Param('refundId') refundId: string) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.digitalRefundOperator.status(scope, actor, refundId);
  }

  @Post(DIGITAL_PAYMENT_ROUTES.refundPlan)
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async plan(@Req() request: FastifyRequest, @Body() input: unknown) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.digitalRefundOperator.plan(scope, actor, input);
  }

  @Post(DIGITAL_PAYMENT_ROUTES.refundDispatch)
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async dispatch(@Req() request: FastifyRequest, @Body() input: unknown) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.digitalRefundOperator.dispatch(scope, actor, input);
  }

  @Post(DIGITAL_PAYMENT_ROUTES.refundReconcile)
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async reconcile(@Req() request: FastifyRequest, @Body() input: unknown) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.digitalRefundOperator.reconcile(scope, actor, input);
  }
}
