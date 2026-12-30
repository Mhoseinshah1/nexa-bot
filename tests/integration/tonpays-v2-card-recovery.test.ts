import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  money,
  type ActorContext,
  type BotInstanceId,
  type CorrelationId,
  type PaymentId,
  type UserId,
} from '@nexa/contracts';
import { gatewayAttemptScreen } from '../../apps/api/src/surfaces/telegram/runtime/payment-screens';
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
const SIGNING_KEY = 'whsec_fixture_synthetic';
const BOT = SEED_IDS.botA1 as BotInstanceId;
const SCOPE = { ...tenantA, botInstanceId: BOT };
const INVOICE_ID = 'TP-MOCKCARD';
const CARD = '0000000000000000';
const CARD_HOLDER = 'دارنده آزمایشی';
const CARD_BANK = 'بانک آزمایشی';
const AMOUNT = 250_000n;
const actor: ActorContext = {
  type: 'SYSTEM_JOB',
  id: null,
  label: 'telegram-update:test',
  surface: 'TELEGRAM',
  correlationId: 'v2-card-recovery' as CorrelationId,
};

describe('TonPays V2 card recovery on a synthetic provider', () => {
  let context: TestContext;
  let customerId: UserId;
  let now: Date;
  let permission: boolean | undefined;
  let cardWrites: number;
  let invoiceReads: number;
  let change: 'RATE_LIMITED' | 'NO_RESPONSE' | 'SUCCESS';
  let create: { order_id: string; payer: string; amount: number } | null;

  function invoice() {
    if (create === null) throw new Error('The synthetic invoice has not been opened.');
    return {
      invoice_id: INVOICE_ID,
      order_id: create.order_id,
      payer: create.payer,
      currency: 'IRR',
      amount: create.amount,
      payer_fee_amount: 0,
      final_amount: create.amount,
      paid_amount: 0,
      remaining_amount: create.amount,
      status: 'pending',
      rejection: null,
      receipts: [],
      created_at: now.toISOString(),
      card: {
        card_number: change === 'SUCCESS' ? String(cardWrites).padStart(16, '0') : CARD,
        card_name: CARD_HOLDER,
        bank_name: CARD_BANK,
      },
      can_change_card: permission,
      card_change_available_at: null,
    };
  }

  const fetchProvider: FetchLike = async (url, init) => {
    const path = new URL(url).pathname;
    expect(new URL(url).origin).toBe('https://api.tonpays.org');
    expect(new Headers(init.headers).get('X-API-Key')).toBe(API_KEY);
    if (init.method === 'POST' && path === '/api/v2/invoices/') {
      create = JSON.parse(String(init.body)) as NonNullable<typeof create>;
      return Response.json({ success: true, data: invoice() }, { status: 201 });
    }
    if (init.method === 'GET' && path === `/api/v2/invoices/${INVOICE_ID}/`) {
      invoiceReads += 1;
      return Response.json({ success: true, data: invoice() });
    }
    if (init.method === 'POST' && path === `/api/v2/invoices/${INVOICE_ID}/change-card/`) {
      cardWrites += 1;
      if (change === 'SUCCESS')
        return Response.json({ success: true, data: invoice() }, { status: 201 });
      if (change === 'NO_RESPONSE')
        throw new DOMException('Synthetic card-change timeout', 'TimeoutError');
      return Response.json(
        { success: false, code: 'card_change_too_soon', data: { retry_after: 120 } },
        { status: 429 },
      );
    }
    throw new Error('Unexpected request in the synthetic card fixture.');
  };

  beforeAll(async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('Unmocked network call in the card fixture.');
      }),
    );
    context = await createTestContext({}, { tonPaysV2Fetch: fetchProvider });
  }, 240_000);

  afterAll(async () => {
    try {
      await context?.close();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  beforeEach(async () => {
    await context.reset();
    now = new Date();
    permission = true;
    cardWrites = 0;
    invoiceReads = 0;
    create = null;
    change = 'RATE_LIMITED';
    vi.spyOn(context.container.clock, 'now').mockImplementation(() => new Date(now));
    context.container.setInstallationTenant(tenantA.tenantId);
    const owner = adminActorFor(
      await createAdmin(context.container, tenantA, {
        username: 'owner-tonpays-v2-card',
        roleKeys: ['owner'],
      }),
    );
    customerId = (
      await context.container.customers.resolveFromUpdate(SCOPE, actor, {
        intake: 'INTERNAL',
        idempotencyKey: 'card-fixture-customer',
        telegramUserId: '981966',
        from: { id: 981966, first_name: 'آزمایشی' },
        botInstanceId: BOT,
      })
    ).customer.id;
    await context.container.database.db.execute(sql`
      UPDATE bot_instances SET webhook_url = ${`https://shop.example/telegram/webhook/${BOT}`}
      WHERE tenant_id = ${tenantA.tenantId} AND id = ${BOT}`);
    const service = context.container.paymentGateways;
    const provider = 'TONPAYS_V2' as const;
    await service.configure(tenantA, owner, {
      provider,
      idempotencyKey: 'card-config',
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
    await service.setCredential(tenantA, owner, {
      provider,
      apiKey: API_KEY,
      idempotencyKey: 'card-api-key',
    });
    await service.setWebhookSecret(tenantA, owner, {
      provider,
      secret: SIGNING_KEY,
      idempotencyKey: 'card-signing-key',
    });
    await service.setStatus(tenantA, owner, {
      provider,
      status: 'ACTIVE',
      idempotencyKey: 'card-enable',
    });
  });

  function advance(seconds: number) {
    now = new Date(now.getTime() + seconds * 1000);
  }

  async function runWorker() {
    const report = await context.container.gatewayPayments.runOnce(tenantA);
    expect(report).toMatchObject({ laneFailures: 0, rowFailures: 0 });
  }

  async function open(initial = false) {
    const { payment } = await context.container.payments.requestGatewayTopup(
      SCOPE,
      actor,
      customerId,
      {
        idempotencyKey: 'card-fixture-topup',
        amount: money(AMOUNT, 'IRT'),
        provider: 'TONPAYS_V2',
      },
    );
    await runWorker();
    if (initial) return payment.id;
    advance(120);
    await runWorker();
    return payment.id;
  }

  async function currentAttempt(paymentId: PaymentId) {
    const attempt = await context.container.gatewayPayments.attemptFor(
      SCOPE,
      customerId,
      paymentId,
    );
    if (attempt === null) throw new Error('The synthetic attempt is missing.');
    return attempt;
  }

  async function currentCard(paymentId: PaymentId) {
    return (await currentAttempt(paymentId)).invoice;
  }

  function requestCard(paymentId: PaymentId, idempotencyKey: string) {
    return context.container.gatewayReceiptCaptures.requestCardChange(SCOPE, actor, {
      paymentId,
      customerId,
      botInstanceId: BOT,
      idempotencyKey,
    });
  }

  it('serializes competing switches immediately on the initial card', async () => {
    const id = await open(true);
    expect((await currentCard(id)).providerStatus).toBeNull();
    const results = await Promise.all([requestCard(id, 'first'), requestCard(id, 'second')]);
    expect(results.filter(Boolean)).toHaveLength(1);
    await runWorker();
    expect(cardWrites).toBe(1);
  });

  it('permits successive provider-approved cards after each hold and stops on exhaustion', async () => {
    change = 'SUCCESS';
    const id = await open(true);
    for (let seq = 2; seq <= 4; seq += 1) {
      expect(await requestCard(id, 'switch-' + seq)).toBe(true);
      await runWorker();
      const invoice = await currentCard(id);
      expect(invoice.cardSeq).toBe(seq);
      expect(cardWrites).toBe(seq - 1);
      expect(
        await context.container.gatewayReceiptCaptures.tonPaysV2CardChangeDecision(SCOPE, invoice),
      ).toEqual({ kind: 'COOLDOWN', retryAfterSeconds: 60 });
      const facts = await context.container.gatewayPayments.cardFactsFor(SCOPE, invoice);
      expect(facts?.changeAllowance?.distinctCards).toBe(seq);
      const screen = gatewayAttemptScreen(await currentAttempt(id), null, now, facts);
      expect(screen.buttons).toContainEqual(expect.objectContaining({ data: 'gk:' + id }));
      advance(59);
      expect(await requestCard(id, 'early-' + seq)).toBe(false);
      advance(1);
    }
    permission = false;
    await context.container.gatewayPayments.requestCheck(SCOPE, await currentAttempt(id));
    await runWorker();
    expect((await currentCard(id)).cardChangeShown).toBe(false);
    expect(await requestCard(id, 'exhausted')).toBe(false);
    expect(cardWrites).toBe(3);
  });

  it.each([
    ['payments.card_switch_limit', 1],
    ['payments.card_switch_max_distinct_cards', 2],
  ] as const)('preserves explicit %s on a V2 invoice', async (key, value) => {
    await context.container.database.db.execute(sql`
      INSERT INTO setting_values (id, tenant_id, setting_key, value, version, updated_at)
      VALUES (${context.container.ids.uuid()}, ${tenantA.tenantId}, ${key}, ${String(value)}::jsonb, 1, now())`);
    change = 'SUCCESS';
    const id = await open(true);
    expect(await requestCard(id, 'switch')).toBe(true);
    await runWorker();
    advance(61);
    expect(await requestCard(id, 'capped')).toBe(false);
    expect(cardWrites).toBe(1);
  });

  it('refreshes permission in both directions without issuing another card', async () => {
    permission = undefined;
    const id = await open(true);
    const initial = await currentCard(id);
    expect(initial.cardChangeShown).toBeNull();
    expect(await requestCard(id, 'unknown-permission')).toBe(false);
    for (const shown of [true, false, true]) {
      permission = shown;
      advance(65);
      await context.container.gatewayPayments.requestCheck(SCOPE, await currentAttempt(id));
      await runWorker();
      expect(await currentCard(id)).toMatchObject({
        cardChangeShown: shown,
        cardNumber: CARD,
        cardSeq: 1,
        cardReceivedAt: initial.cardReceivedAt,
      });
    }
  });

  it('keeps the active card and enforces the delay from a definite rate limit', async () => {
    const paymentId = await open();
    expect(await requestCard(paymentId, 'initial-change')).toBe(true);
    await runWorker();
    expect(cardWrites).toBe(1);
    expect(await currentCard(paymentId)).toMatchObject({
      cardNumber: CARD,
      cardSeq: 1,
      cardChangeCooldownUntil: new Date(now.getTime() + 120_000),
    });
    advance(119);
    expect(await requestCard(paymentId, 'early-change')).toBe(false);
    expect(cardWrites).toBe(1);
    advance(1);
    expect(await requestCard(paymentId, 'allowed-change')).toBe(true);
  });

  it('restores a freshly verified unchanged card without repeating the write or counting a switch', async () => {
    change = 'NO_RESPONSE';
    const paymentId = await open();
    const previous = await currentCard(paymentId);
    expect(await requestCard(paymentId, 'interrupted-change')).toBe(true);
    await runWorker();
    expect(await currentCard(paymentId)).toMatchObject({ cardNumber: null, cardSeq: null });
    expect(cardWrites).toBe(1);

    // Force an earlier inquiry like a customer status tap. A read before the recovery point
    // must not republish the card, and the original change request remains ambiguous.
    const before = invoiceReads;
    advance(5);
    await context.container.gatewayPayments.requestCheck(SCOPE, await currentAttempt(paymentId));
    await runWorker();
    expect(invoiceReads).toBeGreaterThan(before);
    expect(await currentCard(paymentId)).toMatchObject({ cardNumber: null, cardSeq: null });
    expect(await requestCard(paymentId, 'premature-change')).toBe(false);

    advance(56);
    await runWorker();
    expect(cardWrites).toBe(1);
    expect(await currentCard(paymentId)).toMatchObject({
      cardNumber: CARD,
      cardName: CARD_HOLDER,
      cardSeq: previous.cardSeq,
      cardReceivedAt: previous.cardReceivedAt,
    });
    const [row] = (
      await context.container.database.db.execute(sql`
      SELECT count(*)::int AS card_history FROM gateway_invoice_cards
      WHERE tenant_id = ${tenantA.tenantId} AND payment_id = ${paymentId}`)
    ).rows;
    expect(row).toEqual({ card_history: 1 });
  });
});
