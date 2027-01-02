import {
  Body,
  Controller,
  Get,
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
  emergencyGrantRequestSchema,
  errors,
  rickpanelActionSchema,
  rickpanelLinkSchema,
  rickpanelReplySchema,
  rickpanelSupportConfigCommandSchema,
  rickpanelTicketQuerySchema,
} from '@nexa/contracts';
import { z } from 'zod';
import { CONTAINER, type Container } from '../../container.js';
import { authenticateAdmin } from './authenticated-request.js';

const uuid = z.uuid();

/** RickPanel in the support workspace. Each permission is charged in the service. */
@Controller(`${API_PREFIX}/rickpanel-support`)
export class RickpanelSupportController {
  constructor(@Inject(CONTAINER) private readonly container: Container) {}

  private call(request: FastifyRequest) {
    return authenticateAdmin(this.container, request);
  }
  private id(raw: string): string {
    const parsed = uuid.safeParse(raw);
    if (!parsed.success) throw errors.notFound('rickpanel_support.not_found', 'Not found.');
    return parsed.data;
  }

  @Get('panels')
  async panels(@Req() request: FastifyRequest) {
    const { scope, actor } = await this.call(request);
    return { panels: await this.container.rickpanelDesk.configs(scope, actor) };
  }

  @Post('panels/:id')
  @HttpCode(204)
  async configure(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<void> {
    const { scope, actor } = await this.call(request);
    await this.container.rickpanelDesk.configure(
      scope,
      actor,
      this.id(id),
      rickpanelSupportConfigCommandSchema.parse(body),
    );
  }

  @Get('tickets')
  async tickets(@Req() request: FastifyRequest, @Query() query: unknown) {
    const { scope, actor } = await this.call(request);
    return this.container.rickpanelDesk.list(
      scope,
      actor,
      rickpanelTicketQuerySchema.parse(query ?? {}),
    );
  }

  @Get('tickets/:id')
  async ticket(@Req() request: FastifyRequest, @Param('id') id: string) {
    const { scope, actor } = await this.call(request);
    return this.container.rickpanelDesk.detail(scope, actor, this.id(id));
  }

  @Post('tickets/:id/reply')
  @HttpCode(204)
  async reply(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<void> {
    const { scope, actor } = await this.call(request);
    await this.container.rickpanelDesk.reply(
      scope,
      actor,
      this.id(id),
      rickpanelReplySchema.parse(body),
    );
  }

  @Post('tickets/:id/draft')
  @HttpCode(202)
  async draft(@Req() request: FastifyRequest, @Param('id') id: string) {
    const { scope, actor } = await this.call(request);
    await this.container.rickpanelDrafts.request(scope, actor, this.id(id));
    return { accepted: true };
  }

  @Post('tickets/:id/action')
  @HttpCode(204)
  async action(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<void> {
    const { scope, actor } = await this.call(request);
    const { action, idempotencyKey } = rickpanelActionSchema.parse(body);
    await this.container.rickpanelDesk.action(scope, actor, this.id(id), action, idempotencyKey);
  }

  @Post('tickets/:id/link')
  @HttpCode(204)
  async link(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<void> {
    const { scope, actor } = await this.call(request);
    const { serviceId } = rickpanelLinkSchema.parse(body);
    await this.container.rickpanelDesk.link(scope, actor, this.id(id), serviceId);
  }

  /** Always a download. Nothing a customer uploaded is rendered by this origin. */
  @Get('tickets/:id/attachments/:file')
  async attachment(
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) response: FastifyReply,
    @Param('id') id: string,
    @Param('file') file: string,
  ): Promise<Buffer> {
    const { scope, actor } = await this.call(request);
    const attachment = z.coerce.number().int().positive().safeParse(file);
    if (!attachment.success) throw errors.notFound('rickpanel_support.not_found', 'Not found.');
    const found = await this.container.rickpanelDesk.attachment(
      scope,
      actor,
      this.id(id),
      attachment.data,
    );
    void response
      .header('content-type', 'application/octet-stream')
      .header('x-content-type-options', 'nosniff')
      .header('content-security-policy', "default-src 'none'; sandbox")
      .header('cache-control', 'private, no-store')
      .header(
        'content-disposition',
        `attachment; filename*=UTF-8''${encodeURIComponent(found.filename)}`,
      );
    return Buffer.from(found.bytes);
  }

  @Post('services/:id/emergency')
  @HttpCode(200)
  async emergency(@Req() request: FastifyRequest, @Param('id') id: string, @Body() body: unknown) {
    const { scope, actor } = await this.call(request);
    emergencyGrantRequestSchema.parse(body);
    return this.container.emergencyRecharge.byStaff(scope, actor, this.id(id));
  }
}
