import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DIGITAL_PAYMENT_METHODS,
  DIGITAL_STORE_ACCESS_MODE_SETTING,
  VIRTUAL_SERVICES_FLAG,
  digitalMethodPermittedOn,
  money,
  type ActorContext,
  type BotInstanceId,
  type CorrelationId,
  type DigitalGatewayConfig,
  type DigitalGatewaySecret,
  type DigitalPaymentMethod,
  type PaymentGatewayProvider,
  type TenantContext,
  type UserId,
} from '@nexa/contracts';
import { digitalTermsTextHash } from '../../apps/api/src/modules/commerce/digital-orders/application/digital-order-confirm.service';
import { DrizzleCustomerReminderFactsReader } from '../../apps/api/src/modules/commerce/messaging/infrastructure/drizzle-customer-reminder-facts.reader';
import { timestampedSignatureOf } from '../../apps/api/src/modules/commerce/payments/infrastructure/timestamped-webhook-signature';
import { SafeHttpClient } from '../../apps/api/src/infrastructure/net/safe-http';
import { MockCustomBridge } from '../support/mock-custom-bridge';
import { FakeTonPaysTelegram } from './tonpays-telegram-fixture';
import {
  adminActorFor,
  createAdmin,
  createTestContext,
  SEED_IDS,
  tenantA,
  tenantB,
  type TestContext,
} from './harness';

/**
 * The digital shop's own payment accounts, end to end against a real database: every provider this
 * installation has, through the container's own services. Only the providers' HTTP is synthetic,
 * and nothing here is evidence of how a real provider behaves.
 */

const BOT = SEED_IDS.botA1 as BotInstanceId;
const SCOPE: TenantContext = { ...tenantA, botInstanceId: BOT };
const TERMS = 'شرایط آزمایشی فروش';
const PRICE = 250_000n;
const TELEGRAM_ID = '910910';

const BRIDGE_URL = 'https://bridge.example/nexa';
const DIGITAL_BRIDGE_SECRET = 'cgw_digital_fixture_secret_0123456789abcdef';
const ORDINARY_BRIDGE_SECRET = 'cgw_ordinary_fixture_secret_0123456789abcdef';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

interface Sent {
  readonly host: string;
  readonly path: string;
  readonly headers: Headers;
  readonly body: Record<string, unknown>;
}

/** One synthetic HTTP for every provider, by the host and path its adapter dials. */
class FakeProviders {
  readonly sent: Sent[] = [];
  readonly telegram = new FakeTonPaysTelegram();
  /** Two merchants behind one bridge address, told apart by the secret that signs. */
  readonly bridges = new Map(
    [DIGITAL_BRIDGE_SECRET, ORDINARY_BRIDGE_SECRET].map((secret) => [
      secret,
      new MockCustomBridge({ secret, basePath: '/nexa', now: () => new Date() }),
    ]),
  );
  /** The provider reports a payment of another amount than the one asked for. */
  short = false;
  /** Provider order ids the customer has paid. */
  readonly paid = new Set<string>();
  private readonly invoices = new Map<string, Record<string, unknown>>();

  private reported(amount: unknown): number | string {
    const asked = Number(amount);
    return this.short ? asked - (asked > 1000 ? 1000 : asked / 2) : (amount as number | string);
  }

  /** The customer pays everything that is open. */
  settle(orderRef: string): void {
    this.paid.add(orderRef);
    for (const one of this.telegram.invoices.values()) {
      // This provider's `final_amount` is its own transfer figure; the order's is `request_amount`.
      if (this.short) (one as { amount: number }).amount -= 1000;
      this.telegram.set(one.invoiceId, 'completed', true);
    }
    for (const bridge of this.bridges.values()) {
      const payment = bridge.payments.get(orderRef);
      if (payment !== undefined) {
        bridge.set(orderRef, 'PAID', this.short ? payment.amount - 1000n : payment.amount);
      }
    }
  }

  /** The bridge accepts only the merchant whose secret signed the request. */
  readonly send: SafeHttpClient['send'] = async (baseUrl, request) => {
    if (baseUrl !== BRIDGE_URL) throw new Error(`Unexpected synthetic bridge: ${baseUrl}`);
    let answer: Awaited<ReturnType<SafeHttpClient['send']>> | undefined;
    for (const bridge of this.bridges.values()) {
      answer = await bridge.http.send(baseUrl, request);
      if (answer.ok && answer.status !== 401) return answer;
    }
    if (answer === undefined) throw new Error('No synthetic bridge.');
    return answer;
  };

  /** The last create this provider received. */
  created(match: (sent: Sent) => boolean): Sent {
    const found = this.sent.findLast(match);
    if (found === undefined) throw new Error('No synthetic create was sent.');
    return found;
  }

  readonly fetch = async (input: unknown, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(String(input));
    if (url.pathname.startsWith('/api/custom/v1/')) {
      return this.telegram.fetch(url.toString(), init as never);
    }
    const body =
      typeof init.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    const sent = { host: url.host, path: url.pathname, headers: new Headers(init.headers), body };
    this.sent.push(sent);
    const { path } = sent;
    const post = init.method === 'POST';
    if (post && path.endsWith('/api/v1/invoices/create')) {
      const id = `TP-${String(this.invoices.size + 1).padStart(8, '0')}`;
      this.invoices.set(id, body);
      return json(
        {
          invoice_id: id,
          order_id: body['order_id'],
          request_amount: body['amount'],
          final_amount: body['amount'],
          status: 'pending',
          invoice_url: `https://t.me/TonPaysInvoiceBot?start=inv_${id}`,
          web_invoice_url: `https://pay.tonpays.online/i/${id}?p=xyz`,
          callback_url: body['callback_url'],
        },
        201,
      );
    }
    if (post && path.endsWith('/api/v1/invoices/check')) {
      const invoice = this.invoices.get(String(body['invoice_id'])) ?? {};
      const paid = this.paid.has(String(invoice['order_id']));
      return json({
        invoice_id: body['invoice_id'],
        order_id: invoice['order_id'],
        request_amount: this.reported(invoice['amount']),
        final_amount: this.reported(invoice['amount']),
        status: paid ? 'completed' : 'pending',
        paid,
      });
    }
    if (url.host === 'api.tonpays.org') {
      if (post) this.invoices.set('TP-V2', body);
      const invoice = this.invoices.get('TP-V2');
      const requested = /^\/api\/v2\/invoices\/([^/]+)\/$/u.exec(path)?.[1];
      if (
        invoice === undefined ||
        (!post && requested !== 'TP-V2' && requested !== invoice['order_id'])
      ) {
        return json({ success: false, code: 'not_found', data: null }, 404);
      }
      const amount = Number(post ? invoice['amount'] : this.reported(invoice['amount']));
      const paid = this.paid.has(String(invoice['order_id']));
      return json(
        {
          success: true,
          data: {
            invoice_id: 'TP-V2',
            order_id: invoice['order_id'],
            payer: invoice['payer'],
            currency: 'IRR',
            amount,
            payer_fee_amount: 0,
            final_amount: amount,
            paid_amount: paid ? amount : 0,
            remaining_amount: paid ? 0 : amount,
            bot_invoice_url: 'https://t.me/TonPaysInvoiceApp?start=TP-V2',
            web_invoice_url: 'https://pay.tonpays.org/i/TP-V2',
            status: paid ? 'approved' : 'pending',
            rejection: null,
            receipts: [],
            created_at: new Date().toISOString(),
          },
        },
        post ? 201 : 200,
      );
    }
    if (path === '/webservice/basic/getLink.php') {
      return json({
        success: true,
        data: { redirectUrl: `https://pay.centralapi.org/p/${String(body['orderId'])}` },
      });
    }
    if (path === '/webservice/basic/verify.php') {
      const link = this.created((one) => one.path.endsWith('getLink.php')).body;
      return this.paid.has(String(body['orderId']))
        ? json({
            success: true,
            data: {
              amount: this.reported(link['amount']),
              userId: link['userId'],
              referenceId: 'REF-1',
              userCardNumber: '603799******0001',
            },
          })
        : json({ success: false, message: 'not paid' });
    }
    if (path.startsWith('/api/v1/payments')) {
      const link = post && path === '/api/v1/payments' ? body : this.invoices.get('TETRA');
      this.invoices.set('TETRA', link ?? {});
      const token = 'tok0001ABCDEFGHIJ';
      const amount = String(link?.['amount']);
      if (path === '/api/v1/payments') {
        return json(
          {
            token,
            payment_url: `https://tetrapay.online/pay/${token}`,
            amount,
            payable_amount: amount,
            expires_at: new Date(Date.now() + 1_800_000).toISOString(),
          },
          201,
        );
      }
      const paid = this.paid.has(String(link?.['order_id']));
      const reported = String(this.reported(amount));
      return json({
        token,
        status: paid ? 'paid' : 'created',
        order_id: link?.['order_id'],
        amount: reported,
        payable_amount: reported,
        received_amount: paid ? reported : null,
        net_amount: reported,
        fee_total: '0',
        fee_payer: '0',
        fee_merchant: '0',
        method: paid ? 'card' : null,
        paid_at: paid ? new Date().toISOString() : null,
        verified_before: false,
      });
    }
    if (path === '/api/v1/send' || path.startsWith('/api/v1/status/')) {
      if (post) this.invoices.set('RIALIT', body);
      const send = this.invoices.get('RIALIT') ?? {};
      const paid = this.paid.has(String(send['order_id']));
      return json({
        token: 'hT4xQm9ZkR2vB7nLc8WpY3dJf6Gs0001',
        order_id: send['order_id'],
        payer_id: send['payer_id'],
        amount: post ? send['amount'] : this.reported(send['amount']),
        payer_amount: post ? send['amount'] : this.reported(send['amount']),
        payer_fee: 0,
        status: paid ? 'paid' : 'pending',
        ...(paid ? { paid_at: new Date().toISOString(), reference: '123456789012' } : {}),
      });
    }
    if (path === '/v1/invoice') {
      this.invoices.set('NOW', body);
      return json({
        id: '4522625001',
        order_id: body['order_id'],
        price_amount: String(body['price_amount']),
        price_currency: body['price_currency'],
        pay_currency: null,
        ipn_callback_url: body['ipn_callback_url'],
        invoice_url: 'https://nowpayments.io/payment/?iid=4522625001',
      });
    }
    if (path.startsWith('/v1/payment/')) {
      const invoice = this.invoices.get('NOW') ?? {};
      const payment = {
        payment_id: 77,
        invoice_id: 4522625001,
        order_id: invoice['order_id'],
        payment_status: 'finished',
        price_amount: Number(this.reported(invoice['price_amount'])),
        price_currency: 'usd',
        pay_currency: 'usdttrc20',
        pay_amount: 10.05,
        actually_paid: 10.05,
        outcome_amount: 9.99,
        outcome_currency: 'usdterc20',
        pay_address: 'TXyzABCDEFGHJKLMNPQRSTUVWXYZ123456',
        updated_at: new Date().toISOString(),
      };
      if (path !== '/v1/payment/') return json(payment);
      const paid = this.paid.has(String(invoice['order_id']));
      return json({ data: paid ? [payment] : [], limit: 100, page: 0, pagesCount: 1, total: 1 });
    }
    throw new Error(`Unexpected synthetic request: ${url.host}${path}`);
  };
}

const HOSTED: readonly {
  readonly method: DigitalPaymentMethod;
  readonly secrets: Partial<Record<DigitalGatewaySecret, string>>;
  readonly config?: DigitalGatewayConfig;
}[] = [
  { method: 'TONPAYS', secrets: { API_KEY: 'tp_digital_fixture_key_0001' } },
  {
    method: 'TONPAYS_V2',
    secrets: { API_KEY: 'tpk_digital_fixture', WEBHOOK_SECRET: 'whsec_digital' },
  },
  { method: 'TONPAYS_TELEGRAM', secrets: { API_KEY: 'tptg_digital_fixture_key' } },
  {
    method: 'NOWPAYMENTS',
    secrets: { API_KEY: 'np_digital_fixture_key', WEBHOOK_SECRET: 'np_digital_ipn' },
  },
  {
    method: 'CENTRALPAY',
    secrets: { API_KEY: 'cp_digital_fixture_key', VERIFY_KEY: 'cp_digital_verify' },
  },
  { method: 'TETRAPAY', secrets: { API_KEY: 'tetra_digital_fixture_key' } },
  { method: 'RIALIT', secrets: { API_KEY: 'rialit_digital_fixture_key' } },
  {
    method: 'CUSTOM',
    secrets: { API_KEY: DIGITAL_BRIDGE_SECRET },
    config: { endpointBaseUrl: BRIDGE_URL },
  },
];

describe('the digital shop’s own payment accounts', () => {
  let ctx: TestContext;
  let owner: ActorContext;
  let buyer: UserId;
  let providers: FakeProviders;
  const actor: ActorContext = {
    type: 'SYSTEM_JOB',
    id: 'miniapp:synthetic',
    label: null,
    surface: 'MINI_APP',
    correlationId: randomUUID() as CorrelationId,
  };
  const rows = async (query: ReturnType<typeof sql>) =>
    (await ctx.container.database.db.execute(query)).rows as Record<string, unknown>[];

  beforeAll(async () => {
    vi.stubGlobal('fetch', (input: unknown, init: RequestInit) => providers.fetch(input, init));
    ctx = await createTestContext();
  }, 120_000);

  afterAll(async () => {
    try {
      await ctx?.close();
    } finally {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  });

  beforeEach(async () => {
    providers = new FakeProviders();
    vi.spyOn(SafeHttpClient.prototype, 'send').mockImplementation((baseUrl, request) =>
      providers.send(baseUrl, request),
    );
    await ctx.reset();
    const { container } = ctx;
    container.setInstallationTenant(tenantA.tenantId);
    owner = adminActorFor(
      await createAdmin(container, tenantA, { username: 'digital-owner', roleKeys: ['owner'] }),
    );
    buyer = container.ids.uuid() as UserId;
    await rows(sql`INSERT INTO customers (id, tenant_id, telegram_user_id, first_name)
      VALUES (${buyer}, ${tenantA.tenantId}, ${TELEGRAM_ID}, 'Buyer')`);
    await rows(sql`UPDATE bot_instances SET status = 'ACTIVE',
      webhook_url = 'https://bot.example.test/telegram/webhook/x', webhook_registered_at = now()
      WHERE id = ${BOT}`);
    for (const key of [VIRTUAL_SERVICES_FLAG.key, 'central_fx']) {
      await rows(sql`INSERT INTO feature_flag_states (id, tenant_id, flag_key, enabled, version)
        VALUES (${randomUUID()}, ${tenantA.tenantId}, ${key}, true, 1)`);
    }
  });

  async function configure(
    method: DigitalPaymentMethod,
    options: {
      secrets?: Partial<Record<DigitalGatewaySecret, string>>;
      config?: DigitalGatewayConfig;
      settings?: object;
    } = {},
  ) {
    for (const [secret, value] of Object.entries(options.secrets ?? {})) {
      await ctx.container.digitalPayments.setSecret(tenantA, owner, {
        provider: method,
        secret,
        value,
        idempotencyKey: randomUUID(),
      });
    }
    return ctx.container.digitalPayments.configure(tenantA, owner, {
      provider: method,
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
        ...options.settings,
      },
      ...(options.config === undefined ? {} : { config: options.config }),
      idempotencyKey: randomUUID(),
    });
  }

  async function product(strategy: 'INVENTORY' | 'MANUAL' | 'INVENTORY_THEN_MANUAL', stock = 1) {
    const [category, item, variant] = [randomUUID(), randomUUID(), randomUUID()];
    const { tenantId } = tenantA;
    const steps = [
      ...(strategy === 'MANUAL' ? [] : [{ kind: 'ALLOCATE_INVENTORY' }]),
      ...(strategy === 'INVENTORY' ? [] : [{ kind: 'MANUAL_ACTION', instructionsFa: 'تحویل' }]),
    ];
    const plan = JSON.stringify({ strategy, steps, revealAfter: 'COMPLETION' });
    await rows(sql`INSERT INTO dp_categories (tenant_id, id, title_fa, created_at)
      VALUES (${tenantId}, ${category}, 'دسته', now())`);
    await rows(sql`INSERT INTO dp_products (tenant_id, id, category_id, title_fa, created_at)
      VALUES (${tenantId}, ${item}, ${category}, 'محصول', now())`);
    await rows(sql`INSERT INTO dp_variants (tenant_id, id, product_id, title_fa, price_amount,
        currency, max_quantity, availability, purchase_limits, policy, fulfillment_plan, stock_source,
        publishable, status, created_at)
      VALUES (${tenantId}, ${variant}, ${item}, 'گونه', ${PRICE}, 'IRT', 5,
        '{"startsAt":null,"endsAt":null}', '{"perCustomer":null}',
        ${JSON.stringify({ termsFa: TERMS, warrantyDays: null })}::jsonb, ${plan}::jsonb,
        ${strategy === 'MANUAL' ? 'MANUAL' : 'INVENTORY'}, true, 'PUBLISHED', now())`);
    await rows(sql`INSERT INTO dp_activation_records
      (tenant_id, variant_id, revision, admin_id, activated_at)
      VALUES (${tenantId}, ${variant}, 1, ${owner.id}, now())`);
    for (let n = 0; n < stock && strategy !== 'MANUAL'; n += 1) {
      const id = randomUUID();
      const code = ctx.container.cipher.encrypt(`CODE-${String(n)}`, {
        tenantId,
        entityId: id,
        purpose: 'digital_inventory.code',
      });
      await rows(sql`INSERT INTO dp_inventory_items
        (tenant_id, id, variant_id, code_ciphertext, code_key_id, created_at)
        VALUES (${tenantId}, ${id}, ${variant}, ${code.ciphertext}, ${code.keyId}, now())`);
    }
    return variant;
  }

  const order = (variantId: string, outsideTelegram = true) =>
    ctx.container.digitalOrderConfirm.confirm(
      SCOPE,
      actor,
      buyer,
      {
        variantId,
        expectedRevision: 1,
        quantity: 1,
        expectedForm: null,
        termsTextHash: digitalTermsTextHash(TERMS),
        inputs: {},
        idempotencyKey: randomUUID(),
      },
      outsideTelegram,
    );
  const pay = (orderId: string, method: DigitalPaymentMethod) =>
    ctx.container.digitalWebCheckout.pay(SCOPE, actor, buyer, {
      orderId,
      method,
      idempotencyKey: randomUUID(),
    });
  const stateOf = async (orderId: string) =>
    (
      await rows(sql`SELECT o.state, f.state AS fulfillment,
        (SELECT count(*)::int FROM payments p WHERE p.order_id = o.id AND p.state = 'CONFIRMED') AS paid
        FROM orders o LEFT JOIN dp_order_fulfillments f ON f.order_id = o.id
        WHERE o.id = ${orderId}`)
    )[0];
  const invoiceOf = async (paymentId: string) =>
    (
      await rows(sql`SELECT provider_order_id, creation_state, payment_lane, digital_account_id,
        creation_error_code, last_inquiry_error_code FROM gateway_invoices WHERE payment_id = ${paymentId}`)
    )[0] ?? {};
  /** The central rate NOWPayments prices by. */
  const rate = () =>
    rows(sql`INSERT INTO fx_quotes (tenant_id, base_asset, quote_currency, rate_mantissa,
      rate_scale, source, source_at, fetched_at, quote_id, policy_version)
      VALUES (${tenantA.tenantId}, 'USDT', 'IRT', 100000, 0, 'WALLEX', NULL, now(),
        'v1:WALLEX:USDT-IRT:100000e-0:-:test', 1)`);
  const askNow = () =>
    rows(sql`UPDATE gateway_invoices SET next_inquiry_at = now() - interval '1 second',
      last_inquiry_at = NULL WHERE creation_state = 'CREATED' AND outcome IS NULL`);

  /** TonPays V2's approval, signed with `key`, at the digital shop's address. */
  function signedV2(key: string, at: Date) {
    const sent = providers.created((one) => one.host === 'api.tonpays.org' && 'payer' in one.body);
    const amount = sent.body['amount'];
    const body = Buffer.from(
      JSON.stringify({
        event: 'invoice.approved',
        invoice_id: 'TP-V2',
        order_id: sent.body['order_id'],
        status: 'approved',
        payer: sent.body['payer'],
        currency: 'IRR',
        request_amount: amount,
        final_amount: amount,
        paid_amount: amount,
        payer_fee_amount: 0,
        merchant_fee_amount: 1000,
        rejection: null,
        created_at: new Date(at.getTime() - 60_000).toISOString(),
        updated_at: at.toISOString(),
      }),
    );
    const stamp = String(Math.floor(at.getTime() / 1000));
    return ctx.container.digitalTonPaysV2Callback.receive(tenantA, {
      body,
      headers: {
        'content-type': 'application/json',
        'x-tonpays-event': 'invoice.approved',
        'x-tonpays-delivery': '00000000-0000-4000-8000-000000000001',
        'x-tonpays-attempt': '1',
        'x-tonpays-invoice-id': 'TP-V2',
        'x-tonpays-signature': `t=${stamp},v1=${timestampedSignatureOf(key, stamp, body)}`,
      },
    });
  }

  it('permits Stars only inside Telegram and every other method only outside it', () => {
    for (const method of DIGITAL_PAYMENT_METHODS) {
      const stars = method === 'TELEGRAM_STARS';
      expect(digitalMethodPermittedOn(method, 'TELEGRAM_BOT')).toBe(stars);
      expect(digitalMethodPermittedOn(method, 'TELEGRAM_MINIAPP')).toBe(stars);
      expect(digitalMethodPermittedOn(method, 'EXTERNAL_WEB')).toBe(!stars);
    }
  });

  it.each(HOSTED)(
    '$method: takes a digital payment on its own account and settles it on the provider’s word',
    async ({ method, secrets, config }) => {
      await rate();
      await configure(method, { secrets, ...(config === undefined ? {} : { config }) });
      const { orderId } = await order(await product('INVENTORY'));
      const { paymentId } = await pay(orderId, method);

      // The ordinary lane passes first and finds nothing of the shop's.
      await ctx.container.gatewayPayments.runOnce(tenantA);
      expect(await invoiceOf(paymentId)).toMatchObject({ payment_lane: 'DIGITAL' });
      expect(providers.sent).toEqual([]);

      const report = await ctx.container.digitalGatewayPayments.runOnce(tenantA);
      const invoice = await invoiceOf(paymentId);
      expect({ report, invoice }).toMatchObject({
        report: { created: 1, laneFailures: 0, rowFailures: 0 },
        invoice: { creation_state: 'CREATED', creation_error_code: null },
      });
      expect(await stateOf(orderId)).toMatchObject({ state: 'AWAITING_PAYMENT', paid: 0 });

      await askNow();
      await ctx.container.digitalGatewayPayments.runOnce(tenantA);
      expect(await stateOf(orderId)).toMatchObject({ state: 'AWAITING_PAYMENT', paid: 0 });

      const orderRef = String(invoice['provider_order_id']);
      providers.settle(orderRef);
      // Paid at the provider, and still nothing to the ordinary lane.
      await askNow();
      await ctx.container.gatewayPayments.runOnce(tenantA);
      expect(await stateOf(orderId)).toMatchObject({ state: 'AWAITING_PAYMENT', paid: 0 });
      if (method === 'TONPAYS_V2') {
        // TonPays V2 settles on two witnesses: the inquiry, and its own signed callback.
        const at = new Date();
        expect(await signedV2('whsec_ordinary_or_wrong', at)).toBe('UNVERIFIED');
        expect(await signedV2('whsec_digital', at)).toBe('STORED');
        expect(await signedV2('whsec_digital', at)).toBe('DUPLICATE');
      }
      await askNow();
      const settled = await ctx.container.digitalGatewayPayments.runOnce(tenantA);
      expect({
        settled,
        order: await stateOf(orderId),
        invoice: await invoiceOf(paymentId),
      }).toMatchObject({
        settled: { laneFailures: 0, rowFailures: 0 },
        order: { state: 'PAID', fulfillment: 'DELIVERED', paid: 1 },
      });
      // Asked again, it settles nothing twice, and no wallet row appeared.
      await askNow();
      await ctx.container.digitalGatewayPayments.runOnce(tenantA);
      expect(await stateOf(orderId)).toMatchObject({ paid: 1 });
      expect(await rows(sql`SELECT 1 FROM wallet_entries`)).toEqual([]);
    },
  );

  it.each(HOSTED)(
    '$method: never settles a payment of another amount than the order’s',
    async ({ method, secrets, config }) => {
      await rate();
      await configure(method, { secrets, ...(config === undefined ? {} : { config }) });
      const { orderId } = await order(await product('INVENTORY'));
      const { paymentId } = await pay(orderId, method);
      await ctx.container.digitalGatewayPayments.runOnce(tenantA);
      const invoice = await invoiceOf(paymentId);
      expect(invoice).toMatchObject({ creation_state: 'CREATED' });
      providers.short = true;
      providers.settle(String(invoice['provider_order_id']));
      await askNow();
      await ctx.container.digitalGatewayPayments.runOnce(tenantA);
      expect(await stateOf(orderId)).toMatchObject({ paid: 0, fulfillment: null });
      expect(await rows(sql`SELECT 1 FROM dp_allocations`)).toEqual([]);
      expect(await rows(sql`SELECT 1 FROM wallet_entries`)).toEqual([]);
    },
  );

  /** The VPN shop's own account at the same provider, as the ordinary page sets it up. */
  async function ordinary(
    method: DigitalPaymentMethod,
    secrets: Partial<Record<DigitalGatewaySecret, string>>,
  ) {
    const { paymentGateways } = ctx.container;
    const at = { idempotencyKey: '', provider: method };
    const next = () => ({ ...at, idempotencyKey: randomUUID() });
    await paymentGateways.configure(tenantA, owner, {
      ...next(),
      config: {
        displayName: 'درگاه VPN',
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
      },
    });
    if (method === 'CUSTOM') {
      await paymentGateways.setEndpoint(tenantA, owner, {
        ...next(),
        baseUrl: BRIDGE_URL,
        ipAllowlist: [],
      });
    }
    await paymentGateways.setCredential(tenantA, owner, {
      ...next(),
      apiKey: secrets.API_KEY ?? '',
    });
    if (secrets.WEBHOOK_SECRET !== undefined) {
      await paymentGateways.setWebhookSecret(tenantA, owner, {
        ...next(),
        secret: secrets.WEBHOOK_SECRET,
      });
    }
    if (secrets.VERIFY_KEY !== undefined) {
      await paymentGateways.setVerifyKey(tenantA, owner, {
        ...next(),
        verifyKey: secrets.VERIFY_KEY,
      });
    }
    const switchTo = (status: 'ACTIVE' | 'DISABLED') =>
      paymentGateways.setStatus(tenantA, owner, { ...next(), status });
    await switchTo('ACTIVE');
    return { switchTo };
  }
  const vpnSecrets = (secrets: Partial<Record<DigitalGatewaySecret, string>>) =>
    Object.fromEntries(
      Object.entries(secrets).map(([key, value]) => [key, value.replace('digital', 'ordinary')]),
    );

  it.each(HOSTED)(
    '$method: the VPN shop’s account and the digital one are switched, keyed and settled apart',
    async ({ method, secrets, config }) => {
      await rate();
      const digital = async () =>
        (await ctx.container.digitalPayments.listSettings(tenantA, owner)).routes.find(
          ({ provider }) => provider === method,
        );
      const vpn = async () =>
        (
          await rows(sql`SELECT g.status, c.api_key_ciphertext, c.webhook_secret_ciphertext,
            c.verify_key_ciphertext FROM payment_gateways g
            JOIN payment_gateway_credentials c ON c.tenant_id = g.tenant_id AND c.provider = g.provider
            WHERE g.tenant_id = ${tenantA.tenantId} AND g.provider = ${method}`)
        )[0];
      const sealed = async () =>
        rows(sql`SELECT api_key_ciphertext, webhook_secret_ciphertext, verify_key_ciphertext
          FROM digital_gateway_credentials WHERE provider = ${method}`);

      // Switching the VPN shop's on switches nothing on here, and lends no key.
      const { switchTo } = await ordinary(method, vpnSecrets(secrets));
      expect(await digital()).toMatchObject({
        enabled: false,
        missing: expect.arrayContaining(['API_KEY']),
      });
      const before = await vpn();
      expect(before).toMatchObject({ status: 'ACTIVE' });

      // Setting the digital one up, switching it, and replacing its key change nothing there.
      await configure(method, { secrets, ...(config === undefined ? {} : { config }) });
      expect(await digital()).toMatchObject({ enabled: true, missing: [] });
      await configure(method, { settings: { enabled: false } });
      expect(await digital()).toMatchObject({ enabled: false });
      await configure(method, { secrets });
      expect(await vpn()).toEqual(before);

      // And the other way round.
      const keys = await sealed();
      await ctx.container.paymentGateways.setCredential(tenantA, owner, {
        idempotencyKey: randomUUID(),
        provider: method,
        apiKey: vpnSecrets(secrets)['API_KEY'] ?? '',
      });
      expect(await sealed()).toEqual(keys);
      await switchTo('DISABLED');
      expect(await digital()).toMatchObject({ enabled: true });
      await switchTo('ACTIVE');

      // A wallet top-up on the VPN shop's account is invisible to the digital lane, even paid.
      const { payment } = await ctx.container.payments.requestGatewayTopup(SCOPE, actor, buyer, {
        idempotencyKey: randomUUID(),
        amount: money(PRICE, 'IRT'),
        provider: method as PaymentGatewayProvider,
      });
      const paidNow = async () =>
        (await rows(sql`SELECT state FROM payments WHERE id = ${payment.id}`))[0]?.['state'];
      await ctx.container.digitalGatewayPayments.runOnce(tenantA);
      expect(await invoiceOf(payment.id)).toMatchObject({ payment_lane: 'ORDINARY' });
      const report = await ctx.container.gatewayPayments.runOnce(tenantA);
      const invoice = await invoiceOf(payment.id);
      expect({ report, invoice }).toMatchObject({ invoice: { creation_state: 'CREATED' } });
      providers.settle(String(invoice['provider_order_id']));
      await askNow();
      await ctx.container.digitalGatewayPayments.runOnce(tenantA);
      expect(await paidNow()).toBe('PENDING');
      // TonPays V2's ordinary settlement needs its own signed callback: tonpays-v2-payment-flow.
      if (method === 'TONPAYS_V2') return;
      await ctx.container.gatewayPayments.runOnce(tenantA);
      expect(await paidNow()).toBe('CONFIRMED');
      expect(await rows(sql`SELECT reason, amount::text AS amount FROM wallet_entries`)).toEqual([
        { reason: 'TOPUP_GATEWAY', amount: PRICE.toString() },
      ]);
    },
  );

  const TRANSFER = {
    config: {
      receivingAccount: {
        bankName: 'بانک آزمایشی',
        holderName: 'فروشگاه دیجیتال',
        cardNumber: '6037991100000001',
        iban: null,
      },
    },
  };

  it('a card transfer goes to the shop’s own card and waits for an operator', async () => {
    await configure('MANUAL_TRANSFER', TRANSFER);
    const { orderId } = await order(await product('INVENTORY'));
    const { paymentId } = await pay(orderId, 'MANUAL_TRANSFER');
    expect(
      await ctx.container.digitalPaymentService.destinationFor(tenantA, owner, paymentId),
    ).toMatchObject({ cardNumber: '6037991100000001' });
    // The ordinary service can neither see nor decide it.
    const note = { note: 'دیده شد', idempotencyKey: randomUUID() };
    await expect(
      ctx.container.payments.confirmManualTransfer(tenantA, owner, paymentId, note),
    ).rejects.toMatchObject({ kind: 'NOT_FOUND' });
    expect(await stateOf(orderId)).toMatchObject({ state: 'AWAITING_PAYMENT', paid: 0 });
    await ctx.container.digitalPaymentService.confirmManualTransfer(
      tenantA,
      owner,
      paymentId,
      note,
    );
    expect(await stateOf(orderId)).toMatchObject({
      state: 'PAID',
      fulfillment: 'DELIVERED',
      paid: 1,
    });
    expect(await rows(sql`SELECT 1 FROM payment_destinations`)).toEqual([]);
  });

  it('a wallet payment is a debit of the buyer’s balance, refused when it is short', async () => {
    await configure('WALLET');
    const variant = await product('INVENTORY');
    const { orderId } = await order(variant);
    await expect(pay(orderId, 'WALLET')).rejects.toMatchObject({ kind: 'CONFLICT' });
    await ctx.container.wallet.adjust(tenantA, owner, buyer, {
      direction: 'CREDIT',
      amountMinor: PRICE,
      currency: 'IRT',
      note: 'آزمایش',
      idempotencyKey: randomUUID(),
    });
    await pay(orderId, 'WALLET');
    expect(await stateOf(orderId)).toMatchObject({ state: 'PAID', fulfillment: 'DELIVERED' });
    expect(
      await rows(
        sql`SELECT coalesce(sum(CASE WHEN direction = 'CREDIT' THEN amount ELSE -amount END), 0)::text AS n FROM wallet_entries`,
      ),
    ).toEqual([{ n: '0' }]);
  });

  it('never pays an order placed inside Telegram, whatever method is asked for', async () => {
    await configure('TELEGRAM_STARS');
    await configure('TONPAYS', { secrets: { API_KEY: 'tp_digital_fixture_key_0001' } });
    const variant = await product('INVENTORY', 2);
    await rows(sql`UPDATE dp_variants SET fixed_stars = 10 WHERE id = ${variant}`);
    const inTelegram = await order(variant, false);
    expect(inTelegram).toMatchObject({ starsAmount: '10' });
    await expect(pay(inTelegram.orderId, 'TONPAYS')).rejects.toMatchObject({ kind: 'NOT_FOUND' });
    const onTheWeb = await order(variant);
    expect(onTheWeb).toMatchObject({ starsAmount: null, paymentId: null });
    await expect(pay(onTheWeb.orderId, 'TELEGRAM_STARS')).rejects.toMatchObject({
      kind: 'CONFLICT',
    });
  });

  it('quotes explicit reseller offers per channel, protects stale quotes and freezes the settled tier', async () => {
    await configure('WALLET');
    const variantId = await product('INVENTORY');
    const tierId = randomUUID();
    const resellerId = randomUUID();
    const offeredMinor = (BigInt(PRICE) - 100n).toString();
    await rows(sql`INSERT INTO reseller_tiers (id, tenant_id, name, pricing_mode, credit_limit_currency)
      VALUES (${tierId}, ${tenantA.tenantId}, 'Digital fixture tier', 'LIST_PRICE', 'IRT')`);
    await rows(sql`INSERT INTO resellers (id, tenant_id, customer_id, tier_id, status, credit_limit_amount)
      VALUES (${resellerId}, ${tenantA.tenantId}, ${buyer}, ${tierId}, 'ACTIVE', NULL)`);
    await rows(
      sql`UPDATE dp_variants SET policy = ${JSON.stringify({
        termsFa: TERMS,
        warrantyDays: null,
        resellerOffers: [{ tierId, amountMinor: offeredMinor, fixedStars: '42' }],
      })}::jsonb WHERE id = ${variantId}`,
    );

    const { digitalOrderConfirm, digitalShop, wallet, digitalAdminOrders } = ctx.container;
    const web = await digitalShop.variant(SCOPE, 'EXTERNAL_WEB', variantId, buyer);
    const telegram = await digitalShop.variant(SCOPE, 'TELEGRAM_BOT', variantId, buyer);
    expect(web.variant.price).toEqual({
      kind: 'MONEY',
      money: { amountMinor: offeredMinor, currency: 'IRT' },
    });
    expect(telegram.variant.price).toEqual({ kind: 'STARS', stars: '42' });
    expect((await digitalShop.catalog(SCOPE, 'TELEGRAM_BOT', {}, buyer)).products).toMatchObject([
      { fromPrice: { kind: 'STARS', stars: '42' } },
    ]);
    await expect(order(variantId)).rejects.toMatchObject({ kind: 'CONFLICT' });

    await wallet.adjust(tenantA, owner, buyer, {
      direction: 'CREDIT',
      amountMinor: BigInt(offeredMinor),
      currency: 'IRT',
      note: 'آزمایش',
      idempotencyKey: randomUUID(),
    });
    const { orderId } = await digitalOrderConfirm.confirm(
      SCOPE,
      actor,
      buyer,
      {
        variantId,
        expectedRevision: 1,
        quantity: 1,
        expectedForm: null,
        inputs: {},
        termsTextHash: web.variant.termsTextHash,
        idempotencyKey: randomUUID(),
      },
      true,
    );
    await pay(orderId, 'WALLET');
    expect(await stateOf(orderId)).toMatchObject({ state: 'PAID', fulfillment: 'DELIVERED' });
    expect(
      await rows(sql`SELECT reseller_tier_id, unit_price_amount::text AS amount
      FROM dp_order_lines WHERE order_id = ${orderId}`),
    ).toEqual([{ reseller_tier_id: tierId, amount: offeredMinor }]);
    expect(
      await digitalAdminOrders.list(tenantA, owner, 20, null, { pricing: 'RESELLER_TIER' }),
    ).toMatchObject({
      items: [{ id: orderId }],
    });
    expect(
      await rows(
        sql`SELECT count(*)::int AS n FROM order_reseller_terms WHERE order_id = ${orderId}`,
      ),
    ).toEqual([{ n: 0 }]);

    await rows(sql`UPDATE resellers SET status = 'SUSPENDED' WHERE id = ${resellerId}`);
    const suspended = await digitalShop.variant(SCOPE, 'EXTERNAL_WEB', variantId, buyer);
    expect(suspended.variant.price).toEqual({
      kind: 'MONEY',
      money: { amountMinor: PRICE.toString(), currency: 'IRT' },
    });
    expect(suspended.variant.termsTextHash).not.toBe(web.variant.termsTextHash);

    const editable = await ctx.container.digitalCatalog.mutate(tenantA, owner, {
      action: 'SET_VARIANT_STATUS',
      id: variantId,
      expectedRevision: 1,
      expectedStatus: 'PUBLISHED',
      status: 'UNPUBLISHED',
      idempotencyKey: randomUUID(),
    });
    if (!('revision' in editable)) throw new Error('Expected the edited digital variant.');
    const {
      id: _id,
      createdAt: _createdAt,
      status: _status,
      publishable: _publishable,
      revision,
      ...draft
    } = editable;
    await expect(
      ctx.container.digitalCatalog.mutate(tenantA, owner, {
        action: 'UPDATE_VARIANT',
        id: variantId,
        expectedRevision: revision,
        idempotencyKey: randomUUID(),
        draft: {
          ...draft,
          price: { ...draft.price, currency: 'USD' },
          policy: { termsFa: TERMS, warrantyDays: null },
        },
      }),
    ).rejects.toMatchObject({ kind: 'CONFLICT' });
  });

  it('keeps the two accounts of one provider apart, in configuration, credentials and state', async () => {
    const ordinary = () =>
      rows(sql`SELECT g.provider, g.status, g.updated_at, c.api_key_ciphertext
        FROM payment_gateways g LEFT JOIN payment_gateway_credentials c
          ON c.tenant_id = g.tenant_id AND c.provider = g.provider ORDER BY g.tenant_id, g.provider`);
    await ctx.container.paymentGateways.setCredential(tenantA, owner, {
      idempotencyKey: randomUUID(),
      provider: 'TONPAYS',
      apiKey: 'tp_ordinary_fixture_key_0001',
    });
    const before = await ordinary();
    // An ordinary key opens nothing here.
    await expect(configure('TONPAYS')).rejects.toMatchObject({
      details: { reason: 'DIGITAL_SETUP_INCOMPLETE', missing: ['API_KEY'] },
    });
    await configure('TONPAYS', { secrets: { API_KEY: 'tp_digital_fixture_key_0001' } });
    expect(await ordinary()).toEqual(before);
    const listed = JSON.stringify(await ctx.container.digitalPayments.listSettings(tenantA, owner));
    expect(listed).not.toContain('tp_digital_fixture_key_0001');
    expect(JSON.stringify(await rows(sql`SELECT before, after FROM audit_logs`))).not.toMatch(
      /tp_(digital|ordinary)_fixture/u,
    );

    const { orderId } = await order(await product('INVENTORY'));
    const { paymentId } = await pay(orderId, 'TONPAYS');
    await ctx.container.digitalGatewayPayments.runOnce(tenantA);
    const sent = providers.created((one) => one.path.endsWith('/invoices/create'));
    expect(JSON.stringify([...sent.headers])).toContain('tp_digital_fixture_key_0001');
    expect(sent.body['callback_url']).toContain('/payments/webhook/digital/tonpays/');
    // The ordinary address finds nothing; the digital one brings the inquiry forward.
    const hook = {
      order_id: sent.body['order_id'],
      invoice_id: 'TP-00000001',
      status: 'completed',
    };
    await rows(sql`UPDATE gateway_invoices SET next_inquiry_at = now() + interval '1 hour'`);
    const due = async () =>
      (
        await rows(sql`SELECT next_inquiry_at < now() + interval '1 minute' AS due
        FROM gateway_invoices WHERE payment_id = ${paymentId}`)
      )[0];
    await ctx.container.gatewayPayments.receiveWebhook(tenantA.tenantId, 'TONPAYS', hook, 'd-1');
    expect(await due()).toEqual({ due: false });
    await ctx.container.digitalGatewayPayments.receiveWebhook(
      tenantA.tenantId,
      'TONPAYS',
      hook,
      'd-2',
    );
    expect(await due()).toEqual({ due: true });
    expect(await stateOf(orderId)).toMatchObject({ paid: 0 });
  });

  it.each(['receipt', 'gateway', 'unknown Stars'] as const)(
    'keeps an expired order at the customer limit while money is in flight (%s)',
    async (kind) => {
      if (kind === 'receipt') await configure('MANUAL_TRANSFER', TRANSFER);
      else await configure('TONPAYS', { secrets: { API_KEY: 'tp_digital_fixture_key_0001' } });
      const variant = await product('INVENTORY', 2);
      await rows(
        sql`UPDATE dp_variants SET purchase_limits = '{"perCustomer":1}'::jsonb WHERE id = ${variant}`,
      );
      const { orderId } = await order(variant);
      if (kind === 'receipt') {
        const { paymentId } = await pay(orderId, 'MANUAL_TRANSFER');
        await rows(sql`INSERT INTO payment_receipts (id, tenant_id, payment_id, customer_id, kind,
          file_id, file_unique_id, bot_instance_id, created_at)
          VALUES (${randomUUID()}, ${tenantA.tenantId}, ${paymentId}, ${buyer}, 'PHOTO', 'f', 'u', ${BOT}, now())`);
      } else if (kind === 'unknown Stars') {
        await rows(sql`INSERT INTO payments (id, tenant_id, customer_id, order_id, business_domain,
          method, gateway_provider, state, amount, currency, reference, created_at, updated_at)
          VALUES (${randomUUID()}, ${tenantA.tenantId}, ${buyer}, ${orderId}, 'DIGITAL', 'GATEWAY',
            'TELEGRAM_STARS', 'UNKNOWN', ${PRICE}, 'IRT', ${randomUUID()}, now(), now())`);
      } else {
        await pay(orderId, 'TONPAYS');
      }
      await expect(order(variant)).rejects.toMatchObject({ kind: 'CONFLICT' });
      await rows(
        sql`UPDATE orders SET expires_at = now() - interval '1 minute' WHERE id = ${orderId}`,
      );
      await expect(order(variant)).rejects.toMatchObject({ kind: 'CONFLICT' });
    },
  );

  it('keeps digital stock reserved through an open gateway payment', async () => {
    await configure('TONPAYS', { secrets: { API_KEY: 'tp_digital_fixture_key_0001' } });
    const { orderId, lineId } = await order(await product('INVENTORY'));
    await rows(
      sql`UPDATE orders SET expires_at = now() + interval '1 minute' WHERE id = ${orderId}`,
    );
    await rows(sql`UPDATE dp_inventory_items SET reserved_until = now() + interval '1 minute'
      WHERE reserved_order_line_id = ${lineId}`);
    const { paymentId } = await pay(orderId, 'TONPAYS');
    expect(
      await rows(sql`SELECT i.reserved_until >= p.expires_at AND p.expires_at > o.expires_at AS held
        FROM dp_inventory_items i, payments p, orders o
        WHERE i.reserved_order_line_id = ${lineId} AND p.id = ${paymentId} AND o.id = ${orderId}`),
    ).toEqual([{ held: true }]);

    // A payment already opened before this fix can still have a shorter reservation.
    await rows(
      sql`UPDATE orders SET expires_at = now() - interval '1 minute' WHERE id = ${orderId}`,
    );
    await rows(sql`UPDATE dp_inventory_items SET reserved_until = now() + interval '1 minute'
      WHERE reserved_order_line_id = ${lineId}`);
    await ctx.container.digitalWebCheckout.sweep(tenantA, 50);
    expect(await stateOf(orderId)).toMatchObject({ state: 'AWAITING_PAYMENT' });
    expect(
      await rows(sql`SELECT reserved_until > now() + interval '1 minute' AS renewed
        FROM dp_inventory_items WHERE reserved_order_line_id = ${lineId}`),
    ).toEqual([{ renewed: true }]);
  });

  it('ends an unpaid order with its stock, and keeps both while a transfer is claimed', async () => {
    await configure('MANUAL_TRANSFER', TRANSFER);
    const variant = await product('INVENTORY', 2);
    const claimed = await order(variant);
    const unpaid = await order(variant);
    const { paymentId } = await pay(claimed.orderId, 'MANUAL_TRANSFER');
    await rows(sql`INSERT INTO payment_receipts (id, tenant_id, payment_id, customer_id, kind,
        file_id, file_unique_id, bot_instance_id, created_at)
      VALUES (${randomUUID()}, ${tenantA.tenantId}, ${paymentId}, ${buyer}, 'PHOTO', 'f', 'u', ${BOT}, now())`);
    await rows(sql`UPDATE orders SET expires_at = now() - interval '1 minute'`);
    await rows(sql`UPDATE payments SET expires_at = now() - interval '1 minute'`);
    await rows(sql`UPDATE dp_inventory_items SET reserved_until = now() + interval '1 minute'`);
    await rows(
      sql`UPDATE orders SET updated_at = now() - interval '1 hour' WHERE id = ${claimed.orderId}`,
    );
    await ctx.container.digitalWebCheckout.sweep(tenantA, 1);
    expect(await stateOf(unpaid.orderId)).toMatchObject({ state: 'AWAITING_PAYMENT' });
    await ctx.container.digitalWebCheckout.sweep(tenantA, 1);
    expect(await stateOf(unpaid.orderId)).toMatchObject({ state: 'EXPIRED' });
    expect(await stateOf(claimed.orderId)).toMatchObject({ state: 'AWAITING_PAYMENT' });
    expect(
      await rows(sql`SELECT state, reserved_until > now() + interval '30 minutes' AS renewed
        FROM dp_inventory_items ORDER BY state`),
    ).toEqual([
      { state: 'AVAILABLE', renewed: null },
      { state: 'RESERVED', renewed: true },
    ]);
    await ctx.container.digitalPaymentService.confirmManualTransfer(tenantA, owner, paymentId, {
      note: 'دیر رسید',
      idempotencyKey: randomUUID(),
    });
    expect(await stateOf(claimed.orderId)).toMatchObject({
      state: 'PAID',
      fulfillment: 'DELIVERED',
    });
  });

  it('defers a renewal without suitable stock and processes the next unpaid order', async () => {
    await configure('TONPAYS', { secrets: { API_KEY: 'tp_digital_fixture_key_0001' } });
    const active = await order(await product('INVENTORY'));
    const unpaid = await order(await product('INVENTORY'));
    const { paymentId } = await pay(active.orderId, 'TONPAYS');
    await rows(sql`UPDATE orders SET expires_at = now() - interval '1 minute'`);
    await rows(
      sql`UPDATE orders SET updated_at = now() - interval '1 hour' WHERE id = ${active.orderId}`,
    );
    await rows(sql`UPDATE dp_inventory_items SET reserved_until = now() + interval '1 minute',
        expires_at = now() + interval '20 minutes' WHERE reserved_order_line_id = ${active.lineId}`);

    await ctx.container.digitalWebCheckout.sweep(tenantA, 1);
    expect(await stateOf(unpaid.orderId)).toMatchObject({ state: 'AWAITING_PAYMENT' });
    expect(
      await rows(sql`SELECT stock_renewal_retry_at > now() AS deferred FROM dp_order_lines
        WHERE id = ${active.lineId}`),
    ).toEqual([{ deferred: true }]);

    await ctx.container.digitalWebCheckout.sweep(tenantA, 1);
    expect(await stateOf(unpaid.orderId)).toMatchObject({ state: 'EXPIRED' });
    expect(await stateOf(active.orderId)).toMatchObject({ state: 'AWAITING_PAYMENT' });
    expect(await rows(sql`SELECT state FROM payments WHERE id = ${paymentId}`)).toEqual([
      { state: 'PENDING' },
    ]);
  });

  const saveRecovery = async (version: number, on: boolean) =>
    ctx.container.growth.saveSettings(tenantA, owner, {
      version,
      idempotencyKey: randomUUID(),
      retentionDays: null,
      funnelEnabled: false,
      attributionEnabled: false,
      attributionWindowHours: null,
      recoveryEnabled: true,
      recoveryMaxMessages: 2,
      recoveryPerDays: 7,
      rules: [
        { kind: 'SELECTION', enabled: false, digitalBot: on, delayMinutes: 1, windowMinutes: 60 },
        { kind: 'INACTIVE', enabled: false, digitalWeb: on, delayMinutes: 1, windowMinutes: 60 },
        { kind: 'EXPIRED', enabled: false, digitalWeb: on, delayMinutes: 1, windowMinutes: 60 },
        { kind: 'CHECKOUT', enabled: true, digitalWeb: on, delayMinutes: 1, windowMinutes: 60 },
      ],
    });

  it('rechecks the original shop channel and current tier before inviting another purchase', async () => {
    await configure('WALLET');
    const variantId = await product('INVENTORY', 3);
    const { growthRecorder, purchaseRecovery, clock, digitalShop } = ctx.container;
    await rows(sql`UPDATE customers SET first_bot_instance_id=${BOT} WHERE id=${buyer}`);
    await saveRecovery(0, true);
    const tierId = randomUUID();
    await rows(sql`INSERT INTO reseller_tiers (id, tenant_id, name, pricing_mode, credit_limit_currency)
      VALUES (${tierId}, ${tenantA.tenantId}, 'Digital recovery tier', 'LIST_PRICE', 'IRT')`);
    // Only this tier has a Stars price. A retail shopper can still buy on the web.
    await rows(
      sql`UPDATE dp_variants SET policy = ${JSON.stringify({
        termsFa: TERMS,
        warrantyDays: null,
        resellerOffers: [{ tierId, amountMinor: PRICE.toString(), fixedStars: '42' }],
      })}::jsonb WHERE id=${variantId}`,
    );
    const resellerId = randomUUID();
    await rows(sql`INSERT INTO resellers (id, tenant_id, customer_id, tier_id, status, credit_limit_amount)
      VALUES (${resellerId}, ${tenantA.tenantId}, ${buyer}, ${tierId}, 'ACTIVE', NULL)`);
    await growthRecorder.digitalSelection(SCOPE, buyer, variantId, 1);
    const [selection] = await rows(
      sql`SELECT id FROM digital_recovery_selections WHERE customer_id=${buyer}`,
    );
    const later = () => new Date(clock.now().getTime() + 120000);
    const selected = () =>
      purchaseRecovery.holds(tenantA, 'RECOVERY_SELECTION', String(selection?.['id']), later());
    expect(await selected()).toBe(true);
    await rows(sql`UPDATE resellers SET status='SUSPENDED' WHERE id=${resellerId}`);
    expect(await selected()).toBe(false);

    const { orderId } = await order(variantId);
    const lookup = vi.spyOn(digitalShop, 'variant');
    try {
      expect(await purchaseRecovery.holds(tenantA, 'RECOVERY_CHECKOUT', orderId, later())).toBe(
        true,
      );
      expect(lookup).not.toHaveBeenCalled();
      await rows(
        sql`UPDATE orders SET expires_at = now() - interval '1 minute' WHERE id = ${orderId}`,
      );
      await ctx.container.digitalWebCheckout.sweep(tenantA, 50);
      const expired = () => purchaseRecovery.holds(tenantA, 'RECOVERY_EXPIRED', orderId, later());
      expect(await expired()).toBe(true);
      expect(lookup).toHaveBeenLastCalledWith(
        expect.objectContaining(SCOPE),
        'EXTERNAL_WEB',
        variantId,
        buyer,
      );
      const offer = await digitalShop.variant(SCOPE, 'EXTERNAL_WEB', variantId, buyer);
      lookup.mockResolvedValueOnce({ ...offer, variant: { ...offer.variant, available: false } });
      expect(await expired()).toBe(false);
      lookup.mockRejectedValueOnce(new Error('Shop unavailable'));
      expect(await expired()).toBe(false);
      // A retail web offer disappears for a reseller in an unlisted tier.
      const unlisted = randomUUID();
      await rows(sql`INSERT INTO reseller_tiers (id, tenant_id, name, pricing_mode, credit_limit_currency)
        VALUES (${unlisted}, ${tenantA.tenantId}, 'Unlisted tier', 'LIST_PRICE', 'IRT')`);
      await rows(
        sql`UPDATE resellers SET status='ACTIVE',tier_id=${unlisted} WHERE id=${resellerId}`,
      );
      expect(await expired()).toBe(false);
    } finally {
      lookup.mockRestore();
    }
  });

  it('suppresses a selection if a previously open order settles after it', async () => {
    await configure('WALLET');
    const variantId = await product('INVENTORY', 3);
    const { growthRecorder, purchaseRecovery, wallet, clock } = ctx.container;
    await rows(sql`UPDATE customers SET first_bot_instance_id=${BOT} WHERE id=${buyer}`);
    await saveRecovery(0, true);
    await rows(sql`UPDATE dp_variants SET fixed_stars=42 WHERE id=${variantId}`);
    const { orderId } = await order(variantId);
    await growthRecorder.digitalSelection(SCOPE, buyer, variantId, 1);
    const [selection] = await rows(
      sql`SELECT id FROM digital_recovery_selections WHERE customer_id=${buyer}`,
    );
    const later = new Date(clock.now().getTime() + 120000);
    const eligible = () =>
      purchaseRecovery.holds(tenantA, 'RECOVERY_SELECTION', String(selection?.['id']), later);
    expect(await eligible()).toBe(true);
    await wallet.adjust(tenantA, owner, buyer, {
      direction: 'CREDIT',
      amountMinor: PRICE,
      currency: 'IRT',
      note: 'آزمایش',
      idempotencyKey: randomUUID(),
    });
    await pay(orderId, 'WALLET');
    expect(await eligible()).toBe(false);
    const ahead = vi.spyOn(clock, 'now').mockReturnValue(later);
    try {
      await purchaseRecovery.runOnce(tenantA);
      expect(
        await rows(sql`SELECT 1 FROM customer_notifications WHERE kind='RECOVERY_SELECTION'`),
      ).toEqual([]);
    } finally {
      ahead.mockRestore();
    }
  });

  it('keeps an eligible pilot in the sweep behind a full page of inaccessible selections', async () => {
    const variantId = await product('MANUAL', 0);
    const { purchaseRecovery, settingsService } = ctx.container;
    await saveRecovery(0, true);
    await createAdmin(ctx.container, tenantA, {
      username: 'digital-pilot',
      roleKeys: ['owner'],
      telegramUserId: TELEGRAM_ID,
    });
    await rows(sql`UPDATE customers SET first_bot_instance_id=${BOT} WHERE id=${buyer}`);
    await rows(sql`INSERT INTO customers (id,tenant_id,telegram_user_id,first_name,first_bot_instance_id)
      SELECT gen_random_uuid(), ${tenantA.tenantId}, n::text,'Visitor',${BOT}
      FROM generate_series(920001,920100) n`);
    await rows(sql`INSERT INTO digital_recovery_selections
      (tenant_id,customer_id,bot_instance_id,variant_id,revision,selected_at,expires_at)
      SELECT tenant_id,id,first_bot_instance_id,${variantId},1,
        now()-CASE WHEN id=${buyer} THEN interval '2 minutes' ELSE interval '3 minutes' END,
        now()+interval '30 minutes'
      FROM customers WHERE tenant_id=${tenantA.tenantId} AND first_bot_instance_id=${BOT}`);
    await settingsService.set(tenantA, owner, {
      key: DIGITAL_STORE_ACCESS_MODE_SETTING,
      value: 'AUTHORIZED_ADMINS',
      expectedVersion: null,
      idempotencyKey: randomUUID(),
    });
    expect(await purchaseRecovery.runOnce(tenantA)).toBe(1);
    expect(
      await rows(
        sql`SELECT customer_id FROM customer_notifications WHERE kind='RECOVERY_SELECTION'`,
      ),
    ).toEqual([{ customer_id: buyer }]);
    expect(await purchaseRecovery.runOnce(tenantA)).toBe(0);
  });

  it('isolates digital selection and checkout facts by tenant, subject kind and variant revision', async () => {
    await configure('WALLET');
    const variantId = await product('INVENTORY', 3);
    await rows(sql`UPDATE customers SET first_bot_instance_id=${BOT} WHERE id=${buyer}`);
    await saveRecovery(0, true);
    await ctx.container.growthRecorder.digitalSelection(SCOPE, buyer, variantId, 1);
    const [selected] = await rows(
      sql`SELECT id FROM digital_recovery_selections WHERE customer_id=${buyer}`,
    );
    const selectionId = String(selected?.['id']);
    const facts = new DrizzleCustomerReminderFactsReader(ctx.container.database.db);
    const now = ctx.container.clock.now();
    expect(await facts.digitalRecovery(tenantA, selectionId)).toBe(true);
    expect(await facts.digitalRecovery(tenantB, selectionId)).toBe(false);
    expect(await facts.valuesFor(tenantA, 'RECOVERY_SELECTION', selectionId, now)).toEqual({
      title: 'گونه',
    });
    expect(await facts.valuesFor(tenantB, 'RECOVERY_SELECTION', selectionId, now)).toBeNull();
    expect(await facts.valuesFor(tenantA, 'RECOVERY_CHECKOUT', selectionId, now)).toBeNull();
    await rows(
      sql`UPDATE digital_recovery_selections SET revision=revision+1 WHERE id=${selectionId}`,
    );
    expect(await facts.valuesFor(tenantA, 'RECOVERY_SELECTION', selectionId, now)).toBeNull();

    const { orderId } = await order(variantId);
    expect(await facts.digitalRecovery(tenantA, orderId)).toBe(true);
    expect(await facts.digitalRecovery(tenantB, orderId)).toBe(false);
    expect(await facts.valuesFor(tenantA, 'RECOVERY_CHECKOUT', orderId, now)).toEqual({
      title: 'گونه',
    });
    expect(await facts.valuesFor(tenantB, 'RECOVERY_CHECKOUT', orderId, now)).toBeNull();
    expect(await facts.valuesFor(tenantA, 'ORDER_PENDING_REMINDER', orderId, now)).toBeNull();
    expect(await facts.valuesFor(tenantA, 'RECOVERY_SELECTION', orderId, now)).toBeNull();
  });

  it('requires explicit digital recovery consent, rechecks payment and supersedes bot selections', async () => {
    await configure('WALLET');
    const variantId = await product('INVENTORY', 3);
    const { growthRecorder, purchaseRecovery, wallet, clock } = ctx.container;
    await rows(sql`UPDATE customers SET first_bot_instance_id=${BOT} WHERE id=${buyer}`);
    const later = () => new Date(clock.now().getTime() + 120000);
    const selections = () =>
      rows(sql`SELECT id FROM digital_recovery_selections WHERE customer_id=${buyer}`);
    await rows(sql`UPDATE dp_variants SET fixed_stars=42 WHERE id=${variantId}`);
    const select = () => growthRecorder.digitalSelection(SCOPE, buyer, variantId, 1);
    await saveRecovery(0, false);
    await select();
    expect(await selections()).toHaveLength(0);
    await saveRecovery(1, true);
    // A recorder failure is isolated from the customer's purchase.
    await expect(
      growthRecorder.digitalSelection(SCOPE, buyer, 'invalid-uuid', 1),
    ).resolves.toBeUndefined();
    expect(await selections()).toHaveLength(0);
    await select();
    const [selected] = await selections();
    const selectionId = String(selected?.['id']);
    expect(await purchaseRecovery.holds(tenantA, 'RECOVERY_SELECTION', selectionId, later())).toBe(
      true,
    );
    const { orderId } = await order(variantId);
    expect(await purchaseRecovery.holds(tenantA, 'RECOVERY_SELECTION', selectionId, later())).toBe(
      false,
    );
    const allowed = () => purchaseRecovery.holds(tenantA, 'RECOVERY_CHECKOUT', orderId, later());
    expect(await allowed()).toBe(true);
    await rows(sql`UPDATE customers SET marketing_opt_out_at=now() WHERE id=${buyer}`);
    expect(await allowed()).toBe(false);
    await rows(sql`UPDATE customers SET marketing_opt_out_at=NULL WHERE id=${buyer}`);
    await saveRecovery(2, false);
    expect(await allowed()).toBe(false);
    await saveRecovery(3, true);
    await wallet.adjust(tenantA, owner, buyer, {
      direction: 'CREDIT',
      amountMinor: PRICE,
      currency: 'IRT',
      note: 'آزمایش',
      idempotencyKey: randomUUID(),
    });
    await pay(orderId, 'WALLET');
    expect(await allowed()).toBe(false);

    const inactive = () => purchaseRecovery.holds(tenantA, 'RECOVERY_INACTIVE', orderId, later());
    expect(await inactive()).toBe(true);
    const expired = await order(variantId);
    expect(await inactive()).toBe(false);
    await rows(
      sql`UPDATE orders SET expires_at = now() - interval '1 minute' WHERE id = ${expired.orderId}`,
    );
    await ctx.container.digitalWebCheckout.sweep(tenantA, 50);
    expect(
      await purchaseRecovery.holds(tenantA, 'RECOVERY_EXPIRED', expired.orderId, later()),
    ).toBe(true);
    await configure('MANUAL_TRANSFER', TRANSFER);
    const pending = await order(variantId);
    const eligible = () =>
      purchaseRecovery.holds(tenantA, 'RECOVERY_CHECKOUT', pending.orderId, later());
    expect(await eligible()).toBe(true);
    await pay(pending.orderId, 'MANUAL_TRANSFER');
    expect(await eligible()).toBe(false);
  });

  it('records a capped supplier purchase only through a paid execution intent and reconciles it once', async () => {
    await configure('WALLET');
    const variantId = await product('MANUAL', 0);
    const { supplierPurchases, manualFulfillment, wallet } = ctx.container;
    const { id: supplierId } = await supplierPurchases.configure(tenantA, owner, {
      action: 'CREATE_SUPPLIER',
      name: 'تأمین‌کنندهٔ آزمایشی',
      enabled: true,
      idempotencyKey: randomUUID(),
    });
    const { id: mappingId } = await supplierPurchases.configure(tenantA, owner, {
      action: 'CREATE_MAPPING',
      supplierId,
      variantId,
      sku: 'FIXTURE-1',
      currency: 'IRT',
      maxQuantity: 1,
      maxTotalMinor: '99000',
      enabled: true,
      idempotencyKey: randomUUID(),
    });
    await expect(
      supplierPurchases.configure(tenantA, owner, {
        action: 'UPDATE_SUPPLIER',
        id: supplierId,
        name: 'تأمین‌کنندهٔ آزمایشی',
        enabled: true,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toThrow('The supplier configuration is unchanged.');
    await expect(
      supplierPurchases.configure(tenantA, owner, {
        action: 'UPDATE_MAPPING',
        id: mappingId,
        supplierId,
        variantId,
        sku: 'FIXTURE-1',
        currency: 'IRT',
        maxQuantity: 1,
        maxTotalMinor: '99000',
        enabled: true,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toThrow('The supplier configuration is unchanged.');
    await supplierPurchases.configure(tenantA, owner, {
      action: 'UPDATE_MAPPING',
      id: mappingId,
      supplierId,
      variantId,
      sku: 'FIXTURE-1',
      currency: 'IRT',
      maxQuantity: 1,
      maxTotalMinor: '100000',
      enabled: true,
      idempotencyKey: randomUUID(),
    });
    expect(
      await rows(sql`SELECT before, after FROM audit_logs
      WHERE tenant_id = ${tenantA.tenantId} AND entity_id IN (${supplierId}, ${mappingId})
        AND action = 'digital.supplier.configure' AND before IS NOT NULL`),
    ).toMatchObject([
      {
        before: { maxTotalMinor: '99000', sku: 'FIXTURE-1' },
        after: { maxTotalMinor: '100000', sku: 'FIXTURE-1' },
      },
    ]);
    const { orderId } = await order(variantId);
    expect(await manualFulfillment.list(tenantA, owner, {})).toMatchObject({ items: [] });
    await wallet.adjust(tenantA, owner, buyer, {
      direction: 'CREDIT',
      amountMinor: PRICE,
      currency: 'IRT',
      note: 'آزمایش',
      idempotencyKey: randomUUID(),
    });
    await pay(orderId, 'WALLET');
    const [step] = (await manualFulfillment.list(tenantA, owner, {})).items;
    const stepId = step?.id ?? '';
    const run = (command: object) => manualFulfillment.command(tenantA, owner, stepId, command);
    expect(await supplierPurchases.options(tenantA, owner, stepId)).toMatchObject({ items: [] });
    await run({ action: 'CLAIM', idempotencyKey: randomUUID() });
    expect(await supplierPurchases.options(tenantA, owner, stepId)).toEqual({
      items: [
        { id: mappingId, supplierName: 'تأمین‌کنندهٔ آزمایشی', sku: 'FIXTURE-1', currency: 'IRT' },
      ],
    });
    const start = {
      action: 'START',
      leaseVersion: 1,
      idempotencyKey: randomUUID(),
      supplier: { mappingId, estimatedTotalMinor: '90000' },
    };
    await expect(
      run({ ...start, supplier: { mappingId, estimatedTotalMinor: '100001' } }),
    ).rejects.toMatchObject({ kind: 'CONFLICT' });
    expect(await supplierPurchases.purchases(tenantA, owner, {})).toMatchObject({ items: [] });
    const started = await run(start);
    const intentId = started.intent?.id ?? '';
    expect(await run(start)).toEqual(started);
    await expect(run({ ...start, idempotencyKey: randomUUID() })).rejects.toMatchObject({
      kind: 'CONFLICT',
    });

    const simulation = {
      action: 'START',
      scenario: 'TIMEOUT',
      manualFallback: true,
      idempotencyKey: randomUUID(),
    };
    const simulate = (body: object) => supplierPurchases.simulate(tenantA, owner, intentId, body);
    await expect(
      supplierPurchases.simulate(tenantA, owner, randomUUID(), simulation),
    ).rejects.toMatchObject({ kind: 'CONFLICT' });
    const starts = await Promise.allSettled([
      simulate(simulation),
      simulate({ ...simulation, idempotencyKey: randomUUID() }),
    ]);
    expect(starts.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const check = async (state: string) => {
      expect(await supplierPurchases.purchases(tenantA, owner, {})).toMatchObject({
        items: [{ intentId, simulation: state, status: 'COMMITTED', reconciliation: null }],
      });
    };
    await check('UNKNOWN');
    await expect(simulate({ ...simulation, idempotencyKey: randomUUID() })).rejects.toMatchObject({
      kind: 'CONFLICT',
    });
    await expect(
      simulate({ action: 'CANCEL', idempotencyKey: randomUUID() }),
    ).rejects.toMatchObject({ kind: 'CONFLICT' });
    const inquiry = { action: 'INQUIRE', idempotencyKey: randomUUID() };
    expect(await simulate(inquiry)).toEqual({ id: intentId });
    expect(await simulate(inquiry)).toEqual({ id: intentId });
    await check('DELIVERED');
    await simulate({ action: 'REFUND', idempotencyKey: randomUUID() });
    await check('REFUNDED');
    expect((await ctx.container.costs.order(tenantA, owner, orderId)).observations).toEqual([]);
    const range = {
      from: new Date(ctx.container.clock.now().getTime() - 86400000).toISOString(),
      to: new Date(ctx.container.clock.now().getTime() + 86400000).toISOString(),
      currency: 'IRT',
    };
    expect(await supplierPurchases.report(tenantA, owner, range)).toMatchObject({
      rows: [{ intentId, finding: 'OPEN', actual: null, gross: null }],
      totals: [{ pending: 1, actual: null }],
    });
    const evidence = {
      actualTotalMinor: '91000',
      reference: 'SYNTHETIC-REF',
      idempotencyKey: randomUUID(),
    };
    await expect(
      supplierPurchases.reconcile(tenantA, owner, intentId, evidence),
    ).rejects.toMatchObject({ kind: 'CONFLICT' });
    await run({
      action: 'COMPLETE',
      leaseVersion: 1,
      intentId,
      delivery: 'تحویل آزمایشی',
      idempotencyKey: randomUUID(),
    });
    expect(await supplierPurchases.reconcile(tenantA, owner, intentId, evidence)).toEqual({
      id: intentId,
    });
    expect(await supplierPurchases.reconcile(tenantA, owner, intentId, evidence)).toEqual({
      id: intentId,
    });
    await expect(
      supplierPurchases.reconcile(tenantA, owner, intentId, {
        ...evidence,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ kind: 'CONFLICT' });
    expect(
      await supplierPurchases.report(tenantA, owner, { ...range, export: 'xlsx' }),
    ).toMatchObject({
      rows: [
        {
          intentId,
          finding: 'VARIANCE',
          variance: '1000',
          actual: '91000',
          estimated: '90000',
          reference: evidence.reference,
        },
      ],
      totals: [{ count: 1, executed: 1, actual: '91000', variance: '1000' }],
    });
    expect(
      await supplierPurchases.report(tenantA, owner, { ...range, supplier: 'ABSENT' }),
    ).toEqual({ rows: [], totals: [] });
    expect(await supplierPurchases.purchases(tenantA, owner, { status: 'EXECUTED' })).toMatchObject(
      {
        items: [
          {
            intentId,
            orderId,
            currency: 'IRT',
            estimatedTotalMinor: '90000',
            reconciliation: { actualTotalMinor: '91000', reference: 'SYNTHETIC-REF' },
          },
        ],
      },
    );
  });

  it.each(['MANUAL', 'INVENTORY_THEN_MANUAL'] as const)(
    '%s: a paid order waits for its operator, who delivers it once',
    async (strategy) => {
      await configure('WALLET');
      await ctx.container.wallet.adjust(tenantA, owner, buyer, {
        direction: 'CREDIT',
        amountMinor: PRICE,
        currency: 'IRT',
        note: 'آزمایش',
        idempotencyKey: randomUUID(),
      });
      const { orderId } = await order(await product(strategy));
      await pay(orderId, 'WALLET');
      expect(await stateOf(orderId)).toMatchObject({
        state: 'PAID',
        fulfillment: 'AWAITING_DELIVERY',
      });
      const shown = async () =>
        (await rows(sql`SELECT count(*)::int AS n FROM dp_inventory_deliveries`))[0];
      expect(await shown()).toEqual({ n: 0 });

      const { manualFulfillment } = ctx.container;
      const { items, totals } = await manualFulfillment.list(tenantA, owner, {});
      expect({ items, totals }).toMatchObject({
        items: [{ orderId, state: 'QUEUED' }],
        totals: { QUEUED: 1 },
      });
      const stepId = items[0]?.id ?? '';
      const run = (command: object) =>
        manualFulfillment.command(tenantA, owner, stepId, {
          ...command,
          idempotencyKey: randomUUID(),
        });
      await run({ action: 'CLAIM' });
      const started = await run({ action: 'START', leaseVersion: 1 });
      const done = await run({
        action: 'COMPLETE',
        leaseVersion: 1,
        intentId: started.intent?.id,
        delivery: 'نام کاربری آزمایشی',
      });
      expect(done).toMatchObject({ state: 'DELIVERED' });
      expect(await stateOf(orderId)).toMatchObject({ fulfillment: 'DELIVERED' });
      expect(await shown()).toEqual({ n: strategy === 'MANUAL' ? 0 : 1 });
      const stored = JSON.stringify(
        await rows(sql`SELECT body_ciphertext FROM dp_manual_deliveries`),
      );
      expect(stored).not.toContain('آزمایشی');
      await expect(run({ action: 'CLAIM' })).rejects.toMatchObject({ kind: 'CONFLICT' });
    },
  );

  it('returns a wallet payment to the wallet, and any other by a recorded reference, once', async () => {
    await configure('WALLET');
    await configure('MANUAL_TRANSFER', TRANSFER);
    await ctx.container.wallet.adjust(tenantA, owner, buyer, {
      direction: 'CREDIT',
      amountMinor: PRICE,
      currency: 'IRT',
      note: 'آزمایش',
      idempotencyKey: randomUUID(),
    });
    const balance = async () =>
      (
        await rows(sql`SELECT sum(CASE WHEN direction = 'CREDIT' THEN amount ELSE -amount END)::text AS n
        FROM wallet_entries`)
      )[0]?.['n'];
    const variant = await product('INVENTORY', 2);
    const { digitalRefundDesk: desk, digitalPaymentService } = ctx.container;
    for (const method of ['WALLET', 'MANUAL_TRANSFER'] as const) {
      const { orderId } = await order(variant);
      const { paymentId } = await pay(orderId, method);
      if (method === 'MANUAL_TRANSFER') {
        await digitalPaymentService.confirmManualTransfer(tenantA, owner, paymentId, {
          note: 'دیده شد',
          idempotencyKey: randomUUID(),
        });
      }
      const record = (extra: object = {}) =>
        desk.recordRefund(tenantA, owner, {
          orderId,
          note: 'بازگشت وجه',
          idempotencyKey: randomUUID(),
          ...extra,
        });
      // Nothing is owed until the shop accepts the buyer's request.
      await expect(record({ externalReference: 'REF-1' })).rejects.toMatchObject({
        details: { reason: 'REFUND_NOT_OWED' },
      });
      await desk.ask(SCOPE, actor, buyer, orderId, { reason: 'کد کار نکرد' });
      await desk.ask(SCOPE, actor, buyer, orderId, { reason: 'دوباره' });
      const { items } = await desk.list(tenantA, owner, { state: 'REQUESTED' });
      expect(items).toHaveLength(1);
      await desk.decide(tenantA, owner, {
        requestId: items[0]?.id,
        decision: 'ACCEPT',
        idempotencyKey: randomUUID(),
      });
      expect(await stateOf(orderId)).toMatchObject({ fulfillment: 'REFUND_REQUESTED' });
      if (method === 'MANUAL_TRANSFER') {
        await expect(record()).rejects.toMatchObject({ details: { reason: 'REFERENCE_REQUIRED' } });
      }
      const before = await balance();
      await record(method === 'WALLET' ? {} : { externalReference: 'REF-1' });
      expect(BigInt(String(await balance())) - BigInt(String(before))).toBe(
        method === 'WALLET' ? PRICE : 0n,
      );
      await expect(record({ externalReference: 'REF-2' })).rejects.toMatchObject({
        details: { reason: 'ALREADY_REFUNDED' },
      });
      expect(await desk.orderRefund(tenantA, owner, orderId)).toMatchObject({
        method,
        channel: method === 'WALLET' ? 'WALLET_CREDIT' : 'EXTERNAL_MANUAL',
        refund: { state: 'COMPLETED' },
      });
    }
  });
});
