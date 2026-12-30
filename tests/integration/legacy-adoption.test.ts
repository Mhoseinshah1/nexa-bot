import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  BYTES_PER_GB,
  COMMERCE_ERROR_CODES,
  EMPTY_PRODUCT_DISPLAY,
  isNexaError,
  money,
  systemJobActor,
  type ActorContext,
  type CorrelationId,
  type OrderId,
  type PanelId,
  type ProductCategoryId,
  type ProductId,
  type TenantContext,
  type UserId,
} from '@nexa/contracts';
import { DrizzleEndedServicesRepository } from '../../apps/api/src/modules/platform/legacy-materialize/infrastructure/drizzle-ended-services.repository';
import { DrizzleLegacyImportRepository } from '../../apps/api/src/modules/platform/legacy-import/infrastructure/drizzle-legacy-import.repository';
import { DrizzleProductRepository } from '../../apps/api/src/modules/commerce/catalog/infrastructure/drizzle-product.repository';
import { DrizzlePanelCapacityRepository } from '../../apps/api/src/modules/platform/panels/infrastructure/drizzle-panel-capacity.repository';
import type {
  AdoptionInventoryMatch,
  AdoptionRuntimeFacts,
  LegacyAdoptionCommand,
  LegacyAdoptionOutcome,
} from '../../apps/api/src/modules/commerce/legacy-adoption/application/legacy-adoption-ports';
import {
  LegacyAdoptionService,
  type LegacyAdoptionDeps,
} from '../../apps/api/src/modules/commerce/legacy-adoption/application/legacy-adoption.service';
import { AudienceFixtures } from './audience-fixtures';
import {
  adminActorFor,
  createAdmin,
  createTestContext,
  SEED_IDS,
  tenantA,
  tenantB,
  type TestContext,
} from './harness';

/**
 * Migration P6 — the service adoption write path (`docs/migration-p6-service-adoption.md`),
 * through the shipped container against real PostgreSQL. ADOPTION IS NOT PROVISIONING:
 * every case below also runs with the process's HTTP(S) transports and `fetch` replaced by
 * a recording fake that throws, and asserts it was never called.
 *
 * Synthetic data: this proves the code, never the legacy dataset.
 */

const GB = BYTES_PER_GB;
const DAY_MS = 86_400_000;
const FP = 'a'.repeat(64);
const SUM = (n: number): string => n.toString(16).padStart(64, '0');
const LINK = 'https://sub.rp.example.test/sub/opaque-token-value';

/** Every outbound HTTP(S) request the process tries during a guarded call. */
let providerCalls: string[] = [];
async function withoutNetwork<T>(fn: () => Promise<T>): Promise<T> {
  const saved = {
    httpRequest: http.request,
    httpGet: http.get,
    httpsRequest: https.request,
    httpsGet: https.get,
    fetch: globalThis.fetch,
  };
  const refuse = (what: string) =>
    ((..._args: unknown[]) => {
      providerCalls.push(what);
      throw new Error(`provider call attempted during adoption: ${what}`);
    }) as never;
  http.request = refuse('http.request');
  http.get = refuse('http.get');
  https.request = refuse('https.request');
  https.get = refuse('https.get');
  globalThis.fetch = refuse('fetch');
  syncBuiltinESMExports();
  try {
    return await fn();
  } finally {
    http.request = saved.httpRequest;
    http.get = saved.httpGet;
    https.request = saved.httpsRequest;
    https.get = saved.httpsGet;
    globalThis.fetch = saved.fetch;
    syncBuiltinESMExports();
  }
}

describe('Migration P6: legacy service adoption', () => {
  let ctx: TestContext;
  let fx: AudienceFixtures;
  let owner: ActorContext;
  let products: DrizzleProductRepository;
  let panel: string;
  let product: ProductId;
  let runId: string;
  let n = 0;
  const T = (): number => (n += 1);

  const db = () => ctx.container.database.db;
  const rows = async <R>(query: ReturnType<typeof sql>): Promise<R[]> =>
    (await db().execute(query)).rows as R[];
  const count = async (query: ReturnType<typeof sql>): Promise<number> =>
    Number((await rows<{ n: number }>(query))[0]?.n ?? 0);

  const actor = (): ActorContext =>
    systemJobActor(`legacy-import:${runId}`, `corr-${String(T())}` as CorrelationId);

  beforeAll(async () => {
    ctx = await createTestContext();
    products = new DrizzleProductRepository(ctx.container.database.db);
  }, 600_000);

  afterAll(async () => {
    await ctx?.close();
  });

  async function startRun(scope: TenantContext = tenantA): Promise<string> {
    const repo = new DrizzleLegacyImportRepository(db());
    const started = await ctx.container.uow.run(scope, (tx) =>
      repo.startOrResume(
        scope,
        {
          id: randomUUID(),
          mode: 'APPLY',
          sourceFingerprint: FP,
          codeVersion: null,
          now: new Date(),
        },
        tx,
      ),
    );
    return started.run.id;
  }

  async function rickpanel(
    name: string,
    scope: TenantContext = tenantA,
    baseUrl = 'https://rp.example.test',
    providerType = 'rickpanel',
    maxServices: number | null = null,
  ): Promise<string> {
    const id = ctx.container.ids.uuid();
    await db().execute(sql`
      INSERT INTO panels (id, tenant_id, name, provider_type, base_url, status, max_services)
      VALUES (${id}, ${scope.tenantId}, ${`${name}-${id.slice(-6)}`}, ${providerType},
              ${baseUrl}, 'ACTIVE', ${maxServices})`);
    return id;
  }

  async function publicProduct(
    price: bigint,
    spec: { trafficGb: bigint; days: number } = { trafficGb: 50n, days: 30 },
    scope: TenantContext = tenantA,
    panelId: string | null = panel,
  ): Promise<ProductId> {
    const created = await products.create(scope, {
      id: ctx.container.ids.uuid() as ProductId,
      draft: {
        title: 'پلن پنجاه گیگ',
        description: null,
        audience: 'EVERYONE',
        sortOrder: 10,
        panelId: panelId as PanelId | null,
        categoryId: (scope === tenantA
          ? SEED_IDS.categoryA
          : SEED_IDS.categoryB) as ProductCategoryId,
        specification: {
          durationDays: spec.days,
          trafficBytes: spec.trafficGb * GB,
          deviceLimit: null,
        },
        price: money(price, 'IRT'),
        display: EMPTY_PRODUCT_DISPLAY,
      },
      now: ctx.container.clock.now(),
    });
    await products.setStatus(scope, created.id, 'INACTIVE', 'ACTIVE', ctx.container.clock.now());
    return created.id;
  }

  beforeEach(async () => {
    await ctx.reset();
    providerCalls = [];
    fx = new AudienceFixtures(ctx, tenantA.tenantId as string);
    owner = adminActorFor(
      await createAdmin(ctx.container, tenantA, { username: 'owner-p6', roleKeys: ['owner'] }),
    );
    panel = await rickpanel('rp');
    product = await publicProduct(250_000n);
    runId = await startRun();
  });

  const tg = (): string => `5100${String(T()).padStart(5, '0')}`;
  const invoiceKey = (): string => (0x1000 + T()).toString(16).padStart(8, '0');

  function eligible(username: string, panelId = panel): AdoptionInventoryMatch {
    return {
      kind: 'ELIGIBLE',
      panelId,
      username: username.toLowerCase(),
      providerUsername: username,
    };
  }

  function facts(over: Partial<AdoptionRuntimeFacts> = {}): AdoptionRuntimeFacts {
    return {
      state: 'active',
      usage: {
        usedBytes: 10n * GB,
        totalBytes: 50n * GB,
        expiresAt: new Date(Date.now() + 20 * DAY_MS),
      },
      observedAt: new Date(Date.now() - 60_000),
      subscriptionUrl: LINK,
      ...over,
    };
  }

  function command(
    over: Partial<LegacyAdoptionCommand> & { telegramUserId: string },
  ): LegacyAdoptionCommand {
    const key = over.legacyInvoiceKey ?? invoiceKey();
    return {
      runId,
      legacyInvoiceKey: key,
      sourceChecksum: SUM(1),
      match: eligible(`legacy_${key}`),
      runtime: facts(),
      productId: product,
      legacyPurchasedAt: new Date('2026-03-01T10:00:00.000Z'),
      idempotencyKey: `p6:${runId}:${key}`,
      ...over,
    };
  }

  const adopt = (c: LegacyAdoptionCommand, scope: TenantContext = tenantA, as?: ActorContext) =>
    withoutNetwork(() => ctx.container.legacyAdoption.adopt(scope, as ?? actor(), c));

  async function adopted(
    c: LegacyAdoptionCommand,
  ): Promise<Extract<LegacyAdoptionOutcome, { kind: 'ADOPTED' }>> {
    const outcome = await adopt(c);
    if (outcome.kind !== 'ADOPTED')
      throw new Error(`expected ADOPTED, got ${JSON.stringify(outcome)}`);
    return outcome;
  }

  const mapRow = async (key: string) =>
    (
      await rows<{
        status: string;
        reason_code: string | null;
        entity_type: string | null;
        entity_id: string | null;
        checksum: string;
        run_id: string;
      }>(sql`SELECT status, reason_code, entity_type, entity_id, checksum, run_id
               FROM legacy_import_map WHERE legacy_table = 'invoice' AND legacy_id = ${key}`)
    )[0];

  const businessRows = async (): Promise<Record<string, number>> => ({
    orders: await count(sql`SELECT count(*)::int AS n FROM orders`),
    services: await count(sql`SELECT count(*)::int AS n FROM services`),
    reservations: await count(sql`SELECT count(*)::int AS n FROM service_username_reservations`),
    operations: await count(sql`SELECT count(*)::int AS n FROM provisioning_operations`),
    payments: await count(sql`SELECT count(*)::int AS n FROM payments`),
    ledger: await count(sql`SELECT count(*)::int AS n FROM wallet_entries`),
    reminders: await count(sql`SELECT count(*)::int AS n FROM service_reminders`),
    notifications: await count(sql`SELECT count(*)::int AS n FROM customer_notifications`),
  });

  // ---------------------------------------------------------------------------
  // Happy path
  // ---------------------------------------------------------------------------

  it('adopts a live account: zero-total adoption order, live service, funded name, provenance', async () => {
    const telegramUserId = tg();
    const customerId = await fx.customer({ telegramUserId });
    const c = command({ telegramUserId, match: eligible('Legacy_Ali7') });
    const outcome = await adopted(c);

    expect(outcome).toMatchObject({ customerId, panelId: panel, state: 'ACTIVE' });
    const [order] = await rows<Record<string, unknown>>(sql`
      SELECT state, purpose, origin, subtotal_amount, discount_amount, total_amount,
             line_unit_price_amount, discount_code, settled_at, product_id, line_traffic_bytes,
             line_duration_days, customer_id, source, source_ref
        FROM orders WHERE id = ${outcome.orderId}`);
    expect(order).toMatchObject({
      source: 'MIRZA',
      source_ref: `invoice:${c.legacyInvoiceKey}`,
      state: 'PAID',
      purpose: 'NEW_SERVICE',
      origin: 'LEGACY_ADOPTION',
      subtotal_amount: 0n,
      discount_amount: 0n,
      total_amount: 0n,
      line_unit_price_amount: 0n,
      discount_code: null,
      product_id: product,
      line_duration_days: 30,
      customer_id: customerId,
    });
    expect(new Date(order?.settled_at as string).toISOString()).toBe('2026-03-01T10:00:00.000Z');

    const [service] = await rows<Record<string, unknown>>(sql`
      SELECT state, provider_username, subscription_ref, subscription_url, delivery_state,
             traffic_limit_bytes, traffic_used_bytes, usage_synced_at, expires_at,
             provisioned_at, delivered_at, order_id, product_id, is_trial, customer_id,
             source, source_ref, is_test
        FROM services WHERE id = ${outcome.serviceId}`);
    expect(service).toMatchObject({
      source: 'MIRZA',
      source_ref: `invoice:${c.legacyInvoiceKey}`,
      is_test: false,
      state: 'ACTIVE',
      provider_username: 'Legacy_Ali7',
      subscription_url: LINK,
      delivery_state: 'DELIVERED',
      traffic_limit_bytes: 50n * GB,
      traffic_used_bytes: 10n * GB,
      order_id: outcome.orderId,
      product_id: product,
      is_trial: false,
      customer_id: customerId,
    });
    expect(service?.subscription_ref).toMatch(/^[0-9a-f]{32}$/);
    expect(service?.usage_synced_at).not.toBeNull();
    expect(service?.provisioned_at).not.toBeNull();

    const [hold] = await rows<Record<string, unknown>>(sql`
      SELECT namespace_key, username, mode, funded_at, order_id FROM service_username_reservations`);
    expect(hold).toMatchObject({
      namespace_key: 'rickpanel:rp.example.test',
      username: 'legacy_ali7',
      mode: 'CUSTOM',
      order_id: outcome.orderId,
    });
    expect(hold?.funded_at).not.toBeNull();

    expect(await mapRow(c.legacyInvoiceKey)).toMatchObject({
      status: 'IMPORTED',
      entity_type: 'SERVICE',
      entity_id: outcome.serviceId,
      reason_code: null,
      checksum: SUM(1),
      run_id: runId,
    });

    const [audit] = await rows<{ after: Record<string, unknown> }>(sql`
      SELECT after FROM audit_logs WHERE action = 'legacy.service.adopt'
         AND entity_id = ${outcome.serviceId}`);
    expect(audit?.after).toMatchObject({
      orderId: outcome.orderId,
      hasLink: true,
      origin: 'LEGACY_ADOPTION',
    });
    // Never the link, the name or the Telegram id in the audit row or the event.
    expect(JSON.stringify(audit)).not.toContain('opaque-token');
    expect(JSON.stringify(audit)).not.toContain(telegramUserId);
    const events = await rows<{ event_type: string; payload: unknown }>(sql`
      SELECT event_type, payload FROM outbox_messages WHERE aggregate_id = ${outcome.serviceId}`);
    expect(events.map((e) => e.event_type)).toEqual(['ServiceAdopted']);
    expect(JSON.stringify(events)).not.toContain('opaque-token');

    expect(await businessRows()).toMatchObject({
      operations: 0,
      payments: 0,
      ledger: 0,
      notifications: 0,
    });
    expect(providerCalls).toEqual([]);
  });

  // ---------------------------------------------------------------------------
  // Idempotency and concurrency
  // ---------------------------------------------------------------------------

  it('a rerun returns the same mapping and writes nothing — same key, a new key, a resumed run', async () => {
    const telegramUserId = tg();
    await fx.customer({ telegramUserId });
    const c = command({ telegramUserId });
    const first = await adopted(c);
    const before = await businessRows();

    expect(await adopt(c)).toEqual(first);
    const again = await adopt({ ...c, idempotencyKey: `${c.idempotencyKey}:retry` });
    expect(again).toEqual({
      kind: 'ALREADY_ADOPTED',
      serviceId: first.serviceId,
      orderId: first.orderId,
      customerId: first.customerId,
      panelId: first.panelId,
      sourceChanged: false,
    });
    // A changed source row is reported, never re-pointed.
    const changed = await adopt({
      ...c,
      sourceChecksum: SUM(2),
      idempotencyKey: `${c.idempotencyKey}:changed`,
    });
    expect(changed).toMatchObject({
      kind: 'ALREADY_ADOPTED',
      serviceId: first.serviceId,
      sourceChanged: true,
    });
    expect(await mapRow(c.legacyInvoiceKey)).toMatchObject({
      checksum: SUM(1),
      entity_id: first.serviceId,
    });
    expect(await businessRows()).toEqual(before);
  });

  it('refuses a reused idempotency key with a different payload', async () => {
    const telegramUserId = tg();
    await fx.customer({ telegramUserId });
    const c = command({ telegramUserId });
    await adopted(c);
    await expect(adopt({ ...c, productId: null })).rejects.toSatisfy(
      (e: unknown) => isNexaError(e) && e.kind === 'CONFLICT',
    );
  });

  it('binds the private note to the same adoption key in single and batch calls', async () => {
    const telegramUserId = tg();
    await fx.customer({ telegramUserId });
    const commandWithNote = { ...command({ telegramUserId }), customerNote: 'اولیه' };
    const first = await adopted(commandWithNote);
    expect(
      await ctx.container.legacyAdoption.adoptMany(tenantA, actor(), [commandWithNote]),
    ).toEqual([first]);

    const changed = { ...commandWithNote, customerNote: 'تغییر' };
    const isConflict = (error: unknown) => isNexaError(error) && error.kind === 'CONFLICT';
    await expect(adopt(changed)).rejects.toSatisfy(isConflict);
    await expect(
      ctx.container.legacyAdoption.adoptMany(tenantA, actor(), [changed]),
    ).rejects.toSatisfy(isConflict);
  });

  it('N concurrent adoptions of one invoice produce one order and one service', async () => {
    const telegramUserId = tg();
    await fx.customer({ telegramUserId });
    const c = command({ telegramUserId });
    const outcomes = await Promise.allSettled(
      Array.from({ length: 6 }, (_, i) =>
        adopt({ ...c, idempotencyKey: `${c.idempotencyKey}:${String(i)}` }),
      ),
    );
    const fulfilled = outcomes.flatMap((o) => (o.status === 'fulfilled' ? [o.value] : []));
    expect(fulfilled).toHaveLength(6);
    const adoptedOnes = fulfilled.filter((o) => o.kind === 'ADOPTED');
    expect(adoptedOnes).toHaveLength(1);
    const winner = adoptedOnes[0] as Extract<LegacyAdoptionOutcome, { kind: 'ADOPTED' }>;
    for (const o of fulfilled.filter((x) => x.kind !== 'ADOPTED')) {
      expect(o).toMatchObject({ kind: 'ALREADY_ADOPTED', serviceId: winner.serviceId });
    }
    expect(await businessRows()).toMatchObject({ orders: 1, services: 1, reservations: 1 });
  });

  // ---------------------------------------------------------------------------
  // Customers
  // ---------------------------------------------------------------------------

  it('adopts beside an existing NEXA customer’s own services, touching none of them', async () => {
    const telegramUserId = tg();
    const customerId = await fx.customer({ telegramUserId });
    const own = await fx.service({ customerId, panelId: panel, productId: product });
    const before = await rows(sql`SELECT * FROM services WHERE id = ${own}`);
    const outcome = await adopted(command({ telegramUserId }));
    expect(outcome.customerId).toBe(customerId);
    expect(await rows(sql`SELECT * FROM services WHERE id = ${own}`)).toEqual(before);
    expect(
      await count(sql`SELECT count(*)::int AS n FROM services WHERE customer_id = ${customerId}`),
    ).toBe(2);
  });

  it('a customer P7 has not created is manual review, with only the map row written', async () => {
    const c = command({ telegramUserId: tg() });
    expect(await adopt(c)).toEqual({
      kind: 'MANUAL_REVIEW',
      reason: 'CUSTOMER_MISSING',
      recorded: true,
    });
    expect(await mapRow(c.legacyInvoiceKey)).toMatchObject({
      status: 'MANUAL_REVIEW',
      reason_code: 'CUSTOMER_MISSING',
      entity_id: null,
    });
    expect(await businessRows()).toMatchObject({ orders: 0, services: 0, reservations: 0 });
    // Once the customer exists, a rerun (a new key, a later run) adopts.
    await fx.customer({ telegramUserId: c.telegramUserId });
    const later = await adopt({ ...c, idempotencyKey: `${c.idempotencyKey}:after-review` });
    expect(later.kind).toBe('ADOPTED');
  });

  // ---------------------------------------------------------------------------
  // Match passthrough
  // ---------------------------------------------------------------------------

  it('passes every non-eligible match through as its closed reason and writes nothing else', async () => {
    const telegramUserId = tg();
    await fx.customer({ telegramUserId });
    const cases: [AdoptionInventoryMatch, LegacyAdoptionOutcome][] = [
      [
        { kind: 'MANUAL_REVIEW', reason: 'PROVIDER_MISSING', candidatePanels: 0 },
        { kind: 'MANUAL_REVIEW', reason: 'PROVIDER_MISSING', recorded: true },
      ],
      [
        { kind: 'MANUAL_REVIEW', reason: 'AMBIGUOUS_PANEL', candidatePanels: 2 },
        { kind: 'MANUAL_REVIEW', reason: 'AMBIGUOUS_PANEL', recorded: true },
      ],
      [
        { kind: 'MANUAL_REVIEW', reason: 'PANEL_UNMAPPED', candidatePanels: 0 },
        { kind: 'MANUAL_REVIEW', reason: 'PANEL_UNMAPPED', recorded: true },
      ],
      [
        { kind: 'MANUAL_REVIEW', reason: 'USERNAME_CASE_COLLISION', candidatePanels: 1 },
        { kind: 'MANUAL_REVIEW', reason: 'USERNAME_CASE_COLLISION', recorded: true },
      ],
      [
        { kind: 'UNDECIDABLE', reason: 'INVENTORY_INCOMPLETE' },
        { kind: 'MANUAL_REVIEW', reason: 'INVENTORY_INCOMPLETE', recorded: true },
      ],
      [
        { kind: 'INVALID', reason: 'INVALID_SOURCE_ROW' },
        { kind: 'MANUAL_REVIEW', reason: 'INVALID_SOURCE_ROW', recorded: true },
      ],
      [
        { kind: 'SKIPPED', reason: 'TEST_PANEL' },
        { kind: 'SKIPPED', reason: 'TEST_PANEL' },
      ],
    ];
    for (const [match, expected] of cases) {
      const c = command({ telegramUserId, match, runtime: null });
      expect(await adopt(c)).toEqual(expected);
      const row = await mapRow(c.legacyInvoiceKey);
      expect(row?.reason_code).toBe((match as { reason: string }).reason);
      expect(row?.status).toBe(match.kind === 'SKIPPED' ? 'SKIPPED' : 'MANUAL_REVIEW');
    }
    expect(await businessRows()).toMatchObject({ orders: 0, services: 0, reservations: 0 });
  });

  it('names a map row by its uuid in audit and outbox — never the invoice key or a Telegram id', async () => {
    const telegramUserId = tg();
    await fx.customer({ telegramUserId });
    const adoptedCmd = command({ telegramUserId });
    const o = await adopted(adoptedCmd);
    const reviewCmd = command({ telegramUserId: tg() });
    await adopt(reviewCmd);
    const refs = await rows<{ legacy_id: string; ref: string }>(sql`
      SELECT legacy_id, ref FROM legacy_import_map WHERE legacy_table = 'invoice'`);
    const refOf = (key: string) => refs.find((r) => r.legacy_id === key)?.ref;
    const audits = await rows<{
      action: string;
      entity_type: string | null;
      entity_id: string | null;
      after: unknown;
    }>(sql`
      SELECT action, entity_type, entity_id, after FROM audit_logs
       WHERE action IN ('legacy.service.adopt', 'legacy.invoice.decide') ORDER BY occurred_at, id`);
    expect(audits.map((a) => a.action)).toEqual(['legacy.service.adopt', 'legacy.invoice.decide']);
    expect(audits[0]?.after).toMatchObject({ mapRef: refOf(adoptedCmd.legacyInvoiceKey) });
    expect(audits[1]?.entity_id).toBe(refOf(reviewCmd.legacyInvoiceKey));
    // The same entity name the review queue audits under (LegacyImportMapRow), so an
    // operator filtering one row's history sees adoption decisions and review actions.
    expect(audits[1]?.entity_type).toBe('LegacyImportMapRow');
    const events = await rows<{ payload: unknown; aggregate_id: string }>(sql`
      SELECT payload, aggregate_id FROM outbox_messages WHERE event_type = 'ServiceAdopted'`);
    expect(events.map((e) => e.aggregate_id)).toEqual([o.serviceId]);
    const written = JSON.stringify([audits, events]);
    for (const secret of [
      adoptedCmd.legacyInvoiceKey,
      reviewCmd.legacyInvoiceKey,
      telegramUserId,
      reviewCmd.telegramUserId,
    ]) {
      expect(written).not.toContain(secret);
    }
  });

  it('an invoice key outside the evidenced shape is manual review and writes nothing at all', async () => {
    const telegramUserId = tg();
    await fx.customer({ telegramUserId });
    const c = command({ telegramUserId, legacyInvoiceKey: 'NOT-A-KEY' });
    expect(await adopt(c)).toEqual({
      kind: 'MANUAL_REVIEW',
      reason: 'INVALID_SOURCE_ROW',
      recorded: false,
    });
    expect(await count(sql`SELECT count(*)::int AS n FROM legacy_import_map`)).toBe(0);
  });

  it('refuses an exact spelling that does not fold to the matched key', async () => {
    const telegramUserId = tg();
    await fx.customer({ telegramUserId });
    const c = command({
      telegramUserId,
      match: { kind: 'ELIGIBLE', panelId: panel, username: 'alice', providerUsername: 'Alicia' },
    });
    expect(await adopt(c)).toMatchObject({ kind: 'MANUAL_REVIEW', reason: 'INVALID_SOURCE_ROW' });
  });

  // ---------------------------------------------------------------------------
  // Products
  // ---------------------------------------------------------------------------

  async function hiddenShape(resolved: boolean, isCustom: 0 | 1 = 0): Promise<ProductId> {
    const ensured = await ctx.container.legacyProducts.ensureShape(tenantA, owner, {
      idempotencyKey: `shape-${String(T())}`,
      legacy: { codePanel: 'bac6', volume: '50', serviceTime: '30', timeUnit: null, isCustom },
    });
    if (ensured.outcome === 'UNMAPPABLE') throw new Error('unmappable');
    if (resolved) {
      await ctx.container.legacyProducts.resolveTariff(tenantA, owner, {
        idempotencyKey: `resolve-${String(T())}`,
        shapeId: ensured.shape.id,
        request: { kind: 'MATCH' },
      });
    }
    return ensured.shape.productId;
  }

  it('owner rule 2026-10-18: adopts onto a hidden legacy product whether its tariff is RESOLVED or not', async () => {
    const telegramUserId = tg();
    await fx.customer({ telegramUserId });
    // An UNRESOLVED shape (no current tariff, an inactive unpriced product): the account on
    // the panel is attached all the same — the product names the order, nothing more.
    const unresolved = await hiddenShape(false, 1);
    const attached = await adopted(command({ telegramUserId, productId: unresolved }));
    const [row] = await rows<{ product_id: string; total: string; title: string }>(sql`
      SELECT s.product_id, o.total_amount::text AS total, o.line_title AS title
        FROM services s JOIN orders o ON o.id = s.order_id
       WHERE s.id = ${attached.serviceId}`);
    expect(row?.product_id).toBe(unresolved);
    expect(row?.total).toBe('0');
    await ctx.container.database.db.execute(sql`
      UPDATE products SET title = 'عنوان سرویس سفارشی'
       WHERE tenant_id = ${tenantA.tenantId} AND id = ${unresolved}`);
    expect(await ctx.container.miniApp.purchaseTitle(tenantA, attached.orderId as OrderId)).toBe(
      'عنوان سرویس سفارشی',
    );
    expect(
      (
        await rows<{ line_title: string }>(sql`
      SELECT line_title FROM orders WHERE id = ${attached.orderId}`)
      )[0]?.line_title,
    ).toBe(row?.title);
    const hidden = await hiddenShape(true);
    const outcome = await adopted(command({ telegramUserId, productId: hidden }));
    const [svc] = await rows<{ product_id: string }>(
      sql`SELECT product_id FROM services WHERE id = ${outcome.serviceId}`,
    );
    expect(svc?.product_id).toBe(hidden);
  });

  it.each([
    ['ADD_TRAFFIC', true],
    ['ADD_TIME', true],
    ['ADD_TRAFFIC', false],
    ['ADD_TIME', false],
  ] as const)(
    'quotes %s for an adopted service (stored mapping: %s)',
    async (kind, storedMapping) => {
      const c = ctx.container;
      const telegramUserId = tg();
      const customer = await fx.customer({ telegramUserId });
      const { view } = await c.panels.create(tenantA, owner, {
        name: 'RickPanel extensions',
        providerType: 'rickpanel',
        baseUrl: 'https://rp-extensions.example.test',
        credentials: { username: 'nexa', password: 'synthetic-password' },
        activation: {},
        idempotencyKey: randomUUID(),
      });
      const extensionPanel = view.panel.id;
      await db().execute(
        sql`UPDATE products SET panel_id = ${extensionPanel} WHERE id = ${product}`,
      );
      const hidden = await hiddenShape(storedMapping);
      const service = await adopted(
        command({
          telegramUserId,
          productId: hidden,
          match: eligible('extension-user', extensionPanel),
        }),
      );
      const tier = await c.resellersAdmin.createTier(tenantA, owner, {
        idempotencyKey: randomUUID(),
        write: {
          name: 'Historical service tier',
          pricingMode: storedMapping ? 'PERCENTAGE_DISCOUNT' : 'LIST_PRICE',
          discountPercentage: storedMapping ? 20 : null,
          creditLimit: money(0n, 'IRT'),
          unpricedListFallback: false,
        },
      });
      await c.resellersAdmin.replaceGrants(tenantA, owner, {
        idempotencyKey: randomUUID(),
        tierId: tier.id,
        grants: [
          { kind: 'OPERATION', subject: kind },
          { kind: 'PRODUCT', subject: product },
          { kind: 'PANEL', subject: extensionPanel },
          { kind: 'BOT', subject: null },
        ],
      });
      await c.resellersAdmin.register(tenantA, owner, {
        idempotencyKey: randomUUID(),
        customerId: customer,
        write: {
          tierId: tier.id,
          pricingMode: 'TIER',
          discountPercentage: null,
          creditLimit: null,
        },
      });
      const addon = await c.serviceAddons.create(tenantA, owner, {
        idempotencyKey: randomUUID(),
        draft: {
          kind,
          title: 'Extension',
          sortOrder: 10,
          specification:
            kind === 'ADD_TRAFFIC'
              ? { kind, trafficBytes: 5n * GB, durationDays: null }
              : { kind, trafficBytes: null, durationDays: 5 },
          price: money(50_000n, 'IRT'),
        },
      });
      await c.serviceAddons.activate(tenantA, owner, {
        addonId: addon.id,
        idempotencyKey: randomUUID(),
      });
      if (!storedMapping) {
        await c.resellersAdmin.setAddonPrices(
          tenantA,
          owner,
          { tierId: tier.id },
          {
            idempotencyKey: randomUUID(),
            prices: [{ addonId: addon.id, price: money(40_000n, 'IRT') }],
          },
        );
        const second = await publicProduct(250_000n, undefined, tenantA, extensionPanel);
        await expect(
          c.commercialActions.offer(tenantA, owner, customer as UserId, service.serviceId, kind),
        ).rejects.toMatchObject({ code: COMMERCE_ERROR_CODES.RESELLER_NOT_ENTITLED });
        await products.setStatus(tenantA, second, 'ACTIVE', 'INACTIVE', c.clock.now());
      }
      const offer = await c.commercialActions.offer(
        tenantA,
        owner,
        customer as UserId,
        service.serviceId,
        kind,
      );
      expect(offer.addons.map((item) => item.id)).toContain(addon.id);
      expect(offer.addons.find((item) => item.id === addon.id)?.price).toEqual(
        money(40_000n, 'IRT'),
      );
      const { order } = await c.commercialActions.draft(tenantA, owner, customer as UserId, {
        serviceId: service.serviceId,
        kind,
        addonId: addon.id,
        idempotencyKey: randomUUID(),
      });
      expect(order.totals.total).toEqual(money(40_000n, 'IRT'));
      expect(order.line.productId).toBe(hidden);
      if (!storedMapping) {
        expect(await products.findById(tenantA, hidden)).toMatchObject({
          status: 'INACTIVE',
          audience: 'HIDDEN',
        });
      }
      await db().execute(sql`UPDATE products SET panel_id = ${panel} WHERE id = ${product}`);
      await expect(
        c.commercialActions.offer(tenantA, owner, customer as UserId, service.serviceId, kind),
      ).rejects.toMatchObject({ code: COMMERCE_ERROR_CODES.RESELLER_NOT_ENTITLED });
      const confirmation = { orderId: order.id, idempotencyKey: randomUUID() };
      await expect(
        c.commercialActions.confirm(tenantA, owner, customer as UserId, confirmation),
      ).rejects.toMatchObject({ code: COMMERCE_ERROR_CODES.RESELLER_NOT_ENTITLED });
      await db().execute(
        sql`UPDATE products SET panel_id = ${extensionPanel} WHERE id = ${product}`,
      );
      const confirmed = await c.commercialActions.confirm(
        tenantA,
        owner,
        customer as UserId,
        confirmation,
      );
      expect(confirmed.state).toBe('AWAITING_PAYMENT');
      await c.wallet.adjust(tenantA, owner, customer as UserId, {
        idempotencyKey: randomUUID(),
        direction: 'CREDIT',
        amountMinor: 50_000n,
        currency: 'IRT',
        note: 'Synthetic add-on balance',
      });
      const payment = { orderId: order.id, idempotencyKey: randomUUID() };
      await c.payments.settleFromWallet(tenantA, owner, customer as UserId, payment);
      await c.payments.settleFromWallet(tenantA, owner, customer as UserId, payment);
      expect(
        await rows<{ amount: string }>(sql`
        SELECT amount::text AS amount FROM wallet_entries
         WHERE customer_id = ${customer} AND direction = 'DEBIT' AND reason = 'PURCHASE'
      `),
      ).toEqual([{ amount: '40000' }]);
      expect(
        await count(sql`
        SELECT count(*)::int AS n FROM provisioning_operations
         WHERE service_id = ${service.serviceId} AND type = ${kind}
      `),
      ).toBe(1);
    },
  );

  it('the P7 importer seam: a candidate adopts through its shape or an explicit product id', async () => {
    const telegramUserId = tg();
    const customerId = await fx.customer({ telegramUserId });
    const ensured = await ctx.container.legacyProducts.ensureShape(tenantA, owner, {
      idempotencyKey: `shape-${String(T())}`,
      legacy: { codePanel: 'bac6', volume: '50', serviceTime: '30', timeUnit: null, isCustom: 0 },
    });
    if (ensured.outcome === 'UNMAPPABLE') throw new Error('unmappable');
    await ctx.container.legacyProducts.resolveTariff(tenantA, owner, {
      idempotencyKey: `resolve-${String(T())}`,
      shapeId: ensured.shape.id,
      request: { kind: 'MATCH' },
    });
    const candidate = (key: string, over: Record<string, unknown> = {}) => ({
      runId,
      legacyInvoiceId: key,
      checksum: SUM(7),
      telegramUserId,
      customerId,
      panelId: panel,
      providerUsername: `cand_${key}`,
      product: {
        kind: 'HIDDEN_SHAPE' as const,
        shapeKey: ensured.shape.shapeKey,
        custom: false,
        shapeId: ensured.shape.id,
      },
      runtime: facts(),
      ...over,
    });
    const viaCandidate = (c: ReturnType<typeof candidate>) =>
      withoutNetwork(() => ctx.container.legacyAdoption.adoptCandidate(tenantA, actor(), c));

    const hiddenKey = invoiceKey();
    const sent = candidate(hiddenKey);
    const first = await viaCandidate(sent);
    expect(first).toMatchObject({ kind: 'ADOPTED', customerId });
    const adoptedId = (first as { serviceId: string }).serviceId;
    const [svc] = await rows<{ product_id: string }>(
      sql`SELECT product_id FROM services WHERE id = ${adoptedId}`,
    );
    expect(svc?.product_id).toBe(ensured.shape.productId);
    // The identical candidate (a retried call) replays the first answer.
    expect(await viaCandidate(sent)).toEqual(first);
    // A resumed run re-reads the panel (new runtime facts): the same mapping, not a refusal.
    expect(await viaCandidate(candidate(hiddenKey))).toMatchObject({
      kind: 'ALREADY_ADOPTED',
      serviceId: adoptedId,
    });

    // A named legacy product with no explicit NEXA product is never guessed.
    expect(
      await viaCandidate(
        candidate(invoiceKey(), { product: { kind: 'NAMED_PRODUCT', codeProduct: 'p12' } }),
      ),
    ).toMatchObject({ kind: 'MANUAL_REVIEW', reason: 'PRODUCT_MAPPING_UNRESOLVED' });
    expect(
      await viaCandidate(
        candidate(invoiceKey(), {
          product: { kind: 'NAMED_PRODUCT', codeProduct: 'p12', productId: product },
        }),
      ),
    ).toMatchObject({ kind: 'ADOPTED' });
    // Codex on #292: a NAMED product mapped to a product of another size and length (here
    // unlimited, 100 GB) is the order's navigation only; its permanent line is the invoice's
    // OWN shape (50 GB / 30 d), never the mapped product's specification.
    const unlimited = await publicProduct(250_000n, { trafficGb: 100n, days: 0 });
    const named = await viaCandidate(
      candidate(invoiceKey(), {
        product: {
          kind: 'NAMED_PRODUCT',
          codeProduct: 'p12',
          productId: unlimited,
          fallbackShapeId: ensured.shape.id,
        },
      }),
    );
    expect(named).toMatchObject({ kind: 'ADOPTED' });
    const [line] = await rows<{
      product_id: string;
      days: number;
      traffic: string;
      title: string;
    }>(sql`
      SELECT o.product_id, o.line_duration_days AS days, o.line_traffic_bytes::text AS traffic,
             o.line_title AS title
        FROM orders o JOIN services s ON s.order_id = o.id
       WHERE s.id = ${(named as { serviceId: string }).serviceId}`);
    const shapeProduct = await products.findById(tenantA, ensured.shape.productId as ProductId);
    expect(line).toEqual({
      product_id: unlimited,
      days: 30,
      traffic: String(50n * GB),
      title: shapeProduct?.title,
    });
    if (named.kind !== 'ADOPTED') throw new Error('named product was not adopted');
    await ctx.container.database.db.execute(sql`
      UPDATE products SET title = 'عنوان جدید محصول نام‌دار'
       WHERE tenant_id = ${tenantA.tenantId} AND id = ${unlimited}`);
    expect(await ctx.container.miniApp.purchaseTitle(tenantA, named.orderId as OrderId)).toBe(
      line?.title,
    );
    // The importer's customer must be the one the adoption finds for the Telegram id.
    const other = await fx.customer({ telegramUserId: tg() });
    expect(await viaCandidate(candidate(invoiceKey(), { customerId: other }))).toMatchObject({
      kind: 'MANUAL_REVIEW',
      reason: 'CONFLICTING_EXISTING_ENTITY',
    });
    expect(providerCalls).toEqual([]);
  });

  it('refuses only a product that names no row of this tenant; an inactive one or a window mismatch is adopted', async () => {
    const telegramUserId = tg();
    await fx.customer({ telegramUserId });
    const panelB = await rickpanel('rpb', tenantB, 'https://rpb.example.test');
    const productB = await publicProduct(250_000n, undefined, tenantB, panelB);
    // No product at all, and another tenant's: the order cannot name nothing, and the import
    // never invents a product — review.
    for (const productId of [null, productB]) {
      expect(await adopt(command({ telegramUserId, productId }))).toMatchObject({
        kind: 'MANUAL_REVIEW',
        reason: 'PRODUCT_MAPPING_UNRESOLVED',
      });
    }
    expect(await businessRows()).toMatchObject({ orders: 0, services: 0 });
    // Owner rule 2026-10-18: whether the named product is live or shape-compatible is no
    // longer asked — the renewal offers the panel's current plans, never this product.
    const inactive = await publicProduct(250_000n);
    await products.setStatus(tenantA, inactive, 'ACTIVE', 'INACTIVE', ctx.container.clock.now());
    const unlimitedTime = await publicProduct(250_000n, { trafficGb: 50n, days: 0 });
    for (const productId of [inactive, unlimitedTime]) {
      expect((await adopt(command({ telegramUserId, productId }))).kind).toBe('ADOPTED');
    }
  });

  // ---------------------------------------------------------------------------
  // Provider identity, state and the subscription constraint
  // ---------------------------------------------------------------------------

  it('maps runtime state: disabled stays disabled, expired, limited, and refuses what it cannot represent', async () => {
    const telegramUserId = tg();
    await fx.customer({ telegramUserId });
    const expected: [AdoptionRuntimeFacts['state'], string][] = [
      ['active', 'ACTIVE'],
      ['limited', 'ACTIVE'],
      ['disabled', 'SUSPENDED'],
      ['expired', 'EXPIRED'],
    ];
    for (const [state, nexa] of expected) {
      const o = await adopted(command({ telegramUserId, runtime: facts({ state }) }));
      expect(o.state).toBe(nexa);
      const [svc] = await rows<{ state: string; auto_delete_legacy: boolean; due: Date | null }>(
        sql`SELECT state,auto_delete_legacy,nexa_deletion_clock(s,'TIME') AS due
              FROM services s WHERE id = ${o.serviceId}`,
      );
      expect(svc?.state).toBe(nexa);
      expect(svc?.auto_delete_legacy).toBe(true);
      expect(svc?.due).toBeNull();
    }
    // on_hold and an unrecognised state are adopted as ACTIVE and FLAGGED, never dropped
    // (owner decision 2026-10-17): the flag is on the outcome and the audit row.
    for (const [state, flag] of [
      ['on_hold', 'PANEL_STATE_ON_HOLD'],
      ['UNKNOWN', 'PANEL_STATE_UNKNOWN'],
    ] as const) {
      const o = await adopted(command({ telegramUserId, runtime: facts({ state }) }));
      expect(o).toMatchObject({ state: 'ACTIVE', reviewFlag: flag });
      const [audit] = await rows<{ flag: string | null }>(
        sql`SELECT after->>'reviewFlag' AS flag FROM audit_logs
             WHERE action = 'legacy.service.adopt' AND entity_id = ${o.serviceId}`,
      );
      expect(audit?.flag).toBe(flag);
    }
    // A plain state carries no flag.
    expect(
      (await adopted(command({ telegramUserId, runtime: facts({ state: 'active' }) }))).reviewFlag,
    ).toBeNull();
    // An unreadable record is a FAILED attempt a rerun with a fresh read retries — not a
    // question for a person (PROVIDER_READ_FAILED is not a review reason).
    const unreadable = command({ telegramUserId, runtime: facts({ usage: null }) });
    expect(await adopt(unreadable)).toEqual({ kind: 'FAILED', reason: 'PROVIDER_READ_FAILED' });
    expect(await mapRow(unreadable.legacyInvoiceKey)).toMatchObject({
      status: 'FAILED',
      reason_code: 'PROVIDER_READ_FAILED',
    });
    expect(
      await adopt(
        command({ telegramUserId, runtime: facts({ subscriptionUrl: 'javascript:alert(1)' }) }),
      ),
    ).toEqual({ kind: 'FAILED', reason: 'PROVIDER_READ_FAILED' });
    // A rerun with a good read adopts the same invoice.
    const retried = await adopt({
      ...unreadable,
      runtime: facts(),
      idempotencyKey: `${unreadable.idempotencyKey}:reread`,
    });
    expect(retried.kind).toBe('ADOPTED');
  });

  it('a review a person closed to reruns is left alone: nothing adopted, nothing rewritten', async () => {
    const c = command({ telegramUserId: tg() });
    expect(await adopt(c)).toMatchObject({ kind: 'MANUAL_REVIEW', reason: 'CUSTOMER_MISSING' });
    await ctx.container.legacyReviewQueue.resolve(tenantA, owner, {
      legacyTable: 'invoice',
      legacyId: c.legacyInvoiceKey,
      expectedReasonCode: 'CUSTOMER_MISSING',
      resolutionCode: 'HANDLED_OUTSIDE_IMPORT',
      idempotencyKey: `resolve-${c.legacyInvoiceKey}`,
    });
    await fx.customer({ telegramUserId: c.telegramUserId });
    const again = await adopt({ ...c, idempotencyKey: `${c.idempotencyKey}:after-close` });
    expect(again).toEqual({ kind: 'REVIEW_CLOSED', reason: 'CUSTOMER_MISSING' });
    expect(await businessRows()).toMatchObject({ orders: 0, services: 0, reservations: 0 });
    expect(await mapRow(c.legacyInvoiceKey)).toMatchObject({
      status: 'MANUAL_REVIEW',
      reason_code: 'CUSTOMER_MISSING',
    });
    // RETRY_AFTER_FIX invites the rerun: the same invoice then adopts.
    await ctx.container.legacyReviewQueue.reopen(tenantA, owner, {
      legacyTable: 'invoice',
      legacyId: c.legacyInvoiceKey,
      idempotencyKey: `reopen-${c.legacyInvoiceKey}`,
    });
    await ctx.container.legacyReviewQueue.resolve(tenantA, owner, {
      legacyTable: 'invoice',
      legacyId: c.legacyInvoiceKey,
      expectedReasonCode: 'CUSTOMER_MISSING',
      resolutionCode: 'RETRY_AFTER_FIX',
      idempotencyKey: `retry-${c.legacyInvoiceKey}`,
    });
    const retried = await adopt({ ...c, idempotencyKey: `${c.idempotencyKey}:retry` });
    expect(retried.kind).toBe('ADOPTED');
  });

  it('stores unlimited traffic and time as the panel reports them, and no link when none was read', async () => {
    const telegramUserId = tg();
    await fx.customer({ telegramUserId });
    const unlimited = await publicProduct(250_000n, { trafficGb: 0n, days: 0 });
    const o = await adopted(
      command({
        telegramUserId,
        productId: unlimited,
        runtime: facts({
          usage: { usedBytes: 0n, totalBytes: null, expiresAt: null },
          subscriptionUrl: null,
        }),
      }),
    );
    const [svc] = await rows<Record<string, unknown>>(sql`
      SELECT traffic_limit_bytes, expires_at, subscription_url FROM services WHERE id = ${o.serviceId}`);
    expect(svc).toEqual({ traffic_limit_bytes: 0n, expires_at: null, subscription_url: null });
  });

  it('subscription constraint: a non-RickPanel panel is SUBSCRIPTION_REF_BLOCKED', async () => {
    const telegramUserId = tg();
    await fx.customer({ telegramUserId });
    const sanaei = await rickpanel('x', tenantA, 'https://x.example.test', 'sanaei');
    const c = command({ telegramUserId, match: eligible('xuser01', sanaei) });
    expect(await adopt(c)).toMatchObject({
      kind: 'MANUAL_REVIEW',
      reason: 'SUBSCRIPTION_REF_BLOCKED',
    });
    expect(await mapRow(c.legacyInvoiceKey)).toMatchObject({
      reason_code: 'SUBSCRIPTION_REF_BLOCKED',
    });
  });

  it('every adopted service on one panel gets its own random subscription_ref', async () => {
    const telegramUserId = tg();
    await fx.customer({ telegramUserId });
    await adopted(command({ telegramUserId }));
    await adopted(command({ telegramUserId }));
    const refs = await rows<{ subscription_ref: string }>(
      sql`SELECT subscription_ref FROM services`,
    );
    expect(new Set(refs.map((r) => r.subscription_ref)).size).toBe(2);
  });

  // ---------------------------------------------------------------------------
  // Conflicts
  // ---------------------------------------------------------------------------

  it('a NEXA service already holding the name on the panel (any case) is a conflict, never a merge', async () => {
    const telegramUserId = tg();
    const customerId = await fx.customer({ telegramUserId });
    const existing = await fx.service({ customerId, panelId: panel, productId: product });
    await db().execute(
      sql`UPDATE services SET provider_username = 'taken_name' WHERE id = ${existing}`,
    );
    const c = command({ telegramUserId, match: eligible('Taken_Name') });
    expect(await adopt(c)).toMatchObject({
      kind: 'MANUAL_REVIEW',
      reason: 'CONFLICTING_EXISTING_ENTITY',
    });
    expect(await count(sql`SELECT count(*)::int AS n FROM services`)).toBe(1);
  });

  it('an ENDED (TERMINATED) service no longer holds its name: a live adoption of it succeeds', async () => {
    const telegramUserId = tg();
    const customerId = await fx.customer({ telegramUserId });
    const ended = await fx.service({ customerId, panelId: panel, productId: product });
    await db().execute(
      sql`UPDATE services SET provider_username = 'Ended_Name', state = 'TERMINATED',
                 terminated_at = now() WHERE id = ${ended}`,
    );
    const o = await adopted(command({ telegramUserId, match: eligible('Ended_Name') }));
    expect(
      await count(
        sql`SELECT count(*)::int AS n FROM services WHERE lower(provider_username) = 'ended_name'`,
      ),
    ).toBe(2);
    // The partial index still refuses a second LIVE holder of the name.
    await expect(
      db().execute(sql`UPDATE services SET state = 'ACTIVE', terminated_at = NULL,
                              provisioned_at = now() WHERE id = ${ended}`),
    ).rejects.toThrow();
    expect(o.state).toBe('ACTIVE');
  });

  it('A5: a second ended row for one invoice cannot exist, so supersedeEnded only ever retags exactly one', async () => {
    const telegramUserId = tg();
    const customerId = await fx.customer({ telegramUserId });
    const key = invoiceKey();
    const ended = (serviceId: string) =>
      ctx.container.uow.run(tenantA, (tx) =>
        new DrizzleEndedServicesRepository(db()).insertEnded(
          tenantA,
          {
            orderId: ctx.container.ids.uuid(),
            serviceId,
            sourceRef: `invoice:${key}`,
            customerId,
            panelId: panel,
            product: {
              productId: product,
              title: 'سرویس قدیمی',
              durationDays: 30,
              trafficBytes: 50n * GB,
            },
            lineTitle: 'سرویس قدیمی',
            providerUsername: `legacy_${key}_${serviceId.slice(0, 4)}`,
            subscriptionRef: 'c'.repeat(32),
            amountMinor: 150_000n,
            currency: 'IRT',
            purchasedAt: new Date('2025-01-01T00:00:00.000Z'),
            isTest: false,
            now: new Date('2026-10-17T00:00:00.000Z'),
          },
          tx,
        ),
      );
    await ended(ctx.container.ids.uuid());
    const before = await businessRows();
    await expect(ended(ctx.container.ids.uuid())).rejects.toThrow();
    expect(await businessRows(), 'the refused second row left nothing behind').toEqual(before);
    expect(
      await count(
        sql`SELECT count(*)::int AS n FROM services WHERE source_ref = ${`invoice:${key}`}`,
      ),
    ).toBe(1);
  });

  it('an invoice already recorded as an ENDED service is a conflict for a person — never a second row', async () => {
    const telegramUserId = tg();
    const customerId = await fx.customer({ telegramUserId });
    const key = invoiceKey();
    await ctx.container.uow.run(tenantA, (tx) =>
      new DrizzleEndedServicesRepository(db()).insertEnded(
        tenantA,
        {
          orderId: ctx.container.ids.uuid(),
          serviceId: ctx.container.ids.uuid(),
          sourceRef: `invoice:${key}`,
          customerId,
          panelId: panel,
          product: {
            productId: product,
            title: 'سرویس قدیمی',
            durationDays: 30,
            trafficBytes: 50n * GB,
          },
          lineTitle: 'سرویس قدیمی',
          providerUsername: `legacy_${key}`,
          subscriptionRef: 'c'.repeat(32),
          amountMinor: 150_000n,
          currency: 'IRT',
          purchasedAt: new Date('2025-01-01T00:00:00.000Z'),
          isTest: false,
          now: new Date('2026-10-17T00:00:00.000Z'),
        },
        tx,
      ),
    );
    const before = await businessRows();
    expect(await adopt(command({ telegramUserId, legacyInvoiceKey: key }))).toMatchObject({
      kind: 'MANUAL_REVIEW',
      reason: 'CONFLICTING_EXISTING_ENTITY',
    });
    expect(await businessRows()).toEqual(before);
    expect(
      await count(sql`SELECT count(*)::int AS n FROM services WHERE state = 'TERMINATED'`),
    ).toBe(1);
    const restored = await adopted(
      command({
        telegramUserId,
        legacyInvoiceKey: key,
        supersedeEnded: true,
        idempotencyKey: 'fixture:supersede-ended',
      }),
    );
    expect(
      await count(sql`SELECT count(*)::int AS n FROM services
      WHERE source_ref = ${`invoice-superseded:${key}`} AND state = 'TERMINATED'`),
    ).toBe(1);
    expect(
      await count(sql`SELECT count(*)::int AS n FROM orders
      WHERE source_ref = ${`invoice-superseded:${key}`} AND origin = 'LEGACY_HISTORY'`),
    ).toBe(1);
    await db().execute(sql`DELETE FROM legacy_import_map WHERE tenant_id = ${tenantA.tenantId}
      AND legacy_table = 'invoice' AND legacy_id = ${key}`);
    expect(
      await adopt(
        command({ telegramUserId, legacyInvoiceKey: key, idempotencyKey: 'fixture:after-cleanup' }),
      ),
    ).toMatchObject({
      kind: 'ALREADY_ADOPTED',
      serviceId: restored.serviceId,
    });
    const other = tg();
    await fx.customer({ telegramUserId: other });
    expect(
      await adopt(
        command({
          telegramUserId: other,
          legacyInvoiceKey: key,
          idempotencyKey: 'fixture:wrong-owner',
        }),
      ),
    ).toMatchObject({
      kind: 'MANUAL_REVIEW',
      reason: 'CONFLICTING_EXISTING_ENTITY',
    });
  });

  it('an account with no expiry is adopted whatever its plan says; an on_hold one is flagged', async () => {
    const telegramUserId = tg();
    await fx.customer({ telegramUserId });
    const noExpiry = (state: AdoptionRuntimeFacts['state']) =>
      facts({
        state,
        usage: { usedBytes: 0n, totalBytes: 50n * GB, expiresAt: null },
      });
    // The plan is 30 days and the account has NO expiry: attached all the same (owner rule
    // 2026-10-18 — the plan is navigation; a renewal offers the panel's current plans)…
    expect(await adopted(command({ telegramUserId, runtime: noExpiry('active') }))).toMatchObject({
      state: 'ACTIVE',
      reviewFlag: null,
    });
    // …an on-hold one has no clock started yet, and is adopted for a person to look at.
    const held = await adopted(command({ telegramUserId, runtime: noExpiry('on_hold') }));
    expect(held).toMatchObject({ state: 'ACTIVE', reviewFlag: 'PANEL_STATE_ON_HOLD' });
    const [service] = await rows<{ expires_at: string | null }>(
      sql`SELECT expires_at FROM services WHERE id = ${held.serviceId}`,
    );
    expect(service?.expires_at).toBeNull();
  });

  it('a hold of the name in the namespace — another tenant on the same host — is a conflict', async () => {
    const telegramUserId = tg();
    await fx.customer({ telegramUserId });
    // Tenant B adopts `shared01` on its own panel row pointing at the SAME host.
    const runB = await startRun(tenantB);
    const fxB = new AudienceFixtures(ctx, tenantB.tenantId as string);
    const tgB = tg();
    await fxB.customer({ telegramUserId: tgB });
    const panelB = await rickpanel('rpb', tenantB, 'https://rp.example.test');
    const productB = await publicProduct(250_000n, undefined, tenantB, panelB);
    const keyB = invoiceKey();
    const outcomeB = await withoutNetwork(() =>
      ctx.container.legacyAdoption.adopt(tenantB, actor(), {
        runId: runB,
        legacyInvoiceKey: keyB,
        sourceChecksum: SUM(3),
        telegramUserId: tgB,
        match: eligible('shared01', panelB),
        runtime: facts(),
        productId: productB,
        legacyPurchasedAt: null,
        idempotencyKey: `b:${keyB}`,
      }),
    );
    expect(outcomeB.kind).toBe('ADOPTED');
    expect(await adopt(command({ telegramUserId, match: eligible('shared01') }))).toMatchObject({
      kind: 'MANUAL_REVIEW',
      reason: 'CONFLICTING_EXISTING_ENTITY',
    });
  });

  // ---------------------------------------------------------------------------
  // Capacity
  // ---------------------------------------------------------------------------

  it('counts against the panel cap, never refuses, and reports going over it', async () => {
    const telegramUserId = tg();
    const customerId = await fx.customer({ telegramUserId });
    const capped = await rickpanel('cap', tenantA, 'https://cap.example.test', 'rickpanel', 1);
    await fx.service({ customerId, panelId: capped, productId: product });
    const o = await adopted(command({ telegramUserId, match: eligible('capuser1', capped) }));
    expect(o.capacity).toEqual({ maxServices: 1, usedAfter: 2, overCap: true });
    const capacity = new DrizzlePanelCapacityRepository(db());
    const read = await capacity.read(tenantA, capped, new Date());
    expect(read).toMatchObject({ services: 2, used: 2, available: 0 });
    const [audit] = await rows<{ after: { capacity: unknown } }>(sql`
      SELECT after FROM audit_logs WHERE action = 'legacy.service.adopt'`);
    expect(audit?.after.capacity).toEqual({ maxServices: 1, usedAfter: 2, overCap: true });
  });

  // ---------------------------------------------------------------------------
  // Reminders (Item 8 inside the adoption)
  // ---------------------------------------------------------------------------

  it('seeds the passed reminders in the adoption: the next sweep sends nothing historical', async () => {
    const telegramUserId = tg();
    await fx.customer({ telegramUserId });
    const o = await adopted(
      command({
        telegramUserId,
        runtime: facts({
          usage: {
            usedBytes: 46n * GB,
            totalBytes: 50n * GB,
            expiresAt: new Date(Date.now() + 2 * DAY_MS),
          },
        }),
      }),
    );
    expect(o.remindersSeeded).toEqual([
      'EXPIRY_EARLY',
      'EXPIRY_FIRST',
      'USAGE_FIRST',
      'USAGE_SECOND',
    ]);
    await ctx.container.serviceReminderSweep.runOnce(tenantA);
    expect(await count(sql`SELECT count(*)::int AS n FROM customer_notifications`)).toBe(0);
  });

  // ---------------------------------------------------------------------------
  // Revenue exclusion and inertness
  // ---------------------------------------------------------------------------

  it('is never revenue, and neither the provisioner tick nor its earn sweep acts on it', async () => {
    const telegramUserId = tg();
    const customerId = await fx.customer({ telegramUserId });
    const referrer = await fx.customer({ telegramUserId: tg() });
    await fx.referral(referrer, customerId);
    const o = await adopted(command({ telegramUserId }));

    const summary = await ctx.container.reports.summary(tenantA, owner, { range: 'TODAY' });
    expect(summary.sales.current).toBe(0);
    expect(summary.newServices.current).toBe(0);
    expect(summary.revenue.every((m) => m.current === '0')).toBe(true);
    const services = await ctx.container.reports.services(tenantA, owner, { range: 'TODAY' });
    expect(services.activeServices).toBe(1);

    ctx.container.setInstallationTenant(tenantA.tenantId);
    await withoutNetwork(async () => {
      await ctx.container.provisionerLoop.tick();
      await ctx.container.provisionerLoop.tick();
    });
    expect(await count(sql`SELECT count(*)::int AS n FROM provisioning_operations`)).toBe(0);
    expect(await count(sql`SELECT count(*)::int AS n FROM order_cashback`)).toBe(0);
    expect(await count(sql`SELECT count(*)::int AS n FROM order_referral_commissions`)).toBe(0);
    expect(await count(sql`SELECT count(*)::int AS n FROM wallet_entries`)).toBe(0);
    expect(await count(sql`SELECT count(*)::int AS n FROM refunds`)).toBe(0);
    const [order] = await rows<{ state: string }>(
      sql`SELECT state FROM orders WHERE id = ${o.orderId}`,
    );
    expect(order?.state).toBe('PAID');
    expect(providerCalls).toEqual([]);
  });

  it('renewal of an adopted service offers its panel’s CURRENT plans at their current price, never a legacy price', async () => {
    const telegramUserId = tg();
    const customerId = (await fx.customer({ telegramUserId })) as UserId;
    // An operable panel (credentials and activation), as a renewal needs; nothing dials it.
    const created = await ctx.container.panels.create(tenantA, owner, {
      name: 'RP renew',
      providerType: 'rickpanel',
      baseUrl: 'https://rp-renew.example.test',
      credentials: { username: 'nexa', password: 'not-a-real-password' },
      activation: {},
      idempotencyKey: 'panel-p6-renew',
    });
    const renewPanel = created.view.panel.id;
    const o = await adopted(command({ telegramUserId, match: eligible('renewme1', renewPanel) }));
    const actor = (k: string) => ({
      type: 'SYSTEM_JOB' as const,
      id: null,
      label: 'telegram-update:test',
      surface: 'TELEGRAM' as const,
      correlationId: k as CorrelationId,
    });
    // Owner rule 2026-10-18: the adopted service's own product (on another panel) is never
    // what it renews from; its panel sells nothing yet, so there is nothing to offer.
    const empty = await ctx.container.commercialActions.offer(
      tenantA,
      actor('offer-empty'),
      customerId,
      o.serviceId,
      'RENEW',
    );
    expect(empty).toMatchObject({ plans: [] });
    const plan = await publicProduct(250_000n, undefined, tenantA, renewPanel);
    const offered = await ctx.container.commercialActions.offer(
      tenantA,
      actor('offer-plan'),
      customerId,
      o.serviceId,
      'RENEW',
    );
    expect(offered.plans?.map((p) => p.id)).toEqual([plan]);
    const quote = async (productId?: string): Promise<bigint> => {
      const k = `renew-${String(T())}`;
      const { order } = await ctx.container.commercialActions.draft(tenantA, actor(k), customerId, {
        serviceId: o.serviceId,
        kind: 'RENEW',
        ...(productId === undefined ? {} : { productId }),
        idempotencyKey: k,
      });
      return order.totals.total.amountMinor;
    };
    expect(await quote(plan)).toBe(250_000n);
    await db().execute(sql`UPDATE products SET price_amount = 310000 WHERE id = ${plan}`);
    expect(await quote(plan)).toBe(310_000n);
    // Without a chosen plan, or with the service's own (navigation) product: refused.
    await expect(quote()).rejects.toMatchObject({
      code: COMMERCE_ERROR_CODES.SERVICE_ACTION_UNAVAILABLE,
    });
    await expect(quote(product)).rejects.toMatchObject({
      code: COMMERCE_ERROR_CODES.SERVICE_ACTION_UNAVAILABLE,
    });
  });

  // ---------------------------------------------------------------------------
  // Authority, scope and tenancy
  // ---------------------------------------------------------------------------

  it('refuses an administrator without maintenance.run, audits the denial, writes nothing', async () => {
    const telegramUserId = tg();
    await fx.customer({ telegramUserId });
    const observer = adminActorFor(
      await createAdmin(ctx.container, tenantA, { username: 'obs-p6', roleKeys: ['observer'] }),
    );
    await expect(adopt(command({ telegramUserId }), tenantA, observer)).rejects.toSatisfy(
      (e: unknown) => isNexaError(e) && e.kind === 'PERMISSION_DENIED',
    );
    expect(
      await count(sql`SELECT count(*)::int AS n FROM audit_logs
                       WHERE action = 'legacy.service.adopt' AND result = 'DENIED'`),
    ).toBe(1);
    expect(await count(sql`SELECT count(*)::int AS n FROM legacy_import_map`)).toBe(0);
    expect(await businessRows()).toMatchObject({ orders: 0, services: 0 });
  });

  it('refuses a stopped tenant inside the transaction', async () => {
    const telegramUserId = tg();
    await fx.customer({ telegramUserId });
    await db().execute(sql`UPDATE tenants SET status = 'STOPPED' WHERE id = ${tenantA.tenantId}`);
    await expect(adopt(command({ telegramUserId }))).rejects.toMatchObject({
      code: 'commerce.request_invalid',
    });
    // A review decision is a write too: a stopped tenant records no map row either.
    await expect(adopt(command({ telegramUserId: tg() }))).rejects.toMatchObject({
      code: 'commerce.request_invalid',
    });
    expect(await count(sql`SELECT count(*)::int AS n FROM legacy_import_map`)).toBe(0);
  });

  it('keeps tenants apart: another tenant’s panel or customer is never used', async () => {
    const telegramUserId = tg();
    await fx.customer({ telegramUserId });
    const panelB = await rickpanel('rpb', tenantB, 'https://rpb2.example.test');
    expect(
      await adopt(command({ telegramUserId, match: eligible('isol01', panelB) })),
    ).toMatchObject({
      kind: 'MANUAL_REVIEW',
      reason: 'PANEL_UNMAPPED',
    });
    const fxB = new AudienceFixtures(ctx, tenantB.tenantId as string);
    const onlyInB = tg();
    await fxB.customer({ telegramUserId: onlyInB });
    expect(await adopt(command({ telegramUserId: onlyInB }))).toMatchObject({
      kind: 'MANUAL_REVIEW',
      reason: 'CUSTOMER_MISSING',
    });
    expect(await count(sql`SELECT count(*)::int AS n FROM services`)).toBe(0);
  });

  it('records provenance the run finishes with: imported and review counters from map rows', async () => {
    const telegramUserId = tg();
    await fx.customer({ telegramUserId });
    await adopted(command({ telegramUserId }));
    await adopt(command({ telegramUserId, productId: null }));
    const repo = new DrizzleLegacyImportRepository(db());
    const finished = await ctx.container.uow.run(tenantA, (tx) =>
      repo.finish(tenantA, runId, { status: 'COMPLETED' }, new Date(), tx),
    );
    expect(finished).toMatchObject({ rowsImported: 1, rowsManualReview: 1 });
  });

  // ---------------------------------------------------------------------------
  // NEXA v096 PR-2: several adoptions in ONE transaction (`adoptMany`)
  // ---------------------------------------------------------------------------

  /** The container's adoption service with its store's `insertAdoption` wrapped. */
  function batchService(
    hook: (legacyInvoiceSourceRef: string, call: number) => void,
  ): LegacyAdoptionService {
    const deps = (ctx.container.legacyAdoption as unknown as { deps: LegacyAdoptionDeps }).deps;
    let calls = 0;
    const store = Object.create(deps.store) as LegacyAdoptionDeps['store'];
    store.insertAdoption = async (
      ...args: Parameters<LegacyAdoptionDeps['store']['insertAdoption']>
    ) => {
      calls += 1;
      hook(args[1].sourceRef, calls);
      return deps.store.insertAdoption(...args);
    };
    return new LegacyAdoptionService({ ...deps, store });
  }

  const adoptionAudits = () =>
    count(sql`SELECT count(*)::int AS n FROM audit_logs
               WHERE action = 'legacy.service.adopt' AND result = 'SUCCESS'`);

  it('adoptMany writes, per invoice, exactly what one-at-a-time adoption writes', async () => {
    const commands: LegacyAdoptionCommand[] = [];
    for (let i = 0; i < 4; i += 1) {
      const telegramUserId = tg();
      await fx.customer({ telegramUserId });
      commands.push(command({ telegramUserId }));
    }
    // A customer P7 never created: manual review, its map row written in the same batch.
    commands.push(command({ telegramUserId: tg() }));
    const outcomes = await withoutNetwork(() =>
      ctx.container.legacyAdoption.adoptMany(tenantA, actor(), commands),
    );
    expect(outcomes.map((o) => o.kind)).toEqual([
      'ADOPTED',
      'ADOPTED',
      'ADOPTED',
      'ADOPTED',
      'MANUAL_REVIEW',
    ]);
    expect(outcomes[4]).toMatchObject({ reason: 'CUSTOMER_MISSING', recorded: true });
    expect(await businessRows()).toMatchObject({ orders: 4, services: 4, reservations: 4 });
    expect(await adoptionAudits()).toBe(4);
    expect(
      await count(
        sql`SELECT count(*)::int AS n FROM outbox_messages WHERE event_type = 'ServiceAdopted'`,
      ),
    ).toBe(4);
    // The same keys replay, one by one or as a batch, and write nothing.
    const before = await businessRows();
    expect(await adopt(commands[0] as LegacyAdoptionCommand)).toEqual(outcomes[0]);
    expect(
      await withoutNetwork(() =>
        ctx.container.legacyAdoption.adoptMany(tenantA, actor(), commands),
      ),
    ).toEqual(outcomes);
    expect(await businessRows()).toEqual(before);
    expect(providerCalls).toEqual([]);
  });

  it('a crash in the middle of a batched write leaves none of that batch; the resume writes each once', async () => {
    const commands: LegacyAdoptionCommand[] = [];
    for (let i = 0; i < 7; i += 1) {
      const telegramUserId = tg();
      await fx.customer({ telegramUserId });
      commands.push(command({ telegramUserId }));
    }
    const first = commands.slice(0, 3);
    const second = commands.slice(3);
    // Batch one commits.
    const done = await withoutNetwork(() =>
      ctx.container.legacyAdoption.adoptMany(tenantA, actor(), first),
    );
    expect(done.map((o) => o.kind)).toEqual(['ADOPTED', 'ADOPTED', 'ADOPTED']);

    // Batch two "crashes" after its second service row: from then on the process is dead
    // (every write fails), so neither the batch nor the one-at-a-time retry gets anywhere.
    let dead = false;
    const crashing = batchService((_ref, call) => {
      if (call === 2) dead = true;
      if (dead) throw new Error('simulated crash');
    });
    await expect(
      withoutNetwork(() => crashing.adoptMany(tenantA, actor(), second)),
    ).rejects.toThrow('simulated crash');
    // Nothing of batch two: the batch is one transaction.
    expect(await businessRows()).toMatchObject({ orders: 3, services: 3, reservations: 3 });
    expect(await adoptionAudits()).toBe(3);
    expect(
      await count(sql`SELECT count(*)::int AS n FROM legacy_import_map WHERE status = 'IMPORTED'`),
    ).toBe(3);

    // The resume: every invoice again, in batches. Batch one replays, batch two is written once.
    const resumed = await withoutNetwork(() =>
      ctx.container.legacyAdoption.adoptMany(tenantA, actor(), commands),
    );
    expect(resumed.slice(0, 3)).toEqual(done);
    expect(resumed.map((o) => o.kind)).toEqual(Array.from({ length: 7 }, () => 'ADOPTED'));
    expect(await businessRows()).toMatchObject({ orders: 7, services: 7, reservations: 7 });
    expect(await adoptionAudits()).toBe(7);
    expect(
      await count(sql`SELECT count(*)::int AS n FROM legacy_import_map WHERE status = 'IMPORTED'`),
    ).toBe(7);
    expect(await count(sql`SELECT count(DISTINCT provider_username)::int AS n FROM services`)).toBe(
      7,
    );
  });

  it('an invoice that cannot be written: the batch rolls back, then one at a time as before', async () => {
    const commands: LegacyAdoptionCommand[] = [];
    for (let i = 0; i < 3; i += 1) {
      const telegramUserId = tg();
      await fx.customer({ telegramUserId });
      commands.push(command({ telegramUserId }));
    }
    const bad = `invoice:${(commands[1] as LegacyAdoptionCommand).legacyInvoiceKey}`;
    const failing = batchService((ref) => {
      if (ref === bad) throw new Error('this invoice cannot be written');
    });
    await expect(
      withoutNetwork(() => failing.adoptMany(tenantA, actor(), commands)),
    ).rejects.toThrow('this invoice cannot be written');
    // Exactly the one-at-a-time loop's result: the invoice before it written, it and the
    // one after it not.
    expect(await businessRows()).toMatchObject({ orders: 1, services: 1 });
    expect(await mapRow((commands[0] as LegacyAdoptionCommand).legacyInvoiceKey)).toMatchObject({
      status: 'IMPORTED',
    });
    expect(await mapRow((commands[1] as LegacyAdoptionCommand).legacyInvoiceKey)).toBeUndefined();
    expect(await mapRow((commands[2] as LegacyAdoptionCommand).legacyInvoiceKey)).toBeUndefined();
  });

  it('adoptMany waits for its turn once, before it takes the panel, and writes nothing before', async () => {
    const commands: LegacyAdoptionCommand[] = [];
    for (let i = 0; i < 3; i += 1) {
      const telegramUserId = tg();
      await fx.customer({ telegramUserId });
      commands.push(command({ telegramUserId }));
    }
    let turns = 0;
    let open = false;
    const writesBeforeTurn: string[] = [];
    const service = batchService((ref) => {
      if (!open) writesBeforeTurn.push(ref);
    });
    const outcomes = await withoutNetwork(() =>
      service.adoptMany(tenantA, actor(), commands, {
        beforePanelLock: async () => {
          turns += 1;
          await new Promise((r) => setTimeout(r, 30));
          open = true;
        },
      }),
    );
    expect(outcomes.map((o) => o.kind)).toEqual(['ADOPTED', 'ADOPTED', 'ADOPTED']);
    expect(turns).toBe(1);
    expect(writesBeforeTurn).toEqual([]);
  });

  it('adoptMany refuses an administrator without maintenance.run before writing anything', async () => {
    const telegramUserId = tg();
    await fx.customer({ telegramUserId });
    const observer = adminActorFor(
      await createAdmin(ctx.container, tenantA, { username: 'obs-p6b', roleKeys: ['observer'] }),
    );
    await expect(
      withoutNetwork(() =>
        ctx.container.legacyAdoption.adoptMany(tenantA, observer, [command({ telegramUserId })]),
      ),
    ).rejects.toSatisfy((e: unknown) => isNexaError(e) && e.kind === 'PERMISSION_DENIED');
    expect(await count(sql`SELECT count(*)::int AS n FROM legacy_import_map`)).toBe(0);
    expect(await businessRows()).toMatchObject({ orders: 0, services: 0 });
  });
});
