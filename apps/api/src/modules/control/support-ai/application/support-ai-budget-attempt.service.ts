import type { Clock, SupportAiOutcome, TenantContext } from '@nexa/contracts';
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
      readonly authorizeEgress?: () => Promise<boolean>;
    },
    invoke: () => Promise<SupportAiOutcome>,
  ): Promise<AttemptResult> {
    const { quote, attemptId, leaseUntil } = input;
    if (quote === null) return { kind: 'PRICE_MISSING' };
    const { rate, ceiling, verifiedResponseModels, ...terms } = quote;
    if (ceiling.kind === 'generation' && verifiedResponseModels.length === 0)
      return { kind: 'PRICE_MISSING' };
    const reservedMicros = estimateAttemptReservationMicros(ceiling, rate);
    if (reservedMicros === null) return { kind: 'PRICE_MISSING' };
    if (!(leaseUntil.getTime() > this.clock.now().getTime())) return { kind: 'EXPIRED' };
    const admission = await this.repository.admitAttempt(scope, {
      ...terms,
      id: attemptId,
      reservedMicros,
      expiresAt: new Date(leaseUntil.getTime() + 120_000),
    });
    if (admission.kind !== 'RESERVED') return { kind: admission.kind };
    let authorized = false;
    try {
      authorized =
        leaseUntil > this.clock.now() &&
        (await input.authorizeEgress?.()) !== false &&
        leaseUntil > this.clock.now();
    } finally {
      if (!authorized) await admission.abandonBeforeEgress();
    }
    if (!authorized) return { kind: 'EXPIRED' };
    if (!admission.beginEgress()) return { kind: 'DUPLICATE' };
    let outcome: SupportAiOutcome;
    try {
      outcome = await invoke();
    } catch (error) {
      await this.repository.settle(scope, attemptId, { state: 'UNCERTAIN' });
      throw error;
    }
    await this.repository.settle(scope, attemptId, settlementFor(outcome, quote));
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
