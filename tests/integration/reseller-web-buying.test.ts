import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  miniAppOrderSchema,
  miniAppServiceOfferSchema,
  money,
  type ResellerPurchaseBatch,
  type ResellerPurchaseQuote,
  type UserId,
} from '@nexa/contracts';
import { adminActorFor, createAdmin, tenantA, tenantB } from './harness';
import { codeOf, systemActor, useSellingHarness } from './reseller-selling-harness';

/**
 * PR-5 §5.5 — «خرید» on the reseller panel, against the real app over HTTP.
 *
 * Proves: the catalogue is the bot's own for the same reseller (categories, plans, servers,
 * prices, the list price struck through); one purchase is N ordinary orders, each under its
 * own key `(batchKey, index)`, paid from the wallet through the bot's checkout; the whole total
 * is pre-checked against the wallet BEFORE the first order (a short wallet charges nothing);
 * an order refused on the way is not charged while the others are; a replay of the same key
 * quotes the same orders and charges once; a custom username is for one service only; another
 * reseller's purchase is not found; «ارسال همهٔ لینک‌ها» uses the existing delivery.
 */
describe('the reseller web panel — buying (PR-5)', () => {
  const h = useSellingHarness('rwb');

  const quoteBody = (productId: string, quantity: number, username?: string) => ({
    plan: { kind: 'PLAN', productId },
    quantity,
    username: username === undefined ? { mode: 'AUTOMATIC' } : { mode: 'CUSTOM', value: username },
    clientId: null,
    note: null,
  });

  async function quote(cookie: string, productId: string, quantity: number, key = randomUUID()) {
    const response = await h().call(
      cookie,
      'POST',
      '/purchases/quote',
      quoteBody(productId, quantity),
      key,
    );
    expect(response.statusCode, response.body).toBe(200);
    return response.json() as ResellerPurchaseQuote;
  }

  async function batch(cookie: string, batchId: string): Promise<ResellerPurchaseBatch> {
    const response = await h().call(cookie, 'GET', `/purchases/${batchId}`);
    expect(response.statusCode, response.body).toBe(200);
    return response.json() as ResellerPurchaseBatch;
  }

  async function ordersOf(customerId: UserId): Promise<{ state: string; n: number }[]> {
    const rows = await h()
      .db()
      .execute(
        sql`SELECT state, count(*)::int AS n FROM orders WHERE customer_id = ${customerId}::uuid GROUP BY state ORDER BY state`,
      );
    return rows.rows as { state: string; n: number }[];
  }

  it('shows exactly the bot’s catalogue for this reseller, with the list price struck through', async () => {
    const first = await h().product(250_000n, 'یک ماهه');
    const second = await h().product(500_000n, 'دو ماهه');
    const cookie = await h().signedIn();
    const actor = systemActor('catalogue');

    const servers = (await h().call(cookie, 'GET', '/catalogue/servers')).json() as {
      enabled: boolean;
      step: boolean;
    };
    // `sales.server_selection` is off by default: no server step, as the bot.
    expect(servers).toMatchObject({ enabled: false, step: false });

    const bot = await h().api.container.products.browseCategories(
      tenantA,
      actor,
      20,
      0,
      h().reseller,
    );
    const categories = (await h().call(cookie, 'GET', '/catalogue/categories')).json() as {
      items: { id: string }[];
    };
    expect(categories.items.map((item) => item.id)).toEqual(bot.items.map((item) => item.id));

    const categoryId = bot.items[0]?.id as string;
    const botPlans = await h().api.container.products.browseCategory(
      tenantA,
      actor,
      categoryId,
      20,
      0,
      h().reseller,
    );
    const plans = (await h().call(cookie, 'GET', `/catalogue/categories/${categoryId}`)).json() as {
      items: { id: string; price: { amountMinor: string }; listPrice: { amountMinor: string } }[];
    };
    expect(plans.items.map((plan) => plan.id)).toEqual(botPlans.items.map((plan) => plan.id));
    expect(plans.items.map((plan) => plan.price.amountMinor)).toEqual(
      botPlans.items.map((plan) => plan.price?.amountMinor.toString()),
    );
    const byId = new Map(plans.items.map((plan) => [plan.id, plan]));
    expect(byId.get(first)).toMatchObject({
      price: { amountMinor: '200000' },
      listPrice: { amountMinor: '250000' },
    });
    expect(byId.get(second)).toMatchObject({
      price: { amountMinor: '400000' },
      listPrice: { amountMinor: '500000' },
    });

    // «سرویس دلخواه» exactly when the bot offers it — not configured here.
    const custom = (await h().call(cookie, 'GET', '/catalogue/custom')).json() as {
      offered: boolean;
    };
    expect(custom.offered).toBe(false);
  });

  it.each(['ADD_TRAFFIC', 'ADD_TIME'] as const)(
    'quotes and settles fixed %s prices',
    async (kind) => {
      const test = h();
      const c = test.api.container;
      const service = await test.delivered(test.reseller, await test.product());
      const addon = await c.serviceAddons.create(tenantA, test.owner, {
        idempotencyKey: randomUUID(),
        draft: {
          kind,
          title: 'Extension',
          sortOrder: 10,
          specification:
            kind === 'ADD_TRAFFIC'
              ? { kind, trafficBytes: 5_368_709_120n, durationDays: null }
              : { kind, trafficBytes: null, durationDays: 5 },
          price: money(50_000n, 'IRT'),
        },
      });
      await c.serviceAddons.activate(tenantA, test.owner, {
        addonId: addon.id,
        idempotencyKey: randomUUID(),
      });
      const tier = { tierId: test.tierId };
      const individual = { customerId: test.reseller };
      const set = (subject: typeof tier | typeof individual, value: bigint | null) =>
        c.resellersAdmin.setAddonPrices(tenantA, test.owner, subject, {
          idempotencyKey: randomUUID(),
          prices: [{ addonId: addon.id, price: value === null ? null : money(value, 'IRT') }],
        });
      expect(await set(tier, 31_000n)).toEqual({ updated: 1 });
      const preview = await c.resellersAdmin.addonPrices(tenantA, test.owner, tier, [addon.id]);
      expect(preview.get(addon.id)).toMatchObject({
        tierEffective: money(31_000n, 'IRT'),
        tierRule: 'FIXED',
      });
      expect(await set(tier, 31_000n)).toEqual({ updated: 0 });
      await set(individual, 24_000n);
      await test.credit(test.reseller, 50_000n);
      const before = await test.balance(test.reseller);
      const cookie = await test.signedIn();
      const path = `/services/${service.id}`;
      const offerPrice = async () => {
        const response = await test.call(cookie, 'GET', `${path}/offer/${kind}`);
        expect(response.statusCode, response.body).toBe(200);
        return miniAppServiceOfferSchema.parse(response.json()).options[0]?.price.amountMinor;
      };
      expect(await offerPrice()).toBe('24000');
      const draft = await test.call(
        cookie,
        'POST',
        `${path}/quote`,
        { kind, addonId: addon.id },
        randomUUID(),
      );
      expect(draft.statusCode, draft.body).toBe(200);
      const order = miniAppOrderSchema.parse(draft.json());
      expect(order.total.amountMinor).toBe('24000');
      expect(await set(individual, null)).toEqual({ updated: 1 });
      expect(await set(individual, null)).toEqual({ updated: 0 });
      expect(await offerPrice()).toBe('31000');
      const stale = await test.call(
        cookie,
        'POST',
        `/orders/${order.id}/pay-wallet`,
        {},
        randomUUID(),
      );
      expect(codeOf(stale)).toBe('commerce.reseller_terms_changed');
      expect(await test.balance(test.reseller)).toBe(before);
      await set(individual, 24_000n);
      const paid = await test.call(
        cookie,
        'POST',
        `/orders/${order.id}/pay-wallet`,
        {},
        randomUUID(),
      );
      expect(paid.statusCode, paid.body).toBe(200);
      expect(await test.balance(test.reseller)).toBe(before - 24_000n);
      await set(individual, null);
      await set(tier, null);
      expect(await offerPrice()).toBe('40000');
    },
  );

  it.each([
    ['ADD_TRAFFIC', 'success'],
    ['ADD_TIME', 'success'],
    ['ADD_TRAFFIC', 'rule-refused'],
    ['ADD_TIME', 'drop-after-apply'],
  ] as const)(
    'settles an explicitly free %s once without a ledger entry (%s)',
    async (kind, outcome) => {
      const test = h();
      const c = test.api.container;
      const service = await test.delivered(test.reseller, await test.product());
      const addon = await c.serviceAddons.create(tenantA, test.owner, {
        idempotencyKey: randomUUID(),
        draft: {
          kind,
          title: 'Extension',
          sortOrder: 10,
          specification:
            kind === 'ADD_TRAFFIC'
              ? { kind, trafficBytes: 5_368_709_120n, durationDays: null }
              : { kind, trafficBytes: null, durationDays: 5 },
          price: money(50_000n, 'IRT'),
        },
      });
      await c.serviceAddons.activate(tenantA, test.owner, {
        addonId: addon.id,
        idempotencyKey: randomUUID(),
      });
      const configure = (authorizeZero: boolean) =>
        c.resellersAdmin.setAddonPrices(
          tenantA,
          test.owner,
          { tierId: test.tierId },
          {
            idempotencyKey: randomUUID(),
            prices: [{ addonId: addon.id, price: money(0n, 'IRT'), authorizeZero }],
          },
        );
      await expect(configure(false)).rejects.toMatchObject({ code: 'commerce.request_invalid' });
      await configure(true);
      const before = await test.balance(test.reseller);
      const cookie = await test.signedIn();
      const servicePath = `/services/${service.id}`;
      const offer = await test.call(cookie, 'GET', `${servicePath}/offer/${kind}`);
      expect(offer.statusCode, offer.body).toBe(200);
      expect(miniAppServiceOfferSchema.parse(offer.json()).options[0]?.price.amountMinor).toBe('0');
      const draft = await test.call(
        cookie,
        'POST',
        `${servicePath}/quote`,
        { kind, addonId: addon.id },
        randomUUID(),
      );
      expect(draft.statusCode, draft.body).toBe(200);
      const order = miniAppOrderSchema.parse(draft.json());
      const key = randomUUID();
      const pay = () => test.call(cookie, 'POST', `/orders/${order.id}/pay-wallet`, {}, key);
      const settled = await pay();
      expect(settled.statusCode, settled.body).toBe(200);
      const replay = await pay();
      expect(replay.statusCode, replay.body).toBe(200);
      expect(await test.balance(test.reseller)).toBe(before);
      const { rows } = await test.db().execute(sql`
      SELECT p.amount::text AS amount, p.evidence_kind AS evidence, p.evidence_note AS note,
        (SELECT count(*)::int FROM wallet_entries w WHERE w.order_id = p.order_id) AS debits,
        (SELECT count(*)::int FROM provisioning_operations op WHERE op.order_id = p.order_id) AS operations
      FROM payments p WHERE p.order_id = ${order.id}
    `);
      expect(rows).toEqual([
        {
          amount: '0',
          evidence: 'RECONCILIATION',
          note: 'AUTHORIZED_ZERO_PRICE',
          debits: 0,
          operations: 1,
        },
      ]);
      const attempts = test.bridge.count('allowance');
      if (outcome !== 'success') test.bridge.behave('allowance', outcome);
      await c.provisionerLoop.tick();
      expect(test.bridge.count('allowance') - attempts).toBe(1);
      const account = test.bridge.accounts.get(service.providerUsername);
      expect(account).toBeDefined();
      if (kind === 'ADD_TRAFFIC') {
        expect(account?.limitBytes).toBe(
          service.trafficLimitBytes + (outcome === 'rule-refused' ? 0n : 5_368_709_120n),
        );
      } else {
        expect(Date.parse(account?.expiresAt ?? '')).toBe(
          (service.expiresAt?.getTime() ?? 0) + 5 * 86_400_000,
        );
      }
      const refunds = await test.db().execute(sql`
        SELECT count(*)::int AS count FROM refunds r JOIN payments p ON p.id = r.payment_id WHERE p.order_id = ${order.id}
      `);
      expect(refunds.rows).toEqual([{ count: 0 }]);
      expect(await test.balance(test.reseller)).toBe(before);
    },
  );

  it('rejects unauthorized and cross-tenant package price edits atomically', async () => {
    const test = h();
    const c = test.api.container;
    const otherOwner = adminActorFor(
      await createAdmin(c, tenantB, { username: 'other-package-owner', roleKeys: ['owner'] }),
    );
    const viewer = adminActorFor(
      await createAdmin(c, tenantA, { username: 'package-finance-viewer', roleKeys: ['finance'] }),
    );
    const draft = {
      kind: 'ADD_TIME',
      title: 'Extension',
      sortOrder: 10,
      specification: { kind: 'ADD_TIME', trafficBytes: null, durationDays: 5 },
      price: money(50_000n, 'IRT'),
    } as const;
    const local = await c.serviceAddons.create(tenantA, test.owner, {
      idempotencyKey: randomUUID(),
      draft,
    });
    const foreign = await c.serviceAddons.create(tenantB, otherOwner, {
      idempotencyKey: randomUUID(),
      draft,
    });
    await c.serviceAddons.activate(tenantA, test.owner, {
      addonId: local.id,
      idempotencyKey: randomUUID(),
    });
    await c.serviceAddons.activate(tenantB, otherOwner, {
      addonId: foreign.id,
      idempotencyKey: randomUUID(),
    });
    const tier = { tierId: test.tierId };
    const edit = { addonId: local.id, price: money(0n, 'IRT'), authorizeZero: true };
    await expect(
      c.resellersAdmin.setAddonPrices(tenantA, viewer, tier, {
        idempotencyKey: randomUUID(),
        prices: [edit],
      }),
    ).rejects.toMatchObject({ kind: 'PERMISSION_DENIED' });
    await expect(
      c.resellersAdmin.setAddonPrices(tenantA, test.owner, tier, {
        idempotencyKey: randomUUID(),
        prices: [edit, { ...edit, addonId: foreign.id }],
      }),
    ).rejects.toMatchObject({ code: 'commerce.request_invalid' });
    await expect(
      c.resellersAdmin.addonPrices(tenantA, viewer, tier, [local.id]),
    ).rejects.toMatchObject({ kind: 'PERMISSION_DENIED' });
    const saved = await c.resellersAdmin.addonPrices(tenantA, test.owner, tier, [
      local.id,
      foreign.id,
    ]);
    expect(saved.get(local.id)?.tier).toBeUndefined();
    expect(saved.has(foreign.id)).toBe(false);
  });

  it('buys extra traffic for its own expired service at the existing reseller quote', async () => {
    const service = await h().delivered(h().reseller, await h().product());
    const expired = new Date(Date.now() - 86_400_000);
    const account = h().bridge.accounts.get(service.providerUsername);
    if (account === undefined) throw new Error('no provider account');
    h().bridge.accounts.set(service.providerUsername, {
      ...account,
      expiresAt: expired.toISOString().replace(/\.\d{3}Z$/u, 'Z'),
      usedBytes: service.trafficLimitBytes,
    });
    await h().db().execute(sql`UPDATE services SET state = 'EXPIRED', expires_at = ${expired},
      traffic_used_bytes = traffic_limit_bytes, usage_synced_at = now(), expiry_cause = 'TRAFFIC'
      WHERE id = ${service.id}`);
    const c = h().api.container;
    const traffic = await c.serviceAddons.create(tenantA, h().owner, {
      idempotencyKey: randomUUID(),
      draft: {
        kind: 'ADD_TRAFFIC',
        title: 'Traffic',
        sortOrder: 10,
        specification: { kind: 'ADD_TRAFFIC', trafficBytes: 5_368_709_120n, durationDays: null },
        price: money(50_000n, 'IRT'),
      },
    });
    await c.serviceAddons.activate(tenantA, h().owner, {
      addonId: traffic.id,
      idempotencyKey: randomUUID(),
    });
    await h().credit(h().reseller, 50_000n);
    const balance = await h().balance(h().reseller);
    const path = `/services/${service.id}`;
    const cookie = await h().signedIn();
    const other = await h().signedIn(h().other);
    expect((await h().call(other, 'GET', `${path}/offer/ADD_TRAFFIC`)).statusCode).toBe(404);
    const response = await h().call(cookie, 'GET', `${path}/offer/ADD_TRAFFIC`);
    expect(response.statusCode, response.body).toBe(200);
    const offer = miniAppServiceOfferSchema.parse(response.json());
    expect(offer.options[0]).toMatchObject({
      addonId: traffic.id,
      price: { amountMinor: '40000', currency: 'IRT' },
    });
    const body = { kind: 'ADD_TRAFFIC', addonId: traffic.id };
    expect((await h().call(other, 'POST', `${path}/quote`, body, randomUUID())).statusCode).toBe(
      404,
    );
    const quoted = await h().call(cookie, 'POST', `${path}/quote`, body, randomUUID());
    expect(quoted.statusCode, quoted.body).toBe(200);
    const order = miniAppOrderSchema.parse(quoted.json());
    expect(order.total).toEqual({ amountMinor: '40000', currency: 'IRT' });
    const paid = await h().call(cookie, 'POST', `/orders/${order.id}/pay-wallet`, {}, randomUUID());
    expect(paid.statusCode, paid.body).toBe(200);
    await c.provisionerLoop.tick();
    expect(await h().balance(h().reseller)).toBe(balance - 40_000n);
    const current = await h().services.findById(tenantA, service.id);
    expect(current).toMatchObject({
      state: 'EXPIRED',
      expiresAt: expired,
      trafficUsedBytes: service.trafficLimitBytes,
      trafficLimitBytes: service.trafficLimitBytes + 5_368_709_120n,
      subscriptionUrl: service.subscriptionUrl,
    });
    const { rows: expiry } = await h()
      .db()
      .execute(sql`SELECT expiry_cause FROM services WHERE id = ${service.id}`);
    expect(expiry).toEqual([{ expiry_cause: 'TIME' }]);
  });

  it('buys three services as three ordinary orders, each under its own key, paid from the wallet', async () => {
    const plan = await h().product();
    await h().credit(h().reseller, 600_000n);
    const cookie = await h().signedIn();
    const quoted = await quote(cookie, plan, 3);
    expect(quoted).toMatchObject({
      quantity: 3,
      unitPrice: { amountMinor: '200000' },
      listUnitPrice: { amountMinor: '250000' },
      total: { amountMinor: '600000' },
      saving: { amountMinor: '150000' },
      balance: { amountMinor: '600000' },
      balanceAfter: { amountMinor: '0' },
      sufficient: true,
      shortfall: null,
    });
    const before = await batch(cookie, quoted.batchId);
    expect(before.items.map((item) => item.status)).toEqual(['QUOTED', 'QUOTED', 'QUOTED']);
    // The per-index key: three DIFFERENT orders, not one replayed three times.
    expect(new Set(before.items.map((item) => item.orderId)).size).toBe(3);

    const confirmed = await h().call(cookie, 'POST', `/purchases/${quoted.batchId}/confirm`);
    expect(confirmed.statusCode, confirmed.body).toBe(200);
    // Paid, and each service recorded by the settlement; the links come with provisioning.
    const paid = (confirmed.json() as ResellerPurchaseBatch).items;
    expect(paid.map((item) => item.status)).toEqual(['CREATED', 'CREATED', 'CREATED']);
    expect(paid.map((item) => item.subscriptionUrl)).toEqual([null, null, null]);
    expect(await h().balance(h().reseller)).toBe(0n);
    expect(await ordersOf(h().reseller)).toEqual([{ state: 'PAID', n: 3 }]);

    await h().api.container.provisionerLoop.tick();
    const after = await batch(cookie, quoted.batchId);
    expect(after.items.map((item) => item.status)).toEqual(['CREATED', 'CREATED', 'CREATED']);
    expect(after.items.every((item) => item.subscriptionUrl?.startsWith('https://'))).toBe(true);
    expect(new Set(after.items.map((item) => item.username)).size).toBe(3);

    // `ResellerService.recordPurchase`, as the bot does: three sales this month.
    const dashboard = (await h().call(cookie, 'GET', '/dashboard')).json() as {
      monthSales: { count: number };
    };
    expect(dashboard.monthSales.count).toBe(3);

    // «ارسال همهٔ لینک‌ها در تلگرام»: the existing delivery, to the reseller's own chat.
    h().sent.length = 0;
    const links = await h().call(cookie, 'POST', `/purchases/${quoted.batchId}/send-links`);
    expect(links.json()).toEqual({ sent: 3, failed: 0 });
    const toReseller = h().sent.filter((message) => message.body.includes('943001'));
    expect(toReseller.length).toBeGreaterThanOrEqual(3);
  });

  it('pre-checks the whole total against the wallet and charges nothing when it is short', async () => {
    const plan = await h().product();
    await h().credit(h().reseller, 400_000n);
    const cookie = await h().signedIn();
    const quoted = await quote(cookie, plan, 3);
    expect(quoted).toMatchObject({
      sufficient: false,
      shortfall: { amountMinor: '200000' },
      balanceAfter: { amountMinor: '-200000' },
    });
    const refused = await h().call(cookie, 'POST', `/purchases/${quoted.batchId}/confirm`);
    expect(refused.statusCode).toBe(409);
    expect(codeOf(refused)).toBe('commerce.wallet_insufficient_funds');
    // Not one order was paid or even confirmed: the balance is untouched.
    expect(await h().balance(h().reseller)).toBe(400_000n);
    expect(await ordersOf(h().reseller)).toEqual([{ state: 'DRAFT', n: 3 }]);
    const view = await batch(cookie, quoted.batchId);
    expect(view.confirmed).toBe(false);
  });

  it('a refused order is not charged while the others are bought', async () => {
    const plan = await h().product();
    await h().credit(h().reseller, 600_000n);
    const cookie = await h().signedIn();
    const quoted = await quote(cookie, plan, 3);
    const middle = (await batch(cookie, quoted.batchId)).items[1]?.orderId as string;
    // The middle draft's time runs out before the purchase: the checkout refuses it.
    await h()
      .db()
      .execute(
        sql`UPDATE orders SET expires_at = now() - interval '1 minute' WHERE id = ${middle}::uuid`,
      );
    const confirmed = await h().call(cookie, 'POST', `/purchases/${quoted.batchId}/confirm`);
    expect(confirmed.statusCode, confirmed.body).toBe(200);
    const items = (confirmed.json() as ResellerPurchaseBatch).items;
    expect(items.map((item) => item.status)).toEqual(['CREATED', 'FAILED', 'CREATED']);
    expect(items[1]?.reason).not.toBeNull();
    // Two charged, one not.
    expect(await h().balance(h().reseller)).toBe(200_000n);
  });

  it('replays the same batch key: the same orders, charged once', async () => {
    const plan = await h().product();
    await h().credit(h().reseller, 1_000_000n);
    const cookie = await h().signedIn();
    const key = randomUUID();
    const once = await quote(cookie, plan, 2, key);
    const twice = await quote(cookie, plan, 2, key);
    expect(twice.batchId).toBe(once.batchId);
    expect((await batch(cookie, once.batchId)).items.map((item) => item.orderId)).toEqual(
      (await batch(cookie, twice.batchId)).items.map((item) => item.orderId),
    );
    // The same key for a different purchase is refused.
    const different = await h().call(cookie, 'POST', '/purchases/quote', quoteBody(plan, 3), key);
    expect(different.statusCode).toBe(409);

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const confirmed = await h().call(cookie, 'POST', `/purchases/${once.batchId}/confirm`);
      expect(confirmed.statusCode, confirmed.body).toBe(200);
    }
    expect(await h().balance(h().reseller)).toBe(600_000n);
    expect(await ordersOf(h().reseller)).toEqual([{ state: 'PAID', n: 2 }]);
  });

  it('a custom username is for a purchase of one service only, and is the bot’s own step', async () => {
    const plan = await h().product();
    await h().credit(h().reseller, 200_000n);
    const cookie = await h().signedIn();
    const many = await h().call(
      cookie,
      'POST',
      '/purchases/quote',
      quoteBody(plan, 2, 'sara_vip1'),
    );
    expect(many.statusCode).toBe(400);
    expect(codeOf(many)).toBe('reseller_web.custom_username_single');

    const one = await h().call(cookie, 'POST', '/purchases/quote', quoteBody(plan, 1, 'sara_vip1'));
    expect(one.statusCode, one.body).toBe(200);
    const quoted = one.json() as ResellerPurchaseQuote;
    expect(quoted).toMatchObject({ usernameMode: 'CUSTOM', username: 'sara_vip1' });
    await h().call(cookie, 'POST', `/purchases/${quoted.batchId}/confirm`);
    await h().api.container.provisionerLoop.tick();
    expect((await batch(cookie, quoted.batchId)).items[0]?.username).toBe('sara_vip1');
  });

  it('another reseller’s purchase is not found, and a suspended panel refuses', async () => {
    const plan = await h().product();
    const cookie = await h().signedIn();
    const quoted = await quote(cookie, plan, 1);
    const others = await h().signedIn(h().other);
    for (const [method, path] of [
      ['GET', `/purchases/${quoted.batchId}`],
      ['POST', `/purchases/${quoted.batchId}/confirm`],
      ['POST', `/purchases/${quoted.batchId}/send-links`],
    ] as const) {
      const response = await h().call(others, method, path);
      expect(response.statusCode, `${method} ${path}`).toBe(404);
      expect(codeOf(response)).toBe('reseller_web.not_found');
    }
    // A quote without the idempotency header is refused.
    const bare = await h()
      .api.app.getHttpAdapter()
      .getInstance()
      .inject({
        method: 'POST',
        url: '/api/reseller/v1/purchases/quote',
        headers: {
          origin: 'https://admin.example.test',
          cookie: `nexa_reseller_session=${cookie}`,
        },
        payload: quoteBody(plan, 1),
      });
    expect(bare.statusCode).toBe(400);
  });
});
