import { describe, expect, it } from 'vitest';
import { PAYMENT_STATE_LABELS, paymentOutcome } from '../../apps/web/src/payment-labels';
import { t } from '../../apps/web/src/i18n/web.fa';

/** One wording of how a payment ended, on the payments page, an order and a customer (R11). */
describe('how a payment ended', () => {
  it('names the reviewer’s decision instead of a failure', () => {
    const credited = paymentOutcome({ state: 'FAILED', receiptDisposition: 'CREDITED_TO_WALLET' });
    const rejected = paymentOutcome({ state: 'FAILED', receiptDisposition: 'REJECTED' });
    const failed = t(PAYMENT_STATE_LABELS.FAILED);
    expect(t(credited.label)).not.toBe(failed);
    expect(t(rejected.label)).not.toBe(failed);
    expect(credited.label).not.toBe(rejected.label);
  });

  it('keeps the state where there is no such decision, or an older server says none', () => {
    expect(paymentOutcome({ state: 'FAILED', receiptDisposition: null }).label).toBe(
      PAYMENT_STATE_LABELS.FAILED,
    );
    expect(paymentOutcome({ state: 'UNKNOWN' }).label).toBe(PAYMENT_STATE_LABELS.UNKNOWN);
    expect(paymentOutcome({ state: 'CONFIRMED', receiptDisposition: 'APPROVED' }).label).toBe(
      PAYMENT_STATE_LABELS.CONFIRMED,
    );
  });
});
