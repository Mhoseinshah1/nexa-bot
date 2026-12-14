import {
  CONTROL_ERROR_CODES,
  PLATFORM_ERROR_CODES,
  SUPPORT_AI_PROVIDERS,
  errors,
  supportAiPricePutSchema,
  type ActorContext,
  type IdGenerator,
  type IdempotencyStore,
  type ScopeContext,
  type SupportAiPriceView,
  type SupportAiPricesResponse,
} from '@nexa/contracts';
import {
  runAuthorizedMutation,
  type AuthorizedMutationDeps,
} from '../../../platform/access/application/authorized-mutation.js';
import {
  HOSTING_PERMISSION,
  type HostingOwnerGuard,
} from '../../../platform/hosting/application/hosting-owner-guard.js';
import { rememberOnce } from '../../../platform/idempotency/application/remember-once.js';
import { hashRequest } from '../../../platform/idempotency/infrastructure/drizzle-idempotency-store.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import type { DrizzleSupportAiCredentialStore } from '../infrastructure/drizzle-support-ai.repository.js';
import { providerTextContainsKnownValue } from '../domain/provider-egress.js';
import type { DrizzleSupportAiPriceRepository } from '../infrastructure/drizzle-support-ai-price.repository.js';
import { SUPPORT_AI_ERROR_CODES } from './support-ai-config.service.js';
import { providerModelIsSafe } from './provider-text-attempt.js';
import { SUPPORT_AI_PRICE_LEAD_MS } from './support-ai-runtime-budget.js';

/** Prices are installation-wide and versioned. App roles can never change a historical version. */
export class SupportAiPricingService {
  constructor(
    private readonly deps: AuthorizedMutationDeps & {
      readonly owner: Pick<HostingOwnerGuard, 'check' | 'checkAudited'>;
      readonly rates: Pick<DrizzleSupportAiPriceRepository, 'list' | 'append'>;
      readonly credentials: Pick<DrizzleSupportAiCredentialStore, 'read'>;
      readonly idempotency: IdempotencyStore;
      readonly scopeActivity: ScopeActivityReader;
      readonly ids: IdGenerator;
    },
  ) {}

  async list(scope: ScopeContext, actor: ActorContext): Promise<SupportAiPricesResponse> {
    const installation = await this.deps.owner.checkAudited(scope, actor, 'support_ai.price.list');
    return { rows: await this.deps.rates.list(installation) };
  }

  async put(scope: ScopeContext, actor: ActorContext, body: unknown): Promise<SupportAiPriceView> {
    const action = 'support_ai.price.append';
    const installation = await this.deps.owner.checkAudited(scope, actor, action);
    const command = supportAiPricePutSchema.parse(body);
    if (!providerModelIsSafe(command.model)) {
      throw errors.validation(CONTROL_ERROR_CODES.INVALID_VALUE, 'Invalid support AI model.');
    }
    const { idempotencyKey, ...price } = command;
    const requestHash = hashRequest({ action, price });
    return runAuthorizedMutation(
      this.deps,
      installation,
      actor,
      HOSTING_PERMISSION,
      { action, entityType: 'SupportAiModelPrice', entityId: null },
      async (tx) => {
        await this.deps.owner.check(installation, actor, tx);
        if (!(await this.deps.scopeActivity.scopeIsActive(installation, tx))) {
          throw errors.notFound(
            PLATFORM_ERROR_CODES.TENANT_NOT_FOUND,
            'This scope is not accepting work.',
          );
        }
        for (const provider of SUPPORT_AI_PROVIDERS) {
          const key = await this.deps.credentials.read(installation, provider, tx);
          if (key !== null && providerTextContainsKnownValue(command.model, [key.apiKey])) {
            throw errors.validation(CONTROL_ERROR_CODES.INVALID_VALUE, 'Invalid support AI model.');
          }
        }
        const previous = await this.deps.idempotency.find<SupportAiPriceView>(
          installation,
          actor.surface,
          idempotencyKey,
          requestHash,
          tx,
        );
        if (previous !== null) return previous.result;
        const now = this.deps.clock.now();
        const firstValidTime = new Date(now.getTime() + SUPPORT_AI_PRICE_LEAD_MS);
        const effectiveFrom =
          command.effectiveFrom === undefined ? firstValidTime : new Date(command.effectiveFrom);
        if (effectiveFrom < firstValidTime) {
          throw errors.validation(
            CONTROL_ERROR_CODES.INVALID_VALUE,
            'A new price must start at least 30 seconds in the future.',
          );
        }
        const row = await this.deps.rates.append(tx, this.deps.ids.uuid(), effectiveFrom, command);
        if (row === null) {
          throw errors.conflict(
            SUPPORT_AI_ERROR_CODES.VERSION_CONFLICT,
            'A price version already starts at that time.',
          );
        }
        await this.deps.audit.record(
          installation,
          actor,
          {
            action,
            entityType: 'SupportAiModelPrice',
            entityId: row.id,
            before: null,
            after: row,
            result: 'SUCCESS',
          },
          tx,
        );
        await rememberOnce(
          this.deps.idempotency,
          installation,
          actor.surface,
          idempotencyKey,
          requestHash,
          row,
          tx,
        );
        if (
          effectiveFrom.getTime() - this.deps.clock.now().getTime() <=
          SUPPORT_AI_PRICE_LEAD_MS / 2
        ) {
          throw errors.conflict(
            SUPPORT_AI_ERROR_CODES.VERSION_CONFLICT,
            'The price version was delayed. Choose a later effective time.',
          );
        }
        return row;
      },
    ).catch((error: unknown) => {
      const cause = error instanceof Error ? (error.cause ?? error) : error;
      if (
        typeof cause === 'object' &&
        cause !== null &&
        'constraint' in cause &&
        cause.constraint === 'support_ai_price_activation_window'
      ) {
        throw errors.conflict(
          SUPPORT_AI_ERROR_CODES.VERSION_CONFLICT,
          'The price version was delayed. Choose a later effective time.',
        );
      }
      throw error;
    });
  }
}
