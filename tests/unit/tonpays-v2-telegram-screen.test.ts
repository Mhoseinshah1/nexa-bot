import {
  inlineButtonDefinition,
  money,
  templateDefinition,
  type ActorContext,
  type PaymentId,
  type TenantContext,
} from '@nexa/contracts';
import { CATALOGUE_FA, renderTemplateBody } from '@nexa/i18n';
import { describe, expect, it, vi } from 'vitest';
import type { CustomerRecord } from '../../apps/api/src/modules/commerce/customers/application/ports';
import type {
  GatewayInvoiceRecord,
  GatewayProviderRequestRecord,
  GatewayReceiptSubmissionRecord,
} from '../../apps/api/src/modules/commerce/payments/application/gateway-invoice-ports';
import type { GatewayCardFacts } from '../../apps/api/src/modules/commerce/payments/application/gateway-payment.service';
import type { PaymentRecord } from '../../apps/api/src/modules/commerce/payments/application/ports';
import { confirmedTonPaysV2RefundCard } from '../../apps/api/src/modules/commerce/payments/domain/tonpays-v2';
import { decideCardChange } from '../../apps/api/src/modules/commerce/payments/domain/tonpays-telegram';
import { GATEWAY_CARD_CHANGE_CALLBACK_PREFIX } from '../../apps/api/src/surfaces/telegram/runtime/callbacks';
import { tetrapayCallbackUrl } from '../../apps/api/src/modules/commerce/payments/domain/tetrapay';
import { chatContinuationAllowed } from '../../apps/api/src/surfaces/miniapp/projections';
import { intentOf } from '../../apps/api/src/surfaces/telegram/runtime/intent-of';
import type { BotRuntime } from '../../apps/api/src/surfaces/telegram/bot-runtime';
import { gatewayCheck } from '../../apps/api/src/surfaces/telegram/runtime/checkout-flow';
import { gatewayAttemptScreen } from '../../apps/api/src/surfaces/telegram/runtime/payment-screens';

const AT = new Date('2026-12-20T14:00:00Z');
const PAYMENT_ID = '01a0fa00-0000-7000-8000-000000000001' as PaymentId;
const DOCUMENTED_WEB_LINK = 'https://pay.tonpays.org/i/TP-SYNTHETIC';
const DOCUMENTED_BOT_LINK = 'https://t.me/TonPaysInvoiceApp?start=TP-SYNTHETIC';
const EXAMPLE_CARD = '0000000000000000';
const CARD_FACTS: GatewayCardFacts = { latestChange: null, submissions: [] };
const OVERPAYMENT = {
  providerStatus: 'need_action_more',
  tonPaysV2OverpaymentAmount: 87_051n,
  tonPaysV2PaidAmount: 2_596_302n,
  tonPaysV2RemainingAmount: -87_051n,
};
const OVERPAYMENT_FACTS: GatewayCardFacts = {
  ...CARD_FACTS,
  providerFacts: {
    need: 'MORE',
    remainingAmount: null,
    remainingCardNumber: null,
    remainingCardHolder: null,
    remainingInvoiceId: null,
    remainingReceiptReceived: null,
    refundAmount: 87_051n,
    refundPending: false,
    rejectReasons: [],
  },
};

function attemptFixture(
  overrides: Partial<GatewayInvoiceRecord> = {},
  paymentOverrides: Partial<PaymentRecord> = {},
  facts: GatewayCardFacts = CARD_FACTS,
) {
  const payment = {
    id: PAYMENT_ID,
    orderId: null,
    gatewayProvider: 'TONPAYS_V2',
    state: 'PENDING',
    reference: 'TEST',
    amount: money(250_000n, 'IRT'),
    expiresAt: new Date(AT.getTime() + 60_000),
    providerReviewUntil: null,
    customerFee: null,
    ...paymentOverrides,
  } as PaymentRecord;
  const invoice = {
    paymentId: PAYMENT_ID,
    provider: 'TONPAYS_V2',
    providerInvoiceId: 'TP-SYNTHETIC',
    providerUserId: 'synthetic-buyer',
    providerUnit: 'IRR',
    creationState: 'CREATED',
    creationErrorCode: null,
    providerStatus: 'pending',
    providerPaid: false,
    sentAmount: 2_500_000n,
    finalAmount: 2_509_251n,
    lastInquiryAt: null,
    outcome: null,
    botInstanceId: 'synthetic-bot-a',
    tonPaysV2: {
      accountId: 'synthetic-account',
      paymentMode: { mode: 'custom', source: 'telegram', returnUrl: null },
    },
    invoiceUrl: null,
    webInvoiceUrl: null,
    cardNumber: EXAMPLE_CARD,
    cardName: 'نام نمونه',
    cardReceivedAt: AT,
    cardChangeCooldownUntil: null,
    cardChangeShown: true,
    cardChangeExhausted: false,
    tonPaysV2CardBankName: 'بانک نمونه',
    ...overrides,
  } as GatewayInvoiceRecord;
  return { payment, invoice, facts };
}

function render(...args: Parameters<typeof attemptFixture>) {
  const { payment, invoice, facts } = attemptFixture(...args);
  return gatewayAttemptScreen({ payment, invoice }, null, AT, facts);
}

describe('TonPays V2 Telegram payment presentation', () => {
  it.each(['PENDING', 'EXPIRED'] as const)(
    'offers a check instead of a second payment for a %s lost create',
    (state) => {
      const reply = render(
        { creationState: 'CREATE_UNKNOWN', providerInvoiceId: null, providerStatus: null },
        { state },
      );
      expect(reply.key).toBe('bot.payment.tonpays_v2_waiting_for_evidence');
      expect(reply.buttons).toContainEqual(expect.objectContaining({ data: `gc:${PAYMENT_ID}` }));
      expect(reply.buttons.some((button) => 'copyText' in button || 'url' in button)).toBe(false);
    },
  );

  it('shows both hosted options without exposing card fields, at the exact payable rial amount', () => {
    const reply = render({
      tonPaysV2: {
        accountId: 'synthetic-account',
        paymentMode: { mode: 'hosted', returnUrl: null },
      },
      botInstanceId: null,
      invoiceUrl: DOCUMENTED_BOT_LINK,
      webInvoiceUrl: DOCUMENTED_WEB_LINK,
    });
    expect(reply.key).toBe('bot.payment.gateway_invoice');
    expect(reply.values?.['total']).toEqual(money(2_509_251n, 'IRR'));
    expect(reply.values).not.toHaveProperty('cardNumber');
    expect(reply.buttons?.flatMap((button) => ('url' in button ? [button.url] : []))).toEqual([
      DOCUMENTED_WEB_LINK,
      DOCUMENTED_BOT_LINK,
    ]);
  });

  describe('a hosted invoice', () => {
    const hosted = {
      tonPaysV2: {
        accountId: 'synthetic-account',
        paymentMode: { mode: 'hosted' as const, returnUrl: null },
      },
      botInstanceId: null,
      invoiceUrl: DOCUMENTED_BOT_LINK,
      webInvoiceUrl: DOCUMENTED_WEB_LINK,
    };
    const text = (reply: ReturnType<typeof render>) => {
      if (reply.key === null) throw new Error('the screen says nothing');
      return renderTemplateBody(
        templateDefinition(reply.key),
        CATALOGUE_FA[reply.key],
        reply.values ?? {},
      );
    };
    const labels = (reply: ReturnType<typeof render>) =>
      reply.buttons?.flatMap((button) =>
        'url' in button ? [inlineButtonDefinition(button.inline!).label] : [],
      );

    it('names each link by the place it opens, and says they are one invoice', () => {
      const reply = render(hosted);
      expect(labels(reply)).toEqual([
        'bot.payment.tonpays_web_pay_button',
        'bot.payment.tonpays_bot_pay_button',
      ]);
      expect(reply.values).toMatchObject({ ways: 2 });
      expect(CATALOGUE_FA['bot.payment.tonpays_web_pay_button']).not.toBe(
        CATALOGUE_FA['bot.payment.tonpays_bot_pay_button'],
      );
    });

    it('keeps the ordinary pay button, and says nothing of two ways, with one link', () => {
      const reply = render({ ...hosted, invoiceUrl: null });
      expect(labels(reply)).toEqual(['bot.payment.gateway_pay_button']);
      expect(reply.values).not.toHaveProperty('ways');
      expect(text(reply)).not.toContain('راه پرداخت دارد');
    });

    it('breaks the exact total down, all of it in rials, and the lines add up', () => {
      const reply = render(
        { ...hosted, sentAmount: 2_625_000n, finalAmount: 2_634_251n },
        {
          customerFee: {
            basisPoints: 500,
            fee: money(12_500n, 'IRT'),
            payable: money(262_500n, 'IRT'),
          } as unknown as PaymentRecord['customerFee'],
        },
      );
      expect(reply.values).toMatchObject({
        principal: money(2_500_000n, 'IRR'),
        fee: money(125_000n, 'IRR'),
        providerFee: money(9_251n, 'IRR'),
        total: money(2_634_251n, 'IRR'),
      });
    });

    it('leaves out a fee that nobody charges', () => {
      const reply = render(hosted);
      expect(reply.values).toMatchObject({ providerFee: money(9_251n, 'IRR') });
      expect(reply.values).not.toHaveProperty('fee');
      expect(text(reply)).not.toContain('کارمزد درگاه');
    });

    it('shows the total alone when nothing is added, or when the parts do not add up', () => {
      for (const invoice of [
        { ...hosted, finalAmount: 2_500_000n },
        { ...hosted, sentAmount: 2_400_000n },
      ]) {
        const reply = render(invoice);
        expect(reply.values).not.toHaveProperty('principal');
        expect(reply.values).not.toHaveProperty('providerFee');
        expect(text(reply)).not.toContain('مبلغ خرید');
        expect(text(reply)).toContain('مبلغ قابل پرداخت');
      }
    });
  });

  it('shows the custom Telegram bank and does not round the copied amount', () => {
    const reply = render();
    expect(reply.key).toBe('bot.payment.tonpays_v2_card_invoice');
    expect(reply.values).toMatchObject({ bankName: 'بانک نمونه', amountRial: '۲٬۵۰۹٬۲۵۱' });
    expect(reply.values).not.toHaveProperty('amountToman');
    expect(reply.buttons).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ copyText: '2509251' }),
        expect.objectContaining({ copyText: EXAMPLE_CARD }),
      ]),
    );
  });

  it('does not expose custom Web card details in the Telegram response', () => {
    const reply = render({
      tonPaysV2: {
        accountId: 'synthetic-account',
        paymentMode: {
          mode: 'custom',
          source: 'web',
          returnUrl: null,
          webOrigin: 'https://shop.example',
        },
      },
    });
    expect(reply.key).toBe('bot.payment.gateway_no_link');
    expect(reply.values).not.toHaveProperty('cardNumber');
    expect(
      reply.buttons?.flatMap((button) => ('copyText' in button ? [button.copyText] : [])),
    ).toEqual([]);
  });

  it('does not schedule a check or reveal an owned invoice on a different bot', async () => {
    const requestCheck = vi.fn();
    const attemptFor = vi.fn().mockResolvedValue({
      invoice: { provider: 'TONPAYS_V2', botInstanceId: 'original-bot' },
    });
    const rt = { deps: { gateway: { attemptFor, requestCheck } } } as unknown as BotRuntime;
    const scope = { tenantId: 'synthetic-tenant', botInstanceId: 'another-bot' } as TenantContext;
    const customer = { id: 'synthetic-customer' } as CustomerRecord;
    const reply = await gatewayCheck(rt, scope, {} as ActorContext, PAYMENT_ID, customer);
    expect(attemptFor).toHaveBeenCalledWith(scope, customer.id, PAYMENT_ID);
    expect(requestCheck).not.toHaveBeenCalled();
    expect(reply).toMatchObject({ key: 'bot.payment.gateway_closed', values: {}, orderId: null });
  });

  it('resumes only the original bot’s shortfall until its review deadline via /start', async () => {
    const bot = 'synthetic-bot-a';
    const deadline = new Date(+AT + 10_000);
    const attempt = attemptFixture(
      {
        providerStatus: 'need_action_less',
        tonPaysV2PaidAmount: 2_444_248n,
        tonPaysV2RemainingAmount: 65_003n,
      },
      { expiresAt: new Date(+AT - 10_000), providerReviewUntil: deadline },
    );
    expect(chatContinuationAllowed(attempt, bot, AT)).toBe(true);
    expect(chatContinuationAllowed(attempt, bot, deadline)).toBe(false);
    expect(chatContinuationAllowed(attempt, 'foreign', AT)).toBe(false);
    expect(
      chatContinuationAllowed(
        { ...attempt, payment: { ...attempt.payment, state: 'CONFIRMED' } },
        bot,
        AT,
      ),
    ).toBe(false);
    const link = tetrapayCallbackUrl('https://t.me/fixture_bot', attempt.payment.id);
    const payload = new URL(link!).searchParams.get('start');
    const command = intentOf({ message: { chat: { type: 'private' }, text: `/start ${payload}` } });
    expect(command).toMatchObject({ intent: 'GATEWAY_RETURN', targetId: PAYMENT_ID });
    const rt = {
      deps: {
        gateway: {
          attemptFor: vi.fn().mockResolvedValue(attempt),
          requestCheck: vi.fn(),
          cardFactsFor: vi.fn().mockResolvedValue(CARD_FACTS),
        },
        clock: { now: () => AT },
      },
    } as unknown as BotRuntime;
    const reply = await gatewayCheck(
      rt,
      { botInstanceId: bot } as TenantContext,
      {} as ActorContext,
      command.targetId!,
      { id: 'customer' } as CustomerRecord,
    );
    expect(reply.key).toBe('bot.payment.gateway_card_underpaid');
    expect(reply.values).toMatchObject({ amountRial: '65,003' });
  });

  it('shows the remaining rial amount without a receipt action until the shortfall is recorded', () => {
    const reply = render({ providerStatus: 'need_action_less', tonPaysV2RemainingAmount: 65_003n });
    expect(reply.key).toBe('bot.payment.gateway_card_underpaid');
    expect(reply.values).toMatchObject({ amountRial: '65,003', shortfall: money(65_003n, 'IRR') });
    expect(reply.buttons).toEqual(
      expect.arrayContaining([expect.objectContaining({ copyText: '65003' })]),
    );
    expect(reply.buttons.some((button) => 'data' in button && button.data.startsWith('gr:'))).toBe(
      false,
    );
  });

  it('binds supplemental receipts to the current shortfall on the reused V2 invoice', () => {
    const stage = new Date(AT.getTime() - 3_000);
    const underpayment = {
      providerStatus: 'need_action_less',
      tonPaysV2RemainingAmount: 65_003n,
      lastInquiryAt: stage,
    };
    const submission = {
      providerInvoiceId: 'TP-SYNTHETIC',
      createdAt: stage,
      state: 'ACCEPTED',
      receiptReceived: true,
      inquiryResolvedAt: null,
    } as GatewayReceiptSubmissionRecord;
    const facts = {
      ...CARD_FACTS,
      providerFacts: {
        ...OVERPAYMENT_FACTS.providerFacts!,
        need: 'LESS' as const,
        remainingAmount: 65_003n,
        remainingInvoiceId: 'TP-SYNTHETIC',
        remainingStageStartedAt: stage,
        remainingReceiptReceived: null,
        refundAmount: null,
        refundPending: null,
      },
      submissions: [submission],
    };
    const receiptButton = `gr:${PAYMENT_ID}.r${stage.getTime().toString(36)}`;
    const actionable = render(underpayment, {}, facts);
    expect(actionable.key).toBe('bot.payment.gateway_card_underpaid');
    expect(actionable.values).toMatchObject({ cardNumber: EXAMPLE_CARD });
    expect(actionable.buttons).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ copyText: '65003' }),
        expect.objectContaining({ copyText: EXAMPLE_CARD }),
        expect.objectContaining({ data: receiptButton }),
        expect.objectContaining({ data: `gc:${PAYMENT_ID}` }),
      ]),
    );

    const expired = render(
      underpayment,
      { state: 'EXPIRED' },
      { ...facts, tonPaysV2ReceiptOffered: true },
    );
    expect(expired.key).toBe('bot.payment.tonpays_v2_waiting_for_evidence');
    expect(expired.buttons).toContainEqual(expect.objectContaining({ data: receiptButton }));
    expect(expired.buttons.some((button) => 'copyText' in button)).toBe(false);

    const supplemental = { ...submission, createdAt: new Date(AT.getTime() - 2_000) };
    const laterInquiry = { ...underpayment, lastInquiryAt: new Date(AT.getTime() - 1_000) };
    const submitted = render(
      laterInquiry,
      {},
      { ...facts, submissions: [submission, supplemental] },
    );
    expect(submitted.key).toBe('bot.payment.gateway_card_underpaid_receipt_sent');
    expect(submitted.buttons).not.toContainEqual(expect.objectContaining({ data: receiptButton }));
    const resolved = { ...supplemental, state: 'UNKNOWN' as const, inquiryResolvedAt: AT };
    expect(render(laterInquiry, {}, { ...facts, submissions: [submission, resolved] }).key).toBe(
      'bot.payment.gateway_card_underpaid',
    );
  });

  it('offers receipt options without a direct upload or remainder action during review', () => {
    const invoice = { providerStatus: 'processing' };
    const facts = { ...CARD_FACTS, tonPaysV2ReceiptOffered: true };
    for (const providerReviewUntil of [null, new Date(AT.getTime() + 30_000)]) {
      const review = render(invoice, { providerReviewUntil }, facts);
      expect(
        review.buttons.filter((button) => 'data' in button && button.data.startsWith('gr:')),
      ).toEqual([expect.objectContaining({ data: `gr:${PAYMENT_ID}.options` })]);
    }
  });

  it('offers confirmed refund-card entry for a known overpayment without suggesting another payment', () => {
    const reply = render(OVERPAYMENT, {}, OVERPAYMENT_FACTS);
    expect(reply.key).toBe('bot.payment.tonpays_v2_refund_destination_due');
    expect(reply.values).toMatchObject({
      refundAmount: money(87_051n, 'IRR'),
      amountRial: '۸۷٬۰۵۱',
    });
    expect(reply.buttons).toEqual(
      expect.arrayContaining([expect.objectContaining({ data: `gf:${PAYMENT_ID}` })]),
    );
    expect(
      reply.buttons?.flatMap((button) => ('copyText' in button ? [button.copyText] : [])),
    ).toEqual([]);
  });

  it('lets an owned, bot-bound hosted invoice register only an overpayment destination', () => {
    const reply = render(
      {
        ...OVERPAYMENT,
        webInvoiceUrl: DOCUMENTED_WEB_LINK,
        tonPaysV2: {
          accountId: 'synthetic-account',
          paymentMode: { mode: 'hosted', returnUrl: null },
        },
      },
      {},
      OVERPAYMENT_FACTS,
    );
    expect(reply.key).toBe('bot.payment.tonpays_v2_refund_destination_due');
    expect(reply.buttons?.flatMap((button) => ('url' in button ? [button.url] : []))).toEqual([]);
    expect(reply.buttons).toEqual(
      expect.arrayContaining([expect.objectContaining({ data: `gf:${PAYMENT_ID}` })]),
    );
    expect(reply.values).not.toHaveProperty('cardNumber');
  });

  it('lets an expired overpayment be reconfirmed after rate limiting while an unknown request has no retry action', () => {
    const expired = { state: 'EXPIRED' as const, expiresAt: new Date(AT.getTime() - 1) };
    const ok = render(OVERPAYMENT, expired, {
      ...OVERPAYMENT_FACTS,
      latestRefund: { state: 'RATE_LIMITED' } as GatewayProviderRequestRecord,
      tonPaysV2RefundStatus: 'unknown',
    });
    expect(ok.key).toBe('bot.payment.tonpays_v2_refund_destination_due');
    expect(ok.values).not.toHaveProperty('expiresAt');
    expect(ok.buttons).toEqual(
      expect.arrayContaining([expect.objectContaining({ data: `gf:${PAYMENT_ID}` })]),
    );

    const blocked = render(OVERPAYMENT, expired, {
      ...OVERPAYMENT_FACTS,
      latestRefund: { state: 'UNKNOWN' } as GatewayProviderRequestRecord,
    });
    expect(blocked.key).toBe('bot.payment.gateway_refund_unknown');
    expect(blocked.buttons).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ data: `gf:${PAYMENT_ID}` })]),
    );
  });

  it('allows only receipt submission on an expired custom invoice inside the server-defined late window', () => {
    const reply = render(
      { providerStatus: 'expired' },
      { state: 'EXPIRED' },
      {
        ...CARD_FACTS,
        tonPaysV2ReceiptOffered: true,
      },
    );
    expect(reply.key).toBe('bot.payment.tonpays_v2_waiting_for_evidence');
    expect(reply.buttons).toEqual(
      expect.arrayContaining([expect.objectContaining({ data: `gr:${PAYMENT_ID}` })]),
    );
    expect(
      reply.buttons?.flatMap((button) => ('copyText' in button ? [button.copyText] : [])),
    ).toEqual([]);
    expect(render({ providerStatus: 'expired' }, { state: 'EXPIRED' }).buttons).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ data: `gr:${PAYMENT_ID}` })]),
    );
  });

  it('withholds payment confirmation and payment instructions when authenticated evidence is incomplete', () => {
    const reply = render({ providerStatus: 'approved', providerPaid: false });
    expect(reply.key).toBe('bot.payment.tonpays_v2_waiting_for_evidence');
    expect(
      reply.buttons?.flatMap((button) => ('copyText' in button ? [button.copyText] : [])),
    ).toEqual([]);
    expect(reply.buttons?.flatMap((button) => ('url' in button ? [button.url] : []))).toEqual([]);
  });

  it.each(['paid', 'rejected', 'cancelled'])(
    'shows verified overpayment refund status %s after invoice approval',
    (status) => {
      const reply = render(
        { tonPaysV2OverpaymentAmount: 87_051n },
        { state: 'CONFIRMED' },
        {
          ...CARD_FACTS,
          tonPaysV2RefundStatus: status,
        },
      );
      expect(reply.key).toBe(`bot.payment.tonpays_v2_refund_${status}`);
      if (status === 'paid') expect(reply.values?.['amountRial']).toBe('۸۷٬۰۵۱');
      expect(reply.buttons?.flatMap((button) => ('url' in button ? [button.url] : []))).toEqual([]);
    },
  );

  it('does not present an unknown refund as paid even if the invoice settled', () => {
    expect(
      render(
        {},
        { state: 'CONFIRMED' },
        {
          ...CARD_FACTS,
          tonPaysV2RefundStatus: 'unknown',
        },
      ).key,
    ).toBe('bot.payment.gateway_refund_unknown');
  });

  it('keeps the refund status reachable after the principal settles and while the refund is in progress', () => {
    const reply = render(
      { tonPaysV2OverpaymentAmount: 87_051n },
      { state: 'CONFIRMED' },
      {
        ...CARD_FACTS,
        tonPaysV2RefundStatus: 'processing',
      },
    );
    expect(reply.key).toBe('bot.payment.gateway_confirmed');
    expect(reply.wizard?.step).toBe('INVOICE');
    expect(reply.buttons).toEqual(
      expect.arrayContaining([expect.objectContaining({ data: `gc:${PAYMENT_ID}` })]),
    );
  });

  const rejectedFacts: GatewayCardFacts = {
    ...CARD_FACTS,
    providerFacts: {
      need: null,
      remainingAmount: null,
      remainingCardNumber: null,
      remainingCardHolder: null,
      remainingInvoiceId: null,
      remainingReceiptReceived: null,
      refundAmount: null,
      refundPending: null,
      rejectReasons: ['duplicate_receipt', 'other', 'unknown_provider_reason'],
    },
  };

  it('displays the allow-listed Persian rejection reasons projected by the application', () => {
    const rejectReasonsShown = ['این رسید قبلاً استفاده شده است.', 'پرداخت پس از بررسی تأیید نشد.'];
    const reply = render(
      { providerStatus: 'rejected' },
      { state: 'FAILED' },
      {
        ...rejectedFacts,
        rejectReasonsShown,
      },
    );
    expect(reply.key).toBe('bot.payment.gateway_card_rejected');
    expect(
      reply.buttons?.some((button) => 'data' in button && button.data?.startsWith('gc:')),
    ).toBe(true);
    expect(reply.values?.['reasons']).toBe(rejectReasonsShown.join('\n'));
  });

  it('never falls back to provider rejection codes or text without an application projection', () => {
    const reply = render({ providerStatus: 'rejected' }, { state: 'FAILED' }, rejectedFacts);
    expect(reply.key).toBe('bot.payment.gateway_failed');
    expect(reply.values).not.toHaveProperty('reasons');
  });
});

describe('TonPays V2 refund destination confirmation', () => {
  it('requires explicit consent before sending card fields and does not include that phrase in them', () => {
    const card = `${EXAMPLE_CARD}\nنام نمونه`;
    expect(confirmedTonPaysV2RefundCard(card)).toBeNull();
    expect(confirmedTonPaysV2RefundCard(`${card}\nتأیید نمی‌کنم`)).toBeNull();
    expect(confirmedTonPaysV2RefundCard(`${card}\nتأیید می‌کنم\nخط اضافه`)).toBeNull();
    expect(confirmedTonPaysV2RefundCard(`${card}\nتأیید می‌کنم`)).toBe(card);
    expect(confirmedTonPaysV2RefundCard(`${card}\nتایید می کنم`)).toBe(card);
  });
});

it('keeps withdrawal reachable for a lapsed short payment without inviting a new transfer', () => {
  const reply = render(
    {
      providerStatus: 'need_action_less',
      lastInquiryAt: AT,
      finalAmount: 2_509_251n,
      tonPaysV2PaidAmount: 250_000n,
      tonPaysV2RemainingAmount: 2_259_251n,
      tonPaysV2RefundUrl: DOCUMENTED_WEB_LINK,
    },
    { state: 'UNKNOWN', expiresAt: new Date(AT.getTime() - 3600000) },
  );
  expect(reply.buttons).toContainEqual(
    expect.objectContaining({ data: expect.stringContaining('.withdraw') }),
  );
  expect(reply.key).toBe('bot.payment.tonpays_v2_partial_review');
  expect(reply.values).toMatchObject({ paidRial: '۲۵۰٬۰۰۰', remainingRial: '۲٬۲۵۹٬۲۵۱' });
});

describe('TonPays V2 first card and switch policy', () => {
  it.each([true, false, null])(
    'uses explicit permission %s on a verified create before inquiry',
    (permission) => {
      const reply = render({ providerStatus: null, cardChangeShown: permission });
      expect(
        reply.buttons?.some(
          (b) => 'data' in b && b.data === GATEWAY_CARD_CHANGE_CALLBACK_PREFIX + PAYMENT_ID,
        ),
      ).toBe(permission === true);
    },
  );
  const first = {
    provider: 'TONPAYS_V2',
    creationState: 'CREATED',
    cardChangeShown: true,
    cardChangeCooldownUntil: null,
    cardReceivedAt: AT,
    cardChangeExhausted: false,
    cardSeq: 1,
  } as const;
  it('only starts local cooldown after a switch and honours longer provider holds', () => {
    const after = (seconds: number) => new Date(+AT + seconds * 1000);
    expect(decideCardChange(first, null, AT).kind).toBe('AVAILABLE');
    const changed = { ...first, cardSeq: 2 };
    expect(decideCardChange(changed, null, AT)).toEqual({
      kind: 'COOLDOWN',
      retryAfterSeconds: 60,
    });
    expect(decideCardChange(changed, null, after(59))).toEqual({
      kind: 'COOLDOWN',
      retryAfterSeconds: 1,
    });
    expect(decideCardChange(changed, null, after(60)).kind).toBe('AVAILABLE');
    expect(
      decideCardChange({ ...changed, cardChangeCooldownUntil: after(91) }, null, after(60)),
    ).toEqual({ kind: 'COOLDOWN', retryAfterSeconds: 31 });
    expect(decideCardChange({ ...first, provider: 'TONPAYS_TELEGRAM' }, null, AT).kind).toBe(
      'COOLDOWN',
    );
  });
});
