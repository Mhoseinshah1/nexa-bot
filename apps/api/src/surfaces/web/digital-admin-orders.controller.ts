import { Controller, Get, Inject, Param, Query, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import {
  API_PREFIX,
  DIGITAL_ADMIN_ORDER_ROUTES,
  DIGITAL_ORDER_SUMMARY_HEADER,
  digitalAdminOrderPageQuerySchema,
  type DigitalAdminOrderPage,
} from '@nexa/contracts';
import { CONTAINER, type Container } from '../../container.js';
import { authenticateAdmin } from './authenticated-request.js';
import { decodeKeysetCursor, encodeKeysetCursor } from './keyset-cursor.js';
import { singleValued } from './query.js';

@Controller(`${API_PREFIX}`)
export class DigitalAdminOrdersController {
  constructor(@Inject(CONTAINER) private readonly container: Container) {}

  @Get(DIGITAL_ADMIN_ORDER_ROUTES.list)
  async list(
    @Req() request: FastifyRequest,
    @Query() query: Record<string, unknown>,
  ): Promise<DigitalAdminOrderPage> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const {
      cursor: rawCursor,
      limit,
      ...filters
    } = digitalAdminOrderPageQuerySchema.parse(singleValued(query));
    const cursor = rawCursor === undefined ? null : decodeKeysetCursor(rawCursor);
    const result = await this.container.digitalAdminOrders.list(
      scope,
      actor,
      limit,
      cursor,
      filters,
      request.headers[DIGITAL_ORDER_SUMMARY_HEADER] === '1',
    );
    return {
      businessDomain: 'DIGITAL',
      items: result.items,
      nextCursor: result.next === null ? null : encodeKeysetCursor(result.next),
      totals: result.totals,
    };
  }

  @Get(DIGITAL_ADMIN_ORDER_ROUTES.detail)
  async detail(@Req() request: FastifyRequest, @Param('id') id: string) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.digitalAdminOrders.detail(scope, actor, id);
  }
}
