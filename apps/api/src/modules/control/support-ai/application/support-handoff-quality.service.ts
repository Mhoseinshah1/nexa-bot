import {
  CONTROL_ERROR_CODES,
  PLATFORM_ERROR_CODES,
  SUPPORT_AI_HANDOFF_LABEL_ERRORS,
  SUPPORT_AI_HANDOFF_QUALITY_KEY,
  businessHandoffWireReason,
  errors,
  uuidV7Schema,
  type ActorContext,
  type IdempotencyStore,
  type SupportAiHandoffLabelRequest,
  type SupportAiHandoffLabelResponse,
  type TenantContext,
} from '@nexa/contracts';
import {
  recordMutationDenial,
  runAuthorizedMutation,
  type AuthorizedMutationDeps,
} from '../../../platform/access/application/authorized-mutation.js';
import { rememberOnce } from '../../../platform/idempotency/application/remember-once.js';
import { hashRequest } from '../../../platform/idempotency/infrastructure/drizzle-idempotency-store.js';
import type { SettingsResolver } from '../../settings/application/settings-resolver.js';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import {
  handoffQuality,
  type SupportHandoffQualityEvidence,
} from '../domain/support-handoff-quality.js';
import { SUPPORT_AI_ASSIST_PERMISSION } from './support-assist.service.js';

export type SupportHandoffQualityRecord = SupportHandoffQualityEvidence & {
  readonly id: string;
  readonly occurred_at: string | Date;
};

interface HandoffQualityWriter {
  lock(
    scope: TenantContext,
    id: string,
    tx: TransactionScope,
  ): Promise<SupportHandoffQualityRecord | null>;
  label(
    scope: TenantContext,
    id: string,
    label: SupportAiHandoffLabelRequest['label'],
    tx: TransactionScope,
  ): Promise<boolean>;
}

export interface BusinessHandoffQualityRecords extends HandoffQualityWriter {
  read(
    scope: TenantContext,
    ids: readonly string[],
  ): Promise<readonly SupportHandoffQualityRecord[]>;
}

export interface TicketHandoffQualityRecords extends HandoffQualityWriter {
  read(scope: TenantContext, ticketId: string): Promise<readonly SupportHandoffQualityRecord[]>;
}

export class SupportHandoffQualityService {
  constructor(
    private readonly deps: AuthorizedMutationDeps & {
      readonly business: BusinessHandoffQualityRecords;
      readonly ticket: TicketHandoffQualityRecords;
      readonly settings: Pick<SettingsResolver, 'valueOf'>;
      readonly idempotency: IdempotencyStore;
      readonly scopeActivity: ScopeActivityReader;
    },
  ) {}

  async forBusiness(scope: TenantContext, ids: readonly string[]) {
    const records = await this.deps.business.read(scope, ids);
    return {
      handoffQualityEnabled: await this.deps.settings.valueOf<boolean>(
        scope,
        SUPPORT_AI_HANDOFF_QUALITY_KEY,
      ),
      handoffs: new Map(records.map((row) => [row.id, handoffQuality(row)])),
    };
  }

  async forTicket(scope: TenantContext, ticketId: string) {
    const records = await this.deps.ticket.read(scope, ticketId);
    return {
      handoffQualityEnabled: await this.deps.settings.valueOf<boolean>(
        scope,
        SUPPORT_AI_HANDOFF_QUALITY_KEY,
      ),
      nativeHandoffs: records.map((row) => ({
        id: row.id,
        reason: businessHandoffWireReason(row.reason),
        reasonDetail: row.reason,
        occurredAt: new Date(row.occurred_at).toISOString(),
        quality: handoffQuality(row),
      })),
    };
  }

  async label(
    scope: TenantContext,
    actor: ActorContext,
    handoffId: string,
    input: SupportAiHandoffLabelRequest,
  ) {
    const action = 'support_ai.handoff.label';
    const id = uuidV7Schema.safeParse(handoffId);
    const business = input.channel === 'BUSINESS';
    const records = business ? this.deps.business : this.deps.ticket;
    const entityType = business ? 'BusinessConversationEscalation' : 'SupportAiTicketJob';
    const denial = { action, entityType, entityId: id.success ? id.data : null };
    const viewPermission = business ? 'business_chats.view' : 'tickets.view';
    const key = input.idempotencyKey;
    const hash = hashRequest({
      action,
      handoffId: handoffId.toLowerCase(),
      channel: input.channel,
      label: input.label,
    });
    return runAuthorizedMutation(
      this.deps,
      scope,
      actor,
      SUPPORT_AI_ASSIST_PERMISSION,
      denial,
      async (tx) => {
        await this.deps.guard.check(scope, actor, viewPermission, tx);
        if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) {
          throw errors.notFound(
            PLATFORM_ERROR_CODES.TENANT_NOT_FOUND,
            'This scope is not accepting work.',
          );
        }
        if (!id.success)
          throw errors.notFound(
            SUPPORT_AI_HANDOFF_LABEL_ERRORS.NOT_FOUND,
            'No such support handoff.',
          );
        const row = await records.lock(scope, id.data, tx);
        if (row === null)
          throw errors.notFound(
            SUPPORT_AI_HANDOFF_LABEL_ERRORS.NOT_FOUND,
            'No such support handoff.',
          );
        const replay = await this.deps.idempotency.find<SupportAiHandoffLabelResponse>(
          scope,
          actor.surface,
          key,
          hash,
          tx,
        );
        if (replay !== null) return replay.result;
        if (
          !(await this.deps.settings.valueOf<boolean>(
            scope,
            SUPPORT_AI_HANDOFF_QUALITY_KEY,
            tx,
            true,
          ))
        ) {
          throw errors.conflict(
            CONTROL_ERROR_CODES.INVALID_VALUE,
            'Support handoff labelling is disabled.',
          );
        }
        const before = handoffQuality(row);
        if (before.source !== 'OPERATOR') {
          throw errors.conflict(
            CONTROL_ERROR_CODES.INVALID_VALUE,
            'This handoff is not eligible for operator labelling.',
          );
        }
        const after = { source: before.source, label: input.label } as const;
        const result = { quality: after, changed: before.label !== after.label };
        await rememberOnce(this.deps.idempotency, scope, actor.surface, key, hash, result, tx);
        if (!result.changed) return result;
        if (!(await records.label(scope, row.id, after.label, tx))) {
          throw errors.notFound(
            SUPPORT_AI_HANDOFF_LABEL_ERRORS.NOT_FOUND,
            'No such support handoff.',
          );
        }
        await this.deps.audit.record(
          scope,
          actor,
          { ...denial, before, after, result: 'SUCCESS' },
          tx,
        );
        return result;
      },
    ).catch(async (error: unknown) => {
      await recordMutationDenial(this.deps, scope, actor, viewPermission, denial, error);
      throw error;
    });
  }
}
