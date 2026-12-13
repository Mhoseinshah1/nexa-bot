import {
  SUPPORT_AI_BUDGET_SETTING_KEYS,
  SUPPORT_AI_TECHNICAL_ROUTE_KEY,
  isSystemContext,
  type Clock,
  type IdGenerator,
  type ScopeContext,
  type SupportAiGenerationBudgetStatus,
  type SupportAiOutcome,
  type SupportAiProviderStep,
  type TenantId,
} from '@nexa/contracts';
import type { DrizzleSupportAiRunRecorder } from '../infrastructure/drizzle-support-ai.repository.js';
import type { DrizzleSupportAiBudgetRepository } from '../infrastructure/drizzle-support-ai-budget.repository.js';
import type { DrizzleTenantRepository } from '../../../platform/tenancy/infrastructure/drizzle-tenant.repository.js';
import type { SettingsResolver } from '../../settings/application/settings-resolver.js';
import { supportAiBudgetDay } from './support-ai-budget.port.js';
import type {
  PricedReviewAttempt,
  SupportAiBudgetAttemptService,
} from './support-ai-budget-attempt.service.js';
import {
  estimateAttemptReservationMicros,
  type ProviderAttemptCeiling,
  type ProviderPriceRates,
} from '../domain/provider-cost.js';

// The full context window is a conservative input bound for this pinned OpenAI
// revision. Keep a margin over the documented 1,047,576 context tokens. Reserve
// the complete output window, including any metered output the adapter may not expose.
// Rate appenders leave this window ahead of the checked rate. A slow or interrupted
// authorization cannot continue with an older quote.
export const SUPPORT_AI_PRICE_LEAD_MS = 30_000;
const maximumQuoteAgeMs = 5_000;

export const SUPPORT_AI_STANDARD_OPENAI_MODEL = 'gpt-5.4-mini-2026-03-17';
export const SUPPORT_AI_TECHNICAL_OPENAI_MODEL = 'gpt-5.4-2026-03-05';
const legacyOpenAiModel = 'gpt-4.1-2025-04-14';

/** Image tokens use the ordinary input rate and count towards GPT-4.1's context limit. */
export function supportsReviewedImageBudget(step: SupportAiProviderStep): boolean {
  return step.provider === 'OPENAI' && step.model === legacyOpenAiModel;
}
const ceilingByModel = new Map<string, ProviderAttemptCeiling>([
  [
    legacyOpenAiModel,
    { kind: 'generation', inputTokens: 1_100_000, outputTokens: 32_768, cacheWrite: 'NONE' },
  ],
  [
    SUPPORT_AI_STANDARD_OPENAI_MODEL,
    { kind: 'generation', inputTokens: 425_000, outputTokens: 128_000, cacheWrite: 'NONE' },
  ],
  [
    SUPPORT_AI_TECHNICAL_OPENAI_MODEL,
    { kind: 'generation', inputTokens: 1_100_000, outputTokens: 128_000, cacheWrite: 'NONE' },
  ],
]);

function positivePromptRates(rate: ProviderPriceRates): boolean {
  return (
    rate.inputMicrosPerMillion > 0n &&
    rate.outputMicrosPerMillion > 0n &&
    (rate.cachedInputMicrosPerMillion === null || rate.cachedInputMicrosPerMillion > 0n)
  );
}

/** GPT-5.4 charges a higher tier for the entire call above its documented input threshold. */
function includesTechnicalLongPromptRate(rate: ProviderPriceRates): boolean {
  const tier = rate.longPrompt;
  return (
    tier !== null &&
    tier.thresholdTokens <= 272_000 &&
    tier.rates.inputMicrosPerMillion >= rate.inputMicrosPerMillion * 2n &&
    tier.rates.outputMicrosPerMillion * 2n >= rate.outputMicrosPerMillion * 3n &&
    (tier.rates.cachedInputMicrosPerMillion === null ||
      (rate.cachedInputMicrosPerMillion !== null &&
        tier.rates.cachedInputMicrosPerMillion >= rate.cachedInputMicrosPerMillion * 2n))
  );
}

function verifiedGenerationRate(step: SupportAiProviderStep, rate: ProviderPriceRates): boolean {
  return (
    positivePromptRates(rate) &&
    (step.model === SUPPORT_AI_TECHNICAL_OPENAI_MODEL
      ? includesTechnicalLongPromptRate(rate)
      : rate.longPrompt === null)
  );
}

/** Metered generation spends against locked current settings. */
export class SupportAiRuntimeBudget {
  constructor(
    private readonly deps: {
      readonly installation: () => TenantId | null;
      readonly requireAutoBudget: boolean;
      readonly policy: Pick<DrizzleSupportAiBudgetRepository, 'installationPolicy'> &
        Partial<Pick<DrizzleSupportAiBudgetRepository, 'reviewedImageCapsReady'>>;
      readonly tenants: Pick<DrizzleTenantRepository, 'findById'>;
      readonly settings: Pick<SettingsResolver, 'valueOf'>;
      readonly prices: Pick<DrizzleSupportAiRunRecorder, 'runtimeBudgetPrice'>;
      readonly attempts: Pick<SupportAiBudgetAttemptService, 'run'>;
      readonly clock: Clock;
      readonly ids: IdGenerator;
    },
  ) {}

  async reviewedImageReady(scope: ScopeContext, step: SupportAiProviderStep): Promise<boolean> {
    return (
      supportsReviewedImageBudget(step) && (await this.generationReadiness(scope, step)) === 'READY'
    );
  }

  async generationReadiness(
    scope: ScopeContext,
    step: SupportAiProviderStep,
  ): Promise<SupportAiGenerationBudgetStatus> {
    if (isSystemContext(scope)) return 'BUDGET_UNAVAILABLE';
    const ceiling = step.provider === 'OPENAI' ? ceilingByModel.get(step.model) : undefined;
    if (ceiling === undefined) return 'MODEL_UNVERIFIED';
    const installationId = this.deps.installation();
    if (installationId === null) return 'BUDGET_UNAVAILABLE';
    const now = this.deps.clock.now();
    const [root, tenant, price] = await Promise.all([
      this.deps.policy.installationPolicy(installationId),
      this.deps.tenants.findById(scope.tenantId),
      this.deps.prices.runtimeBudgetPrice(scope, step, now),
    ]);
    if (root?.status !== 'ACTIVE' || tenant?.status !== 'ACTIVE') return 'BUDGET_UNAVAILABLE';
    if (price === null || !verifiedGenerationRate(step, price.rate)) return 'PRICE_UNVERIFIED';
    const reserve = estimateAttemptReservationMicros(ceiling, price.rate);
    if (reserve === null) return 'PRICE_UNVERIFIED';
    return (await this.deps.policy.reviewedImageCapsReady?.(scope, installationId, reserve)) ===
      true
      ? 'READY'
      : 'BUDGET_UNAVAILABLE';
  }

  technicalRoutingEnabled(scope: ScopeContext): Promise<boolean> {
    return isSystemContext(scope)
      ? Promise.resolve(false)
      : this.deps.settings.valueOf<boolean>(scope, SUPPORT_AI_TECHNICAL_ROUTE_KEY);
  }

  async run(
    scope: ScopeContext,
    step: SupportAiProviderStep,
    leaseUntil: Date,
    authorizeEgress: (attempt?: PricedReviewAttempt) => Promise<boolean>,
    invoke: () => Promise<SupportAiOutcome>,
    options: {
      readonly automatic?: boolean;
      readonly capabilityProbe?: true;
      readonly media?: boolean;
      readonly reviewedMedia?: true;
      readonly technical?: boolean;
    } = {},
  ) {
    if (isSystemContext(scope)) return { kind: 'PRICE_MISSING' } as const;
    const installationId = this.deps.installation();
    const root =
      installationId === null ? null : await this.deps.policy.installationPolicy(installationId);
    const reviewedMedia = options.reviewedMedia === true;
    if (
      (options.media === true && !reviewedMedia) ||
      (reviewedMedia && (options.media !== true || !supportsReviewedImageBudget(step)))
    )
      return { kind: 'PRICE_MISSING' } as const;
    const automatic = options.automatic === true;
    const technical = options.technical === true;
    const mini = step.provider === 'OPENAI' && step.model === SUPPORT_AI_STANDARD_OPENAI_MODEL;
    const full = step.provider === 'OPENAI' && step.model === SUPPORT_AI_TECHNICAL_OPENAI_MODEL;
    const automaticRouteEnabled =
      (technical || mini) && automatic && (await this.technicalRoutingEnabled(scope));
    // An administrator can test the pinned standard model before enabling automatic routing.
    const standardCapabilityProbe = mini && options.capabilityProbe === true && !automatic;
    if (technical && !automaticRouteEnabled) return { kind: 'PRICE_MISSING' } as const;
    const enforced =
      reviewedMedia ||
      automaticRouteEnabled ||
      standardCapabilityProbe ||
      (this.deps.requireAutoBudget && automatic) ||
      root?.required === true ||
      (await this.deps.settings.valueOf<boolean>(scope, SUPPORT_AI_BUDGET_SETTING_KEYS.required));
    if (!enforced) {
      return (await authorizeEgress())
        ? ({ kind: 'COMPLETED', outcome: await invoke() } as const)
        : ({ kind: 'EXPIRED' } as const);
    }
    const ceiling = step.provider === 'OPENAI' ? ceilingByModel.get(step.model) : undefined;
    if (
      installationId === null ||
      ceiling === undefined ||
      (technical && !full) ||
      (automatic && full && !technical) ||
      (automatic && mini && !automaticRouteEnabled)
    )
      return { kind: 'PRICE_MISSING' } as const;
    const now = this.deps.clock.now();
    const [tenant, price] = await Promise.all([
      this.deps.tenants.findById(scope.tenantId),
      this.deps.prices.runtimeBudgetPrice(scope, step, now),
    ]);
    if (
      root === null ||
      tenant === null ||
      root.status !== 'ACTIVE' ||
      tenant.status !== 'ACTIVE' ||
      price === null ||
      ((full || mini || reviewedMedia) && !positivePromptRates(price.rate)) ||
      ((mini || reviewedMedia) && price.rate.longPrompt !== null) ||
      (full && !includesTechnicalLongPromptRate(price.rate))
    )
      return { kind: 'PRICE_MISSING' } as const;
    const installationLocalDay = supportAiBudgetDay(now, root.displayTimezone);
    const tenantLocalDay = supportAiBudgetDay(now, tenant.displayTimezone);
    return this.deps.attempts.run(
      scope,
      {
        attemptId: this.deps.ids.uuid(),
        leaseUntil,
        ...(reviewedMedia ? { reviewedMedia: step } : {}),
        authorizeEgress: async (attempt) => {
          const checkedAt = this.deps.clock.now();
          const current = await this.deps.prices.runtimeBudgetPrice(scope, step, checkedAt);
          if (
            current?.id !== price.id ||
            !(await authorizeEgress(attempt)) ||
            (automaticRouteEnabled && !(await this.technicalRoutingEnabled(scope))) ||
            (technical &&
              !(
                (await this.deps.settings.valueOf<number>(
                  scope,
                  SUPPORT_AI_BUDGET_SETTING_KEYS.technicalDay,
                )) > 0
              ))
          )
            return false;
          const latest = this.deps.clock.now();
          const elapsed = latest.getTime() - checkedAt.getTime();
          return (
            elapsed >= 0 &&
            elapsed <= maximumQuoteAgeMs &&
            (current.validUntil === null || latest < current.validUntil) &&
            supportAiBudgetDay(latest, root.displayTimezone) === installationLocalDay &&
            supportAiBudgetDay(latest, tenant.displayTimezone) === tenantLocalDay
          );
        },
        quote: {
          priceId: price.id,
          rate: price.rate,
          verifiedResponseModels: [step.model],
          ...(technical ? { technical: true } : {}),
          installationLocalDay,
          tenantLocalDay,
          ceiling,
          limitsFromInstallationTenant: installationId,
          initialCaps: {
            installationDay: 0n,
            installationMonth: 0n,
            tenantDay: 0n,
            tenantMonth: 0n,
          },
        },
      },
      invoke,
    );
  }
}
