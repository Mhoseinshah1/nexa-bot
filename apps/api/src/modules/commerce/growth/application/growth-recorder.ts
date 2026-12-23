import type {
  Clock,
  GrowthSurface,
  IdempotencyStore,
  ObservedFunnelStage,
  TenantContext,
  UserId,
} from '@nexa/contracts';
import { campaignCodeOf } from '@nexa/contracts';
import type {
  DrizzleUnitOfWork,
  TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import { rememberOnce } from '../../../platform/idempotency/application/remember-once.js';
import { hashRequest } from '../../../platform/idempotency/infrastructure/drizzle-idempotency-store.js';
import type { GrowthRepository } from './ports.js';

/**
 * W09, W11: what customers do before an order exists, and which campaign link brought a paid one.
 *
 * It answers nobody and decides nothing. A failure is logged and swallowed: a customer never waits
 * on, and a payment never fails for, a statistic.
 */
export class GrowthRecorder {
  constructor(
    private readonly deps: {
      readonly repository: Pick<GrowthRepository, 'observe' | 'touch' | 'attribute'>;
      readonly uow: Pick<DrizzleUnitOfWork, 'run' | 'runNested'>;
      readonly idempotency: IdempotencyStore;
      readonly clock: Clock;
      readonly logger: { error(bindings: object, message: string): void };
    },
  ) {}

  /** A customer opened the bot or the Mini App, perhaps through a campaign link. */
  async entered(
    scope: TenantContext,
    input: {
      readonly customerId: UserId;
      readonly botInstanceId: string;
      readonly surface: GrowthSurface;
      readonly eventKey: string;
      readonly startPayload: string | null | undefined;
    },
  ): Promise<void> {
    await this.reached(scope, input.customerId, 'ENTRY', input.surface);
    const code = campaignCodeOf(input.startPayload);
    if (code === null) return;
    const { idempotency, repository, uow, clock } = this.deps;
    const { botInstanceId, customerId, surface } = input;
    const namespace = surface === 'MINIAPP' ? 'MINI_APP' : 'TELEGRAM';
    const key = `growth:campaign:${botInstanceId}:${hashRequest(input.eventKey)}`;
    const hash = hashRequest({ customerId, code });
    await this.quietly(scope, 'campaign visit', () =>
      uow.run(scope, async (tx) => {
        if ((await idempotency.find(scope, namespace, key, hash, tx)) !== null) return;

        const eligible = await repository.touch(
          scope,
          { botInstanceId, customerId, surface, code },
          clock.now(),
          tx,
        );
        // A concurrent retry must roll back its touch if it loses the claim.
        if (eligible) {
          await rememberOnce(idempotency, scope, namespace, key, hash, { customerId }, tx);
        }
      }),
    );
  }

  reached(
    scope: TenantContext,
    customerId: UserId,
    stage: ObservedFunnelStage,
    surface: GrowthSurface,
  ): Promise<void> {
    return this.quietly(scope, 'funnel stage', () =>
      this.deps.repository.observe(scope, customerId, stage, surface, this.deps.clock.now()),
    );
  }

  /** In the settling transaction, behind a savepoint. */
  orderSettled(
    scope: TenantContext,
    orderId: string,
    now: Date,
    tx: TransactionScope,
  ): Promise<void> {
    return this.quietly(scope, 'attribution', () =>
      this.deps.uow.runNested(scope, tx, (nested) =>
        this.deps.repository.attribute(scope, orderId, now, nested),
      ),
    );
  }

  private async quietly(scope: TenantContext, what: string, write: () => Promise<void>) {
    try {
      await write();
    } catch (error) {
      this.deps.logger.error({ err: error, tenantId: scope.tenantId, what }, 'growth not recorded');
    }
  }
}
