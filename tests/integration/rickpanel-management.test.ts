import { createServer, type Server } from 'node:http';
import { cleanupArgs, runHistoricalCleanup } from '../../apps/api/src/historical-cleanup.cli';
import {
  generateSessionToken,
  hashSessionToken,
} from '../../apps/api/src/modules/platform/identity/application/session-token';
import { sha256Hex } from '../../apps/api/src/infrastructure/crypto/operation-id';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  asId,
  EMPTY_PRODUCT_DISPLAY,
  money,
  type ActorContext,
  type BotInstanceId,
  type CorrelationId,
  type OrderId,
  type PanelId,
  type ProductCategoryId,
  type ProductId,
  type UserId,
} from '@nexa/contracts';
import { DrizzleProductRepository } from '../../apps/api/src/modules/commerce/catalog/infrastructure/drizzle-product.repository';
import { DrizzleOperationRepository } from '../../apps/api/src/modules/commerce/provisioning/infrastructure/drizzle-operation.repository';
import { DrizzleServiceRepository } from '../../apps/api/src/modules/commerce/provisioning/infrastructure/drizzle-service.repository';
import type { ServiceRecord } from '../../apps/api/src/modules/commerce/provisioning/application/ports';
import { startFakeRickpanel, type FakeRickpanel } from '../support/fake-rickpanel';
import {
  adminActorFor,
  createAdmin,
  createTestContext,
  validatePanelConnection,
  SEED_IDS,
  tenantA,
  type TestContext,
} from './harness';

/**
 * RickPanel service management through the APPLICATION layer — plan §6.1.
 *
 * The adapter's unit tests prove each request it sends; `rickpanel-new-service` and
 * `rickpanel-rotate-link` prove the create and the rotation end to end. This proves the
 * rest of what an operator or a customer can do to a RickPanel-backed service, through
 * the shipped container — the real commercial-action service, the real settlement, the
 * real provisioner, the real `RickpanelAdapter` over the real `SafeHttpClient` — against
 * `tests/support/fake-rickpanel.ts`, and checks four things of every one:
 *
 *   - Nexa and the panel AGREE afterwards, read from the panel's own record;
 *   - money moves exactly once, and only for what was bought;
 *   - a replay after a lost answer converges rather than applying twice;
 *   - the panel's operability is decided again before anything is sent to it.
 *
 * What these cannot prove is that the real panel behaves like the fake.
 * `tests/acceptance/real-panel-rickpanel.test.ts` is that, and it has not been run.
 */

const DAY_MS = 86_400_000;
const PACKAGE_TRAFFIC = 21_474_836_480n;
const PACKAGE_DAYS = 15;

const BOT_A = SEED_IDS.botA1 as BotInstanceId;

const systemActor = (correlationId: string): ActorContext => ({
  type: 'SYSTEM_JOB',
  id: null,
  label: 'telegram-update:test',
  surface: 'TELEGRAM',
  correlationId: correlationId as CorrelationId,
});

/** One Telegram request the stand-in will hold until released, and how to answer it. */
interface Hold {
  readonly status: number;
  readonly body: unknown;
  arrived: () => void;
  release: Promise<void>;
}

describe('RickPanel service management through the application layer', () => {
  let ctx: TestContext;
  let telegram: Server;
  let sent: { url: string; body: Record<string, unknown> }[];
  let hold: Hold | null;
  let panel: FakeRickpanel;
  let products: DrizzleProductRepository;
  let services: DrizzleServiceRepository;
  let operations: DrizzleOperationRepository;
  let panelId: string;
  let customerId: UserId;
  let owner: ActorContext;

  beforeAll(async () => {
    telegram = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        // A photo goes out as multipart; a body that is not JSON is kept raw rather
        // than thrown on, which would leave the request unanswered and the send UNCONFIRMED.
        let body: Record<string, unknown>;
        try {
          body = raw.length === 0 ? {} : (JSON.parse(raw) as Record<string, unknown>);
        } catch {
          body = { unparseable: raw };
        }
        sent.push({ url: request.url ?? '', body });
        const held = hold;
        hold = null;
        if (held === null) {
          response.writeHead(200, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ ok: true, result: { message_id: 7 } }));
          return;
        }
        held.arrived();
        void held.release.then(() => {
          response.writeHead(held.status, { 'content-type': 'application/json' });
          response.end(JSON.stringify(held.body));
        });
      });
    });
    await new Promise<void>((resolve) => telegram.listen(0, '127.0.0.1', resolve));
    const address = telegram.address();
    if (address === null || typeof address === 'string') throw new Error('no address');
    ctx = await createTestContext({
      PANEL_HTTP_ALLOW_LOOPBACK: 'true',
      PANEL_HTTP_TIMEOUT_MS: '1000',
      TELEGRAM_API_BASE_URL: `http://127.0.0.1:${String(address.port)}`,
    });
  }, 120_000);

  afterAll(async () => {
    await ctx?.close();
    telegram.closeAllConnections();
    await new Promise<void>((resolve) => telegram.close(() => resolve()));
  });

  afterEach(async () => {
    await panel?.close();
  });

  beforeEach(async () => {
    await ctx.reset();
    ctx.container.setInstallationTenant(tenantA.tenantId);
    products = new DrizzleProductRepository(ctx.container.database.db);
    services = new DrizzleServiceRepository(ctx.container.database.db);
    operations = new DrizzleOperationRepository(ctx.container.database.db);
    sent = [];
    hold = null;

    panel = await startFakeRickpanel({ host: '127.0.0.2' });
    owner = adminActorFor(
      await createAdmin(ctx.container, tenantA, { username: 'owner-mgmt', roleKeys: ['owner'] }),
    );
    const created = await ctx.container.panels.create(tenantA, owner, {
      name: 'Rick',
      providerType: 'rickpanel',
      baseUrl: panel.baseUrl,
      credentials: { username: panel.username, password: panel.password },
      activation: {},
      idempotencyKey: 'panel-mgmt-create',
    });
    panelId = created.view.panel.id;
    await validatePanelConnection(ctx.container, tenantA, panelId);

    const resolved = await ctx.container.customers.resolveFromUpdate(tenantA, systemActor('r'), {
      intake: 'INTERNAL',
      idempotencyKey: 'resolve-mgmt',
      telegramUserId: '940940',
      from: { id: 940940, first_name: 'سارا' },
      botInstanceId: BOT_A,
    });
    customerId = resolved.customer.id;
  });

  async function paidProduct(): Promise<ProductId> {
    const product = await products.create(tenantA, {
      id: ctx.container.ids.uuid() as ProductId,
      draft: {
        title: 'پلن ریک',
        description: null,
        audience: 'EVERYONE',
        sortOrder: 10,
        panelId: panelId as PanelId,
        categoryId: SEED_IDS.categoryA as ProductCategoryId,
        specification: { durationDays: 30, trafficBytes: 53_687_091_200n, deviceLimit: null },
        price: money(250_000n, 'IRT'),
        display: EMPTY_PRODUCT_DISPLAY,
      },
      now: ctx.container.clock.now(),
    });
    await products.setStatus(tenantA, product.id, 'INACTIVE', 'ACTIVE', ctx.container.clock.now());
    return product.id;
  }

  async function paidOrder(key: string): Promise<OrderId> {
    const productId = await paidProduct();
    const draft = await ctx.container.orders.createDraft(tenantA, systemActor(key), {
      idempotencyKey: `${key}-draft`,
      customerId,
      productId,
    });
    const confirmed = await ctx.container.orders.confirm(tenantA, systemActor(key), {
      idempotencyKey: `${key}-confirm`,
      customerId,
      orderId: draft.id,
    });
    await ctx.container.wallet.adjust(tenantA, owner, customerId, {
      idempotencyKey: `${key}-credit`,
      direction: 'CREDIT',
      amountMinor: 1_000_000n,
      currency: 'IRT',
      note: 'fixture',
    });
    await ctx.container.payments.settleFromWallet(tenantA, systemActor(key), customerId, {
      idempotencyKey: `${key}-pay`,
      orderId: confirmed.id,
    });
    return confirmed.id;
  }

  /** A service that is ACTIVE and whose first link has been delivered. */
  async function deliveredService(key: string): Promise<ServiceRecord> {
    const orderId = await paidOrder(key);
    await ctx.container.provisionerLoop.tick();
    const service = await services.findByOrderId(tenantA, orderId);
    if (service === null || service.state !== 'ACTIVE') throw new Error('not provisioned');
    expect(service.deliveryState).toBe('DELIVERED');
    return service;
  }

  it('re-reads exact RickPanel identity and limited allowance before an ACTIVE deletion', async () => {
    const service = await deliveredService('ad-verified');
    const remote = panel.users.get(service.providerUsername);
    if (!remote || !service.expiresAt) throw new Error('Missing fixture user');
    expect(service.providerUserId).toBeNull();
    remote.status = 'limited';
    remote.usedTraffic = remote.dataLimit;
    const flags = await ctx.container.featureFlags.list(tenantA, owner);
    await ctx.container.featureFlags.set(tenantA, owner, {
      key: 'service_auto_delete',
      enabled: true,
      expectedVersion: flags.find((flag) => flag.key === 'service_auto_delete')?.version ?? null,
      idempotencyKey: 'ad-verified-flag',
      confirmKey: 'service_auto_delete',
      reason: 'Verified fixture',
    });
    for (const [name, value] of [
      ['after_traffic_days', 2],
      ['warn_hours', 0],
    ] as const) {
      await ctx.container.settingsService.set(tenantA, owner, {
        key: `service.auto_delete.${name}`,
        value,
        expectedVersion: null,
        idempotencyKey: `ad-verified-${name}`,
      });
    }
    await ctx.container.database.db
      .execute(sql`UPDATE services SET traffic_used_bytes = traffic_limit_bytes,
      usage_synced_at = clock_timestamp() + interval '1 second' WHERE id = ${service.id}`);
    await ctx.container.database.db.execute(sql`UPDATE services SET traffic_exhausted_observed_at =
      now() - interval '3 days' WHERE id = ${service.id} AND traffic_exhausted_observed_at IS NOT NULL`);
    expect((await ctx.container.serviceAutoDelete.runOnce(tenantA)).planned).toBe(1);
    await ctx.container.provisionerLoop.tick();
    expect((await reload(service.id)).state).toBe('TERMINATED');
    expect(panel.users.has(service.providerUsername)).toBe(false);
  });

  const reload = async (id: string): Promise<ServiceRecord> => {
    const found = await services.findById(tenantA, id as never);
    if (found === null) throw new Error('service vanished');
    return found;
  };

  it.each([
    'success',
    'replacement',
    'unknown',
    'local-failure',
    'baseline',
    'lower-on-rescan',
    'lower-after-scan',
    'accepted',
  ] as const)('silent historical cleanup with a real worker: %s', async (mode) => {
    const c = ctx.container;
    const service = await deliveredService('backlog');
    const remote = panel.users.get(service.providerUsername);
    if (!remote || !owner.id) throw new Error('fixture incomplete');
    remote.usedTraffic = remote.dataLimit + (mode.startsWith('lower-') ? 20 : 0);
    remote.status = 'limited';
    const current = (await c.featureFlags.list(tenantA, owner)).find(
      (f) => f.key === 'service_auto_delete',
    );
    await c.featureFlags.set(tenantA, owner, {
      key: 'service_auto_delete',
      enabled: true,
      expectedVersion: current?.version ?? null,
      idempotencyKey: 'cleanup-feature',
      confirmKey: 'service_auto_delete',
      reason: 'integration test',
    });
    await c.settingsService.set(tenantA, owner, {
      key: 'service.auto_delete.after_traffic_days',
      value: 1,
      expectedVersion: null,
      idempotencyKey: 'cleanup-days',
    });
    const now = new Date(Date.now() + 2 * DAY_MS);
    const clock = vi.spyOn(c.clock, 'now').mockImplementation(() => now);
    try {
      const session = generateSessionToken();
      await c.sessions.create(tenantA, {
        id: asId<'AdminSessionId'>(c.ids.uuid()),
        adminId: asId<'AdminId'>(owner.id),
        tokenHash: hashSessionToken(session),
        issuedAt: now,
        expiresAt: new Date(now.getTime() + DAY_MS),
        ip: null,
        userAgent: null,
      });
      await c.database.db
        .execute(sql`UPDATE services SET traffic_used_bytes=traffic_limit_bytes,auto_delete_legacy=true,
        usage_synced_at=${now} WHERE id=${service.id}`);
      await c.database.db
        .execute(sql`INSERT INTO service_usage_snapshots(tenant_id,service_id,bucket_at,taken_at,total_bytes,used_bytes,expires_at)
        SELECT tenant_id,id,date_trunc('hour',stamp),stamp,traffic_limit_bytes,traffic_limit_bytes,expires_at FROM services,
          generate_series(${now}::timestamptz-interval '36 hours',${now}::timestamptz,interval '6 hours') stamp WHERE id=${service.id}`);
      if (mode === 'baseline') {
        await c.database.db.execute(
          sql`DELETE FROM service_usage_snapshots WHERE service_id=${service.id} AND taken_at<${now}::timestamptz-interval '18 hours'`,
        );
        await c.database.db
          .execute(sql`INSERT INTO service_reminder_baselines(tenant_id,service_id,baseline_at,basis_expires_at,basis_traffic_limit_bytes,used_bytes)
          SELECT tenant_id,id,${now}::timestamptz-interval '36 hours',expires_at,traffic_limit_bytes,traffic_limit_bytes FROM services WHERE id=${service.id}`);
        const dry = cleanupArgs(['--tenant', tenantA.tenantId, '--panel', panelId]);
        expect(await runHistoricalCleanup(c, dry, session, '')).toMatchObject({
          mode: 'DRY_RUN',
          eligible: 0,
          rows: [
            { observedExhaustion: now.getTime() - 18 * 3600000, reasons: ['GRACE_OR_NOT_EXPIRED'] },
          ],
        });
        return;
      }
      const runId = c.ids.uuid();
      await c.database.db.execute(sql`INSERT INTO service_auto_delete_runs(
          id,tenant_id,service_id,customer_id,panel_id,cycle_state,cycle_since,cause,days,service_label,
          delete_after,warned_at,state,created_at,updated_at)
          SELECT ${runId},tenant_id,id,customer_id,panel_id,'EXPIRED',${now}::timestamptz-interval '2 days',
            'TRAFFIC',1,provider_username,${now},${now},'SCHEDULED',${now},${now} FROM services WHERE id=${service.id}`);
      await c.database.db.execute(sql`INSERT INTO customer_notifications(
          id,tenant_id,customer_id,bot_instance_id,kind,subject_id,state)
          VALUES (${c.ids.uuid()},${tenantA.tenantId},${customerId},${BOT_A},'SERVICE_AUTO_DELETE_WARNING',${runId},'PENDING')`);
      const snapshot = async () =>
        (
          await c.database.db.execute(sql`SELECT
       (SELECT count(*) FROM orders WHERE business_domain='VPN') AS orders,
       (SELECT count(*) FROM payments WHERE business_domain='VPN') AS payments,
       (SELECT count(*) FROM customer_notifications) AS notices,
       (SELECT count(*) FROM audit_logs) AS logs,(SELECT count(*) FROM provisioning_operations) AS operations`)
        ).rows[0];
      const dry = cleanupArgs(['--tenant', tenantA.tenantId, '--panel', panelId]);
      const before = await snapshot();
      if (mode === 'success') {
        await expect(
          runHistoricalCleanup(c, { ...dry, tenant: SEED_IDS.tenantB }, session, ''),
        ).rejects.toThrow('Owner required');
        panel.listMode = 'bare-array';
        expect(await runHistoricalCleanup(c, dry, session, '')).toMatchObject({
          mode: 'STOPPED',
          diagnostics: { complete: false, reason: 'NOT_A_PAGE', attempts: 1, pagesRequested: 1 },
        });
        panel.listMode = 'documented';
      }
      const report = await runHistoricalCleanup(c, dry, session, '');
      expect(report).toMatchObject({
        mode: 'DRY_RUN',
        eligible: 1,
        rows: [{ serviceId: service.id, reasons: [], cause: 'TRAFFIC' }],
      });
      expect(await snapshot()).toEqual(before);
      const raw = JSON.stringify(report) + '\n';
      expect(raw).not.toContain(service.providerUsername);
      const apply = { ...dry, approved: sha256Hex(raw) };
      const sentBefore = sent.length;
      if (mode === 'replacement') remote.expire += 86400;
      if (mode === 'lower-on-rescan') remote.usedTraffic = remote.dataLimit + 1;
      const unresolved = mode === 'unknown' || mode === 'accepted';
      if (unresolved)
        panel.intercept = (req) =>
          req.method === 'DELETE' ? { status: mode === 'accepted' ? 202 : 404 } : null;
      const worker = async () => {
        if (mode === 'lower-after-scan') remote.usedTraffic = remote.dataLimit + 1;
        await c.provisioner.runOnce(tenantA);
      };
      let failed = false;
      const transition = DrizzleServiceRepository.prototype.transition;
      const spy = vi
        .spyOn(DrizzleServiceRepository.prototype, 'transition')
        .mockImplementation(function (
          this: DrizzleServiceRepository,
          ...args: Parameters<typeof transition>
        ) {
          if (mode === 'local-failure' && !failed && args[3] === 'TERMINATED') {
            failed = true;
            return Promise.resolve(false);
          }
          return transition.apply(this, args);
        });
      try {
        const run = () => runHistoricalCleanup(c, apply, session, raw, worker);
        const result = await run();
        const deletes = () => panel.requests.filter((r) => r.method === 'DELETE').length;
        if (mode === 'lower-after-scan') {
          expect(result).toMatchObject({ results: [{ state: 'ABANDONED' }] });
          expect(deletes()).toBe(0);
          expect((await reload(service.id)).state).toBe('ACTIVE');
          return;
        }
        if (mode === 'replacement' || mode === 'lower-on-rescan') {
          expect(result).toMatchObject({ results: [{ state: 'SKIPPED' }] });
          expect(deletes()).toBe(0);
          return;
        }
        if (mode === 'local-failure') {
          expect(failed).toBe(true);
          expect((await reload(service.id)).state).toBe('ACTIVE');
          expect(
            (
              await c.database.db.execute(
                sql`SELECT 1 FROM audit_logs WHERE action='service.auto_delete.acknowledged'`,
              )
            ).rows,
          ).toHaveLength(1);
          await c.database.db
            .execute(sql`UPDATE provisioning_operations SET lease_until=${new Date(now.getTime() - 1000)}
            WHERE type='TERMINATE' AND state='IN_FLIGHT'`);
          await c.provisionerLoop.tick();
          await c.database.db.execute(sql`UPDATE provisioning_operations SET next_attempt_at=${now}
            WHERE type='TERMINATE' AND state='UNKNOWN'`);
          await c.provisionerLoop.tick();
        } else
          expect(result).toMatchObject({
            results: [{ state: mode === 'success' ? 'SUCCEEDED' : 'UNKNOWN' }],
          });
        const expected = unresolved ? 'ACTIVE' : 'TERMINATED';
        expect((await reload(service.id)).state).toBe(expected);
        expect(panel.users.has(service.providerUsername)).toBe(unresolved);
        expect(await run()).toMatchObject({
          results: [{ state: unresolved ? 'UNKNOWN' : 'SUCCEEDED' }],
        });
        expect(deletes()).toBe(1);
        if (!unresolved)
          expect((await services.listedCountsForCustomer(tenantA, customerId, now)).listed).toBe(0);
        expect(
          (
            await c.database.db.execute(
              sql`SELECT state FROM customer_notifications WHERE subject_id=${runId}`,
            )
          ).rows,
        ).toEqual([{ state: 'SUPERSEDED' }]);
        if (unresolved) {
          expect(
            (
              await c.database.db.execute(
                sql`SELECT 1 FROM audit_logs WHERE action='service.auto_delete.acknowledged'`,
              )
            ).rows,
          ).toHaveLength(0);
          panel.removeUser(service.providerUsername);
          expect(await runHistoricalCleanup(c, dry, session, '')).toMatchObject({
            review: [{ finding: 'UNSEEN_BOTH_WALKS_OWNERSHIP_UNCERTAIN', retry: false }],
          });
          expect(deletes()).toBe(1);
        }
        const after = await snapshot();
        expect(after).toMatchObject({
          orders: before?.['orders'],
          payments: before?.['payments'],
          notices: before?.['notices'],
        });
        expect(sent.length).toBe(sentBefore);
      } finally {
        spy.mockRestore();
      }
    } finally {
      clock.mockRestore();
    }
  });
  /** A purchasable package of one kind. */
  async function offeredAddon(
    kind: 'ADD_TRAFFIC' | 'ADD_TIME',
    amount: { trafficBytes?: bigint; durationDays?: number },
    key: string,
  ): Promise<string> {
    const created = await ctx.container.serviceAddons.create(tenantA, owner, {
      idempotencyKey: `${key}-addon`,
      draft: {
        kind,
        title: kind === 'ADD_TRAFFIC' ? 'بسته ۱۰ گیگ' : 'بسته ۱۵ روز',
        sortOrder: 10,
        specification: {
          kind,
          trafficBytes: amount.trafficBytes ?? null,
          durationDays: amount.durationDays ?? null,
        },
        price: money(50_000n, 'IRT'),
      },
    });
    await ctx.container.serviceAddons.activate(tenantA, owner, {
      idempotencyKey: `${key}-addon-on`,
      addonId: created.id,
    });
    return created.id;
  }

  /** Quote, confirm, pay from the wallet — the three taps a customer makes. */
  async function buy(
    serviceId: string,
    kind: 'RENEW' | 'ADD_TRAFFIC' | 'ADD_TIME',
    addonId: string | null,
    key: string,
    productId?: ProductId,
  ): Promise<OrderId> {
    const { order } = await ctx.container.commercialActions.draft(
      tenantA,
      systemActor(key),
      customerId,
      {
        serviceId,
        kind,
        ...(addonId === null ? {} : { addonId }),
        ...(productId === undefined ? {} : { productId }),
        idempotencyKey: `act-${key}-quote`,
      },
    );
    await ctx.container.commercialActions.confirm(tenantA, systemActor(key), customerId, {
      orderId: order.id,
      idempotencyKey: `act-${key}-confirm`,
    });
    await ctx.container.payments.settleFromWallet(tenantA, systemActor(key), customerId, {
      idempotencyKey: `act-${key}-pay`,
      orderId: order.id,
    });
    return order.id;
  }

  const operationOf = async (serviceId: string, type: string) =>
    (await operations.listForService(tenantA, serviceId, 50)).find(
      (operation) => operation.type === type,
    );

  const ledger = async () =>
    (
      (await ctx.container.database.db.execute(
        sql`SELECT direction, reason, amount::text AS amount FROM wallet_entries
             WHERE customer_id = ${customerId} ORDER BY created_at, id` as never,
      )) as unknown as { rows: { direction: string; reason: string; amount: string }[] }
    ).rows;
  const debits = async () =>
    (await ledger()).filter((one) => one.direction === 'DEBIT' && one.reason === 'PURCHASE');
  const refunds = async () => (await ledger()).filter((one) => one.reason === 'REFUND');

  const makeDue = () =>
    ctx.container.database.db.execute(
      sql`UPDATE provisioning_operations SET next_attempt_at = now() - interval '1 hour'
           WHERE state = 'PLANNED'`,
    );

  /** What the panel holds for this service, from its own record. */
  const onPanel = (service: ServiceRecord) => panel.users.get(service.providerUsername ?? '');

  /** Nexa and the panel hold the same expiry and the same data limit. */
  function expectAgreement(service: ServiceRecord): void {
    const held = onPanel(service);
    expect(held, 'the panel holds no account for this service').toBeDefined();
    expect(held?.dataLimit, 'data limit: panel vs Nexa').toBe(
      Number(service.trafficLimitBytes ?? 0n),
    );
    expect(held?.expire, 'expiry: panel vs Nexa').toBe(
      service.expiresAt === null ? 0 : Math.floor(service.expiresAt.getTime() / 1000),
    );
  }

  it.each([
    ['ADD_TRAFFIC', 'success'],
    ['ADD_TIME', 'success'],
    ['RENEW', 'success'],
    ['ADD_TRAFFIC', 'lost-response'],
    ['ADD_TRAFFIC', 'stays-expired'],
    ['ADD_TIME', 'provider-missing'],
  ] as const)(
    'settles a delivered panel trial %s (%s) with one charge and preserves its history',
    async (kind, outcome) => {
      const c = ctx.container;
      const config = await c.panelTrials.get(tenantA, owner, panelId);
      await c.panelTrials.update(tenantA, owner, panelId, {
        idempotencyKey: 'trial-settings',
        expectedRevision: config.revision,
        enabled: true,
        trafficAmount: '1',
        trafficUnit: 'GB',
        durationHours: 24,
        label: null,
      });
      const claim = await c.trials.claim(tenantA, systemActor('trial'), customerId, {
        panelId,
        idempotencyKey: 'trial',
      });
      if (claim.outcome !== 'ISSUED') throw new Error(JSON.stringify(claim));
      await c.provisionerLoop.tick();
      const trial = await reload(claim.serviceId);
      expect(trial).toMatchObject({ isTrial: true, productId: null, state: 'ACTIVE' });

      const expiredByTime = kind !== 'ADD_TRAFFIC' || outcome === 'stays-expired';
      const provider = onPanel(trial);
      if (provider === undefined) throw new Error('trial missing on simulated panel');
      provider.usedTraffic = expiredByTime ? 1024 : provider.dataLimit;
      if (expiredByTime) provider.expire = Math.floor(Date.now() / 1000) - 60;
      await c.database.db.execute(sql`
        UPDATE services SET state = 'EXPIRED', state_since = now() - interval '3 days',
          expiry_cause = ${expiredByTime ? 'TIME' : 'TRAFFIC'},
          traffic_used_bytes = ${String(provider.usedTraffic)}::bigint,
          expires_at = ${new Date(provider.expire * 1000)}
        WHERE id = ${trial.id}`);
      const expired = await reload(trial.id);
      const selection =
        kind === 'RENEW'
          ? { productId: await paidProduct() }
          : {
              addonId: await offeredAddon(
                kind,
                kind === 'ADD_TRAFFIC' ? { trafficBytes: 5_368_709_120n } : { durationDays: 5 },
                'trial-conversion',
              ),
            };
      const actor = systemActor('trial-conversion');
      if (kind === 'RENEW') {
        const categories = await c.commercialActions.offer(
          tenantA,
          actor,
          customerId,
          trial.id,
          'RENEW',
          {
            categoryId: null,
            page: 0,
          },
        );
        expect(categories.renewalBrowse?.categories.map(({ id }) => id)).toEqual([
          SEED_IDS.categoryA,
        ]);
      }
      const available = await c.commercialActions.availableFor(tenantA, actor, expired);
      expect(available).toContain(kind);
      const { order } = await c.commercialActions.draft(tenantA, actor, customerId, {
        serviceId: trial.id,
        kind,
        ...selection,
        idempotencyKey: 'trial-quote',
      });
      await c.commercialActions.confirm(tenantA, actor, customerId, {
        orderId: order.id,
        idempotencyKey: 'trial-confirm',
      });
      await c.wallet.adjust(tenantA, owner, customerId, {
        idempotencyKey: 'trial-fund',
        direction: 'CREDIT',
        amountMinor: 1_000_000n,
        currency: 'IRT',
        note: 'fixture',
      });
      const payment = { orderId: order.id, idempotencyKey: 'trial-pay' };
      await c.payments.settleFromWallet(tenantA, actor, customerId, payment);
      await c.payments.settleFromWallet(tenantA, actor, customerId, payment);
      expect((await reload(trial.id)).isTrial).toBe(true);
      const attempts = panel.putCalls();
      if (outcome === 'lost-response') panel.lostPutAnswers = 1;
      if (outcome === 'provider-missing') panel.removeUser(trial.providerUsername);
      await c.provisionerLoop.tick();
      if (outcome === 'provider-missing') {
        await c.provisionerLoop.tick();
        expect((await operationOf(trial.id, kind))?.state).toBe('FAILED');
        expect((await reload(trial.id)).isTrial).toBe(true);
        expect(await debits()).toHaveLength(1);
        expect(await refunds()).toEqual([
          { direction: 'CREDIT', reason: 'REFUND', amount: '50000' },
        ]);
        return;
      }
      if (outcome === 'lost-response') {
        expect((await operationOf(trial.id, kind))?.state).toBe('UNKNOWN');
        expect((await reload(trial.id)).isTrial).toBe(true);
        expect(await refunds()).toHaveLength(0);
        await makeVerificationDue();
      }
      await c.provisionerLoop.tick();
      const converted = await reload(trial.id);
      expect((await operationOf(trial.id, kind))?.state).toBe('SUCCEEDED');
      expect(panel.putCalls() - attempts).toBe(1);
      expect(converted).toMatchObject({
        isTrial: false,
        trialConversionOrderId: order.id,
        state: outcome === 'stays-expired' ? 'EXPIRED' : 'ACTIVE',
        orderId: trial.orderId,
        providerUsername: trial.providerUsername,
        providerClientId: trial.providerClientId,
        subscriptionUrl: trial.subscriptionUrl,
        trafficUsedBytes: BigInt(provider.usedTraffic),
      });
      expect(converted.stateSince?.getTime()).toBeGreaterThan(expired.stateSince?.getTime() ?? 0);
      if (kind === 'ADD_TIME') expect(converted.trafficLimitBytes).toBe(trial.trafficLimitBytes);
      if (kind === 'ADD_TRAFFIC') expect(converted.expiresAt).toEqual(expired.expiresAt);
      expect(await debits()).toHaveLength(1);
      expect(await refunds()).toHaveLength(0);
      if (kind === 'RENEW') {
        const nextPlan = await paidProduct();
        const offer = await c.commercialActions.offer(
          tenantA,
          actor,
          customerId,
          converted.id,
          'RENEW',
          {
            categoryId: SEED_IDS.categoryA,
            page: 0,
          },
        );
        expect(offer.plans?.map(({ id }) => id)).toContain(nextPlan);
        await buy(converted.id, 'RENEW', null, 'renew-converted', nextPlan);
        await c.provisionerLoop.tick();
        const renewed = await reload(trial.id);
        expect(renewed).toMatchObject({
          trialConversionOrderId: order.id,
          orderId: trial.orderId,
          providerUsername: trial.providerUsername,
          providerClientId: trial.providerClientId,
          subscriptionUrl: trial.subscriptionUrl,
          trafficLimitBytes: converted.trafficLimitBytes + 53_687_091_200n,
          state: 'ACTIVE',
        });
        expectAgreement(renewed);
        expect(panel.putCalls() - attempts).toBe(2);
        expect(await debits()).toHaveLength(2);
        expect(await refunds()).toHaveLength(0);
      }
      expect(
        await c.trials.claim(tenantA, actor, customerId, {
          panelId,
          idempotencyKey: 'repeat-trial',
        }),
      ).toEqual({ outcome: 'REFUSED', reason: 'LIMIT_REACHED' });
    },
  );

  it('renews: charged once, applied once, and Nexa and the panel agree', async () => {
    const service = await deliveredService('renew');
    const token = onPanel(service)?.subToken;
    await ctx.container.wallet.adjust(tenantA, owner, customerId, {
      idempotencyKey: 'renew-fund',
      direction: 'CREDIT',
      amountMinor: 1_000_000n,
      currency: 'IRT',
      note: 'fixture',
    });

    await buy(service.id, 'RENEW', null, 'renew');
    const puts = panel.putCalls();
    await ctx.container.provisionerLoop.tick();

    expect((await operationOf(service.id, 'RENEW'))?.state).toBe('SUCCEEDED');
    const after = await reload(service.id);
    /*
     * EXACTLY what was bought — the plan's 30 days onto the current expiry and its
     * 50 GiB onto the current allowance — not merely "later" and "agreeing". A target
     * computed wrongly would be written to both stores alike, and agreement alone would
     * pass it. Codex on PR #63.
     */
    expect(after.expiresAt?.getTime()).toBe((service.expiresAt?.getTime() ?? 0) + 30 * 86_400_000);
    expect(after.trafficLimitBytes).toBe(service.trafficLimitBytes + 53_687_091_200n);
    expectAgreement(after);
    expect(panel.putCalls() - puts, 'one write to the panel').toBe(1);
    // A renewal is an allowance: the status and the subscription are the panel's own.
    expect(onPanel(after)?.status).toBe('active');
    expect(onPanel(after)?.subToken).toBe(token);
    expect(after.subscriptionUrl).toBe(service.subscriptionUrl);

    expect(
      (await debits()).map((one) => one.amount),
      'the purchase and the renewal, once each, at the plan price',
    ).toEqual(['250000', '250000']);
    expect(await refunds()).toHaveLength(0);

    // A later sweep writes nothing more.
    await makeDue();
    await ctx.container.provisionerLoop.tick();
    expect(panel.putCalls() - puts).toBe(1);
  });

  it('adds traffic without touching the expiry, and adds time without touching the traffic', async () => {
    const service = await deliveredService('addons');
    await ctx.container.wallet.adjust(tenantA, owner, customerId, {
      idempotencyKey: 'addons-fund',
      direction: 'CREDIT',
      amountMinor: 1_000_000n,
      currency: 'IRT',
      note: 'fixture',
    });
    const traffic = await offeredAddon('ADD_TRAFFIC', { trafficBytes: 10_737_418_240n }, 'tr');
    const time = await offeredAddon('ADD_TIME', { durationDays: 15 }, 'tm');

    await buy(service.id, 'ADD_TRAFFIC', traffic, 'add-traffic');
    await ctx.container.provisionerLoop.tick();
    expect((await operationOf(service.id, 'ADD_TRAFFIC'))?.state).toBe('SUCCEEDED');
    const afterTraffic = await reload(service.id);
    expect(afterTraffic.trafficLimitBytes).toBe(
      (service.trafficLimitBytes ?? 0n) + 10_737_418_240n,
    );
    expect(afterTraffic.expiresAt?.getTime()).toBe(service.expiresAt?.getTime());
    expectAgreement(afterTraffic);

    await buy(service.id, 'ADD_TIME', time, 'add-time');
    await ctx.container.provisionerLoop.tick();
    expect((await operationOf(service.id, 'ADD_TIME'))?.state).toBe('SUCCEEDED');
    const afterTime = await reload(service.id);
    expect(afterTime.expiresAt?.getTime()).toBe(
      (afterTraffic.expiresAt?.getTime() ?? 0) + 15 * 86_400_000,
    );
    expect(afterTime.trafficLimitBytes).toBe(afterTraffic.trafficLimitBytes);
    expectAgreement(afterTime);

    // Each package at ITS price, not the plan's: cardinality alone would pass a
    // settlement that charged an add-on at the wrong amount. Codex on PR #63.
    expect(
      (await debits()).map((one) => one.amount),
      'the purchase and the two packages, once each',
    ).toEqual(['250000', '50000', '50000']);
    expect(await refunds()).toHaveLength(0);
  });

  const makeVerificationDue = () =>
    ctx.container.database.db.execute(
      sql`UPDATE provisioning_operations SET next_attempt_at = now() - interval '1 hour'
           WHERE state = 'UNKNOWN' AND next_attempt_at IS NOT NULL`,
    );

  async function useEntitlements(
    service: ServiceRecord,
    options: { timeExpired: boolean; exhausted: boolean; suspended?: boolean },
  ) {
    const held = onPanel(service);
    if (held === undefined) throw new Error('no provider account');
    const expiresAt = options.timeExpired
      ? new Date(ctx.container.clock.now().getTime() - DAY_MS)
      : service.expiresAt;
    const usedBytes = options.exhausted ? service.trafficLimitBytes : 48_318_382_080n;
    const state = options.suspended
      ? 'SUSPENDED'
      : options.timeExpired || options.exhausted
        ? 'EXPIRED'
        : 'ACTIVE';
    const expiryCause = state === 'EXPIRED' ? (options.exhausted ? 'TRAFFIC' : 'TIME') : null;
    await ctx.container.database.db.execute(
      sql`UPDATE services SET state = ${state}, expires_at = ${expiresAt}, expiry_cause = ${expiryCause},
           traffic_used_bytes = ${usedBytes}, usage_synced_at = now() WHERE id = ${service.id}`,
    );
    held.expire = Math.floor((expiresAt?.getTime() ?? 0) / 1000);
    held.usedTraffic = Number(usedBytes);
    held.status = options.suspended
      ? 'disabled'
      : options.timeExpired
        ? 'expired'
        : options.exhausted
          ? 'limited'
          : 'active';
    return reload(service.id);
  }

  const buyableTraffic = () =>
    offeredAddon('ADD_TRAFFIC', { trafficBytes: PACKAGE_TRAFFIC }, 'traffic');
  const buyableTime = () => offeredAddon('ADD_TIME', { durationDays: PACKAGE_DAYS }, 'time');
  const putBodies = () =>
    panel.requests
      .filter((one) => one.method === 'PUT' && one.path.startsWith('/api/user/'))
      .map((one) => JSON.parse(one.body) as Record<string, unknown>);

  it.each([
    { timeExpired: false, exhausted: false, first: 'ADD_TIME', intermediate: 'ACTIVE' },
    { timeExpired: true, exhausted: false, first: 'ADD_TRAFFIC', intermediate: 'EXPIRED' },
    { timeExpired: false, exhausted: true, first: 'ADD_TIME', intermediate: 'EXPIRED' },
    { timeExpired: true, exhausted: true, first: 'ADD_TRAFFIC', intermediate: 'EXPIRED' },
    { timeExpired: true, exhausted: true, first: 'ADD_TIME', intermediate: 'EXPIRED' },
    {
      timeExpired: true,
      exhausted: true,
      first: 'ADD_TIME',
      intermediate: 'SUSPENDED',
      suspended: true,
    },
  ] as const)(
    'buys both independently from $timeExpired/$exhausted, $first, $intermediate',
    async (scenario) => {
      const created = await deliveredService('matrix');
      const service = await useEntitlements(created, scenario);
      const expiryClock =
        scenario.timeExpired && !scenario.exhausted
          ? new Date(ctx.container.clock.now().getTime() - 2 * DAY_MS)
          : null;
      if (expiryClock !== null) {
        // Older rows did not store the reason for the existing expiry cycle.
        await ctx.container.database.db.execute(sql`UPDATE services
          SET expiry_cause = NULL, state_since = ${expiryClock} WHERE id = ${service.id}`);
      }
      const token = onPanel(service)?.subToken;
      const idByKind = { ADD_TRAFFIC: await buyableTraffic(), ADD_TIME: await buyableTime() };
      const second = scenario.first === 'ADD_TRAFFIC' ? 'ADD_TIME' : 'ADD_TRAFFIC';
      expect(
        await ctx.container.commercialActions.availableFor(tenantA, systemActor('offers'), service),
      ).toEqual(expect.arrayContaining(['ADD_TRAFFIC', 'ADD_TIME']));
      let previous = service;
      for (const [index, kind] of (
        [scenario.first, second, 'ADD_TRAFFIC', 'ADD_TIME'] as const
      ).entries()) {
        await buy(service.id, kind, idByKind[kind], `purchase-${String(index)}`);
        const beforeExecution = ctx.container.clock.now().getTime();
        await ctx.container.provisioner.runOnce(tenantA);
        const after = await reload(service.id);
        if (kind === 'ADD_TRAFFIC') {
          expect(after.expiresAt).toEqual(previous.expiresAt);
          expect(after.trafficLimitBytes).toBe(previous.trafficLimitBytes + PACKAGE_TRAFFIC);
          expect(putBodies().at(-1)).toEqual({ data_limit: Number(after.trafficLimitBytes) });
        } else {
          expect(after.trafficLimitBytes).toBe(previous.trafficLimitBytes);
          const earliest =
            Math.max(previous.expiresAt?.getTime() ?? 0, beforeExecution) + PACKAGE_DAYS * DAY_MS;
          expect(after.expiresAt?.getTime()).toBeGreaterThanOrEqual(earliest);
          expect(after.expiresAt?.getTime()).toBeLessThanOrEqual(
            Math.max(previous.expiresAt?.getTime() ?? 0, ctx.container.clock.now().getTime()) +
              PACKAGE_DAYS * DAY_MS,
          );
          expect(putBodies().at(-1)).toEqual({
            expire: Math.floor((after.expiresAt?.getTime() ?? 0) / 1000),
          });
        }
        expect(after.trafficUsedBytes).toBe(service.trafficUsedBytes);
        expect(onPanel(after)?.usedTraffic).toBe(Number(service.trafficUsedBytes));
        expect(after.subscriptionUrl).toBe(service.subscriptionUrl);
        expect(after.providerUsername).toBe(service.providerUsername);
        expect(onPanel(after)?.subToken).toBe(token);
        expect(after.state).toBe(
          index === 0 ? scenario.intermediate : 'suspended' in scenario ? 'SUSPENDED' : 'ACTIVE',
        );
        if ('suspended' in scenario) expect(onPanel(after)?.status).toBe('disabled');
        if (index === 0 && expiryClock !== null) {
          const { rows } = await ctx.container.database.db.execute(
            sql`SELECT state_since = ${expiryClock} AS clock_preserved, expiry_cause
                FROM services WHERE id = ${service.id}`,
          );
          expect(rows).toEqual([{ clock_preserved: true, expiry_cause: 'TIME' }]);
        }
        expectAgreement(after);
        previous = after;
      }
      expect(panel.createCalls()).toBe(1);
      expect(panel.revokeCalls()).toBe(0);
      expect(putBodies()).toHaveLength(4);
      expect((await debits()).map((row) => row.amount)).toEqual([
        '250000',
        '50000',
        '50000',
        '50000',
        '50000',
      ]);
      expect(await refunds()).toEqual([]);
    },
  );

  it.each(['TERMINATED', 'UNRECONCILED', 'PENDING_PROVISION', 'MISSING'] as const)(
    'refuses both add-ons when the service is %s',
    async (condition) => {
      const service =
        condition === 'UNRECONCILED' || condition === 'PENDING_PROVISION'
          ? await services.findByOrderId(tenantA, await paidOrder('ineligible'))
          : await deliveredService('ineligible');
      if (service === null) throw new Error('no service');
      if (condition === 'TERMINATED') {
        await ctx.container.database.db.execute(sql`UPDATE services SET state = 'TERMINATED',
          terminated_at = now() WHERE id = ${service.id}`);
      } else if (condition === 'UNRECONCILED') {
        await ctx.container.database.db.execute(sql`UPDATE services SET state = 'UNRECONCILED'
          WHERE id = ${service.id}`);
      } else if (condition === 'MISSING') {
        await ctx.container.database.db.execute(sql`UPDATE services SET missing_on_panel_at = now()
          WHERE id = ${service.id}`);
      }
      const current = await reload(service.id);
      const available = await ctx.container.commercialActions.availableFor(
        tenantA,
        systemActor('offers'),
        current,
      );
      const traffic = await buyableTraffic();
      const time = await buyableTime();
      expect(available).not.toContain('ADD_TIME');
      expect(available).not.toContain('ADD_TRAFFIC');
      const code =
        condition === 'MISSING'
          ? 'commerce.service_action_unavailable'
          : 'commerce.service_action_not_allowed';
      await expect(
        buy(service.id, 'ADD_TRAFFIC', traffic, 'refused-traffic'),
      ).rejects.toMatchObject({ code });
      await expect(buy(service.id, 'ADD_TIME', time, 'refused-time')).rejects.toMatchObject({
        code,
      });
      expect(await debits()).toHaveLength(1);
      expect(putBodies()).toEqual([]);
    },
  );

  it('anchors late time at the first provider attempt, then retries with that exact target', async () => {
    const service = await useEntitlements(await deliveredService('retry-time'), {
      timeExpired: true,
      exhausted: false,
    });
    const orderId = await buy(service.id, 'ADD_TIME', await buyableTime(), 'retry-time');
    const planned = await operationOf(service.id, 'ADD_TIME');
    expect(planned?.pendingDurationDays).toBe(PACKAGE_DAYS);
    const epoch = ctx.container.clock.now().getTime();
    const clock = vi.spyOn(ctx.container.clock, 'now');
    const firstCall = new Date(epoch + 2 * DAY_MS);
    clock.mockReturnValue(firstCall);
    panel.intercept = ({ method }) => (method === 'PUT' ? { status: 429 } : null);
    await ctx.container.provisioner.runOnce(tenantA);
    const stamped = await operationOf(service.id, 'ADD_TIME');
    expect(stamped?.state).toBe('PLANNED');
    expect(stamped?.pendingDurationDays).toBeNull();
    expect(stamped?.target?.expiresAt?.getTime()).toBe(firstCall.getTime() + PACKAGE_DAYS * DAY_MS);
    expect(stamped?.target?.expiresAt?.getTime()).not.toBe(planned?.target?.expiresAt?.getTime());
    expect(onPanel(service)?.expire).toBe(Math.floor((service.expiresAt?.getTime() ?? 0) / 1000));

    clock.mockReturnValue(new Date(epoch + 3 * DAY_MS));
    panel.intercept = null;
    await ctx.container.provisioner.runOnce(tenantA);
    const completed = await operationOf(service.id, 'ADD_TIME');
    expect(completed?.target).toEqual(stamped?.target);
    expect(completed?.state).toBe('SUCCEEDED');
    expect(putBodies()).toEqual([
      { expire: Math.floor((stamped?.target?.expiresAt?.getTime() ?? 0) / 1000) },
      { expire: Math.floor((stamped?.target?.expiresAt?.getTime() ?? 0) / 1000) },
    ]);
    await ctx.container.payments.settleFromWallet(tenantA, systemActor('retry-time'), customerId, {
      idempotencyKey: 'act-retry-time-pay',
      orderId,
    });
    await ctx.container.provisioner.runOnce(tenantA);
    expect(putBodies()).toHaveLength(2);
    expect(await debits()).toHaveLength(2);
    expect(await refunds()).toEqual([]);
    expectAgreement(await reload(service.id));
  });

  it('keeps a legacy absolute target and recovers manual suspension reported by the panel', async () => {
    const service = await useEntitlements(await deliveredService('upgraded-time'), {
      timeExpired: true,
      exhausted: false,
      suspended: true,
    });
    const key = 'upgraded-time';
    await buy(service.id, 'ADD_TIME', await buyableTime(), key);
    const previous = await operationOf(service.id, 'ADD_TIME');
    // This is how a v1.0.1 operation and a swept suspended service appear after upgrade.
    await ctx.container.database.db.execute(sql`UPDATE provisioning_operations
      SET pending_duration_days = NULL WHERE id = ${previous?.id ?? ''}`);
    await ctx.container.database.db.execute(sql`UPDATE services SET state = 'EXPIRED',
      expiry_cause = 'TIME' WHERE id = ${service.id}`);
    const now = ctx.container.clock.now().getTime();
    vi.spyOn(ctx.container.clock, 'now').mockReturnValue(new Date(now + 2 * DAY_MS));
    await ctx.container.provisionerLoop.tick();
    expect((await operationOf(service.id, 'ADD_TIME'))?.target).toEqual(previous?.target);
    expect(await reload(service.id)).toMatchObject({
      state: 'SUSPENDED',
      expiresAt: previous?.target?.expiresAt,
      trafficUsedBytes: service.trafficUsedBytes,
      subscriptionUrl: service.subscriptionUrl,
    });
    expect(onPanel(service)?.status).toBe('disabled');
  });

  it('does not let an older usage read undo the add-on’s newer observation', async () => {
    const service = await useEntitlements(await deliveredService('stale-usage'), {
      timeExpired: false,
      exhausted: false,
    });
    const oldReadStart = new Date(ctx.container.clock.now().getTime() - 1000);
    await buy(service.id, 'ADD_TRAFFIC', await buyableTraffic(), 'stale-usage');
    await ctx.container.provisionerLoop.tick();
    const after = await reload(service.id);
    expect(after.usageSyncedAt?.getTime()).toBeGreaterThan(oldReadStart.getTime());
    await ctx.container.uow.run(tenantA, async (tx) => {
      expect(
        await services.recordUsage(
          tenantA,
          service.id,
          {
            usedBytes: 1n,
            syncedAt: ctx.container.clock.now(),
            readStartedAt: oldReadStart,
          },
          tx,
        ),
      ).toBe(false);
    });
    expect((await reload(service.id)).trafficUsedBytes).toBe(service.trafficUsedBytes);
  });

  it('rejects a stale verdict and hold-off after an add-on changes worker claims', async () => {
    const service = await deliveredService('stale-claim');
    await buy(service.id, 'ADD_TIME', await buyableTime(), 'stale-claim');
    const planned = await operationOf(service.id, 'ADD_TIME');
    if (planned === undefined) throw new Error('no planned add-on');
    const oldLease = new Date(ctx.container.clock.now().getTime() - 60_000);
    await ctx.container.database.db.execute(sql`UPDATE provisioning_operations
      SET state = 'IN_FLIGHT', attempts = 1, claimed_by = 'stale-worker', lease_until = ${oldLease}
      WHERE id = ${planned.id}`);
    const old = await operationOf(service.id, 'ADD_TIME');
    if (old === undefined) throw new Error('no old claim');
    const nextLease = new Date(ctx.container.clock.now().getTime() + 60_000);
    await ctx.container.database.db.execute(sql`UPDATE provisioning_operations
      SET attempts = 2, claimed_by = 'other-worker', lease_until = ${nextLease}
      WHERE id = ${planned.id}`);
    const now = ctx.container.clock.now();
    await ctx.container.uow.run(tenantA, async (tx) => {
      expect(
        await operations.transition(
          tenantA,
          planned.id,
          'IN_FLIGHT',
          'FAILED',
          { expectedClaim: old },
          now,
          tx,
        ),
      ).toBe(false);
      expect(
        await operations.holdOff(tenantA, planned.id, now, 'stale hold-off', now, tx, old),
      ).toBe(false);
    });
    expect(await operationOf(service.id, 'ADD_TIME')).toMatchObject({
      state: 'IN_FLIGHT',
      claimedBy: 'other-worker',
      attempts: 2,
    });
    expect(await refunds()).toEqual([]);

    // The replacement worker also stopped before its call. The normal sweep can now
    // recover the operation, send the single absolute target, and keep the payment.
    await ctx.container.database.db.execute(sql`UPDATE provisioning_operations
      SET lease_until = ${oldLease} WHERE id = ${planned.id}`);
    await ctx.container.provisionerLoop.tick();
    expect((await operationOf(service.id, 'ADD_TIME'))?.state).toBe('SUCCEEDED');
    expect(putBodies()).toHaveLength(1);
    expect(await debits()).toHaveLength(2);
    expect(await refunds()).toEqual([]);
  });

  it('serializes two concurrent paid add-ons and verifies a lost answer without replaying its write', async () => {
    const service = await useEntitlements(await deliveredService('concurrent'), {
      timeExpired: true,
      exhausted: true,
    });
    const traffic = await buyableTraffic();
    const time = await buyableTime();
    const attempts = await Promise.allSettled([
      buy(service.id, 'ADD_TRAFFIC', traffic, 'concurrent-traffic'),
      buy(service.id, 'ADD_TIME', time, 'concurrent-time'),
    ]);
    expect(attempts.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(attempts.find((result) => result.status === 'rejected')).toMatchObject({
      reason: { code: 'commerce.service_action_in_progress' },
    });
    expect(await debits()).toHaveLength(2);
    const winner = attempts[0]?.status === 'fulfilled' ? 'ADD_TRAFFIC' : 'ADD_TIME';
    panel.lostPutAnswers = 1;
    await ctx.container.provisioner.runOnce(tenantA);
    expect((await operationOf(service.id, winner))?.state).toBe('UNKNOWN');
    await makeVerificationDue();
    await ctx.container.provisioner.runOnce(tenantA);
    expect((await operationOf(service.id, winner))?.state).toBe('SUCCEEDED');
    expect(putBodies()).toHaveLength(1);
    expect(await refunds()).toEqual([]);
    expectAgreement(await reload(service.id));
  });

  it('keeps a newer verification lease when an earlier add-on reader returns late', async () => {
    const service = await deliveredService('stale-read-claim');
    await buy(service.id, 'ADD_TRAFFIC', await buyableTraffic(), 'stale-read-claim');
    panel.lostPutAnswers = 1;
    await ctx.container.provisioner.runOnce(tenantA);
    await makeVerificationDue();
    const now = ctx.container.clock.now();
    const firstLease = new Date(now.getTime() + 30_000);
    const nextLease = new Date(firstLease.getTime() + 30_000);
    const old = await ctx.container.uow.run(tenantA, (tx) =>
      operations.claimDueVerification(tenantA, now, firstLease, 3, tx),
    );
    expect(old?.state).toBe('UNKNOWN');
    if (old === null) throw new Error('no verification claim');
    const replacement = await ctx.container.uow.run(tenantA, (tx) =>
      operations.claimDueVerification(tenantA, firstLease, nextLease, 3, tx),
    );
    expect(replacement).toMatchObject({ id: old.id, verificationAttempts: 2 });
    const rescheduled = await ctx.container.uow.run(tenantA, (tx) =>
      operations.rescheduleVerification(
        tenantA,
        old.id,
        null,
        'stale result',
        firstLease,
        tx,
        true,
        old,
      ),
    );
    expect(rescheduled).toBe(false);
    expect(await operationOf(service.id, 'ADD_TRAFFIC')).toMatchObject({
      nextAttemptAt: nextLease,
      verificationAttempts: 2,
    });

    await makeVerificationDue();
    await ctx.container.provisioner.runOnce(tenantA);
    expect((await operationOf(service.id, 'ADD_TRAFFIC'))?.state).toBe('SUCCEEDED');
    expect(putBodies()).toHaveLength(1);
    expect(await refunds()).toEqual([]);
  });

  it('waits for a finite read-back and keeps a higher observed allowance during reconciliation', async () => {
    const service = await useEntitlements(await deliveredService('finite-allowance'), {
      timeExpired: true,
      exhausted: true,
    });
    await buy(service.id, 'ADD_TRAFFIC', await buyableTraffic(), 'finite-allowance');
    panel.lostPutAnswers = 1;
    await ctx.container.provisioner.runOnce(tenantA);
    expect((await operationOf(service.id, 'ADD_TRAFFIC'))?.state).toBe('UNKNOWN');
    panel.userReadExtras['data_limit'] = null;
    await makeVerificationDue();
    await ctx.container.provisioner.runOnce(tenantA);
    expect((await operationOf(service.id, 'ADD_TRAFFIC'))?.state).toBe('UNKNOWN');
    expect(await refunds()).toEqual([]);

    const held = onPanel(service);
    if (held === undefined) throw new Error('no provider account');
    delete panel.userReadExtras['data_limit'];
    held.dataLimit += Number(PACKAGE_TRAFFIC);
    await makeVerificationDue();
    await ctx.container.provisioner.runOnce(tenantA);
    const operation = await operationOf(service.id, 'ADD_TRAFFIC');
    expect(operation?.state).toBe('SUCCEEDED');
    expect(operation?.target?.trafficLimitBytes).toBe(service.trafficLimitBytes + PACKAGE_TRAFFIC);
    expect((await reload(service.id)).trafficLimitBytes).toBe(
      service.trafficLimitBytes + 2n * PACKAGE_TRAFFIC,
    );
    expect(putBodies()).toHaveLength(1);
    expect(await refunds()).toEqual([]);
  });

  it.each(['TIMEOUT', 'DELETED'] as const)(
    'refunds an undelivered paid add-on exactly once after %s',
    async (mode) => {
      const service = await useEntitlements(await deliveredService('refund-addon'), {
        timeExpired: true,
        exhausted: false,
      });
      const traffic = await buyableTraffic();
      await buy(service.id, 'ADD_TRAFFIC', traffic, 'refund-addon');
      if (mode === 'TIMEOUT') panel.intercept = ({ method }) => (method === 'PUT' ? 'hang' : null);
      else panel.removeUser(service.providerUsername ?? '');
      await ctx.container.provisioner.runOnce(tenantA);
      if (mode === 'TIMEOUT') {
        expect((await operationOf(service.id, 'ADD_TRAFFIC'))?.state).toBe('UNKNOWN');
        expect(await refunds()).toEqual([]);
        await makeVerificationDue();
        await ctx.container.provisioner.runOnce(tenantA);
      }
      expect((await operationOf(service.id, 'ADD_TRAFFIC'))?.state).toBe('FAILED');
      await ctx.container.provisioner.runOnce(tenantA);
      expect(await refunds()).toEqual([{ direction: 'CREDIT', reason: 'REFUND', amount: '50000' }]);
      expect(await debits()).toHaveLength(2);
      expect(putBodies()).toHaveLength(1);
      const current = await reload(service.id);
      expect(current.trafficLimitBytes).toBe(service.trafficLimitBytes);
      expect(current.trafficUsedBytes).toBe(service.trafficUsedBytes);
      expect(current.missingOnPanelAt !== null).toBe(mode === 'DELETED');
    },
  );

  async function fundedRenewal(key: string): Promise<{ service: ServiceRecord; orderId: OrderId }> {
    const service = await deliveredService(key);
    await ctx.container.wallet.adjust(tenantA, owner, customerId, {
      idempotencyKey: `${key}-fund`,
      direction: 'CREDIT',
      amountMinor: 1_000_000n,
      currency: 'IRT',
      note: 'fixture',
    });
    const orderId = await buy(service.id, 'RENEW', null, key);
    return { service, orderId };
  }

  const userReads = () =>
    panel.requests.filter((one) => one.method === 'GET' && one.path.startsWith('/api/user/'))
      .length;

  it('verifies a renewal that was applied and whose answer was lost, and refunds nothing (WP15 G2)', async () => {
    /*
     * The panel applied the PUT and the answer was a 500. That may mean "applied", so
     * the write is NOT refunded and NOT replayed: the operation goes UNKNOWN and a READ
     * compares the account with the absolute target stored when the order settled.
     */
    const { service } = await fundedRenewal('renew-lost');
    const target = (await operationOf(service.id, 'RENEW'))?.target;
    panel.lostPutAnswers = 1;

    await ctx.container.provisioner.runOnce(tenantA);
    const parked = await operationOf(service.id, 'RENEW');
    expect(parked?.state, 'an ambiguous write is verified, not refunded').toBe('UNKNOWN');
    expect(parked?.failureKind).toBe('PROVIDER_ERROR');
    expect(await refunds()).toHaveLength(0);

    await makeVerificationDue();
    await ctx.container.provisionerLoop.tick();
    expect((await operationOf(service.id, 'RENEW'))?.state).toBe('SUCCEEDED');
    const after = await reload(service.id);
    expect(after.expiresAt?.getTime()).toBe(target?.expiresAt?.getTime());
    expect(after.trafficLimitBytes).toBe(target?.trafficLimitBytes);
    expectAgreement(after);
    expect(panel.putCalls(), 'the write was sent ONCE; the verification only read').toBe(1);
    expect(await debits()).toHaveLength(2);
    expect(await refunds(), 'nothing refunded for a renewal the customer has').toHaveLength(0);
  });

  it('refunds a renewal the READ proves was not applied (WP15 G2)', async () => {
    const { service } = await fundedRenewal('renew-unapplied');
    const before = await reload(service.id);
    panel.unappliedPutFailures = 1;

    await ctx.container.provisioner.runOnce(tenantA);
    expect((await operationOf(service.id, 'RENEW'))?.state).toBe('UNKNOWN');
    expect(await refunds()).toHaveLength(0);

    await makeVerificationDue();
    await ctx.container.provisionerLoop.tick();
    expect((await operationOf(service.id, 'RENEW'))?.state).toBe('FAILED');
    expect(await refunds(), 'definitive evidence: the ordinary refund rule').toHaveLength(1);
    // No date is left on the verdict: a FAILED row with one reads as still retrying,
    // and the announcer would never answer it.
    expect((await operationOf(service.id, 'RENEW'))?.nextAttemptAt).toBeNull();
    // The announcement drain takes rows past its grace period; age this one past it.
    await ctx.container.database.db.execute(
      sql`UPDATE provisioning_operations SET completed_at = now() - interval '1 hour'
           WHERE service_id = ${service.id} AND type = 'RENEW'`,
    );
    await ctx.container.provisionerLoop.tick();
    const announced = (await ctx.container.database.db.execute(
      sql`SELECT announced_at IS NOT NULL AS done FROM provisioning_operations
           WHERE service_id = ${service.id} AND type = 'RENEW'` as never,
    )) as unknown as { rows: { done: boolean }[] };
    expect(announced.rows, 'a verified failure is answered to the customer').toEqual([
      { done: true },
    ]);
    const after = await reload(service.id);
    expect(after.expiresAt?.getTime(), 'Nexa keeps the old window').toBe(
      before.expiresAt?.getTime(),
    );
    expect(panel.putCalls(), 'and the write was never replayed').toBe(1);
  });

  it('waits for complete finite renewal evidence before refunding or recording success', async () => {
    const { service } = await fundedRenewal('renew-partial-lookup');
    panel.lostPutAnswers = 1;
    await ctx.container.provisioner.runOnce(tenantA);
    expect((await operationOf(service.id, 'RENEW'))?.state).toBe('UNKNOWN');

    panel.userReadExtras['expire'] = undefined;
    panel.userReadExtras['data_limit'] = 1;
    await makeVerificationDue();
    await ctx.container.provisioner.runOnce(tenantA);
    expect((await operationOf(service.id, 'RENEW'))?.state).toBe('UNKNOWN');
    expect(await refunds()).toHaveLength(0);

    delete panel.userReadExtras['expire'];
    panel.userReadExtras['data_limit'] = undefined;
    await makeVerificationDue();
    await ctx.container.provisioner.runOnce(tenantA);
    expect((await operationOf(service.id, 'RENEW'))?.state).toBe('UNKNOWN');
    expect(await refunds()).toHaveLength(0);

    panel.userReadExtras['expire'] = null;
    panel.userReadExtras['data_limit'] = '0';
    await makeVerificationDue();
    await ctx.container.provisioner.runOnce(tenantA);
    expect((await operationOf(service.id, 'RENEW'))?.state).toBe('SUCCEEDED');
    expect(await refunds()).toHaveLength(0);
    expect(panel.putCalls()).toBe(1);
    expectAgreement(await reload(service.id));
  });

  it('stops after a bounded number of reads, refunds nothing, and tells an operator (WP15 G2)', async () => {
    const { service } = await fundedRenewal('renew-unreadable');
    panel.unappliedPutFailures = 1;
    await ctx.container.provisioner.runOnce(tenantA);
    expect((await operationOf(service.id, 'RENEW'))?.state).toBe('UNKNOWN');

    panel.rateLimitedReads = 1_000;
    for (let round = 0; round < 6; round += 1) {
      await makeVerificationDue();
      await ctx.container.provisionerLoop.tick();
    }
    const stuck = await operationOf(service.id, 'RENEW');
    expect(stuck?.state, 'still undecided, so still UNKNOWN').toBe('UNKNOWN');
    expect(stuck?.verificationAttempts).toBe(3);
    expect(stuck?.nextAttemptAt, 'and nothing further is scheduled').toBeNull();
    expect(await refunds(), 'no refund on an answer nobody has').toHaveLength(0);
    const events = (await ctx.container.database.db.execute(
      sql`SELECT context->>'reason' AS reason FROM operational_events
           WHERE code = 'provisioning.stalled' AND resolved_at IS NULL` as never,
    )) as unknown as { rows: { reason: string }[] };
    expect(events.rows.map((row) => row.reason)).toContain('ALLOWANCE_UNVERIFIED');
    const reads = panel.requests.length;
    await makeVerificationDue();
    await ctx.container.provisionerLoop.tick();
    expect(panel.requests.length, 'no read after the last one').toBeLessThanOrEqual(reads + 2);
  });

  it('stops a verification whose last read never finished, and tells an operator (WP15 G2)', async () => {
    const { service } = await fundedRenewal('renew-crashed-read');
    panel.unappliedPutFailures = 1;
    await ctx.container.provisioner.runOnce(tenantA);
    // The state a crash between the last claim and its answer leaves: reads spent, a date set.
    await ctx.container.database.db.execute(
      sql`UPDATE provisioning_operations SET verification_attempts = 3,
             next_attempt_at = now() - interval '1 minute'
           WHERE service_id = ${service.id} AND type = 'RENEW'`,
    );
    const reads = userReads();
    await ctx.container.provisionerLoop.tick();
    const stopped = await operationOf(service.id, 'RENEW');
    expect(stopped?.state).toBe('UNKNOWN');
    expect(stopped?.nextAttemptAt, 'stopped, not stranded with a date').toBeNull();
    expect(userReads(), 'and not read a fourth time').toBe(reads);
    const events = (await ctx.container.database.db.execute(
      sql`SELECT context->>'reason' AS reason FROM operational_events
           WHERE code = 'provisioning.stalled' AND resolved_at IS NULL` as never,
    )) as unknown as { rows: { reason: string }[] };
    expect(events.rows.map((row) => row.reason)).toContain('ALLOWANCE_UNVERIFIED');
    expect(await refunds()).toHaveLength(0);
  });

  it('stops a verification whose recovery claim also died, instead of stranding it (WP15 G2)', async () => {
    const { service } = await fundedRenewal('renew-crashed-recovery');
    panel.unappliedPutFailures = 1;
    await ctx.container.provisioner.runOnce(tenantA);
    // The state a SECOND crash leaves: the recovery claim bumped the row to the sentinel
    // (one past the last read) and died before stopping it; its lease has run out.
    await ctx.container.database.db.execute(
      sql`UPDATE provisioning_operations SET verification_attempts = 4,
             next_attempt_at = now() - interval '1 minute'
           WHERE service_id = ${service.id} AND type = 'RENEW'`,
    );
    const reads = userReads();
    await ctx.container.provisionerLoop.tick();
    const stopped = await operationOf(service.id, 'RENEW');
    expect(stopped?.state).toBe('UNKNOWN');
    expect(stopped?.nextAttemptAt, 'claimed again and stopped, not stranded').toBeNull();
    expect(stopped?.verificationAttempts, 'the sentinel does not grow').toBe(4);
    expect(userReads(), 'and not read again').toBe(reads);
    const events = (await ctx.container.database.db.execute(
      sql`SELECT context->>'reason' AS reason FROM operational_events
           WHERE code = 'provisioning.stalled' AND resolved_at IS NULL` as never,
    )) as unknown as { rows: { reason: string }[] };
    expect(events.rows.map((row) => row.reason)).toContain('ALLOWANCE_UNVERIFIED');
    expect(await refunds()).toHaveLength(0);
  });

  it('verifies a renewal whose worker died mid-call, instead of replaying it (WP15 G2)', async () => {
    const { service } = await fundedRenewal('renew-stranded');
    const renew = await operationOf(service.id, 'RENEW');
    // The state a crash mid-PUT leaves: claimed, stamped, lease gone.
    await ctx.container.database.db.execute(
      sql`UPDATE provisioning_operations
             SET state = 'IN_FLIGHT', claimed_by = 'worker-that-died', attempts = 1,
                 lease_until = now() - interval '1 hour', call_started_at = now() - interval '2 hours'
           WHERE id = ${renew?.id ?? ''}`,
    );
    const puts = panel.putCalls();
    await ctx.container.provisioner.runOnce(tenantA);
    const reaped = await operationOf(service.id, 'RENEW');
    expect(reaped?.state, 'a write that may have landed is verified, not replayed').toBe('UNKNOWN');
    expect(reaped?.nextAttemptAt, 'with its first read scheduled').not.toBeNull();
    expect(panel.putCalls(), 'and it was not sent again').toBe(puts);
    expect(await refunds()).toHaveLength(0);
  });

  it('refuses a second purchase while the first is being verified (WP15 G2)', async () => {
    const { service } = await fundedRenewal('renew-then-again');
    panel.lostPutAnswers = 1;
    await ctx.container.provisioner.runOnce(tenantA);
    expect((await operationOf(service.id, 'RENEW'))?.state).toBe('UNKNOWN');

    await expect(buy(service.id, 'RENEW', null, 'renew-then-again-2')).rejects.toMatchObject({
      code: 'commerce.service_action_in_progress',
    });
    expect(await debits(), 'nothing was charged for the refused second renewal').toHaveLength(2);
  });

  it('adds no read to a renewal the panel answered (WP15 G2)', async () => {
    const { service } = await fundedRenewal('renew-no-extra-read');
    const reads = userReads();
    await ctx.container.provisionerLoop.tick();
    expect((await operationOf(service.id, 'RENEW'))?.state).toBe('SUCCEEDED');
    expect(userReads(), 'the success path reads nothing').toBe(reads);
  });

  it('renews against a panel that spells its numbers as strings (WP15 numeric normalisation)', async () => {
    const { service } = await fundedRenewal('renew-strings');
    panel.stringNumbers = true;
    await ctx.container.provisionerLoop.tick();
    expect((await operationOf(service.id, 'RENEW'))?.state).toBe('SUCCEEDED');
    expectAgreement(await reload(service.id));
  });

  it('suspends, resumes and terminates, and the panel agrees at every step', async () => {
    const service = await deliveredService('lifecycle');

    await ctx.container.provisioning.requestFromOperator(tenantA, owner, service.id, 'SUSPEND', {
      idempotencyKey: 'lc-suspend',
    });
    await ctx.container.provisionerLoop.tick();
    expect((await reload(service.id)).state).toBe('SUSPENDED');
    expect(onPanel(service)?.status).toBe('disabled');
    expectAgreement(await reload(service.id));

    await ctx.container.provisioning.requestFromOperator(tenantA, owner, service.id, 'RESUME', {
      idempotencyKey: 'lc-resume',
    });
    await ctx.container.provisionerLoop.tick();
    expect((await reload(service.id)).state).toBe('ACTIVE');
    expect(onPanel(service)?.status).toBe('active');
    expectAgreement(await reload(service.id));

    await ctx.container.provisioning.requestFromOperator(tenantA, owner, service.id, 'TERMINATE', {
      idempotencyKey: 'lc-terminate',
    });
    await ctx.container.provisionerLoop.tick();
    expect((await reload(service.id)).state).toBe('TERMINATED');
    expect(onPanel(service), 'the panel still holds a terminated account').toBeUndefined();

    // None of the three moved money: the service was bought once.
    expect(await debits()).toHaveLength(1);
    expect(await refunds()).toHaveLength(0);
  });

  it('decides the panel again before writing: a renewal on a panel disabled since it was paid sends nothing and is refunded once', async () => {
    const service = await deliveredService('renew-disabled');
    await ctx.container.wallet.adjust(tenantA, owner, customerId, {
      idempotencyKey: 'renew-disabled-fund',
      direction: 'CREDIT',
      amountMinor: 1_000_000n,
      currency: 'IRT',
      note: 'fixture',
    });
    await buy(service.id, 'RENEW', null, 'renew-disabled');
    await ctx.container.panels.setStatus(tenantA, owner, panelId, {
      status: 'DISABLED',
      idempotencyKey: 'renew-disabled-panel-off',
    });
    const puts = panel.putCalls();
    const requests = panel.requests.length;

    await ctx.container.provisionerLoop.tick();

    expect(panel.putCalls(), 'a disabled panel was written to').toBe(puts);
    // Not even a login: operability is decided before ANYTHING is sent, so a
    // regression that authenticated first and checked afterwards fails here. Codex on
    // PR #63.
    expect(panel.requests.length, 'a disabled panel was contacted').toBe(requests);
    const after = await reload(service.id);
    expect(after.expiresAt?.getTime()).toBe(service.expiresAt?.getTime());
    expect(after.trafficLimitBytes).toBe(service.trafficLimitBytes);
    const renewal = await operationOf(service.id, 'RENEW');
    // The provisioner decided the panel again and refused: the order could not be
    // delivered, so it was refunded — the exact amount, once, in the same transaction.
    expect(renewal?.state).toBe('FAILED');
    expect(renewal?.failureMessage).toBe('PANEL_DISABLED');
    const charged = await debits();
    expect(charged).toHaveLength(2);
    const given = await refunds();
    expect(given, 'the undeliverable renewal is refunded once').toHaveLength(1);
    expect(given[0]?.direction).toBe('CREDIT');
    expect(given[0]?.amount, 'refunded exactly what the renewal cost').toBe(charged[1]?.amount);

    // A later sweep neither writes to the panel nor refunds again.
    await makeDue();
    await ctx.container.provisionerLoop.tick();
    expect(panel.putCalls()).toBe(puts);
    expect(await refunds()).toHaveLength(1);
  });
});
