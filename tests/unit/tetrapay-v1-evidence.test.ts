import { describe, expect, it } from 'vitest';
import { money } from '@nexa/contracts';
import {
  tetraPayEvidence,
  tetraPayPartialWalletCredit,
  tetraPayWebhook,
} from '../../apps/api/src/modules/commerce/payments/domain/tetrapay-provider-data';
import { TetraPayAdapter } from '../../apps/api/src/modules/commerce/payments/infrastructure/tetrapay-adapter';

const partial = {
  token: 'test-token',
  order_id: 'partial-test',
  status: 'paid',
  amount: '105000',
  payable_amount: '105500',
  received_amount: '53000',
  net_amount: '52250',
  fee_total: '750',
  fee_payer: '500',
  fee_merchant: '250',
  paid_at: '2026-11-27T03:00:00Z',
  method: 'card',
  partial: true,
};

describe('TetraPay v1 evidence', () => {
  it('credits a whole-Toman partial using the original half-up fee rate and actual payer share', () => {
    const evidence = tetraPayEvidence(partial)!;
    expect(evidence.figures?.feeMerchantRial).toBe('250');
    // 53,000 rial less the 500 rial payer fee = 5,250 toman. The Nexa 5% fee
    // consumes 250 toman. The merchant's gateway fee does not come out of the wallet.
    expect(tetraPayPartialWalletCredit(evidence, money(10_000n, 'IRT'), 500)).toEqual(
      money(5_000n, 'IRT'),
    );
  });

  it('cannot credit a fraction of a toman, or credit at a gross figure the fee table cannot produce', () => {
    const fractional = tetraPayEvidence({
      ...partial,
      received_amount: '53001',
      net_amount: '52251',
    })!;
    expect(tetraPayPartialWalletCredit(fractional, money(10_000n, 'IRT'), 500)).toBeNull();
    const feeGap = tetraPayEvidence({ ...partial, received_amount: '53100', net_amount: '52350' })!;
    expect(tetraPayPartialWalletCredit(feeGap, money(10_000n, 'IRT'), 500)).toBeNull();
  });

  it.each([
    { net_amount: '52251' },
    { fee_total: '749' },
    { received_amount: '53000.10' },
    { payable_amount: '53000' },
  ])('rejects inconsistent partial settlement figures %j', (overrides) => {
    const evidence = tetraPayEvidence({ ...partial, ...overrides })!;
    expect(evidence.figures).toBeNull();
    expect(tetraPayPartialWalletCredit(evidence, money(10_000n, 'IRT'), 500)).toBeNull();
  });

  it('will not turn an accepted part of a Production order into a full approval', async () => {
    const adapter = new TetraPayAdapter({
      fetch: async () => new Response(JSON.stringify(partial), { status: 200 }),
    });
    const input = {
      providerOrderId: partial.order_id,
      sentAmount: 105_000n,
      hintedPaymentId: null,
    };
    expect(await adapter.inquire('test', partial.token, input)).toMatchObject({
      kind: 'OBSERVED',
      verdict: 'MISMATCH',
      paid: false,
      mismatchReason: 'TETRAPAY_PARTIAL_REQUIRES_RECONCILIATION',
    });
    expect(
      await adapter.inquire('test', partial.token, {
        ...input,
        tetraPayWallet: { amount: money(10_000n, 'IRT'), basisPoints: 500 },
      }),
    ).toMatchObject({ kind: 'OBSERVED', verdict: 'APPROVED', paid: true });
  });

  it('keeps event identity and body/header environment bound on both endpoints', () => {
    const event = 'payment.underpaid';
    const eventId = 'underpaid-1';
    const headers = { event, eventId, sandbox: 'true' };
    const body = { ...partial, status: 'pending', event, event_id: eventId, sandbox: true };
    expect(tetraPayWebhook(body, headers, 'SANDBOX')).toMatchObject({ eventId, status: 'pending' });
    expect(tetraPayWebhook(body, headers, 'PRODUCTION')).toBeNull();
    expect(tetraPayWebhook({ ...body, sandbox: 'true' }, headers, 'SANDBOX')).toBeNull();
    expect(tetraPayWebhook(body, { ...headers, eventId: 'rewritten' }, 'SANDBOX')).toBeNull();
    expect(tetraPayWebhook(body, { ...headers, event: 'payment.paid' }, 'SANDBOX')).toBeNull();
  });
});
