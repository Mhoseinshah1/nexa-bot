import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import {
  ADDON_QUANTITY_STEP,
  CATALOG_ART_HEADER,
  MINIAPP_FILE_RESULT_HEADER,
  MINIAPP_ERROR_CODES,
  NexaError,
  MINIAPP_API_PREFIX,
  MINIAPP_ROUTES,
  MINIAPP_SERVICE_ACTIONS,
  COMMERCE_ERROR_CODES,
  errors,
  fromWire,
  miniAppAutoRenewRequestSchema,
  miniAppFileGrantSchema,
  miniAppPageQuerySchema,
  miniAppServiceLocationRequestSchema,
  miniAppServiceNoteRequestSchema,
  serviceBlockWriteSchema,
  miniAppServiceSearchRequestSchema,
  miniAppServiceQuoteRequestSchema,
  renewalBrowseQuerySchema,
  miniAppUsageQuerySchema,
  type MiniAppAutoRenew,
  type MiniAppOrder,
  type MiniAppServiceAction,
  type MiniAppServiceDetail,
  type MiniAppServiceLocationResult,
  type MiniAppServiceLocations,
  type MiniAppServiceNoteResponse,
  type CustomAddonRange,
  type MiniAppServiceOffer,
  type MiniAppServicesResponse,
  type MiniAppUsageHistory,
  type UsageChartRangeDays,
} from '@nexa/contracts';
import type { CustomAddonChoice } from '../../modules/commerce/commercial/application/custom-addon-policy.js';
import { CONTAINER, type Container } from '../../container.js';
import { ProvisioningService } from '../../modules/commerce/provisioning/application/provisioning.service.js';
import type { ServiceRecord } from '../../modules/commerce/provisioning/application/ports.js';
import { lastConnectionWire } from '../../modules/commerce/provisioning/domain/last-seen.js';
import {
  attachmentDisposition,
  buildZip,
  sanitizeFileName,
  uniqueNames,
} from '../../modules/commerce/reseller-panel/domain/connection-files.js';
import {
  miniAppCall,
  downloadCall,
  miniAppKey,
  notFound,
  owned,
  parseWith,
  type MiniAppCall,
} from './miniapp-request.js';
import {
  listedPersonalDiscountWire,
  orderWire,
  resellerSavingsWire,
  serviceSummaryWire,
  wire,
} from './projections.js';

/** W01: what one unit costs and which amounts may be named; never the rate behind it. */
function customRange(choice: CustomAddonChoice | null): CustomAddonRange | null {
  return choice === null
    ? null
    : {
        unitPrice: wire(choice.unitPrice),
        min: choice.min,
        max: choice.max,
        step: ADDON_QUANTITY_STEP,
      };
}

/**
 * The customer's services (Round 9, C5): the list, one service's card data (the same facts
 * the bot's card shows: usage, expiry, link, the actions it offers), its QR, and the renew /
 * extra-traffic / extra-time offers and quotes. A quote is a DRAFT order like the bot's, and
 * it is paid through the same checkout routes as a purchase.
 */
@Controller(MINIAPP_API_PREFIX)
export class MiniAppServicesController {
  constructor(@Inject(CONTAINER) private readonly container: Container) {}

  @Get(MINIAPP_ROUTES.services)
  async list(
    @Req() request: FastifyRequest,
    @Query() query: unknown,
  ): Promise<MiniAppServicesResponse> {
    const call = await miniAppCall(this.container, request, { gated: true });
    const { page } = parseWith(miniAppPageQuerySchema, query);
    return this.servicePage(call, page);
  }

  /** The search text stays out of URLs and access logs. */
  @Post(MINIAPP_ROUTES.servicesSearch)
  @HttpCode(200)
  async search(
    @Req() request: FastifyRequest,
    @Body() body: unknown,
  ): Promise<MiniAppServicesResponse> {
    const call = await miniAppCall(this.container, request, { gated: true });
    const { page, query } = parseWith(miniAppServiceSearchRequestSchema, body);
    return this.servicePage(call, page, query);
  }

  private async servicePage(call: MiniAppCall, page: number, query?: string) {
    // The bot's pages are numbered from one.
    const result = await this.container.provisioning.pageForCustomer(
      call.context.scope,
      call.context.customer.id,
      page + 1,
      query,
    );
    const titles = await this.container.miniApp.purchaseTitles(
      call.context.scope,
      result.items.map((service) => service.orderId),
    );
    const items = result.items.map((service) =>
      serviceSummaryWire(service, titles.get(service.orderId) ?? service.providerUsername),
    );
    return { items, page: result.page - 1, pages: result.pages, total: result.count };
  }

  @Get(MINIAPP_ROUTES.serviceBlocks)
  async blocks(@Req() request: FastifyRequest, @Param('serviceId') serviceId: string) {
    const call = await miniAppCall(this.container, request, { gated: true });
    return owned(() =>
      this.container.serviceBlocks.access(
        call.context.scope,
        call.actor,
        call.context.customer.id,
        serviceId,
      ),
    );
  }

  @Put(MINIAPP_ROUTES.serviceBlocks)
  async setBlock(
    @Req() request: FastifyRequest,
    @Param('serviceId') serviceId: string,
    @Body() body: unknown,
  ) {
    const call = await miniAppCall(this.container, request, { gated: true });
    const change = parseWith(serviceBlockWriteSchema, body);
    const idempotencyKey = miniAppKey(request, call, 'service-blocks');
    return owned(() =>
      this.container.serviceBlocks.access(
        call.context.scope,
        call.actor,
        call.context.customer.id,
        serviceId,
        { ...change, idempotencyKey },
      ),
    );
  }

  @Put(MINIAPP_ROUTES.serviceNote)
  async setNote(
    @Req() request: FastifyRequest,
    @Param('serviceId') serviceId: string,
    @Body() body: unknown,
  ): Promise<MiniAppServiceNoteResponse> {
    const call = await miniAppCall(this.container, request, { gated: true });
    const { note } = parseWith(miniAppServiceNoteRequestSchema, body);
    const key = miniAppKey(request, call, 'service-note');
    return owned(() =>
      this.container.provisioning.setCustomerNote(
        call.context.scope,
        call.actor,
        call.context.customer.id,
        serviceId,
        note,
        key,
      ),
    );
  }

  @Get(MINIAPP_ROUTES.service)
  async detail(
    @Req() request: FastifyRequest,
    @Param('serviceId') serviceId: string,
  ): Promise<MiniAppServiceDetail> {
    const call = await miniAppCall(this.container, request, { gated: true });
    const service = await this.ownService(call, serviceId);
    // The bot's card answers "not found" for a service whose sold plan cannot be read.
    const title = await this.container.miniApp.purchaseTitle(call.context.scope, service.orderId);
    if (title === null) throw notFound();
    const working = await this.container.provisioning.changeInProgress(call.context.scope, service);
    const offered = working
      ? []
      : await this.container.commercialActions.availableFor(
          call.context.scope,
          call.actor,
          service,
        );
    const filesOnly = await this.container.delivery.isFilesOnly(call.context.scope, service);
    // The bot's own files action decides availability, independently of the stored link.
    const filesOffered =
      !working && (await this.container.subscriptionFiles.offered(call.context.scope, service));
    const showLink = !filesOnly && ProvisioningService.isDeliverable(service);
    // R11 A4: a hidden link and every QR of it stay out of the response.
    const qrKinds = showLink
      ? (await this.container.delivery.qrPayloadsFor(call.context.scope, service)).map(
          (payload) => payload.kind,
        )
      : [];
    return {
      ...serviceSummaryWire(service, title),
      lastConnection: lastConnectionWire(service),
      subscriptionUrl: showLink ? service.subscriptionUrl : null,
      connectionFiles: (await this.container.delivery.isFilesAnswer(call.context.scope, service))
        ? filesOffered
          ? 'TELEGRAM'
          : 'UNAVAILABLE'
        : undefined,
      ...(filesOffered ? { connectionFilesDownload: true as const } : {}),
      ...((await this.container.rickpanelWords.offered(call.context.scope, service))
        ? { connectionWords: true as const }
        : {}),
      ...((await this.container.serviceBlocks.offered(call.context.scope, service))
        ? { blockManagement: true as const }
        : {}),
      working,
      actions: MINIAPP_SERVICE_ACTIONS.filter((kind) => offered.includes(kind)),
      qr: qrKinds.length > 0,
      qrKinds,
      canChangeLocation: offered.includes('CHANGE_LOCATION'),
      // R11 B4: the same count the enforcement uses; null (nothing shown) with the feature off
      // or no limit set, and still answered at 0, where the button above is already gone.
      locationRemaining: await this.container.commercialActions.locationChangesLeft(
        call.context.scope,
        call.actor,
        service,
      ),
      autoRenew: await this.autoRenewOf(call, service),
      usageChart: await this.container.usageSnapshots.chartEnabled(call.context.scope),
    };
  }

  /** A POST, so no address, history or cache ever names it. The words are only in this body. */
  @Post(MINIAPP_ROUTES.serviceWords)
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async words(@Req() request: FastifyRequest, @Param('serviceId') serviceId: string) {
    const call = await miniAppCall(this.container, request, { gated: true });
    const service = await this.ownService(call, serviceId);
    const answer = await this.container.rickpanelWords.reveal(call.context.scope, {
      customerId: call.context.customer.id,
      serviceId: service.id,
    });
    if (answer.outcome === 'NOT_OFFERED') throw notFound();
    return answer.outcome === 'SHOWN'
      ? { phrase: answer.phrase, linkAllowed: false }
      : { phrase: null, linkAllowed: answer.linkAllowed };
  }

  @Post(MINIAPP_ROUTES.serviceFilesSend)
  @HttpCode(200)
  async sendFiles(@Req() request: FastifyRequest, @Param('serviceId') serviceId: string) {
    const call = await miniAppCall(this.container, request, { gated: true });
    const { scope, customer, botInstanceId } = call.context;
    const key = miniAppKey(request, call, 'service-files');
    const service = await this.ownService(call, serviceId);
    if (await this.container.provisioning.changeInProgress(scope, service)) throw notFound();
    const result = await this.container.subscriptionFiles.sendFromMiniApp(scope, call.actor, {
      customerId: customer.id,
      serviceId: service.id,
      chatId: customer.telegramUserId,
      botInstanceId,
      key,
    });
    // The legacy strict schema understands only the delivery confirmation.
    return request.headers[MINIAPP_FILE_RESULT_HEADER] === '1'
      ? result
      : { delivered: result.delivered };
  }

  @Post(MINIAPP_ROUTES.serviceFilesGrant)
  async grant(
    @Req() request: FastifyRequest,
    @Param('serviceId') serviceId: string,
    @Res() reply: FastifyReply,
  ) {
    const call = await miniAppCall(this.container, request, { gated: true });
    const service = await this.ownService(call, serviceId);
    if (!(await this.container.subscriptionFiles.offered(call.context.scope, service)))
      throw notFound();
    await reply
      .header('Cache-Control', 'no-store, private')
      .send(
        await this.container.miniApp.sessions.grantDownload(call.context, call.actor, service.id),
      );
  }

  @Post(MINIAPP_ROUTES.serviceFilesRedeem)
  @HttpCode(200)
  async redeem(@Body() body: unknown, @Res() reply: FastifyReply) {
    const { token: ticket, secret: pin } = parseWith(miniAppFileGrantSchema, body);
    const { call, serviceId } = await downloadCall(this.container, ticket, pin);
    await this.zip(call, serviceId, reply);
  }

  private async readFiles(call: MiniAppCall, serviceId: string) {
    const { scope, customer } = call.context;
    const service = await this.ownService(call, serviceId);
    if (await this.container.provisioning.changeInProgress(scope, service)) throw notFound();
    const result = await this.container.subscriptionFiles.filesInMemory(scope, call.actor, {
      customerId: customer.id,
      serviceId: service.id,
    });
    if (result.outcome === 'RATE_LIMITED')
      throw new NexaError({
        kind: 'RATE_LIMITED',
        code: MINIAPP_ERROR_CODES.MINIAPP_RATE_LIMITED,
        message: 'Connection file cooldown',
        details: { retryAfterSeconds: result.retryAfterSeconds },
      });
    if (result.outcome !== 'FILES' || !result.files.length) throw notFound();
    const names = uniqueNames(result.files.map((file) => sanitizeFileName(file.fileName)));
    return {
      failed: result.failed,
      files: result.files.map((file, index) => ({
        name: names[index] ?? `file-${String(index)}`,
        bytes: file.bytes,
      })),
    };
  }

  // The WebView can save or share a single original file. Never mint a public download URL.
  @Get(MINIAPP_ROUTES.serviceFiles)
  async individualFiles(
    @Req() request: FastifyRequest,
    @Param('serviceId') serviceId: string,
    @Res() reply: FastifyReply,
  ) {
    const { files, failed } = await this.readFiles(
      await miniAppCall(this.container, request, { gated: true }),
      serviceId,
    );
    reply.header('X-Files-Failed', String(failed)).header('X-Files-Count', String(files.length));
    const form = new FormData();
    for (const file of files)
      form.append(
        'file',
        new Blob([Uint8Array.from(file.bytes)], { type: 'application/octet-stream' }),
        file.name,
      );
    const response = new Response(form);
    await reply
      .header('Cache-Control', 'no-store, private')
      .header('X-Content-Type-Options', 'nosniff')
      .type(response.headers.get('content-type')!)
      .send(Buffer.from(await response.arrayBuffer()));
  }

  @Get(MINIAPP_ROUTES.serviceFilesZip)
  async connectionFiles(
    @Req() request: FastifyRequest,
    @Param('serviceId') serviceId: string,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    await this.zip(await miniAppCall(this.container, request, { gated: true }), serviceId, reply);
  }

  private async zip(call: MiniAppCall, serviceId: string, reply: FastifyReply) {
    const { files, failed } = await this.readFiles(call, serviceId);
    reply.header('X-Files-Failed', String(failed)).header('X-Files-Count', String(files.length));
    const archive = buildZip(files);
    await reply
      .header('Cache-Control', 'no-store, private')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Disposition', attachmentDisposition('nexa-connection-files.zip'))
      .type('application/zip')
      .send(archive);
  }

  /**
   * R11 B2: the used volume of ONE of the customer's own services over the last 7 or 30 days,
   * from the snapshots Nexa stored beside the usage reads it already makes. Another customer's
   * service is "not found" exactly as on the detail route (`ownService`), and with
   * `service_usage_chart` off the route answers as if it did not exist. Reads nothing from a
   * panel. Points carry the used volume only -- no connected-device count.
   */
  @Get(MINIAPP_ROUTES.serviceUsage)
  async usage(
    @Req() request: FastifyRequest,
    @Param('serviceId') serviceId: string,
    @Query() query: unknown,
  ): Promise<MiniAppUsageHistory> {
    const call = await miniAppCall(this.container, request, { gated: true });
    const { days } = parseWith(miniAppUsageQuerySchema, query);
    const service = await this.ownService(call, serviceId);
    const history = await this.container.usageSnapshots.history(
      call.context.scope,
      service.id,
      days as UsageChartRangeDays,
    );
    if (history === null) throw notFound();
    return {
      days: history.days,
      from: history.from.toISOString(),
      to: history.to.toISOString(),
      points: history.points.map((point) => ({
        at: point.at.toISOString(),
        usedBytes: point.usedBytes.toString(),
      })),
      totalBytes: history.totalBytes === null ? null : history.totalBytes.toString(),
      expiresAt: history.expiresAt === null ? null : history.expiresAt.toISOString(),
    };
  }

  /**
   * Round 10, D1: switch «تمدید خودکار» on (the server quotes the renewal and records that
   * total as the consent) or off. The bot's own service, the same refusals in Persian.
   */
  @Post(MINIAPP_ROUTES.serviceAutoRenew)
  async autoRenew(
    @Req() request: FastifyRequest,
    @Param('serviceId') serviceId: string,
    @Body() body: unknown,
  ): Promise<MiniAppAutoRenew> {
    const call = await miniAppCall(this.container, request, { gated: true });
    const input = parseWith(miniAppAutoRenewRequestSchema, body);
    const service = await this.ownService(call, serviceId);
    const state = await this.container.serviceAutoRenew.set(
      call.context.scope,
      call.actor,
      call.context.customer.id,
      {
        serviceId: service.id,
        enabled: input.enabled,
        // The total the confirmation showed: the consent is bound to it (Codex, PR 338).
        expected: input.expected === undefined ? null : fromWire(input.expected),
        idempotencyKey: `${miniAppKey(request, call, 'auto-renew')}:${input.enabled ? 'on' : 'off'}`,
      },
    );
    return { ...state, price: state.price === null ? null : wire(state.price) };
  }

  private async autoRenewOf(call: MiniAppCall, service: ServiceRecord): Promise<MiniAppAutoRenew> {
    const state = await this.container.serviceAutoRenew.stateFor(
      call.context.scope,
      call.actor,
      call.context.customer.id,
      service,
    );
    return { ...state, price: state.price === null ? null : wire(state.price) };
  }

  /** The service's first QR, drawn by the one renderer every delivered QR goes through. */
  @Get(MINIAPP_ROUTES.serviceQr)
  async qr(
    @Req() request: FastifyRequest,
    @Param('serviceId') serviceId: string,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    await this.drawQr(request, serviceId, null, reply);
  }

  /** R11 A4: one named QR (`SUB_LINK` or `SINGBOX`) of a panel that offers more than one. */
  @Get(MINIAPP_ROUTES.serviceQrKind)
  async qrOfKind(
    @Req() request: FastifyRequest,
    @Param('serviceId') serviceId: string,
    @Param('kind') kind: string,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    await this.drawQr(request, serviceId, kind, reply);
  }

  private async drawQr(
    request: FastifyRequest,
    serviceId: string,
    kind: string | null,
    reply: FastifyReply,
  ): Promise<void> {
    const call = await miniAppCall(this.container, request, { gated: true });
    const service = await this.ownService(call, serviceId);
    if (!ProvisioningService.isDeliverable(service) || service.subscriptionUrl === null) {
      throw notFound();
    }
    /*
     * R11 A4: what may be drawn is decided by the panel — none on a files-only panel (the
     * link is never shown, so neither is a QR of it), the plain link's, the sing-box import
     * string, or both. A kind the panel does not offer is the same 404 as no QR.
     */
    const payloads = await this.container.delivery.qrPayloadsFor(call.context.scope, service);
    const payload = kind === null ? payloads[0] : payloads.find((one) => one.kind === kind);
    if (payload === undefined) throw notFound();
    const image = await this.container.deliveryQr.render(call.context.scope, {
      kind: 'PAYLOAD',
      text: payload.text,
    });
    await reply.header('Content-Type', 'image/png').send(Buffer.from(image.bytes));
  }

  /** The options of one action, priced by the rows the operator configured. A read. */
  @Get(MINIAPP_ROUTES.serviceOffer)
  async offer(
    @Req() request: FastifyRequest,
    @Param('serviceId') serviceId: string,
    @Param('kind') kind: string,
  ): Promise<MiniAppServiceOffer> {
    const call = await miniAppCall(this.container, request, { gated: true });
    if (!(MINIAPP_SERVICE_ACTIONS as readonly string[]).includes(kind)) throw notFound();
    const action = kind as MiniAppServiceAction;
    const service = await this.ownService(call, serviceId);
    const browse =
      action === 'RENEW' ? parseWith(renewalBrowseQuerySchema, request.query ?? {}) : undefined;
    const offer = await this.container.commercialActions.offer(
      call.context.scope,
      call.actor,
      call.context.customer.id,
      service.id,
      action,
      browse !== undefined
        ? { categoryId: browse.categoryId ?? null, page: browse.page }
        : undefined,
    );
    const options: MiniAppServiceOffer['options'][number][] = [];
    if (action === 'RENEW') {
      for (const plan of offer.plans ?? []) {
        if (plan.price === null) continue;
        options.push({
          addonId: null,
          planId: plan.id,
          title: plan.title,
          price: wire(plan.price),
          personalDiscount: listedPersonalDiscountWire(plan.personalDiscount),
          ...resellerSavingsWire(plan.resellerSavings),
        });
      }
    } else {
      // An unpriced package is never offered at zero (`catalog.ts`: absent means unsellable).
      for (const addon of offer.addons) {
        if (addon.price === null) continue;
        options.push({
          addonId: addon.id,
          planId: null,
          title: addon.title,
          price: wire(addon.price),
          personalDiscount: listedPersonalDiscountWire(addon.personalDiscount),
        });
      }
    }
    if (action === 'RENEW' && request.headers[CATALOG_ART_HEADER] === '1') {
      const plans = await this.container.miniAppAppearance.decorate(
        call.context.scope,
        call.context.botInstanceId,
        'vpn',
        options.map((row) => ({ id: row.planId! })),
      );
      options.forEach((row, index) => {
        row.artwork = plans[index]?.artwork;
      });
    }
    return {
      kind: action,
      options,
      ...(offer.custom == null
        ? {}
        : {
            custom: {
              traffic: customRange(offer.custom.traffic),
              time: customRange(offer.custom.time),
            },
          }),
      ...(offer.renewalBrowse === undefined
        ? {}
        : {
            renewalBrowse: {
              ...offer.renewalBrowse,
              categories: offer.renewalBrowse.categories.map(({ id, name, emoji }) => ({
                id,
                name,
                emoji,
              })),
            },
          }),
    };
  }

  /** The quote: a DRAFT order for the action, priced once by `PricingService` and honoured. */
  @Post(MINIAPP_ROUTES.serviceQuote)
  async quote(
    @Req() request: FastifyRequest,
    @Param('serviceId') serviceId: string,
    @Body() body: unknown,
  ): Promise<MiniAppOrder> {
    const call = await miniAppCall(this.container, request, { gated: true });
    const input = parseWith(miniAppServiceQuoteRequestSchema, body);
    const service = await this.ownService(call, serviceId);
    const { order } = await this.container.commercialActions.draft(
      call.context.scope,
      call.actor,
      call.context.customer.id,
      {
        serviceId: service.id,
        kind: input.kind,
        ...(input.addonId === null ? {} : { addonId: input.addonId }),
        ...(input.custom === undefined ? {} : { custom: input.custom }),
        ...(input.kind === 'RENEW' ? { productId: input.planId } : {}),
        idempotencyKey: `${miniAppKey(request, call, 'quote')}:${input.kind.toLowerCase()}`,
      },
    );
    const display =
      order.purpose === 'RENEW'
        ? await this.container.miniApp.productDisplay.displayFor(
            call.context.scope,
            order.line.productId,
          )
        : null;
    return orderWire(order, {
      username: service.providerUsername,
      usernameModes: [],
      display,
      serviceId: service.id,
      showResellerSavings: await this.container.products.resellerSavingsVisible(call.context.scope),
    });
  }

  /**
   * The location sheet's read: where the service is and what it may be moved to, priced.
   * `CommercialActionService.offer` is the bot's own read and refuses for every reason a
   * move would (state, panel, policy, nothing configured); the cooldown and the rolling
   * limit have already removed the targets they refuse. R11 B4 adds the changes left, from
   * the offer's own evaluation (null with no limit set). Nothing else is exposed.
   */
  @Get(MINIAPP_ROUTES.serviceLocations)
  async locations(
    @Req() request: FastifyRequest,
    @Param('serviceId') serviceId: string,
  ): Promise<MiniAppServiceLocations> {
    const call = await miniAppCall(this.container, request, { gated: true });
    const service = await this.ownService(call, serviceId);
    const offer = await this.container.commercialActions.offer(
      call.context.scope,
      call.actor,
      call.context.customer.id,
      service.id,
      'CHANGE_LOCATION',
    );
    const locations = offer.locations ?? null;
    if (locations === null) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.SERVICE_ACTION_UNAVAILABLE,
        'This service cannot be moved right now.',
      );
    }
    return {
      current: { label: locations.current.label },
      remaining: locations.remaining,
      targets: locations.targets.map((target) => ({
        id: target.id,
        label: target.label,
        price: wire(target.price),
      })),
    };
  }

  /**
   * A move asked for, as the bot's target tap and confirm are: `locationTarget` decides
   * first (not offered, already there, cooldown, limit, the panel: each refused with its own
   * code, passed through). A PRICED target becomes the ordinary DRAFT quote, paid through
   * the same checkout; a FREE one is requested through `LocationChangeService.requestFree`,
   * which decides everything again in its own transaction. The page asks the customer to
   * confirm a free move before it calls this.
   */
  @Post(MINIAPP_ROUTES.serviceLocation)
  async location(
    @Req() request: FastifyRequest,
    @Param('serviceId') serviceId: string,
    @Body() body: unknown,
  ): Promise<MiniAppServiceLocationResult> {
    const call = await miniAppCall(this.container, request, { gated: true });
    const input = parseWith(miniAppServiceLocationRequestSchema, body);
    const service = await this.ownService(call, serviceId);
    const decided = await this.container.commercialActions.locationTarget(
      call.context.scope,
      call.actor,
      call.context.customer.id,
      service.id,
      input.locationId,
    );
    const idempotencyKey = `${miniAppKey(request, call, 'location')}:change_location`;
    if (decided.target.price.amountMinor !== 0n) {
      const { order } = await this.container.commercialActions.draft(
        call.context.scope,
        call.actor,
        call.context.customer.id,
        {
          serviceId: service.id,
          kind: 'CHANGE_LOCATION',
          locationId: input.locationId,
          idempotencyKey,
        },
      );
      return {
        outcome: 'ORDER',
        order: orderWire(order, {
          username: service.providerUsername,
          usernameModes: [],
          display: null,
          serviceId: service.id,
          showResellerSavings: await this.container.products.resellerSavingsVisible(
            call.context.scope,
          ),
        }),
      };
    }
    await this.container.locationChanges.requestFree(
      call.context.scope,
      call.actor,
      call.context.customer.id,
      { serviceId: service.id, locationId: input.locationId, idempotencyKey },
    );
    return { outcome: 'REQUESTED' };
  }

  private ownService(call: MiniAppCall, serviceId: string): Promise<ServiceRecord> {
    return owned(() =>
      this.container.provisioning.getForCustomer(
        call.context.scope,
        call.context.customer.id,
        serviceId,
      ),
    );
  }
}
