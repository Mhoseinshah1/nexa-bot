import { Body, Controller, Get, Inject, Param, Post, Query, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import {
  API_PREFIX,
  serviceCodeOf,
  COMMERCE_ERROR_CODES,
  currencyCodeSchema,
  errors,
  SERVICE_ROUTES,
  ADMIN_SERVICE_BLOCKS_ROUTE,
  serviceBlockAdminCommandSchema,
  SERVICE_TERMINATE_CONFIRMATION,
  classifyListSearch,
  serviceActionRequestSchema,
  serviceChangeLocationRequestSchema,
  serviceGrantRequestSchema,
  serviceListQuerySchema,
  type ServiceLocationTargetsResponse,
  serviceTerminateRequestSchema,
  type PanelId,
  type ServiceActionAvailability,
  type ServiceActionResponse,
  type ServiceDetailResponse,
  type ServiceListResponse,
  type ServiceOperationResponse,
  type ServiceOperationsResponse,
  type ServiceResponse,
  type ServiceSummaryResponse,
  type TenantContext,
  type UserId,
  SERVICE_AUTO_DELETE_PREVIEW_ROUTE,
  SERVICE_LIFECYCLE_ROUTES,
  serviceLifecycleQuerySchema,
  retryServiceWarningSchema,
  serviceAutoDeletePreviewQuerySchema,
  type ServiceAutoDeletePreviewResponse,
} from '@nexa/contracts';
import { CONTAINER, type Container } from '../../container.js';
import type { PublicLabels } from '../../modules/commerce/public-codes/application/public-labels.js';
import { authenticateAdmin, type adminActor } from './authenticated-request.js';
import { singleValued } from './query.js';
import { decodeKeysetCursor, encodeKeysetCursor } from './keyset-cursor.js';
import type {
  OperationRecord,
  ServiceCursor,
  ServiceCustomerIdentity,
  ServiceRecord,
} from '../../modules/commerce/provisioning/application/ports.js';
import type { ServiceOriginalPurchase } from '../../modules/commerce/provisioning/application/service-admin.service.js';
import type { OperatorServiceOperation } from '../../modules/commerce/provisioning/application/provisioning.service.js';
import { lastConnectionWire } from '../../modules/commerce/provisioning/domain/last-seen.js';

/**
 * Services over HTTP, at `/services`. Three reads and seven actions.
 *
 * `docs/phase4h-audit.md` §7 measured the gap: four `services.*` permissions declared
 * since Phase 2, three seeded roles carrying two of them, real service rows since 4D,
 * and no route at all — so `/services` rendered a "planned" placeholder to operators
 * whose own role said they could view services.
 *
 * ## The writes, and the one still deliberately absent
 *
 * Phase 6A added the seven actions an operator takes on one service. Each is its own
 * path, because the permission differs — terminate charges `services.terminate` and the
 * rest charge `services.edit` — and a single typed route would make that a runtime
 * switch inside a handler instead of a property of the URL.
 *
 * `services.transfer` remains declared and unserved, and that is not an oversight. The
 * owner settled the rule in Package F (`docs/package-f-service-transfer-audit.md`): only
 * ownership moves, and the order, the payment and the link stay as they are. What was
 * built is the CUSTOMER's transfer, from the bot. No operator transfer was asked for, so
 * there is no route here; each customer transfer is in the audit log as
 * `service.transfer`.
 *
 * ## What the responses do not carry
 *
 * No `subscriptionUrl`, no `subscriptionRef`, no `providerClientId` — on the list OR
 * the detail. All three are bearer capabilities, and an operator list is the worst
 * place to break ADR-0023's one-way rule because it would hand out every customer's
 * live configuration in bulk on one request. `hasSubscription` is the boolean that
 * answers the only question an operator has about it.
 *
 * Authentication happens here; AUTHORIZATION does not — `ServiceAdminService` charges
 * `services.view` and the action services charge their own keys. Two things ARE this
 * controller's: the origin check every cookie-authenticated write here performs, and
 * the terminate confirmation phrase, which is a property of the surface that collected
 * it rather than of the operation.
 */
@Controller(`${API_PREFIX}`)
export class ServicesController {
  constructor(@Inject(CONTAINER) private readonly container: Container) {}

  @Get(SERVICE_ROUTES.list)
  async list(
    @Req() request: FastifyRequest,
    @Query() raw: Record<string, unknown>,
  ): Promise<ServiceListResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    // A repeated parameter is an ARRAY, not a string — the guard every list here uses.
    const query = singleValued(raw);
    const page = serviceListQuerySchema.parse({
      chronology: query.chronology,
      ...(query.limit === undefined ? {} : { limit: query.limit }),
      ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
      ...(query.lifecycle === undefined ? {} : { lifecycle: query.lifecycle }),
      ...(query.state === undefined ? {} : { state: query.state }),
      ...(query.deliveryState === undefined ? {} : { deliveryState: query.deliveryState }),
      ...(query.source === undefined ? {} : { source: query.source }),
      ...(query.customerId === undefined ? {} : { customerId: query.customerId }),
      ...(query.orderId === undefined ? {} : { orderId: query.orderId }),
      ...(query.panelId === undefined ? {} : { panelId: query.panelId }),
      ...(query.providerUsername === undefined ? {} : { providerUsername: query.providerUsername }),
      ...(query.q === undefined ? {} : { q: query.q }),
      ...(query.productId === undefined ? {} : { productId: query.productId }),
      ...(query.locationKey === undefined ? {} : { locationKey: query.locationKey }),
      ...(query.expiringWithinHours === undefined
        ? {}
        : { expiringWithinHours: query.expiringWithinHours }),
    });
    /*
     * Program §13: "expiring within N hours" is `[now, now + N h)` against the server's
     * clock — half-open, and an already-expired service is not "expiring".
     */
    const now = this.container.clock.now();
    const text = page.q === undefined ? null : classifyListSearch(page.q);
    const result = await this.container.serviceAdmin.list(scope, actor, {
      withTotal: true,
      ...(page.limit === undefined ? {} : { limit: page.limit }),
      ...(page.cursor === undefined ? {} : { cursor: serviceCursorFrom(page.cursor) }),
      search: {
        chronology: page.chronology ?? 'newest',
        /* `ALL` is no filter at all, the same as leaving it out. */
        ...(page.lifecycle === undefined || page.lifecycle === 'ALL'
          ? {}
          : { lifecycle: page.lifecycle }),
        ...(page.state === undefined ? {} : { state: page.state }),
        ...(page.deliveryState === undefined ? {} : { deliveryState: page.deliveryState }),
        ...(page.source === undefined ? {} : { source: page.source }),
        ...(page.customerId === undefined ? {} : { customerId: page.customerId as UserId }),
        ...(page.orderId === undefined ? {} : { orderId: page.orderId }),
        ...(page.panelId === undefined ? {} : { panelId: page.panelId as PanelId }),
        /*
         * Already canonicalised by the schema — trimmed, folded to lowercase, and
         * checked against the grammar this product stores. The controller passes it
         * through unaltered, because a surface that lowercased it a second time would
         * be the second opinion `ServiceSearch` names.
         */
        ...(page.providerUsername === undefined ? {} : { providerUsername: page.providerUsername }),
        ...(text === null ? {} : { text }),
        ...(page.productId === undefined ? {} : { productId: page.productId }),
        ...(page.locationKey === undefined ? {} : { locationKey: page.locationKey }),
        ...(page.expiringWithinHours === undefined
          ? {}
          : {
              expiresWithin: {
                from: now,
                to: new Date(now.getTime() + page.expiringWithinHours * 3_600_000),
              },
            }),
      },
    });
    // Who each service is for, as Telegram knows them — one read for the page (spec §10).
    // Phase 6A D0: counted toward the owner's bulk-read alert; never fails the read.
    await this.container.ownerAlerts.rowsRead(scope, actor, {
      resource: 'services',
      rows: result.items.length,
    });
    const identities = await this.container.serviceAdmin.customerIdentities(
      scope,
      actor,
      result.items,
    );
    const labels = await this.labels(scope, actor, result.items);
    return {
      services: result.items.map((record) =>
        toSummary(record, identities.get(record.customerId), labels),
      ),
      nextCursor: result.nextCursor === null ? null : encodeKeysetCursor(result.nextCursor),
      // Omitted, not null, when none could be produced in time (`listTotalSchema`).
      ...(result.total === null ? {} : { total: result.total }),
    };
  }

  /**
   * NEXA-OWNER-BATCH-1 PR-3: the automatic deletion's live preview — «با این تنظیمات، N سرویس در
   * ۲۴ ساعت آینده حذف می‌شود», per cause — for the day counts being edited (each absent is the
   * stored setting). A read; `settings.view` is charged by the service.
   */
  @Get(SERVICE_AUTO_DELETE_PREVIEW_ROUTE)
  async autoDeletePreview(
    @Req() request: FastifyRequest,
    @Query() raw: Record<string, unknown>,
  ): Promise<ServiceAutoDeletePreviewResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const query = serviceAutoDeletePreviewQuerySchema.parse(
      Object.fromEntries(
        Object.entries(singleValued(raw)).filter(
          ([, value]) => value !== undefined && value !== '',
        ),
      ),
    );
    return this.container.serviceAutoDelete.preview(scope, actor, query);
  }

  @Get(SERVICE_LIFECYCLE_ROUTES.list)
  async lifecycle(@Req() request: FastifyRequest, @Query() raw: Record<string, unknown>) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.serviceAutoDelete.lifecycle(
      scope,
      actor,
      serviceLifecycleQuerySchema.parse(singleValued(raw)),
    );
  }

  @Post(SERVICE_LIFECYCLE_ROUTES.retry)
  async retryWarning(@Req() request: FastifyRequest, @Body() body: unknown) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const command = retryServiceWarningSchema.parse(body);
    return this.container.serviceAutoDelete.retryWarning(
      scope,
      actor,
      command.runId,
      command.evidence,
      command.idempotencyKey,
    );
  }

  @Get('services/:id')
  async detail(@Req() request: FastifyRequest, @Param('id') id: string): Promise<ServiceResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const found = await this.container.serviceAdmin.detail(scope, actor, id);
    const detail = await this.detailOf(scope, actor, found);
    return {
      service: {
        ...detail,
        ...((await this.container.serviceBlocks.offered(scope, found.service, false))
          ? { blockManagement: true as const }
          : {}),
      },
    };
  }

  @Get(ADMIN_SERVICE_BLOCKS_ROUTE)
  async blocks(@Req() request: FastifyRequest, @Param('id') id: string) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.serviceBlocks.access(scope, actor, null, id);
  }

  @Post(ADMIN_SERVICE_BLOCKS_ROUTE)
  async setBlock(@Req() request: FastifyRequest, @Param('id') id: string, @Body() body: unknown) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const command = serviceBlockAdminCommandSchema.parse(body);
    return this.container.serviceBlocks.access(scope, actor, null, id, command);
  }

  /**
   * PR-C: the detail names its customer (Telegram id and name), order (code), panel (name) and
   * product (code and title) — never a uuid — so it reads them like a list row does.
   */
  private async detailOf(
    scope: TenantContext,
    actor: ReturnType<typeof adminActor>,
    found: Awaited<ReturnType<Container['serviceAdmin']['detail']>>,
  ): Promise<ServiceDetailResponse> {
    const identities = await this.container.serviceAdmin.customerIdentities(scope, actor, [
      found.service,
    ]);
    const labels = await this.labels(scope, actor, [found.service]);
    return toDetail(
      found.service,
      found.actions,
      found.original,
      identities.get(found.service.customerId),
      labels,
    );
  }

  /** The order codes, panel names and product codes a page of services links to. */
  private labels(
    scope: TenantContext,
    actor: ReturnType<typeof adminActor>,
    records: readonly ServiceRecord[],
  ): Promise<PublicLabels> {
    return this.container.publicLabels.read(scope, actor, 'services.view', {
      orderIds: records.map((record) => record.orderId),
      panelIds: records.map((record) => record.panelId),
      productIds: records.map((record) => record.productId),
    });
  }

  /**
   * What has been attempted on one service.
   *
   * The question an operator actually arrives with — "why has this customer not had
   * their link" — which `state` alone cannot answer: an `UNRECONCILED` service says
   * this installation does not know what exists on the panel, and the operation history
   * is where the reason lives.
   *
   * Bounded, newest first, and the bound is REPORTED. Not paged: the answer an operator
   * came for is in the newest attempts, and a second page of a diagnostic list is
   * scope this question does not need. What it does need is for the surface to be able
   * to say "these are the newest N of more than N" rather than presenting a truncated
   * history as a complete one.
   */
  @Get('services/:id/operations')
  async operations(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
  ): Promise<ServiceOperationsResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const history = await this.container.serviceAdmin.operations(scope, actor, id);
    /*
     * `limit` and `hasMore` travel with the rows, and both are the SERVER's.
     *
     * A client that hard-coded fifty would print a truncation notice that stopped
     * being true the moment the bound moved, and one that inferred truncation from
     * `length === limit` would be wrong for the service that has exactly fifty. The
     * only place that knows is the query that asked for one more than it returned.
     */
    return {
      operations: history.operations.map(toOperation),
      limit: history.limit,
      hasMore: history.hasMore,
    };
  }

  /**
   * The six actions that plan an operation, and nothing else.
   *
   * Each one is a thin route over `ProvisioningService.requestFromOperator`, which
   * charges the permission — `services.terminate` for a terminate, `services.edit` for
   * the rest — and applies every refusal. The controller's own job is three lines: parse
   * the body, name the operation, re-read the service so the response carries the row as
   * it now is.
   *
   * Terminate additionally demands the typed phrase, checked HERE. That is the one piece
   * of confirmation the application layer does not want: a phrase is a property of the
   * SURFACE that collected it, and a service method whose contract included "the caller
   * typed a word" would be a service method that could be satisfied by a caller passing
   * the constant.
   */
  @Post('services/:id/sync-usage')
  async syncUsage(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<ServiceActionResponse> {
    return this.planned(request, id, body, 'SYNC_USAGE');
  }

  @Post('services/:id/reconcile')
  async reconcile(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<ServiceActionResponse> {
    return this.planned(request, id, body, 'RECONCILE');
  }

  @Post('services/:id/suspend')
  async suspend(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<ServiceActionResponse> {
    return this.planned(request, id, body, 'SUSPEND');
  }

  @Post('services/:id/resume')
  async resume(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<ServiceActionResponse> {
    return this.planned(request, id, body, 'RESUME');
  }

  /**
   * A new subscription link. No typed phrase: the account, its traffic and its expiry
   * are untouched, and the customer is sent the new link by the delivery lane — the
   * same weight as a suspend, and the same permission (`docs/rickpanel-rotate-audit.md`).
   */
  @Post('services/:id/rotate-link')
  async rotateLink(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<ServiceActionResponse> {
    return this.planned(request, id, body, 'ROTATE_SUBSCRIPTION');
  }

  @Post('services/:id/terminate')
  async terminate(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<ServiceActionResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const input = serviceTerminateRequestSchema.parse(body);
    /*
     * The phrase, compared after trimming and in full.
     *
     * Refused BEFORE the guard on purpose — this is a malformed request, not a denial,
     * and it is the operator's own client failing to send what its own screen collected.
     * A caller without `services.terminate` still gets the guard's refusal and its
     * operational event, because `requestFromOperator` charges the key before it reads
     * anything.
     */
    if (input.confirm.trim() !== SERVICE_TERMINATE_CONFIRMATION) {
      throw errors.validation(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        'Terminating a service needs its confirmation phrase.',
      );
    }
    const operation = await this.container.provisioning.requestFromOperator(
      scope,
      actor,
      id,
      'TERMINATE',
      { idempotencyKey: input.idempotencyKey },
    );
    return this.answer(scope, actor, id, operation);
  }

  /**
   * Program §13: an operator's FREE traffic or time grant to this service.
   *
   * `ServiceGrantService` charges `services.grant` and plans the same `ADD_TRAFFIC` /
   * `ADD_TIME` operation a purchased add-on plans; the provisioner applies it. The answer
   * is the operation as PLANNED — never "done".
   */
  @Post('services/:id/grant')
  async grant(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<ServiceActionResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const input = serviceGrantRequestSchema.parse(body);
    const operation = await this.container.serviceGrants.grant(scope, actor, id, input);
    return this.answer(scope, actor, id, operation);
  }

  /** Program §13: where an operator may move this service. `services.view`. */
  @Get('services/:id/location-targets')
  async locationTargets(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
  ): Promise<ServiceLocationTargetsResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const found = await this.container.locationChanges.operatorTargets(scope, actor, id);
    return {
      current: found.current,
      targets: found.targets.map((target) => ({
        id: target.id,
        locationKey: target.locationKey,
        label: target.label,
      })),
    };
  }

  /**
   * Program §13: an operator's move of this service to another configured location.
   * `LocationChangeService.requestFromOperator` charges `services.edit` and plans the same
   * `CHANGE_LOCATION` operation a customer's move plans.
   */
  @Post('services/:id/change-location')
  async changeLocation(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<ServiceActionResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const input = serviceChangeLocationRequestSchema.parse(body);
    const result = await this.container.locationChanges.requestFromOperator(scope, actor, {
      serviceId: id,
      locationId: input.locationId,
      reason: input.reason,
      idempotencyKey: input.idempotencyKey,
    });
    const operation = await this.container.serviceAdmin.operation(
      scope,
      actor,
      id,
      result.operationId,
    );
    return this.answer(scope, actor, id, operation);
  }

  /**
   * Retrying a provisioning attempt, which is NOT `requestFromOperator`'s.
   *
   * `retryProvisioning` has refusals of its own that matter more than the shared ones:
   * an `UNRECONCILED` service is refused with `RECONCILE_FIRST` rather than asked for a
   * second provider account, which is the whole reason it is a separate method.
   */
  @Post('services/:id/retry-provision')
  async retryProvision(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<ServiceActionResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const input = serviceActionRequestSchema.parse(body);
    const operation = await this.container.provisioning.retryProvisioning(scope, actor, id, {
      idempotencyKey: input.idempotencyKey,
    });
    return this.answer(scope, actor, id, operation);
  }

  /**
   * Sending the configuration again, which plans no operation at all.
   *
   * `operation: null` in the response is the honest answer: a resend is a message and a
   * delivery row, no provider is called, and reporting a planned operation would invent
   * one. The delivery outcome is on the service's own `deliveryState`, which the
   * re-read carries.
   */
  @Post('services/:id/resend')
  async resend(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<ServiceActionResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    serviceActionRequestSchema.parse(body);
    await this.container.delivery.resendForOperator(scope, actor, id);
    return this.answer(scope, actor, id, null);
  }

  private async planned(
    request: FastifyRequest,
    id: string,
    body: unknown,
    type: OperatorServiceOperation,
  ): Promise<ServiceActionResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const input = serviceActionRequestSchema.parse(body);
    const operation = await this.container.provisioning.requestFromOperator(
      scope,
      actor,
      id,
      type,
      {
        idempotencyKey: input.idempotencyKey,
      },
    );
    return this.answer(scope, actor, id, operation);
  }

  /**
   * The service as it NOW is, plus what was planned.
   *
   * Re-read rather than patched from the record the action returned: the action wrote an
   * operation row and the service's own `actions` list has changed because of it —
   * `IN_PROGRESS` where it was available — and a response built from the pre-action read
   * would send the screen back a set of buttons that are no longer true.
   */
  private async answer(
    scope: TenantContext,
    actor: ReturnType<typeof adminActor>,
    id: string,
    operation: OperationRecord | null,
  ): Promise<ServiceActionResponse> {
    const found = await this.container.serviceAdmin.detail(scope, actor, id);
    return {
      service: await this.detailOf(scope, actor, found),
      operation: operation === null ? null : toOperation(operation),
    };
  }
}

function serviceCursorFrom(raw: string): ServiceCursor {
  const position = decodeKeysetCursor(raw);
  return { createdAt: position.createdAt, id: position.id };
}

/**
 * The projection, and the three fields it does not select.
 *
 * `subscriptionRef`, `providerClientId` and `subscriptionUrl` are absent from the
 * RESPONSE rather than masked, for the reason ADR-0023 gives about a panel password:
 * a masked stand-in is a value somebody can try to resubmit, and `********` in a field
 * called `subscriptionUrl` teaches a reader that the real one belongs there.
 *
 * `hasSubscription` is derived from the URL and is the only thing an operator needs:
 * whether the customer has something to be sent, which is what distinguishes "the send
 * failed" from "there is nothing to send".
 */
function toSummary(
  record: ServiceRecord,
  identity: ServiceCustomerIdentity | undefined,
  labels: PublicLabels | null,
): ServiceSummaryResponse {
  const product = record.productId === null ? undefined : labels?.products.get(record.productId);
  return {
    id: record.id,
    code: serviceCodeOf(record),
    orderCode: labels?.orders.get(record.orderId) ?? null,
    panelName: labels?.panels.get(record.panelId) ?? null,
    productCode: product?.code ?? null,
    productTitle: product?.title ?? null,
    customerDisplayName: identity?.displayName ?? null,
    source: record.source,
    customerId: record.customerId,
    // Null on the detail, which this branch does not redesign; every list row carries it.
    customerTelegramUserId: identity?.telegramUserId ?? null,
    customerUsername: identity?.username ?? null,
    orderId: record.orderId,
    panelId: record.panelId,
    productId: record.productId,
    isTrial: record.isTrial,
    state: record.state,
    providerUsername: record.providerUsername,
    providerUserId: record.providerUserId,
    hasSubscription: record.subscriptionUrl !== null,
    expiresAt: record.expiresAt === null ? null : record.expiresAt.toISOString(),
    // Text on the wire: JSON has one number type and a byte count passes 2^53.
    trafficLimitBytes: record.trafficLimitBytes.toString(),
    trafficUsedBytes: record.trafficUsedBytes.toString(),
    deviceLimit: record.deviceLimit,
    usageSyncedAt: record.usageSyncedAt === null ? null : record.usageSyncedAt.toISOString(),
    deliveryState: record.deliveryState,
    deliveredAt: record.deliveredAt === null ? null : record.deliveredAt.toISOString(),
    provisionedAt: record.provisionedAt === null ? null : record.provisionedAt.toISOString(),
    terminatedAt: record.terminatedAt === null ? null : record.terminatedAt.toISOString(),
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
    // The ORIGINAL purchase (Track 3 §3): the import's own date for an imported service.
    originalStartedAt: record.originalStartedAt.toISOString(),
    ...(record.occurredAt === undefined ? {} : { occurredAt: record.occurredAt }),
    locationLabel: record.locationLabel,
    // R4 A2: «روی پنل نیست» — the flag, never a state.
    missingOnPanelAt:
      record.missingOnPanelAt === null ? null : record.missingOnPanelAt.toISOString(),
  };
}

/**
 * The detail adds the two delivery counters and the action matrix, and no credential.
 *
 * `actions` is computed by `ServiceAdminService.detail` and passed in rather than
 * derived here: a controller that decided availability would be a second opinion about
 * it, and the one place that answer is allowed to come from is the evaluator the write
 * paths agree with.
 */
function toDetail(
  record: ServiceRecord,
  actions: readonly ServiceActionAvailability[],
  original: ServiceOriginalPurchase | null = null,
  identity: ServiceCustomerIdentity | undefined = undefined,
  labels: PublicLabels | null = null,
): ServiceDetailResponse {
  return {
    ...toSummary(record, identity, labels),
    lastConnection: lastConnectionWire(record),
    deliveryAttempts: record.deliveryAttempts,
    deliveryNextAttemptAt:
      record.deliveryNextAttemptAt === null ? null : record.deliveryNextAttemptAt.toISOString(),
    actions: actions.map((entry) => ({ ...entry })),
    // Owner rule 2026-10-18: display only, from the archived invoice the service names.
    original:
      original === null
        ? null
        : {
            productName: original.productName,
            price:
              original.price === null ||
              !currencyCodeSchema.safeParse(original.price.currency).success
                ? null
                : {
                    amount: original.price.amountMinor.toString(),
                    currency: currencyCodeSchema.parse(original.price.currency),
                  },
          },
  };
}

/**
 * One operation, without its lease.
 *
 * `leaseUntil`, `claimedBy` and the worker's own bookkeeping are NOT here: they are how
 * two replicas avoid taking the same row, and an operator reading them would be reading
 * our scheduling rather than their customer's service.
 */
function toOperation(record: OperationRecord): ServiceOperationResponse {
  return {
    id: record.id,
    type: record.type,
    state: record.state,
    attempts: record.attempts,
    failureMessage: record.failureMessage,
    scheduledAt: record.nextAttemptAt === null ? null : record.nextAttemptAt.toISOString(),
    /* When the PROVIDER call began, which is `callStartedAt` — the stamp 4D writes
     * before dialling so a worker that dies mid-call is recoverable. It is the closest
     * true answer to "when did this actually start". */
    startedAt: record.callStartedAt === null ? null : record.callStartedAt.toISOString(),
    completedAt: record.completedAt === null ? null : record.completedAt.toISOString(),
    createdAt: record.createdAt.toISOString(),
  };
}
