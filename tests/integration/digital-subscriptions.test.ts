import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  DIGITAL_SHOP_ROUTES,
  digitalSubscriptionDetailSchema,
  digitalSubscriptionListSchema,
  miniAppPath,
  type FeatureFlagKey,
} from '@nexa/contracts';
import { DigitalWorld, type SampleVariant } from '../support/digital-world';
import { adminActorFor, createAdmin, tenantA, tenantB, type TestContext } from './harness';

const DAY = 86_400_000;

/** Periods, reminders and warranty tickets of delivered digital orders, over the real relay. */
describe('digital subscriptions and warranty', () => {
  let ctx: TestContext;
  let world: DigitalWorld;
  beforeAll(async () => {
    world = await DigitalWorld.start();
    ctx = world.ctx;
  }, 120_000);
  afterAll(async () => {
    await world?.close();
  });
  beforeEach(async () => {
    await ctx.reset();
    await world.open();
  });
  const subscriptions = () => ctx.container.digitalSubscriptions;
  const flag = (key: FeatureFlagKey, enabled: boolean) =>
    ctx.container.featureFlags.set(tenantA, world.owner, {
      key,
      enabled,
      expectedVersion: null,
      idempotencyKey: randomUUID(),
      confirmKey: key,
      reason: 'subscription test',
    });
  let buyer = 8000;
  /** Another customer each time: a login may be used once. */
  const bought = async (sample: SampleVariant, telegramId = (buyer += 1)) => {
    const token = await world.session(telegramId);
    const orderId = await world.order(token, sample);
    await world.pay(token, orderId);
    await world.relay();
    return { token, orderId };
  };
  const row = async (orderId: string) =>
    (await world.rows(sql`SELECT * FROM dp_subscriptions WHERE order_id = ${orderId}`))[0];
  const steps = async () =>
    (
      await world.rows(sql`SELECT r.days, n.kind FROM dp_subscription_reminders r
        LEFT JOIN customer_notifications n ON n.subject_id = r.id ORDER BY r.created_at, r.days DESC`)
    ).map((one) => [one['days'], one['kind']]);
  /** Moves a period so that `days` are left, as if it had been set long ago. */
  const left = (orderId: string, days: number) =>
    world.rows(sql`UPDATE dp_subscriptions SET delivered_at = now() - interval '40 days',
        starts_at = now() - interval '40 days', period_set_at = now() - interval '40 days',
        ends_at = now() + make_interval(secs => ${days * 86_400 - 60}) WHERE order_id = ${orderId}`);

  it('exports only matching subscriptions in the tenant', async () => {
    const one = await bought(await world.variant('اشتراک صادرات', { days: 30 }));
    const other = await bought(
      await world.variant('اشتراک دیگر', { days: 30, start: 'ACTIVATION' }),
    );
    const exported = await subscriptions().exportRows(tenantA, world.owner, { state: 'ACTIVE' });
    expect(exported.map((item) => item.orderId)).toContain(one.orderId);
    expect(exported.map((item) => item.orderId)).not.toContain(other.orderId);
    await expect(
      subscriptions().exportRows(tenantA, world.owner, { cursor: 'bad' }),
    ).rejects.toThrow();
  });

  it('starts a period at the completed delivery and never at the payment', async () => {
    const instant = await bought(await world.variant('فوری', { days: 30 }));
    const opened = await row(instant.orderId);
    const start = new Date(String(opened?.['starts_at'])).getTime();
    expect(new Date(String(opened?.['ends_at'])).getTime() - start).toBe(30 * DAY);

    const byHand = await bought(await world.variant('دستی', { days: 30, strategy: 'MANUAL' }));
    expect(await row(byHand.orderId)).toBeUndefined();
    expect((await world.detail(byHand.token, byHand.orderId)).subscription).toBeNull();
    // Paid two days before an operator got to it: those days are not taken from the customer.
    await world.rows(sql`UPDATE dp_order_fulfillments SET settled_at = now() - interval '2 days'
      WHERE order_id = ${byHand.orderId}`);
    await world.deliver(byHand.orderId);
    await world.relay();
    const delivered = new Date(String((await row(byHand.orderId))?.['starts_at'])).getTime();
    expect(Date.now() - delivered).toBeLessThan(60_000);
    expect(await world.detail(byHand.token, byHand.orderId)).toMatchObject({
      subscription: { state: 'ACTIVE' },
    });
    // The same events again open nothing new and move no date.
    const before = await row(byHand.orderId);
    await world.rows(sql`TRUNCATE processed_messages`);
    await world.rows(sql`UPDATE outbox_messages SET published_at = NULL, next_attempt_at = NULL`);
    await world.relay();
    expect(await row(byHand.orderId)).toEqual(before);

    const untimed = await bought(await world.variant('بی‌مدت'));
    expect(await row(untimed.orderId)).toBeUndefined();
  });

  it('waits for a confirmed activation, which is neither before the delivery nor in the future', async () => {
    const { token, orderId } = await bought(
      await world.variant('فعال‌سازی', { days: 30, start: 'ACTIVATION' }),
    );
    expect((await world.detail(token, orderId)).subscription).toEqual({
      state: 'PENDING',
      startsAt: null,
      endsAt: null,
    });
    const activate = (startsAt: Date, idempotencyKey: string = randomUUID()) =>
      subscriptions().activate(tenantA, world.owner, {
        orderId,
        startsAt: startsAt.toISOString(),
        idempotencyKey,
      });
    await expect(activate(new Date(Date.now() - DAY))).rejects.toMatchObject({
      details: { reason: 'START_OUT_OF_RANGE' },
    });
    await expect(activate(new Date(Date.now() + DAY))).rejects.toMatchObject({
      details: { reason: 'START_OUT_OF_RANGE' },
    });
    const [key, at] = [randomUUID(), new Date()];
    const first = digitalSubscriptionDetailSchema.parse(await activate(at, key));
    expect(first).toMatchObject({
      activatedBy: 'digital-owner',
      subscription: { state: 'ACTIVE', startsAt: at.toISOString() },
    });
    expect(await activate(at, key)).toEqual(first);
    await expect(activate(new Date())).rejects.toMatchObject({
      details: { reason: 'ALREADY_STARTED' },
    });
    // A later edit of the product's own rule is not this order's.
    await world.rows(sql`UPDATE dp_variants SET period_start = 'DELIVERY', duration_days = 5`);
    expect((await row(orderId))?.['duration_days']).toBe(30);
  });

  it('sends only the latest due step, once, and none that was due before the period was set', async () => {
    const { orderId } = await bought(await world.variant('یادآور', { days: 30 }));
    expect(await subscriptions().runOnce(tenantA)).toBe(0);
    // Set just now with two days left, as an upgrade or a correction does: nothing is owed for 7 and 3.
    await left(orderId, 2);
    await world.rows(sql`UPDATE dp_subscriptions SET period_set_at = now()`);
    expect(await subscriptions().runOnce(tenantA)).toBe(0);
    // Running all along: 7 and 3 are both past, and only 3 is news.
    await left(orderId, 3);
    const passes = await Promise.all([1, 2, 3].map(() => subscriptions().runOnce(tenantA)));
    expect(passes.reduce((sum, told) => sum + told, 0)).toBe(1);
    expect(await steps()).toEqual([[3, 'DIGITAL_SUBSCRIPTION_ENDING']]);
    expect(await subscriptions().runOnce(tenantA)).toBe(0);
    // The end itself is silent unless its own notice is on.
    await world.rows(
      sql`UPDATE dp_subscription_reminders SET ends_at = now() - interval '1 minute'`,
    );
    await world.rows(sql`UPDATE dp_subscriptions s SET ends_at = r.ends_at
      FROM dp_subscription_reminders r WHERE r.order_id = s.order_id`);
    expect(await subscriptions().runOnce(tenantA)).toBe(0);
    await flag('digital_subscription_ended_notice', true);
    expect(await subscriptions().runOnce(tenantA)).toBe(1);
    expect(await subscriptions().runOnce(tenantA)).toBe(0);
    expect((await steps()).at(-1)).toEqual([0, 'DIGITAL_SUBSCRIPTION_ENDED']);
  });

  it('follows the product’s own days, the switches and the customer’s own choice', async () => {
    const sample = await world.variant('سفارشی', { days: 30 });
    const { orderId } = await bought(sample);
    await left(orderId, 10);
    expect(await subscriptions().runOnce(tenantA)).toBe(0);
    await world.rows(sql`UPDATE dp_variants SET reminder_days = '{}'`);
    await left(orderId, 1);
    expect(await subscriptions().runOnce(tenantA)).toBe(0);
    await world.rows(sql`UPDATE dp_variants SET reminder_days = '{10}'`);
    await left(orderId, 10);
    const held = async (work: () => Promise<unknown>, undo: () => Promise<unknown>) => {
      await work();
      expect(await subscriptions().runOnce(tenantA)).toBe(0);
      await undo();
    };
    await held(
      () =>
        subscriptions().setReminders(tenantA, world.owner, {
          orderId,
          enabled: false,
          idempotencyKey: randomUUID(),
        }),
      () =>
        subscriptions().setReminders(tenantA, world.owner, {
          orderId,
          enabled: true,
          idempotencyKey: randomUUID(),
        }),
    );
    await flag('customer_reminder_opt_out', true);
    await held(
      () => world.rows(sql`UPDATE customers SET reminders_opt_out_at = now()`),
      () => world.rows(sql`UPDATE customers SET reminders_opt_out_at = NULL`),
    );
    await held(
      () =>
        world.rows(sql`INSERT INTO feature_flag_states (id, tenant_id, flag_key, enabled, version)
        VALUES (${randomUUID()}, ${tenantA.tenantId}, 'digital_subscription_reminders', false, 1)`),
      () =>
        world.rows(
          sql`DELETE FROM feature_flag_states WHERE flag_key = 'digital_subscription_reminders'`,
        ),
    );
    expect(await subscriptions().runOnce(tenantB)).toBe(0);
    expect(await subscriptions().runOnce(tenantA)).toBe(1);
  });

  it('tells the customer what is left when it is sent, and nothing about an order taken back', async () => {
    const { token, orderId } = await bought(await world.variant('پیام', { days: 30 }));
    await left(orderId, 3);
    expect(await subscriptions().runOnce(tenantA)).toBe(1);
    world.sent.length = 0;
    await ctx.container.customerNotificationLoop.tick();
    const texts = () => world.sent.map((one) => String(one.body['text'] ?? ''));
    expect(texts().filter((text) => text.includes('پیام'))).toHaveLength(1);
    expect(texts().join()).toContain('3 روز تا پایان اشتراک پیام');

    await left(orderId, 1);
    expect(await subscriptions().runOnce(tenantA)).toBe(1);
    await world.refund(token, orderId);
    world.sent.length = 0;
    await ctx.container.customerNotificationLoop.tick();
    expect(texts().join()).not.toContain('روز تا پایان اشتراک');
    expect((await world.detail(token, orderId)).subscription?.state).toBe('CANCELLED');
    expect(await subscriptions().runOnce(tenantA)).toBe(0);
  });

  it('corrects an end once, against the end the operator saw, with the reason on record', async () => {
    const { orderId } = await bought(await world.variant('اصلاح', { days: 30 }));
    const { subscription } = await subscriptions().detail(tenantA, world.owner, orderId);
    const endsAt = new Date(Date.parse(subscription.endsAt ?? '') + 7 * DAY).toISOString();
    const correct = (expectedEndsAt: string | null, to = endsAt) =>
      subscriptions().correctEnd(tenantA, world.owner, {
        orderId,
        expectedEndsAt,
        endsAt: to,
        reason: 'قطعی سرویس',
        idempotencyKey: randomUUID(),
      });
    const both = await Promise.allSettled([
      correct(subscription.endsAt),
      correct(subscription.endsAt),
    ]);
    expect(both.map((one) => one.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(await subscriptions().detail(tenantA, world.owner, orderId)).toMatchObject({
      subscription: { endsAt },
      correction: { by: 'digital-owner', reason: 'قطعی سرویس' },
    });
    await expect(correct(endsAt, subscription.startsAt ?? '')).rejects.toMatchObject({
      details: { reason: 'END_OUT_OF_RANGE' },
    });
    const audits = await world.rows(sql`SELECT before, after FROM audit_logs
      WHERE action = 'digital_subscription.correct_end' AND result = 'SUCCESS'`);
    expect(audits).toMatchObject([{ before: { endsAt: subscription.endsAt }, after: { endsAt } }]);
  });

  it('lists by state, customer and code, and keeps names and changes to those allowed', async () => {
    const sample = await world.variant('فهرست', { days: 30, stock: 2 });
    const one = await bought(sample, 8101);
    const two = await bought(sample, 8102);
    await left(two.orderId, 2);
    const list = async (query: object, actor = world.owner) =>
      digitalSubscriptionListSchema.parse(await subscriptions().list(tenantA, actor, query));
    expect(await list({})).toMatchObject({
      totals: { ACTIVE: 1, ENDING: 1, ENDED: 0, PENDING: 0, CANCELLED: 0 },
    });
    expect((await list({ state: 'ENDING' })).items.map((item) => item.orderId)).toEqual([
      two.orderId,
    ]);
    const page = await list({ limit: 1 });
    const next = await list({ limit: 1, cursor: page.nextCursor ?? '' });
    expect([...page.items, ...next.items].map((item) => item.orderId).sort()).toEqual(
      [one.orderId, two.orderId].sort(),
    );
    expect(next.nextCursor).toBeNull();
    const code = page.items[0]?.orderCode ?? '';
    expect((await list({ search: code })).items).toHaveLength(1);
    expect((await list({ search: '8101' })).items.map((item) => item.orderId)).toEqual([
      one.orderId,
    ]);

    const reader = adminActorFor(
      await createAdmin(ctx.container, tenantA, { username: 'reader', roleKeys: [] }),
    );
    await expect(list({}, reader)).rejects.toMatchObject({ kind: 'PERMISSION_DENIED' });
    await world.rows(sql`INSERT INTO admin_permission_overrides
      (tenant_id, admin_id, permission_key, effect, reason)
      VALUES (${tenantA.tenantId}, ${reader.id}, 'digital.orders.view', 'GRANT', 't')`);
    expect((await list({}, reader)).items.every((item) => item.customer === null)).toBe(true);
    expect((await list({ search: '8101' }, reader)).items).toEqual([]);
    expect((await list({ search: code }, reader)).items).toHaveLength(1);
    expect(await subscriptions().exportRows(tenantA, reader, { search: '8101' })).toEqual([]);
    expect(await subscriptions().exportRows(tenantA, reader, { search: code })).toMatchObject([
      { orderCode: code, customer: null },
    ]);
    await expect(
      subscriptions().setReminders(tenantA, reader, {
        orderId: one.orderId,
        enabled: false,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ kind: 'PERMISSION_DENIED' });
    await expect(subscriptions().detail(tenantB, world.owner, one.orderId)).rejects.toThrow();
  });

  it('gives an order delivered before the upgrade its period, counted from its delivery', async () => {
    const { orderId } = await bought(
      await world.variant('قدیمی', { days: 30, strategy: 'MANUAL' }),
    );
    await world.deliver(orderId);
    await world.relay();
    const { readFileSync } = await import('node:fs');
    const migration = readFileSync('apps/api/drizzle/0456_digital_subscriptions.sql', 'utf8');
    const backfill = migration.slice(migration.indexOf('INSERT INTO "dp_subscriptions"'));
    const before = await row(orderId);
    await world.rows(sql`DELETE FROM dp_subscriptions`);
    await world.rows(sql.raw(backfill));
    const after = await row(orderId);
    for (const column of [
      'starts_at',
      'ends_at',
      'delivered_at',
      'duration_days',
      'period_start',
    ]) {
      expect(after?.[column]).toEqual(before?.[column]);
    }
    // Run again it changes nothing.
    await world.rows(sql.raw(backfill));
    expect(await row(orderId)).toEqual(after);
  });

  describe('warranty', () => {
    const ask = (token: string, orderId: string, reason = 'broken') =>
      world.call('POST', miniAppPath(DIGITAL_SHOP_ROUTES.warranty, { orderId }), token, {
        reason,
        idempotencyKey: randomUUID(),
      });

    it('opens one support ticket about the order, however often it is asked', async () => {
      const { token, orderId } = await bought(await world.variant('ضمانتی', { warrantyDays: 7 }));
      expect(await world.detail(token, orderId)).toMatchObject({ mayClaimWarranty: true });
      const answers = await Promise.all([ask(token, orderId), ask(token, orderId, 'other')]);
      expect(answers.map((one) => one.status)).toEqual([200, 200]);
      const found = await world.rows(sql`SELECT t.id, t.order_id, m.body FROM tickets t
        JOIN ticket_messages m ON m.ticket_id = t.id`);
      expect(found).toHaveLength(1);
      expect(found[0]?.['order_id']).toBe(orderId);
      expect(String(found[0]?.['body'])).toContain('ضمانتی');
      expect(answers.map((one) => one.body)).toEqual([
        { ticketId: found[0]?.['id'] },
        { ticketId: found[0]?.['id'] },
      ]);
      expect((await world.detail(token, orderId)).mayClaimWarranty).toBe(false);
      // Closed, and still covered: it may be asked again.
      await world.rows(sql`UPDATE tickets SET status = 'CLOSED', closed_at = now()`);
      expect((await world.detail(token, orderId)).mayClaimWarranty).toBe(true);
    });

    it('refuses an order that is not covered, is over, is not delivered or is another customer’s', async () => {
      const plain = await bought(await world.variant('بی‌ضمانت'));
      expect((await ask(plain.token, plain.orderId)).status).toBe(409);
      expect(await world.detail(plain.token, plain.orderId)).toMatchObject({
        warrantyUntil: null,
        mayClaimWarranty: false,
      });
      const waiting = await bought(
        await world.variant('در صف', { warrantyDays: 7, strategy: 'MANUAL' }),
      );
      expect((await ask(waiting.token, waiting.orderId)).status).toBe(409);
      const covered = await bought(await world.variant('دارای ضمانت', { warrantyDays: 7 }));
      const stranger = await world.session(8999);
      expect((await ask(stranger, covered.orderId)).status).toBe(404);
      await world.rows(sql`UPDATE dp_order_fulfillments SET settled_at = now() - interval '7 days'
        WHERE order_id = ${covered.orderId}`);
      expect((await ask(covered.token, covered.orderId)).status).toBe(409);
      expect(await world.rows(sql`SELECT id FROM tickets`)).toHaveLength(0);
    });
  });
});
