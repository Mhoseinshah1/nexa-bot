import type {
  DIGITAL_MANUAL_CLAIM_STATES,
  DIGITAL_MANUAL_FULFILLMENT_STATES,
  DIGITAL_MANUAL_INTENT_STATES,
  DigitalManualDetail,
  DigitalManualList,
  DigitalManualListQuery,
  EncryptedSecret,
  TenantContext,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';

export interface ManualStepFacts {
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

/** What was handed over, sealed by the service: the repository never sees it readable. */
export interface ManualDelivery {
  readonly body: EncryptedSecret;
  readonly note: string | null;
}

export interface ManualStepOrder {
  readonly orderId: string;
  readonly paymentId: string;
  readonly lineId: string;
  readonly customerId: string;
  readonly botInstanceId: string;
}

export type ManualListRow = Omit<
  DigitalManualList['items'][number],
  'mine' | 'noIntentOutcome' | 'deadline' | 'paidAt' | 'leaseExpiresAt'
> & {
  readonly facts: ManualStepFacts;
  readonly paidAt: Date;
  readonly cursor: string;
};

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
  | { readonly kind: 'COMPLETE'; readonly delivery: ManualDelivery }
  | { readonly kind: 'REPORT_UNCERTAIN' }
  | { readonly kind: 'REQUEUE'; readonly deadline: Date }
  | { readonly kind: 'GIVE_UP'; readonly reason: string }
  | {
      readonly kind: 'RECONCILE';
      readonly outcome: 'EXECUTED' | 'NOT_EXECUTED';
      readonly reason: string;
      readonly delivery: ManualDelivery | null;
    }
);
export type { ManualMutation };

export interface ManualFulfillmentRepository {
  read(scope: TenantContext, stepId: string, tx: TransactionScope): Promise<ManualStepFacts | null>;
  lock(scope: TenantContext, stepId: string, tx: TransactionScope): Promise<ManualStepFacts | null>;
  /** The order a step belongs to, for what follows its last move. */
  orderOf(scope: TenantContext, stepId: string, tx: TransactionScope): Promise<ManualStepOrder>;
  /** The order's own delivery state, under the order lock `lock` took. */
  setFulfillment(
    scope: TenantContext,
    orderId: string,
    state: 'DELIVERED' | 'REFUND_REQUESTED',
    tx: TransactionScope,
  ): Promise<void>;
  list(
    scope: TenantContext,
    query: DigitalManualListQuery,
    tx: TransactionScope,
  ): Promise<{
    readonly rows: readonly ManualListRow[];
    readonly totals: DigitalManualList['totals'];
  }>;
  detail(
    scope: TenantContext,
    stepId: string,
    tx: TransactionScope,
  ): Promise<{
    readonly row: ManualListRow;
    readonly lineId: string;
    readonly instructionsFa: string;
    readonly publicInputs: DigitalManualDetail['publicInputs'];
    readonly inputs: EncryptedSecret | null;
    readonly delivered: DigitalManualDetail['delivered'];
    readonly history: DigitalManualDetail['history'];
  } | null>;
  change(
    scope: TenantContext,
    step: ManualStepFacts,
    mutation: ManualMutation,
    tx: TransactionScope,
  ): Promise<void>;
}
