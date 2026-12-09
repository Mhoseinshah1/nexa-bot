import { describe, expect, it } from 'vitest';
import { readPaymentDispatchProof } from '../../apps/api/src/modules/control/support-ai/domain/payment-dispatch-proof';

const customerId = '00000000-0000-0000-0000-000000000001';
const paymentId = '00000000-0000-0000-0000-000000000002';

describe('local payment dispatch proof compatibility', () => {
  it('recognizes a previous-release null and accepts a bounded exact current proof', () => {
    expect(readPaymentDispatchProof(null, true)).toEqual({ kind: 'LEGACY' });
    const proof = { version: 1, kind: 'REFUND_STATUS', customerId, paymentId };
    expect(readPaymentDispatchProof(proof, false)).toEqual({ kind: 'PRESENT', proof });
    const choice = { ...proof, choiceDerived: true };
    expect(readPaymentDispatchProof(choice, false)).toEqual({ kind: 'PRESENT', proof: choice });
  });

  it('declines any unexpected version or sensitive body and arbitrary address fields', () => {
    const proof = { version: 1, kind: 'PAYMENT_STATUS', customerId, paymentId };
    const invalid = [
      undefined,
      null,
      JSON.stringify(proof),
      { ...proof, version: 2 },
      { ...proof, kind: 'PAYMENT_SERVICE' },
      { ...proof, paymentId: 'customer-provided-order-reference' },
      { ...proof, body: 'synthetic private financial details' },
      { ...proof, paymentLink: 'https://example.invalid/subscription' },
      { ...proof, amount: '1000' },
      { ...proof, choiceDerived: false },
      { ...proof, choiceDerived: 'customer input' },
    ];
    for (const value of invalid) {
      expect(readPaymentDispatchProof(value, false)).toEqual({ kind: 'INVALID' });
    }
  });
});
