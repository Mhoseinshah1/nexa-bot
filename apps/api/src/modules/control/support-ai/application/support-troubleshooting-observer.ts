import {
  isSystemContext,
  SUPPORT_AI_TROUBLESHOOTING_STATE_KEY,
  type Clock,
  type IdGenerator,
  type ScopeContext,
  type SupportAiTroubleshootingState,
  type UnitOfWork,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import type { SettingsResolver } from '../../settings/application/settings-resolver.js';
import { observeTroubleshootingTurn } from '../domain/troubleshooting.js';
import type { DrizzleSupportAiJobRepository } from '../infrastructure/drizzle-support-ai-job.repository.js';
import type { DrizzleSupportAiTicketRepository } from '../infrastructure/drizzle-support-ai-ticket.repository.js';
import type {
  DrizzleSupportTroubleshootingRepository,
  TroubleshootingThread,
} from '../infrastructure/drizzle-support-troubleshooting.repository.js';

type ObservationInput = {
  readonly thread: TroubleshootingThread;
  readonly jobId: string;
  readonly messageId: string;
  readonly attempts: number;
  readonly text: string;
  readonly business?: { readonly telegramId: number; readonly version: number };
};

/** Records observations without entering the reply, tools or provider paths. */
export class SupportTroubleshootingObserver {
  constructor(
    private readonly deps: {
      readonly repository: Pick<
        DrizzleSupportTroubleshootingRepository,
        'active' | 'open' | 'recordCustomerTurn'
      >;
      readonly jobs: Pick<DrizzleSupportAiJobRepository, 'findById'>;
      readonly tickets: Pick<DrizzleSupportAiTicketRepository, 'queued'>;
      readonly settings: Pick<SettingsResolver, 'valueOf'>;
      readonly uow: UnitOfWork<TransactionScope>;
      readonly activity: ScopeActivityReader;
      readonly clock: Clock;
      readonly ids: IdGenerator;
      readonly logger: { warn: (context: { err: unknown }, message: string) => void };
    },
  ) {}

  async observe(scope: ScopeContext, input: ObservationInput): Promise<void> {
    try {
      await this.record(scope, input);
    } catch (error) {
      this.deps.logger.warn({ err: error }, 'support troubleshooting: shadow observation failed');
    }
  }

  private async record(scope: ScopeContext, input: ObservationInput): Promise<void> {
    if (isSystemContext(scope) || !(await this.shadowEnabled(scope))) return;
    await this.deps.uow.run(scope, async (tx) => {
      if (
        !(await this.deps.activity.scopeIsActive(scope, tx)) ||
        !(await this.shadowEnabled(scope, tx))
      )
        return;
      const now = this.deps.clock.now();
      const existing = await this.deps.repository.active(scope, input.thread, now, tx);
      if (!(await this.currentJob(scope, input, tx))) return;
      const beginsEpisode =
        observeTroubleshootingTurn(
          {},
          {
            latestCustomerText: input.text,
            clientApps: [],
            approvedArticles: [],
          },
        ).symptom !== undefined;
      if (existing === null && !beginsEpisode) return;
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
      await this.deps.repository.recordCustomerTurn(
        scope,
        input.thread,
        episode.id,
        source,
        episode.version,
        now,
        tx,
      );
    });
  }

  private async shadowEnabled(scope: ScopeContext, tx?: TransactionScope): Promise<boolean> {
    return (
      (await this.deps.settings.valueOf<SupportAiTroubleshootingState>(
        scope,
        SUPPORT_AI_TROUBLESHOOTING_STATE_KEY,
        tx,
      )) === 'SHADOW'
    );
  }

  private async currentJob(
    scope: ScopeContext,
    input: ObservationInput,
    tx: TransactionScope,
  ): Promise<boolean> {
    if (input.thread.channel === 'BUSINESS') {
      if (input.business === undefined) return false;
      const job = await this.deps.jobs.findById(scope, input.jobId, tx);
      return (
        job?.kind === 'AUTO_DECISION' &&
        job.state === 'QUEUED' &&
        job.conversationId === input.thread.threadId &&
        job.controlEpoch === input.thread.epoch &&
        job.attempts === input.attempts &&
        job.triggerTelegramMessageId === input.business.telegramId &&
        job.triggerContentVersion === input.business.version
      );
    }
    if (input.business !== undefined) return false;
    const job = await this.deps.tickets.queued(scope, input.thread.threadId, tx);
    return (
      job?.id === input.jobId &&
      job.triggerMessageId === input.messageId &&
      job.attempts === input.attempts &&
      job.epoch === input.thread.epoch
    );
  }
}
