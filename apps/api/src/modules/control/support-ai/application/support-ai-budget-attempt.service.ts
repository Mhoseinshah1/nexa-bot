import type { Clock, SupportAiOutcome, TenantContext } from '@nexa/contracts';
import {
  estimateAttemptReservationMicros,
  estimatedTokenCostMicros,
  type ProviderAttemptCeiling,
  type ProviderReservationRates,
} from '../domain/provider-cost.js';
import type { DrizzleSupportAiBudgetRepository } from '../infrastructure/drizzle-support-ai-budget.repository.js';

type Admission = Parameters<DrizzleSupportAiBudgetRepository['reserve']>[1];
type Settlement = Parameters<DrizzleSupportAiBudgetRepository['settle']>[2];

interface VerifiedBudgetQuote extends Pick<
  Admission,
  'priceId' | 'installationLocalDay' | 'tenantLocalDay' | 'initialCaps'
> {
  readonly rate: ProviderReservationRates;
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
    private readonly repository: Pick<DrizzleSupportAiBudgetRepository, 'reserve' | 'settle'>,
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
    const { quote, attemptId, leaseUntil } = input;
    if (quote === null) return { kind: 'PRICE_MISSING' };
    const { rate, ceiling, ...terms } = quote;
    const reservedMicros = estimateAttemptReservationMicros(ceiling, rate);
    if (reservedMicros === null) return { kind: 'PRICE_MISSING' };
    if (!(leaseUntil.getTime() > this.clock.now().getTime())) return { kind: 'EXPIRED' };
    const admission = await this.repository.reserve(scope, {
      ...terms,
      id: attemptId,
      reservedMicros,
      expiresAt: new Date(leaseUntil.getTime() + 120_000),
    });
    if (admission !== 'RESERVED') return { kind: admission };
    if (leaseUntil <= this.clock.now()) {
      await this.repository.settle(scope, attemptId, { state: 'RELEASED' });
      return { kind: 'EXPIRED' };
    }

    let outcome: SupportAiOutcome;
    try {
      outcome = await invoke();
    } catch (error) {
      await this.repository.settle(scope, attemptId, { state: 'UNCERTAIN' });
      throw error;
    }
    await this.repository.settle(scope, attemptId, settlementFor(outcome, reservedMicros, quote));
    return { kind: 'COMPLETED', outcome };
  }
}

function settlementFor(
  outcome: SupportAiOutcome,
  reservedMicros: bigint,
  quote: VerifiedBudgetQuote,
): Settlement {
  if (quote.ceiling.kind !== 'generation') return { state: 'UNCERTAIN' };
  const actual =
    'usage' in outcome && outcome.usage !== undefined
      ? estimatedTokenCostMicros(outcome.usage, quote.rate)
      : null;
  if (actual !== null) return { state: 'SETTLED', actualMicros: actual };
  // Provider rejections and transport failures have no verified zero-bill promise.
  return outcome.outcome === 'OK'
    ? { state: 'SETTLED', actualMicros: reservedMicros }
    : { state: 'UNCERTAIN' };
}
