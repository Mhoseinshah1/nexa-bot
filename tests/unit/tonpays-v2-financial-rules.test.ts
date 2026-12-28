import { money } from '@nexa/contracts';
import { describe, expect, it } from 'vitest';
import {
  parseTonPaysV2RefundDestination,
  tonPaysV2AmountOf,
  tonPaysV2InvoiceBreakdown,
  tonPaysV2InvoiceVerdict,
  tonPaysV2ReceiptAvailable,
  tonPaysV2ReceiptDeadline,
  type TonPaysV2InvoiceIdentity,
  type TonPaysV2InvoiceObservation,
} from '../../apps/api/src/modules/commerce/payments/domain/tonpays-v2.js';

const expected: TonPaysV2InvoiceIdentity = {
  invoiceId: 'TP-EXAMPLE',
  orderId: 'NX123456789012345678',
  payer: '1234567890',
  requestAmount: 2_500_000n,
  finalAmount: 2_509_250n,
};

const approved: TonPaysV2InvoiceObservation = {
  invoiceId: 'TP-EXAMPLE',
  orderId: expected.orderId,
  payer: expected.payer,
  currency: 'IRR',
  status: 'approved',
  requestAmount: expected.requestAmount,
  finalAmount: 2_509_250n,
  paidAmount: 2_509_250n,
  remainingAmount: 0n,
  payerFeeAmount: 0n,
  merchantFeeAmount: null,
};

describe('TonPays V2 evidence and amounts', () => {
  it('WWN3DG7P: a bound other rejection closes with historical rial, never credits', () => {
    const identity = {
      ...expected,
      invoiceId: 'TP-JVV56ZTJKF',
      orderId: 'NX1f6da9744fa6abf950',
      requestAmount: 500000n,
      finalAmount: 551560n,
    };
    const rejected = {
      ...approved,
      ...identity,
      status: 'rejected',
      rejectionCode: 'other',
      paidAmount: 55156n,
      remainingAmount: 496404n,
      refundUrl: null,
    } as const;
    expect(tonPaysV2InvoiceVerdict(identity, rejected, null)).toBe('UNSUCCESSFUL');
    expect(tonPaysV2InvoiceVerdict(identity, rejected, approved)).toBe('MISMATCH');
    for (const change of [
      { remainingAmount: 496405n },
      { payer: '42' },
      { invoiceId: 'TP-WRONG' },
      { orderId: 'NX-other' },
      { requestAmount: 500001n },
    ]) {
      expect(tonPaysV2InvoiceVerdict(identity, { ...rejected, ...change }, null)).toBe('MISMATCH');
    }
  });

  it('converts whole Toman to rial and preserves exact rial input', () => {
    const policy = { policy: 'SAME_UNIT' } as const;
    expect(tonPaysV2AmountOf(money(250_925n, 'IRT'), policy)).toBe(2_509_250n);
    expect(tonPaysV2AmountOf(money(2_509_251n, 'IRR'), policy)).toBe(2_509_251n);
    expect(tonPaysV2AmountOf(money(100_000n, 'IRR'), policy)).toBe(100_000n);
    expect(tonPaysV2AmountOf(money(100_000_000n, 'IRR'), policy)).toBe(100_000_000n);
    expect(tonPaysV2AmountOf(money(99_999n, 'IRR'), policy)).toBeNull();
    expect(tonPaysV2AmountOf(money(100_000_001n, 'IRR'), policy)).toBeNull();
    expect(tonPaysV2AmountOf(money(500_000n, 'USD'), policy)).toBeNull();
  });

  it('requires a frozen amount, a matched authenticated inquiry and signed approved evidence', () => {
    expect(tonPaysV2InvoiceVerdict(expected, approved, null)).toBe('OPEN');
    expect(tonPaysV2InvoiceVerdict({ ...expected, invoiceId: null }, approved, approved)).toBe(
      'OPEN',
    );
    expect(tonPaysV2InvoiceVerdict(expected, approved, approved)).toBe('APPROVED');
  });

  it.each([
    { payer: '9999999999' },
    { orderId: 'NX000000000000000000' },
    { invoiceId: 'TP-OTHER' },
    { currency: 'IRT' },
    { requestAmount: 2_500_001n },
    { paidAmount: 2_509_249n, remainingAmount: 1n },
    { finalAmount: 2_509_251n, remainingAmount: 1n },
    { remainingAmount: 1n },
  ])('refuses mismatched approval fields %o', (changes) => {
    expect(tonPaysV2InvoiceVerdict(expected, { ...approved, ...changes }, approved)).toBe(
      'MISMATCH',
    );
    expect(tonPaysV2InvoiceVerdict(expected, approved, { ...approved, ...changes })).toBe(
      'MISMATCH',
    );
  });

  it('keeps processing, expiry and partial collection open for later evidence', () => {
    const partial = { ...approved, paidAmount: 2_000_000n, remainingAmount: 509_250n };
    expect(
      tonPaysV2InvoiceVerdict(expected, { ...partial, status: 'need_action_less' }, null),
    ).toBe('OPEN');
    expect(tonPaysV2InvoiceVerdict(expected, { ...partial, status: 'expired' }, null)).toBe('OPEN');
    expect(tonPaysV2InvoiceVerdict(expected, { ...partial, status: 'processing' }, null)).toBe(
      'OPEN',
    );
  });

  it('holds a terminal refusal when it contradicts signed evidence or reported funds', () => {
    expect(tonPaysV2InvoiceVerdict(expected, { ...approved, status: 'cancelled' }, null)).toBe(
      'MISMATCH',
    );
    expect(
      tonPaysV2InvoiceVerdict(
        expected,
        {
          ...approved,
          status: 'rejected',
          paidAmount: 0n,
          remainingAmount: approved.finalAmount,
        },
        approved,
      ),
    ).toBe('MISMATCH');
  });

  it('keeps the unique amount adjustment, fees and overpayment separate', () => {
    const extra = {
      ...approved,
      paidAmount: 3_009_250n,
      remainingAmount: -500_000n,
      payerFeeAmount: 2_000n,
      merchantFeeAmount: 375_000n,
    };
    expect(tonPaysV2InvoiceBreakdown(extra)).toEqual({
      uniqueAmountAdjustment: 7_250n,
      overpaymentAmount: 500_000n,
    });
    expect(tonPaysV2InvoiceVerdict(expected, { ...extra, status: 'need_action_more' }, null)).toBe(
      'OPEN',
    );
    expect(tonPaysV2InvoiceVerdict(expected, extra, extra)).toBe('APPROVED');
  });
});

describe('TonPays V2 receipt and destination boundaries', () => {
  it('accepts supplemental and expired receipts but holds unresolved submissions and caps acceptance at three', () => {
    expect(tonPaysV2ReceiptAvailable('processing', [], null)).toBe(true);
    expect(tonPaysV2ReceiptAvailable('expired', [], null)).toBe(true);
    expect(tonPaysV2ReceiptAvailable('need_action_less', [], null)).toBe(true);
    for (const status of ['need_action_more', 'approved', 'rejected', 'cancelled']) {
      expect(tonPaysV2ReceiptAvailable(status, [], null)).toBe(false);
    }
    expect(
      tonPaysV2ReceiptAvailable('pending', [{ state: 'UNKNOWN', inquiryResolvedAt: null }], null),
    ).toBe(false);
    const accepted = { state: 'ACCEPTED', inquiryResolvedAt: null };
    expect(tonPaysV2ReceiptAvailable('need_action_less', [accepted, accepted], null)).toBe(true);
    expect(
      tonPaysV2ReceiptAvailable('need_action_less', [accepted, accepted, accepted], null),
    ).toBe(false);
    // The provider takes no receipt before the payer has verified, whatever the status is.
    const verification = (status: 'pending' | 'verified' | 'blocked') =>
      ({ status }) as Parameters<typeof tonPaysV2ReceiptAvailable>[2];
    expect(tonPaysV2ReceiptAvailable('processing', [], verification('pending'))).toBe(false);
    expect(tonPaysV2ReceiptAvailable('processing', [], verification('blocked'))).toBe(false);
    expect(tonPaysV2ReceiptAvailable('processing', [], verification('verified'))).toBe(true);
  });

  it('bounds local expired receipt availability without reopening the payment', () => {
    const expiresAt = new Date('2026-12-20T14:00:00Z');
    const payment = { state: 'PENDING', expiresAt, providerReviewUntil: null };
    expect(tonPaysV2ReceiptDeadline(payment, 60_000)).toEqual(expiresAt);
    expect(tonPaysV2ReceiptDeadline({ ...payment, state: 'EXPIRED' }, 60_000)).toEqual(
      new Date('2026-12-20T14:01:00Z'),
    );
    expect(tonPaysV2ReceiptDeadline({ ...payment, state: 'EXPIRED' }, 0)).toBeNull();
    expect(tonPaysV2ReceiptDeadline({ ...payment, state: 'CANCELLED' }, 60_000)).toBeNull();
  });

  it('normalizes a 16-digit destination and rejects malformed or oversized holder data', () => {
    expect(parseTonPaysV2RefundDestination('۰۰۰۰-۰۰۰۰-۰۰۰۰-۰۰۰۰\nنام آزمایشی')).toEqual({
      cardNumber: '0000000000000000',
      cardHolder: 'نام آزمایشی',
    });
    expect(parseTonPaysV2RefundDestination('1234\nنام آزمایشی')).toBeNull();
    expect(parseTonPaysV2RefundDestination(`0000000000000000\n${'X'.repeat(256)}`)).toBeNull();
    expect(parseTonPaysV2RefundDestination('0000000000000000\nA\u0000B')).toBeNull();
  });
});
