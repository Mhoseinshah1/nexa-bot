import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  COMMERCE_ERROR_CODES,
  EMPTY_PRODUCT_DISPLAY,
  isNexaError,
  money,
  paymentTrackingCode,
  TELEGRAM_SECRET_TOKEN_HEADER,
  type ActorContext,
  type BotInstanceId,
  type CorrelationId,
  type PanelId,
  type PaymentGatewayConfig,
  type PaymentId,
  type ProductCategoryId,
  type ProductId,
  type UserId,
} from '@nexa/contracts';
import { CATALOGUE_FA } from '@nexa/i18n';
import type { ApiApp } from '../../apps/api/src/bootstrap';
import { seed, SEED_IDS } from '../../apps/api/src/infrastructure/persistence/seed';
import { DrizzleProductRepository } from '../../apps/api/src/modules/commerce/catalog/infrastructure/drizzle-product.repository';
import { DrizzleGatewayInvoiceRepository } from '../../apps/api/src/modules/commerce/payments/infrastructure/drizzle-gateway-invoice.repository';
import {
  STARS_CHARGE_REFUNDED_CODE,
  STARS_CHARGE_UNMATCHED_CODE,
} from '../../apps/api/src/modules/commerce/payments/application/telegram-stars-payment.service';
import { startFakeMarzban, type FakeMarzban } from '../support/fake-marzban';
import {
  createApiApp,
  adminActorFor,
  createAdmin,
  migrateOnce,
  resetDatabase,
  tenantA,
  tenantB,
  testConfig,
  validatePanelConnection,
} from './harness';

/**
 * Package A — Telegram Stars, end to end (`docs/package-a-telegram-stars-audit.md`, brief A9).
 *
 * The real API app and container over a real database. Telegram is a recording fake: the
 * worker's `sendInvoice`, the webhook's `answerPreCheckoutQuery` and every customer reply
 * land in `calls`. Stars payments arrive exactly as Telegram delivers them — as bot
 * updates POSTed to the bot's own authenticated webhook — so the interception in the
 * webhook, the pre-checkout validation, the record under the row lock and the one
 * settlement path are all the production code.
 */

const WEBHOOK_SECRET = 'a-sufficiently-long-secret-for-stars';
const BOT_A = SEED_IDS.botA1 as BotInstanceId;
const BOT_A2 = SEED_IDS.botA2 as BotInstanceId;
const BOT_B = SEED_IDS.botB1 as BotInstanceId;
const MARYAM = 910910;
const REZA = 920920;
/**
 * 1 Star = 1,300 Toman, the owner's `toman_per_star` — reached, since spec §8, only through
 * the central rate: 130,000 Toman per USDT over 100 Stars per USDT. No manual rate exists.
 */
const USDT_TOMAN = 130_000n;
const STARS_PER_USDT = '100';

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

interface Call {
  readonly method: string;
  readonly token: string;
  readonly body: Record<string, unknown>;
}

describe('Telegram Stars (Package A)', () => {
  let api: ApiApp;
  let telegram: Server;
  let calls: Call[] = [];
  let reply: (method: string, response: ServerResponse) => void;
  let panel: FakeMarzban | null = null;
  let owner: ActorContext;
  let maryam: UserId;
  let updateId = 50_000;
  let messageId = 700;

  const inject = (options: Record<string, unknown>) =>
    api.app
      .getHttpAdapter()
      .getInstance()
      .inject(options as never);

  const systemActor = (correlationId: string): ActorContext => ({
    type: 'SYSTEM_JOB',
    id: null,
    label: 'telegram-update:test',
    surface: 'TELEGRAM',
    correlationId: correlationId as CorrelationId,
  });

  const defaultReply = (method: string, response: ServerResponse) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    const result =
      method === 'answerPreCheckoutQuery' || method === 'answerCallbackQuery'
        ? true
        : { message_id: (messageId += 1) };
    response.end(JSON.stringify({ ok: true, result }));
  };

  beforeAll(async () => {
    telegram = createServer((request: IncomingMessage, response: ServerResponse) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        const [, tokenPart = '', method = ''] = (request.url ?? '').split('/');
        let body: Record<string, unknown>;
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
        } catch {
          body = {};
        }
        calls.push({ method, token: tokenPart.replace(/^bot/u, ''), body });
        reply(method, response);
      });
    });
    await new Promise<void>((resolve) => telegram.listen(0, '127.0.0.1', resolve));
    const address = telegram.address();
    if (address === null || typeof address === 'string') throw new Error('no address');
    const config = testConfig({
      TELEGRAM_WEBHOOK_ENABLED: 'true',
      TELEGRAM_WEBHOOK_SECRET: WEBHOOK_SECRET,
      TELEGRAM_API_BASE_URL: `http://127.0.0.1:${String(address.port)}`,
      PANEL_HTTP_ALLOW_LOOPBACK: 'true',
    });
    await migrateOnce(config.DATABASE_URL);
    api = await createApiApp(config);
  }, 120_000);

  afterAll(async () => {
    // Brief A6, over every case in this file: nothing ever asked Telegram to refund Stars.
    expect(calls.some((call) => call.method === 'refundStarPayment')).toBe(false);
    await panel?.close();
    await api?.close();
    await new Promise<void>((resolve) => telegram.close(() => resolve()));
  });

  beforeEach(async () => {
    await panel?.close();
    panel = null;
    await resetDatabase(api.container.database.db);
    await seed(api.container.database.db, api.container.cipher);
    api.container.setInstallationTenant(tenantA.tenantId);
    calls = [];
    reply = defaultReply;
    owner = adminActorFor(
      await createAdmin(api.container, tenantA, { username: 'owner-stars', roleKeys: ['owner'] }),
    );
    maryam = await customer(MARYAM);
  });

  // -------------------------------------------------------------------------------------
  // Fixtures
  // -------------------------------------------------------------------------------------

  async function customer(telegramUserId: number, bot: BotInstanceId = BOT_A, scope = tenantA) {
    return (
      await api.container.customers.resolveFromUpdate(scope, systemActor(`r-${telegramUserId}`), {
        intake: 'INTERNAL',
        idempotencyKey: `resolve-${String(telegramUserId)}-${bot}`,
        telegramUserId: String(telegramUserId),
        from: { id: telegramUserId, first_name: 'Customer' },
        botInstanceId: bot,
      })
    ).customer.id;
  }

  async function configureStars(
    config: Partial<PaymentGatewayConfig> & {
      readonly providerUnitRateMinor?: bigint | null;
      readonly customerFeeBasisPoints?: number;
    } = {},
    scope = tenantA,
    actor = owner,
  ) {
    return api.container.paymentGateways.configure(scope, actor, {
      idempotencyKey: `stars-cfg-${JSON.stringify(config, (_k, v: unknown) => (typeof v === 'bigint' ? String(v) : v))}`,
      provider: 'TELEGRAM_STARS',
      config: { ...OPEN_ROUTE, ...config },
    });
  }

  async function setSetting(key: 'stars.per_usdt', value: string) {
    const current = await api.container.settingsService.get(tenantA, owner, key);
    return api.container.settingsService.set(tenantA, owner, {
      key,
      value,
      expectedVersion: current.version,
      idempotencyKey: `setting-${String((updateId += 1))}`,
    });
  }

  async function centralFxOn() {
    const current = await api.container.featureFlagResolver.resolve(tenantA, 'central_fx');
    if (current.enabled) return;
    await api.container.featureFlags.set(tenantA, owner, {
      key: 'central_fx',
      enabled: true,
      expectedVersion: current.version,
      idempotencyKey: `flag-${String((updateId += 1))}`,
      reason: 'Telegram Stars integration test.',
    });
  }

  /** The central USDT quote, stored as the refresh lane would store it (fetched now). */
  async function storeQuote(tomanPerUsdt: bigint) {
    await api.container.database.db.execute(
      sql`INSERT INTO fx_quotes (tenant_id, base_asset, quote_currency, rate_mantissa, rate_scale,
                                 source, fetched_at, quote_id, policy_version)
          VALUES (${tenantA.tenantId}, 'USDT', 'IRT', ${tomanPerUsdt}, 0, 'NOBITEX', now(),
                  ${`v1:NOBITEX:USDT-IRT:${String(tomanPerUsdt)}e-0:-:${String(Date.now())}`}, 1)
          ON CONFLICT (tenant_id, base_asset, quote_currency) DO UPDATE
            SET rate_mantissa = EXCLUDED.rate_mantissa, fetched_at = EXCLUDED.fetched_at,
                quote_id = EXCLUDED.quote_id`,
    );
  }

  async function enableStars(config: Parameters<typeof configureStars>[0] = {}) {
    await configureStars(config);
    await centralFxOn();
    await setSetting('stars.per_usdt', STARS_PER_USDT);
    await storeQuote(USDT_TOMAN);
    await api.container.paymentGateways.setStatus(tenantA, owner, {
      idempotencyKey: `stars-on-${String((updateId += 1))}`,
      provider: 'TELEGRAM_STARS',
      status: 'ACTIVE',
    });
  }

  const inBot = (bot: BotInstanceId = BOT_A) => ({ ...tenantA, botInstanceId: bot });

  const topup = (amountMinor: bigint, key = `stars-topup-${String((updateId += 1))}`) =>
    api.container.payments.requestGatewayTopup(inBot(), systemActor(key), maryam, {
      idempotencyKey: key,
      amount: money(amountMinor, 'IRT'),
      provider: 'TELEGRAM_STARS',
    });

  async function rows<T>(query: ReturnType<typeof sql>): Promise<T[]> {
    return (await api.container.database.db.execute(query)).rows as T[];
  }

  async function invoiceOf(paymentId: string) {
    const [row] = await rows<{
      provider_order_id: string;
      provider_invoice_id: string | null;
      provider_unit: string;
      sent_amount: string;
      conversion_rate_minor: string | null;
      conversion_policy: string;
      fx_rate_mantissa: string | null;
      bot_instance_id: string | null;
      provider_charge_id: string | null;
      provider_paid: boolean | null;
      creation_state: string;
      outcome: string | null;
      late_completion_observed_at: Date | null;
    }>(
      sql`SELECT provider_order_id, provider_invoice_id, provider_unit, sent_amount::text AS sent_amount,
                 conversion_rate_minor::text AS conversion_rate_minor, conversion_policy,
                 fx_rate_mantissa::text AS fx_rate_mantissa, bot_instance_id,
                 provider_charge_id, provider_paid, creation_state, outcome, late_completion_observed_at
          FROM gateway_invoices WHERE payment_id = ${paymentId}`,
    );
    if (row === undefined) throw new Error('no invoice');
    return row;
  }

  const paymentState = async (paymentId: string) =>
    (await rows<{ state: string }>(sql`SELECT state FROM payments WHERE id = ${paymentId}`))[0]
      ?.state;

  const ledger = () =>
    rows<{ reason: string; amount: string; payment_id: string | null }>(
      sql`SELECT reason, amount::text AS amount, payment_id FROM wallet_entries
          WHERE tenant_id = ${tenantA.tenantId} AND customer_id = ${maryam} ORDER BY reason`,
    );

  const opsCodes = async () =>
    (
      await rows<{ code: string }>(
        sql`SELECT code FROM operational_events WHERE tenant_id = ${tenantA.tenantId} ORDER BY first_seen_at`,
      )
    ).map((row) => row.code);

  /** Runs the worker's gateway pass: the invoice goes out through the fake Telegram. */
  const worker = () => api.container.gatewayPayments.runOnce(tenantA);

  const webhook = (bot: BotInstanceId, update: Record<string, unknown>) =>
    inject({
      method: 'POST',
      url: `/telegram/webhook/${bot}`,
      headers: { [TELEGRAM_SECRET_TOKEN_HEADER]: WEBHOOK_SECRET },
      payload: { update_id: (updateId += 1), ...update },
    });

  const preCheckout = (
    payload: string,
    totalAmount: number,
    options: { from?: number; currency?: string; bot?: BotInstanceId } = {},
  ) =>
    webhook(options.bot ?? BOT_A, {
      pre_checkout_query: {
        id: `pcq-${String(updateId)}`,
        from: { id: options.from ?? MARYAM, is_bot: false, first_name: 'Customer' },
        currency: options.currency ?? 'XTR',
        total_amount: totalAmount,
        invoice_payload: payload,
      },
    });

  const successfulPayment = (
    payload: string,
    totalAmount: number,
    chargeId: string,
    options: { from?: number; currency?: string; bot?: BotInstanceId } = {},
  ) =>
    webhook(options.bot ?? BOT_A, {
      message: {
        message_id: (messageId += 1),
        date: 0,
        chat: { id: options.from ?? MARYAM, type: 'private' },
        from: { id: options.from ?? MARYAM, is_bot: false, first_name: 'Customer' },
        successful_payment: {
          currency: options.currency ?? 'XTR',
          total_amount: totalAmount,
          invoice_payload: payload,
          telegram_payment_charge_id: chargeId,
          provider_payment_charge_id: '',
        },
      },
    });

  const lastAnswer = () => {
    const answers = calls.filter((call) => call.method === 'answerPreCheckoutQuery');
    return answers[answers.length - 1]?.body;
  };

  /** A created Stars top-up attempt: requested, invoiced by the worker. */
  async function invoicedTopup(amountMinor = 100_000n) {
    const attempt = await topup(amountMinor);
    await worker();
    const invoice = await invoiceOf(attempt.payment.id);
    return { attempt, invoice, stars: Number(invoice.sent_amount) };
  }

  // =====================================================================================

  describe('the route (A1)', () => {
    it('starts disabled, and cannot be switched on while nothing could price it (spec §8: the central rate only)', async () => {
      const [route] = await rows<{ status: string; provider_unit_rate_minor: string | null }>(
        sql`SELECT status, provider_unit_rate_minor::text AS provider_unit_rate_minor
            FROM payment_gateways WHERE tenant_id = ${tenantA.tenantId} AND provider = 'TELEGRAM_STARS'`,
      );
      expect(route).toEqual({ status: 'DISABLED', provider_unit_rate_minor: null });

      const refused = await api.container.paymentGateways
        .setStatus(tenantA, owner, {
          idempotencyKey: 'stars-on-no-rate',
          provider: 'TELEGRAM_STARS',
          status: 'ACTIVE',
        })
        .catch((error: unknown) => error);
      expect(isNexaError(refused) && refused.code).toBe(
        COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_UNAVAILABLE,
      );
      expect(isNexaError(refused) && refused.details).toMatchObject({
        reason: 'FX_UNAVAILABLE',
        detail: 'DISABLED',
      });

      await enableStars();
      const [enabled] = await rows<{ status: string; provider_unit_rate_minor: string | null }>(
        sql`SELECT status, provider_unit_rate_minor::text AS provider_unit_rate_minor
            FROM payment_gateways WHERE tenant_id = ${tenantA.tenantId} AND provider = 'TELEGRAM_STARS'`,
      );
      // Enabled with no manual rate at all.
      expect(enabled).toEqual({ status: 'ACTIVE', provider_unit_rate_minor: null });
    });

    it('is created DISABLED by the boot reconcile for a tenant that has no row', async () => {
      await api.container.database.db.execute(
        sql`DELETE FROM payment_gateways WHERE tenant_id = ${tenantA.tenantId} AND provider = 'TELEGRAM_STARS'`,
      );
      const written = await api.container.paymentGatewayProvisioning.ensureDefaults(
        tenantA,
        'IRT',
        new Date(),
      );
      expect(written).toBe(1);
      const [route] = await rows<{ status: string; provider_unit_rate_minor: string | null }>(
        sql`SELECT status, provider_unit_rate_minor::text AS provider_unit_rate_minor
            FROM payment_gateways WHERE tenant_id = ${tenantA.tenantId} AND provider = 'TELEGRAM_STARS'`,
      );
      expect(route).toEqual({ status: 'DISABLED', provider_unit_rate_minor: null });
    });

    it('refuses a manual rate on the Stars route (spec §8) and on a route that has no conversion', async () => {
      await enableStars();
      const stars = await configureStars({ providerUnitRateMinor: 1_300n }).catch(
        (error: unknown) => error,
      );
      expect(isNexaError(stars) && stars.code).toBe(COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID);
      // Clearing one (a legacy value) is harmless and accepted on the enabled route.
      await configureStars({ providerUnitRateMinor: null });

      const onTonPays = await api.container.paymentGateways
        .configure(tenantA, owner, {
          idempotencyKey: 'tonpays-rate',
          provider: 'TONPAYS',
          config: { ...OPEN_ROUTE, providerUnitRateMinor: 5n },
        })
        .catch((error: unknown) => error);
      expect(isNexaError(onTonPays) && onTonPays.code).toBe(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
      );
    });

    it('is refused outside a bot: there is no chat to send the invoice to', async () => {
      await enableStars();
      const refused = await api.container.payments
        .requestGatewayTopup(tenantA, systemActor('no-bot'), maryam, {
          idempotencyKey: 'no-bot',
          amount: money(100_000n, 'IRT'),
          provider: 'TELEGRAM_STARS',
        })
        .catch((error: unknown) => error);
      expect(isNexaError(refused) && refused.code).toBe(
        COMMERCE_ERROR_CODES.PAYMENT_METHOD_UNAVAILABLE,
      );
    });
  });

  describe('the conversion and the invoice (A1, A2)', () => {
    it('asks for ceil(payable / (usdt rate / ratio)) Stars, snapshots the central rate and bot, and sends one XTR price with no provider token', async () => {
      // 5% fee: principal 100,000 + fee 5,000 = payable 105,000; 130,000 / 100 = 1,300 Toman
      // per Star; 105,000 / 1,300 = 80.77 → 81.
      await enableStars({ customerFeeBasisPoints: 500 });
      const { attempt, invoice } = await invoicedTopup(100_000n);

      expect(String(attempt.payment.amount.amountMinor)).toBe('100000');
      expect(attempt.payment.customerFee?.payable.amountMinor).toBe(105_000n);
      expect(invoice).toMatchObject({
        provider_unit: 'XTR',
        sent_amount: '81',
        conversion_policy: 'CENTRAL_FX',
        conversion_rate_minor: null,
        fx_rate_mantissa: '130000',
        bot_instance_id: BOT_A,
        creation_state: 'CREATED',
      });
      expect(invoice.provider_order_id).toMatch(/^[0-9a-f]{32}$/u);

      const sent = calls.filter((call) => call.method === 'sendInvoice');
      expect(sent).toHaveLength(1);
      const body = sent[0]!.body;
      expect(body).toMatchObject({
        chat_id: String(MARYAM),
        payload: invoice.provider_order_id,
        currency: 'XTR',
        provider_token: '',
        prices: [{ label: CATALOGUE_FA['bot.payment.stars_price_label'], amount: 81 }],
        title: CATALOGUE_FA['bot.payment.stars_invoice_title'],
        description: CATALOGUE_FA['bot.payment.stars_invoice_description'],
      });
      // No tips, shipping, flexible price or subscription: exactly the fields above.
      expect(Object.keys(body).sort()).toEqual(
        [
          'chat_id',
          'currency',
          'description',
          'payload',
          'prices',
          'provider_token',
          'title',
        ].sort(),
      );
      // Sent with the token of the bot the customer is talking to.
      const [botRow] = await rows<{ id: string }>(
        sql`SELECT id FROM bot_instances WHERE id = ${BOT_A}`,
      );
      expect(botRow).toBeDefined();
      expect(invoice.provider_invoice_id).toMatch(/^message:\d+:\d+$/u);
    });

    it('keeps an open invoice at the rate it was issued at when the central rate moves, and the row refuses a rewrite', async () => {
      await enableStars();
      const { attempt, invoice } = await invoicedTopup(100_000n);
      expect(invoice.sent_amount).toBe('77'); // 100,000 / 1,300 = 76.92 → 77

      await storeQuote(100_000n); // 1,000 Toman per Star now
      const after = await invoiceOf(attempt.payment.id);
      expect(after.sent_amount).toBe('77');
      expect(after.fx_rate_mantissa).toBe('130000');

      const refusal = (query: ReturnType<typeof sql>) =>
        api.container.database.db.execute(query).then(
          () => 'accepted',
          (error: unknown) => String((error as { cause?: { message?: string } }).cause?.message),
        );
      expect(
        await refusal(
          sql`UPDATE gateway_invoices SET sent_amount = 100 WHERE payment_id = ${attempt.payment.id}`,
        ),
      ).toMatch(/snapshot is immutable/u);
      expect(
        await refusal(
          sql`UPDATE gateway_invoices SET fx_rate_mantissa = 1 WHERE payment_id = ${attempt.payment.id}`,
        ),
      ).toMatch(/snapshot is immutable/u);

      // A NEW attempt for another amount is priced at the new rate.
      const next = await invoicedTopup(50_000n);
      expect(next.invoice).toMatchObject({ sent_amount: '50', fx_rate_mantissa: '100000' });
    });
  });

  describe('the open attempt', () => {
    it('hands back an open attempt only in the bot it was sent through', async () => {
      await enableStars();
      await api.container.database.db.execute(
        sql`UPDATE bot_instances SET status = 'ACTIVE' WHERE id = ${BOT_A2}`,
      );
      const first = await topup(100_000n);
      const again = await topup(100_000n);
      expect(again.reissued).toBe(true);
      expect(again.payment.id).toBe(first.payment.id);
      // The same amount from the tenant's other bot: that invoice is not in this chat.
      const key = `stars-topup-a2-${String((updateId += 1))}`;
      const otherBot = await api.container.payments.requestGatewayTopup(
        inBot(BOT_A2),
        systemActor(key),
        maryam,
        { idempotencyKey: key, amount: money(100_000n, 'IRT'), provider: 'TELEGRAM_STARS' },
      );
      expect(otherBot.reissued).toBe(false);
      expect(otherBot.payment.id).not.toBe(first.payment.id);
      expect((await invoiceOf(otherBot.payment.id)).bot_instance_id).toBe(BOT_A2);
    });

    it('settles a charge on an invoice whose create answer was lost', async () => {
      await enableStars();
      // Telegram fails the send with a 502: the invoice may or may not be in the chat.
      reply = (method, response) => {
        if (method !== 'sendInvoice') return defaultReply(method, response);
        response.writeHead(502, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ ok: false, error_code: 502, description: 'Bad Gateway' }));
      };
      const attempt = await topup(100_000n);
      await worker();
      const invoice = await invoiceOf(attempt.payment.id);
      expect(invoice.creation_state).toBe('CREATE_UNKNOWN');
      expect(invoice.provider_invoice_id).toBeNull();
      // It was delivered after all, and the customer paid it.
      reply = defaultReply;
      await preCheckout(invoice.provider_order_id, Number(invoice.sent_amount));
      expect(lastAnswer()).toMatchObject({ ok: true });
      // The webhook records the charge and dies before settling; the worker settles it.
      await api.container.uow.run(tenantA, (tx) =>
        new DrizzleGatewayInvoiceRepository(api.container.database.db).recordCharge(
          tenantA,
          attempt.payment.id as PaymentId,
          { chargeId: 'charge-lost-create', status: 'successful_payment', dueAt: new Date() },
          new Date(),
          tx,
        ),
      );
      await worker();
      expect(await paymentState(attempt.payment.id)).toBe('CONFIRMED');
      expect(calls.filter((call) => call.method === 'sendInvoice')).toHaveLength(1);
    });
  });

  describe('pre-checkout (A3)', () => {
    it('approves the attempt’s own payer, bot, currency and Stars, and moves nothing', async () => {
      await enableStars();
      const { attempt, invoice, stars } = await invoicedTopup();
      const response = await preCheckout(invoice.provider_order_id, stars);
      expect(response.statusCode).toBeLessThan(300);
      expect(lastAnswer()).toMatchObject({ ok: true });
      expect(await paymentState(attempt.payment.id)).toBe('PENDING');
      expect(await ledger()).toEqual([]);
    });

    it.each([
      ['the wrong payer', { from: REZA }],
      ['the wrong currency', { currency: 'USD' }],
      ['the wrong bot of the same tenant', { bot: BOT_A2 }],
    ] as const)('refuses %s with the one fixed sentence', async (_name, options) => {
      await enableStars();
      if ('from' in options) await customer(REZA);
      // The seed's second bot is STOPPED, and a stopped bot's webhook answers nothing.
      await api.container.database.db.execute(
        sql`UPDATE bot_instances SET status = 'ACTIVE' WHERE id = ${BOT_A2}`,
      );
      const { invoice, stars } = await invoicedTopup();
      await preCheckout(invoice.provider_order_id, stars, options);
      expect(lastAnswer()).toEqual({
        pre_checkout_query_id: expect.any(String),
        ok: false,
        error_message: CATALOGUE_FA['bot.payment.stars_precheckout_refused'],
      });
    });

    it('refuses a total that is not the snapshotted Stars', async () => {
      await enableStars();
      const { invoice, stars } = await invoicedTopup();
      await preCheckout(invoice.provider_order_id, stars - 1);
      expect(lastAnswer()).toMatchObject({ ok: false });
      await preCheckout(invoice.provider_order_id, stars + 1);
      expect(lastAnswer()).toMatchObject({ ok: false });
    });

    it('refuses an attempt inside its last two minutes, a closed one, and a payload nobody issued', async () => {
      await enableStars();
      const { attempt, invoice, stars } = await invoicedTopup();
      await api.container.database.db.execute(
        sql`UPDATE payments SET expires_at = now() + interval '90 seconds' WHERE id = ${attempt.payment.id}`,
      );
      await preCheckout(invoice.provider_order_id, stars);
      expect(lastAnswer()).toMatchObject({ ok: false });

      await preCheckout('0'.repeat(32), stars);
      expect(lastAnswer()).toMatchObject({ ok: false });
    });

    it('refuses a blocked customer', async () => {
      await enableStars();
      const { invoice, stars } = await invoicedTopup();
      await api.container.database.db.execute(
        sql`UPDATE customers SET status = 'BLOCKED', blocked_at = now() WHERE id = ${maryam}`,
      );
      await preCheckout(invoice.provider_order_id, stars);
      expect(lastAnswer()).toMatchObject({ ok: false });
    });

    it('refuses another tenant’s payload: tenant B’s bot cannot approve tenant A’s attempt', async () => {
      await enableStars();
      const { invoice, stars } = await invoicedTopup();
      await preCheckout(invoice.provider_order_id, stars, { bot: BOT_B });
      expect(lastAnswer()).toMatchObject({ ok: false });
    });
  });

  describe('successful_payment (A4)', () => {
    it('credits a top-up principal and its gift exactly once, never the fee or the Star rounding', async () => {
      await enableStars({ customerFeeBasisPoints: 500, topupCashbackPercent: 10 });
      const { attempt, invoice, stars } = await invoicedTopup(100_000n);

      const first = await successfulPayment(invoice.provider_order_id, stars, 'charge-1');
      expect(first.statusCode).toBeLessThan(300);
      expect(await paymentState(attempt.payment.id)).toBe('CONFIRMED');
      const recorded = await invoiceOf(attempt.payment.id);
      expect(recorded).toMatchObject({
        provider_charge_id: 'charge-1',
        provider_paid: true,
        outcome: 'SETTLED',
      });
      // Principal 100,000 and a 10% gift of the PRINCIPAL. The 5,000 fee and the Stars'
      // rounding excess (81 × 1,300 − 105,000 = 300) are credited nowhere.
      expect(await ledger()).toEqual([
        { reason: 'CASHBACK_TOPUP', amount: '10000', payment_id: attempt.payment.id },
        { reason: 'TOPUP_GATEWAY', amount: '100000', payment_id: attempt.payment.id },
      ]);

      // Telegram redelivers the same update, and the same charge arrives again.
      await successfulPayment(invoice.provider_order_id, stars, 'charge-1');
      await successfulPayment(invoice.provider_order_id, stars, 'charge-1');
      await worker();
      expect(await ledger()).toHaveLength(2);
    });

    it('settles an order once, through the one settlement path', async () => {
      await enableStars();
      const orderId = await draftOrder(260_000n);
      await tapAs(MARYAM, `gp:${orderId}.TELEGRAM_STARS`);
      const [payment] = await rows<{ id: string }>(
        sql`SELECT id FROM payments WHERE order_id = ${orderId} AND method = 'GATEWAY'`,
      );
      await worker();
      const invoice = await invoiceOf(payment!.id);
      expect(invoice.sent_amount).toBe('200'); // 260,000 / 1,300 exactly

      await successfulPayment(invoice.provider_order_id, 200, 'charge-order');
      await successfulPayment(invoice.provider_order_id, 200, 'charge-order');
      const [order] = await rows<{ state: string }>(
        sql`SELECT state FROM orders WHERE id = ${orderId}`,
      );
      expect(order?.state).toBe('PAID');
      const confirmed = await rows<{ n: string }>(
        sql`SELECT count(*)::text AS n FROM payments WHERE order_id = ${orderId} AND state = 'CONFIRMED'`,
      );
      expect(confirmed[0]?.n).toBe('1');
      // No wallet money moves for a Stars order payment.
      expect(await ledger()).toEqual([]);
    });

    it('never attaches one charge id to a second attempt', async () => {
      await enableStars();
      const first = await invoicedTopup(100_000n);
      const second = await invoicedTopup(50_000n);
      await successfulPayment(first.invoice.provider_order_id, first.stars, 'charge-shared');
      await successfulPayment(second.invoice.provider_order_id, second.stars, 'charge-shared');

      expect(await paymentState(first.attempt.payment.id)).toBe('CONFIRMED');
      expect(await paymentState(second.attempt.payment.id)).toBe('PENDING');
      expect((await invoiceOf(second.attempt.payment.id)).provider_charge_id).toBeNull();
      expect(await opsCodes()).toContain(STARS_CHARGE_UNMATCHED_CODE);
    });

    it('settles nothing for a payment that does not match the attempt, and records the charge for the operator', async () => {
      await enableStars();
      await customer(REZA);
      const { attempt, invoice, stars } = await invoicedTopup();
      await successfulPayment(invoice.provider_order_id, stars + 5, 'charge-amount');
      await successfulPayment(invoice.provider_order_id, stars, 'charge-payer', { from: REZA });
      await successfulPayment(invoice.provider_order_id, stars, 'charge-cur', { currency: 'USD' });
      expect(await paymentState(attempt.payment.id)).toBe('PENDING');
      expect((await invoiceOf(attempt.payment.id)).provider_charge_id).toBeNull();
      expect(await ledger()).toEqual([]);
      expect(await opsCodes()).toContain('payments.gateway_identity_mismatch');
    });

    /*
     * NEXA v095 PR-4 G (owner decision, closes OQ-R11-B5-04): a charge that lands after the
     * deadline is ACCEPTED and credited to the wallet exactly once, through the late-credit path
     * TonPays uses — however often Telegram delivers it. No refund, no second credit.
     *
     * Mutation-checked (this file's "v095 G" tests run, restored; recorded in the PR):
     *  - `RECORDED_CHARGE_LATE_CREDIT` not passed by the recorded-payment paths -> all four
     *    "v095 G" tests go red (a late completion, nothing credited);
     *  - once-only: three independent guards, each removed ALONE leaves them green — the
     *    decided-outcome return in `settleRecorded`, the `existing` return in
     *    `creditLateGatewayApproval`, its `inserted` guard — and the three removed together
     *    turn "credits a late charge ONCE however often Telegram delivers it" red. Under all
     *    of them the ledger's unique `<paymentId>:late-credit` reference still holds one entry.
     */
    it('CREDITS a payment that lands after the deadline to the wallet, once (v095 G)', async () => {
      await enableStars();
      const { attempt, invoice, stars } = await invoicedTopup();
      await api.container.database.db.execute(
        sql`UPDATE payments SET expires_at = now() - interval '1 minute' WHERE id = ${attempt.payment.id}`,
      );
      await successfulPayment(invoice.provider_order_id, stars, 'charge-late');
      const late = await invoiceOf(attempt.payment.id);
      expect(late.provider_charge_id).toBe('charge-late');
      expect(late.outcome).toBe('LATE_CREDITED');
      // The payment's own frozen amount, under the one late-credit reason, naming the payment.
      expect(await ledger()).toEqual([
        { reason: 'GATEWAY_LATE_CREDIT', amount: '100000', payment_id: attempt.payment.id },
      ]);
      // The same customer message as every other late credit.
      const notices = await rows<{ kind: string }>(
        sql`SELECT kind FROM customer_notifications
            WHERE tenant_id = ${tenantA.tenantId} AND subject_id = ${attempt.payment.id}
              AND kind = 'GATEWAY_LATE_PAYMENT_CREDITED'`,
      );
      expect(notices).toHaveLength(1);
      // Not an operator's late completion any more.
      expect(await opsCodes()).not.toContain('payments.gateway_late_completion');
    });

    it('credits a late charge ONCE however often Telegram delivers it (v095 G)', async () => {
      await enableStars();
      const { attempt, invoice, stars } = await invoicedTopup();
      await api.container.database.db.execute(
        sql`UPDATE payments SET expires_at = now() - interval '1 minute' WHERE id = ${attempt.payment.id}`,
      );
      for (let delivery = 0; delivery < 3; delivery += 1) {
        const answered = await successfulPayment(invoice.provider_order_id, stars, 'charge-twice');
        expect(answered.statusCode).toBeLessThan(300);
      }
      // And the worker's pass over the same row, as a crashed webhook would leave it.
      await worker();
      expect(await ledger()).toHaveLength(1);
      const events = await rows<{ n: string }>(
        sql`SELECT count(*)::text AS n FROM outbox_messages
            WHERE tenant_id = ${tenantA.tenantId} AND event_type = 'PaymentLateCredited'
              AND aggregate_id = ${attempt.payment.id}`,
      );
      expect(events[0]?.n).toBe('1');
      const audits = await rows<{ n: string }>(
        sql`SELECT count(*)::text AS n FROM audit_logs
            WHERE action = 'payment.gateway_late_credit' AND entity_id = ${attempt.payment.id}`,
      );
      expect(audits[0]?.n).toBe('1');
      expect(await paymentState(attempt.payment.id)).not.toBe('CONFIRMED');
    });

    it('lets the worker settle a recorded payment whose settlement did not finish, without calling Telegram', async () => {
      await enableStars();
      const { attempt, invoice } = await invoicedTopup();
      // The webhook recorded the charge and died before settling.
      await api.container.uow.run(tenantA, (tx) =>
        new DrizzleGatewayInvoiceRepository(api.container.database.db).recordCharge(
          tenantA,
          attempt.payment.id as PaymentId,
          { chargeId: 'charge-crash', status: 'successful_payment', dueAt: new Date() },
          new Date(),
          tx,
        ),
      );
      expect(await paymentState(attempt.payment.id)).toBe('PENDING');
      const before = calls.length;
      await worker();
      expect(await paymentState(attempt.payment.id)).toBe('CONFIRMED');
      expect((await invoiceOf(attempt.payment.id)).outcome).toBe('SETTLED');
      expect(calls.slice(before).filter((call) => call.method !== 'sendMessage')).toEqual([]);
      expect(invoice.provider_charge_id).toBeNull();
    });

    it('does not settle tenant A’s attempt from tenant B’s bot', async () => {
      await enableStars();
      const { attempt, invoice, stars } = await invoicedTopup();
      await successfulPayment(invoice.provider_order_id, stars, 'charge-b', { bot: BOT_B });
      expect(await paymentState(attempt.payment.id)).toBe('PENDING');
      const inB = await rows<{ code: string }>(
        sql`SELECT code FROM operational_events WHERE tenant_id = ${tenantB.tenantId}`,
      );
      expect(inB.map((row) => row.code)).toContain(STARS_CHARGE_UNMATCHED_CODE);
    });
  });

  describe('the financial log (A8)', () => {
    it('logs the Stars payment with principal, fee, payable, the Stars and the charge id — never the token or payload', async () => {
      const key = () => `stars-log-${String((updateId += 1))}`;
      await api.container.featureFlags.set(tenantA, owner, {
        key: 'ops_notifications',
        enabled: true,
        expectedVersion: null,
        idempotencyKey: key(),
        confirmKey: 'ops_notifications',
        reason: 'Package A financial log.',
      });
      await api.container.settingsService.set(tenantA, owner, {
        key: 'ops.notifications.telegram_chat_id',
        value: '-1001234567890',
        expectedVersion: null,
        idempotencyKey: key(),
      });
      await enableStars({ customerFeeBasisPoints: 500 });
      const { attempt, invoice, stars } = await invoicedTopup(100_000n);
      await successfulPayment(invoice.provider_order_id, stars, 'charge-log');
      for (let round = 0; round < 20; round += 1) {
        if ((await api.container.relay.processBatch()).claimed === 0) break;
      }
      const logs = await rows<{ template_key: string; payload: Record<string, unknown> }>(
        sql`SELECT template_key, payload FROM notifications
            WHERE tenant_id = ${tenantA.tenantId} AND template_key LIKE 'ops.financial.%'`,
      );
      expect(logs).toHaveLength(1);
      expect(logs[0]!.template_key).toBe('ops.financial.topup_credited');
      // R4 PR-D (L2): the method once, in Persian; the payment is reached by its button and
      // its short public code, never by an id line.
      expect(logs[0]!.payload).toMatchObject({
        method: 'استارز تلگرام',
        reference: paymentTrackingCode(attempt.payment),
        principal: { amountMinor: '100000', currency: 'IRT' },
        fee: { amountMinor: '5000', currency: 'IRT' },
        payable: { amountMinor: '105000', currency: 'IRT' },
        providerInvoiceId: 'charge:charge-log',
      });
      expect(logs[0]!.payload).not.toHaveProperty('paymentId');
      expect(logs[0]!.payload).not.toHaveProperty('route');
      expect(logs[0]!.payload['__buttons']).toContainEqual({
        kind: 'PAYMENT',
        ref: attempt.payment.id,
      });
      const serialised = JSON.stringify(logs);
      expect(serialised).not.toContain('seed-token');
      expect(serialised).not.toContain(invoice.provider_order_id);
    });
  });

  describe('what the customer sees (A5, A7)', () => {
    it('shows principal, fee, payable and the Stars, with no link', async () => {
      await enableStars({ customerFeeBasisPoints: 500 });
      const orderId = await draftOrder(260_000n);
      calls = [];
      await tapAs(MARYAM, `gp:${orderId}.TELEGRAM_STARS`);
      // R2: the method chooser's message is edited into the summary.
      const text = String(
        calls.find((call) => call.method === 'sendMessage' || call.method === 'editMessageText')
          ?.body.text ?? '',
      );
      // 260,000 + 13,000 = 273,000 → 210 Stars.
      expect(text).toContain('210');
      expect(JSON.stringify(calls.at(-1)?.body.reply_markup ?? {})).not.toContain('"url"');
    });

    /*
     * B12: the Stars summary carries no «check payment status» button — a Stars payment
     * settles from Telegram's own successful_payment, never from a status read — and the way
     * back stays. The invoice goes with no keyboard, so its one button is Telegram's own Pay.
     */
    it('draws no check-status button on the Stars summary, keeps the way back, and the invoice’s only button is Pay', async () => {
      await enableStars();
      const orderId = await draftOrder(260_000n);
      calls = [];
      await tapAs(MARYAM, `gp:${orderId}.TELEGRAM_STARS`);
      const summary = calls.find(
        (call) => call.method === 'sendMessage' || call.method === 'editMessageText',
      );
      expect(String(summary?.body.text ?? '')).toContain('تلگرام استارز');
      const markup = JSON.stringify(summary?.body.reply_markup ?? {});
      const data = [...markup.matchAll(/"callback_data":"([^"]+)"/gu)].map((m) => m[1]);
      expect(data, 'only the way back').toEqual(['mm:']);
      expect(markup).not.toContain('gc:');

      await worker();
      const invoices = calls.filter((call) => call.method === 'sendInvoice');
      expect(invoices).toHaveLength(1);
      expect(invoices[0]!.body.reply_markup, 'Telegram draws its own Pay button').toBeUndefined();
      // Re-drawn once the invoice exists: still no check button.
      const after = calls
        .filter((call) => call.method === 'editMessageText' || call.method === 'sendMessage')
        .map((call) => JSON.stringify(call.body.reply_markup ?? {}));
      expect(after.every((one) => !one.includes('gc:'))).toBe(true);
    });

    it('draws one named button per external route', async () => {
      await enableStars();
      const orderId = await draftOrder(260_000n);
      // Since PR #91 the pre-invoice carries «🧾 ثبت پرداخت» (`pm:`), and the routes are the
      // buttons of the selector it opens.
      calls = [];
      await tapAs(MARYAM, `pm:${orderId}`);
      const markup = JSON.stringify(
        calls
          .filter((call) => call.method === 'sendMessage' || call.method === 'editMessageText')
          .map((call) => call.body.reply_markup),
      );
      expect(markup).toContain(`gp:${orderId}.TELEGRAM_STARS`);
      expect(markup).not.toContain(`"g:${orderId}"`);
    });

    it('opens the attempt on the route the customer tapped, not the first one offered', async () => {
      await enableStars();
      await api.container.paymentGateways.configure(tenantA, owner, {
        idempotencyKey: 'tonpays-cfg',
        provider: 'TONPAYS',
        config: OPEN_ROUTE,
      });
      await api.container.paymentGateways.setCredential(tenantA, owner, {
        idempotencyKey: 'tonpays-key',
        provider: 'TONPAYS',
        apiKey: 'tp_test_key_for_route_choice',
      });
      await api.container.paymentGateways.setStatus(tenantA, owner, {
        idempotencyKey: 'tonpays-on',
        provider: 'TONPAYS',
        status: 'ACTIVE',
      });
      const orderId = await draftOrder(260_000n);
      // Both routes share a sort order, so Telegram Stars is offered first; the customer
      // chose TonPays. The tap only records the attempt — no worker runs, so nothing is sent.
      await tapAs(MARYAM, `gp:${orderId}.TONPAYS`);
      const [payment] = await rows<{ gateway_provider: string }>(
        sql`SELECT gateway_provider FROM payments WHERE order_id = ${orderId} AND method = 'GATEWAY'`,
      );
      expect(payment?.gateway_provider).toBe('TONPAYS');
    });

    it('answers /paysupport with the support screen /help shows', async () => {
      const text = async (command: string) => {
        calls = [];
        await webhook(BOT_A, {
          message: {
            message_id: (messageId += 1),
            date: 0,
            chat: { id: MARYAM, type: 'private' },
            from: { id: MARYAM, is_bot: false, first_name: 'Customer' },
            text: command,
          },
        });
        return calls.filter((call) => call.method === 'sendMessage').map((call) => call.body.text);
      };
      const paysupport = await text('/paysupport');
      expect(paysupport).toHaveLength(1);
      expect(paysupport).toEqual(await text('/help'));
    });
  });

  describe('the Codex review of #85', () => {
    const codeOf = (promise: Promise<unknown>) =>
      promise.then(
        () => null,
        (error: unknown) => (isNexaError(error) ? error.code : String(error)),
      );

    async function approvedOrder() {
      await enableStars();
      const orderId = await draftOrder(260_000n);
      await tapAs(MARYAM, `gp:${orderId}.TELEGRAM_STARS`);
      const [payment] = await rows<{ id: string }>(
        sql`SELECT id FROM payments WHERE order_id = ${orderId} AND method = 'GATEWAY'`,
      );
      await worker();
      const invoice = await invoiceOf(payment!.id);
      await preCheckout(invoice.provider_order_id, Number(invoice.sent_amount));
      expect(lastAnswer()).toMatchObject({ ok: true });
      return { orderId, paymentId: payment!.id, invoice };
    }

    it('holds an approved checkout against cancel, withdraw and wallet payment until the charge settles it (C2, C5)', async () => {
      const { orderId, paymentId, invoice } = await approvedOrder();
      const [held] = await rows<{ checkout_held_until: Date | null }>(
        sql`SELECT checkout_held_until FROM payments WHERE id = ${paymentId}`,
      );
      expect(held?.checkout_held_until).not.toBeNull();

      const inProgress = COMMERCE_ERROR_CODES.PAYMENT_CHECKOUT_IN_PROGRESS;
      expect(
        await codeOf(
          api.container.orders.cancelByCustomer(inBot(), systemActor('c2-cancel'), {
            idempotencyKey: 'c2-cancel',
            customerId: maryam,
            orderId,
          }),
        ),
      ).toBe(inProgress);
      expect(
        await codeOf(
          api.container.payments.withdrawPending(inBot(), systemActor('c2-withdraw'), maryam, {
            idempotencyKey: 'c2-withdraw',
            paymentId,
          }),
        ),
      ).toBe(inProgress);
      expect(
        await codeOf(
          api.container.payments.settleFromWallet(inBot(), systemActor('c2-wallet'), maryam, {
            idempotencyKey: 'c2-wallet',
            orderId,
          }),
        ),
      ).toBe(inProgress);
      // An operator's reject passes only the repository's own predicate, which holds too.
      expect(
        await codeOf(
          api.container.payments.rejectManualTransfer(tenantA, owner, paymentId as PaymentId, {
            idempotencyKey: 'c2-reject',
            note: 'held',
          }),
        ),
      ).toBe(COMMERCE_ERROR_CODES.PAYMENT_STATE_INVALID);
      expect(await paymentState(paymentId)).toBe('PENDING');

      // The charge Telegram took after the approval settles the order it was for.
      await successfulPayment(invoice.provider_order_id, Number(invoice.sent_amount), 'c2-charge');
      const [order] = await rows<{ state: string }>(
        sql`SELECT state FROM orders WHERE id = ${orderId}`,
      );
      expect(order?.state).toBe('PAID');
      // C5: approved by a callback on the bot's webhook, not by an inquiry nobody made.
      const [confirmed] = await rows<{ evidence_kind: string }>(
        sql`SELECT evidence_kind FROM payments WHERE id = ${paymentId}`,
      );
      expect(confirmed?.evidence_kind).toBe('GATEWAY_CALLBACK');
    });

    it('lets the customer cancel once the checkout hold has lapsed (C2)', async () => {
      const { orderId, paymentId } = await approvedOrder();
      await api.container.database.db.execute(
        sql`UPDATE payments SET checkout_held_until = now() - interval '1 second' WHERE id = ${paymentId}`,
      );
      await api.container.orders.cancelByCustomer(inBot(), systemActor('c2-later'), {
        idempotencyKey: 'c2-later',
        customerId: maryam,
        orderId,
      });
      expect(await paymentState(paymentId)).toBe('CANCELLED');
    });

    // v095 G: the late outcome is now the late CREDIT (`LATE_CREDITED`); the rule is the same.
    it('keeps a recorded late charge due until its late outcome commits (C3)', async () => {
      await enableStars();
      const { attempt, invoice, stars } = await invoicedTopup();
      await api.container.database.db.execute(
        sql`UPDATE payments SET expires_at = now() - interval '1 minute' WHERE id = ${attempt.payment.id}`,
      );
      // The late credit's transaction fails, as a transient failure of its write would.
      await api.container.database.db.execute(sql`
        CREATE OR REPLACE FUNCTION test_c3_block_late() RETURNS trigger AS $$
        BEGIN
          IF NEW.outcome = 'LATE_CREDITED' THEN RAISE EXCEPTION 'c3: late outcome refused'; END IF;
          RETURN NEW;
        END $$ LANGUAGE plpgsql`);
      await api.container.database.db.execute(
        sql`CREATE TRIGGER test_c3_block_late BEFORE UPDATE ON gateway_invoices FOR EACH ROW EXECUTE FUNCTION test_c3_block_late()`,
      );
      try {
        const answer = await successfulPayment(invoice.provider_order_id, stars, 'c3-charge');
        // Recorded, so Telegram is not asked to deliver it again.
        expect(answer.statusCode).toBeLessThan(300);
        // v095 G: the credit's own failure is caught by the late-credit path (nothing moved,
        // the operator told once) — no row failure — and the row must survive it.
        await worker();
        expect(await opsCodes()).toContain('payments.gateway_settlement_failed');
        const stranded = await rows<{ next_inquiry_at: Date | null; outcome: string | null }>(
          sql`SELECT next_inquiry_at, outcome FROM gateway_invoices WHERE payment_id = ${attempt.payment.id}`,
        );
        expect(stranded[0]?.outcome).toBeNull();
        expect(stranded[0]?.next_inquiry_at).not.toBeNull();
      } finally {
        await api.container.database.db.execute(
          sql`DROP TRIGGER IF EXISTS test_c3_block_late ON gateway_invoices`,
        );
        await api.container.database.db.execute(sql`DROP FUNCTION IF EXISTS test_c3_block_late()`);
      }
      // Nothing moved while it failed.
      expect(await ledger()).toEqual([]);
      // The failure clears; the next pass credits it, once.
      await api.container.database.db.execute(
        sql`UPDATE gateway_invoices SET next_inquiry_at = now() - interval '1 second' WHERE payment_id = ${attempt.payment.id}`,
      );
      await worker();
      const late = await invoiceOf(attempt.payment.id);
      expect(late.outcome).toBe('LATE_CREDITED');
      expect((await ledger()).map((row) => row.reason)).toEqual(['GATEWAY_LATE_CREDIT']);
    });
  });

  /*
   * R11 B5: one attempt may be named by more than one invoice (the chat invoice, the mini app's
   * link, that link on a second device). Whatever arrives, the attempt is charged once and
   * credited once — counted in ledger rows, not read from a status.
   */
  describe('one attempt, one charge, one credit (R11 B5)', () => {
    const confirmedEvents = async () =>
      Number(
        (
          await rows<{ n: string }>(
            sql`SELECT count(*)::text AS n FROM outbox_messages
                WHERE tenant_id = ${tenantA.tenantId} AND event_type = 'PaymentConfirmed'`,
          )
        )[0]?.n ?? '0',
      );

    it('refuses a second pre-checkout while the first approval holds the attempt, and approves again once the hold lapsed', async () => {
      await enableStars();
      const { attempt, invoice, stars } = await invoicedTopup();
      await preCheckout(invoice.provider_order_id, stars);
      expect(lastAnswer()).toMatchObject({ ok: true });
      await preCheckout(invoice.provider_order_id, stars);
      expect(lastAnswer()).toMatchObject({ ok: false });
      expect(await paymentState(attempt.payment.id)).toBe('PENDING');
      // The first approval never became a charge: once its hold lapsed, the customer can pay.
      await api.container.database.db.execute(
        sql`UPDATE payments SET checkout_held_until = now() - interval '1 second' WHERE id = ${attempt.payment.id}`,
      );
      await preCheckout(invoice.provider_order_id, stars);
      expect(lastAnswer()).toMatchObject({ ok: true });
      expect(await ledger()).toEqual([]);
    });

    it('refuses the pre-checkout of an attempt whose charge is recorded but not settled yet', async () => {
      await enableStars();
      const { attempt, invoice, stars } = await invoicedTopup();
      // The webhook recorded a charge and died before settling it: no hold, still PENDING.
      await api.container.uow.run(tenantA, (tx) =>
        new DrizzleGatewayInvoiceRepository(api.container.database.db).recordCharge(
          tenantA,
          attempt.payment.id as PaymentId,
          { chargeId: 'charge-recorded', status: 'successful_payment', dueAt: new Date() },
          new Date(),
          tx,
        ),
      );
      expect(await paymentState(attempt.payment.id)).toBe('PENDING');
      await preCheckout(invoice.provider_order_id, stars);
      expect(lastAnswer()).toMatchObject({ ok: false });
      await worker();
      expect(await ledger()).toEqual([
        { reason: 'TOPUP_GATEWAY', amount: '100000', payment_id: attempt.payment.id },
      ]);
    });

    it('credits a top-up once when two different charges name its attempt; the second goes to the operator with its charge id', async () => {
      await enableStars();
      const { attempt, invoice, stars } = await invoicedTopup();
      await preCheckout(invoice.provider_order_id, stars);
      await successfulPayment(invoice.provider_order_id, stars, 'charge-first');
      await successfulPayment(invoice.provider_order_id, stars, 'charge-second');
      await worker();
      expect(await paymentState(attempt.payment.id)).toBe('CONFIRMED');
      expect(await ledger()).toEqual([
        { reason: 'TOPUP_GATEWAY', amount: '100000', payment_id: attempt.payment.id },
      ]);
      expect(await confirmedEvents()).toBe(1);
      expect((await invoiceOf(attempt.payment.id)).provider_charge_id).toBe('charge-first');
      const review = await rows<{ context: Record<string, unknown> }>(
        sql`SELECT context FROM operational_events
            WHERE tenant_id = ${tenantA.tenantId} AND code = 'payments.gateway_identity_mismatch'`,
      );
      expect(review.map((row) => row.context)).toEqual([
        expect.objectContaining({
          paymentId: attempt.payment.id,
          reason: 'SECOND_CHARGE',
          providerChargeId: 'charge-second',
        }),
      ]);
    });

    it('credits a charge that lands after an approved checkout expired ONCE, however often it is delivered (v095 G)', async () => {
      await enableStars();
      const { attempt, invoice, stars } = await invoicedTopup();
      await preCheckout(invoice.provider_order_id, stars);
      expect(lastAnswer()).toMatchObject({ ok: true });
      await api.container.database.db.execute(
        sql`UPDATE payments SET expires_at = now() - interval '1 minute',
                                checkout_held_until = now() - interval '1 second'
            WHERE id = ${attempt.payment.id}`,
      );
      await successfulPayment(invoice.provider_order_id, stars, 'charge-after');
      await successfulPayment(invoice.provider_order_id, stars, 'charge-after');
      await worker();
      expect(await invoiceOf(attempt.payment.id)).toMatchObject({
        provider_charge_id: 'charge-after',
        outcome: 'LATE_CREDITED',
      });
      // To the wallet, once — never a settlement of the attempt.
      expect(await paymentState(attempt.payment.id)).not.toBe('CONFIRMED');
      expect((await ledger()).map((row) => row.reason)).toEqual(['GATEWAY_LATE_CREDIT']);
      expect(await confirmedEvents()).toBe(0);
      expect(await opsCodes()).not.toContain('payments.gateway_late_completion');
    });
  });

  /*
   * R12 F1 item 6 — Telegram's `refunded_payment`: a Stars charge refunded outside Nexa (Nexa
   * never asks Telegram to refund). Before R12 it had no handler and reached the customer turn
   * as a message; the money left outside the ledger and nobody was told.
   */
  describe('refunded_payment (R12 F1 item 6)', () => {
    const refundedPayment = (
      payload: string,
      totalAmount: number,
      chargeId: string,
      options: { from?: number; bot?: BotInstanceId } = {},
    ) =>
      webhook(options.bot ?? BOT_A, {
        message: {
          message_id: (messageId += 1),
          date: 0,
          chat: { id: options.from ?? MARYAM, type: 'private' },
          from: { id: options.from ?? MARYAM, is_bot: false, first_name: 'Customer' },
          refunded_payment: {
            currency: 'XTR',
            total_amount: totalAmount,
            invoice_payload: payload,
            telegram_payment_charge_id: chargeId,
            provider_payment_charge_id: '',
          },
        },
      });

    const refundedAlerts = () =>
      rows<{ context: Record<string, unknown>; occurrence_count: number }>(
        sql`SELECT context, occurrence_count FROM operational_events
             WHERE tenant_id = ${tenantA.tenantId} AND code = ${STARS_CHARGE_REFUNDED_CODE}`,
      );

    const refundAudits = (paymentId: string) =>
      rows<{ before: Record<string, unknown>; after: Record<string, unknown> }>(
        sql`SELECT before, after FROM audit_logs
             WHERE entity_id = ${paymentId} AND action = 'gateway_invoice.charge_refunded'`,
      );

    it('marks a settled charge refunded, opens an operator follow-up, and moves no money', async () => {
      await enableStars();
      const { attempt, invoice, stars } = await invoicedTopup(100_000n);
      await successfulPayment(invoice.provider_order_id, stars, 'charge-r1');
      expect(await paymentState(attempt.payment.id)).toBe('CONFIRMED');
      const ledgerBefore = await ledger();
      const before = calls.length;

      const answered = await refundedPayment(invoice.provider_order_id, stars, 'charge-r1');
      expect(answered.statusCode).toBeLessThan(300);

      expect(await invoiceOf(attempt.payment.id)).toMatchObject({
        provider_charge_id: 'charge-r1',
        provider_paid: false,
        outcome: 'SETTLED',
      });
      const [status] = await rows<{ provider_status: string }>(
        sql`SELECT provider_status FROM gateway_invoices WHERE payment_id = ${attempt.payment.id}`,
      );
      expect(status?.provider_status).toBe('refunded_payment');
      // The payment, the ledger and the wallet are as they were: the operator decides.
      expect(await paymentState(attempt.payment.id)).toBe('CONFIRMED');
      expect(await ledger()).toEqual(ledgerBefore);
      const audits = await refundAudits(attempt.payment.id);
      expect(audits).toHaveLength(1);
      expect(audits[0]!.before).toMatchObject({ providerPaid: true, outcome: 'SETTLED' });
      expect(audits[0]!.after).toMatchObject({
        providerStatus: 'refunded_payment',
        providerPaid: false,
        providerChargeId: 'charge-r1',
        refundedAmount: String(stars),
        serviceChanged: false,
        walletChanged: false,
      });
      const alerts = await refundedAlerts();
      expect(alerts).toHaveLength(1);
      expect(alerts[0]!.context).toMatchObject({
        reason: 'SETTLED_THEN_REFUNDED',
        paymentId: attempt.payment.id,
        providerChargeId: 'charge-r1',
        paymentState: 'CONFIRMED',
      });
      // Not the customer turn: the bot sent the customer nothing about it.
      expect(calls.slice(before).filter((call) => call.method === 'sendMessage')).toEqual([]);

      // Telegram redelivers it: nothing is marked or audited twice.
      await refundedPayment(invoice.provider_order_id, stars, 'charge-r1');
      expect(await refundAudits(attempt.payment.id)).toHaveLength(1);
      expect(await ledger()).toEqual(ledgerBefore);
    });

    it('a refunded order payment names the order, so the alert can print the service username', async () => {
      await enableStars();
      const orderId = await draftOrder(260_000n);
      await tapAs(MARYAM, `gp:${orderId}.TELEGRAM_STARS`);
      const [payment] = await rows<{ id: string }>(
        sql`SELECT id FROM payments WHERE order_id = ${orderId} AND method = 'GATEWAY'`,
      );
      await worker();
      const invoice = await invoiceOf(payment!.id);
      await successfulPayment(invoice.provider_order_id, 200, 'charge-r2');
      await refundedPayment(invoice.provider_order_id, 200, 'charge-r2');
      const [alert] = await refundedAlerts();
      expect(alert?.context).toMatchObject({ orderId, paymentId: payment!.id });
      // The order is untouched.
      const [order] = await rows<{ state: string }>(
        sql`SELECT state FROM orders WHERE id = ${orderId}`,
      );
      expect(order?.state).toBe('PAID');
    });

    it('a charge refunded before it settled is never settled', async () => {
      await enableStars();
      const { attempt, invoice, stars } = await invoicedTopup();
      // The webhook recorded the charge and died before settling.
      await api.container.uow.run(tenantA, (tx) =>
        new DrizzleGatewayInvoiceRepository(api.container.database.db).recordCharge(
          tenantA,
          attempt.payment.id as PaymentId,
          { chargeId: 'charge-r3', status: 'successful_payment', dueAt: new Date() },
          new Date(),
          tx,
        ),
      );
      await refundedPayment(invoice.provider_order_id, stars, 'charge-r3');
      expect((await refundedAlerts())[0]?.context).toMatchObject({
        reason: 'REFUNDED_UNSETTLED',
        paymentState: 'PENDING',
      });

      await worker();
      expect(await paymentState(attempt.payment.id)).toBe('PENDING');
      expect(await ledger()).toEqual([]);

      // A settlement that read the charge before the refund was marked is refused under the
      // payment's lock, whatever it believed.
      const late = await api.container.payments.confirmGatewayPayment(
        tenantA,
        systemActor('stars-late-settle'),
        attempt.payment.id,
        { evidenceNote: 'telegram_stars:successful_payment' },
      );
      expect(late).toMatchObject({ outcome: 'NOT_ELIGIBLE', reason: 'PROVIDER_PAYMENT_REFUNDED' });
      expect(await paymentState(attempt.payment.id)).toBe('PENDING');
      expect(await ledger()).toEqual([]);
    });

    /*
     * Codex on #360 (1a): a refund that arrives WHILE the charge is being recorded. The record
     * holds the invoice's row lock; the refund waits for it, then sees the charge and marks it,
     * so the settlement that follows the record never settles it.
     */
    it('a refund arriving while its charge is being recorded waits for it, and the charge never settles', async () => {
      await enableStars();
      const { attempt, invoice, stars } = await invoicedTopup();
      const invoices = new DrizzleGatewayInvoiceRepository(api.container.database.db);
      let recordLocked!: () => void;
      const locked = new Promise<void>((resolve) => (recordLocked = resolve));
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      // `recordSuccessfulPayment`'s own steps: the row lock, then the charge, then the commit.
      const recording = api.container.uow.run(tenantA, async (tx) => {
        await invoices.lockByProviderOrderId(
          tenantA,
          'TELEGRAM_STARS',
          invoice.provider_order_id,
          tx,
        );
        recordLocked();
        await gate;
        await invoices.recordCharge(
          tenantA,
          attempt.payment.id as PaymentId,
          { chargeId: 'charge-r5', status: 'successful_payment', dueAt: new Date() },
          new Date(),
          tx,
        );
      });
      await locked;
      let answered = false;
      const refund = refundedPayment(invoice.provider_order_id, stars, 'charge-r5').then(
        (value) => {
          answered = true;
          return value;
        },
        (error: unknown) => {
          answered = true;
          throw error;
        },
      );
      const waiting = async () =>
        (
          await rows<{ n: number }>(sql`SELECT count(*)::int AS n FROM pg_stat_activity
                          WHERE datname = current_database() AND wait_event_type = 'Lock'`)
        )[0]?.n ?? 0;
      for (let i = 0; i < 200 && !answered && (await waiting()) === 0; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      release();
      await recording;
      expect((await refund).statusCode).toBeLessThan(300);

      // The success's own settlement, straight after its record, and the worker after it.
      expect(
        await api.container.gatewayPayments.settleRecorded(
          tenantA,
          attempt.payment.id as PaymentId,
        ),
      ).toBe('NOT_RECORDED');
      await worker();
      expect(await paymentState(attempt.payment.id)).toBe('PENDING');
      expect(await ledger()).toEqual([]);
      expect(await invoiceOf(attempt.payment.id)).toMatchObject({
        provider_charge_id: 'charge-r5',
        provider_paid: false,
      });
      expect((await refundedAlerts())[0]?.context).toMatchObject({ reason: 'REFUNDED_UNSETTLED' });
    });

    /*
     * Codex on #360 (1b): the refund arrives BEFORE its charge was ever recorded (the
     * `successful_payment` failed to record and Telegram delivers it again later). The refund
     * records the charge as refunded; the redelivered success settles nothing.
     */
    it('a refund that arrives before its charge was recorded is kept, and the redelivered success never settles', async () => {
      await enableStars();
      const { attempt, invoice, stars } = await invoicedTopup();

      await refundedPayment(invoice.provider_order_id, stars, 'charge-r6');
      expect(await invoiceOf(attempt.payment.id)).toMatchObject({
        provider_charge_id: 'charge-r6',
        provider_paid: false,
      });
      expect((await refundedAlerts())[0]?.context).toMatchObject({
        reason: 'REFUNDED_BEFORE_RECORDED',
        paymentState: 'PENDING',
      });
      expect((await refundAudits(attempt.payment.id))[0]?.after).toMatchObject({
        chargeRecordedByRefund: true,
      });

      const redelivered = await successfulPayment(invoice.provider_order_id, stars, 'charge-r6');
      expect(redelivered.statusCode).toBeLessThan(300);
      await worker();
      expect(await paymentState(attempt.payment.id)).toBe('PENDING');
      expect(await ledger()).toEqual([]);
      expect((await invoiceOf(attempt.payment.id)).outcome).not.toBe('SETTLED');
    });

    it('a refund for a charge no attempt holds is reported and marks nothing; a malformed one too', async () => {
      await enableStars();
      const { attempt, invoice, stars } = await invoicedTopup();
      await successfulPayment(invoice.provider_order_id, stars, 'charge-r4');

      await refundedPayment(invoice.provider_order_id, stars, 'charge-someone-else');
      expect((await refundedAlerts()).map((alert) => alert.context['reason'])).toEqual([
        'UNMATCHED',
      ]);
      expect((await invoiceOf(attempt.payment.id)).provider_paid).toBe(true);

      const malformed = await webhook(BOT_A, {
        message: {
          message_id: (messageId += 1),
          date: 0,
          chat: { id: MARYAM, type: 'private' },
          from: { id: MARYAM, is_bot: false, first_name: 'Customer' },
          refunded_payment: { currency: 'XTR', total_amount: 'x' },
        },
      });
      expect(malformed.statusCode).toBeLessThan(300);
      expect((await refundedAlerts()).map((alert) => alert.context['reason']).sort()).toEqual([
        'MALFORMED',
        'UNMATCHED',
      ]);
      expect((await invoiceOf(attempt.payment.id)).provider_paid).toBe(true);
    });
  });

  /*
   * NEXA v096 (owner, closes OQ-V095-P4-02): a Stars charge recorded for an attempt that can no
   * longer pay its order — a CANCELLED attempt, or an order another payment already settled —
   * is RETURNED to the wallet exactly once, through the late-credit path every gateway's
   * returned money takes (R12 F1): `GATEWAY_LATE_CREDIT` under `<paymentId>:late-credit`, the
   * same customer notice and the same `ops.financial.late_credit_returned` log. Idempotent per
   * `telegram_payment_charge_id`: the charge is recorded once on its attempt, a redelivery is a
   * no-op, and a second charge for the same attempt goes to the operator.
   *
   * Mutation-checked (this block run, restored; recorded in the PR):
   *  - the recorded-route refusal of a RETURNED basis put back in `creditLateGatewayApproval`
   *    -> all three "P4-02" tests go red (a late completion, nothing credited);
   *  - once-only: the decided-outcome return in `settleRecorded`, the `existing` return and the
   *    `inserted` guard in `creditLateGatewayApproval` removed together -> "returns a charge
   *    recorded for a CANCELLED attempt" goes red on its event, audit and notice counts.
   */
  describe('money returned for an attempt that can no longer pay its order (P4-02)', () => {
    async function invoicedOrder() {
      await enableStars();
      const orderId = await draftOrder(260_000n);
      await tapAs(MARYAM, `gp:${orderId}.TELEGRAM_STARS`);
      const [payment] = await rows<{ id: string; amount: string }>(
        sql`SELECT id, amount::text AS amount FROM payments
             WHERE order_id = ${orderId} AND method = 'GATEWAY'`,
      );
      if (payment === undefined) throw new Error('no Stars attempt');
      await worker();
      const invoice = await invoiceOf(payment.id);
      return { orderId, paymentId: payment.id, amount: payment.amount, invoice };
    }

    const orderState = async (orderId: string) =>
      (await rows<{ state: string }>(sql`SELECT state FROM orders WHERE id = ${orderId}`))[0]
        ?.state;

    const lateCredits = (paymentId: string) =>
      rows<{ reason: string; direction: string; amount: string; reference: string }>(
        sql`SELECT reason, direction, amount::text AS amount, reference FROM wallet_entries
             WHERE tenant_id = ${tenantA.tenantId} AND payment_id = ${paymentId}
               AND reason = 'GATEWAY_LATE_CREDIT'`,
      );

    const countOf = async (query: ReturnType<typeof sql>) =>
      Number((await rows<{ n: string }>(query))[0]?.n ?? '0');

    /** What every route's returned money leaves behind, once (gateway-money-returned.test.ts). */
    async function expectReturnedOnce(paymentId: string, amount: string) {
      expect(await lateCredits(paymentId)).toEqual([
        {
          reason: 'GATEWAY_LATE_CREDIT',
          direction: 'CREDIT',
          amount,
          reference: `${paymentId}:late-credit`,
        },
      ]);
      expect((await invoiceOf(paymentId)).outcome).toBe('LATE_CREDITED');
      expect(
        await countOf(
          sql`SELECT count(*)::text AS n FROM customer_notifications
               WHERE tenant_id = ${tenantA.tenantId} AND subject_id = ${paymentId}
                 AND kind = 'GATEWAY_LATE_PAYMENT_CREDITED'`,
        ),
      ).toBe(1);
      const events = await rows<{ payload: Record<string, unknown> }>(
        sql`SELECT payload FROM outbox_messages
             WHERE tenant_id = ${tenantA.tenantId} AND event_type = 'PaymentLateCredited'
               AND aggregate_id = ${paymentId}`,
      );
      expect(events).toHaveLength(1);
      expect(events[0]!.payload).toMatchObject({ basis: 'RETURNED', amountMinor: amount });
      const audits = await rows<{ after: Record<string, unknown> }>(
        sql`SELECT after FROM audit_logs
             WHERE action = 'payment.gateway_late_credit' AND entity_id = ${paymentId}`,
      );
      expect(audits).toHaveLength(1);
      expect(audits[0]!.after).toMatchObject({ basis: 'RETURNED', credited: true });
      // Accounted for: not an operator's late completion.
      expect((await invoiceOf(paymentId)).late_completion_observed_at).toBeNull();
      expect(await opsCodes()).not.toContain('payments.gateway_late_completion');
    }

    async function opsLogOn() {
      const flagKey = () => `p402-log-${String((updateId += 1))}`;
      await api.container.featureFlags.set(tenantA, owner, {
        key: 'ops_notifications',
        enabled: true,
        expectedVersion: null,
        idempotencyKey: flagKey(),
        confirmKey: 'ops_notifications',
        reason: 'OQ-V095-P4-02 financial log.',
      });
      await api.container.settingsService.set(tenantA, owner, {
        key: 'ops.notifications.telegram_chat_id',
        value: '-1001234567890',
        expectedVersion: null,
        idempotencyKey: flagKey(),
      });
    }

    async function financialLogs() {
      for (let round = 0; round < 20; round += 1) {
        if ((await api.container.relay.processBatch()).claimed === 0) break;
      }
      return (
        await rows<{ template_key: string }>(
          sql`SELECT template_key FROM notifications
               WHERE tenant_id = ${tenantA.tenantId} AND template_key LIKE 'ops.financial.late%'`,
        )
      ).map((row) => row.template_key);
    }

    it('returns a charge recorded for a CANCELLED attempt to the wallet, once however often it arrives (P4-02)', async () => {
      await opsLogOn();
      const { orderId, paymentId, amount, invoice } = await invoicedOrder();
      await api.container.orders.cancelByCustomer(inBot(), systemActor('p402-cancel'), {
        idempotencyKey: 'p402-cancel',
        customerId: maryam,
        orderId,
      });
      expect(await paymentState(paymentId)).toBe('CANCELLED');

      // The customer had the invoice open and paid it anyway; Telegram delivers it three times.
      for (let delivery = 0; delivery < 3; delivery += 1) {
        const answered = await successfulPayment(
          invoice.provider_order_id,
          Number(invoice.sent_amount),
          'p402-cancelled',
        );
        expect(answered.statusCode).toBeLessThan(300);
      }
      await worker();
      await expectReturnedOnce(paymentId, amount);
      // Nothing else moved: the attempt stays CANCELLED, the order stays cancelled.
      expect(await paymentState(paymentId)).toBe('CANCELLED');
      expect(await orderState(orderId)).toBe('CANCELLED');
      // The same operator log as every route's returned money.
      expect(await financialLogs()).toEqual(['ops.financial.late_credit_returned']);

      // A DIFFERENT charge for the same attempt is a second payment: the operator's, never a credit.
      await successfulPayment(
        invoice.provider_order_id,
        Number(invoice.sent_amount),
        'p402-second',
      );
      expect(await lateCredits(paymentId)).toHaveLength(1);
      expect((await invoiceOf(paymentId)).provider_charge_id).toBe('p402-cancelled');
      expect(await opsCodes()).toContain('payments.gateway_identity_mismatch');
    });

    it('returns a charge for an order the wallet paid after the attempt was opened (P4-02)', async () => {
      const { orderId, paymentId, amount, invoice } = await invoicedOrder();
      await api.container.wallet.adjust(tenantA, owner, maryam, {
        idempotencyKey: 'p402-fund',
        direction: 'CREDIT',
        amountMinor: 260_000n,
        currency: 'IRT',
        note: 'موجودی آزمایشی',
      });
      await api.container.payments.settleFromWallet(inBot(), systemActor('p402-wallet'), maryam, {
        idempotencyKey: 'p402-wallet',
        orderId,
      });
      // `settleFromWallet` withdrew the open Stars attempt; the order is the wallet's.
      expect(await paymentState(paymentId)).toBe('CANCELLED');
      expect(await orderState(orderId)).toBe('PAID');

      await successfulPayment(invoice.provider_order_id, Number(invoice.sent_amount), 'p402-w');
      await expectReturnedOnce(paymentId, amount);
      expect(await paymentState(paymentId)).toBe('CANCELLED');
      expect(await orderState(orderId)).toBe('PAID');
    });

    it('returns a charge for an order another payment settled while this attempt was still PENDING (P4-02)', async () => {
      const { orderId, paymentId, amount, invoice } = await invoicedOrder();
      /*
       * The order left AWAITING_PAYMENT while this attempt stayed PENDING — what a sibling close
       * that skipped a held row leaves (gateway-money-returned.test.ts builds it with two
       * providers); here the order is moved directly, the Stars attempt left as it was.
       */
      await api.container.database.db.execute(
        sql`UPDATE orders SET state = 'PAID', settled_at = now() WHERE id = ${orderId}`,
      );
      await successfulPayment(invoice.provider_order_id, Number(invoice.sent_amount), 'p402-p');
      await expectReturnedOnce(paymentId, amount);
      // It can never settle the order: one confirmed payment per order.
      expect(await paymentState(paymentId)).toBe('PENDING');
    });
  });

  describe('refunds (A6)', () => {
    it('keeps the Telegram refund request behind the dedicated Digital refund transport', () => {
      const sourceRoot = join(__dirname, '../../apps/api/src');
      const requestFiles: string[] = [];
      const helperFiles: string[] = [];
      const walk = (dir: string) => {
        for (const entry of readdirSync(dir)) {
          const path = join(dir, entry);
          if (statSync(path).isDirectory()) walk(path);
          else if (path.endsWith('.ts')) {
            const source = readFileSync(path, 'utf8');
            if (/['"`/]refundStarPayment['"`]/u.test(source)) requestFiles.push(path);
            if (/\btelegramRefundStarPayment\b/u.test(source)) helperFiles.push(path);
          }
        }
      };
      walk(sourceRoot);
      const helper = join(sourceRoot, 'infrastructure/telegram/send-message.ts');
      const transport = join(
        sourceRoot,
        'modules/commerce/payments/infrastructure/telegram-digital-stars-refund.transport.ts',
      );
      expect(requestFiles).toEqual([helper]);
      expect(helperFiles.sort()).toEqual([helper, transport]);
    });
  });

  // -------------------------------------------------------------------------------------
  // The order fixtures: a Marzban panel, a product, and the customer's own taps.
  // -------------------------------------------------------------------------------------

  async function tapAs(from: number, data: string) {
    return webhook(BOT_A, {
      callback_query: {
        id: `cbq-${String(updateId)}`,
        from: { id: from, is_bot: false, first_name: 'Customer' },
        chat_instance: 'ci',
        message: {
          message_id: (messageId += 1),
          date: 0,
          chat: { id: from, type: 'private' },
          from: { id: 999999, is_bot: true, first_name: 'Nexa' },
          text: 'x',
        },
        data,
      },
    });
  }

  async function draftOrder(priceMinor: bigint): Promise<string> {
    panel = await startFakeMarzban({ host: '127.0.0.2' });
    const created = await api.container.panels.create(tenantA, owner, {
      name: 'Marzban A',
      providerType: 'marzban',
      baseUrl: panel.baseUrl,
      credentials: { username: panel.username, password: panel.password },
      activation: { proxyProtocols: ['vless'], inboundTags: { vless: ['VLESS TCP'] } },
      idempotencyKey: 'panel-stars-create',
    });
    await validatePanelConnection(api.container, tenantA, created.view.panel.id);
    const products = new DrizzleProductRepository(api.container.database.db);
    const row = await products.create(tenantA, {
      id: api.container.ids.uuid() as ProductId,
      draft: {
        title: 'پلن ستاره',
        description: null,
        audience: 'EVERYONE',
        sortOrder: 10,
        panelId: created.view.panel.id as PanelId,
        categoryId: SEED_IDS.categoryA as ProductCategoryId,
        specification: { durationDays: 30, trafficBytes: 53_687_091_200n, deviceLimit: null },
        price: money(priceMinor, 'IRT'),
        display: EMPTY_PRODUCT_DISPLAY,
      },
      now: api.container.clock.now(),
    });
    await products.setStatus(tenantA, row.id, 'INACTIVE', 'ACTIVE', api.container.clock.now());
    await tapAs(MARYAM, `p:${row.id}`);
    const [draft] = await rows<{ id: string }>(
      sql`SELECT id FROM orders WHERE tenant_id = ${tenantA.tenantId} AND customer_id = ${maryam}
          ORDER BY created_at DESC LIMIT 1`,
    );
    if (draft === undefined) throw new Error('no draft');
    await tapAs(MARYAM, `Z:${draft.id}`);
    return draft.id;
  }
});
