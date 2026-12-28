import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CUSTOMER_NOTIFICATION_BACKOFF_MS,
  CUSTOMER_NOTIFICATION_KINDS,
  CUSTOMER_NOTIFICATION_MAX_ATTEMPTS,
  CUSTOMER_NOTIFICATION_PRECONDITIONS,
  CUSTOMER_NOTIFICATION_SWEEP_LIMIT,
  money,
  type ActorContext,
  type BotInstanceId,
  type CorrelationId,
  type CustomerNotificationKind,
  type UserId,
} from '@nexa/contracts';
import { DrizzleBroadcastRepository } from '../../apps/api/src/modules/commerce/broadcasts/infrastructure/drizzle-broadcast.repository';
import { DrizzleCustomerNotificationRepository } from '../../apps/api/src/modules/commerce/messaging/infrastructure/drizzle-customer-notification.repository';
import {
  CustomerNotificationService,
  NEVER_SENT_MAX_ATTEMPTS,
  type NotificationSweepReport,
} from '../../apps/api/src/modules/commerce/messaging/application/customer-notification.service';
import type {
  CustomerMessage,
  CustomerSendResult,
  GatewayTerminalEdit,
} from '../../apps/api/src/modules/commerce/messaging/application/ports';
import { DrizzleCustomerRepository } from '../../apps/api/src/modules/commerce/customers/infrastructure/drizzle-customer.repository';
import { DrizzlePaymentRepository } from '../../apps/api/src/modules/commerce/payments/infrastructure/drizzle-payment.repository';
import { DrizzleWalletRepository } from '../../apps/api/src/modules/commerce/wallet/infrastructure/drizzle-wallet.repository';
import { DrizzleNotificationSubjectReader } from '../../apps/api/src/modules/commerce/messaging/infrastructure/drizzle-notification-subject.reader';
import { createTestContext, SEED_IDS, tenantA, tenantB, type TestContext } from './harness';
import { DrizzleServiceReminderSnapshotReader } from '../../apps/api/src/modules/commerce/provisioning/infrastructure/drizzle-service-reminder.repository';

/**
 * The customer notification lane, against a real database.
 *
 * `docs/phase4h-audit.md` §1 measured what this replaces: before Phase 4H this product
 * could tell a customer exactly ONE thing they had not asked for, and its state lived in
 * two columns on `services` because there was only ever one subject.
 *
 * Every case here is one of the ways the lane could tell a customer the wrong thing, or
 * the right thing twice, or nothing at all:
 *
 *   - told ONCE, enforced by a constraint rather than a read-then-write, because two
 *     worker replicas are the normal case on every rolling update;
 *   - never RETRIED after an unknown outcome, because a second "your payment was
 *     rejected" is a customer wondering which message is true;
 *   - never STRANDED, because a process that dies mid-send leaves a stamp and something
 *     has to resolve it;
 *   - never SPENDING AN ATTEMPT on a rate limit, which is the defect §6b measured;
 *   - never crossing a tenant boundary.
 */

const BOT_A = SEED_IDS.botA1 as BotInstanceId;

const systemActor = (key: string): ActorContext => ({
  type: 'SYSTEM_JOB',
  id: null,
  label: 'customer-notifications:test',
  surface: 'TELEGRAM',
  correlationId: `corr-${key}` as CorrelationId,
});

describe('the customer notification lane', () => {
  let ctx: TestContext;
  let repo: DrizzleCustomerNotificationRepository;
  let people: DrizzleCustomerRepository;
  let broadcasts: DrizzleBroadcastRepository;

  /** Every send the fake messenger saw, in order. */
  let sends: CustomerMessage[] = [];
  /**
   * R11 A11: the orders an ended-order notice may name, by the state they are in. The lane
   * renders `ORDER_EXPIRED` / `ORDER_CANCELLED` from the ORDER (its summary), and says nothing
   * about an order it cannot read or that is not in the kind's ending.
   */
  let endedOrders = new Map<string, string>();
  /** What the next send returns. A queue, so one pass can see several outcomes. */
  let outcomes: CustomerSendResult[] = [];

  beforeAll(async () => {
    ctx = await createTestContext();
    repo = new DrizzleCustomerNotificationRepository(ctx.container.database.db);
    people = new DrizzleCustomerRepository(ctx.container.database.db);
    broadcasts = new DrizzleBroadcastRepository(ctx.container.database.db);
  });

  afterAll(async () => {
    await ctx.close();
  });

  beforeEach(async () => {
    await ctx.reset();
    sends = [];
    endedOrders = new Map<string, string>();
    outcomes = [];
  });

  async function customer(scope: typeof tenantA, telegramUserId: string): Promise<UserId> {
    const { customer: record } = await ctx.container.customers.resolveFromUpdate(
      scope,
      systemActor(`resolve-${telegramUserId}`),
      {
        intake: 'INTERNAL',
        idempotencyKey: `resolve-${telegramUserId}`,
        telegramUserId,
        from: { id: Number(telegramUserId), first_name: 'زهرا' },
        botInstanceId: scope === tenantA ? BOT_A : (SEED_IDS.botB1 as BotInstanceId),
      },
    );
    return record.id;
  }

  /** A lane whose messenger is ours, so an outcome is a fixture rather than a network. */
  function lane(
    options: {
      readonly stillHolds?: boolean;
      readonly active?: boolean;
      readonly broadcastHoldError?: Error;
      readonly logError?: (context: Record<string, unknown>, message: string) => void;
      /** Roadmap E6: wire the tracking-code reader production wires. */
      readonly references?: boolean;
      readonly editGatewayTerminal?: (paymentId: string) => Promise<GatewayTerminalEdit | null>;
    } = {},
  ) {
    return new CustomerNotificationService({
      ...(options.editGatewayTerminal === undefined
        ? {}
        : {
            editGatewayTerminal: (_scope, paymentId) => options.editGatewayTerminal!(paymentId),
          }),
      centreText: {
        render: async (_scope, key, values) => `${key} ${JSON.stringify(values)}`,
      },
      ...(options.references === true
        ? { paymentReferences: new DrizzlePaymentRepository(ctx.container.database.db) }
        : {}),
      // The ledger reader the refund sentence renders from; the real repository,
      // so a test cannot assert a figure the production query would not produce.
      refundFigures: new DrizzleWalletRepository(ctx.container.database.db),
      paymentCredits: new DrizzleWalletRepository(ctx.container.database.db),
      rejectionReasons: new DrizzlePaymentRepository(ctx.container.database.db),
      notifications: repo,
      holdBroadcasts: (scope, botId, retryAfterMs, at) => {
        if (options.broadcastHoldError !== undefined) throw options.broadcastHoldError;
        return ctx.container.uow.run(scope, (tx) =>
          broadcasts.holdBot(scope, botId, new Date(at.getTime() + retryAfterMs), at, tx),
        );
      },
      /*
       * The REAL reader, over the real table.
       *
       * Not a stub returning figures: the six reminder kinds are the only ones whose
       * message carries any, and a stub here would let the lane pass while the column
       * it reads did not exist. Every kind this file exercises is a payload-free fact,
       * so the reader is never asked — which is itself the thing worth proving, because
       * a dispatcher that fetched a snapshot for every kind would spend a query per
       * message for nothing.
       */
      reminderSnapshots: new DrizzleServiceReminderSnapshotReader(ctx.container.database.db),
      contacts: {
        contactFor: async (scope, customerId, tx) => {
          const found = await people.findById(scope, customerId, tx);
          if (found === null) return { kind: 'NONE' };
          if (found.status !== 'ACTIVE') return { kind: 'BLOCKED' };
          return { kind: 'CONTACT', contact: { chatId: found.telegramUserId } };
        },
      },
      subjects: { stillHolds: async () => options.stillHolds ?? true },
      orderEnds: {
        screenFor: async (_scope, orderId) => {
          const state = endedOrders.get(orderId);
          return state === undefined
            ? null
            : {
                state,
                screen: {
                  values: { productName: 'پلن', total: money(250_000n, 'IRT') },
                  reorder: { kind: 'CATALOGUE' },
                },
              };
        },
      },
      messenger: {
        send: async (_scope, message) => {
          sends.push(message);
          return outcomes.shift() ?? { outcome: 'DELIVERED' };
        },
        acknowledge: async () => undefined,
        /*
         * Present and REFUSING, because this lane never sends a file: the customer
         * notification kinds carry no payload, let alone media. A fake that answered
         * DELIVERED would let a future caller add a media send here and find a green
         * test waiting for it.
         */
        sendFile: async () => ({ outcome: 'REFUSED' }),
      },
      uow: ctx.container.uow,
      clock: ctx.container.clock,
      scopeIsActive: async () => options.active ?? true,
      logger: { info: () => {}, error: options.logError ?? (() => {}) },
    });
  }

  async function enqueue(
    scope: typeof tenantA,
    customerId: UserId,
    kind: CustomerNotificationKind,
    subjectId: string,
    id = ctx.container.ids.uuid(),
  ): Promise<boolean> {
    return ctx.container.uow.run(scope, async (tx) =>
      repo.enqueue(
        scope,
        {
          id,
          customerId,
          botInstanceId: scope === tenantA ? BOT_A : (SEED_IDS.botB1 as BotInstanceId),
          kind,
          subjectId,
        },
        ctx.container.clock.now(),
        tx,
      ),
    );
  }

  async function rows(scope: typeof tenantA) {
    const result = await ctx.container.database.db.execute(
      sql`SELECT id, kind, state, attempts, next_attempt_at, send_started_at, resolved_at, rendered_text
          FROM customer_notifications WHERE tenant_id = ${scope.tenantId} ORDER BY created_at`,
    );
    return result.rows as unknown as readonly {
      id: string;
      kind: string;
      state: string;
      attempts: number;
      next_attempt_at: Date | null;
      send_started_at: Date | null;
      resolved_at: Date | null;
      rendered_text: string | null;
    }[];
  }

  const sweep = (l: CustomerNotificationService): Promise<NotificationSweepReport> =>
    l.deliverDue(tenantA, CUSTOMER_NOTIFICATION_SWEEP_LIMIT);

  // -------------------------------------------------------------------------

  it('tells a customer once, and a second producer loses on the constraint', async () => {
    /*
     * The lane's idempotency, and it is a CONSTRAINT rather than a check in a service:
     * producers enqueue inside the transaction that produced the fact, two replicas are
     * normal on every rolling update, and a redelivered outbox message replays its
     * effect. "Payment X was rejected" is told once whichever of those happens.
     */
    const id = await customer(tenantA, '5001');
    const subject = ctx.container.ids.uuid();

    expect(await enqueue(tenantA, id, 'PAYMENT_REJECTED', subject)).toBe(true);
    expect(await enqueue(tenantA, id, 'PAYMENT_REJECTED', subject)).toBe(false);

    expect(await rows(tenantA)).toHaveLength(1);
  });

  it('the same subject may carry two DIFFERENT kinds', async () => {
    // The key is (tenant, kind, subject). A payment that was rejected and an order that
    // expired are different sentences about related things, and both are owed.
    const id = await customer(tenantA, '5002');
    const subject = ctx.container.ids.uuid();
    expect(await enqueue(tenantA, id, 'PAYMENT_REJECTED', subject)).toBe(true);
    expect(await enqueue(tenantA, id, 'PAYMENT_EXPIRED', subject)).toBe(true);
    expect(await rows(tenantA)).toHaveLength(2);
  });

  it('hands a claimed batch back in the order it was selected, not the order UPDATE returns it (Codex #108)', async () => {
    // Three rows inserted — so in heap and id order — A, B, C; their `created_at` makes the
    // oldest-first selection C, A, B. The dispatcher sends a batch in the order it is handed.
    const id = await customer(tenantA, '5090');
    const [a, b, c] = [
      ctx.container.ids.uuid(),
      ctx.container.ids.uuid(),
      ctx.container.ids.uuid(),
    ];
    for (const row of [a, b, c]) {
      await enqueue(tenantA, id, 'PAYMENT_REJECTED', ctx.container.ids.uuid(), row);
    }
    for (const [row, minutes] of [
      [c, 30],
      [a, 20],
      [b, 10],
    ] as const) {
      await ctx.container.database.db.execute(
        sql`UPDATE customer_notifications
               SET created_at = now() - make_interval(mins => ${minutes})
             WHERE id = ${row}`,
      );
    }
    const now = ctx.container.clock.now();
    const claimed = await repo.claimDue(tenantA, now, new Date(now.getTime() + 60_000), 10);
    expect(claimed.map((row) => row.id)).toEqual([c, a, b]);
  });

  it('does not let an expired dispatcher reclaim or defer another replica’s stamped send', async () => {
    const customerId = await customer(tenantA, '5091');
    const id = ctx.container.ids.uuid();
    await enqueue(tenantA, customerId, 'PAYMENT_REJECTED', ctx.container.ids.uuid(), id);
    const now = ctx.container.clock.now();
    const at = (ms: number) => new Date(now.getTime() + ms);
    const [first] = await repo.claimDue(tenantA, now, at(100), 1);
    const [second] = await repo.claimDue(tenantA, at(101), at(1000), 1);
    await ctx.container.uow.run(tenantA, async (tx) => {
      expect(await repo.markSendStarted(tenantA, id, at(102), tx, first!.nextAttemptAt)).toBe(
        false,
      );
      expect(await repo.markSendStarted(tenantA, id, at(103), tx, second!.nextAttemptAt)).toBe(
        true,
      );
      expect(
        await repo.deferUntil(tenantA, id, at(1500), at(104), tx, {
          lease: first!.nextAttemptAt,
          stamp: null,
        }),
      ).toBe(false);
      expect(
        await repo.deferUntil(tenantA, id, at(1500), at(105), tx, {
          lease: second!.nextAttemptAt,
          stamp: at(102),
        }),
      ).toBe(false);
      expect(
        await repo.deferUntil(tenantA, id, at(1500), at(106), tx, {
          lease: second!.nextAttemptAt,
          stamp: at(103),
        }),
      ).toBe(true);
    });
    const [deferred] = await repo.claimDue(tenantA, at(1500), at(2500), 1);
    expect(deferred).toMatchObject({ id, screenSettlingMs: 1394 });
  });

  it('delivers a queued notification and resolves it exactly once', async () => {
    const id = await customer(tenantA, '5003');
    await enqueue(tenantA, id, 'PAYMENT_REJECTED', ctx.container.ids.uuid());

    const report = await sweep(lane());
    expect(report.claimed).toBe(1);
    expect(report.delivered).toBe(1);
    expect(sends).toHaveLength(1);
    expect(sends[0]?.templateKey).toBe('bot.payment.rejected');

    const [row] = await rows(tenantA);
    expect(row?.state).toBe('DELIVERED');
    expect(row?.attempts).toBe(1);
    expect(row?.resolved_at).not.toBeNull();
    expect(row?.send_started_at).toBeNull();

    // A second pass finds nothing: DELIVERED is not claimable.
    const again = await sweep(lane());
    expect(again.claimed).toBe(0);
    expect(sends).toHaveLength(1);
  });

  it('quotes the payment’s tracking code on a rejection, an expiry and a recorded claim (roadmap E6)', async () => {
    const id = await customer(tenantA, '5090');
    const paymentRow = async (
      state: 'FAILED' | 'EXPIRED' | 'PENDING',
      reference: string,
      code: string,
    ) => {
      const paymentId = ctx.container.ids.uuid();
      await ctx.container.database.db.execute(sql`
        INSERT INTO payments (id, tenant_id, customer_id, method, state, amount, currency,
                              reference, resolved_at, expires_at, code)
        VALUES (${paymentId}, ${tenantA.tenantId}, ${id}, 'MANUAL_TRANSFER', ${state}, 1000,
                'IRT', ${reference}, ${state === 'PENDING' ? null : new Date()},
                ${new Date(Date.now() + 3_600_000)}, ${code})`);
      return paymentId;
    };
    const rejected = await paymentRow('FAILED', 'e6-rejected-ref', 'E6REJECT');
    const expired = await paymentRow('EXPIRED', 'e6-expired-ref', 'E6EXPRED');
    const claimed = await paymentRow('PENDING', 'e6-claimed-ref', 'E6CHAMED');
    await enqueue(tenantA, id, 'PAYMENT_REJECTED', rejected);
    await enqueue(tenantA, id, 'PAYMENT_EXPIRED', expired);
    await enqueue(tenantA, id, 'PAYMENT_TRANSFER_RECORDED', claimed);

    await sweep(lane({ references: true }));
    const byKey = new Map(sends.map((one) => [one.templateKey, one.values]));
    // A rejection recorded with no administrator has no reason: a dash, never a sentence.
    expect(byKey.get('bot.payment.rejected')).toEqual({
      reason: '\u2014',
      reference: 'E6REJECT',
    });
    // PR-C: the payment's public code, never its stored reference.
    expect(byKey.get('bot.payment.expired')).toEqual({ reference: 'E6EXPRED' });
    expect(byKey.get('bot.payment.received_for_review')).toEqual({
      reference: 'E6CHAMED',
    });
  });

  it('PR-C: quotes the PUBLIC code — never the stored `:manual`/`:topup`/`:gateway` reference — on every payment kind', async () => {
    const id = await customer(tenantA, '5091');
    const paymentRow = async (
      state: 'FAILED' | 'EXPIRED' | 'PENDING',
      method: 'MANUAL_TRANSFER' | 'GATEWAY',
      reference: string,
      code: string,
    ) => {
      const paymentId = ctx.container.ids.uuid();
      await ctx.container.database.db.execute(sql`
        INSERT INTO payments (id, tenant_id, customer_id, method, state, amount, currency,
                              reference, resolved_at, expires_at, gateway_provider, code)
        VALUES (${paymentId}, ${tenantA.tenantId}, ${id}, ${method}, ${state}, 1000,
                'IRT', ${reference}, ${state === 'PENDING' ? null : new Date()},
                ${new Date(Date.now() + 3_600_000)},
                ${method === 'GATEWAY' ? 'TONPAYS' : null}, ${code})`);
      return paymentId;
    };
    const rejected = await paymentRow(
      'FAILED',
      'MANUAL_TRANSFER',
      'aaaaaaaaaaaaaaa1:manual',
      'AAAAAAA2',
    );
    const expired = await paymentRow(
      'EXPIRED',
      'MANUAL_TRANSFER',
      'aaaaaaaaaaaaaaa2:topup',
      'AAAAAAA3',
    );
    const claimed = await paymentRow(
      'PENDING',
      'MANUAL_TRANSFER',
      'aaaaaaaaaaaaaaa3:manual',
      'AAAAAAA4',
    );
    const failed = await paymentRow(
      'FAILED',
      'GATEWAY',
      'aaaaaaaaaaaaaaa4:gateway-topup',
      'AAAAAAA5',
    );
    await enqueue(tenantA, id, 'PAYMENT_REJECTED', rejected);
    await enqueue(tenantA, id, 'PAYMENT_EXPIRED', expired);
    await enqueue(tenantA, id, 'PAYMENT_TRANSFER_RECORDED', claimed);
    await enqueue(tenantA, id, 'GATEWAY_PAYMENT_FAILED', failed);

    await sweep(lane({ references: true }));
    const byKey = new Map(sends.map((one) => [one.templateKey, one.values]));
    expect(byKey.get('bot.payment.rejected')).toEqual({
      reason: '\u2014',
      reference: 'AAAAAAA2',
    });
    expect(byKey.get('bot.payment.expired')).toEqual({ reference: 'AAAAAAA3' });
    expect(byKey.get('bot.payment.received_for_review')).toEqual({
      reference: 'AAAAAAA4',
    });
    // A missing gateway invoice is recorded as a failed edit and sends no replacement.
    expect(byKey.has('bot.payment.gateway_failed')).toBe(false);
    expect((await rows(tenantA)).find((row) => row.kind === 'GATEWAY_PAYMENT_FAILED')?.state).toBe(
      'FAILED',
    );
  });

  it('deduplicates terminal gateway edits across queue workers and leaves successful notices alone', async () => {
    const id = await customer(tenantA, '5006');
    const paymentId = ctx.container.ids.uuid();
    expect(await enqueue(tenantA, id, 'GATEWAY_PAYMENT_FAILED', paymentId)).toBe(true);
    expect(await enqueue(tenantA, id, 'GATEWAY_PAYMENT_FAILED', paymentId)).toBe(false);
    const edits: string[] = [];
    const edit = async (target: string): Promise<GatewayTerminalEdit> => {
      edits.push(target);
      return {
        result: { outcome: 'DELIVERED' },
        templateKey: 'bot.payment.gateway_closed',
        values: { reference: 'GATEWAY1' },
      };
    };
    await Promise.all([
      sweep(lane({ editGatewayTerminal: edit })),
      sweep(lane({ editGatewayTerminal: edit })),
    ]);
    await sweep(lane({ editGatewayTerminal: edit }));
    expect(edits).toEqual([paymentId]);
    expect(sends).toHaveLength(0);
    expect((await rows(tenantA))[0]?.state).toBe('DELIVERED');
    expect((await rows(tenantA))[0]?.rendered_text).toBe(
      'bot.payment.gateway_closed {"reference":"GATEWAY1"}',
    );
  });

  it('never sends a delivered prefix again when a later part is rate limited', async () => {
    const id = await customer(tenantA, '5804');
    await enqueue(tenantA, id, 'PAYMENT_EXPIRED', ctx.container.ids.uuid());
    outcomes = [{ outcome: 'RATE_LIMITED', retryAfterMs: 30000, partiallyDelivered: true }];
    await sweep(lane());
    expect((await rows(tenantA))[0]?.state).toBe('UNCONFIRMED');
    expect((await sweep(lane())).claimed).toBe(0);
    expect(sends).toHaveLength(1);
  });

  it('a rate limit spends NO attempt and leaves the row claimable at Telegram’s time', async () => {
    /*
     * The defect `docs/phase4h-audit.md` §6b measured, in the new lane. A 429 is
     * Telegram declining the request, so the message was not sent and the attempt
     * ceiling — which bounds refusals OF THIS MESSAGE — must not move. Spending one
     * here would fail a message after three busy minutes.
     */
    const id = await customer(tenantA, '5004');
    await enqueue(tenantA, id, 'PAYMENT_EXPIRED', ctx.container.ids.uuid());

    outcomes = [{ outcome: 'RATE_LIMITED', retryAfterMs: 30_000 }];
    const report = await sweep(lane());
    expect(report.rateLimited).toBe(1);

    const [row] = await rows(tenantA);
    expect(row?.state).toBe('PENDING');
    expect(row?.attempts, 'a rate limit spent an attempt').toBe(0);
    expect(row?.resolved_at).toBeNull();
    // Claimable again — the stamp is cleared, because the request was declined rather
    // than lost, so this row does not have to wait for `reapStranded`.
    expect(row?.send_started_at).toBeNull();
    expect(row?.next_attempt_at).not.toBeNull();
    const [hold] = (
      await ctx.container.database.db.execute<{ tenant_id: string; hold_until: Date | string }>(sql`
      SELECT tenant_id, hold_until FROM broadcast_bot_pacing WHERE bot_instance_id = ${BOT_A}
    `)
    ).rows;
    expect(hold?.tenant_id).toBe(tenantA.tenantId);
    expect(new Date(hold!.hold_until).getTime()).toBeGreaterThan(
      ctx.container.clock.now().getTime(),
    );

    // Another tenant must never be able to hold this bot, even before its first campaign.
    const later = new Date(ctx.container.clock.now().getTime() + 120_000);
    await ctx.container.uow.run(tenantB, (tx) =>
      broadcasts.holdBot(tenantB, BOT_A, later, ctx.container.clock.now(), tx),
    );
    const now = ctx.container.clock.now();
    const [sameBot] = (
      await ctx.container.database.db.execute<{ hold_until: Date | string }>(sql`
      SELECT hold_until FROM broadcast_bot_pacing WHERE bot_instance_id = ${BOT_A}
    `)
    ).rows;
    expect(sameBot?.hold_until).toEqual(hold?.hold_until);
    await ctx.container.uow.run(tenantA, (tx) =>
      broadcasts.holdBot(tenantA, BOT_A, later, now, tx),
    );
    await ctx.container.uow.run(tenantA, (tx) =>
      broadcasts.holdBot(tenantA, BOT_A, new Date(now.getTime() + 2_000), now, tx),
    );
    const owners = await ctx.container.database.db.execute<{
      tenant_id: string;
      hold_until: Date | string;
    }>(sql`
      SELECT tenant_id, hold_until FROM broadcast_bot_pacing WHERE bot_instance_id = ${BOT_A}
    `);
    expect(
      owners.rows.map((entry) => [entry.tenant_id, new Date(entry.hold_until).toISOString()]),
    ).toEqual([[tenantA.tenantId, later.toISOString()]]);
  });

  it('a failure to share the hold preserves a retriable, unspent notification refusal', async () => {
    const id = await customer(tenantA, '5104');
    await enqueue(tenantA, id, 'PAYMENT_EXPIRED', ctx.container.ids.uuid());
    outcomes = [{ outcome: 'RATE_LIMITED', retryAfterMs: 30_000 }];
    const privateValue = 'SYNTHETIC_PRIVATE_DATABASE_VALUE';
    const failure = new Error(`query supplied ${privateValue}`, {
      cause: Object.assign(new Error(`lock details include ${privateValue}`), { code: '55P03' }),
    });
    const logError = vi.fn<(context: Record<string, unknown>, message: string) => void>();
    expect(await sweep(lane({ broadcastHoldError: failure, logError }))).toMatchObject({
      rateLimited: 1,
    });
    expect((await rows(tenantA))[0]).toMatchObject({
      state: 'PENDING',
      attempts: 0,
      send_started_at: null,
    });
    expect(logError).toHaveBeenCalledWith(
      { botInstanceId: BOT_A, err: expect.any(Error) },
      'Telegram rate limit could not be shared with broadcasts',
    );
    const diagnostic = logError.mock.calls[0]?.[0]['err'] as Error;
    expect(diagnostic.message).toBe('database.lock_unavailable');
    expect(diagnostic.stack).toContain('customer-notifications.test.ts');
    expect((diagnostic.cause as Error).message).toBe('database.lock_unavailable');
    expect(diagnostic.stack).not.toContain(privateValue);
    expect((diagnostic.cause as Error).stack).not.toContain(privateValue);
  });

  it('shares an observed 429 even if writing the notification deferral fails', async () => {
    const id = await customer(tenantA, '5105');
    await enqueue(tenantA, id, 'PAYMENT_EXPIRED', ctx.container.ids.uuid());
    outcomes = [{ outcome: 'RATE_LIMITED', retryAfterMs: 30_000 }];
    const mock = vi
      .spyOn(repo, 'deferUntil')
      .mockRejectedValueOnce(new Error('test: deferral did not commit'));
    try {
      expect(await sweep(lane())).toMatchObject({ errored: 1 });
    } finally {
      mock.mockRestore();
    }
    const result = await ctx.container.database.db.execute<{ held: boolean }>(sql`
      SELECT hold_until > now() AS held FROM broadcast_bot_pacing WHERE bot_instance_id = ${BOT_A}
    `);
    expect(result.rows).toEqual([{ held: true }]);
    expect(sends).toHaveLength(1);
  });

  it('a short retry_after never brings a retry earlier than the lane’s own back-off (WP20)', async () => {
    /*
     * Brief §3.1: the LATER of Telegram's retry_after and the local back-off. One second
     * from Telegram used to become a one-second retry; the lane's own minute now holds.
     */
    const id = await customer(tenantA, '5014');
    await enqueue(tenantA, id, 'PAYMENT_EXPIRED', ctx.container.ids.uuid());
    const before = ctx.container.clock.now().getTime();

    outcomes = [{ outcome: 'RATE_LIMITED', retryAfterMs: 1_000 }];
    await sweep(lane());

    const [row] = await rows(tenantA);
    expect(row?.state).toBe('PENDING');
    expect(new Date(String(row?.next_attempt_at)).getTime()).toBeGreaterThanOrEqual(
      before + CUSTOMER_NOTIFICATION_BACKOFF_MS,
    );
  });

  it('a refusal spends an attempt and stops at the ceiling', async () => {
    const id = await customer(tenantA, '5005');
    await enqueue(tenantA, id, 'SERVICE_ACTION_FAILED', ctx.container.ids.uuid());

    for (let attempt = 1; attempt <= CUSTOMER_NOTIFICATION_MAX_ATTEMPTS; attempt += 1) {
      outcomes = [{ outcome: 'REFUSED' }];
      // Backoff pushes `next_attempt_at` out, so each pass needs the clock moved past it.
      await ctx.container.database.db.execute(
        sql`UPDATE customer_notifications SET next_attempt_at = NULL WHERE tenant_id = ${tenantA.tenantId}`,
      );
      await sweep(lane());
      const [row] = await rows(tenantA);
      expect(row?.attempts).toBe(attempt);
      expect(row?.state).toBe(attempt >= CUSTOMER_NOTIFICATION_MAX_ATTEMPTS ? 'FAILED' : 'PENDING');
    }

    // FAILED is terminal: the next pass does not claim it.
    await ctx.container.database.db.execute(
      sql`UPDATE customer_notifications SET next_attempt_at = NULL WHERE tenant_id = ${tenantA.tenantId}`,
    );
    expect((await sweep(lane())).claimed).toBe(0);
  });

  it('OPS-03: a send that provably never connected is tried again, later each time, and delivered once', async () => {
    const id = await customer(tenantA, '5106');
    await enqueue(tenantA, id, 'PAYMENT_EXPIRED', ctx.container.ids.uuid());
    const waits: number[] = [];
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      outcomes = [{ outcome: 'UNKNOWN', neverSent: true }];
      const before = ctx.container.clock.now().getTime();
      expect(await sweep(lane())).toMatchObject({ pending: 1 });
      const [row] = await rows(tenantA);
      expect(row).toMatchObject({ state: 'PENDING', attempts: attempt, send_started_at: null });
      waits.push(new Date(String(row?.next_attempt_at)).getTime() - before);
      // Held by the durable row, so a restart neither forgets it nor sends it early.
      expect((await sweep(lane())).claimed).toBe(0);
      await ctx.container.database.db.execute(
        sql`UPDATE customer_notifications SET next_attempt_at = NULL WHERE tenant_id = ${tenantA.tenantId}`,
      );
    }
    for (const [index, wait] of waits.entries()) {
      expect(wait).toBeGreaterThanOrEqual(CUSTOMER_NOTIFICATION_BACKOFF_MS * 2 ** index);
    }
    outcomes = [{ outcome: 'DELIVERED' }];
    expect(await sweep(lane())).toMatchObject({ delivered: 1 });
    expect((await sweep(lane())).claimed).toBe(0);
    expect(sends).toHaveLength(4);
  });

  it('OPS-03: it stops at its own ceiling as FAILED, never as an unknown outcome', async () => {
    const id = await customer(tenantA, '5107');
    await enqueue(tenantA, id, 'PAYMENT_EXPIRED', ctx.container.ids.uuid());
    await ctx.container.database.db.execute(
      sql`UPDATE customer_notifications SET attempts = ${NEVER_SENT_MAX_ATTEMPTS - 1} WHERE tenant_id = ${tenantA.tenantId}`,
    );
    outcomes = [{ outcome: 'UNKNOWN', neverSent: true }];
    expect(await sweep(lane())).toMatchObject({ failed: 1 });
    expect((await rows(tenantA))[0]).toMatchObject({ state: 'FAILED' });
  });

  it('an UNKNOWN outcome is never retried automatically', async () => {
    /*
     * The rule the whole lane inherits. A timeout, a 5xx or an unreadable 2xx means
     * Telegram MAY have delivered it, and a retried "your payment was rejected" is a
     * customer wondering which message is true.
     */
    const id = await customer(tenantA, '5006');
    await enqueue(tenantA, id, 'PAYMENT_REJECTED', ctx.container.ids.uuid());

    outcomes = [{ outcome: 'UNKNOWN' }];
    expect((await sweep(lane())).unconfirmed).toBe(1);
    expect((await rows(tenantA))[0]?.state).toBe('UNCONFIRMED');

    await ctx.container.database.db.execute(
      sql`UPDATE customer_notifications SET next_attempt_at = NULL WHERE tenant_id = ${tenantA.tenantId}`,
    );
    expect((await sweep(lane())).claimed, 'UNCONFIRMED was re-claimed').toBe(0);
    expect(sends).toHaveLength(1);
  });

  it('records an unavailable recipient on the first attempt and leaves future notifications eligible', async () => {
    const id = await customer(tenantA, '5095');
    await enqueue(tenantA, id, 'SERVICE_ACTION_FAILED', ctx.container.ids.uuid());
    outcomes = [{ outcome: 'REFUSED', reason: 'RECIPIENT_UNAVAILABLE' }];
    expect((await sweep(lane())).failed).toBe(1);
    expect(await rows(tenantA)).toEqual([
      expect.objectContaining({ state: 'FAILED', attempts: 1, next_attempt_at: null }),
    ]);
    expect((await sweep(lane())).claimed).toBe(0);

    await enqueue(tenantA, id, 'SERVICE_ACTION_FAILED', ctx.container.ids.uuid());
    expect((await sweep(lane())).delivered).toBe(1);
    expect(sends).toHaveLength(2);
  });

  it('supersedes a notification whose fact stopped being true, without sending it', async () => {
    /*
     * ADR 0030 §3. `SERVICE_PROVISION_DELAYED` is the one kind with a precondition, and
     * telling a customer their service is slow a second after sending them the link
     * would be worse than not telling them.
     */
    const id = await customer(tenantA, '5007');
    await enqueue(tenantA, id, 'SERVICE_PROVISION_DELAYED', ctx.container.ids.uuid());

    const report = await sweep(lane({ stillHolds: false }));
    expect(report.superseded).toBe(1);
    expect(sends, 'a superseded notification was sent anyway').toHaveLength(0);

    const [row] = await rows(tenantA);
    expect(row?.state).toBe('SUPERSEDED');
    expect(row?.resolved_at).not.toBeNull();
  });

  it('does not ask the precondition for a kind that declares none', async () => {
    // Seven of the eight kinds are terminal facts. Asking would be a read that can only
    // agree, and the reader THROWS if asked, so a regression here fails loudly.
    const id = await customer(tenantA, '5008');
    await enqueue(tenantA, id, 'ORDER_EXPIRED', ctx.container.ids.uuid());

    let asked = false;
    const l = lane();
    (l as unknown as { deps: { subjects: { stillHolds: () => Promise<boolean> } } }).deps.subjects =
      {
        stillHolds: async () => {
          asked = true;
          return true;
        },
      };
    await sweep(l);
    expect(asked, 'the dispatcher asked a precondition for a terminal fact').toBe(false);
  });

  it('delivers the two rate-limit fallbacks as the SAME sentences the reply carries', async () => {
    /*
     * `OQ-4H-01`. These two kinds stand in for a reply a 429 stopped, so they must
     * render the key the interactive path renders — a customer who hit the rate limit
     * reading different words from one who did not is a second wording of one fact, and
     * this lane exists to stop exactly that kind of divergence.
     *
     * Both declare NO precondition, so `stillHolds` is never asked. That matters more
     * than it looks: `DrizzleNotificationSubjectReader` THROWS for a kind declaring
     * none, so marking either one `true` without giving the reader a branch would fail
     * at send time rather than answer wrong — and this case is what notices.
     */
    const id = await customer(tenantA, '5014');
    await enqueue(tenantA, id, 'PAYMENT_TRANSFER_RECORDED', ctx.container.ids.uuid());
    const cancelled = ctx.container.ids.uuid();
    endedOrders.set(cancelled, 'CANCELLED');
    await enqueue(tenantA, id, 'ORDER_CANCELLED', cancelled);

    const report = await sweep(lane());

    expect(report.delivered).toBe(2);
    expect(sends.map((one) => one.templateKey)).toEqual([
      'bot.payment.received_for_review',
      // R11 A11: the cancellation's answer is the cancelled SCREEN, and so is its fallback.
      'bot.order.cancelled_screen',
    ]);
    expect(
      (await rows(tenantA)).map((row) => row.state),
      'a fallback the lane could not resolve',
    ).toEqual(['DELIVERED', 'DELIVERED']);
  });

  it('delivers the refund-completed fact with no values, and never a money sentence with no ledger entry behind it', async () => {
    /*
     * `docs/payments-file02-design.md` D2 and D5, and WP10 P3. `REFUND_COMPLETED` renders
     * its frozen sentence with no values. The receipt credit and the top-up gift NAME an
     * amount (Payment File 02 §18), read from the payment's own ledger entry at send time —
     * and these two name payments with no entry at all, so the lane sends NOTHING for
     * them rather than a sentence with an empty amount, and spends the row.
     */
    const id = await customer(tenantA, '5020');
    await enqueue(tenantA, id, 'RECEIPT_CREDITED_TO_WALLET', ctx.container.ids.uuid());
    await enqueue(tenantA, id, 'WALLET_TOPUP_GIFT_CREDITED', ctx.container.ids.uuid());
    await enqueue(tenantA, id, 'WALLET_TOPUP_CREDITED', ctx.container.ids.uuid());
    await enqueue(tenantA, id, 'REFUND_COMPLETED', ctx.container.ids.uuid());

    const report = await sweep(lane({ stillHolds: false }));

    expect(report.delivered).toBe(1);
    expect(sends.map((one) => [one.templateKey, one.values])).toEqual([
      ['bot.refund.completed', {}],
    ]);
    expect(
      (await rows(tenantA)).map((row) => [row.kind, row.state]),
      'a money sentence was sent, or left to be sent, with no ledger entry to name',
    ).toEqual([
      ['RECEIPT_CREDITED_TO_WALLET', 'FAILED'],
      ['WALLET_TOPUP_GIFT_CREDITED', 'FAILED'],
      ['WALLET_TOPUP_CREDITED', 'FAILED'],
      ['REFUND_COMPLETED', 'DELIVERED'],
    ]);
  });

  it('defers a kind this build cannot render instead of spending it', async () => {
    /*
     * A row a NEWER release produced, seen by THIS dispatcher. Found by the Codex
     * review of PR #32, and the window that makes it reachable is `botctl rollback`:
     * it never restores the database, so rows a newer release wrote outlive it.
     *
     * The CHECK constraint is dropped for the insert and restored afterwards, which
     * is exactly how such a row comes to exist — a future migration widens it. The
     * old code stamped `send_started_at` before indexing the template map, so the
     * throw left the reaper to resolve a message that was never sent: lost for ever,
     * with no Telegram request ever made.
     */
    const id = await customer(tenantA, '5015');
    const rowId = ctx.container.ids.uuid();
    /*
     * The definition is CAPTURED, not retyped. This block used to re-add a
     * hard-coded list, so every kind added after it was written was silently
     * dropped from the constraint for the rest of the worker's life — a schema
     * mutation leaking out of one test into every file that ran after it. Phase
     * 5B's `WALLET_TOPUP_CREDITED` is what noticed: the top-up suite passed alone
     * and failed behind this one. Restoring what the migrations produced cannot
     * drift, whatever a later release widens the enum to.
     */
    const [captured] = (
      await ctx.container.database.db.execute<{ definition: string }>(sql`
        SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
         WHERE conname = 'customer_notifications_kind_check'`)
    ).rows;
    const definition = captured?.definition;
    if (definition === undefined) throw new Error('The kind CHECK constraint is not installed.');
    await ctx.container.database.db.execute(
      sql`ALTER TABLE customer_notifications DROP CONSTRAINT customer_notifications_kind_check`,
    );
    try {
      await ctx.container.database.db.execute(sql`
        INSERT INTO customer_notifications (id, tenant_id, customer_id, bot_instance_id, kind, subject_id, state, attempts, created_at, updated_at)
        VALUES (${rowId}, ${tenantA.tenantId}, ${id}, ${SEED_IDS.botA1}, 'A_KIND_FROM_THE_FUTURE',
                ${ctx.container.ids.uuid()}, 'PENDING', 0, now(), now())`);

      const report = await sweep(lane());

      expect(report.claimed, 'the row was not claimable at all').toBe(1);
      expect(report.unsupported).toBe(1);
      expect(sends, 'a kind with no template was sent anyway').toHaveLength(0);

      const [row] = await rows(tenantA);
      expect(row?.state, 'the row was spent rather than deferred').toBe('PENDING');
      expect(row?.attempts, 'an attempt was spent on a build mismatch').toBe(0);
      expect(row?.send_started_at, 'the stamp that makes the row unrecoverable').toBeNull();
      expect(row?.resolved_at).toBeNull();
    } finally {
      await ctx.container.database.db.execute(
        sql`DELETE FROM customer_notifications WHERE id = ${rowId}`,
      );
      await ctx.container.database.db.execute(
        sql.raw(
          `ALTER TABLE customer_notifications ADD CONSTRAINT customer_notifications_kind_check ${definition}`,
        ),
      );
    }

    // Asserted HERE because the damage is only visible in another file: what this
    // block leaves behind is what every later suite inserts against.
    const [restored] = (
      await ctx.container.database.db.execute<{ definition: string }>(sql`
        SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
         WHERE conname = 'customer_notifications_kind_check'`)
    ).rows;
    for (const kind of CUSTOMER_NOTIFICATION_KINDS) {
      expect(restored?.definition ?? '', kind).toContain(kind);
    }
  });

  it('honours a producer that already knows when the dispatcher may try', async () => {
    /*
     * The rate-limit fallback is the one producer that knows a deadline: Telegram
     * answered its interactive send 429 with a `retry_after`. Enqueueing with no floor
     * lets the next sweep walk into the same refusal — a request Telegram already
     * declined, and a longer throttle for every other message to that chat.
     */
    const id = await customer(tenantA, '5016');
    const later = new Date(ctx.container.clock.now().getTime() + 120_000);
    await ctx.container.uow.run(tenantA, async (tx) =>
      repo.enqueue(
        tenantA,
        {
          id: ctx.container.ids.uuid(),
          customerId: id,
          botInstanceId: BOT_A,
          kind: 'PAYMENT_TRANSFER_RECORDED',
          subjectId: ctx.container.ids.uuid(),
          nextAttemptAt: later,
        },
        ctx.container.clock.now(),
        tx,
      ),
    );

    expect((await sweep(lane())).claimed, 'the floor was ignored').toBe(0);
    expect(sends).toHaveLength(0);

    // And it is claimed once the floor passes, so the floor is a delay and not a loss.
    await ctx.container.database.db.execute(
      sql`UPDATE customer_notifications SET next_attempt_at = now() - interval '1 second'
          WHERE tenant_id = ${tenantA.tenantId}`,
    );
    expect((await sweep(lane())).delivered).toBe(1);
  });

  it('has a real reader for every kind that declares a precondition', async () => {
    /*
     * The assertion the fake `stillHolds` above cannot make, and the one that catches
     * the mutation the whole precondition table exists to make expensive.
     *
     * `DrizzleNotificationSubjectReader` interrogates the `services` table and nothing
     * else. Declaring a precondition for a kind whose subject is a PAYMENT or an ORDER
     * therefore used to be silent: the reader looked a payment id up in `services`,
     * found no row, returned `false`, and the message was SUPERSEDED and never sent.
     * A customer not told, with a resolved row saying the lane did its job.
     *
     * So this drives the REAL reader over every kind, and requires it to answer the ones
     * declaring a precondition and refuse the ones that do not. Flipping any `false` in
     * `CUSTOMER_NOTIFICATION_PRECONDITIONS` to `true` fails here until the reader learns
     * to read that kind's subject.
     */
    const reader = new DrizzleNotificationSubjectReader(ctx.container.database.db);

    for (const kind of CUSTOMER_NOTIFICATION_KINDS) {
      const asked = reader.stillHolds(
        tenantA,
        kind,
        ctx.container.ids.uuid(),
        ctx.container.clock.now(),
      );
      if (CUSTOMER_NOTIFICATION_PRECONDITIONS[kind]) {
        await expect(asked, `${kind} declares a precondition nothing can answer`).resolves.toBe(
          false,
        );
      } else {
        await expect(asked, `${kind} was answered although it declares none`).rejects.toThrow(
          /stillHolds asked about/,
        );
      }
    }
  });

  it('resolves a send stranded by a process that died, and never re-sends it', async () => {
    /*
     * A row stamped `send_started_at` with no outcome is a message that MAY have
     * arrived. `claimDue` excludes it, so without `reapStranded` it would sit PENDING
     * behind a lease for ever; resolving it to `UNCONFIRMED` is what keeps the lane from
     * silently shrinking, and `UNCONFIRMED` is what stops it being told twice.
     */
    const id = await customer(tenantA, '5009');
    await enqueue(tenantA, id, 'SERVICE_ACTION_SUCCEEDED', ctx.container.ids.uuid());

    await ctx.container.database.db.execute(
      sql`UPDATE customer_notifications SET send_started_at = now(), next_attempt_at = NULL
          WHERE tenant_id = ${tenantA.tenantId}`,
    );

    const report = await sweep(lane());
    expect(report.claimed, 'a stranded send was claimed as due').toBe(0);
    expect(sends).toHaveLength(0);

    const [row] = await rows(tenantA);
    expect(row?.state).toBe('UNCONFIRMED');
    expect(row?.attempts, 'reaping a stranded send spent an attempt').toBe(0);
    expect(row?.send_started_at).toBeNull();
  });

  it('does not claim a BLOCKED customer’s notification, and spends nothing', async () => {
    /*
     * Excluded AT THE QUERY, not skipped afterwards. A row picked up and then declined
     * would either burn an attempt — punishing a customer for a moderation decision that
     * may be reversed — or be skipped without one, returning the same row every tick.
     */
    const id = await customer(tenantA, '5010');
    await enqueue(tenantA, id, 'PAYMENT_REJECTED', ctx.container.ids.uuid());
    await ctx.container.database.db.execute(
      sql`UPDATE customers SET status = 'BLOCKED', blocked_at = now()
          WHERE tenant_id = ${tenantA.tenantId} AND id = ${id}`,
    );

    expect((await sweep(lane())).claimed).toBe(0);
    const [row] = await rows(tenantA);
    expect(row?.state).toBe('PENDING');
    expect(row?.attempts).toBe(0);

    // Unblocking resumes it with nothing to remember.
    await ctx.container.database.db.execute(
      sql`UPDATE customers SET status = 'ACTIVE', blocked_at = NULL
          WHERE tenant_id = ${tenantA.tenantId} AND id = ${id}`,
    );
    expect((await sweep(lane())).delivered).toBe(1);
  });

  it('a stopped tenant is a healthy pass that did nothing, not a throw', async () => {
    /*
     * 4G shipped the opposite and the self-review caught it: a loop that records no
     * progress for a pass that threw makes the worker unhealthy in three minutes, and
     * `botctl update` then rolls the release back after its migration has run.
     */
    const id = await customer(tenantA, '5011');
    await enqueue(tenantA, id, 'PAYMENT_REJECTED', ctx.container.ids.uuid());

    const report = await sweep(lane({ active: false }));
    expect(report).toMatchObject({ claimed: 0, delivered: 0 });
    expect(sends).toHaveLength(0);
    expect((await rows(tenantA))[0]?.state).toBe('PENDING');
  });

  it('never claims another tenant’s notification', async () => {
    const a = await customer(tenantA, '5012');
    const b = await customer(tenantB, '6012');
    await enqueue(tenantA, a, 'PAYMENT_REJECTED', ctx.container.ids.uuid());
    await enqueue(tenantB, b, 'PAYMENT_REJECTED', ctx.container.ids.uuid());

    const report = await sweep(lane());
    expect(report.claimed).toBe(1);
    expect(await rows(tenantB)).toMatchObject([{ state: 'PENDING' }]);
  });

  it('two concurrent passes deliver one message between them', async () => {
    /*
     * Two worker replicas are normal on every rolling update. The claim is a conditional
     * UPDATE re-checking its own predicates, so the loser blocks on the row lock,
     * re-reads `next_attempt_at` after the winner committed and takes nothing.
     */
    const id = await customer(tenantA, '5013');
    const expired = ctx.container.ids.uuid();
    endedOrders.set(expired, 'EXPIRED');
    await enqueue(tenantA, id, 'ORDER_EXPIRED', expired);

    const [first, second] = await Promise.all([sweep(lane()), sweep(lane())]);
    expect(first.claimed + second.claimed, 'both replicas claimed the row').toBe(1);
    expect(sends).toHaveLength(1);
    expect((await rows(tenantA))[0]?.state).toBe('DELIVERED');
  });
});
