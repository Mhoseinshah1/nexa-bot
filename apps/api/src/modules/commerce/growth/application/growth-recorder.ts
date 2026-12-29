import type { GrowthSurface, ObservedFunnelStage, TenantContext, UserId } from '@nexa/contracts';
import { campaignCodeOf } from '@nexa/contracts';
import type {
  DrizzleUnitOfWork,
  TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import type { Clock } from '@nexa/contracts';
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
      readonly repository: Pick<
        GrowthRepository,
        'observe' | 'touch' | 'attribute' | 'selectDigital'
      >;
      readonly uow: Pick<DrizzleUnitOfWork, 'runNested'>;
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
    await this.quietly(scope, 'campaign visit', () =>
      this.deps.repository.touch(scope, { ...input, code }, this.deps.clock.now()),
    );
  }

  digitalSelection(scope: TenantContext, customerId: UserId, variantId: string, revision: number) {
    return this.quietly(scope, 'digital selection', () =>
      this.deps.repository.selectDigital(
        scope,
        customerId,
        variantId,
        revision,
        this.deps.clock.now(),
      ),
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
