import {
  isSystemContext,
  SUPPORT_AI_TROUBLESHOOTING_STATE_KEY,
  SUPPORT_AI_TROUBLESHOOTING_USAGE_AGE_KEY,
  supportTroubleshootingAccountSchema,
  supportTroubleshootingOperatorViewSchema,
  type ActorContext,
  type Clock,
  type ScopeContext,
  type SupportAiTroubleshootingState,
  type SupportTroubleshootingOperatorView,
  type SupportTroubleshootingAccount,
  type UnitOfWork,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import { BUSINESS_CHATS_VIEW_PERMISSION } from '../../../commerce/business-chats/application/business-conversation.service.js';
import { SERVICE_VIEW_PERMISSION } from '../../../commerce/provisioning/application/service-admin.service.js';
import { nextTroubleshootingQuestion } from '../domain/troubleshooting.js';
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
      readonly guard: Pick<PermissionGuard, 'check' | 'has'>;
      readonly uow: UnitOfWork<TransactionScope>;
      readonly clock: Clock;
    },
  ) {}

  async read(
    scope: ScopeContext,
    actor: ActorContext,
    channel: TroubleshootingThread['channel'],
    threadId: string,
  ): Promise<
    | {
        readonly troubleshooting: SupportTroubleshootingOperatorView;
        readonly troubleshootingAccount?: SupportTroubleshootingAccount;
      }
    | undefined
  > {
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
    const result = await this.deps.uow.runSnapshot(scope, async (tx) => {
      const canViewServices = await this.deps.guard.has(scope, actor, SERVICE_VIEW_PERMISSION, tx);
      const maximumUsageAgeMs = canViewServices
        ? (await this.deps.settings.valueOf<number>(
            scope,
            SUPPORT_AI_TROUBLESHOOTING_USAGE_AGE_KEY,
            tx,
          )) * 60_000
        : undefined;
      return this.deps.reader.operatorEvidence(
        scope,
        channel,
        threadId,
        this.deps.clock.now(),
        tx,
        maximumUsageAgeMs,
      );
    });
    if (result === null) return undefined;
    const { evidence, app, observedAt, account, nextCheck } = result;
    const safeApp =
      app !== undefined &&
      app.trim().length > 0 &&
      app.length <= 120 &&
      detectSensitive(app).length === 0
        ? app
        : undefined;
    const { clientAppId: _appId, ...withoutApp } = evidence;
    const currentQuestion =
      nextCheck === 'ACCOUNT' || nextCheck === 'CHOOSE_SERVICE'
        ? nextCheck
        : nextTroubleshootingQuestion({
            linked: true,
            needsServiceChoice: false,
            evidence: safeApp === undefined ? withoutApp : evidence,
            visionEnabled: false,
          });
    const view = supportTroubleshootingOperatorViewSchema.safeParse({
      observedAt: observedAt.toISOString(),
      platform: evidence.platform,
      network: evidence.network,
      symptom: evidence.symptom,
      nextCheck: currentQuestion ?? undefined,
      app: safeApp,
      errorsMatched: evidence.errorReferences?.length ?? 0,
      steps:
        evidence.steps?.map(({ number, author, result }) => ({ number, author, result })) ?? [],
    });
    if (!view.success) return undefined;
    const approvedAccount = supportTroubleshootingAccountSchema.safeParse(account);
    return {
      troubleshooting: view.data,
      ...(approvedAccount.success ? { troubleshootingAccount: approvedAccount.data } : {}),
    };
  }
}
