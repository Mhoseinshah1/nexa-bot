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
  DIGITAL_MANUAL_FULFILLMENT_ROUTES,
  DIGITAL_SUPPLIER_ROUTES,
  SUPPLIER_REHEARSAL_ROUTE,
} from '@nexa/contracts';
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

  @Get(SUPPLIER_REHEARSAL_ROUTE)
  @Header('Cache-Control', 'no-store')
  async rehearsals(@Req() request: FastifyRequest, @Query() query: Record<string, unknown>) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.supplierRehearsal.list(scope, actor, singleValued(query));
  }

  @Post(SUPPLIER_REHEARSAL_ROUTE)
  @HttpCode(200)
  async rehearse(@Req() request: FastifyRequest, @Body() input: unknown) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.supplierRehearsal.command(scope, actor, input);
  }

  @Get(DIGITAL_SUPPLIER_ROUTES.catalog)
  @Header('Cache-Control', 'no-store')
  async supplierCatalog(@Req() request: FastifyRequest) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.supplierPurchases.catalog(scope, actor);
  }

  @Post(DIGITAL_SUPPLIER_ROUTES.catalog)
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async configureSupplier(@Req() request: FastifyRequest, @Body() input: unknown) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.supplierPurchases.configure(scope, actor, input);
  }

  @Get(DIGITAL_SUPPLIER_ROUTES.options)
  @Header('Cache-Control', 'no-store')
  async supplierOptions(@Req() request: FastifyRequest, @Param('stepId') stepId: string) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.supplierPurchases.options(scope, actor, stepId);
  }

  @Get(DIGITAL_SUPPLIER_ROUTES.report)
  @Header('Cache-Control', 'no-store')
  async supplierReport(@Req() request: FastifyRequest, @Query() query: Record<string, unknown>) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.supplierPurchases.report(scope, actor, singleValued(query));
  }

  @Get(DIGITAL_SUPPLIER_ROUTES.purchases)
  @Header('Cache-Control', 'no-store')
  async supplierPurchases(@Req() request: FastifyRequest, @Query() query: Record<string, unknown>) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.supplierPurchases.purchases(scope, actor, singleValued(query));
  }

  @Post(DIGITAL_SUPPLIER_ROUTES.simulate)
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async simulateSupplier(
    @Req() request: FastifyRequest,
    @Param('intentId') intentId: string,
    @Body() input: unknown,
  ) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.supplierPurchases.simulate(scope, actor, intentId, input);
  }

  @Post(DIGITAL_SUPPLIER_ROUTES.review)
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async reviewSupplier(
    @Req() request: FastifyRequest,
    @Param('intentId') intentId: string,
    @Body() input: unknown,
  ) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.supplierPurchases.review(scope, actor, intentId, input);
  }

  @Post(DIGITAL_SUPPLIER_ROUTES.reconcile)
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async reconcileSupplier(
    @Req() request: FastifyRequest,
    @Param('intentId') intentId: string,
    @Body() input: unknown,
  ) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.supplierPurchases.reconcile(scope, actor, intentId, input);
  }
}
