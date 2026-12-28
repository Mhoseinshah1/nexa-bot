import type { PaymentId, TenantContext, TenantId, UnitOfWork } from '@nexa/contracts';
import { describe, expect, it, vi } from 'vitest';
import type { TransactionScope } from '../../apps/api/src/infrastructure/persistence/unit-of-work';
import type {
  GatewayInvoiceRecord,
  GatewayInvoiceRepository,
} from '../../apps/api/src/modules/commerce/payments/application/gateway-invoice-ports';
import type {
  TonPaysV2CallbackClaim,
  TonPaysV2CallbackInbox,
} from '../../apps/api/src/modules/commerce/payments/application/tonpays-v2-callback.ports';
import { TonPaysV2CallbackWorker } from '../../apps/api/src/modules/commerce/payments/application/tonpays-v2-callback-worker';

const AT = new Date('2026-12-20T14:00:00Z');
const SCOPE: TenantContext = { tenantId: 'tenant-a' as TenantId, botInstanceId: null };
const PAYMENT = 'payment-a' as PaymentId;
const CLAIM: TonPaysV2CallbackClaim = {
  id: 'claim-a',
  attempts: 1,
  leaseUntil: new Date(AT.getTime() + 60_000),
  event: 'invoice.processing',
  deliveryId: 'delivery-a',
  providerAccountId: 'account-a',
  invoiceId: 'TP-EXAMPLE',
  orderId: 'order-a',
  payer: 'payer-a',
  currency: 'IRR',
  requestAmount: 100_000n,
  finalAmount: 100_131n,
  paidAmount: 0n,
  payerFeeAmount: 0n,
  merchantFeeAmount: 500n,
  providerCreatedAt: AT.toISOString(),
  providerUpdatedAt: AT.toISOString(),
  receivedAt: AT,
};

function invoice(overrides: Partial<GatewayInvoiceRecord> = {}): GatewayInvoiceRecord {
  return {
    paymentId: PAYMENT,
    provider: 'TONPAYS_V2',
    tonPaysV2: {
      accountId: CLAIM.providerAccountId,
      paymentMode: { mode: 'hosted', returnUrl: null },
    },
    providerOrderId: CLAIM.orderId,
    providerUserId: CLAIM.payer,
    providerInvoiceId: CLAIM.invoiceId,
    hintedInvoiceId: null,
    providerUnit: 'IRR',
    sentAmount: CLAIM.requestAmount,
    finalAmount: CLAIM.finalAmount,
    creationState: 'CREATED',
    creationSentAt: AT,
    outcome: null,
    webhookStatusHint: 'approved',
    lastWebhookDeliveryId: 'old-delivery',
    ...overrides,
  } as GatewayInvoiceRecord;
}

function fixture(claims: readonly TonPaysV2CallbackClaim[] = [CLAIM]) {
  const transactions: TransactionScope[] = [];
  const uow: Pick<UnitOfWork<TransactionScope>, 'run'> = {
    run: async (_scope, work) => {
      const tx = {} as TransactionScope;
      transactions.push(tx);
      return work(tx);
    },
  };
  const inbox = {
    claimDue: vi.fn<TonPaysV2CallbackInbox['claimDue']>().mockResolvedValue(claims),
    complete: vi.fn<TonPaysV2CallbackInbox['complete']>().mockResolvedValue(true),
  };
  const invoices = {
    lockByProviderOrderId: vi
      .fn<GatewayInvoiceRepository['lockByProviderOrderId']>()
      .mockResolvedValue(invoice()),
    recordWebhook: vi.fn<GatewayInvoiceRepository['recordWebhook']>().mockResolvedValue(true),
  };
  const scopeActivity = { scopeIsActive: vi.fn().mockResolvedValue(true) };
  const worker = new TonPaysV2CallbackWorker({
    clock: { now: () => AT },
    uow,
    scopeActivity,
    inbox,
    invoices,
    logger: { warn: vi.fn() },
  });
  return { worker, transactions, inbox, invoices, scopeActivity };
}

describe('TonPays V2 callback worker', () => {
  it('fences the inbox and schedules inquiry in one transaction without overwriting status or money', async () => {
    const { worker, transactions, inbox, invoices } = fixture();
    await worker.runOnce(SCOPE);
    expect(inbox.claimDue).toHaveBeenCalledWith(
      SCOPE,
      { at: AT, leaseUntil: CLAIM.leaseUntil, limit: 10 },
      transactions[0],
    );
    expect(invoices.lockByProviderOrderId).toHaveBeenCalledWith(
      SCOPE,
      'TONPAYS_V2',
      CLAIM.orderId,
      transactions[1],
    );
    expect(inbox.complete).toHaveBeenCalledWith(
      SCOPE,
      CLAIM,
      { kind: 'SCHEDULED', at: AT },
      transactions[1],
    );
    expect(invoices.recordWebhook).toHaveBeenCalledWith(
      SCOPE,
      PAYMENT,
      {
        status: 'approved',
        deliveryId: CLAIM.deliveryId,
        creditAmount: null,
        hintedInvoiceId: null,
        inquireAt: AT,
      },
      AT,
      transactions[1],
    );
    expect(inbox.complete.mock.invocationCallOrder[0]).toBeLessThan(
      invoices.recordWebhook.mock.invocationCallOrder[0]!,
    );
  });

  it('keeps an invoice ID as a hint only if the unknown attempt was sent', async () => {
    const { worker, inbox, invoices } = fixture();
    invoices.lockByProviderOrderId.mockResolvedValueOnce(
      invoice({
        creationState: 'CREATING',
        creationSentAt: null,
        providerInvoiceId: null,
        finalAmount: null,
      }),
    );
    await worker.runOnce(SCOPE);
    expect(inbox.complete).toHaveBeenLastCalledWith(
      SCOPE,
      CLAIM,
      {
        kind: 'RETRY',
        at: AT,
        nextAttemptAt: new Date(AT.getTime() + 5_000),
      },
      expect.anything(),
    );
    expect(invoices.recordWebhook).not.toHaveBeenCalled();

    invoices.lockByProviderOrderId.mockResolvedValueOnce(
      invoice({
        creationState: 'CREATE_UNKNOWN',
        providerInvoiceId: null,
        finalAmount: null,
      }),
    );
    await worker.runOnce(SCOPE);
    expect(invoices.recordWebhook).toHaveBeenCalledWith(
      SCOPE,
      PAYMENT,
      expect.objectContaining({
        hintedInvoiceId: CLAIM.invoiceId,
      }),
      AT,
      expect.anything(),
    );
  });

  it.each<Partial<TonPaysV2CallbackClaim>>([
    { providerAccountId: 'different-account' },
    { payer: 'different-payer' },
    { requestAmount: 101_000n },
    { finalAmount: 100_132n },
    { invoiceId: 'TP-OTHER' },
    { orderId: 'different-order' },
  ])('moves mismatched evidence to review %o', async (override) => {
    const evidence = { ...CLAIM, ...override };
    const { worker, inbox, invoices } = fixture([evidence]);
    await worker.runOnce(SCOPE);
    expect(inbox.complete).toHaveBeenCalledWith(
      SCOPE,
      evidence,
      {
        kind: 'REVIEW',
        at: AT,
        reason: 'IDENTITY_MISMATCH',
      },
      expect.anything(),
    );
    expect(invoices.recordWebhook).not.toHaveBeenCalled();
  });

  it('does not requeue completed or already hinted invoices or advance a lost lease', async () => {
    const { worker, inbox, invoices } = fixture();
    inbox.complete.mockResolvedValueOnce(false);
    await worker.runOnce(SCOPE);
    expect(invoices.recordWebhook).not.toHaveBeenCalled();
    invoices.lockByProviderOrderId
      .mockResolvedValueOnce(invoice({ lastWebhookDeliveryId: CLAIM.deliveryId }))
      .mockResolvedValueOnce(invoice({ outcome: 'SETTLED' }));
    await worker.runOnce(SCOPE);
    await worker.runOnce(SCOPE);
    expect(invoices.recordWebhook).not.toHaveBeenCalled();
  });

  it('keeps delayed processing from reopening a final rejection', async () => {
    const { worker, invoices } = fixture([CLAIM]);
    invoices.lockByProviderOrderId.mockResolvedValueOnce(
      invoice({ outcome: 'UNSUCCESSFUL', providerStatus: 'rejected' }),
    );
    await worker.runOnce(SCOPE);
    expect(invoices.recordWebhook).not.toHaveBeenCalled();
  });

  it('requests a fresh read when processing resumes after a terminal refusal', async () => {
    const { worker, invoices } = fixture([CLAIM]);
    invoices.lockByProviderOrderId.mockResolvedValueOnce(invoice({ outcome: 'UNSUCCESSFUL' }));
    await worker.runOnce(SCOPE);
    expect(invoices.recordWebhook).toHaveBeenCalledTimes(1);
  });

  it('does not claim work for an inactive tenant', async () => {
    const { worker, inbox, scopeActivity } = fixture();
    scopeActivity.scopeIsActive.mockResolvedValue(false);
    await worker.runOnce(SCOPE);
    expect(inbox.claimDue).not.toHaveBeenCalled();
  });

  it('stops retrying at the bound and defers scheduling failures to a fresh transaction', async () => {
    const exhausted = { ...CLAIM, id: 'claim-exhausted', attempts: 6 };
    const { worker, transactions, inbox, invoices } = fixture([CLAIM, exhausted]);
    invoices.lockByProviderOrderId.mockResolvedValueOnce(invoice()).mockResolvedValueOnce(null);
    invoices.recordWebhook.mockResolvedValueOnce(false);
    await worker.runOnce(SCOPE);
    expect(inbox.complete).toHaveBeenNthCalledWith(
      2,
      SCOPE,
      CLAIM,
      {
        kind: 'RETRY',
        at: AT,
        nextAttemptAt: new Date(AT.getTime() + 5_000),
      },
      transactions[2],
    );
    expect(inbox.complete).toHaveBeenNthCalledWith(
      3,
      SCOPE,
      exhausted,
      {
        kind: 'REVIEW',
        at: AT,
        reason: 'ATTEMPT_NOT_FOUND',
      },
      transactions[3],
    );
  });
});
