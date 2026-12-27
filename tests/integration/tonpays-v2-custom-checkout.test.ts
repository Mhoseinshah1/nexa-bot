import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  EMPTY_PRODUCT_DISPLAY,
  money,
  type ActorContext,
  type BotInstanceId,
  type CorrelationId,
  type PanelId,
  type PaymentId,
  type ProductCategoryId,
  type ProductId,
  type UserId,
} from '@nexa/contracts';
import { DrizzleProductRepository } from '../../apps/api/src/modules/commerce/catalog/infrastructure/drizzle-product.repository';
import { timestampedSignatureOf } from '../../apps/api/src/modules/commerce/payments/infrastructure/timestamped-webhook-signature';
import type { FetchLike } from '../../apps/api/src/modules/commerce/payments/infrastructure/tonpays-adapter';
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
import { JPEG_BYTES, startFakeTelegram, useClock } from './tonpays-telegram-fixture';

/**
 * TonPays V2, custom checkout inside the shop's own bot, from the customer's tap to the payment.
 * The provider is a fake written from the vendor's document (1 Dey 1405, pp. 19-22, 29-30, 36-43,
 * 49-58): its answers carry every field the document shows, at the values the document allows.
 */

const BOT = SEED_IDS.botA1 as BotInstanceId;
const SCOPE = { tenantId: tenantA.tenantId, botInstanceId: BOT };
const CUSTOMER = '910914';
const API_KEY = 'tpk_synthetic_CustomCheckout';
const SIGNING_KEY = 'whsec_SyntheticCustomCheckout';
const INVOICE = 'TP-CUSTOM0001';
const VERIFY_URL = `https://verify.tonpays.org/v/${INVOICE}?t=synthetic`;
const REFUND_URL = 'https://refund.tonpays.org/r/4817203396?t=synthetic';
const CARDS = ['6104337812345678', '6219861034529007'] as const;

const systemActor = (correlationId: string): ActorContext => ({
  type: 'SYSTEM_JOB',
  id: null,
  label: 'telegram-update:test',
  surface: 'TELEGRAM',
  correlationId: correlationId as CorrelationId,
});

type Verification = 'pending' | 'verified' | 'blocked' | null;

class DocumentedTonPays {
  status = 'pending';
  verification: Verification = null;
  refusal: { status: number; code: string } | null = null;
  rejection: { code: string; user_message: string } | null = null;
  paid = 0;
  card = 0;
  refundUrl: string | null | undefined;
  receipts: { file: string; created_at: string }[] = [];
  readonly creates: Record<string, unknown>[] = [];
  readonly calls: string[] = [];
  at = new Date();

  reset(at: Date): void {
    this.status = 'pending';
    this.verification = null;
    this.refusal = null;
    this.rejection = null;
    this.paid = 0;
    this.card = 0;
    this.receipts = [];
    this.refundUrl = undefined;
    this.creates.length = 0;
    this.calls.length = 0;
    this.at = at;
  }

  get final(): number {
    return Number(this.creates[0]?.['amount']) + 9_250;
  }

  verificationField() {
    return this.verification === null
      ? null
      : {
          status: this.verification,
          url: VERIFY_URL,
          attempts_left: this.verification === 'blocked' ? 0 : 3,
        };
  }

  private invoice() {
    const sent = this.creates[0]!;
    const shown = this.verification === null || this.verification === 'verified';
    return {
      invoice_id: INVOICE,
      order_id: sent['order_id'],
      description: null,
      payer: sent['payer'],
      currency: 'IRR',
      amount: sent['amount'],
      payer_fee_amount: 0,
      final_amount: this.final,
      paid_amount: this.paid,
      remaining_amount: this.final - this.paid,
      card: shown
        ? { bank_name: 'ملت', card_name: 'دارندهٔ آزمایشی', card_number: CARDS[this.card] }
        : null,
      can_change_card: shown && this.status === 'pending' && this.receipts.length === 0,
      card_change_available_at: null,
      bot_invoice_url: `https://t.me/TonPaysInvoiceApp?start=${INVOICE}`,
      web_invoice_url: `https://pay.tonpays.org/i/${INVOICE}`,
      callback_url: sent['callback_url'],
      return_url: null,
      status: this.status,
      rejection: this.rejection,
      verification: this.verificationField(),
      receipts: this.receipts,
      ...(this.refundUrl === undefined ? {} : { web_refund_url: this.refundUrl }),
      created_at: this.at.toISOString(),
      expires_at:
        this.status === 'pending' ? new Date(this.at.getTime() + 3_600_000).toISOString() : null,
    };
  }

  private refuse(status: number, code: string, data: unknown = null) {
    return Response.json(
      { success: false, code, message: 'x', user_message: 'x', data },
      { status },
    );
  }

  readonly fetch: FetchLike = async (url, init) => {
    const path = new URL(url).pathname.replace('/api/v2', '');
    this.calls.push(`${String(init.method)} ${path}`);
    if (new Headers(init.headers).get('X-API-Key') !== API_KEY) {
      return this.refuse(403, 'invalid_api_key');
    }
    const ok = (status: number) =>
      Response.json({ success: true, message: 'Success.', data: this.invoice() }, { status });
    if (init.method === 'POST' && path === '/invoices/') {
      if (this.refusal !== null) return this.refuse(this.refusal.status, this.refusal.code);
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      // p. 49: anywhere but the custom Web gateway the payer is a numeric Telegram id.
      if (body['source'] !== 'web' && !/^\d{3,64}$/u.test(String(body['payer']))) {
        return this.refuse(400, 'validation_failed', { payer: ['Invalid.'] });
      }
      this.creates.push(body);
      return ok(201);
    }
    if (init.method === 'GET' && path.startsWith('/invoices/')) {
      return this.creates.length === 0 ? this.refuse(404, 'not_found') : ok(200);
    }
    if (init.method === 'GET' && path === `/refunds/${INVOICE}/`) {
      if (this.rejection?.code !== 'underpaid') return this.refuse(404, 'not_found');
      return Response.json({
        success: true,
        message: 'Success.',
        data: {
          public_id: 4_817_203_396,
          invoice_id: INVOICE,
          card_number: null,
          card_name: null,
          amount: this.paid,
          status: 'pending',
          web_refund_url: REFUND_URL,
          receipts: [],
          created_at: this.at.toISOString(),
          updated_at: this.at.toISOString(),
          cancelled_at: null,
        },
      });
    }
    const locked = this.verification !== null && this.verification !== 'verified';
    if (init.method === 'POST' && path === `/invoices/${INVOICE}/change-card/`) {
      if (locked) return this.refuse(403, 'verification_required', this.verificationField());
      this.card = 1;
      return ok(201);
    }
    if (init.method === 'POST' && path === `/invoices/${INVOICE}/receipt/`) {
      if (locked) return this.refuse(403, 'verification_required', this.verificationField());
      this.status = 'processing';
      this.receipts.push({
        file: `https://api.tonpays.org/media/r${this.receipts.length}.jpg`,
        created_at: this.at.toISOString(),
      });
      return ok(201);
    }
    if (init.method === 'POST' && path === `/invoices/${INVOICE}/cancel/`) {
      this.status = 'cancelled';
      return ok(201);
    }
    throw new Error(`Undocumented request: ${String(init.method)} ${path}`);
  };
}

describe('TonPays V2 custom checkout in the bot', () => {
  const provider = new DocumentedTonPays();
  let ctx: TestContext;
  let telegram: Awaited<ReturnType<typeof startFakeTelegram>>;
  let panel: FakeMarzban;
  let panelId: string;
  let owner: ActorContext;
  let customer: UserId;
  let clock: ReturnType<typeof useClock>;
  let seq = 0;
  let updateSeq = 0;
  const key = () => `v2-custom-${String((seq += 1))}`;

  beforeAll(async () => {
    telegram = await startFakeTelegram();
    ctx = await createTestContext(
      { PANEL_HTTP_ALLOW_LOOPBACK: 'true', TELEGRAM_API_BASE_URL: telegram.base },
      { tonPaysV2Fetch: provider.fetch },
    );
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
    shifted = 0;
    provider.reset(ctx.container.clock.now());
    panel = await startFakeMarzban({ host: '127.0.0.2' });
    owner = adminActorFor(
      await createAdmin(ctx.container, tenantA, { username: 'owner-v2c', roleKeys: ['owner'] }),
    );
    const created = await ctx.container.panels.create(tenantA, owner, {
      name: 'Marzban A',
      providerType: 'marzban',
      baseUrl: panel.baseUrl,
      credentials: { username: panel.username, password: panel.password },
      activation: { proxyProtocols: ['vless'], inboundTags: { vless: ['VLESS TCP'] } },
      idempotencyKey: key(),
    });
    panelId = created.view.panel.id;
    await validatePanelConnection(ctx.container, tenantA, panelId);
    customer = (
      await ctx.container.customers.resolveFromUpdate(SCOPE, systemActor('resolve'), {
        intake: 'INTERNAL',
        idempotencyKey: key(),
        telegramUserId: CUSTOMER,
        from: { id: Number(CUSTOMER), first_name: 'مشتری' },
        botInstanceId: BOT,
      })
    ).customer.id;
    await ctx.container.database.db.execute(
      sql`UPDATE bot_instances SET webhook_url = ${`https://shop.example/telegram/webhook/${BOT}`}
           WHERE tenant_id = ${tenantA.tenantId} AND id = ${BOT}`,
    );
    const gateways = ctx.container.paymentGateways;
    const provide = { provider: 'TONPAYS_V2' } as const;
    await gateways.configure(tenantA, owner, {
      ...provide,
      idempotencyKey: key(),
      config: {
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
        tonpaysV2Mode: 'CUSTOM',
        tonpaysV2Source: 'TELEGRAM',
      },
    });
    await gateways.setCredential(tenantA, owner, {
      ...provide,
      idempotencyKey: key(),
      apiKey: API_KEY,
    });
    await gateways.setWebhookSecret(tenantA, owner, {
      ...provide,
      idempotencyKey: key(),
      secret: SIGNING_KEY,
    });
    await gateways.setStatus(tenantA, owner, {
      ...provide,
      idempotencyKey: key(),
      status: 'ACTIVE',
    });
    telegram.sent.length = 0;
    telegram.files.clear();
  });

  const handle = (update: Record<string, unknown>) => {
    updateSeq += 1;
    return ctx.container.botRuntime.handle(SCOPE, systemActor('bot'), {
      idempotencyKey: `v2c-update-${String(updateSeq)}`,
      botInstanceId: BOT,
      update: { update_id: updateSeq, ...update },
      telegramUserId: CUSTOMER,
      from: { id: Number(CUSTOMER), first_name: 'مشتری' },
    });
  };
  const person = { id: Number(CUSTOMER), first_name: 'مشتری', is_bot: false };
  const chat = { id: Number(CUSTOMER), type: 'private' };
  const tapOn = (messageId: number | null, data: string) =>
    handle({
      callback_query: {
        id: `cbq-${String(updateSeq + 1)}`,
        from: person,
        data,
        message: {
          message_id: messageId ?? updateSeq + 1,
          date: 0,
          chat,
          from: { id: 999999, is_bot: true, first_name: 'Nexa' },
        },
      },
    });
  const rows = async <T>(query: ReturnType<typeof sql>): Promise<T[]> =>
    (await ctx.container.database.db.execute(query)).rows as T[];
  const pass = async () => {
    const report = await ctx.container.gatewayPayments.runOnce(tenantA);
    expect(report).toMatchObject({ laneFailures: 0, rowFailures: 0 });
  };
  const lastOn = (message: number) =>
    JSON.stringify(telegram.sent.filter((body) => body['message_id'] === message).at(-1) ?? {});

  /** The customer's own path: the plan, its pre-invoice, this method, and the worker's create. */
  async function choose(): Promise<{ paymentId: PaymentId; message: number }> {
    const products = new DrizzleProductRepository(ctx.container.database.db);
    const product = await products.create(tenantA, {
      id: ctx.container.ids.uuid() as ProductId,
      draft: {
        title: 'پلن تست',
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
    await tapOn(null, `p:${product.id}`);
    const [draft] = await rows<{ id: string }>(
      sql`SELECT id FROM orders WHERE customer_id = ${customer} ORDER BY created_at DESC LIMIT 1`,
    );
    await tapOn(null, `Z:${draft!.id}`);
    await tapOn(null, `gp:${draft!.id}.TONPAYS_V2`);
    const message = updateSeq;
    const [payment] = await rows<{ id: string }>(
      sql`SELECT id FROM payments WHERE order_id = ${draft!.id} AND method = 'GATEWAY'`,
    );
    await pass();
    return { paymentId: payment!.id as PaymentId, message };
  }

  /** A signed callback, as pp. 39-47 describe it. */
  async function deliver(event: string) {
    const sent = provider.creates[0]!;
    const account = new URL(String(sent['callback_url'])).pathname.split('/').at(-1)!;
    const now = ctx.container.clock.now();
    const body = Buffer.from(
      JSON.stringify({
        event,
        invoice_id: INVOICE,
        order_id: sent['order_id'],
        status: provider.status,
        payer: sent['payer'],
        currency: 'IRR',
        request_amount: sent['amount'],
        final_amount: provider.final,
        paid_amount: provider.paid,
        payer_fee_amount: 0,
        merchant_fee_amount: 0,
        rejection: provider.rejection,
        verification: provider.verificationField(),
        created_at: provider.at.toISOString(),
        updated_at: provider.at.toISOString(),
      }),
    );
    const t = String(Math.floor(now.getTime() / 1000));
    return ctx.container.tonPaysV2CallbackIngress.receive(tenantA, account, {
      body,
      headers: {
        'content-type': 'application/json',
        'x-tonpays-event': event,
        'x-tonpays-delivery': key(),
        'x-tonpays-attempt': '1',
        'x-tonpays-invoice-id': INVOICE,
        'x-tonpays-signature': `t=${t},v1=${timestampedSignatureOf(SIGNING_KEY, t, body)}`,
      },
    });
  }
  const moneyMoved = async () => ({
    payments: await rows(sql`SELECT state FROM payments WHERE method = 'GATEWAY'`),
    entries: await rows(sql`SELECT id FROM wallet_entries`),
    services: await rows(sql`SELECT id FROM services`),
  });
  const UNPAID = { payments: [{ state: 'PENDING' }], entries: [], services: [] };
  /** Lets the scheduled inquiry come due. */
  let shifted = 0;
  const later = async (minutes = 3) => {
    clock.shift((shifted += minutes * 60_000));
    await pass();
  };

  it('shows the destination card, the exact amount and the ways on, on the tapped message', async () => {
    const { paymentId, message } = await choose();
    expect(provider.creates[0]).toMatchObject({
      mode: 'custom',
      source: 'telegram',
      payer: CUSTOMER,
      amount: 2_500_000,
      expiration_minutes: 60,
    });
    const screen = lastOn(message);
    expect(screen).toContain('6104 3378 1234 5678');
    expect(screen).toContain('"text":"2509250"');
    for (const action of ['gr', 'gc']) expect(screen).toContain(`${action}:${paymentId}`);
    // Changing the card is offered once an inquiry has said the invoice is still pending.
    await later();
    expect(lastOn(message)).toContain(`gk:${paymentId}`);
  });

  it('sends the payer to verify, shows no card before it, and takes nothing for it', async () => {
    provider.verification = 'pending';
    const { paymentId, message } = await choose();
    const asked = lastOn(message);
    expect(asked).toContain(VERIFY_URL);
    expect(asked).toContain('۲٬۵۰۹٬۲۵۰');
    expect(asked).toContain(`gc:${paymentId}`);
    expect(asked).toContain(`gq:${paymentId}`);
    for (const hidden of [`gr:${paymentId}`, `gk:${paymentId}`, '6104']) {
      expect(asked).not.toContain(hidden);
    }
    expect(
      await rows(sql`SELECT creation_state, creation_error_code FROM gateway_invoices`),
    ).toEqual([{ creation_state: 'CREATED', creation_error_code: null }]);

    // An old receipt or change button cannot get round it, here or at the provider.
    await tapOn(message, `gr:${paymentId}`);
    await tapOn(message, `gk:${paymentId}`);
    await pass();
    expect(provider.calls.filter((call) => /receipt|change-card/u.test(call))).toEqual([]);

    provider.verification = 'verified';
    expect(await deliver('invoice.verified')).toBe('STORED');
    expect(await moneyMoved()).toEqual(UNPAID);
    await pass();
    const shown = lastOn(message);
    expect(shown).toContain('6104 3378 1234 5678');
    expect(shown).toContain('"text":"2509250"');
    expect(shown).toContain(`gr:${paymentId}`);
    expect(shown).not.toContain(VERIFY_URL);
    expect(await moneyMoved()).toEqual(UNPAID);
    expect(await rows(sql`SELECT seq, source FROM gateway_invoice_cards`)).toEqual([
      { seq: 1, source: 'CREATE' },
    ]);
    expect(await deliver('invoice.verified')).toBe('DUPLICATE');
  });

  it('finds the card by asking, when the callback never comes', async () => {
    provider.verification = 'pending';
    const { message } = await choose();
    provider.verification = 'verified';
    await later();
    expect(lastOn(message)).toContain('6104 3378 1234 5678');
  });

  it('says that a blocked verification is the end of this invoice, and offers the way out', async () => {
    provider.verification = 'pending';
    const { paymentId, message } = await choose();
    provider.verification = 'blocked';
    expect(await deliver('invoice.verification_blocked')).toBe('STORED');
    await pass();
    const screen = lastOn(message);
    expect(screen).toContain('تلاش‌های احراز هویت این فاکتور تمام شده');
    expect(screen).toContain(`gq:${paymentId}`);
    expect(screen).toContain('pm:');
    expect(screen).not.toContain(VERIFY_URL);
    expect(await moneyMoved()).toEqual(UNPAID);
  });

  it('a verified callback for a payment that is not pending, or signed wrongly, is refused', async () => {
    provider.verification = 'pending';
    await choose();
    // The event says verified and the evidence says otherwise.
    expect(await deliver('invoice.verified')).toBe('MALFORMED');
    provider.verification = 'verified';
    provider.status = 'approved';
    expect(await deliver('invoice.verified')).toBe('MALFORMED');
  });

  it('settles only on the approved inquiry and its signed evidence, after a receipt', async () => {
    const { paymentId, message } = await choose();
    await tapOn(message, `gr:${paymentId}`);
    telegram.files.set('receipt', JPEG_BYTES);
    await handle({
      message: {
        message_id: updateSeq + 1,
        date: 0,
        chat,
        from: person,
        photo: [
          { file_id: 'receipt', file_unique_id: 'r', width: 800, height: 1200, file_size: 4_096 },
        ],
      },
    });
    await pass();
    expect(provider.receipts).toHaveLength(1);
    expect(await moneyMoved()).toEqual(UNPAID);
    provider.status = 'approved';
    provider.paid = provider.final;
    expect(await deliver('invoice.approved')).toBe('STORED');
    await pass();
    await later();
    expect((await moneyMoved()).payments).toEqual([{ state: 'CONFIRMED' }]);
  });

  it('asks for the V2 remainder after the original receipt and binds the next receipt to that ask', async () => {
    const { paymentId, message } = await choose();
    const sendPhoto = (id: string) => {
      telegram.files.set(id, JPEG_BYTES);
      return handle({
        message: {
          message_id: updateSeq + 1,
          date: 0,
          chat,
          from: person,
          photo: [{ file_id: id, file_unique_id: id, width: 800, height: 1200, file_size: 4_096 }],
        },
      });
    };
    expect((await tapOn(message, `gr:${paymentId}`)).replyKey).toBe(
      'bot.payment.gateway_receipt_prompt',
    );
    expect((await sendPhoto('original')).replyKey).toBe('bot.payment.gateway_receipt_queued');
    await pass();
    expect(provider.receipts).toHaveLength(1);
    provider.status = 'need_action_less';
    provider.paid = provider.final - 65_003;
    provider.refundUrl = REFUND_URL;
    const beforeAnnouncement = telegram.sent.length;
    await later();
    const announcement = telegram.sent
      .slice(beforeAnnouncement)
      .find((body) => typeof body['sentMessageId'] === 'number');
    expect(announcement).toBeDefined();
    const step = Number(announcement?.['sentMessageId']);
    const screen = JSON.stringify(announcement);
    const current = await tapOn(step, `gc:${paymentId}`);
    expect(current.replyKey).toBe('bot.payment.gateway_card_underpaid');
    expect(screen).toContain('65,003');
    expect(screen).toContain('65003');
    expect(screen).toContain(CARDS[0]);
    expect(screen).toContain(REFUND_URL);
    expect(screen).toContain(`gr:${paymentId}`);
    expect(screen).toContain(`gc:${paymentId}`);
    expect(provider.receipts).toHaveLength(1);
    expect(await moneyMoved()).toEqual(UNPAID);

    await later();
    expect((await tapOn(step, `gr:${paymentId}`)).replyKey).toBe(
      'bot.payment.gateway_receipt_prompt',
    );
    expect((await sendPhoto('supplemental')).replyKey).toBe('bot.payment.gateway_receipt_queued');
    expect((await tapOn(step, `gc:${paymentId}`)).replyKey).toBe(
      'bot.payment.gateway_card_underpaid_receipt_sent',
    );
    expect((await tapOn(step, `gr:${paymentId}`)).replyKey).not.toBe(
      'bot.payment.gateway_receipt_prompt',
    );
    await pass();
    expect(provider.receipts).toHaveLength(2);
    expect(await moneyMoved()).toEqual(UNPAID);
  });

  it('an underpaid rejection fails the payment, credits nothing, and links the refund page', async () => {
    const { message } = await choose();
    provider.status = 'rejected';
    provider.paid = 1_000_000;
    provider.rejection = { code: 'underpaid', user_message: 'x' };
    await later();
    await later();
    expect(await moneyMoved()).toEqual({
      payments: [{ state: 'FAILED' }],
      entries: [],
      services: [],
    });
    const screen = lastOn(message);
    expect(screen).toContain('مبلغ واریزی عودت داده می‌شود');
    expect(screen).toContain(REFUND_URL);
  });

  it.each([
    [403, 'custom_gateway_not_approved'],
    [400, 'invoice_creation_disabled'],
  ])(
    'a create refused with %s %s is answered, and leaves another way to pay',
    async (status, code) => {
      provider.refusal = { status, code };
      const { message } = await choose();
      const screen = lastOn(message);
      expect(screen).toContain('pm:');
      expect(screen).not.toContain(code);
      expect(
        await rows(sql`SELECT creation_state, creation_error_code FROM gateway_invoices`),
      ).toEqual([{ creation_state: 'CREATE_FAILED', creation_error_code: code }]);
    },
  );
});
