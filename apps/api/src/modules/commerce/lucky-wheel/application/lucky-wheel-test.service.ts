import {
  CONTROL_ERROR_CODES,
  LUCKY_WHEEL_CHANCE_TOTAL,
  PLATFORM_ERROR_CODES,
  errors,
  luckyWheelScenariosFor,
  testLuckyWheelRequestSchema,
  type ActorContext,
  type IdempotencyStore,
  type IdGenerator,
  type LuckyWheelPrize,
  type LuckyWheelTestResult,
  type LuckyWheelTestScenario,
  type TenantContext,
} from '@nexa/contracts';
import {
  runAuthorizedMutation,
  type AuthorizedMutationDeps,
} from '../../../platform/access/application/authorized-mutation.js';
import { rememberOnce } from '../../../platform/idempotency/application/remember-once.js';
import { hashRequest } from '../../../platform/idempotency/infrastructure/drizzle-idempotency-store.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import { drawPrize, needsService } from '../domain/draw.js';
import { WHEEL_TEST_SERVICES, recordTestDelivery } from './lucky-wheel-test-adapter.js';
import type { TestWheelAward, WheelStore } from './ports.js';

export type WheelTestOutcome = Omit<LuckyWheelTestResult, 'customerText'> & {
  /** Null when the wheel would have paused: such a spin leaves no award. */
  readonly award: TestWheelAward | null;
};

interface StoredTestResult {
  readonly prize: LuckyWheelPrize;
  readonly award: (Omit<TestWheelAward, 'createdAt'> & { readonly createdAt: string }) | null;
}

/** What the real wheel does with a prize when this happens to it. */
function simulated(
  prize: LuckyWheelPrize,
  scenario: LuckyWheelTestScenario,
): Pick<TestWheelAward, 'status' | 'serviceId'> | null {
  switch (scenario) {
    case 'SUCCESS':
      return {
        status: 'DELIVERED',
        serviceId: needsService(prize) ? (WHEEL_TEST_SERVICES[0]?.id ?? null) : null,
      };
    case 'PROVIDER_FAILURE':
      return { status: 'NEEDS_ATTENTION', serviceId: null };
    case 'UNKNOWN_RESULT':
      return { status: 'DELIVERING', serviceId: null };
    case 'NO_ELIGIBLE_SERVICE':
      return { status: 'AWAITING_SERVICE', serviceId: null };
    case 'BUDGET_EXHAUSTED':
    case 'QUOTA_EXHAUSTED':
      return null;
  }
}

/**
 * W05: one published prize, or one random draw, tried without anybody winning it.
 *
 * It has no way to reach what a real spin touches: no wallet, order, service, panel, quota or
 * budget is among its dependencies, and its awards live in tables nothing else counts. The
 * published odds are read and never written.
 */
export class LuckyWheelTestService {
  constructor(
    private readonly deps: AuthorizedMutationDeps & {
      readonly store: Pick<
        WheelStore,
        'config' | 'lock' | 'testByToken' | 'insertTest' | 'addTestEffect'
      >;
      readonly ids: IdGenerator;
      readonly idempotency: IdempotencyStore;
      readonly scopeActivity: ScopeActivityReader;
      readonly drawTicket: (exclusiveMax: number) => number;
    },
  ) {}

  run(scope: TenantContext, actor: ActorContext, body: unknown): Promise<WheelTestOutcome> {
    const { token, version, prizeId, scenario } = testLuckyWheelRequestSchema.parse(body);
    const { store, audit, clock, ids, idempotency } = this.deps;
    return runAuthorizedMutation(
      this.deps,
      scope,
      actor,
      'settings.edit',
      { action: 'lucky_wheel.test.spin', entityType: 'LuckyWheelTestAward', entityId: null },
      async (tx) => {
        if (actor.id === null || !(await this.deps.scopeActivity.scopeIsActive(scope, tx))) {
          throw errors.notFound(
            PLATFORM_ERROR_CODES.TENANT_NOT_FOUND,
            'This scope is not accepting work.',
          );
        }
        const config = await store.config(scope, tx, 'share');
        await store.lock(scope, `test-spin:${actor.id}`, tx);
        const replayKey = `lucky-wheel-test:${actor.id}:${token}`;
        const requestHash = hashRequest({ version, prizeId, scenario });
        const stored = await idempotency.find<StoredTestResult>(
          scope,
          'WEB',
          replayKey,
          requestHash,
          tx,
        );
        if (stored !== null) {
          const { prize, award } = stored.result;
          return outcomeOf(
            prize,
            award === null ? null : { ...award, createdAt: new Date(award.createdAt) },
          );
        }
        const replay = await store.testByToken(scope, actor.id, token, tx);
        if (replay !== null) {
          const same =
            replay.publishedVersion === version &&
            replay.scenario === scenario &&
            (prizeId === null || replay.prize.id === prizeId);
          if (!same) throw changed();
          return outcomeOf(replay.prize, replay);
        }
        if (config?.publishedVersion !== version) throw changed();
        const prize =
          prizeId === null
            ? drawPrize(config.published, this.deps.drawTicket(LUCKY_WHEEL_CHANCE_TOTAL))
            : config.published.find(({ id }) => id === prizeId);
        if (prize === undefined) throw changed();
        if (!luckyWheelScenariosFor(prize.kind).includes(scenario)) {
          throw errors.validation(
            CONTROL_ERROR_CODES.INVALID_VALUE,
            'This cannot happen to a prize of this kind.',
            { prizeId: prize.id, reason: 'SCENARIO_NOT_APPLICABLE' },
          );
        }
        const result = simulated(prize, scenario);
        const award: TestWheelAward | null =
          result === null
            ? null
            : {
                ...result,
                id: ids.uuid(),
                adminId: actor.id,
                token,
                prize,
                scenario,
                publishedVersion: version,
                planSnapshot: config.publishedPlans[prize.id] ?? null,
                createdAt: clock.now(),
              };
        if (award !== null) {
          await store.insertTest(scope, award, tx);
          if (award.status === 'DELIVERED') {
            await recordTestDelivery(store, scope, award, award.createdAt, tx);
          }
        }
        const saved: StoredTestResult = {
          prize,
          award: award === null ? null : { ...award, createdAt: award.createdAt.toISOString() },
        };
        await rememberOnce(idempotency, scope, 'WEB', replayKey, requestHash, saved, tx);
        await audit.record(
          scope,
          actor,
          {
            action: 'lucky_wheel.test.spin',
            entityType: 'LuckyWheelTestAward',
            entityId: award?.id ?? null,
            before: null,
            after: { scenario, prizeId: prize.id, status: award?.status ?? 'PAUSED' },
            result: 'SUCCESS',
          },
          tx,
        );
        return outcomeOf(prize, award);
      },
    );
  }
}

function outcomeOf(prize: LuckyWheelPrize, award: TestWheelAward | null): WheelTestOutcome {
  return {
    outcome: award === null ? 'PAUSED' : 'AWARD',
    prize,
    status: award?.status ?? null,
    reservation:
      award === null || prize.kind === 'NONE'
        ? 'NONE'
        : award.status === 'DELIVERED'
          ? 'DELIVERED'
          : 'RESERVED',
    award,
  };
}

function changed() {
  return errors.conflict(
    CONTROL_ERROR_CODES.VERSION_CONFLICT,
    'The published prize table has changed.',
  );
}
