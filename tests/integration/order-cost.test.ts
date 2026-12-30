import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EMPTY_PRODUCT_DISPLAY,
  FUTURE_COST_RULES_SETTING,
  GATEWAY_COST_RATES_SETTING,
  money,
  orderCostSchema,
  systemJobActor,
  type ActorContext,
  type BotInstanceId,
  type CorrelationId,
  type PanelId,
  type ProductCategoryId,
  type ProductId,
  type UserId,
} from '@nexa/contracts';
import { DrizzleProductRepository } from '../../apps/api/src/modules/commerce/catalog/infrastructure/drizzle-product.repository';
import {
  SEED_IDS,
  adminActorFor,
  createAdmin,
  createTestContext,
  makePanelSellable,
  tenantA,
  tenantB,
  type TestContext,
} from './harness';

const BOT_A = SEED_IDS.botA1 as BotInstanceId;
const viaBot = { ...tenantA, botInstanceId: BOT_A };

/** W12, first part. Every cost below is a test's own; the installation states none. */
describe('what a sale cost', () => {
  let ctx: TestContext;
  let owner: ActorContext;
  let customer: UserId;
  let panel: string;
  let n = 0;
  const key = () => `order-cost-${(n += 1)}`;
  const actor = () => systemJobActor(`telegram-update:${key()}`, key() as CorrelationId);
  const rows = async (query: ReturnType<typeof sql>) =>
    (await ctx.container.database.db.execute(query)).rows;

  beforeAll(async () => {
    ctx = await createTestContext();
  }, 120_000);
  afterAll(async () => ctx?.close());
  beforeEach(async () => {
    await ctx.reset();
    panel = ctx.container.ids.uuid();
    await ctx.container.database.db.execute(sql`
      INSERT INTO panels (id, tenant_id, name, provider_type, base_url, status)
      VALUES (${panel}, ${tenantA.tenantId}, 'Panel A', 'sanaei', 'https://a.example.test', 'ACTIVE')`);
    await makePanelSellable(ctx.container, tenantA, panel);
    owner = adminActorFor(
      await createAdmin(ctx.container, tenantA, { username: 'cost-owner', roleKeys: ['owner'] }),
    );
    const { customer: record } = await ctx.container.customers.resolveFromUpdate(tenantA, actor(), {
      intake: 'INTERNAL',
      idempotencyKey: key(),
      telegramUserId: '970001',
      from: { id: 970001, first_name: 'سارا' },
      botInstanceId: BOT_A,
    });
    customer = record.id;
    await ctx.container.wallet.adjust(tenantA, owner, customer, {
      idempotencyKey: key(),
      direction: 'CREDIT',
      amountMinor: 900_000n,
      currency: 'IRT',
      note: 'شارژ آزمون',
    });
  });

  async function product(): Promise<string> {
    const products = new DrizzleProductRepository(ctx.container.database.db);
    const created = await products.create(tenantA, {
      id: ctx.container.ids.uuid() as ProductId,
      draft: {
        title: 'پلن آزمایشی',
        description: 'یک ماهه',
        audience: 'EVERYONE',
        sortOrder: 10,
        panelId: panel as PanelId,
        categoryId: SEED_IDS.categoryA as ProductCategoryId,
        specification: { durationDays: 30, trafficBytes: 53_687_091_200n, deviceLimit: 2 },
        price: money(40_000n, 'IRT'),
        display: EMPTY_PRODUCT_DISPLAY,
      },
      now: ctx.container.clock.now(),
    });
    await products.setStatus(tenantA, created.id, 'INACTIVE', 'ACTIVE', ctx.container.clock.now());
    return created.id;
  }

  /** A real sale, paid from the wallet through the one settlement path. */
  async function sell(productId: string): Promise<string> {
    const order = await ctx.container.orders.createDraft(viaBot, actor(), {
      idempotencyKey: key(),
      customerId: customer,
      productId,
    });
    await ctx.container.orders.confirm(viaBot, actor(), {
      idempotencyKey: key(),
      customerId: customer,
      orderId: order.id,
    });
    const paid = await ctx.container.payments.settleFromWallet(viaBot, actor(), customer, {
      idempotencyKey: key(),
      orderId: order.id,
    });
    expect(paid.order?.state).toBe('PAID');
    return order.id;
  }

  const state = (more: object, as = owner) =>
    ctx.container.costs.recordRule(tenantA, as, {
      idempotencyKey: key(),
      subject: 'PRODUCT',
      component: 'PROCUREMENT',
      basis: 'PER_ORDER',
      currency: 'IRT',
      ...more,
    });
  const costOf = async (orderId: string, as = owner) => {
    const answer = await ctx.container.costs.order(tenantA, as, orderId);
    expect(orderCostSchema.parse(answer)).toEqual(answer);
    return answer;
  };
  const charge = (orderId: string, more: object) =>
    ctx.container.costs.observe(tenantA, owner, orderId, {
      idempotencyKey: key(),
      component: 'PROCUREMENT',
      currency: 'IRT',
      evidence: 'INVOICE',
      reference: 'INV-1',
      observedAt: ctx.container.clock.now().toISOString(),
      ...more,
    });

  const window = { start: '2000-01-01T00:00:00.000Z', end: '2099-01-01T00:00:00.000Z' };
  async function seedOrder(plan: string, purpose: string, source = 'NEXA', origin = 'STANDARD') {
    const id = ctx.container.ids.uuid();
    const total = purpose === 'TRIAL' ? 0 : 40000;
    await rows(sql`INSERT INTO orders (id,tenant_id,customer_id,state,purpose,product_id,panel_id,line_title,
      line_duration_days,line_traffic_bytes,line_quantity,line_unit_price_amount,subtotal_amount,
      discount_amount,total_amount,currency,quote,confirmed_at,settled_at,created_at,origin,source,source_ref)
      VALUES (${id},${tenantA.tenantId},${customer},'PAID',${purpose},${plan},${panel},'Order',
      ${purpose === 'ADD_TRAFFIC' ? 0 : 30},${purpose === 'ADD_TIME' ? 0 : 1073741824},1,${total},${total},0,${total},'IRT','{}'::jsonb,
      now(),now(),now(),${origin},${source},${source === 'NEXA' ? null : id})`);
    return id;
  }
  async function seedService(orderId: string, plan: string, source = 'NEXA') {
    const id = ctx.container.ids.uuid();
    await rows(sql`INSERT INTO services(id,tenant_id,customer_id,order_id,panel_id,product_id,state,
     provider_username,traffic_limit_bytes,provisioned_at,created_at,source,source_ref)
     VALUES(${id},${tenantA.tenantId},${customer},${orderId},${panel},${plan},'ACTIVE',
     ${'nx' + String(++n)},1073741824,now(),now(),${source},${source === 'NEXA' ? null : id})`);
    return id;
  }
  async function provision(serviceId: string, type: string, orderId: string | null) {
    const id = ctx.container.ids.uuid();
    await rows(sql`INSERT INTO provisioning_operations (id,tenant_id,operation_id,service_id,panel_id,
      type,state,order_id,completed_at,target_expires_at,target_traffic_limit_bytes)
      VALUES (${id},${tenantA.tenantId},${id.replaceAll('-', '').slice(-16)},${serviceId},${panel},
      ${type},'SUCCEEDED',${orderId},now(),${type === 'RENEW' ? new Date().toISOString() : null},${type === 'ADD_TRAFFIC' ? 1610612736 : null})`);
    return id;
  }

  it('charges only the new NEXA renewal of a Mirza service, never its original purchase, imported history or foreign rows', async () => {
    const plan = await product();
    const imported = await seedOrder(plan, 'NEW_SERVICE', 'MIRZA', 'LEGACY_HISTORY');
    const service = await seedService(imported, plan, 'MIRZA');
    const renewal = await seedOrder(plan, 'RENEW');
    await provision(service, 'RENEW', renewal);
    await seedOrder(plan, 'ADD_TRAFFIC', 'MIRZA');
    await seedOrder(plan, 'ADD_TIME', 'MIRZA');
    await seedOrder(plan, 'RENEW', 'MIRZA', 'LEGACY_HISTORY');
    const cost = ctx.container.costs;
    await expect(cost.previewEstimates(tenantA, owner, window)).rejects.toThrow();
    const preview = await cost.previewEstimates(tenantA, owner, { ...window, rateToman: 3000 });
    expect(preview).toMatchObject({ count: 1, costToman: '3000' });
    await cost.applyEstimates(tenantA, owner, {
      ...window,
      rateToman: 3000,
      fingerprint: preview.fingerprint,
      confirmed: true,
      idempotencyKey: key(),
    });
    expect(await rows(sql`select order_id, amount::text from order_cost_lines`)).toEqual([
      { order_id: renewal, amount: '3000' },
    ]);
    expect((await cost.previewEstimates(tenantA, owner, { ...window, kind: 'TIME' })).count).toBe(
      0,
    );
  });

  it('prices only fulfilled native trials and exact gift deltas, preserving unknown snapshots and excluding Mirza', async () => {
    const plan = await product();
    await seedOrder(plan, 'TRIAL');
    for (const source of ['NEXA', 'MIRZA']) {
      const trial = await seedOrder(plan, 'TRIAL', source);
      const service = await seedService(trial, plan, source);
      await provision(service, 'PROVISION', trial);
      const gift = await provision(service, 'ADD_TRAFFIC', null);
      await rows(sql`INSERT INTO traffic_gift_costs(tenant_id,operation_id,completed_at,traffic_bytes,currency,amount,rule_ids)
        VALUES (${tenantA.tenantId},${gift},now(),536870912,'IRT',NULL,'[]')`);
    }
    const cost = ctx.container.costs;
    for (const [kind, expected] of [
      ['TRIAL', '4000'],
      ['GIFT', '2000'],
    ] as const) {
      const input = { ...window, kind, rateToman: 4000 };
      const preview = await cost.previewEstimates(tenantA, owner, input);
      expect(preview).toMatchObject({ count: 1, costToman: expected });
      const apply = {
        ...input,
        confirmed: true,
        idempotencyKey: key(),
        fingerprint: preview.fingerprint,
      };
      const result = await cost.applyEstimates(tenantA, owner, apply);
      expect(await cost.applyEstimates(tenantA, owner, apply)).toEqual(result);
      expect((await cost.previewEstimates(tenantA, owner, input)).count).toBe(0);
    }
    expect(await rows(sql`select amount::text from traffic_gift_estimates`)).toEqual([
      { amount: '2000' },
    ]);
    expect(
      await rows(sql`select count(*)::int as n from traffic_gift_costs where amount IS NULL`),
    ).toEqual([{ n: 2 }]);
    await expect(rows(sql`update traffic_gift_estimates set amount=0`)).rejects.toThrow();
    const report = await ctx.container.reports.profit(
      tenantA,
      owner,
      { range: 'TODAY' },
      { section: 'VPN' },
    );
    expect(report.totals).toMatchObject({
      orders: 0,
      netRevenue: '0',
      directCost: '4000',
      trafficGiftCost: '2000',
      operatingProfit: '-6000',
    });
  });

  it('requires confirmation, caps zero-cost time batches at 500 and never rewrites an existing zero', async () => {
    const plan = await product();
    await rows(sql`INSERT INTO orders (id,tenant_id,customer_id,state,purpose,product_id,panel_id,line_title,
      line_duration_days,line_traffic_bytes,line_quantity,line_unit_price_amount,subtotal_amount,
      discount_amount,total_amount,currency,quote,confirmed_at,settled_at,created_at)
      SELECT gen_random_uuid(),${tenantA.tenantId},${customer},'PAID','ADD_TIME',${plan},${panel},'Time',
      30,0,1,1000,1000,0,1000,'IRT','{}'::jsonb,now(),now(),now() FROM generate_series(1,501)`);
    const cost = ctx.container.costs;
    const input = { ...window, kind: 'TIME' };
    const preview = await cost.previewEstimates(tenantA, owner, input);
    expect(preview).toMatchObject({ count: 500, costToman: '0', more: true, trafficBytes: '0' });
    const apply = { ...input, idempotencyKey: key(), fingerprint: preview.fingerprint };
    await expect(cost.applyEstimates(tenantA, owner, apply)).rejects.toThrow();
    await cost.applyEstimates(tenantA, owner, { ...apply, confirmed: true });
    await expect(
      cost.applyEstimates(tenantA, owner, { ...apply, confirmed: true, idempotencyKey: key() }),
    ).rejects.toThrow();
    expect(await cost.previewEstimates(tenantA, owner, input)).toMatchObject({
      count: 1,
      more: false,
    });
    expect(
      await rows(
        sql`select count(*)::int as n from order_cost_lines where amount=0 and converted_amount=0 and basis='PER_ORDER'`,
      ),
    ).toEqual([{ n: 500 }]);
    expect((await cost.estimateHistory(tenantA, owner)).items).toMatchObject([
      { kind: 'TIME', count: 500, rateToman: 0, costToman: '0' },
    ]);
  });

  async function refund(orderId: string, automatic = true) {
    const adminId = automatic ? null : owner.id;
    await rows(
      sql`UPDATE orders SET state='REFUNDED', refunded_at=now() WHERE tenant_id=${tenantA.tenantId} AND id=${orderId}`,
    );
    await rows(sql`INSERT INTO refunds (id,tenant_id,payment_id,customer_id,order_id,state,channel,
        amount,currency,reason,requested_by_admin_id,completed_by_admin_id,completed_at,created_at)
      SELECT ${ctx.container.ids.uuid()},tenant_id,id,customer_id,order_id,'COMPLETED','WALLET_CREDIT',
        amount,currency,'UNDELIVERABLE',${adminId},${adminId},now(),now() FROM payments WHERE tenant_id=${tenantA.tenantId} AND order_id=${orderId}`);
  }

  const profit = () =>
    ctx.container.reports.profit(tenantA, owner, { range: 'LAST_7_DAYS' }, { section: 'VPN' });

  it('excludes the undelivered automatic refund estimate without erasing charges or history', async () => {
    const plan = await product();
    await ctx.container.settingsService.set(tenantA, owner, {
      key: FUTURE_COST_RULES_SETTING,
      expectedVersion: null,
      idempotencyKey: key(),
      value: { sales: true, time: false, trial: false, gift: false, rateToman: 3000 },
    });
    const id = await sell(plan);
    const original = await costOf(id);
    expect(original.lines).toMatchObject([{ source: 'TRAFFIC_SETTING', convertedMinor: '150000' }]);
    await refund(id);
    const report = await profit();
    expect(report.totals).toMatchObject({ netRevenue: '0', directCost: '0', operatingProfit: '0' });
    expect(report.quality).toMatchObject({ missing: 1, estimated: 0, actual: 0 });
    expect(await costOf(id)).toMatchObject({
      lines: original.lines,
      effective: [],
      profit: { grossMinor: null, netMinor: null },
    });
    expect(
      await ctx.container.costs.previewEstimates(tenantA, owner, { ...window, rateToman: 3000 }),
    ).toMatchObject({ count: 0 });
    await charge(id, { component: 'PAYMENT_FEE', amountMinor: '300', reference: 'fee' });
    const paid = await charge(id, { component: 'PROVIDER', amountMinor: '4300' });
    expect((await profit()).totals).toMatchObject({ directCost: '4300', operatingProfit: '-4600' });
    expect((await costOf(id)).profit).toEqual({ grossMinor: '-4300', netMinor: '-4600' });
    await charge(id, { component: 'PROVIDER', amountMinor: null, supersedesId: paid.id });
    expect((await profit()).totals).toMatchObject({ directCost: '0', operatingProfit: '-300' });
    expect((await costOf(id)).effective).toEqual([
      { component: 'PAYMENT_FEE', basis: 'ACTUAL', convertedMinor: '300' },
    ]);
  });

  it('retains explicit estimates for deliveries and operator refunds even with the automatic reason', async () => {
    const plan = await product();
    await state({ subjectId: plan, amountMinor: '11000' });
    const failed = await sell(plan);
    await refund(failed);
    const delivered = await sell(plan);
    const succeed = async (id: string) => {
      const [service] = await rows(
        sql`SELECT id FROM services WHERE tenant_id=${tenantA.tenantId} AND order_id=${id}`,
      );
      await provision(String(service?.id), 'PROVISION', id);
    };
    await succeed(delivered);
    expect((await profit()).totals.directCost).toBe('11000');
    await refund(delivered, false);
    expect((await profit()).totals).toMatchObject({ directCost: '11000', grossProfit: '-11000' });
    expect((await costOf(delivered)).profit?.grossMinor).toBe('-11000');
    expect((await costOf(failed)).effective).toEqual([]);
    const manual = await sell(plan);
    await refund(manual, false);
    expect((await costOf(manual)).profit?.grossMinor).toBe('-11000');
    // Conflicting fulfillment evidence must also win, even on the automatic lane.
    await succeed(failed);
    expect((await costOf(failed)).profit?.grossMinor).toBe('-11000');
    expect((await profit()).totals.directCost).toBe('33000');
  });

  it('estimates only native sales using the quantity on each historical order, including rial', async () => {
    const plan = await product();
    const put = async (
      purpose: string,
      source = 'NEXA',
      origin = 'STANDARD',
      bytes = 1073741824,
      currency = 'IRT',
      price = 50000,
    ) => {
      const id = ctx.container.ids.uuid();
      await rows(sql`INSERT INTO orders (id,tenant_id,customer_id,state,purpose,product_id,panel_id,line_title,
        line_duration_days,line_traffic_bytes,line_quantity,line_unit_price_amount,subtotal_amount,
        discount_amount,total_amount,currency,quote,confirmed_at,settled_at,created_at,origin,source,source_ref)
        VALUES (${id},${tenantA.tenantId},${customer},'PAID',${purpose},${purpose === 'CUSTOM_SERVICE' ? null : plan},${panel},'Order',
        ${purpose === 'ADD_TRAFFIC' ? 0 : 30},${bytes},1,${price},${price},0,${price},${currency},'{}'::jsonb,
        now(),now(),now(),${origin},${source},${source === 'NEXA' ? null : id})`);
      return id;
    };
    const freeAddon = await put('ADD_TRAFFIC', 'NEXA', 'STANDARD', 1073741824, 'IRT', 0);
    await rows(sql`UPDATE orders SET state='REFUNDED', refunded_at=now() WHERE id=${freeAddon}`);
    const undelivered = await sell(plan);
    await refund(undelivered);
    await put('NEW_SERVICE', 'MIRZA', 'LEGACY_HISTORY');
    await put('NEW_SERVICE', 'MIRZA');
    await put('NEW_SERVICE', 'NEXA', 'STANDARD', 0);
    await put('NEW_SERVICE');
    await put('RENEW');
    await put('CUSTOM_SERVICE');
    const rial = await put('ADD_TRAFFIC', 'NEXA', 'STANDARD', 536870912, 'IRR');
    const cost = ctx.container.costs;
    const input = {
      rateToman: 3000,
      start: '2000-01-01T00:00:00.000Z',
      end: '2099-01-01T00:00:00.000Z',
    };
    const preview = await cost.previewEstimates(tenantA, owner, input);
    expect(preview).toMatchObject({ count: 4, trafficBytes: '3758096384', costToman: '10500' });
    await cost.applyEstimates(tenantA, owner, {
      ...input,
      fingerprint: preview.fingerprint,
      confirmed: true,
      idempotencyKey: key(),
    });
    expect(
      await rows(sql`SELECT amount::text as amount FROM order_cost_lines WHERE order_id=${rial}`),
    ).toEqual([{ amount: '15000' }]);
    expect(
      await rows(sql`SELECT count(*)::int as n FROM audit_logs WHERE action='cost.estimate'`),
    ).toEqual([{ n: 1 }]);
  });

  it('requires an exact owner preview and appends historical estimates once without altering orders', async () => {
    const productId = await product();
    const orderId = await sell(productId);
    const { costs, reports } = ctx.container;
    const input = {
      rateToman: 3000,
      start: '2000-01-01T00:00:00.000Z',
      end: '2099-01-01T00:00:00.000Z',
    };
    const preview = () => costs.previewEstimates(tenantA, owner, input);
    const other = adminActorFor(
      await createAdmin(ctx.container, tenantB, { username: 'other-cost', roleKeys: ['owner'] }),
    );
    const op = adminActorFor(
      await createAdmin(ctx.container, tenantA, {
        username: 'operator-cost',
        roleKeys: ['operator'],
      }),
    );
    expect((await costs.previewEstimates(tenantB, other, input)).count).toBe(0);
    await expect(costs.previewEstimates(tenantA, op, input)).rejects.toMatchObject({
      kind: 'PERMISSION_DENIED',
    });
    const quote = await preview();
    expect(quote).toMatchObject({
      count: 1,
      costToman: '150000',
      trafficBytes: '53687091200',
      more: false,
    });
    expect((await costOf(orderId)).lines).toEqual([]);
    const command = {
      ...input,
      confirmed: true,
      fingerprint: quote.fingerprint,
      idempotencyKey: key(),
    };
    await expect(costs.applyEstimates(tenantA, op, command)).rejects.toMatchObject({
      kind: 'PERMISSION_DENIED',
    });
    await expect(
      costs.applyEstimates(tenantA, owner, { ...command, rateToman: 1 }),
    ).rejects.toThrow();
    const ordersBefore = await rows(sql`SELECT id,total_amount,state FROM orders`);
    const walletsBefore = await rows(sql`SELECT * FROM wallet_entries ORDER BY id`);
    const commands = [command, { ...command, idempotencyKey: key() }];
    const results = await Promise.allSettled(
      commands.map((body) => costs.applyEstimates(tenantA, owner, body)),
    );
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const winner = results.findIndex((result) => result.status === 'fulfilled');
    const replay = await costs.applyEstimates(tenantA, owner, commands[winner]);
    expect(results[winner]).toEqual({ status: 'fulfilled', value: replay });
    expect(
      await rows(sql`SELECT aggregate_id, payload FROM outbox_messages
      WHERE tenant_id=${tenantA.tenantId} AND event_type='OrderCostEstimated'`),
    ).toEqual([{ aggregate_id: orderId, payload: { batchId: replay.id } }]);
    expect((await preview()).count).toBe(0);
    expect((await costOf(orderId)).lines).toMatchObject([
      { source: 'HISTORICAL_ESTIMATE', amountMinor: '150000' },
    ]);
    expect(await rows(sql`SELECT id,total_amount,state FROM orders`)).toEqual(ordersBefore);
    expect(await rows(sql`SELECT * FROM wallet_entries ORDER BY id`)).toEqual(walletsBefore);
    expect(
      (await reports.profit(tenantA, owner, { range: 'TODAY' }, { section: 'VPN' })).quality
        .estimatedCost,
    ).toBe('150000');
  });

  it('refuses stale previews and skips an actual cost even without a settlement snapshot', async () => {
    const orderId = await sell(await product());
    await ctx.container.database.db.execute(sql`TRUNCATE order_cost_lines,order_cost_snapshots`);
    const costs = ctx.container.costs;
    const input = {
      start: '2000-01-01T00:00:00.000Z',
      end: '2099-01-01T00:00:00.000Z',
      rateToman: 1234,
    };
    const preview = await costs.previewEstimates(tenantA, owner, input);
    expect(preview.costToman).toBe('61700');
    await charge(orderId, { amountMinor: '10000' });
    await expect(
      costs.applyEstimates(tenantA, owner, {
        ...input,
        confirmed: true,
        fingerprint: preview.fingerprint,
        idempotencyKey: key(),
      }),
    ).rejects.toThrow();
    expect((await costs.previewEstimates(tenantA, owner, input)).count).toBe(0);
    expect((await costOf(orderId)).effective).toMatchObject([
      { basis: 'ACTUAL', convertedMinor: '10000' },
    ]);
  });

  it('copies the costs in force onto the order once, and no later edit reaches it', async () => {
    const productId = await product();
    const before = await sell(productId);
    await state({ subjectId: productId, amountMinor: '11000' });
    await state({
      subject: 'PANEL',
      subjectId: panel,
      component: 'PROVIDER',
      basis: 'PER_GB',
      amountMinor: '70',
    });
    // The product's own word stands in place of its panel's; it is not added to it.
    await state({ subject: 'PANEL', subjectId: panel, amountMinor: '99999' });
    const sale = await sell(productId);
    await state({ subjectId: productId, amountMinor: '12000' });
    const later = await sell(productId);

    expect(await costOf(before)).toMatchObject({ status: 'UNKNOWN', lines: [], effective: [] });
    expect(await costOf(sale)).toMatchObject({
      status: 'RECORDED',
      currency: 'IRT',
      profit: { grossMinor: '25500', netMinor: '25500' },
      effective: [
        { component: 'PROCUREMENT', basis: 'ESTIMATE', convertedMinor: '11000' },
        { component: 'PROVIDER', basis: 'ESTIMATE', convertedMinor: '3500' },
      ],
      movements: { listedMinor: '40000', discountMinor: '0', paidMinor: '40000' },
    });
    await charge(sale, { component: 'COMPENSATION', amountMinor: '500' });
    expect((await costOf(sale)).profit).toEqual({ grossMinor: '25500', netMinor: '25000' });
    expect((await costOf(later)).effective[0]?.convertedMinor).toBe('12000');
    const { items } = await ctx.container.costs.rules(tenantA, owner, { subjectId: productId });
    expect(items.map(({ amountMinor, inForce }) => [amountMinor, inForce])).toEqual([
      ['12000', true],
      ['11000', false],
    ]);
    // A top-up is not a sale: funding the wallet recorded nothing.
    expect(await rows(sql`select count(*)::int as n from order_cost_snapshots`)).toEqual([
      { n: 3 },
    ]);
  });

  it('leaves an order from before capture not captured, and never prices it afterwards', async () => {
    const productId = await product();
    const old = await sell(productId);
    await ctx.container.database.db.execute(sql`truncate order_cost_lines, order_cost_snapshots`);
    await state({ subjectId: productId, amountMinor: '11000' });
    expect(await costOf(old)).toMatchObject({
      status: 'NOT_CAPTURED',
      capturedAt: null,
      effective: [],
    });
    // Evidence found later is still evidence.
    await charge(old, { amountMinor: '9000' });
    expect(await costOf(old)).toMatchObject({
      status: 'NOT_CAPTURED',
      effective: [{ basis: 'ACTUAL', convertedMinor: '9000' }],
    });
  });

  it('marks compensation with no stored conversion as incomplete profit evidence', async () => {
    const productId = await product();
    await state({ subjectId: productId, amountMinor: '11000' });
    const orderId = await sell(productId);
    await charge(orderId, { component: 'COMPENSATION', currency: 'USDT', amountMinor: '500' });
    expect((await costOf(orderId)).profit).toEqual({ grossMinor: '29000', netMinor: null });
    const report = await ctx.container.reports.profit(
      tenantA,
      owner,
      { range: 'TODAY' },
      { section: 'VPN' },
    );
    expect(report.quality.ordersWithoutCompensationAmount).toBe(1);
    expect(report.products).toMatchObject([{ missing: 0, incompleteNet: true }]);
  });

  it('freezes the configured gateway estimate and replaces it with the verified charge once', async () => {
    const productId = await product();
    await state({ subjectId: productId, amountMinor: '11000' });
    await ctx.container.settingsService.set(tenantA, owner, {
      key: GATEWAY_COST_RATES_SETTING,
      expectedVersion: null,
      idempotencyKey: key(),
      value: { MANUAL_TRANSFER: { basis: 'INITIAL', basisPoints: 300 } },
    });
    const order = await ctx.container.orders.createDraft(viaBot, actor(), {
      idempotencyKey: key(),
      customerId: customer,
      productId,
    });
    await ctx.container.orders.confirm(viaBot, actor(), {
      idempotencyKey: key(),
      customerId: customer,
      orderId: order.id,
    });
    const { payment } = await ctx.container.payments.requestManualTransfer(
      viaBot,
      actor(),
      customer,
      {
        idempotencyKey: key(),
        orderId: order.id,
      },
    );
    await ctx.container.payments.confirmManualTransfer(tenantA, owner, payment.id, {
      idempotencyKey: key(),
      note: 'تأیید پرداخت آزمایشی',
    });
    expect(await costOf(order.id)).toMatchObject({
      profit: { grossMinor: '29000', netMinor: '27800' },
      lines: expect.arrayContaining([
        {
          component: 'PAYMENT_FEE',
          source: 'GATEWAY_SETTING',
          basis: 'PERCENT_INITIAL',
          unitMinor: '300',
          ruleId: null,
          currency: 'IRT',
          amountMinor: '1200',
          convertedMinor: '1200',
          fx: null,
        },
      ]),
    });
    const unknown = await charge(order.id, {
      component: 'PAYMENT_FEE',
      amountMinor: '500',
      currency: 'USDT',
    });
    expect((await costOf(order.id)).profit).toEqual({ grossMinor: '29000', netMinor: null });
    const incomplete = await ctx.container.reports.profit(
      tenantA,
      owner,
      { range: 'TODAY' },
      { section: 'VPN' },
    );
    expect(incomplete.quality.ordersWithoutFee).toBe(1);
    expect(incomplete.totals.gatewayEstimatedFees).toBe('0');
    expect(incomplete.products).toMatchObject([{ incompleteNet: true }]);
    await charge(order.id, {
      component: 'PAYMENT_FEE',
      amountMinor: '500',
      supersedesId: unknown.id,
    });
    const actual = await costOf(order.id);
    expect(actual.profit).toEqual({ grossMinor: '29000', netMinor: '28500' });
    expect(actual.effective.find((line) => line.component === 'PAYMENT_FEE')).toMatchObject({
      basis: 'ACTUAL',
      convertedMinor: '500',
    });
  });

  it('takes a withdrawn cost and a missing rate as unknown, not as nothing', async () => {
    const productId = await product();
    await state({ subjectId: productId, amountMinor: '11000' });
    await state({ subjectId: productId, amountMinor: null });
    expect(await costOf(await sell(productId))).toMatchObject({ status: 'UNKNOWN', lines: [] });
    await state({ subjectId: productId, amountMinor: '250', currency: 'USD' });
    expect(await costOf(await sell(productId))).toMatchObject({
      status: 'PARTIAL',
      lines: [{ amountMinor: '250', currency: 'USD', convertedMinor: null, fx: null }],
      effective: [{ convertedMinor: null }],
    });
  });

  it('records what was charged, corrects it by adding to it, and counts neither twice', async () => {
    const productId = await product();
    await state({ subjectId: productId, amountMinor: '11000' });
    const orderId = await sell(productId);
    const first = await charge(orderId, { amountMinor: '12500' });
    await expect(charge(orderId, { amountMinor: '12500' })).rejects.toMatchObject({
      kind: 'CONFLICT',
    });
    await charge(orderId, { component: 'PAYMENT_FEE', amountMinor: '300', reference: 'S-9' });
    const second = await charge(orderId, { amountMinor: '10500', supersedesId: first.id });
    await expect(
      charge(orderId, { amountMinor: '1', supersedesId: first.id }),
    ).rejects.toMatchObject({ kind: 'CONFLICT' });
    expect((await costOf(orderId)).effective).toEqual([
      { component: 'PAYMENT_FEE', basis: 'ACTUAL', convertedMinor: '300' },
      { component: 'PROCUREMENT', basis: 'ACTUAL', convertedMinor: '10500' },
    ]);
    await charge(orderId, { amountMinor: null, supersedesId: second.id });
    const answer = await costOf(orderId);
    expect(answer.effective[1]).toMatchObject({ basis: 'ESTIMATE', convertedMinor: '11000' });
    expect(answer.observations.map(({ current }) => current)).toEqual([false, true, false, true]);
    for (const change of [
      sql`update order_cost_observations set amount = 0`,
      sql`delete from order_cost_observations`,
      sql`update order_cost_snapshots set status = 'UNKNOWN'`,
      sql`update order_cost_lines set amount = 0`,
      sql`delete from cost_rules`,
    ]) {
      await expect(ctx.container.database.db.execute(change)).rejects.toThrow();
    }
    expect(
      await rows(sql`select action, count(*)::int as n from audit_logs
        where action like 'cost.%' and result = 'SUCCESS' group by action order by action`),
    ).toEqual([
      { action: 'cost.observation', n: 4 },
      { action: 'cost.rule', n: 1 },
    ]);
  });

  it('never fails or repeats a settlement because of its cost', async () => {
    const productId = await product();
    await state({ subjectId: productId, amountMinor: '11000' });
    const capture = ctx.container.payments as unknown as {
      deps: { costs: { deps: { repository: { rulesInForce(): Promise<never> } } } };
    };
    const broken = vi
      .spyOn(capture.deps.costs.deps.repository, 'rulesInForce')
      .mockRejectedValue(new Error('synthetic failure'));
    const orderId = await sell(productId);
    broken.mockRestore();
    expect(await costOf(orderId)).toMatchObject({ status: 'NOT_CAPTURED' });
    expect(
      await rows(sql`select count(*)::int as n from services where order_id = ${orderId}`),
    ).toEqual([{ n: 1 }]);
  });

  it('checks membership in the mutation transaction and audits a refusal once', async () => {
    const productId = await product();
    const admins = ctx.container.admins;
    const roleKeysFor = admins.roleKeysFor.bind(admins);
    const roles = vi.spyOn(admins, 'roleKeysFor').mockImplementation((scope, id, tx) => {
      if (tx !== undefined && id === owner.id) return Promise.resolve([]);
      return roleKeysFor(scope, id, tx);
    });
    try {
      await expect(state({ subjectId: productId, amountMinor: '1' })).rejects.toMatchObject({
        kind: 'PERMISSION_DENIED',
        details: { requiredRole: 'owner' },
      });
    } finally {
      roles.mockRestore();
    }
    expect(await rows(sql`select count(*)::int as n from cost_rules`)).toEqual([{ n: 0 }]);
    expect(
      await rows(sql`select count(*)::int as n from audit_logs
        where action = 'cost.rule' and result = 'DENIED'`),
    ).toEqual([{ n: 1 }]);
    expect(
      await rows(sql`select count(*)::int as n from operational_events
        where code = 'access.permission_denied'`),
    ).toEqual([{ n: 1 }]);
  });

  it('is the owner’s alone, and one shop’s', async () => {
    const productId = await product();
    const orderId = await sell(productId);
    const seller = adminActorFor(
      await createAdmin(ctx.container, tenantA, { username: 'cost-op', roleKeys: ['operator'] }),
    );
    await expect(state({ subjectId: productId, amountMinor: '1' }, seller)).rejects.toMatchObject({
      kind: 'PERMISSION_DENIED',
    });
    await expect(costOf(orderId, seller)).rejects.toMatchObject({ kind: 'PERMISSION_DENIED' });
    await expect(ctx.container.costs.rules(tenantA, seller, {})).rejects.toMatchObject({
      kind: 'PERMISSION_DENIED',
    });
    const other = adminActorFor(
      await createAdmin(ctx.container, tenantB, { username: 'cost-other', roleKeys: ['owner'] }),
    );
    await expect(ctx.container.costs.order(tenantB, other, orderId)).rejects.toMatchObject({
      kind: 'NOT_FOUND',
    });
    await expect(
      ctx.container.costs.recordRule(tenantB, other, {
        idempotencyKey: key(),
        subject: 'PRODUCT',
        subjectId: productId,
        component: 'PROCUREMENT',
        basis: 'PER_ORDER',
        amountMinor: '1',
        currency: 'IRT',
      }),
    ).rejects.toMatchObject({ kind: 'NOT_FOUND' });
    await expect(
      state({ subjectId: productId, amountMinor: '1', effectiveFrom: '2020-01-01T00:00:00.000Z' }),
    ).rejects.toMatchObject({ kind: 'VALIDATION' });
    const same = { idempotencyKey: key(), subjectId: productId, amountMinor: '5' };
    expect(await state(same)).toEqual(await state(same));
  });
});
