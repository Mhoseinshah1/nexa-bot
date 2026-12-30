import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import type { ProductCategoryId } from '@nexa/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  EMPTY_PRODUCT_DISPLAY,
  API_PREFIX,
  AUTH_ROUTES,
  COMMERCE_ERROR_CODES,
  PLATFORM_ERROR_CODES,
  SERVICE_ROUTES,
  SERVICE_LIFECYCLE_ROUTES,
  serviceLifecyclePageSchema,
  SESSION_COOKIE_NAME,
  money,
  serviceListResponseSchema,
  serviceOperationsResponseSchema,
  serviceResponseSchema,
  type ActorContext,
  type BotInstanceId,
  type CorrelationId,
  type OrderId,
  type PanelId,
  type ProductId,
  type UserId,
} from '@nexa/contracts';
import type { ApiApp } from '../../apps/api/src/bootstrap';
import { DrizzleProductRepository } from '../../apps/api/src/modules/commerce/catalog/infrastructure/drizzle-product.repository';
import { DrizzleLegacyAdoptionStore } from '../../apps/api/src/modules/commerce/legacy-adoption/infrastructure/drizzle-legacy-adoption.store';
import { seed, SEED_IDS } from '../../apps/api/src/infrastructure/persistence/seed';
import {
  createApiApp,
  adminActorFor,
  createAdmin,
  makePanelSellable,
  migrateOnce,
  resetDatabase,
  seededCategoryFor,
  tenantA,
  tenantB,
  testConfig,
} from './harness';

/**
 * Services over real HTTP. The READS, which are this file's subject.
 *
 * `docs/phase4h-audit.md` §7 measured what this closes: four `services.*` permissions
 * declared since Phase 2, three seeded roles carrying two of them, real service rows
 * since 4D — and no route at all, so an operator whose role said they could view
 * services was shown a "planned" placeholder.
 *
 * What only exists at this layer:
 *
 *   - the PROJECTION, which is the one place a field the contract does not declare
 *     could become JSON. Three fields must never appear and each is a live credential:
 *     the subscription URL, the subscription ref and the provider client id;
 *   - authorization for an authenticated caller who does not hold `services.view`,
 *     because the Web Admin not drawing a link is not authorization;
 *   - tenant scope taken from the SESSION, which is what makes another tenant's
 *     service id useless rather than merely unlikely;
 *   - the ABSENCE of a transfer. Phase 6A built the operator writes — they are proved
 *     in `service-operations-http.test.ts` — and left transfer unbuilt because its
 *     product rule is undecided. The case at the bottom asserts that by asking.
 */

const ORIGIN = 'https://admin.example.test';

describe('service HTTP surface', () => {
  let api: ApiApp;
  /** A custom role holding `services.view` alone — no system role has exactly that shape. */
  let viewerCookie: string;
  /**
   * A real operator who holds no `services.*` permission at all.
   *
   * `receipt_reviewer`, not `technical` — `technical` is one of the THREE seeded roles
   * that DO carry `services.view`, which the first version of this case used and which
   * therefore asserted nothing. `receipt_reviewer` holds `payments.view`,
   * `receipts.view` and `receipts.review` and nothing else.
   */
  let reviewerCookie: string;
  let panelA: string;
  let products: DrizzleProductRepository;
  let customerA: UserId;
  let owner: ActorContext;
  let ownerB: ActorContext;

  /** The owner actor for whichever tenant a fixture is being built in. */
  const ownerFor = (scope: typeof tenantA): ActorContext =>
    scope.tenantId === tenantA.tenantId ? owner : ownerB;

  const inject = (options: Record<string, unknown>) =>
    api.app
      .getHttpAdapter()
      .getInstance()
      .inject(options as never);

  beforeAll(async () => {
    const config = testConfig();
    await migrateOnce(config.DATABASE_URL);
    api = await createApiApp(config);
  }, 120_000);

  afterAll(async () => {
    await api?.close();
  });

  beforeEach(async () => {
    await resetDatabase(api.container.database.db);
    await seed(api.container.database.db, api.container.cipher);
    api.container.setInstallationTenant(tenantA.tenantId);
    products = new DrizzleProductRepository(api.container.database.db);

    await createAdmin(api.container, tenantA, {
      username: 'reviewer',
      password: 'the-reviewers-password',
      roleKeys: ['receipt_reviewer'],
    });

    const viewerRoleId = api.container.ids.uuid();
    await api.container.database.db.execute(sql`
      INSERT INTO roles (id, tenant_id, key, name, is_system)
      VALUES (${viewerRoleId}, ${tenantA.tenantId}, 'service_viewer', 'Service viewer', false)`);
    await api.container.database.db.execute(sql`
      INSERT INTO role_permissions (tenant_id, role_id, permission_key)
      VALUES (${tenantA.tenantId}, ${viewerRoleId}, 'services.view')`);
    const viewer = await createAdmin(api.container, tenantA, {
      username: 'viewer',
      password: 'the-viewers-password',
    });
    await api.container.database.db.execute(sql`
      INSERT INTO admin_roles (tenant_id, admin_id, role_id)
      VALUES (${tenantA.tenantId}, ${viewer.id}, ${viewerRoleId})`);

    owner = adminActorFor(
      await createAdmin(api.container, tenantA, {
        username: 'owner-services',
        password: 'the-owners-password',
        roleKeys: ['owner'],
      }),
    );

    ownerB = adminActorFor(
      await createAdmin(api.container, tenantB, {
        username: 'owner-services-b',
        password: 'the-owners-password',
        roleKeys: ['owner'],
      }),
    );

    panelA = api.container.ids.uuid();
    await api.container.database.db.execute(sql`
      INSERT INTO panels (id, tenant_id, name, provider_type, base_url, status)
      VALUES (${panelA}, ${tenantA.tenantId}, 'Panel A', 'sanaei', 'https://panel.example.test', 'ACTIVE')`);
    /*
     * Made GENUINELY sellable, not left as a bare row.
     *
     * A panel with no credentials, no activation and no probe cannot create an
     * account, and since this hotfix `decideEligibility` refuses to take money
     * for one. A fixture that expects a sale therefore has to describe a panel
     * that could deliver it; `makePanelSellable` writes the three things a sale
     * now requires, using the production identity function so it cannot drift.
     */
    await makePanelSellable(api.container, tenantA, panelA);

    viewerCookie = await cookieFor('viewer', 'the-viewers-password');
    reviewerCookie = await cookieFor('reviewer', 'the-reviewers-password');
    customerA = await customer(tenantA, SEED_IDS.botA1 as BotInstanceId, '920100');
  });

  async function cookieFor(username: string, password: string): Promise<string> {
    const response = await inject({
      method: 'POST',
      url: `${API_PREFIX}${AUTH_ROUTES.login}`,
      headers: { origin: ORIGIN },
      payload: { username, password },
    });
    const header = String(response.headers['set-cookie'] ?? '');
    const match = new RegExp(`${SESSION_COOKIE_NAME}=([^;]+)`).exec(header);
    if (match === null) throw new Error(`No session cookie for ${username}: ${response.body}`);
    return `${SESSION_COOKIE_NAME}=${match[1] as string}`;
  }

  const systemActor = (correlationId: string): ActorContext => ({
    type: 'SYSTEM_JOB',
    id: null,
    label: 'telegram-update:test',
    surface: 'TELEGRAM',
    correlationId: correlationId as CorrelationId,
  });

  async function customer(
    scope: typeof tenantA,
    botInstanceId: BotInstanceId,
    telegramUserId: string,
  ): Promise<UserId> {
    const { customer: record } = await api.container.customers.resolveFromUpdate(
      scope,
      systemActor(`resolve-${telegramUserId}`),
      {
        intake: 'INTERNAL',
        idempotencyKey: `resolve-${telegramUserId}`,
        telegramUserId,
        from: { id: Number(telegramUserId), first_name: 'زهرا' },
        botInstanceId,
      },
    );
    return record.id;
  }

  /**
   * A real service row, produced the way the product produces one: a settled order.
   *
   * Not an INSERT. The projection is what this file tests, and a hand-written row is a
   * row whose shape the test author chose — the defect `docs/real-panel-acceptance.md`
   * records one layer down, where a fake and an adapter this repository wrote could
   * only prove they agreed with each other.
   */
  async function serviceFor(
    key: string,
    where: { scope: typeof tenantA; panelId: string; customerId: UserId } = {
      scope: tenantA,
      panelId: panelA,
      customerId: customerA,
    },
  ): Promise<{ serviceId: string; orderId: OrderId }> {
    const { scope, panelId, customerId } = where;
    const product = await products.create(scope, {
      id: api.container.ids.uuid() as ProductId,
      draft: {
        title: 'پلن پایه',
        description: null,
        audience: 'EVERYONE',
        sortOrder: 10,
        panelId: panelId as PanelId,
        /*
         * The category of the tenant this product is written for, never a fixed one.
         * `products_tenant_category_fk` is composite, so a tenant B product filed
         * under tenant A's category is refused by the database — turning a
         * cross-tenant isolation test into a foreign-key error instead of the
         * assertion it was written to make.
         */
        categoryId: seededCategoryFor(scope) as ProductCategoryId,
        specification: { durationDays: 30, trafficBytes: 53_687_091_200n, deviceLimit: 2 },
        price: money(250_000n, 'IRT'),
        display: EMPTY_PRODUCT_DISPLAY,
      },
      now: api.container.clock.now(),
    });
    await products.setStatus(scope, product.id, 'INACTIVE', 'ACTIVE', api.container.clock.now());
    const draft = await api.container.orders.createDraft(scope, systemActor(key), {
      idempotencyKey: `${key}-draft`,
      customerId,
      productId: product.id,
    });
    const confirmed = await api.container.orders.confirm(scope, systemActor(key), {
      idempotencyKey: `${key}-confirm`,
      customerId,
      orderId: draft.id,
    });
    await api.container.wallet.adjust(scope, ownerFor(scope), customerId, {
      idempotencyKey: `${key}-credit`,
      direction: 'CREDIT',
      amountMinor: 500_000n,
      currency: 'IRT',
      note: 'fixture',
    });
    await api.container.payments.settleFromWallet(scope, systemActor(key), customerId, {
      idempotencyKey: `${key}-pay`,
      orderId: confirmed.id,
    });
    const rows = (await api.container.database.db.execute(
      sql`SELECT id FROM services WHERE order_id = ${confirmed.id}` as never,
    )) as unknown as { rows: { id: string }[] };
    const serviceId = rows.rows[0]?.id;
    if (serviceId === undefined) throw new Error('settlement produced no service');
    return { serviceId, orderId: confirmed.id };
  }

  /**
   * A service that tenant B genuinely OWNS, built the same way tenant A's is.
   *
   * The first version of these cases re-homed a tenant A service with an `UPDATE`, and
   * the database refused it both ways round: `provisioning_operations_service_fk` is
   * composite on `(tenant_id, service_id)`, so moving the service orphans its
   * operations and moving the operations first points them at a service that is not yet
   * there. The foreign key doing exactly its job.
   *
   * Building the row properly is better than working around it. A hand-moved row is a
   * row in a state the product cannot produce, and a tenancy case that proves isolation
   * against an impossible row proves less than it appears to.
   */
  async function foreignService(key: string): Promise<string> {
    const panelB = api.container.ids.uuid();
    await api.container.database.db.execute(sql`
      INSERT INTO panels (id, tenant_id, name, provider_type, base_url, status)
      VALUES (${panelB}, ${tenantB.tenantId}, 'Panel B', 'sanaei', 'https://b.example.test', 'ACTIVE')`);
    /*
     * Made GENUINELY sellable, not left as a bare row.
     *
     * A panel with no credentials, no activation and no probe cannot create an
     * account, and since this hotfix `decideEligibility` refuses to take money
     * for one. A fixture that expects a sale therefore has to describe a panel
     * that could deliver it; `makePanelSellable` writes the three things a sale
     * now requires, using the production identity function so it cannot drift.
     */
    await makePanelSellable(api.container, tenantB, panelB);
    const customerB = await customer(tenantB, SEED_IDS.botB1 as BotInstanceId, '920900');
    const { serviceId } = await serviceFor(key, {
      scope: tenantB,
      panelId: panelB,
      customerId: customerB,
    });
    return serviceId;
  }

  /** The envelope is `{ error: { code, ... } }`; a top-level `code` is `undefined`. */
  const errorCodeOf = (body: string): unknown =>
    (JSON.parse(body) as { error?: { code?: unknown } }).error?.code;

  const get = (path: string, cookie: string) =>
    inject({ method: 'GET', url: `${API_PREFIX}${path}`, headers: { cookie, origin: ORIGIN } });

  // -------------------------------------------------------------------------
  // The projection
  // -------------------------------------------------------------------------

  it('scopes the lifecycle queue to the tenant and protects the warning command', async () => {
    const { serviceId } = await serviceFor('lifecycle-http');
    const foreign = await foreignService('lifecycle-other');
    await api.container.database.db.execute(sql`
      UPDATE services SET state='ACTIVE',provisioned_at=now(), traffic_used_bytes=traffic_limit_bytes,
        usage_synced_at=now(),auto_delete_legacy=true WHERE id IN (${serviceId},${foreign})`);
    const url = SERVICE_LIFECYCLE_ROUTES.list + '?filter=TRAFFIC';
    expect((await get(url, reviewerCookie)).statusCode).toBe(403);
    const response = await get(url, viewerCookie);
    expect(response.statusCode).toBe(200);
    expect(serviceLifecyclePageSchema.parse(JSON.parse(response.body))).toMatchObject({
      tenantId: tenantA.tenantId,
      items: [{ serviceId, traffic: true, legacy: true }],
      next: null,
    });
    for (const secret of [
      'subscriptionUrl',
      'subscriptionRef',
      'providerClientId',
      'providerUsername',
      foreign,
    ])
      expect(response.body).not.toContain(secret);
    expect(
      (await get(SERVICE_LIFECYCLE_ROUTES.list + '?filter=HISTORY', viewerCookie)).statusCode,
    ).toBe(200);
    expect((await get(url + '&filter=DRAFT', viewerCookie)).statusCode).toBe(400);
    const denied = await inject({
      method: 'POST',
      url: API_PREFIX + SERVICE_LIFECYCLE_ROUTES.retry,
      headers: { cookie: reviewerCookie, origin: ORIGIN },
      payload: { runId: serviceId, evidence: 'FAILED', idempotencyKey: 'warning-review-denied' },
    });
    expect(denied.statusCode).toBe(403);
  });

  it('lists a service without any of the three credentials', async () => {
    /*
     * The assertion this whole surface turns on.
     *
     * `subscriptionUrl`, `subscriptionRef` and `providerClientId` are bearer
     * capabilities: the first two fetch a working configuration and the third is what
     * a customer's configuration authenticates with. ADR-0023's rule for a panel
     * password is the same rule — a credential travels ONE way — and a list is the
     * worst place to break it, because one request would hand out every customer's
     * live configuration at once.
     *
     * Asserted against the RAW body, not the parsed one: a schema that does not declare
     * a field also does not strip it, and `JSON.parse` would keep it.
     */
    const { serviceId } = await serviceFor('svc-list');

    const response = await get(SERVICE_ROUTES.list, viewerCookie);
    expect(response.statusCode).toBe(200);
    for (const secret of ['subscriptionUrl', 'subscriptionRef', 'providerClientId']) {
      expect(response.body, `the list leaked ${secret}`).not.toContain(secret);
    }

    const body = serviceListResponseSchema.parse(JSON.parse(response.body));
    expect(body.services.map((s) => s.id)).toEqual([serviceId]);
    const [service] = body.services;
    /* The handle an operator types into the panel IS returned. It is not a secret. */
    expect(service?.providerUsername).not.toBe('');
    /* And whether there is something to send, which is all an operator needs. */
    expect(typeof service?.hasSubscription).toBe('boolean');
  });

  it('returns the detail without any of the three credentials either', async () => {
    /*
     * The absence on the list is not a paging optimisation. A detail that carried the
     * URL would make the list's omission a speed bump rather than a rule.
     */
    const { serviceId } = await serviceFor('svc-detail');

    const response = await get(SERVICE_ROUTES.detail(serviceId), viewerCookie);
    expect(response.statusCode).toBe(200);
    for (const secret of ['subscriptionUrl', 'subscriptionRef', 'providerClientId']) {
      expect(response.body, `the detail leaked ${secret}`).not.toContain(secret);
    }

    const body = serviceResponseSchema.parse(JSON.parse(response.body));
    expect(body.service.id).toBe(serviceId);
    /* The two counters that answer "why has this customer not had their link". */
    expect(body.service.deliveryAttempts).toBeGreaterThanOrEqual(0);
  });

  it('keeps delivery on its own axis', async () => {
    /*
     * `state` and `deliveryState` are two fields because they are two facts. 4D's
     * `recordDelivery` exists so a failed Telegram send cannot move a service out of
     * `ACTIVE`; a response that collapsed them would make a provisioned account whose
     * message bounced look unprovisioned, and the obvious remedy for that is to
     * provision it again — a second paid-for account on somebody's panel.
     */
    const { serviceId } = await serviceFor('svc-axes');
    const body = serviceResponseSchema.parse(
      JSON.parse((await get(SERVICE_ROUTES.detail(serviceId), viewerCookie)).body),
    );
    expect(body.service.state).toBe('PENDING_PROVISION');
    expect(body.service.deliveryState).toBe('PENDING');
  });

  it('returns byte counts as text', async () => {
    /* JSON has one number type and a byte count passes 2^53. */
    const { serviceId } = await serviceFor('svc-bytes');
    const raw = JSON.parse(
      (await get(SERVICE_ROUTES.detail(serviceId), viewerCookie)).body,
    ) as Record<string, Record<string, unknown>>;
    expect(typeof raw['service']?.['trafficLimitBytes']).toBe('string');
    expect(typeof raw['service']?.['trafficUsedBytes']).toBe('string');
  });

  // -------------------------------------------------------------------------
  // Operations
  // -------------------------------------------------------------------------

  it('lists what has been attempted on one service', async () => {
    /*
     * The question an operator actually arrives with. A settled order plans a
     * `PROVISION`, so a freshly paid service has exactly one.
     */
    const { serviceId } = await serviceFor('svc-ops');
    const response = await get(SERVICE_ROUTES.operations(serviceId), viewerCookie);
    expect(response.statusCode).toBe(200);
    const body = serviceOperationsResponseSchema.parse(JSON.parse(response.body));
    expect(body.operations.map((o) => o.type)).toEqual(['PROVISION']);
    expect(body.operations[0]?.state).toBe('PLANNED');
    /*
     * The BOUND travels with the rows (WP3).
     *
     * A client that hard-coded fifty would print a truncation notice that stopped being
     * true the moment the bound moved, and one that inferred truncation from
     * `length === limit` would be wrong for the service that has exactly fifty. One
     * `PROVISION` is well inside the bound, so `hasMore` is false and the figure is the
     * server's own.
     */
    expect(body.limit).toBe(50);
    expect(body.hasMore).toBe(false);
    /* The worker's own bookkeeping is not an operator's business. */
    for (const internal of ['leaseUntil', 'claimedBy']) {
      expect(response.body, `the operations list leaked ${internal}`).not.toContain(internal);
    }
  });

  it("answers operations for another tenant's service as unknown, not as empty", async () => {
    /*
     * `listForService` takes a scope and a service id, so a foreign id would return an
     * empty list — which reads as "nothing has been attempted" rather than "this is not
     * yours". Going through the service read first makes the answer SERVICE_NOT_FOUND,
     * the same answer an id that does not exist gets.
     */
    const serviceId = await foreignService('svc-foreign-ops');

    const response = await get(SERVICE_ROUTES.operations(serviceId), viewerCookie);
    expect(response.statusCode).toBe(404);
    expect(errorCodeOf(response.body)).toBe(COMMERCE_ERROR_CODES.SERVICE_NOT_FOUND);
  });

  // -------------------------------------------------------------------------
  // Authorization and scope
  // -------------------------------------------------------------------------

  it('refuses an authenticated operator who does not hold services.view', async () => {
    /*
     * The Web Admin not drawing a link is not authorization. `receipt_reviewer` is a
     * real seeded role with a real session and no `services.*` permission at all.
     *
     * The first version used `technical`, which is one of the three seeded roles that
     * DO hold `services.view` — so it asserted nothing and passed with a 200. A
     * negative authorization case that picks the wrong role is worse than no case,
     * because it reads as coverage.
     */
    await serviceFor('svc-authz');
    for (const path of [SERVICE_ROUTES.list, SERVICE_ROUTES.detail(api.container.ids.uuid())]) {
      const response = await get(path, reviewerCookie);
      expect(response.statusCode).toBe(403);
      expect(errorCodeOf(response.body)).toBe(PLATFORM_ERROR_CODES.PERMISSION_DENIED);
    }
  });

  it('refuses an unauthenticated caller', async () => {
    const response = await inject({
      method: 'GET',
      url: `${API_PREFIX}${SERVICE_ROUTES.list}`,
      headers: { origin: ORIGIN },
    });
    expect(response.statusCode).toBe(401);
  });

  it("cannot reach another tenant's service, and says only that it is unknown", async () => {
    const serviceId = await foreignService('svc-foreign');

    const response = await get(SERVICE_ROUTES.detail(serviceId), viewerCookie);
    expect(response.statusCode).toBe(404);
    expect(errorCodeOf(response.body)).toBe(COMMERCE_ERROR_CODES.SERVICE_NOT_FOUND);

    /* And it is absent from the list, not merely unreadable by id. */
    const list = serviceListResponseSchema.parse(
      JSON.parse((await get(SERVICE_ROUTES.list, viewerCookie)).body),
    );
    expect(list.services.map((s) => s.id)).not.toContain(serviceId);
  });

  it('answers a malformed id as unknown rather than failing at the cast', async () => {
    const response = await get(SERVICE_ROUTES.detail('not-a-uuid'), viewerCookie);
    expect(response.statusCode).toBe(404);
    expect(errorCodeOf(response.body)).toBe(COMMERCE_ERROR_CODES.SERVICE_NOT_FOUND);
  });

  // -------------------------------------------------------------------------
  // Paging
  // -------------------------------------------------------------------------

  it('pages without repeating a row whose created_at carries microseconds', async () => {
    /*
     * The defect this surface would otherwise have exposed.
     *
     * `ServiceCursor.createdAt` was a `Date` until 4H, and `timestamptz` keeps
     * microseconds while a JavaScript `Date` keeps milliseconds — the driver truncates
     * rather than rounds, so the cursor lands strictly OUTSIDE the row it was built
     * from and the tuple comparison lets that row back in. `CustomerCursor` carries the
     * same measurement; this is the first caller that could see it.
     *
     * The microseconds are written by hand because a settled order stamps a millisecond
     * `Clock.now()`. That is the point: the rows that trigger it are the ones a restore,
     * an import or an ops script created, which is exactly the set nobody tests.
     */
    const older = await serviceFor('svc-page-1');
    const newer = await serviceFor('svc-page-2');
    await api.container.database.db.execute(sql`
      UPDATE services SET created_at = '2026-01-01T00:00:00.000123Z'::timestamptz
       WHERE id = ${older.serviceId}`);
    await api.container.database.db.execute(sql`
      UPDATE services SET created_at = '2026-01-01T00:00:01.000456Z'::timestamptz
       WHERE id = ${newer.serviceId}`);

    const pageOne = serviceListResponseSchema.parse(
      JSON.parse((await get(`${SERVICE_ROUTES.list}?limit=1`, viewerCookie)).body),
    );
    /* NEWEST first — owner revision 13, and the sentence `/services` prints. */
    expect(pageOne.services.map((s) => s.id)).toEqual([newer.serviceId]);
    expect(pageOne.nextCursor).not.toBeNull();

    const pageTwo = serviceListResponseSchema.parse(
      JSON.parse(
        (
          await get(
            `${SERVICE_ROUTES.list}?limit=1&cursor=${encodeURIComponent(pageOne.nextCursor ?? '')}`,
            viewerCookie,
          )
        ).body,
      ),
    );
    /* The OLDER service, not the newer one again. */
    expect(pageTwo.services.map((s) => s.id)).toEqual([older.serviceId]);

    /*
     * And the traversal TERMINATES.
     *
     * `limit=1` is the shape that turns a truncated cursor into an endless list: every
     * page re-serves the row the cursor was built from, `nextCursor` is never null, and
     * an operator pages for ever through two services. Asserted rather than assumed,
     * because the two assertions above would both pass on a cursor that was one
     * microsecond wide in the other direction.
     */
    expect(pageTwo.nextCursor).toBeNull();
  });

  /**
   * Owner revision 13, asserted against the ROWS rather than against the copy.
   *
   * `/users`, `/orders` and `/products` page ASCENDING, and this list deliberately does
   * not: the owner fixed `created_at` descending for services before the surface was
   * built, and `/services` prints that rule in words on the page. A test that only
   * checked the sentence would let the sentence and the data disagree, which is the
   * exact failure mode `docs/conventions.md` calls a truthful-UI defect.
   */
  it('serves the newest service first', async () => {
    const first = await serviceFor('svc-order-1');
    const second = await serviceFor('svc-order-2');
    const third = await serviceFor('svc-order-3');
    await api.container.database.db.execute(sql`
      UPDATE services SET created_at = '2026-02-01T00:00:00Z'::timestamptz
       WHERE id = ${first.serviceId}`);
    await api.container.database.db.execute(sql`
      UPDATE services SET created_at = '2026-02-02T00:00:00Z'::timestamptz
       WHERE id = ${second.serviceId}`);
    await api.container.database.db.execute(sql`
      UPDATE services SET created_at = '2026-02-03T00:00:00Z'::timestamptz
       WHERE id = ${third.serviceId}`);

    const page = serviceListResponseSchema.parse(
      JSON.parse((await get(SERVICE_ROUTES.list, viewerCookie)).body),
    );
    expect(page.services.map((s) => s.id)).toEqual([
      third.serviceId,
      second.serviceId,
      first.serviceId,
    ]);
  });

  it('filters by state and by customer', async () => {
    const { serviceId } = await serviceFor('svc-filter');
    const other = await customer(tenantA, SEED_IDS.botA1 as BotInstanceId, '920101');

    const byState = serviceListResponseSchema.parse(
      JSON.parse((await get(`${SERVICE_ROUTES.list}?state=ACTIVE`, viewerCookie)).body),
    );
    expect(byState.services, 'nothing has provisioned yet').toHaveLength(0);

    const byCustomer = serviceListResponseSchema.parse(
      JSON.parse((await get(`${SERVICE_ROUTES.list}?customerId=${customerA}`, viewerCookie)).body),
    );
    expect(byCustomer.services.map((s) => s.id)).toEqual([serviceId]);

    const byOther = serviceListResponseSchema.parse(
      JSON.parse((await get(`${SERVICE_ROUTES.list}?customerId=${other}`, viewerCookie)).body),
    );
    expect(byOther.services).toHaveLength(0);
  });

  // -------------------------------------------------------------------------
  // The tabs and the original purchase date (Track 3 §3)
  // -------------------------------------------------------------------------

  /** Ends a service the way a deletion leaves it: TERMINATED, with its stamp. */
  const terminate = async (serviceId: string): Promise<void> => {
    await api.container.database.db.execute(sql`
      UPDATE services SET state = 'TERMINATED', terminated_at = now() WHERE id = ${serviceId}`);
  };

  const listOf = async (query: string): Promise<{ ids: string[]; nextCursor: string | null }> => {
    const response = await get(`${SERVICE_ROUTES.list}${query}`, viewerCookie);
    expect(response.statusCode, response.body).toBe(200);
    const page = serviceListResponseSchema.parse(JSON.parse(response.body));
    return { ids: page.services.map((s) => s.id), nextCursor: page.nextCursor };
  };

  /**
   * A live service ADOPTED by the one-time import, written by the import's OWN store — not an
   * INSERT this file chose — so the trigger is proved against the statement the importer sends:
   * the service row carries `created_at = now` (the adoption) and only the order carries the
   * purchase date the previous bot recorded.
   */
  async function adoptedService(key: string, purchasedAt: Date, now: Date): Promise<string> {
    const product = await products.create(tenantA, {
      id: api.container.ids.uuid() as ProductId,
      draft: {
        title: 'پلن قدیمی',
        description: null,
        audience: 'EVERYONE',
        sortOrder: 10,
        panelId: panelA as PanelId,
        categoryId: seededCategoryFor(tenantA) as ProductCategoryId,
        specification: { durationDays: 30, trafficBytes: 53_687_091_200n, deviceLimit: 2 },
        price: money(250_000n, 'IRT'),
        display: EMPTY_PRODUCT_DISPLAY,
      },
      now: api.container.clock.now(),
    });
    const serviceId = api.container.ids.uuid();
    const store = new DrizzleLegacyAdoptionStore(api.container.database.db);
    await api.container.database.db.transaction(async (tx) => {
      await store.insertAdoption(
        tenantA,
        {
          orderId: api.container.ids.uuid(),
          serviceId,
          reservationId: api.container.ids.uuid(),
          customerId: customerA,
          panelId: panelA,
          productId: product.id,
          line: {
            title: 'پلن قدیمی',
            durationDays: 30,
            trafficBytes: 53_687_091_200n,
            deviceLimit: null,
          },
          currency: 'IRT',
          settledAt: purchasedAt,
          service: {
            state: 'ACTIVE',
            providerUsername: `legacy${key}`,
            subscriptionRef: randomBytes(16).toString('hex'),
            providerClientId: randomUUID(),
            subscriptionUrl: null,
            expiresAt: null,
            trafficLimitBytes: 0n,
            trafficUsedBytes: 0n,
            usageSyncedAt: now,
          },
          reservation: { namespaceKey: `test:${key}`, username: `legacy${key}` },
          sourceRef: `invoice:${key}`,
          now,
        },
        { tx, scope: tenantA } as never,
      );
    });
    return serviceId;
  }

  it('orders an imported service by its ORIGINAL purchase, never by the import', async () => {
    const recent = await serviceFor('svc-started-1');
    await api.container.database.db.execute(sql`
      UPDATE services SET created_at = '2026-09-01T00:00:00Z'::timestamptz
       WHERE id = ${recent.serviceId}`);
    // Adopted TODAY (created_at), bought a year ago (the order's settled_at).
    const imported = await adoptedService(
      '7001',
      new Date('2025-10-01T08:00:00.000Z'),
      new Date('2026-10-18T09:00:00.000Z'),
    );

    const response = await get(SERVICE_ROUTES.list, viewerCookie);
    const page = serviceListResponseSchema.parse(JSON.parse(response.body));
    /*
     * Ordered by `created_at` the import would be FIRST — "today" — above a service bought
     * last month. By the original purchase it is last.
     */
    expect(page.services.map((s) => s.id)).toEqual([recent.serviceId, imported]);
    const row = page.services.find((s) => s.id === imported);
    expect(row?.originalStartedAt).toBe('2025-10-01T08:00:00.000Z');
    expect(row?.createdAt).toBe('2026-10-18T09:00:00.000Z');
    // A service this installation made starts when it was made.
    const native = page.services.find((s) => s.id === recent.serviceId);
    expect(native?.originalStartedAt).toBe('2026-09-01T00:00:00.000Z');
  });

  it('fills the original date for an import on INSERT, and leaves a NEXA row alone', async () => {
    const native = await serviceFor('svc-started-native');
    const imported = await adoptedService(
      '7002',
      new Date('2025-06-01T00:00:00.000Z'),
      new Date('2026-10-18T09:00:00.000Z'),
    );
    // Bought and adopted at one instant: nothing earlier to record.
    const sameDay = await adoptedService(
      '7003',
      new Date('2026-10-18T09:00:00.000Z'),
      new Date('2026-10-18T09:00:00.000Z'),
    );
    const { rows } = (await api.container.database.db.execute(sql`
      SELECT id, original_started_at IS NULL AS unset,
             to_char(original_started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day
        FROM services WHERE id IN (${native.serviceId}, ${imported}, ${sameDay})`)) as unknown as {
      rows: { id: string; unset: boolean; day: string | null }[];
    };
    const byId = new Map(rows.map((row) => [row.id, row]));
    expect(byId.get(imported)).toMatchObject({ unset: false, day: '2025-06-01' });
    expect(byId.get(native.serviceId)?.unset).toBe(true);
    expect(byId.get(sameDay)?.unset).toBe(true);
  });

  it('backfills the services imported before the column existed, and only those', async () => {
    const native = await serviceFor('svc-backfill-native');
    const imported = await adoptedService(
      '7004',
      new Date('2025-03-01T00:00:00.000Z'),
      new Date('2026-10-18T09:00:00.000Z'),
    );
    // As a row written by the release before this one: no original date at all.
    await api.container.database.db.execute(sql`
      UPDATE services SET original_started_at = NULL WHERE id = ${imported}`);

    // The migration's OWN backfill, read from the file that ships, not retyped here.
    const file = readFileSync(
      join(__dirname, '../../apps/api/drizzle/0255_service_original_started.sql'),
      'utf8',
    );
    const backfill = file
      .split('--> statement-breakpoint')
      .map((part) => part.trim())
      .find((part) => /^(--[^\n]*\n)*UPDATE services/.test(part));
    expect(backfill, 'the migration has no backfill statement').toBeDefined();
    await api.container.database.db.execute(sql.raw(backfill ?? ''));

    const { rows } = (await api.container.database.db.execute(sql`
      SELECT id, to_char(original_started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day
        FROM services WHERE id IN (${native.serviceId}, ${imported})`)) as unknown as {
      rows: { id: string; day: string | null }[];
    };
    const byId = new Map(rows.map((row) => [row.id, row.day]));
    expect(byId.get(imported)).toBe('2025-03-01');
    expect(byId.get(native.serviceId)).toBeNull();
  });

  it('shows live services, ended services or both, as the tab asks', async () => {
    const live = await serviceFor('svc-tab-live');
    const ended = await serviceFor('svc-tab-ended');
    const expired = await serviceFor('svc-tab-expired');
    await terminate(ended.serviceId);
    // EXPIRED is renewable, so it is LIVE: only a terminal state is ended.
    await api.container.database.db.execute(sql`
      UPDATE services SET state = 'EXPIRED', provisioned_at = now() WHERE id = ${expired.serviceId}`);

    expect(new Set((await listOf('?lifecycle=LIVE')).ids)).toEqual(
      new Set([live.serviceId, expired.serviceId]),
    );
    expect((await listOf('?lifecycle=ENDED')).ids).toEqual([ended.serviceId]);
    const all = new Set([live.serviceId, ended.serviceId, expired.serviceId]);
    expect(new Set((await listOf('?lifecycle=ALL')).ids)).toEqual(all);
    // Absent is ALL, so a caller from the previous release keeps its answer.
    expect(new Set((await listOf('')).ids)).toEqual(all);
    // A tab composes with the other filters rather than replacing them.
    expect((await listOf('?lifecycle=ENDED&state=PENDING_PROVISION')).ids).toEqual([]);
  });

  it('refuses a lifecycle the contract does not name', async () => {
    const response = await get(`${SERVICE_ROUTES.list}?lifecycle=ACTIVE`, viewerCookie);
    expect(response.statusCode).toBe(400);
  });

  it('pages a tab by the original date, every row exactly once, ties broken by id', async () => {
    const made: string[] = [];
    for (const key of ['a', 'b', 'c', 'd'])
      made.push((await serviceFor(`svc-keyset-${key}`)).serviceId);
    const ended = await serviceFor('svc-keyset-ended');
    await terminate(ended.serviceId);
    // Two share an instant to the microsecond; one carries an earlier ORIGINAL date.
    await api.container.database.db.execute(sql`
      UPDATE services SET created_at = '2026-05-01T00:00:00.000123Z'::timestamptz
       WHERE id IN (${made[0]}, ${made[1]})`);
    await api.container.database.db.execute(sql`
      UPDATE services SET created_at = '2026-05-02T00:00:00Z'::timestamptz WHERE id = ${made[2]}`);
    await api.container.database.db.execute(sql`
      UPDATE services SET created_at = '2026-10-01T00:00:00Z'::timestamptz,
                          original_started_at = '2026-04-01T00:00:00.000456Z'::timestamptz
       WHERE id = ${made[3]}`);

    const seen: string[] = [];
    let cursor: string | null = null;
    for (let guard = 0; guard < 10; guard += 1) {
      const page = await listOf(
        `?lifecycle=LIVE&limit=1${cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`}`,
      );
      seen.push(...page.ids);
      cursor = page.nextCursor;
      if (cursor === null) break;
    }
    const tied = [made[0]!, made[1]!].sort().reverse();
    expect(seen).toEqual([made[2], ...tied, made[3]]);
  });

  // -------------------------------------------------------------------------
  // The lookup an operator actually arrives with (WP3)
  // -------------------------------------------------------------------------

  /** The name the settlement minted, read back the way a support conversation gets it. */
  const usernameOf = async (serviceId: string): Promise<string> => {
    const rows = (await api.container.database.db.execute(
      sql`SELECT provider_username FROM services WHERE id = ${serviceId}` as never,
    )) as unknown as { rows: { provider_username: string }[] };
    const found = rows.rows[0]?.provider_username;
    if (found === undefined) throw new Error('no such service');
    return found;
  };

  it('finds one service by the exact name on its panel, in either case', async () => {
    /*
     * The whole point of WP3's first item. A customer writes "my account nx… stopped
     * working", and until this existed that string — the only handle their message
     * ever contains — matched no search on either surface.
     *
     * Asked TWICE, lowercase and uppercased, because the fold happens once at the
     * boundary and a caller typing what they were sent must reach the same row. A
     * second, quieter fold in a repository or a client is what `ServiceSearch` names as
     * the way two opinions about a username start.
     */
    const { serviceId } = await serviceFor('svc-by-name');
    const username = await usernameOf(serviceId);

    for (const typed of [username, username.toUpperCase()]) {
      const body = serviceListResponseSchema.parse(
        JSON.parse(
          (await get(`${SERVICE_ROUTES.list}?providerUsername=${typed}`, viewerCookie)).body,
        ),
      );
      expect(
        body.services.map((service) => service.id),
        `typed as ${typed}`,
      ).toEqual([serviceId]);
    }
  });

  it('answers a PREFIX of a name with nothing, rather than with the account it names', async () => {
    /*
     * The rule that decides the whole shape of this filter, asserted rather than
     * commented: a prefix search over account names is an ENUMERATION of a panel's
     * accounts, and every row it would return leads to a subscription URL that is a
     * bearer capability.
     *
     * The prefix used here is deliberately one the schema ACCEPTS — six characters of
     * `[a-z0-9]` is a well-formed provider username — so this measures the repository's
     * equality and not the validator. A `like` in place of the `eq` returns the service
     * and this fails.
     */
    const { serviceId } = await serviceFor('svc-prefix');
    const username = await usernameOf(serviceId);

    const body = serviceListResponseSchema.parse(
      JSON.parse(
        (await get(`${SERVICE_ROUTES.list}?providerUsername=${username.slice(0, 6)}`, viewerCookie))
          .body,
      ),
    );
    expect(body.services).toHaveLength(0);
  });

  it("cannot find another tenant's service by the name on its panel", async () => {
    /*
     * The username namespace is derived from the PROVIDER and HOST and is deliberately
     * not tenant-scoped, so two tenants pointing at one machine share it — which means
     * a name is exactly the sort of handle that could cross a tenant boundary if the
     * lookup were not scoped. The index leads with `tenant_id` and so does the query.
     */
    const foreignId = await foreignService('svc-foreign-name');
    const username = await usernameOf(foreignId);

    const body = serviceListResponseSchema.parse(
      JSON.parse(
        (await get(`${SERVICE_ROUTES.list}?providerUsername=${username}`, viewerCookie)).body,
      ),
    );
    expect(body.services).toHaveLength(0);
  });

  it('refuses a lookup that is not a name this product stores', async () => {
    /*
     * Refused at the schema, as a malformed REQUEST, rather than spent as a query that
     * finds nothing. `@zahra` is what somebody pastes when they mean a Telegram
     * username, and answering it with an empty list would say "no such service" about a
     * string that could never be one.
     */
    const response = await get(`${SERVICE_ROUTES.list}?providerUsername=@zahra`, viewerCookie);
    expect(response.statusCode).toBe(400);
    /*
     * `request.invalid` is the boundary's OWN code for a body or query the schema
     * rejected, not a commerce one: nothing about services has been consulted yet, and
     * saying `commerce.service_not_found` here would report a fact this request never
     * established.
     */
    expect(errorCodeOf(response.body)).toBe('request.invalid');
  });

  it('refuses the name lookup for an operator who does not hold services.view', async () => {
    /*
     * A new filter is a new way to ask, and it is charged by the same key: the guard
     * runs inside `ServiceAdminService.list` before the search reaches a repository, so
     * an operator without `services.view` cannot use this to learn whether a name
     * exists here.
     */
    const { serviceId } = await serviceFor('svc-name-denied');
    const username = await usernameOf(serviceId);

    const response = await get(
      `${SERVICE_ROUTES.list}?providerUsername=${username}`,
      reviewerCookie,
    );
    expect(response.statusCode).toBe(403);
  });

  // -------------------------------------------------------------------------
  // What is deliberately not here
  // -------------------------------------------------------------------------

  it('offers no transfer, and asserts that by asking for one', async () => {
    /*
     * `services.transfer` is still a declared permission with NO endpoint, and that is
     * asserted by ASKING rather than by a comment.
     *
     * Phase 6A built the terminate this case used to forbid, along with six more
     * operator actions — `service-operations-http.test.ts` is where they are proved.
     * Package F settled the transfer rule and built the CUSTOMER's transfer, from the bot
     * (`service-transfer.test.ts`). An OPERATOR transfer was not asked for, so there is
     * still no route, and a route that appeared unasked would be a write path with none
     * of the customer path's refusals.
     *
     * The three verbs against the detail path stay here too. Nothing in this release
     * edits a service row through it, and a `PATCH` that quietly appeared would be a
     * write path with none of the refusals the action routes apply.
     */
    const { serviceId } = await serviceFor('svc-nowrite');
    const attempts = [
      { method: 'POST', url: SERVICE_ROUTES.detail(serviceId) },
      { method: 'DELETE', url: SERVICE_ROUTES.detail(serviceId) },
      { method: 'PATCH', url: SERVICE_ROUTES.detail(serviceId) },
      { method: 'POST', url: `${SERVICE_ROUTES.detail(serviceId)}/transfer` },
    ];
    for (const attempt of attempts) {
      const response = await inject({
        method: attempt.method,
        url: `${API_PREFIX}${attempt.url}`,
        headers: { cookie: viewerCookie, origin: ORIGIN },
        payload: {},
      });
      expect(
        response.statusCode,
        `${attempt.method} ${attempt.url} is routed and must not be`,
      ).toBe(404);
    }

    /*
     * And the seven that ARE routed, named here so this case cannot go on passing by
     * the routes having been removed. A 404 from one of these would mean the surface
     * lost an action; they answer 403 because this session holds `services.view` alone.
     */
    for (const action of [
      SERVICE_ROUTES.syncUsage(serviceId),
      SERVICE_ROUTES.resend(serviceId),
      SERVICE_ROUTES.retryProvision(serviceId),
      SERVICE_ROUTES.reconcile(serviceId),
      SERVICE_ROUTES.suspend(serviceId),
      SERVICE_ROUTES.resume(serviceId),
    ]) {
      const response = await inject({
        method: 'POST',
        url: `${API_PREFIX}${action}`,
        headers: { cookie: viewerCookie, origin: ORIGIN },
        payload: { idempotencyKey: 'viewer-attempt-01' },
      });
      expect(response.statusCode, `${action} must be routed`).toBe(403);
    }
    const terminate = await inject({
      method: 'POST',
      url: `${API_PREFIX}${SERVICE_ROUTES.terminate(serviceId)}`,
      headers: { cookie: viewerCookie, origin: ORIGIN },
      payload: { idempotencyKey: 'viewer-attempt-01', confirm: 'TERMINATE' },
    });
    expect(terminate.statusCode, 'terminate must be routed').toBe(403);
  });
});
