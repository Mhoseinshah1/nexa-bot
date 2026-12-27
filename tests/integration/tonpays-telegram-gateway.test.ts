import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  EMPTY_PRODUCT_DISPLAY,
  TONPAYS_TELEGRAM_RECEIPT_MAX_BYTES,
  isNexaError,
  money,
  type ActorContext,
  type BotInstanceId,
  type CorrelationId,
  type PanelId,
  type PaymentGatewayConfig,
  type PaymentGatewayProvider,
  type PaymentId,
  type ProductCategoryId,
  type ProductId,
  type UserId,
} from '@nexa/contracts';
import { DrizzleProductRepository } from '../../apps/api/src/modules/commerce/catalog/infrastructure/drizzle-product.repository';
import { DrizzleGatewayCardTransferRepository } from '../../apps/api/src/modules/commerce/payments/infrastructure/drizzle-gateway-card-transfer.repository';
import { DrizzleReceiptCaptureRepository } from '../../apps/api/src/modules/commerce/payments/infrastructure/drizzle-receipt.repository';
import type { GatewayPaymentService } from '../../apps/api/src/modules/commerce/payments/application/gateway-payment.service';
import type { InboundReceiptFile } from '../../apps/api/src/modules/commerce/payments/application/receipt-ports';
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
import {
  FakeTonPaysTelegram,
  JPEG_BYTES,
  startFakeTelegram,
  telegramLaneWith,
  useClock,
} from './tonpays-telegram-fixture';

/**
 * TonPays Telegram (`TONPAYS_TELEGRAM`) end to end against a real database
 * (`docs/tonpays-telegram-gateway-audit.md`): the container's own services — the Telegram
 * runtime, `PaymentService` and its one settlement path, the route service, the customer's
 * receipt and card commands — and a gateway LANE built over the container's database with
 * the REAL `TonPaysTelegramAdapter`, whose `fetch` is a fake written from the owner's
 * transcription. Nothing leaves the process, and nothing here is real-provider acceptance
 * (`OQ-WP10-01`).
 */

const BOT_A = SEED_IDS.botA1 as BotInstanceId;
const BOT_A2 = SEED_IDS.botA2 as BotInstanceId;
const MARYAM = '910910';
const TELEGRAM_KEY = 'tpt_live_CUSTOM_TELEGRAM_key_never_leak_5a1f';
const WEBSITE_KEY = 'tp_live_WEBSITE_key_never_leak_33c0';

const systemActor = (correlationId: string): ActorContext => ({
  type: 'SYSTEM_JOB',
  id: null,
  label: 'telegram-update:test',
  surface: 'TELEGRAM',
  correlationId: correlationId as CorrelationId,
});

const OPEN_ROUTE: PaymentGatewayConfig = {
  displayName: null,
  instructions: null,
  minAmountMinor: 0n,
  maxAmountMinor: 0n,
  eligibility: {
    activateAfterPayments: 0,
    deactivateAfterPayments: 0,
    activateAfterAccountDays: 0,
  },
  sortOrder: 0,
  topupCashbackPercent: 0,
  allowServicePurchase: true,
  allowWalletTopup: true,
};

describe('TonPays Telegram, through the one settlement path', () => {
  let ctx: TestContext;
  let telegram: Awaited<ReturnType<typeof startFakeTelegram>>;
  let panel: FakeMarzban;
  let products: DrizzleProductRepository;
  let panelId: string;
  let owner: ActorContext;
  let maryam: UserId;
  let fake: FakeTonPaysTelegram;
  let lane: GatewayPaymentService;
  let clock: ReturnType<typeof useClock>;
  let seq = 0;

  beforeAll(async () => {
    telegram = await startFakeTelegram();
    ctx = await createTestContext({
      PANEL_HTTP_ALLOW_LOOPBACK: 'true',
      TELEGRAM_API_BASE_URL: telegram.base,
    });
  }, 120_000);

  afterAll(async () => {
    await ctx?.close();
    await telegram?.close();
  });

  afterEach(async () => {
    clock?.restore();
    await panel?.close();
  });

  beforeEach(async () => {
    await ctx.reset();
    ctx.container.setInstallationTenant(tenantA.tenantId);
    clock = useClock(ctx);
    products = new DrizzleProductRepository(ctx.container.database.db);
    panel = await startFakeMarzban({ host: '127.0.0.2' });
    owner = adminActorFor(
      await createAdmin(ctx.container, tenantA, { username: 'owner-tpt', roleKeys: ['owner'] }),
    );
    const created = await ctx.container.panels.create(tenantA, owner, {
      name: 'Marzban A',
      providerType: 'marzban',
      baseUrl: panel.baseUrl,
      credentials: { username: panel.username, password: panel.password },
      activation: { proxyProtocols: ['vless'], inboundTags: { vless: ['VLESS TCP'] } },
      idempotencyKey: 'panel-tpt-create',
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
    await ctx.container.database.db.execute(
      sql`UPDATE bot_instances SET webhook_url = ${`https://bot.example.com/telegram/webhook/${BOT_A}`}
          WHERE tenant_id = ${tenantA.tenantId}`,
    );
    fake = new FakeTonPaysTelegram();
    telegram.sent.length = 0;
    telegram.files.clear();
    telegram.downloads.length = 0;
    lane = telegramLaneWith(ctx, fake);
  });

  // -------------------------------------------------------------------------------------
  // Fixtures
  // -------------------------------------------------------------------------------------

  const key = () => {
    seq += 1;
    return `tpt-${String(seq)}`;
  };

  async function enable(
    provider: PaymentGatewayProvider = 'TONPAYS_TELEGRAM',
    apiKey: string | null = TELEGRAM_KEY,
  ) {
    await ctx.container.paymentGateways.configure(tenantA, owner, {
      idempotencyKey: key(),
      provider,
      config: OPEN_ROUTE,
    });
    if (apiKey !== null) {
      await ctx.container.paymentGateways.setCredential(tenantA, owner, {
        idempotencyKey: key(),
        provider,
        apiKey,
      });
    }
    await ctx.container.paymentGateways.setStatus(tenantA, owner, {
      idempotencyKey: key(),
      provider,
      status: 'ACTIVE',
    });
  }

  async function product(priceMinor = 250_000n): Promise<ProductId> {
    const row = await products.create(tenantA, {
      id: ctx.container.ids.uuid() as ProductId,
      draft: {
        title: 'پلن تست',
        description: null,
        audience: 'EVERYONE',
        sortOrder: 10,
        panelId: panelId as PanelId,
        categoryId: SEED_IDS.categoryA as ProductCategoryId,
        specification: { durationDays: 30, trafficBytes: 53_687_091_200n, deviceLimit: null },
        price: money(priceMinor, 'IRT'),
        display: EMPTY_PRODUCT_DISPLAY,
      },
      now: ctx.container.clock.now(),
    });
    await products.setStatus(tenantA, row.id, 'INACTIVE', 'ACTIVE', ctx.container.clock.now());
    return row.id;
  }

  let updateSeq = 0;
  const tap = (data: string, bot: BotInstanceId = BOT_A) => {
    updateSeq += 1;
    // The bot's own scope, as its authenticated webhook builds it.
    return ctx.container.botRuntime.handle(
      { tenantId: tenantA.tenantId, botInstanceId: bot },
      systemActor('bot'),
      {
        idempotencyKey: `tpt-update-${String(updateSeq)}`,
        botInstanceId: bot,
        update: {
          update_id: updateSeq,
          callback_query: {
            id: `cbq-${String(updateSeq)}`,
            from: { id: Number(MARYAM), first_name: 'مریم', is_bot: false },
            data,
            message: {
              message_id: updateSeq,
              date: 0,
              chat: { id: Number(MARYAM), type: 'private' },
              from: { id: 999999, is_bot: true, first_name: 'Nexa' },
            },
          },
        },
        telegramUserId: MARYAM,
        from: { id: Number(MARYAM), first_name: 'مریم' },
      },
    );
  };

  async function rows<T>(query: ReturnType<typeof sql>): Promise<T[]> {
    return (await ctx.container.database.db.execute(query)).rows as T[];
  }

  async function draftOrder(priceMinor = 250_000n): Promise<string> {
    const productId = await product(priceMinor);
    await tap(`p:${productId}`);
    const [draft] = await rows<{ id: string }>(
      sql`SELECT id FROM orders WHERE tenant_id = ${tenantA.tenantId} AND customer_id = ${maryam}
          ORDER BY created_at DESC LIMIT 1`,
    );
    if (draft === undefined) throw new Error('no draft');
    await tap(`Z:${draft.id}`);
    return draft.id;
  }

  async function payTelegram(
    orderId: string,
    bot: BotInstanceId = BOT_A,
  ): Promise<PaymentId | null> {
    await tap(`gp:${orderId}.TONPAYS_TELEGRAM`, bot);
    const [payment] = await rows<{ id: string }>(
      sql`SELECT id FROM payments WHERE tenant_id = ${tenantA.tenantId} AND order_id = ${orderId}
          AND method = 'GATEWAY' AND gateway_provider = 'TONPAYS_TELEGRAM'
          ORDER BY created_at DESC LIMIT 1`,
    );
    return (payment?.id as PaymentId | undefined) ?? null;
  }

  const pass = () => lane.runOnce(tenantA);

  async function invoiceOf(paymentId: string) {
    const [row] = await rows<{
      creation_state: string;
      creation_error_code: string | null;
      provider_order_id: string;
      provider_invoice_id: string | null;
      provider_status: string | null;
      card_number: string | null;
      card_seq: number | null;
      bot_instance_id: string | null;
      outcome: string | null;
      next_inquiry_at: string | null;
    }>(sql`SELECT * FROM gateway_invoices WHERE payment_id = ${paymentId}`);
    if (row === undefined) throw new Error('no invoice row');
    return row;
  }

  async function paymentOf(paymentId: string) {
    const [row] = await rows<{
      state: string;
      amount: string;
      expires_at: string;
      provider_review_until: string | null;
      evidence_kind: string | null;
    }>(sql`SELECT * FROM payments WHERE id = ${paymentId}`);
    if (row === undefined) throw new Error('no payment');
    return row;
  }

  /** A created Telegram attempt for a fresh order, and its fake invoice id. */
  async function createdAttempt(priceMinor = 250_000n) {
    await enable();
    const orderId = await draftOrder(priceMinor);
    const paymentId = await payTelegram(orderId);
    if (paymentId === null) throw new Error('no attempt');
    await pass();
    const invoice = await invoiceOf(paymentId);
    if (invoice.provider_invoice_id === null) throw new Error('not created');
    return { orderId, paymentId, invoiceId: invoice.provider_invoice_id };
  }

  const photo = (fileUniqueId: string, overrides: Partial<InboundReceiptFile> = {}) => {
    telegram.files.set(fileUniqueId, JPEG_BYTES);
    return {
      kind: 'PHOTO' as const,
      fileId: fileUniqueId,
      fileUniqueId,
      mimeType: null,
      fileName: null,
      fileSize: BigInt(JPEG_BYTES.byteLength),
      telegramMessageId: 1n,
      caption: null,
      ...overrides,
    };
  };

  const openWindow = (paymentId: string, bot: BotInstanceId = BOT_A) =>
    ctx.container.gatewayReceiptCaptures.openReceiptCapture(tenantA, systemActor(key()), {
      customerId: maryam,
      paymentId,
      botInstanceId: bot,
    });

  const sendPhoto = (file: InboundReceiptFile, bot: BotInstanceId = BOT_A) =>
    ctx.container.gatewayReceiptCaptures.receivePhoto(tenantA, systemActor(key()), {
      customerId: maryam,
      botInstanceId: bot,
      file,
    });

  const askCard = (paymentId: string) =>
    ctx.container.gatewayReceiptCaptures.requestCardChange(tenantA, systemActor(key()), {
      customerId: maryam,
      paymentId,
      botInstanceId: BOT_A,
      idempotencyKey: key(),
    });

  const submissions = (paymentId: string) =>
    rows<{ state: string; error_code: string | null; attempts: number; opened_review: boolean }>(
      sql`SELECT state, error_code, attempts, opened_review FROM gateway_receipt_submissions
          WHERE payment_id = ${paymentId} ORDER BY created_at`,
    );

  const cardChanges = (paymentId: string) =>
    rows<{ state: string; error_code: string | null }>(
      sql`SELECT state, error_code FROM gateway_card_changes WHERE payment_id = ${paymentId}
          ORDER BY requested_at`,
    );

  // =====================================================================================

  describe('creating an attempt', () => {
    it('is a database write while Telegram waits; the worker creates it with the documented request, a REQUIRED buyer_chat_id, its own key and a card', async () => {
      await enable();
      const orderId = await draftOrder();
      const paymentId = await payTelegram(orderId);
      expect(paymentId).not.toBeNull();
      expect(fake.creates).toHaveLength(0);
      const before = await invoiceOf(paymentId!);
      expect(before.creation_state).toBe('CREATING');
      // Bound to the bot the customer tapped in (§5.3, `boundToBot`).
      expect(before.bot_instance_id).toBe(BOT_A);

      await pass();
      expect(fake.creates).toHaveLength(1);
      const [create] = fake.creates;
      expect(create!.url).toBe('https://tonpays.online/api/custom/v1/invoices/telegram/create');
      expect(create!.headers['X-API-Key']).toBe(TELEGRAM_KEY);
      const invoice = await invoiceOf(paymentId!);
      expect(JSON.parse(create!.body)).toEqual({
        amount: 250000,
        order_id: invoice.provider_order_id,
        buyer_chat_id: Number(MARYAM),
        callback_url: `https://bot.example.com/payments/webhook/tonpays_telegram/${String(tenantA.tenantId)}`,
      });
      expect(invoice.provider_order_id).toMatch(/^NT[0-9A-Z]{18}$/u);
      expect(invoice.creation_state).toBe('CREATED');
      expect(invoice.creation_error_code).toBeNull();
      expect(invoice.card_seq).toBe(1);
      expect(invoice.card_number).toBe(fake.invoices.get(invoice.provider_invoice_id!)!.cards[0]);
      const history = await rows<{ seq: number; source: string }>(
        sql`SELECT seq, source FROM gateway_invoice_cards WHERE payment_id = ${paymentId}`,
      );
      expect(history).toEqual([{ seq: 1, source: 'CREATE' }]);
    });

    it('TPTG-12: a created card invoice is the open attempt handed back; one created without a card is not', async () => {
      await enable();
      const orderId = await draftOrder();
      const first = await payTelegram(orderId);
      await pass();
      expect(await payTelegram(orderId)).toBe(first);
      expect(fake.creates).toHaveLength(1);

      // Without a card it cannot be paid from Telegram: noted, never handed back.
      const other = await draftOrder();
      fake.createMode = 'NO_CARD';
      const noCard = await payTelegram(other);
      await pass();
      expect((await invoiceOf(noCard!)).creation_error_code).toBe('nexa.no_payment_card');
      fake.createMode = 'OK';
      const retry = await payTelegram(other);
      expect(retry).not.toBe(noCard);
    });

    it('TPTG-03: a create whose send was stamped and never answered is CREATE_UNKNOWN and never re-sent; DUPLICATE_ORDER_ID is CREATE_UNKNOWN too', async () => {
      await enable();
      const orderId = await draftOrder();
      const paymentId = await payTelegram(orderId);
      await ctx.container.database.db.execute(
        sql`UPDATE gateway_invoices SET creation_sent_at = now() WHERE payment_id = ${paymentId}`,
      );
      await pass();
      expect(fake.creates).toHaveLength(0);
      expect((await invoiceOf(paymentId!)).creation_state).toBe('CREATE_UNKNOWN');

      const other = await draftOrder();
      fake.createMode = { code: 'DUPLICATE_ORDER_ID', status: 409 };
      const duplicate = await payTelegram(other);
      await pass();
      await pass();
      expect(fake.creates).toHaveLength(1);
      expect((await invoiceOf(duplicate!)).creation_state).toBe('CREATE_UNKNOWN');
      expect((await paymentOf(duplicate!)).state).toBe('PENDING');
    });

    it('TPTG-15: WRONG_API_KEY_KIND is configuration — FAILED without telling the customer it failed, and the condition opens for TONPAYS_TELEGRAM', async () => {
      await enable();
      const orderId = await draftOrder();
      fake.createMode = { code: 'WRONG_API_KEY_KIND', status: 403 };
      const paymentId = await payTelegram(orderId);
      await pass();
      expect((await paymentOf(paymentId!)).state).toBe('FAILED');
      expect(
        await rows(sql`SELECT kind FROM customer_notifications WHERE subject_id = ${paymentId}`),
      ).toEqual([]);
      const conditions = await rows<{ code: string; dedupe_key: string }>(
        sql`SELECT code, dedupe_key FROM operational_events WHERE code = 'payments.gateway_misconfigured'`,
      );
      expect(conditions).toEqual([
        {
          code: 'payments.gateway_misconfigured',
          dedupe_key: 'payments.gateway_misconfigured:TONPAYS_TELEGRAM',
        },
      ]);
    });

    it('TPTG-18: refused before any row when the customer’s Telegram id is not a safe integer, or the request comes from no bot', async () => {
      await enable();
      const orderId = await draftOrder();
      await ctx.container.orders.confirm(tenantA, systemActor(key()), {
        idempotencyKey: key(),
        customerId: maryam,
        orderId,
      });
      await ctx.container.database.db.execute(
        sql`UPDATE customers SET telegram_user_id = '99999999999999999999' WHERE id = ${maryam}`,
      );
      const attempt = ctx.container.payments.requestGatewayPayment(
        { tenantId: tenantA.tenantId, botInstanceId: BOT_A },
        systemActor(key()),
        maryam,
        { idempotencyKey: key(), orderId, provider: 'TONPAYS_TELEGRAM' },
      );
      await expect(attempt).rejects.toSatisfy(
        (error: unknown) =>
          isNexaError(error) && error.code === 'commerce.payment_method_unavailable',
      );
      await ctx.container.database.db.execute(
        sql`UPDATE customers SET telegram_user_id = ${MARYAM} WHERE id = ${maryam}`,
      );
      const noBot = ctx.container.payments.requestGatewayPayment(
        tenantA,
        systemActor(key()),
        maryam,
        {
          idempotencyKey: key(),
          orderId,
          provider: 'TONPAYS_TELEGRAM',
        },
      );
      await expect(noBot).rejects.toSatisfy(
        (error: unknown) =>
          isNexaError(error) && error.code === 'commerce.payment_method_unavailable',
      );
      expect(
        await rows(sql`SELECT id FROM payments WHERE order_id = ${orderId} AND method = 'GATEWAY'`),
      ).toEqual([]);
    });
  });

  describe('credentials and coexistence', () => {
    it('TPTG-14: the Telegram route cannot be enabled with only the website key stored, and never reads it', async () => {
      await enable('TONPAYS', WEBSITE_KEY);
      await ctx.container.paymentGateways.configure(tenantA, owner, {
        idempotencyKey: key(),
        provider: 'TONPAYS_TELEGRAM',
        config: OPEN_ROUTE,
      });
      await expect(
        ctx.container.paymentGateways.setStatus(tenantA, owner, {
          idempotencyKey: key(),
          provider: 'TONPAYS_TELEGRAM',
          status: 'ACTIVE',
        }),
      ).rejects.toSatisfy(isNexaError);
      await ctx.container.paymentGateways.setCredential(tenantA, owner, {
        idempotencyKey: key(),
        provider: 'TONPAYS_TELEGRAM',
        apiKey: TELEGRAM_KEY,
      });
      await ctx.container.paymentGateways.setStatus(tenantA, owner, {
        idempotencyKey: key(),
        provider: 'TONPAYS_TELEGRAM',
        status: 'ACTIVE',
      });
      const orderId = await draftOrder();
      await payTelegram(orderId);
      await pass();
      expect(fake.creates[0]!.headers['X-API-Key']).toBe(TELEGRAM_KEY);
      // Both routes ACTIVE at once, each with its own credential row.
      const credentials = await rows<{ provider: string }>(
        sql`SELECT provider FROM payment_gateway_credentials WHERE tenant_id = ${tenantA.tenantId} ORDER BY provider`,
      );
      expect(credentials.map((row) => row.provider)).toEqual(['TONPAYS', 'TONPAYS_TELEGRAM']);
    });

    it('TPTG-16: a webhook to /tonpays/ naming a Telegram order id is IGNORED_UNKNOWN, and to /tonpays_telegram/ it is a hint', async () => {
      const { paymentId, invoiceId } = await createdAttempt();
      const invoice = await invoiceOf(paymentId);
      const body = {
        invoice_id: invoiceId,
        order_id: invoice.provider_order_id,
        status: 'completed',
        paid: true,
        delivery_id: 'd-1',
      };
      expect(await lane.receiveWebhook(String(tenantA.tenantId), 'TONPAYS', body, 'd-1')).toBe(
        'IGNORED_UNKNOWN',
      );
      expect(
        await lane.receiveWebhook(String(tenantA.tenantId), 'TONPAYS_TELEGRAM', body, 'd-1'),
      ).toBe('SCHEDULED');
      // A hint only: nothing settles until the inquiry says so.
      expect((await paymentOf(paymentId)).state).toBe('PENDING');
    });
  });

  describe('the money', () => {
    it('TPTG-01/11: a receipt answer with paid:true settles nothing; only the inquiry’s completed + paid === true does, at the payment’s own amount whatever final_amount says', async () => {
      const { orderId, paymentId, invoiceId } = await createdAttempt();
      expect(await openWindow(paymentId)).not.toBeNull();
      expect(await sendPhoto(photo('receipt-1'))).toBe('QUEUED');
      await pass();
      // The upload answer said paid: true and receipt_received: true — metadata only.
      expect((await paymentOf(paymentId)).state).toBe('PENDING');
      expect(fake.invoices.get(invoiceId)!.finalAmount).not.toBe(250000);

      fake.set(invoiceId, 'completed', true);
      clock.shift(6 * 60_000);
      await pass();
      const payment = await paymentOf(paymentId);
      expect(payment.state).toBe('CONFIRMED');
      expect(payment.evidence_kind).toBe('GATEWAY_INQUIRY');
      expect(String(payment.amount)).toBe('250000');
      const [order] = await rows<{ state: string; total_amount: string }>(
        sql`SELECT state, total_amount FROM orders WHERE id = ${orderId}`,
      );
      expect(order?.state).toBe('PAID');
      expect(String(order?.total_amount)).toBe('250000');
    });
  });

  /*
   * Owner decision of the final review: an approval whose echoed `request_amount` is not the amount
   * Nexa sent is held for an operator. It settles nothing, delivers nothing, credits nothing and
   * refunds nothing. `final_amount`, TonPays' own figure, is never compared.
   */
  describe('an approval for another amount', () => {
    async function nothingMoved(paymentId: string) {
      const [moved] = await rows<Record<string, number>>(sql`SELECT
        (SELECT count(*)::int FROM services WHERE tenant_id = ${tenantA.tenantId}) AS services,
        (SELECT count(*)::int FROM provisioning_operations WHERE tenant_id = ${tenantA.tenantId})
          AS operations,
        (SELECT count(*)::int FROM wallet_entries WHERE tenant_id = ${tenantA.tenantId}) AS wallet,
        (SELECT count(*)::int FROM gateway_provider_requests
          WHERE payment_id = ${paymentId} AND kind = 'REFUND')
          AS refunds`);
      expect(moved).toEqual({ services: 0, operations: 0, wallet: 0, refunds: 0 });
      expect(fake.refunds).toHaveLength(0);
    }
    const holds = (paymentId: string) =>
      rows<{ after: Record<string, unknown> }>(
        sql`SELECT after FROM audit_logs
             WHERE action = 'payment.lose_track' AND entity_id = ${paymentId}`,
      );

    it.each([
      ['less than', 249_999, '249999'],
      ['more than', 2_500_000, '2500000'],
      ['nothing readable as', 'not-a-number', null],
    ] as const)(
      'holds a purchase once when TonPays approves %s the invoiced amount',
      async (_case, answered, recorded) => {
        const { orderId, paymentId, invoiceId } = await createdAttempt();
        fake.invoices.get(invoiceId)!.requestAmount = answered;
        fake.set(invoiceId, 'completed', true);
        for (let i = 0; i < 3; i += 1) {
          clock.shift(6 * 60_000);
          await Promise.all([pass(), pass()]);
        }
        expect((await paymentOf(paymentId)).state).toBe('UNKNOWN');
        const [order] = await rows<{ state: string }>(
          sql`SELECT state FROM orders WHERE id = ${orderId}`,
        );
        expect(order?.state).toBe('AWAITING_PAYMENT');
        await nothingMoved(paymentId);
        expect(await holds(paymentId)).toEqual([
          {
            after: {
              state: 'UNKNOWN',
              gatewayProvider: 'TONPAYS_TELEGRAM',
              reason: 'PROVIDER_AMOUNT_MISMATCH',
              providerStatus: 'completed',
              sentAmount: '250000',
              providerRequestAmount: recorded,
            },
          },
        ]);
        expect(
          await rows(sql`SELECT resolved_at FROM operational_events
             WHERE dedupe_key = ${`payments.gateway_review_unresolved:${paymentId}`}`),
        ).toEqual([{ resolved_at: null }]);
      },
    );

    it('holds a top-up too, and credits no wallet', async () => {
      await enable();
      const { payment } = await ctx.container.payments.requestGatewayTopup(
        { tenantId: tenantA.tenantId, botInstanceId: BOT_A },
        systemActor(key()),
        maryam,
        { idempotencyKey: key(), amount: money(300_000n, 'IRT'), provider: 'TONPAYS_TELEGRAM' },
      );
      await pass();
      const invoiceId = (await invoiceOf(payment.id)).provider_invoice_id!;
      fake.invoices.get(invoiceId)!.requestAmount = 30_000;
      fake.set(invoiceId, 'completed', true);
      clock.shift(6 * 60_000);
      await pass();
      expect((await paymentOf(payment.id)).state).toBe('UNKNOWN');
      await nothingMoved(payment.id);
    });

    it('records one that arrives after the attempt closed, and no late decision can spend it', async () => {
      const { orderId, paymentId, invoiceId } = await createdAttempt();
      fake.invoices.get(invoiceId)!.requestAmount = 100_000;
      fake.set(invoiceId, 'completed', true);
      await ctx.container.database.db.execute(
        sql`UPDATE payments SET expires_at = now() - interval '1 second' WHERE id = ${paymentId}`,
      );
      await ctx.container.database.db.execute(
        sql`UPDATE orders SET expires_at = now() - interval '1 second' WHERE id = ${orderId}`,
      );
      await ctx.container.paymentExpirySweep.runOnce(tenantA);
      expect((await paymentOf(paymentId)).state).toBe('EXPIRED');
      clock.shift(80 * 60_000);
      await pass();
      clock.shift(6 * 60_000);
      await pass();
      expect((await paymentOf(paymentId)).state).toBe('EXPIRED');
      expect((await invoiceOf(paymentId)).outcome).toBe('LATE_COMPLETION');
      for (const choice of ['WALLET', 'DELIVER'] as const) {
        await expect(
          ctx.container.payments.decideLateCompletion(tenantA, owner, paymentId, {
            choice,
            idempotencyKey: key(),
          }),
        ).rejects.toMatchObject({ kind: 'CONFLICT' });
      }
      await nothingMoved(paymentId);
    });
  });

  describe('the money, on a top-up', () => {
    /*
     * An order settles against its own total, so a provider figure that reached the payment
     * would move nothing visible there. A top-up CREDITS the payment's amount, which makes
     * TonPays' `final_amount` — the payable plus its own adjustment — observable.
     */
    it('TPTG-11: a top-up credits the payment’s own amount, never final_amount', async () => {
      await enable();
      const attempt = await ctx.container.payments.requestGatewayTopup(
        { tenantId: tenantA.tenantId, botInstanceId: BOT_A },
        systemActor(key()),
        maryam,
        { idempotencyKey: key(), amount: money(300_000n, 'IRT'), provider: 'TONPAYS_TELEGRAM' },
      );
      await pass();
      const invoice = await invoiceOf(attempt.payment.id);
      if (invoice.provider_invoice_id === null) throw new Error('not created');
      fake.set(invoice.provider_invoice_id, 'completed', true);
      clock.shift(6 * 60_000);
      await pass();
      expect((await paymentOf(attempt.payment.id)).state).toBe('CONFIRMED');
      const [recorded] = await rows<{ final_amount: string | null }>(
        sql`SELECT final_amount::text AS final_amount FROM gateway_invoices WHERE payment_id = ${attempt.payment.id}`,
      );
      expect(recorded?.final_amount).not.toBe('300000');
      const credited = await rows<{ amount: string }>(
        sql`SELECT amount::text AS amount FROM wallet_entries
             WHERE customer_id = ${maryam} AND amount > 0 ORDER BY created_at`,
      );
      expect(credited.map((row) => row.amount)).toEqual(['300000']);
    });
  });

  /*
   * R8 A1: the owner's screenshots, reproduced. Nexa's customer fee is 10%, so a 470,000
   * purchase sends TonPays 517,000 (`sent_amount`, the payable) and TonPays answers with its
   * OWN exact figure, 569,574 (`final_amount`: its markup and a unique tail on top of the
   * payable). A 20,000 top-up sends 22,000 and TonPays asks 25,099. The customer is told to
   * transfer TonPays' figure — in rial — because TonPays approves automatically only on it;
   * what settles, what the wallet is credited and what a refund would return is the
   * principal, never the payable and never TonPays' figure.
   */
  describe('R8 A1: the screenshot figures', () => {
    async function withFee(basisPoints: number) {
      await ctx.container.paymentGateways.configure(tenantA, owner, {
        idempotencyKey: key(),
        provider: 'TONPAYS_TELEGRAM',
        config: { ...OPEN_ROUTE, customerFeeBasisPoints: basisPoints },
      });
      await enable();
    }

    const lastScreen = () => {
      const body = telegram.sent.at(-1);
      return {
        text: String(body?.['text'] ?? ''),
        markup: JSON.stringify(body?.['reply_markup'] ?? {}),
      };
    };

    it('purchase: 470,000 + 47,000 = 517,000 sent, TonPays asks 569,574; shown as 5,695,740 rial; the order settles 470,000 and no credit exceeds it', async () => {
      fake.createFinalAmount = (requested) => (requested === 517_000 ? 569_574 : requested + 37);
      await withFee(1000);
      const orderId = await draftOrder(470_000n);
      const paymentId = await payTelegram(orderId);
      if (paymentId === null) throw new Error('no attempt');
      await pass();
      expect(JSON.parse(fake.creates.at(-1)!.body)).toMatchObject({ amount: 517_000 });
      const [recorded] = await rows<{
        sent: string;
        final: string;
        amount: string;
        fee: string;
        payable: string;
      }>(
        sql`SELECT i.sent_amount::text AS sent, i.final_amount::text AS final, p.amount::text AS amount,
                   p.customer_fee_amount::text AS fee, p.payable_amount::text AS payable
              FROM gateway_invoices i JOIN payments p ON p.id = i.payment_id
             WHERE i.payment_id = ${paymentId}`,
      );
      expect(recorded).toEqual({
        sent: '517000',
        final: '569574',
        amount: '470000',
        fee: '47000',
        payable: '517000',
      });

      // The screen: TonPays' figure in rial, copied as bare rial digits; no fee breakdown.
      await tap(`gc:${paymentId}`);
      const screen = lastScreen();
      expect(screen.text).toContain('<b>۵٬۶۹۵٬۷۴۰ ریال</b>');
      expect(screen.text).toContain('(معادل ۵۶۹٬۵۷۴ تومان)');
      expect(screen.text).not.toContain('کارمزد');
      expect(screen.markup).toContain('"copy_text":{"text":"5695740"}');

      const created = await invoiceOf(paymentId);
      if (created.provider_invoice_id === null) throw new Error('not created');
      fake.set(created.provider_invoice_id, 'completed', true);
      clock.shift(6 * 60_000);
      await pass();
      expect((await paymentOf(paymentId)).state).toBe('CONFIRMED');
      const [order] = await rows<{ state: string; total_amount: string }>(
        sql`SELECT state, total_amount::text AS total_amount FROM orders WHERE id = ${orderId}`,
      );
      expect(order).toEqual({ state: 'PAID', total_amount: '470000' });
      const credits = await rows<{ amount: string }>(
        sql`SELECT amount::text AS amount FROM wallet_entries
             WHERE customer_id = ${maryam} AND direction = 'CREDIT'`,
      );
      for (const credit of credits) expect(BigInt(credit.amount)).toBeLessThanOrEqual(470_000n);
    });

    it('top-up: 20,000 + 2,000 = 22,000 sent, TonPays asks 25,099; shown as 250,990 rial; the wallet is credited 20,000 exactly', async () => {
      fake.createFinalAmount = (requested) => (requested === 22_000 ? 25_099 : requested + 37);
      await withFee(1000);
      const attempt = await ctx.container.payments.requestGatewayTopup(
        { tenantId: tenantA.tenantId, botInstanceId: BOT_A },
        systemActor(key()),
        maryam,
        { idempotencyKey: key(), amount: money(20_000n, 'IRT'), provider: 'TONPAYS_TELEGRAM' },
      );
      await pass();
      const invoice = await invoiceOf(attempt.payment.id);
      if (invoice.provider_invoice_id === null) throw new Error('not created');
      expect(JSON.parse(fake.creates.at(-1)!.body)).toMatchObject({ amount: 22_000 });
      const [recorded] = await rows<{ sent: string; final: string }>(
        sql`SELECT sent_amount::text AS sent, final_amount::text AS final FROM gateway_invoices
             WHERE payment_id = ${attempt.payment.id}`,
      );
      expect(recorded).toEqual({ sent: '22000', final: '25099' });

      await tap(`gc:${attempt.payment.id}`);
      const screen = lastScreen();
      expect(screen.text).toContain('<b>۲۵۰٬۹۹۰ ریال</b>');
      expect(screen.text).toContain('(معادل ۲۵٬۰۹۹ تومان)');
      expect(screen.text).not.toContain('فاکتور داخلی');
      expect(screen.markup).toContain('"copy_text":{"text":"250990"}');

      fake.set(invoice.provider_invoice_id, 'completed', true);
      clock.shift(6 * 60_000);
      await pass();
      expect((await paymentOf(attempt.payment.id)).state).toBe('CONFIRMED');
      const credited = await rows<{ amount: string; reason: string }>(
        sql`SELECT amount::text AS amount, reason FROM wallet_entries
             WHERE customer_id = ${maryam} AND direction = 'CREDIT' ORDER BY created_at`,
      );
      // The principal, once: never the 22,000 payable and never TonPays' 25,099.
      expect(credited).toEqual([{ amount: '20000', reason: 'TOPUP_GATEWAY' }]);
    });
  });

  describe('the card', () => {
    it('applies a new card: appended to the history, made current, the provider’s cooldown copied', async () => {
      const { paymentId } = await createdAttempt();
      clock.shift(61_000);
      expect(await askCard(paymentId)).toBe(true);
      await pass();
      expect(fake.changes).toHaveLength(1);
      expect(fake.changes[0]!.url).toMatch(/\/api\/custom\/v1\/invoices\/TPT-\d+\/change-card$/u);
      const invoice = await invoiceOf(paymentId);
      expect(invoice.card_seq).toBe(2);
      expect(await cardChanges(paymentId)).toEqual([{ state: 'APPLIED', error_code: null }]);
      const history = await rows<{ seq: number; source: string }>(
        sql`SELECT seq, source FROM gateway_invoice_cards WHERE payment_id = ${paymentId} ORDER BY seq`,
      );
      expect(history).toEqual([
        { seq: 1, source: 'CREATE' },
        { seq: 2, source: 'CHANGE_CARD' },
      ]);
    });

    it('R6 item 2: a card change that names a new exact amount stores it; one that names none leaves the recorded figure', async () => {
      const { paymentId } = await createdAttempt();
      const before = (await invoiceOf(paymentId)) as unknown as { final_amount: string | null };
      clock.shift(61_000);
      fake.changeFinalAmount = 300_091;
      expect(await askCard(paymentId)).toBe(true);
      await pass();
      const after = await rows<{ final_amount: string | null }>(
        sql`SELECT final_amount::text AS final_amount FROM gateway_invoices WHERE payment_id = ${paymentId}`,
      );
      expect(after[0]?.final_amount).toBe('300091');
      expect(before.final_amount).not.toBe('300091');
    });

    it('FIX10 BUG-1: a card change whose processing throws keeps its lease as its back-off, and the request after it is applied in the same pass', async () => {
      const first = await createdAttempt();
      const second = await createdAttempt(300_000n);
      clock.shift(61_000);
      expect(await askCard(first.paymentId)).toBe(true);
      expect(await askCard(second.paymentId)).toBe(true);
      // Nothing else due, so the card lane is what this pass is about.
      await ctx.container.database.db.execute(
        sql`UPDATE gateway_invoices SET next_inquiry_at = NULL WHERE tenant_id = ${tenantA.tenantId}`,
      );
      const poisoned = telegramLaneWith(ctx, fake, {
        invoices: (real) => {
          const read = real.findByPayment.bind(real);
          real.findByPayment = (scope, paymentId, tx) =>
            paymentId === first.paymentId
              ? Promise.reject(new Error('read failed'))
              : read(scope, paymentId, tx);
          return real;
        },
      });
      const report = await poisoned.runOnce(tenantA);
      expect(report.rowFailures).toBe(1);
      expect(report.cardChanges).toBe(1);
      expect(await cardChanges(second.paymentId)).toEqual([{ state: 'APPLIED', error_code: null }]);
      // Nothing decided about the one that threw: still requested, never sent, still leased.
      const [held] = await rows<{
        state: string;
        sent_at: string | null;
        claimed_until: string | null;
      }>(
        sql`SELECT state, sent_at, claimed_until FROM gateway_card_changes WHERE payment_id = ${first.paymentId}`,
      );
      expect(held).toMatchObject({ state: 'REQUESTED', sent_at: null });
      expect(held?.claimed_until).not.toBeNull();
      expect(fake.changes).toHaveLength(1);
    });

    it('TPTG-20: refused locally while one is in flight, during the cooldown, and once exhausted', async () => {
      const { paymentId } = await createdAttempt();
      // The local sixty seconds from the card shown.
      expect(await askCard(paymentId)).toBe(false);
      clock.shift(61_000);
      expect(await askCard(paymentId)).toBe(true);
      expect(await askCard(paymentId)).toBe(false);
      expect(await cardChanges(paymentId)).toHaveLength(1);
      await pass();
      // The provider's own cooldown (60 s) now runs from the new card.
      expect(await askCard(paymentId)).toBe(false);
      clock.shift(130_000);
      await ctx.container.database.db.execute(
        sql`UPDATE gateway_invoices SET card_change_exhausted = true WHERE payment_id = ${paymentId}`,
      );
      expect(await askCard(paymentId)).toBe(false);
      expect(await cardChanges(paymentId)).toHaveLength(1);
    });

    it('R8 A2: «🔄 تعویض کارت» pressed inside the first minute answers the seconds left and asks for nothing; after it, the change is requested', async () => {
      const { paymentId } = await createdAttempt();
      const before = telegram.requests.length;
      await tap(`gk:${paymentId}`);
      const answers = telegram.requests
        .slice(before)
        .filter((one) => one.url.includes('/answerCallbackQuery'));
      expect(answers.map((one) => one.raw).join('\n')).toMatch(/ثانیه دیگر دوباره امتحان کنید/u);
      expect(await cardChanges(paymentId)).toEqual([]);
      clock.shift(61_000);
      await tap(`gk:${paymentId}`);
      expect(await cardChanges(paymentId)).toEqual([{ state: 'REQUESTED', error_code: null }]);
    });

    it('R8 A2 (R5C-1): the tap honours the owner’s card-switch limits under the payment’s lock — zero switches, the distinct-card cap, the owner’s cooldown', async () => {
      const setLimit = async (settingKey: string, value: number): Promise<void> => {
        await ctx.container.database.db.execute(sql`
          INSERT INTO setting_values (id, tenant_id, setting_key, value, version, updated_at)
          VALUES (${ctx.container.ids.uuid()}, ${tenantA.tenantId}, ${settingKey}, ${String(value)}::jsonb, 1, now())
          ON CONFLICT (tenant_id, setting_key) DO UPDATE SET value = EXCLUDED.value`);
      };
      // `clock.shift` sets the offset from real time; it does not add to it.
      // Zero: never, whatever TonPays allows.
      await setLimit('payments.card_switch_limit', 0);
      const off = await createdAttempt();
      clock.shift(61_000);
      expect(await askCard(off.paymentId)).toBe(false);
      expect(await cardChanges(off.paymentId)).toEqual([]);

      // The defaults (two switches, two distinct cards): one change shows the second card, and
      // TonPays — not Nexa — picks the next one, so a third card is never asked for.
      await setLimit('payments.card_switch_limit', 2);
      const capped = await createdAttempt(300_000n);
      clock.shift(122_000);
      expect(await askCard(capped.paymentId)).toBe(true);
      await pass();
      clock.shift(260_000);
      expect(await askCard(capped.paymentId)).toBe(false);
      expect(await cardChanges(capped.paymentId)).toEqual([{ state: 'APPLIED', error_code: null }]);

      // The owner's cooldown runs from the last change, beyond TonPays' own sixty seconds.
      await setLimit('payments.card_switch_max_distinct_cards', 5);
      await setLimit('payments.card_switch_cooldown_seconds', 600);
      expect(await askCard(capped.paymentId)).toBe(false);
      clock.shift(730_000);
      expect(await askCard(capped.paymentId)).toBe(true);
    });

    it('TPTG-04: a change whose send was stamped and never answered is UNKNOWN, never re-sent, and the current card is hidden', async () => {
      const { paymentId } = await createdAttempt();
      clock.shift(61_000);
      expect(await askCard(paymentId)).toBe(true);
      await ctx.container.database.db.execute(
        sql`UPDATE gateway_card_changes SET state = 'SENT', sent_at = now() WHERE payment_id = ${paymentId}`,
      );
      await pass();
      await pass();
      expect(fake.changes).toHaveLength(0);
      expect(await cardChanges(paymentId)).toEqual([
        { state: 'UNKNOWN', error_code: 'nexa.send_interrupted' },
      ]);
      const invoice = await invoiceOf(paymentId);
      expect(invoice.card_number).toBeNull();
      expect(invoice.card_seq).toBeNull();
      // The history keeps every card the customer was shown.
      expect(
        await rows(sql`SELECT seq FROM gateway_invoice_cards WHERE payment_id = ${paymentId}`),
      ).toHaveLength(1);
    });

    it('TPTG-04/06: a 5xx carrying RATE_LIMIT_EXCEEDED is UNKNOWN (card hidden); a 4xx rate limit changes nothing', async () => {
      const { paymentId } = await createdAttempt();
      clock.shift(61_000);
      fake.changeMode = { code: 'RATE_LIMIT_EXCEEDED', status: 429 };
      expect(await askCard(paymentId)).toBe(true);
      await pass();
      expect((await invoiceOf(paymentId)).card_seq).toBe(1);
      fake.changeMode = 'SERVER_ERROR';
      expect(await askCard(paymentId)).toBe(true);
      await pass();
      expect(await cardChanges(paymentId)).toEqual([
        { state: 'RATE_LIMITED', error_code: 'RATE_LIMIT_EXCEEDED' },
        { state: 'UNKNOWN', error_code: 'http.503' },
      ]);
      expect((await invoiceOf(paymentId)).card_seq).toBeNull();
    });
  });

  describe('the receipt', () => {
    it('TPTG-08: a provider receipt never writes payment_receipts, never reaches the review queue, and never exempts the payment from expiry', async () => {
      const { paymentId } = await createdAttempt();
      fake.receiptMode = 'NO_SIGNAL';
      expect(await openWindow(paymentId)).not.toBeNull();
      expect(await sendPhoto(photo('receipt-ns'))).toBe('QUEUED');
      await pass();
      expect(await submissions(paymentId)).toEqual([
        { state: 'ACCEPTED', error_code: null, attempts: 1, opened_review: false },
      ]);
      expect(
        await rows(sql`SELECT id FROM payment_receipts WHERE payment_id = ${paymentId}`),
      ).toEqual([]);
      const { expires_at } = await paymentOf(paymentId);
      clock.at(new Date(new Date(expires_at).getTime() + 1));
      await ctx.container.paymentExpirySweep.runOnce(tenantA);
      expect((await paymentOf(paymentId)).state).toBe('EXPIRED');
    });

    it('sends the photo as multipart `file`, downloaded with the bot’s token and bounded, and records an acknowledgement as the review', async () => {
      const { paymentId } = await createdAttempt();
      await openWindow(paymentId);
      expect(await sendPhoto(photo('receipt-ack'))).toBe('QUEUED');
      // Nothing is downloaded or uploaded while Telegram waits.
      expect(telegram.downloads).toEqual([]);
      expect(fake.receipts).toHaveLength(0);
      await pass();
      expect(telegram.downloads).toEqual(['receipt-ack']);
      expect(fake.receipts).toHaveLength(1);
      expect(fake.receipts[0]!.headers['content-type']).toMatch(/^multipart\/form-data/u);
      expect(fake.receipts[0]!.body).toContain('name="file"');
      const [submission] = await submissions(paymentId);
      expect(submission).toMatchObject({ state: 'ACCEPTED', opened_review: true });
      expect((await paymentOf(paymentId)).provider_review_until).not.toBeNull();
    });

    it('TPTG-05: an upload whose send was stamped and never answered is UNKNOWN and never re-uploaded; the same photo is never queued twice', async () => {
      const { paymentId } = await createdAttempt();
      await openWindow(paymentId);
      const file = photo('receipt-5');
      expect(await sendPhoto(file)).toBe('QUEUED');
      await ctx.container.database.db.execute(
        sql`UPDATE gateway_receipt_submissions SET state = 'SENDING', sent_at = now() WHERE payment_id = ${paymentId}`,
      );
      await pass();
      expect(fake.receipts).toHaveLength(0);
      expect(await submissions(paymentId)).toEqual([
        {
          state: 'UNKNOWN',
          error_code: 'nexa.send_interrupted',
          attempts: 0,
          opened_review: false,
        },
      ]);
      // While the lost upload is unresolved, no new window opens.
      expect(await openWindow(paymentId)).toBeNull();
      // An inquiry that answers `pending` resolves it for display; a DIFFERENT photo may go.
      clock.shift(6 * 60_000);
      await pass();
      expect(await openWindow(paymentId)).not.toBeNull();
      // The same photo again is never queued: its submission has ended, so the customer is
      // asked for another (Codex review of #136) rather than told it is on its way.
      expect(await sendPhoto(file)).toBe('ALREADY_SENT');
      expect(await sendPhoto(photo('receipt-5b'))).toBe('QUEUED');
    });

    it('TPTG-06: only a 4xx RATE_LIMIT_EXCEEDED re-queues (bounded, then ABANDONED); a 5xx carrying it is UNKNOWN', async () => {
      const { paymentId } = await createdAttempt();
      fake.receiptMode = { code: 'RATE_LIMIT_EXCEEDED', status: 429 };
      await openWindow(paymentId);
      await sendPhoto(photo('receipt-6'));
      await pass();
      expect((await submissions(paymentId))[0]).toMatchObject({ state: 'QUEUED', attempts: 1 });
      for (let attempt = 0; attempt < 3; attempt += 1) {
        clock.shift((attempt + 1) * 61_000);
        await pass();
      }
      expect(fake.receipts).toHaveLength(3);
      expect((await submissions(paymentId))[0]).toMatchObject({
        state: 'ABANDONED',
        error_code: 'RATE_LIMIT_EXCEEDED',
      });

      const other = await createdAttempt();
      fake.receiptMode = 'SERVER_ERROR';
      await openWindow(other.paymentId);
      await sendPhoto(photo('receipt-6b'));
      clock.shift(10 * 61_000);
      await pass();
      expect((await submissions(other.paymentId))[0]).toMatchObject({
        state: 'UNKNOWN',
        error_code: 'http.500',
      });
    });

    it('TPTG-07: a window in bot A never takes a photo sent to bot B', async () => {
      const { paymentId } = await createdAttempt();
      await openWindow(paymentId);
      expect(await sendPhoto(photo('receipt-7'), BOT_A2)).toBe('NO_WINDOW');
      expect(await submissions(paymentId)).toEqual([]);
      // Nor can the window be opened for this attempt from another bot.
      expect(await openWindow(paymentId, BOT_A2)).toBeNull();
    });

    it('TPTG-19 (service): another customer can neither open a receipt window nor ask for a card on this attempt', async () => {
      const { paymentId } = await createdAttempt();
      clock.shift(61_000);
      const other = (
        await ctx.container.customers.resolveFromUpdate(tenantA, systemActor('resolve-o'), {
          intake: 'INTERNAL',
          idempotencyKey: 'resolve-o',
          telegramUserId: '910999',
          from: { id: 910999, first_name: 'دیگری' },
          botInstanceId: BOT_A,
        })
      ).customer.id;
      expect(
        await ctx.container.gatewayReceiptCaptures.openReceiptCapture(tenantA, systemActor(key()), {
          customerId: other,
          paymentId,
          botInstanceId: BOT_A,
        }),
      ).toBeNull();
      expect(
        await ctx.container.gatewayReceiptCaptures.requestCardChange(tenantA, systemActor(key()), {
          customerId: other,
          paymentId,
          botInstanceId: BOT_A,
          idempotencyKey: key(),
        }),
      ).toBe(false);
      expect(await cardChanges(paymentId)).toEqual([]);
      const [windows] = await rows<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM gateway_receipt_captures WHERE payment_id = ${paymentId}`,
      );
      expect(windows?.n).toBe(0);
    });

    it('TPTG-09: a non-image document, or a photo declared over 10 MB, is refused before any row; an image document of the four documented types is taken', async () => {
      const { paymentId } = await createdAttempt();
      await openWindow(paymentId);
      // Round 6: not a video, a PDF or a type the provider does not list.
      for (const [index, mimeType] of ['application/pdf', 'video/mp4', 'image/bmp'].entries()) {
        expect(await sendPhoto(photo(`doc-${String(index)}`, { kind: 'DOCUMENT', mimeType }))).toBe(
          'PHOTO_ONLY',
        );
      }
      expect(
        await sendPhoto(
          photo('big-1', { fileSize: BigInt(TONPAYS_TELEGRAM_RECEIPT_MAX_BYTES) + 1n }),
        ),
      ).toBe('TOO_LARGE');
      expect(await sendPhoto(photo('big-2', { fileSize: 10_000_001n }))).toBe('TOO_LARGE');
      expect(await submissions(paymentId)).toEqual([]);
      // The window stays open for the photo the customer sends next — one declared at
      // exactly 10,000,000 bytes, which the old 5 MB bound refused.
      expect(await sendPhoto(photo('ok-1', { fileSize: 10_000_000n }))).toBe('QUEUED');
    });

    it('Round 6: a WebP or GIF sent as a document is queued (its type is sniffed again before the upload)', async () => {
      for (const [index, mimeType] of ['image/webp', 'image/gif'].entries()) {
        const { paymentId } = await createdAttempt();
        await openWindow(paymentId);
        expect(await sendPhoto(photo(`img-${String(index)}`, { kind: 'DOCUMENT', mimeType }))).toBe(
          'QUEUED',
        );
        expect(await submissions(paymentId)).toHaveLength(1);
      }
    });

    it('TPTG-10: opening a provider window supersedes the manual window in the same bot, and opening a manual one supersedes it', async () => {
      const { paymentId } = await createdAttempt();
      const manual = new DrizzleReceiptCaptureRepository(ctx.container.database.db);
      const now = ctx.container.clock.now();
      await ctx.container.uow.run(tenantA, (tx) =>
        manual.open(
          tenantA,
          {
            id: ctx.container.ids.uuid() as never,
            botInstanceId: BOT_A,
            customerId: maryam,
            paymentId: paymentId,
            openedAt: now,
            expiresAt: new Date(now.getTime() + 600_000),
          },
          tx,
        ),
      );
      await openWindow(paymentId);
      expect(
        await rows(sql`SELECT close_reason FROM receipt_captures WHERE customer_id = ${maryam}`),
      ).toEqual([{ close_reason: 'SUPERSEDED' }]);
      const later = new Date(now.getTime() + 1_000);
      await ctx.container.uow.run(tenantA, (tx) =>
        manual.open(
          tenantA,
          {
            id: ctx.container.ids.uuid() as never,
            botInstanceId: BOT_A,
            customerId: maryam,
            paymentId: paymentId,
            openedAt: later,
            expiresAt: new Date(later.getTime() + 600_000),
          },
          tx,
        ),
      );
      expect(
        await rows(
          sql`SELECT close_reason FROM gateway_receipt_captures WHERE customer_id = ${maryam}`,
        ),
      ).toEqual([{ close_reason: 'SUPERSEDED' }]);
      expect(await sendPhoto(photo('receipt-10'))).toBe('NO_WINDOW');
    });

    it('TPTG-33: once the 70 minutes are over nothing is uploaded (ABANDONED), and an acknowledgement after them reopens nothing', async () => {
      const { paymentId } = await createdAttempt();
      await openWindow(paymentId);
      await sendPhoto(photo('receipt-33'));
      const { expires_at } = await paymentOf(paymentId);
      clock.at(new Date(expires_at));
      await pass();
      expect(fake.receipts).toHaveLength(0);
      expect((await submissions(paymentId))[0]).toMatchObject({
        state: 'ABANDONED',
        error_code: 'nexa.deadline_passed',
      });

      // The answer arrives after the deadline while the sweep is late: still nothing opens.
      const other = await createdAttempt();
      await openWindow(other.paymentId);
      await sendPhoto(photo('receipt-33b'));
      const deadline = new Date((await paymentOf(other.paymentId)).expires_at);
      clock.at(new Date(deadline.getTime() - 5_000));
      fake.duringReceipt = () => {
        clock.at(new Date(deadline.getTime() + 1));
        return Promise.resolve();
      };
      await pass();
      expect(fake.receipts).toHaveLength(1);
      const after = await paymentOf(other.paymentId);
      expect(after.provider_review_until).toBeNull();
      expect((await submissions(other.paymentId))[0]).toMatchObject({
        state: 'ACCEPTED',
        opened_review: false,
      });
      // Review F12: the late acknowledgement is still on the record, saying it opened nothing.
      const audited = await rows<{ after: { openedReview: boolean; state: string } }>(
        sql`SELECT after FROM audit_logs WHERE entity_id = ${other.paymentId}
             AND action = 'gateway_receipt.accepted'`,
      );
      expect(audited.map((row) => row.after)).toEqual([
        expect.objectContaining({ state: 'ACCEPTED', openedReview: false }),
      ]);
    });

    it('review F6: a window that closes while the photo downloads uploads nothing', async () => {
      const { paymentId } = await createdAttempt();
      await openWindow(paymentId);
      await sendPhoto(photo('receipt-f6'));
      const deadline = new Date((await paymentOf(paymentId)).expires_at);
      clock.at(new Date(deadline.getTime() - 5_000));
      // Nothing else due, so the budget's first question is the receipt lane's, asked after
      // the download and before the payment is read again.
      await ctx.container.database.db.execute(
        sql`UPDATE gateway_invoices SET next_inquiry_at = NULL WHERE tenant_id = ${tenantA.tenantId}`,
      );
      let armed = true;
      const closing = telegramLaneWith(ctx, fake, {
        budget: {
          take: () => {
            if (armed) {
              armed = false;
              clock.at(new Date(deadline.getTime() + 1));
            }
            return Promise.resolve(true);
          },
        },
      });
      await closing.runOnce(tenantA);
      expect(telegram.downloads).toEqual(['receipt-f6']);
      expect(fake.receipts).toHaveLength(0);
      expect((await submissions(paymentId))[0]).toMatchObject({
        state: 'ABANDONED',
        error_code: 'nexa.deadline_passed',
      });
    });

    it('Codex #136-1: the review and its first inquiry commit together — a lane that dies after the review still polls it', async () => {
      const { paymentId } = await createdAttempt();
      await openWindow(paymentId);
      await sendPhoto(photo('receipt-c1'));
      // The last pre-deadline inquiry has already been made: nothing is scheduled.
      fake.duringReceipt = async () => {
        await ctx.container.database.db.execute(
          sql`UPDATE gateway_invoices SET next_inquiry_at = NULL WHERE payment_id = ${paymentId}`,
        );
      };
      const real = ctx.container.payments;
      const dying = telegramLaneWith(ctx, fake, {
        payments: {
          confirmGatewayPayment: (...args) => real.confirmGatewayPayment(...args),
          failGatewayPayment: (...args) => real.failGatewayPayment(...args),
          recordProviderFundsDetected: (...args) => real.recordProviderFundsDetected(...args),
          // Commits the review, then the worker dies before its own next step.
          recordProviderReview: async (...args) => {
            await real.recordProviderReview(...args);
            throw new Error('worker died');
          },
        },
      });
      await dying.runOnce(tenantA);
      const payment = await paymentOf(paymentId);
      expect(payment.provider_review_until).not.toBeNull();
      expect((await invoiceOf(paymentId)).next_inquiry_at).not.toBeNull();
    });

    it('Codex #136-2: a payment closed between the lane’s read and the stamp is never uploaded to', async () => {
      const { paymentId } = await createdAttempt();
      await openWindow(paymentId);
      await sendPhoto(photo('receipt-c2'));
      await ctx.container.database.db.execute(
        sql`UPDATE gateway_invoices SET next_inquiry_at = NULL WHERE tenant_id = ${tenantA.tenantId}`,
      );
      let armed = true;
      const racing = telegramLaneWith(ctx, fake, {
        paymentRecords: (repo) => ({
          findById: async (scope, id, tx) => {
            const read = await repo.findById(scope, id, tx);
            if (armed && id === paymentId) {
              armed = false;
              // The inquiry lane fails it in another transaction, right after this read.
              await ctx.container.payments.failGatewayPayment(tenantA, systemActor(key()), id, {
                reasonCode: 'tonpays_telegram:rejected',
                notifyCustomer: false,
              });
            }
            return read;
          },
          findByIdForUpdate: (scope, id, tx) => repo.findByIdForUpdate(scope, id, tx),
          setExternalReference: (...args) => repo.setExternalReference(...args),
          loseTrackOfReviewed: (...args) => repo.loseTrackOfReviewed(...args),
          loseTrack: (...args) => repo.loseTrack(...args),
        }),
      });
      await racing.runOnce(tenantA);
      expect(armed).toBe(false);
      expect((await paymentOf(paymentId)).state).toBe('FAILED');
      expect(fake.receipts).toHaveLength(0);
      expect((await submissions(paymentId))[0]).toMatchObject({ state: 'ABANDONED' });
    });

    it('Codex #136-3: a manual window opened while a photo is being taken wins it — the photo is never queued for TonPays', async () => {
      // The manual window is for ANOTHER payment of this customer, as it is in life: no row
      // lock is shared between the two transactions, only the capture namespace.
      const other = await createdAttempt();
      const { paymentId } = await createdAttempt();
      await openWindow(paymentId);
      const manual = new DrizzleReceiptCaptureRepository(ctx.container.database.db);
      let release: () => void = () => undefined;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let opened: () => void = () => undefined;
      const opening = new Promise<void>((resolve) => {
        opened = resolve;
      });
      const now = ctx.container.clock.now();
      // The manual window's own opening path: the namespace lock, then close-and-open.
      const superseding = ctx.container.uow.run(tenantA, async (tx) => {
        await manual.lockForCustomer(tenantA, BOT_A, maryam, tx);
        await manual.open(
          tenantA,
          {
            id: ctx.container.ids.uuid() as never,
            botInstanceId: BOT_A,
            customerId: maryam,
            paymentId: other.paymentId,
            openedAt: now,
            expiresAt: new Date(now.getTime() + 600_000),
          },
          tx,
        );
        opened();
        await held;
      });
      await opening;
      const taking = sendPhoto(photo('receipt-c3'));
      await awaitBlocked();
      release();
      await superseding;
      expect(await taking).toBe('NO_WINDOW');
      expect(await submissions(paymentId)).toEqual([]);
    });

    it('Codex #136-4: the very photo of a submission that has ended is not "queued" — it asks for another, and the window stays open', async () => {
      const { paymentId } = await createdAttempt();
      await openWindow(paymentId);
      fake.receiptMode = { status: 400, code: 'INVALID_RECEIPT_TYPE' };
      expect(await sendPhoto(photo('receipt-c4'))).toBe('QUEUED');
      await pass();
      expect((await submissions(paymentId))[0]).toMatchObject({ state: 'REFUSED' });
      await openWindow(paymentId);
      expect(await sendPhoto(photo('receipt-c4'))).toBe('ALREADY_SENT');
      expect(await submissions(paymentId)).toHaveLength(1);
      const [open] = await rows<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM gateway_receipt_captures
             WHERE payment_id = ${paymentId} AND closed_at IS NULL`,
      );
      expect(open?.n).toBe(1);
      // A different photo is taken.
      expect(await sendPhoto(photo('receipt-c4b'))).toBe('QUEUED');
    });

    it('review F10: a receipt window past its own ten minutes takes no photo, though the payment is open', async () => {
      const { paymentId } = await createdAttempt();
      expect(await openWindow(paymentId)).not.toBeNull();
      clock.shift(11 * 60_000);
      expect(await sendPhoto(photo('receipt-f10'))).toBe('CLOSED');
      expect(await submissions(paymentId)).toEqual([]);
      expect((await paymentOf(paymentId)).state).toBe('PENDING');
    });

    it('review F11: a lost upload is resolved only by an inquiry SENT after it was given up on', async () => {
      const { paymentId } = await createdAttempt();
      await openWindow(paymentId);
      fake.receiptMode = 'TIMEOUT';
      await sendPhoto(photo('receipt-f11'));
      await pass();
      const [lost] = await rows<{ decided_at: string }>(
        sql`SELECT decided_at FROM gateway_receipt_submissions WHERE payment_id = ${paymentId}`,
      );
      const decidedAt = new Date(lost!.decided_at);
      const repo = new DrizzleGatewayCardTransferRepository(ctx.container.database.db);
      // On the wire before the upload was given up on, answered after: says nothing.
      expect(
        await repo.resolveUnknownSubmissions(
          tenantA,
          paymentId,
          new Date(decidedAt.getTime() - 1_000),
          new Date(decidedAt.getTime() + 5_000),
        ),
      ).toBe(0);
      expect(
        await repo.resolveUnknownSubmissions(
          tenantA,
          paymentId,
          new Date(decidedAt.getTime() + 1_000),
          new Date(decidedAt.getTime() + 5_000),
        ),
      ).toBe(1);
    });
  });

  describe('the budget and the logs', () => {
    it('FIX-06: an inquiry that met its share of the budget does not stop a receipt upload the call budget still has room for', async () => {
      const first = await createdAttempt();
      const second = await createdAttempt();
      // The first attempt's scheduled inquiry is due; the second's customer sends a receipt.
      clock.shift(25_000);
      await openWindow(second.paymentId);
      expect(await sendPhoto(photo('receipt-fix06'))).toBe('QUEUED');
      // Every SCHEDULED inquiry this minute already spent: 15 less the quarter kept for hints.
      await ctx.container.database.db.execute(sql`
        INSERT INTO payment_gateway_call_budgets (tenant_id, provider, window_started_at, used)
        VALUES (${tenantA.tenantId}, 'TONPAYS_TELEGRAM', ${clock.now()}, 12)
        ON CONFLICT (tenant_id, provider)
          DO UPDATE SET window_started_at = EXCLUDED.window_started_at, used = EXCLUDED.used`);
      const checksBefore = fake.checks.length;
      const report = await pass();
      expect(fake.checks.length, 'a scheduled inquiry took the hint reserve').toBe(checksBefore);
      expect(report.budgetExhausted).toBe(true);
      // The upload went: the route's call budget (25) had room.
      expect(report.receipts).toBe(1);
      expect(fake.receipts).toHaveLength(1);
      expect((await invoiceOf(first.paymentId)).outcome).toBeNull();
    });

    it('TPTG-22: a pass stopped by an empty budget gives back the card-change and receipt leases it did not reach', async () => {
      const first = await createdAttempt();
      const second = await createdAttempt();
      clock.shift(61_000);
      await askCard(first.paymentId);
      await askCard(second.paymentId);
      const empty = telegramLaneWith(ctx, fake, {
        budget: { take: () => Promise.resolve(false) },
      });
      /*
       * Nothing else due: an inquiry that met the empty budget first would end the pass
       * before the card lane claimed anything, and the assertions below would hold vacuously.
       */
      const quiet = () =>
        ctx.container.database.db.execute(
          sql`UPDATE gateway_invoices SET next_inquiry_at = NULL WHERE tenant_id = ${tenantA.tenantId}`,
        );
      await quiet();
      const report = await empty.runOnce(tenantA);
      expect(report).toMatchObject({ budgetExhausted: true, inquired: 0, cardChanges: 0 });
      const leases = await rows<{ claimed_until: string | null }>(
        sql`SELECT claimed_until FROM gateway_card_changes WHERE tenant_id = ${tenantA.tenantId}`,
      );
      expect(leases.map((row) => row.claimed_until)).toEqual([null, null]);

      await openWindow(first.paymentId);
      await sendPhoto(photo('receipt-22'));
      // The card lane must not stop the pass first: its two requests are decided.
      await ctx.container.database.db.execute(
        sql`UPDATE gateway_card_changes SET state = 'REFUSED', decided_at = now(), error_code = 'test.closed'
             WHERE tenant_id = ${tenantA.tenantId}`,
      );
      await quiet();
      expect(await empty.runOnce(tenantA)).toMatchObject({
        budgetExhausted: true,
        cardChanges: 0,
        receipts: 0,
      });
      const receiptLeases = await rows<{ claimed_until: string | null; state: string }>(
        sql`SELECT claimed_until, state FROM gateway_receipt_submissions WHERE tenant_id = ${tenantA.tenantId}`,
      );
      expect(receiptLeases).toEqual([{ claimed_until: null, state: 'QUEUED' }]);
    });

    it('TPTG-21: no key, card number, file id or bytes reach a log line, an audit row or an operational context', async () => {
      const lines: string[] = [];
      const spy = (context: Record<string, unknown>, message: string) =>
        lines.push(`${message} ${JSON.stringify(context)}`);
      lane = telegramLaneWith(ctx, fake, { logger: { info: spy, warn: spy, error: spy } });
      const { paymentId } = await createdAttempt();
      clock.shift(61_000);
      await askCard(paymentId);
      fake.changeMode = 'TIMEOUT';
      await pass();
      clock.shift(62_000);
      await openWindow(paymentId);
      fake.receiptMode = 'TIMEOUT';
      await sendPhoto(photo('secret-file-id-xyz'));
      await pass();
      const cards = fake.invoices.values().next().value!.cards;
      const audit = await rows<{ before: unknown; after: unknown }>(
        sql`SELECT before, after FROM audit_logs WHERE tenant_id = ${tenantA.tenantId}`,
      );
      const events = await rows<{ context: unknown }>(
        sql`SELECT context FROM operational_events WHERE tenant_id = ${tenantA.tenantId}`,
      );
      const everything = JSON.stringify([lines, audit, events]);
      for (const secret of [TELEGRAM_KEY, 'secret-file-id-xyz', ...cards]) {
        expect(everything).not.toContain(secret);
      }
      expect(lines.length).toBeGreaterThan(0);
    });
  });

  /** Waits until PostgreSQL reports a backend of this database blocked on a lock. */
  async function awaitBlocked(): Promise<void> {
    for (let attempt = 0; attempt < 2_500; attempt += 1) {
      const found = await rows<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM pg_stat_activity
             WHERE datname = current_database() AND wait_event_type = 'Lock'
               AND query NOT ILIKE '%pg_stat_activity%'`,
      );
      if ((found[0]?.n ?? 0) >= 1) return;
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    throw new Error('nothing ever blocked on a lock; the interleaving never happened');
  }
});
