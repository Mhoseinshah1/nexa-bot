import { Body, Controller, Get, HttpCode, Inject, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { API_PREFIX, WELCOME_MESSAGE_ROUTES } from '@nexa/contracts';
import { CONTAINER, type Container } from '../../container.js';
import { authenticateAdmin } from './authenticated-request.js';

/** The `/start` message. `settings.view` to read, `settings.edit` to test; the service charges. */
@Controller(API_PREFIX)
export class WelcomeMessageController {
  constructor(@Inject(CONTAINER) private readonly container: Container) {}

  @Get(WELCOME_MESSAGE_ROUTES.state)
  async state(@Req() request: FastifyRequest) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.welcomeMessage.state(scope, actor);
  }

  @Get(WELCOME_MESSAGE_ROUTES.image)
  async image(@Req() request: FastifyRequest, @Res() reply: FastifyReply): Promise<void> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const found = await this.container.welcomeMessage.image(scope, actor);
    await reply
      .header('Content-Type', found.mimeType)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Cache-Control', 'private, no-store')
      .send(Buffer.from(found.bytes));
  }

  @Post(WELCOME_MESSAGE_ROUTES.test)
  @HttpCode(200)
  async test(@Req() request: FastifyRequest, @Body() body: unknown) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.welcomeMessage.test(scope, actor, body);
  }
}
