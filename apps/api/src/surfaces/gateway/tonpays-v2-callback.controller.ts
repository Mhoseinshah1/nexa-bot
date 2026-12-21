import {
  BadRequestException,
  Controller,
  Headers,
  HttpCode,
  Inject,
  Param,
  Post,
  Req,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import type { TenantContext } from '@nexa/contracts';
import { z } from 'zod';
import { CONTAINER, type Container } from '../../container.js';
import {
  TONPAYS_V2_CALLBACK_ROUTE,
  type TonPaysV2CallbackHeaders,
} from '../../modules/commerce/payments/application/tonpays-v2-callback-ingress.js';
import { rawBodyOf } from './raw-body.js';

const routeIds = z.object({ tenantId: z.uuid(), providerAccountId: z.uuid() });

@Controller()
export class TonPaysV2CallbackController {
  constructor(@Inject(CONTAINER) private readonly container: Container) {}

  @Post(TONPAYS_V2_CALLBACK_ROUTE)
  @HttpCode(200)
  async receive(
    @Param() params: unknown,
    @Headers() headers: TonPaysV2CallbackHeaders,
    @Req() request: unknown,
  ): Promise<{ ok: true }> {
    const ids = routeIds.safeParse(params);
    if (!ids.success) throw new UnauthorizedException('Webhook signature not verified.');

    const { tenantId, providerAccountId } = ids.data;
    const scope: TenantContext = {
      tenantId: tenantId as TenantContext['tenantId'],
      botInstanceId: null,
    };
    const result = await this.container.tonPaysV2CallbackIngress
      .receive(scope, providerAccountId, { headers, body: rawBodyOf(request) })
      .catch(() => {
        // The provider retries 503. A DB exception can carry query parameters, so
        // the HTTP filter receives a generic failure instead of the original error.
        throw new ServiceUnavailableException('Webhook could not be stored.');
      });

    if (result === 'UNVERIFIED') throw new UnauthorizedException('Webhook signature not verified.');
    if (result === 'INACTIVE')
      throw new ServiceUnavailableException('Webhook could not be stored.');
    if (result === 'MALFORMED' || result === 'CONFLICT') {
      throw new BadRequestException('Invalid payment gateway notification.');
    }
    return { ok: true };
  }
}
