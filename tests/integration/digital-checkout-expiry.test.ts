import { randomUUID } from 'node:crypto';
import { asId } from '@nexa/contracts';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DIGITAL_CHECKOUT_REVIEW_AFTER_MS } from '../../apps/api/src/modules/commerce/payments/application/digital-stars-lifecycle';
import { digitalCheckout } from '../support/digital-checkout';
import { buildWorld, type World } from './isolation-proof/fixtures';

const MINUTE = 60_000;

/** F-03: an abandoned digital order ends; one Telegram may have charged is looked at. */
describe('the end of an unpaid digital Stars order', () => {
  let world: World;
  beforeAll(async () => {
    world = await buildWorld();
  }, 120_000);
  afterAll(async () => world?.close());

  type Checkout = Awaited<ReturnType<typeof digitalCheckout>>;

  async function at<T>(offsetMs: number, act: () => Promise<T>): Promise<T> {
    const clock = vi
      .spyOn(world.api.container.clock, 'now')
      .mockReturnValue(new Date(Date.now() + offsetMs));
    try {
      return await act();
    } finally {
      clock.mockRestore();
    }
  }
  const sweep = (checkout: Checkout) =>
    checkout.container.paymentExpirySweep.runOnce(checkout.owner.scope);
  const audits = (checkout: Checkout, action: string, entity: string) =>
    checkout.count(
      sql`select count(*) as n from audit_logs where action = ${action} and entity_id = ${entity}`,
    );
  const events = (checkout: Checkout, type: string) =>
    checkout.count(sql`
      select count(*) as n from outbox_messages
      where event_type = ${type} and aggregate_id = ${checkout.confirmed.orderId}
    `);
  const conditions = async (checkout: Checkout, key: string) =>
    (
      await checkout.db.execute(sql`
        select code, resolved_at is not null as resolved from operational_events
        where tenant_id = ${checkout.tenantId} and dedupe_key = ${key}
      `)
    ).rows;

  it('expires an unapproved attempt once, at its deadline, and gives the code back', async () => {
    const checkout = await digitalCheckout(world);
    await checkout.send();
    await at(14 * MINUTE, () => sweep(checkout));
    expect(await checkout.state()).toMatchObject({ order: 'AWAITING_PAYMENT', payment: 'PENDING' });

    const reports = await at(16 * MINUTE, () => Promise.all([sweep(checkout), sweep(checkout)]));
    expect(reports.reduce((n, report) => n + (report.digital?.expired ?? 0), 0)).toBe(1);
    expect(await checkout.state()).toMatchObject({
      order: 'EXPIRED',
      payment: 'EXPIRED',
      stock: 'AVAILABLE',
    });
    expect(await audits(checkout, 'digital_order.expire', checkout.confirmed.orderId)).toBe(1);
    expect(await events(checkout, 'DigitalOrderExpired')).toBe(1);
    // Telegram asks about the old invoice: refused, whatever the clock says.
    expect(await checkout.preCheckout()).toBe(false);
  }, 30_000);

  it('expires an attempt whose invoice was never sent', async () => {
    const checkout = await digitalCheckout(world);
    await at(16 * MINUTE, () => sweep(checkout));
    expect(await checkout.state()).toMatchObject({ order: 'EXPIRED', stock: 'AVAILABLE' });
    const sent = world.telegram.calls.filter((call) => call.method === 'sendInvoice').length;
    await at(16 * MINUTE, () => checkout.container.gatewayPayments.runOnce(checkout.owner.scope));
    expect(world.telegram.calls.filter((call) => call.method === 'sendInvoice')).toHaveLength(sent);
  }, 30_000);

  it('leaves a stopped tenant alone, and another tenant always', async () => {
    const checkout = await digitalCheckout(world);
    await checkout.send();
    const other = world.tenants.HOSTED_2;
    await at(16 * MINUTE, () => checkout.container.paymentExpirySweep.runOnce(other.scope));
    const active = vi.spyOn(checkout.container.tenants, 'scopeIsActive').mockResolvedValue(false);
    try {
      expect(await at(16 * MINUTE, () => sweep(checkout))).toEqual({
        payments: 0,
        orders: 0,
        usernameHolds: 0,
      });
    } finally {
      active.mockRestore();
    }
    expect(await checkout.state()).toMatchObject({ order: 'AWAITING_PAYMENT', payment: 'PENDING' });
    await at(16 * MINUTE, () => sweep(checkout));
  }, 30_000);

  it('settles nothing recorded for a stopped tenant, keeps it due, and settles it once resumed', async () => {
    const checkout = await digitalCheckout(world);
    await checkout.send();
    expect(await checkout.preCheckout()).toBe(true);
    const { container, owner, db } = checkout;
    const paymentId = asId<'PaymentId'>(checkout.confirmed.paymentId!);
    const status = (to: 'ACTIVE' | 'STOPPED') =>
      db.execute(sql`update tenants set status = ${to} where id = ${checkout.tenantId}`);
    const fulfillments = () =>
      checkout.count(sql`
        select count(*) as n from dp_order_fulfillments where order_id = ${checkout.confirmed.orderId}`);
    // The charge is recorded and the process ends before settling it.
    const crashed = vi
      .spyOn(container.gatewayPayments, 'settleRecorded')
      .mockResolvedValueOnce('ERROR');
    await checkout.charge(new Date(Math.floor(Date.now() / 1000) * 1000));
    crashed.mockRestore();
    const recorded = { order: 'AWAITING_PAYMENT', payment: 'PENDING', outcome: null };
    expect(await checkout.state()).toMatchObject(recorded);

    await status('STOPPED');
    try {
      expect(await container.gatewayPayments.settleRecorded(owner.scope, paymentId)).toBe('ERROR');
      expect(await checkout.state()).toMatchObject(recorded);
      expect(await fulfillments()).toBe(0);
      expect(
        await checkout.count(sql`
          select count(*) as n from gateway_invoices
           where payment_id = ${paymentId} and next_inquiry_at is not null`),
      ).toBe(1);
    } finally {
      await status('ACTIVE');
    }

    await at(5 * MINUTE, () => container.gatewayPayments.runOnce(owner.scope));
    const paid = {
      order: 'PAID',
      payment: 'CONFIRMED',
      fulfillment: 'DELIVERED',
      outcome: 'SETTLED',
    };
    expect(await checkout.state()).toMatchObject(paid);
    await container.gatewayPayments.settleRecorded(owner.scope, paymentId);
    expect(await checkout.state()).toMatchObject(paid);
    expect(await fulfillments()).toBe(1);
  }, 40_000);

  it('asks an operator about an approved attempt once, closes nothing, and settles a late report', async () => {
    const checkout = await digitalCheckout(world);
    await checkout.send();
    const chargedAt = new Date(Math.floor(Date.now() / 1000) * 1000);
    expect(await checkout.preCheckout()).toBe(true);
    const key = `payments.gateway_review_unresolved:${checkout.confirmed.paymentId}`;

    // Past the order's deadline but inside the wait: still simply pending.
    await at(20 * MINUTE, () => sweep(checkout));
    expect(await checkout.state()).toMatchObject({ order: 'AWAITING_PAYMENT', payment: 'PENDING' });

    const due = DIGITAL_CHECKOUT_REVIEW_AFTER_MS + 3 * MINUTE;
    await at(due, () => Promise.all([sweep(checkout), sweep(checkout)]));
    await at(due + 5 * 24 * 60 * MINUTE, () => sweep(checkout));
    expect(await checkout.state()).toMatchObject({ order: 'AWAITING_PAYMENT', payment: 'UNKNOWN' });
    expect(await audits(checkout, 'payment.lose_track', checkout.confirmed.paymentId!)).toBe(1);
    expect(await conditions(checkout, key)).toMatchObject([{ resolved: false }]);
    // A second approval would let Telegram charge twice for one order.
    expect(await checkout.preCheckout()).toBe(false);

    await at(due, () => checkout.charge(chargedAt));
    expect(await checkout.state()).toMatchObject({
      order: 'PAID',
      payment: 'CONFIRMED',
      fulfillment: 'DELIVERED',
      outcome: 'SETTLED',
    });
    expect(await conditions(checkout, key)).toMatchObject([{ resolved: true }]);
  }, 40_000);

  it('lets an authorized operator close it, once, and sends a charge found later to review', async () => {
    const checkout = await digitalCheckout(world);
    await checkout.send();
    const chargedAt = new Date(Math.floor(Date.now() / 1000) * 1000);
    expect(await checkout.preCheckout()).toBe(true);
    const { container, owner } = checkout;
    const request = {
      idempotencyKey: randomUUID(),
      paymentId: checkout.confirmed.paymentId,
      note: 'در تراکنش‌های ربات چیزی نبود',
      confirm: 'NO_CHARGE_FOUND',
    };
    const close = (body: object = request, actor = owner.ownerActor, scope = owner.scope) =>
      container.digitalCheckoutReview.close(scope, actor, body);

    // What the order's page offers: nothing before the review, then this payment, then nothing.
    const offered = async (scope = owner.scope, actor = owner.ownerActor) =>
      (await container.digitalAdminOrders.detail(scope, actor, checkout.confirmed.orderId))
        .uncertainPaymentId;

    // Not under review yet; not without the statement; not from another tenant.
    expect(await offered()).toBeNull();
    await expect(close()).rejects.toMatchObject({ kind: 'CONFLICT' });
    await at(DIGITAL_CHECKOUT_REVIEW_AFTER_MS + 3 * MINUTE, () => sweep(checkout));
    expect(await offered()).toBe(checkout.confirmed.paymentId);
    await expect(
      offered(world.tenants.HOSTED_2.scope, world.tenants.HOSTED_2.ownerActor),
    ).rejects.toMatchObject({ kind: 'NOT_FOUND' });
    await expect(close({ ...request, confirm: true })).rejects.toThrow();
    const other = world.tenants.HOSTED_2;
    await expect(close(request, other.ownerActor, other.scope)).rejects.toMatchObject({
      kind: 'CONFLICT',
    });
    await expect(close(request, checkout.actor)).rejects.toMatchObject({
      kind: 'PERMISSION_DENIED',
    });

    const [first, second] = await Promise.all([close(), close()]);
    expect([first, second]).toEqual([{ closed: true }, { closed: true }]);
    expect(await offered()).toBeNull();
    expect(await checkout.state()).toMatchObject({
      order: 'CANCELLED',
      payment: 'FAILED',
      stock: 'AVAILABLE',
      note: request.note,
      resolver: owner.owner.id,
    });
    expect(await audits(checkout, 'digital_order.cancel', checkout.confirmed.orderId)).toBe(1);

    const chargeId = await checkout.charge(chargedAt);
    expect(await checkout.state()).toMatchObject({
      order: 'CANCELLED',
      payment: 'FAILED',
      charge_id: chargeId,
      outcome: 'LATE_COMPLETION',
    });
    expect(
      await container.gatewayPayments.settleRecorded(
        owner.scope,
        asId<'PaymentId'>(checkout.confirmed.paymentId!),
      ),
    ).toBe('LATE');
    expect(
      await checkout.count(sql`
        select count(*) as n from gateway_invoices
         where payment_id = ${checkout.confirmed.paymentId} and next_inquiry_at is null
      `),
    ).toBe(1);
    expect(
      await conditions(checkout, `payments.gateway_charge_unmatched:${chargeId}`),
    ).toMatchObject([{ resolved: false }]);
  }, 40_000);

  it('lets exactly one of an expiry and an approval win', async () => {
    const checkout = await digitalCheckout(world);
    await checkout.send();
    const { container, owner } = checkout;
    const lifecycle = container.paymentExpirySweep;
    // Both at an instant where each is separately allowed is impossible (approval stops two
    // minutes before the deadline), so the race is an approval against a pass that read it due.
    const [approved] = await Promise.all([
      checkout.preCheckout(),
      at(0, () => lifecycle.runOnce(owner.scope)),
    ]);
    expect(approved).toBe(true);
    await at(16 * MINUTE, () => lifecycle.runOnce(owner.scope));
    expect(await checkout.state()).toMatchObject({ order: 'AWAITING_PAYMENT', payment: 'PENDING' });
  }, 30_000);
});
