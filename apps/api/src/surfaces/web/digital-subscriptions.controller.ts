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
  Res,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import {
  API_PREFIX,
  DIGITAL_SUBSCRIPTION_ROUTES,
  digitalAdminOrderIdSchema,
} from '@nexa/contracts';
import { CONTAINER, type Container } from '../../container.js';
import {
  csvCell,
  csvLine,
  UTF8_BOM,
} from '../../modules/platform/data-export/infrastructure/csv.js';
import { authenticateAdmin } from './authenticated-request.js';
import { singleValued } from './query.js';

@Controller(API_PREFIX)
export class DigitalSubscriptionsController {
  constructor(@Inject(CONTAINER) private readonly container: Container) {}

  @Get(DIGITAL_SUBSCRIPTION_ROUTES.list)
  @Header('Cache-Control', 'no-store')
  async list(@Req() request: FastifyRequest, @Query() query: Record<string, unknown>) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.digitalSubscriptions.list(scope, actor, singleValued(query));
  }

  @Get(DIGITAL_SUBSCRIPTION_ROUTES.export)
  async export(
    @Req() request: FastifyRequest,
    @Query() query: Record<string, unknown>,
    @Res() reply: FastifyReply,
  ) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const items = await this.container.digitalSubscriptions.exportRows(
      scope,
      actor,
      singleValued(query),
    );
    const rows = [
      [
        'سفارش',
        'مشتری',
        'محصول',
        'نوع',
        'تعداد',
        'مدت (روز)',
        'تحویل',
        'شروع',
        'پایان',
        'وضعیت',
        'یادآوری',
      ],
      ...items.map((one) => [
        one.orderCode ?? '',
        one.customer?.name ?? '',
        one.productTitle,
        one.variantTitle,
        String(one.quantity),
        String(one.durationDays),
        one.deliveredAt,
        one.startsAt ?? '',
        one.endsAt ?? '',
        one.state,
        one.reminders ? '1' : '0',
      ]),
    ];
    await reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', 'attachment; filename="digital-subscriptions.csv"')
      .header('cache-control', 'no-store')
      .header('x-content-type-options', 'nosniff')
      .send(
        UTF8_BOM + rows.map((row) => csvLine(row.map((cell) => csvCell('text', cell)))).join(''),
      );
  }

  @Get(DIGITAL_SUBSCRIPTION_ROUTES.detail)
  @Header('Cache-Control', 'no-store')
  async detail(@Req() request: FastifyRequest, @Param('orderId') orderId: string) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.digitalSubscriptions.detail(
      scope,
      actor,
      digitalAdminOrderIdSchema.parse(orderId),
    );
  }

  @Post(DIGITAL_SUBSCRIPTION_ROUTES.activate)
  @HttpCode(200)
  async activate(@Req() request: FastifyRequest, @Body() input: unknown) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.digitalSubscriptions.activate(scope, actor, input);
  }

  @Post(DIGITAL_SUBSCRIPTION_ROUTES.correct)
  @HttpCode(200)
  async correct(@Req() request: FastifyRequest, @Body() input: unknown) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.digitalSubscriptions.correctEnd(scope, actor, input);
  }

  @Post(DIGITAL_SUBSCRIPTION_ROUTES.reminders)
  @HttpCode(200)
  async reminders(@Req() request: FastifyRequest, @Body() input: unknown) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.digitalSubscriptions.setReminders(scope, actor, input);
  }
}
