import {
  CONTROL_ERROR_CODES,
  LUCKY_WHEEL_ANIMATION_MS_DEFAULT,
  PLATFORM_ERROR_CODES,
  errors,
  publishLuckyWheelRequestSchema,
  updateLuckyWheelRequestSchema,
  type ActorContext,
  type IdempotencyStore,
  type LuckyWheelBudget,
  type LuckyWheelConfig,
  type LuckyWheelPrize,
  type SalesCurrencyCode,
  type TenantContext,
} from '@nexa/contracts';
import { isPlanPrize, participatingPrizes, validPrizeTable } from '../domain/draw.js';
import { prizeValue } from '../domain/economics.js';
import {
  runAuthorizedMutation,
  type AuthorizedMutationDeps,
} from '../../../platform/access/application/authorized-mutation.js';
import { rememberOnce } from '../../../platform/idempotency/application/remember-once.js';
import { hashRequest } from '../../../platform/idempotency/infrastructure/drizzle-idempotency-store.js';
import type { SettingsResolver } from '../../../control/settings/application/settings-resolver.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import type { OutboxWriter } from '../../../platform/eventing/infrastructure/outbox-writer.js';
import type { WheelConfigRecord, WheelFulfillment, WheelStore } from './ports.js';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import { SALES_CURRENCY_KEY } from '../../payments/application/sales-currency-change.guard.js';

export const DEFAULT_WHEEL: WheelConfigRecord = {
  draft: [],
  disabledKinds: [],
  enabled: false,
  audience: 'ADMINS_ONLY',
  showPrizePreview: true,
  showPoints: true,
  version: 0,
  published: [],
  publishedVersion: null,
  publishedPlans: {},
  animationMs: LUCKY_WHEEL_ANIMATION_MS_DEFAULT,
  budget: null,
};

function project(row: WheelConfigRecord): LuckyWheelConfig {
  const { publishedPlans: _snapshots, ...answer } = row;
  return answer;
}

export class LuckyWheelAdminService {
  constructor(
    private readonly deps: AuthorizedMutationDeps & {
      store: WheelStore;
      scopeActivity: ScopeActivityReader;
      idempotency: IdempotencyStore;
      fulfillment: WheelFulfillment;
      outbox: OutboxWriter;
      settings: Pick<SettingsResolver, 'valueOf'>;
    },
  ) {}

  async read(scope: TenantContext, actor: ActorContext) {
    await this.deps.guard.check(scope, actor, 'settings.view');
    return project((await this.deps.store.config(scope)) ?? DEFAULT_WHEEL);
  }

  update(scope: TenantContext, actor: ActorContext, input: unknown) {
    const {
      idempotencyKey,
      version,
      animationMs,
      budget: requested,
      ...draft
    } = updateLuckyWheelRequestSchema.parse(input);
    return this.mutate(
      scope,
      actor,
      version,
      idempotencyKey,
      hashRequest({
        version,
        ...draft,
        ...(animationMs === undefined ? {} : { animationMs }),
        ...(requested === undefined ? {} : { budget: requested }),
      }),
      false,
      async (before, tx) => {
        if (draft.enabled && before.publishedVersion === null) {
          throw errors.validation(
            CONTROL_ERROR_CODES.INVALID_VALUE,
            'Publish a prize table before enabling the wheel.',
          );
        }
        const budget = requested === undefined ? before.budget : requested;
        if (draft.enabled || requested !== undefined) {
          await this.checkMoney(scope, before.published, budget, tx);
        }
        return {
          ...before,
          ...draft,
          budget,
          animationMs: animationMs ?? before.animationMs,
          version: before.version + 1,
        };
      },
    );
  }

  publish(scope: TenantContext, actor: ActorContext, input: unknown) {
    const { idempotencyKey, version } = publishLuckyWheelRequestSchema.parse(input);
    return this.mutate(
      scope,
      actor,
      version,
      idempotencyKey,
      hashRequest({ version }),
      true,
      async (before, tx) => {
        const published = participatingPrizes(before.draft, before.disabledKinds);
        if (!validPrizeTable(published)) {
          throw errors.validation(
            CONTROL_ERROR_CODES.INVALID_VALUE,
            'Published prize chances must sum to 100.00%, with a positive chance for each participating row.',
          );
        }
        await this.checkMoney(scope, published, before.budget, tx);
        const publishedPlans: WheelConfigRecord['publishedPlans'] = {};
        for (const prize of published) {
          if (!isPlanPrize(prize)) continue;
          const snapshot = await this.deps.fulfillment.snapshotPlan(scope, prize.planId, tx);
          if (snapshot === null) {
            throw errors.validation(
              CONTROL_ERROR_CODES.INVALID_VALUE,
              'A selected VPN plan cannot be published.',
              { prizeId: prize.id },
            );
          }
          publishedPlans[prize.id] = snapshot;
        }
        const nextVersion = before.version + 1;
        return {
          ...before,
          version: nextVersion,
          published,
          publishedPlans,
          publishedVersion: nextVersion,
        };
      },
    );
  }

  /**
   * One currency for the shop, its wallet prizes and the wheel's budget; and, once there is a
   * budget, a value for every prize, because what costs an unknown amount cannot be held to one.
   */
  private async checkMoney(
    scope: TenantContext,
    prizes: readonly LuckyWheelPrize[],
    budget: LuckyWheelBudget | null,
    tx: TransactionScope,
  ) {
    const salesCurrency = await this.deps.settings.valueOf<SalesCurrencyCode>(
      scope,
      SALES_CURRENCY_KEY,
      tx,
    );
    const incompatible = prizes.find(
      (prize) => prize.kind === 'WALLET' && prize.currency !== salesCurrency,
    );
    if (incompatible !== undefined) {
      throw errors.validation(
        CONTROL_ERROR_CODES.INVALID_VALUE,
        'Wallet prize currency must match the store currency.',
        { prizeId: incompatible.id },
      );
    }
    if (budget === null) return;
    if (budget.currency !== salesCurrency) {
      throw errors.validation(
        CONTROL_ERROR_CODES.INVALID_VALUE,
        'The wheel budget must be in the store currency.',
        { reason: 'BUDGET_CURRENCY' },
      );
    }
    const unvalued = prizes.find((prize) => prizeValue(prize, budget.currency) === null);
    if (unvalued !== undefined) {
      throw errors.validation(
        CONTROL_ERROR_CODES.INVALID_VALUE,
        'With a budget set, every prize needs an accounting value in the store currency.',
        { prizeId: unvalued.id, reason: 'VALUE_MISSING' },
      );
    }
  }

  private mutate(
    scope: TenantContext,
    actor: ActorContext,
    version: number,
    idempotencyKey: string,
    requestHash: string,
    published: boolean,
    change: (before: WheelConfigRecord, tx: TransactionScope) => Promise<WheelConfigRecord>,
  ) {
    const action = published ? 'lucky_wheel.publish' : 'lucky_wheel.update';
    const key = `${action}:${actor.id}:${idempotencyKey}`;
    return runAuthorizedMutation(
      this.deps,
      scope,
      actor,
      'settings.edit',
      { action, entityType: 'LuckyWheelConfig', entityId: scope.tenantId },
      async (tx) => {
        if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) {
          throw errors.notFound(
            PLATFORM_ERROR_CODES.TENANT_NOT_FOUND,
            'This scope is not accepting work.',
          );
        }
        await this.deps.store.initializeConfig(scope, tx);
        const before = await this.deps.store.config(scope, tx, 'update');
        const replay = await this.deps.idempotency.find<LuckyWheelConfig>(
          scope,
          actor.surface,
          key,
          requestHash,
          tx,
        );
        if (replay !== null) return replay.result;
        if (before === null || before.version !== version) throw versionConflict();
        const after = await change(before, tx);
        if (!(await this.deps.store.saveConfig(scope, after, version, tx))) throw versionConflict();
        const result = project(after);
        await this.deps.audit.record(
          scope,
          actor,
          {
            action,
            entityType: 'LuckyWheelConfig',
            entityId: scope.tenantId,
            before: { ...project(before) },
            after: { ...result },
            result: 'SUCCESS',
          },
          tx,
        );
        await this.deps.outbox.write(tx, actor, {
          eventType: 'LuckyWheelConfigChanged',
          aggregateType: 'LuckyWheelConfig',
          aggregateId: scope.tenantId,
          payload: { version: after.version, published },
        });
        await rememberOnce(
          this.deps.idempotency,
          scope,
          actor.surface,
          key,
          requestHash,
          result,
          tx,
        );
        return result;
      },
    );
  }
}

function versionConflict() {
  return errors.conflict(
    CONTROL_ERROR_CODES.VERSION_CONFLICT,
    'The wheel configuration has changed.',
  );
}
