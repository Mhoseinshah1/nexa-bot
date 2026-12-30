import { createServer, type Server } from 'node:http';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  EMPTY_PRODUCT_DISPLAY,
  PLATFORM_ERROR_CODES,
  money,
  type ActorContext,
  type BotInstanceId,
  type CampaignLink,
  type CorrelationId,
  type GrowthSettings,
  type PanelId,
  type ProductCategoryId,
  type ProductId,
  type UserId,
} from '@nexa/contracts';
import { DrizzleProductRepository } from '../../apps/api/src/modules/commerce/catalog/infrastructure/drizzle-product.repository';
import { DrizzleCustomerReminderFactsReader } from '../../apps/api/src/modules/commerce/messaging/infrastructure/drizzle-customer-reminder-facts.reader';
import { PurchaseRecoveryService } from '../../apps/api/src/modules/commerce/growth/application/purchase-recovery.service';
import { startFakeMarzban, type FakeMarzban } from '../support/fake-marzban';
import {
  adminActorFor,
  createAdmin,
  createTestContext,
  SEED_IDS,
  tenantA,
  tenantB,
  validatePanelConnection,
  type TestContext,
} from './harness';

/**
 * W09, W10, W11 over real PostgreSQL and the real bot, settlement and notification lanes. Only
 * Telegram is a fake. Every delay, window and limit here is a fixture, not a default.
 */

const BOT_A = SEED_IDS.botA1 as BotInstanceId;
const MINUTE = 60_000;

const systemActor = (correlationId: string): ActorContext => ({
  type: 'SYSTEM_JOB',
  id: null,
  label: 'telegram-update:test',
  surface: 'TELEGRAM',
  correlationId: correlationId as CorrelationId,
});

describe('funnel, campaign links and purchase recovery (W09, W10, W11)', () => {
  let ctx: TestContext;
  let telegram: Server;
  let panel: FakeMarzban;
  let sent: { url: string; text: string }[] = [];
  let owner: ActorContext;
  let product: ProductId;
  let seq = 0;
  const key = (name: string) => `${name}-${String((seq += 1))}-key`;

  beforeAll(async () => {
    telegram = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        sent.push({ url: request.url ?? '', text: Buffer.concat(chunks).toString('utf8') });
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ ok: true, result: { message_id: 11 } }));
      });
    });
    await new Promise<void>((resolve) => telegram.listen(0, '127.0.0.1', resolve));
    const address = telegram.address();
    if (address === null || typeof address === 'string') throw new Error('no address');
    panel = await startFakeMarzban({ host: '127.0.0.2' });
    ctx = await createTestContext({
      PANEL_HTTP_ALLOW_LOOPBACK: 'true',
      TELEGRAM_API_BASE_URL: `http://127.0.0.1:${String(address.port)}`,
    });
  }, 120_000);
  afterAll(async () => {
    await ctx?.close();
    await panel?.close();
    telegram.closeAllConnections();
    await new Promise<void>((resolve) => telegram.close(() => resolve()));
  });

  beforeEach(async () => {
    await ctx.reset();
    ctx.container.setInstallationTenant(tenantA.tenantId);
    sent = [];
    owner = adminActorFor(
      await createAdmin(ctx.container, tenantA, { username: 'owner-growth', roleKeys: ['owner'] }),
    );
    const created = await ctx.container.panels.create(tenantA, owner, {
      name: 'Marzban G',
      providerType: 'marzban',
      baseUrl: panel.baseUrl,
      credentials: { username: panel.username, password: panel.password },
      activation: { proxyProtocols: ['vless'], inboundTags: { vless: ['VLESS TCP'] } },
      idempotencyKey: 'panel-growth-create',
    });
    const panelId = created.view.panel.id;
    await validatePanelConnection(ctx.container, tenantA, panelId);
    const products = new DrizzleProductRepository(ctx.container.database.db);
    const row = await products.create(tenantA, {
      id: ctx.container.ids.uuid() as ProductId,
      draft: {
        title: 'پلن پایه',
        description: null,
        audience: 'EVERYONE',
        sortOrder: 10,
        panelId: panelId as PanelId,
        categoryId: SEED_IDS.categoryA as ProductCategoryId,
        specification: { durationDays: 30, trafficBytes: 53_687_091_200n, deviceLimit: null },
        price: money(250_000n, 'IRT'),
        display: EMPTY_PRODUCT_DISPLAY,
      },
      now: ctx.container.clock.now(),
    });
    await products.setStatus(tenantA, row.id, 'INACTIVE', 'ACTIVE', ctx.container.clock.now());
    product = row.id;
  });

  const rows = async <R>(query: ReturnType<typeof sql>): Promise<R[]> =>
    (await ctx.container.database.db.execute(query)).rows as R[];
  const count = async (query: ReturnType<typeof sql>) =>
    Number((await rows<{ n: number }>(query))[0]?.n);

  const customer = async (telegramUserId: string): Promise<UserId> =>
    (
      await ctx.container.customers.resolveFromUpdate(tenantA, systemActor(key('r')), {
        intake: 'INTERNAL',
        idempotencyKey: key('resolve'),
        telegramUserId,
        from: { id: Number(telegramUserId), first_name: 'سارا' },
        botInstanceId: BOT_A,
      })
    ).customer.id;

  const save = async (over: Partial<GrowthSettings> = {}) => {
    const {
      version,
      funnelCollectingSince: _f,
      attributionCollectingSince: _a,
      ...now
    } = await ctx.container.growth.settings(tenantA, owner);
    return ctx.container.growth.saveSettings(tenantA, owner, {
      ...now,
      retentionDays: 30,
      ...over,
      version,
      idempotencyKey: key('growth-save'),
    });
  };
  const recovery = (over: Partial<GrowthSettings> = {}) =>
    save({
      recoveryEnabled: true,
      recoveryMaxMessages: 5,
      recoveryPerDays: 7,
      rules: (['SELECTION', 'CHECKOUT', 'EXPIRED', 'INACTIVE'] as const).map((kind) => ({
        kind,
        enabled: true,
        delayMinutes: 60,
        windowMinutes: 1440,
      })),
      ...over,
    });

  const link = (name = 'کانال', bot: string = BOT_A): Promise<CampaignLink> =>
    ctx.container.growth.createLink(tenantA, owner, {
      botInstanceId: bot,
      name,
      idempotencyKey: key('link'),
    });
  const codeOf = (one: CampaignLink) => new URL(one.telegramUrl!).searchParams.get('start')!;

  let updateSeq = 0;
  const send = (telegramUserId: string, text: string, updateId = ++updateSeq) => {
    return ctx.container.botRuntime.handle(tenantA, systemActor(key('u')), {
      idempotencyKey: `growth-update-${String(updateId)}`,
      botInstanceId: BOT_A,
      update: {
        update_id: updateId,
        message: {
          message_id: updateId,
          date: 0,
          chat: { id: Number(telegramUserId), type: 'private' },
          from: { id: Number(telegramUserId), is_bot: false, first_name: 'سارا' },
          text,
        },
      },
      telegramUserId,
      from: { id: Number(telegramUserId), first_name: 'سارا' },
    });
  };

  const draft = (customerId: UserId) =>
    ctx.container.orders.createDraft(tenantA, systemActor(key('d')), {
      idempotencyKey: key('draft'),
      customerId,
      productId: product,
    });
  const confirm = (customerId: UserId, orderId: string) =>
    ctx.container.orders.confirm(tenantA, systemActor(key('c')), {
      idempotencyKey: key('confirm'),
      customerId,
      orderId: orderId as never,
    });
  const buy = async (customerId: UserId) => {
    const order = await draft(customerId);
    await confirm(customerId, order.id);
    await ctx.container.wallet.adjust(tenantA, owner, customerId, {
      idempotencyKey: key('fund'),
      direction: 'CREDIT',
      amountMinor: 250_000n,
      currency: 'IRT',
      note: 'fixture',
    });
    await ctx.container.payments.settleFromWallet(tenantA, systemActor(key('p')), customerId, {
      idempotencyKey: key('pay'),
      orderId: order.id,
    });
    return order.id;
  };
  /** Moves an order into the past. When a confirmed order was made is fixed by the database. */
  const age = (orderId: string, minutes: number) =>
    ctx.container.database.db.execute(sql`
      UPDATE orders SET created_at = CASE WHEN confirmed_at IS NULL
                 THEN created_at - make_interval(mins => ${minutes}) ELSE created_at END,
             confirmed_at = confirmed_at - make_interval(mins => ${minutes}),
             settled_at = settled_at - make_interval(mins => ${minutes})
       WHERE id = ${orderId}`);
  const sweep = () => ctx.container.purchaseRecovery.runOnce(tenantA);
  /** The sweep as it will run later, for an order whose dates the database has fixed. */
  const sweepIn = (minutes: number) => {
    const { deps } = ctx.container.purchaseRecovery as unknown as {
      deps: ConstructorParameters<typeof PurchaseRecoveryService>[0];
    };
    return new PurchaseRecoveryService({
      ...deps,
      clock: { now: () => new Date(Date.now() + minutes * MINUTE) },
    }).runOnce(tenantA);
  };
  const queued = () =>
    rows<{ kind: string; state: string }>(sql`
      SELECT kind, state FROM customer_notifications WHERE kind LIKE 'RECOVERY_%' ORDER BY created_at`);
  const deliver = () => ctx.container.customerNotificationLoop.tick();
  const report = () => ctx.container.growth.report(tenantA, owner, { range: 'LAST_30_DAYS' });

  it('collects, attributes and sends nothing until the owner has decided every figure', async () => {
    const one = await customer('700001');
    await send('700001', '/start');
    await send('700001', '/catalog');
    const order = await draft(one);
    await age(order.id, 120);
    expect(await sweep()).toBe(0);
    for (const table of ['funnel_observations', 'campaign_touches', 'growth_settings']) {
      expect(await count(sql`SELECT count(*)::int AS n FROM ${sql.identifier(table)}`)).toBe(0);
    }
    expect((await report()).funnel).toEqual({
      from: null,
      to: null,
      collectingSince: null,
      stages: [],
    });
    const base = { version: 0, idempotencyKey: 'refused-settings' };
    const off = {
      retentionDays: null,
      funnelEnabled: false,
      attributionEnabled: false,
      attributionWindowHours: null,
      recoveryEnabled: false,
      recoveryMaxMessages: null,
      recoveryPerDays: null,
      rules: [],
    };
    for (const bad of [
      { funnelEnabled: true },
      { attributionEnabled: true, retentionDays: 30 },
      { recoveryEnabled: true },
      { recoveryEnabled: true, recoveryMaxMessages: 1, recoveryPerDays: 1 },
    ]) {
      await expect(
        ctx.container.growth.saveSettings(tenantA, owner, { ...off, ...bad, ...base }),
      ).rejects.toThrow();
    }
  });

  it('is the owner’s alone, inside one shop, and one editor at a time', async () => {
    const finance = adminActorFor(
      await createAdmin(ctx.container, tenantA, { username: 'finance-g', roleKeys: ['finance'] }),
    );
    await expect(ctx.container.growth.settings(tenantA, finance)).rejects.toMatchObject({
      code: PLATFORM_ERROR_CODES.PERMISSION_DENIED,
    });
    await save({ funnelEnabled: true });
    await link();
    const other = adminActorFor(
      await createAdmin(ctx.container, tenantB, { username: 'owner-gb', roleKeys: ['owner'] }),
    );
    expect((await ctx.container.growth.settings(tenantB, other)).version).toBe(0);
    expect((await ctx.container.growth.links(tenantB, other)).links).toEqual([]);
    await expect(link('x', SEED_IDS.botB1)).rejects.toThrow();
    const stale = await ctx.container.growth.settings(tenantA, owner);
    await save({ funnelEnabled: false });
    const { funnelCollectingSince: _f, attributionCollectingSince: _a, ...body } = stale;
    await expect(
      ctx.container.growth.saveSettings(tenantA, owner, { ...body, idempotencyKey: key('stale') }),
    ).rejects.toThrow();
  });

  it('audits denied link writes when either authority requirement is missing', async () => {
    const finance = adminActorFor(
      await createAdmin(ctx.container, tenantA, {
        username: 'finance-editor',
        roleKeys: ['finance'],
      }),
    );
    const db = ctx.container.database.db;
    await db.execute(sql`
      INSERT INTO role_permissions (tenant_id, role_id, permission_key)
      SELECT tenant_id, id, 'settings.edit'
        FROM roles WHERE tenant_id = ${tenantA.tenantId} AND key = 'finance'
      ON CONFLICT DO NOTHING`);
    const create = (actor: ActorContext) =>
      ctx.container.growth.createLink(tenantA, actor, {
        botInstanceId: BOT_A,
        name: 'Owner campaign',
        idempotencyKey: key('permission'),
      });
    await expect(create(finance)).rejects.toMatchObject({
      code: PLATFORM_ERROR_CODES.PERMISSION_DENIED,
      details: { requiredRole: 'owner' },
    });

    await db.execute(sql`
      DELETE FROM role_permissions
       WHERE tenant_id = ${tenantA.tenantId} AND permission_key = 'reports.view' AND role_id IN (
         SELECT id FROM roles WHERE tenant_id = ${tenantA.tenantId} AND key = 'owner'
       )`);
    await expect(create(owner)).rejects.toMatchObject({
      code: PLATFORM_ERROR_CODES.PERMISSION_DENIED,
      details: { permission: 'reports.view' },
    });
    expect(await count(sql`SELECT count(*)::int AS n FROM campaign_links`)).toBe(0);
    expect(
      await rows(sql`
      SELECT after ->> 'deniedPermission' AS permission FROM audit_logs
       WHERE action = 'campaign_link.create' AND result = 'DENIED'
       ORDER BY permission`),
    ).toEqual([{ permission: 'reports.view' }, { permission: 'settings.edit' }]);
  });

  it('counts each stage once per customer, and follows orders from where they were made', async () => {
    // An order from before the collection began is not counted against stages nobody watched.
    await buy(await customer('700004'));
    await save({ funnelEnabled: true });
    const one = await customer('700002');
    for (let n = 0; n < 3; n += 1) await send('700002', '/start');
    await send('700002', '/catalog');
    await buy(one);
    const two = await customer('700003');
    await send('700003', '/start');
    const abandoned = await draft(two);
    await ctx.container.database.db.execute(
      sql`UPDATE orders SET state = 'EXPIRED' WHERE id = ${abandoned.id}`,
    );
    const { funnel } = await report();
    const stage = (name: string) => {
      const found = funnel.stages.find((row) => row.stage === name)!;
      return [found.customers, found.orders];
    };
    expect(stage('ENTRY')).toEqual([2, null]);
    expect(stage('PRODUCT_VIEW')).toEqual([1, null]);
    expect(stage('QUOTE_CREATED')).toEqual([2, 2]);
    expect(stage('CHECKOUT_ENTERED')).toEqual([1, 1]);
    expect(stage('PAYMENT_CONFIRMED')).toEqual([1, 1]);
    expect(stage('ABANDONED')).toEqual([1, 1]);
  });

  it('gives a paid order to the last link opened inside the window, once, and touches no referral', async () => {
    await save({ attributionEnabled: true, attributionWindowHours: 24 });
    const [first, last, elsewhere] = [await link('اول'), await link('آخر'), await link('خاموش')];
    const one = await customer('700005');
    await send('700005', `/start ${codeOf(first)}`);
    await ctx.container.database.db.execute(
      sql`UPDATE campaign_touches SET touched_at = touched_at - interval '2 hours'`,
    );
    await send('700005', `/start ${codeOf(last)}`);
    await send('700005', `/start ${codeOf(last)}`);
    await ctx.container.growth.setLink(tenantA, owner, elsewhere.id, {
      active: false,
      idempotencyKey: key('off'),
    });
    await send('700005', `/start ${codeOf(elsewhere)}`);
    await send('700005', '/start cmp-unknown000');
    const orderId = await buy(one);
    // Opened after the order was made: it cannot have brought it.
    await send('700005', `/start ${codeOf(first)}`);
    await ctx.container.growthRecorder.orderSettled(
      tenantA,
      orderId,
      new Date(),
      undefined as never,
    );
    expect(await rows(sql`SELECT order_id, link_id, window_hours FROM order_attributions`)).toEqual(
      [{ order_id: orderId, link_id: last.id, window_hours: 24 }],
    );
    const { campaigns } = await report();
    expect(campaigns).toMatchObject({ model: 'LAST_TOUCH', incremental: 'NOT_MEASURED' });
    expect(campaigns.links.find((row) => row.linkId === last.id)).toMatchObject({
      visitors: 1,
      buyers: 1,
      orders: 1,
      revenue: [{ amountMinor: '250000', currency: 'IRT' }],
    });
    expect(campaigns.links.find((row) => row.linkId === first.id)).toMatchObject({ orders: 0 });
    expect(await count(sql`SELECT count(*)::int AS n FROM referrals`)).toBe(0);
    expect(await count(sql`SELECT count(*)::int AS n FROM discount_redemptions`)).toBe(0);
  });

  it('credits a returning visit after a different campaign, without counting duplicate visitors', async () => {
    await save({ attributionEnabled: true, attributionWindowHours: 24 });
    const first = await link('اول');
    const second = await link('دوم');
    const telegramUserId = '700016';
    const one = await customer(telegramUserId);
    await send(telegramUserId, `/start ${codeOf(first)}`);
    await send(telegramUserId, `/start ${codeOf(second)}`);
    const returnUpdate = ++updateSeq;
    await send(telegramUserId, `/start ${codeOf(first)}`, returnUpdate);
    await send(telegramUserId, `/start ${codeOf(first)}`, returnUpdate);
    const orderId = await buy(one);
    expect(await count(sql`SELECT count(*)::int AS n FROM campaign_touches`)).toBe(3);
    expect(await rows(sql`SELECT order_id, link_id FROM order_attributions`)).toEqual([
      { order_id: orderId, link_id: first.id },
    ]);
    const { campaigns } = await report();
    expect(campaigns.links.find(({ linkId }) => linkId === first.id)).toMatchObject({
      visitors: 1,
      orders: 1,
    });
  });

  it('does not make a redelivered campaign entry newer than a later visit', async () => {
    await save({ attributionEnabled: true, attributionWindowHours: 24 });
    const first = await link('اول');
    const second = await link('دوم');
    const telegramUserId = '700017';
    const one = await customer(telegramUserId);
    const originalUpdate = ++updateSeq;

    await send(telegramUserId, `/start ${codeOf(first)}`, originalUpdate);
    await send(telegramUserId, `/start ${codeOf(second)}`);
    await send(telegramUserId, `/start ${codeOf(first)}`, originalUpdate);

    const orderId = await buy(one);
    expect(await count(sql`SELECT count(*)::int AS n FROM campaign_touches`)).toBe(2);
    expect(await rows(sql`SELECT order_id, link_id FROM order_attributions`)).toEqual([
      { order_id: orderId, link_id: second.id },
    ]);
  });

  it('a visit older than the window brings nothing, and a failure never stops a payment', async () => {
    await save({ attributionEnabled: true, attributionWindowHours: 1 });
    const only = await link();
    const one = await customer('700006');
    await send('700006', `/start ${codeOf(only)}`);
    await ctx.container.database.db.execute(
      sql`UPDATE campaign_touches SET touched_at = touched_at - interval '2 hours'`,
    );
    await buy(one);
    expect(await count(sql`SELECT count(*)::int AS n FROM order_attributions`)).toBe(0);
    await ctx.container.database.db.execute(
      sql`ALTER TABLE order_attributions RENAME TO order_attributions_gone`,
    );
    try {
      const paid = await buy(one);
      expect(await rows(sql`SELECT state FROM orders WHERE id = ${paid}`)).toEqual([
        { state: 'PAID' },
      ]);
    } finally {
      await ctx.container.database.db.execute(
        sql`ALTER TABLE order_attributions_gone RENAME TO order_attributions`,
      );
    }
  });

  it('keeps the original VPN checkout amount outside the digital reminder lane', async () => {
    const buyer = await customer('701111');
    const { id } = await draft(buyer);
    await confirm(buyer, id);
    const facts = new DrizzleCustomerReminderFactsReader(ctx.container.database.db);
    const now = ctx.container.clock.now();
    expect(await facts.digitalRecovery(tenantA, id)).toBe(false);
    expect(await facts.valuesFor(tenantA, 'RECOVERY_CHECKOUT', id, now)).toEqual({
      title: 'پلن پایه',
      total: money(250_000n, 'IRT'),
    });
    expect(await facts.valuesFor(tenantB, 'RECOVERY_CHECKOUT', id, now)).toBeNull();
  });

  it('writes once about each unfinished purchase, at the right time, with the right offer', async () => {
    await recovery();
    const one = await customer('700007');
    const early = await draft(one);
    expect(await sweep()).toBe(0);
    await age(early.id, 61);
    expect(await sweep()).toBe(1);
    expect(await sweep()).toBe(0);
    await deliver();
    await deliver();
    expect(await queued()).toEqual([{ kind: 'RECOVERY_SELECTION', state: 'DELIVERED' }]);
    const messages = sent.filter(({ url }) => url.includes('/sendMessage'));
    expect(messages).toHaveLength(1);
    expect(messages[0]?.text).toContain('پلن پایه');
  });

  it.each([
    ['a purchase', async (one: UserId) => void (await buy(one))],
    [
      'an opt-out',
      async (one: UserId) =>
        void (await ctx.container.database.db.execute(
          sql`UPDATE customers SET marketing_opt_out_at = now() WHERE id = ${one}`,
        )),
    ],
    [
      'the plan being withdrawn',
      async () =>
        void (await ctx.container.database.db.execute(
          sql`UPDATE products SET status = 'INACTIVE' WHERE id = ${product}`,
        )),
    ],
    ['the owner switching it off', async () => void (await save({ recoveryEnabled: false }))],
    [
      'the time running out',
      async (one: UserId) =>
        void (await ctx.container.database.db.execute(
          sql`UPDATE orders SET created_at = created_at - interval '2 days' WHERE customer_id = ${one}`,
        )),
    ],
  ])('a queued message is dropped by %s before it is sent', async (_name, change) => {
    await recovery();
    const one = await customer('700008');
    await age((await draft(one)).id, 61);
    expect(await sweep()).toBe(1);
    await change(one);
    await deliver();
    expect((await queued()).map(({ state }) => state)).toEqual(['SUPERSEDED']);
    expect(sent.filter(({ text }) => text.includes('نیمه‌کاره'))).toHaveLength(0);
    // Dropped is final: it is never queued a second time.
    expect(await sweep()).toBe(0);
  });

  it('attributes nothing to a link opened after the order was made', async () => {
    await save({ attributionEnabled: true, attributionWindowHours: 24 });
    const late = await link();
    const one = await customer('700013');
    const order = await draft(one);
    await send('700013', `/start ${codeOf(late)}`);
    await confirm(one, order.id);
    await ctx.container.wallet.adjust(tenantA, owner, one, {
      idempotencyKey: key('fund'),
      direction: 'CREDIT',
      amountMinor: 250_000n,
      currency: 'IRT',
      note: 'fixture',
    });
    await ctx.container.payments.settleFromWallet(tenantA, systemActor(key('p')), one, {
      idempotencyKey: key('pay'),
      orderId: order.id,
    });
    expect(await count(sql`SELECT count(*)::int AS n FROM campaign_touches`)).toBe(1);
    expect(await count(sql`SELECT count(*)::int AS n FROM order_attributions`)).toBe(0);
  });

  it('speaks only about the newest of several unfinished purchases', async () => {
    await recovery();
    const one = await customer('700014');
    const older = await draft(one);
    await age(older.id, 120);
    const newer = await draft(one);
    await age(newer.id, 61);
    expect(await sweep()).toBe(1);
    expect(
      await rows(sql`SELECT subject_id FROM customer_notifications WHERE kind LIKE 'RECOVERY_%'`),
    ).toEqual([{ subject_id: newer.id }]);
  });

  it('counts every kind against one limit', async () => {
    await recovery({ recoveryMaxMessages: 1 });
    const one = await customer('700009');
    const first = await draft(one);
    await age(first.id, 200);
    expect(await sweep()).toBe(1);
    await deliver();
    const second = await draft(one);
    await confirm(one, second.id);
    await ctx.container.database.db.execute(
      sql`UPDATE orders SET expires_at = now() + interval '3 hours' WHERE id = ${second.id}`,
    );
    expect(await sweepIn(61)).toBe(0);
    await recovery({ recoveryMaxMessages: 2 });
    expect(await sweepIn(61)).toBe(1);
    expect((await queued()).map(({ kind }) => kind)).toEqual([
      'RECOVERY_SELECTION',
      'RECOVERY_CHECKOUT',
    ]);
  });

  it('speaks once about a customer who stopped buying, and about an order still waiting to be paid', async () => {
    await recovery();
    const one = await customer('700010');
    await buy(one);
    expect(await sweep()).toBe(0);
    expect(await sweepIn(61)).toBe(1);
    expect(await queued()).toMatchObject([{ kind: 'RECOVERY_INACTIVE' }]);
    expect(await sweepIn(120)).toBe(0);
    const two = await customer('700012');
    const waiting = await draft(two);
    await confirm(two, waiting.id);
    await ctx.container.database.db.execute(
      sql`UPDATE orders SET expires_at = now() + interval '3 hours' WHERE id = ${waiting.id}`,
    );
    expect(await rows(sql`SELECT 1 FROM payments WHERE order_id = ${waiting.id}`)).toEqual([]);
    expect(await sweepIn(61)).toBe(1);
    expect((await queued()).at(-1)?.kind).toBe('RECOVERY_CHECKOUT');
  });

  it('keeps observations only as long as the owner said', async () => {
    await save({ funnelEnabled: true, retentionDays: 10 });
    await customer('700011');
    await send('700011', '/start');
    await send('700011', '/catalog');
    await ctx.container.database.db.execute(
      sql`UPDATE funnel_observations SET observed_at = now() - interval '11 days' WHERE stage = 'ENTRY'`,
    );
    expect(await ctx.container.purchaseRecovery.purge(tenantA)).toBe(1);
    expect(await count(sql`SELECT count(*)::int AS n FROM funnel_observations`)).toBe(1);
  });
});
