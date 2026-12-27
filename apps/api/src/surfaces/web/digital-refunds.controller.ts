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
import {
  API_PREFIX,
  DIGITAL_PAYMENT_ROUTES,
  DIGITAL_REFUND_REQUEST_ROUTES,
  digitalAdminOrderIdSchema,
} from '@nexa/contracts';
import { CONTAINER, type Container } from '../../container.js';
import { authenticateAdmin } from './authenticated-request.js';
import { singleValued } from './query.js';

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

  @Get(DIGITAL_REFUND_REQUEST_ROUTES.list)
  @Header('Cache-Control', 'no-store')
  async requests(@Req() request: FastifyRequest, @Query() query: Record<string, unknown>) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.digitalRefundDesk.list(scope, actor, singleValued(query));
  }

  @Post(DIGITAL_REFUND_REQUEST_ROUTES.decide)
  @HttpCode(200)
  async decide(@Req() request: FastifyRequest, @Body() input: unknown) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.digitalRefundDesk.decide(scope, actor, input);
  }

  @Get(DIGITAL_REFUND_REQUEST_ROUTES.order)
  @Header('Cache-Control', 'no-store')
  async orderRefund(@Req() request: FastifyRequest, @Param('id') id: string) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.digitalRefundDesk.orderRefund(
      scope,
      actor,
      digitalAdminOrderIdSchema.parse(id),
    );
  }

  @Post(DIGITAL_REFUND_REQUEST_ROUTES.compensateStars)
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async compensateStars(@Req() request: FastifyRequest, @Body() input: unknown) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.digitalRefundDesk.compensateStars(scope, actor, input);
  }

  @Post(DIGITAL_REFUND_REQUEST_ROUTES.record)
  @HttpCode(200)
  async recordRefund(@Req() request: FastifyRequest, @Body() input: unknown) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.digitalRefundDesk.recordRefund(scope, actor, input);
  }
}
