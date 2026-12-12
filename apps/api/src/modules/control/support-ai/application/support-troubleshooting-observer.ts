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
import type { TroubleshootingDispatchProof } from '../domain/payment-dispatch-proof.js';
import {
  namedTroubleshootingService,
  observeTroubleshootingTurn,
} from '../domain/troubleshooting.js';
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
        Partial<
          Pick<
            DrizzleSupportTroubleshootingRepository,
            | 'matchesCurrentFailedAdvice'
            | 'lockLiveMode'
            | 'currentReply'
            | 'priorReplyMayHaveArrived'
            | 'verifiedTechnicalFollowup'
          >
        >;
      readonly settings: Pick<SettingsResolver, 'valueOf'>;
      readonly uow: UnitOfWork<TransactionScope>;
      readonly activity: ScopeActivityReader;
      readonly clock: Clock;
      readonly ids: IdGenerator;
      readonly logger: { warn: (context: { code: string }, message: string) => void };
    },
  ) {}

  async observe(
    scope: ScopeContext,
    input: TroubleshootingJobProof,
  ): Promise<TroubleshootingDispatchProof | null> {
    try {
      return await this.record(scope, input);
    } catch (error) {
      if (error === expiredObservation) return null;
      this.deps.logger.warn(
        { code: 'support.troubleshooting_observation_failed' },
        'support troubleshooting: observation failed',
      );
      return null;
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

  async allowsCustomerErrorTextQuestion(
    scope: ScopeContext,
    tx?: TransactionScope,
  ): Promise<boolean> {
    if (isSystemContext(scope)) return false;
    const enabled = async (current: TransactionScope) =>
      (await this.deps.repository.lockLiveMode?.(scope, current, tx !== undefined)) != null;
    return tx === undefined ? this.deps.uow.run(scope, enabled) : enabled(tx);
  }

  async technicalFollowup(
    scope: ScopeContext,
    thread: TroubleshootingThread,
    source: { readonly messageId: string; readonly businessVersion?: number },
    tx?: TransactionScope,
  ): Promise<boolean> {
    if (isSystemContext(scope)) return false;
    const verify = async (current: TransactionScope) => {
      if (!(await this.deps.activity.scopeIsActive(scope, current))) return false;
      const liveSince = await this.deps.repository.lockLiveMode?.(scope, current);
      if (liveSince == null) return false;
      const maximumUsageAge = await this.deps.settings.valueOf<number>(
        scope,
        SUPPORT_AI_TROUBLESHOOTING_USAGE_AGE_KEY,
        current,
      );
      return (
        (await this.deps.repository.verifiedTechnicalFollowup?.(
          scope,
          thread,
          source,
          liveSince,
          maximumUsageAge * 60_000,
          this.deps.clock.now(),
          current,
        )) === true
      );
    };
    return tx === undefined ? this.deps.uow.run(scope, verify) : verify(tx);
  }

  async priorReplyMayHaveArrived(
    scope: ScopeContext,
    channel: TroubleshootingThread['channel'],
    threadId: string,
    proof: TroubleshootingDispatchProof,
    tx: TransactionScope,
  ): Promise<boolean> {
    return (
      !isSystemContext(scope) &&
      (await this.deps.repository.priorReplyMayHaveArrived?.(
        scope,
        { channel, threadId, customerId: proof.customerId, epoch: proof.epoch },
        proof,
        tx,
      )) === true
    );
  }

  async replyStillCurrent(
    scope: ScopeContext,
    thread: TroubleshootingThread,
    proof: TroubleshootingDispatchProof,
    tx: TransactionScope,
    postedReplyId?: string,
  ): Promise<boolean> {
    if (isSystemContext(scope) || !(await this.deps.activity.scopeIsActive(scope, tx)))
      return false;
    const liveSince = await this.deps.repository.lockLiveMode?.(scope, tx);
    if (liveSince == null) return false;
    const maximumUsageAge = await this.deps.settings.valueOf<number>(
      scope,
      SUPPORT_AI_TROUBLESHOOTING_USAGE_AGE_KEY,
      tx,
    );
    const current = await this.deps.repository.currentReply?.(
      scope,
      thread,
      proof.episodeId,
      liveSince,
      maximumUsageAge * 60_000,
      this.deps.clock.now(),
      tx,
      postedReplyId,
    );
    return (
      current != null &&
      current.revision === proof.revision &&
      current.epoch === proof.epoch &&
      current.customerId === proof.customerId &&
      current.sourceMessageId === proof.sourceMessageId &&
      current.sourceVersion === proof.sourceVersion &&
      current.replyKind === proof.replyKind &&
      current.serviceId === proof.serviceId
    );
  }

  private async record(
    scope: ScopeContext,
    input: TroubleshootingJobProof,
  ): Promise<TroubleshootingDispatchProof | null> {
    const { claimedUntil } = input;
    if (claimedUntil == null || isSystemContext(scope)) return null;
    const mode = await this.deps.settings.valueOf<SupportAiTroubleshootingState>(
      scope,
      SUPPORT_AI_TROUBLESHOOTING_STATE_KEY,
    );
    if (mode === 'OFF') return null;
    return this.deps.uow.run(scope, async (tx) => {
      if (!(await this.deps.activity.scopeIsActive(scope, tx))) return null;
      const liveSince = mode === 'ON' ? await this.deps.repository.lockLiveMode?.(scope, tx) : null;
      if (
        mode === 'ON' ? liveSince == null : !(await this.deps.repository.lockShadowMode(scope, tx))
      )
        return null;
      if (!(await this.deps.repository.lockObservationJob(scope, input, tx))) return null;
      const now = this.deps.clock.now();
      let existing = await this.deps.repository.active(scope, input.thread, now, tx);
      const source = {
        messageId: input.messageId,
        ...(input.business === undefined ? {} : { businessVersion: input.business.version }),
      };
      if (
        existing !== null &&
        ((liveSince != null && existing.openedAt < liveSince) ||
          (input.newQuestion === true &&
            existing.evidence.customerTurn?.messageId !== input.messageId))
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
          return null;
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
      const maximumUsageAge = await this.deps.settings.valueOf<number>(
        scope,
        SUPPORT_AI_TROUBLESHOOTING_USAGE_AGE_KEY,
        tx,
      );
      let reply: TroubleshootingDispatchProof | null = null;
      if (episode !== null) {
        const observed = await this.deps.repository.recordCustomerTurn(
          scope,
          input.thread,
          episode.id,
          source,
          episode.version,
          now,
          tx,
          maximumUsageAge * 60_000,
        );
        if (observed && liveSince != null && input.text != null) {
          const saved = await this.deps.repository.active(scope, input.thread, now, tx);
          const collected = saved?.evidence;
          const previous = episode.evidence;
          const advanced =
            collected !== undefined &&
            (collected.clientAppId !== previous.clientAppId ||
              collected.platform !== previous.platform ||
              collected.network !== previous.network ||
              collected.symptom !== previous.symptom ||
              (collected.errorReferences?.length ?? 0) > (previous.errorReferences?.length ?? 0));
          if (advanced || looksTechnical(input.text))
            reply =
              (await this.deps.repository.currentReply?.(
                scope,
                input.thread,
                episode.id,
                liveSince,
                maximumUsageAge * 60_000,
                now,
                tx,
              )) ?? null;
        }
      }
      if (
        !(await assistantDispatchCanWrite(tx)) ||
        !(await this.deps.repository.observationLeaseIsLive(claimedUntil, tx)) ||
        assistantDispatchEnded()
      )
        throw expiredObservation;
      return reply;
    });
  }
}

function looksTechnical(text: string): boolean {
  const observation = observeTroubleshootingTurn(
    {},
    {
      latestCustomerText: text,
      clientApps: [],
      approvedArticles: [],
    },
  );
  return (
    observation.symptom !== undefined ||
    observation.platform !== undefined ||
    observation.network !== undefined ||
    namedTroubleshootingService(text) !== null ||
    recordedTroubleshootingStepResult(text) === 'FAILED'
  );
}
