import { sql } from 'drizzle-orm';
import { TELEGRAM_CHARGE_CLOCK_SKEW_MS } from '@nexa/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { starsChargeTime } from '../../apps/api/src/modules/commerce/payments/domain/telegram-stars';
import { digitalCheckout } from '../support/digital-checkout';
import { buildWorld, type World } from './isolation-proof/fixtures';

/** F-01: a clock a few seconds behind Telegram's must not turn a paid order into a refund. */
describe('the charge time of a digital Stars payment', () => {
  let world: World;
  beforeAll(async () => {
    world = await buildWorld();
  }, 120_000);
  afterAll(async () => world?.close());

  const now = () => new Date(Math.floor(Date.now() / 1000) * 1000);
  const seconds = (at: Date, n: number) => new Date(at.getTime() + n * 1000);

  it('believes a date within the tolerance exactly as stated, and nothing past it', () => {
    const at = new Date('2026-12-21T10:00:00.000Z');
    expect(starsChargeTime(at, at)).toBe(at);
    expect(starsChargeTime(seconds(at, -600), at)).toEqual(seconds(at, -600));
    const edge = new Date(at.getTime() + TELEGRAM_CHARGE_CLOCK_SKEW_MS);
    expect(starsChargeTime(edge, at)).toBe(edge);
    expect(starsChargeTime(new Date(edge.getTime() + 1), at)).toBeNull();
    expect(starsChargeTime(undefined, at)).toBeNull();
  });

  for (const skew of [0, 1, 2, 30]) {
    it(`delivers a charge Telegram dates ${skew} s ahead of this host, and keeps its date`, async () => {
      const checkout = await digitalCheckout(world);
      await checkout.send();
      expect(await checkout.preCheckout()).toBe(true);
      const stated = seconds(now(), skew);
      const chargeId = await checkout.charge(stated);
      const paid = await checkout.state();
      expect(paid).toMatchObject({
        order: 'PAID',
        payment: 'CONFIRMED',
        fulfillment: 'DELIVERED',
        stock: 'ALLOCATED',
        outcome: 'SETTLED',
      });
      expect(new Date(String(paid['charge_at'])).getTime()).toBe(stated.getTime());

      // Telegram redelivers; nothing is settled, delivered or audited twice.
      await checkout.charge(stated, chargeId);
      expect(await checkout.state()).toEqual(paid);
      expect(
        await checkout.count(sql`
          select count(*) as n from audit_logs
          where entity_id = ${checkout.confirmed.orderId} and action = 'digital_order.settle'
        `),
      ).toBe(1);
    }, 30_000);
  }

  it('sends an undated and an implausibly dated charge to the refund path, never to nothing', async () => {
    for (const stated of [null, seconds(now(), 3600)]) {
      const checkout = await digitalCheckout(world);
      await checkout.send();
      expect(await checkout.preCheckout()).toBe(true);
      const chargeId = await checkout.charge(stated);
      expect(await checkout.state()).toMatchObject({
        order: 'PAID',
        payment: 'CONFIRMED',
        fulfillment: 'REFUND_REQUESTED',
        charge_at: null,
        charge_id: chargeId,
      });
      const [audit] = (
        await checkout.db.execute(sql`
          select after from audit_logs
          where entity_id = ${checkout.confirmed.paymentId}
            and action = 'gateway_invoice.payment_recorded'
        `)
      ).rows;
      expect(audit?.['after']).toMatchObject({
        providerChargeAt: null,
        statedChargeAt: stated?.toISOString() ?? null,
      });
    }
  }, 40_000);

  it('still tells a truly late charge from a late update about a timely one', async () => {
    const approved = async () => {
      const checkout = await digitalCheckout(world);
      await checkout.send();
      expect(await checkout.preCheckout()).toBe(true);
      return checkout;
    };
    const late = await approved();
    const timely = await approved();
    const chargedAt = now();
    const afterDeadline = seconds(chargedAt, 20 * 60);
    const clock = vi.spyOn(world.api.container.clock, 'now').mockReturnValue(afterDeadline);
    try {
      await late.charge(afterDeadline);
      await timely.charge(chargedAt);
    } finally {
      clock.mockRestore();
    }
    const settledLate = await late.state();
    expect(settledLate).toMatchObject({ order: 'PAID', fulfillment: 'REFUND_REQUESTED' });
    expect(settledLate['charge_at']).not.toBeNull();
    // Its stock hold has lapsed but the code is still there, so the timely charge is delivered.
    expect(await timely.state()).toMatchObject({ order: 'PAID', fulfillment: 'DELIVERED' });
  }, 40_000);

  it('copies the variant’s own cost at the sale, once, and none onto an order it refunds', async () => {
    const cost = async (paidAt: (at: Date) => Date | null) => {
      const checkout = await digitalCheckout(world, { amountMinor: 700n, currency: 'IRT' });
      // Edited after the customer confirmed: not this order's cost.
      await checkout.db.execute(
        sql`update dp_variants set cost_amount = 900 where id = ${checkout.variant}`,
      );
      await checkout.send();
      await checkout.preCheckout();
      const stated = paidAt(now());
      const chargeId = await checkout.charge(stated);
      await checkout.charge(stated, chargeId);
      return (
        await checkout.db.execute(sql`
          select s.status, l.source, l.component, l.amount::text, l.converted_amount::text as converted
          from order_cost_snapshots s left join order_cost_lines l using (tenant_id, order_id)
          where s.order_id = ${checkout.confirmed.orderId}`)
      ).rows;
    };
    expect(await cost((at) => at)).toEqual([
      {
        status: 'RECORDED',
        source: 'DIGITAL_VARIANT',
        component: 'PROCUREMENT',
        amount: '700',
        converted: '700',
      },
    ]);
    expect(await cost(() => null)).toEqual([]);
  }, 40_000);
});
