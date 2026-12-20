import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  COMMERCE_ERROR_CODES,
  money,
  type ActorContext,
  type BotInstanceId,
  type CorrelationId,
  type PaymentId,
  type UserId,
} from '@nexa/contracts';
import { timestampedSignatureOf } from '../../apps/api/src/modules/commerce/payments/infrastructure/timestamped-webhook-signature';
import type { FetchLike } from '../../apps/api/src/modules/commerce/payments/infrastructure/tonpays-adapter';
import {
  adminActorFor,
  createAdmin,
  createTestContext,
  SEED_IDS,
  tenantA,
  type TestContext,
} from './harness';

const API_KEY = 'tpk_fixture_synthetic';
const REPLACEMENT_KEY = 'tpk_fixture_replacement';
const SIGNING_KEY = 'whsec_fixture_synthetic';
const BOT = SEED_IDS.botA1 as BotInstanceId;
const SCOPE = { ...tenantA, botInstanceId: BOT };
const PRINCIPAL = 250_000n;
const PROVIDER_AMOUNT = 2_500_000;
const PAYABLE = 2_509_250;
const INVOICE_ID = 'TP-MOCKINVOICE';
const MINUTE_MS = 60_000;

type CreateBody = {
  order_id: string;
  amount: number;
  payer: string;
  callback_url: string;
};
type InvoiceStatus = 'pending' | 'expired' | 'approved';

function actor(reference: string): ActorContext {
  return {
    type: 'SYSTEM_JOB',
    id: null,
    label: 'telegram-update:test',
    surface: 'TELEGRAM',
    correlationId: reference as CorrelationId,
  };
}

class SyntheticTonPays {
  firstCreate: 'SUCCESS' | 'NO_RESPONSE' | 'DUPLICATE' = 'SUCCESS';
  lookupResult: 'VISIBLE' | 'NO_RESPONSE' | 'NOT_FOUND' = 'VISIBLE';
  activeKey = API_KEY;
  replacementKeyReads = 0;
  status: InvoiceStatus = 'pending';
  createdAt = '';
  inquiryOverride: { payer?: string; amount?: number; currency?: string } = {};
  readonly posts: CreateBody[] = [];
  readonly inquiries: string[] = [];
  readonly unexpectedRequests: string[] = [];

  reset(): void {
    this.firstCreate = 'SUCCESS';
    this.lookupResult = 'VISIBLE';
    this.activeKey = API_KEY;
    this.replacementKeyReads = 0;
    this.status = 'pending';
    this.inquiryOverride = {};
    this.posts.length = 0;
    this.inquiries.length = 0;
    this.unexpectedRequests.length = 0;
  }

  get created(): CreateBody {
    const first = this.posts[0];
    if (first === undefined) throw new Error('Synthetic invoice has not been created.');
    return first;
  }

  readonly fetch: FetchLike = async (url, init) => {
    const parsed = new URL(url);
    const headers = new Headers(init.headers);
    if (
      parsed.origin !== 'https://api.tonpays.org' ||
      headers.get('X-API-Key') !== this.activeKey ||
      init.redirect !== 'error'
    ) {
      return this.unexpected(parsed.pathname);
    }
    if (init.method === 'POST' && parsed.pathname === '/api/v2/invoices/') {
      const body = JSON.parse(String(init.body)) as CreateBody;
      this.posts.push(body);
      if (this.posts.length === 1 && this.firstCreate === 'NO_RESPONSE') {
        // The invoice already exists at the provider, but its create response did not arrive.
        throw new DOMException('Synthetic create response lost', 'TimeoutError');
      }
      if (this.posts.length > 1 || this.firstCreate === 'DUPLICATE') {
        return Response.json(
          { success: false, code: 'order_id_already_used', data: null },
          { status: 400 },
        );
      }
      return Response.json({ success: true, data: this.invoice() }, { status: 201 });
    }
    const inquiry = /^\/api\/v2\/invoices\/([^/]+)\/$/u.exec(parsed.pathname)?.[1];
    if (init.method === 'GET' && inquiry !== undefined) {
      this.inquiries.push(decodeURIComponent(inquiry));
      if (this.activeKey === REPLACEMENT_KEY) this.replacementKeyReads += 1;
      if (inquiry === this.created.order_id || inquiry === INVOICE_ID) {
        if (this.lookupResult === 'NO_RESPONSE') {
          throw new DOMException('Synthetic inquiry response lost', 'TimeoutError');
        }
        if (this.lookupResult === 'NOT_FOUND') {
          return Response.json({ success: false, code: 'not_found', data: null }, { status: 404 });
        }
        return Response.json({
          success: true,
          data: { ...this.invoice(), ...this.inquiryOverride },
        });
      }
    }
    return this.unexpected(parsed.pathname);
  };

  private unexpected(path: string): never {
    this.unexpectedRequests.push(path);
    throw new Error('Unexpected request in the synthetic TonPays fixture.');
  }

  private invoice() {
    const snapshot = this.created;
    const paid = this.status === 'approved' ? PAYABLE : 0;
    return {
      invoice_id: INVOICE_ID,
      order_id: snapshot.order_id,
      payer: snapshot.payer,
      currency: 'IRR',
      amount: snapshot.amount,
      payer_fee_amount: 0,
      final_amount: PAYABLE,
      paid_amount: paid,
      remaining_amount: PAYABLE - paid,
      bot_invoice_url: `https://t.me/TonPaysInvoiceApp?start=${INVOICE_ID}`,
      web_invoice_url: `https://pay.tonpays.org/i/${INVOICE_ID}`,
      status: this.status,
      rejection: null,
      receipts: [],
      created_at: this.createdAt,
    };
  }
}

describe('TonPays V2 invoice and wallet settlement with an isolated fake provider', () => {
  const provider = new SyntheticTonPays();
  let context: TestContext;
  let owner: ActorContext;
  let customer: UserId;
  let now: Date;

  beforeAll(async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('Unmocked network call in the TonPays V2 test.');
      }),
    );
    context = await createTestContext({}, { tonPaysV2Fetch: provider.fetch });
  }, 120_000);

  afterAll(async () => {
    try {
      await context?.close();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  beforeEach(async () => {
    await context.reset();
    provider.reset();
    now = new Date();
    provider.createdAt = now.toISOString();
    vi.spyOn(context.container.clock, 'now').mockImplementation(() => new Date(now));
    context.container.setInstallationTenant(tenantA.tenantId);
    owner = adminActorFor(
      await createAdmin(context.container, tenantA, {
        username: 'owner-tonpays-v2',
        roleKeys: ['owner'],
      }),
    );
    customer = (
      await context.container.customers.resolveFromUpdate(SCOPE, actor('resolve-tonpays-v2'), {
        intake: 'INTERNAL',
        idempotencyKey: 'resolve-tonpays-v2',
        telegramUserId: '981966',
        from: { id: 981966, first_name: 'آزمایشی' },
        botInstanceId: BOT,
      })
    ).customer.id;
    await context.container.database.db.execute(
      sql`UPDATE bot_instances SET webhook_url = ${`https://shop.example/telegram/webhook/${BOT}`}
          WHERE tenant_id = ${tenantA.tenantId} AND id = ${BOT}`,
    );
    const service = context.container.paymentGateways;
    await service.configure(tenantA, owner, {
      idempotencyKey: 'configure-tonpays-v2',
      provider: 'TONPAYS_V2',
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
        tonpaysV2Mode: 'HOSTED',
      },
    });
    await service.setCredential(tenantA, owner, {
      idempotencyKey: 'credential-tonpays-v2',
      provider: 'TONPAYS_V2',
      apiKey: API_KEY,
    });
    await service.setWebhookSecret(tenantA, owner, {
      idempotencyKey: 'signing-key-tonpays-v2',
      provider: 'TONPAYS_V2',
      secret: SIGNING_KEY,
    });
    await service.setStatus(tenantA, owner, {
      idempotencyKey: 'enable-tonpays-v2',
      provider: 'TONPAYS_V2',
      status: 'ACTIVE',
    });
  });

  function topup(idempotencyKey = 'tonpays-v2-initial-topup', amount = PRINCIPAL) {
    return context.container.payments.requestGatewayTopup(SCOPE, actor(idempotencyKey), customer, {
      idempotencyKey,
      amount: money(amount, 'IRT'),
      provider: 'TONPAYS_V2',
    });
  }

  function goForward(minutes: number): void {
    now = new Date(now.getTime() + minutes * MINUTE_MS);
  }

  async function runPass() {
    const report = await context.container.gatewayPayments.runOnce(tenantA);
    expect(provider.unexpectedRequests).toEqual([]);
    expect(report.laneFailures).toBe(0);
    expect(report.rowFailures).toBe(0);
    return report;
  }

  async function openedInvoice(paymentId: PaymentId) {
    const attempt = await context.container.gatewayPayments.attemptFor(SCOPE, customer, paymentId);
    if (attempt === null) throw new Error('Expected the customer’s durable gateway attempt.');
    return attempt;
  }

  async function walletEntries(paymentId: PaymentId) {
    const result = await context.container.database.db.execute(
      sql`SELECT reason, amount::text AS amount
       FROM wallet_entries WHERE tenant_id = ${tenantA.tenantId} AND payment_id = ${paymentId}
       ORDER BY created_at, reason`,
    );
    return result.rows;
  }

  async function signAndDeliver(
    status: 'approved' | 'expired',
    deliveryId: string,
    key = SIGNING_KEY,
  ) {
    const id = new URL(provider.created.callback_url).pathname.split('/').at(-1);
    if (id === undefined) throw new Error('Expected a V2 callback account ID.');
    const event = `invoice.${status}`;
    const body = Buffer.from(
      JSON.stringify({
        event,
        invoice_id: INVOICE_ID,
        order_id: provider.created.order_id,
        status,
        payer: provider.created.payer,
        currency: 'IRR',
        request_amount: provider.created.amount,
        final_amount: PAYABLE,
        paid_amount: status === 'approved' ? PAYABLE : 0,
        payer_fee_amount: 0,
        merchant_fee_amount: status === 'approved' ? 1000 : 0,
        rejection: null,
        created_at: provider.createdAt,
        updated_at: now.toISOString(),
      }),
    );
    const timestamp = String(Math.floor(now.getTime() / 1000));
    const signature = timestampedSignatureOf(key, timestamp, body);
    return context.container.tonPaysV2CallbackIngress.receive(tenantA, id, {
      body,
      headers: {
        'content-type': 'application/json',
        'x-tonpays-event': event,
        'x-tonpays-delivery': deliveryId,
        'x-tonpays-attempt': '1',
        'x-tonpays-invoice-id': INVOICE_ID,
        'x-tonpays-signature': `t=${timestamp},v1=${signature}`,
      },
    });
  }

  it.each(['NO_RESPONSE', 'DUPLICATE'] as const)(
    'recovers a create with %s by its original stable order ID without a second create',
    async (failure) => {
      provider.firstCreate = failure;
      const { payment } = await topup();
      const original = (await openedInvoice(payment.id)).invoice;
      expect(original.providerOrderId).toHaveLength(20);
      await runPass();
      goForward(3);
      await runPass();
      const recovered = (await openedInvoice(payment.id)).invoice;
      expect(provider.posts.map((post) => post.order_id)).toEqual([original.providerOrderId]);
      expect(provider.inquiries).toContain(original.providerOrderId);
      expect(recovered).toMatchObject({
        providerOrderId: original.providerOrderId,
        providerInvoiceId: INVOICE_ID,
        creationState: 'CREATED',
        finalAmount: BigInt(PAYABLE),
      });
      expect(await walletEntries(payment.id)).toEqual([]);
    },
  );

  it('reads under the replacement key without reissuing an uncertain create across credential epochs', async () => {
    provider.firstCreate = 'NO_RESPONSE';
    provider.lookupResult = 'NO_RESPONSE';
    const { payment } = await topup();
    const before = (await openedInvoice(payment.id)).invoice;
    expect(before.tonPaysV2?.credentialSetAt).toBeDefined();
    await runPass();
    expect((await openedInvoice(payment.id)).invoice.creationState).toBe('CREATE_UNKNOWN');

    goForward(3);
    await context.container.paymentGateways.setCredential(tenantA, owner, {
      idempotencyKey: 'replace-tonpays-v2-credential',
      provider: 'TONPAYS_V2',
      apiKey: REPLACEMENT_KEY,
    });
    provider.activeKey = REPLACEMENT_KEY;
    provider.lookupResult = 'NOT_FOUND';
    const missing = await runPass();
    expect(missing.inquired).toBe(1);
    expect((await openedInvoice(payment.id)).invoice).toMatchObject({
      creationState: 'CREATE_UNKNOWN',
      lastInquiryErrorCode: 'not_found',
      providerInvoiceId: null,
    });

    goForward(5);
    await runPass();
    expect(provider.replacementKeyReads).toBeGreaterThan(0);
    expect(provider.posts.map((post) => post.order_id)).toEqual([before.providerOrderId]);

    provider.lookupResult = 'VISIBLE';
    goForward(10);
    await runPass();
    expect((await openedInvoice(payment.id)).invoice).toMatchObject({
      creationState: 'CREATED',
      providerOrderId: before.providerOrderId,
      providerInvoiceId: INVOICE_ID,
      tonPaysV2: before.tonPaysV2,
    });
    expect(provider.posts).toHaveLength(1);
    expect(await walletEntries(payment.id)).toEqual([]);
  });

  it('requires signed approval and credits the frozen principal once despite duplicate deliveries', async () => {
    const { payment } = await topup();
    await runPass();
    expect(provider.created.amount).toBe(PROVIDER_AMOUNT);
    provider.status = 'approved';
    goForward(3);
    await runPass();
    expect((await openedInvoice(payment.id)).payment.state).toBe('PENDING');
    expect(await walletEntries(payment.id)).toEqual([]);
    expect(await signAndDeliver('approved', 'approved-rejected', 'whsec_wrong_fixture')).toBe(
      'UNVERIFIED',
    );
    expect(
      await Promise.all([
        signAndDeliver('approved', 'approved-delivery'),
        signAndDeliver('approved', 'approved-delivery'),
      ]),
    ).toEqual(expect.arrayContaining(['STORED', 'DUPLICATE']));
    expect(await signAndDeliver('approved', 'same-event-new-delivery')).toBe('DUPLICATE');
    expect(await walletEntries(payment.id)).toEqual([]);
    goForward(3);
    await runPass();
    goForward(5);
    await runPass();
    expect((await openedInvoice(payment.id)).payment).toMatchObject({
      state: 'CONFIRMED',
      evidenceKind: 'GATEWAY_INQUIRY',
    });
    expect(await walletEntries(payment.id)).toEqual([
      { reason: 'TOPUP_GATEWAY', amount: String(PRINCIPAL) },
    ]);
  });

  it.each([
    { name: 'payer', override: { payer: 'different_payer' }, expected: 'UNKNOWN' },
    { name: 'currency', override: { currency: 'IRT' }, expected: 'PENDING' },
    { name: 'amount', override: { amount: PROVIDER_AMOUNT + 1 }, expected: 'UNKNOWN' },
  ] as const)(
    'does not settle a correctly signed event if the inquiry mismatches $name',
    async ({ override, expected }) => {
      const { payment } = await topup();
      await runPass();
      provider.status = 'approved';
      provider.inquiryOverride = override;
      expect(await signAndDeliver('approved', 'invoice-mismatch')).toBe('STORED');
      goForward(3);
      const report = await runPass();
      expect(report.inquired).toBe(1);
      expect(report.settled).toBe(0);
      const reviewed = await openedInvoice(payment.id);
      expect(reviewed.payment.state).toBe(expected);
      if (expected === 'UNKNOWN') expect(report.held).toBe(1);
      else expect(reviewed.invoice.lastInquiryErrorCode).toBe('unexpected_response');
      expect(await walletEntries(payment.id)).toEqual([]);
    },
  );

  it('recovers a provider-expired invoice after the gateway is disabled and rejects fresh purchases', async () => {
    const { payment } = await topup();
    await runPass();
    provider.status = 'expired';
    expect(await signAndDeliver('expired', 'invoice-expired')).toBe('STORED');
    goForward(3);
    await runPass();
    expect((await openedInvoice(payment.id)).invoice.providerStatus).toBe('expired');
    expect((await openedInvoice(payment.id)).payment.state).toBe('PENDING');
    expect(await walletEntries(payment.id)).toEqual([]);

    await context.container.paymentGateways.setStatus(tenantA, owner, {
      idempotencyKey: 'disable-tonpays-v2',
      provider: 'TONPAYS_V2',
      status: 'DISABLED',
    });
    await expect(
      topup('tonpays-v2-fresh-after-disabled', PRINCIPAL + 10_000n),
    ).rejects.toMatchObject({
      code: COMMERCE_ERROR_CODES.TOPUP_NOT_OFFERED,
    });
    provider.status = 'approved';
    expect(await signAndDeliver('approved', 'invoice-late-provider-approval')).toBe('STORED');
    goForward(3);
    await runPass();
    expect((await openedInvoice(payment.id)).payment).toMatchObject({
      state: 'CONFIRMED',
      evidenceKind: 'GATEWAY_INQUIRY',
    });
    expect(await walletEntries(payment.id)).toEqual([
      { reason: 'TOPUP_GATEWAY', amount: String(PRINCIPAL) },
    ]);
    expect(provider.posts).toHaveLength(1);
  });
});
