import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  ADMIN_MENU_BUTTON,
  MAIN_MENU_BUTTONS,
  TELEGRAM_SECRET_TOKEN_HEADER,
  type ActorContext,
  type AdminId,
  type BotInstanceId,
  type CorrelationId,
  type UserId,
  paymentTrackingCode,
} from '@nexa/contracts';
import { CATALOGUE_FA } from '@nexa/i18n';
import type { ApiApp } from '../../apps/api/src/bootstrap';
import { createDatabase } from '../../apps/api/src/infrastructure/persistence/database';
import {
  dpCategories,
  dpActivationRecords,
  dpInputSchemas,
  dpInventoryItems,
  dpOrderLines,
  dpProducts,
  dpVariants,
  orders,
} from '../../apps/api/src/infrastructure/persistence/schema';
import { DrizzleDigitalTelegramReader } from '../../apps/api/src/modules/commerce/digital-catalog/infrastructure/drizzle-digital-telegram-reader';
import {
  CUSTOMER_SEND_FAILED_CODE,
  CUSTOMER_SEND_OK_CODE,
} from '../../apps/api/src/modules/commerce/messaging/infrastructure/telegram-customer-messenger';
import { seed, SEED_IDS } from '../../apps/api/src/infrastructure/persistence/seed';
import { receiptFile } from './receipt-review-fixture';
import {
  createApiApp,
  adminActorFor,
  createAdmin,
  migrateOnce,
  resetDatabase,
  tenantA,
  testAppDatabaseUrl,
  testConfig,
} from './harness';
import { customerText } from '../support/customer-text';

/**
 * The customer-facing Telegram turn, end to end.
 *
 * Against a REAL socket standing in for Telegram, not a stubbed `fetch`. Two of
 * the rules under test are about WHEN the send happens relative to the commit,
 * and a stub cannot witness that ordering honestly: it would assert the test's
 * own idea of it. The fake records every request with the moment it arrived, so
 * "the fact committed before the reply went out" is a measurement.
 *
 * What the turn must do, and each way it could be wrong:
 *
 *   - create the customer on first `/start`, and NOT a second time on the next
 *     one — the legacy bot has no idempotency anywhere, so a redelivered update
 *     there is indistinguishable from a second visit;
 *   - never let a profile refresh touch `status`, because a block any customer
 *     could lift by typing `/start` is not a block;
 *   - commit the fact and only then send, because a send inside the transaction
 *     can be rolled back after Telegram has delivered;
 *   - keep a failed reply from rolling back the fact, because the customer
 *     exists whether or not they were greeted.
 */

const WEBHOOK_SECRET = 'a-sufficiently-long-secret-for-the-turn';
const BOT_A = SEED_IDS.botA1;
/** The tenant's SECOND bot, so a per-bot rule can be told from a per-tenant one. */
const BOT_A2 = SEED_IDS.botA2;
const BOT_B = SEED_IDS.botB1;

interface Sent {
  readonly url: string;
  readonly body: Record<string, unknown>;
  readonly at: number;
}

describe('the customer Telegram turn', () => {
  let api: ApiApp;
  let telegram: Server;
  let sent: Sent[];
  /** What the fake answers. Replaced per test for the failure cases. */
  let reply: (request: IncomingMessage, response: ServerResponse) => void;

  const inject = (options: Record<string, unknown>) =>
    api.app
      .getHttpAdapter()
      .getInstance()
      .inject(options as never);

  beforeAll(async () => {
    sent = [];
    telegram = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        // An unparseable body is RECORDED rather than dropped: a case asserting that
        // no send happened must be able to tell "nothing was sent" from "something was
        // sent and the fake could not read it".
        let body: Record<string, unknown>;
        try {
          body = JSON.parse(raw) as Record<string, unknown>;
        } catch {
          body = { unparseable: raw };
        }
        sent.push({ url: request.url ?? '', body, at: Date.now() });
        reply(request, response);
      });
    });
    await new Promise<void>((resolve) => telegram.listen(0, '127.0.0.1', resolve));
    const address = telegram.address();
    if (address === null || typeof address === 'string') throw new Error('no address');

    const config = testConfig({
      TELEGRAM_WEBHOOK_ENABLED: 'true',
      TELEGRAM_WEBHOOK_SECRET: WEBHOOK_SECRET,
      // `http://` loopback, which the config schema allows outside production
      // and refuses in it — the bot token is in the request path.
      TELEGRAM_API_BASE_URL: `http://127.0.0.1:${String(address.port)}`,
    });
    await migrateOnce(config.DATABASE_URL);
    api = await createApiApp(config);
  });

  afterAll(async () => {
    await api?.close();
    await new Promise<void>((resolve) => telegram.close(() => resolve()));
  });

  beforeEach(async () => {
    await resetDatabase(api.container.database.db);
    await seed(api.container.database.db, api.container.cipher);
    api.container.setInstallationTenant(tenantA.tenantId);
    sent = [];
    reply = (_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: true, result: { message_id: 11 } }));
    };
  });

  let updateId = 1000;
  const systemActor = (correlationId: string): ActorContext => ({
    type: 'SYSTEM_JOB',
    id: null,
    label: 'telegram-update:test',
    surface: 'TELEGRAM',
    correlationId: correlationId as CorrelationId,
  });

  const customerIdOf = async (telegramUserId: string): Promise<UserId> => {
    const rows = await api.container.database.db.execute<{ id: string }>(
      sql`SELECT id FROM customers WHERE telegram_user_id = ${telegramUserId}`,
    );
    const id = rows.rows[0]?.id;
    if (id === undefined) throw new Error(`no customer for ${telegramUserId}`);
    return id as UserId;
  };

  const start = (
    options: {
      bot?: string;
      from?: Record<string, unknown>;
      text?: string;
      chatType?: string;
      update?: number;
      /** Sends an update with NO `from` at all — the one case a default hides. */
      omitFrom?: boolean;
    } = {},
  ) => {
    const id = options.update ?? (updateId += 1);
    return inject({
      method: 'POST',
      url: `/telegram/webhook/${options.bot ?? BOT_A}`,
      headers: { [TELEGRAM_SECRET_TOKEN_HEADER]: WEBHOOK_SECRET },
      payload: {
        update_id: id,
        message: {
          message_id: id,
          date: 0,
          chat: { id: 4242, type: options.chatType ?? 'private' },
          ...(options.omitFrom === true
            ? {}
            : { from: options.from ?? { id: 5551234567, is_bot: false, first_name: 'Ali' } }),
          text: options.text ?? '/start',
        },
      },
    });
  };

  const customers = async (where = sql`TRUE`) =>
    (
      await api.container.database.db.execute(sql`
        SELECT id, tenant_id, telegram_user_id, username, first_name, status, blocked_reason,
               first_seen_at, last_seen_at
          FROM customers WHERE ${where} ORDER BY created_at ASC`)
    ).rows as Record<string, unknown>[];

  // -------------------------------------------------------------------------
  // Creation
  // -------------------------------------------------------------------------

  it('creates the customer on a first /start, and greets them as new', async () => {
    const response = await start({ from: { id: 5551234567, is_bot: false, username: 'ali' } });
    expect(response.statusCode).toBe(201);

    const rows = await customers();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.['telegram_user_id']).toBe('5551234567');
    expect(rows[0]?.['username']).toBe('ali');
    expect(rows[0]?.['tenant_id']).toBe(SEED_IDS.tenantA);
    expect(rows[0]?.['status']).toBe('ACTIVE');

    // The reply went out, to the chat the update named, and the chat id is a
    // NUMBER in the Telegram body rather than the customer's internal uuid.
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toContain('/sendMessage');
    // A STRING chat id, which is what Telegram accepts and what the notification
    // transport has always sent: `textMessageBody` takes `chatId: string`, so
    // there is one spelling rather than one per caller.
    expect(sent[0]?.body['chat_id']).toBe('4242');
    // Distinguish the first welcome from the returning and blocked replies.
    expect(sent[0]?.body['text']).toContain('عزیز، خوش آمدید.');
    expect(sent[0]?.body['text']).toContain('✓ سرویس تست رایگان قبل از خرید');
    expect(sent[0]?.body['text']).not.toContain('{firstName}');

    // And a domain event exists for the registration, written inside the
    // business transaction.
    const events = await api.container.database.db.execute(
      sql`SELECT event_type FROM outbox_messages WHERE event_type = 'CustomerRegistered'`,
    );
    expect(events.rows).toHaveLength(1);
  });

  it('attaches the persistent main menu to the welcome, and nothing else to it', async () => {
    /*
     * Real v0.2.0 staging acceptance found the gap this closes: five commands were
     * registered with Telegram and an ordinary customer still had to know to type a
     * slash. The keyboard is what a customer meets instead.
     *
     * Asserted on the WIRE, because everything between the runtime and Telegram is a
     * place the markup can be dropped: this is the payload the real `textMessageBody`
     * built and the real messenger sent.
     */
    await start();

    const markup = sent[0]?.body['reply_markup'] as
      | {
          keyboard?: { text: string }[][];
          resize_keyboard?: boolean;
          is_persistent?: boolean;
          one_time_keyboard?: boolean;
          inline_keyboard?: unknown;
        }
      | undefined;
    expect(markup, 'the welcome carried no keyboard at all').toBeDefined();
    expect(markup?.keyboard?.map((row) => row.map((button) => button.text))).toEqual([
      [CATALOGUE_FA['bot.menu.catalog']],
      [CATALOGUE_FA['bot.menu.wallet'], CATALOGUE_FA['bot.menu.services']],
      // WP-A10: app downloads and connection guides (the referral button is off, so it is alone).
      [CATALOGUE_FA['bot.menu.apps']],
      [CATALOGUE_FA['bot.menu.help']],
      // WP-A7: «🎫 پشتیبانی / تیکت‌ها», on a row of its own.
      [CATALOGUE_FA['bot.menu.tickets']],
    ]);
    // A REPLY keyboard, not an inline one: it carries no `callback_data`, which is why
    // it grants no authority and why a tap arrives as ordinary text.
    expect(markup?.inline_keyboard, 'the menu was drawn as an inline keyboard').toBeUndefined();
    expect(markup?.resize_keyboard).toBe(true);
    // B3: «منوی پایین همیشه نمایش داده شود» is OFF by default, so the menu is NOT persistent
    // and a customer who hides it is not shown it again.
    expect(markup?.is_persistent).toBe(false);
    // Never one-shot. Hiding the menu after a single tap is what made the bot feel
    // command-driven, which is the thing staging acceptance objected to.
    expect(markup?.one_time_keyboard).toBe(false);

    // Trial, referral and reseller requests are gated. The wheel is available in
    // the builder and starts unplaced and restricted to administrators.
    expect(MAIN_MENU_BUTTONS.map(({ id }) => id)).toEqual([
      'catalog',
      'services',
      'wallet',
      'help',
      'trial',
      'referral',
      'apps',
      'tickets',
      'reseller_request',
      'virtual_catalog',
      'virtual_orders',
      'lucky_wheel',
    ]);
    expect(MAIN_MENU_BUTTONS.find(({ id }) => id === 'lucky_wheel')).toMatchObject({
      defaultEnabled: false,
      defaultAudience: 'ADMINS_ONLY',
    });
  });

  it('B3: with persistent_bottom_menu ON the menu keyboard is sent is_persistent, resize and not one-shot', async () => {
    const owner = adminActorFor(
      await createAdmin(api.container, tenantA, { username: 'pm-owner', roleKeys: ['owner'] }),
    );
    const flag = (await api.container.featureFlags.list(tenantA, owner)).find(
      (row) => row.key === 'persistent_bottom_menu',
    );
    expect(flag?.enabled, 'the switch is off by default').toBe(false);
    await api.container.featureFlags.set(tenantA, owner, {
      key: 'persistent_bottom_menu',
      enabled: true,
      expectedVersion: flag?.version ?? null,
      reason: 'B3 test',
      idempotencyKey: 'pm-flag-on',
    });
    await start();
    const markup = sent[0]?.body['reply_markup'] as
      | { is_persistent?: boolean; resize_keyboard?: boolean; one_time_keyboard?: boolean }
      | undefined;
    expect(markup?.is_persistent).toBe(true);
    expect(markup?.resize_keyboard).toBe(true);
    expect(markup?.one_time_keyboard).toBe(false);
  });

  it('keeps the virtual catalog closed by default and pages eight ordered tenant categories when enabled', async () => {
    const owner = adminActorFor(
      await createAdmin(api.container, tenantA, { username: 'virtual-owner', roleKeys: ['owner'] }),
    );
    const turnText = () =>
      sent.filter(({ url }) => url.endsWith('/sendMessage')).at(-1)?.body['text'];
    const buttonLabels = () => {
      const last = sent
        .filter(({ url }) => url.endsWith('/sendMessage') || url.endsWith('/editMessageText'))
        .at(-1);
      const markup = last?.body['reply_markup'] as
        { inline_keyboard: { text: string; callback_data: string }[][] } | undefined;
      return markup?.inline_keyboard.flat() ?? [];
    };
    const flag = (await api.container.featureFlags.list(tenantA, owner)).find(
      ({ key }) => key === 'virtual_services',
    );
    expect(flag?.enabled).toBe(false);
    await start({ text: '/virtual_catalog' });
    expect(turnText()).toBe(customerText(CATALOGUE_FA['bot.virtual.closed']));
    sent = [];
    await start({ text: '/virtual_orders' });
    expect(turnText()).toBe(customerText(CATALOGUE_FA['bot.virtual.empty']));

    await api.container.database.db.execute(sql`
      insert into dp_categories (tenant_id, id, sort_order, title_fa, created_at)
      select ${tenantA.tenantId}, cast('018f1140-740a-7000-8000-00000000000' || n as uuid),
             10 - n, 'دسته آزمایشی ' || n, now()
      from generate_series(1, 9) n
    `);
    await api.container.database.db.execute(sql`
      insert into dp_categories (tenant_id, id, sort_order, title_fa, created_at)
      values (${SEED_IDS.tenantB}, '018f1140-740a-7000-8000-000000000001', 0, 'دسته مستأجر دیگر', now())
    `);
    await api.container.featureFlags.set(tenantA, owner, {
      key: 'virtual_services',
      enabled: true,
      expectedVersion: flag?.version ?? null,
      reason: 'virtual catalog test',
      idempotencyKey: 'virtual-catalog-flag-on',
    });

    sent = [];
    await start({ text: '/virtual_catalog' });
    const page = buttonLabels();
    expect(
      page
        .filter(
          ({ callback_data }) =>
            callback_data.startsWith('d9:c:') && !callback_data.startsWith('d9:c:~'),
        )
        .map(({ text }) => text),
    ).toEqual(Array.from({ length: 8 }, (_, i) => `دسته آزمایشی ${9 - i}`));
    const next = page.find(({ callback_data }) => callback_data.startsWith('d9:c:~'));
    expect(next).toBeDefined();
    sent = [];
    const id = (updateId += 1);
    const response = await inject({
      method: 'POST',
      url: `/telegram/webhook/${BOT_A}`,
      headers: { [TELEGRAM_SECRET_TOKEN_HEADER]: WEBHOOK_SECRET },
      payload: {
        update_id: id,
        callback_query: {
          id: `cbq-${id}`,
          chat_instance: 'ci',
          from: { id: 5551234567, is_bot: false, first_name: 'Ali' },
          message: { message_id: id, date: 0, chat: { id: 4242, type: 'private' }, text: 'page' },
          data: next?.callback_data,
        },
      },
    });
    expect(response.statusCode).toBe(201);
    expect(sent.some(({ url }) => url.endsWith('/editMessageText'))).toBe(true);
    expect(
      buttonLabels()
        .filter(({ callback_data }) => callback_data.startsWith('d9:c:'))
        .map(({ text }) => text),
    ).toEqual(['دسته آزمایشی 1']);
  });

  it('scopes digital history and details to both the customer and bot in the same tenant', async () => {
    const purchaser = 5551234567;
    const otherPurchaser = 5551234568;
    await start();
    await start({ from: { id: otherPurchaser, is_bot: false, first_name: 'Other fixture' } });
    const customer = await customerIdOf(String(purchaser));
    const otherCustomer = await customerIdOf(String(otherPurchaser));
    const scope = { ...tenantA, botInstanceId: BOT_A as BotInstanceId };
    const secondBot = { ...scope, botInstanceId: BOT_A2 as BotInstanceId };
    const [categoryId, productId, variantId] = [randomUUID(), randomUUID(), randomUUID()];
    const createdAt = new Date();
    const tenantId = scope.tenantId;
    const title = 'سفارش آزمایشی';
    const plan = {
      strategy: 'INVENTORY',
      revealAfter: 'ALLOCATION',
      steps: [{ kind: 'ALLOCATE_INVENTORY' }],
    };
    const first = { id: randomUUID(), customerId: customer, bot: scope.botInstanceId };
    const anotherCustomer = {
      id: randomUUID(),
      customerId: otherCustomer,
      bot: scope.botInstanceId,
    };
    const anotherBot = { id: randomUUID(), customerId: customer, bot: secondBot.botInstanceId };
    const fixture = [first, anotherCustomer, anotherBot];
    await api.container.database.db.transaction(async (tx) => {
      await tx.insert(dpCategories).values({ tenantId, id: categoryId, titleFa: title, createdAt });
      await tx.insert(dpProducts).values({
        tenantId,
        id: productId,
        categoryId,
        titleFa: title,
        createdAt,
      });
      await tx.insert(dpVariants).values({
        tenantId,
        id: variantId,
        productId,
        titleFa: title,
        priceAmount: 1000n,
        currency: 'IRT',
        fulfillmentPlan: plan,
        createdAt,
      });
      await tx.insert(orders).values(
        fixture.map(({ id, customerId }) => ({
          tenantId,
          id,
          customerId,
          businessDomain: 'DIGITAL' as const,
          purpose: 'DIGITAL_PRODUCT',
          state: 'PAID',
          lineTitle: title,
          lineUnitPriceAmount: 1000n,
          subtotalAmount: 1000n,
          totalAmount: 1000n,
          currency: 'IRT',
          quote: { businessDomain: 'DIGITAL', amountMinor: '1000', currency: 'IRT' },
          confirmedAt: createdAt,
          settledAt: createdAt,
          createdAt,
          updatedAt: createdAt,
          sourceSurface: 'TELEGRAM',
        })),
      );
      await tx.insert(dpOrderLines).values(
        fixture.map(({ id, bot }) => ({
          tenantId,
          id: randomUUID(),
          orderId: id,
          variantId,
          variantRevision: 1,
          productTitle: title,
          variantTitle: title,
          quantity: 1,
          unitPriceAmount: 1000n,
          currency: 'IRT',
          policy: {},
          fulfillmentPlan: plan,
          termsTextHash: '0'.repeat(64),
          botInstanceId: bot,
          salesChannel: 'TELEGRAM_BOT' as const,
          createdAt,
        })),
      );
    });

    const appDatabase = createDatabase(testAppDatabaseUrl(), 1);
    try {
      expect(await appDatabase.scopeEnforcement()).toBe('enforcing');
      const reader = new DrizzleDigitalTelegramReader(appDatabase.db, async () => false);
      const history = await reader.orders(scope, customer, null);
      expect(history.items.map(({ id }) => id)).toEqual([first.id]);
      expect(await reader.order(scope, customer, first.id)).toMatchObject({
        id: first.id,
        title,
        quantity: 1,
        state: 'PAID',
      });
      expect(await reader.order(scope, customer, anotherCustomer.id)).toBeNull();
      expect(await reader.order(scope, customer, anotherBot.id)).toBeNull();
      const otherHistory = await reader.orders(scope, otherCustomer, null);
      expect(otherHistory.items.map(({ id }) => id)).toEqual([anotherCustomer.id]);
      const secondBotHistory = await reader.orders(secondBot, customer, null);
      expect(secondBotHistory.items.map(({ id }) => id)).toEqual([anotherBot.id]);
      expect(await reader.order(scope, otherCustomer, anotherCustomer.id)).toMatchObject({
        id: anotherCustomer.id,
      });
      expect(await reader.order(secondBot, customer, anotherBot.id)).toMatchObject({
        id: anotherBot.id,
      });
    } finally {
      await appDatabase.close();
    }
  });

  it('creates one fixed-Stars digital attempt after in-chat confirmation and fulfills the paid order once', async () => {
    const admin = await createAdmin(api.container, tenantA, {
      username: 'virtual-checkout-owner',
      roleKeys: ['owner'],
    });
    const actor = adminActorFor(admin);
    await start();
    const customer = await customerIdOf('5551234567');
    const [categoryId, productId, variantId, formId, stockId] = [
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ];
    const tenantId = tenantA.tenantId;
    const createdAt = new Date();
    const title = 'خرید دیجیتال آزمایشی';
    const plan = {
      strategy: 'INVENTORY',
      revealAfter: 'ALLOCATION',
      steps: [{ kind: 'ALLOCATE_INVENTORY' }],
    };
    const stockContent = 'synthetic-checkout-stock <gift>&{icon:star}';
    const stock = api.container.cipher.encrypt(stockContent, {
      tenantId,
      entityId: stockId,
      purpose: 'digital_inventory.code',
    });
    const { db } = api.container.database;
    await db.transaction(async (tx) => {
      // The seed's second bot is stopped. Make it reachable so the same-tenant
      // request exercises inventory entitlement after the webhook gate.
      await tx.execute(sql`
        UPDATE bot_instances SET status = 'ACTIVE' WHERE tenant_id = ${tenantId} AND id = ${BOT_A2}
      `);
      await tx.insert(dpCategories).values({ tenantId, id: categoryId, titleFa: title, createdAt });
      await tx.insert(dpProducts).values({
        tenantId,
        id: productId,
        categoryId,
        titleFa: title,
        createdAt,
      });
      await tx.insert(dpInputSchemas).values({
        tenantId,
        id: formId,
        version: 1,
        createdAt,
        fields: [
          {
            key: 'accept',
            titleFa: 'دریافت آزمایشی',
            titleEn: null,
            helpFa: null,
            helpEn: null,
            kind: 'ACKNOWLEDGMENT',
            classification: 'PUBLIC_IDENTIFIER',
            required: true,
            requiresWhen: null,
            options: [],
            playerId: null,
          },
        ],
      });
      await tx.insert(dpVariants).values({
        tenantId,
        id: variantId,
        productId,
        titleFa: title,
        priceAmount: 1000n,
        currency: 'IRT',
        fixedStars: 5n,
        fulfillmentPlan: plan,
        stockSource: 'INVENTORY',
        status: 'PUBLISHED',
        publishable: true,
        formId,
        formVersion: 1,
        policy: { termsFa: 'شرایط خرید آزمایشی', warrantyDays: null },
        availability: { startsAt: null, endsAt: null },
        purchaseLimits: { perCustomer: null },
        createdAt,
      });
      await tx.insert(dpActivationRecords).values({
        tenantId,
        variantId,
        revision: 1,
        adminId: admin.id,
        activatedAt: createdAt,
      });
      await tx.insert(dpInventoryItems).values({
        tenantId,
        id: stockId,
        variantId,
        codeCiphertext: stock.ciphertext,
        codeKeyId: stock.keyId,
        createdAt,
      });
    });
    await api.container.digitalPayments.configure(tenantA, actor, {
      provider: 'TELEGRAM_STARS',
      idempotencyKey: randomUUID(),
      settings: {
        enabled: true,
        minAmountMinor: '0',
        maxAmountMinor: '0',
        boundsCurrency: 'IRT',
        customerFeeBps: 0,
        sortOrder: 0,
        pendingLifetimeMinutes: 15,
        receiptRequired: false,
        activateAfterPayments: 0,
        deactivateAfterPayments: 0,
        activateAfterAccountDays: 0,
      },
    });

    const submitTap = async (
      data: string,
      options: { bot?: string; user?: number; chatId?: number; chatType?: string } = {},
    ) => {
      const id = (updateId += 1);
      const user = options.user ?? 5551234567;
      sent = [];
      const result = await inject({
        method: 'POST',
        url: `/telegram/webhook/${options.bot ?? BOT_A}`,
        headers: { [TELEGRAM_SECRET_TOKEN_HEADER]: WEBHOOK_SECRET },
        payload: {
          update_id: id,
          callback_query: {
            id: `virtual-checkout-${id}`,
            chat_instance: 'ci',
            from: { id: user, is_bot: false, first_name: 'Ali' },
            message: {
              message_id: 11,
              date: 0,
              chat: { id: options.chatId ?? user, type: options.chatType ?? 'private' },
              text: title,
            },
            data,
          },
        },
      });
      expect(result.statusCode).toBe(201);
    };
    const tap = async (data: string) => {
      await submitTap(data);
      const body = sent.find(({ url }) => url.endsWith('/editMessageText'))?.body;
      expect(body).toBeDefined();
      return body;
    };
    const action = (
      body: Record<string, unknown> | undefined,
      match: (data: string) => boolean,
    ) => {
      const markup = body?.['reply_markup'] as
        { inline_keyboard: { callback_data: string }[][] } | undefined;
      const button = markup?.inline_keyboard
        .flat()
        .find(({ callback_data }) => match(callback_data));
      if (button === undefined) throw new Error('Missing synthetic checkout button');
      return button.callback_data;
    };
    async function setCheckout(enabled: boolean) {
      const current = await api.container.featureFlagResolver.resolve(tenantA, 'virtual_services');
      await api.container.featureFlags.set(tenantA, actor, {
        key: 'virtual_services',
        enabled,
        expectedVersion: current.version,
        reason: 'Synthetic checkout fixture',
        idempotencyKey: randomUUID(),
      });
    }
    const flag = await api.container.featureFlagResolver.resolve(tenantA, 'virtual_services');
    expect(flag.enabled).toBe(false);
    const detail = `d9:i:${variantId}:1`;
    expect((await tap(detail))?.['text']).toBe(customerText(CATALOGUE_FA['bot.virtual.closed']));
    await setCheckout(true);
    sent = [];
    await start({ text: '/virtual_catalog' });
    const catalog = sent.find(({ url }) => url.endsWith('/sendMessage'))?.body;
    const products = await tap(action(catalog, (data) => data === `d9:c:${categoryId}`));
    const variants = await tap(action(products, (data) => data === `d9:v:${productId}`));
    const variant = await tap(action(variants, (data) => data === detail));
    const form = await tap(action(variant, (data) => data.startsWith('d9:b:')));
    const preview = await tap(action(form, (data) => data.endsWith(':ack')));
    expect(preview?.['text']).toContain('شرایط خرید آزمایشی');
    const orderCount = () =>
      db.execute(sql`
      select id from orders where tenant_id = ${tenantId} and customer_id = ${customer}
      and business_domain = 'DIGITAL'
    `);
    expect((await orderCount()).rows).toHaveLength(0);
    const confirm = action(preview, (data) => data.endsWith(':buy'));
    await setCheckout(false);
    expect((await tap(confirm))?.['text']).toBe(
      customerText(CATALOGUE_FA['bot.virtual.checkout_unavailable']),
    );
    expect((await orderCount()).rows).toHaveLength(0);
    await setCheckout(true);
    expect((await tap(confirm))?.['text']).toContain('سفارش ثبت شد');
    expect((await tap(confirm))?.['text']).toContain('سفارش ثبت شد');
    expect((await orderCount()).rows).toHaveLength(1);
    const attempt = await db.execute(sql`
      select invoice.provider, invoice.sent_amount::text
      from gateway_invoices invoice
      join payments payment on payment.tenant_id = invoice.tenant_id and payment.id = invoice.payment_id
      where payment.tenant_id = ${tenantId} and payment.customer_id = ${customer}
      and payment.business_domain = 'DIGITAL'
    `);
    expect(attempt.rows).toEqual([{ provider: 'TELEGRAM_STARS', sent_amount: '5' }]);

    sent = [];
    await api.container.gatewayPayments.runOnce(tenantA);
    const invoices = sent.filter(({ url }) => url.endsWith('/sendInvoice'));
    expect(invoices).toHaveLength(1);
    const payload = invoices[0]?.body['payload'];
    if (typeof payload !== 'string') throw new Error('Missing synthetic invoice reference');
    const from = { id: 5551234567, is_bot: false, first_name: 'Ali' };
    const webhook = (update: Record<string, unknown>) =>
      inject({
        method: 'POST',
        url: `/telegram/webhook/${BOT_A}`,
        headers: { [TELEGRAM_SECRET_TOKEN_HEADER]: WEBHOOK_SECRET },
        payload: { update_id: ++updateId, ...update },
      });
    const precheckout = await webhook({
      pre_checkout_query: {
        id: 'synthetic-virtual-precheckout',
        from,
        currency: 'XTR',
        total_amount: 5,
        invoice_payload: payload,
      },
    });
    expect(precheckout.statusCode).toBe(201);
    expect(sent.find(({ url }) => url.endsWith('/answerPreCheckoutQuery'))?.body['ok']).toBe(true);

    const charge = {
      currency: 'XTR',
      total_amount: 5,
      invoice_payload: payload,
      telegram_payment_charge_id: randomUUID(),
      provider_payment_charge_id: '',
    };
    for (const messageId of [750_001, 750_002]) {
      const callback = await webhook({
        message: {
          message_id: messageId,
          date: Math.floor(Date.now() / 1000),
          chat: { id: 4242, type: 'private' },
          from,
          successful_payment: charge,
        },
      });
      expect(callback.statusCode).toBe(201);
    }
    const delivered = await db.execute(sql`
      select o.id, o.state, p.state as payment, f.state as fulfillment, a.item_id
      from orders o
      join payments p on p.tenant_id = o.tenant_id and p.order_id = o.id
      join dp_order_fulfillments f on f.tenant_id = o.tenant_id and f.order_id = o.id
      join dp_order_lines l on l.tenant_id = o.tenant_id and l.order_id = o.id
      join dp_allocations a on a.tenant_id = l.tenant_id and a.order_line_id = l.id
      where o.tenant_id = ${tenantId} and o.customer_id = ${customer} and o.business_domain = 'DIGITAL'
    `);
    expect(delivered.rows).toEqual([
      {
        id: expect.any(String),
        state: 'PAID',
        payment: 'CONFIRMED',
        fulfillment: 'DELIVERED',
        item_id: stockId,
      },
    ]);
    await setCheckout(false);
    sent = [];
    await start({ text: '/virtual_orders' });
    const history = sent.find(({ url }) => url.endsWith('/sendMessage'))?.body;
    const orderId = delivered.rows[0]?.['id'];
    const paid = await tap(action(history, (data) => data.startsWith(`d9:o:${String(orderId)}:`)));
    expect(paid?.['text']).toContain(CATALOGUE_FA['bot.order.digital_delivered']);
    expect(paid?.['text']).not.toContain('synthetic-checkout-stock');
    const delivery = await tap(action(paid, (data) => data.startsWith('d9:d:')));
    const reveal = action(delivery, (data) => data.startsWith('d9:r:'));
    expect(delivery?.['text']).not.toContain('synthetic-checkout-stock');
    expect(reveal).not.toContain('synthetic-checkout-stock');
    expect(Buffer.byteLength(reveal)).toBeLessThanOrEqual(64);

    for (const invalid of [
      { user: 5551234568 },
      { bot: BOT_A2 },
      { bot: BOT_B },
      { chatId: 5551234568 },
      { chatId: -4567, chatType: 'group' },
    ]) {
      await submitTap(reveal, invalid);
      expect(JSON.stringify(sent.map(({ body }) => body))).not.toContain(
        'synthetic-checkout-stock',
      );
    }

    await submitTap(reveal);
    const protectedMessages = sent.filter(
      ({ url, body }) => url.endsWith('/sendMessage') && body['protect_content'] === true,
    );
    expect(protectedMessages).toHaveLength(1);
    expect(protectedMessages[0]?.body).toMatchObject({
      chat_id: '5551234567',
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
    });
    expect(protectedMessages[0]?.body['text']).toContain(
      '<pre>synthetic-checkout-stock &lt;gift&gt;&amp;{icon:star}</pre>',
    );
    expect(protectedMessages[0]?.body['reply_markup']).toBeUndefined();
    const receipts = await db.execute(sql`
      select customer_id, allocation_id, request_key
      from dp_reveal_audits where tenant_id = ${tenantId}
    `);
    expect(receipts.rows).toHaveLength(1);
    expect(receipts.rows[0]).toMatchObject({
      customer_id: customer,
      allocation_id: expect.any(String),
    });
    const revealAudit = await db.execute(sql`
      select result, source_surface, "before", "after" from audit_logs
      where action = 'digital_inventory.reveal' and tenant_id = ${tenantId}
    `);
    expect(revealAudit.rows.filter((row) => row['result'] === 'DENIED')).toHaveLength(2);
    expect(revealAudit.rows).toContainEqual({
      result: 'SUCCESS',
      source_surface: 'TELEGRAM',
      before: null,
      after: { orderId },
    });
    expect(JSON.stringify([...receipts.rows, ...revealAudit.rows])).not.toContain(stockContent);
  });

  it('draws the tenant’s own main menu — order, switches, flags, labels — and routes a renamed button (R1)', async () => {
    /*
     * «دکمه‌های ربات». The arrangement is the `bot.main_menu` setting, the labels are the
     * tenant's `bot.menu.*` templates, and the two new buttons appear only while their gate
     * is open: the referral button while its flag is on, the trial button (F5) while a
     * panel offers a trial — none does here, so it is not drawn even switched ON. A renamed
     * button must route under its NEW name — the keyboard and the route table are read
     * from one object — and its old name keeps working for a keyboard already in the chat.
     */
    const owner = adminActorFor(
      await createAdmin(api.container, tenantA, { username: 'menu-owner', roleKeys: ['owner'] }),
    );
    const referrals = (await api.container.featureFlags.list(tenantA, owner)).find(
      (row) => row.key === 'referrals',
    );
    await api.container.featureFlags.set(tenantA, owner, {
      key: 'referrals',
      enabled: true,
      expectedVersion: referrals?.version ?? null,
      reason: 'menu test',
      idempotencyKey: 'menu-flag-referrals',
    });
    await api.container.settingsService.set(tenantA, owner, {
      key: 'bot.main_menu',
      value: [
        { button: 'referral', enabled: true },
        { button: 'trial', enabled: true },
        { button: 'help', enabled: false },
      ],
      expectedVersion: null,
      idempotencyKey: 'menu-layout',
    });
    await api.container.templatesService.set(tenantA, owner, {
      key: 'bot.menu.referral',
      body: '🎁 دعوت و پاداش',
      expectedVersion: null,
      expectedRevision: null,
      idempotencyKey: 'menu-label',
    });

    await start();
    const markup = sent[0]?.body['reply_markup'] as { keyboard?: { text: string }[][] } | undefined;
    expect(markup?.keyboard?.map((row) => row.map((button) => button.text))).toEqual([
      ['🎁 دعوت و پاداش', CATALOGUE_FA['bot.menu.catalog']],
      [CATALOGUE_FA['bot.menu.services'], CATALOGUE_FA['bot.menu.wallet']],
      [CATALOGUE_FA['bot.menu.apps']],
      [CATALOGUE_FA['bot.menu.tickets']],
    ]);

    // The renamed label routes to the referral screen — no rate is chosen here, so the one
    // unconfigured sentence — and so does the shared default a stale keyboard would send.
    for (const label of ['🎁 دعوت و پاداش', CATALOGUE_FA['bot.menu.referral']]) {
      sent = [];
      await start({ text: label });
      expect(sent.at(-1)?.body['text']).toBe(
        customerText(CATALOGUE_FA['bot.referral.unconfigured']),
      );
    }
    // The hidden trial button still routes: a keyboard drawn while a panel offered one.
    sent = [];
    await start({ text: CATALOGUE_FA['bot.menu.trial'] });
    expect(sent.at(-1)?.body['text']).toBe(customerText(CATALOGUE_FA['bot.trial.unavailable']));
  });

  it('still opens the management panel for a BLOCKED customer who is an administrator', async () => {
    /*
     * Customer standing and administrator standing are independent — the same Telegram
     * account is both. The blanket `bot.blocked` used to answer BEFORE the admin intents
     * were routed, so blocking somebody's purchases silently revoked their management
     * panel, and the only way back was to unblock the customer, which is not what the
     * operator who pressed Block decided.
     */
    await start();
    await api.container.database.db.execute(
      sql`UPDATE customers SET status = 'BLOCKED', blocked_at = now()
          WHERE telegram_user_id = '5551234567'`,
    );
    const owner = await createAdmin(api.container, tenantA, {
      username: 'turn-owner',
      roleKeys: ['owner'],
    });
    const reviewer = await createAdmin(api.container, tenantA, {
      username: 'turn-reviewer',
      roleKeys: ['receipt_reviewer'],
    });
    await api.container.adminManagement.setTelegramBinding(
      tenantA,
      adminActorFor(owner),
      reviewer.id as AdminId,
      { telegramUserId: '5551234567', reason: 'test binding' },
    );

    sent = [];
    await start({ text: '/admin' });
    expect(sent[0]?.body['text']).toBe(customerText(CATALOGUE_FA['bot.admin.panel']));

    // Blocking is still enforced for everything a CUSTOMER can do.
    sent = [];
    await start();
    expect(sent[0]?.body['text']).toBe(customerText(CATALOGUE_FA['bot.blocked']));
  });

  it('gives the installer-bootstrapped owner the admin menu on /start, and the panel on /admin', async () => {
    /*
     * v0.2.5 staging: the first owner was created with no Telegram binding, and
     * `/link` can only be sent by an administrator who is already bound, so the
     * owner's /start drew the customer menu and /admin answered as it answers any
     * customer. The bootstrap now writes the binding with the owner, and nothing
     * needs restarting: the resolver reads the column on every turn.
     */
    const OWNER_TELEGRAM_ID = '5551234567';
    await api.container.bootstrapOwner.execute(tenantA, {
      username: 'mamad',
      displayName: 'Mamad Owner',
      password: 'correcthorsebattery',
      telegramUserId: OWNER_TELEGRAM_ID,
    });

    // The owner's first /start: the customer row is created as for anybody, and
    // the keyboard carries the panel row, on the wire.
    sent = [];
    await start({ from: { id: Number(OWNER_TELEGRAM_ID), is_bot: false, first_name: 'Mamad' } });
    const keyboardOf = (index: number) =>
      (
        sent[index]?.body['reply_markup'] as { keyboard?: { text: string }[][] } | undefined
      )?.keyboard
        ?.flat()
        .map((button) => button.text) ?? [];
    expect(keyboardOf(0)).toContain(CATALOGUE_FA[ADMIN_MENU_BUTTON.label]);

    // And /admin opens the panel, without a restart and without /link.
    sent = [];
    await start({
      text: '/admin',
      from: { id: Number(OWNER_TELEGRAM_ID), is_bot: false, first_name: 'Mamad' },
    });
    expect(sent[0]?.body['text']).toBe(customerText(CATALOGUE_FA['bot.admin.panel']));
  });

  it('revokes Telegram admin access on the next update once the binding is removed', async () => {
    // Bound through the same path the Web Admin uses, then removed through it.
    const owner = await createAdmin(api.container, tenantA, {
      username: 'turn-owner',
      roleKeys: ['owner'],
    });
    const second = await createAdmin(api.container, tenantA, {
      username: 'second-owner',
      roleKeys: ['owner'],
    });
    await api.container.adminManagement.setTelegramBinding(
      tenantA,
      adminActorFor(owner),
      second.id as AdminId,
      { telegramUserId: '5551234567', reason: 'connected in the Web Admin' },
    );
    sent = [];
    await start({ text: '/admin' });
    expect(sent[0]?.body['text']).toBe(customerText(CATALOGUE_FA['bot.admin.panel']));

    await api.container.adminManagement.setTelegramBinding(
      tenantA,
      adminActorFor(owner),
      second.id as AdminId,
      { telegramUserId: null, reason: 'removed in the Web Admin' },
    );

    // The very next update: no panel, and no panel row on the keyboard. There
    // is no cached authority to expire, so nothing is restarted.
    sent = [];
    await start({ text: '/admin' });
    expect(sent[0]?.body['text']).not.toBe(CATALOGUE_FA['bot.admin.panel']);
    sent = [];
    await start();
    const keyboard =
      (sent[0]?.body['reply_markup'] as { keyboard?: { text: string }[][] } | undefined)?.keyboard
        ?.flat()
        .map((button) => button.text) ?? [];
    expect(keyboard).not.toContain(CATALOGUE_FA[ADMIN_MENU_BUTTON.label]);
    expect(keyboard.length).toBeGreaterThan(0);
  });

  it('answers a BLOCKED customer who is NOT an administrator with bot.blocked on /admin', async () => {
    // The fallback half of the rule above: an admin intent from a blocked account that
    // resolves to no administrator is `bot.blocked`, not the unsupported-input reply —
    // nothing about what exists is revealed by being blocked.
    await start();
    await api.container.database.db.execute(
      sql`UPDATE customers SET status = 'BLOCKED', blocked_at = now()
          WHERE telegram_user_id = '5551234567'`,
    );
    sent = [];
    await start({ text: '/admin' });
    expect(sent[0]?.body['text']).toBe(customerText(CATALOGUE_FA['bot.blocked']));
  });

  it('draws the receipt decision buttons only for an administrator who may decide', async () => {
    /*
     * `receipts.view` opens the review screen; `receipts.review` is what a decision
     * charges. The seeded observer holds the first without the second, and used to be
     * drawn approve and reject anyway — two buttons whose every tap failed the guard
     * with the generic refusal. The buttons are now a promise the tap can keep.
     */
    await start();
    const customerId = await customerIdOf('5551234567');
    await api.container.database.db.execute(sql`
      INSERT INTO setting_values (id, tenant_id, setting_key, value, version, updated_at)
      VALUES (${api.container.ids.uuid()}, ${tenantA.tenantId}, 'wallet.topup.presets',
              ${JSON.stringify([{ amountMinor: '500000', currency: 'IRT' }])}::jsonb, 1, now())
      ON CONFLICT (tenant_id, setting_key) DO UPDATE SET value = EXCLUDED.value`);
    const { payment } = await api.container.payments.requestWalletTopup(
      tenantA,
      systemActor('buttons-topup'),
      customerId,
      { idempotencyKey: 'buttons-topup', amountMinor: 500_000n },
    );
    // A receipt, because the review screen and its decisions are a receipt's: a pending
    // transfer the customer filed no evidence for is not reviewed (pre-release hardening §1).
    await api.container.payments.signalTransferSent(
      tenantA,
      systemActor('buttons-signal'),
      customerId,
      {
        idempotencyKey: 'buttons-signal',
        paymentId: payment.id,
        botInstanceId: BOT_A as BotInstanceId,
      },
    );
    await api.container.receipts.submit(tenantA, systemActor('buttons-file'), customerId, {
      idempotencyKey: 'buttons-file',
      botInstanceId: BOT_A as BotInstanceId,
      file: receiptFile('buttons-file'),
    });

    const owner = await createAdmin(api.container, tenantA, {
      username: 'buttons-owner',
      roleKeys: ['owner'],
    });
    const observer = await createAdmin(api.container, tenantA, {
      username: 'buttons-observer',
      roleKeys: ['observer'],
    });
    const reviewer = await createAdmin(api.container, tenantA, {
      username: 'buttons-reviewer',
      roleKeys: ['receipt_reviewer'],
    });
    for (const [admin, telegramUserId] of [
      [observer, '5550000001'],
      [reviewer, '5550000002'],
    ] as const) {
      await api.container.adminManagement.setTelegramBinding(
        tenantA,
        adminActorFor(owner),
        admin.id as AdminId,
        { telegramUserId, reason: 'test binding' },
      );
    }

    const tap = (from: number, data: string) => {
      const id = (updateId += 1);
      return inject({
        method: 'POST',
        url: `/telegram/webhook/${BOT_A}`,
        headers: { [TELEGRAM_SECRET_TOKEN_HEADER]: WEBHOOK_SECRET },
        payload: {
          update_id: id,
          callback_query: {
            id: `cbq-${id}`,
            from: { id: from, is_bot: false, first_name: 'Admin' },
            chat_instance: 'ci',
            message: {
              message_id: id,
              date: 0,
              chat: { id: from, type: 'private' },
              from: { id: 999999, is_bot: true, first_name: 'Nexa' },
              text: 'x',
            },
            data,
          },
        },
      });
    };
    // A callback turn also answers the callback query; the reply is the message send —
    // here the receipt's own photo, whose text is its caption.
    const lastMessage = () =>
      sent
        .filter((one) => one.url.includes('/sendMessage') || one.url.includes('/sendPhoto'))
        .at(-1);
    const lastText = () => String(lastMessage()?.body['text'] ?? lastMessage()?.body['caption']);
    const decisionButtons = () => {
      const markup = lastMessage()?.body['reply_markup'] as
        { inline_keyboard?: { callback_data: string }[][] } | undefined;
      return (markup?.inline_keyboard ?? [])
        .flat()
        .map((b) => b.callback_data)
        .filter((d) => d.startsWith('D:') || d.startsWith('E:'));
    };

    // Both reach the receipt screen — asserted, so the observer case cannot pass by
    // being answered with something else that also happens to carry no buttons.
    sent = [];
    await tap(5550000001, `C:${payment.id}`);
    // FIX-02: the reviewer sees the public code, never the stored role-suffixed reference.
    expect(lastText()).toContain(paymentTrackingCode(payment!));
    expect(lastText()).not.toContain(payment.reference);
    expect(decisionButtons(), 'the observer was drawn decision buttons').toEqual([]);

    sent = [];
    await tap(5550000002, `C:${payment.id}`);
    expect(lastText()).toContain(paymentTrackingCode(payment!));
    expect(decisionButtons().sort()).toEqual([`D:${payment.id}`, `E:${payment.id}`].sort());
  });

  it('draws no menu for a BLOCKED customer', async () => {
    // `bot.blocked` returns before the menu is attached. Drawing a customer a menu they
    // may not use is the untruthful surface this codebase keeps refusing.
    await start();
    await api.container.database.db.execute(
      sql`UPDATE customers SET status = 'BLOCKED', blocked_at = now()
          WHERE telegram_user_id = '5551234567'`,
    );
    sent = [];

    await start();

    expect(sent[0]?.body['text']).toBe(customerText(CATALOGUE_FA['bot.blocked']));
    expect(sent[0]?.body['reply_markup']).toBeUndefined();
  });

  it('greets a RETURNING customer differently, and creates no second row', async () => {
    await start();
    const first = (await customers())[0] as Record<string, unknown>;
    sent = [];

    await start();
    const rows = await customers();
    // One row, same id. Two rows here would be the whole customer model broken.
    expect(rows).toHaveLength(1);
    expect(rows[0]?.['id']).toBe(first['id']);

    expect(sent).toHaveLength(1);
    // A DIFFERENT greeting, named. This is the only externally visible difference
    // between `FIRST_SEEN` and `RETURNING`, and the reason `created` has to be a
    // fact about the statement rather than a guess.
    expect(sent[0]?.body['text']).toContain('خوش برگشتی');
    expect(sent[0]?.body['text']).not.toContain('{');
    expect(sent[0]?.body['text']).not.toContain('عزیز، خوش آمدید.');
    const registrations = await api.container.database.db.execute(
      sql`SELECT count(*)::int AS n FROM outbox_messages WHERE event_type = 'CustomerRegistered'`,
    );
    expect((registrations.rows[0] as { n: number }).n).toBe(1);
  });

  it('treats a REDELIVERED update as a replay: one row, one reply', async () => {
    // Telegram retries any update it did not get a 200 for, and it is the same
    // `update_id` each time.
    const id = (updateId += 1);
    await start({ update: id });
    await start({ update: id });

    expect(await customers()).toHaveLength(1);

    /*
     * ONE of every DURABLE effect, and TWO replies. Both halves asserted, because
     * the second is a decision and an undocumented decision gets "fixed".
     *
     * `resolveFromUpdate` is idempotent, so the row, the audit row, the
     * registration event and `last_seen_at` happen once however many times
     * Telegram delivers. The reply cannot join them: `sendMessage` has no
     * idempotency key, so the choice is a duplicate greeting or a missing one —
     * and Telegram redelivers precisely when it did not see a 200, which includes
     * the turn that committed and never sent. `bot-runtime.ts` states the
     * reasoning and names what would change it.
     */
    const registrations = await api.container.database.db.execute(
      sql`SELECT count(*)::int AS n FROM outbox_messages WHERE event_type = 'CustomerRegistered'`,
    );
    expect((registrations.rows[0] as { n: number }).n).toBe(1);
    const audits = await api.container.database.db.execute(
      sql`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'customer.registered'`,
    );
    expect((audits.rows[0] as { n: number }).n).toBe(1);
    expect(sent).toHaveLength(2);
  });

  it('lets two CONCURRENT first contacts produce one customer and no failure', async () => {
    /*
     * Two different updates from the same person at the same moment — a double
     * tap on Start. Both want to create; the upsert's `ON CONFLICT (tenant_id,
     * telegram_user_id) DO UPDATE` means one inserts and the other takes the
     * update branch and reports `created: false`.
     *
     * A read-then-write would have both read nothing, both insert, and the loser
     * surface a unique violation on a path that must answer 200 — which makes
     * Telegram retry it for ever.
     */
    const [a, b] = await Promise.all([
      start({ update: (updateId += 1) }),
      start({ update: (updateId += 1) }),
    ]);
    expect(a.statusCode).toBe(201);
    expect(b.statusCode).toBe(201);
    expect(await customers()).toHaveLength(1);
    // Both turns replied, because both are real updates from a real person.
    expect(sent).toHaveLength(2);
  });

  it('lets two CONCURRENT deliveries of ONE update produce one effect', async () => {
    const id = (updateId += 1);
    const [a, b] = await Promise.all([start({ update: id }), start({ update: id })]);
    // Neither is an error: a replay is a success.
    expect([a.statusCode, b.statusCode]).toEqual([201, 201]);
    expect(await customers()).toHaveLength(1);
    const registrations = await api.container.database.db.execute(
      sql`SELECT count(*)::int AS n FROM outbox_messages WHERE event_type = 'CustomerRegistered'`,
    );
    // ONE registration event. `rememberOnce` makes the losing insert a conflict,
    // so the loser's whole transaction rolls back rather than writing a second
    // event beside the first.
    expect((registrations.rows[0] as { n: number }).n).toBe(1);
  });

  // -------------------------------------------------------------------------
  // The profile refresh
  // -------------------------------------------------------------------------

  it('refreshes the profile and last_seen_at on a later contact', async () => {
    await start({ from: { id: 5551234567, is_bot: false, username: 'old', first_name: 'Ali' } });
    const before = (await customers())[0] as Record<string, unknown>;

    await start({ from: { id: 5551234567, is_bot: false, username: 'new', first_name: 'Ali R' } });
    const after = (await customers())[0] as Record<string, unknown>;

    expect(after['username']).toBe('new');
    expect(after['first_name']).toBe('Ali R');
    // `first_seen_at` is set once. It is the one fact a refresh must not move —
    // an operator reading it is answering "how long have they been a customer".
    expect(String(after['first_seen_at'])).toBe(String(before['first_seen_at']));
  });

  /*
   * UX batch 02, issue 12: the Web Admin labels these two columns «اولین فعالیت» and
   * «آخرین فعالیت» and says they move on every message AND every button press — not only on
   * `/start`. This pins that claim. The stored instants are pushed into the past first, so
   * "moved" is a comparison with a known value rather than with a clock a millisecond away.
   */
  it('moves last_seen_at on an ordinary message and on a button press, never first_seen_at', async () => {
    await start();
    const id = await customerIdOf('5551234567');
    const rewind = () =>
      api.container.database.db.execute(sql`
        UPDATE customers SET first_seen_at = '2020-01-01T00:00:00Z',
                             last_seen_at = '2020-01-02T00:00:00Z'
         WHERE id = ${id}`);
    const seen = async () => {
      const row = (await customers(sql`id = ${id}`))[0] as Record<string, unknown>;
      return {
        first: new Date(String(row['first_seen_at'])).toISOString(),
        last: new Date(String(row['last_seen_at'])).toISOString(),
      };
    };

    await rewind();
    expect((await start({ text: 'hello' })).statusCode).toBe(201);
    const afterMessage = await seen();
    expect(afterMessage.first).toBe('2020-01-01T00:00:00.000Z');
    expect(afterMessage.last > '2020-01-02T00:00:00.000Z', 'a message is activity').toBe(true);

    await rewind();
    const tapId = (updateId += 1);
    const tapped = await inject({
      method: 'POST',
      url: `/telegram/webhook/${BOT_A}`,
      headers: { [TELEGRAM_SECRET_TOKEN_HEADER]: WEBHOOK_SECRET },
      payload: {
        update_id: tapId,
        callback_query: {
          id: `cbq-${String(tapId)}`,
          from: { id: 5551234567, is_bot: false, first_name: 'Ali' },
          chat_instance: 'ci',
          message: {
            message_id: tapId,
            date: 0,
            chat: { id: 4242, type: 'private' },
            from: { id: 999999, is_bot: true, first_name: 'Nexa' },
            text: 'x',
          },
          data: 'unknown-button',
        },
      },
    });
    expect(tapped.statusCode).toBe(201);
    const afterTap = await seen();
    expect(afterTap.first).toBe('2020-01-01T00:00:00.000Z');
    expect(afterTap.last > '2020-01-02T00:00:00.000Z', 'a button press is activity').toBe(true);
  });

  it('replies with the blocked text when the REPLAYED update predates the block', async () => {
    /*
     * The arrival is recomputed from the row, never read back from the stored reply.
     *
     * A replay answers from the idempotency record, which holds the arrival as it
     * was when the update was first handled — `FIRST_SEEN` or `RETURNING`. If the
     * operator blocks the customer in between and Telegram then redelivers that
     * same update, answering from the stored arrival greets a blocked customer with
     * the welcome text. The replay must re-read status and let BLOCKED outrank the
     * arrival it remembered.
     */
    const id = (updateId += 1);
    await start({ update: id });
    const row = (await customers())[0] as Record<string, unknown>;
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body['text']).toContain('Ali عزیز، خوش آمدید.');

    await api.container.database.db.execute(sql`
      UPDATE customers
         SET status = 'BLOCKED', blocked_at = now(), blocked_reason = 'blocked after the turn',
             blocked_reason_shown = true
       WHERE id = ${row['id'] as string}`);
    sent = [];

    // The SAME update_id, so this is the replay path and not a fresh contact.
    const response = await start({ update: id });
    expect(response.statusCode).toBe(201);
    // One row still, and still blocked: the replay writes nothing.
    const after = await customers();
    expect(after).toHaveLength(1);
    expect(after[0]?.['status']).toBe('BLOCKED');

    expect(sent).toHaveLength(1);
    // File 01 §9 (the owner's correction to WP10): the blocked text, WITH the stored reason.
    expect(sent[0]?.body['text']).toBe(
      CATALOGUE_FA['bot.blocked_with_reason'].replace('{reason}', 'blocked after the turn'),
    );
    expect(sent[0]?.body['text']).not.toContain('عزیز، خوش آمدید.');
    expect(sent[0]?.body['text']).not.toContain('خوش برگشتی');
  });

  it('does NOT unblock a blocked customer on /start, and replies with the blocked text', async () => {
    await start();
    const row = (await customers())[0] as Record<string, unknown>;
    await api.container.database.db.execute(sql`
      UPDATE customers
         SET status = 'BLOCKED', blocked_at = now(), blocked_reason = 'operator note',
             blocked_reason_shown = true
       WHERE id = ${row['id'] as string}`);
    sent = [];
    const blockedReply = (await customers())[0] as Record<string, unknown>;
    expect(blockedReply['status']).toBe('BLOCKED');

    await start({ from: { id: 5551234567, is_bot: false, username: 'renamed' } });
    const after = (await customers())[0] as Record<string, unknown>;

    // STILL BLOCKED. `status` is absent from the upsert's DO UPDATE list, so
    // there is no path here that could lift it — and a block any customer could
    // lift by typing `/start` is not a block.
    expect(after['status']).toBe('BLOCKED');
    expect(after['blocked_reason']).toBe('operator note');
    // The metadata was still refreshed, deliberately: an operator looking at a
    // blocked account wants the name it is using now.
    expect(after['username']).toBe('renamed');

    /*
     * One reply, and it is `bot.blocked` — asserted by its TEXT.
     *
     * This case previously asserted only that one message went out and that it
     * did not contain the operator note. Both stayed true when `replyFor`'s
     * BLOCKED branch was removed, so the rule "BLOCKED outranks every intent"
     * had no integration test at all: the blocked customer was greeted with
     * `bot.start.welcome_back` and sixteen cases stayed green. Found by mutation,
     * which is the only thing that finds it.
     */
    expect(sent).toHaveLength(1);
    /*
     * Since File 01 §9 (the owner's correction to WP10) the stored reason IS the customer's
     * to read: `bot.blocked_with_reason`, rendered with THIS customer's own reason.
     */
    expect(sent[0]?.body['text']).toBe(
      CATALOGUE_FA['bot.blocked_with_reason'].replace('{reason}', 'operator note'),
    );
    expect(sent[0]?.body['text']).not.toContain('خوش برگشتی');
  });

  // -------------------------------------------------------------------------
  // Ordering: commit, then send
  // -------------------------------------------------------------------------

  it('commits the customer BEFORE the reply leaves, and sends outside the transaction', async () => {
    /*
     * Measured rather than asserted by construction.
     *
     * The fake records the instant each request arrives, and the handler reads
     * the database AT THAT MOMENT. If the send were inside the transaction the
     * row would not be visible to this separate connection yet — so finding it
     * is the proof that the commit came first.
     *
     * This is also what `assertOutsideTransaction` enforces from the other side:
     * a send inside the transaction can be rolled back after Telegram has
     * delivered, and the customer then has a message about something that does
     * not exist.
     */
    let visibleWhenSent: number | null = null;
    reply = (_request, response) => {
      void api.container.database.db
        .execute(sql`SELECT count(*)::int AS n FROM customers`)
        .then((result) => {
          visibleWhenSent = (result.rows[0] as { n: number }).n;
          response.writeHead(200, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ ok: true, result: { message_id: 12 } }));
        });
    };

    await start();
    expect(sent).toHaveLength(1);
    expect(visibleWhenSent, 'the customer was not committed before the reply was sent').toBe(1);
  });

  it('keeps the customer when the reply FAILS, and still answers Telegram 200', async () => {
    // Telegram is down, or the token is wrong. The customer exists either way:
    // rolling the row back would mean the next `/start` created them again and
    // greeted them as new, for ever, while Telegram stayed broken.
    reply = (_request, response) => {
      response.writeHead(500, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: false, description: 'Internal Server Error' }));
    };

    const response = await start();
    // 200-class, because a non-2xx makes Telegram retry this update for ever and
    // the update was handled.
    expect(response.statusCode).toBe(201);
    expect(await customers()).toHaveLength(1);

    // The refusal was RECORDED rather than swallowed: an operator has to be able
    // to see that replies are failing.
    const events = await api.container.database.db.execute(
      sql`SELECT code FROM operational_events WHERE code LIKE 'telegram.customer_send%'`,
    );
    expect(events.rows.length).toBeGreaterThan(0);
  });

  it('still answers 200 when the reply CANNOT be classified', async () => {
    // A 2xx whose body stops mid-JSON: Telegram very likely delivered it, and it
    // is recorded as unobserved rather than as failed.
    reply = (_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('{"ok":tr');
    };
    const response = await start();
    expect(response.statusCode).toBe(201);
    expect(await customers()).toHaveLength(1);
  });

  // -------------------------------------------------------------------------
  // The send-failure condition: opens, closes, and can open AGAIN
  // -------------------------------------------------------------------------

  /** Every send condition this tenant has, newest state and all. */
  const sendEvents = async () =>
    (
      await api.container.database.db.execute(sql`
        SELECT code, severity, dedupe_key, occurrence_count, resolved_at, context
          FROM operational_events
         WHERE code IN (${CUSTOMER_SEND_FAILED_CODE}, ${CUSTOMER_SEND_OK_CODE})
         ORDER BY first_seen_at ASC, code ASC`)
    ).rows as Record<string, unknown>[];

  const failWith = (status: number, description: string) => {
    reply = (_request, response) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: false, description }));
    };
  };

  it('collapses bot-wide send failures onto ONE condition row', async () => {
    // A 500 (retryable, so the outcome is UNKNOWN) and then a 400 (permanent, so
    // REFUSED). These used to be two codes, `_unknown` and `_refused`, each keyed
    // by its Telegram error code — which is how one bot accumulated a row per
    // distinct error and a recovery could name none of them.
    failWith(500, 'Internal Server Error');
    await start();
    failWith(400, 'Bad Request: message is too long');
    await start({ from: { id: 777000111, is_bot: false, first_name: 'Sara' } });

    const rows = await sendEvents();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.['code']).toBe(CUSTOMER_SEND_FAILED_CODE);
    expect(rows[0]?.['dedupe_key']).toBe(`${CUSTOMER_SEND_FAILED_CODE}:${BOT_A}`);
    expect(Number(rows[0]?.['occurrence_count'])).toBe(2);
    expect(rows[0]?.['resolved_at']).toBeNull();
    // The kind is in the CONTEXT, which the recorder rewrites per occurrence, so
    // the open row says why it failed MOST RECENTLY rather than first.
    const context = rows[0]?.['context'] as Record<string, unknown>;
    expect(context['reason']).toBe('REFUSED');
    expect(context['botInstanceId']).toBe(BOT_A);
  });

  it('resolves the condition on the next successful reply, and REOPENS it on the next failure', async () => {
    /*
     * The property Codex found missing, and the reason it matters.
     *
     * `operational-event-projector.ts` returns early for an occurrence that is
     * neither new nor reopened. So a condition nothing ever resolves is announced
     * exactly once, for ever: the first transient Telegram hiccup opened the row,
     * and a genuine outage three weeks later was folded onto it silently. The
     * three-way assertion below — open, resolved, open again with a higher count —
     * is what a recovery has to produce for the NEXT failure to be seen at all.
     */
    failWith(502, 'Bad Gateway');
    await start();
    const opened = await sendEvents();
    expect(opened).toHaveLength(1);
    expect(opened[0]?.['resolved_at']).toBeNull();

    // Telegram comes back. The default `reply` is a success.
    reply = (_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: true, result: { message_id: 12 } }));
    };
    await start({ from: { id: 777000222, is_bot: false, first_name: 'Nima' } });

    const recovered = await sendEvents();
    expect(recovered).toHaveLength(2);
    const failure = recovered.find((row) => row['code'] === CUSTOMER_SEND_FAILED_CODE);
    const recovery = recovered.find((row) => row['code'] === CUSTOMER_SEND_OK_CODE);
    expect(failure?.['resolved_at']).not.toBeNull();
    // The recovery is one-shot: no dedupe key, so it never needs closing itself.
    expect(recovery?.['dedupe_key']).toBeNull();
    expect(recovery?.['severity']).toBe('INFO');

    // And now the failure can be SEEN again. Same row, reopened, counter advanced —
    // which is what makes the projector announce it a second time.
    failWith(502, 'Bad Gateway');
    await start({ from: { id: 777000333, is_bot: false, first_name: 'Reza' } });
    const again = await sendEvents();
    const reopened = again.find((row) => row['code'] === CUSTOMER_SEND_FAILED_CODE);
    expect(reopened?.['resolved_at']).toBeNull();
    expect(Number(reopened?.['occurrence_count'])).toBe(2);
  });

  it('writes NO recovery when no condition is open, so the log is not a send log', async () => {
    // Three ordinary, successful replies. A recovery on every success would make
    // `operational_events` grow by a row per customer message — or, deduplicated,
    // funnel every reply for a bot through one `FOR UPDATE`-locked row.
    await start();
    await start({ from: { id: 777000444, is_bot: false, first_name: 'Mina' } });
    await start({ from: { id: 777000555, is_bot: false, first_name: 'Omid' } });
    expect(sent).toHaveLength(3);
    expect(await sendEvents()).toHaveLength(0);
  });

  it('resolves only the BOT whose reply succeeded, not every bot in the tenant', async () => {
    // Two bots in ONE tenant, so the narrowing under test is the dedupe key and
    // not the tenant. `recoversCode` alone resolves every open row of that code in
    // the scope, and one bot coming back would then mark the other's condition
    // resolved — an operator's unresolved list emptying itself of a bot nobody
    // had fixed.
    await api.container.database.db.execute(
      sql`UPDATE bot_instances SET status = 'ACTIVE' WHERE id = ${BOT_A2}`,
    );

    // BOTH bots are failing, which is what makes the narrowing observable: with
    // only one open row there is nothing a too-broad recovery could also resolve.
    failWith(502, 'Bad Gateway');
    await start({ bot: BOT_A });
    await start({ bot: BOT_A2, from: { id: 777000666, is_bot: false, first_name: 'Hana' } });
    expect(await sendEvents()).toHaveLength(2);

    // Only BOT_A comes back.
    reply = (_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: true, result: { message_id: 13 } }));
    };
    await start({ bot: BOT_A, from: { id: 777000777, is_bot: false, first_name: 'Kian' } });

    const rows = await sendEvents();
    const open = rows.filter(
      (row) => row['code'] === CUSTOMER_SEND_FAILED_CODE && row['resolved_at'] === null,
    );
    expect(open).toHaveLength(1);
    expect(open[0]?.['dedupe_key'], "the recovery resolved the other bot's condition as well").toBe(
      `${CUSTOMER_SEND_FAILED_CODE}:${BOT_A2}`,
    );
    // Exactly one recovery, and it is BOT_A's.
    const recoveries = rows.filter((row) => row['code'] === CUSTOMER_SEND_OK_CODE);
    expect(recoveries).toHaveLength(1);
    expect((recoveries[0]?.['context'] as Record<string, unknown>)['botInstanceId']).toBe(BOT_A);
  });

  // -------------------------------------------------------------------------
  // Tenancy and scope activity
  // -------------------------------------------------------------------------

  it('keeps the same Telegram id in two tenants as two customers', async () => {
    await start({ bot: BOT_A });
    await start({ bot: BOT_B });

    const rows = await customers(sql`telegram_user_id = '5551234567'`);
    expect(rows).toHaveLength(2);
    // One per tenant, and the ids differ. A globally unique Telegram id would
    // have made the second update a conflict and handed tenant B tenant A's
    // customer — a cross-tenant read through an ordinary `/start`.
    expect(new Set(rows.map((row) => row['tenant_id'])).size).toBe(2);
    expect(new Set(rows.map((row) => row['id'])).size).toBe(2);
  });

  it.each(['HOSTED', 'RESELLER_BOT'] as const)(
    'keeps the PRIMARY custom welcome out of a %s bot’s default reply',
    async (kind) => {
      if (kind === 'HOSTED') {
        await api.container.database.db.execute(
          sql`UPDATE tenants SET kind = 'HOSTED' WHERE id = ${SEED_IDS.tenantB}`,
        );
      }
      const owner = adminActorFor(
        await createAdmin(api.container, tenantA, {
          username: 'welcome-owner',
          roleKeys: ['owner'],
        }),
      );
      const customBody = 'ZED PROXY\nسلام {firstName}';
      await api.container.templatesService.set(tenantA, owner, {
        key: 'bot.start.welcome',
        body: customBody,
        expectedVersion: null,
        expectedRevision: null,
        idempotencyKey: 'custom-welcome',
      });

      expect((await start({ bot: BOT_A })).statusCode).toBe(201);
      expect((await start({ bot: BOT_B })).statusCode).toBe(201);
      expect(sent).toHaveLength(2);
      expect(sent[0]?.body['text']).toBe(customerText('ZED PROXY\nسلام Ali'));
      expect(sent[1]?.body['text']).toBe(
        customerText(CATALOGUE_FA['bot.start.welcome'].replace('{firstName}', 'Ali')),
      );
      expect(sent[1]?.body['text']).not.toContain('ZED PROXY');
      expect(
        await api.container.templateResolver.resolve(tenantA, 'bot.start.welcome'),
      ).toMatchObject({
        body: customBody,
        source: 'TENANT',
      });
    },
  );

  it('writes nothing and sends nothing for an INACTIVE bot instance', async () => {
    await api.container.database.db.execute(
      sql`UPDATE bot_instances SET status = 'DISABLED' WHERE id = ${BOT_A}`,
    );
    const response = await start();
    // Refused at the edge, before the bot id is trusted for anything.
    expect(response.statusCode).toBe(404);
    expect(await customers()).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });

  it('writes nothing and sends nothing for an INACTIVE tenant', async () => {
    await api.container.database.db.execute(
      // `STOPPED`, from `TENANT_STATUSES`. The CHECK constraint is built from the
      // contract enum, so a status this product does not declare is refused by the
      // database — which is how the first version of this line was caught.
      sql`UPDATE tenants SET status = 'STOPPED' WHERE id = ${SEED_IDS.tenantA}`,
    );
    const response = await start();
    expect(response.statusCode).toBe(404);
    expect(await customers()).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });

  // -------------------------------------------------------------------------
  // Sender identity
  // -------------------------------------------------------------------------

  it('creates no customer for an update with no usable sender', async () => {
    /*
     * `null` is the MISSING-`from` case, not `undefined`.
     *
     * `start` spreads its options over a default `from`, so `from: undefined`
     * quietly fell back to the valid sender and the case asserted the opposite of
     * what it claimed — a customer WAS created and the test caught itself only
     * because the count was then 1. The sentinel is explicit now.
     */
    for (const from of [
      null,
      { id: '5551234567', is_bot: false },
      { id: 1.5, is_bot: false },
      { id: -1, is_bot: false },
      { id: 0, is_bot: false },
      // A BOT. A bot is not a customer, and the legacy system has no concept of
      // the distinction at all.
      { id: 777000111, is_bot: true },
    ]) {
      sent = [];
      const label = JSON.stringify(from);
      const response = await start({
        update: (updateId += 1),
        ...(from === null ? { omitFrom: true } : { from: from as Record<string, unknown> }),
      });
      // 200-class: an update with no customer behind it is not an error, and a
      // non-2xx would have Telegram retry it for ever.
      expect(response.statusCode, label).toBe(201);
      expect(await customers(), label).toHaveLength(0);
      expect(sent, label).toHaveLength(0);
    }
  });

  it('does not reply outside a private chat, and records no customer either', async () => {
    const response = await start({ chatType: 'group' });
    expect(response.statusCode).toBe(201);
    // A group is not a customer's conversation: nothing is sent and no row is made, so a
    // person joining or typing in a group (the operations log group included) is not a
    // customer. `telegram-group-updates.test.ts` covers the other group shapes.
    expect(await customers()).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });

  it('answers an UNSUPPORTED message without pretending to understand it', async () => {
    const response = await start({ text: 'سلام، قیمت چنده؟' });
    expect(response.statusCode).toBe(201);
    expect(await customers()).toHaveLength(1);
    // The FIRST reply is the FALLBACK rather than the welcome — named, for the
    // same reason the blocked case is.
    // B1: the unknown sentence, then the main menu with its keyboard and no extra tap.
    expect(sent).toHaveLength(2);
    expect(sent[0]?.body['text']).toBe(customerText(CATALOGUE_FA['bot.unknown_command']));
    expect(String(sent[1]?.body['text'])).toContain('خوش برگشتی');
    expect(
      (sent[1]?.body['reply_markup'] as { keyboard?: unknown } | undefined)?.keyboard,
    ).toBeDefined();
  });
});
