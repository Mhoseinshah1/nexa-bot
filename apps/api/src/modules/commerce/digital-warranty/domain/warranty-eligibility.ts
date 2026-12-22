import { digitalVariantSchema, type BusinessDomain, type OrderState } from '@nexa/contracts';

const warrantyPolicy = digitalVariantSchema.shape.policy;
const UTC_DAY_MS = 86_400_000;

export interface WarrantyClaimFacts {
  readonly businessDomain: BusinessDomain;
  readonly orderState: OrderState;
  readonly deliveredAt: Date | null;
  readonly orderLinePolicy: unknown;
  readonly hasOpenClaimForLine: boolean;
}

type WarrantyClaimBlock =
  'NOT_DELIVERED_DIGITAL_PURCHASE' | 'NO_WARRANTY' | 'WARRANTY_WINDOW_CLOSED' | 'OPEN_CLAIM';

/**
 * Read-only triage for the delivery-based policy in persisted order-line snapshots.
 * Facts must be scoped to an authorized customer and line. A successful result permits
 * investigation only. After locking, a writer must enforce the invariant again when opening a case.
 */
export function warrantyClaimBlock(
  facts: WarrantyClaimFacts,
  now: Date,
): WarrantyClaimBlock | null {
  if (
    facts.businessDomain !== 'DIGITAL' ||
    facts.orderState !== 'PAID' ||
    facts.deliveredAt === null
  ) {
    return 'NOT_DELIVERED_DIGITAL_PURCHASE';
  }
  const policy = warrantyPolicy.safeParse(facts.orderLinePolicy);
  if (!policy.success || policy.data.warrantyDays === null) return 'NO_WARRANTY';

  const startsAt = facts.deliveredAt.getTime();
  const elapsed = now.getTime() - startsAt;
  if (
    !Number.isFinite(elapsed) ||
    elapsed < 0 ||
    elapsed >= policy.data.warrantyDays * UTC_DAY_MS
  ) {
    return 'WARRANTY_WINDOW_CLOSED';
  }

  return facts.hasOpenClaimForLine ? 'OPEN_CLAIM' : null;
}

interface WarrantyRemedyFacts {
  readonly incidentAlreadyAccepted: boolean;
  readonly hasCompensationForClaim: boolean;
  /** A refund or replacement that consumes the same obligation. Derived from durable records. */
  readonly competingRemedy: 'REFUND' | 'REPLACEMENT' | null;
}

/** Evaluates duplicate-remedy facts only. Separate gates decide policy, evidence and authorization. */
export function warrantyRemedyConflict(
  facts: WarrantyRemedyFacts,
): 'INCIDENT_ALREADY_ACCEPTED' | 'CLAIM_ALREADY_COMPENSATED' | 'COMPETING_REMEDY' | null {
  if (facts.incidentAlreadyAccepted) return 'INCIDENT_ALREADY_ACCEPTED';
  if (facts.hasCompensationForClaim) return 'CLAIM_ALREADY_COMPENSATED';
  if (facts.competingRemedy !== null) return 'COMPETING_REMEDY';
  return null;
}
