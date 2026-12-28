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
  GATEWAY_LATE_COMPLETION_CODE,
  TONPAYS_V2_LATE_APPROVAL_UNVERIFIED_CODE,
} from '../../apps/api/src/modules/commerce/payments/application/gateway-payment.service';
import { POST_DEADLINE_INQUIRY_MAX } from '../../apps/api/src/modules/commerce/payments/domain/tonpays';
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
const OVERPAYMENT = 500_000;
const REFUND_CARD = '0000000000000000';
const REFUND_NAME = 'گیرنده آزمایشی';
const INVOICE_ID = 'TP-MOCKINVOICE';
const MINUTE_MS = 60_000;

type CreateBody = {
  order_id: string;
  amount: number;
  payer: string;
  callback_url: string;
};
type InvoiceStatus =
  'pending' | 'expired' | 'approved' | 'need_action_more' | 'rejected' | 'cancelled';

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
  lookupResult: 'VISIBLE' | 'NO_RESPONSE' | 'NOT_FOUND' | 'RATE_LIMITED' = 'VISIBLE';
  activeKey = API_KEY;
  replacementKeyReads = 0;
  invalidKeyResponses = 0;
  status: InvoiceStatus = 'pending';
  excess = 0;
  refundWrite: 'SUCCESS' | 'RATE_LIMITED' | 'NO_RESPONSE' = 'SUCCESS';
  refundRegistered = false;
  refundStatus: 'pending' | 'paid' = 'pending';
  refundPosts = 0;
  createdAt = '';
  inquiryOverride: {
    payer?: string;
    amount?: number;
    currency?: string;
    paid_amount?: number;
    remaining_amount?: number;
    rejection?: { code: string; user_message: string };
    web_refund_url?: string;
  } = {};
  beforeInquiryResponse: (() => Promise<void>) | null = null;
  readonly posts: CreateBody[] = [];
  readonly inquiries: string[] = [];
  readonly unexpectedRequests: string[] = [];

  reset(): void {
    this.firstCreate = 'SUCCESS';
    this.lookupResult = 'VISIBLE';
    this.activeKey = API_KEY;
    this.replacementKeyReads = 0;
    this.invalidKeyResponses = 0;
    this.status = 'pending';
    this.excess = 0;
    this.refundWrite = 'SUCCESS';
    this.refundRegistered = false;
    this.refundStatus = 'pending';
    this.refundPosts = 0;
    this.inquiryOverride = {};
    this.beforeInquiryResponse = null;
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
    if (parsed.origin !== 'https://api.tonpays.org' || init.redirect !== 'error') {
      return this.unexpected(parsed.pathname);
    }
    if (headers.get('X-API-Key') !== this.activeKey) {
      this.invalidKeyResponses += 1;
      return Response.json(
        { success: false, code: 'invalid_api_key', data: null },
        { status: 403 },
      );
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
    if (init.method === 'POST' && parsed.pathname === '/api/v2/refunds/') {
      this.refundPosts += 1;
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      if (
        body['invoice_id'] !== INVOICE_ID ||
        body['card_number'] !== REFUND_CARD ||
        body['card_name'] !== REFUND_NAME ||
        this.status !== 'need_action_more'
      ) {
        return this.unexpected(parsed.pathname);
      }
      if (this.refundWrite === 'NO_RESPONSE') {
        throw new DOMException('Synthetic destination registration response lost', 'TimeoutError');
      }
      if (this.refundWrite === 'RATE_LIMITED') {
        return Response.json(
          { success: false, code: 'rate_limited', data: null },
          { status: 429, headers: { 'Retry-After': '60' } },
        );
      }
      this.refundRegistered = true;
      this.status = 'approved';
      return Response.json({ success: true, data: this.refund() }, { status: 201 });
    }
    if (init.method === 'GET' && parsed.pathname === `/api/v2/refunds/${INVOICE_ID}/`) {
      return this.refundRegistered
        ? Response.json({ success: true, data: this.refund() })
        : Response.json({ success: false, code: 'not_found', data: null }, { status: 404 });
    }
    const inquiry = /^\/api\/v2\/invoices\/([^/]+)\/$/u.exec(parsed.pathname)?.[1];
    if (init.method === 'GET' && inquiry !== undefined) {
      this.inquiries.push(decodeURIComponent(inquiry));
      if (this.activeKey === REPLACEMENT_KEY) this.replacementKeyReads += 1;
      if (inquiry === this.posts[0]?.order_id || inquiry === INVOICE_ID) {
        if (this.lookupResult === 'NO_RESPONSE') {
          throw new DOMException('Synthetic inquiry response lost', 'TimeoutError');
        }
        if (this.lookupResult === 'NOT_FOUND') {
          return Response.json({ success: false, code: 'not_found', data: null }, { status: 404 });
        }
        if (this.lookupResult === 'RATE_LIMITED') {
          return Response.json(
            { success: false, code: 'rate_limited', data: null },
            { status: 429, headers: { 'Retry-After': '120' } },
          );
        }
        const response = Response.json({
          success: true,
          data: { ...this.invoice(), ...this.inquiryOverride },
        });
        const beforeResponse = this.beforeInquiryResponse;
        this.beforeInquiryResponse = null;
        await beforeResponse?.();
        return response;
      }
      if (/^NX[0-9a-f]{18}$/u.test(inquiry)) {
        return Response.json({ success: false, code: 'not_found', data: null }, { status: 404 });
      }
    }
    return this.unexpected(parsed.pathname);
  };

  private unexpected(path: string): never {
    this.unexpectedRequests.push(path);
    throw new Error('Unexpected request in the synthetic TonPays fixture.');
  }

  paid(status: InvoiceStatus): number {
    return status === 'approved' || status === 'need_action_more' ? PAYABLE + this.excess : 0;
  }

  private refund() {
    return {
      public_id: 4_800_000_001,
      invoice_id: INVOICE_ID,
      card_number: REFUND_CARD,
      card_name: REFUND_NAME,
      amount: OVERPAYMENT,
      status: this.refundStatus,
      receipts: [],
      created_at: this.createdAt,
      updated_at: this.createdAt,
      cancelled_at: null,
    };
  }

  private invoice() {
    const snapshot = this.created;
    const paid = this.paid(this.status);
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
    status: 'approved' | 'expired' | 'need_action_more',
    deliveryId: string,
    key = SIGNING_KEY,
    paidAmount = provider.paid(status),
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
        paid_amount: paidAmount,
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

  function refundOwner(paymentId: PaymentId) {
    return { paymentId, customerId: customer, botInstanceId: BOT };
  }

  async function refundView(paymentId: PaymentId) {
    return context.container.tonPaysV2Customer.view(
      SCOPE,
      actor('tonpays-v2-view-refund'),
      refundOwner(paymentId),
    );
  }

  function confirmRefund(paymentId: PaymentId, idempotencyKey: string) {
    return context.container.tonPaysV2Customer.action(SCOPE, actor(idempotencyKey), {
      ...refundOwner(paymentId),
      idempotencyKey,
      action: {
        kind: 'REFUND_DESTINATION',
        cardNumber: REFUND_CARD,
        cardName: REFUND_NAME,
        confirmed: true,
      },
    });
  }

  async function refundRequestStates(paymentId: PaymentId) {
    const result = await context.container.database.db.execute(
      sql`SELECT state, refund_card_ciphertext IS NOT NULL AS card_still_sealed
          FROM gateway_provider_requests
          WHERE tenant_id = ${tenantA.tenantId} AND payment_id = ${paymentId} AND kind = 'REFUND'
          ORDER BY requested_at, id`,
    );
    return result.rows;
  }

  async function openOverpayment() {
    const { payment } = await topup();
    await runPass();
    provider.excess = OVERPAYMENT;
    provider.status = 'need_action_more';
    expect(await signAndDeliver('need_action_more', 'refund-needed')).toBe('STORED');
    goForward(3);
    await runPass();
    expect(await refundView(payment.id)).toMatchObject({
      kind: 'HOSTED',
      status: 'need_action_more',
      overpaymentAmountRial: String(OVERPAYMENT),
      actions: { canSetRefundDestination: true },
    });
    expect(await walletEntries(payment.id)).toEqual([]);
    return payment.id;
  }

  it('lets the customer reconfirm once after a definite V2 refund rate limit without early money', async () => {
    const paymentId = await openOverpayment();
    provider.refundWrite = 'RATE_LIMITED';
    expect(await confirmRefund(paymentId, 'initial-refund-destination')).toEqual({
      accepted: true,
    });
    await runPass();
    expect(provider.refundPosts).toBe(1);
    expect(await refundRequestStates(paymentId)).toEqual([
      { state: 'RATE_LIMITED', card_still_sealed: false },
    ]);
    expect(await walletEntries(paymentId)).toEqual([]);

    // A worker wake-up never replays the wiped card. The next send needs a new customer approval.
    await runPass();
    expect(provider.refundPosts).toBe(1);
    expect(await refundView(paymentId)).toMatchObject({
      actions: { canSetRefundDestination: true },
    });
    expect(
      await context.container.gatewayReceiptCaptures.requestRefund(
        SCOPE,
        actor('unconfirmed-refund-destination'),
        {
          ...refundOwner(paymentId),
          idempotencyKey: 'unconfirmed-refund-destination',
          text: `${REFUND_CARD}\n${REFUND_NAME}`,
        },
      ),
    ).toBe('REFUSED');
    expect(provider.refundPosts).toBe(1);

    provider.refundWrite = 'SUCCESS';
    expect(await confirmRefund(paymentId, 'reconfirmed-refund-destination')).toEqual({
      accepted: true,
    });
    await runPass();
    expect(provider.refundPosts).toBe(1);
    goForward(2);
    await runPass();
    expect(provider.refundPosts).toBe(2);
    expect(await refundRequestStates(paymentId)).toEqual([
      { state: 'RATE_LIMITED', card_still_sealed: false },
      { state: 'APPLIED', card_still_sealed: false },
    ]);
    goForward(3);
    await runPass();
    expect(await refundView(paymentId)).toMatchObject({
      kind: 'HOSTED',
      refundStatus: 'pending',
      actions: { canSetRefundDestination: false },
    });
    expect(await confirmRefund(paymentId, 'duplicate-refund-destination')).toEqual({
      accepted: false,
    });
    expect(provider.refundPosts).toBe(2);
    expect((await openedInvoice(paymentId)).payment.state).toBe('PENDING');
    expect(await walletEntries(paymentId)).toEqual([]);
  });

  it('keeps an ambiguous V2 destination timeout closed to a second send when lookup returns 404', async () => {
    const paymentId = await openOverpayment();
    provider.refundWrite = 'NO_RESPONSE';
    expect(await confirmRefund(paymentId, 'ambiguous-refund-destination')).toEqual({
      accepted: true,
    });
    await runPass();
    expect(provider.refundPosts).toBe(1);
    expect(await refundRequestStates(paymentId)).toEqual([
      { state: 'UNKNOWN', card_still_sealed: false },
    ]);
    goForward(3);
    await runPass();
    expect(await refundView(paymentId)).toMatchObject({
      kind: 'HOSTED',
      refundStatus: 'unknown',
      actions: { canSetRefundDestination: false },
    });
    expect(await confirmRefund(paymentId, 'another-refund-destination')).toEqual({
      accepted: false,
    });
    expect(provider.refundPosts).toBe(1);
    expect((await openedInvoice(paymentId)).payment.state).toBe('PENDING');
    expect(await walletEntries(paymentId)).toEqual([]);
  });

  it('lets only the owner register a verified V2 overpayment after local expiry', async () => {
    const { payment } = await topup();
    await runPass();
    const deadline = payment.expiresAt;
    if (deadline === null) throw new Error('Expected the top-up to have a deadline.');
    now = new Date(deadline.getTime() + MINUTE_MS);
    await context.container.paymentExpirySweep.runOnce(tenantA);
    expect((await openedInvoice(payment.id)).payment.state).toBe('EXPIRED');

    provider.status = 'need_action_more';
    provider.excess = OVERPAYMENT;
    expect(await signAndDeliver('need_action_more', 'late-refund-needed')).toBe('STORED');
    await runPass();
    expect(await refundView(payment.id)).toMatchObject({
      kind: 'HOSTED',
      status: 'need_action_more',
      overpaymentAmountRial: String(OVERPAYMENT),
      actions: { canSetRefundDestination: true },
    });

    const other = (
      await context.container.customers.resolveFromUpdate(
        SCOPE,
        actor('resolve-late-refund-other'),
        {
          intake: 'INTERNAL',
          idempotencyKey: 'resolve-late-refund-other',
          telegramUserId: '981967',
          from: { id: 981967, first_name: 'آزمایشی دیگر' },
          botInstanceId: BOT,
        },
      )
    ).customer.id;
    const foreign = { ...refundOwner(payment.id), customerId: other };
    expect(
      await context.container.tonPaysV2Customer.view(
        SCOPE,
        actor('late-refund-other-view'),
        foreign,
      ),
    ).toBeNull();
    expect(
      await context.container.tonPaysV2Customer.action(SCOPE, actor('late-refund-other-action'), {
        ...foreign,
        idempotencyKey: 'late-refund-other-action',
        action: {
          kind: 'REFUND_DESTINATION',
          cardNumber: REFUND_CARD,
          cardName: REFUND_NAME,
          confirmed: true,
        },
      }),
    ).toEqual({ accepted: false });
    expect(provider.refundPosts).toBe(0);
    expect(await refundRequestStates(payment.id)).toEqual([]);

    expect(await confirmRefund(payment.id, 'late-refund-owner-confirm')).toEqual({
      accepted: true,
    });
    await runPass();
    expect(provider.refundPosts).toBe(1);
    expect(await refundRequestStates(payment.id)).toEqual([
      { state: 'APPLIED', card_still_sealed: false },
    ]);
    goForward(3);
    await runPass();
    expect(await refundView(payment.id)).toMatchObject({
      refundStatus: 'pending',
      actions: { canSetRefundDestination: false },
    });
    expect((await openedInvoice(payment.id)).payment).toMatchObject({
      state: 'EXPIRED',
      evidenceKind: null,
    });
    expect(provider.refundPosts).toBe(1);
    expect(await walletEntries(payment.id)).toEqual([]);
  });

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

  it('tracks a final underpayment discovered on recovery without posting a refund', async () => {
    provider.firstCreate = 'NO_RESPONSE';
    const { payment } = await topup();
    await runPass();
    provider.status = 'rejected';
    provider.inquiryOverride = {
      paid_amount: 57321,
      remaining_amount: PAYABLE - 57321,
      rejection: { code: 'underpaid', user_message: 'x' },
      web_refund_url: 'https://refund.tonpays.org/r/4817203396?t=synthetic',
    };
    goForward(3);
    await runPass();
    const result = await context.container.database.db.execute(sql`
      SELECT invoice_id, amount::text FROM tonpays_v2_refund_reconciliations
       WHERE payment_id=${payment.id}`);
    expect(result.rows).toEqual([{ invoice_id: INVOICE_ID, amount: '57321' }]);
    expect(provider.refundPosts).toBe(0);
    expect(await walletEntries(payment.id)).toEqual([]);
  });

  it('rotates a revoked key with an uncertain create and retains it for review without issuing again', async () => {
    provider.firstCreate = 'NO_RESPONSE';
    provider.lookupResult = 'NO_RESPONSE';
    const { payment } = await topup();
    const before = (await openedInvoice(payment.id)).invoice;
    expect(before.tonPaysV2?.credentialSetAt).toBeDefined();
    await runPass();
    expect((await openedInvoice(payment.id)).invoice.creationState).toBe('CREATE_UNKNOWN');

    goForward(3);
    await expect(
      context.container.paymentGateways.setCredential(tenantA, owner, {
        idempotencyKey: 'replace-tonpays-v2-credential',
        provider: 'TONPAYS_V2',
        apiKey: REPLACEMENT_KEY,
      }),
    ).rejects.toMatchObject({
      code: COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_UNAVAILABLE,
      details: { reason: 'TONPAYS_V2_ROTATION_CONFIRMATION_REQUIRED' },
    });
    provider.activeKey = REPLACEMENT_KEY;
    provider.lookupResult = 'NOT_FOUND';
    await context.container.paymentGateways.setCredential(tenantA, owner, {
      idempotencyKey: 'replace-tonpays-v2-credential-confirmed',
      provider: 'TONPAYS_V2',
      apiKey: REPLACEMENT_KEY,
      confirmOpenObligations: true,
    });
    await runPass();
    expect((await openedInvoice(payment.id)).invoice).toMatchObject({
      creationState: 'CREATE_UNKNOWN',
      lastInquiryErrorCode: 'nexa.tonpays_v2_rotation_review',
      providerInvoiceId: null,
    });
    provider.lookupResult = 'VISIBLE';
    goForward(10);
    await runPass();
    expect((await openedInvoice(payment.id)).invoice).toMatchObject({
      creationState: 'CREATE_UNKNOWN',
      providerOrderId: before.providerOrderId,
      providerInvoiceId: null,
      tonPaysV2: before.tonPaysV2,
    });
    expect(provider.replacementKeyReads).toBeGreaterThan(0);
    expect(provider.posts.map((post) => post.order_id)).toEqual([before.providerOrderId]);
    expect(await walletEntries(payment.id)).toEqual([]);
  });

  it('recovers a known invoice from 403 after a confirmed owner rotation and settles it exactly once', async () => {
    const { payment } = await topup();
    await runPass();
    expect(provider.created.amount).toBe(PROVIDER_AMOUNT);
    const frozen = (await openedInvoice(payment.id)).invoice.tonPaysV2;
    provider.activeKey = REPLACEMENT_KEY;
    goForward(3);
    await runPass();
    expect(provider.invalidKeyResponses).toBeGreaterThan(0);
    expect((await openedInvoice(payment.id)).invoice.lastInquiryErrorCode).toBe('invalid_api_key');

    const finance = adminActorFor(
      await createAdmin(context.container, tenantA, {
        username: 'finance-tonpays-v2',
        roleKeys: ['finance'],
      }),
    );
    await expect(
      context.container.paymentGateways.setCredential(tenantA, finance, {
        provider: 'TONPAYS_V2',
        apiKey: REPLACEMENT_KEY,
        idempotencyKey: 'finance-cannot-rotate-v2',
        confirmOpenObligations: true,
      }),
    ).rejects.toMatchObject({ details: { requiredRole: 'owner' } });
    expect(provider.replacementKeyReads).toBe(0);

    const rotate = (apiKey: string, idempotencyKey: string) =>
      context.container.paymentGateways.setCredential(tenantA, owner, {
        provider: 'TONPAYS_V2',
        apiKey,
        idempotencyKey,
        confirmOpenObligations: true,
      });
    await expect(rotate('tpk_wrong_synthetic', 'refuse-invalid-replacement')).rejects.toMatchObject(
      {
        details: { reason: 'TONPAYS_V2_ROTATION_KEY_REFUSED' },
      },
    );
    await rotate(REPLACEMENT_KEY, 'rotate-known-open-tonpays-v2');
    const checks = provider.replacementKeyReads;
    await rotate(REPLACEMENT_KEY, 'rotate-known-open-tonpays-v2');
    expect(provider.replacementKeyReads).toBe(checks);
    expect((await openedInvoice(payment.id)).invoice.tonPaysV2).toEqual(frozen);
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
    expect(provider.posts).toHaveLength(1);
  });

  it('reconciles an open refund after rotation without registering its destination twice', async () => {
    const paymentId = await openOverpayment();
    expect(await confirmRefund(paymentId, 'destination-before-rotation')).toEqual({
      accepted: true,
    });
    await runPass();
    expect(provider.refundPosts).toBe(1);

    provider.activeKey = REPLACEMENT_KEY;
    await context.container.paymentGateways.setCredential(tenantA, owner, {
      provider: 'TONPAYS_V2',
      apiKey: REPLACEMENT_KEY,
      idempotencyKey: 'rotate-tonpays-v2-open-refund',
      confirmOpenObligations: true,
    });
    const newSigningKey = 'whsec_fixture_rotated_separately';
    await context.container.paymentGateways.setWebhookSecret(tenantA, owner, {
      provider: 'TONPAYS_V2',
      secret: newSigningKey,
      idempotencyKey: 'rotate-signing-with-open-refund',
    });
    provider.refundStatus = 'paid';
    goForward(3);
    await runPass();
    expect(await refundView(paymentId)).toMatchObject({
      refundStatus: 'paid',
      actions: { canSetRefundDestination: false },
    });
    expect(await confirmRefund(paymentId, 'destination-after-rotation')).toEqual({
      accepted: false,
    });
    expect(provider.refundPosts).toBe(1);
    expect(provider.posts).toHaveLength(1);
    expect(await walletEntries(paymentId)).toEqual([]);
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

  it.each([
    { status: 'approved', lostCreate: false },
    { status: 'pending', lostCreate: false },
    { status: 'rejected', lostCreate: false },
    { status: 'cancelled', lostCreate: false },
    { status: 'rejected', lostCreate: true },
  ] as const)(
    'honors signed approval scheduled during the last bounded GET returning $status (lost create: $lostCreate)',
    async ({ status, lostCreate }) => {
      if (lostCreate) {
        provider.firstCreate = 'NO_RESPONSE';
        provider.lookupResult = 'NO_RESPONSE';
      }
      const { payment } = await topup();
      await runPass();
      expect((await openedInvoice(payment.id)).invoice).toMatchObject({
        creationState: lostCreate ? 'CREATE_UNKNOWN' : 'CREATED',
        providerInvoiceId: lostCreate ? null : INVOICE_ID,
        finalAmount: lostCreate ? null : BigInt(PAYABLE),
      });
      const deadline = payment.expiresAt;
      if (deadline === null) throw new Error('Expected the top-up to have a deadline.');
      now = new Date(deadline.getTime() + MINUTE_MS);
      await context.container.paymentExpirySweep.runOnce(tenantA);
      await context.container.database.db.execute(sql`
        UPDATE gateway_invoices
        SET next_inquiry_at = ${now.toISOString()}::timestamptz,
            post_deadline_inquiries = ${POST_DEADLINE_INQUIRY_MAX - 1}
        WHERE tenant_id = ${tenantA.tenantId} AND payment_id = ${payment.id}`);

      provider.lookupResult = 'VISIBLE';
      provider.status = status;
      let entered!: () => void;
      const getterEntered = new Promise<void>((resolve) => {
        entered = resolve;
      });
      let release!: () => void;
      const releaseResponse = new Promise<void>((resolve) => {
        release = resolve;
      });
      provider.beforeInquiryResponse = async () => {
        entered();
        await releaseResponse;
      };
      const firstPass = runPass();
      try {
        await Promise.race([
          getterEntered,
          firstPass.then(() => {
            throw new Error('Expected the authenticated GET to remain in flight.');
          }),
        ]);
        now = new Date(now.getTime() + 1_000);
        expect(await signAndDeliver('approved', 'approval-during-inquiry')).toBe('STORED');
        expect((await runPass()).inquired).toBe(0);
        expect((await openedInvoice(payment.id)).invoice?.lastWebhookDeliveryId).toBe(
          'approval-during-inquiry',
        );
      } finally {
        release();
        await firstPass;
      }

      if (status === 'pending') {
        expect((await firstPass).lateCompletions).toBe(0);
        expect((await openedInvoice(payment.id)).invoice).toMatchObject({
          postDeadlineInquiries: POST_DEADLINE_INQUIRY_MAX,
          nextInquiryAt: expect.any(Date),
          providerPaid: false,
        });
        provider.status = 'approved';
        expect((await runPass()).lateCompletions).toBe(1);
      } else {
        expect((await firstPass).lateCompletions).toBe(1);
      }
      const evaluated = (await openedInvoice(payment.id)).invoice;
      const contradicted = status === 'rejected' || status === 'cancelled';
      expect(evaluated?.providerPaid === true).toBe(!contradicted);
      expect(evaluated).toMatchObject({
        creationState: 'CREATED',
        providerInvoiceId: INVOICE_ID,
        outcome: 'LATE_COMPLETION',
        nextInquiryAt: null,
      });
      if (contradicted) {
        expect((await firstPass).unsuccessful).toBe(0);
        const [event] = (
          await context.container.database.db.execute(sql`
          SELECT context->>'reason' AS reason FROM operational_events
          WHERE tenant_id = ${tenantA.tenantId} AND context->>'paymentId' = ${payment.id}
          AND code = ${GATEWAY_LATE_COMPLETION_CODE}`)
        ).rows;
        expect(event?.reason).toBe('TONPAYS_V2_EVIDENCE_MISMATCH');
      } else {
        expect(evaluated?.tonPaysV2MerchantFee).toBe(1000n);
      }
      expect(await walletEntries(payment.id)).toEqual([]);
    },
  );

  it.each([
    { name: 'late 429 then approval', nearDeadline: false, initial: '429', followup: 'approved' },
    { name: 'two late 429s', nearDeadline: false, initial: '429', followup: '429' },
    { name: '429 extending past expiry', nearDeadline: true, initial: '429', followup: 'approved' },
    {
      name: 'two pending late responses',
      nearDeadline: false,
      initial: 'pending',
      followup: 'pending',
    },
  ] as const)(
    'makes one final authenticated recheck for known signed approval: $name',
    async ({ nearDeadline, initial, followup }) => {
      const { payment } = await topup();
      await runPass();
      const deadline = payment.expiresAt;
      if (deadline === null) throw new Error('Expected the top-up to have a deadline.');
      now = new Date(deadline.getTime() + (nearDeadline ? -30_000 : MINUTE_MS));
      if (!nearDeadline) await context.container.paymentExpirySweep.runOnce(tenantA);
      await context.container.database.db.execute(sql`
        UPDATE gateway_invoices
        SET post_deadline_inquiries = ${POST_DEADLINE_INQUIRY_MAX}
        WHERE tenant_id = ${tenantA.tenantId} AND payment_id = ${payment.id}`);
      provider.status = initial === 'pending' ? 'pending' : 'approved';
      provider.lookupResult = initial === '429' ? 'RATE_LIMITED' : 'VISIBLE';
      expect(await signAndDeliver('approved', 'approved-before-last-inquiry')).toBe('STORED');

      const firstPass = await runPass();
      expect(firstPass.inquired).toBe(1);
      expect(firstPass.lateCompletions).toBe(0);
      const retryAt = new Date(now.getTime() + (initial === '429' ? 120_000 : MINUTE_MS));
      const pending = (await openedInvoice(payment.id)).invoice;
      expect(pending?.providerPaid).not.toBe(true);
      expect(pending).toMatchObject({
        lastInquiryErrorCode: 'nexa.tonpays_v2_approval_recheck',
        nextInquiryAt: retryAt,
        postDeadlineInquiries: POST_DEADLINE_INQUIRY_MAX + (initial === 'pending' ? 1 : 0),
      });

      now = new Date(retryAt.getTime() - 1_000);
      expect((await runPass()).inquired).toBe(0);
      now = retryAt;
      if (nearDeadline) await context.container.paymentExpirySweep.runOnce(tenantA);
      provider.status = followup === 'pending' ? 'pending' : 'approved';
      provider.lookupResult = followup === '429' ? 'RATE_LIMITED' : 'VISIBLE';
      const retry = await runPass();
      expect(retry.inquired).toBe(1);
      const completed = followup === 'approved';
      expect(retry.lateCompletions).toBe(completed ? 1 : 0);
      const result = (await openedInvoice(payment.id)).invoice;
      expect(result?.nextInquiryAt).toBeNull();
      expect(result?.outcome).toBe(completed ? 'LATE_COMPLETION' : null);
      expect(result?.providerPaid === true).toBe(completed);
      expect(result?.lastInquiryErrorCode).toBe(followup === '429' ? 'http_error' : null);
      const warnings = await context.container.database.db.execute(sql`
        SELECT id FROM operational_events WHERE tenant_id = ${tenantA.tenantId}
        AND context->>'paymentId' = ${payment.id}
        AND code = ${TONPAYS_V2_LATE_APPROVAL_UNVERIFIED_CODE}`);
      expect(warnings.rows).toHaveLength(completed ? 0 : 1);
      goForward(5);
      expect((await runPass()).inquired).toBe(0);
      expect(await walletEntries(payment.id)).toEqual([]);
    },
  );

  it.each(['MATCHED', 'MISSING', 'DIFFERENT_PAID_AMOUNT'] as const)(
    'reviews late recovery of a lost create with %s signed approval without paying out',
    async (approval) => {
      const matched = approval === 'MATCHED';
      provider.firstCreate = 'NO_RESPONSE';
      provider.lookupResult = 'NO_RESPONSE';
      const { payment } = await topup();
      await runPass();
      expect((await openedInvoice(payment.id)).invoice).toMatchObject({
        creationState: 'CREATE_UNKNOWN',
        providerInvoiceId: null,
        finalAmount: null,
      });

      const deadline = payment.expiresAt;
      if (deadline === null) throw new Error('Expected the top-up to have a deadline.');
      now = new Date(deadline.getTime() + MINUTE_MS);
      provider.status = 'approved';
      provider.lookupResult = 'VISIBLE';
      if (approval !== 'MISSING') {
        expect(
          await signAndDeliver(
            'approved',
            'late-lost-create-approval',
            SIGNING_KEY,
            approval === 'MATCHED' ? PAYABLE : PAYABLE + 10_000,
          ),
        ).toBe('STORED');
      }

      const report = await runPass();
      expect(report.inquired).toBe(1);
      expect(report.lateCompletions).toBe(matched ? 1 : 0);
      expect(report.settled).toBe(0);
      expect(report.lateCredits).toBe(0);
      const recovered = await openedInvoice(payment.id);
      expect(recovered.payment.state).not.toBe('CONFIRMED');
      expect(recovered.invoice).toMatchObject({
        creationState: 'CREATED',
        providerInvoiceId: INVOICE_ID,
        finalAmount: BigInt(PAYABLE),
        providerPaid: matched,
        lateCompletionObservedAt: matched ? expect.any(Date) : null,
        outcome: matched ? 'LATE_COMPLETION' : null,
        nextInquiryAt: null,
      });
      goForward(5);
      await runPass();

      const events = await context.container.database.db.execute(
        sql`SELECT code FROM operational_events WHERE tenant_id = ${tenantA.tenantId}
        AND context->>'paymentId' = ${payment.id}
        AND code IN (${GATEWAY_LATE_COMPLETION_CODE}, ${TONPAYS_V2_LATE_APPROVAL_UNVERIFIED_CODE})`,
      );
      expect(events.rows).toEqual([
        {
          code: matched ? GATEWAY_LATE_COMPLETION_CODE : TONPAYS_V2_LATE_APPROVAL_UNVERIFIED_CODE,
        },
      ]);
      const outbox = await context.container.database.db.execute(
        sql`SELECT id FROM outbox_messages WHERE aggregate_id = ${payment.id}
        AND event_type = 'PaymentLateCompletionObserved'`,
      );
      expect(outbox.rows).toHaveLength(matched ? 1 : 0);
      expect(provider.posts).toHaveLength(1);
      expect(await walletEntries(payment.id)).toEqual([]);
    },
  );

  it('applies the configured V2 late-credit policy once after binding a recovered invoice', async () => {
    const key = 'payments.late_credit.tonpays_v2_enabled';
    const current = (await context.container.settingsService.list(tenantA, owner)).find(
      (setting) => setting.key === key,
    );
    await context.container.settingsService.set(tenantA, owner, {
      key,
      value: 'WALLET',
      expectedVersion: current?.version ?? null,
      idempotencyKey: 'fixture-enable-wallet-late-credit',
    });
    provider.firstCreate = 'NO_RESPONSE';
    provider.lookupResult = 'NO_RESPONSE';
    const { payment } = await topup();
    await runPass();
    expect((await openedInvoice(payment.id)).invoice?.creationState).toBe('CREATE_UNKNOWN');

    const deadline = payment.expiresAt;
    if (deadline === null) throw new Error('Expected the top-up to have a deadline.');
    now = new Date(deadline.getTime() + MINUTE_MS);
    await context.container.paymentExpirySweep.runOnce(tenantA);
    expect((await openedInvoice(payment.id)).payment.state).toBe('EXPIRED');
    provider.status = 'approved';
    provider.lookupResult = 'VISIBLE';
    expect(await signAndDeliver('approved', 'late-wallet-lost-create-approval')).toBe('STORED');

    expect((await runPass()).lateCredits).toBe(0);
    expect(await walletEntries(payment.id)).toEqual([]);
    const recovered = (await openedInvoice(payment.id)).invoice;
    expect(recovered).toMatchObject({ creationState: 'CREATED', finalAmount: BigInt(PAYABLE) });
    const due = recovered?.nextInquiryAt;
    if (due == null) throw new Error('Expected a bounded late inquiry after recovery.');
    now = new Date(due.getTime() + 1_000);

    expect((await runPass()).lateCredits).toBe(1);
    expect((await openedInvoice(payment.id)).invoice?.outcome).toBe('LATE_CREDITED');
    await runPass();
    expect(await walletEntries(payment.id)).toEqual([
      { reason: 'GATEWAY_LATE_CREDIT', amount: String(PRINCIPAL) },
    ]);
    expect(provider.posts).toHaveLength(1);
  });
});
