import { createHash, randomBytes } from 'node:crypto';
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  lt,
  lte,
  ne,
  or,
  sql,
  type SQLWrapper,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import {
  SUPPORT_AI_SESSION_INACTIVITY_SECONDS,
  SUPPORT_AI_TROUBLESHOOTING_STATE_KEY,
  SUPPORT_AI_TROUBLESHOOTING_DISPATCH_KEY,
  SUPPORT_KNOWLEDGE_LIMITS,
  supportTroubleshootingEvidenceSchema,
  supportTroubleshootingFailedStepSourceSchema,
  type SupportTroubleshootingEvidence,
  type SupportTroubleshootingReplyKind,
  type ServiceState,
  type TenantContext,
} from '@nexa/contracts';
import {
  deliveredTroubleshootingStep,
  hasUnresolvedTroubleshootingTarget,
  nextTroubleshootingQuestion,
  namedTroubleshootingService,
  observeTroubleshootingTurn,
  recordedTroubleshootingStepResult,
  repeatsFailedAdvice,
  troubleshootingAccount,
  troubleshootingUsageIsFresh,
  withdrawnTroubleshootingService,
} from '../domain/troubleshooting.js';
import type { TroubleshootingDispatchProof } from '../domain/payment-dispatch-proof.js';
import { serviceTitleSql } from '../../../commerce/provisioning/infrastructure/service-title-sql.js';
import type { DrizzleSupportAiTicketRepository } from './drizzle-support-ai-ticket.repository.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';
import {
  auditLogs,
  businessConversationEscalations,
  businessConversations,
  businessMessages,
  businessOutboundMessages,
  clientApps,
  customerNotifications,
  orders,
  products,
  services,
  settingValues,
  supportAiJobs,
  supportKnowledgeArticles,
  supportTroubleshootingEpisodes,
  ticketMessages,
  tickets,
} from '../../../../infrastructure/persistence/schema.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';

type Episode = typeof supportTroubleshootingEpisodes.$inferSelect;

export interface TroubleshootingThread {
  readonly channel: 'BUSINESS' | 'TICKET';
  readonly threadId: string;
  readonly customerId: string;
  readonly epoch: number;
}

export interface TroubleshootingJobProof {
  readonly thread: TroubleshootingThread;
  readonly jobId: string;
  readonly messageId: string;
  readonly attempts: number;
  readonly claimedUntil: Date | null | undefined;
  readonly dispatchClaimToken?: string | null | undefined;
  readonly business?: { readonly telegramId: number; readonly version: number };
  readonly newQuestion?: true;
  readonly text?: string;
}

const PAGE_SIZE = 5;
const SELECTION_LIFETIME_MS = 10 * 60_000;
const emptyOffer = {
  offeredServiceIds: [] as string[],
  selectionHash: null,
  selectionExpiresAt: null,
};

@ScopeBound()
export class DrizzleSupportTroubleshootingRepository {
  constructor(
    private readonly ticketRepository: Pick<
      DrizzleSupportAiTicketRepository,
      | 'lockTroubleshootingThread'
      | 'lockObservationClaim'
      | 'hold'
      | 'operatorTroubleshootingEpisode'
      | 'priorNativeTroubleshootingReply'
    >,
  ) {}

  private async lockCurrentThread(
    tx: TransactionScope,
    tenantId: string,
    thread: TroubleshootingThread,
    botInstanceId: string | null,
  ): Promise<boolean> {
    if (thread.channel === 'BUSINESS') {
      const table = businessConversations;
      const [row] = await tx.tx
        .select({ id: table.id })
        .from(table)
        .where(
          and(
            eq(table.tenantId, tenantId),
            eq(table.id, thread.threadId),
            eq(table.customerId, thread.customerId),
            eq(table.controlEpoch, thread.epoch),
            eq(table.state, 'AI_ACTIVE'),
            botInstanceId === null ? undefined : eq(table.botInstanceId, botInstanceId),
          ),
        )
        .for('update');
      return row !== undefined;
    }
    return this.ticketRepository.lockTroubleshootingThread(tenantId, thread, botInstanceId, tx);
  }

  /** Lock both owner controls. Staged SHADOW observations never become live replies. */
  async lockLiveMode(
    scope: TenantContext,
    tx: TransactionScope,
    lock = true,
  ): Promise<Date | null> {
    const query = tx.tx
      .select({
        key: settingValues.settingKey,
        value: settingValues.value,
        at: settingValues.updatedAt,
      })
      .from(settingValues)
      .where(
        and(
          eq(settingValues.tenantId, requireTenantId(scope)),
          inArray(settingValues.settingKey, [
            SUPPORT_AI_TROUBLESHOOTING_STATE_KEY,
            SUPPORT_AI_TROUBLESHOOTING_DISPATCH_KEY,
          ]),
        ),
      )
      .orderBy(asc(settingValues.settingKey));
    const rows = await (lock ? query.for('share') : query);
    const mode = rows.find(({ key }) => key === SUPPORT_AI_TROUBLESHOOTING_STATE_KEY);
    const gate = rows.find(({ key }) => key === SUPPORT_AI_TROUBLESHOOTING_DISPATCH_KEY);
    return mode?.value === 'ON' && gate?.value === true
      ? new Date(Math.max(mode.at.getTime(), gate.at.getTime()))
      : null;
  }

  async currentReply(
    scope: TenantContext,
    thread: TroubleshootingThread,
    episodeId: string,
    liveSince: Date,
    maximumUsageAgeMs: number,
    now: Date,
    tx: TransactionScope,
    postedReplyId?: string,
  ): Promise<TroubleshootingDispatchProof | null> {
    const tenantId = requireTenantId(scope);
    const episode = await this.lockEpisode(scope, thread, episodeId, tx);
    const source = episode?.evidence.customerTurn;
    if (episode === null || source === undefined || episode.openedAt < liveSince) return null;
    if (postedReplyId !== undefined) {
      if (thread.channel !== 'TICKET') return null;
      const m = ticketMessages;
      const [reply, trigger] = await tx.tx
        .select({ id: m.id, sender: m.senderType })
        .from(m)
        .where(and(eq(m.tenantId, tenantId), eq(m.ticketId, thread.threadId)))
        .orderBy(desc(m.seq))
        .limit(2);
      if (
        reply?.id !== postedReplyId ||
        reply.sender !== 'AI' ||
        trigger?.id !== source.messageId ||
        trigger.sender !== 'CUSTOMER'
      )
        return null;
    }
    const turn = await currentTurn(
      tx,
      tenantId,
      thread,
      {
        messageId: source.messageId,
        ...(source.businessVersion === undefined
          ? {}
          : { businessVersion: source.businessVersion }),
      },
      postedReplyId === undefined,
      postedReplyId !== undefined,
    );
    if (turn?.text == null || turn.at < liveSince || turn.at > now) return null;
    if (episode.evidence.symptom === undefined) return null;
    const service = await this.selectedService(scope, thread, episodeId, tx);
    const account =
      service === null ? null : troubleshootingAccount({ ...service, now }, maximumUsageAgeMs);
    let kind: SupportTroubleshootingReplyKind | null;
    if (account === 'EXPIRED' || account === 'EXHAUSTED' || account === 'PENDING') {
      kind = account;
    } else if (account === null) {
      const owned = await ownedServiceCandidates(tx, tenantId, thread.customerId);
      kind = owned.length > 0 ? 'CHOOSE_SERVICE' : 'ACCOUNT_UNVERIFIED';
    } else if (account !== 'CURRENT_ACCOUNT') {
      kind = 'ACCOUNT_UNVERIFIED';
    } else {
      const next = nextTroubleshootingQuestion({
        linked: true,
        needsServiceChoice: false,
        evidence: await this.currentQuestionEvidence(tx, tenantId, episode.evidence),
        visionEnabled: false,
      });
      kind = next === 'LINK_ACCOUNT' || next === 'SCREENSHOT' ? null : next;
    }
    return kind === null
      ? null
      : {
          version: 1,
          kind: 'TROUBLESHOOTING',
          episodeId,
          revision: episode.version,
          customerId: thread.customerId,
          epoch: thread.epoch,
          sourceMessageId: source.messageId,
          sourceVersion: source.businessVersion ?? null,
          replyKind: kind,
          serviceId: service?.id ?? null,
        };
  }

  private async currentQuestionEvidence(
    tx: TransactionScope,
    tenantId: string,
    evidence: SupportTroubleshootingEvidence,
  ): Promise<SupportTroubleshootingEvidence> {
    const { clientAppId, errorReferences, ...observations } = evidence;
    const c = clientApps;
    const currentApp =
      clientAppId === undefined
        ? undefined
        : (
            await tx.tx
              .select({ id: c.id })
              .from(c)
              .where(and(eq(c.tenantId, tenantId), eq(c.id, clientAppId), eq(c.status, 'ENABLED')))
              .for('share')
          )[0]?.id;
    const article = supportKnowledgeArticles;
    const references = errorReferences ?? [];
    const currentRevisions =
      references.length === 0
        ? []
        : await tx.tx
            .select({
              id: article.id,
              revision: article.revision,
              metadata: article.portableMetadata,
            })
            .from(article)
            .where(
              and(
                eq(article.tenantId, tenantId),
                eq(article.state, 'APPROVED'),
                eq(article.enabled, true),
                inArray(article.id, [...new Set(references.map(({ articleId }) => articleId))]),
              ),
            )
            .orderBy(asc(article.id))
            .for('share');
    return {
      ...observations,
      ...(currentApp === undefined ? {} : { clientAppId: currentApp }),
      errorReferences: references.filter((reference) =>
        currentRevisions.some(
          ({ id, revision, metadata }) =>
            id === reference.articleId &&
            revision === reference.revision &&
            metadata?.automation === 'AUTOMATIC' &&
            metadata.errorSignatures?.[reference.ordinal] !== undefined,
        ),
      ),
    };
  }

  /** A stamped question may reach the customer even when its outcome is still uncertain. */
  async priorReplyMayHaveArrived(
    scope: TenantContext,
    thread: TroubleshootingThread,
    proof: TroubleshootingDispatchProof,
    tx: TransactionScope,
  ): Promise<boolean> {
    if (thread.channel === 'TICKET')
      return this.ticketRepository.priorNativeTroubleshootingReply(
        scope,
        thread.threadId,
        proof,
        tx,
      );
    const tenantId = requireTenantId(scope);
    const sameSlot = (column: SQLWrapper) => sql`
      ${column}->>'kind' = 'TROUBLESHOOTING'
      AND ${column}->>'episodeId' = ${proof.episodeId}
      AND ${column}->>'replyKind' = ${proof.replyKind}
      AND ${column}->>'customerId' = ${thread.customerId}
      AND (${column}->>'serviceId') IS NOT DISTINCT FROM ${proof.serviceId}::text
    `;
    const result = await tx.tx.execute<{ present: boolean }>(
      sql`
        SELECT EXISTS (
          SELECT 1 FROM support_ai_jobs j
          JOIN business_outbound_messages o ON o.tenant_id = j.tenant_id AND o.id = j.sent_outbound_id
            AND o.conversation_id = j.conversation_id AND o.control_epoch = j.control_epoch
          WHERE j.tenant_id = ${tenantId}::uuid AND j.conversation_id = ${thread.threadId}::uuid
            AND j.control_epoch = ${thread.epoch} AND j.state = 'SENT' AND o.origin = 'AUTO'
            AND o.state IN ('DELIVERED', 'PENDING', 'UNCONFIRMED') AND o.send_started_at IS NOT NULL AND ${sameSlot(sql`j.payment_dispatch_proof`)}
        ) AS present
      `,
    );
    return result.rows[0]?.present === true;
  }

  async verifiedTechnicalFollowup(
    scope: TenantContext,
    thread: TroubleshootingThread,
    source: { readonly messageId: string; readonly businessVersion?: number },
    liveSince: Date,
    maximumUsageAgeMs: number,
    now: Date,
    tx: TransactionScope,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const active = await this.active(scope, thread, now, tx);
    if (active === null || active.openedAt < liveSince) return false;
    const episode = await this.lockEpisode(scope, thread, active.id, tx);
    const failed = supportTroubleshootingFailedStepSourceSchema.safeParse(
      episode?.failedStepSource,
    );
    if (
      episode === null ||
      !failed.success ||
      failed.data.messageId !== source.messageId ||
      failed.data.businessVersion !== source.businessVersion ||
      episode.evidence.symptom === undefined
    )
      return false;
    const turn = await currentTurn(tx, tenantId, thread, source);
    if (
      turn?.text == null ||
      turn.at < liveSince ||
      turn.at > now ||
      recordedTroubleshootingStepResult(turn.text) !== 'FAILED'
    )
      return false;
    const service = await this.selectedService(scope, thread, episode.id, tx);
    if (
      service === null ||
      troubleshootingAccount({ ...service, now }, maximumUsageAgeMs) !== 'CURRENT_ACCOUNT'
    )
      return false;
    const prior = await priorDeliveredAdvice(tx, tenantId, thread, turn, true);
    if (
      prior === null ||
      (thread.channel === 'BUSINESS' && prior.businessEpoch !== thread.epoch) ||
      prior.at < episode.openedAt ||
      prior.at >= turn.originalAt ||
      prior.at.toISOString() !== failed.data.recordedAt
    )
      return false;
    const a = supportKnowledgeArticles;
    const [article] = await tx.tx
      .select({
        id: a.id,
        revision: a.revision,
        portableMetadata: a.portableMetadata,
      })
      .from(a)
      .where(
        and(
          eq(a.tenantId, tenantId),
          eq(a.id, failed.data.articleId),
          eq(a.revision, failed.data.revision),
          eq(a.state, 'APPROVED'),
          eq(a.enabled, true),
          sql`(${a.reviewDueAt} IS NULL OR (${a.reviewDueAt} > ${now.toISOString()}::timestamptz AND ${a.reviewedRevision} = ${a.revision}))`,
        ),
      )
      .for('share');
    if (article === undefined) return false;
    const step = deliveredTroubleshootingStep(prior, [
      { ...article, portableMetadata: article.portableMetadata ?? undefined },
    ]);
    return step?.number === failed.data.number;
  }

  /** Disable and evidence writes serialize on the same owner setting row. */
  async lockShadowMode(scope: TenantContext, tx: TransactionScope): Promise<boolean> {
    return this.shadowModeIsActive(scope, tx, true);
  }

  private async shadowModeIsActive(
    scope: TenantContext,
    tx: TransactionScope,
    lock: boolean,
  ): Promise<boolean> {
    const query = tx.tx
      .select({ value: settingValues.value })
      .from(settingValues)
      .where(
        and(
          eq(settingValues.tenantId, requireTenantId(scope)),
          eq(settingValues.settingKey, SUPPORT_AI_TROUBLESHOOTING_STATE_KEY),
        ),
      );
    const [setting] = await (lock ? query.for('share') : query);
    return setting?.value === 'SHADOW';
  }

  async lockObservationJob(
    scope: TenantContext,
    proof: TroubleshootingJobProof,
    tx: TransactionScope,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const { thread, business, claimedUntil } = proof;
    if (
      claimedUntil == null ||
      (thread.channel === 'BUSINESS') !== (business !== undefined) ||
      !(await this.lockCurrentThread(tx, tenantId, thread, scope.botInstanceId))
    )
      return false;

    // Thread before job, consistent with human takeover and final send. Recheck the
    // deadline after waiting for the lock and include the original exact lease.
    const job =
      business === undefined
        ? await this.ticketRepository.lockObservationClaim(
            tenantId,
            { ...proof, thread, claimedUntil },
            tx,
          )
        : await tx.tx
            .select({ id: supportAiJobs.id })
            .from(supportAiJobs)
            .where(
              and(
                eq(supportAiJobs.tenantId, tenantId),
                eq(supportAiJobs.conversationId, thread.threadId),
                eq(supportAiJobs.id, proof.jobId),
                eq(supportAiJobs.triggerTelegramMessageId, business.telegramId),
                eq(supportAiJobs.triggerContentVersion, business.version),
                eq(supportAiJobs.controlEpoch, thread.epoch),
                eq(supportAiJobs.kind, 'AUTO_DECISION'),
                eq(supportAiJobs.state, 'QUEUED'),
                eq(supportAiJobs.attempts, proof.attempts),
                eq(supportAiJobs.claimedUntil, claimedUntil),
                sql`${supportAiJobs.dispatchClaimToken} IS NOT DISTINCT FROM ${proof.dispatchClaimToken ?? null}::uuid`,
              ),
            )
            .for('share');
    if (typeof job === 'boolean' ? !job : job.length !== 1) return false;
    if (business !== undefined) {
      const table = businessMessages;
      const [message] = await tx.tx
        .select({ id: table.id })
        .from(table)
        .where(
          and(
            eq(table.tenantId, tenantId),
            eq(table.conversationId, thread.threadId),
            eq(table.id, proof.messageId),
            eq(table.origin, 'INBOUND'),
            eq(table.telegramMessageId, business.telegramId),
            eq(table.contentVersion, business.version),
          ),
        )
        .for('share');
      if (message === undefined) return false;
    }
    return this.observationLeaseIsLive(claimedUntil, tx);
  }

  async observationLeaseIsLive(claimedUntil: Date, tx: TransactionScope): Promise<boolean> {
    const { rows } = await tx.tx.execute<{ current: boolean }>(
      sql`SELECT clock_timestamp() < ${claimedUntil.toISOString()}::timestamptz AS current`,
    );
    return rows[0]?.current === true;
  }

  async active(
    scope: TenantContext,
    thread: TroubleshootingThread,
    now: Date,
    tx: TransactionScope,
  ): Promise<Episode | null> {
    const tenantId = requireTenantId(scope);
    if (!(await this.lockCurrentThread(tx, tenantId, thread, scope.botInstanceId))) return null;
    const table = supportTroubleshootingEpisodes;
    const [episode] = await tx.tx
      .select()
      .from(table)
      .where(
        and(
          eq(table.tenantId, tenantId),
          eq(table.customerId, thread.customerId),
          threadWhere(thread),
          isNull(table.closedAt),
          gte(
            table.lastActivityAt,
            new Date(now.getTime() - SUPPORT_AI_SESSION_INACTIVITY_SECONDS * 1000),
          ),
        ),
      )
      .for('update');
    return episode ?? null;
  }

  /** A repeat refusal uses only the native turn and an earlier delivered instruction. */
  async matchesCurrentFailedAdvice(
    scope: TenantContext,
    thread: TroubleshootingThread,
    source: { readonly messageId: string; readonly businessVersion?: number },
    reply: string,
    since: Date | null,
    now: Date,
    tx: TransactionScope,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    if (!(await this.lockCurrentThread(tx, tenantId, thread, scope.botInstanceId))) return false;
    const turn = await currentTurn(tx, tenantId, thread, source);
    if (
      turn?.text == null ||
      turn.at > now ||
      recordedTroubleshootingStepResult(turn.text) !== 'FAILED'
    )
      return false;
    const prior = await priorDeliveredAdvice(tx, tenantId, thread, turn, true);
    if (
      prior === null ||
      prior.at >= turn.originalAt ||
      prior.at.getTime() < now.getTime() - SUPPORT_AI_SESSION_INACTIVITY_SECONDS * 1000 ||
      !repeatsFailedAdvice(reply, prior.text)
    )
      return false;
    if (prior.author === 'AI') return since === null || prior.at >= since;
    if (thread.channel === 'BUSINESS') {
      if (prior.businessEpoch === thread.epoch) return true;
      const [handback] = await tx.tx
        .select({ id: auditLogs.id })
        .from(auditLogs)
        .where(
          and(
            eq(auditLogs.tenantId, tenantId),
            eq(auditLogs.entityType, 'BusinessConversation'),
            eq(auditLogs.entityId, thread.threadId),
            eq(auditLogs.action, 'business_chat.resume'),
            inArray(auditLogs.actorType, ['WEB_ADMIN', 'TELEGRAM_ADMIN']),
            eq(auditLogs.result, 'SUCCESS'),
            gte(auditLogs.occurredAt, prior.at),
            lte(auditLogs.occurredAt, turn.originalAt),
            sql`${auditLogs.before}->>'state' = 'HUMAN_ACTIVE'
            AND ${auditLogs.before}->>'controlEpoch' = ${String(thread.epoch - 1)}
            AND ${auditLogs.after}->>'state' = 'AI_ACTIVE'
            AND ${auditLogs.after}->>'controlEpoch' = ${String(thread.epoch)}`,
          ),
        )
        .limit(1);
      return handback !== undefined;
    }
    if (since !== null && prior.at >= since) return true;
    const hold = await this.ticketRepository.hold(scope, thread.threadId, tx);
    return (
      hold?.state === 'AI_ACTIVE' &&
      hold.epoch === thread.epoch &&
      hold.heldAt > prior.at &&
      hold.heldAt <= now
    );
  }

  async operatorEvidence(
    scope: TenantContext,
    channel: TroubleshootingThread['channel'],
    threadId: string,
    now: Date,
    tx: TransactionScope,
    maximumUsageAgeMs?: number,
  ) {
    if (
      !(await this.shadowModeIsActive(scope, tx, false)) &&
      (await this.lockLiveMode(scope, tx, false)) === null
    )
      return null;
    const tenantId = requireTenantId(scope);
    const episodes = supportTroubleshootingEpisodes;
    const c = businessConversations;
    const h = businessConversationEscalations;
    const cutoff = new Date(now.getTime() - SUPPORT_AI_SESSION_INACTIVITY_SECONDS * 1000);
    const filter = and(
      eq(episodes.tenantId, tenantId),
      isNull(episodes.closedAt),
      gte(episodes.lastActivityAt, cutoff),
    );
    const [row] =
      channel === 'BUSINESS'
        ? await tx.tx
            .select({ episode: episodes })
            .from(c)
            .leftJoin(
              h,
              and(
                eq(h.tenantId, c.tenantId),
                eq(h.conversationId, c.id),
                eq(h.controlEpoch, c.controlEpoch),
              ),
            )
            .innerJoin(
              episodes,
              and(
                eq(episodes.tenantId, c.tenantId),
                eq(episodes.conversationId, c.id),
                eq(episodes.customerId, c.customerId),
                sql`(${episodes.controlEpoch} = ${c.controlEpoch} OR
              (${c.state} = 'HANDOFF_REQUIRED' AND ${h.id} IS NOT NULL AND
                ${episodes.controlEpoch} = ${h.controlEpoch} - 1 AND ${episodes.lastActivityAt} <= ${h.createdAt}))`,
              ),
            )
            .where(
              and(
                filter,
                eq(c.id, threadId),
                scope.botInstanceId === null ? undefined : eq(c.botInstanceId, scope.botInstanceId),
              ),
            )
            .orderBy(desc(episodes.controlEpoch))
            .limit(1)
        : await this.ticketRepository.operatorTroubleshootingEpisode(scope, threadId, cutoff, tx);
    const episode = row?.episode;
    if (episode === undefined) return null;
    const parsed = supportTroubleshootingEvidenceSchema.safeParse(episode.evidence);
    if (!parsed.success || parsed.data.customerTurn === undefined) return null;
    const thread = {
      channel,
      threadId,
      customerId: episode.customerId,
      epoch: episode.controlEpoch,
    };
    const source = parsed.data.customerTurn;
    const current = await currentTurn(
      tx,
      tenantId,
      thread,
      {
        messageId: source.messageId,
        ...(source.businessVersion === undefined
          ? {}
          : { businessVersion: source.businessVersion }),
      },
      false,
    );
    if (current?.text == null) return null;
    const app =
      parsed.data.clientAppId === undefined
        ? undefined
        : (
            await tx.tx
              .select({ name: clientApps.name })
              .from(clientApps)
              .where(
                and(
                  eq(clientApps.tenantId, tenantId),
                  eq(clientApps.id, parsed.data.clientAppId),
                  eq(clientApps.status, 'ENABLED'),
                ),
              )
              .limit(1)
          )[0]?.name;
    const observation = { evidence: parsed.data, observedAt: current.at, app };
    if (maximumUsageAgeMs === undefined) {
      return {
        ...observation,
        account: undefined,
        nextCheck: hasUnresolvedTroubleshootingTarget(parsed.data)
          ? ('ACCOUNT' as const)
          : parsed.data.shadowAssessment?.next,
      };
    }
    const named =
      episode.selectedServiceId === null ? namedTroubleshootingService(current.text) : null;
    const candidates = await ownedServiceCandidates(
      tx,
      tenantId,
      thread.customerId,
      episode.selectedServiceId ?? undefined,
      false,
    );
    const outstanding =
      (episode.selectionHash !== null &&
        (episode.selectionExpiresAt?.getTime() ?? 0) > now.getTime()) ||
      hasUnresolvedTroubleshootingTarget(episode.evidence) ||
      named !== null;
    const [service] =
      candidates.length === 1 && (episode.selectedServiceId !== null || !outstanding)
        ? candidates
        : [];
    if (service === undefined) {
      const needsChoice = candidates.length > 1 || (candidates.length > 0 && outstanding);
      return {
        ...observation,
        account: undefined,
        nextCheck: needsChoice ? ('CHOOSE_SERVICE' as const) : ('ACCOUNT' as const),
      };
    }
    const status = troubleshootingAccount(
      { ...service, state: service.state as ServiceState, now },
      maximumUsageAgeMs,
    );
    const sampledAt =
      status === 'CURRENT_ACCOUNT' || status === 'EXHAUSTED' ? service.usageSyncedAt : null;
    const freshUsage = troubleshootingUsageIsFresh(sampledAt, now, maximumUsageAgeMs);
    const account = {
      status,
      ...(freshUsage && sampledAt !== null ? { usageVerifiedAt: sampledAt.toISOString() } : {}),
    };
    return {
      ...observation,
      account,
      nextCheck:
        status === 'CURRENT_ACCOUNT' || status === 'UNKNOWN_USAGE'
          ? undefined
          : ('ACCOUNT' as const),
    };
  }

  async open(
    scope: TenantContext,
    thread: TroubleshootingThread,
    id: string,
    now: Date,
    tx: TransactionScope,
    initialSource?: { readonly messageId: string; readonly businessVersion?: number },
  ): Promise<Episode | null> {
    const tenantId = requireTenantId(scope);
    if (!(await this.lockCurrentThread(tx, tenantId, thread, scope.botInstanceId))) return null;
    const initial =
      initialSource === undefined ? null : await currentTurn(tx, tenantId, thread, initialSource);
    if (
      initialSource !== undefined &&
      (initial?.text == null ||
        observeTroubleshootingTurn(
          {},
          { latestCustomerText: initial.text, clientApps: [], approvedArticles: [] },
        ).symptom === undefined ||
        initial.at > now ||
        now.getTime() - initial.originalAt.getTime() >=
          SUPPORT_AI_SESSION_INACTIVITY_SECONDS * 1000)
    )
      return null;
    const table = supportTroubleshootingEpisodes;
    const [current] = await tx.tx
      .select()
      .from(table)
      .where(and(eq(table.tenantId, tenantId), threadWhere(thread), isNull(table.closedAt)));
    if (current !== undefined) {
      const age = now.getTime() - current.lastActivityAt.getTime();
      if (
        current.customerId === thread.customerId &&
        age < SUPPORT_AI_SESSION_INACTIVITY_SECONDS * 1000
      )
        return current;
      await tx.tx
        .update(table)
        .set({ ...emptyOffer, closedAt: now })
        .where(and(eq(table.tenantId, tenantId), eq(table.id, current.id)));
    }
    const [created] = await tx.tx
      .insert(table)
      .values({
        id,
        tenantId,
        customerId: thread.customerId,
        controlEpoch: thread.epoch,
        ...(thread.channel === 'BUSINESS'
          ? { conversationId: thread.threadId }
          : { ticketId: thread.threadId }),
        openedAt: initial?.originalAt ?? now,
        lastActivityAt: now,
      })
      .returning();
    return created ?? null;
  }

  /** A genuine new customer question retires the old target and any pending selection. */
  async closeForNewQuestion(
    scope: TenantContext,
    thread: TroubleshootingThread,
    episodeId: string,
    source: { readonly messageId: string; readonly businessVersion?: number },
    now: Date,
    tx: TransactionScope,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const episode = await this.lockEpisode(scope, thread, episodeId, tx);
    if (episode === null) return false;
    const turn = await currentTurn(tx, tenantId, thread, source);
    if (turn?.text == null || turn.at > now || turn.originalAt < episode.openedAt) return false;
    await this.writeEpisode(episode, { ...emptyOffer, closedAt: now }, tx);
    return true;
  }

  /** Only the locally rendered DTO carries real service labels or the one-use choice challenge. */
  async offer(
    scope: TenantContext,
    thread: TroubleshootingThread,
    episodeId: string,
    now: Date,
    tx: TransactionScope,
    options: { readonly before?: string; readonly maximumUsageAgeMs?: number } = {},
  ) {
    const tenantId = requireTenantId(scope);
    const episode = await this.lockEpisode(scope, thread, episodeId, tx);
    if (episode === null) return null;
    const { before, maximumUsageAgeMs = 0 } = options;
    const anchor = episode.offeredServiceIds.at(-1);
    if (
      before !== undefined &&
      (episode.offeredServiceIds.length !== PAGE_SIZE || !matchesOffer(episode, before, now))
    )
      return null;
    const s = alias(services, 's');
    const o = alias(orders, 'o');
    const p = alias(products, 'p');
    const rows = await tx.tx
      .select({
        id: s.id,
        label: s.providerUsername,
        plan: sql<string | null>`COALESCE(${serviceTitleSql}, ${p.title})`,
        code: s.code,
        state: s.state,
        isTrial: s.isTrial,
        expiresAt: s.expiresAt,
        trafficLimitBytes: s.trafficLimitBytes,
        trafficUsedBytes: s.trafficUsedBytes,
        usageSyncedAt: s.usageSyncedAt,
        missingOnPanelAt: s.missingOnPanelAt,
      })
      .from(s)
      // Transferred services still point to the prior purchaser's immutable order.
      .leftJoin(
        o,
        and(eq(o.tenantId, s.tenantId), eq(o.id, s.orderId), eq(o.customerId, s.customerId)),
      )
      .leftJoin(p, and(eq(p.tenantId, s.tenantId), eq(p.id, s.productId)))
      .where(
        and(
          eq(s.tenantId, tenantId),
          eq(s.customerId, thread.customerId),
          before === undefined
            ? undefined
            : sql`(${s.createdAt}, ${s.id}) < (
                SELECT anchor.created_at, anchor.id FROM services AS anchor
                WHERE anchor.tenant_id = ${tenantId}::uuid
                  AND anchor.customer_id = ${thread.customerId}::uuid AND anchor.id = ${anchor}::uuid
              )`,
        ),
      )
      .orderBy(desc(s.createdAt), desc(s.id))
      .limit(PAGE_SIZE + 1);
    if (before !== undefined && rows.length === 0) return null;
    const offered = rows.slice(0, PAGE_SIZE);
    const challenge = offered.length === 0 ? null : randomBytes(12).toString('base64url');
    const selection =
      challenge === null
        ? emptyOffer
        : {
            offeredServiceIds: offered.map((row) => row.id),
            selectionHash: challengeHash(challenge),
            selectionExpiresAt: new Date(now.getTime() + SELECTION_LIFETIME_MS),
          };
    await this.writeEpisode(episode, { ...selection, lastActivityAt: now }, tx);
    return {
      challenge,
      choices: offered.map((row, index) => ({
        number: index + 1,
        label: row.label,
        plan: row.plan,
        code: row.code,
        trial: row.isTrial,
        status: troubleshootingAccount(
          { ...row, state: row.state as ServiceState, now },
          maximumUsageAgeMs,
        ),
      })),
      cursor: rows.length > PAGE_SIZE ? challenge : null,
    };
  }

  /** Consume precisely the displayed page's challenge under the thread and episode locks. */
  async choose(
    scope: TenantContext,
    thread: TroubleshootingThread,
    episodeId: string,
    choice: { readonly challenge: string; readonly number: number },
    now: Date,
    tx: TransactionScope,
  ): Promise<boolean> {
    if (!Number.isInteger(choice.number) || choice.number < 1 || choice.number > PAGE_SIZE)
      return false;
    const tenantId = requireTenantId(scope);
    const episode = await this.lockEpisode(scope, thread, episodeId, tx);
    if (episode === null || !matchesOffer(episode, choice.challenge, now)) return false;
    const id = episode.offeredServiceIds[choice.number - 1];
    if (id === undefined || !(await ownedService(tx, tenantId, thread.customerId, id)))
      return false;
    await this.writeEpisode(
      episode,
      {
        ...emptyOffer,
        selectedServiceId: id,
        evidence:
          id === episode.selectedServiceId
            ? episode.evidence
            : episode.evidence.customerTurn === undefined
              ? {}
              : { customerTurn: episode.evidence.customerTurn },
        lastActivityAt: now,
      },
      tx,
    );
    return true;
  }

  async recordEvidence(
    scope: TenantContext,
    thread: TroubleshootingThread,
    episodeId: string,
    version: number,
    evidence: SupportTroubleshootingEvidence,
    now: Date,
    tx: TransactionScope,
  ): Promise<boolean> {
    const parsed = supportTroubleshootingEvidenceSchema.safeParse(evidence);
    if (!parsed.success) return false;
    const tenantId = requireTenantId(scope);
    const episode = await this.lockEpisode(scope, thread, episodeId, tx);
    if (
      episode === null ||
      episode.version !== version ||
      (episode.selectedServiceId !== null &&
        !(await ownedService(tx, tenantId, thread.customerId, episode.selectedServiceId)))
    )
      return false;
    const {
      customerTurn: _callerTurn,
      ownedServiceChoices: _callerChoices,
      shadowAssessment: _callerAssessment,
      ...fields
    } = parsed.data;
    const { customerTurn, ownedServiceChoices, shadowAssessment } = episode.evidence;
    await this.writeEpisode(
      episode,
      {
        evidence: {
          ...fields,
          ...(customerTurn === undefined ? {} : { customerTurn }),
          ...(ownedServiceChoices === undefined ? {} : { ownedServiceChoices }),
          ...(shadowAssessment === undefined ? {} : { shadowAssessment }),
        },
        lastActivityAt: now,
      },
      tx,
    );
    return true;
  }

  /** Accept only the latest customer turn in the active episode and exact observed revision. */
  async recordCustomerTurn(
    scope: TenantContext,
    thread: TroubleshootingThread,
    episodeId: string,
    source: { readonly messageId: string; readonly businessVersion?: number },
    version: number,
    now: Date,
    tx: TransactionScope,
    maximumUsageAgeMs = 0,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const episode = await this.lockEpisode(scope, thread, episodeId, tx);
    if (
      episode === null ||
      episode.version !== version ||
      now.getTime() - episode.lastActivityAt.getTime() >=
        SUPPORT_AI_SESSION_INACTIVITY_SECONDS * 1000
    )
      return false;
    const turn = await currentTurn(tx, tenantId, thread, source);
    const consumed = episode.evidence.customerTurn;
    if (
      turn?.text == null ||
      turn.originalAt < episode.openedAt ||
      turn.at > now ||
      (consumed?.messageId === source.messageId &&
        (source.businessVersion ?? 0) <= (consumed.businessVersion ?? 0))
    )
      return false;
    const named = namedTroubleshootingService(turn.text);
    const namedServices =
      named === null
        ? []
        : await ownedServiceCandidates(tx, tenantId, thread.customerId, undefined, true, named);
    const previousSelection =
      episode.selectedServiceId === null
        ? null
        : await ownedService(tx, tenantId, thread.customerId, episode.selectedServiceId);
    const explicitSelection = namedServices.length === 1 ? (namedServices[0] ?? null) : null;
    const withdrawn = withdrawnTroubleshootingService(turn.text);
    const withdrewCurrent =
      withdrawn !== null && withdrawn === previousSelection?.username?.toLowerCase();
    const changedSelection =
      named !== null
        ? explicitSelection?.id !== episode.selectedServiceId
        : withdrewCurrent || (episode.selectedServiceId !== null && previousSelection === null);
    const firstSelection = explicitSelection !== null && episode.selectedServiceId === null;
    const {
      steps: _steps,
      errorReferences: _errors,
      evidenceAsked: _request,
      ...deviceEvidence
    } = episode.evidence;
    const previousEvidence: SupportTroubleshootingEvidence = changedSelection
      ? firstSelection
        ? deviceEvidence
        : {}
      : episode.evidence;
    const apps = await tx.tx
      .select({ id: clientApps.id, displayName: clientApps.name })
      .from(clientApps)
      .where(and(eq(clientApps.tenantId, tenantId), eq(clientApps.status, 'ENABLED')))
      .orderBy(asc(clientApps.sortOrder), asc(clientApps.id))
      .limit(100);
    const articles = await tx.tx
      .select({
        id: supportKnowledgeArticles.id,
        revision: supportKnowledgeArticles.revision,
        updatedAt: supportKnowledgeArticles.updatedAt,
        portableMetadata: supportKnowledgeArticles.portableMetadata,
      })
      .from(supportKnowledgeArticles)
      .where(
        and(
          eq(supportKnowledgeArticles.tenantId, tenantId),
          eq(supportKnowledgeArticles.state, 'APPROVED'),
          eq(supportKnowledgeArticles.enabled, true),
        ),
      )
      .orderBy(desc(supportKnowledgeArticles.updatedAt), desc(supportKnowledgeArticles.id))
      .limit(SUPPORT_KNOWLEDGE_LIMITS.articles);
    const approvedArticles = articles.map(({ id, revision, portableMetadata }) => ({
      id,
      revision,
      portableMetadata: portableMetadata ?? undefined,
    }));
    const preceding = changedSelection
      ? null
      : ((await priorDeliveredAdvice(tx, tenantId, thread, turn, true)) ??
        (await priorDeliveredAdvice(tx, tenantId, thread, turn)));
    const step =
      preceding === null || preceding.at < episode.openedAt || preceding.at >= turn.originalAt
        ? null
        : deliveredTroubleshootingStep(
            preceding,
            articles
              .filter((article) => article.updatedAt <= preceding.at)
              .map(({ id, revision, portableMetadata }) => ({
                id,
                revision,
                portableMetadata: portableMetadata ?? undefined,
              })),
          );
    const previousSteps = previousEvidence.steps ?? [];
    const last = previousSteps.at(-1);
    const canAttribute = step !== null && (last === undefined || last.recordedAt < step.recordedAt);
    const observed = observeTroubleshootingTurn(
      canAttribute
        ? { ...previousEvidence, steps: [...previousSteps.slice(-19), step] }
        : previousEvidence,
      {
        latestCustomerText: turn.text,
        customerAt: turn.originalAt,
        ...(canAttribute ? { expectedStep: step } : {}),
        clientApps: apps,
        approvedArticles,
      },
    );
    const completedStep = observed.steps?.at(-1);
    const failedStepSource =
      canAttribute && completedStep?.result === 'FAILED' && step !== null
        ? {
            articleId: step.articleId,
            revision: step.revision,
            number: step.number,
            recordedAt: step.recordedAt,
            ...source,
          }
        : undefined;
    const candidates = await ownedServiceCandidates(tx, tenantId, thread.customerId);
    const kind = candidates.length === 0 ? 'NONE' : candidates.length === 1 ? 'UNIQUE' : 'MULTIPLE';
    const unresolvedTarget =
      named !== null
        ? explicitSelection === null
        : changedSelection || hasUnresolvedTroubleshootingTarget(episode.evidence);
    const needsChoice = unresolvedTarget || kind === 'MULTIPLE';
    const selected =
      named !== null
        ? explicitSelection
        : ((changedSelection ? null : previousSelection) ??
          (!changedSelection && !needsChoice && kind === 'UNIQUE' && episode.selectionHash === null
            ? candidates[0]
            : null));
    // The local usage sample only describes account usage within the owner-selected window.
    const account =
      selected == null
        ? 'NO_SELECTION'
        : troubleshootingAccount(
            { ...selected, state: selected.state as ServiceState, now },
            maximumUsageAgeMs,
          );
    const question =
      account === 'NO_SELECTION' && !needsChoice
        ? 'ACCOUNT'
        : account !== 'NO_SELECTION' && account !== 'CURRENT_ACCOUNT' && account !== 'UNKNOWN_USAGE'
          ? 'ACCOUNT'
          : nextTroubleshootingQuestion({
              linked: true,
              needsServiceChoice: selected == null && needsChoice,
              evidence: observed,
              visionEnabled: false,
            });
    const parsed = supportTroubleshootingEvidenceSchema.safeParse({
      ...observed,
      customerTurn: source,
      ownedServiceChoices: unresolvedTarget ? 'NONE' : kind,
      shadowAssessment: {
        // Preserve the deployed evidence vocabulary. The local absence signal
        // selects account review, and historical readers still see the full turn.
        account: account === 'MISSING_ON_PANEL' ? 'UNKNOWN_USAGE' : account,
        next: question,
      },
    });
    if (!parsed.success) return false;
    await this.writeEpisode(
      episode,
      {
        ...(named === null && !changedSelection
          ? {}
          : {
              ...emptyOffer,
              selectedServiceId: explicitSelection?.id ?? null,
            }),
        evidence: parsed.data,
        lastActivityAt: now,
        // A customer's explicit recovery terminates only this locked, owned episode.
        ...(recordedTroubleshootingStepResult(turn.text) === 'WORKED'
          ? { ...emptyOffer, closedAt: now }
          : {}),
        ...(changedSelection ? { failedStepSource: null } : {}),
        ...(failedStepSource === undefined ? {} : { failedStepSource }),
      },
      tx,
    );
    return true;
  }

  async selectedService(
    scope: TenantContext,
    thread: TroubleshootingThread,
    episodeId: string,
    tx: TransactionScope,
  ) {
    const tenantId = requireTenantId(scope);
    const episode = await this.lockEpisode(scope, thread, episodeId, tx);
    if (episode === null) return null;
    if (episode.selectedServiceId !== null) {
      return ownedService(tx, tenantId, thread.customerId, episode.selectedServiceId);
    }
    if (episode.selectionHash !== null) return null;
    if (hasUnresolvedTroubleshootingTarget(episode.evidence)) return null;
    const candidates = await ownedServiceCandidates(tx, tenantId, thread.customerId);
    const [unique] = candidates;
    return candidates.length === 1 && unique !== undefined
      ? { ...unique, state: unique.state as ServiceState }
      : null;
  }

  async purgeExpired(scope: TenantContext, cutoff: Date, tx: TransactionScope): Promise<number> {
    const table = supportTroubleshootingEpisodes;
    const tenantId = requireTenantId(scope);
    const expired = tx.tx
      .select({ id: table.id })
      .from(table)
      .where(and(eq(table.tenantId, tenantId), lt(table.lastActivityAt, cutoff)))
      .orderBy(asc(table.lastActivityAt), asc(table.id))
      .limit(200)
      .for('update', { skipLocked: true });
    const removed = await tx.tx
      .delete(table)
      .where(and(eq(table.tenantId, tenantId), inArray(table.id, expired)))
      .returning({ id: table.id });
    return removed.length;
  }

  private async lockEpisode(
    scope: TenantContext,
    thread: TroubleshootingThread,
    id: string,
    tx: TransactionScope,
  ) {
    const tenantId = requireTenantId(scope);
    if (!(await this.lockCurrentThread(tx, tenantId, thread, scope.botInstanceId))) return null;
    const table = supportTroubleshootingEpisodes;
    const [episode] = await tx.tx
      .select()
      .from(table)
      .where(
        and(
          eq(table.tenantId, tenantId),
          eq(table.id, id),
          eq(table.customerId, thread.customerId),
          threadWhere(thread),
          isNull(table.closedAt),
          sql`${table.lastActivityAt} > statement_timestamp() - ${SUPPORT_AI_SESSION_INACTIVITY_SECONDS}::int * interval '1 second'`,
        ),
      )
      .for('update');
    return episode ?? null;
  }

  private async writeEpisode(
    episode: Episode,
    changes: Partial<typeof supportTroubleshootingEpisodes.$inferInsert>,
    tx: TransactionScope,
  ): Promise<void> {
    const table = supportTroubleshootingEpisodes;
    await tx.tx
      .update(table)
      .set({ ...changes, version: episode.version + 1 })
      .where(and(eq(table.tenantId, episode.tenantId), eq(table.id, episode.id)));
  }
}

function challengeHash(challenge: string): string {
  return createHash('sha256').update(challenge).digest('hex');
}

function matchesOffer(episode: Episode, challenge: string, now: Date): boolean {
  return (
    /^[A-Za-z0-9_-]{16}$/u.test(challenge) &&
    episode.selectionHash === challengeHash(challenge) &&
    episode.selectionExpiresAt !== null &&
    episode.selectionExpiresAt > now
  );
}

function threadWhere(thread: TroubleshootingThread) {
  const table = supportTroubleshootingEpisodes;
  return and(
    eq(table.controlEpoch, thread.epoch),
    eq(thread.channel === 'BUSINESS' ? table.conversationId : table.ticketId, thread.threadId),
  );
}

type CustomerTurn = {
  readonly text: string | null;
  readonly at: Date;
  readonly originalAt: Date;
} & (
  { readonly telegramId: number; readonly recordedAt: Date } | { readonly ticketSequence: bigint }
);

async function priorDeliveredAdvice(
  tx: TransactionScope,
  tenantId: string,
  thread: TroubleshootingThread,
  turn: CustomerTurn,
  requireAcceptedSource = false,
): Promise<{
  readonly text: string;
  readonly at: Date;
  readonly author: 'AI' | 'STAFF';
  readonly businessEpoch?: number;
} | null> {
  if ('telegramId' in turn) {
    const m = businessMessages;
    const o = businessOutboundMessages;
    const [prior] = await tx.tx
      .select({
        origin: m.origin,
        text: m.text,
        sentAt: m.sentAt,
        editedAt: m.editedAt,
        deletedAt: m.deletedAt,
        kind: m.kind,
        telegramId: m.telegramMessageId,
        deliveredOrigin: o.origin,
        outboundId: o.id,
        sendStartedAt: o.sendStartedAt,
        acceptedAt: o.resolvedAt,
        businessEpoch: o.controlEpoch,
      })
      .from(m)
      .leftJoin(
        o,
        and(
          eq(o.tenantId, m.tenantId),
          eq(o.conversationId, m.conversationId),
          eq(o.telegramMessageId, m.telegramMessageId),
          eq(o.state, 'DELIVERED'),
          or(
            eq(o.controlEpoch, thread.epoch),
            requireAcceptedSource
              ? and(eq(o.controlEpoch, thread.epoch - 1), inArray(o.origin, ['OPERATOR', 'ASSIST']))
              : undefined,
          ),
        ),
      )
      .where(
        and(
          eq(m.tenantId, tenantId),
          eq(m.conversationId, thread.threadId),
          lt(m.telegramMessageId, turn.telegramId),
        ),
      )
      .orderBy(desc(m.telegramMessageId))
      .limit(1);
    if (prior?.text == null || prior.editedAt !== null || prior.deletedAt !== null) return null;
    if (prior.origin === 'HUMAN' && !requireAcceptedSource)
      return { text: prior.text, at: prior.sentAt, author: 'STAFF' };
    if (prior.origin !== 'OWN_ECHO') return null;
    if (requireAcceptedSource) {
      if (
        prior.kind !== 'TEXT' ||
        prior.acceptedAt === null ||
        prior.businessEpoch === null ||
        prior.outboundId === null ||
        prior.sendStartedAt === null
      )
        return null;
      // Another accepted send breaks adjacency even without an echo. An overlapping
      // send without a Telegram ID also makes adjacency unsafe to claim.
      const [intervening] = await tx.tx
        .select({ id: o.id })
        .from(o)
        .where(
          and(
            eq(o.tenantId, tenantId),
            eq(o.conversationId, thread.threadId),
            ne(o.id, prior.outboundId),
            or(
              and(
                eq(o.state, 'DELIVERED'),
                gt(o.telegramMessageId, prior.telegramId),
                lt(o.telegramMessageId, turn.telegramId),
              ),
              and(
                inArray(o.state, ['PENDING', 'UNCONFIRMED', 'DELIVERED']),
                isNull(o.telegramMessageId),
                lte(o.sendStartedAt, turn.recordedAt),
                or(isNull(o.resolvedAt), gte(o.resolvedAt, prior.sendStartedAt)),
              ),
            ),
          ),
        )
        .limit(1);
      if (intervening !== undefined) return null;
    }
    const author =
      prior.deliveredOrigin === 'AUTO'
        ? 'AI'
        : prior.deliveredOrigin === 'OPERATOR' || prior.deliveredOrigin === 'ASSIST'
          ? 'STAFF'
          : null;
    return author === null
      ? null
      : {
          text: prior.text,
          at: requireAcceptedSource ? prior.acceptedAt! : prior.sentAt,
          author,
          ...(prior.businessEpoch === null ? {} : { businessEpoch: prior.businessEpoch }),
        };
  }
  const m = ticketMessages;
  const n = customerNotifications;
  const [prior] = await tx.tx
    .select({
      sender: m.senderType,
      text: m.body,
      acceptedAt: n.resolvedAt,
    })
    .from(m)
    .innerJoin(
      tickets,
      and(
        eq(tickets.tenantId, m.tenantId),
        eq(tickets.id, m.ticketId),
        eq(tickets.customerId, thread.customerId),
      ),
    )
    .leftJoin(
      n,
      and(
        eq(n.tenantId, m.tenantId),
        eq(n.customerId, tickets.customerId),
        eq(n.botInstanceId, tickets.botInstanceId),
        eq(n.subjectId, m.id),
        eq(n.kind, 'TICKET_REPLY'),
        eq(n.state, 'DELIVERED'),
      ),
    )
    .where(
      and(
        eq(m.tenantId, tenantId),
        eq(m.ticketId, thread.threadId),
        lt(m.seq, turn.ticketSequence),
        requireAcceptedSource
          ? or(
              ne(m.senderType, 'SYSTEM'),
              inArray(m.systemEvent, [
                'CLOSED_BY_CUSTOMER',
                'CLOSED_BY_SUPPORT',
                'AUTO_CLOSED',
                'REOPENED_BY_SUPPORT',
                'REOPENED_BY_CUSTOMER',
              ]),
            )
          : ne(m.senderType, 'SYSTEM'),
      ),
    )
    .orderBy(desc(m.seq))
    .limit(1);
  if (prior?.text == null || prior.acceptedAt === null) return null;
  const author = prior.sender === 'AI' ? 'AI' : prior.sender === 'ADMIN' ? 'STAFF' : null;
  return author === null ? null : { text: prior.text, at: prior.acceptedAt, author };
}

async function currentTurn(
  tx: TransactionScope,
  tenantId: string,
  thread: TroubleshootingThread,
  source: { readonly messageId: string; readonly businessVersion?: number },
  lockSource = true,
  validatedTicketAdjacency = false,
): Promise<CustomerTurn | null> {
  if (thread.channel === 'BUSINESS') {
    const table = businessMessages;
    const query = tx.tx
      .select({
        id: table.id,
        telegramId: table.telegramMessageId,
        text: table.text,
        originalAt: table.sentAt,
        recordedAt: table.createdAt,
        at: sql<Date>`coalesce(${table.editedAt}, ${table.sentAt})`.mapWith(table.sentAt),
        version: table.contentVersion,
        deletedAt: table.deletedAt,
      })
      .from(table)
      .where(
        and(
          eq(table.tenantId, tenantId),
          eq(table.conversationId, thread.threadId),
          eq(table.origin, 'INBOUND'),
        ),
      )
      .orderBy(desc(table.sentAt), desc(table.telegramMessageId))
      .limit(1);
    const [line] = await (lockSource ? query.for('share') : query);
    return line?.id === source.messageId &&
      line.version === source.businessVersion &&
      line.deletedAt === null
      ? {
          text: line.text,
          at: line.at,
          originalAt: line.originalAt,
          recordedAt: line.recordedAt,
          telegramId: line.telegramId,
        }
      : null;
  }
  if (source.businessVersion !== undefined) return null;
  const table = ticketMessages;
  const [line] = await tx.tx
    .select({
      id: table.id,
      text: table.body,
      sender: table.senderType,
      at: table.createdAt,
      seq: table.seq,
    })
    .from(table)
    .where(
      and(
        eq(table.tenantId, tenantId),
        eq(table.ticketId, thread.threadId),
        validatedTicketAdjacency ? eq(table.id, source.messageId) : undefined,
      ),
    )
    .orderBy(desc(table.seq))
    .limit(1);
  return line?.id === source.messageId && line.sender === 'CUSTOMER'
    ? { text: line.text, at: line.at, originalAt: line.at, ticketSequence: line.seq }
    : null;
}

async function ownedService(
  tx: TransactionScope,
  tenantId: string,
  customerId: string,
  serviceId: string,
) {
  const [row] = await ownedServiceCandidates(tx, tenantId, customerId, serviceId);
  return row === undefined ? null : { ...row, state: row.state as ServiceState };
}

function ownedServiceCandidates(
  tx: TransactionScope,
  tenantId: string,
  customerId: string,
  serviceId?: string,
  lock = true,
  username?: string,
) {
  const query = tx.tx
    .select({
      id: services.id,
      username: services.providerUsername,
      state: services.state,
      expiresAt: services.expiresAt,
      trafficLimitBytes: services.trafficLimitBytes,
      trafficUsedBytes: services.trafficUsedBytes,
      usageSyncedAt: services.usageSyncedAt,
      missingOnPanelAt: services.missingOnPanelAt,
    })
    .from(services)
    .where(
      and(
        eq(services.tenantId, tenantId),
        eq(services.customerId, customerId),
        serviceId === undefined ? undefined : eq(services.id, serviceId),
        username === undefined ? undefined : sql`lower(${services.providerUsername}) = ${username}`,
      ),
    )
    .orderBy(services.id)
    .limit(2);
  return lock ? query.for('share') : query;
}
