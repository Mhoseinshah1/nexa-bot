import { createServer, type Server } from 'node:http';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  EMPTY_PRODUCT_DISPLAY,
  money,
  type ActorContext,
  type BotInstanceId,
  type CorrelationId,
  type OrderId,
  type PanelId,
  type ProductCategoryId,
  type ProductId,
  type UserId,
  paymentTrackingCode,
} from '@nexa/contracts';
import { CATALOGUE_FA } from '@nexa/i18n';
import { appearanceFallbackText as plain } from '../../apps/api/src/modules/commerce/messaging/application/appearance-render';
import {
  DrizzleProductCategoryRepository,
  DrizzleProductRepository,
} from '../../apps/api/src/modules/commerce/catalog/infrastructure/drizzle-product.repository';
import { DrizzleServiceRepository } from '../../apps/api/src/modules/commerce/provisioning/infrastructure/drizzle-service.repository';
import { encodeIdPair } from '../../apps/api/src/surfaces/telegram/bot-runtime';
import { startFakeMarzban, type FakeMarzban } from '../support/fake-marzban';
import {
  adminActorFor,
  createAdmin,
  createTestContext,
  validatePanelConnection,
  SEED_IDS,
  tenantA,
  type TestContext,
} from './harness';
import { bodyWithoutRtlMarks } from '../support/customer-text';

/**
 * R2 (v0.3.5 real-test items 5 and 11): the purchase and top-up wizards evolve through ONE
 * Telegram message, a stale tap cannot move them backward or repeat a draft or a payment,
 * and (FIX-08, superseding R2 item 11's NEW message) a paid renewal's or add-on's result is
 * edited onto that same payment message — sent as a new one only when it cannot be edited.
 *
 * A socket stands in for Telegram and answers every send with a NEW message id, as Telegram
 * does, so a test can follow one message through its edits.
 */
const BOT_A = SEED_IDS.botA1 as BotInstanceId;
const MARYAM = '910910';

const systemActor = (correlationId: string): ActorContext => ({
  type: 'SYSTEM_JOB',
  id: null,
  label: 'telegram-update:test',
  surface: 'TELEGRAM',
  correlationId: correlationId as CorrelationId,
});

interface Call {
  readonly method: string;
  readonly body: Record<string, unknown>;
  /** The id Telegram gave a message this call SENT. */
  readonly sentId: number | null;
}

describe('the wizard is one message, edited in place', () => {
  let ctx: TestContext;
  let telegram: Server;
  let calls: Call[];
  let nextMessageId = 100;
  let panel: FakeMarzban;
  let products: DrizzleProductRepository;
  let services: DrizzleServiceRepository;
  let panelId: string;
  let maryam: UserId;
  let owner: ActorContext;
  let updateSeq = 0;
  /** Messages Telegram will no longer edit: an edit of one is refused with a 400. */
  const uneditable = new Set<number>();
  /** FIX-08: messages whose edit Telegram answers with a 429, or with a 500 (unknown). */
  const editAnswers = new Map<number, 'RATE_LIMITED' | 'SERVER_ERROR' | 'TIMEOUT'>();
  const delayedEdits = new Map<number, (proceed: () => void) => void>();
  /** Codex review of #257: messages whose keyboard Telegram refuses to clear (a 400). */
  const unclearable = new Set<number>();
  const rejectIcons = new Set<number>();

  beforeAll(async () => {
    calls = [];
    telegram = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', async () => {
        let body: Record<string, unknown>;
        try {
          body = bodyWithoutRtlMarks(
            JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>,
          );
        } catch {
          body = {};
        }
        const method = (request.url ?? '').split('/').pop() ?? '';
        if (
          rejectIcons.has(Number(body['message_id'])) &&
          JSON.stringify(body['reply_markup'] ?? {}).includes('icon_custom_emoji_id')
        ) {
          calls.push({ method, body, sentId: null });
          response.writeHead(400, { 'content-type': 'application/json' });
          response.end(
            JSON.stringify({
              ok: false,
              error_code: 400,
              description: 'Bad Request: invalid custom emoji',
            }),
          );
          return;
        }
        if (method === 'editMessageText') {
          const delayed = delayedEdits.get(Number(body['message_id']));
          if (delayed !== undefined) {
            delayedEdits.delete(Number(body['message_id']));
            await new Promise<void>((proceed) => delayed(proceed));
          }
        }
        const forced = editAnswers.get(Number(body['message_id']));
        if (method === 'editMessageText' && forced !== undefined) {
          // FIX-08: a 429 (declined, nothing applied) or a 500 (Telegram may have applied it).
          calls.push({ method, body, sentId: null });
          if (forced === 'TIMEOUT') return;
          const status = forced === 'RATE_LIMITED' ? 429 : 500;
          response.writeHead(status, { 'content-type': 'application/json' });
          response.end(
            JSON.stringify({
              ok: false,
              error_code: status,
              description: forced === 'RATE_LIMITED' ? 'Too Many Requests' : 'Internal',
              ...(forced === 'RATE_LIMITED' ? { parameters: { retry_after: 1 } } : {}),
            }),
          );
          return;
        }
        if (method === 'editMessageReplyMarkup' && unclearable.has(Number(body['message_id']))) {
          // Codex review of #257: a keyboard Telegram will not take off either.
          calls.push({ method, body, sentId: null });
          response.writeHead(400, { 'content-type': 'application/json' });
          response.end(
            JSON.stringify({
              ok: false,
              error_code: 400,
              description: "Bad Request: message can't be edited",
            }),
          );
          return;
        }
        if (method === 'editMessageText' && uneditable.has(Number(body['message_id']))) {
          calls.push({ method, body, sentId: null });
          response.writeHead(400, { 'content-type': 'application/json' });
          response.end(
            JSON.stringify({
              ok: false,
              error_code: 400,
              description: "Bad Request: message can't be edited",
            }),
          );
          return;
        }
        const sends =
          method === 'sendMessage' || method === 'sendPhoto' || method === 'sendDocument';
        const sentId = sends ? (nextMessageId += 1) : null;
        calls.push({ method, body, sentId });
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({
            ok: true,
            result:
              sentId === null ? true : { message_id: sentId, reply_markup: body['reply_markup'] },
          }),
        );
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
    calls = [];
    uneditable.clear();
    editAnswers.clear();
    unclearable.clear();
    rejectIcons.clear();
    panel = await startFakeMarzban({ host: '127.0.0.2' });
    owner = adminActorFor(
      await createAdmin(ctx.container, tenantA, {
        username: 'owner-r2',
        roleKeys: ['owner'],
        telegramUserId: '950950',
      }),
    );
    const created = await ctx.container.panels.create(tenantA, owner, {
      name: 'Marzban A',
      providerType: 'marzban',
      baseUrl: panel.baseUrl,
      credentials: { username: panel.username, password: panel.password },
      activation: { proxyProtocols: ['vless'], inboundTags: { vless: ['VLESS TCP'] } },
      idempotencyKey: 'panel-r2-create',
    });
    panelId = created.view.panel.id;
    await validatePanelConnection(ctx.container, tenantA, panelId);
    maryam = (
      await ctx.container.customers.resolveFromUpdate(tenantA, systemActor('resolve-m'), {
        intake: 'INTERNAL',
        idempotencyKey: 'resolve-m',
        telegramUserId: MARYAM,
        from: { id: Number(MARYAM), first_name: 'مریم' },
        botInstanceId: BOT_A,
      })
    ).customer.id;
  });

  // -------------------------------------------------------------------------------------
  // Fixtures
  // -------------------------------------------------------------------------------------

  async function product(
    key: string,
    trafficBytes = 53_687_091_200n,
    categoryId = SEED_IDS.categoryA as ProductCategoryId,
  ): Promise<ProductId> {
    const row = await products.create(tenantA, {
      id: ctx.container.ids.uuid() as ProductId,
      draft: {
        title: `پلن ${key}`,
        description: null,
        audience: 'EVERYONE',
        sortOrder: 10,
        panelId: panelId as PanelId,
        categoryId,
        specification: { durationDays: 30, trafficBytes, deviceLimit: null },
        price: money(250_000n, 'IRT'),
        display: EMPTY_PRODUCT_DISPLAY,
      },
      now: ctx.container.clock.now(),
    });
    await products.setStatus(tenantA, row.id, 'INACTIVE', 'ACTIVE', ctx.container.clock.now());
    return row.id;
  }

  async function fund(amountMinor: bigint, key: string): Promise<void> {
    await ctx.container.wallet.adjust(tenantA, owner, maryam, {
      idempotencyKey: `${key}-credit`,
      direction: 'CREDIT',
      amountMinor,
      currency: 'IRT',
      note: 'fixture',
    });
  }

  function update(payload: Record<string, unknown>) {
    updateSeq += 1;
    return {
      idempotencyKey: `r2-update-${String(updateSeq)}`,
      botInstanceId: BOT_A,
      update: { update_id: updateSeq, ...payload },
      telegramUserId: MARYAM,
      from: { id: Number(MARYAM), first_name: 'مریم' },
    };
  }

  /** A tap on ONE message: the same id twice is a double tap on the same keyboard. */
  function tapOn(messageId: number, data: string) {
    calls = [];
    return ctx.container.botRuntime.handle(
      tenantA,
      systemActor('bot'),
      update({
        callback_query: {
          id: `cbq-${String(updateSeq)}`,
          from: { id: Number(MARYAM), is_bot: false, first_name: 'مریم' },
          data,
          message: {
            message_id: messageId,
            date: 0,
            chat: { id: Number(MARYAM), type: 'private' },
            from: { id: 999999, is_bot: true, first_name: 'Nexa' },
          },
        },
      }),
    );
  }

  function type(text: string, messageId: number) {
    calls = [];
    return ctx.container.botRuntime.handle(
      tenantA,
      systemActor('bot'),
      update({
        message: {
          message_id: messageId,
          date: 0,
          chat: { id: Number(MARYAM), type: 'private' },
          from: { id: Number(MARYAM), is_bot: false, first_name: 'مریم' },
          text,
        },
      }),
    );
  }

  const methods = () => calls.map((call) => call.method);
  const edited = (messageId: number) =>
    calls.filter(
      (call) => call.method === 'editMessageText' && call.body['message_id'] === messageId,
    );
  const markupOf = (call: Call | undefined) =>
    (
      (call?.body['reply_markup'] as { inline_keyboard?: { callback_data?: string }[][] })
        ?.inline_keyboard ?? []
    ).flat();
  const buttonsOf = (call: Call | undefined): string[] =>
    markupOf(call)
      .map((button) => button.callback_data ?? '')
      .filter((data) => data !== '');

  async function rows<T>(query: ReturnType<typeof sql>): Promise<T[]> {
    return (await ctx.container.database.db.execute(query)).rows as T[];
  }
  const draftOrders = () =>
    rows<{ id: string; state: string }>(
      sql`SELECT id, state FROM orders WHERE tenant_id = ${tenantA.tenantId}
          AND customer_id = ${maryam} ORDER BY created_at`,
    );
  const debits = () =>
    rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM wallet_entries
          WHERE tenant_id = ${tenantA.tenantId} AND customer_id = ${maryam} AND direction = 'DEBIT'`,
    ).then((found) => Number(found[0]?.n ?? 0));

  // -------------------------------------------------------------------------------------
  // Item 5: the purchase wizard
  // -------------------------------------------------------------------------------------

  it('category → product → username → pre-invoice → wallet: ONE message edited, then closed, and the delivery is a new message', async () => {
    const productId = await product('one');
    await fund(1_000_000n, 'one');

    // The main menu's «خرید» is the one step that SENDS: it becomes the wizard message.
    await ctx.container.botRuntime.handle(
      tenantA,
      systemActor('bot'),
      update({
        message: {
          message_id: 5,
          date: 0,
          chat: { id: Number(MARYAM), type: 'private' },
          from: { id: Number(MARYAM), is_bot: false, first_name: 'مریم' },
          text: '/catalog',
        },
      }),
    );
    const wizard = calls.find((call) => call.method === 'sendMessage')?.sentId;
    if (wizard === null || wizard === undefined) throw new Error('no catalogue message');

    await tapOn(wizard, `ck:${SEED_IDS.categoryA}.0`);
    expect(methods()).toEqual(['editMessageText', 'answerCallbackQuery']);
    expect(edited(wizard)[0]?.body['text']).toBe(CATALOGUE_FA['bot.catalog.heading']);

    await tapOn(wizard, `p:${productId}`);
    expect(methods()).not.toContain('sendMessage');
    const [order] = await draftOrders();
    if (order === undefined) throw new Error('no draft');
    // Two username modes: the question is on the SAME message.
    expect(buttonsOf(edited(wizard)[0])).toContain(`Z:${order.id}`);

    await tapOn(wizard, `Z:${order.id}`);
    expect(buttonsOf(edited(wizard)[0])).toContain(`w:${order.id}`);
    expect(methods()).not.toContain('sendMessage');

    await tapOn(wizard, `w:${order.id}`);
    // The wizard closes in place with no buttons; what follows is a NEW message.
    expect(edited(wizard)[0]?.body['text']).toBe(plain(CATALOGUE_FA['bot.order.settled']));
    expect(buttonsOf(edited(wizard)[0])).toEqual([]);
    expect(edited(wizard)[0]?.body['reply_markup']).toEqual({ inline_keyboard: [] });
    const after = calls.filter((call) => call.method === 'sendMessage');
    expect(after.map((call) => call.body['text'])).toEqual([
      plain(CATALOGUE_FA['bot.service.provisioning']),
    ]);
    expect(await debits()).toBe(1);
  });

  it('a stale tap cannot move the wizard backward or repeat a draft or a payment: it is answered and nothing else', async () => {
    const productId = await product('stale');
    await fund(1_000_000n, 'stale');
    const wizard = 700;

    await tapOn(wizard, `ck:${SEED_IDS.categoryA}.0`);
    await tapOn(wizard, `p:${productId}`);
    expect(await draftOrders()).toHaveLength(1);

    // The product button again (a double tap before the edit landed): no second draft.
    const doubled = await tapOn(wizard, `p:${productId}`);
    expect(doubled.replyKey).toBeNull();
    expect(methods()).toEqual(['answerCallbackQuery']);
    expect(await draftOrders()).toHaveLength(1);

    const [order] = await draftOrders();
    if (order === undefined) throw new Error('no draft');
    await tapOn(wizard, `Z:${order.id}`);

    // A category from the list two screens back: the wizard does not move backward.
    const backward = await tapOn(wizard, `ck:${SEED_IDS.categoryA}.0`);
    expect(backward.replyKey).toBeNull();
    expect(methods()).toEqual(['answerCallbackQuery']);

    // Pay, then pay again from the same (now closed) message: one debit.
    await tapOn(wizard, `w:${order.id}`);
    expect(await debits()).toBe(1);
    const again = await tapOn(wizard, `w:${order.id}`);
    expect(again.replyKey).toBeNull();
    expect(methods()).toEqual(['answerCallbackQuery']);
    expect(await debits()).toBe(1);
    expect((await draftOrders()).map((o) => o.state)).toEqual(['PAID']);
  });

  /*
   * R2 finding F2: when Telegram refuses an edit, the screen goes out as a NEW message and
   * the wizard moves onto it. The message it LEFT still carries its keyboard; untracked, its
   * next tap was adopted as a fresh wizard and claimed — an old button moving the flow
   * backward (here: a second draft from the product list two screens back).
   */
  it('a message the wizard left after a refused edit stays closed: its old keyboard is stale and the wizard does not move', async () => {
    const productId = await product('left');
    const wizard = 750;
    await tapOn(wizard, `ck:${SEED_IDS.categoryA}.0`);
    await tapOn(wizard, `p:${productId}`);
    const [order] = await draftOrders();
    if (order === undefined) throw new Error('no draft');

    // Telegram will not edit the wizard message any more: the pre-invoice is sent anew.
    uneditable.add(wizard);
    await tapOn(wizard, `Z:${order.id}`);
    const fresh = calls.find((call) => call.method === 'sendMessage');
    const freshId = fresh?.sentId;
    if (freshId === null || freshId === undefined) throw new Error('no fallback message');
    expect(buttonsOf(fresh)).toContain(`w:${order.id}`);

    // The product button on the message the wizard left: answered, and nothing else.
    const stale = await tapOn(wizard, `p:${productId}`);
    expect(stale.replyKey).toBeNull();
    expect(methods()).toEqual(['answerCallbackQuery']);
    expect(await draftOrders()).toHaveLength(1);

    const tracked = await rows<{ message_id: string; step: string }>(
      sql`SELECT message_id::text AS message_id, step FROM telegram_wizards
          WHERE tenant_id = ${tenantA.tenantId} AND message_id IN (${wizard}, ${freshId})
          ORDER BY message_id`,
    );
    expect(new Map(tracked.map((row) => [row.message_id, row.step]))).toEqual(
      new Map([
        [String(wizard), 'CLOSED'],
        [String(freshId), 'PREINVOICE'],
      ]),
    );
  });

  /*
   * Retention (docs/telegram-retention.md): the CLOSED row that keeps the left-behind
   * message's old keyboard stale is itself removed once old. Without the chat's purge
   * horizon the next tap on that keyboard would be ADOPTED as a fresh pre-invoice — and its
   * pay button would pay. With it, the tap is stale: answered, and nothing else.
   */
  it('retention: once the left-behind message’s row is removed, its old pay button still moves no money', async () => {
    const productId = await product('retained');
    await fund(1_000_000n, 'retained');
    const wizard = 760;
    await tapOn(wizard, `ck:${SEED_IDS.categoryA}.0`);
    await tapOn(wizard, `p:${productId}`);
    const [order] = await draftOrders();
    if (order === undefined) throw new Error('no draft');
    uneditable.add(wizard);
    await tapOn(wizard, `Z:${order.id}`);
    const freshId = calls.find((call) => call.method === 'sendMessage')?.sentId;
    if (freshId === null || freshId === undefined) throw new Error('no fallback message');

    // The left-behind row grows old; the live pre-invoice on the fresh message does not.
    await ctx.container.database.db.execute(sql`
      UPDATE telegram_wizards SET updated_at = now() - interval '40 days',
                                  created_at = now() - interval '40 days'
       WHERE tenant_id = ${tenantA.tenantId} AND message_id = ${wizard}`);
    const swept = await ctx.container.telegramMessageState.purgeExpired(
      tenantA,
      systemActor('retention'),
      100,
    );
    expect(swept.wizards).toBe(1);

    // The pre-invoice's wallet button, on the message whose row is gone.
    const stale = await tapOn(wizard, `w:${order.id}`);
    expect(stale.replyKey).toBeNull();
    expect(methods()).toEqual(['answerCallbackQuery']);
    expect(await debits()).toBe(0);
    expect((await draftOrders()).map((o) => o.state)).toEqual(['DRAFT']);
    const tracked = await rows<{ message_id: string }>(
      sql`SELECT message_id::text AS message_id FROM telegram_wizards
          WHERE tenant_id = ${tenantA.tenantId} AND message_id = ${wizard}`,
    );
    expect(tracked).toEqual([]);

    // The live wizard is untouched by both: its own pay button still pays, once.
    await tapOn(freshId, `w:${order.id}`);
    expect(await debits()).toBe(1);
    expect((await draftOrders()).map((o) => o.state)).toEqual(['PAID']);
  });

  it('a typed username continues the SAME wizard message, and the typed message is removed', async () => {
    const productId = await product('typed');
    const wizard = 710;
    await tapOn(wizard, `ck:${SEED_IDS.categoryA}.0`);
    await tapOn(wizard, `p:${productId}`);
    const [order] = await draftOrders();
    if (order === undefined) throw new Error('no draft');

    await tapOn(wizard, `j:${order.id}`);
    expect(edited(wizard)[0]?.body['text']).toBe(CATALOGUE_FA['bot.username.instructions']);

    const answered = await type('maryam2026', 4242);
    expect(answered.replyKey).toBe('bot.order.preinvoice');
    expect(methods()).not.toContain('sendMessage');
    expect(buttonsOf(edited(wizard)[0])).toContain(`w:${order.id}`);
    expect(calls.find((call) => call.method === 'deleteMessage')?.body).toMatchObject({
      message_id: 4242,
    });
  });

  /*
   * R12 F3 item 2 + 7: a typed-input prompt is not a dead end. «🔙 بازگشت به پیش‌فاکتور» draws
   * the pre-invoice again ON THE SAME MESSAGE and closes the open window, so the next plain
   * message is not read as the answer to a question the customer left; «انصراف» does the
   * same and answers the main menu. The wallet shortfall carries the same way back.
   */
  it('R12 F3: the username prompt carries back and cancel; each closes its window', async () => {
    const productId = await product('exit');
    const wizard = 740;
    await tapOn(wizard, `ck:${SEED_IDS.categoryA}.0`);
    await tapOn(wizard, `p:${productId}`);
    const [order] = await draftOrders();
    if (order === undefined) throw new Error('no draft');

    await tapOn(wizard, `j:${order.id}`);
    expect(buttonsOf(edited(wizard).at(-1))).toEqual([`ib:${order.id}`, 'iz:']);

    // Back is the screen before the prompt — the choice of how the name is made — never a
    // pre-invoice whose pay buttons a missing name would refuse.
    const back = await tapOn(wizard, `ib:${order.id}`);
    expect(back.replyKey).toBe('bot.username.choose');
    expect(buttonsOf(edited(wizard).at(-1))).toEqual([`j:${order.id}`, `Z:${order.id}`]);
    // The window is closed: a name typed now is an ordinary message, and no username is held.
    const stray = await type('maryam2026', 4301);
    expect(stray.replyKey).toBe('bot.unknown_command');
    expect(
      await rows(
        sql`SELECT 1 FROM service_username_reservations WHERE tenant_id = ${tenantA.tenantId}
            AND order_id = ${order.id}`,
      ),
    ).toEqual([]);

    // The same, through «انصراف»: the main menu, and the window is closed.
    await tapOn(wizard, `j:${order.id}`);
    const cancelled = await tapOn(wizard, 'iz:');
    expect(cancelled.replyKey).toBe('bot.start.welcome_back');
    const strayAgain = await type('maryam2027', 4302);
    expect(strayAgain.replyKey).toBe('bot.unknown_command');
    // Nothing was paid or cancelled by leaving the prompt.
    expect((await draftOrders()).map((o) => o.state)).toEqual(['DRAFT']);
    expect(await debits()).toBe(0);
  });

  it('R12 F3 (Codex, #362): Back from the code prompt lands the wizard on the pre-invoice, and its pay button works', async () => {
    // The tracked message was left at DISCOUNT by an ungated Back, so the pre-invoice's own
    // buttons (gated on PREINVOICE) were swallowed as stale: the wallet tap did nothing.
    const productId = await product('back-pay');
    await fund(1_000_000n, 'back-pay');
    const wizard = 745;
    await tapOn(wizard, `ck:${SEED_IDS.categoryA}.0`);
    await tapOn(wizard, `p:${productId}`);
    const [order] = await draftOrders();
    if (order === undefined) throw new Error('no draft');
    if (buttonsOf(edited(wizard).at(-1)).includes(`Z:${order.id}`)) {
      await tapOn(wizard, `Z:${order.id}`);
    }
    await tapOn(wizard, `dc:${order.id}`);
    expect(buttonsOf(edited(wizard).at(-1))).toEqual([`ib:${order.id}`, 'iz:']);

    const back = await tapOn(wizard, `ib:${order.id}`);
    expect(back.replyKey).toBe('bot.order.preinvoice');
    expect(buttonsOf(edited(wizard).at(-1))).toContain(`w:${order.id}`);

    const paid = await tapOn(wizard, `w:${order.id}`);
    expect(paid.replyKey, 'the pre-invoice pay tap is honoured, not swallowed').not.toBeNull();
    expect(await debits()).toBe(1);
  });

  it('R12 F3: the wallet shortfall carries a way back to the pre-invoice', async () => {
    const productId = await product('short');
    await fund(1_000n, 'short');
    const wizard = 750;
    await tapOn(wizard, `ck:${SEED_IDS.categoryA}.0`);
    await tapOn(wizard, `p:${productId}`);
    const [order] = await draftOrders();
    if (order === undefined) throw new Error('no draft');
    await tapOn(wizard, `Z:${order.id}`);

    const short = await tapOn(wizard, `w:${order.id}`);
    expect(short.replyKey).toBe('bot.wallet.insufficient');
    // Its own message (R2: the pre-invoice above stays payable after a top-up).
    expect(buttonsOf(calls.find((call) => call.method === 'sendMessage'))).toEqual([
      'o:',
      `ib:${order.id}`,
      'mm:',
    ]);
    expect(await debits()).toBe(0);

    // «🔙 بازگشت به پیش‌فاکتور», tapped on the shortfall's own message, draws the pre-invoice there.
    const shortfallMessage = 751;
    const back = await tapOn(shortfallMessage, `ib:${order.id}`);
    expect(back.replyKey).toBe('bot.order.preinvoice');
    expect(buttonsOf(edited(shortfallMessage).at(-1))).toContain(`w:${order.id}`);
    expect((await draftOrders()).map((o) => o.state)).toEqual(['DRAFT']);
    expect(await debits()).toBe(0);
  });

  /*
   * R12 F3 item 7: «📜 تراکنش‌ها» — the wallet's last movements, ten a page, edited in place.
   * NEXA v095 PR-4 F (owner): the wallet page no longer draws the button; the history itself
   * stays and pages exactly as before from a `wh:` tap.
   */
  it('R12 F3: the wallet’s «📜 تراکنش‌ها» pages ten movements at a time, on the same message', async () => {
    for (let n = 1; n <= 12; n += 1) await fund(BigInt(n) * 1_000n, `hist-${String(n)}`);
    const wallet = 760;
    await tapOn(wallet, 'wo:');
    const opened = calls.find(
      (call) => call.method === 'sendMessage' || call.method === 'editMessageText',
    );
    expect(buttonsOf(opened)).not.toContain('wh:');

    const first = await tapOn(wallet, 'wh:');
    expect(first.replyKey).toBe('bot.wallet.history');
    expect(methods()).not.toContain('sendMessage');
    const page1 = edited(wallet)[0];
    const lines1 = String(page1?.body['text'])
      .split('\n')
      .filter((line) => line.startsWith('➕'));
    expect(lines1).toHaveLength(10);
    // Newest first: the last top-up (12 000 تومان) leads; each line names what it was.
    expect(lines1[0]).toContain('افزایش توسط مدیر');
    const next = buttonsOf(page1).find((data) => data.startsWith('wh:') && data !== 'wh:');
    expect(next, 'a next page exists').toBeDefined();
    expect(buttonsOf(page1)).toEqual([next, 'wo:', 'mm:']);

    const second = await tapOn(wallet, next as string);
    expect(second.replyKey).toBe('bot.wallet.history');
    expect(methods()).not.toContain('sendMessage');
    const page2 = edited(wallet)[0];
    expect(
      String(page2?.body['text'])
        .split('\n')
        .filter((line) => line.startsWith('➕')),
    ).toHaveLength(2);
    // No third page; the way back to the newest page, the wallet and the menu.
    expect(buttonsOf(page2)).toEqual(['wh:', 'wo:', 'mm:']);
    // Reading the history moved nothing.
    expect(await debits()).toBe(0);
  });

  it('R12 F3: an empty wallet history says so and keeps a way on', async () => {
    const wallet = 761;
    const answered = await tapOn(wallet, 'wh:');
    expect(answered.replyKey).toBe('bot.wallet.history_empty');
    expect(buttonsOf(edited(wallet)[0])).toEqual(['wo:', 'mm:']);
  });

  /*
   * R12 F3 item 4 (the owner's edit-in-place rule): the screens a tapped button opens in the
   * support, tutorial and referral flows replace the message they were tapped on.
   */
  it('R12 F3: tickets, tutorial and referral taps edit the tapped message, never add a new one', async () => {
    for (const [message, data] of [
      [770, 'tkl:'],
      [771, 'tkn:'],
      [772, 'to:ANDROID'],
      [773, 'rg:'],
    ] as const) {
      const answered = await tapOn(message, data);
      expect(answered.replyKey, data).not.toBeNull();
      expect(edited(message), data).toHaveLength(1);
      expect(methods(), data).not.toContain('sendMessage');
    }
  });

  it('R12 F3: a stray message carries the main menu (no reply is a dead end)', async () => {
    const stray = await type('چیزی نامفهوم', 4310);
    expect(stray.replyKey).toBe('bot.unknown_command');
    const sent = calls.find((call) => call.method === 'sendMessage');
    expect(buttonsOf(sent)).toEqual(['mm:']);
  });

  /*
   * FIX-10 (batch 2026-10-10): the owner's rule end to end, through the bot and the server
   * together — the bot carries the raw text, the server judges it with the one contract
   * function, and every refusal is the same sentence. Uppercase is folded, never refused,
   * and only the lowercase form is reserved.
   */
  it('refuses through the bot every name the owner’s rule refuses, and keeps the lowercase form of one it allows (FIX-10)', async () => {
    const productId = await product('brief-rule');
    const wizard = 720;
    await tapOn(wizard, `ck:${SEED_IDS.categoryA}.0`);
    await tapOn(wizard, `p:${productId}`);
    const [order] = await draftOrders();
    if (order === undefined) throw new Error('no draft');
    await tapOn(wizard, `j:${order.id}`);

    const refusedNames = [
      'ali', // three
      'a1b2c3d4e5f6g7h8i9j0k', // twenty-one
      'aliserver', // no digit
      '12345678', // no letter
      'علی۱۴۰۳', // Persian
      'ali 2026', // space
      'ali.2026', // dot
      '@ali2026', // at
      'ali😀2026', // emoji
    ];
    let messageId = 4300;
    for (const raw of refusedNames) {
      messageId += 1;
      const refused = await type(raw, messageId);
      expect(refused.replyKey, JSON.stringify(raw)).toBe('bot.username.invalid');
    }
    expect(
      await rows(sql`SELECT 1 FROM service_username_reservations WHERE order_id = ${order.id}`),
      'nothing was reserved for a refused name',
    ).toHaveLength(0);

    const accepted = await type('Maryam_2026', messageId + 1);
    expect(accepted.replyKey).toBe('bot.order.preinvoice');
    expect(
      await rows<{ username: string }>(
        sql`SELECT username FROM service_username_reservations WHERE order_id = ${order.id}`,
      ),
    ).toEqual([{ username: 'maryam_2026' }]);
  });

  /*
   * R2 finding F3: a refused typed name names no order, and the refusal was shown on the
   * chat's most recently touched USERNAME wizard — with two purchases open, possibly the
   * OTHER order's. It is shown on the wizard of the order whose window is open.
   */
  it('a refused typed username is shown on the wizard of the order whose window is open, not the latest other one', async () => {
    const first = await product('two-a');
    const second = await product('two-b');
    const other = 771;
    const asking = 770;
    // The other purchase: its wizard waits at the username question.
    await tapOn(other, `ck:${SEED_IDS.categoryA}.0`);
    await tapOn(other, `p:${second}`);
    // This purchase: the customer chose to type a name, so ITS window is open.
    await tapOn(asking, `ck:${SEED_IDS.categoryA}.0`);
    await tapOn(asking, `p:${first}`);
    const orders = await draftOrders();
    const mine = orders.at(-1);
    if (mine === undefined || orders.length !== 2) throw new Error('two drafts expected');
    await tapOn(asking, `j:${mine.id}`);
    // The other wizard is the chat's most recently touched USERNAME wizard.
    await ctx.container.database.db.execute(
      sql`UPDATE telegram_wizards SET updated_at = now() + interval '1 minute'
          WHERE tenant_id = ${tenantA.tenantId} AND message_id = ${other}`,
    );

    const refused = await type('!!', 4444);
    expect(refused.replyKey).toBe('bot.username.invalid');
    expect(edited(other)).toHaveLength(0);
    expect(edited(asking)[0]?.body['text']).toBe(CATALOGUE_FA['bot.username.invalid']);
    expect(methods()).not.toContain('sendMessage');
  });

  it('a refused typed discount code is shown on the wizard of the order whose window is open, not the latest other one', async () => {
    const first = await product('code-a');
    const second = await product('code-b');
    const other = 781;
    const asking = 780;
    const toPreinvoice = async (message: number, productId: ProductId) => {
      await tapOn(message, `ck:${SEED_IDS.categoryA}.0`);
      await tapOn(message, `p:${productId}`);
      const order = (await draftOrders()).at(-1);
      if (order === undefined) throw new Error('no draft');
      await tapOn(message, `Z:${order.id}`);
      expect(buttonsOf(edited(message)[0])).toContain(`dc:${order.id}`);
      await tapOn(message, `dc:${order.id}`);
      return order.id;
    };
    await toPreinvoice(other, second);
    // This order's code window supersedes the other's: a typed code answers THIS one.
    await toPreinvoice(asking, first);
    await ctx.container.database.db.execute(
      sql`UPDATE telegram_wizards SET updated_at = now() + interval '1 minute'
          WHERE tenant_id = ${tenantA.tenantId} AND message_id = ${other}`,
    );

    const refused = await type('NOSUCHCODE', 4545);
    expect(refused.replyKey).toBe('bot.discount.rejected');
    expect(edited(other)).toHaveLength(0);
    expect(edited(asking)[0]?.body['text']).toBe(CATALOGUE_FA['bot.discount.rejected']);
  });

  // -------------------------------------------------------------------------------------
  // Item 5: the wallet top-up wizard
  // -------------------------------------------------------------------------------------

  it('top-up: amount → method on the SAME message, a typed amount included', async () => {
    await ctx.container.database.db.execute(sql`
      UPDATE payment_gateways SET status = 'ACTIVE' WHERE tenant_id = ${tenantA.tenantId}`);
    const walletScreen = 720;
    const begun = await tapOn(walletScreen, 'o:');
    expect(begun.replyKey).toBe('bot.wallet.topup_amount_prompt');
    expect(edited(walletScreen)).toHaveLength(1);

    const typed = await type('500000', 4343);
    expect(methods()).not.toContain('sendMessage');
    expect(edited(walletScreen)).toHaveLength(1);
    expect(typed.replyKey).not.toBeNull();
    expect(calls.some((call) => call.method === 'deleteMessage')).toBe(true);

    // The amount step's own button again (stale): answered, nothing moves.
    const stale = await tapOn(walletScreen, 'y:500000');
    expect(stale.replyKey).toBeNull();
    expect(methods()).toEqual(['answerCallbackQuery']);
  });

  async function appearanceFixture() {
    await ctx.container.database.db.execute(sql`
      UPDATE payment_gateways SET status = 'ACTIVE',
        topup_cashback_percent = CASE WHEN provider = 'TONPAYS' THEN 10 ELSE 0 END
      WHERE tenant_id = ${tenantA.tenantId} AND provider IN ('TONPAYS', 'MANUAL_TRANSFER')`);
    await ctx.container.settingsService.set(tenantA, owner, {
      idempotencyKey: 'payment-style-shared',
      key: 'bot.inline_buttons',
      expectedVersion: null,
      value: {
        'payment.route': 'primary',
        'payment.route_gift': 'danger',
        'payment.wallet': 'success',
      },
    });
    await ctx.container.settingsService.set(tenantA, owner, {
      idempotencyKey: 'payment-icon-shared',
      key: 'bot.inline_button_icons',
      expectedVersion: null,
      value: { 'payment.route': '11', 'payment.route_gift': '22', 'payment.wallet': '33' },
    });
    const configured = await ctx.container.settingsService.set(tenantA, owner, {
      idempotencyKey: 'payment-appearance',
      key: 'bot.payment_method_appearance',
      expectedVersion: null,
      value: {
        TONPAYS: { buttonStyle: 'success', customEmojiId: '44' },
        MANUAL_TRANSFER: { buttonStyle: 'danger', customEmojiId: null },
        WALLET: { buttonStyle: 'primary', customEmojiId: '55' },
      },
    });
    const probe = await ctx.container.appearance.sendTest(tenantA, owner, {
      idempotencyKey: 'payment-keyboard-probe',
      botInstanceId: BOT_A,
      keyboardProbe: true,
    });
    expect(probe.keyboardProbe).toBe('VERIFIED');
    return configured;
  }

  it('uses independent wallet, card and gateway appearances on checkout, keeping the iconless retry payable', async () => {
    await appearanceFixture();
    const [before] = await rows(sql`SELECT count(*) FROM payments WHERE customer_id = ${maryam}`);
    const wizard = 724;
    const productId = await product('checkout-appearance');
    await tapOn(wizard, `ck:${SEED_IDS.categoryA}.0`);
    await tapOn(wizard, `p:${productId}`);
    const [order] = await draftOrders();
    if (order === undefined) throw new Error('an order is required');
    await tapOn(wizard, `Z:${order.id}`);
    expect(markupOf(edited(wizard)[0])).toContainEqual(
      expect.objectContaining({
        callback_data: `w:${order.id}`,
        style: 'primary',
        icon_custom_emoji_id: '55',
      }),
    );

    rejectIcons.add(wizard);
    await tapOn(wizard, `pm:${order.id}`);
    const [first, retry] = edited(wizard);
    const gateway = `gp:${order.id}.TONPAYS`;
    expect(edited(wizard)).toHaveLength(2);
    expect(markupOf(first)).toContainEqual(
      expect.objectContaining({
        callback_data: gateway,
        style: 'success',
        icon_custom_emoji_id: '44',
      }),
    );
    const card = markupOf(first).find((button) => button.callback_data === `m:${order.id}`);
    expect(card).toMatchObject({ style: 'danger' });
    expect(card).not.toHaveProperty('icon_custom_emoji_id');
    expect(markupOf(retry)).toContainEqual(
      expect.objectContaining({ callback_data: gateway, style: 'success' }),
    );
    expect(JSON.stringify(markupOf(retry))).not.toContain('icon_custom_emoji_id');
    expect(await rows(sql`SELECT count(*) FROM payments WHERE customer_id = ${maryam}`)).toEqual([
      before,
    ]);
  });

  it('uses the same per-method appearance for bonus top-ups and restores the shared bonus look on reset', async () => {
    const configured = await appearanceFixture();
    const open = async (screen: number) => {
      await tapOn(screen, 'o:');
      expect((await type('500000', 4346)).replyKey).toBe('bot.wallet.topup_method_prompt');
      return markupOf(edited(screen)[0]).find((button) =>
        button.callback_data?.endsWith('.TONPAYS'),
      );
    };
    expect(await open(725)).toMatchObject({
      style: 'success',
      icon_custom_emoji_id: '44',
      text: expect.stringContaining('هدیه'),
    });
    await ctx.container.settingsService.set(tenantA, owner, {
      idempotencyKey: 'payment-appearance-reset',
      key: 'bot.payment_method_appearance',
      expectedVersion: configured.setting.version,
      value: { WALLET: { buttonStyle: 'primary', customEmojiId: '55' } },
    });
    expect(await open(726)).toMatchObject({ style: 'danger', icon_custom_emoji_id: '22' });
  });

  it('keeps an eligible payment icon in a rich screen when rich body emoji are off', async () => {
    await appearanceFixture();
    await ctx.container.database.db.execute(sql`
      INSERT INTO feature_flag_states (id, tenant_id, flag_key, enabled) VALUES
        (${ctx.container.ids.uuid()}, ${tenantA.tenantId}, 'rich_messages', true),
        (${ctx.container.ids.uuid()}, ${tenantA.tenantId}, 'rich_premium_emoji', false)
    `);
    await tapOn(727, 'o:');
    expect((await type('500000', 4347)).replyKey).toBe('bot.wallet.topup_method_prompt');
    const edit = edited(727)[0];
    expect(edit?.body).toHaveProperty('rich_message');
    expect(markupOf(edit)).toContainEqual(
      expect.objectContaining({
        callback_data: expect.stringMatching(/\.TONPAYS$/),
        style: 'success',
        icon_custom_emoji_id: '44',
      }),
    );
  });

  it('restarts a top-up on the same message after the gateway refuses its amount', async () => {
    await ctx.container.database.db.execute(sql`
      UPDATE payment_gateways SET status = 'ACTIVE', min_amount_minor = 600000
       WHERE tenant_id = ${tenantA.tenantId} AND provider = 'TONPAYS'`);
    const walletScreen = 721;
    expect((await tapOn(walletScreen, 'o:')).replyKey).toBe('bot.wallet.topup_amount_prompt');
    expect((await type('500000', 4344)).replyKey).toBe('bot.wallet.topup_method_prompt');
    const oldRoute = buttonsOf(edited(walletScreen)[0]).find(
      (button) => button.startsWith('tp:') && button.endsWith('.TONPAYS'),
    );
    if (oldRoute === undefined) throw new Error('the limited route must be offered');

    expect((await tapOn(walletScreen, oldRoute)).replyKey).toBe('bot.payment.amount_below_minimum');
    expect(buttonsOf(edited(walletScreen)[0])).toContain('o:');
    expect((await tapOn(walletScreen, 'o:')).replyKey).toBe('bot.wallet.topup_amount_prompt');
    expect(edited(walletScreen)).toHaveLength(1);
    expect((await tapOn(walletScreen, oldRoute)).replyKey).toBeNull();
    expect(await rows(sql`SELECT 1 FROM payments WHERE customer_id = ${maryam}`)).toHaveLength(0);
  });

  it('opens a usable wallet path from an amount refusal on the order wizard', async () => {
    await ctx.container.database.db.execute(sql`
      UPDATE payment_gateways SET status = 'ACTIVE', min_amount_minor = 2000000
       WHERE tenant_id = ${tenantA.tenantId} AND provider = 'TONPAYS'`);
    const wizard = 722;
    const productId = await product('checkout-amount-refusal');
    await tapOn(wizard, `ck:${SEED_IDS.categoryA}.0`);
    await tapOn(wizard, `p:${productId}`);
    const [order] = await draftOrders();
    if (order === undefined) throw new Error('an order is required');
    await tapOn(wizard, `Z:${order.id}`);
    await tapOn(wizard, `pm:${order.id}`);
    expect((await tapOn(wizard, `gp:${order.id}.TONPAYS`)).replyKey).toBe(
      'bot.payment.amount_below_minimum',
    );
    expect(buttonsOf(edited(wizard)[0])).toContain('wo:');

    expect((await tapOn(wizard, 'wo:')).replyKey).toBe('bot.wallet.summary');
    const wallet = calls.find((call) => buttonsOf(call).includes('o:'));
    if (wallet?.sentId == null) throw new Error('the wallet should open a fresh message');
    expect((await tapOn(wallet.sentId, 'o:')).replyKey).toBe('bot.wallet.topup_amount_prompt');
    expect((await draftOrders()).map((row) => row.state)).toEqual(['DRAFT']);
    expect(await rows(sql`SELECT 1 FROM payments WHERE customer_id = ${maryam}`)).toHaveLength(0);
  });

  // -------------------------------------------------------------------------------------
  // Item 11: the renewal result
  // -------------------------------------------------------------------------------------

  async function activeService(
    key: string,
    trafficBytes?: bigint,
  ): Promise<{ id: string; username: string }> {
    const productId = await product(key, trafficBytes);
    const draft = await ctx.container.orders.createDraft(tenantA, systemActor(key), {
      idempotencyKey: `${key}-draft`,
      customerId: maryam,
      productId,
    });
    const confirmed = await ctx.container.orders.confirm(tenantA, systemActor(key), {
      idempotencyKey: `${key}-confirm`,
      customerId: maryam,
      orderId: draft.id,
    });
    await fund(2_000_000n, key);
    await ctx.container.payments.settleFromWallet(tenantA, systemActor(key), maryam, {
      idempotencyKey: `${key}-pay`,
      orderId: confirmed.id,
    });
    await ctx.container.provisionerLoop.tick();
    const service = await services.findByOrderId(tenantA, confirmed.id as OrderId);
    if (service === null || service === undefined) throw new Error('no service');
    expect(service.state).toBe('ACTIVE');
    return { id: service.id, username: service.providerUsername };
  }

  // -------------------------------------------------------------------------------------
  // FIX-08: the outcome of a paid order is answered ON its payment message
  // -------------------------------------------------------------------------------------

  /** Another writer is done with the order's screens: past the settle window, and due. */
  async function settleScreens(): Promise<void> {
    await ctx.container.database.db.execute(sql`
      UPDATE telegram_wizards SET updated_at = updated_at - interval '1 hour', busy_until = NULL
       WHERE tenant_id = ${tenantA.tenantId}`);
    await ctx.container.database.db.execute(sql`
      UPDATE customer_notifications SET next_attempt_at = now() - interval '1 second'
       WHERE tenant_id = ${tenantA.tenantId} AND state = 'PENDING'`);
  }

  const notice = async (kind: string) =>
    (
      await rows<{ state: string; attempts: number }>(
        sql`SELECT state, attempts FROM customer_notifications
             WHERE tenant_id = ${tenantA.tenantId} AND kind = ${kind}`,
      )
    )[0];

  const renewedText = '✅ سرویس شما با موفقیت تمدید شد';

  /** The renewal quote (a new message, the renewal's wizard) and its wallet button. */
  async function renewalQuote(
    serviceId: string,
    messageId: number,
  ): Promise<{ quoteId: number; pay: string }> {
    await tapOn(messageId, `n:${serviceId}`);
    const category = calls.flatMap(buttonsOf).find((data) => data.startsWith('rj:'));
    if (category === undefined) throw new Error('no renewal category');
    await tapOn(messageId, category);
    const plan = calls.flatMap(buttonsOf).find((data) => data.startsWith('rq:'));
    if (plan === undefined) throw new Error('no renewal plan');
    await tapOn(messageId, plan);
    const quote = calls.find((call) => call.method === 'sendMessage');
    const quoteId = quote?.sentId;
    if (quoteId === null || quoteId === undefined) throw new Error('no renewal quote');
    const pay = buttonsOf(quote).find((data) => data.startsWith('w:'));
    if (pay === undefined) throw new Error('no wallet button on the renewal quote');
    return { quoteId, pay };
  }

  it('a wallet renewal is answered ON its payment message: one message, edited, never a second one (FIX-08)', async () => {
    const service = await activeService('renew');
    const before = await services.findById(tenantA, service.id);
    await appearanceFixture();
    const { quoteId, pay } = await renewalQuote(service.id, 730);
    expect(markupOf(calls.find((call) => call.sentId === quoteId))).toContainEqual(
      expect.objectContaining({ callback_data: pay, style: 'primary', icon_custom_emoji_id: '55' }),
    );

    await tapOn(quoteId, pay);
    // Closed in place, with no buttons and no «order paid» sentence.
    expect(edited(quoteId)[0]?.body['text']).toBe(plain(CATALOGUE_FA['bot.service.renew_paid']));
    expect(buttonsOf(edited(quoteId)[0])).toEqual([]);

    await ctx.container.provisionerLoop.tick();
    const told = await rows<{ kind: string }>(
      sql`SELECT kind FROM customer_notifications WHERE tenant_id = ${tenantA.tenantId}
          AND customer_id = ${maryam}`,
    );
    expect(told.map((row) => row.kind)).toContain('SERVICE_RENEWED');
    expect(told.map((row) => row.kind)).not.toContain('SERVICE_ACTION_SUCCEEDED');

    // The wallet edit was acknowledged on this version, so the first sweep can answer.
    calls = [];
    await ctx.container.customerNotificationLoop.tick();
    expect(methods(), 'one edit, and no new message').toEqual(['editMessageText']);
    const result = edited(quoteId)[0];
    const text = String(result?.body['text'] ?? '');
    expect(text).toContain(renewedText);
    expect(text).toContain(service.username);
    expect(text).toContain('30 روز');
    expect(text).toContain('حجم خریداری‌شده در تمدید: 50 گیگابایت');
    const [paid] = await rows<{ reference: string; code: string | null }>(
      sql`SELECT p.reference, p.code FROM payments p JOIN orders o ON o.id = p.order_id
          WHERE o.purpose = 'RENEW' AND p.state = 'CONFIRMED' AND p.tenant_id = ${tenantA.tenantId}`,
    );
    // FIX-02: the renewal quotes the public code under the exact label, never `:wallet`.
    expect(text).toContain(`کد پیگیری پرداخت: ${paymentTrackingCode(paid!)}`);
    expect(text).not.toContain(':wallet');
    const after = await services.findById(tenantA, service.id);
    expect(after?.trafficLimitBytes).toBe(107_374_182_400n);
    expect(after?.expiresAt?.getTime()).toBeGreaterThan(before?.expiresAt?.getTime() ?? 0);
    // The buttons are the result's: one, opening the renewed service directly.
    expect(buttonsOf(result)).toEqual([`s:${service.id}`]);
    expect(await notice('SERVICE_RENEWED')).toMatchObject({ state: 'DELIVERED' });

    // That button works from the edited message: the closed payment screen does not gate it.
    const opened = await tapOn(quoteId, `s:${service.id}`);
    expect(opened.replyKey).toBe('bot.service.card');

    // Exactly once: a later pass finds nothing to say.
    await settleScreens();
    calls = [];
    await ctx.container.customerNotificationLoop.tick();
    expect(methods()).toEqual([]);
  });

  it.each(['ADD_TRAFFIC', 'ADD_TIME'] as const)(
    'delivers an acknowledged %s receipt on the first sweep',
    async (kind) => {
      const service = await activeService('acknowledged-addon');
      const addonId = await addon(kind, 'acknowledged-addon');
      // A stale card is answered with a fresh quote. The actual send acknowledgement
      // starts a known writer history, unlike a quote edited onto an adopted message.
      const prior = await renewalQuote(service.id, 842);
      await ctx.container.database.db.execute(sql`
        UPDATE telegram_wizards SET step = 'CLOSED'
        WHERE tenant_id = ${tenantA.tenantId} AND message_id = ${prior.quoteId}`);
      await tapOn(
        prior.quoteId,
        `${kind === 'ADD_TIME' ? 'b' : 'a'}:${encodeIdPair(service.id, addonId)}`,
      );
      const quote = calls.find((call) => call.method === 'sendMessage');
      const pay = buttonsOf(quote).find((data) => data.startsWith('w:'));
      expect(pay).toBeDefined();
      expect(quote?.sentId).toBeDefined();
      await tapOn(quote!.sentId!, pay!);
      await ctx.container.provisionerLoop.tick();
      calls = [];
      await ctx.container.customerNotificationLoop.tick();
      expect(methods()).toEqual(['editMessageText']);
      expect(edited(quote!.sentId!)).toHaveLength(1);
      expect(
        await notice(kind === 'ADD_TRAFFIC' ? 'SERVICE_TRAFFIC_ADDED' : 'SERVICE_TIME_ADDED'),
      ).toEqual({ state: 'DELIVERED', attempts: 1 });
    },
  );

  it('waits for the in-flight wallet edit, then takes over on the next sweep', async () => {
    const service = await activeService('delayed-writer');
    const { quoteId, pay } = await renewalQuote(service.id, 844);
    const reached = new Promise<() => void>((resolve) => delayedEdits.set(quoteId, resolve));
    const paid = tapOn(quoteId, pay);
    const proceed = await reached;
    try {
      await ctx.container.provisionerLoop.tick();
      await ctx.container.customerNotificationLoop.tick();
      expect(await notice('SERVICE_RENEWED')).toEqual({ state: 'PENDING', attempts: 0 });
      expect(edited(quoteId)).toHaveLength(0);
    } finally {
      proceed();
      await paid;
    }
    calls = [];
    await new Promise((resolve) => setTimeout(resolve, 2100));
    await ctx.container.customerNotificationLoop.tick();
    expect(methods()).toEqual(['editMessageText']);
    expect(await notice('SERVICE_RENEWED')).toEqual({ state: 'DELIVERED', attempts: 1 });
  }, 30_000);

  async function expireScreenGuard(quoteId: number): Promise<void> {
    await ctx.container.database.db.execute(sql`
      UPDATE telegram_wizards SET updated_at = updated_at - interval '12 seconds'
       WHERE tenant_id = ${tenantA.tenantId} AND message_id = ${quoteId}`);
    await ctx.container.database.db.execute(sql`
      UPDATE customer_notifications SET next_attempt_at = now() - interval '1 second'
       WHERE tenant_id = ${tenantA.tenantId} AND state = 'PENDING'`);
  }

  it('keeps the result on a separate message if a wallet writer outlives the guard', async () => {
    const service = await activeService('long-wallet-writer');
    const { quoteId, pay } = await renewalQuote(service.id, 846);
    const reached = new Promise<() => void>((resolve) => delayedEdits.set(quoteId, resolve));
    const paid = tapOn(quoteId, pay);
    const proceed = await reached;
    try {
      await ctx.container.provisionerLoop.tick();
      await ctx.container.customerNotificationLoop.tick();
      expect(await notice('SERVICE_RENEWED')).toEqual({ state: 'PENDING', attempts: 0 });
      await expireScreenGuard(quoteId);
      calls = [];
      await ctx.container.customerNotificationLoop.tick();
      expect(methods()).toEqual(['sendMessage']);
      expect(calls[0]?.body['text']).toContain(renewedText);
    } finally {
      proceed();
      await paid;
    }
    expect(await notice('SERVICE_RENEWED')).toEqual({ state: 'DELIVERED', attempts: 1 });
    expect(edited(quoteId)).toHaveLength(1);
    expect(edited(quoteId)[0]?.body['text']).not.toContain(renewedText);
  }, 30_000);

  it('keeps waiting after an uncertain earlier payment edit and never replays over the receipt', async () => {
    const service = await activeService('uncertain-writer');
    const { quoteId, pay } = await renewalQuote(service.id, 845);
    editAnswers.set(quoteId, 'TIMEOUT');
    await tapOn(quoteId, pay);
    editAnswers.delete(quoteId);
    await ctx.container.provisionerLoop.tick();
    calls = [];
    await ctx.container.customerNotificationLoop.tick();
    expect(methods()).toEqual([]);
    expect(await notice('SERVICE_RENEWED')).toEqual({ state: 'PENDING', attempts: 0 });
    const [hold] = await rows<{ held: number }>(sql`
      SELECT screen_settling_ms AS held FROM customer_notifications WHERE kind = 'SERVICE_RENEWED'`);
    expect(Number(hold?.held)).toBeGreaterThan(0);
    await expireScreenGuard(quoteId);
    await ctx.container.customerNotificationLoop.tick();
    expect(methods()).toEqual(['sendMessage']);
    expect(edited(quoteId)).toHaveLength(0);
    expect(await notice('SERVICE_RENEWED')).toEqual({ state: 'DELIVERED', attempts: 1 });
    await tapOn(quoteId, pay);
    expect(edited(quoteId)).toHaveLength(0);
  }, 30_000);

  it('renders the unlimited purchased renewal traffic in the successful receipt', async () => {
    const service = await activeService('renew-unlimited', 0n);
    const { quoteId, pay } = await renewalQuote(service.id, 735);
    await tapOn(quoteId, pay);
    await ctx.container.provisionerLoop.tick();
    await settleScreens();
    calls = [];
    await ctx.container.customerNotificationLoop.tick();
    expect(String(edited(quoteId)[0]?.body['text'])).toContain('حجم خریداری‌شده در تمدید: نامحدود');
  });

  it('a double tap on the wallet button pays once and is answered once (FIX-08)', async () => {
    const service = await activeService('renew-double');
    const { quoteId, pay } = await renewalQuote(service.id, 731);
    const debitsBefore = await debits();

    await tapOn(quoteId, pay);
    const second = await tapOn(quoteId, pay);
    // The second tap is on a CLOSED screen: answered, nothing moves, nothing is drawn.
    expect(second.replyKey).toBeNull();
    expect(methods()).toEqual(['answerCallbackQuery']);
    expect((await debits()) - debitsBefore).toBe(1);

    await ctx.container.provisionerLoop.tick();
    await settleScreens();
    calls = [];
    await ctx.container.customerNotificationLoop.tick();
    expect(methods()).toEqual(['editMessageText']);
    expect(String(edited(quoteId)[0]?.body['text'])).toContain(renewedText);
  });

  it('a renewal whose payment message cannot be edited is SENT once as a new message (FIX-08)', async () => {
    const service = await activeService('renew-gone');
    const { quoteId, pay } = await renewalQuote(service.id, 732);
    await tapOn(quoteId, pay);
    await ctx.container.provisionerLoop.tick();
    // Deleted by the customer, or past Telegram's edit window: a definite refusal.
    uneditable.add(quoteId);

    await settleScreens();
    calls = [];
    await ctx.container.customerNotificationLoop.tick();
    expect(methods()).toEqual(['editMessageText', 'sendMessage']);
    expect(String(calls[1]?.body['text'])).toContain(renewedText);
    expect(await notice('SERVICE_RENEWED')).toMatchObject({ state: 'DELIVERED' });

    await settleScreens();
    calls = [];
    await ctx.container.customerNotificationLoop.tick();
    expect(methods(), 'and never a second time').toEqual([]);
  });

  it('a 429 on the edit is retried as the EDIT, never turned into a send (FIX-08)', async () => {
    const service = await activeService('renew-429');
    const { quoteId, pay } = await renewalQuote(service.id, 733);
    await tapOn(quoteId, pay);
    await ctx.container.provisionerLoop.tick();
    editAnswers.set(quoteId, 'RATE_LIMITED');

    await settleScreens();
    calls = [];
    await ctx.container.customerNotificationLoop.tick();
    expect(methods()).toEqual(['editMessageText']);
    expect(await notice('SERVICE_RENEWED')).toEqual({ state: 'PENDING', attempts: 0 });

    editAnswers.clear();
    await settleScreens();
    calls = [];
    await ctx.container.customerNotificationLoop.tick();
    expect(methods()).toEqual(['editMessageText']);
    expect(String(edited(quoteId)[0]?.body['text'])).toContain(renewedText);
    expect(await notice('SERVICE_RENEWED')).toMatchObject({ state: 'DELIVERED' });
  });

  it('an edit whose answer was lost is UNCONFIRMED and never repeated, as an edit or a send (FIX-08)', async () => {
    const service = await activeService('renew-unknown');
    const { quoteId, pay } = await renewalQuote(service.id, 734);
    await tapOn(quoteId, pay);
    await ctx.container.provisionerLoop.tick();
    editAnswers.set(quoteId, 'SERVER_ERROR');

    await settleScreens();
    calls = [];
    await ctx.container.customerNotificationLoop.tick();
    expect(methods()).toEqual(['editMessageText']);
    expect(await notice('SERVICE_RENEWED')).toMatchObject({ state: 'UNCONFIRMED' });

    editAnswers.clear();
    await settleScreens();
    calls = [];
    await ctx.container.customerNotificationLoop.tick();
    expect(methods()).toEqual([]);
  });

  /**
   * A renewal settled by an operator's hand rather than the wizard, and delivered: its quote
   * is still OPEN, carrying its pay buttons, when the lane comes to answer it.
   */
  async function renewalSettledOutside(
    name: string,
    messageId: number,
  ): Promise<{ service: { id: string; username: string }; quoteId: number }> {
    const service = await activeService(name);
    const { quoteId, pay } = await renewalQuote(service.id, messageId);
    const [order] = await rows<{ id: string }>(
      sql`SELECT id FROM orders WHERE purpose = 'RENEW' AND tenant_id = ${tenantA.tenantId}`,
    );
    if (order === undefined) throw new Error('no renewal order');
    const confirmed = await ctx.container.commercialActions.confirm(
      tenantA,
      systemActor(`${name}-c`),
      maryam,
      { orderId: order.id, idempotencyKey: `${name}-rm-confirm` },
    );
    await ctx.container.payments.settleFromWallet(tenantA, systemActor(`${name}-p`), maryam, {
      idempotencyKey: `${name}-rm-pay`,
      orderId: confirmed.id,
    });
    await ctx.container.provisionerLoop.tick();
    expect(buttonsOf(calls.find((call) => call.sentId === quoteId))).toContain(pay);
    return { service, quoteId };
  }

  it('a renewal settled outside the wizard is answered on its still-open quote, which loses its pay buttons (FIX-08)', async () => {
    const { service, quoteId } = await renewalSettledOutside('renew-manual', 740);

    await settleScreens();
    calls = [];
    await ctx.container.customerNotificationLoop.tick();
    expect(methods()).toEqual(['editMessageText']);
    const result = edited(quoteId)[0];
    expect(String(result?.body['text'])).toContain(renewedText);
    // The quote's pay buttons are gone: what it carries now is the result's one button.
    expect(buttonsOf(result)).toEqual([`s:${service.id}`]);
    const [screen] = await rows<{ step: string }>(
      sql`SELECT step FROM telegram_wizards WHERE tenant_id = ${tenantA.tenantId}
          AND message_id = ${quoteId}`,
    );
    expect(screen?.step, 'and a stale pay tap on it is refused by the gate').toBe('CLOSED');
  });

  it('a refused edit of a still-open quote clears its pay buttons and sends the result once (Codex review of #257)', async () => {
    const { service, quoteId } = await renewalSettledOutside('renew-refused', 741);
    // Telegram will not edit the quote's text (a non-text message, an outcome too long).
    uneditable.add(quoteId);

    await settleScreens();
    calls = [];
    await ctx.container.customerNotificationLoop.tick();
    expect(methods()).toEqual(['editMessageText', 'editMessageReplyMarkup', 'sendMessage']);
    // The quote keeps its text and loses its stale pay buttons...
    expect(calls[1]?.body['message_id']).toBe(quoteId);
    expect(buttonsOf(calls[1])).toEqual([]);
    // ...and the result arrives once, as a new message.
    expect(String(calls[2]?.body['text'])).toContain(renewedText);
    expect(buttonsOf(calls[2])).toEqual([`s:${service.id}`]);
    expect(await notice('SERVICE_RENEWED')).toMatchObject({ state: 'DELIVERED' });

    await settleScreens();
    calls = [];
    await ctx.container.customerNotificationLoop.tick();
    expect(methods(), 'and never a second time').toEqual([]);
  });

  it('a keyboard that cannot be cleared holds back nothing and sends nothing twice (Codex review of #257)', async () => {
    const { quoteId } = await renewalSettledOutside('renew-unclearable', 742);
    uneditable.add(quoteId);
    unclearable.add(quoteId);

    await settleScreens();
    calls = [];
    await ctx.container.customerNotificationLoop.tick();
    expect(methods()).toEqual(['editMessageText', 'editMessageReplyMarkup', 'sendMessage']);
    expect(String(calls[2]?.body['text'])).toContain(renewedText);
    expect(await notice('SERVICE_RENEWED')).toMatchObject({ state: 'DELIVERED' });

    await settleScreens();
    calls = [];
    await ctx.container.customerNotificationLoop.tick();
    expect(methods()).toEqual([]);
  });

  it('a tap that lands between the two readiness checks defers the result: nothing sent, no attempt spent (Codex review of #257)', async () => {
    const service = await activeService('renew-landed');
    const { quoteId, pay } = await renewalQuote(service.id, 743);
    await tapOn(quoteId, pay);
    await ctx.container.provisionerLoop.tick();
    await settleScreens();

    /*
     * The lane's own check sees the message settled; right after it, a customer's turn lands
     * on it (as a landing does: the version moves and `updated_at` is now), so `answerOrder`'s
     * second check finds it being written.
     */
    const screens = ctx.container.wizardScreens;
    const original = screens.orderReadiness.bind(screens);
    let asked = 0;
    screens.orderReadiness = async (...args) => {
      const ready = await original(...args);
      asked += 1;
      if (asked === 1) {
        await ctx.container.database.db.execute(sql`
          UPDATE telegram_wizards SET updated_at = now(), version = version + 1
           WHERE tenant_id = ${tenantA.tenantId} AND message_id = ${quoteId}`);
      }
      return ready;
    };
    try {
      calls = [];
      await ctx.container.customerNotificationLoop.tick();
    } finally {
      screens.orderReadiness = original;
    }
    expect(asked).toBe(2);
    expect(methods(), 'nothing is edited, cleared or sent').toEqual([]);
    expect(await notice('SERVICE_RENEWED')).toEqual({ state: 'PENDING', attempts: 0 });
    const [stamp] = await rows<{ send_started_at: Date | null }>(
      sql`SELECT send_started_at FROM customer_notifications
           WHERE tenant_id = ${tenantA.tenantId} AND kind = 'SERVICE_RENEWED'`,
    );
    expect(stamp?.send_started_at, 'the stamp is taken back').toBeNull();

    // Once the message settles, the result is edited onto it, once.
    await settleScreens();
    calls = [];
    await ctx.container.customerNotificationLoop.tick();
    expect(methods()).toEqual(['editMessageText']);
    expect(String(edited(quoteId)[0]?.body['text'])).toContain(renewedText);
    expect(await notice('SERVICE_RENEWED')).toMatchObject({ state: 'DELIVERED' });
    await settleScreens();
    calls = [];
    await ctx.container.customerNotificationLoop.tick();
    expect(methods()).toEqual([]);
  });

  it('a SUSPEND is never answered on the purchase message of the order that created its service (FIX-08)', async () => {
    const service = await activeService('suspend-elsewhere');
    // The service's own purchase left a settled screen in this chat, long ago.
    const [created] = await rows<{ order_id: string }>(
      sql`SELECT order_id FROM services WHERE id = ${service.id}`,
    );
    await ctx.container.database.db.execute(sql`
      INSERT INTO telegram_wizards
        (id, tenant_id, bot_instance_id, chat_id, message_id, kind, step, version, subject_id,
         created_at, updated_at)
      VALUES (${ctx.container.ids.uuid()}, ${tenantA.tenantId}, ${BOT_A}, ${MARYAM}, 760,
              'ORDER', 'CLOSED', 1, ${created?.order_id ?? null},
              now() - interval '1 day', now() - interval '1 day')`);
    // Asked with no card, so the lane owes the answer — but the operation carries the
    // CREATING order's id, which is not what it was bought as.
    await ctx.container.provisioning.requestFromCustomer(
      tenantA,
      systemActor('susp'),
      maryam,
      service.id,
      'SUSPEND',
      { idempotencyKey: 'susp-elsewhere' },
    );
    await ctx.container.provisionerLoop.tick();
    await settleScreens();
    calls = [];
    await ctx.container.customerNotificationLoop.tick();
    expect(methods()).toEqual(['sendMessage']);
    expect(edited(760)).toEqual([]);
  });

  it('extra traffic paid from the wallet is answered on its payment message too (FIX-08)', async () => {
    const service = await activeService('traffic');
    const addon = await ctx.container.serviceAddons.create(tenantA, owner, {
      idempotencyKey: 'traffic-addon',
      draft: {
        kind: 'ADD_TRAFFIC',
        title: 'بسته ۱۰ گیگ',
        sortOrder: 10,
        specification: { kind: 'ADD_TRAFFIC', trafficBytes: 10_737_418_240n, durationDays: null },
        price: money(50_000n, 'IRT'),
      },
    });
    await ctx.container.serviceAddons.activate(tenantA, owner, {
      idempotencyKey: 'traffic-addon-on',
      addonId: addon.id,
    });

    await tapOn(750, `a:${encodeIdPair(service.id, addon.id)}`);
    const quote = calls.find((call) => call.method === 'sendMessage');
    const quoteId = quote?.sentId ?? edited(750)[0]?.body['message_id'];
    const message = quote ?? edited(750)[0];
    const pay = buttonsOf(message).find((data) => data.startsWith('w:'));
    if (typeof quoteId !== 'number' || pay === undefined) throw new Error('no traffic quote');
    await tapOn(quoteId, pay);
    await ctx.container.provisionerLoop.tick();
    expect(
      (
        await rows<{ state: string }>(
          sql`SELECT state FROM provisioning_operations WHERE type = 'ADD_TRAFFIC'`,
        )
      )[0]?.state,
    ).toBe('SUCCEEDED');

    await settleScreens();
    calls = [];
    await ctx.container.customerNotificationLoop.tick();
    expect(methods()).toEqual(['editMessageText']);
    // R5C-1: a paid package ends with its receipt, edited onto the same payment message.
    expect(String(edited(quoteId)[0]?.body['text'])).toContain('✅ حجم اضافه خریداری شد');
    expect(await notice('SERVICE_TRAFFIC_ADDED')).toMatchObject({ state: 'DELIVERED' });
    expect(await notice('SERVICE_ACTION_SUCCEEDED')).toBeUndefined();
  });

  // -------------------------------------------------------------------------------------
  // R5C-1 item 4: extra traffic / extra time on ONE edited message, and its receipt
  // -------------------------------------------------------------------------------------

  async function addon(kind: 'ADD_TRAFFIC' | 'ADD_TIME', key: string): Promise<string> {
    const created = await ctx.container.serviceAddons.create(tenantA, owner, {
      idempotencyKey: `${key}-addon`,
      draft: {
        kind,
        title: kind === 'ADD_TRAFFIC' ? 'بسته ۱۰ گیگ' : 'بسته ۱۵ روز',
        sortOrder: 10,
        specification: {
          kind,
          trafficBytes: kind === 'ADD_TRAFFIC' ? 10_737_418_240n : null,
          durationDays: kind === 'ADD_TIME' ? 15 : null,
        },
        price: money(50_000n, 'IRT'),
      },
    });
    await ctx.container.serviceAddons.activate(tenantA, owner, {
      idempotencyKey: `${key}-addon-on`,
      addonId: created.id,
    });
    return created.id;
  }

  /** The service card drawn onto message `messageId`: the callbacks it offers. */
  async function cardButtons(serviceId: string, messageId: number): Promise<string[]> {
    await tapOn(messageId, `s:${serviceId}`);
    const drawn = calls.find(
      (call) => call.method === 'editMessageText' || call.method === 'sendMessage',
    );
    return buttonsOf(drawn);
  }

  it('draws «خرید زمان اضافه» only while a time package is on offer (R5C-1)', async () => {
    const service = await activeService('time-button');
    // No package at all: neither add-on button is drawn.
    expect(await cardButtons(service.id, 800)).not.toContain(`h:${service.id}`);
    await addon('ADD_TRAFFIC', 'time-button-t');
    const traffic = await cardButtons(service.id, 801);
    expect(traffic).toContain(`v:${service.id}`);
    expect(traffic, 'a traffic package alone does not draw the time button').not.toContain(
      `h:${service.id}`,
    );
    await addon('ADD_TIME', 'time-button-h');
    const both = await cardButtons(service.id, 802);
    expect(both).toContain(`v:${service.id}`);
    expect(both).toContain(`h:${service.id}`);
    const label = JSON.stringify(
      calls.find((call) => call.method === 'editMessageText' || call.method === 'sendMessage')
        ?.body['reply_markup'],
    );
    expect(label).toContain('⏳ خرید زمان اضافه');
  });

  it('offers both independent add-ons on a time-expired, traffic-exhausted service card', async () => {
    const service = await activeService('expired-addon-card');
    await ctx.container.database.db.execute(sql`UPDATE services SET state = 'EXPIRED',
      expires_at = now() - interval '1 day', traffic_used_bytes = traffic_limit_bytes,
      usage_synced_at = now(), expiry_cause = 'TRAFFIC' WHERE id = ${service.id}`);
    await addon('ADD_TRAFFIC', 'expired-addon-traffic');
    await addon('ADD_TIME', 'expired-addon-time');
    const buttons = await cardButtons(service.id, 803);
    expect(buttons).toContain(`v:${service.id}`);
    expect(buttons).toContain(`h:${service.id}`);
  });

  it('paginates native renewal categories and plans and goes back to the same category page', async () => {
    const service = await activeService('renew-paging');
    const categories = new DrizzleProductCategoryRepository(ctx.container.database.db);
    let lastCategory = SEED_IDS.categoryA as ProductCategoryId;
    for (let index = 1; index <= 10; index += 1) {
      const row = await categories.create(tenantA, {
        id: ctx.container.ids.uuid() as ProductCategoryId,
        draft: { name: `دسته ${String(index)}`, description: null, emoji: null, sortOrder: index },
        now: ctx.container.clock.now(),
      });
      lastCategory = row.id;
      await product(`paging-${String(index)}`, undefined, row.id);
    }
    for (let index = 1; index <= 10; index += 1) {
      await product(`extra-${String(index)}`, undefined, lastCategory);
    }
    const message = 825;
    const menu = async (data: string) => {
      await tapOn(message, data);
      return calls.flatMap(buttonsOf);
    };
    const nextCategories = `rj:${service.id}.1`;
    const category = `rj:${encodeIdPair(service.id, lastCategory)}`;
    const first = await menu(`nr:${service.id}`);
    expect(first).toContain(nextCategories);
    expect(first.filter((data) => data.startsWith('rq:'))).toHaveLength(0);
    expect(await menu(nextCategories)).toContain(`${category}.0.1`);
    const firstPlans = await menu(`${category}.0.1`);
    expect(firstPlans.filter((data) => data.startsWith('rq:'))).toHaveLength(10);
    expect(firstPlans).toContain(`${category}.1.1`);
    const lastPlans = await menu(`${category}.1.1`);
    expect(lastPlans.filter((data) => data.startsWith('rq:'))).toHaveLength(1);
    expect(lastPlans).toContain(`${category}.0.1`);
    expect(lastPlans).toContain(nextCategories);
    expect(await menu(nextCategories)).toContain(`${category}.0.1`);
    expect(await draftOrders()).toHaveLength(1);
  });

  it('keeps add-on packages in their own menus even with the legacy renewal flag enabled', async () => {
    const service = await activeService('renew-separated');
    const timeId = await addon('ADD_TIME', 'renew-separated-time');
    const trafficId = await addon('ADD_TRAFFIC', 'renew-separated-traffic');
    await ctx.container.database.db.execute(sql`
      INSERT INTO feature_flag_states (id, tenant_id, flag_key, enabled)
      VALUES (${ctx.container.ids.uuid()}, ${tenantA.tenantId}, 'addon_time_in_renew_menu', true)
    `);
    const time = `b:${encodeIdPair(service.id, timeId)}`;
    const traffic = `a:${encodeIdPair(service.id, trafficId)}`;
    const open = async (messageId: number, prefix: string) => {
      await tapOn(messageId, `${prefix}:${service.id}`);
      const message = calls.find(
        (call) => call.method === 'editMessageText' || call.method === 'sendMessage',
      );
      return { buttons: buttonsOf(message), text: message?.body['text'] };
    };

    const renewal = await open(810, 'n');
    expect(renewal.text).toBe('یکی از گزینه‌های تمدید را انتخاب کنید:');
    expect(renewal.buttons.some((data) => data.startsWith('rj:'))).toBe(true);
    expect(renewal.buttons).not.toEqual(expect.arrayContaining([time]));
    expect(renewal.buttons).not.toEqual(expect.arrayContaining([traffic]));
    expect((await open(811, 'h')).buttons).toContain(time);
    expect((await open(812, 'v')).buttons).toContain(traffic);
    await ctx.container.templatesService.set(tenantA, owner, {
      key: 'bot.service.renew_choose',
      body: 'پلن تمدید سرویس را انتخاب کنید.',
      expectedVersion: null,
      expectedRevision: null,
      idempotencyKey: 'custom-renew-prompt',
    });
    expect((await open(813, 'n')).text).toBe('پلن تمدید سرویس را انتخاب کنید.');
    expect(
      await rows(sql`SELECT enabled FROM feature_flag_states
      WHERE tenant_id = ${tenantA.tenantId} AND flag_key = 'addon_time_in_renew_menu'`),
    ).toEqual([{ enabled: true }]);
    expect(
      (await ctx.container.featureFlags.list(tenantA, owner)).map((flag) => flag.key),
    ).not.toContain('addon_time_in_renew_menu');
  });

  it('buys a package on ONE message, and the receipt carries every figure (R5C-1)', async () => {
    const service = await activeService('addon-one');
    const before = await services.findById(tenantA, service.id);
    await appearanceFixture();
    const addonId = await addon('ADD_TRAFFIC', 'addon-one');
    const walletBefore = await ctx.container.wallet.balance(tenantA, owner, maryam);

    // 1. The card message becomes the package list: an edit, not a new message.
    await tapOn(820, `v:${service.id}`);
    expect(methods().filter((method) => method !== 'answerCallbackQuery')).toEqual([
      'editMessageText',
    ]);
    expect(edited(820)).toHaveLength(1);

    // 2. The package tap quotes ON THE SAME MESSAGE.
    await tapOn(820, `a:${encodeIdPair(service.id, addonId)}`);
    expect(methods().filter((method) => method !== 'answerCallbackQuery')).toEqual([
      'editMessageText',
    ]);
    const pay = buttonsOf(edited(820)[0]).find((data) => data.startsWith('w:'));
    if (pay === undefined) throw new Error('no wallet button on the quote');
    expect(markupOf(edited(820)[0])).toContainEqual(
      expect.objectContaining({ callback_data: pay, style: 'primary', icon_custom_emoji_id: '55' }),
    );

    // 3. The wallet button: the same message says the package is being applied.
    await tapOn(820, pay);
    expect(methods().filter((method) => method !== 'answerCallbackQuery')).toEqual([
      'editMessageText',
    ]);
    expect(edited(820)[0]?.body['text']).toBe(plain(CATALOGUE_FA['bot.service.addon_paid']));
    expect(buttonsOf(edited(820)[0])).toEqual([]);

    // 4. The provisioner finishes; the lane edits that message into the receipt.
    await ctx.container.provisionerLoop.tick();
    await settleScreens();
    calls = [];
    await ctx.container.customerNotificationLoop.tick();
    expect(methods(), 'one edit, no new message').toEqual(['editMessageText']);
    const text = String(edited(820)[0]?.body['text'] ?? '');
    expect(text).toContain('✅ حجم اضافه خریداری شد');
    expect(text).toContain('📊 بسته: بسته ۱۰ گیگ');
    expect(text).toContain('📊 حجم اضافه: 10 گیگابایت');
    expect(text).toContain('💵 مبلغ پرداختی: 50,000 تومان');
    // The wallet BEFORE → AFTER the purchase debit: 2 000 000 funded, 250 000 spent on the
    // service, 50 000 on the package.
    expect(text).toContain('💰 موجودی کیف پول: 1,750,000 تومان ← 1,700,000 تومان');
    expect(text).toContain(`👤 نام کاربری: ${service.username}`);
    expect(text).toContain('📊 حجم کل جدید: 60 گیگابایت');
    const walletAfter = await ctx.container.wallet.balance(tenantA, owner, maryam);
    expect(walletBefore.amountMinor - walletAfter.amountMinor).toBe(50_000n);
    const [order] = await rows<{ code: string }>(
      sql`SELECT code FROM orders WHERE purpose = 'ADD_TRAFFIC' AND tenant_id = ${tenantA.tenantId}`,
    );
    expect(text).toContain(`🧾 کد پیگیری سفارش: ${order!.code}`);
    expect(text, 'a wallet payment shows the balances, not a code').not.toContain(
      'کد پیگیری پرداخت',
    );
    const after = await services.findById(tenantA, service.id);
    expect(after?.trafficLimitBytes).toBe((before?.trafficLimitBytes ?? 0n) + 10_737_418_240n);
    expect(buttonsOf(edited(820)[0])).toEqual([`s:${service.id}`]);
    expect(await notice('SERVICE_TRAFFIC_ADDED')).toMatchObject({ state: 'DELIVERED' });
    expect(await notice('SERVICE_ACTION_SUCCEEDED')).toBeUndefined();

    // Exactly once.
    await settleScreens();
    calls = [];
    await ctx.container.customerNotificationLoop.tick();
    expect(methods()).toEqual([]);

    // Buying again from that very message (the receipt's button opened the card; the card
    // opened the list) is not a dead end: its wizard is closed, so the quote goes out as a NEW
    // message, exactly as before the package flow was edited in place.
    await tapOn(820, `s:${service.id}`);
    await tapOn(820, `v:${service.id}`);
    await tapOn(820, `a:${encodeIdPair(service.id, addonId)}`);
    expect(methods()).toContain('sendMessage');
    expect(calls.find((call) => call.method === 'sendMessage')?.body['text']).toContain('50,000');
  });

  it('two rapid taps on a package make ONE draft order and ONE quote (R5C-1)', async () => {
    const service = await activeService('addon-double');
    const addonId = await addon('ADD_TRAFFIC', 'addon-double');
    await tapOn(840, `v:${service.id}`);
    const tap = `a:${encodeIdPair(service.id, addonId)}`;
    const sent: string[] = [];
    const both = await Promise.all([tapOn(840, tap), tapOn(840, tap)]);
    expect(both).toHaveLength(2);
    sent.push(...methods());
    const [{ n } = { n: '0' }] = await rows<{ n: string }>(
      sql`SELECT count(*)::text AS n FROM orders
           WHERE purpose = 'ADD_TRAFFIC' AND tenant_id = ${tenantA.tenantId}`,
    );
    expect(n, 'one draft order, not two').toBe('1');
    expect(
      sent.filter((method) => method === 'editMessageText' || method === 'sendMessage'),
      'one quote on the screen',
    ).toHaveLength(1);
  });

  it('shows the payment code, not the wallet, for a package paid by bank transfer (R5C-1)', async () => {
    const service = await activeService('addon-xfer');
    const addonId = await addon('ADD_TIME', 'addon-xfer');
    const { order } = await ctx.container.commercialActions.draft(
      tenantA,
      systemActor('xfer'),
      maryam,
      {
        serviceId: service.id,
        kind: 'ADD_TIME',
        addonId,
        idempotencyKey: 'xfer-quote',
      },
    );
    await ctx.container.commercialActions.confirm(tenantA, systemActor('xfer'), maryam, {
      orderId: order.id,
      idempotencyKey: 'xfer-confirm',
    });
    const { payment } = await ctx.container.payments.requestManualTransfer(
      tenantA,
      systemActor('xfer'),
      maryam,
      { idempotencyKey: 'xfer-manual', orderId: order.id },
    );
    await ctx.container.payments.confirmManualTransfer(tenantA, owner, payment.id, {
      idempotencyKey: 'xfer-manual-confirm',
      note: 'کارت به کارت',
    });
    await ctx.container.provisionerLoop.tick();
    await settleScreens();
    calls = [];
    await ctx.container.customerNotificationLoop.tick();
    const sent = calls.find((call) => call.method === 'sendMessage');
    const text = String(sent?.body['text'] ?? '');
    expect(text).toContain('✅ زمان اضافه خریداری شد');
    expect(text).toContain('⏳ زمان اضافه: 15 روز');
    const [paid] = await rows<{ reference: string; code: string | null }>(
      sql`SELECT reference, code FROM payments WHERE order_id = ${order.id}
          AND state = 'CONFIRMED'`,
    );
    expect(text).toContain(`🧾 کد پیگیری پرداخت: ${paymentTrackingCode(paid!)}`);
    expect(text, 'no wallet line for a payment that did not come from the wallet').not.toContain(
      'موجودی کیف پول',
    );
    // The new expiry in the tenant's calendar (Jalali), from the operation's frozen target.
    expect(text).toMatch(/تاریخ انقضای جدید: 14\d\d\/\d\d\/\d\d/u);
  });

  it('falls back to ONE new message when the package message can no longer be edited (R5C-1)', async () => {
    const service = await activeService('addon-gone');
    const addonId = await addon('ADD_TIME', 'addon-gone');
    await tapOn(830, `h:${service.id}`);
    await tapOn(830, `b:${encodeIdPair(service.id, addonId)}`);
    const pay = buttonsOf(edited(830)[0]).find((data) => data.startsWith('w:'));
    if (pay === undefined) throw new Error('no wallet button on the quote');
    await tapOn(830, pay);
    // The same message says the package is being applied (a time package, as the traffic one).
    expect(edited(830)[0]?.body['text']).toBe(plain(CATALOGUE_FA['bot.service.addon_paid']));
    await ctx.container.provisionerLoop.tick();
    uneditable.add(830);
    await settleScreens();
    calls = [];
    await ctx.container.customerNotificationLoop.tick();
    expect(methods()).toEqual(['editMessageText', 'sendMessage']);
    const text = String(calls[1]?.body['text'] ?? '');
    expect(text).toContain('✅ زمان اضافه خریداری شد');
    expect(await notice('SERVICE_TIME_ADDED')).toMatchObject({ state: 'DELIVERED' });
    await settleScreens();
    calls = [];
    await ctx.container.customerNotificationLoop.tick();
    expect(methods(), 'never a second receipt').toEqual([]);
  });
});
