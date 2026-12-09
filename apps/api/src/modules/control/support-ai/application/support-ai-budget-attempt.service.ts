import type { Clock, SupportAiOutcome, TenantContext } from '@nexa/contracts';
import {
  estimateAttemptReservationMicros,
  estimatedTokenCostMicros,
  type ProviderAttemptCeiling,
  type ProviderReservationRates,
} from '../domain/provider-cost.js';
import type {
  BudgetAdmission,
  BudgetAdmissionBlocked,
  BudgetAttemptSettlement,
  SupportAiBudgetPort,
} from './support-ai-budget.port.js';

interface VerifiedBudgetQuote extends Pick<
  BudgetAdmission,
  BudgetAdmissionBlocked,
  'priceId' | 'installationLocalDay' | 'tenantLocalDay' | 'initialCaps'
> {
  readonly rate: ProviderReservationRates;
  readonly verifiedResponseModels: readonly string[];
  readonly ceiling: ProviderAttemptCeiling;
}

type AttemptResult =
  | { readonly kind: 'COMPLETED'; readonly outcome: SupportAiOutcome }
  | {
      readonly kind: BudgetAdmissionBlocked | 'PRICE_MISSING' | 'EXPIRED';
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
    },
    invoke: () => Promise<SupportAiOutcome>,
  ): Promise<AttemptResult> {
    if (input.quote === null) return { kind: 'PRICE_MISSING' };
    const quote = structuredClone(input.quote);
    const { attemptId } = input;
    const leaseUntil = input.leaseUntil.getTime();
    const admittedScope = { ...scope };
    const { rate, ceiling, verifiedResponseModels, ...terms } = quote;
    if (ceiling.kind === 'generation' && verifiedResponseModels.length === 0)
      return { kind: 'PRICE_MISSING' };
    const reservedMicros = estimateAttemptReservationMicros(ceiling, rate);
    if (reservedMicros === null) return { kind: 'PRICE_MISSING' };
    if (!(leaseUntil > this.clock.now().getTime())) return { kind: 'EXPIRED' };
    const admission = await this.repository.admitAttempt(admittedScope, {
      ...terms,
      id: attemptId,
      reservedMicros,
      expiresAt: new Date(leaseUntil + 120_000),
    });
    if (admission.kind !== 'RESERVED') return { kind: admission.kind };
    if (leaseUntil <= this.clock.now().getTime()) {
      await admission.abandonBeforeEgress();
      return { kind: 'EXPIRED' };
    }

    if (!admission.beginEgress()) return { kind: 'DUPLICATE' };
    let outcome: SupportAiOutcome;
    try {
      outcome = await invoke();
    } catch (error) {
      await this.repository.settle(admittedScope, attemptId, { state: 'UNCERTAIN' });
      throw error;
    }
    await this.repository.settle(admittedScope, attemptId, settlementFor(outcome, quote));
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
    !quote.verifiedResponseModels.includes(outcome.model)
  )
    return { state: 'UNCERTAIN' };
  const actual = estimatedTokenCostMicros(outcome.usage, quote.rate);
  return actual === null ? { state: 'UNCERTAIN' } : { state: 'SETTLED', actualMicros: actual };
}
