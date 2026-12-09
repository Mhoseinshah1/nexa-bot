import {
  assistantDispatchCanWrite,
  assistantDispatchEnded,
} from './support-ai-attempt-capacity.js';
import {
  isSystemContext,
  SUPPORT_AI_TROUBLESHOOTING_STATE_KEY,
  SUPPORT_AI_TROUBLESHOOTING_USAGE_AGE_KEY,
  type Clock,
  type IdGenerator,
  type ScopeContext,
  type SupportAiTroubleshootingState,
  type UnitOfWork,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import type { SettingsResolver } from '../../settings/application/settings-resolver.js';
import type {
  DrizzleSupportTroubleshootingRepository,
  TroubleshootingJobProof,
} from '../infrastructure/drizzle-support-troubleshooting.repository.js';

const expiredObservation = new Error('Shadow observation lease expired.');

/** Records observations without entering the reply, tools or provider paths. */
export class SupportTroubleshootingObserver {
  constructor(
    private readonly deps: {
      readonly repository: Pick<
        DrizzleSupportTroubleshootingRepository,
        | 'active'
        | 'open'
        | 'recordCustomerTurn'
        | 'lockShadowMode'
        | 'lockObservationJob'
        | 'observationLeaseIsLive'
      >;
      readonly settings: Pick<SettingsResolver, 'valueOf'>;
      readonly uow: UnitOfWork<TransactionScope>;
      readonly activity: ScopeActivityReader;
      readonly clock: Clock;
      readonly ids: IdGenerator;
      readonly logger: { warn: (context: { code: string }, message: string) => void };
    },
  ) {}

  async observe(scope: ScopeContext, input: TroubleshootingJobProof): Promise<void> {
    try {
      await this.record(scope, input);
    } catch (error) {
      if (error === expiredObservation) return;
      this.deps.logger.warn(
        { code: 'support.troubleshooting_observation_failed' },
        'support troubleshooting: shadow observation failed',
      );
    }
  }

  private async record(scope: ScopeContext, input: TroubleshootingJobProof): Promise<void> {
    const { claimedUntil } = input;
    if (claimedUntil == null || isSystemContext(scope) || !(await this.shadowEnabled(scope)))
      return;
    await this.deps.uow.run(scope, async (tx) => {
      if (
        !(await this.deps.activity.scopeIsActive(scope, tx)) ||
        !(await this.deps.repository.lockShadowMode(scope, tx))
      )
        return;
      if (!(await this.deps.repository.lockObservationJob(scope, input, tx))) return;
      const now = this.deps.clock.now();
      const existing = await this.deps.repository.active(scope, input.thread, now, tx);
      const source = {
        messageId: input.messageId,
        ...(input.business === undefined ? {} : { businessVersion: input.business.version }),
      };
      const episode =
        existing ??
        (await this.deps.repository.open(
          scope,
          input.thread,
          this.deps.ids.uuid(),
          now,
          tx,
          source,
        ));
      if (episode === null) return;
      const maximumUsageAgeMinutes = await this.deps.settings.valueOf<number>(
        scope,
        SUPPORT_AI_TROUBLESHOOTING_USAGE_AGE_KEY,
        tx,
      );
      await this.deps.repository.recordCustomerTurn(
        scope,
        input.thread,
        episode.id,
        source,
        episode.version,
        now,
        tx,
        maximumUsageAgeMinutes * 60_000,
      );
      // Roll back both episode creation and observations if any guarded write outlasted its lease.
      if (
        !(await assistantDispatchCanWrite(tx)) ||
        !(await this.deps.repository.observationLeaseIsLive(claimedUntil, tx)) ||
        assistantDispatchEnded()
      )
        throw expiredObservation;
    });
  }

  private async shadowEnabled(scope: ScopeContext): Promise<boolean> {
    return (
      (await this.deps.settings.valueOf<SupportAiTroubleshootingState>(
        scope,
        SUPPORT_AI_TROUBLESHOOTING_STATE_KEY,
      )) === 'SHADOW'
    );
  }
}
