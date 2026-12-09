import {
  SUPPORT_AI_BUDGET_SETTING_KEYS,
  SUPPORT_AI_TECHNICAL_ROUTE_KEY,
  isSystemContext,
  type Clock,
  type IdGenerator,
  type ScopeContext,
  type SupportAiOutcome,
  type SupportAiProviderStep,
  type TenantId,
} from '@nexa/contracts';
import type { DrizzleSupportAiRunRecorder } from '../infrastructure/drizzle-support-ai.repository.js';
import type { DrizzleSupportAiBudgetRepository } from '../infrastructure/drizzle-support-ai-budget.repository.js';
import type { DrizzleTenantRepository } from '../../../platform/tenancy/infrastructure/drizzle-tenant.repository.js';
import type { SettingsResolver } from '../../settings/application/settings-resolver.js';
import { supportAiBudgetDay } from './support-ai-budget.port.js';
import type { SupportAiBudgetAttemptService } from './support-ai-budget-attempt.service.js';

// The full context window is a conservative input bound for this pinned OpenAI
// revision. Keep a margin over the documented 1,047,576 context tokens. Reserve
// the complete output window, including any metered output the adapter may not expose.
// Rate appenders leave this window ahead of the checked rate. A slow or interrupted
// authorization cannot continue with an older quote.
export const SUPPORT_AI_PRICE_LEAD_MS = 30_000;
const maximumQuoteAgeMs = 5_000;

export const SUPPORT_AI_STANDARD_OPENAI_MODEL = 'gpt-4.1-mini-2025-04-14';
export const SUPPORT_AI_TECHNICAL_OPENAI_MODEL = 'gpt-4.1-2025-04-14';
const permittedTextCeiling = {
  kind: 'generation',
  inputTokens: 1_100_000,
  outputTokens: 32_768,
  cacheWrite: 'NONE',
} as const;

/** Production and opt-in private installations only spend against locked current settings. */
export class SupportAiRuntimeBudget {
  constructor(
    private readonly deps: {
      readonly installation: () => TenantId | null;
      readonly requireAutoBudget: boolean;
      readonly policy: Pick<DrizzleSupportAiBudgetRepository, 'installationPolicy'>;
      readonly tenants: Pick<DrizzleTenantRepository, 'findById'>;
      readonly settings: Pick<SettingsResolver, 'valueOf'>;
      readonly prices: Pick<DrizzleSupportAiRunRecorder, 'runtimeBudgetPrice'>;
      readonly attempts: Pick<SupportAiBudgetAttemptService, 'run'>;
      readonly clock: Clock;
      readonly ids: IdGenerator;
    },
  ) {}

  technicalRoutingEnabled(scope: ScopeContext): Promise<boolean> {
    return isSystemContext(scope)
      ? Promise.resolve(false)
      : this.deps.settings.valueOf<boolean>(scope, SUPPORT_AI_TECHNICAL_ROUTE_KEY);
  }

  async run(
    scope: ScopeContext,
    step: SupportAiProviderStep,
    leaseUntil: Date,
    authorizeEgress: () => Promise<boolean>,
    invoke: () => Promise<SupportAiOutcome>,
    options: {
      readonly automatic?: boolean;
      readonly media?: boolean;
      readonly technical?: boolean;
    } = {},
  ) {
    if (isSystemContext(scope)) return { kind: 'PRICE_MISSING' } as const;
    const installationId = this.deps.installation();
    const root =
      installationId === null ? null : await this.deps.policy.installationPolicy(installationId);
    if (options.media === true) return { kind: 'PRICE_MISSING' } as const;
    const technical = options.technical === true;
    const mini = step.provider === 'OPENAI' && step.model === SUPPORT_AI_STANDARD_OPENAI_MODEL;
    const newRouteEnabled =
      (technical || mini) &&
      options.automatic === true &&
      (await this.technicalRoutingEnabled(scope));
    if (technical && !newRouteEnabled) return { kind: 'PRICE_MISSING' } as const;
    const enforced =
      newRouteEnabled ||
      (this.deps.requireAutoBudget && options.automatic === true) ||
      root?.required === true ||
      (await this.deps.settings.valueOf<boolean>(scope, SUPPORT_AI_BUDGET_SETTING_KEYS.required));
    if (!enforced) {
      return (await authorizeEgress())
        ? ({ kind: 'COMPLETED', outcome: await invoke() } as const)
        : ({ kind: 'EXPIRED' } as const);
    }
    if (
      installationId === null ||
      step.provider !== 'OPENAI' ||
      (step.model !== SUPPORT_AI_TECHNICAL_OPENAI_MODEL &&
        step.model !== SUPPORT_AI_STANDARD_OPENAI_MODEL) ||
      (technical && step.model !== SUPPORT_AI_TECHNICAL_OPENAI_MODEL) ||
      (mini && !newRouteEnabled)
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
      price === null
    )
      return { kind: 'PRICE_MISSING' } as const;
    const installationLocalDay = supportAiBudgetDay(now, root.displayTimezone);
    const tenantLocalDay = supportAiBudgetDay(now, tenant.displayTimezone);
    return this.deps.attempts.run(
      scope,
      {
        attemptId: this.deps.ids.uuid(),
        leaseUntil,
        authorizeEgress: async () => {
          const checkedAt = this.deps.clock.now();
          const current = await this.deps.prices.runtimeBudgetPrice(scope, step, checkedAt);
          if (
            current?.id !== price.id ||
            !(await authorizeEgress()) ||
            ((technical || mini) && !(await this.technicalRoutingEnabled(scope))) ||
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
          ceiling: permittedTextCeiling,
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
