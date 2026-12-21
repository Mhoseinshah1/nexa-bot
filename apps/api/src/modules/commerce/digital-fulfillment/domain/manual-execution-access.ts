import type { DIGITAL_MANUAL_FULFILLMENT_STATES } from '@nexa/contracts';

type ManualState = (typeof DIGITAL_MANUAL_FULFILLMENT_STATES)[number];

interface ManualExecutionFacts {
  readonly state: ManualState;
  readonly verifiedPayment: boolean;
  readonly fulfillmentEligible: boolean;
  readonly deadline: Date;
  readonly lease: {
    operatorId: string;
    version: number;
    expiresAt: Date;
  } | null;
  /** Read from committed storage. A failed or still-open intent transaction supplies no value. */
  readonly activeIntent: {
    id: string;
    operatorId: string;
    leaseVersion: number;
  } | null;
}

type ManualExecutionAccess = {
  readonly operatorId: string;
  readonly leaseVersion: number;
} & ({ readonly action: 'START' } | { readonly action: 'READ_INPUTS'; readonly intentId: string });

type ManualExecutionBlock =
  | 'PAYMENT_OR_FULFILLMENT_INELIGIBLE'
  | 'DEADLINE_CLOSED'
  | 'LEASE_NOT_HELD'
  | 'STEP_STATE_MISMATCH'
  | 'INTENT_ALREADY_ACTIVE'
  | 'INTENT_NOT_OWNED';

/**
 * Checks prerequisites on facts read from a locked, authorized DIGITAL manual step.
 * Absence of a block has no side effects and cannot establish that an action took place.
 */
export function manualExecutionBlock(
  step: ManualExecutionFacts,
  request: ManualExecutionAccess,
  now: Date,
): ManualExecutionBlock | null {
  if (!step.verifiedPayment || !step.fulfillmentEligible) {
    return 'PAYMENT_OR_FULFILLMENT_INELIGIBLE';
  }
  const at = now.getTime();
  const deadline = step.deadline.getTime();
  if (!Number.isFinite(at) || !Number.isFinite(deadline) || at >= deadline) {
    return 'DEADLINE_CLOSED';
  }
  const { lease } = step;
  if (
    lease === null ||
    lease.operatorId !== request.operatorId ||
    lease.version !== request.leaseVersion ||
    !Number.isSafeInteger(lease.version) ||
    lease.version < 1 ||
    !(lease.expiresAt.getTime() > at)
  ) {
    return 'LEASE_NOT_HELD';
  }
  const { activeIntent } = step;
  if (request.action === 'START') {
    if (step.state !== 'CLAIMED') return 'STEP_STATE_MISMATCH';
    return activeIntent === null ? null : 'INTENT_ALREADY_ACTIVE';
  }
  if (step.state !== 'EXECUTING') return 'STEP_STATE_MISMATCH';
  if (
    activeIntent === null ||
    activeIntent.id !== request.intentId ||
    activeIntent.operatorId !== lease.operatorId ||
    activeIntent.leaseVersion !== lease.version
  ) {
    return 'INTENT_NOT_OWNED';
  }
  return null;
}
