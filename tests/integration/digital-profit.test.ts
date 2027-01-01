import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { money, profitReportSchema, type ProfitQuery } from '@nexa/contracts';
import { DigitalWorld } from '../support/digital-world';
import { adminActorFor, createAdmin, tenantA, type TestContext } from './harness';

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
    expect(first.audiences).toMatchObject([
      { section: 'DIGITAL', lines: { orders: 2, operatingProfit: '1200' } },
    ]);
    expect(first.sections.find((one) => one.section === 'DIGITAL')?.lines).toEqual(first.totals);
    expect(first.products.map((row) => [row.title, row.category, row.lines.grossProfit])).toEqual([
      ['با هزینه · یک‌ماهه', 'دستهٔ با هزینه', '1200'],
      ['بی هزینه · یک‌ماهه', 'دستهٔ بی هزینه', '0'],
    ]);
    // Excluding every order before pricing must keep the original currency choices.
    const empty = await report({ section: 'VPN', currency: 'USD' });
    expect(empty.currencies).toEqual(first.currencies);
    expect(empty.currencies).toContain('IRT');
    expect(empty.products).toEqual([]);
    expect(empty.totals.orders).toBe(0);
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

  it('keeps the page and timeline export equal for more than one line on a refunded order', async () => {
    const token = await world.session(9002);
    const order = await world.order(token, await world.variant('چند ردیف', { cost: 400 }));
    await world.pay(token, order);
    await world.refund(token, order);
    // Today checkout creates one line, but the schema also admits historical multi-line orders.
    await world.rows(sql`INSERT INTO dp_order_lines
      SELECT (jsonb_populate_record(NULL::dp_order_lines,
        to_jsonb(l) || jsonb_build_object('id', gen_random_uuid(), 'variant_title', 'another'))).*
        FROM dp_order_lines l WHERE tenant_id = ${tenantA.tenantId} AND order_id = ${order}`);
    const current = await report({ section: 'DIGITAL', granularity: 'DAY' });
    const file = await ctx.container.reports.export(
      tenantA,
      world.owner,
      { range: 'TODAY' },
      'PROFIT',
      'csv',
      'DAY',
    );
    const [header = '', ...rows] = new TextDecoder().decode(file.bytes).trim().split('\r\n');
    const columns = header.split(',');
    const cell = (row: string, title: string) => row.split(',')[columns.indexOf(title)];
    const digital = rows.find(
      (row) => cell(row, 'بخش') === 'DIGITAL' && cell(row, 'واحد پول') === 'IRT',
    );
    expect(digital).toBeDefined();
    expect(cell(digital!, 'هزینهٔ مستقیم')).toBe(current.totals.directCost);
    expect(cell(digital!, 'سود نهایی')).toBe(current.totals.operatingProfit);
  });

  it('uses the buyer tier at checkout even if the product had no tier price and the tier was renamed', async () => {
    const telegramId = '9004';
    const token = await world.session(Number(telegramId));
    const [buyer] = await world.rows(sql`SELECT id FROM customers
      WHERE tenant_id = ${tenantA.tenantId} AND telegram_user_id = ${telegramId}`);
    const tier = await ctx.container.resellersAdmin.createTier(tenantA, world.owner, {
      idempotencyKey: randomUUID(),
      write: {
        name: 'سطح قبلی',
        pricingMode: 'PERCENTAGE_DISCOUNT',
        discountPercentage: 10,
        creditLimit: money(0n, 'IRT'),
      },
    });
    await ctx.container.resellersAdmin.register(tenantA, world.owner, {
      idempotencyKey: randomUUID(),
      customerId: String(buyer?.['id']),
      write: { tierId: tier.id, pricingMode: 'TIER', discountPercentage: null, creditLimit: null },
    });
    const orderId = await world.order(
      token,
      await world.variant('محصول با قیمت عادی', { cost: 400 }),
    );
    await world.rows(sql`UPDATE reseller_tiers SET name = 'سطح تازه'
      WHERE tenant_id = ${tenantA.tenantId} AND id = ${tier.id}`);
    await world.pay(token, orderId);
    expect((await report({ section: 'DIGITAL' })).audiences).toMatchObject([
      {
        key: `DIGITAL:${tier.id}`,
        title: 'سطح قبلی',
        lines: { orders: 1, operatingProfit: '600' },
      },
    ]);
  });

  it('reads a customer who bought from both sections as one customer', async () => {
    const token = await world.session(9003);
    const order = await world.order(
      token,
      await world.variant('هوش مصنوعی', { price: 700, stock: 2 }),
      2,
    );
    await world.pay(token, order);
    const back = await world.order(token, await world.variant('پس‌گرفته', { price: 500 }));
    await world.pay(token, back);
    await world.refund(token, back);
    const [row] = await world.rows(sql`SELECT customer_id FROM orders WHERE id = ${order}`);
    const customer = String(row?.['customer_id']);
    const [panel, product, vpn] = [randomUUID(), randomUUID(), randomUUID()];
    await world.rows(sql`INSERT INTO panels (id, tenant_id, name, provider_type, base_url, status)
      VALUES (${panel}, ${tenantA.tenantId}, 'P', 'sanaei', 'https://p.example.test', 'ACTIVE')`);
    await world.rows(sql`INSERT INTO products (id, tenant_id, title, status, duration_days,
        traffic_bytes, panel_id, price_amount, price_currency)
      VALUES (${product}, ${tenantA.tenantId}, 'VPN', 'ACTIVE', 30, 1, ${panel}, 3000, 'IRT')`);
    await world.rows(sql`INSERT INTO orders (id, tenant_id, customer_id, state, purpose, product_id,
        panel_id, line_title, line_duration_days, line_traffic_bytes, line_quantity,
        line_unit_price_amount, subtotal_amount, discount_amount, total_amount, currency, quote,
        confirmed_at, settled_at)
      VALUES (${vpn}, ${tenantA.tenantId}, ${customer}, 'PAID', 'NEW_SERVICE', ${product}, ${panel},
        'یک‌ماهه', 30, 1, 1, 3000, 3000, 0, 3000, 'IRT', '{}'::jsonb, now(), now())`);

    const all = await ctx.container.customerPurchases.list(tenantA, world.owner, customer, {});
    expect(all.items.map((one) => [one.section, one.title, one.quantity, one.paidMinor])).toEqual([
      ['VPN', 'یک‌ماهه', 1, '3000'],
      ['DIGITAL', 'پس‌گرفته · یک‌ماهه', 1, '500'],
      ['DIGITAL', 'هوش مصنوعی · یک‌ماهه', 2, '1400'],
    ]);
    expect(all.items.map((one) => one.refundedMinor)).toEqual(['0', '500', '0']);
    expect(all.totals).toMatchObject([
      { section: 'VPN', orders: 1, paidMinor: '3000', refundedMinor: '0' },
      { section: 'DIGITAL', orders: 2, paidMinor: '1900', refundedMinor: '500' },
    ]);
    const digital = { section: 'DIGITAL' };
    expect(
      (await ctx.container.customerPurchases.list(tenantA, world.owner, customer, digital)).items,
    ).toHaveLength(2);

    const summary = await ctx.container.reports.customerPurchases(
      tenantA,
      world.owner,
      { range: 'TODAY' },
      {},
    );
    expect(summary).toMatchObject({
      buyers: { total: 1, vpnOnly: 0, digitalOnly: 0, both: 1 },
      orders: 3,
      netMinor: '4400',
      averageMinor: '4400',
      digitalSales: {
        buyers: 1,
        totals: [
          { currency: 'IRT', orders: 2, paidMinor: '1900', refundedMinor: '500', netMinor: '1400' },
        ],
      },
      top: [{ customerId: customer, vpnMinor: '3000', digitalMinor: '1400', netMinor: '4400' }],
    });
    expect(summary.netMinor).toBe((await report()).totals.netRevenue);

    // The customer page's own card, which refuses an order that does not name its section.
    const workspace = await ctx.container.customerInsights.workspace(
      tenantA,
      world.owner,
      customer,
    );
    expect(workspace.orders?.latest.map((one) => one.purpose).sort()).toEqual([
      'DIGITAL_PRODUCT',
      'DIGITAL_PRODUCT',
      'NEW_SERVICE',
    ]);
    const money = await ctx.container.customerInsights.financialSummary(
      tenantA,
      world.owner,
      customer,
    );
    expect(money.orders?.purchases).toEqual([{ currency: 'IRT', count: 2, amount: 4400n }]);
    expect(money.orders?.refunded).toEqual([{ currency: 'IRT', count: 1, amount: 500n }]);

    // Each section under its own permission: without it, neither its rows nor its sums.
    const operator = adminActorFor(
      await createAdmin(ctx.container, tenantA, { username: 'operator', roleKeys: ['operator'] }),
    );
    const partial = await ctx.container.customerPurchases.list(tenantA, operator, customer, {});
    expect(partial).toMatchObject({ withheld: ['DIGITAL'], totals: [{ section: 'VPN' }] });
    expect(partial.items.map((one) => one.section)).toEqual(['VPN']);
    const nobody = adminActorFor(
      await createAdmin(ctx.container, tenantA, { username: 'nobody', roleKeys: [] }),
    );
    await expect(
      ctx.container.customerPurchases.list(tenantA, nobody, customer, {}),
    ).rejects.toThrow();

    await world.rows(sql`INSERT INTO orders (id, tenant_id, customer_id, state, purpose,
        business_domain, line_title, line_unit_price_amount, subtotal_amount, total_amount,
        currency, quote, confirmed_at, settled_at)
      VALUES (${randomUUID()}, ${tenantA.tenantId}, ${customer}, 'PAID', 'DIGITAL_PRODUCT',
        'DIGITAL', 'Synthetic USD purchase', 75, 75, 75, 'USD', '{}'::jsonb, now(), now())`);
    const mixed = await ctx.container.reports.customerPurchases(
      tenantA,
      world.owner,
      { range: 'TODAY' },
      { currency: 'USD' },
    );
    expect(mixed.digitalSales).toEqual({
      buyers: 1,
      totals: [
        { currency: 'IRT', orders: 2, paidMinor: '1900', refundedMinor: '500', netMinor: '1400' },
        { currency: 'USD', orders: 1, paidMinor: '75', refundedMinor: '0', netMinor: '75' },
      ],
    });
    const compact = await ctx.container.reports.digitalSales(tenantA, world.owner, {
      range: 'TODAY',
    });
    expect(compact.digitalSales).toEqual(mixed.digitalSales);
    expect(Object.keys(compact).sort()).toEqual(['digitalSales', 'period']);
    await expect(
      ctx.container.reports.digitalSales(tenantA, nobody, { range: 'TODAY' }),
    ).rejects.toThrow();
    expect(mixed.netMinor).toBe('75');
  });
});
