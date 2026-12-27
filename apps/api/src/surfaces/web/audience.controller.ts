import { Body, Controller, Get, Inject, Post, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import {
  API_PREFIX,
  audiencePreviewRequestSchema,
  type AudienceOptionsResponse,
  type AudiencePreviewResponse,
} from '@nexa/contracts';
import { CONTAINER, type Container } from '../../container.js';
import { authenticateAdmin } from './authenticated-request.js';

/**
 * The shared audience over HTTP (round N, `docs/round-n-broadcast-audit.md` §3).
 *
 * Authentication here, authorization in `AudienceService`: the preview needs `users.view` (a
 * count and a sample of customers is reading customers); the options — names of tiers,
 * products and panels — are readable on `users.view` or any action an audience is built for
 * (`AUDIENCE_OPTIONS_PERMISSIONS`). The preview is a POST because a definition is a
 * structured body, and it writes nothing — which is also why it takes no idempotency key.
 * The Origin check still applies: a cross-site form must not be able to make an operator's
 * browser enumerate the customer base.
 */
@Controller(`${API_PREFIX}/audience`)
export class AudienceController {
  constructor(@Inject(CONTAINER) private readonly container: Container) {}

  @Post('preview')
  async preview(
    @Req() request: FastifyRequest,
    @Body() body: unknown,
  ): Promise<AudiencePreviewResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const command = audiencePreviewRequestSchema.parse(body ?? {});
    return { preview: await this.container.audience.preview(scope, actor, command.definition) };
  }

  @Get('options')
  async options(@Req() request: FastifyRequest): Promise<AudienceOptionsResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const options = await this.container.audience.options(scope, actor);
    return {
      currency: options.currency,
      ...(options.mayUsePurchaseFilters === true ? { mayUsePurchaseFilters: true } : {}),
      resellerTiers: [...options.resellerTiers],
      products: [...options.products],
      panels: [...options.panels],
      tags: [...options.tags],
      bots: [...options.bots],
    };
  }
}
