import { sql, type SQL } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  API_PREFIX,
  AUTH_ROUTES,
  BROADCAST_LARGE_AUDIENCE,
  BROADCAST_LEASE_MS,
  BROADCAST_RETRY_FLOOR_MS,
  BROADCAST_SENDS_PER_SECOND,
  CUSTOMER_NOTIFICATION_SWEEP_LIMIT,
  SESSION_COOKIE_NAME,
  TELEGRAM_SECRET_TOKEN_HEADER,
  money,
  type ActorContext,
  type Clock,
  type TenantContext,
  type UserId,
  type BotInstanceId,
} from '@nexa/contracts';
import { BroadcastDispatcher } from '../../apps/api/src/modules/commerce/broadcasts/application/broadcast-dispatcher';
import { BROADCAST_INTERVAL_MS } from '../../apps/api/src/modules/commerce/broadcasts/application/broadcast-loop';
import type {
  BroadcastDeliverRequest,
  BroadcastPinResult,
  BroadcastRenderRequest,
  BroadcastRenderResult,
  BroadcastSendResult,
  BroadcastTransport,
} from '../../apps/api/src/modules/commerce/broadcasts/application/ports';
import {
  claimDueQuery,
  dueBotsQuery,
  DrizzleBroadcastRepository,
} from '../../apps/api/src/modules/commerce/broadcasts/infrastructure/drizzle-broadcast.repository';
import { DrizzleRecipientFactsReader } from '../../apps/api/src/modules/commerce/broadcasts/infrastructure/drizzle-recipient-facts.reader';
import {
  adminActorFor,
  createAdmin,
  createApiApp,
  testConfig,
  createTestContext,
  SEED_IDS,
  tenantA,
  tenantB,
  type TestContext,
} from './harness';
import { AudienceFixtures } from './audience-fixtures';
import { CustomerNotificationService } from '../../apps/api/src/modules/commerce/messaging/application/customer-notification.service';
import { DrizzleCustomerNotificationRepository } from '../../apps/api/src/modules/commerce/messaging/infrastructure/drizzle-customer-notification.repository';

/**
 * FIX-13 (batch 2026-10-10): the broadcast dispatcher's discovery and claim, rewritten to be
 * driven from SENDING broadcasts, against the pre-rewrite queries as the specification of
 * WHICH rows and in WHAT order; their plans at a volume where a paused broadcast sorting
 * ahead used to be walked row by row; and the lane's throughput against a fake Telegram that
 * enforces the per-bot limit and answers 429 with `retry_after` past it. No real Telegram
 * request is made anywhere in this file.
 */

/** Only moves when the test says so: pacing windows, leases and holds are decided here. */
class StoppedClock implements Clock {
  private at = Date.now() + 5_000;
  now(): Date {
    return new Date(this.at);
  }
  advance(ms: number): void {
    this.at += ms;
  }
}

interface TelegramRequest {
  readonly chatId: string;
  readonly bot: string;
  readonly at: number;
  readonly answer: 'SENT' | 'RATE_LIMITED';
  /** Asked while a 429's `retry_after` this fake had answered was still running. */
  readonly duringHold: boolean;
}

/**
 * Telegram, as far as flood control goes: at most `perSecond` accepted messages per bot in any
 * rolling second — counting what OTHER lanes on the same token sent (`otherLane`) — and a 429
 * with `retry_after` past it, during which every request for that bot is refused again.
 */
class RateLimitedTelegram implements BroadcastTransport {
  readonly requests: TelegramRequest[] = [];
  private readonly accepted = new Map<string, number[]>();
  private readonly holds = new Map<string, number>();
  crashOn: string | null = null;

  constructor(
    private readonly clock: StoppedClock,
    private readonly perSecond: number,
    private readonly retryAfterMs: number,
  ) {}

  /** Another lane (notifications, a reply) spends the same bot token's budget now. */
  otherLane(bot: string, count: number): void {
    const times = this.accepted.get(bot) ?? [];
    for (let index = 0; index < count; index += 1) times.push(this.clock.now().getTime());
    this.accepted.set(bot, times);
  }

  /** The most messages this bot had accepted inside any rolling second. */
  peakPerSecond(bot: string): number {
    const times = [...(this.accepted.get(bot) ?? [])].sort((a, b) => a - b);
    let peak = 0;
    let start = 0;
    for (let end = 0; end < times.length; end += 1) {
      while ((times[end] as number) - (times[start] as number) >= 1000) start += 1;
      peak = Math.max(peak, end - start + 1);
    }
    return peak;
  }

  sent(): TelegramRequest[] {
    return this.requests.filter((request) => request.answer === 'SENT');
  }

  async render(_scope: unknown, request: BroadcastRenderRequest): Promise<BroadcastRenderResult> {
    return {
      ok: true,
      rendered: {
        contentKind: request.contentKind,
        text: request.body,
        buttons: request.buttons,
        source: request.source,
      },
    };
  }

  async pin(): Promise<BroadcastPinResult> {
    return { outcome: 'PINNED' };
  }

  async deliver(_scope: unknown, request: BroadcastDeliverRequest): Promise<BroadcastSendResult> {
    const at = this.clock.now().getTime();
    const bot = request.botInstanceId;
    const holdUntil = this.holds.get(bot) ?? 0;
    const record = (answer: TelegramRequest['answer'], duringHold: boolean) =>
      this.requests.push({ chatId: request.chatId, bot, at, answer, duringHold });
    if (at < holdUntil) {
      record('RATE_LIMITED', true);
      return { outcome: 'RATE_LIMITED', retryAfterMs: holdUntil - at };
    }
    const times = this.accepted.get(bot) ?? [];
    if (times.filter((time) => time > at - 1000).length >= this.perSecond) {
      this.holds.set(bot, at + this.retryAfterMs);
      record('RATE_LIMITED', false);
      return { outcome: 'RATE_LIMITED', retryAfterMs: this.retryAfterMs };
    }
    times.push(at);
    this.accepted.set(bot, times);
    record('SENT', false);
    // Telegram took it; the worker "dies" before the answer is recorded.
    if (this.crashOn === request.chatId) throw new Error('worker died mid-send');
    return { outcome: 'SENT', messageId: this.requests.length };
  }
}

describe('broadcast claim and discovery, driven from SENDING broadcasts (FIX-13)', () => {
  let ctx: TestContext;
  let owner: ActorContext;
  let ownerB: ActorContext;
  let clock: StoppedClock;
  let key = 0;

  beforeAll(async () => {
    ctx = await createTestContext();
  }, 120_000);

  afterAll(async () => {
    await ctx?.close();
  });

  beforeEach(async () => {
    await ctx.reset();
    owner = adminActorFor(
      await createAdmin(ctx.container, tenantA, {
        username: 'owner-fx13',
        password: 'synthetic-broadcast-test-password',
        roleKeys: ['owner'],
      }),
    );
    ownerB = adminActorFor(
      await createAdmin(ctx.container, tenantB, { username: 'owner-fx13b', roleKeys: ['owner'] }),
    );
    clock = new StoppedClock();
  });

  const idem = () => `fx13-${(key += 1)}-${Date.now()}`;
  const db = () => ctx.container.database.db;
  const repository = () => new DrizzleBroadcastRepository(db());

  function dispatcherWith(
    transport: BroadcastTransport,
    repo: DrizzleBroadcastRepository = repository(),
  ): BroadcastDispatcher {
    return new BroadcastDispatcher({
      repository: repo,
      transport,
      facts: new DrizzleRecipientFactsReader(db(), async () => 'IRT'),
      outbox: ctx.container.outbox,
      uow: ctx.container.uow,
      clock,
      ids: ctx.container.ids,
      scopeIsActive: async () => true,
      logger: { info: () => undefined, error: () => undefined },
    });
  }

  /** `count` customers of one bot in one statement: chat ids `${prefix}000000`, `…01`, …. */
  async function customers(
    tenant: string,
    bot: string,
    prefix: number,
    count: number,
  ): Promise<void> {
    await db().execute(sql`
      INSERT INTO customers (id, tenant_id, telegram_user_id, status, first_bot_instance_id,
                             first_seen_at, created_at)
      SELECT gen_random_uuid(), ${tenant}::uuid,
             ${String(prefix)} || lpad(g::text, 6, '0'), 'ACTIVE', ${bot}::uuid,
             '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z'
        FROM generate_series(0, ${count - 1}) g`);
  }

  async function launch(scope: TenantContext, actor: ActorContext): Promise<string> {
    const broadcasts = ctx.container.broadcasts;
    const draft = await broadcasts.create(scope, actor, {
      idempotencyKey: idem(),
      title: 'FIX-13',
      contentKind: 'TEXT',
      body: 'hello',
      buttons: [],
      audience: { version: 1 },
    });
    const preview = await broadcasts.preview(scope, actor, draft.id);
    const input = {
      idempotencyKey: idem(),
      mode: 'NOW' as const,
      scheduledAt: null,
      expectedVersion: draft.version,
      expectedDefinitionHash: preview.definitionHash,
      expectedRecipients: preview.customers,
      expectedFingerprint: preview.fingerprint,
      typedCount: preview.customers >= BROADCAST_LARGE_AUDIENCE ? preview.customers : null,
    };
    const launched = await broadcasts.launch(scope, actor, draft.id, input);
    if (launched.state === 'PREPARING') {
      while (true) {
        const batch = await ctx.container.uow.run(scope, (tx) =>
          repository().prepareNextBatch(scope, clock.now(), tx),
        );
        if (batch?.to === 'SENDING') break;
        expect(batch).not.toBeNull();
        expect(batch?.to).toBeUndefined();
      }
    } else {
      expect(launched.state).toBe('SENDING');
    }
    return launched.id;
  }

  it(
    'prepares 200,000 confirmed members in bounded restartable transactions',
    () => benchmarkPreparation(false),
    240_000,
  );

  it(
    'recovers 200,000 materialized recipients before freshly confirmed preparation',
    () => benchmarkPreparation(true),
    240_000,
  );

  async function benchmarkPreparation(recover: boolean) {
    await customers(SEED_IDS.tenantA, SEED_IDS.botA1, 69, 200_000);
    const idleNotifications = recover ? null : await notificationLatencySample();
    const broadcasts = ctx.container.broadcasts;
    const draft = await broadcasts.create(tenantA, owner, {
      idempotencyKey: idem(),
      title: 'Large synthetic audience',
      contentKind: 'TEXT',
      body: 'hello',
      buttons: [],
      audience: { version: 1 },
    });
    const preview = await broadcasts.preview(tenantA, owner, draft.id);
    expect(preview.customers).toBe(200_000);
    const input = {
      idempotencyKey: idem(),
      mode: 'SCHEDULE' as const,
      scheduledAt: new Date(clock.now().getTime() + 3_600_000),
      expectedVersion: draft.version,
      expectedDefinitionHash: preview.definitionHash,
      expectedRecipients: preview.customers,
      expectedFingerprint: preview.fingerprint,
      typedCount: preview.customers,
    };
    const started = performance.now();
    const [launch, replay] = await Promise.all([
      broadcasts.launch(tenantA, owner, draft.id, input),
      broadcasts.launch(tenantA, owner, draft.id, input),
    ]);
    const launchMs = performance.now() - started;
    expect(launch.state).toBe('PREPARING');
    expect(replay.id).toBe(launch.id);
    const [staging] = (
      await db().execute<{ batches: number; max_size: number }>(sql`
      SELECT count(*)::int AS batches, max(jsonb_array_length(destinations)) AS max_size
        FROM broadcast_preparation_chunks
       WHERE tenant_id = ${tenantA.tenantId}::uuid AND broadcast_id = ${draft.id}::uuid
    `)
    ).rows;
    expect(staging).toEqual({ batches: 200, max_size: 1000 });

    const facts = async () =>
      (
        await db().execute<{
          count: number;
          fingerprint: string;
          newcomer: boolean;
        }>(sql`
    SELECT count(*)::int AS count,
           md5(coalesce(string_agg(customer_id::text, ',' ORDER BY customer_id), '')) AS fingerprint,
           coalesce(bool_or(chat_id = '68000000'), false) AS newcomer
      FROM broadcast_recipients WHERE broadcast_id = ${draft.id}::uuid
  `)
      ).rows[0];

    const webhookSecret = 'synthetic-broadcast-benchmark-secret';
    const api = await createApiApp(
      testConfig({
        TELEGRAM_WEBHOOK_ENABLED: 'true',
        TELEGRAM_WEBHOOK_SECRET: webhookSecret,
      }),
    );
    const server = api.app.getHttpAdapter().getInstance();
    const session = await server.inject({
      method: 'POST',
      url: `${API_PREFIX}${AUTH_ROUTES.login}`,
      headers: { origin: 'https://admin.example.test' },
      payload: { username: 'owner-fx13', password: 'synthetic-broadcast-test-password' },
    });
    const cookie = new RegExp(`${SESSION_COOKIE_NAME}=([^;]+)`).exec(
      String(session.headers['set-cookie'] ?? ''),
    )?.[0];
    if (cookie === undefined) {
      await api.close();
      throw new Error(`Fixture login returned HTTP ${session.statusCode}`);
    }
    let updateId = 0;
    const durations: number[] = [];
    const traffic: number[] = [];
    const cleanupDurations: number[] = [];
    let finalPreview = preview;
    let trafficStart = 0;
    let finished = false;
    const concurrentActivity = async () => {
      await customers(SEED_IDS.tenantA, SEED_IDS.botA1, 68, 1);
      const newcomer = (
        await db().execute<{ id: string }>(sql`
      SELECT id FROM customers WHERE tenant_id = ${SEED_IDS.tenantA} AND telegram_user_id = '68000000'
    `)
      ).rows[0];
      if (newcomer === undefined) throw new Error('Missing synthetic customer');
      while (!finished) {
        const at = performance.now();
        const [ready, webhook] = await Promise.all([
          server.inject({
            method: 'GET',
            url: `${API_PREFIX}/users?limit=1`,
            headers: { cookie },
          }),
          server.inject({
            method: 'POST',
            url: `/telegram/webhook/${SEED_IDS.botA1}`,
            headers: { [TELEGRAM_SECRET_TOKEN_HEADER]: webhookSecret },
            payload: { update_id: ++updateId },
          }),
          broadcasts.get(tenantB, ownerB, draft.id).catch((error: unknown) => {
            expect(error).toMatchObject({ code: 'broadcast.not_found' });
          }),
          db().execute(
            sql`UPDATE customers SET last_seen_at = now() WHERE id = ${newcomer.id}::uuid`,
          ),
        ]);
        expect(ready.statusCode).toBe(200);
        expect(webhook.statusCode).toBe(201);
        traffic.push(performance.now() - at);
      }
    };
    let trafficFailure: unknown;
    const activity = concurrentActivity().catch((error: unknown) => {
      trafficFailure = error;
    });
    const notificationLoad = notificationLatencySample().then(
      (sample) => ({ sample }),
      (error: unknown) => ({ error }),
    );
    try {
      // A fresh worker/repository resumes the durable chunks on the next transaction.
      for (let batch = 0; batch <= 200; batch += 1) {
        if (recover && batch === 200) {
          // Corrupt the expected fingerprint only after all 200k recipients are staged.
          await db().execute(sql`UPDATE broadcasts SET audience_fingerprint = repeat('0', 32)
          WHERE id = ${draft.id}::uuid`);
        }
        const at = performance.now();
        const result = await ctx.container.uow.run(tenantA, (tx) =>
          repository().prepareNextBatch(tenantA, clock.now(), tx),
        );
        durations.push(performance.now() - at);
        expect(result?.to).toBe(
          batch === 200 ? (recover ? 'PREPARATION_FAILED' : 'SCHEDULED') : undefined,
        );
        if (batch === 0) {
          expect((await facts())?.count).toBe(1000);
          expect((await broadcasts.get(tenantA, owner, draft.id)).state).toBe('PREPARING');
        }
      }
      if (recover) {
        expect((await facts())?.count).toBe(200_000);
        await expect(broadcasts.preview(tenantA, owner, draft.id)).rejects.toMatchObject({
          code: 'audience.changed',
        });
        expect(await repository().botsWithWork(tenantA, clock.now())).toEqual([]);
        trafficStart = traffic.length;
        for (let batch = 0; batch <= 200; batch += 1) {
          const at = performance.now();
          await ctx.container.uow.run(tenantA, (tx) =>
            repository().prepareNextBatch(tenantA, clock.now(), tx),
          );
          cleanupDurations.push(performance.now() - at);
          if (batch === 0) expect((await facts())?.count).toBe(199_000);
        }
        expect((await facts())?.count).toBe(0);
        const cleared = await broadcasts.get(tenantA, owner, draft.id);
        expect(cleared).toMatchObject({ preparationCleanup: false, preparationRetained: false });
        finalPreview = await broadcasts.preview(tenantA, owner, draft.id);
        const confirmed = await broadcasts.launch(tenantA, owner, draft.id, {
          ...input,
          idempotencyKey: idem(),
          expectedVersion: cleared.version,
          expectedRecipients: finalPreview.customers,
          expectedFingerprint: finalPreview.fingerprint,
          typedCount: finalPreview.customers,
        });
        expect(confirmed.state).toBe('PREPARING');
        for (let batch = 0; batch <= 201; batch += 1) {
          const result = await ctx.container.uow.run(tenantA, (tx) =>
            repository().prepareNextBatch(tenantA, clock.now(), tx),
          );
          expect(result?.to).toBe(batch === 201 ? 'SCHEDULED' : undefined);
        }
      }
    } finally {
      finished = true;
      try {
        await activity;
      } finally {
        await api.close();
      }
    }
    expect(await facts()).toEqual({
      count: finalPreview.customers,
      fingerprint: finalPreview.fingerprint,
      newcomer: recover,
    });
    if (trafficFailure !== undefined) throw trafficFailure;
    const notificationsUnderLoad = await notificationLoad;
    if ('error' in notificationsUnderLoad) throw notificationsUnderLoad.error;
    expect(traffic.length).toBeGreaterThan(0);
    let activeCampaign = null;
    if (!recover) {
      clock.advance(3_600_000);
      const telegram = new RateLimitedTelegram(clock, 30, 7_000);
      const sampledDispatch = async () => {
        const dispatcher = dispatcherWith(telegram);
        const reports = [];
        for (let second = 0; second < 4; second += 1) {
          clock.advance(1_000);
          reports.push(await dispatcher.pass(tenantA));
          await new Promise((resolve) => setTimeout(resolve, 200));
        }
        return reports;
      };
      const [notifications, dispatch] = await Promise.allSettled([
        notificationLatencySample({
          count: 30 - BROADCAST_SENDS_PER_SECOND,
          onSend: () => telegram.otherLane(SEED_IDS.botA1, 1),
        }),
        sampledDispatch(),
      ]);
      if (notifications.status === 'rejected') throw notifications.reason;
      if (dispatch.status === 'rejected') throw dispatch.reason;
      expect(dispatch.value[0]?.started).toBe(1);
      expect(dispatch.value.map(({ sent }) => sent)).toEqual(
        Array.from({ length: 4 }, () => BROADCAST_SENDS_PER_SECOND),
      );
      expect(new Set(telegram.sent().map(({ chatId }) => chatId)).size).toBe(
        telegram.sent().length,
      );
      expect(telegram.peakPerSecond(SEED_IDS.botA1)).toBeLessThanOrEqual(30);
      activeCampaign = { sent: telegram.sent().length, notifications: notifications.value };
    }
    // Measure wall time separately from the transaction-size invariant so host
    // scheduling and storage delays stay visible in the report.
    process.stdout.write(
      `broadcast preparation benchmark ${JSON.stringify({
        recipients: preview.customers,
        recover,
        cleanupMs: Math.round(cleanupDurations.reduce((sum, duration) => sum + duration, 0)),
        maxCleanupBatchMs: Math.round(Math.max(0, ...cleanupDurations)),
        cleanupTrafficSamples: recover ? traffic.length - trafficStart : 0,
        launchMs: Math.round(launchMs),
        prepMs: Math.round(durations.reduce((sum, duration) => sum + duration, 0)),
        maxBatchMs: Math.round(Math.max(...durations.slice(0, -1))),
        verificationMs: Math.round(durations.at(-1) ?? 0),
        maxConcurrentMs: Math.round(Math.max(...traffic)),
        concurrentSamples: traffic.length,
        idleNotifications,
        concurrentNotifications: notificationsUnderLoad.sample,
        activeCampaign,
        nodePeakRssKiB: process.resourceUsage().maxRSS,
      })}\n`,
    );
  }

  async function notificationLatencySample({
    count = 20,
    onSend,
  }: {
    readonly count?: number;
    readonly onSend?: () => void;
  } = {}) {
    const seed = await db().execute<{ id: UserId }>(sql`
      SELECT id FROM customers WHERE tenant_id = ${tenantA.tenantId}::uuid
        AND telegram_user_id = '69000000'
    `);
    const customer = seed.rows[0];
    if (customer === undefined) throw new Error('Missing notification benchmark customer');
    const notices = new DrizzleCustomerNotificationRepository(db());
    const durations: number[] = [];
    const queueWait: number[] = [];
    const lane = new CustomerNotificationService({
      notifications: notices,
      contacts: { contactFor: async () => ({ kind: 'CONTACT', contact: { chatId: '69000000' } }) },
      subjects: { stillHolds: async () => true },
      orderEnds: {
        screenFor: async () => ({
          state: 'EXPIRED',
          screen: {
            values: { productName: 'Fixture', total: money(100_000n, 'IRT') },
            reorder: { kind: 'CATALOGUE' },
          },
        }),
      },
      messenger: {
        send: async () => {
          await new Promise((resolve) => setTimeout(resolve, 120));
          onSend?.();
          return { outcome: 'DELIVERED' };
        },
        acknowledge: async () => undefined,
        sendFile: async () => ({ outcome: 'REFUSED' }),
      },
      reminderSnapshots: { snapshotOf: async () => null },
      refundFigures: { refundedForOrder: async () => null },
      paymentCredits: { creditedForPayment: async () => null },
      rejectionReasons: { rejectionReasonFor: async () => null },
      uow: ctx.container.uow,
      clock: ctx.container.clock,
      scopeIsActive: async () => true,
      logger: {
        info: (entry, message) => {
          if (
            message === 'customer notification latency' &&
            typeof entry.totalMs === 'number' &&
            typeof entry.queuedMs === 'number'
          ) {
            durations.push(entry.totalMs);
            queueWait.push(entry.queuedMs);
          }
        },
        error: () => undefined,
      },
    });
    await ctx.container.uow.run(tenantA, async (tx) => {
      for (let index = 0; index < count; index += 1) {
        await notices.enqueue(
          tenantA,
          {
            id: ctx.container.ids.uuid(),
            customerId: customer.id,
            botInstanceId: SEED_IDS.botA1 as BotInstanceId,
            kind: 'ORDER_EXPIRED',
            subjectId: ctx.container.ids.uuid(),
          },
          ctx.container.clock.now(),
          tx,
        );
      }
    });
    await lane.deliverDue(tenantA, CUSTOMER_NOTIFICATION_SWEEP_LIMIT);
    expect(durations).toHaveLength(count);
    const percentiles = (values: number[]) => {
      const sorted = [...values].sort((a, b) => a - b);
      const at = (p: number) => sorted[Math.ceil(sorted.length * p) - 1];
      return { p50: at(0.5), p95: at(0.95), p99: at(0.99) };
    };
    return {
      samples: durations.length,
      elapsedMs: percentiles(durations),
      queuedMs: percentiles(queueWait),
    };
  }

  it('cancels a partially prepared audience without dispatching', async () => {
    await customers(SEED_IDS.tenantA, SEED_IDS.botA1, 67, 2_500);
    const broadcasts = ctx.container.broadcasts;
    const draft = await broadcasts.create(tenantA, owner, {
      idempotencyKey: idem(),
      title: 'Cancelled audience',
      contentKind: 'TEXT',
      body: 'hello',
      buttons: [],
      audience: { version: 1 },
    });
    const preview = await broadcasts.preview(tenantA, owner, draft.id);
    await broadcasts.launch(tenantA, owner, draft.id, {
      idempotencyKey: idem(),
      mode: 'NOW',
      scheduledAt: null,
      expectedVersion: draft.version,
      expectedDefinitionHash: preview.definitionHash,
      expectedRecipients: preview.customers,
      expectedFingerprint: preview.fingerprint,
      typedCount: preview.customers,
    });
    await ctx.container.uow.run(tenantA, (tx) =>
      repository().prepareNextBatch(tenantA, clock.now(), tx),
    );
    expect((await broadcasts.cancel(tenantA, owner, draft.id)).state).toBe('CANCELLED');
    const transport = new RateLimitedTelegram(clock, 25, 1000);
    await dispatcherWith(transport).pass(tenantA);
    expect(transport.requests).toHaveLength(0);
    expect((await broadcasts.counts(tenantA, owner, [draft.id])).get(draft.id)?.total ?? 0).toBe(0);
  });

  /** The pre-FIX-13 claim's SELECT, unlocked: the specification of which rows, in what order. */
  async function referenceClaim(bot: string, take: number): Promise<string[]> {
    const at = clock.now().toISOString();
    const result = await db().execute<{ broadcast_id: string; customer_id: string }>(sql`
      SELECT r2.broadcast_id, r2.customer_id
        FROM broadcast_recipients r2
        JOIN broadcasts b ON b.tenant_id = r2.tenant_id AND b.id = r2.broadcast_id
       WHERE r2.tenant_id = ${SEED_IDS.tenantA}::uuid AND r2.bot_instance_id = ${bot}::uuid
         AND r2.state = 'PENDING' AND b.state = 'SENDING'
         AND (r2.next_attempt_at IS NULL OR r2.next_attempt_at <= ${at}::timestamptz)
         AND (r2.lease_until IS NULL OR r2.lease_until <= ${at}::timestamptz)
       ORDER BY r2.broadcast_id, r2.customer_id
       LIMIT ${take}`);
    return result.rows.map((row) => `${row.broadcast_id}/${row.customer_id}`);
  }

  /** The pre-FIX-13 discovery, as the specification of which bots have work. */
  async function referenceBots(tenant: string): Promise<string[]> {
    const at = clock.now().toISOString();
    const result = await db().execute<{ id: string }>(sql`
      SELECT bi.id FROM bot_instances bi
       WHERE bi.tenant_id = ${tenant}::uuid
         AND EXISTS (
           SELECT 1 FROM broadcast_recipients r
             JOIN broadcasts b ON b.tenant_id = r.tenant_id AND b.id = r.broadcast_id
            WHERE r.tenant_id = bi.tenant_id AND r.bot_instance_id = bi.id
              AND r.state = 'PENDING' AND b.state = 'SENDING'
              AND (r.next_attempt_at IS NULL OR r.next_attempt_at <= ${at}::timestamptz)
              AND (r.lease_until IS NULL OR r.lease_until <= ${at}::timestamptz))`);
    return result.rows.map((row) => row.id).sort();
  }

  async function claim(bot: string, max: number) {
    return ctx.container.uow.run(tenantA, (tx) =>
      repository().claimForBot(
        tenantA,
        bot,
        {
          now: clock.now(),
          leaseUntil: new Date(clock.now().getTime() + BROADCAST_LEASE_MS),
          max,
          perSecond: 1_000,
        },
        tx,
      ),
    );
  }

  it('claims exactly the rows, in exactly the order, the pre-rewrite claim chose', async () => {
    await customers(SEED_IDS.tenantA, SEED_IDS.botA1, 70, 9);
    await customers(SEED_IDS.tenantA, SEED_IDS.botA2, 71, 5);
    await customers(SEED_IDS.tenantB, SEED_IDS.botB1, 72, 4);
    // Created first, so it sorts AHEAD of every sending broadcast: the case the rewrite is for.
    const paused = await launch(tenantA, owner);
    await ctx.container.broadcasts.pause(tenantA, owner, paused);
    const first = await launch(tenantA, owner);
    const cancelled = await launch(tenantA, owner);
    await ctx.container.broadcasts.cancel(tenantA, owner, cancelled);
    const second = await launch(tenantA, owner);
    const other = await launch(tenantB, ownerB);
    expect(paused < first && first < second).toBe(true);
    // One row deferred and one leased in the first sending broadcast: neither is due.
    const later = new Date(clock.now().getTime() + 60_000).toISOString();
    await db().execute(sql`
      UPDATE broadcast_recipients SET next_attempt_at = ${later}::timestamptz
       WHERE broadcast_id = ${first}::uuid AND chat_id = '70000001'`);
    await db().execute(sql`
      UPDATE broadcast_recipients SET lease_until = ${later}::timestamptz
       WHERE broadcast_id = ${first}::uuid AND chat_id = '70000002'`);

    expect((await repository().botsWithWork(tenantA, clock.now())).slice().sort()).toEqual(
      await referenceBots(SEED_IDS.tenantA),
    );
    expect(await repository().botsWithWork(tenantB, clock.now())).toEqual([SEED_IDS.botB1]);

    for (const bot of [SEED_IDS.botA1, SEED_IDS.botA2]) {
      const taken: string[] = [];
      for (let round = 0; round < 20; round += 1) {
        const expected = await referenceClaim(bot, 4);
        const claimed = await claim(bot, 4);
        const got = claimed.map((row) => `${row.broadcastId}/${row.customerId}`).sort();
        expect(got).toEqual([...expected].sort());
        taken.push(...got);
        clock.advance(1);
        if (claimed.length === 0) break;
      }
      // Fairness as before: the lower broadcast drains first, and nothing paused, cancelled,
      // deferred, leased or another tenant's is ever offered.
      const owners = taken.map((entry) => entry.split('/')[0]);
      const perBot = bot === SEED_IDS.botA1 ? 9 : 5;
      const blocked = bot === SEED_IDS.botA1 ? 2 : 0;
      expect(owners).toEqual([
        ...Array<string>(perBot - blocked).fill(first),
        ...Array<string>(perBot).fill(second),
      ]);
      expect(owners).not.toContain(paused);
      expect(owners).not.toContain(cancelled);
      expect(owners).not.toContain(other);
    }

    // Everything due is leased now; only the PAUSED broadcast still has unleased PENDING
    // rows, and a paused broadcast is not work.
    expect(await repository().botsWithWork(tenantA, clock.now())).toEqual([]);
    expect(await referenceBots(SEED_IDS.tenantA)).toEqual([]);
    // Tenant B was never touched by tenant A's claims.
    expect(await repository().botsWithWork(tenantB, clock.now())).toEqual([SEED_IDS.botB1]);

    // Resumed, the paused broadcast IS work again — discovered and claimed.
    await ctx.container.broadcasts.resume(tenantA, owner, paused);
    expect(await repository().botsWithWork(tenantA, clock.now())).toEqual(
      expect.arrayContaining([SEED_IDS.botA1, SEED_IDS.botA2]),
    );
    const resumed = await claim(SEED_IDS.botA1, 100);
    expect(resumed.map((row) => row.broadcastId)).toEqual(Array<string>(9).fill(paused));
  });

  it('sends a sending broadcast queued behind a paused one, and never the paused one', async () => {
    await customers(SEED_IDS.tenantA, SEED_IDS.botA1, 73, 30);
    const paused = await launch(tenantA, owner);
    await ctx.container.broadcasts.pause(tenantA, owner, paused);
    const sending = await launch(tenantA, owner);
    // A customer opts out of promotions after the launch: decided at the stamp, never sent.
    await new AudienceFixtures(ctx, SEED_IDS.tenantA).optOutOfMarketing(
      (
        await db().execute<{ id: string }>(
          sql`SELECT id FROM customers WHERE telegram_user_id = '73000005'`,
        )
      ).rows[0]?.id as string,
    );
    const telegram = new RateLimitedTelegram(clock, BROADCAST_SENDS_PER_SECOND, 1_000);
    const dispatcher = dispatcherWith(telegram);

    const firstPass = await dispatcher.pass(tenantA);
    // The whole per-second budget went to the SENDING broadcast, none to the paused one.
    expect(firstPass.claimed).toBe(BROADCAST_SENDS_PER_SECOND);
    clock.advance(BROADCAST_INTERVAL_MS);
    await dispatcher.pass(tenantA);
    const byState = await db().execute<{ broadcast_id: string; state: string; n: number }>(sql`
      SELECT broadcast_id, state, count(*)::int AS n FROM broadcast_recipients
       GROUP BY broadcast_id, state ORDER BY broadcast_id, state`);
    expect(byState.rows).toEqual([
      { broadcast_id: paused, state: 'PENDING', n: 30 },
      { broadcast_id: sending, state: 'SENT', n: 29 },
      { broadcast_id: sending, state: 'SKIPPED', n: 1 },
    ]);
    expect(telegram.sent().map((request) => request.chatId)).not.toContain('73000005');
    expect((await ctx.container.broadcasts.get(tenantA, owner, sending)).state).toBe('COMPLETED');
  });

  it('locks only the rows it claims, however many broadcasts are sending', async () => {
    // Twelve sending broadcasts of 300 due rows each through one bot (enough rows that the
    // planner probes indexes): each broadcast could offer `take` candidates, and the claim
    // keeps `take` of them all.
    await customers(SEED_IDS.tenantA, SEED_IDS.botA1, 77, 300);
    const sending: string[] = [];
    for (let index = 0; index < 12; index += 1) sending.push(await launch(tenantA, owner));
    sending.sort();
    const take = 5;
    const total = 12 * 300;
    await db().execute(sql`ANALYZE broadcast_recipients`);
    await db().execute(sql`ANALYZE broadcasts`);

    // The plan stops at the first broadcasts that fill `take`: the eleven after them are not
    // probed. Read: the chosen rows three times (chosen, locked, updated) and the one row of
    // the next broadcast that tells the sort the first one is complete.
    const plan = await explain(
      claimDueQuery({
        tenantId: SEED_IDS.tenantA,
        botInstanceId: SEED_IDS.botA1,
        now: clock.now(),
        leaseUntil: new Date(clock.now().getTime() + BROADCAST_LEASE_MS),
        take,
      }),
    );
    for (const scan of plan.filter((node) => node['Relation Name'] === 'broadcast_recipients')) {
      expect(scan['Node Type']).not.toBe('Seq Scan');
    }
    expect(recipientRowsRead(plan)).toBeLessThanOrEqual(3 * take + 1);

    /*
     * How many recipient rows are row-locked right now, asked from ANOTHER session: the rows
     * a `FOR UPDATE SKIP LOCKED` there cannot take. Rolled back, so the probe holds nothing.
     */
    const lockedNow = async (): Promise<number> => {
      const probe = await ctx.container.database.pool.connect();
      try {
        await probe.query('BEGIN');
        const free = await probe.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM (SELECT 1 FROM broadcast_recipients
             WHERE tenant_id = $1::uuid FOR UPDATE SKIP LOCKED) x`,
          [SEED_IDS.tenantA],
        );
        await probe.query('ROLLBACK');
        return total - (free.rows[0]?.n ?? 0);
      } finally {
        probe.release();
      }
    };

    let lockedDuringClaim = -1;
    let cancelledDuringClaim = false;
    const last = sending[sending.length - 1] as string;
    const claimed = await ctx.container.uow.run(tenantA, async (tx) => {
      const rows = await tx.tx.execute<{ broadcast_id: string; customer_id: string }>(
        claimDueQuery({
          tenantId: SEED_IDS.tenantA,
          botInstanceId: SEED_IDS.botA1,
          now: clock.now(),
          leaseUntil: new Date(clock.now().getTime() + BROADCAST_LEASE_MS),
          take,
        }),
      );
      // Still inside the claim's transaction: its locks are all held now.
      lockedDuringClaim = await lockedNow();
      // A broadcast the claim did not choose is not blocked by it: its recipients can be
      // resolved by another session at once (lock_timeout turns a wait into a failure).
      const probe = await ctx.container.database.pool.connect();
      try {
        await probe.query('BEGIN');
        await probe.query(`SET LOCAL lock_timeout = '500ms'`);
        await probe.query(
          `UPDATE broadcast_recipients SET state = 'CANCELLED', resolved_at = now()
            WHERE tenant_id = $1::uuid AND broadcast_id = $2::uuid AND state = 'PENDING'`,
          [SEED_IDS.tenantA, last],
        );
        await probe.query('ROLLBACK');
        cancelledDuringClaim = true;
      } finally {
        probe.release();
      }
      return rows.rows;
    });

    expect(claimed).toHaveLength(take);
    // The first `take` of the lowest broadcast, as before.
    expect(new Set(claimed.map((row) => row.broadcast_id))).toEqual(new Set([sending[0]]));
    expect(lockedDuringClaim).toBe(take);
    expect(cancelledDuringClaim).toBe(true);
    expect(await lockedNow()).toBe(0);
  });

  /** Every plan node of an EXPLAIN (FORMAT JSON). */
  function nodes(plan: Record<string, unknown>): Record<string, unknown>[] {
    const children = (plan.Plans as Record<string, unknown>[] | undefined) ?? [];
    return [plan, ...children.flatMap(nodes)];
  }

  /**
   * The executed plan's nodes, in a transaction rolled back afterwards — the claim is an
   * UPDATE, and EXPLAIN ANALYZE runs it.
   */
  async function explain(query: SQL): Promise<Record<string, unknown>[]> {
    let plan: Record<string, unknown> | undefined;
    const rollback = new Error('rollback');
    await db()
      .transaction(async (tx) => {
        const result = await tx.execute<{ 'QUERY PLAN': { Plan: Record<string, unknown> }[] }>(
          sql`EXPLAIN (ANALYZE, FORMAT JSON) ${query}`,
        );
        plan = result.rows[0]?.['QUERY PLAN'][0]?.Plan;
        throw rollback;
      })
      .catch((error: unknown) => {
        if (error !== rollback) throw error;
      });
    return nodes(plan as Record<string, unknown>);
  }

  /** How many recipient rows a plan actually read: returned plus filtered away, every loop. */
  function recipientRowsRead(plan: Record<string, unknown>[]): number {
    return (
      plan
        // The UPDATE's own node names the table too, but reads nothing: its rows are the scans'.
        .filter(
          (node) =>
            node['Relation Name'] === 'broadcast_recipients' && node['Node Type'] !== 'ModifyTable',
        )
        .reduce(
          (sum, node) =>
            sum +
            ((node['Actual Rows'] as number) + ((node['Rows Removed by Filter'] as number) ?? 0)) *
              (node['Actual Loops'] as number),
          0,
        )
    );
  }

  it('plans both queries as index probes, not a walk of the recipients table', async () => {
    // A paused broadcast with thousands of waiting rows sorting ahead of a sending one with a
    // few — the volume at which the old plans read every paused row on every pass.
    await customers(SEED_IDS.tenantA, SEED_IDS.botA1, 74, 4_000);
    const paused = await launch(tenantA, owner);
    await ctx.container.broadcasts.pause(tenantA, owner, paused);
    const sending = await launch(tenantA, owner);
    // Sends go out in customer order, so a broadcast in progress has its RESOLVED rows first:
    // all but the last 11 by customer are sent. Through the primary key (tenant, broadcast,
    // customer) a probe would walk those 3,989 before reaching a waiting one.
    await db().execute(sql`
      UPDATE broadcast_recipients
         SET state = 'SENT', attempts = 1, send_started_at = now(), resolved_at = now()
       WHERE broadcast_id = ${sending}::uuid
         AND customer_id NOT IN (SELECT customer_id FROM broadcast_recipients
                                  WHERE broadcast_id = ${sending}::uuid
                                  ORDER BY customer_id DESC LIMIT 11)`);
    await db().execute(sql`ANALYZE broadcast_recipients`);
    await db().execute(sql`ANALYZE broadcasts`);

    for (const query of [
      dueBotsQuery(SEED_IDS.tenantA, clock.now()),
      claimDueQuery({
        tenantId: SEED_IDS.tenantA,
        botInstanceId: SEED_IDS.botA2, // a bot with no rows at all: nothing to stop early on
        now: clock.now(),
        leaseUntil: new Date(clock.now().getTime() + BROADCAST_LEASE_MS),
        take: BROADCAST_SENDS_PER_SECOND,
      }),
      claimDueQuery({
        tenantId: SEED_IDS.tenantA,
        botInstanceId: SEED_IDS.botA1,
        now: clock.now(),
        leaseUntil: new Date(clock.now().getTime() + BROADCAST_LEASE_MS),
        take: BROADCAST_SENDS_PER_SECOND,
      }),
    ]) {
      const plan = await explain(query);
      const scans = plan.filter((node) => node['Relation Name'] === 'broadcast_recipients');
      expect(scans.length).toBeGreaterThan(0);
      for (const scan of scans) expect(scan['Node Type']).not.toBe('Seq Scan');
      // The paused broadcast's 4,000 waiting rows are never read: at most the claim's own
      // rows, each read three times — chosen, locked and re-checked, then updated.
      expect(recipientRowsRead(plan)).toBeLessThanOrEqual(3 * BROADCAST_SENDS_PER_SECOND);
    }
    // And the claim still hands out the sending broadcast's rows, the paused one's none.
    const claimed = await claim(SEED_IDS.botA1, BROADCAST_SENDS_PER_SECOND);
    expect(claimed).toHaveLength(11);
    expect(new Set(claimed.map((row) => row.broadcastId))).toEqual(new Set([sending]));
  });

  describe('throughput against a rate-limited fake Telegram', () => {
    async function recipientStates(broadcastId: string): Promise<Record<string, number>> {
      const result = await db().execute<{ state: string; n: number }>(sql`
        SELECT state, count(*)::int AS n FROM broadcast_recipients
         WHERE broadcast_id = ${broadcastId}::uuid GROUP BY state`);
      return Object.fromEntries(result.rows.map((row) => [row.state, row.n]));
    }

    function duplicates(requests: TelegramRequest[]): string[] {
      const seen = new Set<string>();
      const twice: string[] = [];
      for (const request of requests) {
        if (seen.has(request.chatId)) twice.push(request.chatId);
        seen.add(request.chatId);
      }
      return twice;
    }

    it('delivers N recipients at the configured per-bot rate, with no 429 and no duplicate', async () => {
      const count = 200;
      await customers(SEED_IDS.tenantA, SEED_IDS.botA1, 75, count);
      const broadcastId = await launch(tenantA, owner);
      const telegram = new RateLimitedTelegram(clock, BROADCAST_SENDS_PER_SECOND, 3_000);
      const dispatcher = dispatcherWith(telegram);

      const started = clock.now().getTime();
      const wallStarted = performance.now();
      let passes = 0;
      while ((await recipientStates(broadcastId)).PENDING !== undefined && passes < 60) {
        await dispatcher.pass(tenantA);
        passes += 1;
        clock.advance(BROADCAST_INTERVAL_MS);
      }
      const wallMs = performance.now() - wallStarted;

      expect(await recipientStates(broadcastId)).toEqual({ SENT: count });
      expect(telegram.requests.filter((request) => request.answer !== 'SENT')).toEqual([]);
      expect(duplicates(telegram.requests)).toEqual([]);
      expect(telegram.peakPerSecond(SEED_IDS.botA1)).toBe(BROADCAST_SENDS_PER_SECOND);
      // Simulated seconds from the first send to the end of the last one's second.
      const last = Math.max(...telegram.requests.map((request) => request.at));
      const rate = count / ((last - started + BROADCAST_INTERVAL_MS) / 1000);
      expect(rate).toBeGreaterThanOrEqual(BROADCAST_SENDS_PER_SECOND * 0.95);
      expect(rate).toBeLessThanOrEqual(BROADCAST_SENDS_PER_SECOND);
      // Real time: a pass of a full budget must fit its one-second slot with room to spare,
      // or the lane falls behind its own pacing. Tolerant on purpose: shared CI machines.
      expect(wallMs / passes).toBeLessThan(BROADCAST_INTERVAL_MS);
      expect((await ctx.container.broadcasts.get(tenantA, owner, broadcastId)).state).toBe(
        'COMPLETED',
      );
    }, 60_000);

    it('stops the pass on a 429 even when its outcome cannot be recorded, and still holds the bot', async () => {
      await customers(SEED_IDS.tenantA, SEED_IDS.botA1, 78, 40);
      const broadcastId = await launch(tenantA, owner);
      // Telegram is in a flood wait for this bot: every request is answered 429.
      const telegram = new RateLimitedTelegram(clock, 0, 30_000);
      // And the transaction that records the 429 fails (a transient database failure).
      class FailingDeferRecord extends DrizzleBroadcastRepository {
        override async record(...args: Parameters<DrizzleBroadcastRepository['record']>) {
          if (args[3].to === 'DEFER') throw new Error('database unavailable');
          return super.record(...args);
        }
      }
      const report = await dispatcherWith(telegram, new FailingDeferRecord(db())).pass(tenantA);

      expect(report.claimed).toBe(BROADCAST_SENDS_PER_SECOND);
      // At most the sends already in flight when the first 429 arrived: nothing STARTS after.
      expect(telegram.requests.length).toBeGreaterThanOrEqual(1);
      expect(telegram.requests.length).toBeLessThanOrEqual(4);
      expect(report.rateLimited).toBe(0); // nothing was recorded as rate limited
      expect(report.errored).toBe(telegram.requests.length);
      expect(report.released).toBe(BROADCAST_SENDS_PER_SECOND - telegram.requests.length);
      // The bot is held for every replica although the record carrying the hold failed.
      const hold = await db().execute<{ hold_until: string | null }>(sql`
        SELECT hold_until::text AS hold_until FROM broadcast_bot_pacing
         WHERE tenant_id = ${SEED_IDS.tenantA}::uuid AND bot_instance_id = ${SEED_IDS.botA1}::uuid`);
      expect(hold.rows[0]?.hold_until).not.toBeNull();
      // So the next pass claims nothing and asks Telegram nothing.
      clock.advance(BROADCAST_INTERVAL_MS);
      const next = await dispatcherWith(telegram).pass(tenantA);
      expect(next.claimed).toBe(0);
      expect(telegram.requests.length).toBeLessThanOrEqual(4);
      expect(broadcastId).toBeTruthy();
    }, 60_000);

    it('honours retry_after when another lane spends the budget, survives a restart and a crash, and sends nobody twice', async () => {
      const count = 100;
      await customers(SEED_IDS.tenantA, SEED_IDS.botA1, 76, count);
      const broadcastId = await launch(tenantA, owner);
      const retryAfterMs = 7_000; // above the dispatcher's floor, so Telegram's own time rules
      expect(retryAfterMs).toBeGreaterThan(BROADCAST_RETRY_FLOOR_MS);
      const telegram = new RateLimitedTelegram(clock, BROADCAST_SENDS_PER_SECOND, retryAfterMs);
      let dispatcher = dispatcherWith(telegram);
      const totals = { claimed: 0, sent: 0, rateLimited: 0, released: 0, unconfirmed: 0 };
      const run = async () => {
        const report = await dispatcher.pass(tenantA);
        for (const name of Object.keys(totals) as (keyof typeof totals)[]) {
          totals[name] += report[name];
        }
        clock.advance(BROADCAST_INTERVAL_MS);
      };

      // Notifications on the same token took 5 of this second's 20: the broadcast's 16th
      // request is answered 429.
      telegram.otherLane(SEED_IDS.botA1, 5);
      await run();
      const limited = telegram.requests.filter((request) => request.answer === 'RATE_LIMITED');
      expect(limited.length).toBeGreaterThanOrEqual(1);
      const firstLimit = limited[0] as TelegramRequest;
      // In flight when the 429 arrived: at most the other workers' requests. Nothing STARTS
      // after it — the rest of the batch is handed back, unsent and with no attempt spent.
      expect(limited.filter((request) => request.duringHold).length).toBeLessThanOrEqual(3);
      expect(totals.released).toBeGreaterThan(0);

      // A restart mid-hold: a new dispatcher, as a new worker process would build it.
      dispatcher = dispatcherWith(telegram);
      const holdEnds = firstLimit.at + retryAfterMs;
      while (clock.now().getTime() < holdEnds) await run();
      // Nothing was asked of Telegram for this bot while its retry_after ran.
      expect(
        telegram.requests.filter((request) => request.at > firstLimit.at && request.at < holdEnds),
      ).toEqual([]);

      // One send whose worker dies after Telegram took it: never sent again.
      const crashed = (
        await db().execute<{ chat_id: string }>(sql`
          SELECT chat_id FROM broadcast_recipients
           WHERE broadcast_id = ${broadcastId}::uuid AND state = 'PENDING'
           ORDER BY customer_id LIMIT 1`)
      ).rows[0]?.chat_id as string;
      telegram.crashOn = crashed;
      await run();
      telegram.crashOn = null;
      dispatcher = dispatcherWith(telegram); // and the process restarts again
      for (let passes = 0; passes < 30; passes += 1) {
        if ((await recipientStates(broadcastId)).PENDING === undefined) break;
        await run();
      }
      // The stamped send is reaped UNCONFIRMED once its lease lapses — not re-sent.
      clock.advance(BROADCAST_LEASE_MS);
      await run();

      const accepted = telegram.sent();
      expect(duplicates(accepted)).toEqual([]);
      expect(accepted).toHaveLength(count);
      expect(await recipientStates(broadcastId)).toEqual({ SENT: count - 1, UNCONFIRMED: 1 });
      expect(totals.unconfirmed).toBe(0); // resolved by the reaper, not by a pass's answer
      // Delivered vs attempted: every Telegram request is accounted for exactly once.
      expect(totals.sent).toBe(count - 1);
      expect(totals.rateLimited).toBe(
        telegram.requests.filter((request) => request.answer === 'RATE_LIMITED').length,
      );
      expect(telegram.requests).toHaveLength(count + totals.rateLimited);
      // A 429 spent no attempt, and the crashed send (never recorded) none either: the only
      // attempts are the recorded sends.
      const attempts = await db().execute<{ total: number }>(sql`
        SELECT sum(attempts)::int AS total FROM broadcast_recipients
         WHERE broadcast_id = ${broadcastId}::uuid`);
      expect(attempts.rows[0]?.total).toBe(count - 1);
      expect(telegram.peakPerSecond(SEED_IDS.botA1)).toBeLessThanOrEqual(
        BROADCAST_SENDS_PER_SECOND,
      );
      expect((await ctx.container.broadcasts.get(tenantA, owner, broadcastId)).state).toBe(
        'COMPLETED',
      );
    }, 60_000);
  });
});
