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
import { recordedTroubleshootingStepResult } from '../domain/troubleshooting.js';
import type { SettingsResolver } from '../../settings/application/settings-resolver.js';
import type {
  DrizzleSupportTroubleshootingRepository,
  TroubleshootingJobProof,
  TroubleshootingThread,
} from '../infrastructure/drizzle-support-troubleshooting.repository.js';

const expiredObservation = new Error('Shadow observation lease expired.');

/** Records shadow observations and verifies prior advice from the native channel. */
export class SupportTroubleshootingObserver {
  constructor(
    private readonly deps: {
      readonly repository: Pick<
        DrizzleSupportTroubleshootingRepository,
        | 'active'
        | 'open'
        | 'closeForNewQuestion'
        | 'recordCustomerTurn'
        | 'lockShadowMode'
        | 'lockObservationJob'
        | 'observationLeaseIsLive'
      > &
        Partial<Pick<DrizzleSupportTroubleshootingRepository, 'matchesCurrentFailedAdvice'>>;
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

  async matchesFailedAdvice(
    scope: ScopeContext,
    thread: TroubleshootingThread,
    source: {
      readonly messageId: string;
      readonly businessVersion?: number;
      readonly text: string | null;
    },
    reply: string,
    since: Date | null,
    tx?: TransactionScope,
  ): Promise<boolean> {
    if (
      source.text === null ||
      recordedTroubleshootingStepResult(source.text) !== 'FAILED' ||
      isSystemContext(scope)
    )
      return false;
    const match = async (currentTx: TransactionScope) =>
      (await this.deps.repository.matchesCurrentFailedAdvice?.(
        scope,
        thread,
        source,
        reply,
        since,
        this.deps.clock.now(),
        currentTx,
      )) === true;
    return tx === undefined ? this.deps.uow.run(scope, match) : match(tx);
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
      let existing = await this.deps.repository.active(scope, input.thread, now, tx);
      const source = {
        messageId: input.messageId,
        ...(input.business === undefined ? {} : { businessVersion: input.business.version }),
      };
      if (
        existing !== null &&
        input.newQuestion === true &&
        existing.evidence.customerTurn?.messageId !== input.messageId
      ) {
        if (
          !(await this.deps.repository.closeForNewQuestion(
            scope,
            input.thread,
            existing.id,
            source,
            now,
            tx,
          ))
        )
          return;
        existing = null;
      }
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
      if (episode !== null) {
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
      }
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
