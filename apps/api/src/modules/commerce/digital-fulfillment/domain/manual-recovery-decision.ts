import type { DIGITAL_MANUAL_FULFILLMENT_STATES } from '@nexa/contracts';

type ManualState = (typeof DIGITAL_MANUAL_FULFILLMENT_STATES)[number];

interface ClaimHistory {
  readonly complete: boolean;
  readonly active: boolean;
  readonly unresolved: boolean;
  readonly prior: readonly ('SAFE_RELEASE_ATTESTED' | 'NO_RELIABLE_RELEASE')[];
}

interface ManualDeadlineFacts {
  readonly state: ManualState;
  readonly deadline: Date;
  readonly verifiedPaidAndRefundEligible: boolean;
  readonly claims: ClaimHistory;
  // Only reliable evidence or a complete history can rule out possible external fulfillment.
  readonly externalFulfillment: 'RULED_OUT' | 'POSSIBLE';
  readonly executionUncertain: boolean;
  readonly executionLeaseExpiresAt: Date | null;
  readonly competingAction: boolean;
}

type ManualDeadlineDecision =
  'NO_ACTION' | 'WAIT_FOR_DEADLINE' | 'RECONCILE' | 'AUTOMATIC_REFUND_CANDIDATE';

/** Assesses freshly locked DIGITAL manual state. A refund candidate still requires M-2 admission. */
export function manualDeadlineDecision(
  facts: ManualDeadlineFacts,
  now: Date,
): ManualDeadlineDecision {
  if (
    facts.state === 'DELIVERED' ||
    facts.state === 'REFUNDED' ||
    facts.state === 'REFUND_REQUESTED'
  ) {
    return 'NO_ACTION';
  }
  if (
    facts.state === 'RECONCILING' ||
    facts.competingAction ||
    facts.executionUncertain ||
    !facts.claims.complete ||
    facts.claims.unresolved
  ) {
    return 'RECONCILE';
  }

  const at = now.getTime();
  const deadline = facts.deadline.getTime();
  if (!Number.isFinite(at) || !Number.isFinite(deadline)) return 'RECONCILE';
  if (
    facts.state === 'EXECUTING' &&
    (!facts.claims.active ||
      facts.executionLeaseExpiresAt === null ||
      !(facts.executionLeaseExpiresAt.getTime() > at))
  ) {
    return 'RECONCILE';
  }
  if (at < deadline) return 'WAIT_FOR_DEADLINE';

  if (
    facts.state !== 'QUEUED' ||
    facts.claims.active ||
    facts.externalFulfillment !== 'RULED_OUT' ||
    facts.claims.prior.some((prior) => prior !== 'SAFE_RELEASE_ATTESTED')
  ) {
    return 'RECONCILE';
  }
  return facts.verifiedPaidAndRefundEligible ? 'AUTOMATIC_REFUND_CANDIDATE' : 'NO_ACTION';
}

interface ExecutionReference {
  readonly kind: 'CLAIM' | 'INTENT';
  readonly id: string;
}

/** The locked evidence reader marks a finding reliable and binds it to the original work. */
type ManualReconciliationEvidence =
  | { readonly outcome: 'UNKNOWN' }
  | {
      readonly outcome: 'EXECUTED' | 'NOT_EXECUTED' | 'FAILED_SAFELY';
      readonly reliable: boolean;
      readonly sourceRef: string;
      readonly reference: ExecutionReference;
    };

interface ManualResolutionFacts {
  readonly state: ManualState;
  readonly verifiedPayment: boolean;
  readonly mayReconcile: boolean;
  readonly competingAction: boolean;
  readonly originalReference: ExecutionReference | null;
  readonly reason: string;
  readonly decision: 'RECORD_EXECUTED' | 'RECORD_NOT_EXECUTED';
  readonly evidence: ManualReconciliationEvidence;
}

type ManualResolutionDecision =
  | 'NO_ACTION'
  | 'KEEP_RECONCILING'
  | 'RECORD_ORIGINAL_FULFILLMENT'
  | 'REVIEW_NEXT_AUTHORIZED_ACTION';

/**
 * Assesses an explicit resolution with scoped permission and durable evidence.
 * Any effect needs a transaction with the same locked facts and a recorded audit decision.
 */
export function manualResolutionDecision(facts: ManualResolutionFacts): ManualResolutionDecision {
  if (facts.state !== 'RECONCILING') return 'NO_ACTION';

  const { evidence } = facts;
  if (
    !facts.mayReconcile ||
    !facts.verifiedPayment ||
    facts.competingAction ||
    facts.reason.trim().length === 0 ||
    evidence.outcome === 'UNKNOWN' ||
    !evidence.reliable ||
    evidence.sourceRef.trim().length === 0 ||
    facts.originalReference === null ||
    evidence.reference.kind !== facts.originalReference.kind ||
    evidence.reference.id !== facts.originalReference.id
  ) {
    return 'KEEP_RECONCILING';
  }

  if (evidence.outcome === 'EXECUTED') {
    return facts.decision === 'RECORD_EXECUTED' && evidence.reference.kind === 'INTENT'
      ? 'RECORD_ORIGINAL_FULFILLMENT'
      : 'KEEP_RECONCILING';
  }
  return facts.decision === 'RECORD_NOT_EXECUTED'
    ? 'REVIEW_NEXT_AUTHORIZED_ACTION'
    : 'KEEP_RECONCILING';
}
