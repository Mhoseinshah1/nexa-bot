import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  BYTES_PER_GB,
  COMBINED_ADDON_FLAG,
  COMMERCE_ERROR_CODES,
  EMPTY_PRODUCT_DISPLAY,
  PLATFORM_ERROR_CODES,
  money,
  providerDescriptor,
  type ActorContext,
  type AddonRate,
  type BotInstanceId,
  type CorrelationId,
  type PanelId,
  type ProductCategoryId,
  type ProductId,
  type UserId,
} from '@nexa/contracts';
import type {
  CustomAddonKind,
  CustomAddonQuantity,
} from '../../apps/api/src/modules/commerce/commercial/application/custom-addon-policy';
import { DrizzleProductRepository } from '../../apps/api/src/modules/commerce/catalog/infrastructure/drizzle-product.repository';
import { DrizzleServiceRepository } from '../../apps/api/src/modules/commerce/provisioning/infrastructure/drizzle-service.repository';
import { DrizzleOperationRepository } from '../../apps/api/src/modules/commerce/provisioning/infrastructure/drizzle-operation.repository';
import type { ServiceRecord } from '../../apps/api/src/modules/commerce/provisioning/application/ports';
import { startFakeMarzban, type FakeMarzban } from '../support/fake-marzban';
import { startFakeRickpanel, type FakeRickpanel } from '../support/fake-rickpanel';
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
 * W01, W02: an amount of traffic or time the customer names, and both at once. Real PostgreSQL,
 * the real bot, commercial, payment, provisioner and refund lanes; only the panels and Telegram
 * are fakes. Every price and limit here is a fixture, not a default of the product.
 */

const BOT_A = SEED_IDS.botA1 as BotInstanceId;
const DAY_MS = 86_400_000;
const EVERY_GRANT = [
  { kind: 'OPERATION', subject: null },
  { kind: 'PRODUCT', subject: null },
  { kind: 'PANEL', subject: null },
  { kind: 'BOT', subject: null },
] as const;
const PLAN_BYTES = 50n * BYTES_PER_GB;

const systemActor = (correlationId: string): ActorContext => ({
  type: 'SYSTEM_JOB',
  id: null,
  label: 'telegram-update:test',
  surface: 'TELEGRAM',
  correlationId: correlationId as CorrelationId,
});

describe('custom traffic and time (W01, W02)', () => {
  let ctx: TestContext;
  let telegram: Server;
  let sent: { url: string; body: Record<string, unknown> }[];
  let panel: FakeMarzban;
  let products: DrizzleProductRepository;
  let services: DrizzleServiceRepository;
  let operations: DrizzleOperationRepository;
  let panelId: string;
  let customerA: UserId;
  let owner: ActorContext;
  let updateSeq = 0;
  let seq = 0;
  const key = (name: string) => `${name}-${String((seq += 1))}`;

  beforeAll(async () => {
    sent = [];
    telegram = createServer((request: IncomingMessage, response: ServerResponse) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let body: Record<string, unknown>;
        try {
          body = JSON.parse(raw) as Record<string, unknown>;
        } catch {
          body = { unparseable: raw };
        }
        sent.push({ url: request.url ?? '', body });
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ ok: true, result: { message_id: 11 } }));
      });
    });
    await new Promise<void>((resolve) => telegram.listen(0, '127.0.0.1', resolve));
    const address = telegram.address();
    if (address === null || typeof address === 'string') throw new Error('no address');
    ctx = await createTestContext({
      PANEL_HTTP_ALLOW_LOOPBACK: 'true',
      TELEGRAM_API_BASE_URL: `http://127.0.0.1:${String(address.port)}`,
    });
  }, 120_000);

  afterAll(async () => {
    await ctx?.close();
    await new Promise<void>((resolve) => telegram.close(() => resolve()));
  });

  afterEach(async () => {
    await panel?.close();
  });

  beforeEach(async () => {
    await ctx.reset();
    ctx.container.setInstallationTenant(tenantA.tenantId);
    products = new DrizzleProductRepository(ctx.container.database.db);
    services = new DrizzleServiceRepository(ctx.container.database.db);
    operations = new DrizzleOperationRepository(ctx.container.database.db);
    sent = [];

    panel = await startFakeMarzban({ host: '127.0.0.2' });
    owner = adminActorFor(
      await createAdmin(ctx.container, tenantA, { username: 'owner-addons', roleKeys: ['owner'] }),
    );
    const created = await ctx.container.panels.create(tenantA, owner, {
      name: 'Marzban A',
      providerType: 'marzban',
      baseUrl: panel.baseUrl,
      credentials: { username: panel.username, password: panel.password },
      activation: { proxyProtocols: ['vless'], inboundTags: { vless: ['VLESS TCP'] } },
      idempotencyKey: 'panel-addons-create',
    });
    panelId = created.view.panel.id;
    await validatePanelConnection(ctx.container, tenantA, panelId);

    const resolved = await ctx.container.customers.resolveFromUpdate(tenantA, systemActor('r'), {
      intake: 'INTERNAL',
      idempotencyKey: 'resolve-addons',
      telegramUserId: '920920',
      from: { id: 920920, first_name: 'سارا' },
      botInstanceId: BOT_A,
    });
    customerA = resolved.customer.id;
  });

  async function activeService(key: string): Promise<ServiceRecord> {
    const product = await products.create(tenantA, {
      id: ctx.container.ids.uuid() as ProductId,
      draft: {
        title: 'پلن دو کاربره',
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
    await products.setStatus(tenantA, product.id, 'INACTIVE', 'ACTIVE', ctx.container.clock.now());
    const draft = await ctx.container.orders.createDraft(tenantA, systemActor(key), {
      idempotencyKey: `${key}-draft`,
      customerId: customerA,
      productId: product.id,
    });
    const confirmed = await ctx.container.orders.confirm(tenantA, systemActor(key), {
      idempotencyKey: `${key}-confirm`,
      customerId: customerA,
      orderId: draft.id,
    });
    await fund(`${key}-plan`);
    await ctx.container.payments.settleFromWallet(tenantA, systemActor(key), customerA, {
      idempotencyKey: `${key}-pay`,
      orderId: confirmed.id,
    });
    await ctx.container.provisionerLoop.tick();
    const service = await services.findByOrderId(tenantA, confirmed.id);
    if (service === null || service === undefined) throw new Error('no service');
    expect(service.state, 'the fixture must start ACTIVE').toBe('ACTIVE');
    return service;
  }

  async function fund(key: string): Promise<void> {
    await ctx.container.wallet.adjust(tenantA, owner, customerA, {
      idempotencyKey: `addon-${key}-fund`,
      direction: 'CREDIT',
      amountMinor: 5_000_000n,
      currency: 'IRT',
      note: 'fixture',
    });
  }

  const rate = (over: Record<string, unknown> = {}): Promise<AddonRate> =>
    ctx.container.addonRates.save(tenantA, owner, {
      kind: 'TRAFFIC',
      title: 'گیگ دلخواه',
      active: true,
      panelId: null,
      productId: null,
      unitPriceMinor: '3000',
      currency: 'IRT',
      min: 5,
      max: 100,
      step: 5,
      idempotencyKey: key('rate-save'),
      current: null,
      ...over,
    });
  const timeRate = (over: Record<string, unknown> = {}) =>
    rate({
      kind: 'TIME',
      title: 'روز دلخواه',
      unitPriceMinor: '1000',
      min: 7,
      max: 70,
      step: 7,
      ...over,
    });
  const allowBoth = async () => {
    const flags = await ctx.container.featureFlags.list(tenantA, owner);
    await ctx.container.featureFlags.set(tenantA, owner, {
      key: COMBINED_ADDON_FLAG,
      enabled: true,
      expectedVersion: flags.find((one) => one.key === COMBINED_ADDON_FLAG)?.version,
      idempotencyKey: key('combined-flag'),
    });
  };

  const draft = (
    serviceId: string,
    kind: CustomAddonKind,
    custom: CustomAddonQuantity,
    as = key('quote'),
  ) =>
    ctx.container.commercialActions.draft(tenantA, systemActor(as), customerA, {
      serviceId,
      kind,
      custom,
      idempotencyKey: as,
    });
  const confirm = (orderId: string, as = key('confirm')) =>
    ctx.container.commercialActions.confirm(tenantA, systemActor(as), customerA, {
      orderId,
      idempotencyKey: as,
    });
  const pay = (orderId: string, as = key('pay')) =>
    ctx.container.payments.settleFromWallet(tenantA, systemActor(as), customerA, {
      idempotencyKey: as,
      orderId,
    });
  const buy = async (serviceId: string, kind: CustomAddonKind, custom: CustomAddonQuantity) => {
    const { order } = await draft(serviceId, kind, custom);
    await confirm(order.id);
    await pay(order.id);
    return order;
  };

  const rows = async <R>(query: ReturnType<typeof sql>): Promise<R[]> =>
    (await ctx.container.database.db.execute(query)).rows as R[];
  const count = async (query: ReturnType<typeof sql>): Promise<number> =>
    Number((await rows<{ n: number }>(query))[0]?.n);
  const reload = async (id: string): Promise<ServiceRecord> => {
    const found = await services.findById(tenantA, id as never);
    if (found === null) throw new Error('service vanished');
    return found;
  };
  const operationOf = async (serviceId: string, type: string) =>
    (await operations.listForService(tenantA, serviceId, 50)).find((one) => one.type === type);
  const makeDue = () =>
    ctx.container.database.db.execute(
      sql`UPDATE provisioning_operations SET next_attempt_at = now() - interval '1 hour'
           WHERE state IN ('PLANNED', 'UNKNOWN')`,
    );
  const puts = () => panel.requests.filter((one) => one.method === 'PUT').length;
  const days = (from: Date | null, to: Date | null) =>
    from === null || to === null ? null : Math.round((to.getTime() - from.getTime()) / DAY_MS);

  const tapUpdate = (data: string, telegramUserId = '920920', bot: BotInstanceId = BOT_A) => {
    updateSeq += 1;
    return {
      idempotencyKey: `addon-update-${String(updateSeq)}`,
      botInstanceId: bot,
      update: {
        update_id: updateSeq,
        callback_query: {
          id: `cbq-${String(updateSeq)}`,
          from: { id: Number(telegramUserId), is_bot: false, first_name: 'سارا' },
          data,
          message: {
            message_id: updateSeq,
            date: 0,
            chat: { id: 5150, type: 'private' },
            from: { id: 999999, is_bot: true, first_name: 'Nexa' },
          },
        },
      },
      telegramUserId,
      from: { id: Number(telegramUserId), first_name: 'سارا' },
    };
  };

  const runtime = () => ctx.container.botRuntime;
  // Round N (F4): a screen a service card's button opens is the card's message, edited.
  const lastMessage = () =>
    JSON.stringify(
      sent
        .filter((one) => one.url.includes('/sendMessage') || one.url.includes('/editMessageText'))
        .at(-1) ?? {},
    );
  const drawnCallbacks = (): string[] =>
    [...lastMessage().matchAll(/callback_data\\?":\\?"([^"\\]+)/gu)].map((match) => match[1] ?? '');

  const say = (text: string) => {
    updateSeq += 1;
    return {
      idempotencyKey: `addon-update-${String(updateSeq)}`,
      botInstanceId: BOT_A,
      update: {
        update_id: updateSeq,
        message: {
          message_id: updateSeq,
          date: 0,
          chat: { id: 5150, type: 'private' },
          from: { id: 920920, is_bot: false, first_name: 'سارا' },
          text,
        },
      },
      telegramUserId: '920920',
      from: { id: 920920, first_name: 'سارا' },
    };
  };

  describe('the owner’s rates', () => {
    it('nothing is offered or sold until the owner has made and switched on a rate', async () => {
      const service = await activeService('none');
      const offer = () =>
        ctx.container.commercialActions
          .offer(tenantA, systemActor('o'), customerA, service.id, 'ADD_TRAFFIC')
          .catch(() => ({ custom: null }));
      expect((await offer()).custom ?? null).toBeNull();
      const made = await rate({ active: false });
      expect((await offer()).custom ?? null).toBeNull();
      await expect(draft(service.id, 'ADD_TRAFFIC', { trafficGb: 5 })).rejects.toMatchObject({
        code: COMMERCE_ERROR_CODES.SERVICE_ACTION_UNAVAILABLE,
      });
      await rate({ current: { id: made.id, version: made.version } });
      expect((await offer()).custom?.traffic).toMatchObject({ min: 5, max: 100 });
    });

    it('is written once per key, by one editor at a time, and audited', async () => {
      const first = await rate({ idempotencyKey: 'one-rate-key' });
      expect(await rate({ idempotencyKey: 'one-rate-key' })).toEqual(first);
      const { rates } = await ctx.container.addonRates.list(tenantA, owner);
      expect(rates).toHaveLength(1);
      const current = { id: first.id, version: 1 };
      expect((await rate({ current, unitPriceMinor: '4000' })).version).toBe(2);
      await expect(rate({ current, unitPriceMinor: '5000' })).rejects.toMatchObject({
        code: COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
      });
      expect(
        await count(
          sql`SELECT count(*)::int AS n FROM audit_logs WHERE action LIKE 'addon_rate.%' AND result = 'SUCCESS'`,
        ),
      ).toBe(2);
    });

    it('refuses a range that cannot be reached, a foreign panel, and an admin without the permission', async () => {
      await expect(rate({ min: 12, max: 5 })).rejects.toThrow();
      await expect(rate({ min: 0 })).rejects.toThrow();
      await expect(rate({ unitPriceMinor: '0' })).rejects.toThrow();
      await expect(rate({ unitPriceMinor: '-5' })).rejects.toThrow();
      await expect(rate({ panelId: SEED_IDS.botB1 })).rejects.toThrow();
      const reader = adminActorFor(
        await createAdmin(ctx.container, tenantA, { username: 'support-a', roleKeys: ['support'] }),
      );
      await expect(
        ctx.container.addonRates.save(tenantA, reader, {
          kind: 'TRAFFIC',
          title: 'x',
          active: true,
          panelId: null,
          productId: null,
          unitPriceMinor: '1',
          currency: 'IRT',
          min: 1,
          max: 1,
          step: 1,
          idempotencyKey: 'denied-rate-key',
          current: null,
        }),
      ).rejects.toMatchObject({ code: PLATFORM_ERROR_CODES.PERMISSION_DENIED });
    });

    it('stays inside its shop', async () => {
      await rate();
      const other = adminActorFor(
        await createAdmin(ctx.container, tenantB, { username: 'owner-b', roleKeys: ['owner'] }),
      );
      expect((await ctx.container.addonRates.list(tenantB, other)).rates).toEqual([]);
    });

    it('the most specific rate prices a service', async () => {
      const service = await activeService('scoped');
      await rate();
      await rate({ unitPriceMinor: '2000', panelId });
      const { order } = await draft(service.id, 'ADD_TRAFFIC', { trafficGb: 10 });
      expect(order.totals.total).toEqual(money(20_000n, 'IRT'));
    });
  });

  describe('one amount', () => {
    it('sells traffic by the GB at the server’s price and adds exactly that', async () => {
      const service = await activeService('gb');
      await rate();
      const order = await buy(service.id, 'ADD_TRAFFIC', { trafficGb: 15 });
      expect(order.totals.total).toEqual(money(45_000n, 'IRT'));
      expect(order.line.specification).toMatchObject({
        trafficBytes: 15n * BYTES_PER_GB,
        durationDays: 0,
      });
      await ctx.container.provisionerLoop.tick();
      const after = await reload(service.id);
      expect(after.trafficLimitBytes).toBe(PLAN_BYTES + 15n * BYTES_PER_GB);
      expect(after.expiresAt).toEqual(service.expiresAt);
      expect(panel.users.get(service.providerUsername)?.dataLimit).toBe(
        Number(PLAN_BYTES + 15n * BYTES_PER_GB),
      );
    });

    it('sells time by the day and leaves the traffic alone', async () => {
      const service = await activeService('day');
      await timeRate();
      const order = await buy(service.id, 'ADD_TIME', { days: 14 });
      expect(order.totals.total).toEqual(money(14_000n, 'IRT'));
      await ctx.container.provisionerLoop.tick();
      const after = await reload(service.id);
      expect(days(service.expiresAt, after.expiresAt)).toBe(14);
      expect(after.trafficLimitBytes).toBe(PLAN_BYTES);
    });

    it.each([
      ['zero', { trafficGb: 0 }],
      ['negative', { trafficGb: -5 }],
      ['a fraction', { trafficGb: 7.5 }],
      ['under the minimum', { trafficGb: 4 }],
      ['over the maximum', { trafficGb: 105 }],
      ['the wrong thing', { days: 7 }],
      ['nothing', {}],
      ['more than was asked for', { trafficGb: 5, days: 7 }],
    ])('refuses %s', async (_name, custom) => {
      const service = await activeService('bad');
      await rate();
      await timeRate();
      await expect(draft(service.id, 'ADD_TRAFFIC', custom)).rejects.toMatchObject({
        code: COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
      });
      expect(await count(sql`SELECT count(*)::int AS n FROM service_commercial_actions`)).toBe(0);
    });

    it('honours the quote when the price moves, and refuses it once the rate is off', async () => {
      const service = await activeService('moved');
      const made = await rate();
      const { order } = await draft(service.id, 'ADD_TRAFFIC', { trafficGb: 10 });
      const dearer = await rate({
        current: { id: made.id, version: 1 },
        unitPriceMinor: '9000',
      });
      const second = await draft(service.id, 'ADD_TRAFFIC', { trafficGb: 10 });
      expect(second.order.totals.total.amountMinor).toBe(90_000n);
      expect((await confirm(order.id)).totals.total.amountMinor).toBe(30_000n);
      await rate({ current: { id: made.id, version: dearer.version }, active: false });
      await expect(confirm(second.order.id)).rejects.toMatchObject({
        code: COMMERCE_ERROR_CODES.SERVICE_ACTION_UNAVAILABLE,
      });
      expect(
        await rows(sql`SELECT traffic_rate_version AS v, traffic_unit_price::text AS p
                         FROM service_commercial_actions ORDER BY traffic_rate_version`),
      ).toEqual([
        { v: 1, p: '3000' },
        { v: 2, p: '9000' },
      ]);
    });

    it('sells to the owner of the service only, and the packages stay as they were', async () => {
      const service = await activeService('mine');
      await rate();
      const other = await ctx.container.customers.resolveFromUpdate(tenantA, systemActor('r2'), {
        intake: 'INTERNAL',
        idempotencyKey: 'resolve-other',
        telegramUserId: '930930',
        from: { id: 930930, first_name: 'علی' },
        botInstanceId: BOT_A,
      });
      await expect(
        ctx.container.commercialActions.draft(tenantA, systemActor('x'), other.customer.id, {
          serviceId: service.id,
          kind: 'ADD_TRAFFIC',
          custom: { trafficGb: 5 },
          idempotencyKey: 'foreign-draft',
        }),
      ).rejects.toThrow();
      const pack = await ctx.container.serviceAddons.create(tenantA, owner, {
        idempotencyKey: 'fixed-pack',
        draft: {
          kind: 'ADD_TRAFFIC',
          title: 'بسته ۱۰ گیگ',
          sortOrder: 1,
          specification: {
            kind: 'ADD_TRAFFIC',
            trafficBytes: 10n * BYTES_PER_GB,
            durationDays: null,
          },
          price: money(22_000n, 'IRT'),
        },
      });
      await ctx.container.serviceAddons.activate(tenantA, owner, {
        idempotencyKey: 'fixed-pack-on',
        addonId: pack.id,
      });
      const { order } = await ctx.container.commercialActions.draft(
        tenantA,
        systemActor('pack'),
        customerA,
        {
          serviceId: service.id,
          kind: 'ADD_TRAFFIC',
          addonId: pack.id,
          idempotencyKey: 'fixed-pack-quote',
        },
      );
      expect(order.totals.total.amountMinor).toBe(22_000n);
    });
  });

  it('3X-UI declares neither change, so none of this is ever offered there', () => {
    const declared = providerDescriptor('sanaei')?.capabilities ?? [];
    expect(declared).not.toContain('ADD_VOLUME');
    expect(declared).not.toContain('ADD_TIME');
  });

  describe('both at once', () => {
    const both = { trafficGb: 10, days: 14 };
    const ready = async (name: string) => {
      const service = await activeService(name);
      await rate();
      await timeRate();
      await allowBoth();
      return service;
    };

    it('is not sold until its own switch is on and both rates exist', async () => {
      const service = await activeService('off');
      await rate();
      await timeRate();
      await expect(draft(service.id, 'ADD_TRAFFIC_TIME', both)).rejects.toMatchObject({
        code: COMMERCE_ERROR_CODES.SERVICE_ACTION_UNAVAILABLE,
      });
      await allowBoth();
      expect(
        await ctx.container.commercialActions.availableFor(tenantA, systemActor('a'), service),
      ).toContain('ADD_TRAFFIC_TIME');
    });

    it('is one order, one charge and one panel write, each amount recorded apart', async () => {
      const service = await ready('one');
      const before = puts();
      const order = await buy(service.id, 'ADD_TRAFFIC_TIME', both);
      expect(order.totals.total).toEqual(money(44_000n, 'IRT'));
      expect(order.line.specification).toMatchObject({
        trafficBytes: 10n * BYTES_PER_GB,
        durationDays: 14,
      });
      expect(order.totals.quote.trace.map((step) => step.amountAfter.amountMinor)).toEqual([
        30_000n,
        44_000n,
      ]);
      await ctx.container.provisionerLoop.tick();
      await makeDue();
      await ctx.container.provisionerLoop.tick();
      const after = await reload(service.id);
      expect(after.trafficLimitBytes).toBe(PLAN_BYTES + 10n * BYTES_PER_GB);
      expect(days(service.expiresAt, after.expiresAt)).toBe(14);
      expect(puts() - before).toBe(1);
      expect((await operationOf(service.id, 'ADD_TRAFFIC_TIME'))?.state).toBe('SUCCEEDED');
      expect(
        await count(
          sql`SELECT count(*)::int AS n FROM wallet_entries WHERE direction = 'DEBIT' AND amount = 44000`,
        ),
      ).toBe(1);
    });

    it('a replayed quote, confirmation and payment buy it once', async () => {
      const service = await ready('twice');
      const first = await draft(service.id, 'ADD_TRAFFIC_TIME', both, 'same-quote');
      const again = await draft(service.id, 'ADD_TRAFFIC_TIME', both, 'same-quote');
      expect(again.order.id).toBe(first.order.id);
      for (let n = 0; n < 2; n += 1) await confirm(first.order.id, 'same-confirm');
      for (let n = 0; n < 2; n += 1) await pay(first.order.id, 'same-pay');
      for (let n = 0; n < 3; n += 1) {
        await ctx.container.provisionerLoop.tick();
        await makeDue();
      }
      const after = await reload(service.id);
      expect(after.trafficLimitBytes).toBe(PLAN_BYTES + 10n * BYTES_PER_GB);
      expect(days(service.expiresAt, after.expiresAt)).toBe(14);
    });

    it('a lost answer is settled by reading both, without a second write or a refund', async () => {
      const service = await ready('lost');
      panel.behaviour = 'modify-lost-after-apply';
      const order = await buy(service.id, 'ADD_TRAFFIC_TIME', both);
      const before = puts();
      await ctx.container.provisionerLoop.tick();
      expect((await operationOf(service.id, 'ADD_TRAFFIC_TIME'))?.state).toBe('UNKNOWN');
      panel.behaviour = 'healthy';
      // An operator gave the account more meanwhile; what it really holds is what is kept.
      panel.users.get(service.providerUsername)!.dataLimit! += Number(5n * BYTES_PER_GB);
      await makeDue();
      await ctx.container.provisionerLoop.tick();
      expect((await operationOf(service.id, 'ADD_TRAFFIC_TIME'))?.state).toBe('SUCCEEDED');
      expect(puts() - before).toBe(1);
      expect((await reload(service.id)).trafficLimitBytes).toBe(PLAN_BYTES + 15n * BYTES_PER_GB);
      expect(
        await count(
          sql`SELECT count(*)::int AS n FROM wallet_entries WHERE reason = 'REFUND' AND customer_id = ${customerA}`,
        ),
      ).toBe(0);
      expect(order.id).toBeDefined();
    });

    it('half a change is never called delivered, refunded or sent again: it waits for a person', async () => {
      const service = await ready('half');
      panel.behaviour = 'modify-half-applied';
      await buy(service.id, 'ADD_TRAFFIC_TIME', both);
      const before = puts();
      await ctx.container.provisionerLoop.tick();
      panel.behaviour = 'healthy';
      for (let n = 0; n < 6; n += 1) {
        await makeDue();
        await ctx.container.provisionerLoop.tick();
      }
      expect((await operationOf(service.id, 'ADD_TRAFFIC_TIME'))?.state).toBe('UNKNOWN');
      expect(puts() - before).toBe(1);
      expect(
        await count(sql`SELECT count(*)::int AS n FROM wallet_entries WHERE reason = 'REFUND'`),
      ).toBe(0);
      // And nothing else may be bought on top of the unresolved one.
      const next = await draft(service.id, 'ADD_TRAFFIC', { trafficGb: 5 })
        .then(
          async ({ order }) => {
            await confirm(order.id);
            await pay(order.id);
          },
          (error: unknown) => {
            throw error;
          },
        )
        .then(
          () => 'SOLD',
          () => 'REFUSED',
        );
      expect(next).toBe('REFUSED');
    });
  });

  /*
   * Production acceptance of v1.11.0: an ACTIVE reseller typed 11 and 50 GB at 5,000 a GB and was
   * told the price of the order had changed. Nothing had: the quote of a named amount carries
   * formula steps and no `BASE_PRICE`, and the confirmation read only the latter as the list.
   */
  describe('bought by an active reseller', () => {
    const reseller = async (percent: number | null): Promise<void> => {
      const tier = await ctx.container.resellersAdmin.createTier(tenantA, owner, {
        idempotencyKey: key('tier'),
        write: {
          name: 'نمایندگی',
          pricingMode: percent === null ? 'LIST_PRICE' : 'PERCENTAGE_DISCOUNT',
          discountPercentage: percent,
          creditLimit: money(0n, 'IRT'),
          unpricedListFallback: true,
        },
      });
      await ctx.container.resellersAdmin.replaceGrants(tenantA, owner, {
        idempotencyKey: key('grants'),
        tierId: tier.id,
        grants: EVERY_GRANT,
      });
      await ctx.container.resellersAdmin.register(tenantA, owner, {
        idempotencyKey: key('register'),
        customerId: customerA,
        write: {
          tierId: tier.id,
          pricingMode: 'TIER',
          discountPercentage: null,
          creditLimit: null,
        },
      });
    };
    const productionRate = () => rate({ unitPriceMinor: '5000', min: 1, max: 1000, step: 1 });

    it.each([
      ['11', '55000'],
      ['۵۰', '250000'],
    ])('typing %s GB reaches the pre-invoice and settles at %s', async (typed, total) => {
      const service = await activeService('reseller-typed');
      await reseller(null);
      await productionRate();
      const handle = (update: ReturnType<typeof tapUpdate> | ReturnType<typeof say>) =>
        runtime().handle(tenantA, systemActor(key('bot')), update);
      await handle(tapUpdate(`ea:${service.id}`));
      const answered = await handle(say(typed));
      expect(answered.replyKey).not.toBe('bot.order.terms_changed');
      const [order] = await rows<{ id: string; total: string; state: string }>(
        sql`SELECT id, total_amount::text AS total, state FROM orders WHERE purpose = 'ADD_TRAFFIC'`,
      );
      expect(order?.total).toBe(total);
      expect(['DRAFT', 'AWAITING_PAYMENT']).toContain(order?.state);
      await confirm(order!.id);
      await pay(order!.id);
      await ctx.container.provisionerLoop.tick();
      expect((await reload(service.id)).trafficLimitBytes).toBe(
        PLAN_BYTES + (BigInt(total) / 5000n) * BYTES_PER_GB,
      );
    });

    it('confirms days, and both at once, against the whole list price', async () => {
      const service = await activeService('reseller-both');
      await reseller(20);
      await productionRate();
      await timeRate({ min: 1, max: 365, step: 1 });
      await allowBoth();
      const time = await draft(service.id, 'ADD_TIME', { days: 13 });
      expect(time.order.totals.total.amountMinor).toBe(10_400n);
      await expect(confirm(time.order.id)).resolves.toMatchObject({ state: 'AWAITING_PAYMENT' });
      const both = await draft(service.id, 'ADD_TRAFFIC_TIME', { trafficGb: 11, days: 13 });
      // (11 x 5,000 + 13 x 1,000) less the tier's 20 percent.
      expect(both.order.totals.total.amountMinor).toBe(54_400n);
      await expect(confirm(both.order.id)).resolves.toMatchObject({ state: 'AWAITING_PAYMENT' });
      expect(
        await rows(sql`SELECT list_amount::text AS list, cost_amount::text AS cost,
                              margin_amount::text AS margin FROM order_reseller_terms
                        WHERE order_id = ${both.order.id}`),
      ).toEqual([{ list: '68000', cost: '54400', margin: '13600' }]);
    });

    it('still refuses a quote whose reseller price really changed, and takes nothing', async () => {
      const service = await activeService('reseller-changed');
      await reseller(20);
      await productionRate();
      const { order } = await draft(service.id, 'ADD_TRAFFIC', { trafficGb: 11 });
      const standing = await rows<{ tier_id: string }>(
        sql`SELECT tier_id FROM resellers WHERE customer_id = ${customerA}`,
      );
      await ctx.container.database.db.execute(
        sql`UPDATE reseller_tiers SET discount_percentage = 10 WHERE id = ${standing[0]!.tier_id}`,
      );
      await expect(confirm(order.id)).rejects.toMatchObject({
        code: COMMERCE_ERROR_CODES.RESELLER_TERMS_CHANGED,
      });
      expect(
        await count(
          sql`SELECT count(*) AS n FROM orders WHERE id = ${order.id} AND state = 'DRAFT'`,
        ),
      ).toBe(1);
      const again = await draft(service.id, 'ADD_TRAFFIC', { trafficGb: 11 });
      expect(again.order.totals.total.amountMinor).toBe(49_500n);
      await expect(confirm(again.order.id)).resolves.toMatchObject({ state: 'AWAITING_PAYMENT' });
    });
  });

  describe('without a step, and without packages', () => {
    it('reads a larger step stored by an earlier version as one, and drops it at the next save', async () => {
      const service = await activeService('stored-step');
      const made = await rate();
      await ctx.container.database.db.execute(
        sql`UPDATE service_addon_rates SET step_quantity = 5 WHERE id = ${made.id}`,
      );
      expect((await ctx.container.addonRates.list(tenantA, owner)).rates[0]?.step).toBe(1);
      const { order } = await draft(service.id, 'ADD_TRAFFIC', { trafficGb: 11 });
      expect(order.totals.total).toEqual(money(33_000n, 'IRT'));
      await rate({ max: 97, current: { id: made.id, version: 1 } });
      expect(
        await rows(sql`SELECT step_quantity AS step, max_quantity AS max FROM service_addon_rates`),
      ).toEqual([{ step: 1, max: 97 }]);
    });

    it('offers a choice again as soon as there is one', async () => {
      const service = await activeService('choice');
      await rate();
      await timeRate();
      const tap = (data: string) =>
        runtime().handle(tenantA, systemActor(key('bot')), tapUpdate(data));
      expect((await tap(`h:${service.id}`)).replyKey).toBe('bot.service.addon_ask_time');
      await allowBoth();
      expect((await tap(`h:${service.id}`)).replyKey).toBe('bot.service.addon_choice');
      expect(drawnCallbacks()).toEqual(
        expect.arrayContaining([`ed:${service.id}`, `eb:${service.id}`]),
      );
    });
  });

  describe('deleted by the owner', () => {
    const pack = async () => {
      const made = await ctx.container.serviceAddons.create(tenantA, owner, {
        idempotencyKey: key('pack'),
        draft: {
          kind: 'ADD_TRAFFIC',
          title: 'بسته ۱۰ گیگ',
          sortOrder: 1,
          specification: {
            kind: 'ADD_TRAFFIC',
            trafficBytes: 10n * BYTES_PER_GB,
            durationDays: null,
          },
          price: money(22_000n, 'IRT'),
          active: true,
        },
      });
      return made.id;
    };
    const buyPack = async (serviceId: string, addonId: string) => {
      const as = key('pack-quote');
      const { order } = await ctx.container.commercialActions.draft(
        tenantA,
        systemActor(as),
        customerA,
        { serviceId, kind: 'ADD_TRAFFIC', addonId, idempotencyKey: as },
      );
      return order;
    };
    const audited = (action: string) =>
      count(
        sql`SELECT count(*) AS n FROM audit_logs WHERE action = ${action} AND result = 'SUCCESS'`,
      );

    it('a package leaves the lists and the sale, and a purchase already confirmed is delivered', async () => {
      const service = await activeService('pack-delete');
      const addonId = await pack();
      const paid = await buyPack(service.id, addonId);
      await confirm(paid.id);
      const drafted = await buyPack(service.id, addonId);
      const command = { idempotencyKey: 'pack-delete-key', addonId };
      await ctx.container.serviceAddons.remove(tenantA, owner, command);
      await expect(ctx.container.serviceAddons.remove(tenantA, owner, command)).resolves.toEqual({
        deleted: true,
      });
      expect(await audited('addon.delete')).toBe(1);
      const gone = { code: COMMERCE_ERROR_CODES.ADDON_NOT_FOUND };
      for (const again of [
        () =>
          ctx.container.serviceAddons.remove(tenantA, owner, {
            ...command,
            idempotencyKey: key('x'),
          }),
        () => ctx.container.serviceAddons.get(tenantA, owner, addonId),
        () =>
          ctx.container.serviceAddons.activate(tenantA, owner, {
            idempotencyKey: key('x'),
            addonId,
          }),
      ]) {
        await expect(again()).rejects.toMatchObject(gone);
      }
      const list = await ctx.container.serviceAddons.list(tenantA, owner, { search: {} });
      expect(list.items).toEqual([]);
      await expect(confirm(drafted.id)).rejects.toMatchObject({
        code: COMMERCE_ERROR_CODES.ADDON_NOT_PURCHASABLE,
      });
      await pay(paid.id);
      await ctx.container.provisionerLoop.tick();
      expect((await reload(service.id)).trafficLimitBytes).toBe(PLAN_BYTES + 10n * BYTES_PER_GB);
      expect(
        await count(
          sql`SELECT count(*) AS n FROM service_commercial_actions WHERE addon_id = ${addonId}`,
        ),
      ).toBe(2);
    });

    it('a rate stops selling at once, is listed no more, and frees its place', async () => {
      const service = await activeService('rate-delete');
      const made = await rate();
      const { order } = await draft(service.id, 'ADD_TRAFFIC', { trafficGb: 11 });
      const reader = adminActorFor(
        await createAdmin(ctx.container, tenantA, { username: 'support-d', roleKeys: ['support'] }),
      );
      await expect(
        ctx.container.addonRates.remove(tenantA, reader, made.id, {
          idempotencyKey: key('denied'),
        }),
      ).rejects.toMatchObject({ code: PLATFORM_ERROR_CODES.PERMISSION_DENIED });
      const other = adminActorFor(
        await createAdmin(ctx.container, tenantB, { username: 'owner-bd', roleKeys: ['owner'] }),
      );
      await expect(
        ctx.container.addonRates.remove(tenantB, other, made.id, {
          idempotencyKey: key('foreign'),
        }),
      ).rejects.toMatchObject({ code: COMMERCE_ERROR_CODES.ADDON_NOT_FOUND });
      const body = { idempotencyKey: key('rate-delete') };
      await ctx.container.addonRates.remove(tenantA, owner, made.id, body);
      await ctx.container.addonRates.remove(tenantA, owner, made.id, body);
      expect(await audited('addon_rate.delete')).toBe(1);
      expect((await ctx.container.addonRates.list(tenantA, owner)).rates).toEqual([]);
      await expect(rate({ current: { id: made.id, version: 1 } })).rejects.toMatchObject({
        code: COMMERCE_ERROR_CODES.ADDON_NOT_FOUND,
      });
      await expect(confirm(order.id)).rejects.toMatchObject({
        code: COMMERCE_ERROR_CODES.SERVICE_ACTION_UNAVAILABLE,
      });
    });

    it('a product keeps its services and orders, and cannot be sold, edited or brought back', async () => {
      const service = await activeService('product-delete');
      const productId = service.productId as ProductId;
      const waiting = await ctx.container.orders.createDraft(tenantA, systemActor(key('d')), {
        idempotencyKey: key('waiting'),
        customerId: customerA,
        productId,
      });
      const held = await ctx.container.orders.createDraft(tenantA, systemActor(key('d')), {
        idempotencyKey: key('held'),
        customerId: customerA,
        productId,
      });
      await ctx.container.orders.confirm(tenantA, systemActor(key('d')), {
        idempotencyKey: key('held-confirm'),
        customerId: customerA,
        orderId: held.id,
      });
      await rate();
      // Two administrators at once: one deletes it and the other finds it gone.
      const raced = await Promise.allSettled(
        ['one', 'two'].map((name) =>
          ctx.container.products.remove(tenantA, owner, { idempotencyKey: key(name), productId }),
        ),
      );
      expect(raced.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
      expect(await audited('product.delete')).toBe(1);
      const gone = { code: COMMERCE_ERROR_CODES.PRODUCT_NOT_FOUND };
      await expect(ctx.container.products.get(tenantA, owner, productId)).rejects.toMatchObject(
        gone,
      );
      await expect(
        ctx.container.products.activate(tenantA, owner, { idempotencyKey: key('x'), productId }),
      ).rejects.toMatchObject(gone);
      expect((await ctx.container.products.list(tenantA, owner, { search: {} })).items).toEqual([]);
      await expect(
        ctx.container.database.db.execute(
          sql`UPDATE products SET status = 'ACTIVE' WHERE id = ${productId}`,
        ),
      ).rejects.toThrow();
      await expect(
        ctx.container.orders.confirm(tenantA, systemActor(key('d')), {
          idempotencyKey: key('waiting-confirm'),
          customerId: customerA,
          orderId: waiting.id,
        }),
      ).rejects.toMatchObject({ code: COMMERCE_ERROR_CODES.PRODUCT_NOT_PURCHASABLE });
      // What was confirmed before is still delivered, and what was sold before is still served.
      await fund('held');
      await pay(held.id);
      await ctx.container.provisionerLoop.tick();
      expect((await services.findByOrderId(tenantA, held.id))?.state).toBe('ACTIVE');
      await buy(service.id, 'ADD_TRAFFIC', { trafficGb: 11 });
      await ctx.container.provisionerLoop.tick();
      expect((await reload(service.id)).trafficLimitBytes).toBe(PLAN_BYTES + 11n * BYTES_PER_GB);
      expect(
        await count(sql`SELECT count(*) AS n FROM orders WHERE product_id = ${productId}`),
      ).toBeGreaterThanOrEqual(3);
      // Its category holds nothing an operator can see, so it can go too.
      await ctx.container.productCategories.remove(tenantA, owner, {
        idempotencyKey: key('category'),
        categoryId: SEED_IDS.categoryA,
      });
    });

    it('only what can be sold today is offered to a selector for future sales', async () => {
      const selling = (await activeService('sellable')).productId;
      const make = async (
        title: string,
        over: { panel?: null; price?: null; hidden?: true } = {},
      ) => {
        const made = await products.create(tenantA, {
          id: ctx.container.ids.uuid() as ProductId,
          draft: {
            title,
            description: null,
            audience: over.hidden === true ? 'HIDDEN' : 'EVERYONE',
            sortOrder: 1,
            panelId: over.panel === null ? null : (panelId as PanelId),
            categoryId: SEED_IDS.categoryA as ProductCategoryId,
            specification: { durationDays: 30, trafficBytes: 0n, deviceLimit: null },
            price: over.price === null ? null : money(1_000n, 'IRT'),
            display: EMPTY_PRODUCT_DISPLAY,
          },
          now: ctx.container.clock.now(),
        });
        return made.id;
      };
      const on = (id: ProductId) =>
        products.setStatus(tenantA, id, 'INACTIVE', 'ACTIVE', ctx.container.clock.now());
      await make('غیرفعال');
      const historical = await make('تاریخی', { panel: null, hidden: true });
      await ctx.container.database.db.execute(
        sql`UPDATE products SET source = 'MIRZA', source_ref = 'product:1' WHERE id = ${historical}`,
      );
      await on(await make('بدون پنل', { panel: null }));
      await on(await make('بدون قیمت', { price: null }));
      const deleted = await make('حذف‌شده');
      await on(deleted);
      await ctx.container.products.remove(tenantA, owner, {
        idempotencyKey: key('sellable-delete'),
        productId: deleted,
      });
      const hidden = await make('پنهان ولی فعال', { hidden: true });
      await on(hidden);
      const page = await ctx.container.products.list(tenantA, owner, {
        sellable: true,
        search: {},
      });
      expect(page.items.map(({ id }) => id).sort()).toEqual([selling, hidden].sort());
      const everything = await ctx.container.products.list(tenantA, owner, { search: {} });
      expect(everything.items).toHaveLength(6);
    });
  });

  describe('typed in the bot', () => {
    it('asks, refuses a wrong figure, and drafts the right one at the quoted price', async () => {
      const service = await activeService('bot');
      await rate();
      const handle = (update: ReturnType<typeof tapUpdate> | ReturnType<typeof say>) =>
        runtime().handle(tenantA, systemActor(key('bot')), update);
      // No package is for sale, so the button asks for the amount and offers no list of one.
      expect((await handle(tapUpdate(`v:${service.id}`))).replyKey).toBe(
        'bot.service.addon_ask_traffic',
      );
      expect(lastMessage()).not.toContain('گام');
      expect((await handle(tapUpdate(`ea:${service.id}`))).replyKey).toBe(
        'bot.service.addon_ask_traffic',
      );
      expect((await handle(say('۴'))).replyKey).toBe('bot.service.addon_invalid_traffic');
      expect((await handle(say('-10'))).replyKey).toBe('bot.service.addon_invalid_traffic');
      const typed = say('۱۰');
      await handle(typed);
      await handle(typed);
      expect(
        await rows(sql`SELECT purpose, total_amount::text AS total FROM orders
                        WHERE purpose = 'ADD_TRAFFIC'`),
      ).toEqual([{ purpose: 'ADD_TRAFFIC', total: '30000' }]);
    });

    it('asks for the traffic, then the days, and drafts one order for both', async () => {
      const service = await activeService('botboth');
      await rate();
      await timeRate();
      await allowBoth();
      const handle = (update: ReturnType<typeof tapUpdate> | ReturnType<typeof say>) =>
        runtime().handle(tenantA, systemActor(key('bot')), update);
      expect((await handle(tapUpdate(`eb:${service.id}`))).replyKey).toBe(
        'bot.service.addon_ask_traffic',
      );
      expect((await handle(say('10'))).replyKey).toBe('bot.service.addon_ask_time');
      expect((await handle(say('6'))).replyKey).toBe('bot.service.addon_invalid_time');
      await handle(say('١٤'));
      expect(
        await rows(sql`SELECT line_traffic_bytes::text AS b, line_duration_days AS d,
                              total_amount::text AS total
                         FROM orders WHERE purpose = 'ADD_TRAFFIC_TIME'`),
      ).toEqual([{ b: (10n * BYTES_PER_GB).toString(), d: 14, total: '44000' }]);
    });

    it('an expired question is not answered later', async () => {
      const service = await activeService('stale');
      await rate();
      await runtime().handle(tenantA, systemActor('t'), tapUpdate(`ea:${service.id}`));
      await ctx.container.database.db.execute(
        sql`UPDATE customer_text_captures SET opened_at = now() - interval '2 hours', expires_at = now() - interval '1 hour'`,
      );
      await runtime().handle(tenantA, systemActor('t2'), say('10'));
      expect(await count(sql`SELECT count(*)::int AS n FROM service_commercial_actions`)).toBe(0);
    });
  });

  describe('a service attached from an existing account', () => {
    let rick: FakeRickpanel;
    afterEach(async () => {
      await rick?.close();
    });

    it('is sold and delivered one amount, the other, and both at once', async () => {
      rick = await startFakeRickpanel({ host: '127.0.0.3' });
      const created = await ctx.container.panels.create(tenantA, owner, {
        name: 'Rick',
        providerType: 'rickpanel',
        baseUrl: rick.baseUrl,
        credentials: { username: rick.username, password: rick.password },
        activation: {},
        idempotencyKey: 'panel-rick-create',
      });
      const rickId = created.view.panel.id;
      await validatePanelConnection(ctx.container, tenantA, rickId);
      const product = await products.create(tenantA, {
        id: ctx.container.ids.uuid() as ProductId,
        draft: {
          title: 'پلن ریک',
          description: null,
          audience: 'EVERYONE',
          sortOrder: 20,
          panelId: rickId as PanelId,
          categoryId: SEED_IDS.categoryA as ProductCategoryId,
          specification: { durationDays: 30, trafficBytes: PLAN_BYTES, deviceLimit: null },
          price: money(250_000n, 'IRT'),
          display: EMPTY_PRODUCT_DISPLAY,
        },
        now: ctx.container.clock.now(),
      });
      await products.setStatus(
        tenantA,
        product.id,
        'INACTIVE',
        'ACTIVE',
        ctx.container.clock.now(),
      );
      const expire = Math.floor(Date.now() / 1000) + 20 * 86_400;
      rick.seedUser('existing_ali', { expire, dataLimit: Number(80n * BYTES_PER_GB) });
      const request = {
        productId: product.id,
        panelId: rickId,
        username: 'existing_ali',
      };
      const preview = await ctx.container.vpnAttachmentPreview.preview(
        tenantA,
        owner,
        customerA,
        request,
      );
      expect(preview).toMatchObject({
        outcome: 'FOUND',
        status: 'ACTIVE',
        totalBytes: (80n * BYTES_PER_GB).toString(),
        expiresAt: new Date(expire * 1000).toISOString(),
      });
      if (preview.outcome !== 'FOUND') throw new Error(preview.outcome);
      const attached = await ctx.container.vpnAttachments.attach(tenantA, owner, customerA, {
        ...request,
        idempotencyKey: 'attach-ali-key',
        confirmed: {
          panelRevision: preview.panelRevision,
          status: preview.status,
          totalBytes: preview.totalBytes,
          expiresAt: preview.expiresAt,
        },
        reason: 'سرویس قبلی مشتری',
      });
      if (attached.outcome !== 'ATTACHED') throw new Error(attached.outcome);
      await rate();
      await timeRate();
      await allowBoth();
      await fund('attached');
      const service = await reload(attached.serviceId);
      await buy(service.id, 'ADD_TRAFFIC', { trafficGb: 20 });
      await ctx.container.provisionerLoop.tick();
      const more = await reload(service.id);
      expect(more.trafficLimitBytes).toBe(100n * BYTES_PER_GB);
      expect(more.expiresAt).toEqual(service.expiresAt);
      await buy(service.id, 'ADD_TIME', { days: 7 });
      await ctx.container.provisionerLoop.tick();
      const longer = await reload(service.id);
      expect(days(service.expiresAt, longer.expiresAt)).toBe(7);
      expect(longer.trafficLimitBytes).toBe(100n * BYTES_PER_GB);
      const writes = () => rick.requests.filter((one) => one.method === 'PUT').length;
      const before = writes();
      await buy(service.id, 'ADD_TRAFFIC_TIME', { trafficGb: 10, days: 14 });
      await ctx.container.provisionerLoop.tick();
      expect(writes() - before).toBe(1);
      expect(rick.users.get('existing_ali')).toMatchObject({
        dataLimit: Number(110n * BYTES_PER_GB),
        expire: expire + 21 * 86_400,
      });
      // The attachment is still not a sale; the three add-ons are.
      expect(
        await rows(
          sql`SELECT origin, count(*)::int AS n FROM orders GROUP BY origin ORDER BY origin`,
        ),
      ).toEqual([
        { origin: 'SERVICE_ATTACHMENT', n: 1 },
        { origin: 'STANDARD', n: 3 },
      ]);
    });
  });
});
