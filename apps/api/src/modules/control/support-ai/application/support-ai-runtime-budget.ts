import {
  SUPPORT_AI_BUDGET_SETTING_KEYS,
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
import type { SupportAiBudgetAttemptService } from './support-ai-budget-attempt.service.js';

// The full context window is a conservative input bound for this pinned OpenAI
// revision. Keep a margin over the documented 1,047,576 context tokens. Reserve
// the complete output window, including any metered output the adapter may not expose.
// Rate appenders leave this window ahead of the checked rate. A slow or interrupted
// authorization cannot continue with an older quote.
export const SUPPORT_AI_PRICE_LEAD_MS = 30_000;
const maximumQuoteAgeMs = 5_000;

const pinnedModel = 'gpt-4.1-2025-04-14';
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

  async run(
    scope: ScopeContext,
    step: SupportAiProviderStep,
    leaseUntil: Date,
    authorizeEgress: () => Promise<boolean>,
    invoke: () => Promise<SupportAiOutcome>,
    options: { readonly automatic?: boolean; readonly media?: boolean } = {},
  ) {
    if (isSystemContext(scope)) return { kind: 'PRICE_MISSING' } as const;
    const installationId = this.deps.installation();
    const root =
      installationId === null ? null : await this.deps.policy.installationPolicy(installationId);
    if (options.media === true) return { kind: 'PRICE_MISSING' } as const;
    const enforced =
      (this.deps.requireAutoBudget && options.automatic === true) ||
      root?.required === true ||
      (await this.deps.settings.valueOf<boolean>(scope, SUPPORT_AI_BUDGET_SETTING_KEYS.required));
    if (!enforced) {
      return (await authorizeEgress())
        ? ({ kind: 'COMPLETED', outcome: await invoke() } as const)
        : ({ kind: 'EXPIRED' } as const);
    }
    if (installationId === null || step.provider !== 'OPENAI' || step.model !== pinnedModel)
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
    const installationLocalDay = localDay(now, root.displayTimezone);
    const tenantLocalDay = localDay(now, tenant.displayTimezone);
    return this.deps.attempts.run(
      scope,
      {
        attemptId: this.deps.ids.uuid(),
        leaseUntil,
        authorizeEgress: async () => {
          const checkedAt = this.deps.clock.now();
          const current = await this.deps.prices.runtimeBudgetPrice(scope, step, checkedAt);
          if (current?.id !== price.id || !(await authorizeEgress())) return false;
          const latest = this.deps.clock.now();
          const elapsed = latest.getTime() - checkedAt.getTime();
          return (
            elapsed >= 0 &&
            elapsed <= maximumQuoteAgeMs &&
            (current.validUntil === null || latest < current.validUntil) &&
            localDay(latest, root.displayTimezone) === installationLocalDay &&
            localDay(latest, tenant.displayTimezone) === tenantLocalDay
          );
        },
        quote: {
          priceId: price.id,
          rate: price.rate,
          verifiedResponseModels: [pinnedModel],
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

function localDay(at: Date, timezone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(at);
}
