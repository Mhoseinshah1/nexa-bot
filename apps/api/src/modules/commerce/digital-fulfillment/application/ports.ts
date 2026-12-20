import type { TenantContext } from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';

export type DigitalFulfillmentOutcome = 'DELIVERED' | 'REFUND_REQUESTED';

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
      allocationIds: readonly string[];
      now: Date;
    },
    tx: TransactionScope,
  ): Promise<void>;
}
