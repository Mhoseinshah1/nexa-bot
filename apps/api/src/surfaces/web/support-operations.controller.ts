import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import {
  API_PREFIX,
  PLATFORM_ERROR_CODES,
  SUPPORT_THREAD_CHANNELS,
  aliasCreateSchema,
  errors,
  followupApproveSchema,
  followupPreviewRequestSchema,
  incidentReviewSchema,
  linkCustomerSchema,
  opsReportQuerySchema,
  opsSimulationSchema,
  opsTurnRequestSchema,
  versionedActionSchema,
} from '@nexa/contracts';
import { z } from 'zod';
import { CONTAINER, type Container } from '../../container.js';
import { authenticateAdmin } from './authenticated-request.js';

const uuid = z.uuid();
const none = () => errors.notFound('support_ops.not_found', 'Not found.');

/**
 * Support operations over HTTP. The store comes from the session and is compared with the one
 * the page was showing; every permission is charged in the service that does the work.
 */
@Controller(`${API_PREFIX}/support/operations`)
export class SupportOperationsController {
  constructor(@Inject(CONTAINER) private readonly container: Container) {}

  private async call(request: FastifyRequest) {
    return authenticateAdmin(this.container, request);
  }
  private id(raw: string): string {
    const parsed = uuid.safeParse(raw);
    if (!parsed.success) throw none();
    return parsed.data;
  }

  @Get()
  async overview(@Req() request: FastifyRequest) {
    const { scope, actor } = await this.call(request);
    return this.container.operationsAssistant.overview(scope, actor);
  }

  @Post('turn')
  @HttpCode(200)
  async turn(@Req() request: FastifyRequest, @Body() body: unknown) {
    const { scope, actor } = await this.call(request);
    const command = opsTurnRequestSchema.parse(body);
    if (command.tenantId !== scope.tenantId)
      throw errors.permissionDenied(
        PLATFORM_ERROR_CODES.PERMISSION_DENIED,
        'Store selection changed.',
      );
    return this.container.operationsAssistant.turn(scope, actor, command.turn);
  }

  /** What an administrator's own sentence came to, once the assistant process has read it. */
  @Get('requests/:id')
  async request(@Req() request: FastifyRequest, @Param('id') id: string) {
    const { scope, actor } = await this.call(request);
    if (actor.id === null) throw none();
    const result = await this.container.adminInterpretations.result(
      scope,
      { adminId: actor.id, channel: 'WEB' },
      this.id(id),
    );
    if (result === null) throw none();
    return result;
  }

  @Get('instructions')
  async instructions(@Req() request: FastifyRequest) {
    const { scope, actor } = await this.call(request);
    return { instructions: await this.container.operationsAssistant.rules(scope, actor) };
  }

  @Post('instructions/:id/withdraw')
  @HttpCode(204)
  async withdraw(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<void> {
    const { scope, actor } = await this.call(request);
    const { expectedVersion } = versionedActionSchema.parse(body);
    await this.container.operationsAssistant.withdraw(scope, actor, this.id(id), expectedVersion);
  }

  @Get('aliases')
  async aliases(@Req() request: FastifyRequest) {
    const { scope, actor } = await this.call(request);
    return this.container.operationsAssistant.names(scope, actor);
  }

  @Post('aliases')
  @HttpCode(204)
  async saveAlias(@Req() request: FastifyRequest, @Body() body: unknown): Promise<void> {
    const { scope, actor } = await this.call(request);
    const command = aliasCreateSchema.parse(body);
    await this.container.operationsAssistant.saveAlias(scope, actor, command.name, command.targets);
  }

  @Post('aliases/:id/remove')
  @HttpCode(204)
  async removeAlias(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<void> {
    const { scope, actor } = await this.call(request);
    const { expectedVersion } = versionedActionSchema.parse(body);
    await this.container.operationsAssistant.removeAlias(
      scope,
      actor,
      this.id(id),
      expectedVersion,
    );
  }

  @Post('incidents/:id/review')
  @HttpCode(200)
  async review(@Req() request: FastifyRequest, @Param('id') id: string, @Body() body: unknown) {
    const { scope, actor } = await this.call(request);
    const command = incidentReviewSchema.parse(body);
    return {
      text: await this.container.incidentReminders.review(scope, actor, this.id(id), command),
    };
  }

  @Get('incidents/:id/affected')
  async affected(@Req() request: FastifyRequest, @Param('id') id: string) {
    const { scope, actor } = await this.call(request);
    return this.container.incidentFollowups.affected(scope, actor, this.id(id));
  }

  @Post('incidents/:id/affected/link')
  @HttpCode(204)
  async link(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<void> {
    const { scope, actor } = await this.call(request);
    await this.container.incidentFollowups.link(
      scope,
      actor,
      this.id(id),
      linkCustomerSchema.parse(body),
    );
  }

  @Post('incidents/:id/followup/preview')
  @HttpCode(200)
  async preview(@Req() request: FastifyRequest, @Param('id') id: string, @Body() body: unknown) {
    const { scope, actor } = await this.call(request);
    const { text } = followupPreviewRequestSchema.parse(body ?? {});
    return this.container.incidentFollowups.preview(scope, actor, this.id(id), text ?? null);
  }

  @Get('followups/:id')
  async followup(@Req() request: FastifyRequest, @Param('id') id: string) {
    const { scope, actor } = await this.call(request);
    return this.container.incidentFollowups.get(scope, actor, this.id(id));
  }

  @Post('followups/:id/approve')
  @HttpCode(200)
  async approve(@Req() request: FastifyRequest, @Param('id') id: string, @Body() body: unknown) {
    const { scope, actor } = await this.call(request);
    const command = followupApproveSchema.parse(body);
    const { view, needsCount } = await this.container.incidentFollowups.approve(
      scope,
      actor,
      this.id(id),
      command,
    );
    // The Web Admin consumes the same view as preview, progress and cancellation.
    // Keep a count challenge even if the threshold changed again while reading the view.
    return needsCount && view.state === 'PREVIEW' ? { ...view, secondCount: true } : view;
  }

  @Post('followups/:id/cancel')
  @HttpCode(200)
  async cancel(@Req() request: FastifyRequest, @Param('id') id: string) {
    const { scope, actor } = await this.call(request);
    return this.container.incidentFollowups.cancel(scope, actor, this.id(id));
  }

  @Get('report')
  async report(@Req() request: FastifyRequest, @Query() query: unknown) {
    const { scope, actor } = await this.call(request);
    const { days } = opsReportQuerySchema.parse(query ?? {});
    return this.container.supportOpsInsights.report(scope, actor, days);
  }

  @Get('why/:channel/:thread')
  async why(
    @Req() request: FastifyRequest,
    @Param('channel') channel: string,
    @Param('thread') thread: string,
  ) {
    const { scope, actor } = await this.call(request);
    const parsed = z.enum(SUPPORT_THREAD_CHANNELS).safeParse(channel);
    if (!parsed.success) throw none();
    return this.container.supportOpsInsights.why(scope, actor, parsed.data, this.id(thread));
  }

  @Post('simulate')
  @HttpCode(200)
  async simulate(@Req() request: FastifyRequest, @Body() body: unknown) {
    const { scope, actor } = await this.call(request);
    await this.container.guard.check(scope, actor, 'support_ai.configure');
    return this.container.replySimulator.run(scope, opsSimulationSchema.parse(body));
  }
}
