import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DIGITAL_SHOP_ROUTES, miniAppPath, type SettingKey } from '@nexa/contracts';
import { DigitalWorld } from '../support/digital-world';
import { tenantA, type TestContext } from './harness';

/** What the operations log group is told about the digital shop, through the real relay and lane. */
describe('the digital shop’s reports to the operations log group', () => {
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
    await ctx.container.featureFlags.set(tenantA, world.owner, {
      key: 'ops_notifications',
      enabled: true,
      expectedVersion: null,
      idempotencyKey: randomUUID(),
      confirmKey: 'ops_notifications',
      reason: 'digital reports test',
    });
  });
  const setting = (key: string, value: unknown) =>
    ctx.container.settingsService.set(tenantA, world.owner, {
      key: key as SettingKey,
      value,
      expectedVersion: null,
      idempotencyKey: randomUUID(),
    });
  const told = async () =>
    (await world.reports()).map(({ template, topic }) => [
      template.replace('ops.digital.', ''),
      topic,
    ]);

  it('reports an automatic sale once in each topic it belongs to, and nothing of what was delivered', async () => {
    const token = await world.session(7001);
    const order = await world.order(token, await world.variant('کارت نمونه', { price: 5000 }));
    await world.pay(token, order);
    await world.relay();
    const expected = [
      ['order_new', 'DIGITAL_ORDERS'],
      ['payment_confirmed', 'DIGITAL_PAYMENTS'],
      ['delivered_auto', 'DIGITAL_DELIVERY'],
    ];
    expect(await told()).toEqual(expected);
    // A relay that lost its claims hands every event over again: nothing new is written.
    await world.rows(sql`TRUNCATE processed_messages`);
    await world.rows(sql`UPDATE outbox_messages SET published_at = NULL, next_attempt_at = NULL`);
    await world.relay();
    expect(await told()).toEqual(expected);

    const everything = (await world.reports()).map(({ text }) => text).join('\n');
    expect(everything).toContain('کارت نمونه');
    expect(everything).toContain('5000');
    for (const secret of ['SECRET-CODE', '6037991100000001', 'دیده شد', 'بانک آزمایشی']) {
      expect(everything).not.toContain(secret);
    }
  });

  it('reports a hand-made delivery when it is needed and when it is done, and a refund asked and made', async () => {
    const token = await world.session(7002);
    const order = await world.order(token, await world.variant('دستی', { strategy: 'MANUAL' }));
    await world.pay(token, order);
    await world.deliver(order);
    expect(
      (
        await world.call(
          'POST',
          miniAppPath(DIGITAL_SHOP_ROUTES.refund, { orderId: order }),
          token,
          { reason: 'متن خصوصی مشتری' },
        )
      ).status,
    ).toBe(200);
    await world.relay();
    expect(await told()).toEqual([
      ['order_new', 'DIGITAL_ORDERS'],
      ['payment_confirmed', 'DIGITAL_PAYMENTS'],
      ['delivery_needed', 'DIGITAL_DELIVERY'],
      ['delivery_done', 'DIGITAL_DELIVERY'],
      ['refund_requested', 'DIGITAL_REFUNDS'],
    ]);
    const everything = (await world.reports()).map(({ text }) => text).join('\n');
    expect(everything).not.toContain('SECRET-DELIVERY');
    expect(everything).not.toContain('متن خصوصی مشتری');
  });

  it('reports a delivery given up and the refund that follows it, naming where the money went', async () => {
    const token = await world.session(7003);
    const order = await world.order(token, await world.variant('پس‌داده', { strategy: 'MANUAL' }));
    await world.pay(token, order);
    await world.refund(token, order);
    await world.relay();
    expect((await told()).slice(2)).toEqual([
      ['delivery_needed', 'DIGITAL_DELIVERY'],
      ['refund_requested', 'DIGITAL_REFUNDS'],
      ['delivery_failed', 'DIGITAL_DELIVERY'],
      ['refund_done', 'DIGITAL_REFUNDS'],
    ]);
    const done = (await world.reports()).at(-1);
    expect(done?.text).toContain('بیرون از ربات');
  });

  it('reports a receipt to review and a rejected payment in the digital payments topic, and never in the VPN one', async () => {
    const token = await world.session(7004);
    const order = await world.order(token, await world.variant('با رسید'));
    const at = (route: string) => miniAppPath(route, { orderId: order });
    await world.call('POST', at(DIGITAL_SHOP_ROUTES.pay), token, { method: 'MANUAL_TRANSFER' });
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(64, 7),
    ]);
    expect(
      (
        await world.call('POST', at(DIGITAL_SHOP_ROUTES.receipt), token, {
          mimeType: 'image/png',
          imageBase64: png.toString('base64'),
        })
      ).status,
    ).toBe(200);
    const paymentId = (await world.detail(token, order)).payment?.id ?? '';
    await ctx.container.digitalPaymentService.rejectManualTransfer(
      tenantA,
      world.owner,
      paymentId,
      { note: 'رسید ناخوانا بود', idempotencyKey: randomUUID() },
    );
    await world.relay();
    expect(await told()).toEqual([
      ['order_new', 'DIGITAL_ORDERS'],
      ['receipt_waiting', 'DIGITAL_PAYMENTS'],
      ['payment_problem', 'DIGITAL_PAYMENTS'],
    ]);
  });

  it('obeys each report’s own switch and the topic an administrator chose for it', async () => {
    await setting('ops.log.disabled_types', ['DIGITAL_ORDER_NEW']);
    await setting('ops.log.type_topics', {
      DIGITAL_PAID: 'PAYMENTS',
      // Not a digital type, and a topic of a later release: both read as if they were not there.
      PAYMENT_ORDER: 'SYSTEM',
      DIGITAL_DELIVERED_AUTO: 'LATER_TOPIC',
    });
    const token = await world.session(7005);
    await world.pay(token, await world.order(token, await world.variant('مسیر')));
    await world.relay();
    expect(await told()).toEqual([
      ['payment_confirmed', 'PAYMENTS'],
      ['delivered_auto', 'DIGITAL_DELIVERY'],
    ]);
  });

  it('writes the digital lane’s own alerts under one type, and leaves every other alert where it was', async () => {
    const raise = (code: string, context: Record<string, unknown>) =>
      ctx.container.opsLog.record(tenantA, {
        code,
        severity: 'WARN',
        message: 'A test condition.',
        dedupeKey: randomUUID(),
        context,
      });
    await raise('payments.gateway_test', { businessDomain: 'DIGITAL' });
    await raise('payments.gateway_test', {});
    const found =
      await world.rows(sql`SELECT template_key AS key, destination ->> 'opsTopic' AS topic
      FROM notifications ORDER BY created_at, id`);
    expect(found).toEqual([
      { key: 'ops.digital.alert', topic: 'ERRORS' },
      { key: 'ops.notification.operational_event', topic: 'PAYMENTS' },
    ]);
  });
});
