import { expect, it, vi } from 'vitest';
import type { ActorContext, PaymentId, TenantContext, UserId } from '@nexa/contracts';
import { TonPaysV2CustomerService } from '../../apps/api/src/modules/commerce/miniapp/application/tonpays-v2-customer.service';
import type {
  GatewayInvoiceRecord,
  GatewayProviderFacts,
} from '../../apps/api/src/modules/commerce/payments/application/gateway-invoice-ports';
import type { PaymentRecord } from '../../apps/api/src/modules/commerce/payments/application/ports';

it('keeps the matched Custom Web remainder payable during review after the ordinary checkout deadline', async () => {
  const scope = {
    tenantId: '00000000-0000-4000-8000-000000000001',
    botInstanceId: '00000000-0000-4000-8000-000000000002',
  } as TenantContext;
  const paymentId = '00000000-0000-4000-8000-000000000003' as PaymentId;
  const customerId = '00000000-0000-4000-8000-000000000004' as UserId;
  const actor = {
    type: 'SYSTEM_JOB',
    id: null,
    label: 'tonpays-v2-test',
    surface: 'MINI_APP',
    correlationId: 'tonpays-v2-customer',
  } as ActorContext;
  const payment = {
    id: paymentId,
    customerId,
    state: 'PENDING',
    expiresAt: new Date('2026-01-02T10:00:00Z'),
    providerReviewUntil: new Date('2026-01-03T09:00:00Z'),
    gatewayProvider: 'TONPAYS_V2',
  } as PaymentRecord;
  const cardNumber = '0000000000000000';
  const providerInvoiceId = 'TP-MOCKINVOICE';
  const invoice = {
    provider: 'TONPAYS_V2',
    botInstanceId: scope.botInstanceId,
    creationState: 'CREATED',
    providerStatus: 'need_action_less',
    providerInvoiceId,
    finalAmount: 2_500_000n,
    tonPaysV2PaidAmount: 2_000_000n,
    tonPaysV2RemainingAmount: 500_000n,
    tonPaysV2: {
      accountId: '00000000-0000-4000-8000-000000000005',
      paymentMode: {
        mode: 'custom',
        source: 'web',
        webOrigin: 'https://shop.example',
        returnUrl: null,
      },
    },
    cardNumber,
    cardName: 'Synthetic account',
    tonPaysV2CardBankName: 'Synthetic bank',
    cardChangeCooldownUntil: null,
    cardChangeShown: true,
  } as GatewayInvoiceRecord;
  const facts: GatewayProviderFacts = {
    need: 'LESS',
    remainingAmount: 500_000n,
    remainingCardNumber: cardNumber,
    remainingCardHolder: invoice.cardName,
    remainingInvoiceId: providerInvoiceId,
    remainingReceiptReceived: false,
    refundAmount: null,
    refundPending: null,
    rejectReasons: [],
  };
  const factsFor = vi.fn().mockResolvedValue(facts);
  const now = vi.fn().mockReturnValue(new Date('2026-01-02T11:00:00Z'));
  const service = new TonPaysV2CustomerService({
    payments: { findById: vi.fn().mockResolvedValue(payment) },
    invoices: { findByPayment: vi.fn().mockResolvedValue(invoice) },
    requests: { factsFor },
    customers: { findById: vi.fn() },
    refund: vi.fn().mockResolvedValue(null),
    captures: {
      cancelOffered: vi.fn().mockResolvedValue(true),
      refundCardOffered: vi.fn().mockResolvedValue(false),
      tonPaysV2CardChangeDecision: vi.fn(),
      tonPaysV2ReceiptOffered: vi.fn().mockResolvedValue(true),
      requestCancel: vi.fn(),
      requestCardChange: vi.fn(),
      requestRefund: vi.fn(),
      openReceiptCapture: vi.fn(),
      receivePhoto: vi.fn(),
    },
    uploader: {} as ConstructorParameters<typeof TonPaysV2CustomerService>[0]['uploader'],
    idempotency: {} as ConstructorParameters<typeof TonPaysV2CustomerService>[0]['idempotency'],
    clock: { now },
  });
  const input = { botInstanceId: scope.botInstanceId, paymentId, customerId };
  expect(await service.view(scope, actor, input)).toMatchObject({
    kind: 'CUSTOM_WEB',
    destination: { cardNumber },
    remainingAmountRial: '500000',
    actions: { canCancel: false, canChangeCard: false, canSubmitReceipt: true },
  });
  factsFor.mockResolvedValueOnce({ ...facts, remainingInvoiceId: 'TP-OTHER' });
  expect(await service.view(scope, actor, input)).toMatchObject({ destination: null });
  now.mockReturnValue(payment.providerReviewUntil);
  expect(await service.view(scope, actor, input)).toMatchObject({ destination: null });
});
