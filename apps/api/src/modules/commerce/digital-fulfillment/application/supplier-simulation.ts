import type { DigitalSupplierSimulation, SupplierSimulationState } from '@nexa/contracts';

export interface PurchaseTerms {
  readonly tenantId: string;
  readonly intentId: string;
  readonly sku: string;
  readonly quantity: number;
  readonly currency: string;
  readonly estimatedTotal: bigint;
}

interface SupplierEvidence {
  readonly intentId: string;
  readonly reference: string;
  readonly state: SupplierSimulationState;
  readonly chargedMinor: bigint | null;
  readonly currency: string;
}

export type SupplierFailure =
  | { kind: 'RATE_LIMITED'; retryAfterSeconds: number }
  | { kind: 'REJECTED' | 'AMBIGUOUS' | 'AUTHORIZATION' | 'UNAVAILABLE' };

// Future network adapters must execute outside a transaction, after a durable
// send fence. Only opaque handles may cross the credential and delivery ports.
export interface SupplierAdapter {
  authenticate?(credentialHandle: string): Promise<void>;
  health?(): Promise<boolean>;
  catalog?(): Promise<readonly string[]>;
  quote?(terms: PurchaseTerms): Promise<{ totalMinor: bigint; currency: string; stock: number }>;
  funds?(currency: string): Promise<bigint>;
  purchase(terms: PurchaseTerms): Promise<SupplierEvidence>;
  inquire(terms: PurchaseTerms): Promise<SupplierEvidence>;
  delivery?(terms: PurchaseTerms): Promise<{ sealedHandle: string } | null>;
  cancel?(terms: PurchaseTerms): Promise<SupplierEvidence>;
  refund?(terms: PurchaseTerms): Promise<SupplierEvidence>;
  classify(error: unknown): SupplierFailure;
}

type Start = Extract<DigitalSupplierSimulation, { action: 'START' }>;
export function mockSupplier(terms: PurchaseTerms, scenario: Start['scenario']): SupplierAdapter {
  const evidence = (state: SupplierSimulationState): SupplierEvidence => ({
    intentId: terms.intentId,
    reference: 'mock-' + terms.intentId,
    currency: terms.currency,
    state,
    chargedMinor:
      state === 'UNKNOWN'
        ? null
        : state === 'DELIVERED' || state === 'DELIVERY_PENDING'
          ? terms.estimatedTotal
          : 0n,
  });
  return {
    health: async () => true,
    catalog: async () => [terms.sku],
    quote: async () => ({
      totalMinor: terms.estimatedTotal,
      currency: terms.currency,
      stock: terms.quantity,
    }),
    funds: async () => terms.estimatedTotal,
    async purchase() {
      if (scenario === 'TIMEOUT') throw new Error('AMBIGUOUS');
      if (scenario === 'THROTTLED') throw new Error('RATE_LIMITED');
      return evidence(
        scenario === 'REJECTION'
          ? 'REJECTED'
          : scenario === 'DELAYED'
            ? 'DELIVERY_PENDING'
            : 'DELIVERED',
      );
    },
    inquire: async () => evidence('DELIVERED'),
    delivery: async () => ({ sealedHandle: 'mock-delivery-' + terms.intentId }),
    cancel: async () => evidence('CANCELLED'),
    refund: async () => evidence('REFUNDED'),
    classify: (error) =>
      error instanceof Error && error.message === 'RATE_LIMITED'
        ? { kind: 'RATE_LIMITED', retryAfterSeconds: 30 }
        : { kind: 'AMBIGUOUS' },
  };
}

// Pure in-process simulation. Never inject a remote adapter in this transaction.
export async function simulatePurchase(
  terms: PurchaseTerms,
  current: SupplierSimulationState | null,
  command: DigitalSupplierSimulation,
): Promise<SupplierSimulationState | null> {
  const adapter = mockSupplier(terms, command.action === 'START' ? command.scenario : 'SUCCESS');
  let result: SupplierEvidence;
  switch (command.action) {
    case 'START': {
      if (current !== null || !(await adapter.health?.())) return null;
      const quote = await adapter.quote?.(terms);
      const funds = await adapter.funds?.(terms.currency);
      if (
        !quote ||
        funds === undefined ||
        quote.stock < terms.quantity ||
        quote.currency !== terms.currency ||
        quote.totalMinor > terms.estimatedTotal ||
        quote.totalMinor > funds
      )
        return null;
      try {
        result = await adapter.purchase(terms);
      } catch (error) {
        return adapter.classify(error).kind === 'RATE_LIMITED' ? 'RATE_LIMITED' : 'UNKNOWN';
      }
      break;
    }
    case 'INQUIRE':
      if (current !== 'UNKNOWN' && current !== 'DELIVERY_PENDING') return null;
      result = await adapter.inquire(terms);
      break;
    case 'CANCEL':
      if (current !== 'DELIVERY_PENDING' || !adapter.cancel) return null;
      result = await adapter.cancel(terms);
      break;
    case 'REFUND':
      if (current !== 'DELIVERED' || !adapter.refund) return null;
      result = await adapter.refund(terms);
      break;
  }
  if (
    result.intentId !== terms.intentId ||
    result.reference !== 'mock-' + terms.intentId ||
    result.currency !== terms.currency ||
    result.chargedMinor === null ||
    result.chargedMinor !==
      (result.state === 'DELIVERED' || result.state === 'DELIVERY_PENDING'
        ? terms.estimatedTotal
        : 0n)
  )
    return 'UNKNOWN';
  if (result.state === 'DELIVERED' && !(await adapter.delivery?.(terms))) return 'DELIVERY_PENDING';
  if (result.state === 'REJECTED' && command.action === 'START' && command.manualFallback)
    return 'MANUAL_REVIEW';
  return result.state;
}
