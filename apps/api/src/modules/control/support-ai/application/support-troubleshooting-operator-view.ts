import {
  isSystemContext,
  SUPPORT_AI_TROUBLESHOOTING_STATE_KEY,
  supportTroubleshootingOperatorViewSchema,
  type ActorContext,
  type Clock,
  type ScopeContext,
  type SupportAiTroubleshootingState,
  type SupportTroubleshootingOperatorView,
  type UnitOfWork,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import { BUSINESS_CHATS_VIEW_PERMISSION } from '../../../commerce/business-chats/application/business-conversation.service.js';
import { TICKETS_VIEW_PERMISSION } from '../../../commerce/tickets/application/ticket-category.service.js';
import type { PermissionGuard } from '../../../platform/access/application/permission-guard.js';
import type { SettingsResolver } from '../../settings/application/settings-resolver.js';
import { detectSensitive } from '../../support-knowledge/domain/scrubber.js';
import type {
  DrizzleSupportTroubleshootingRepository,
  TroubleshootingThread,
} from '../infrastructure/drizzle-support-troubleshooting.repository.js';

export class SupportTroubleshootingOperatorViewService {
  constructor(
    private readonly deps: {
      readonly reader: Pick<
        DrizzleSupportTroubleshootingRepository,
        'operatorEvidence' | 'lockShadowMode'
      >;
      readonly settings: Pick<SettingsResolver, 'valueOf'>;
      readonly guard: Pick<PermissionGuard, 'check'>;
      readonly uow: UnitOfWork<TransactionScope>;
      readonly clock: Clock;
    },
  ) {}

  async read(
    scope: ScopeContext,
    actor: ActorContext,
    channel: TroubleshootingThread['channel'],
    threadId: string,
  ): Promise<SupportTroubleshootingOperatorView | undefined> {
    if (isSystemContext(scope)) return undefined;
    await this.deps.guard.check(
      scope,
      actor,
      channel === 'BUSINESS' ? BUSINESS_CHATS_VIEW_PERMISSION : TICKETS_VIEW_PERMISSION,
    );
    const mode = await this.deps.settings.valueOf<SupportAiTroubleshootingState>(
      scope,
      SUPPORT_AI_TROUBLESHOOTING_STATE_KEY,
    );
    if (mode !== 'SHADOW') return undefined;
    const result = await this.deps.uow.run(scope, async (tx) => {
      if (!(await this.deps.reader.lockShadowMode(scope, tx))) return null;
      return this.deps.reader.operatorEvidence(scope, channel, threadId, this.deps.clock.now(), tx);
    });
    if (result === null) return undefined;
    const { evidence, app, observedAt } = result;
    const view = supportTroubleshootingOperatorViewSchema.safeParse({
      observedAt: observedAt.toISOString(),
      platform: evidence.platform,
      network: evidence.network,
      symptom: evidence.symptom,
      shadowAssessment: evidence.shadowAssessment,
      app:
        app !== undefined &&
        app.trim().length > 0 &&
        app.length <= 120 &&
        detectSensitive(app).length === 0
          ? app
          : undefined,
      errorsMatched: evidence.errorReferences?.length ?? 0,
      steps:
        evidence.steps?.map(({ number, author, result }) => ({ number, author, result })) ?? [],
    });
    return view.success ? view.data : undefined;
  }
}
