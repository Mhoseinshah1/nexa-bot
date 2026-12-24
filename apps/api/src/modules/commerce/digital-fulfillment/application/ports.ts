import type { DigitalFulfillmentState, TenantContext } from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';

export type DigitalFulfillmentOutcome = DigitalFulfillmentState;

export interface DigitalSettlementIdentity {
  orderId: string;
  paymentId: string;
  customerId: string;
}

export interface DigitalFulfillmentRepository {
  paidLine(
    scope: TenantContext,
    identity: DigitalSettlementIdentity,
    tx: TransactionScope,
  ): Promise<{ id: string; variantId: string; quantity: number; fulfillmentPlan: unknown } | null>;
  outcome(
    scope: TenantContext,
    identity: DigitalSettlementIdentity,
    tx: TransactionScope,
  ): Promise<DigitalFulfillmentOutcome | null>;
  complete(
    scope: TenantContext,
    input: DigitalSettlementIdentity & {
      lineId: string;
      outcome: DigitalFulfillmentOutcome;
      /** Codes the customer may see from now on. */
      deliveredAllocationIds: readonly string[];
      /** The operator's part, when the plan has one. */
      manualStep: { readonly id: string; readonly deadline: Date } | null;
      now: Date;
    },
    tx: TransactionScope,
  ): Promise<void>;
  /** Hands over codes that waited for the hand-made part of their order. */
  releaseAllocations(
    scope: TenantContext,
    lineId: string,
    at: Date,
    tx: TransactionScope,
  ): Promise<void>;
}
