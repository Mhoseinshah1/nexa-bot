import type { PaymentId, ScopeContext } from '@nexa/contracts';
import { describe, expect, it, vi } from 'vitest';
import { FixedClock } from '../../apps/api/src/infrastructure/clock';
import type { TransactionScope } from '../../apps/api/src/infrastructure/persistence/unit-of-work';
import type { GatewayInvoiceRecord } from '../../apps/api/src/modules/commerce/payments/application/gateway-invoice-ports';
import { TonPaysV2RefundReconciliation } from '../../apps/api/src/modules/commerce/payments/application/tonpays-v2-refund-reconciliation';
import type { TonPaysV2RefundLookup } from '../../apps/api/src/modules/commerce/payments/application/tonpays-v2-refund.ports';
import { TonPaysV2Error } from '../../apps/api/src/modules/commerce/payments/infrastructure/tonpays-v2-client';
import { readTonPaysV2Refund } from '../../apps/api/src/modules/commerce/payments/infrastructure/tonpays-v2-refund-reader';

const start = new Date('2026-12-12T11:11:07.552Z');
const scope = { tenantId: 'aa000000-0000-4000-8000-000000000001' as never, botInstanceId: null };
const accountId = 'bb000000-0000-4000-8000-000000000001';
const paymentId = 'cc000000-0000-4000-8000-000000000001' as PaymentId;
const invoiceId = 'TP-3SSCGYT3XR';
const paymentMode = { mode: 'custom', source: 'telegram', returnUrl: null } as const;
const invoice = {
  paymentId,
  provider: 'TONPAYS_V2',
  providerInvoiceId: invoiceId,
  providerStatus: 'need_action_more',
  providerUnit: 'IRR',
  tonPaysV2: { accountId, paymentMode },
  tonPaysV2OverpaymentAmount: 500000n,
} as GatewayInvoiceRecord;

const claim = {
  paymentId,
  providerAccountId: accountId,
  invoiceId,
  paymentMode,
  amount: 500000n,
  currency: 'IRR',
  attempts: 1,
  leaseUntil: new Date(start.getTime() + 60_000),
} as const;

function fixture() {
  const tx: TransactionScope = { scope, tx: {} as TransactionScope['tx'] };
  const clock = new FixedClock(start);
  const schedule = vi.fn(async () => true);
  const bindRegistered = vi.fn(async () => true);
  const complete = vi.fn(async () => true);
  const active = vi.fn(async () => true);
  const lookup = vi.fn(async (): Promise<TonPaysV2RefundLookup> => {
    clock.advanceMs(5_000);
    return { kind: 'UNKNOWN', reason: 'NOT_FOUND' };
  });
  const lane = new TonPaysV2RefundReconciliation({
    clock,
    uow: {
      run<T>(_scope: ScopeContext, action: (transaction: TransactionScope) => Promise<T>) {
        return action(tx);
      },
      runNested: vi.fn(),
      runSnapshot: vi.fn(),
    },
    scopeActivity: { scopeIsActive: active },
    lookup,
    logger: { warn: vi.fn() },
    refunds: {
      schedule,
      bindRegistered,
      complete,
      claimDue: vi.fn(async () => [claim]),
      find: vi.fn(),
    },
  });
  return { lane, schedule, bindRegistered, complete, lookup, active, tx };
}

describe('TonPays V2 overpayment reconciliation', () => {
  it('schedules a frozen V2 IRR overpayment and binds registration without finalizing anything', async () => {
    const { lane, schedule, bindRegistered, complete, tx } = fixture();
    expect(await lane.schedule(scope, { ...invoice, tonPaysV2OverpaymentAmount: 0n }, tx)).toBe(
      false,
    );
    expect(await lane.schedule(scope, { ...invoice, provider: 'TONPAYS_TELEGRAM' }, tx)).toBe(
      false,
    );
    expect(await lane.schedule(scope, { ...invoice, providerStatus: 'approved' }, tx)).toBe(false);
    expect(await lane.schedule(scope, invoice, tx)).toBe(true);
    expect(schedule).toHaveBeenCalledExactlyOnceWith(
      scope,
      {
        paymentId,
        providerAccountId: accountId,
        invoiceId,
        paymentMode,
        amount: 500000n,
        currency: 'IRR',
      },
      start,
      new Date(start.getTime() + 60_000),
      tx,
    );
    expect(await lane.bindRegistered(scope, paymentId, 4817203396n, tx)).toBe(true);
    expect(bindRegistered).toHaveBeenCalledExactlyOnceWith(scope, paymentId, 4817203396n, tx);
    expect(complete).not.toHaveBeenCalled();
  });

  it('tracks only a final short-payment return using the received rial', async () => {
    const { lane, schedule, tx } = fixture();
    const short = { ...invoice, providerStatus: 'need_action_less', tonPaysV2PaidAmount: 57321n };
    expect(await lane.schedule(scope, short, tx, 'underpaid')).toBe(false);
    const rejected = { ...short, providerStatus: 'rejected' };
    expect(await lane.schedule(scope, rejected, tx)).toBe(false);
    expect(await lane.schedule(scope, rejected, tx, 'underpaid')).toBe(true);
    expect(schedule).toHaveBeenCalledExactlyOnceWith(
      scope,
      expect.objectContaining({ paymentId, invoiceId, amount: 57321n, currency: 'IRR' }),
      start,
      new Date(start.getTime() + 60_000),
      tx,
    );
  });

  it('saves an unknown read from response time, retaining a bounded next GET', async () => {
    const { lane, lookup, complete, tx } = fixture();
    await lane.runOnce(scope);
    expect(lookup).toHaveBeenCalledExactlyOnceWith(scope, claim);
    expect(complete).toHaveBeenCalledExactlyOnceWith(
      scope,
      claim,
      { kind: 'UNKNOWN', reason: 'NOT_FOUND' },
      {
        at: new Date(start.getTime() + 5_000),
        nextInquiryAt: new Date(start.getTime() + 125_000),
      },
      tx,
    );
  });

  it('projects only authenticated refund facts and keeps 404 unknown', async () => {
    const getRefund = vi.fn(async () => ({
      public_id: 4817203396,
      invoice_id: invoiceId,
      amount: 500000,
      status: 'paid' as const,
      updated_at: '2026-12-12T14:41:07.552310+03:30',
      created_at: '2026-12-12T14:30:23.803883+03:30',
      cancelled_at: null,
      web_refund_url: null,
      card_number: '0000000000000000',
      card_name: 'Synthetic Cardholder',
      receipts: [{ private_reference: 'fixture-only' }],
    }));
    expect(await readTonPaysV2Refund({ getRefund }, invoiceId, paymentMode)).toEqual({
      kind: 'OBSERVED',
      invoiceId,
      amount: 500000n,
      publicId: 4817203396n,
      status: 'paid',
      updatedAt: '2026-12-12T14:41:07.552310+03:30',
      destinationRegistered: true,
    });
    expect(getRefund).toHaveBeenCalledExactlyOnceWith(invoiceId, 'telegram');
    getRefund.mockRejectedValueOnce(new TonPaysV2Error('not_found', 404, false));
    expect(await readTonPaysV2Refund({ getRefund }, invoiceId, paymentMode)).toEqual({
      kind: 'UNKNOWN',
      reason: 'NOT_FOUND',
    });
  });
});
