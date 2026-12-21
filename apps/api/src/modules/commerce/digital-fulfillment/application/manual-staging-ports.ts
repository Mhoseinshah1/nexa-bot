import type {
  DIGITAL_MANUAL_CLAIM_STATES,
  DIGITAL_MANUAL_FULFILLMENT_STATES,
  DIGITAL_MANUAL_INTENT_STATES,
  TenantContext,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';

export interface ManualStagingFacts {
  readonly id: string;
  readonly strategy: 'MANUAL' | 'INVENTORY_THEN_MANUAL';
  readonly state: (typeof DIGITAL_MANUAL_FULFILLMENT_STATES)[number];
  readonly deadline: Date;
  readonly leaseVersion: number;
  readonly claim: {
    readonly operatorId: string;
    readonly expiresAt: Date;
    readonly state: (typeof DIGITAL_MANUAL_CLAIM_STATES)[number];
  } | null;
  readonly intent: {
    readonly id: string;
    readonly state: (typeof DIGITAL_MANUAL_INTENT_STATES)[number];
  } | null;
}

type ManualMutation = {
  readonly at: Date;
  readonly adminId: string;
} & (
  | { readonly kind: 'CLAIM'; readonly expiresAt: Date }
  | { readonly kind: 'RELEASE'; readonly reason: string }
  | { readonly kind: 'LAPSE' }
  | { readonly kind: 'LAPSE_NO_INTENT' }
  | { readonly kind: 'CLOSE_NO_INTENT' }
  | { readonly kind: 'START'; readonly intentId: string }
  | { readonly kind: 'SIMULATE'; readonly outcome: 'EXECUTED' | 'UNCERTAIN' }
  | {
      readonly kind: 'RECONCILE';
      readonly outcome: 'EXECUTED' | 'NOT_EXECUTED';
      readonly reason: string;
    }
);
export type { ManualMutation };

export interface ManualStagingRepository {
  read(
    scope: TenantContext,
    stepId: string,
    tx: TransactionScope,
  ): Promise<ManualStagingFacts | null>;
  lock(
    scope: TenantContext,
    stepId: string,
    tx: TransactionScope,
  ): Promise<ManualStagingFacts | null>;
  change(
    scope: TenantContext,
    step: ManualStagingFacts,
    mutation: ManualMutation,
    tx: TransactionScope,
  ): Promise<void>;
}
