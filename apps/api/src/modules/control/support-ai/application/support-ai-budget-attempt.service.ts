import type {
  Clock,
  SupportAiOutcome,
  SupportAiProviderStep,
  TenantContext,
} from '@nexa/contracts';
import {
  estimateAttemptReservationMicros,
  estimatedTokenCostMicros,
  type ProviderAttemptCeiling,
  type ProviderPriceRates,
} from '../domain/provider-cost.js';
import type {
  BudgetAdmission,
  BudgetAttemptSettlement,
  SupportAiBudgetPort,
} from './support-ai-budget.port.js';

export interface VerifiedBudgetQuote extends Pick<
  BudgetAdmission,
  | 'priceId'
  | 'installationLocalDay'
  | 'tenantLocalDay'
  | 'initialCaps'
  | 'limitsFromInstallationTenant'
  | 'technical'
> {
  readonly rate: ProviderPriceRates;
  readonly verifiedResponseModels: readonly string[];
  readonly ceiling: ProviderAttemptCeiling;
}

type AttemptResult =
  | { readonly kind: 'COMPLETED'; readonly outcome: SupportAiOutcome }
  | {
      readonly kind:
        'PRICE_MISSING' | 'EXHAUSTED' | 'DUPLICATE' | 'RECONCILIATION_REQUIRED' | 'EXPIRED';
    };

/** A proof owned by the invocation that obtained a real, positively priced reservation. */
export interface PricedReviewAttempt extends SupportAiProviderStep {
  readonly tenantId: string;
  readonly attemptId: string;
  readonly priceId: string;
  readonly leaseDeadlineMs: number;
}

const admittedReviewAttempts = new WeakSet<PricedReviewAttempt>();
const dispatchingReviewAttempts = new WeakMap<PricedReviewAttempt, () => boolean>();

export function isAdmittedReviewAttempt(attempt: PricedReviewAttempt): boolean {
  return admittedReviewAttempts.has(attempt);
}

export function beginReviewedProviderEgress(attempt: PricedReviewAttempt): boolean {
  return dispatchingReviewAttempts.get(attempt)?.() === true;
}

/** One reservation per outbound attempt. A blocked or repeated reservation never runs its adapter. */
export class SupportAiBudgetAttemptService {
  constructor(
    private readonly repository: SupportAiBudgetPort,
    private readonly clock: Clock,
  ) {}

  async run(
    scope: TenantContext,
    input: {
      readonly attemptId: string;
      readonly quote: VerifiedBudgetQuote | null;
      readonly leaseUntil: Date;
      readonly reviewedMedia?: SupportAiProviderStep;
      readonly authorizeEgress?: (attempt?: PricedReviewAttempt) => Promise<boolean>;
    },
    invoke: () => Promise<SupportAiOutcome>,
  ): Promise<AttemptResult> {
    const { quote, attemptId, leaseUntil } = input;
    if (quote === null) return { kind: 'PRICE_MISSING' };
    const { rate, ceiling, verifiedResponseModels, ...terms } = quote;
    if (ceiling.kind === 'generation' && verifiedResponseModels.length === 0)
      return { kind: 'PRICE_MISSING' };
    const reservedMicros = estimateAttemptReservationMicros(ceiling, rate);
    if (
      reservedMicros === null ||
      (input.reviewedMedia !== undefined &&
        (reservedMicros <= 0n || !verifiedResponseModels.includes(input.reviewedMedia.model)))
    )
      return { kind: 'PRICE_MISSING' };
    if (!(leaseUntil.getTime() > this.clock.now().getTime())) return { kind: 'EXPIRED' };
    const admission = await this.repository.admitAttempt(scope, {
      ...terms,
      id: attemptId,
      reservedMicros,
      expiresAt: new Date(leaseUntil.getTime() + 120_000),
    });
    if (admission.kind !== 'RESERVED') return { kind: admission.kind };
    const reviewedAttempt =
      input.reviewedMedia !== undefined
        ? Object.freeze({
            provider: input.reviewedMedia.provider,
            model: input.reviewedMedia.model,
            tenantId: scope.tenantId,
            attemptId,
            priceId: quote.priceId,
            leaseDeadlineMs: leaseUntil.getTime(),
          })
        : undefined;
    if (reviewedAttempt !== undefined) admittedReviewAttempts.add(reviewedAttempt);
    let authorized = false;
    try {
      authorized =
        leaseUntil > this.clock.now() &&
        (reviewedAttempt !== undefined
          ? (await input.authorizeEgress?.(reviewedAttempt)) === true
          : (await input.authorizeEgress?.()) !== false) &&
        leaseUntil > this.clock.now();
    } finally {
      if (reviewedAttempt !== undefined) admittedReviewAttempts.delete(reviewedAttempt);
      if (!authorized) await admission.abandonBeforeEgress();
    }
    if (!authorized) return { kind: 'EXPIRED' };
    let egressBegan = false;
    const begin = () => {
      if (egressBegan || !admission.beginEgress()) return false;
      egressBegan = true;
      return true;
    };
    if (reviewedAttempt === undefined) {
      if (!begin()) return { kind: 'DUPLICATE' };
    } else {
      dispatchingReviewAttempts.set(reviewedAttempt, begin);
    }
    let outcome: SupportAiOutcome;
    try {
      outcome = await invoke();
    } catch (error) {
      if (egressBegan) await this.repository.settle(scope, attemptId, { state: 'UNCERTAIN' });
      else await admission.abandonBeforeEgress();
      throw error;
    } finally {
      if (reviewedAttempt !== undefined) dispatchingReviewAttempts.delete(reviewedAttempt);
    }
    if (egressBegan) await this.repository.settle(scope, attemptId, settlementFor(outcome, quote));
    else await admission.abandonBeforeEgress();
    return { kind: 'COMPLETED', outcome };
  }
}

function settlementFor(
  outcome: SupportAiOutcome,
  quote: VerifiedBudgetQuote,
): BudgetAttemptSettlement {
  // An unverified billed model, missing usage, or a failure with no zero-bill proof
  // stays eligible for reconciliation at the full conservative reservation.
  if (
    quote.ceiling.kind !== 'generation' ||
    outcome.outcome !== 'OK' ||
    outcome.billingModelUnverified === true ||
    !quote.verifiedResponseModels.includes(outcome.model)
  )
    return { state: 'UNCERTAIN' };
  const actual = estimatedTokenCostMicros(outcome.usage, quote.rate);
  return actual === null ? { state: 'UNCERTAIN' } : { state: 'SETTLED', actualMicros: actual };
}
