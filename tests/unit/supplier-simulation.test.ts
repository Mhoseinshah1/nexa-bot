import { digitalSupplierSimulationSchema } from '@nexa/contracts';
import { describe, expect, it } from 'vitest';
import { simulatePurchase } from '../../apps/api/src/modules/commerce/digital-fulfillment/application/supplier-simulation';

const terms = {
  tenantId: 'tenant',
  intentId: 'purchase',
  sku: 'demo',
  quantity: 1,
  currency: 'IRT',
  estimatedTotal: 500n,
};
const start = {
  action: 'START',
  scenario: 'SUCCESS',
  manualFallback: true,
  idempotencyKey: 'test-1234',
} as const;

describe('isolated supplier simulator', () => {
  it.each([
    ['SUCCESS', 'DELIVERED'],
    ['TIMEOUT', 'UNKNOWN'],
    ['DELAYED', 'DELIVERY_PENDING'],
    ['REJECTION', 'MANUAL_REVIEW'],
    ['THROTTLED', 'RATE_LIMITED'],
  ] as const)('handles %s without repeating purchase', async (scenario, expected) => {
    expect(await simulatePurchase(terms, null, { ...start, scenario })).toBe(expected);
    expect(await simulatePurchase(terms, expected, start)).toBeNull();
  });
  it('only offers fallback on definitive rejection when configured', async () => {
    expect(
      await simulatePurchase(terms, null, {
        ...start,
        scenario: 'REJECTION',
        manualFallback: false,
      }),
    ).toBe('REJECTED');
    expect(
      await simulatePurchase(terms, 'UNKNOWN', { action: 'CANCEL', idempotencyKey: 'test-1234' }),
    ).toBeNull();
    expect(
      await simulatePurchase(terms, 'DELIVERY_PENDING', {
        action: 'CANCEL',
        idempotencyKey: 'test-1234',
      }),
    ).toBe('CANCELLED');
    expect(
      await simulatePurchase(terms, 'DELIVERY_PENDING', {
        action: 'INQUIRE',
        idempotencyKey: 'test-1234',
      }),
    ).toBe('DELIVERED');
  });
  it('rejects credentials, endpoints, supplied results and unknown fields', () => {
    for (const extra of [
      { url: 'https://example.invalid' },
      { secret: 'fixture' },
      { status: 'DELIVERED' },
    ]) {
      expect(digitalSupplierSimulationSchema.safeParse({ ...start, ...extra }).success).toBe(false);
    }
  });
});
