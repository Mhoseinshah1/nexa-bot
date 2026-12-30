import { sql } from 'drizzle-orm';
import { ProvisionerService } from '../../apps/api/src/modules/commerce/provisioning/application/provisioner.service';
import { executorDeps } from './usage-sync-fixtures';
import { PgAutoDeleteDispatchLock } from '../../apps/api/src/modules/commerce/provisioning/infrastructure/pg-auto-delete-dispatch-lock';
import { DrizzleOperationRepository } from '../../apps/api/src/modules/commerce/provisioning/infrastructure/drizzle-operation.repository';
import { Client } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AUTO_DELETE_WARN_HOURS_MAX,
  CUSTOMER_NOTICES_PAUSE_SETTING_KEY,
  EMPTY_PRODUCT_DISPLAY,
  PLATFORM_ERROR_CODES,
  money,
  type ActorContext,
  type BotInstanceId,
  type CorrelationId,
  type OrderId,
  type PanelId,
  type ProductCategoryId,
  type ProductId,
  type TenantContext,
  type UserId,
} from '@nexa/contracts';
import {
  createDatabase,
  type DatabaseHandle,
} from '../../apps/api/src/infrastructure/persistence/database';
import { withDatabaseScope } from '../../apps/api/src/infrastructure/persistence/database-scope';
import { DrizzleProductRepository } from '../../apps/api/src/modules/commerce/catalog/infrastructure/drizzle-product.repository';
import {
  DrizzleServiceRepository,
  SERVICE_LIFECYCLE_LOCK_CLASS,
} from '../../apps/api/src/modules/commerce/provisioning/infrastructure/drizzle-service.repository';
import { DrizzleServiceTransferRepository } from '../../apps/api/src/modules/commerce/provisioning/infrastructure/drizzle-service-transfer.repository';
import { DrizzleNotificationSubjectReader } from '../../apps/api/src/modules/commerce/messaging/infrastructure/drizzle-notification-subject.reader';
import { DrizzleOpsLogFacts } from '../../apps/api/src/modules/commerce/ops-log/infrastructure/drizzle-ops-log-facts';
import { OperationLog } from '../../apps/api/src/modules/commerce/ops-log/application/operation-log';
import { i18nOpsLogWords } from '../../apps/api/src/modules/commerce/ops-log/infrastructure/i18n-ops-log-words';
import {
  ServiceAutoDeleteService,
  type ServiceAutoDeleteDeps,
} from '../../apps/api/src/modules/commerce/provisioning/application/service-auto-delete.service';
import { notificationButtons } from '../../apps/api/src/surfaces/telegram/runtime/keyboards';
import { SERVICE_RENEW_CALLBACK_PREFIX } from '../../apps/api/src/surfaces/telegram/runtime/callbacks';
import { startFakeMarzban, type FakeMarzban } from '../support/fake-marzban';
import {
  adminActorFor,
  createAdmin,
  createTestContext,
  testAppDatabaseUrl,
  validatePanelConnection,
  SEED_IDS,
  tenantA,
  tenantB,
  type TestContext,
} from './harness';

/**
 * NEXA-OWNER-BATCH-1 PR-3 — automatic deletion of finished services, against a real PostgreSQL,
 * the real container (the sweep, the provisioning TERMINATE, the provisioner and the real
 * Marzban adapter on a real socket), driven by the sweep's own `runOnce`.
 *
 * MUTATIONS, each run and seen red (recorded in the PR body):
 * - the open-payment clause of `NOT_BLOCKED` removed: "an undecided payment blocks …".
 * - `stillDeletable` in `plan` skipped: "a renewal after the warning but before the deletion …".
 * - the run-state gate (`r.state = 'SCHEDULED'` in `deletable`/`stillDeletable`) removed and the
 *   TERMINATE key made per attempt: "a failed TERMINATE is never planned again".
 * - the rate limit's room ignored: "at most max_per_minute per panel …".
 * - the flag read in `schedulePass` removed: "the flag off: nothing is warned or deleted".
 * - the transfer's cancellation of the SCHEDULED run removed: "a transfer after the warning …"
 *   (the old run keeps the cycle's key, so the new owner is never warned).
 * - `autoDeleteAfter` made to ignore the warning's lead: "a transfer after the warning …" (the
 *   new owner would be deleted without a full window after their warning).
 * - `s.customer_id = r.customer_id` removed from the reader, `deletable` and `stillDeletable`:
 *   "a run scheduled under another owner …".
 * Codex review of #422 (each run and seen red, then restored):
 * - the lifecycle lock in `plan` removed: "a paid action committing while the deletion waits …".
 * - `NOT_BLOCKED` removed from `deletable`: "a blocked run at the head of a panel …".
 * P0, 2026-12 Telegram delivery audit (to be run and seen red in the PR):
 * - `warningVerified` removed from `deletable`: "a warning that never reached the customer …"
 *   (deleted while the warning is PENDING, FAILED or UNCONFIRMED).
 * - the grace measured from `warned_at` instead of `resolved_at`: "… and its full grace
 *   period" (deleted two hours after a late delivery).
 * - `w.customer_id = r.customer_id` removed: "a warning delivered to someone else …".
 * - `warningVerified` removed from `stillDeletable`: "the warning gate is judged again under the
 *   locks …".
 */

const BOT_A = SEED_IDS.botA1 as BotInstanceId;
const BOT_B = SEED_IDS.botB1 as BotInstanceId;
const PRICE = 150_000n;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const LIMIT_BYTES = 53_687_091_200n;

const botActor = (correlationId: string): ActorContext => ({
  type: 'SYSTEM_JOB',
  id: null,
  label: 'telegram-update:test',
  surface: 'TELEGRAM',
  correlationId: correlationId as CorrelationId,
});

interface TenantFixture {
  readonly scope: TenantContext;
  readonly owner: ActorContext;
  readonly panelId: string;
  readonly categoryId: string;
  readonly botId: BotInstanceId;
}

describe('PR-3 — automatic deletion of finished services', () => {
  let ctx: TestContext;
  let marzban: FakeMarzban;
  let products: DrizzleProductRepository;
  let services: DrizzleServiceRepository;
  let a: TenantFixture;
  let seq = 0;
  const versions = new Map<string, number | null>();

  beforeAll(async () => {
    ctx = await createTestContext({ PANEL_HTTP_ALLOW_LOOPBACK: 'true' });
  }, 120_000);

  afterAll(async () => {
    await ctx?.close();
  });

  afterEach(async () => {
    await marzban?.close();
  });

  beforeEach(async () => {
    await ctx.reset();
    versions.clear();
    ctx.container.setInstallationTenant(tenantA.tenantId);
    products = new DrizzleProductRepository(ctx.container.database.db);
    services = new DrizzleServiceRepository(ctx.container.database.db);
    marzban = await startFakeMarzban({ host: '127.0.0.2' });
    a = await tenantFixture(tenantA, SEED_IDS.categoryA, BOT_A, 'a');
    await setFlag(a, true);
  });

  const key = (tag: string): string => {
    seq += 1;
    return `auto-delete-${tag}-${String(seq)}`;
  };

  async function tenantFixture(
    scope: TenantContext,
    categoryId: string,
    botId: BotInstanceId,
    tag: string,
  ): Promise<TenantFixture> {
    const seeded = await createAdmin(ctx.container, scope, {
      username: `owner-auto-delete-${tag}`,
      roleKeys: ['owner'],
      telegramUserId: tag === 'a' ? '950951' : '950952',
    });
    const owner = adminActorFor(seeded);
    const created = await ctx.container.panels.create(scope, owner, {
      name: `Marzban ${tag}`,
      providerType: 'marzban',
      baseUrl: marzban.baseUrl,
      credentials: { username: marzban.username, password: marzban.password },
      activation: { proxyProtocols: ['vless'], inboundTags: { vless: ['VLESS TCP'] } },
      idempotencyKey: key(`panel-${tag}`),
    });
    await validatePanelConnection(ctx.container, scope, created.view.panel.id);
    return { scope, owner, panelId: created.view.panel.id, categoryId, botId };
  }

  async function setFlag(t: TenantFixture, enabled: boolean): Promise<void> {
    const flags = await ctx.container.featureFlags.list(t.scope, t.owner);
    const current = flags.find((flag) => flag.key === 'service_auto_delete');
    await ctx.container.featureFlags.set(t.scope, t.owner, {
      key: 'service_auto_delete',
      enabled,
      expectedVersion: current?.version ?? null,
      idempotencyKey: key('flag'),
      confirmKey: 'service_auto_delete',
      reason: 'PR-3 integration.',
    });
  }

  async function setSetting(t: TenantFixture, name: string, value: number): Promise<void> {
    const settingKey = `service.auto_delete.${name}`;
    const versionKey = `${String(t.scope.tenantId)}:${settingKey}`;
    const result = await ctx.container.settingsService.set(t.scope, t.owner, {
      key: settingKey,
      value,
      expectedVersion: versions.get(versionKey) ?? null,
      idempotencyKey: key('setting'),
    });
    versions.set(versionKey, result.setting.version);
  }

  async function resolveCustomer(t: TenantFixture, telegramUserId: string): Promise<UserId> {
    const resolved = await ctx.container.customers.resolveFromUpdate(t.scope, botActor('r'), {
      intake: 'INTERNAL',
      idempotencyKey: key(`resolve-${telegramUserId}`),
      telegramUserId,
      from: { id: Number(telegramUserId), first_name: 'سارا' },
      botInstanceId: t.botId,
    });
    return resolved.customer.id;
  }

  /** A NEW_SERVICE order paid from the wallet and provisioned (ACTIVE on the fake panel). */
  async function activeService(t: TenantFixture, telegramUserId: string): Promise<string> {
    const customerId = await resolveCustomer(t, telegramUserId);
    const now = ctx.container.clock.now();
    const product = await products.create(t.scope, {
      id: ctx.container.ids.uuid() as ProductId,
      draft: {
        title: 'پلن ماهانه',
        description: null,
        audience: 'EVERYONE',
        sortOrder: 10,
        panelId: t.panelId as PanelId,
        categoryId: t.categoryId as ProductCategoryId,
        specification: { durationDays: 30, trafficBytes: LIMIT_BYTES, deviceLimit: null },
        price: money(PRICE, 'IRT'),
        display: EMPTY_PRODUCT_DISPLAY,
      },
      now,
    });
    await products.setStatus(t.scope, product.id, 'INACTIVE', 'ACTIVE', now);
    const k = key('buy');
    const draft = await ctx.container.orders.createDraft(t.scope, botActor(k), {
      idempotencyKey: `${k}-draft`,
      customerId,
      productId: product.id,
    });
    const confirmed = await ctx.container.orders.confirm(t.scope, botActor(k), {
      idempotencyKey: `${k}-confirm`,
      customerId,
      orderId: draft.id,
    });
    await ctx.container.wallet.adjust(t.scope, t.owner, customerId, {
      idempotencyKey: `${k}-credit`,
      direction: 'CREDIT',
      amountMinor: PRICE,
      currency: 'IRT',
      note: 'fixture',
    });
    await ctx.container.payments.settleFromWallet(t.scope, botActor(k), customerId, {
      idempotencyKey: `${k}-pay`,
      orderId: confirmed.id,
    });
    await ctx.container.provisionerLoop.tick();
    const service = await services.findByOrderId(t.scope, confirmed.id as OrderId);
    if (service === null || service === undefined) throw new Error('no service');
    expect(service.state, 'the fixture must start ACTIVE').toBe('ACTIVE');
    return service.id;
  }

  const run = (query: ReturnType<typeof sql>) => ctx.container.database.db.execute(query);
  const rows = async (query: ReturnType<typeof sql>): Promise<Record<string, unknown>[]> =>
    (await run(query)).rows as Record<string, unknown>[];

  const ago = (ms: number): Date => new Date(ctx.container.clock.now().getTime() - ms);

  /** Lapses the service's window and lets the provisioner's own expiry move it to EXPIRED. */
  async function expire(serviceId: string, opts: { trafficUsedUp: boolean }): Promise<void> {
    if (opts.trafficUsedUp) {
      await run(sql`UPDATE services SET traffic_used_bytes = traffic_limit_bytes,
                                        usage_synced_at = clock_timestamp() + interval '1 second'
                     WHERE id = ${serviceId}`);
    }
    await run(sql`UPDATE services SET expires_at = ${ago(HOUR)} WHERE id = ${serviceId}`);
    await ctx.container.provisionerLoop.tick();
  }

  /** Moves the service's clock back, as if it had been in its state for `days`. */
  const age = async (serviceId: string, days: number) => {
    await run(sql`UPDATE services SET state_since = ${ago(days * DAY)},
      expires_at = CASE WHEN state = 'EXPIRED' THEN ${ago(days * DAY)} ELSE expires_at END,
      traffic_exhausted_observed_at = CASE WHEN traffic_exhausted_observed_at IS NOT NULL
        THEN ${ago(days * DAY)}::timestamptz END
      WHERE id = ${serviceId}`);
    const service = await services.findById(tenantA, serviceId);
    if (!service) return;
    const remote = marzban.users.get(service.providerUsername);
    if (!remote) throw new Error('Missing fixture provider user');
    remote.expire =
      service.expiresAt === null ? null : Math.floor(service.expiresAt.getTime() / 1000);
    remote.usedTraffic = Number(service.trafficUsedBytes);
    remote.status =
      service.state === 'SUSPENDED'
        ? 'disabled'
        : service.state === 'EXPIRED'
          ? 'expired'
          : 'limited';
  };

  const serviceRow = async (serviceId: string) =>
    (
      await rows(sql`SELECT state, state_since, expiry_cause FROM services WHERE id = ${serviceId}`)
    )[0];

  const terminates = (serviceId: string) =>
    rows(sql`SELECT id, state FROM provisioning_operations
              WHERE service_id = ${serviceId} AND type = 'TERMINATE'`);

  const runsOf = (serviceId: string) =>
    rows(sql`SELECT id, state, cause, days, operation_id, warned_at, delete_after
               FROM service_auto_delete_runs WHERE service_id = ${serviceId} ORDER BY created_at`);

  const warnings = (subjectId?: string) =>
    rows(sql`SELECT subject_id FROM customer_notifications
              WHERE kind = 'SERVICE_AUTO_DELETE_WARNING'
                ${subjectId === undefined ? sql`` : sql`AND subject_id = ${subjectId}`}`);

  /**
   * Moves every scheduled cycle's deadline into the past. `warned_at` moves back by the same
   * amount, so the lead each run was scheduled with (`delete_after - warned_at`) is kept — the
   * P0 gate reads it — exactly as if the clock had run forward.
   */
  const deadlinePassed = () => {
    const deadline = ago((AUTO_DELETE_WARN_HOURS_MAX + 2) * HOUR);
    return run(sql`UPDATE service_auto_delete_runs
                      SET warned_at = warned_at - (delete_after - ${deadline}::timestamptz),
                          delete_after = ${deadline}
                    WHERE state = 'SCHEDULED'`);
  };

  /**
   * Puts warning rows into `state`, as the notification lane would have, resolved `resolvedAgoMs`
   * ago (`DELIVERED` = Telegram accepted it then). PENDING rows only, as the lane only moves those.
   */
  const settleWarnings = (
    state: 'DELIVERED' | 'FAILED' | 'UNCONFIRMED',
    resolvedAgoMs: number,
    subjectId?: string,
  ) =>
    run(sql`UPDATE customer_notifications
               SET state = ${state}, resolved_at = ${ago(resolvedAgoMs)},
                   next_attempt_at = NULL, send_started_at = NULL, updated_at = now()
             WHERE kind = 'SERVICE_AUTO_DELETE_WARNING' AND state = 'PENDING'
               ${subjectId === undefined ? sql`` : sql`AND subject_id = ${subjectId}`}`);

  /**
   * Lets every scheduled cycle be deleted now: the warning's lead elapsed AND (P0) every queued
   * warning was accepted by Telegram longer ago than any grace period the settings allow.
   */
  const leadElapsed = async () => {
    await deadlinePassed();
    await settleWarnings('DELIVERED', (AUTO_DELETE_WARN_HOURS_MAX + 1) * HOUR);
  };

  const deps = (): ServiceAutoDeleteDeps =>
    (ctx.container.serviceAutoDelete as unknown as { deps: ServiceAutoDeleteDeps }).deps;

  it('starts a new grace period after a counter drop even above the limit', async () => {
    await setSetting(a, 'after_traffic_days', 2);
    const id = await activeService(a, '969802');
    await run(sql`UPDATE services SET traffic_limit_bytes=100,traffic_used_bytes=120,
        usage_synced_at=now()+interval '1 second' WHERE id=${id}`);
    await age(id, 3);
    expect((await ctx.container.serviceAutoDelete.runOnce(tenantA)).warned).toBe(1);
    await run(sql`UPDATE services SET traffic_used_bytes=101,
        usage_synced_at=now()+interval '2 seconds' WHERE id=${id}`);
    expect(
      (
        await rows(
          sql`SELECT traffic_exhausted_observed_at=usage_synced_at AS fresh FROM services WHERE id=${id}`,
        )
      )[0]?.['fresh'],
    ).toBe(true);
    expect((await runsOf(id))[0]?.['state']).toBe('CANCELLED');
    expect((await ctx.container.serviceAutoDelete.runOnce(tenantA)).warned).toBe(0);
  });

  it('starts on the first finite exhausted read with future expiry and clears on restored traffic', async () => {
    await setSetting(a, 'after_traffic_days', 2);
    const id = await activeService(a, '969801');
    const sync = (delta: number) =>
      run(sql`UPDATE services SET traffic_used_bytes = traffic_limit_bytes,
      usage_synced_at = now() + make_interval(secs => ${delta}::int) WHERE id = ${id}`);
    const clock = async () =>
      (
        await rows(sql`SELECT traffic_exhausted_observed_at::text AS first_read,
      usage_synced_at::text AS synced, state, auto_delete_legacy FROM services WHERE id = ${id}`)
      )[0];
    await sync(1);
    const first = await clock();
    expect(first?.['first_read']).toBe(first?.['synced']);
    expect(first?.['state']).toBe('ACTIVE');
    await sync(2);
    expect((await clock())?.['first_read']).toBe(first?.['first_read']);
    expect((await ctx.container.serviceAutoDelete.runOnce(tenantA)).scheduled).toBe(0);
    await age(id, 3);
    expect((await ctx.container.serviceAutoDelete.runOnce(tenantA)).warned).toBe(1);
    const runId = String((await runsOf(id))[0]?.['id']);
    const reader = new DrizzleNotificationSubjectReader(ctx.container.database.db);
    expect(
      await reader.stillHolds(
        tenantA,
        'SERVICE_AUTO_DELETE_WARNING',
        runId,
        ctx.container.clock.now(),
      ),
    ).toBe(true);
    await run(
      sql`UPDATE services SET traffic_limit_bytes = traffic_limit_bytes * 2 WHERE id = ${id}`,
    );
    expect((await clock())?.['first_read']).toBeNull();
    expect((await runsOf(id))[0]?.['state']).toBe('CANCELLED');
    expect(
      await reader.stillHolds(
        tenantA,
        'SERVICE_AUTO_DELETE_WARNING',
        runId,
        ctx.container.clock.now(),
      ),
    ).toBe(false);
    await leadElapsed();
    await ctx.container.serviceAutoDelete.runOnce(tenantA);
    expect(await terminates(id)).toHaveLength(0);
  });

  it('does not reclassify the legacy backlog on sync or count unlimited traffic', async () => {
    await setSetting(a, 'after_traffic_days', 1);
    const id = await activeService(a, '969802');
    await run(sql`UPDATE services SET auto_delete_legacy = true, expires_at = NULL,
       traffic_used_bytes = traffic_limit_bytes, usage_synced_at = now() WHERE id = ${id}`);
    await run(
      sql`UPDATE services SET usage_synced_at = now() + interval '1 minute' WHERE id = ${id}`,
    );
    expect(
      await rows(
        sql`SELECT auto_delete_legacy, traffic_exhausted_observed_at FROM services WHERE id = ${id}`,
      ),
    ).toEqual([{ auto_delete_legacy: true, traffic_exhausted_observed_at: null }]);
    expect((await ctx.container.serviceAutoDelete.runOnce(tenantA)).warned).toBe(0);
    await run(
      sql`UPDATE services SET traffic_limit_bytes = 0, usage_synced_at = now() + interval '2 minutes' WHERE id = ${id}`,
    );
    expect(
      await rows(
        sql`SELECT auto_delete_legacy, traffic_exhausted_observed_at FROM services WHERE id = ${id}`,
      ),
    ).toEqual([{ auto_delete_legacy: false, traffic_exhausted_observed_at: null }]);
    await run(sql`UPDATE services SET traffic_limit_bytes = traffic_used_bytes,
      usage_synced_at = now() + interval '3 minutes' WHERE id = ${id}`);
    await age(id, 2);
    expect((await ctx.container.serviceAutoDelete.runOnce(tenantA)).warned).toBe(1);
  });

  it('uses the earliest enabled independent deadline even if traffic came first', async () => {
    const id = await activeService(a, '969803');
    await expire(id, { trafficUsedUp: true });
    await age(id, 4);
    await run(
      sql`UPDATE services SET traffic_exhausted_observed_at = now() - interval '7 days' WHERE id = ${id}`,
    );
    const preview = (afterTrafficDays: number, afterTimeDays: number) =>
      ctx.container.serviceAutoDelete.preview(tenantA, a.owner, {
        afterTrafficDays,
        afterTimeDays,
        warnHours: 0,
      });
    expect(await preview(12, 3)).toMatchObject({ traffic: 0, time: 1 });
    expect(await preview(6, 8)).toMatchObject({ traffic: 1, time: 0 });
    expect(await preview(0, 3)).toMatchObject({ traffic: 0, time: 1 });
    expect(await preview(6, 0)).toMatchObject({ traffic: 1, time: 0 });
    expect(await preview(0, 0)).toMatchObject({ total: 0 });
  });

  it('expires only abandoned commercial quotes without funding and silently releases their deletion hold', async () => {
    await setSetting(a, 'after_time_days', 2);
    const id = await activeService(a, '969804');
    await expire(id, { trafficUsedUp: false });
    await age(id, 3);
    const service = await services.findById(tenantA, id);
    if (!service) throw new Error('No service');
    const draft = await ctx.container.commercialActions.draft(
      tenantA,
      botActor('renew'),
      service.customerId,
      { serviceId: id, kind: 'RENEW', idempotencyKey: key('renew') },
    );
    const orderId = draft.order.id;
    await ctx.container.paymentExpirySweep.runOnce(tenantA);
    expect(await rows(sql`SELECT state FROM orders WHERE id = ${orderId}`)).toEqual([
      { state: 'DRAFT' },
    ]);
    expect((await ctx.container.serviceAutoDelete.runOnce(tenantA)).scheduled).toBe(0);
    await run(sql`UPDATE orders SET expires_at = now() - interval '1 hour' WHERE id = ${orderId}`);
    await ctx.container.paymentExpirySweep.runOnce(tenantA);
    expect(await rows(sql`SELECT state FROM orders WHERE id = ${orderId}`)).toEqual([
      { state: 'EXPIRED' },
    ]);
    expect(
      await rows(sql`SELECT 1 FROM customer_notifications WHERE subject_id = ${orderId}`),
    ).toHaveLength(0);
    expect((await ctx.container.serviceAutoDelete.runOnce(tenantA)).warned).toBe(1);
  });

  it('requires explicit non-delivery evidence for an ambiguous warning, then grants the full lead', async () => {
    const { runId, serviceId } = await warnedPastDeadline('969805');
    const attemptKey = key('requeue');
    const retry = (evidence: 'FAILED' | 'CONFIRMED_NOT_SENT', idempotencyKey = attemptKey) =>
      ctx.container.serviceAutoDelete.retryWarning(
        tenantA,
        a.owner,
        runId,
        evidence,
        idempotencyKey,
      );
    await expect(retry('FAILED')).rejects.toThrow();
    await settleWarnings('UNCONFIRMED', HOUR, runId);
    await expect(retry('FAILED')).rejects.toThrow();
    expect(await Promise.all([retry('CONFIRMED_NOT_SENT'), retry('CONFIRMED_NOT_SENT')])).toEqual([
      { requeued: true },
      { requeued: true },
    ]);
    await expect(retry('CONFIRMED_NOT_SENT')).resolves.toEqual({ requeued: true });
    await expect(retry('FAILED')).rejects.toMatchObject({
      code: PLATFORM_ERROR_CODES.IDEMPOTENCY_PAYLOAD_MISMATCH,
    });
    expect(
      await rows(
        sql`SELECT state, resolved_at FROM customer_notifications WHERE subject_id = ${runId}`,
      ),
    ).toEqual([{ state: 'PENDING', resolved_at: null }]);
    await settleWarnings('FAILED', HOUR, runId);
    await expect(retry('FAILED', key('new-requeue'))).rejects.toThrow();
    await expect(retry('CONFIRMED_NOT_SENT')).resolves.toEqual({ requeued: true });
    expect(
      await rows(sql`SELECT state FROM customer_notifications WHERE subject_id=${runId}`),
    ).toEqual([{ state: 'FAILED' }]);
    expect(
      await rows(sql`SELECT 1 FROM audit_logs WHERE entity_id = ${serviceId}
      AND action = 'service.auto_delete.warning_requeued'`),
    ).toHaveLength(1);
    expect((await ctx.container.serviceAutoDelete.runOnce(tenantA)).planned).toBe(0);
  });

  it('holds a queued termination when the panel has newer subscription terms', async () => {
    const queued = await queuedAutoDelete('969806');
    const remote = marzban.users.get(queued.username);
    if (!remote) throw new Error('No remote fixture');
    remote.expire = Math.floor(ctx.container.clock.now().getTime() / 1000) + 3600;
    remote.status = 'active';
    await ctx.container.provisionerLoop.tick();
    await expectHeld(queued, 'PROVIDER_MISMATCH', 'EXPIRED');
  });

  it.each([true, false])(
    'does not rearm emergency-paused warnings even when policy is off, dispatched=%s',
    async (dispatch) => {
      const { serviceId, runId } = await warnedPastDeadline(dispatch ? '969876' : '969877');
      const pause = async (value: boolean) => {
        const current = await ctx.container.settingsService.get(
          tenantA,
          a.owner,
          CUSTOMER_NOTICES_PAUSE_SETTING_KEY,
        );
        await ctx.container.settingsService.set(tenantA, a.owner, {
          key: CUSTOMER_NOTICES_PAUSE_SETTING_KEY,
          value,
          expectedVersion: current.version,
          idempotencyKey: key('switch'),
        });
      };
      await pause(true);
      await setSetting(a, 'after_time_days', 0);
      if (dispatch) await ctx.container.customerNotificationLoop.tick();
      await setSetting(a, 'after_time_days', 2);
      expect((await ctx.container.serviceAutoDelete.runOnce(tenantA)).warned).toBe(0);
      await pause(false);
      expect(
        await rows(
          sql`SELECT state,policy_superseded_at FROM customer_notifications WHERE subject_id=${runId}`,
        ),
      ).toEqual([{ state: 'SUPERSEDED', policy_superseded_at: null }]);
      expect(await ctx.container.serviceAutoDelete.runOnce(tenantA)).toMatchObject({
        warned: 0,
        planned: 0,
      });
      expect(await runsOf(serviceId)).toHaveLength(1);
      expect(await warnings()).toHaveLength(1);
    },
  );

  it('rejects stale lease and stamped send before marking policy supersession', async () => {
    const { runId } = await warnedPastDeadline('969878');
    const repo = ctx.container.customerNotifications;
    const now = ctx.container.clock.now();
    const at = (ms: number) => new Date(now.getTime() + ms);
    const claim = async (from: number, until: number) =>
      (await repo.claimDue(tenantA, at(from), at(until), 100)).find(
        (row) => row.subjectId === runId,
      )!;
    const first = await claim(0, 100);
    await ctx.container.uow.run(tenantA, async (tx) => {
      // No replacement claim yet. Expiry itself ends both rights.
      expect(await repo.markSendStarted(tenantA, first.id, at(100), tx, first.nextAttemptAt)).toBe(
        false,
      );
      expect(
        await repo.record(
          tenantA,
          first.id,
          'SUPERSEDED',
          {
            resolvedAt: at(100),
            nextAttemptAt: null,
            supersession: { lease: first.nextAttemptAt, policyDisabled: true },
          },
          at(100),
          tx,
        ),
      ).toBe(false);
    });
    const second = await claim(101, 1000);
    await ctx.container.uow.run(tenantA, async (tx) => {
      const supersede = (lease: Date | null) =>
        repo.record(
          tenantA,
          first.id,
          'SUPERSEDED',
          {
            resolvedAt: at(104),
            nextAttemptAt: null,
            supersession: { lease, policyDisabled: true },
          },
          at(104),
          tx,
        );
      expect(await supersede(first.nextAttemptAt)).toBe(false);
      expect(
        await repo.markSendStarted(tenantA, second.id, at(103), tx, second.nextAttemptAt),
      ).toBe(true);
      expect(await supersede(first.nextAttemptAt)).toBe(false);
      expect(await supersede(second.nextAttemptAt)).toBe(false);
    });
    expect(
      await rows(
        sql`SELECT state,send_started_at IS NOT NULL AS stamped,policy_superseded_at FROM customer_notifications WHERE subject_id=${runId}`,
      ),
    ).toEqual([{ state: 'PENDING', stamped: true, policy_superseded_at: null }]);
  });

  it('restarts superseded warnings after policy reactivation with full grace', async () => {
    const { serviceId, runId } = await warnedPastDeadline('969856');
    await setSetting(a, 'after_time_days', 0);
    const reader = new DrizzleNotificationSubjectReader(ctx.container.database.db);
    expect(
      await reader.stillHolds(
        tenantA,
        'SERVICE_AUTO_DELETE_WARNING',
        runId,
        ctx.container.clock.now(),
      ),
    ).toBe(false);
    await ctx.container.customerNotificationLoop.tick();
    expect(
      await rows(
        sql`SELECT state, policy_superseded_at=resolved_at AS marked FROM customer_notifications WHERE subject_id=${runId}`,
      ),
    ).toEqual([{ state: 'SUPERSEDED', marked: true }]);
    expect((await ctx.container.serviceAutoDelete.runOnce(tenantA)).warned).toBe(0);
    await setSetting(a, 'after_time_days', 2);
    await setSetting(a, 'warn_hours', 12);
    expect(await ctx.container.serviceAutoDelete.runOnce(tenantA)).toMatchObject({
      warned: 1,
      planned: 0,
    });
    const cycles = await runsOf(serviceId);
    expect(cycles).toMatchObject([{ state: 'CANCELLED' }, { state: 'SCHEDULED' }]);
    expect(await warnings()).toHaveLength(2);
    expect((await ctx.container.serviceAutoDelete.runOnce(tenantA)).warned).toBe(0);
    await deadlinePassed();
    await settleWarnings('DELIVERED', 23 * HOUR);
    expect((await ctx.container.serviceAutoDelete.runOnce(tenantA)).planned).toBe(0);
    expect(
      await rows(sql`SELECT state FROM customer_notifications WHERE subject_id=${runId}`),
    ).toEqual([{ state: 'SUPERSEDED' }]);
  });

  it('never lets a disabled cause monopolize an identical cycle timestamp', async () => {
    await setSetting(a, 'after_traffic_days', 1);
    const id = await activeService(a, '969807');
    await expire(id, { trafficUsedUp: true });
    await age(id, 3);
    await run(sql`UPDATE services SET traffic_exhausted_observed_at = expires_at WHERE id = ${id}`);
    expect((await ctx.container.serviceAutoDelete.runOnce(tenantA)).warned).toBe(1);
    const previous = String((await runsOf(id))[0]?.['id']);
    await setSetting(a, 'after_traffic_days', 0);
    const reader = new DrizzleNotificationSubjectReader(ctx.container.database.db);
    expect(
      await reader.stillHolds(
        tenantA,
        'SERVICE_AUTO_DELETE_WARNING',
        previous,
        ctx.container.clock.now(),
      ),
    ).toBe(false);
    await setSetting(a, 'after_time_days', 2);
    expect((await ctx.container.serviceAutoDelete.runOnce(tenantA)).warned).toBe(1);
    expect(await runsOf(id)).toMatchObject([
      { cause: 'TRAFFIC', state: 'CANCELLED' },
      { cause: 'TIME', state: 'SCHEDULED' },
    ]);
    expect(await terminates(id)).toHaveLength(0);
  });

  it('distinguishes a legacy expiry from the first ordinary expiry after rollout', async () => {
    await setSetting(a, 'after_time_days', 1);
    const legacy = await activeService(a, '969808');
    const future = await activeService(a, '969809');
    await run(sql`UPDATE services SET auto_delete_legacy = true WHERE id IN (${legacy},${future})`);
    await run(
      sql`UPDATE services SET expires_at = now() - interval '100 days' WHERE id = ${legacy}`,
    );
    await run(sql`UPDATE services SET expires_at = clock_timestamp() WHERE id = ${future}`);
    await ctx.container.provisionerLoop.tick();
    expect(
      await rows(sql`SELECT id,auto_delete_legacy FROM services WHERE id IN (${legacy},${future})
      AND state='EXPIRED' ORDER BY id`),
    ).toEqual([
      { id: legacy, auto_delete_legacy: true },
      { id: future, auto_delete_legacy: false },
    ]);
    await age(future, 2);
    await ctx.container.serviceAutoDelete.runOnce(tenantA);
    expect(await runsOf(legacy)).toHaveLength(0);
    expect(await runsOf(future)).toMatchObject([{ cause: 'TIME', state: 'SCHEDULED' }]);
    expect(await warnings()).toHaveLength(1);
  });

  it('stores the moment and the cause when a service expires: traffic used up → TRAFFIC, else TIME', async () => {
    const byTraffic = await activeService(a, '960001');
    const byTime = await activeService(a, '960002');
    const before = ctx.container.clock.now().getTime();
    await expire(byTraffic, { trafficUsedUp: true });
    await expire(byTime, { trafficUsedUp: false });
    const t = await serviceRow(byTraffic);
    const m = await serviceRow(byTime);
    expect(t).toMatchObject({ state: 'EXPIRED', expiry_cause: 'TRAFFIC' });
    expect(m).toMatchObject({ state: 'EXPIRED', expiry_cause: 'TIME' });
    // The moment is the expiry's own, from the clock — not the window's end an hour earlier.
    expect(new Date(String(t?.['state_since'])).getTime()).toBeGreaterThanOrEqual(before - 1000);
  });

  it('each cause is deleted after its own days, and only then', async () => {
    await setSetting(a, 'after_traffic_days', 3);
    await setSetting(a, 'after_time_days', 10);
    await setSetting(a, 'after_suspend_days', 5);
    await setSetting(a, 'warn_hours', 0);
    const byTraffic = await activeService(a, '960011');
    const byTime = await activeService(a, '960012');
    const suspended = await activeService(a, '960013');
    await expire(byTraffic, { trafficUsedUp: true });
    await expire(byTime, { trafficUsedUp: false });
    await run(sql`UPDATE services SET state = 'SUSPENDED' WHERE id = ${suspended}`);
    // Four days in each: past the traffic count only.
    for (const id of [byTraffic, byTime, suspended]) await age(id, 4);

    const first = await ctx.container.serviceAutoDelete.runOnce(tenantA);
    expect(first.planned).toBe(1);
    expect(await terminates(byTraffic)).toHaveLength(1);
    expect(await terminates(byTime)).toHaveLength(0);
    expect(await terminates(suspended)).toHaveLength(0);
    expect(await runsOf(byTraffic)).toEqual([
      expect.objectContaining({ state: 'PLANNED', cause: 'TRAFFIC', days: 3 }),
    ]);

    // Six days suspended: past its five. Nine days expired by time: still short of ten.
    await age(suspended, 6);
    await age(byTime, 9);
    await ctx.container.serviceAutoDelete.runOnce(tenantA);
    expect(await terminates(suspended)).toHaveLength(1);
    expect(await terminates(byTime)).toHaveLength(0);
    await age(byTime, 11);
    await ctx.container.serviceAutoDelete.runOnce(tenantA);
    expect(await terminates(byTime)).toHaveLength(1);
    expect((await runsOf(byTime))[0]).toMatchObject({ cause: 'TIME', days: 10 });

    // The provisioner carries the TERMINATE out like an operator's: the service ends, nothing
    // is refunded and the wallet is untouched.
    const entriesBefore = await rows(sql`SELECT count(*)::int AS n FROM wallet_entries`);
    await ctx.container.provisionerLoop.tick();
    expect(await serviceRow(byTraffic)).toMatchObject({ state: 'TERMINATED' });
    expect(await rows(sql`SELECT count(*)::int AS n FROM wallet_entries`)).toEqual(entriesBefore);
    // The request's audit row carries the reason, beside the SYSTEM_JOB actor.
    const audit = await rows(sql`SELECT actor_type, after FROM audit_logs
                                  WHERE action = 'service.request_terminate'
                                    AND entity_id = ${byTraffic}`);
    expect(audit).toEqual([
      expect.objectContaining({
        actor_type: 'SYSTEM_JOB',
        after: expect.objectContaining({ reason: 'AUTO_DELETE', requestedBy: 'OPERATOR' }),
      }),
    ]);
  });

  it('a renewal before the deadline cancels; the warning is sent once per cycle', async () => {
    await setSetting(a, 'after_time_days', 2);
    const serviceId = await activeService(a, '960021');
    await expire(serviceId, { trafficUsedUp: false });
    await age(serviceId, 3);

    // warn_hours (24 by default): scheduled and warned once, not deleted yet.
    const first = await ctx.container.serviceAutoDelete.runOnce(tenantA);
    expect(first).toMatchObject({ scheduled: 1, warned: 1, planned: 0 });
    const [scheduled] = await runsOf(serviceId);
    expect(scheduled).toMatchObject({ state: 'SCHEDULED' });
    const runId = String(scheduled?.['id']);
    expect(await warnings(runId)).toHaveLength(1);
    // Never deleted sooner than the warning's lead.
    expect(new Date(String(scheduled?.['delete_after'])).getTime()).toBeGreaterThan(
      ctx.container.clock.now().getTime() + 23 * HOUR,
    );
    await ctx.container.serviceAutoDelete.runOnce(tenantA);
    await ctx.container.serviceAutoDelete.runOnce(tenantA);
    expect(await warnings()).toHaveLength(1);

    // The warning renders the account and offers the existing renew flow.
    const facts = await ctx.container.serviceAutoDelete.noticeFacts(tenantA, runId);
    expect(facts?.serviceId).toBe(serviceId);
    expect(
      notificationButtons('SERVICE_AUTO_DELETE_WARNING', { serviceId }).map((b) =>
        'data' in b ? b.data : null,
      ),
    ).toContain(`${SERVICE_RENEW_CALLBACK_PREFIX}${serviceId}`);
    const reader = new DrizzleNotificationSubjectReader(ctx.container.database.db);
    const now = ctx.container.clock.now();
    expect(await reader.stillHolds(tenantA, 'SERVICE_AUTO_DELETE_WARNING', runId, now)).toBe(true);

    // Renewed: the service is ACTIVE again with a new clock. The warning no longer holds and
    // the cycle is never deleted.
    await run(sql`UPDATE services SET state = 'ACTIVE', state_since = ${now},
                                      expires_at = ${new Date(now.getTime() + 30 * DAY)}
                   WHERE id = ${serviceId}`);
    expect(await reader.stillHolds(tenantA, 'SERVICE_AUTO_DELETE_WARNING', runId, now)).toBe(false);
    await leadElapsed();
    await ctx.container.serviceAutoDelete.runOnce(tenantA);
    expect(await terminates(serviceId)).toHaveLength(0);

    // It lapses again: a NEW cycle, a new warning — the old one is not reused.
    await expire(serviceId, { trafficUsedUp: false });
    await age(serviceId, 3);
    await ctx.container.serviceAutoDelete.runOnce(tenantA);
    expect(await runsOf(serviceId)).toHaveLength(2);
    expect(await warnings()).toHaveLength(2);
  });

  it('a renewal after the warning but before the deletion is seen inside the deletion', async () => {
    await setSetting(a, 'after_time_days', 2);
    await setSetting(a, 'warn_hours', 0);
    const serviceId = await activeService(a, '960031');
    await expire(serviceId, { trafficUsedUp: false });
    await age(serviceId, 3);
    // The race: the pass lists the cycle, then the customer's renewal commits, then the pass
    // plans. The re-read under the row lock must see the renewal.
    const real = deps();
    const racing = new ServiceAutoDeleteService({
      ...real,
      repository: Object.assign(Object.create(real.repository) as object, {
        listDeletable: async (...args: Parameters<typeof real.repository.listDeletable>) => {
          const listed = await real.repository.listDeletable(...args);
          await run(sql`UPDATE services SET state = 'ACTIVE', state_since = now()
                         WHERE id = ${serviceId}`);
          return listed;
        },
      }) as typeof real.repository,
    });
    const report = await racing.runOnce(tenantA);
    expect(report.scheduled).toBe(1);
    expect(report.planned).toBe(0);
    expect(await terminates(serviceId)).toHaveLength(0);
    expect(await runsOf(serviceId)).toEqual([expect.objectContaining({ state: 'SCHEDULED' })]);
  });

  it('an open order, and an undecided payment, block the deletion', async () => {
    await setSetting(a, 'after_time_days', 2);
    await setSetting(a, 'warn_hours', 0);
    const serviceId = await activeService(a, '960041');
    await expire(serviceId, { trafficUsedUp: false });
    await age(serviceId, 3);
    const service = await services.findById(tenantA, serviceId);
    if (service === null) throw new Error('no service');
    // The customer started a renewal: an open order.
    const draft = await ctx.container.commercialActions.draft(
      tenantA,
      botActor('renew'),
      service.customerId,
      { serviceId, kind: 'RENEW', idempotencyKey: key('renew') },
    );
    const orderId = draft.order.id;
    expect(await ctx.container.serviceAutoDelete.preview(tenantA, a.owner, {})).toMatchObject({
      total: 0,
    });
    await ctx.container.serviceAutoDelete.runOnce(tenantA);
    expect(await terminates(serviceId)).toHaveLength(0);
    expect(await runsOf(serviceId)).toHaveLength(0);

    // The order ended, but a payment of it is still undecided (UNKNOWN): still kept.
    await run(sql`UPDATE orders SET state = 'EXPIRED' WHERE id = ${orderId}`);
    await run(sql`
      INSERT INTO payments
      SELECT (jsonb_populate_record(NULL::payments, to_jsonb(p) || jsonb_build_object(
                'id', ${ctx.container.ids.uuid()}::text, 'order_id', ${orderId}::text,
                'state', 'UNKNOWN', 'resolved_at', NULL, 'confirmed_at', NULL, 'code', NULL,
                'reference', 'auto-delete-' || md5(random()::text),
                'idempotency_key', 'auto-delete-' || md5(random()::text)))).*
        FROM payments p
       WHERE p.tenant_id = ${tenantA.tenantId}
       LIMIT 1`);
    await ctx.container.serviceAutoDelete.runOnce(tenantA);
    expect(await terminates(serviceId)).toHaveLength(0);

    // Decided: the service is deleted.
    await run(
      sql`UPDATE payments SET state = 'FAILED', resolved_at = now() WHERE order_id = ${orderId}`,
    );
    await ctx.container.serviceAutoDelete.runOnce(tenantA);
    expect(await terminates(serviceId)).toHaveLength(1);
  });

  it('holds a warned service through a pending checkout and an uncertain paid add-on', async () => {
    await setSetting(a, 'after_time_days', 2);
    const serviceId = await activeService(a, '960043');
    await expire(serviceId, { trafficUsedUp: false });
    await age(serviceId, 3);
    await ctx.container.serviceAutoDelete.runOnce(tenantA);
    await leadElapsed();
    const service = await services.findById(tenantA, serviceId);
    if (service === null) throw new Error('no service');
    const addon = await ctx.container.serviceAddons.create(tenantA, a.owner, {
      idempotencyKey: key('traffic'),
      draft: {
        kind: 'ADD_TRAFFIC',
        title: 'Traffic',
        sortOrder: 10,
        specification: { kind: 'ADD_TRAFFIC', trafficBytes: 5_368_709_120n, durationDays: null },
        price: money(50_000n, 'IRT'),
      },
    });
    await ctx.container.serviceAddons.activate(tenantA, a.owner, {
      addonId: addon.id,
      idempotencyKey: key('traffic-activate'),
    });
    const { order } = await ctx.container.commercialActions.draft(
      tenantA,
      botActor('addon'),
      service.customerId,
      { serviceId, kind: 'ADD_TRAFFIC', addonId: addon.id, idempotencyKey: key('addon-draft') },
    );
    expect((await ctx.container.serviceAutoDelete.runOnce(tenantA)).planned).toBe(0);
    await ctx.container.commercialActions.confirm(tenantA, botActor('addon'), service.customerId, {
      orderId: order.id,
      idempotencyKey: key('addon-confirm'),
    });
    expect((await ctx.container.serviceAutoDelete.runOnce(tenantA)).planned).toBe(0);
    await ctx.container.wallet.adjust(tenantA, a.owner, service.customerId, {
      idempotencyKey: key('addon-fund'),
      direction: 'CREDIT',
      amountMinor: 50_000n,
      currency: 'IRT',
      note: 'fixture',
    });
    await ctx.container.payments.settleFromWallet(tenantA, botActor('addon'), service.customerId, {
      idempotencyKey: key('addon-pay'),
      orderId: order.id,
    });
    expect((await ctx.container.serviceAutoDelete.runOnce(tenantA)).planned).toBe(0);
    // The provider may have accepted the write. The expiry policy must wait even if
    // automatic read-back is exhausted and an operator needs to decide the outcome.
    await run(sql`UPDATE provisioning_operations SET state = 'UNKNOWN', attempts = 1,
                      call_started_at = now(), next_attempt_at = NULL WHERE order_id = ${order.id}`);
    expect((await ctx.container.serviceAutoDelete.runOnce(tenantA)).planned).toBe(0);
    expect(await terminates(serviceId)).toEqual([]);

    await run(sql`UPDATE provisioning_operations SET state = 'SUCCEEDED', completed_at = now()
                   WHERE order_id = ${order.id}`);
    expect((await ctx.container.serviceAutoDelete.runOnce(tenantA)).planned).toBe(1);
    expect(await terminates(serviceId)).toHaveLength(1);
    await expect(
      ctx.container.commercialActions.draft(tenantA, botActor('addon-two'), service.customerId, {
        serviceId,
        kind: 'ADD_TRAFFIC',
        addonId: addon.id,
        idempotencyKey: key('addon-two'),
      }),
    ).rejects.toMatchObject({ code: 'commerce.service_action_not_allowed' });
  });

  it('keeps an expired trial during paid renewal and while its provider result is uncertain', async () => {
    const c = ctx.container;
    await setSetting(a, 'after_time_days', 2);
    const paid = await services.findById(tenantA, await activeService(a, '960044'));
    if (paid?.productId == null) throw new Error('No paid product');
    const customer = await resolveCustomer(a, '960045');
    const config = await c.panelTrials.get(tenantA, a.owner, a.panelId);
    await c.panelTrials.update(tenantA, a.owner, a.panelId, {
      idempotencyKey: key('trial'),
      expectedRevision: config.revision,
      enabled: true,
      trafficAmount: '1',
      trafficUnit: 'GB',
      durationHours: 24,
      label: null,
    });
    const issued = await c.trials.claim(tenantA, botActor('trial'), customer, {
      panelId: a.panelId,
      idempotencyKey: key('claim'),
    });
    if (issued.outcome !== 'ISSUED') throw new Error(JSON.stringify(issued));
    const serviceId = issued.serviceId;
    await c.provisionerLoop.tick();
    await expire(serviceId, { trafficUsedUp: false });
    await age(serviceId, 3);
    await c.serviceAutoDelete.runOnce(tenantA);
    await leadElapsed();
    const actor = botActor('convert');
    const { order } = await c.commercialActions.draft(tenantA, actor, customer, {
      serviceId,
      kind: 'RENEW',
      productId: paid.productId,
      idempotencyKey: key('quote'),
    });
    await c.commercialActions.confirm(tenantA, actor, customer, {
      orderId: order.id,
      idempotencyKey: key('confirm'),
    });
    await c.wallet.adjust(tenantA, a.owner, customer, {
      idempotencyKey: key('credit'),
      direction: 'CREDIT',
      amountMinor: PRICE,
      currency: 'IRT',
      note: 'fixture',
    });
    await Promise.all([
      c.serviceAutoDelete.runOnce(tenantA),
      c.payments.settleFromWallet(tenantA, actor, customer, {
        orderId: order.id,
        idempotencyKey: key('pay'),
      }),
    ]);
    await run(sql`UPDATE provisioning_operations SET state = 'UNKNOWN', attempts = 1,
      call_started_at = now(), next_attempt_at = NULL WHERE order_id = ${order.id}`);
    expect((await c.serviceAutoDelete.runOnce(tenantA)).planned).toBe(0);
    expect(await terminates(serviceId)).toHaveLength(0);
    expect(await services.findById(tenantA, serviceId)).toMatchObject({ isTrial: true });
  });

  it('deletes through the terminate path exactly once; a failed TERMINATE is never planned again', async () => {
    await setSetting(a, 'after_time_days', 2);
    await setSetting(a, 'warn_hours', 0);
    const serviceId = await activeService(a, '960051');
    await expire(serviceId, { trafficUsedUp: false });
    await age(serviceId, 3);
    await Promise.allSettled([
      ctx.container.serviceAutoDelete.runOnce(tenantA),
      ctx.container.serviceAutoDelete.runOnce(tenantA),
    ]);
    const ops = await terminates(serviceId);
    expect(ops).toHaveLength(1);
    const [cycle] = await runsOf(serviceId);
    expect(cycle).toMatchObject({ state: 'PLANNED', operation_id: ops[0]?.['id'] });

    // The panel refused for good: the provisioner's own failure path ends it. Never re-planned.
    await run(sql`UPDATE provisioning_operations SET state = 'FAILED', next_attempt_at = NULL,
                         completed_at = now(), failure_kind = 'PROVIDER_REFUSED'
                   WHERE id = ${String(ops[0]?.['id'])}`);
    for (let i = 0; i < 3; i += 1) await ctx.container.serviceAutoDelete.runOnce(tenantA);
    expect(await terminates(serviceId)).toHaveLength(1);
    expect(await runsOf(serviceId)).toEqual([
      expect.objectContaining({ state: 'PLANNED', operation_id: ops[0]?.['id'] }),
    ]);
  });

  it('at most max_per_minute per panel; the backlog drains at that rate', async () => {
    await setSetting(a, 'after_time_days', 2);
    await setSetting(a, 'warn_hours', 0);
    await setSetting(a, 'max_per_minute', 2);
    const ids: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const id = await activeService(a, `96006${String(i)}`);
      await expire(id, { trafficUsedUp: false });
      await age(id, 3);
      ids.push(id);
    }
    const first = await ctx.container.serviceAutoDelete.runOnce(tenantA);
    expect(first.planned).toBe(2);
    const second = await ctx.container.serviceAutoDelete.runOnce(tenantA);
    expect(second.planned).toBe(0);
    expect(
      await rows(sql`SELECT 1 FROM provisioning_operations WHERE type = 'TERMINATE'`),
    ).toHaveLength(2);
    // A minute later the third goes.
    await run(sql`UPDATE service_auto_delete_runs SET planned_at = ${ago(61_000)}
                   WHERE state = 'PLANNED'`);
    const third = await ctx.container.serviceAutoDelete.runOnce(tenantA);
    expect(third.planned).toBe(1);
  });

  it('a stopped tenant is skipped', async () => {
    await setSetting(a, 'after_time_days', 2);
    await setSetting(a, 'warn_hours', 0);
    const serviceId = await activeService(a, '960071');
    await expire(serviceId, { trafficUsedUp: false });
    await age(serviceId, 3);
    await run(sql`UPDATE tenants SET status = 'STOPPED' WHERE id = ${tenantA.tenantId}`);
    try {
      const report = await ctx.container.serviceAutoDelete.runOnce(tenantA);
      expect(report).toMatchObject({ scheduled: 0, planned: 0 });
      expect(await terminates(serviceId)).toHaveLength(0);
      expect(await warnings()).toHaveLength(0);
    } finally {
      await run(sql`UPDATE tenants SET status = 'ACTIVE' WHERE id = ${tenantA.tenantId}`);
    }
  });

  it('the flag off: nothing is warned or deleted; only unknown clocks are stamped', async () => {
    await setSetting(a, 'after_time_days', 2);
    const serviceId = await activeService(a, '960081');
    await expire(serviceId, { trafficUsedUp: false });
    await age(serviceId, 3);
    // An imported row with no clock.
    const imported = await activeService(a, '960082');
    await run(
      sql`UPDATE services SET state = 'EXPIRED', state_since = NULL WHERE id = ${imported}`,
    );
    await setFlag(a, false);

    const report = await ctx.container.serviceAutoDelete.runOnce(tenantA);
    expect(report).toMatchObject({ stamped: 1, scheduled: 0, warned: 0, planned: 0 });
    expect(await warnings()).toHaveLength(0);
    expect(await runsOf(serviceId)).toHaveLength(0);
    expect(await terminates(serviceId)).toHaveLength(0);
    // The unknown clock starts NOW, never earlier: switching the flag on deletes nothing of it.
    const stamped = await serviceRow(imported);
    expect(new Date(String(stamped?.['state_since'])).getTime()).toBeGreaterThan(
      ctx.container.clock.now().getTime() - 60_000,
    );
    await setFlag(a, true);
    await setSetting(a, 'warn_hours', 0);
    await ctx.container.serviceAutoDelete.runOnce(tenantA);
    expect(await terminates(imported)).toHaveLength(0);
    expect(await terminates(serviceId)).toHaveLength(1);
  });

  it('the preview counts what the next day would delete, per cause, with the settings being edited', async () => {
    await setSetting(a, 'after_traffic_days', 30);
    const byTraffic = await activeService(a, '960091');
    const byTime = await activeService(a, '960092');
    await expire(byTraffic, { trafficUsedUp: true });
    await expire(byTime, { trafficUsedUp: false });
    await age(byTraffic, 10);
    await age(byTime, 10);
    const preview = (query: Parameters<ServiceAutoDeleteService['preview']>[2]) =>
      ctx.container.serviceAutoDelete.preview(tenantA, a.owner, query);
    // Stored: traffic 30, time off — nothing in the next day.
    expect(await preview({})).toMatchObject({ traffic: 0, time: 0, suspended: 0, total: 0 });
    // Being edited: traffic 7 and time 10 → both due; the warning's 24h is inside the window.
    expect(await preview({ afterTrafficDays: 7, afterTimeDays: 10 })).toMatchObject({
      traffic: 1,
      time: 1,
      suspended: 0,
      total: 2,
      windowHours: 24,
      enabled: true,
    });
    // A warning longer than the window pushes them out of it.
    expect(await preview({ afterTrafficDays: 7, afterTimeDays: 10, warnHours: 48 })).toMatchObject({
      total: 0,
    });
    // Eleven days of time: not yet (one day after the window).
    expect(await preview({ afterTimeDays: 12 })).toMatchObject({ time: 0 });
  });

  it('logs each deletion to the operations group with the account, the cause and the days', async () => {
    await setSetting(a, 'after_traffic_days', 3);
    await setSetting(a, 'warn_hours', 0);
    const serviceId = await activeService(a, '960101');
    await expire(serviceId, { trafficUsedUp: true });
    await age(serviceId, 4);
    await ctx.container.serviceAutoDelete.runOnce(tenantA);
    await ctx.container.provisionerLoop.tick();
    const [op] = await terminates(serviceId);
    expect(op).toMatchObject({ state: 'SUCCEEDED' });
    const queued: { templateKey: string; values: Record<string, unknown> }[] = [];
    const log = new OperationLog({
      lane: {
        queue: async (_scope: unknown, message: { templateKey: string; values: never }) => {
          queued.push({ templateKey: message.templateKey, values: message.values });
        },
      } as never,
      facts: new DrizzleOpsLogFacts(ctx.container.database.db),
      words: i18nOpsLogWords,
      clock: ctx.container.clock,
    });
    await ctx.container.uow.run(tenantA, (tx) =>
      log.operationSucceeded(tenantA, String(op?.['id']), tx),
    );
    expect(queued).toEqual([
      expect.objectContaining({
        templateKey: 'ops.log.service_auto_deleted',
        values: expect.objectContaining({ deleteCause: 'پایان حجم', deleteDays: 3 }),
      }),
    ]);
    // An operator's terminate is not an automatic deletion's log.
    const other = await activeService(a, '960102');
    await ctx.container.provisioning.requestFromOperator(tenantA, a.owner, other, 'TERMINATE', {
      idempotencyKey: key('operator-terminate'),
    });
    await ctx.container.provisionerLoop.tick();
    const [operatorOp] = await terminates(other);
    queued.length = 0;
    await ctx.container.uow.run(tenantA, (tx) =>
      log.operationSucceeded(tenantA, String(operatorOp?.['id']), tx),
    );
    expect(queued).toHaveLength(0);
  });

  /** The transfer's own two writes, as `ServiceTransferService.transfer` makes them. */
  async function transfer(serviceId: string, to: UserId, opts: { reassign: boolean }) {
    const from = (await services.findById(tenantA, serviceId))?.customerId as UserId;
    const repository = new DrizzleServiceTransferRepository(ctx.container.database.db);
    const now = ctx.container.clock.now();
    await ctx.container.uow.run(tenantA, async (tx) => {
      await repository.create(
        tenantA,
        {
          id: ctx.container.ids.uuid(),
          serviceId,
          fromCustomerId: from,
          toCustomerId: to,
          botInstanceId: BOT_A,
          idempotencyKey: key('transfer'),
          actorType: 'SYSTEM_JOB',
          actorLabel: 'test',
          correlationId: 'transfer-test',
          now,
        },
        tx,
      );
      if (opts.reassign) {
        await repository.reassign(
          tenantA,
          { serviceId, fromCustomerId: from, toCustomerId: to, now },
          tx,
        );
      } else {
        // Another path that changes the owner and leaves the clock alone.
        await tx.tx.execute(sql`UPDATE services SET customer_id = ${to} WHERE id = ${serviceId}`);
      }
    });
  }

  /** A SUSPENDED service (transferable), its clock three days back, warned under its owner. */
  async function warnedSuspended(
    telegramUserId: string,
  ): Promise<{ serviceId: string; runId: string }> {
    await setSetting(a, 'after_suspend_days', 2);
    const serviceId = await activeService(a, telegramUserId);
    await run(sql`UPDATE services SET state = 'SUSPENDED' WHERE id = ${serviceId}`);
    await age(serviceId, 3);
    await ctx.container.serviceAutoDelete.runOnce(tenantA);
    const [first] = await runsOf(serviceId);
    expect(first).toMatchObject({ state: 'SCHEDULED' });
    return { serviceId, runId: String(first?.['id']) };
  }

  it('a transfer after the warning: no deletion at the old deadline; the new owner is warned first', async () => {
    const { serviceId, runId: oldRun } = await warnedSuspended('960121');
    const clockBefore = String((await serviceRow(serviceId))?.['state_since']);
    const to = await resolveCustomer(a, '960122');
    await transfer(serviceId, to, { reassign: true });
    // The transfer cancels the scheduled run and leaves the clock alone.
    expect((await runsOf(serviceId))[0]).toMatchObject({ id: oldRun, state: 'CANCELLED' });
    expect(String((await serviceRow(serviceId))?.['state_since'])).toBe(clockBefore);
    const reader = new DrizzleNotificationSubjectReader(ctx.container.database.db);
    const now = ctx.container.clock.now();
    expect(await reader.stillHolds(tenantA, 'SERVICE_AUTO_DELETE_WARNING', oldRun, now)).toBe(
      false,
    );

    const warnedFor = async (runId: string) =>
      rows(sql`SELECT customer_id FROM customer_notifications
                WHERE kind = 'SERVICE_AUTO_DELETE_WARNING' AND subject_id = ${runId}`);
    const live = async () =>
      (await runsOf(serviceId)).filter((row) => row['state'] !== 'CANCELLED');

    // The old deadline passes: nothing is deleted; the new owner is scheduled and warned, with a
    // full warning window of their own (deadline = max(due, now + warn_hours)).
    await leadElapsed();
    const atWarning = ctx.container.clock.now().getTime();
    await ctx.container.serviceAutoDelete.runOnce(tenantA);
    expect(await terminates(serviceId)).toHaveLength(0);
    const [second] = await live();
    expect(second).toMatchObject({ state: 'SCHEDULED' });
    expect(await warnedFor(String(second?.['id']))).toEqual([{ customer_id: to }]);
    const secondDeadline = new Date(String(second?.['delete_after'])).getTime();
    expect(secondDeadline).toBeGreaterThanOrEqual(atWarning + 24 * HOUR - 1000);
    // A pass before that window ends deletes nothing.
    await ctx.container.serviceAutoDelete.runOnce(tenantA);
    expect(await terminates(serviceId)).toHaveLength(0);

    // Transferred again: the deadline is the LAST warning's plus warn_hours, never further, and
    // the clock still has not moved.
    const third = await resolveCustomer(a, '960123');
    await transfer(serviceId, third, { reassign: true });
    const atLastWarning = ctx.container.clock.now().getTime();
    await ctx.container.serviceAutoDelete.runOnce(tenantA);
    const [last] = await live();
    expect(await warnedFor(String(last?.['id']))).toEqual([{ customer_id: third }]);
    const lastDeadline = new Date(String(last?.['delete_after'])).getTime();
    expect(lastDeadline).toBeGreaterThanOrEqual(atLastWarning + 24 * HOUR - 1000);
    expect(lastDeadline).toBeLessThanOrEqual(ctx.container.clock.now().getTime() + 24 * HOUR);
    expect(String((await serviceRow(serviceId))?.['state_since'])).toBe(clockBefore);

    // Once that window has passed, the service is deleted.
    await leadElapsed();
    await ctx.container.serviceAutoDelete.runOnce(tenantA);
    expect(await terminates(serviceId)).toHaveLength(1);
  });

  it('a run scheduled under another owner neither warns nor deletes', async () => {
    const { serviceId, runId } = await warnedSuspended('960131');
    const other = await resolveCustomer(a, '960132');
    await transfer(serviceId, other, { reassign: false });
    const reader = new DrizzleNotificationSubjectReader(ctx.container.database.db);
    const now = ctx.container.clock.now();
    expect(await reader.stillHolds(tenantA, 'SERVICE_AUTO_DELETE_WARNING', runId, now)).toBe(false);
    await leadElapsed();
    await ctx.container.serviceAutoDelete.runOnce(tenantA);
    expect(await terminates(serviceId)).toHaveLength(0);
  });

  it('a paid action committing while the deletion waits on the lifecycle lock blocks it (Codex #422)', async () => {
    await setSetting(a, 'after_time_days', 2);
    const serviceId = await activeService(a, '960141');
    await expire(serviceId, { trafficUsedUp: false });
    await age(serviceId, 3);
    await ctx.container.serviceAutoDelete.runOnce(tenantA); // scheduled and warned
    await leadElapsed();
    const waiters = async () =>
      Number(
        (
          await rows(sql`SELECT count(*)::int AS n FROM pg_stat_activity
                          WHERE datname = current_database() AND wait_event_type = 'Lock'`)
        )[0]?.['n'] ?? 0,
      );
    // A settlement in flight: it holds the service's lifecycle lock, as `prepareCommercialAction`
    // does, and its paid operation commits with it.
    const settlement = new Client({ connectionString: process.env['TEST_DATABASE_URL'] });
    await settlement.connect();
    let pending: Promise<unknown> | null = null;
    try {
      await settlement.query('BEGIN');
      await settlement.query('SELECT pg_advisory_xact_lock($1, hashtext($2))', [
        SERVICE_LIFECYCLE_LOCK_CLASS,
        `${tenantA.tenantId}:${serviceId}`,
      ]);
      let done = false;
      const pass = ctx.container.serviceAutoDelete.runOnce(tenantA).finally(() => {
        done = true;
      });
      pending = pass;
      for (let i = 0; i < 200 && !done && (await waiters()) === 0; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      await settlement.query(
        `INSERT INTO provisioning_operations
         SELECT (jsonb_populate_record(NULL::provisioning_operations, to_jsonb(o) || jsonb_build_object(
                   'id', $2::text, 'operation_id', substr(md5($2::text), 1, 16), 'type', 'RENEW',
                   'state', 'PLANNED', 'attempts', 0, 'next_attempt_at', NULL, 'claimed_by', NULL,
                   'lease_until', NULL, 'call_started_at', NULL, 'completed_at', NULL,
                   'announced_at', NULL, 'failure_kind', NULL, 'failure_message', NULL,
                   'provider_reference', NULL, 'create_accepted_at', NULL,
                   'target_expires_at', now() + interval '30 days'))).*
           FROM provisioning_operations o
          WHERE o.service_id = $1 AND o.type = 'PROVISION'
          LIMIT 1`,
        [serviceId, ctx.container.ids.uuid()],
      );
      await settlement.query('COMMIT');
      const report = await pass;
      expect(report.planned).toBe(0);
      expect(await terminates(serviceId)).toHaveLength(0);
    } finally {
      // Never leave the pass waiting on this connection's lock into the next test.
      await settlement.end();
      await pending?.catch(() => undefined);
    }
  });

  it('a blocked run at the head of a panel does not starve the rest of its batch (Codex #422)', async () => {
    await setSetting(a, 'after_time_days', 2);
    await setSetting(a, 'max_per_minute', 1);
    const blocked = await activeService(a, '960151');
    const free = await activeService(a, '960152');
    for (const id of [blocked, free]) {
      await expire(id, { trafficUsedUp: false });
      await age(id, 3);
    }
    await ctx.container.serviceAutoDelete.runOnce(tenantA); // both scheduled and warned
    const service = await services.findById(tenantA, blocked);
    if (service === null) throw new Error('no service');
    // After the warning, the oldest one's customer starts a renewal: an open order.
    await ctx.container.commercialActions.draft(tenantA, botActor('renew'), service.customerId, {
      serviceId: blocked,
      kind: 'RENEW',
      idempotencyKey: key('renew'),
    });
    await leadElapsed();
    await run(sql`UPDATE service_auto_delete_runs SET delete_after = delete_after - interval '1 minute'
                   WHERE service_id = ${blocked}`);
    const report = await ctx.container.serviceAutoDelete.runOnce(tenantA);
    expect(report.planned).toBe(1);
    expect(await terminates(free)).toHaveLength(1);
    expect(await terminates(blocked)).toHaveLength(0);
  });

  // --- P0: no deletion on the strength of a warning that never reached the customer ----------

  /** A service scheduled and warned under warn_hours = 24, with its deadline already passed. */
  async function warnedPastDeadline(telegramUserId: string) {
    await setSetting(a, 'after_time_days', 2);
    await setSetting(a, 'warn_hours', 24);
    const serviceId = await activeService(a, telegramUserId);
    await expire(serviceId, { trafficUsedUp: false });
    await age(serviceId, 3);
    expect(await ctx.container.serviceAutoDelete.runOnce(tenantA)).toMatchObject({
      scheduled: 1,
      warned: 1,
      planned: 0,
    });
    const [scheduled] = await runsOf(serviceId);
    const runId = String(scheduled?.['id']);
    expect(await warnings(runId)).toHaveLength(1);
    await deadlinePassed();
    return { serviceId, runId };
  }

  it('a warning that never reached the customer holds the deletion for the owner (P0)', async () => {
    const queued = await warnedPastDeadline('960201');
    expect(await ctx.container.serviceAutoDelete.preview(tenantA, a.owner, {})).toMatchObject({
      total: 0,
      held: 1,
    });
    // Still queued (quiet hours, a backlog, Telegram unreachable): the deadline alone is not enough.
    expect((await ctx.container.serviceAutoDelete.runOnce(tenantA)).planned).toBe(0);
    expect(await terminates(queued.serviceId)).toHaveLength(0);

    for (const [index, state] of (['FAILED', 'UNCONFIRMED'] as const).entries()) {
      const held = await warnedPastDeadline(`96020${String(index + 2)}`);
      // Resolved long ago: no amount of waiting turns a refused or uncertain warning into one
      // the customer read.
      await settleWarnings(state, 10 * DAY, held.runId);
      for (let i = 0; i < 2; i += 1) await ctx.container.serviceAutoDelete.runOnce(tenantA);
      expect(await terminates(held.serviceId)).toHaveLength(0);
      // Held, not cancelled: the run stays SCHEDULED for the owner's review.
      expect(await runsOf(held.serviceId)).toEqual([
        expect.objectContaining({ state: 'SCHEDULED', operation_id: null }),
      ]);
    }
  });

  it('a delivered warning deletes only after its full grace period, counted from delivery (P0)', async () => {
    const { serviceId, runId } = await warnedPastDeadline('960211');
    // Accepted by Telegram only two hours ago — a delivery delayed past the original deadline.
    await settleWarnings('DELIVERED', 2 * HOUR, runId);
    expect((await ctx.container.serviceAutoDelete.runOnce(tenantA)).planned).toBe(0);
    expect(await terminates(serviceId)).toHaveLength(0);

    // Lowering warn_hours does not shorten a warning already given: the run's own lead (24 h)
    // still applies.
    await setSetting(a, 'warn_hours', 1);
    expect((await ctx.container.serviceAutoDelete.runOnce(tenantA)).planned).toBe(0);

    // Raising it applies at once, to a warning already delivered.
    await setSetting(a, 'warn_hours', 48);
    await run(sql`UPDATE customer_notifications SET resolved_at = ${ago(25 * HOUR)}
                   WHERE subject_id = ${runId}`);
    expect((await ctx.container.serviceAutoDelete.runOnce(tenantA)).planned).toBe(0);

    // The full grace has run since Telegram accepted it: deleted, exactly once.
    await run(sql`UPDATE customer_notifications SET resolved_at = ${ago(49 * HOUR)}
                   WHERE subject_id = ${runId}`);
    expect((await ctx.container.serviceAutoDelete.runOnce(tenantA)).planned).toBe(1);
    expect(await terminates(serviceId)).toHaveLength(1);
    await ctx.container.serviceAutoDelete.runOnce(tenantA);
    expect(await terminates(serviceId)).toHaveLength(1);
  });

  it('a warning delivered to someone else never licenses this customer’s deletion (P0)', async () => {
    const { serviceId, runId } = await warnedPastDeadline('960221');
    const other = await resolveCustomer(a, '960222');
    // The row names the run but another customer (a corrupted or foreign row): not this warning.
    await run(sql`UPDATE customer_notifications SET customer_id = ${other}
                   WHERE subject_id = ${runId}`);
    await settleWarnings('DELIVERED', 10 * DAY, runId);
    expect((await ctx.container.serviceAutoDelete.runOnce(tenantA)).planned).toBe(0);
    expect(await terminates(serviceId)).toHaveLength(0);
  });

  it('the warning gate is judged again under the locks, with warn_hours read there (P0)', async () => {
    const { serviceId, runId } = await warnedPastDeadline('960231');
    await settleWarnings('DELIVERED', 25 * HOUR, runId);
    // The race: the pass lists the run under warn_hours = 24, then the owner raises it to 48
    // before the plan. The re-read inside the deleting transaction must see the new setting.
    const real = deps();
    const racing = new ServiceAutoDeleteService({
      ...real,
      repository: Object.assign(Object.create(real.repository) as object, {
        listDeletable: async (...args: Parameters<typeof real.repository.listDeletable>) => {
          const listed = await real.repository.listDeletable(...args);
          await setSetting(a, 'warn_hours', 48);
          return listed;
        },
      }) as typeof real.repository,
    });
    const report = await racing.runOnce(tenantA);
    expect(report.planned).toBe(0);
    expect(await terminates(serviceId)).toHaveLength(0);
    expect(await runsOf(serviceId)).toEqual([expect.objectContaining({ state: 'SCHEDULED' })]);
  });

  // --- P0b: the provisioner's last check before an automatic TERMINATE ---------------------

  /**
   * A service whose automatic TERMINATE is queued (PLANNED, not yet claimed): scheduled, warned,
   * the warning accepted long enough ago, the deadline passed, and planned by the sweep.
   */
  async function queuedAutoDelete(telegramUserId: string) {
    const { serviceId, runId } = await warnedPastDeadline(telegramUserId);
    await settleWarnings('DELIVERED', (AUTO_DELETE_WARN_HOURS_MAX + 1) * HOUR, runId);
    expect((await ctx.container.serviceAutoDelete.runOnce(tenantA)).planned).toBe(1);
    const [op] = await terminates(serviceId);
    expect(op).toMatchObject({ state: 'PLANNED' });
    const username = String(
      (await rows(sql`SELECT provider_username FROM services WHERE id = ${serviceId}`))[0]?.[
        'provider_username'
      ],
    );
    expect(marzban.users.has(username)).toBe(true);
    return { serviceId, runId, operationId: String(op?.['id']), username };
  }

  const operationRow = async (operationId: string) =>
    (
      await rows(sql`SELECT state, failure_message, call_started_at FROM provisioning_operations
                      WHERE id = ${operationId}`)
    )[0];

  const heldEvents = (runId: string) =>
    rows(sql`SELECT severity, context FROM operational_events
              WHERE code = 'service.auto_delete_held'
                AND dedupe_key = ${`service.auto_delete_held:${runId}`}`);

  const deletesSent = () => marzban.requests.filter((request) => request.method === 'DELETE');

  /** Asserts the operation was abandoned for `reason`, visibly, with nothing sent to the panel. */
  async function expectHeld(
    queued: { serviceId: string; runId: string; operationId: string; username: string },
    reason: string,
    serviceState: string,
  ) {
    expect(await operationRow(queued.operationId)).toMatchObject({
      state: 'ABANDONED',
      failure_message: `automatic deletion held: ${reason}`,
      call_started_at: null,
    });
    expect(await serviceRow(queued.serviceId)).toMatchObject({ state: serviceState });
    expect(marzban.users.has(queued.username)).toBe(true);
    expect(deletesSent()).toEqual([]);
    expect(await heldEvents(queued.runId)).toEqual([
      expect.objectContaining({
        severity: 'WARN',
        context: expect.objectContaining({
          runId: queued.runId,
          serviceId: queued.serviceId,
          operationId: queued.operationId,
          reason,
        }),
      }),
    ]);
    // Abandoned, so no longer an undecided termination: the customer may renew again.
    expect(
      await rows(sql`SELECT 1 FROM provisioning_operations
                      WHERE service_id = ${queued.serviceId}
                        AND state IN ('PLANNED', 'IN_FLIGHT', 'UNKNOWN')`),
    ).toEqual([]);
  }

  it('protects generic refunds on paid original orders even after planning', async () => {
    const queued = await queuedAutoDelete('969851');
    await run(sql`INSERT INTO refunds(id,tenant_id,payment_id,customer_id,order_id,state,channel,amount,currency,reason,requested_by_admin_id)
      SELECT ${ctx.container.ids.uuid()},p.tenant_id,p.id,p.customer_id,p.order_id,'REQUESTED','EXTERNAL_MANUAL',
        p.amount,p.currency,'Refund requested',${a.owner.id} FROM payments p JOIN services s
        ON p.order_id=s.order_id AND p.tenant_id=s.tenant_id WHERE s.id=${queued.serviceId}
        AND p.business_domain='VPN' AND p.state='CONFIRMED'`);
    const page = () =>
      ctx.container.serviceAutoDelete.lifecycle(tenantA, a.owner, { filter: 'FINANCIAL' });
    expect((await page()).items).toMatchObject([{ serviceId: queued.serviceId, financial: true }]);
    await run(sql`UPDATE refunds SET state='AWAITING_EXTERNAL'
      WHERE tenant_id=${tenantA.tenantId} AND order_id=(SELECT order_id FROM services WHERE id=${queued.serviceId})`);
    expect((await page()).items).toMatchObject([{ serviceId: queued.serviceId, financial: true }]);
    await ctx.container.provisionerLoop.tick();
    await expectHeld(queued, 'BLOCKED', 'EXPIRED');
  });

  it('links history only to the termination recorded by each event', async () => {
    const queued = await queuedAutoDelete('969852');
    for (const [action, after] of [
      ['service.auto_delete.dispatch', { operationId: queued.operationId }],
      ['service.auto_delete_held', { operationId: ctx.container.ids.uuid() }],
      ['service.historical_cleanup.skipped', {}],
    ] as const) {
      await run(sql`INSERT INTO audit_logs(id, tenant_id, occurred_at, actor_type, action,
          entity_type, entity_id, after, correlation_id, source_surface, result)
        VALUES (${ctx.container.ids.uuid()}, ${tenantA.tenantId}, now(),'WEB_ADMIN',${action},'Service',
          ${queued.serviceId},${JSON.stringify(after)},'lifecycle-history','WEB','SUCCESS')`);
    }
    const history = await ctx.container.serviceAutoDelete.lifecycle(tenantA, a.owner, {
      filter: 'HISTORY',
    });
    expect(history.items.map(({ event, operation }) => ({ event, operation }))).toEqual(
      expect.arrayContaining([
        { event: 'DISPATCH', operation: 'PLANNED' },
        { event: 'HELD', operation: null },
        { event: 'SKIPPED', operation: null },
      ]),
    );
  });

  it('a queued automatic TERMINATE whose warning failed after planning is held before the panel (P0b)', async () => {
    const queued = await queuedAutoDelete('960301');
    // The same shape as a TERMINATE queued by a release without the sweep's gate.
    await run(sql`UPDATE customer_notifications SET state = 'FAILED'
                   WHERE subject_id = ${queued.runId}`);
    await ctx.container.provisionerLoop.tick();
    await expectHeld(queued, 'WARNING_NOT_DELIVERED', 'EXPIRED');
    expect((await heldEvents(queued.runId))[0]?.['context']).toMatchObject({
      warningState: 'FAILED',
    });
    // Never planned again for this cycle, and the next tick sends nothing.
    await ctx.container.serviceAutoDelete.runOnce(tenantA);
    await ctx.container.provisionerLoop.tick();
    expect(await terminates(queued.serviceId)).toHaveLength(1);
    expect(deletesSent()).toEqual([]);
  });

  it('the feature switched off after planning holds a queued TERMINATE (P0b)', async () => {
    const queued = await queuedAutoDelete('960311');
    await setFlag(a, false);
    await ctx.container.provisionerLoop.tick();
    await expectHeld(queued, 'FEATURE_OFF', 'EXPIRED');
  });

  it.each(['PLANNED', 'UNKNOWN'] as const)(
    'a paid renewal in %s holds a queued TERMINATE (P0b)',
    async (state) => {
      const queued = await queuedAutoDelete('960321');
      // A RENEW the customer paid for, queued after the deletion was planned.
      await run(sql`
      INSERT INTO provisioning_operations
      SELECT (jsonb_populate_record(NULL::provisioning_operations, to_jsonb(o) || jsonb_build_object(
                'id', ${ctx.container.ids.uuid()}::text,
                'operation_id', substr(md5(random()::text), 1, 16), 'type', 'RENEW',
                'state', ${state}::text, 'attempts', 0, 'next_attempt_at', now() + interval '1 hour',
                'claimed_by', NULL, 'lease_until', NULL, 'call_started_at', NULL,
                'completed_at', NULL, 'announced_at', NULL, 'failure_kind', NULL,
                'failure_message', NULL, 'provider_reference', NULL, 'create_accepted_at', NULL,
                'target_expires_at', now() + interval '30 days'))).*
        FROM provisioning_operations o
       WHERE o.service_id = ${queued.serviceId} AND o.type = 'PROVISION'
       LIMIT 1`);
      await ctx.container.provisionerLoop.tick();
      expect(await operationRow(queued.operationId)).toMatchObject({
        state: 'ABANDONED',
        failure_message: 'automatic deletion held: BLOCKED',
      });
      expect(deletesSent()).toEqual([]);
      expect(marzban.users.has(queued.username)).toBe(true);
    },
  );

  it('a warning setting raised after planning holds a queued TERMINATE until an operator decides (P0b)', async () => {
    const queued = await queuedAutoDelete('960331');
    await run(sql`UPDATE customer_notifications SET resolved_at = ${ago(25 * HOUR)}
                   WHERE subject_id = ${queued.runId}`);
    await setSetting(a, 'warn_hours', 48);
    await ctx.container.provisionerLoop.tick();
    await expectHeld(queued, 'GRACE_NOT_ELAPSED', 'EXPIRED');
  });

  it('the final dispatch stamp refuses a deletion disabled after the first check', async () => {
    const queued = await queuedAutoDelete('960332');
    const real = executorDeps(ctx);
    const executor = new ProvisionerService({
      ...real,
      autoDeleteGuard: {
        identifiesCycle: real.autoDeleteGuard.identifiesCycle.bind(real.autoDeleteGuard),
        hasDispatchTarget: real.autoDeleteGuard.hasDispatchTarget.bind(real.autoDeleteGuard),
        judgeExecution: async (scope, operation, tx, prepared) => {
          if (prepared !== undefined) await setFlag(a, false);
          return real.autoDeleteGuard.judgeExecution(scope, operation, tx, prepared);
        },
      },
    });
    await executor.runOnce(tenantA);
    await expectHeld(queued, 'FEATURE_OFF', 'EXPIRED');
  });

  it('a renewed cycle holds a queued TERMINATE (P0b)', async () => {
    const queued = await queuedAutoDelete('960341');
    await run(sql`UPDATE services SET state = 'ACTIVE', state_since = now(),
                                      expires_at = now() + interval '30 days'
                   WHERE id = ${queued.serviceId}`);
    await ctx.container.provisionerLoop.tick();
    await expectHeld(queued, 'CYCLE_ENDED', 'ACTIVE');
  });

  it('a queued TERMINATE that passes every check deletes exactly once, with no held event (P0b)', async () => {
    const queued = await queuedAutoDelete('960351');
    await ctx.container.provisionerLoop.tick();
    expect(await operationRow(queued.operationId)).toMatchObject({ state: 'SUCCEEDED' });
    expect(await serviceRow(queued.serviceId)).toMatchObject({ state: 'TERMINATED' });
    expect(marzban.users.has(queued.username)).toBe(false);
    expect(await heldEvents(queued.runId)).toEqual([]);
    await ctx.container.provisionerLoop.tick();
    expect(deletesSent()).toHaveLength(1);
  });

  it('a worker that died holding the claim: the released TERMINATE is judged again (P0b)', async () => {
    const queued = await queuedAutoDelete('960361');
    await run(sql`UPDATE customer_notifications SET state = 'UNCONFIRMED'
                   WHERE subject_id = ${queued.runId}`);
    // A claim that lapsed before any call: the lease sweep returns it to PLANNED, the next claim
    // runs the check again.
    await run(sql`UPDATE provisioning_operations
                     SET state = 'IN_FLIGHT', claimed_by = 'a-worker-that-died', attempts = 1,
                         lease_until = now() - interval '1 minute', call_started_at = NULL
                   WHERE id = ${queued.operationId}`);
    await ctx.container.provisionerLoop.tick();
    await ctx.container.provisionerLoop.tick();
    await expectHeld(queued, 'WARNING_NOT_DELIVERED', 'EXPIRED');
  });

  it('a legacy retry with no remaining stamp is verified before it can dispatch (P0b)', async () => {
    const queued = await queuedAutoDelete('960371');
    await run(sql`UPDATE provisioning_operations SET attempts = 1, next_attempt_at = now() - interval '1 second'
                   WHERE id = ${queued.operationId}`);
    await setFlag(a, false);
    await ctx.container.provisionerLoop.tick();
    expect(await operationRow(queued.operationId)).toMatchObject({ state: 'UNKNOWN' });
    await run(sql`UPDATE provisioning_operations SET next_attempt_at = now() - interval '1 second'
                   WHERE id = ${queued.operationId}`);
    await ctx.container.provisionerLoop.tick();
    expect(await operationRow(queued.operationId)).toMatchObject({
      state: 'UNKNOWN',
      failure_message: 'the original automatic deletion target could not be established',
    });
    expect(await serviceRow(queued.serviceId)).toMatchObject({ state: 'EXPIRED' });
    expect(deletesSent()).toEqual([]);
  });

  it('a delayed deletion remains UNKNOWN while present and settles only after absence on the stamped target', async () => {
    const queued = await queuedAutoDelete('960372');
    marzban.behaviour = 'delete-ambiguous';
    await ctx.container.provisionerLoop.tick();
    expect(await operationRow(queued.operationId)).toMatchObject({ state: 'UNKNOWN' });
    const verifyDue = async () => {
      await run(sql`UPDATE provisioning_operations SET next_attempt_at = now() - interval '1 second'
                     WHERE id = ${queued.operationId}`);
      await ctx.container.provisionerLoop.tick();
    };
    await verifyDue();
    expect(await operationRow(queued.operationId)).toMatchObject({
      state: 'UNKNOWN',
      failure_message: 'the account is present; deletion remains uncertain',
    });
    expect(await executorDeps(ctx).operations.terminationUndecided(tenantA, queued.serviceId)).toBe(
      true,
    );
    expect(await serviceRow(queued.serviceId)).toMatchObject({ state: 'EXPIRED' });
    marzban.forget(queued.username);
    await verifyDue();
    expect(await operationRow(queued.operationId)).toMatchObject({ state: 'SUCCEEDED' });
    expect(await serviceRow(queued.serviceId)).toMatchObject({ state: 'TERMINATED' });
    expect(deletesSent()).toHaveLength(1);
  });

  it('a changed panel configuration cannot settle a stamped deletion, even if the account is absent', async () => {
    const queued = await queuedAutoDelete('960379');
    marzban.behaviour = 'delete-ambiguous';
    await ctx.container.provisionerLoop.tick();
    expect(await operationRow(queued.operationId)).toMatchObject({ state: 'UNKNOWN' });
    marzban.forget(queued.username);
    await run(sql`UPDATE panels SET updated_at = clock_timestamp() + interval '1 second'
                   WHERE id = (SELECT panel_id FROM services WHERE id = ${queued.serviceId})`);
    await run(sql`UPDATE provisioning_operations SET next_attempt_at = now() - interval '1 second'
                   WHERE id = ${queued.operationId}`);
    await ctx.container.provisionerLoop.tick();
    expect(await operationRow(queued.operationId)).toMatchObject({
      state: 'UNKNOWN',
      failure_message: 'the original automatic deletion target could not be established',
    });
    expect(await serviceRow(queued.serviceId)).toMatchObject({ state: 'EXPIRED' });
    expect(deletesSent()).toHaveLength(1);
  });

  it('a RickPanel absence response does not settle an automatic deletion', async () => {
    const queued = await queuedAutoDelete('960380');
    await run(sql`UPDATE panels SET provider_type = 'rickpanel', activation = '{}'::jsonb, updated_at = clock_timestamp()
                   WHERE id = (SELECT panel_id FROM services WHERE id = ${queued.serviceId})`);
    // Marzban provides a reproducible dropped DELETE and 404 for the recovery branch.
    const real = executorDeps(ctx);
    const executor = new ProvisionerService({ ...real, adapters: () => real.adapters('marzban') });
    marzban.behaviour = 'delete-ambiguous';
    await executor.runOnce(tenantA);
    expect(await operationRow(queued.operationId)).toMatchObject({ state: 'UNKNOWN' });
    marzban.forget(queued.username);
    await run(sql`UPDATE provisioning_operations SET next_attempt_at = now() - interval '1 second'
                   WHERE id = ${queued.operationId}`);
    await executor.runOnce(tenantA);
    expect(await operationRow(queued.operationId)).toMatchObject({
      state: 'UNKNOWN',
      failure_message: 'RickPanel cannot distinguish absence from changed account ownership',
    });
    expect(await serviceRow(queued.serviceId)).toMatchObject({ state: 'EXPIRED' });
    expect(deletesSent()).toHaveLength(1);
  });

  it('the reaper leaves a stamped deletion alone while a different session owns dispatch', async () => {
    const queued = await queuedAutoDelete('960375');
    const lock = new PgAutoDeleteDispatchLock(testAppDatabaseUrl());
    const lease = await lock.tryAcquire(tenantA, queued.operationId);
    if (lease === null) throw new Error('test dispatch lock was unavailable');
    try {
      await run(sql`UPDATE provisioning_operations SET state = 'IN_FLIGHT',
                         claimed_by = 'first-worker', attempts = 1,
                         lease_until = now() - interval '1 minute', call_started_at = now() - interval '2 minutes'
                     WHERE id = ${queued.operationId}`);
      await ctx.container.provisionerLoop.tick();
      expect(await operationRow(queued.operationId)).toMatchObject({ state: 'IN_FLIGHT' });
    } finally {
      await lease.release();
    }
    await ctx.container.provisionerLoop.tick();
    expect(await operationRow(queued.operationId)).toMatchObject({ state: 'UNKNOWN' });
    expect(deletesSent()).toEqual([]);
  });

  it('holds a legacy automatic termination with a missing run link even if enabled (P0b)', async () => {
    const queued = await queuedAutoDelete('960373');
    await run(sql`DELETE FROM service_auto_delete_runs WHERE id = ${queued.runId}`);
    await ctx.container.provisionerLoop.tick();
    expect(await operationRow(queued.operationId)).toMatchObject({
      state: 'ABANDONED',
      failure_message: 'automatic deletion held: INVALID_PROVENANCE',
    });
    expect(deletesSent()).toEqual([]);
  });

  it('retains the explicit no-warning policy when its scheduling outbox is gone', async () => {
    await setSetting(a, 'after_time_days', 2);
    await setSetting(a, 'warn_hours', 0);
    const serviceId = await activeService(a, '960377');
    await expire(serviceId, { trafficUsedUp: false });
    await age(serviceId, 3);
    const real = deps();
    const schedulingOnly = new ServiceAutoDeleteService({
      ...real,
      repository: Object.assign(Object.create(real.repository) as typeof real.repository, {
        listDeletable: async () => [],
      }),
    });
    expect(await schedulingOnly.runOnce(tenantA)).toMatchObject({ scheduled: 1, warned: 0 });
    await run(sql`DELETE FROM outbox_messages WHERE event_type = 'ServiceAutoDeleteScheduled'
                  AND aggregate_id = ${serviceId}`);
    expect((await ctx.container.serviceAutoDelete.runOnce(tenantA)).planned).toBe(1);
    await ctx.container.provisionerLoop.tick();
    expect(await serviceRow(serviceId)).toMatchObject({ state: 'TERMINATED' });
    expect(deletesSent()).toHaveLength(1);
  });

  it.each(['scheduled', 'planned'] as const)(
    'holds a %s no-warning run after warning becomes mandatory',
    async (stage) => {
      await setSetting(a, 'after_time_days', 2);
      await setSetting(a, 'warn_hours', 0);
      const serviceId = await activeService(a, '960378');
      await expire(serviceId, { trafficUsedUp: false });
      await age(serviceId, 3);
      const real = deps();
      const sweeper =
        stage === 'planned'
          ? ctx.container.serviceAutoDelete
          : new ServiceAutoDeleteService({
              ...real,
              repository: Object.assign(Object.create(real.repository) as typeof real.repository, {
                listDeletable: async () => [],
              }),
            });
      expect(await sweeper.runOnce(tenantA)).toMatchObject({
        scheduled: 1,
        warned: 0,
        planned: stage === 'planned' ? 1 : 0,
      });
      await setSetting(a, 'warn_hours', 24);
      expect((await ctx.container.serviceAutoDelete.runOnce(tenantA)).planned).toBe(0);
      if (stage === 'planned') {
        const [op] = await terminates(serviceId);
        await ctx.container.provisionerLoop.tick();
        expect(await operationRow(String(op?.['id']))).toMatchObject({
          state: 'ABANDONED',
          failure_message: 'automatic deletion held: WARNING_NOT_DELIVERED',
          call_started_at: null,
        });
      } else {
        expect(await terminates(serviceId)).toHaveLength(0);
      }
      expect(await serviceRow(serviceId)).toMatchObject({ state: 'EXPIRED' });
      expect(deletesSent()).toEqual([]);
    },
  );

  it('a missing warning timestamp cannot convert an already warned run into a no-warning run', async () => {
    const queued = await queuedAutoDelete('960376');
    await run(sql`UPDATE service_auto_delete_runs SET warned_at = NULL WHERE id = ${queued.runId}`);
    await ctx.container.provisionerLoop.tick();
    await expectHeld(queued, 'INVALID_PROVENANCE', 'EXPIRED');
  });

  it('holds a queued termination when the current expiry policy is disabled (P0b)', async () => {
    const queued = await queuedAutoDelete('960374');
    await setSetting(a, 'after_time_days', 0);
    await ctx.container.provisionerLoop.tick();
    await expectHeld(queued, 'RETENTION_NOT_ELAPSED', 'EXPIRED');
  });

  it('an operator’s own TERMINATE is never judged by the automatic deletion’s check (P0b)', async () => {
    await setFlag(a, false);
    const serviceId = await activeService(a, '960381');
    await ctx.container.provisioning.requestFromOperator(tenantA, a.owner, serviceId, 'TERMINATE', {
      idempotencyKey: key('operator-terminate'),
    });
    await ctx.container.provisionerLoop.tick();
    expect(await serviceRow(serviceId)).toMatchObject({ state: 'TERMINATED' });
    expect(
      await rows(sql`SELECT 1 FROM operational_events WHERE code = 'service.auto_delete_held'`),
    ).toEqual([]);
  });

  it('the check never reads another tenant’s run (P0b)', async () => {
    const queued = await queuedAutoDelete('960391');
    const operations = new DrizzleOperationRepository(ctx.applicationDatabase.db);
    const operation = await ctx.container.uow.run(tenantA, (tx) =>
      operations.findById(tenantA, queued.operationId, tx),
    );
    if (operation === null) throw new Error('test automatic operation missing');
    const verdict = await ctx.container.uow.run(tenantB, (tx) =>
      ctx.container.serviceAutoDelete.judgeExecution(tenantB, operation, tx),
    );
    expect(verdict).toEqual({ kind: 'NOT_AUTO_DELETE' });
    const own = await ctx.container.uow.run(tenantA, (tx) =>
      ctx.container.serviceAutoDelete.judgeExecution(tenantA, operation, tx),
    );
    expect(own).toEqual({ kind: 'PROCEED', runId: queued.runId });
  });

  it('RLS: one tenant’s pass and its rows never reach another tenant', async () => {
    const inA = await activeService(a, '960111');
    // Build both installations' active services through the real loopback fake.
    // Only the current installation may dial it. Restore A before testing either pass.
    let b: TenantFixture;
    let inB: string;
    ctx.container.setInstallationTenant(tenantB.tenantId);
    try {
      b = await tenantFixture(tenantB, SEED_IDS.categoryB, BOT_B, 'b');
      await setFlag(b, true);
      inB = await activeService(b, '960112');
    } finally {
      ctx.container.setInstallationTenant(tenantA.tenantId);
    }
    for (const t of [a, b]) {
      await setSetting(t, 'after_time_days', 2);
      await setSetting(t, 'warn_hours', 24);
    }
    for (const id of [inA, inB]) {
      await expire(id, { trafficUsedUp: false });
      await age(id, 3);
    }
    // Tenant A's pass schedules only A's service.
    await ctx.container.serviceAutoDelete.runOnce(tenantA);
    expect(await runsOf(inA)).toHaveLength(1);
    expect(await runsOf(inB)).toHaveLength(0);
    await ctx.container.serviceAutoDelete.runOnce(tenantB);
    expect(await runsOf(inB)).toHaveLength(1);

    // As nexa_app, bound to A: a query with NO tenant predicate sees A's cycle only.
    const app: DatabaseHandle = createDatabase(testAppDatabaseUrl(), 1);
    try {
      expect(await app.scopeEnforcement()).toBe('enforcing');
      const seen = await withDatabaseScope(
        tenantA,
        async () =>
          (await app.db.execute(sql`SELECT service_id FROM service_auto_delete_runs`)).rows,
      );
      expect(seen).toEqual([{ service_id: inA }]);
      const services = await withDatabaseScope(
        tenantA,
        async () =>
          (
            await app.db.execute(
              sql`SELECT id FROM services WHERE state_since IS NOT NULL AND id = ${inB}`,
            )
          ).rows,
      );
      expect(services).toEqual([]);
    } finally {
      await app.close();
    }
  });
});
