import { createHmac } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EMPTY_PRODUCT_DISPLAY,
  MINIAPP_API_PREFIX,
  MINIAPP_ROUTES,
  TELEGRAM_SECRET_TOKEN_HEADER,
  miniAppPath,
  money,
  type ActorContext,
  type AdminId,
  type BotInstanceId,
  type CorrelationId,
  type PanelId,
  type PaymentId,
  type ProductCategoryId,
  type ProductId,
  type UserId,
} from '@nexa/contracts';
import { DrizzleProductRepository } from '../../apps/api/src/modules/commerce/catalog/infrastructure/drizzle-product.repository';
import { DrizzleGatewayInvoiceRepository } from '../../apps/api/src/modules/commerce/payments/infrastructure/drizzle-gateway-invoice.repository';
import { DrizzleGatewayCallBudget } from '../../apps/api/src/modules/commerce/payments/infrastructure/drizzle-gateway-credentials';
import { timestampedSignatureOf } from '../../apps/api/src/modules/commerce/payments/infrastructure/timestamped-webhook-signature';
import type { FetchLike } from '../../apps/api/src/modules/commerce/payments/infrastructure/tonpays-adapter';
import { seed } from '../../apps/api/src/infrastructure/persistence/seed';
import { startFakeMarzban, type FakeMarzban } from '../support/fake-marzban';
import {
  adminActorFor,
  createAdmin,
  createApiApp,
  migrateOnce,
  resetDatabase,
  testConfig,
  validatePanelConnection,
  SEED_IDS,
  tenantA,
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
const OTHER_CUSTOMER = 910915;
const WEBHOOK_SECRET = 'synthetic-telegram-webhook-tonpays-v2';
const TOPUP_AMOUNT = { amountMinor: '250000', currency: 'IRT' };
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
  onCreate: (() => Promise<void>) | null = null;
  throttleLookups = false;
  missingStatus = 404;
  missingCode = 'not_found';
  lifetimeMs = 3_600_000;
  drop = false;
  lost: Record<string, unknown> | null = null;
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
    this.onCreate = null;
    this.throttleLookups = false;
    this.missingStatus = 404;
    this.missingCode = 'not_found';
    this.lifetimeMs = 3_600_000;
    this.drop = false;
    this.lost = null;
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
        this.status === 'pending'
          ? new Date(this.at.getTime() + this.lifetimeMs).toISOString()
          : null,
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
      await this.onCreate?.();
      if (this.refusal !== null) return this.refuse(this.refusal.status, this.refusal.code);
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      // p. 49: anywhere but the custom Web gateway the payer is a numeric Telegram id.
      if (body['source'] !== 'web' && !/^\d{3,64}$/u.test(String(body['payer']))) {
        return this.refuse(400, 'validation_failed', { payer: ['Invalid.'] });
      }
      if (this.drop) {
        this.lost = body;
        throw Object.assign(new TypeError('fetch failed'), {
          cause: Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }),
        });
      }
      this.creates.push(body);
      return ok(201);
    }
    if (init.method === 'GET' && path.startsWith('/invoices/')) {
      if (this.throttleLookups)
        return Response.json(
          { success: false, code: 'throttled', data: null },
          { status: 429, headers: { 'Retry-After': '120' } },
        );
      return this.creates.length === 0
        ? this.refuse(this.missingStatus, this.missingCode)
        : ok(200);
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
      if (this.refusal !== null) return this.refuse(this.refusal.status, this.refusal.code);
      this.status = 'cancelled';
      return ok(201);
    }
    throw new Error(`Undocumented request: ${String(init.method)} ${path}`);
  };
}

describe('TonPays V2 custom checkout in the bot', () => {
  const provider = new DocumentedTonPays();
  let ctx: Awaited<ReturnType<typeof createApiApp>>;
  let telegram: Awaited<ReturnType<typeof startFakeTelegram>>;
  let panel: FakeMarzban;
  let panelId: string;
  let owner: ActorContext;
  let ownerId: AdminId;
  let customer: UserId;
  let clock: ReturnType<typeof useClock>;
  let seq = 0;
  let updateSeq = 0;
  const key = () => `v2-custom-${String((seq += 1))}`;

  beforeAll(async () => {
    telegram = await startFakeTelegram();
    const config = testConfig({
      PANEL_HTTP_ALLOW_LOOPBACK: 'true',
      TELEGRAM_API_BASE_URL: telegram.base,
      TELEGRAM_WEBHOOK_ENABLED: 'true',
      TELEGRAM_WEBHOOK_SECRET: WEBHOOK_SECRET,
    });
    await migrateOnce(config.DATABASE_URL);
    ctx = await createApiApp(config, { tonPaysV2Fetch: provider.fetch });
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
    await resetDatabase(ctx.container.database.db);
    await seed(ctx.container.database.db, ctx.container.cipher);
    ctx.container.setInstallationTenant(tenantA.tenantId);
    clock = useClock(ctx);
    shifted = 0;
    provider.reset(ctx.container.clock.now());
    panel = await startFakeMarzban({ host: '127.0.0.2' });
    const administrator = await createAdmin(ctx.container, tenantA, {
      username: 'owner-v2c',
      roleKeys: ['owner'],
      telegramUserId: CUSTOMER,
    });
    ownerId = administrator.id;
    owner = adminActorFor(administrator);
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
      rolloutAudience: 'AUTHORIZED_ADMINS',
    });
    telegram.sent.length = 0;
    telegram.files.clear();
  });

  const inject = (options: Record<string, unknown>) =>
    ctx.app
      .getHttpAdapter()
      .getInstance()
      .inject(options as never);

  const handle = async (update: Record<string, unknown>, id = ++updateSeq) => {
    const response = await inject({
      method: 'POST',
      url: `/telegram/webhook/${BOT}`,
      headers: { [TELEGRAM_SECRET_TOKEN_HEADER]: WEBHOOK_SECRET },
      payload: { update_id: id, ...update },
    });
    expect(response.statusCode, response.body).toBe(201);
    expect(response.json()).toEqual({ ok: true });
  };
  const person = { id: Number(CUSTOMER), first_name: 'مشتری', is_bot: false };
  const chat = { id: Number(CUSTOMER), type: 'private' };
  const tapOn = (
    messageId: number | null,
    data: string,
    { id = ++updateSeq, from = person.id }: { id?: number; from?: number } = {},
  ) =>
    handle(
      {
        callback_query: {
          id: `cbq-${id}`,
          from: { ...person, id: from },
          data,
          message: {
            message_id: messageId ?? id,
            date: 0,
            chat: { ...chat, id: from },
            from: { id: 999999, is_bot: true, first_name: 'Nexa' },
          },
        },
      },
      id,
    );
  const rows = async <T>(query: ReturnType<typeof sql>): Promise<T[]> =>
    (await ctx.container.database.db.execute(query)).rows as T[];
  const pass = async () => {
    const report = await ctx.container.gatewayPayments.runOnce(tenantA);
    expect(report).toMatchObject({ laneFailures: 0, rowFailures: 0 });
  };
  const lastReply = () => String(telegram.sent.at(-1)?.['text']);
  const lastOn = (message: number) =>
    JSON.stringify(telegram.sent.filter((body) => body['message_id'] === message).at(-1) ?? {});

  async function draftOrder(from = person.id): Promise<string> {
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
    await tapOn(null, `p:${product.id}`, { from });
    const [draft] = await rows<{ id: string }>(
      sql`SELECT orders.id FROM orders JOIN customers ON customers.id = orders.customer_id
          WHERE orders.tenant_id = ${tenantA.tenantId} AND customers.telegram_user_id = ${String(from)}`,
    );
    expect(draft).toBeDefined();
    await tapOn(null, `Z:${draft!.id}`, { from });
    return draft!.id;
  }

  async function choose(): Promise<{ paymentId: PaymentId; message: number; orderId: string }> {
    const orderId = await draftOrder();
    await tapOn(null, `gp:${orderId}.TONPAYS_V2`);
    const message = updateSeq;
    const [payment] = await rows<{ id: string }>(
      sql`SELECT id FROM payments WHERE order_id = ${orderId} AND method = 'GATEWAY'`,
    );
    expect(payment, lastOn(message)).toBeDefined();
    await pass();
    return { paymentId: payment!.id as PaymentId, message, orderId };
  }

  async function topupCallback(): Promise<string> {
    await ctx.container.database.db.execute(sql`
      INSERT INTO setting_values (id, tenant_id, setting_key, value, version, updated_at)
      VALUES (${ctx.container.ids.uuid()}, ${tenantA.tenantId}, 'wallet.topup.presets',
              ${JSON.stringify([TOPUP_AMOUNT])}::jsonb, 1, now())
      ON CONFLICT (tenant_id, setting_key)
        DO UPDATE SET value = EXCLUDED.value, version = setting_values.version + 1
    `);
    await tapOn(null, 'o:');
    await tapOn(null, `y:${TOPUP_AMOUNT.amountMinor}`);
    const data = lastOn(updateSeq).match(/"callback_data":"(tp:[^"]+\.TONPAYS_V2)"/u)?.[1];
    expect(data, lastOn(updateSeq)).toBeDefined();
    return data!;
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
    const { paymentId, message, orderId } = await choose();
    await tapOn(message, `gp:${orderId}.TONPAYS_V2`, { id: message });
    await tapOn(message, `gp:${orderId}.TONPAYS_V2`);
    await pass();
    expect(provider.creates).toHaveLength(1);
    expect(
      await rows(sql`
      SELECT tenant_id, actor_type, actor_id, source_surface, correlation_id
      FROM audit_logs WHERE entity_id = ${paymentId} AND action = 'payment.gateway_request'
    `),
    ).toEqual([
      {
        tenant_id: tenantA.tenantId,
        actor_type: 'SYSTEM_JOB',
        actor_id: `telegram-update:${BOT}:${message}`,
        source_surface: 'TELEGRAM',
        correlation_id: expect.any(String),
      },
    ]);
    expect(await moneyMoved()).toEqual(UNPAID);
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

  it('creates exactly one wallet top-up invoice from a pilot admin webhook, including redelivery', async () => {
    const data = await topupCallback();
    await tapOn(null, data);
    const message = updateSeq;
    await pass();
    expect(lastOn(message)).toContain('6104 3378 1234 5678');

    await tapOn(message, data, { id: message });
    await pass();
    expect(provider.creates).toEqual([
      expect.objectContaining({
        mode: 'custom',
        source: 'telegram',
        payer: CUSTOMER,
        amount: 2_500_000,
      }),
    ]);
    const payments = await rows(sql`
      SELECT tenant_id, customer_id, order_id, state, amount, source_surface
      FROM payments WHERE method = 'GATEWAY'
    `);
    expect(payments).toEqual([
      {
        tenant_id: tenantA.tenantId,
        customer_id: customer,
        order_id: null,
        state: 'PENDING',
        amount: BigInt(TOPUP_AMOUNT.amountMinor),
        source_surface: 'TELEGRAM',
      },
    ]);
    expect(await moneyMoved()).toEqual(UNPAID);

    provider.status = 'approved';
    provider.paid = provider.final;
    expect(await deliver('invoice.approved')).toBe('STORED');
    expect(await deliver('invoice.approved')).toBe('DUPLICATE');
    await later();
    await later();
    expect(
      await rows(sql`
      SELECT amount, currency FROM wallet_entries
      WHERE tenant_id = ${tenantA.tenantId} AND customer_id = ${customer}
    `),
    ).toEqual([{ amount: BigInt(TOPUP_AMOUNT.amountMinor), currency: TOPUP_AMOUNT.currency }]);
  });

  it('rechecks the pilot audience on a regular customer purchase and a stale admin top-up button', async () => {
    const orderId = await draftOrder(OTHER_CUSTOMER);
    await tapOn(null, `gp:${orderId}.TONPAYS_V2`, { from: OTHER_CUSTOMER });
    expect(lastReply()).toContain('این روش پرداخت در حال حاضر در دسترس نیست');

    const data = await topupCallback();
    await createAdmin(ctx.container, tenantA, { username: 'other-owner-v2c', roleKeys: ['owner'] });
    await ctx.container.admins.setStatus(tenantA, ownerId, 'DISABLED', ctx.container.clock.now());
    await tapOn(null, data);
    expect(lastOn(updateSeq)).toContain('روش پرداخت را انتخاب کنید');
    expect(lastOn(updateSeq)).not.toContain('TONPAYS_V2');
    await pass();
    expect(provider.calls).not.toContain('POST /invoices/');
    expect(await moneyMoved()).toEqual({ payments: [], entries: [], services: [] });
  });

  it('keeps CUSTOM TELEGRAM separate from the Mini App for the same pilot admin', async () => {
    const orderId = await draftOrder();
    const flag = await ctx.container.featureFlagResolver.resolve(tenantA, 'mini_app');
    await ctx.container.featureFlags.set(tenantA, owner, {
      key: 'mini_app',
      enabled: true,
      expectedVersion: flag.version,
      idempotencyKey: key(),
      reason: 'exercise TonPays channel separation',
    });
    const data = {
      auth_date: String(Math.floor(ctx.container.clock.now().getTime() / 1000)),
      query_id: key(),
      user: JSON.stringify(person),
    };
    const check = Object.entries(data)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, value]) => `${name}=${value}`)
      .join('\n');
    const secret = createHmac('sha256', 'WebAppData').update('000000:seed-token-acme-1').digest();
    const hash = createHmac('sha256', secret).update(check).digest('hex');
    const session = await inject({
      method: 'POST',
      url: MINIAPP_API_PREFIX + miniAppPath(MINIAPP_ROUTES.session, { botInstanceId: BOT }),
      payload: { initData: new URLSearchParams({ ...data, hash }).toString() },
    });
    expect(session.statusCode, session.body).toBe(201);
    const { token } = session.json() as { token: string };
    const requests = [
      { method: 'GET', route: miniAppPath(MINIAPP_ROUTES.orderRoutes, { orderId }) },
      { method: 'POST', route: MINIAPP_ROUTES.walletTopupQuote, payload: { amount: TOPUP_AMOUNT } },
      {
        method: 'POST',
        route: miniAppPath(MINIAPP_ROUTES.orderPayGateway, { orderId }),
        payload: { provider: 'TONPAYS_V2' },
      },
      {
        method: 'POST',
        route: MINIAPP_ROUTES.walletTopup,
        payload: { provider: 'TONPAYS_V2', amount: TOPUP_AMOUNT },
      },
    ] as const;
    for (const [index, request] of requests.entries()) {
      const response = await inject({
        method: request.method,
        url: MINIAPP_API_PREFIX + request.route,
        headers: { authorization: `Bearer ${token}`, 'idempotency-key': ctx.container.ids.uuid() },
        ...('payload' in request ? { payload: request.payload } : {}),
      });
      if (index < 2) {
        expect(response.statusCode, response.body).toBe(request.method === 'GET' ? 200 : 201);
        expect(response.json()).toMatchObject({ routes: expect.any(Array) });
        expect(response.body).not.toContain('TONPAYS_V2');
      } else {
        expect(response.statusCode, response.body).toBe(409);
        expect(response.json()).toMatchObject({ error: { code: 'miniapp.route_unavailable' } });
      }
    }
    await pass();
    expect(provider.calls).not.toContain('POST /invoices/');
    expect(await moneyMoved()).toEqual({ payments: [], entries: [], services: [] });
  });

  it('reports a refused top-up invoice in Telegram without crediting the wallet', async () => {
    provider.refusal = { status: 400, code: 'invoice_creation_disabled' };
    await tapOn(null, await topupCallback());
    const message = updateSeq;
    await pass();
    expect(lastOn(message)).toContain('این روش پرداخت در حال حاضر در دسترس نیست');
    expect(lastOn(message)).toContain('o:');
    expect(lastOn(message)).not.toContain(CARDS[0]);
    expect(await rows(sql`SELECT creation_state FROM gateway_invoices`)).toEqual([
      { creation_state: 'CREATE_FAILED' },
    ]);
    expect((await moneyMoved()).entries).toEqual([]);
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

  it('queues an operator cancellation once and leaves the verdict to the authenticated adapter', async () => {
    const { paymentId } = await choose();
    await later();
    const command = {
      operation: 'CANCEL',
      confirmed: true,
      idempotencyKey: 'operator-v2-test',
    } as const;
    for (let i = 0; i < 2; i++)
      expect(await ctx.container.payments.operate(tenantA, owner, paymentId, command)).toBe(true);
    expect(await moneyMoved()).toEqual(UNPAID);
    expect(
      await rows(sql`SELECT kind FROM gateway_provider_requests WHERE payment_id=${paymentId}`),
    ).toEqual([{ kind: 'CANCEL' }]);
    await pass();
    expect(provider.status).toBe('cancelled');
    expect((await moneyMoved()).entries).toEqual([]);
  });

  it('permits a new operator cancellation only after a definite refusal', async () => {
    const { paymentId } = await choose();
    await later();
    const cancel = (idempotencyKey: string) =>
      ctx.container.payments.operate(tenantA, owner, paymentId, {
        operation: 'CANCEL',
        confirmed: true,
        idempotencyKey,
      });
    provider.refusal = { status: 429, code: 'rate_limited' };
    await cancel('operator-first');
    await expect(cancel('operator-blocked')).rejects.toThrow();
    await pass();
    provider.refusal = null;
    await later();
    await cancel('operator-first');
    await cancel('operator-second');
    expect(
      await rows(
        sql`SELECT count(*)::int AS n FROM gateway_provider_requests WHERE payment_id=${paymentId}`,
      ),
    ).toEqual([{ n: 2 }]);
    await pass();
    expect(provider.status).toBe('cancelled');
    expect((await moneyMoved()).entries).toEqual([]);
  });

  it('keeps a lapsed short payment actionable and schedules a spaced inquiry beyond the automatic budget', async () => {
    const { paymentId, message } = await choose();
    await tapOn(message, `gr:${paymentId}`);
    await sendPhoto('original-short');
    await pass();
    expect(provider.receipts).toHaveLength(1);
    provider.status = 'need_action_less';
    provider.paid = provider.final - 65_003;
    provider.refundUrl = REFUND_URL;
    await later();
    clock.shift((shifted += 26 * 60 * 60_000));
    await pass();
    await later();
    expect((await moneyMoved()).payments).toEqual([{ state: 'UNKNOWN' }]);
    // The receipt announcement retired the original keyboard. Re-enter through
    // checkout, as a customer trying to start another payment would.
    const topup = await topupCallback();
    await tapOn(updateSeq, topup);
    const notice = telegram.sent.at(-1);
    expect(notice?.['text']).toEqual(expect.stringContaining('طبق آخرین استعلام'));
    expect(provider.creates).toHaveLength(1);
    const current = Number(notice?.['sentMessageId'] ?? updateSeq);
    await tapOn(current, `gc:${paymentId}`);
    expect(lastOn(current)).toContain('طبق آخرین استعلام');
    expect(lastOn(current)).toContain(`gq:${paymentId}.withdraw`);
    const read = () =>
      rows(
        sql`SELECT reconcile_inquiry_requested_at IS NOT NULL AS queued FROM gateway_invoices WHERE payment_id=${paymentId}`,
      );
    await tapOn(current, `gq:${paymentId}.withdraw`);
    expect(lastOn(current)).toContain(REFUND_URL);
    clock.shift((shifted += 2 * 60_000));
    await tapOn(current, `gc:${paymentId}`);
    expect(await read()).toEqual([{ queued: true }]);
    provider.status = 'rejected';
    provider.rejection = { code: 'underpaid', user_message: 'x' };
    await pass();
    expect(await read()).toEqual([{ queued: false }]);
    expect(
      await rows(sql`SELECT outcome FROM gateway_invoices WHERE payment_id=${paymentId}`),
    ).toEqual([{ outcome: 'UNSUCCESSFUL' }]);
    expect((await moneyMoved()).entries).toEqual([]);
  });

  it('WWN3DG7P: replaces a stale partial after rejection, leaves money alone and allows a new invoice', async () => {
    const { paymentId, message } = await choose();
    await tapOn(message, `gr:${paymentId}`);
    await sendPhoto('original-short');
    await pass();
    provider.status = 'need_action_less';
    provider.paid = 55156;
    provider.refundUrl = REFUND_URL;
    await later();
    clock.shift((shifted += 26 * 60 * 60_000));
    await pass();
    await later();
    expect((await moneyMoved()).payments).toEqual([{ state: 'UNKNOWN' }]);
    provider.status = 'rejected';
    provider.rejection = { code: 'other', user_message: 'x' };
    provider.refundUrl = null;
    expect(await deliver('invoice.rejected')).toBe('STORED');
    expect(await deliver('invoice.rejected')).toBe('DUPLICATE');
    await later();
    await later();
    expect(
      await rows(
        sql`SELECT provider_status, outcome, tonpays_v2_paid_amount::text AS paid, tonpays_v2_refund_url AS url FROM gateway_invoices WHERE payment_id=${paymentId}`,
      ),
    ).toEqual([{ provider_status: 'rejected', outcome: 'UNSUCCESSFUL', paid: '55156', url: null }]);
    expect(await moneyMoved()).toEqual({
      payments: [{ state: 'FAILED' }],
      entries: [],
      services: [],
    });
    // Page 65: a new refund page may appear independently after closure.
    const recheck = async () => {
      const view = await ctx.container.gatewayPayments.attemptFor(SCOPE, customer, paymentId);
      if (!view) throw new Error('missing invoice');
      await ctx.container.gatewayPayments.requestCheck(SCOPE, view);
      await later();
      return rows(
        sql`SELECT provider_status, outcome, tonpays_v2_refund_url AS url FROM gateway_invoices WHERE payment_id=${paymentId}`,
      );
    };
    provider.refundUrl = REFUND_URL;
    const final = { provider_status: 'rejected', outcome: 'UNSUCCESSFUL' };
    expect(await recheck()).toEqual([{ ...final, url: REFUND_URL }]);
    provider.refundUrl = undefined;
    expect(await recheck()).toEqual([{ ...final, url: REFUND_URL }]);
    provider.status = 'processing';
    provider.rejection = null;
    provider.refundUrl = null;
    expect(await recheck()).toEqual([{ ...final, url: REFUND_URL }]);
    provider.status = 'rejected';
    provider.rejection = { code: 'other', user_message: 'x' };
    expect(await recheck()).toEqual([{ ...final, url: null }]);
    expect(await moneyMoved()).toEqual({
      payments: [{ state: 'FAILED' }],
      entries: [],
      services: [],
    });
    const topup = await topupCallback();
    await tapOn(updateSeq, topup);
    await pass();
    expect(provider.creates).toHaveLength(2);
  });

  it('sends an independent open-invoice notice when a short-paid purchase blocks a new top-up', async () => {
    const { paymentId } = await choose();
    provider.status = 'need_action_less';
    provider.paid = provider.final - 65_003;
    provider.refundUrl = REFUND_URL;
    await later();
    const topup = await topupCallback();
    await tapOn(updateSeq, topup);
    const notice = telegram.sent.at(-1);
    expect(notice?.['text']).toEqual(expect.stringContaining('شما یک فاکتور باز دارید'));
    expect(notice?.['text']).toEqual(expect.stringContaining('65,003'));
    expect(notice?.['text']).toEqual(expect.stringContaining(CARDS[0]));
    expect(notice?.['text']).toEqual(expect.stringContaining('مهلت پرداخت'));
    expect(notice?.['text']).toEqual(expect.stringContaining('کد پیگیری پرداخت'));
    expect(notice?.['text']).not.toEqual(
      expect.stringContaining('مبلغ واریزی شما کمتر از مبلغ فاکتور بود'),
    );
    expect(notice).toHaveProperty('sentMessageId');
    expect(JSON.stringify(notice)).toContain(`gq:${paymentId}.withdraw`);
    expect(JSON.stringify(notice)).not.toContain(REFUND_URL);
    expect(await moneyMoved()).toEqual(UNPAID);
    expect(provider.creates).toHaveLength(1);

    // The worker updates this separate message with the new shortfall without a customer tap.
    const noticeId = Number(notice?.['sentMessageId']);
    provider.paid = provider.final - 31_001;
    await later();
    expect(lastOn(noticeId)).toContain('31,001');
    expect(lastOn(noticeId)).toContain('31001');
    expect(lastOn(noticeId)).not.toContain('65003');
  });

  async function minute() {
    clock.at(new Date(clock.now().getTime() + 60_000));
    await pass();
    await ctx.container.paymentExpirySweep.runOnce(tenantA);
  }

  it('F-01 polls across expiry minute by minute without an expiry webhook', async () => {
    clock.at(clock.now());
    provider.at = clock.now();
    provider.lifetimeMs = 62 * 60_000;
    await choose();
    for (let i = 1; i <= 75; i++) {
      if (i === 60) {
        // Also run the final ordinary slot exactly fifteen seconds before the deadline.
        clock.at(new Date(provider.at.getTime() + 60 * 60_000 - 15_000));
        await pass();
        const [row] = await rows<{ due: Date }>(
          sql`SELECT next_inquiry_at AS due FROM gateway_invoices`,
        );
        expect(new Date(row!.due).getTime()).toBe(provider.at.getTime() + 63 * 60_000);
        clock.at(new Date(provider.at.getTime() + 60 * 60_000));
        await pass();
        await ctx.container.paymentExpirySweep.runOnce(tenantA);
        continue;
      }
      if (i === 63) provider.status = 'expired';
      provider.throttleLookups = i === 63;
      const before = provider.calls.length;
      await minute();
      if (i === 63 || i === 65) expect(provider.calls.length).toBe(before + 1);
      if (i === 64) expect(provider.calls.length).toBe(before);
    }
    expect(await rows(sql`SELECT provider_status, next_inquiry_at FROM gateway_invoices`)).toEqual([
      { provider_status: 'expired', next_inquiry_at: null },
    ]);
    const topup = await topupCallback();
    await tapOn(updateSeq, topup);
    expect(await rows(sql`SELECT id FROM payments WHERE method='GATEWAY'`)).toHaveLength(2);
  }, 90_000);

  it.each([10, 120])(
    'F-01 retains the first send when a 404 arrives %i seconds before expiry and the retry runs too late',
    async (seconds) => {
      clock.at(clock.now());
      provider.drop = true;
      provider.missingStatus = 500;
      const { paymentId } = await choose();
      const [attempt] = await rows<{ expires_at: Date; creation_sent_at: Date }>(
        sql`SELECT expires_at, creation_sent_at FROM payments JOIN gateway_invoices ON payment_id=id WHERE id=${paymentId}`,
      );
      expect(attempt!.creation_sent_at).not.toBeNull();
      const end = new Date(attempt!.expires_at).getTime();
      provider.missingStatus = 404;
      clock.at(new Date(end - seconds * 1000));
      const calls = provider.calls.length;
      await pass();
      expect(provider.calls.slice(calls)).toHaveLength(1);
      expect(provider.calls.at(-1)).toContain(String(provider.lost!['order_id']));
      // Even if the retry had room when scheduled, the worker may not run until expiry.
      clock.at(new Date(end + 5_000));
      await pass();
      await ctx.container.paymentExpirySweep.runOnce(tenantA);
      expect(provider.calls.filter((c) => c === 'POST /invoices/')).toHaveLength(1);
      expect(
        await rows(sql`SELECT creation_state, creation_sent_at, outcome FROM gateway_invoices`),
      ).toEqual([
        {
          creation_state: 'CREATE_UNKNOWN',
          creation_sent_at: attempt!.creation_sent_at,
          outcome: null,
        },
      ]);
      const payments = ctx.container.payments;
      const actions = (
        await payments.operationOptions(tenantA, owner, [
          await payments.get(tenantA, owner, paymentId),
        ])
      ).get(paymentId);
      expect(actions).not.toContain('ARCHIVE');
      expect(actions).toContain('REFRESH');
      await expect(
        payments.assertNoPreviousTelegramInvoice(SCOPE, systemActor('same'), customer),
      ).rejects.toMatchObject({ paymentId });
      provider.creates.push(provider.lost!);
      provider.status = 'expired';
      await minute();
      expect(await rows(sql`SELECT creation_state, provider_status FROM gateway_invoices`)).toEqual(
        [{ creation_state: 'CREATED', provider_status: 'expired' }],
      );
    },
  );

  it.each([false, true])(
    'F-01 ignores a late budget refusal after another worker stamped the send (retry=%s)',
    async (retry) => {
      clock.at(clock.now());
      if (retry) {
        provider.drop = true;
        await choose();
        provider.drop = false;
        clock.at(new Date(clock.now().getTime() + 15_000));
      } else {
        await tapOn(null, `gp:${await draftOrder()}.TONPAYS_V2`);
      }
      const repo = new DrizzleGatewayInvoiceRepository(ctx.container.database.db);
      const snapshot = () =>
        rows(sql`SELECT creation_claimed_until, creation_state, creation_attempts,
        creation_retry_at, creation_sent_at, creation_error_code FROM gateway_invoices`);
      let secondStamp: unknown[] | undefined;
      const budget = vi
        .spyOn(DrizzleGatewayCallBudget.prototype, 'take')
        .mockImplementationOnce(async () => {
          const [claim] = await rows<{ until: Date }>(
            sql`SELECT creation_claimed_until AS until FROM gateway_invoices`,
          );
          const now = new Date(new Date(claim!.until).getTime() + 1);
          clock.at(now);
          await ctx.container.uow.run(tenantA, async (tx) => {
            const [second] = await repo.claimCreating(tenantA, now, 60_000, 1, tx);
            const stamped = await repo.markCreationSent(
              tenantA,
              second!.invoice.paymentId,
              now,
              {
                claimedUntil: new Date(now.getTime() + 60_000),
                holdUntil: new Date(now.getTime() + 105_000),
              },
              tx,
            );
            expect(stamped).toBe(true);
          });
          secondStamp = await snapshot();
          return false;
        });
      try {
        const report = await ctx.container.gatewayPayments.runOnce(tenantA);
        expect(secondStamp).toBeDefined();
        expect(await snapshot()).toEqual(secondStamp);
        expect(report).toMatchObject({ leaseLost: 1, rowFailures: 0, budgetExhausted: false });
        clock.at(new Date(clock.now().getTime() + 6_000));
        await pass();
        expect(provider.calls.filter((call) => call === 'POST /invoices/')).toHaveLength(
          retry ? 1 : 0,
        );
      } finally {
        budget.mockRestore();
      }
    },
  );

  it.each(['created', 'refused', 'throttled', 'reclaimed', 'reclaimed-refused'] as const)(
    'F-01 ignores a stale POST response (%s) after a second worker takes the invoice',
    async (answer) => {
      clock.at(clock.now());
      await tapOn(null, `gp:${await draftOrder()}.TONPAYS_V2`);
      provider.missingStatus = 500;
      const claimedOnly =
        answer === 'reclaimed' || answer === 'throttled' || answer === 'reclaimed-refused';
      if (answer === 'refused' || answer === 'reclaimed-refused')
        provider.refusal = { status: 400, code: 'validation_failed' };
      if (answer === 'throttled') provider.refusal = { status: 429, code: 'throttled' };
      const snapshot = () =>
        rows(sql`SELECT creation_claimed_until, creation_state, creation_attempts,
        creation_retry_at, creation_sent_at, creation_error_code, provider_invoice_id, p.state, p.external_reference
        FROM gateway_invoices g JOIN payments p ON g.payment_id=p.id`);
      let takeover: unknown[] | undefined;
      provider.onCreate = async () => {
        const [claim] = await rows<{ until: Date }>(
          sql`SELECT creation_claimed_until AS until FROM gateway_invoices`,
        );
        clock.at(new Date(new Date(claim!.until).getTime() + 1));
        if (claimedOnly) {
          const repo = new DrizzleGatewayInvoiceRepository(ctx.container.database.db);
          await ctx.container.uow.run(tenantA, (tx) =>
            repo.claimCreating(tenantA, clock.now(), 60_000, 1, tx),
          );
        } else {
          await pass();
        }
        takeover = await snapshot();
      };
      const report = await ctx.container.gatewayPayments.runOnce(tenantA);
      expect(takeover).toMatchObject([
        {
          creation_state: claimedOnly ? 'CREATING' : 'CREATE_UNKNOWN',
          state: 'PENDING',
        },
      ]);
      expect(await snapshot()).toEqual(takeover);
      expect(report).toMatchObject({
        leaseLost: 1,
        rowFailures: 0,
        created: 0,
        createFailed: 0,
        createDeferred: 0,
      });
      expect(
        await rows(
          sql`SELECT action FROM audit_logs WHERE action IN ('gateway_invoice.created', 'gateway_invoice.create_failed', 'payment.gateway_fail')`,
        ),
      ).toEqual([]);
      expect(
        await rows(sql`SELECT id FROM outbox_messages WHERE event_type='PaymentFailed'`),
      ).toEqual([]);
      expect(await rows(sql`SELECT payment_id FROM gateway_invoice_cards`)).toEqual([]);
      expect(await moneyMoved()).toEqual(UNPAID);
    },
  );

  it('F-01 keeps a lost first create open if its same-ID retry is refused', async () => {
    clock.at(clock.now());
    provider.drop = true;
    const { paymentId } = await choose();
    provider.refusal = { status: 400, code: 'validation_failed' };
    clock.at(new Date(clock.now().getTime() + 15_000));
    await pass();
    expect(provider.calls.filter((c) => c === 'POST /invoices/')).toHaveLength(2);
    expect(await moneyMoved()).toEqual(UNPAID);
    await expect(
      ctx.container.payments.assertNoPreviousTelegramInvoice(SCOPE, systemActor('same'), customer),
    ).rejects.toMatchObject({ paymentId });
    provider.creates.push(provider.lost!);
    await minute();
    expect(
      await rows(sql`SELECT creation_state, provider_invoice_id FROM gateway_invoices`),
    ).toEqual([{ creation_state: 'CREATED', provider_invoice_id: INVOICE }]);
  });

  it('F-01 retains uncertainty through a throttled same-ID retry that expires', async () => {
    clock.at(clock.now());
    provider.drop = true;
    const { paymentId } = await choose();
    provider.refusal = { status: 429, code: 'throttled' };
    clock.at(new Date(clock.now().getTime() + 15_000));
    await pass();
    expect(provider.calls.filter((c) => c === 'POST /invoices/')).toHaveLength(2);
    clock.at(new Date(clock.now().getTime() + 75 * 60_000));
    await pass();
    await ctx.container.paymentExpirySweep.runOnce(tenantA);
    expect(
      await rows(
        sql`SELECT creation_state, creation_sent_at IS NOT NULL AS stamped FROM gateway_invoices`,
      ),
    ).toEqual([{ creation_state: 'CREATE_UNKNOWN', stamped: true }]);
    await expect(
      ctx.container.payments.assertNoPreviousTelegramInvoice(SCOPE, systemActor('same'), customer),
    ).rejects.toMatchObject({ paymentId });
  });

  it('F-01 recovers a legacy retry whose first send stamp was already cleared', async () => {
    clock.at(clock.now());
    provider.drop = true;
    const { paymentId } = await choose();
    // In a previous binary the order-ID miss cleared the prior stamp, even though
    // gateway_invoice.create_unknown and the provider order ID remained durable.
    await rows(sql`UPDATE gateway_invoices SET creation_sent_at=NULL, creation_error_code='transport_error'
      WHERE payment_id=${paymentId} AND creation_state='CREATING'`);
    clock.at(new Date(clock.now().getTime() + 75 * 60_000));
    await pass();
    await ctx.container.paymentExpirySweep.runOnce(tenantA);
    expect(await rows(sql`SELECT creation_state, outcome FROM gateway_invoices`)).toEqual([
      { creation_state: 'CREATE_UNKNOWN', outcome: null },
    ]);
    await expect(
      ctx.container.payments.assertNoPreviousTelegramInvoice(SCOPE, systemActor('same'), customer),
    ).rejects.toMatchObject({ paymentId });
    await minute();
    await minute();
    const payments = ctx.container.payments;
    expect(
      (
        await payments.operationOptions(tenantA, owner, [
          await payments.get(tenantA, owner, paymentId),
        ])
      ).get(paymentId),
    ).toContain('CONFIRM_ABSENCE');
  });

  it('F-01 recovers a lost request with one permitted same-order create', async () => {
    clock.at(clock.now());
    provider.drop = true;
    const { paymentId } = await choose();
    provider.drop = false;
    clock.at(new Date(clock.now().getTime() + 15_000));
    await pass();
    expect(provider.creates).toHaveLength(1);
    expect(provider.creates[0]?.['order_id']).toBe(provider.lost!['order_id']);
    expect(
      await rows(sql`SELECT creation_state FROM gateway_invoices WHERE payment_id=${paymentId}`),
    ).toEqual([{ creation_state: 'CREATED' }]);
    expect(await moneyMoved()).toEqual(UNPAID);
  });

  it.each([500, 429, 'legacy', 'spoof'])(
    'F-01 denies absence confirmation for an ambiguous not_found (%s)',
    async (source) => {
      clock.at(clock.now());
      provider.drop = true;
      const { paymentId } = await choose();
      for (let i = 1; i <= 75; i++) await minute();
      const payments = ctx.container.payments;
      const options = async () =>
        (
          await payments.operationOptions(tenantA, owner, [
            await payments.get(tenantA, owner, paymentId),
          ])
        ).get(paymentId);
      expect(await options()).toContain('CONFIRM_ABSENCE');
      if (source === 'legacy') {
        await rows(
          sql`UPDATE gateway_invoices SET last_inquiry_error_code='not_found' WHERE payment_id=${paymentId}`,
        );
      } else {
        provider.missingStatus = source === 'spoof' ? 404 : Number(source);
        if (source === 'spoof') provider.missingCode = 'nexa.tonpays_v2_order_not_found';
        const before = provider.calls.length;
        expect(
          await payments.operate(tenantA, owner, paymentId, {
            operation: 'REFRESH',
            confirmed: true,
            idempotencyKey: key(),
          }),
        ).toBe(true);
        await pass();
        expect(provider.calls.slice(before)).toHaveLength(1);
      }
      expect(await options()).not.toContain('CONFIRM_ABSENCE');
      await expect(
        payments.operate(tenantA, owner, paymentId, {
          operation: 'CONFIRM_ABSENCE',
          confirmed: true,
          idempotencyKey: key(),
          absence: {
            orderId: String(provider.lost!['order_id']),
            supportReference: 'TP-15600',
            noObligation: true,
          },
        }),
      ).rejects.toMatchObject({ code: 'commerce.payment_state_invalid' });
      await expect(
        payments.assertNoPreviousTelegramInvoice(SCOPE, systemActor('same'), customer),
      ).rejects.toMatchObject({ paymentId });
    },
    90_000,
  );

  it.each(['UNKNOWN', 'PENDING'])(
    'A5 records an official other rejection on %s and notifies only the live attempt',
    async (state) => {
      clock.at(clock.now());
      const { paymentId, orderId } = await choose();
      const order = () => rows(sql`SELECT state FROM orders WHERE id=${orderId}`);
      const before = await order();
      const messages = telegram.sent.length;
      if (state === 'UNKNOWN') {
        clock.at(new Date(clock.now().getTime() + 75 * 60_000));
        await rows(sql`UPDATE payments SET state='UNKNOWN' WHERE id=${paymentId}`);
      } else {
        clock.at(new Date(clock.now().getTime() + 2 * 60_000));
      }
      provider.status = 'rejected';
      provider.paid = 55156;
      provider.rejection = { code: 'other', user_message: 'x' };
      expect(
        await ctx.container.payments.operate(tenantA, owner, paymentId, {
          operation: 'REFRESH',
          confirmed: true,
          idempotencyKey: key(),
        }),
      ).toBe(true);
      await pass();
      expect(await moneyMoved()).toEqual({
        payments: [{ state: 'FAILED' }],
        entries: [],
        services: [],
      });
      expect(await order()).toEqual(before);
      expect(
        await rows(
          sql`SELECT id FROM outbox_messages WHERE aggregate_id=${paymentId} AND event_type='PaymentFailed'`,
        ),
      ).toHaveLength(1);
      expect(
        await rows(
          sql`SELECT id FROM audit_logs WHERE entity_id=${paymentId} AND action='payment.gateway_fail'`,
        ),
      ).toHaveLength(1);
      expect(
        await rows(
          sql`SELECT id FROM customer_notifications WHERE subject_id=${paymentId} AND kind='GATEWAY_PAYMENT_FAILED'`,
        ),
      ).toHaveLength(state === 'UNKNOWN' ? 0 : 1);
      if (state === 'UNKNOWN') expect(telegram.sent).toHaveLength(messages);
    },
  );

  it('F-01 keeps lost creates uncertain after 404 and permits customer and audited operator reads', async () => {
    clock.at(clock.now());
    provider.drop = true;
    const { paymentId } = await choose();
    for (let i = 1; i <= 75; i++) await minute();
    expect(await rows(sql`SELECT creation_state, outcome FROM gateway_invoices`)).toEqual([
      { creation_state: 'CREATE_UNKNOWN', outcome: null },
    ]);
    const topup = await topupCallback();
    await tapOn(updateSeq, topup);
    expect(await rows(sql`SELECT id FROM payments WHERE method='GATEWAY'`)).toHaveLength(1);
    expect(lastReply()).toContain('دوباره پرداخت نکنید');
    expect(JSON.stringify(telegram.sent.at(-1))).toContain(`gc:${paymentId}`);
    const calls = provider.calls.length;
    await tapOn(updateSeq, `gc:${paymentId}`);
    await pass();
    expect(provider.calls.slice(calls)).toHaveLength(1);
    expect(provider.calls.at(-1)).toContain(String(provider.lost!['order_id']));
    await expect(
      ctx.container.payments.reconcileGatewayPayment(tenantA, owner, paymentId, {
        to: 'FAILED',
        note: '404',
        idempotencyKey: key(),
      }),
    ).rejects.toThrow();
    await minute();
    provider.drop = false;
    provider.creates.push(provider.lost!);
    provider.status = 'expired';
    const command = { operation: 'REFRESH', confirmed: true, idempotencyKey: key() } as const;
    for (let i = 0; i < 2; i++)
      expect(await ctx.container.payments.operate(tenantA, owner, paymentId, command)).toBe(true);
    await pass();
    expect(await rows(sql`SELECT creation_state, provider_status FROM gateway_invoices`)).toEqual([
      { creation_state: 'CREATED', provider_status: 'expired' },
    ]);
    await tapOn(updateSeq, topup);
    expect(await rows(sql`SELECT id FROM payments WHERE method='GATEWAY'`)).toHaveLength(2);
    expect((await moneyMoved()).entries).toEqual([]);
  }, 90_000);

  it.each(['admin', 'customer and callback'])(
    'F-01 keeps a post-expiry read after early %s checks of an open provider invoice',
    async (source) => {
      clock.at(clock.now());
      provider.at = clock.now();
      provider.lifetimeMs = 65 * 60_000;
      const { paymentId, message } = await choose();
      for (let i = 1; i <= 60; i++) await minute();
      const spent = async () => {
        const [row] = await rows<{ used: number }>(
          sql`SELECT post_deadline_inquiries AS used FROM gateway_invoices`,
        );
        return row!.used;
      };
      const automatic = await spent();
      for (let i = 61; i <= 63; i++) {
        clock.at(new Date(provider.at.getTime() + i * 60_000));
        const before = provider.calls.length;
        if (source === 'admin') {
          expect(
            await ctx.container.payments.operate(tenantA, owner, paymentId, {
              operation: 'REFRESH',
              confirmed: true,
              idempotencyKey: key(),
            }),
          ).toBe(true);
        } else if (i === 63) {
          provider.verification = 'verified';
          expect(await deliver('invoice.verified')).toBe('STORED');
        } else await tapOn(message, `gc:${paymentId}`);
        await pass();
        expect(provider.calls.length).toBe(before + 1);
      }
      expect.soft(await spent()).toBe(automatic);
      const before = provider.calls.length;
      await minute();
      provider.status = 'expired';
      await minute();
      expect(provider.calls.length).toBe(before);
      await minute();
      expect(provider.calls.length).toBe(before + 1);
      expect(
        await rows(
          sql`SELECT provider_status, next_inquiry_at, post_deadline_inquiries FROM gateway_invoices`,
        ),
      ).toEqual([
        {
          provider_status: 'expired',
          next_inquiry_at: null,
          post_deadline_inquiries: automatic + 1,
        },
      ]);
      const topup = await topupCallback();
      await tapOn(updateSeq, topup);
      expect(await rows(sql`SELECT id FROM payments WHERE method='GATEWAY'`)).toHaveLength(2);
      expect((await moneyMoved()).entries).toEqual([]);
    },
    90_000,
  );

  it.each(['fixed', 'moving'])(
    'F-01 bounds automatic reads even if the provider remains pending with a %s expiry',
    async (expiry) => {
      clock.at(clock.now());
      provider.at = clock.now();
      await choose();
      for (let i = 1; i <= 85; i++) {
        if (expiry === 'moving' && i >= 60) provider.lifetimeMs = (i + 2) * 60_000;
        await minute();
      }
      expect(
        await rows(
          sql`SELECT provider_status, next_inquiry_at, post_deadline_inquiries FROM gateway_invoices`,
        ),
      ).toEqual([
        { provider_status: 'pending', next_inquiry_at: null, post_deadline_inquiries: 3 },
      ]);
      const topup = await topupCallback();
      await tapOn(updateSeq, topup);
      expect(await rows(sql`SELECT id FROM payments WHERE method='GATEWAY'`)).toHaveLength(1);
      expect(lastReply()).toContain('دوباره پرداخت نکنید');
    },
    90_000,
  );

  it('F-01 limits repeated post-expiry throttling without bypassing Retry-After', async () => {
    clock.at(clock.now());
    await choose();
    for (let i = 1; i <= 70; i++) {
      if (i === 60) provider.throttleLookups = true;
      const before = provider.calls.length;
      await minute();
      if (i >= 60) expect(provider.calls.length - before).toBe([60, 62, 64].includes(i) ? 1 : 0);
    }
    expect(
      await rows(
        sql`SELECT post_deadline_inquiries, next_inquiry_at, outcome FROM gateway_invoices`,
      ),
    ).toEqual([{ post_deadline_inquiries: 3, next_inquiry_at: null, outcome: null }]);
  }, 90_000);

  it.each(['gc', 'REFRESH'])(
    'F-01 bounds throttled %s beyond the automatic expiry budget and still accepts a fresh request',
    async (operation) => {
      clock.at(clock.now());
      provider.drop = operation === 'gc';
      const { paymentId } = await choose();
      for (let i = 1; i <= 75; i++) await minute();
      const request = async () => {
        if (operation === 'gc') await tapOn(updateSeq, `gc:${paymentId}`);
        else
          expect(
            await ctx.container.payments.operate(tenantA, owner, paymentId, {
              operation: 'REFRESH',
              confirmed: true,
              idempotencyKey: key(),
            }),
          ).toBe(true);
      };
      provider.throttleLookups = true;
      const before = provider.calls.length;
      await request();
      await pass();
      expect(provider.calls.length).toBe(before + 1);
      await minute();
      expect(provider.calls.length).toBe(before + 1);
      for (let i = 0; i < 8; i++) await minute();
      expect(
        await rows(
          sql`SELECT reconcile_inquiry_requested_at, next_inquiry_at, outcome FROM gateway_invoices`,
        ),
      ).toEqual([{ reconcile_inquiry_requested_at: null, next_inquiry_at: null, outcome: null }]);
      expect(provider.calls.length).toBe(before + 1);

      // A new explicit read is allowed, but must wait out the provider's 120 seconds.
      await request();
      await pass();
      expect(provider.calls.length).toBe(before + 2);
      await minute();
      await request();
      provider.throttleLookups = false;
      await pass();
      expect(provider.calls.length).toBe(before + 2);
      await minute();
      expect(provider.calls.length).toBe(before + 3);
      expect(await moneyMoved()).toEqual({
        payments: [{ state: 'EXPIRED' }],
        entries: [],
        services: [],
      });
    },
    90_000,
  );

  it('F-01 requires owner attestation scoped to the missing order and serializes concurrent release', async () => {
    clock.at(clock.now());
    provider.drop = true;
    const { paymentId } = await choose();
    for (let i = 1; i <= 75; i++) await minute();
    const orderId = String(provider.lost!['order_id']);
    const command = {
      operation: 'CONFIRM_ABSENCE',
      confirmed: true,
      idempotencyKey: key(),
      absence: { orderId, supportReference: 'TP-15600', noObligation: true },
    } as const;
    const payments = ctx.container.payments;
    const reader = adminActorFor(
      await createAdmin(ctx.container, tenantA, {
        username: 'observer-f01',
        roleKeys: ['observer'],
      }),
    );
    await expect(payments.operate(tenantA, reader, paymentId, command)).rejects.toThrow();
    await expect(
      payments.operate(tenantA, owner, paymentId, {
        ...command,
        absence: { ...command.absence, orderId: 'NX123456789012345678' },
      }),
    ).rejects.toThrow();
    const topup = () =>
      payments.requestGatewayTopup(SCOPE, systemActor('new-attempt'), customer, {
        idempotencyKey: key(),
        amount: money(250000n, 'IRT'),
        provider: 'TONPAYS_V2',
      });
    const blocked = await Promise.allSettled([
      topup(),
      payments.requestWalletTopupTyped(SCOPE, systemActor('manual'), customer, {
        idempotencyKey: key(),
        provider: 'MANUAL_TRANSFER',
        amount: money(250000n, 'IRT'),
      }),
    ]);
    expect(blocked).toMatchObject([
      { status: 'rejected', reason: { paymentId } },
      { status: 'rejected', reason: { paymentId } },
    ]);
    await expect(
      payments.requestManualTransfer(SCOPE, systemActor('manual-order'), customer, {
        idempotencyKey: key(),
        orderId: await draftOrder(),
      }),
    ).rejects.toMatchObject({ paymentId });
    expect(
      await Promise.all([0, 1].map(() => payments.operate(tenantA, owner, paymentId, command))),
    ).toEqual([true, true]);
    expect(
      await rows(sql`SELECT actor_id, after->>'supportReference' AS ticket, after->>'providerOrderId' AS target FROM audit_logs
      WHERE entity_id=${paymentId} AND action='payment.operations.confirm_absence' AND result='SUCCESS'`),
    ).toEqual([{ actor_id: ownerId, ticket: 'TP-15600', target: orderId }]);
    expect(await moneyMoved()).toEqual({
      payments: [{ state: 'EXPIRED' }],
      entries: [],
      services: [],
    });
    expect(await rows(sql`SELECT outcome FROM gateway_invoices`)).toEqual([
      { outcome: 'UNSUCCESSFUL' },
    ]);
    await Promise.allSettled([topup(), topup()]);
    expect(await rows(sql`SELECT id FROM payments WHERE method='GATEWAY'`)).toHaveLength(2);
  }, 90_000);

  it('F-01 refuses archive without the audited owner declaration even with an unsuccessful marker', async () => {
    provider.drop = true;
    const { paymentId } = await choose();
    for (let i = 1; i <= 70; i++) await minute();
    await rows(
      sql`UPDATE gateway_invoices SET outcome='UNSUCCESSFUL', outcome_at=now() WHERE payment_id=${paymentId}`,
    );
    const archive = () =>
      ctx.container.payments.operate(tenantA, owner, paymentId, {
        operation: 'ARCHIVE',
        confirmed: true,
        idempotencyKey: key(),
      });
    await expect(archive()).rejects.toMatchObject({ code: 'commerce.payment_state_invalid' });
    // Absence of a transport error is not proof of absence either.
    await rows(
      sql`UPDATE gateway_invoices SET last_inquiry_error_code=NULL WHERE payment_id=${paymentId}`,
    );
    await expect(archive()).rejects.toMatchObject({ code: 'commerce.payment_state_invalid' });
  }, 90_000);

  it('F-01 keeps a signed approval received after an administrative closure visible for review', async () => {
    provider.drop = true;
    const { paymentId } = await choose();
    for (let i = 1; i <= 70; i++) await minute();
    const orderId = String(provider.lost!['order_id']);
    await ctx.container.payments.operate(tenantA, owner, paymentId, {
      operation: 'CONFIRM_ABSENCE',
      confirmed: true,
      idempotencyKey: key(),
      absence: { orderId, supportReference: 'TP-15601', noObligation: true },
    });
    const listed = async (workspace: 'active' | 'archived') =>
      (
        await ctx.container.paymentOperations.list(tenantA, owner, { search: { workspace } }, {})
      ).items.map((item) => item.id);
    const alerts = async () =>
      (await ctx.container.paymentOperations.attention(tenantA, owner, {})).totals.PROVIDER_ERROR;
    expect(await alerts()).toBe(1);
    await ctx.container.payments.operate(tenantA, owner, paymentId, {
      operation: 'ARCHIVE',
      confirmed: true,
      idempotencyKey: key(),
    });
    expect(await listed('archived')).toEqual([paymentId]);
    expect(await listed('active')).toEqual([]);
    expect(await alerts()).toBe(0);
    provider.creates.push(provider.lost!);
    provider.status = 'approved';
    provider.paid = provider.final;
    expect(await deliver('invoice.approved')).toBe('STORED');
    // No provider_invoice_id is known yet. The signed inbox alone must reopen visibility.
    expect(await listed('archived')).toEqual([]);
    expect(await alerts()).toBe(1);
    expect(await listed('active')).toEqual([paymentId]);
    await minute();
    await minute();
    expect(
      await rows(
        sql`SELECT late_completion_observed_at IS NOT NULL AS review FROM gateway_invoices`,
      ),
    ).toEqual([{ review: true }]);
    expect(await listed('active')).toEqual([paymentId]);
    expect(await moneyMoved()).toEqual({
      payments: [{ state: 'EXPIRED' }],
      entries: [],
      services: [],
    });
  }, 90_000);

  it('F-01 keeps expired invoices with provider receipts or competing signed approvals blocked', async () => {
    const { paymentId } = await choose();
    provider.receipts.push({
      file: 'https://api.tonpays.org/media/v2.jpg',
      created_at: provider.at.toISOString(),
    });
    provider.status = 'expired';
    await later();
    expect(await rows(sql`SELECT last_inquiry_error_code FROM gateway_invoices`)).toEqual([
      { last_inquiry_error_code: 'nexa.tonpays_v2_expiry_review' },
    ]);
    provider.receipts = [];
    provider.throttleLookups = true;
    await later(12);
    expect(
      await rows(sql`SELECT inquiry_not_before IS NOT NULL AS paused FROM gateway_invoices`),
    ).toEqual([{ paused: true }]);
    provider.throttleLookups = false;
    await later(12);
    expect(await rows(sql`SELECT last_inquiry_error_code FROM gateway_invoices`)).toEqual([
      { last_inquiry_error_code: 'nexa.tonpays_v2_expiry_review' },
    ]);
    expect(
      await rows(
        sql`SELECT after FROM audit_logs WHERE entity_id=${paymentId} AND action='gateway_invoice.tonpays_v2_receipt_seen'`,
      ),
    ).toEqual([{ after: { receiptObserved: true } }]);
    const check = () =>
      ctx.container.payments.assertNoPreviousTelegramInvoice(SCOPE, systemActor('same'), customer);
    await expect(check()).rejects.toMatchObject({ paymentId });
    const topup = await topupCallback();
    await tapOn(updateSeq, topup);
    expect(JSON.stringify(telegram.sent.at(-1))).toContain(`gc:${paymentId}`);
    provider.status = 'approved';
    provider.paid = provider.final;
    expect(await deliver('invoice.approved')).toBe('STORED');
    await expect(check()).rejects.toMatchObject({ paymentId });
    expect((await moneyMoved()).entries).toEqual([]);
  });

  it('F-01 preserves paid rial through a contradictory pending zero and later expiry', async () => {
    const { paymentId } = await choose();
    provider.status = 'need_action_less';
    provider.paid = 55156;
    await later();
    provider.status = 'pending';
    provider.paid = 0;
    await later(12);
    expect(
      await rows(
        sql`SELECT provider_status,tonpays_v2_paid_amount::text AS paid,last_inquiry_error_code FROM gateway_invoices`,
      ),
    ).toEqual([
      {
        provider_status: 'need_action_less',
        paid: '55156',
        last_inquiry_error_code: 'nexa.tonpays_v2_amount_review',
      },
    ]);
    provider.status = 'expired';
    await later(12);
    await expect(
      ctx.container.payments.assertNoPreviousTelegramInvoice(SCOPE, systemActor('same'), customer),
    ).rejects.toMatchObject({ paymentId });
    expect(
      await rows(
        sql`SELECT tonpays_v2_paid_amount::text AS paid,last_inquiry_error_code FROM gateway_invoices`,
      ),
    ).toEqual([{ paid: '55156', last_inquiry_error_code: 'nexa.tonpays_v2_expiry_review' }]);
    provider.status = 'rejected';
    provider.rejection = { code: 'other', user_message: 'x' };
    provider.paid = 55156;
    await later(12);
    await expect(
      ctx.container.payments.assertNoPreviousTelegramInvoice(SCOPE, systemActor('same'), customer),
    ).resolves.toBeUndefined();
    expect((await moneyMoved()).entries).toEqual([]);
  });

  it('lets an unpaid purchase past its deadline stop blocking a fresh top-up invoice', async () => {
    const { paymentId } = await choose();
    clock.shift((shifted += 120 * 60_000));
    const topup = await topupCallback();
    await tapOn(updateSeq, topup);
    expect(provider.creates).toHaveLength(1);
    expect(await rows(sql`SELECT id FROM payments WHERE method='GATEWAY'`)).toEqual([
      { id: paymentId },
    ]);
    provider.status = 'expired';
    await pass();
    expect(
      await rows(sql`SELECT provider_status FROM gateway_invoices WHERE payment_id=${paymentId}`),
    ).toEqual([{ provider_status: 'expired' }]);

    await tapOn(updateSeq, topup);
    const issued = await rows<{ id: string; order_id: string | null }>(
      sql`SELECT id, order_id FROM payments WHERE method = 'GATEWAY' AND id <> ${paymentId}`,
    );
    expect(issued).toEqual([{ id: expect.any(String), order_id: null }]);
    expect(lastReply()).not.toContain('شما یک فاکتور باز دارید');
  });

  it('asks for the V2 remainder after the original receipt and binds the next receipt to that ask', async () => {
    const { paymentId, message } = await choose();
    await tapOn(message, `gr:${paymentId}`);
    expect(lastReply()).toContain('لطفاً تصویر رسید واریز را همین‌جا بفرستید');
    await sendPhoto('original');
    expect(lastReply()).toContain('رسید شما دریافت شد');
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
    await tapOn(step, `gc:${paymentId}`);
    expect(lastReply()).toContain('مبلغ واریزی شما کمتر از مبلغ فاکتور بود');
    expect(screen).toContain('65,003');
    expect(screen).toContain('65003');
    expect(screen).toContain(CARDS[0]);
    const withdrawAction = `gq:${paymentId}.withdraw`;
    expect(screen).toContain(withdrawAction);
    expect(screen).toContain('انصراف و درخواست بازگشت وجه');
    expect(screen).not.toContain(REFUND_URL);
    await tapOn(step, withdrawAction);
    expect(lastOn(step)).toContain('تأیید و ادامه در تون‌پیز');
    expect(lastOn(step)).toContain(REFUND_URL);
    await tapOn(step, `gc:${paymentId}`);
    expect(lastOn(step)).not.toContain(REFUND_URL);
    const remainderAction = screen.match(/gr:[^".]+\.r[0-9a-z]+/)?.[0];
    expect(remainderAction).toBeDefined();
    expect(screen).toContain(`gc:${paymentId}`);
    expect(provider.receipts).toHaveLength(1);
    expect(await moneyMoved()).toEqual(UNPAID);

    await later();
    await tapOn(message, `gr:${paymentId}`);
    expect(lastOn(message)).toContain('وضعیت این فاکتور تغییر کرده است');
    expect(lastOn(message)).not.toContain('callback_data');
    expect(lastReply()).not.toContain('لطفاً تصویر رسید واریز را همین‌جا بفرستید');
    provider.paid = provider.final - 31_001;
    await later();
    await tapOn(step, remainderAction!);
    expect(lastReply()).not.toContain('لطفاً تصویر رسید واریز را همین‌جا بفرستید');
    const newRemainderAction = lastOn(step).match(/gr:[^".]+\.r[0-9a-z]+/)?.[0];
    expect(newRemainderAction).toBeDefined();
    expect(newRemainderAction).not.toBe(remainderAction);
    expect(lastOn(step)).toContain('31001');

    await later();
    await tapOn(step, newRemainderAction!);
    expect(lastReply()).toContain('لطفاً تصویر رسید واریز را همین‌جا بفرستید');
    await sendPhoto('supplemental');
    expect(lastReply()).toContain('رسید شما دریافت شد');
    await tapOn(step, `gc:${paymentId}`);
    expect(lastReply()).toContain('رسید مابقی شما برای تون‌پی ارسال شد');
    const beforeRepeatedTap = telegram.sent.length;
    await tapOn(step, newRemainderAction!);
    expect(JSON.stringify(telegram.sent.slice(beforeRepeatedTap))).not.toContain(
      'لطفاً تصویر رسید واریز را همین‌جا بفرستید',
    );
    await pass();
    expect(provider.receipts).toHaveLength(2);
    expect(await moneyMoved()).toEqual(UNPAID);
  });

  it('edits an obsolete receipt keyboard during review and opens supplemental capture separately', async () => {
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
    await tapOn(message, `gr:${paymentId}`);
    await sendPhoto('original');
    await pass();
    await later();
    await tapOn(message, `gr:${paymentId}`);
    expect(lastReply()).not.toContain('لطفاً تصویر رسید واریز را همین‌جا بفرستید');
    expect(lastOn(message)).toContain(`"callback_data":"gr:${paymentId}.options"`);
    expect(lastOn(message)).not.toContain(`"callback_data":"gr:${paymentId}"`);
    expect(lastOn(message)).not.toContain(`"callback_data":"gr:${paymentId}.supplement"`);

    await tapOn(message, `gr:${paymentId}.options`);
    expect(lastReply()).toContain('رسید تکمیلی');
    const optionsMessage = Number(telegram.sent.at(-1)?.['sentMessageId']);
    await tapOn(optionsMessage, `gr:${paymentId}.supplement`);
    expect(lastReply()).toContain('لطفاً تصویر رسید واریز را همین‌جا بفرستید');
    await handle({
      message: {
        message_id: updateSeq + 1,
        date: 0,
        chat,
        from: person,
        document: {
          file_id: 'gif',
          file_unique_id: 'gif',
          mime_type: 'image/gif',
          file_size: 4_096,
        },
      },
    });
    expect(lastReply()).toContain('JPEG، PNG و WebP');
    expect(provider.receipts).toHaveLength(1);
    await sendPhoto('extra-evidence');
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
      expect(screen).toContain('این روش پرداخت در حال حاضر در دسترس نیست');
      expect(screen).toContain('pm:');
      expect(screen).not.toContain(code);
      expect(
        await rows(sql`SELECT creation_state, creation_error_code FROM gateway_invoices`),
      ).toEqual([{ creation_state: 'CREATE_FAILED', creation_error_code: code }]);
    },
  );
});
