import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { profitReportSchema, type ProfitQuery } from '@nexa/contracts';
import { DigitalWorld } from '../support/digital-world';
import { tenantA, type TestContext } from './harness';

/** Digital sales in the profit report, each made and paid through the shop itself. */
describe('digital sales in the profit report', () => {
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
  const report = async (query: Partial<ProfitQuery> = {}) =>
    profitReportSchema.parse(
      await ctx.container.reports.profit(
        tenantA,
        world.owner,
        { range: 'TODAY' },
        { section: 'ALL', ...query },
      ),
    );

  it('counts a sale at its stated cost, and a variant without one as unknown', async () => {
    const token = await world.session(9001);
    const known = await world.variant('با هزینه', { price: 1000, cost: 400, stock: 2 });
    const unknown = await world.variant('بی هزینه', { price: 700 });
    await world.pay(token, await world.order(token, known, 2));
    const without = await world.order(token, unknown);
    await world.pay(token, without);
    const first = await report();
    expect(first.totals).toMatchObject({
      orders: 2,
      netRevenue: '2700',
      revenueWithoutCost: '700',
      directCost: '800',
      grossProfit: '1200',
    });
    expect(first.quality).toMatchObject({ actual: 0, estimated: 1, missing: 1 });
    expect(first.sections.find((one) => one.section === 'DIGITAL')?.lines).toEqual(first.totals);
    expect(first.products.map((row) => [row.title, row.category, row.lines.grossProfit])).toEqual([
      ['با هزینه · یک‌ماهه', 'دستهٔ با هزینه', '1200'],
      ['بی هزینه · یک‌ماهه', 'دستهٔ بی هزینه', '0'],
    ]);
    // A later edit of the variant's cost is not this sale's.
    await world.rows(sql`UPDATE dp_variants SET cost_amount = 999 WHERE id = ${known.variantId}`);
    expect((await report()).totals.directCost).toBe('800');

    const { items } = await ctx.container.reports.ordersWithoutCost(
      tenantA,
      world.owner,
      { range: 'TODAY' },
      { section: 'DIGITAL' },
    );
    expect(items).toMatchObject([
      { orderId: without, section: 'DIGITAL', purpose: 'DIGITAL_PRODUCT', paidMinor: '700' },
    ]);
    await ctx.container.costs.observe(tenantA, world.owner, without, {
      component: 'PROCUREMENT',
      amountMinor: '250',
      currency: 'IRT',
      evidence: 'STATEMENT',
      reference: 'دفتر خرید',
      observedAt: new Date().toISOString(),
      idempotencyKey: randomUUID(),
    });
    expect((await report({ section: 'DIGITAL' })).totals).toMatchObject({
      revenueWithoutCost: '0',
      directCost: '1050',
      grossProfit: '1650',
    });
    expect((await report({ section: 'VPN' })).totals.netRevenue).toBe('0');
  });

  it('gives a refunded order no revenue and keeps the cost that was spent on it', async () => {
    const token = await world.session(9002);
    const order = await world.order(token, await world.variant('پس‌گرفته', { cost: 400 }));
    await world.pay(token, order);
    await world.refund(token, order);
    expect((await report()).totals).toMatchObject({
      listed: '1000',
      refunds: '1000',
      netRevenue: '0',
      directCost: '400',
      grossProfit: '-400',
    });
  });
});
