import { createHash, createHmac, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  DIGITAL_SHOP_ROUTES,
  DIGITAL_STORE_ACCESS_MODE_SETTING,
  MINIAPP_API_PREFIX,
  TELEGRAM_SECRET_TOKEN_HEADER,
  VIRTUAL_SERVICES_FLAG,
  digitalOrderConfirmationSchema,
  digitalShopCatalogSchema,
  digitalShopDeliverySchema,
  digitalShopMethodsSchema,
  digitalShopOrderDetailSchema,
  digitalShopOrderListSchema,
  digitalShopProductSchema,
  digitalShopRevealSchema,
  miniAppPath,
  type ActorContext,
  type DigitalPaymentMethod,
} from '@nexa/contracts';
import type { ApiApp } from '../../apps/api/src/bootstrap';
import {
  adminActorFor,
  createAdmin,
  createApiApp,
  createTestContext,
  SEED_IDS,
  tenantA,
  testConfig,
  type TestContext,
} from './harness';

/** The customer's shop: a browser signed in with Telegram Login, the Mini App, and the bot. */

const BOT = SEED_IDS.botA1;
const TOKEN = '000000:seed-token-acme-1';
const WEBHOOK_SECRET = 'a-sufficiently-long-secret-for-the-shop';
const TERMS = 'شرایط آزمایشی فروش';

const check = (fields: Record<string, unknown>) =>
  Object.keys(fields)
    .sort()
    .map((key) => `${key}=${String(fields[key])}`)
    .join('\n');

/** Telegram's own signers, independent of the verifiers under test. */
function login(id: number, options: { token?: string; age?: number } = {}) {
  const fields = {
    id,
    first_name: 'خریدار',
    auth_date: Math.floor(Date.now() / 1000) - (options.age ?? 0),
  };
  const key = createHash('sha256')
    .update(options.token ?? TOKEN)
    .digest();
  return { ...fields, hash: createHmac('sha256', key).update(check(fields)).digest('hex') };
}
function launch(id: number): string {
  const fields = {
    query_id: randomUUID(),
    user: JSON.stringify({ id, first_name: 'خریدار' }),
    auth_date: String(Math.floor(Date.now() / 1000)),
  };
  const secret = createHmac('sha256', 'WebAppData').update(TOKEN).digest();
  const hash = createHmac('sha256', secret).update(check(fields)).digest('hex');
  return new URLSearchParams({ ...fields, hash }).toString();
}

describe('the digital shop for its customer', () => {
  let ctx: TestContext;
  let api: ApiApp;
  let telegram: Server;
  /** What the bot sent, newest last. */
  let sent: { method: string; body: Record<string, unknown> }[] = [];
  let owner: ActorContext;
  const rows = async (query: ReturnType<typeof sql>) =>
    (await ctx.container.database.db.execute(query)).rows as Record<string, unknown>[];

  async function call(
    method: 'GET' | 'POST',
    path: string,
    token: string | null,
    payload?: unknown,
    key = randomUUID(),
  ) {
    const response = await api.app
      .getHttpAdapter()
      .getInstance()
      .inject({
        method,
        url: `${MINIAPP_API_PREFIX}${path}`,
        headers: {
          ...(token === null ? {} : { authorization: `Bearer ${token}` }),
          ...(method === 'POST' ? { 'idempotency-key': key } : {}),
        },
        ...(method === 'POST' ? { payload: payload ?? {} } : {}),
      } as never);
    return { status: response.statusCode, body: response.json() as unknown };
  }
  const to = (route: string, params: Record<string, string>) => miniAppPath(route, params);
  const web = (body: unknown) =>
    call('POST', to(DIGITAL_SHOP_ROUTES.webSession, { botInstanceId: BOT }), null, body);
  async function session(id: number, outside: boolean): Promise<string> {
    const { status, body } = outside
      ? await web(login(id))
      : await call('POST', `/bots/${BOT}/session`, null, { initData: launch(id) });
    expect({ status, body }).toMatchObject({ status: 201 });
    return (body as { token: string }).token;
  }

  beforeAll(async () => {
    telegram = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        sent.push({
          method: (request.url ?? '').split('/').at(-1) ?? '',
          body: text.startsWith('{') ? (JSON.parse(text) as Record<string, unknown>) : {},
        });
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({
            ok: true,
            result: (request.url ?? '').includes('createInvoiceLink')
              ? 'https://t.me/$fixture'
              : { message_id: 7, photo: [{ file_id: 'F', file_unique_id: 'U' }] },
          }),
        );
      });
    });
    await new Promise<void>((resolve) => telegram.listen(0, '127.0.0.1', resolve));
    const address = telegram.address();
    if (address === null || typeof address === 'string') throw new Error('no address');
    const env = {
      TELEGRAM_API_BASE_URL: `http://127.0.0.1:${String(address.port)}`,
      TELEGRAM_WEBHOOK_ENABLED: 'true',
      TELEGRAM_WEBHOOK_SECRET: WEBHOOK_SECRET,
    };
    ctx = await createTestContext(env);
    api = await createApiApp(testConfig(env));
  }, 120_000);

  afterAll(async () => {
    await api?.close();
    await ctx?.close();
    await new Promise<void>((resolve) => telegram.close(() => resolve()));
  });

  beforeEach(async () => {
    sent = [];
    await ctx.reset();
    ctx.container.setInstallationTenant(tenantA.tenantId);
    api.container.setInstallationTenant(tenantA.tenantId);
    owner = adminActorFor(
      await createAdmin(ctx.container, tenantA, { username: 'shop-owner', roleKeys: ['owner'] }),
    );
    await rows(sql`UPDATE bot_instances SET webhook_url = 'https://bot.example.test/telegram/webhook/x',
      webhook_registered_at = now() WHERE id = ${BOT}`);
    for (const flag of [VIRTUAL_SERVICES_FLAG.key, 'mini_app', 'miniapp_stars_invoice']) {
      await rows(sql`INSERT INTO feature_flag_states (id, tenant_id, flag_key, enabled, version)
        VALUES (${randomUUID()}, ${tenantA.tenantId}, ${flag}, true, 1)`);
    }
    await enable('MANUAL_TRANSFER', {
      receivingAccount: {
        bankName: 'بانک آزمایشی',
        holderName: 'فروشگاه دیجیتال',
        cardNumber: '6037991100000001',
        iban: null,
      },
    });
    await enable('TELEGRAM_STARS');
  });

  async function enable(provider: DigitalPaymentMethod, config?: object) {
    await ctx.container.digitalPayments.configure(tenantA, owner, {
      provider,
      settings: {
        enabled: true,
        minAmountMinor: '0',
        maxAmountMinor: '0',
        boundsCurrency: 'IRT',
        customerFeeBps: 0,
        sortOrder: 0,
        pendingLifetimeMinutes: 60,
        receiptRequired: false,
        activateAfterPayments: 0,
        deactivateAfterPayments: 0,
        activateAfterAccountDays: 0,
      },
      ...(config === undefined ? {} : { config }),
      idempotencyKey: randomUUID(),
    });
  }

  /** One product under a category; `stars` null: not sold inside Telegram. */
  async function product(title: string, strategy: 'INVENTORY' | 'MANUAL', stars: number | null) {
    const { tenantId } = tenantA;
    const [category, id, variant, item] = Array.from({ length: 4 }, () => randomUUID());
    const steps =
      strategy === 'MANUAL'
        ? [{ kind: 'MANUAL_ACTION', instructionsFa: 'تحویل' }]
        : [{ kind: 'ALLOCATE_INVENTORY' }];
    await rows(sql`INSERT INTO dp_categories (tenant_id, id, title_fa, created_at)
      VALUES (${tenantId}, ${category}, 'دسته', now())`);
    await rows(sql`INSERT INTO dp_products (tenant_id, id, category_id, title_fa, created_at)
      VALUES (${tenantId}, ${id}, ${category}, ${title}, now())`);
    await rows(sql`INSERT INTO dp_variants (tenant_id, id, product_id, title_fa, price_amount,
        currency, fixed_stars, max_quantity, availability, purchase_limits, policy, fulfillment_plan,
        stock_source, publishable, status, created_at)
      VALUES (${tenantId}, ${variant}, ${id}, 'یک‌ماهه', 1000, 'IRT', ${stars}, 3,
        '{"startsAt":null,"endsAt":null}', '{"perCustomer":null}',
        ${JSON.stringify({ termsFa: TERMS, warrantyDays: null })}::jsonb,
        ${JSON.stringify({ strategy, steps, revealAfter: 'COMPLETION' })}::jsonb,
        ${strategy}, true, 'PUBLISHED', now())`);
    await rows(sql`INSERT INTO dp_activation_records
      (tenant_id, variant_id, revision, admin_id, activated_at)
      VALUES (${tenantId}, ${variant}, 1, ${owner.id}, now())`);
    if (strategy === 'INVENTORY') {
      const code = ctx.container.cipher.encrypt('CODE-1', {
        tenantId,
        entityId: item ?? '',
        purpose: 'digital_inventory.code',
      });
      await rows(sql`INSERT INTO dp_inventory_items
        (tenant_id, id, variant_id, code_ciphertext, code_key_id, created_at)
        VALUES (${tenantId}, ${item}, ${variant}, ${code.ciphertext}, ${code.keyId}, now())`);
    }
    return id ?? '';
  }

  async function buy(token: string, productId: string) {
    const shown = digitalShopProductSchema.parse(
      (await call('GET', to(DIGITAL_SHOP_ROUTES.product, { productId }), token)).body,
    );
    const [variant] = shown.variants;
    if (variant === undefined) throw new Error('Nothing on sale.');
    const { status, body } = await call('POST', DIGITAL_SHOP_ROUTES.confirm, token, {
      variantId: variant.id,
      expectedRevision: variant.revision,
      quantity: 1,
      expectedForm: null,
      termsTextHash: variant.termsTextHash,
      inputs: {},
    });
    expect({ status, body }).toMatchObject({ status: 201 });
    return { variant, order: digitalOrderConfirmationSchema.parse(body) };
  }
  const detail = async (token: string, orderId: string) =>
    digitalShopOrderDetailSchema.parse(
      (await call('GET', to(DIGITAL_SHOP_ROUTES.order, { orderId }), token)).body,
    );

  it('opens a web session only for Telegram’s own signature, once, and only for the shop', async () => {
    const loginPage = await call(
      'GET',
      to(DIGITAL_SHOP_ROUTES.webLogin, { botInstanceId: BOT }),
      null,
    );
    expect(loginPage.body).toMatchObject({
      url: expect.stringContaining('https://oauth.telegram.org/auth?bot_id=000000&'),
    });
    expect((await web(login(501, { token: '000000:forged' }))).status).toBe(401);
    expect((await web({ ...login(501), id: 502 })).status).toBe(401);
    expect((await web(login(501, { age: 100_000 }))).status).toBe(401);
    const once = login(501);
    expect((await web(once)).status).toBe(201);
    expect((await web(once)).status).toBe(401);

    const token = await session(503, true);
    // The rest of the Mini App is not there for it, whatever the address.
    for (const path of ['/wallet', '/catalogue/categories', '/services', '/payments']) {
      expect((await call('GET', path, token)).status).toBe(404);
    }
    expect((await call('GET', '/me', token)).status).toBe(200);
    // Switched off, the shop ends its sessions.
    await rows(sql`UPDATE feature_flag_states SET enabled = false, version = 2
      WHERE flag_key = ${VIRTUAL_SERVICES_FLAG.key}`);
    ctx.container.setInstallationTenant(tenantA.tenantId);
    expect((await call('GET', DIGITAL_SHOP_ROUTES.catalog, token)).status).toBe(401);
  });

  it('prices in money on the web and in Stars inside Telegram, and never shows the other', async () => {
    await product('هر دو', 'INVENTORY', 15);
    await product('فقط وب', 'MANUAL', null);
    const outside = await session(510, true);
    const inside = await session(511, false);
    const list = async (token: string, query = '') =>
      digitalShopCatalogSchema.parse(
        (await call('GET', `${DIGITAL_SHOP_ROUTES.catalog}${query}`, token)).body,
      );
    const onWeb = await list(outside);
    expect(onWeb.channel).toBe('EXTERNAL_WEB');
    expect(onWeb.products.map(({ title }) => title).sort()).toEqual(['فقط وب', 'هر دو'].sort());
    expect(onWeb.products.every(({ fromPrice }) => fromPrice.kind === 'MONEY')).toBe(true);
    const inApp = await list(inside);
    expect(inApp).toMatchObject({
      channel: 'TELEGRAM_MINIAPP',
      products: [{ title: 'هر دو', fromPrice: { kind: 'STARS', stars: '15' } }],
    });
    expect((await list(outside, `?q=${encodeURIComponent('فقط')}`)).products).toHaveLength(1);
  });

  it('limits the storefront and new checkout to eligible admins without blocking order history', async () => {
    const productId = await product('فروش آزمایشی', 'INVENTORY', 15);
    const ordinary = await session(512, true);
    const admin = await session(513, false);
    await createAdmin(ctx.container, tenantA, {
      username: 'shop-preview-owner',
      roleKeys: ['owner'],
      telegramUserId: '513',
    });
    const productPath = to(DIGITAL_SHOP_ROUTES.product, { productId });
    const variant = digitalShopProductSchema.parse((await call('GET', productPath, ordinary)).body)
      .variants[0]!;
    const restrict = (value: string, expectedVersion: number | null) =>
      ctx.container.settingsService.set(tenantA, owner, {
        key: DIGITAL_STORE_ACCESS_MODE_SETTING,
        value,
        expectedVersion,
        idempotencyKey: randomUUID(),
      });
    await restrict('AUTHORIZED_ADMINS', null);
    expect((await call('GET', '/me', ordinary)).body).toMatchObject({ digitalShop: false });
    expect((await call('GET', '/me', admin)).body).toMatchObject({ digitalShop: true });
    expect((await call('GET', DIGITAL_SHOP_ROUTES.catalog, ordinary)).body).toMatchObject({
      open: false,
      products: [],
    });
    expect((await call('GET', productPath, ordinary)).status).toBe(404);
    expect((await call('GET', productPath, admin)).status).toBe(200);
    expect(
      (
        await call('POST', DIGITAL_SHOP_ROUTES.confirm, ordinary, {
          variantId: variant.id,
          expectedRevision: variant.revision,
          quantity: 1,
          expectedForm: null,
          termsTextHash: variant.termsTextHash,
          inputs: {},
        })
      ).status,
    ).toBe(409);
    const { order } = await buy(admin, productId);
    await restrict('DISABLED', 1);
    expect((await call('GET', productPath, admin)).status).toBe(404);
    expect((await detail(admin, order.orderId)).order.id).toBe(order.orderId);
  });

  it('pays on the web by the shop’s own card, uploads the receipt and reads what was delivered', async () => {
    const token = await session(520, true);
    const stranger = await session(521, true);
    const productId = await product('حساب', 'INVENTORY', null);
    const { order } = await buy(token, productId);
    const at = (route: string) => to(route, { orderId: order.orderId });
    const methods = digitalShopMethodsSchema.parse(
      (await call('GET', at(DIGITAL_SHOP_ROUTES.methods), token)).body,
    );
    expect(methods.items.map(({ method }) => method)).toEqual(['MANUAL_TRANSFER']);
    expect(
      (await call('POST', at(DIGITAL_SHOP_ROUTES.pay), stranger, { method: 'MANUAL_TRANSFER' }))
        .status,
    ).toBe(404);
    expect(
      (await call('POST', at(DIGITAL_SHOP_ROUTES.pay), token, { method: 'TELEGRAM_STARS' })).status,
    ).toBe(409);
    expect(
      (await call('POST', at(DIGITAL_SHOP_ROUTES.pay), token, { method: 'MANUAL_TRANSFER' }))
        .status,
    ).toBe(200);
    const waiting = await detail(token, order.orderId);
    expect(waiting).toMatchObject({
      order: { state: 'AWAITING_PAYMENT' },
      payment: {
        method: 'MANUAL_TRANSFER',
        state: 'PENDING',
        receiptFiled: false,
        transfer: { destination: { cardNumber: '6037991100000001' } },
      },
      codes: [],
    });
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(64, 7),
    ]);
    const uploaded = await call('POST', at(DIGITAL_SHOP_ROUTES.receipt), token, {
      mimeType: 'image/png',
      imageBase64: png.toString('base64'),
    });
    expect(uploaded).toMatchObject({ status: 200, body: { accepted: true } });
    expect((await detail(token, order.orderId)).payment).toMatchObject({ receiptFiled: true });
    // Money may be on its way: the order can no longer be given up.
    expect((await call('POST', at(DIGITAL_SHOP_ROUTES.cancel), token)).status).toBe(409);

    await ctx.container.digitalPaymentService.confirmManualTransfer(
      tenantA,
      owner,
      waiting.payment?.id ?? '',
      { note: 'دیده شد', idempotencyKey: randomUUID() },
    );
    const paid = await detail(token, order.orderId);
    expect(paid).toMatchObject({
      order: { state: 'PAID', fulfillment: 'DELIVERED' },
      mayRequestRefund: true,
    });
    const allocationId = paid.codes[0]?.allocationId ?? '';
    const reveal = to(DIGITAL_SHOP_ROUTES.revealCode, { orderId: order.orderId, allocationId });
    expect(digitalShopRevealSchema.parse((await call('POST', reveal, token)).body).code).toBe(
      'CODE-1',
    );
    expect((await call('POST', reveal, stranger)).status).toBe(404);
    expect(
      (await call('POST', at(DIGITAL_SHOP_ROUTES.refund), token, { reason: 'کار نکرد' })).status,
    ).toBe(200);
    expect(await detail(token, order.orderId)).toMatchObject({
      refundRequest: { state: 'REQUESTED' },
      mayRequestRefund: false,
    });
    const history = digitalShopOrderListSchema.parse(
      (await call('GET', DIGITAL_SHOP_ROUTES.orders, token)).body,
    );
    expect(history.items).toMatchObject([{ id: order.orderId, state: 'PAID' }]);
    expect((await call('GET', at(DIGITAL_SHOP_ROUTES.order), stranger)).status).toBe(404);
  });

  it('inside Telegram opens a Stars invoice and offers no other way to pay', async () => {
    const token = await session(530, false);
    const { order } = await buy(token, await product('استارز', 'MANUAL', 15));
    expect(order).toMatchObject({ starsAmount: '15' });
    const at = (route: string) => to(route, { orderId: order.orderId });
    for (const [method, route, body] of [
      ['GET', DIGITAL_SHOP_ROUTES.methods, undefined],
      ['POST', DIGITAL_SHOP_ROUTES.pay, { method: 'MANUAL_TRANSFER' }],
      ['POST', DIGITAL_SHOP_ROUTES.receipt, {}],
    ] as const) {
      expect((await call(method, at(route), token, body)).status).toBe(404);
    }
    expect(await detail(token, order.orderId)).toMatchObject({
      payment: {
        method: 'TELEGRAM_STARS',
        transfer: null,
        gateway: { inAppInvoice: true, payUrl: null },
      },
    });
    expect((await call('POST', at(DIGITAL_SHOP_ROUTES.starsInvoice), token)).body).toMatchObject({
      invoiceLink: 'https://t.me/$fixture',
    });
    expect((await call('POST', at(DIGITAL_SHOP_ROUTES.cancel), token)).status).toBe(200);
    expect((await detail(token, order.orderId)).order.state).toBe('CANCELLED');
  });

  it('shows what an operator handed over to its buyer alone', async () => {
    const token = await session(540, true);
    const { order } = await buy(token, await product('دستی', 'MANUAL', null));
    const at = (route: string) => to(route, { orderId: order.orderId });
    await call('POST', at(DIGITAL_SHOP_ROUTES.pay), token, { method: 'MANUAL_TRANSFER' });
    const paymentId = (await detail(token, order.orderId)).payment?.id ?? '';
    await ctx.container.digitalPaymentService.confirmManualTransfer(tenantA, owner, paymentId, {
      note: 'دیده شد',
      idempotencyKey: randomUUID(),
    });
    expect(await detail(token, order.orderId)).toMatchObject({
      order: { fulfillment: 'AWAITING_DELIVERY' },
      handDelivered: false,
    });
    expect((await call('POST', at(DIGITAL_SHOP_ROUTES.revealDelivery), token)).status).toBe(404);
    const { manualFulfillment } = ctx.container;
    const stepId = (await manualFulfillment.list(tenantA, owner, {})).items[0]?.id ?? '';
    const run = (command: object) =>
      manualFulfillment.command(tenantA, owner, stepId, {
        ...command,
        idempotencyKey: randomUUID(),
      });
    await run({ action: 'CLAIM' });
    const { intent } = await run({ action: 'START', leaseVersion: 1 });
    await run({ action: 'COMPLETE', leaseVersion: 1, intentId: intent?.id, delivery: 'نام: علی' });
    const read = await call('POST', at(DIGITAL_SHOP_ROUTES.revealDelivery), token);
    expect(digitalShopDeliverySchema.parse(read.body)).toEqual({ text: 'نام: علی' });
    const stranger = await session(541, true);
    expect((await call('POST', at(DIGITAL_SHOP_ROUTES.revealDelivery), stranger)).status).toBe(404);
  });

  describe('in the bot', () => {
    interface Button {
      readonly text: string;
      readonly callback_data?: string;
      readonly web_app?: { readonly url: string };
    }
    let updates = 9000;
    const update = async (id: number, body: object) => {
      sent = [];
      const response = await api.app
        .getHttpAdapter()
        .getInstance()
        .inject({
          method: 'POST',
          url: `/telegram/webhook/${BOT}`,
          headers: { [TELEGRAM_SECRET_TOKEN_HEADER]: WEBHOOK_SECRET },
          payload: { update_id: (updates += 1), ...body },
        } as never);
      expect(response.statusCode).toBeLessThan(300);
      return shown(id);
    };
    const from = (id: number) => ({ id, is_bot: false, first_name: 'خریدار' });
    const chat = (id: number) => ({ id, type: 'private' });
    const say = (id: number, text: string) =>
      update(id, {
        message: { message_id: updates, date: 0, chat: chat(id), from: from(id), text },
      });
    const press = (id: number, data: string | undefined) =>
      update(id, {
        callback_query: {
          id: String(updates),
          from: from(id),
          message: { message_id: 7, date: 0, chat: chat(id), text: 'x' },
          data,
        },
      });
    function shown(id: number) {
      const last = sent.findLast(
        ({ body }) => 'text' in body && String(body['chat_id']) === String(id),
      );
      const markup = last?.body['reply_markup'] as { inline_keyboard?: Button[][] } | undefined;
      const buttons = (markup?.inline_keyboard ?? []).flat();
      const find = (label: string) => buttons.find(({ text }) => text.includes(label));
      return {
        method: last?.method,
        text: String(last?.body['text']),
        buttons,
        find,
        data: (label: string) => find(label)?.callback_data,
      };
    }

    it('browses, orders in Stars once however often it is pressed, and gives the order up', async () => {
      await product('حساب موسیقی', 'INVENTORY', 15);
      const front = await say(601, '/shop');
      expect(front.data('حساب موسیقی')).toBeDefined();
      const summary = await press(601, front.data('حساب موسیقی'));
      // The one message changes; the terms it shows are the ones its button accepts.
      expect(summary.method).toBe('editMessageText');
      expect(summary.text).toContain(TERMS);
      expect(summary.text).toContain('15');
      // One code is in stock, so there is no second one to add.
      expect(summary.find('➕')).toBeUndefined();

      const buy = summary.data('خرید');
      const placed = await press(601, buy);
      expect(placed.text).toContain('در انتظار پرداخت');
      const again = await press(601, buy);
      expect(again.text).toContain('در انتظار پرداخت');
      const orders = await rows(sql`SELECT o.id, l.sales_channel, l.stars_amount::text AS stars
        FROM orders o JOIN dp_order_lines l ON l.order_id = o.id`);
      expect(orders).toMatchObject([{ sales_channel: 'TELEGRAM_BOT', stars: '15' }]);

      const ask = await press(601, again.data('لغو'));
      expect(ask.text).toContain('لغو شود؟');
      expect((await press(601, ask.data('بله'))).text).toContain('لغو شد');
      const mine = await press(601, placed.data('سفارش‌های من'));
      expect(mine.find('حساب موسیقی')?.text).toContain('لغو شد');
    });

    it('sends a delivered product to the Mini App, never into the chat, and takes a refund request', async () => {
      await product('کد هدیه', 'INVENTORY', 15);
      const summary = await press(602, (await say(602, '/shop')).data('کد هدیه'));
      const placed = await press(602, summary.data('خرید'));
      const [invoice] = await rows(sql`SELECT provider_order_id FROM gateway_invoices`);
      for (const body of [
        {
          pre_checkout_query: {
            id: 'q1',
            from: from(602),
            currency: 'XTR',
            total_amount: 15,
            invoice_payload: invoice?.['provider_order_id'],
          },
        },
        {
          message: {
            message_id: 90,
            date: Math.floor(Date.now() / 1000),
            chat: chat(602),
            from: from(602),
            successful_payment: {
              currency: 'XTR',
              total_amount: 15,
              invoice_payload: invoice?.['provider_order_id'],
              telegram_payment_charge_id: 'charge-602',
              provider_payment_charge_id: '',
            },
          },
        },
      ]) {
        await update(602, body);
      }
      const paid = await press(602, placed.data('تازه‌سازی'));
      expect(paid.text).toContain('تحویل شد');
      const [order] = await rows(sql`SELECT id FROM orders`);
      expect(paid.find('دریافت محصول')?.web_app?.url).toBe(
        `https://bot.example.test/miniapp/${BOT}/?order=${String(order?.['id'])}`,
      );
      expect(JSON.stringify(sent)).not.toContain('CODE-1');

      // Another customer who sends the same button learns nothing about the order.
      const stranger = await press(603, placed.data('تازه‌سازی'));
      expect(stranger.text).toBe('این مورد پیدا نشد.');

      const reasons = await press(602, paid.data('بازپرداخت'));
      const asked = await press(602, reasons.data('کار نکرد'));
      expect(asked.text).toContain('در انتظار بررسی');
      expect(asked.find('بازپرداخت')).toBeUndefined();
      expect(await rows(sql`SELECT reason, state FROM dp_refund_requests`)).toEqual([
        { reason: 'محصول کار نکرد', state: 'REQUESTED' },
      ]);
    });

    it('sells nothing while sales are off or a changed product is pressed from an old message', async () => {
      await product('حساب', 'INVENTORY', 15);
      const summary = await press(604, (await say(604, '/shop')).data('حساب'));
      await rows(sql`UPDATE dp_variants SET revision = 2`);
      expect((await press(604, summary.data('خرید'))).text).toMatch(/سفارشی ثبت نشد|پیدا نشد/u);
      await rows(sql`UPDATE feature_flag_states SET enabled = false, version = 2
        WHERE flag_key = ${VIRTUAL_SERVICES_FLAG.key}`);
      const closed = await say(604, '/shop');
      expect(closed.text).toContain('سفارش جدید نمی‌پذیرد');
      expect(closed.data('سفارش‌های من')).toBeDefined();
      expect(await rows(sql`SELECT id FROM orders`)).toEqual([]);
    });
  });
});
