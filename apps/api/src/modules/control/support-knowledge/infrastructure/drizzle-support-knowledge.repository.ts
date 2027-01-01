import { assistantDispatchClaimToken } from '../../support-ai/application/support-ai-attempt-capacity.js';
import { and, asc, count, desc, eq, gte, inArray, isNull, lt, lte, ne, or, sql } from 'drizzle-orm';
import {
  SUPPORT_LEARNING_MAX_SOURCES,
  portableKnowledgeMetadataSchema,
  isSystemContext,
  supportTroubleshootingFailedStepSourceSchema,
  type PortableKnowledgeMetadata,
  type ScopeContext,
  type SupportAiConfidence,
  type SupportAiProvider,
  type SupportKnowledgeArticleState,
  type SupportKnowledgeBuildSourceType,
  type SupportKnowledgeBuildState,
  type SupportKnowledgeConflictChoice,
  type SupportKnowledgeProposalKind,
  type SupportKnowledgeProposalState,
  type SupportKnowledgeCategory,
  type SupportKnowledgeContent,
  type SupportKnowledgeRevisionOrigin,
  type SupportKnowledgeSource,
  type SupportLearningCandidateState,
  type SupportLearningJobOutcome,
  type SupportLearningJobState,
  type SupportLearningJobTrigger,
  type SupportLearningRejectReason,
  type SupportLearningSensitiveKind,
} from '@nexa/contracts';
import type { Database, Executor } from '../../../../infrastructure/persistence/database.js';
import {
  supportKnowledgeArticles,
  supportKnowledgeBuildProposals,
  supportKnowledgeBuilds,
  supportKnowledgeRevisions,
  supportLearningCandidates,
  supportLearningJobs,
  supportKnowledgeGenerations,
  supportFaqs,
} from '../../../../infrastructure/persistence/schema.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';
import { escapeLike } from '../../../../infrastructure/persistence/list-search.js';
import { recordedTroubleshootingStepResult } from '../../support-ai/domain/troubleshooting.js';
import { faqSourceHash } from './nexa-knowledge-sources.js';
import { portableKnowledgeAllowsAutomaticReply } from '../domain/portable-knowledge.js';

/** `pg_advisory_xact_lock` class of the learning enqueue ('LJ'), keyed by the tenant. */
export const SUPPORT_LEARNING_ENQUEUE_LOCK_CLASS = 0x4c4a;

/**
 * Phase 4 PR-2: only a PENDING candidate takes part in the exact-duplicate rule (the partial
 * unique index `support_learning_candidates_title_key` says the same). A rejected or approved
 * lesson is a decision about that text and never absorbs a later proposal of it. Unqualified,
 * because it is also the `ON CONFLICT` arbiter's predicate, which must match the index's own.
 */
const pendingOnly = sql.raw(`state = 'PENDING'`);

// --- records -------------------------------------------------------------------

export interface KnowledgeArticleRecord {
  readonly id: string;
  readonly source: SupportKnowledgeSource;
  readonly state: SupportKnowledgeArticleState;
  readonly enabled: boolean;
  readonly title: string;
  readonly body: string;
  readonly category: SupportKnowledgeCategory;
  readonly tags: readonly string[];
  readonly revision: number;
  readonly version: number;
  readonly reviewedAt: Date | null;
  readonly reviewDueAt: Date | null;
  readonly reviewSuggestion?: { readonly count: number; readonly at: Date };
  readonly failedStepReviewSuggestion?: { readonly count: number; readonly at: Date };
  readonly reviewedRevision: number | null;
  readonly reviewIntervalDays: number | null;
  readonly candidateId: string | null;
  /** TB9 (NEXA_BUILD only). */
  readonly sourceType: SupportKnowledgeBuildSourceType | null;
  readonly sourceKey: string | null;
  readonly builtRevision: number | null;
  readonly builtHash: string | null;
  readonly externalRef?: string;
  readonly portableMetadata?: PortableKnowledgeMetadata;
  readonly portableReplacement?: { readonly articleId: string; readonly expectedVersion: number };
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface KnowledgeRevisionRecord {
  readonly articleId: string;
  readonly revision: number;
  readonly origin: SupportKnowledgeRevisionOrigin;
  readonly title: string;
  readonly body: string;
  readonly category: SupportKnowledgeCategory;
  readonly tags: readonly string[];
  readonly reviewerAdminId: string | null;
  readonly createdAt: Date;
}

/**
 * One reply a lesson was proposed from: a delivered outbound row (`outboundId`), or — D8 — a
 * message the business owner typed in the Telegram app (`messageId`). Exactly one of the two.
 */
export type LearningSourceRef = {
  readonly conversationId: string;
  readonly at: string;
} & (
  | { readonly outboundId: string; readonly messageId?: undefined }
  | { readonly messageId: string; readonly outboundId?: undefined }
);

export interface LearningCandidateRecord {
  readonly id: string;
  readonly state: SupportLearningCandidateState;
  /** Null once purged. */
  readonly title: string | null;
  readonly normalizedTitle: string;
  readonly body: string | null;
  readonly category: SupportKnowledgeCategory;
  readonly tags: readonly string[];
  readonly rationale: string | null;
  readonly confidence: SupportAiConfidence;
  readonly rejectReason: SupportLearningRejectReason | null;
  readonly sensitiveKinds: readonly SupportLearningSensitiveKind[];
  readonly conversationId: string;
  readonly sourceOutboundId: string | null;
  /** D8: the first source when it was a message the owner typed. */
  readonly sourceMessageId: string | null;
  readonly sourceRefs: readonly LearningSourceRef[];
  readonly sourceCount: number;
  readonly jobId: string;
  readonly provider: SupportAiProvider | null;
  readonly model: string | null;
  readonly articleId: string | null;
  /** Phase 4 PR-2: the approved LEARNED article this lesson would replace, if any. */
  readonly replacesArticleId: string | null;
  readonly relatedArticleId: string | null;
  readonly contradictionFlag: boolean;
  /** Phase 4 PR-2: the source reply was an AI draft a person sent (Assist). */
  readonly assisted: boolean;
  readonly reviewedByAdminId: string | null;
  readonly reviewedAt: Date | null;
  readonly version: number;
  readonly createdAt: Date;
}

export interface LearningJobRecord {
  readonly id: string;
  readonly conversationId: string;
  /** The reply learned from: a delivered outbound row, or (D8) a message the owner typed. */
  readonly sourceOutboundId: string | null;
  readonly sourceMessageId: string | null;
  readonly trigger: SupportLearningJobTrigger;
  readonly requestedByAdminId: string | null;
  readonly idempotencyKey: string;
  readonly state: SupportLearningJobState;
  readonly outcome: SupportLearningJobOutcome | null;
  readonly attempts: number;
  readonly claimedUntil?: Date | null;
  readonly dispatchClaimToken?: string | null;
  readonly candidateId: string | null;
  readonly createdAt: Date;
}

type ArticleRow = typeof supportKnowledgeArticles.$inferSelect;
type CandidateRow = typeof supportLearningCandidates.$inferSelect;
type JobRow = typeof supportLearningJobs.$inferSelect;

function permitsContext(row: ArticleRow, includeOverdue = false): boolean {
  if (
    !includeOverdue &&
    row.reviewedAt !== null &&
    (row.reviewedRevision !== row.revision ||
      row.reviewDueAt === null ||
      row.reviewDueAt.getTime() <= Date.now())
  )
    return false;
  if (row.portableMetadata === null) return portableKnowledgeAllowsAutomaticReply(row);
  const parsed = portableKnowledgeMetadataSchema.safeParse(row.portableMetadata);
  return (
    parsed.success &&
    parsed.data.automation === 'AUTOMATIC' &&
    portableKnowledgeAllowsAutomaticReply(row, parsed.data)
  );
}

/*
 * Casts rather than re-validation: every enum column below is pinned by a CHECK built from its
 * contract enum, and the database is the boundary that guarantees it.
 */
function article(row: ArticleRow): KnowledgeArticleRecord {
  return {
    id: row.id,
    source: row.source as SupportKnowledgeSource,
    state: row.state as SupportKnowledgeArticleState,
    enabled: row.enabled,
    title: row.title,
    body: row.body,
    category: row.category as SupportKnowledgeCategory,
    tags: row.tags,
    revision: row.revision,
    version: row.version,
    reviewedAt: row.reviewedAt,
    reviewDueAt: row.reviewDueAt,
    reviewedRevision: row.reviewedRevision,
    reviewIntervalDays: row.reviewIntervalDays,
    candidateId: row.candidateId,
    sourceType: row.sourceType as SupportKnowledgeBuildSourceType | null,
    sourceKey: row.sourceKey,
    builtRevision: row.builtRevision,
    builtHash: row.builtHash,
    ...(row.externalRef === null ? {} : { externalRef: row.externalRef }),
    ...(row.portableMetadata === null ? {} : { portableMetadata: row.portableMetadata }),
    ...(row.portableReplacement === null ? {} : { portableReplacement: row.portableReplacement }),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function candidate(row: CandidateRow): LearningCandidateRecord {
  return {
    id: row.id,
    state: row.state as SupportLearningCandidateState,
    title: row.title,
    normalizedTitle: row.normalizedTitle,
    body: row.body,
    category: row.category as SupportKnowledgeCategory,
    tags: row.tags,
    rationale: row.rationale,
    confidence: row.confidence as SupportAiConfidence,
    rejectReason: row.rejectReason as SupportLearningRejectReason | null,
    sensitiveKinds: row.sensitiveKinds as SupportLearningSensitiveKind[],
    conversationId: row.conversationId,
    sourceOutboundId: row.sourceOutboundId,
    sourceMessageId: row.sourceMessageId,
    sourceRefs: Array.isArray(row.sourceRefs) ? (row.sourceRefs as LearningSourceRef[]) : [],
    sourceCount: row.sourceCount,
    jobId: row.jobId,
    provider: row.provider as SupportAiProvider | null,
    model: row.model,
    articleId: row.articleId,
    replacesArticleId: row.replacesArticleId,
    relatedArticleId: row.relatedArticleId,
    contradictionFlag: row.contradictionFlag,
    assisted: row.assisted,
    reviewedByAdminId: row.reviewedByAdminId,
    reviewedAt: row.reviewedAt,
    version: row.version,
    createdAt: row.createdAt,
  };
}

function job(row: JobRow): LearningJobRecord {
  return {
    id: row.id,
    conversationId: row.conversationId,
    sourceOutboundId: row.sourceOutboundId,
    sourceMessageId: row.sourceMessageId,
    trigger: row.trigger as SupportLearningJobTrigger,
    requestedByAdminId: row.requestedByAdminId,
    idempotencyKey: row.idempotencyKey,
    state: row.state as SupportLearningJobState,
    outcome: row.outcome as SupportLearningJobOutcome | null,
    attempts: row.attempts,
    claimedUntil: row.claimedUntil,
    dispatchClaimToken: row.dispatchClaimToken,
    candidateId: row.candidateId,
    createdAt: row.createdAt,
  };
}

function exec(db: Database, tx?: unknown): Executor {
  return (tx as TransactionScope | undefined)?.tx ?? db;
}

/**
 * TB8 — support knowledge, its revisions, learning candidates and learning jobs, in PostgreSQL.
 *
 * Every query carries the tenant, id lookups included. Every state change is a conditional
 * UPDATE naming the states it may leave and, where an operator edits, the version they read:
 * zero rows is the answer "it moved", never a silent overwrite. There is no `setState`.
 */
@ScopeBound()
export class DrizzleSupportKnowledgeRepository {
  constructor(private readonly db: Database) {}

  // --- articles ----------------------------------------------------------------

  async generationForContext(scope: ScopeContext): Promise<bigint> {
    const tenantId = requireTenantId(scope);
    const table = supportKnowledgeGenerations;
    const [current] = await this.db
      .select({ generation: table.generation })
      .from(table)
      .where(eq(table.tenantId, tenantId));
    return current?.generation ?? 0n;
  }

  /**
   * THE retrieval the support agent grounds on (ADR-0035 §1): APPROVED and enabled, in SQL.
   * A draft, a retired article and a candidate are unreachable from here by construction.
   */
  async activeForContext(
    scope: ScopeContext,
    limit: number,
    ids?: readonly string[],
    terms: readonly string[] = [],
    includeOverdue = false,
  ): Promise<readonly KnowledgeArticleRecord[]> {
    const tenantId = requireTenantId(scope);
    const rows = await this.db
      .select()
      .from(supportKnowledgeArticles)
      .where(
        and(
          eq(supportKnowledgeArticles.tenantId, tenantId),
          sql`${supportKnowledgeArticles.state} = 'APPROVED' AND ${supportKnowledgeArticles.enabled}`,
          includeOverdue
            ? undefined
            : or(
                isNull(supportKnowledgeArticles.reviewedAt),
                and(
                  eq(supportKnowledgeArticles.reviewedRevision, supportKnowledgeArticles.revision),
                  sql`${supportKnowledgeArticles.reviewDueAt} > (SELECT clock_timestamp())`,
                ),
              ),
          ids === undefined ? undefined : inArray(supportKnowledgeArticles.id, ids),
          terms.length === 0
            ? undefined
            : or(
                ...terms.map(
                  (term) =>
                    sql`to_tsvector('simple'::regconfig, ${supportKnowledgeArticles.title}) @@ plainto_tsquery('simple'::regconfig, ${term})`,
                ),
                sql`${supportKnowledgeArticles.tags} && ARRAY[${sql.join(
                  terms.flatMap((term) => [sql`${term}`, sql`${term.toUpperCase()}`]),
                  sql`, `,
                )}]::text[]`,
              ),
          sql`(${supportKnowledgeArticles.portableMetadata} IS NULL OR ${supportKnowledgeArticles.portableMetadata}->>'automation' = 'AUTOMATIC')`,
        ),
      )
      .orderBy(desc(supportKnowledgeArticles.updatedAt), asc(supportKnowledgeArticles.id))
      .limit(limit);
    return (
      await this.currentSources(
        scope,
        rows.filter((row) => permitsContext(row, includeOverdue)),
      )
    ).map(article);
  }

  activeForContextIds(
    scope: ScopeContext,
    ids: readonly string[],
  ): Promise<readonly KnowledgeArticleRecord[]> {
    return ids.length === 0 ? Promise.resolve([]) : this.activeForContext(scope, ids.length, ids);
  }

  prefilterForContext(
    scope: ScopeContext,
    terms: readonly string[],
    limit: number,
  ): Promise<readonly KnowledgeArticleRecord[]> {
    return this.activeForContext(scope, limit, undefined, terms);
  }

  activeForAssist(scope: ScopeContext, limit: number): Promise<readonly KnowledgeArticleRecord[]> {
    return this.activeForContext(scope, limit, undefined, [], true);
  }

  async activeVersionsForContext(
    scope: ScopeContext,
    ids: readonly string[],
    tx?: unknown,
    includeOverdue = false,
  ): Promise<ReadonlyMap<string, number>> {
    if (ids.length === 0) return new Map();
    const query = exec(this.db, tx)
      .select()
      .from(supportKnowledgeArticles)
      .where(
        and(
          eq(supportKnowledgeArticles.tenantId, requireTenantId(scope)),
          eq(supportKnowledgeArticles.state, 'APPROVED'),
          eq(supportKnowledgeArticles.enabled, true),
          inArray(supportKnowledgeArticles.id, ids),
        ),
      )
      .orderBy(asc(supportKnowledgeArticles.id));
    const rows = tx === undefined ? await query : await query.for('share');
    const current = await this.currentSources(
      scope,
      rows.filter((row) => permitsContext(row, includeOverdue)),
      tx,
    );
    return new Map(current.map(({ id, version }) => [id, version]));
  }

  /** Recheck a bounded set together. The FAQ generation trigger also invalidates the search index. */
  private async currentSources(scope: ScopeContext, rows: readonly ArticleRow[], tx?: unknown) {
    const ids = rows.flatMap((row) =>
      row.sourceType === 'FAQ' &&
      row.sourceKey &&
      /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/iu.test(row.sourceKey)
        ? [row.sourceKey]
        : [],
    );
    if (!ids.length) return rows.filter((row) => row.sourceType !== 'FAQ');
    const query = exec(this.db, tx)
      .select({ id: supportFaqs.id, question: supportFaqs.question, answer: supportFaqs.answer })
      .from(supportFaqs)
      .where(
        and(
          eq(supportFaqs.tenantId, requireTenantId(scope)),
          eq(supportFaqs.status, 'ACTIVE'),
          inArray(supportFaqs.id, ids),
        ),
      )
      .orderBy(asc(supportFaqs.id));
    const sources = tx === undefined ? await query : await query.for('share');
    const hashes = new Map(sources.map((row) => [row.id, faqSourceHash(row)]));
    return rows.filter(
      (row) =>
        row.sourceType !== 'FAQ' ||
        (row.sourceKey !== null &&
          row.builtHash !== null &&
          row.builtHash === hashes.get(row.sourceKey)),
    );
  }

  async listArticles(
    scope: ScopeContext,
    filter: {
      readonly source?: SupportKnowledgeSource | undefined;
      readonly state?: SupportKnowledgeArticleState | undefined;
      readonly category?: SupportKnowledgeCategory | undefined;
      readonly ids?: readonly string[] | undefined;
      readonly q?: string | undefined;
    },
    limit: number,
    tx?: unknown,
  ): Promise<readonly KnowledgeArticleRecord[]> {
    const tenantId = requireTenantId(scope);
    const term = filter.q === undefined ? undefined : `%${escapeLike(filter.q)}%`;
    const rows = await exec(this.db, tx)
      .select()
      .from(supportKnowledgeArticles)
      .where(
        and(
          eq(supportKnowledgeArticles.tenantId, tenantId),
          filter.source === undefined
            ? undefined
            : eq(supportKnowledgeArticles.source, filter.source),
          filter.state === undefined ? undefined : eq(supportKnowledgeArticles.state, filter.state),
          filter.category === undefined
            ? undefined
            : eq(supportKnowledgeArticles.category, filter.category),
          filter.ids === undefined ? undefined : inArray(supportKnowledgeArticles.id, filter.ids),
          term === undefined
            ? undefined
            : sql`(${supportKnowledgeArticles.title} ILIKE ${term}
            OR ${supportKnowledgeArticles.body} ILIKE ${term}
            OR array_to_string(${supportKnowledgeArticles.tags}, ' ') ILIKE ${term})`,
        ),
      )
      .orderBy(desc(supportKnowledgeArticles.updatedAt), asc(supportKnowledgeArticles.id))
      .limit(limit);
    return rows.map(article);
  }

  /** Compare recent, deliberately submitted or handed-back staff replies locally. */
  async articleReviewSources(
    scope: ScopeContext,
    cutoff: Date,
  ): Promise<readonly { body: string; at: Date }[]> {
    const tenantId = requireTenantId(scope);
    const since = cutoff.toISOString();
    const result = await this.db.execute<{ body: string; seen: string }>(sql`
      WITH observed AS (
        SELECT j.conversation_id, coalesce(outbound.telegram_message_id, message.telegram_message_id) AS telegram_id,
               coalesce(outbound.body, message.text) AS body,
               coalesce(outbound.resolved_at, message.sent_at) AS seen,
               outbound.id IS NOT NULL AS from_outbound
        FROM support_learning_jobs j
        LEFT JOIN business_outbound_messages outbound ON outbound.tenant_id = j.tenant_id
          AND outbound.conversation_id = j.conversation_id AND outbound.id = j.source_outbound_id
          AND outbound.origin IN ('OPERATOR','ASSIST') AND outbound.state = 'DELIVERED'
          AND outbound.body IS NOT NULL AND outbound.resolved_at >= ${since}::timestamptz
        LEFT JOIN business_messages message ON message.tenant_id = j.tenant_id
          AND message.conversation_id = j.conversation_id AND message.id = j.source_message_id
          AND message.origin = 'HUMAN' AND message.text IS NOT NULL AND message.deleted_at IS NULL
          AND message.edited_at IS NULL AND message.sent_at >= ${since}::timestamptz
        LEFT JOIN business_messages echo ON echo.tenant_id = j.tenant_id
          AND echo.conversation_id = j.conversation_id AND echo.telegram_message_id = outbound.telegram_message_id
        WHERE j.tenant_id = ${tenantId}::uuid AND j.created_at >= ${since}::timestamptz
          AND (outbound.telegram_message_id IS NOT NULL OR message.telegram_message_id IS NOT NULL)
          AND echo.deleted_at IS NULL AND echo.edited_at IS NULL
          AND echo.text_purged_at IS NULL
      ), distinct_replies AS (
        SELECT DISTINCT ON (conversation_id, telegram_id) conversation_id, telegram_id, body, seen
        FROM observed
        ORDER BY conversation_id, telegram_id, from_outbound DESC, seen DESC
      )
      SELECT body, seen::text FROM distinct_replies
      ORDER BY seen DESC, conversation_id, telegram_id LIMIT 250
    `);
    return result.rows.map(({ body, seen }) => ({ body, at: new Date(seen) }));
  }

  /** Return distinct, still verifiable failure observations for approved article revisions. */
  async failedArticleStepObservations(scope: ScopeContext, cutoff: Date) {
    if (isSystemContext(scope)) return [];
    const tenantId = requireTenantId(scope);
    const bot = scope.botInstanceId;
    const since = cutoff.toISOString();
    const result = await this.db.execute<{
      thread_id: string;
      failed_step_source: unknown;
      body: string;
      observed_at: string;
    }>(sql`
      WITH recent AS MATERIALIZED (
        SELECT tenant_id, customer_id, conversation_id, ticket_id, control_epoch, failed_step_source
        FROM support_troubleshooting_episodes
        WHERE tenant_id = ${tenantId}::uuid AND last_activity_at >= ${since}::timestamptz
          AND failed_step_source IS NOT NULL
          AND (
            ${bot}::uuid IS NULL
            OR EXISTS (
              SELECT 1 FROM business_conversations b WHERE b.tenant_id = support_troubleshooting_episodes.tenant_id
                AND b.id = support_troubleshooting_episodes.conversation_id AND b.bot_instance_id = ${bot}::uuid
            )
            OR EXISTS (
              SELECT 1 FROM tickets t WHERE t.tenant_id = support_troubleshooting_episodes.tenant_id
                AND t.id = support_troubleshooting_episodes.ticket_id AND t.bot_instance_id = ${bot}::uuid
            )
          )
        ORDER BY last_activity_at DESC, id DESC
        LIMIT 250
      ), verified AS (
        SELECT 'BUSINESS:' || b.id::text AS thread_id, e.failed_step_source, m.text AS body, m.sent_at AS observed_at
        FROM recent e
        JOIN business_conversations b ON b.tenant_id = e.tenant_id AND b.id = e.conversation_id
          AND b.customer_id = e.customer_id AND b.control_epoch = e.control_epoch
        JOIN business_messages m ON m.tenant_id = b.tenant_id AND m.conversation_id = b.id
          AND m.id::text = e.failed_step_source->>'messageId'
          AND m.content_version::text = e.failed_step_source->>'businessVersion'
          AND m.origin = 'INBOUND' AND m.kind = 'TEXT'
          AND m.deleted_at IS NULL AND m.text_purged_at IS NULL
        WHERE (${bot}::uuid IS NULL OR b.bot_instance_id = ${bot}::uuid)
        UNION ALL
        SELECT 'TICKET:' || t.id::text AS thread_id, e.failed_step_source, m.body, m.created_at
        FROM recent e
        JOIN tickets t ON t.tenant_id = e.tenant_id AND t.id = e.ticket_id
          AND t.customer_id = e.customer_id AND t.origin = 'BOT'
        LEFT JOIN support_ai_ticket_holds h ON h.tenant_id = t.tenant_id AND h.ticket_id = t.id
        JOIN ticket_messages m ON m.tenant_id = t.tenant_id AND m.ticket_id = t.id
          AND m.id::text = e.failed_step_source->>'messageId' AND m.sender_type = 'CUSTOMER'
        WHERE e.control_epoch = coalesce(h.epoch, 0)
          AND (${bot}::uuid IS NULL OR t.bot_instance_id = ${bot}::uuid)
      )
      SELECT thread_id, failed_step_source, body, observed_at::text FROM verified
      WHERE observed_at >= ${since}::timestamptz AND observed_at <= statement_timestamp()
        AND length(body) BETWEEN 1 AND 1500
    `);
    return result.rows.flatMap(({ thread_id, failed_step_source, body, observed_at }) => {
      const source = supportTroubleshootingFailedStepSourceSchema.safeParse(failed_step_source);
      const at = new Date(observed_at);
      if (
        !source.success ||
        at.getTime() <= Date.parse(source.data.recordedAt) ||
        recordedTroubleshootingStepResult(body) !== 'FAILED'
      )
        return [];
      return [
        { articleId: source.data.articleId, revision: source.data.revision, thread: thread_id, at },
      ];
    });
  }

  async findArticle(
    scope: ScopeContext,
    id: string,
    tx?: unknown,
  ): Promise<KnowledgeArticleRecord | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await exec(this.db, tx)
      .select()
      .from(supportKnowledgeArticles)
      .where(
        and(eq(supportKnowledgeArticles.tenantId, tenantId), eq(supportKnowledgeArticles.id, id)),
      )
      .limit(1);
    return row === undefined ? null : article(row);
  }

  async countArticles(scope: ScopeContext, tx: unknown): Promise<number> {
    const tenantId = requireTenantId(scope);
    const [row] = await exec(this.db, tx)
      .select({ n: count() })
      .from(supportKnowledgeArticles)
      .where(eq(supportKnowledgeArticles.tenantId, tenantId));
    return Number(row?.n ?? 0);
  }

  async lockArticleCapacity(scope: ScopeContext, tx: TransactionScope): Promise<void> {
    await tx.tx.execute(
      sql`SELECT pg_advisory_xact_lock(19265, hashtext(${requireTenantId(scope)}))`,
    );
  }

  async insertArticle(
    scope: ScopeContext,
    row: {
      readonly id: string;
      readonly source: SupportKnowledgeSource;
      readonly state: SupportKnowledgeArticleState;
      readonly content: SupportKnowledgeContent;
      readonly revision: number;
      readonly candidateId: string | null;
      readonly createdByAdminId: string | null;
      readonly review?: { readonly adminId: string; readonly intervalDays: number };
      /** TB9: the source item a NEXA_BUILD article is built from, and the hash applied. */
      readonly built?: {
        readonly sourceType: SupportKnowledgeBuildSourceType;
        readonly sourceKey: string;
        readonly hash: string;
      };
      readonly now: Date;
      readonly portable?: {
        readonly externalRef: string;
        readonly metadata: PortableKnowledgeMetadata;
        readonly replacement?: { readonly articleId: string; readonly expectedVersion: number };
      };
    },
    tx: unknown,
  ): Promise<KnowledgeArticleRecord> {
    const tenantId = requireTenantId(scope);
    const [inserted] = await exec(this.db, tx)
      .insert(supportKnowledgeArticles)
      .values({
        id: row.id,
        tenantId,
        source: row.source,
        state: row.state,
        enabled:
          row.portable === undefined ||
          (row.portable.replacement === undefined &&
            row.portable.metadata.automation === 'AUTOMATIC'),
        title: row.content.title,
        body: row.content.body,
        category: row.content.category,
        tags: [...row.content.tags],
        revision: row.revision,
        version: 1,
        candidateId: row.candidateId,
        createdByAdminId: row.createdByAdminId,
        ...(row.review === undefined
          ? {}
          : {
              reviewedAt: row.now,
              reviewedByAdminId: row.review.adminId,
              reviewedRevision: row.revision,
              reviewIntervalDays: row.review.intervalDays,
            }),
        sourceType: row.built?.sourceType ?? null,
        sourceKey: row.built?.sourceKey ?? null,
        builtRevision: row.built === undefined ? null : row.revision,
        builtHash: row.built?.hash ?? null,
        externalRef: row.portable?.externalRef ?? null,
        portableMetadata: row.portable?.metadata ?? null,
        portableReplacement: row.portable?.replacement ?? null,
        createdAt: row.now,
        updatedAt: row.now,
      })
      .returning();
    if (inserted === undefined)
      throw new Error('support_knowledge_articles: insert returned nothing.');
    return article(inserted);
  }

  /**
   * Replaces an article's content, conditional on the version AND on a state in `from`.
   * `publish` advances `revision` by one (an approved article's edit is a new revision; a
   * draft's is not) and, with `to`, moves the state in the same statement.
   */
  async rewrite(
    scope: ScopeContext,
    id: string,
    input: {
      readonly expectedVersion: number;
      readonly from: readonly SupportKnowledgeArticleState[];
      readonly to?: SupportKnowledgeArticleState;
      readonly content?: SupportKnowledgeContent;
      readonly metadata?: PortableKnowledgeMetadata;
      readonly enabled?: boolean;
      readonly publish: boolean;
      readonly review?: { readonly adminId: string; readonly intervalDays: number };
      readonly now: Date;
    },
    tx: unknown,
  ): Promise<KnowledgeArticleRecord | null> {
    const tenantId = requireTenantId(scope);
    const content = input.content;
    const [row] = await exec(this.db, tx)
      .update(supportKnowledgeArticles)
      .set({
        ...(content === undefined
          ? {}
          : {
              title: content.title,
              body: content.body,
              category: content.category,
              tags: [...content.tags],
            }),
        ...(input.to === undefined ? {} : { state: input.to }),
        ...(input.metadata === undefined
          ? {}
          : {
              portableMetadata: input.metadata,
              enabled: input.metadata.automation === 'AUTOMATIC' && (input.enabled ?? true),
            }),
        revision: input.publish
          ? sql`${supportKnowledgeArticles.revision} + 1`
          : sql`${supportKnowledgeArticles.revision}`,
        ...(input.review === undefined
          ? {}
          : {
              reviewedAt: input.now,
              reviewedByAdminId: input.review.adminId,
              reviewedRevision: sql`${supportKnowledgeArticles.revision} + ${input.publish ? 1 : 0}`,
              reviewIntervalDays: input.review.intervalDays,
            }),
        version: sql`${supportKnowledgeArticles.version} + 1`,
        updatedAt: input.now,
      })
      .where(
        and(
          eq(supportKnowledgeArticles.tenantId, tenantId),
          eq(supportKnowledgeArticles.id, id),
          eq(supportKnowledgeArticles.version, input.expectedVersion),
          inArray(supportKnowledgeArticles.state, [...input.from]),
        ),
      )
      .returning();
    return row === undefined ? null : article(row);
  }

  async setEnabled(
    scope: ScopeContext,
    id: string,
    input: { readonly enabled: boolean; readonly expectedVersion: number; readonly now: Date },
    tx: unknown,
  ): Promise<KnowledgeArticleRecord | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await exec(this.db, tx)
      .update(supportKnowledgeArticles)
      .set({
        enabled: input.enabled,
        version: sql`${supportKnowledgeArticles.version} + 1`,
        updatedAt: input.now,
      })
      .where(
        and(
          eq(supportKnowledgeArticles.tenantId, tenantId),
          eq(supportKnowledgeArticles.id, id),
          eq(supportKnowledgeArticles.version, input.expectedVersion),
          eq(supportKnowledgeArticles.enabled, !input.enabled),
        ),
      )
      .returning();
    return row === undefined ? null : article(row);
  }

  /** Append-only: the table's trigger refuses UPDATE and DELETE. */
  async insertRevision(
    scope: ScopeContext,
    row: {
      readonly id: string;
      readonly article: KnowledgeArticleRecord;
      readonly origin: SupportKnowledgeRevisionOrigin;
      readonly reviewerAdminId: string | null;
      readonly now: Date;
    },
    tx: unknown,
  ): Promise<void> {
    const tenantId = requireTenantId(scope);
    await exec(this.db, tx)
      .insert(supportKnowledgeRevisions)
      .values({
        id: row.id,
        tenantId,
        articleId: row.article.id,
        revision: row.article.revision,
        origin: row.origin,
        title: row.article.title,
        body: row.article.body,
        category: row.article.category,
        tags: [...row.article.tags],
        reviewerAdminId: row.reviewerAdminId,
        createdAt: row.now,
      });
  }

  async revisions(
    scope: ScopeContext,
    articleId: string,
  ): Promise<readonly KnowledgeRevisionRecord[]> {
    const tenantId = requireTenantId(scope);
    const rows = await this.db
      .select()
      .from(supportKnowledgeRevisions)
      .where(
        and(
          eq(supportKnowledgeRevisions.tenantId, tenantId),
          eq(supportKnowledgeRevisions.articleId, articleId),
        ),
      )
      .orderBy(desc(supportKnowledgeRevisions.revision));
    return rows.map((row) => ({
      articleId: row.articleId,
      revision: row.revision,
      origin: row.origin as SupportKnowledgeRevisionOrigin,
      title: row.title,
      body: row.body,
      category: row.category as SupportKnowledgeCategory,
      tags: row.tags,
      reviewerAdminId: row.reviewerAdminId,
      createdAt: row.createdAt,
    }));
  }

  // --- candidates ----------------------------------------------------------------

  async listCandidates(
    scope: ScopeContext,
    filter: { readonly state?: SupportLearningCandidateState | undefined },
    limit: number,
  ): Promise<readonly LearningCandidateRecord[]> {
    const tenantId = requireTenantId(scope);
    const rows = await this.db
      .select()
      .from(supportLearningCandidates)
      .where(
        and(
          eq(supportLearningCandidates.tenantId, tenantId),
          filter.state === undefined
            ? undefined
            : eq(supportLearningCandidates.state, filter.state),
        ),
      )
      .orderBy(desc(supportLearningCandidates.createdAt), asc(supportLearningCandidates.id))
      .limit(limit);
    return rows.map(candidate);
  }

  async findCandidate(
    scope: ScopeContext,
    id: string,
    tx?: unknown,
  ): Promise<LearningCandidateRecord | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await exec(this.db, tx)
      .select()
      .from(supportLearningCandidates)
      .where(
        and(eq(supportLearningCandidates.tenantId, tenantId), eq(supportLearningCandidates.id, id)),
      )
      .limit(1);
    return row === undefined ? null : candidate(row);
  }

  /**
   * The most recent PENDING and APPROVED candidates for the duplicate check
   * (Phase 4 PR-2): a PENDING one takes a merge, an APPROVED one makes the new lesson a
   * replacement of its article. A rejected lesson is never matched.
   */
  async recentDedupeCandidates(
    scope: ScopeContext,
    limit: number,
  ): Promise<
    readonly {
      readonly id: string;
      readonly normalizedTitle: string;
      readonly state: SupportLearningCandidateState;
      readonly articleId: string | null;
      readonly body: string | null;
      readonly category: SupportKnowledgeCategory;
    }[]
  > {
    const tenantId = requireTenantId(scope);
    const rows = await this.db
      .select({
        id: supportLearningCandidates.id,
        normalizedTitle: supportLearningCandidates.normalizedTitle,
        state: supportLearningCandidates.state,
        articleId: supportLearningCandidates.articleId,
        body: sql<
          string | null
        >`CASE WHEN ${supportLearningCandidates.state} = 'PENDING' THEN ${supportLearningCandidates.body} ELSE NULL END`,
        category: supportLearningCandidates.category,
      })
      .from(supportLearningCandidates)
      .where(
        and(
          eq(supportLearningCandidates.tenantId, tenantId),
          inArray(supportLearningCandidates.state, ['PENDING', 'APPROVED']),
        ),
      )
      .orderBy(desc(supportLearningCandidates.createdAt), desc(supportLearningCandidates.id))
      .limit(limit);
    return rows.map((row) => ({
      ...row,
      state: row.state as SupportLearningCandidateState,
      category: row.category as SupportKnowledgeCategory,
    }));
  }

  /**
   * Inserts a candidate, or — when its normalised title is already taken by a PENDING row
   * (Phase 4 PR-2; it was any state) — writes nothing and returns null. The unique index
   * decides, so two replicas proposing the same lesson produce one candidate.
   */
  async insertCandidate(
    scope: ScopeContext,
    row: {
      readonly id: string;
      readonly state: 'PENDING' | 'REJECTED';
      readonly title: string;
      readonly normalizedTitle: string;
      readonly body: string;
      readonly category: SupportKnowledgeCategory;
      readonly tags: readonly string[];
      readonly rationale: string;
      readonly confidence: SupportAiConfidence;
      readonly rejectReason: SupportLearningRejectReason | null;
      readonly sensitiveKinds: readonly SupportLearningSensitiveKind[];
      readonly source: LearningSourceRef;
      readonly jobId: string;
      readonly provider: SupportAiProvider | null;
      readonly model: string | null;
      /** Phase 4 PR-2. */
      readonly replacesArticleId?: string | null;
      readonly relatedArticleId?: string | null;
      readonly contradictionFlag?: boolean;
      readonly assisted?: boolean;
      readonly now: Date;
    },
    tx: unknown,
  ): Promise<LearningCandidateRecord | null> {
    const tenantId = requireTenantId(scope);
    const [inserted] = await exec(this.db, tx)
      .insert(supportLearningCandidates)
      .values({
        id: row.id,
        tenantId,
        state: row.state,
        title: row.title,
        normalizedTitle: row.normalizedTitle,
        body: row.body,
        category: row.category,
        tags: [...row.tags],
        rationale: row.rationale,
        confidence: row.confidence,
        rejectReason: row.rejectReason,
        sensitiveKinds: [...row.sensitiveKinds],
        conversationId: row.source.conversationId,
        sourceOutboundId: row.source.outboundId ?? null,
        sourceMessageId: row.source.messageId ?? null,
        sourceRefs: [row.source],
        sourceCount: 1,
        jobId: row.jobId,
        provider: row.provider,
        model: row.model?.slice(0, 128) ?? null,
        replacesArticleId: row.replacesArticleId ?? null,
        relatedArticleId: row.relatedArticleId ?? null,
        contradictionFlag: row.contradictionFlag ?? false,
        assisted: row.assisted ?? false,
        reviewedAt: row.state === 'REJECTED' ? row.now : null,
        createdAt: row.now,
        updatedAt: row.now,
      })
      .onConflictDoNothing({
        target: [supportLearningCandidates.tenantId, supportLearningCandidates.normalizedTitle],
        where: pendingOnly,
      })
      .returning();
    return inserted === undefined ? null : candidate(inserted);
  }

  async findByNormalizedTitle(
    scope: ScopeContext,
    normalizedTitle: string,
    tx?: unknown,
  ): Promise<LearningCandidateRecord | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await exec(this.db, tx)
      .select()
      .from(supportLearningCandidates)
      .where(
        and(
          eq(supportLearningCandidates.tenantId, tenantId),
          eq(supportLearningCandidates.normalizedTitle, normalizedTitle),
          pendingOnly,
        ),
      )
      .limit(1);
    return row === undefined ? null : candidate(row);
  }

  /**
   * Records one more source of an existing lesson. The version is NOT advanced: a merge
   * changes nothing a reviewer decides on, and must not turn their approval into a conflict.
   * The reference list is bounded; the count is not.
   */
  async mergeSource(
    scope: ScopeContext,
    id: string,
    source: LearningSourceRef,
    now: Date,
    tx: unknown,
    expectedBody?: { readonly body: string; readonly cutoff: Date },
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const updated = await exec(this.db, tx)
      .update(supportLearningCandidates)
      .set({
        sourceRefs: sql`CASE WHEN jsonb_array_length(${supportLearningCandidates.sourceRefs}) < ${SUPPORT_LEARNING_MAX_SOURCES}
          THEN ${supportLearningCandidates.sourceRefs} || ${JSON.stringify([source])}::jsonb
          ELSE ${supportLearningCandidates.sourceRefs} END`,
        sourceCount: sql`${supportLearningCandidates.sourceCount} + 1`,
        updatedAt: now,
      })
      .where(
        and(
          eq(supportLearningCandidates.tenantId, tenantId),
          eq(supportLearningCandidates.id, id),
          // Review of PR #367: only into a candidate still PENDING, decided atomically here.
          eq(supportLearningCandidates.state, 'PENDING'),
          expectedBody === undefined
            ? undefined
            : and(
                isNull(supportLearningCandidates.textPurgedAt),
                eq(supportLearningCandidates.body, expectedBody.body),
                gte(supportLearningCandidates.createdAt, expectedBody.cutoff),
              ),
        ),
      )
      .returning({ id: supportLearningCandidates.id });
    return updated.length > 0;
  }

  /** PENDING → APPROVED, naming the version the reviewer read and the article it published. */
  async approveCandidate(
    scope: ScopeContext,
    id: string,
    input: {
      readonly expectedVersion: number;
      readonly articleId: string;
      readonly reviewerAdminId: string;
      readonly now: Date;
    },
    tx: unknown,
  ): Promise<LearningCandidateRecord | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await exec(this.db, tx)
      .update(supportLearningCandidates)
      .set({
        state: 'APPROVED',
        articleId: input.articleId,
        reviewedByAdminId: input.reviewerAdminId,
        reviewedAt: input.now,
        version: sql`${supportLearningCandidates.version} + 1`,
        updatedAt: input.now,
      })
      .where(
        and(
          eq(supportLearningCandidates.tenantId, tenantId),
          eq(supportLearningCandidates.id, id),
          eq(supportLearningCandidates.state, 'PENDING'),
          eq(supportLearningCandidates.version, input.expectedVersion),
        ),
      )
      .returning();
    return row === undefined ? null : candidate(row);
  }

  /** PENDING → REJECTED by a reviewer. Terminal. */
  async rejectCandidate(
    scope: ScopeContext,
    id: string,
    input: {
      readonly expectedVersion: number;
      readonly reviewerAdminId: string;
      readonly now: Date;
    },
    tx: unknown,
  ): Promise<LearningCandidateRecord | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await exec(this.db, tx)
      .update(supportLearningCandidates)
      .set({
        state: 'REJECTED',
        rejectReason: 'REVIEWER',
        reviewedByAdminId: input.reviewerAdminId,
        reviewedAt: input.now,
        version: sql`${supportLearningCandidates.version} + 1`,
        updatedAt: input.now,
      })
      .where(
        and(
          eq(supportLearningCandidates.tenantId, tenantId),
          eq(supportLearningCandidates.id, id),
          eq(supportLearningCandidates.state, 'PENDING'),
          eq(supportLearningCandidates.version, input.expectedVersion),
        ),
      )
      .returning();
    return row === undefined ? null : candidate(row);
  }

  /**
   * ADR-0035 consequences: the text of a candidate never approved — title, body, rationale and
   * tags — is purged after the retention. Only the normalised title stays, because the
   * duplicate check matches it (a reviewer's rejection is not re-proposed); it is the scrubbed
   * title folded to a match key, and no view or audit row carries it.
   */
  async purgeCandidateText(
    scope: ScopeContext,
    cutoff: Date,
    now: Date,
    limit: number,
    tx?: unknown,
  ): Promise<number> {
    const tenantId = requireTenantId(scope);
    const db = exec(this.db, tx);
    const due = db
      .select({ id: supportLearningCandidates.id })
      .from(supportLearningCandidates)
      .where(
        and(
          eq(supportLearningCandidates.tenantId, tenantId),
          inArray(supportLearningCandidates.state, ['PENDING', 'REJECTED']),
          lt(supportLearningCandidates.createdAt, cutoff),
          isNull(supportLearningCandidates.textPurgedAt),
        ),
      )
      .limit(limit);
    const rows = await db
      .update(supportLearningCandidates)
      .set({
        title: null,
        body: null,
        rationale: null,
        relatedArticleId: null,
        contradictionFlag: false,
        tags: sql`'{}'::text[]`,
        textPurgedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(supportLearningCandidates.tenantId, tenantId),
          inArray(supportLearningCandidates.id, due),
          inArray(supportLearningCandidates.state, ['PENDING', 'REJECTED']),
        ),
      )
      .returning({ id: supportLearningCandidates.id });
    return rows.length;
  }

  // --- learning jobs -----------------------------------------------------------------

  /** False when the key already has a job (of any state): idempotent on the reply. */
  async insertJob(
    scope: ScopeContext,
    row: {
      readonly id: string;
      readonly conversationId: string;
      /** Exactly one of the two (D8; the table's CHECK). */
      readonly sourceOutboundId: string | null;
      readonly sourceMessageId: string | null;
      readonly trigger: SupportLearningJobTrigger;
      readonly requestedByAdminId: string | null;
      readonly idempotencyKey: string;
      readonly now: Date;
    },
    tx: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const inserted = await exec(this.db, tx)
      .insert(supportLearningJobs)
      .values({
        id: row.id,
        tenantId,
        conversationId: row.conversationId,
        sourceOutboundId: row.sourceOutboundId,
        sourceMessageId: row.sourceMessageId,
        trigger: row.trigger,
        requestedByAdminId: row.requestedByAdminId,
        idempotencyKey: row.idempotencyKey,
        createdAt: row.now,
        updatedAt: row.now,
      })
      .onConflictDoNothing({
        target: [supportLearningJobs.tenantId, supportLearningJobs.idempotencyKey],
      })
      .returning({ id: supportLearningJobs.id });
    return inserted.length > 0;
  }

  async findJobByKey(
    scope: ScopeContext,
    key: string,
    tx?: unknown,
  ): Promise<LearningJobRecord | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await exec(this.db, tx)
      .select()
      .from(supportLearningJobs)
      .where(
        and(
          eq(supportLearningJobs.tenantId, tenantId),
          eq(supportLearningJobs.idempotencyKey, key),
        ),
      )
      .limit(1);
    return row === undefined ? null : job(row);
  }

  async findJob(scope: ScopeContext, id: string): Promise<LearningJobRecord | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await this.db
      .select()
      .from(supportLearningJobs)
      .where(and(eq(supportLearningJobs.tenantId, tenantId), eq(supportLearningJobs.id, id)))
      .limit(1);
    return row === undefined ? null : job(row);
  }

  async releaseInterruptedLearningClaim(
    scope: ScopeContext,
    job: LearningJobRecord,
    tx: TransactionScope,
  ): Promise<void> {
    if (job.claimedUntil == null) return;
    await exec(this.db, tx)
      .update(supportLearningJobs)
      .set({
        claimedUntil: null,
        dispatchClaimToken: null,
        attempts: sql`${supportLearningJobs.attempts} - 1`,
      })
      .where(
        and(
          eq(supportLearningJobs.tenantId, requireTenantId(scope)),
          eq(supportLearningJobs.id, job.id),
          eq(supportLearningJobs.state, 'QUEUED'),
          eq(supportLearningJobs.attempts, job.attempts),
          eq(supportLearningJobs.claimedUntil, job.claimedUntil),
          sql`${supportLearningJobs.dispatchClaimToken} IS NOT DISTINCT FROM ${job.dispatchClaimToken ?? null}::uuid`,
          sql`${supportLearningJobs.attempts} > 0 AND ${supportLearningJobs.claimedUntil} > clock_timestamp()`,
        ),
      );
  }

  async lockLearningClaim(scope: ScopeContext, job: LearningJobRecord, tx: TransactionScope) {
    if (job.claimedUntil == null) return null;
    const [row] = await exec(this.db, tx)
      .select({ expiresAt: supportLearningJobs.claimedUntil })
      .from(supportLearningJobs)
      .where(
        and(
          eq(supportLearningJobs.tenantId, requireTenantId(scope)),
          eq(supportLearningJobs.id, job.id),
          eq(supportLearningJobs.state, 'QUEUED'),
          eq(supportLearningJobs.attempts, job.attempts),
          eq(supportLearningJobs.claimedUntil, job.claimedUntil),
          sql`${supportLearningJobs.dispatchClaimToken} IS NOT DISTINCT FROM ${job.dispatchClaimToken ?? null}::uuid`,
        ),
      )
      .for('update');
    return row?.expiresAt ?? null;
  }

  /**
   * The tenant's learning-enqueue lock, held to the end of `tx`: every enqueue counts its
   * windows under it, so two racing proposals cannot both see an empty window.
   */
  async lockLearningEnqueue(scope: ScopeContext, tx: unknown): Promise<void> {
    const tenantId = requireTenantId(scope);
    await exec(this.db, tx).execute(
      sql`SELECT pg_advisory_xact_lock(${SUPPORT_LEARNING_ENQUEUE_LOCK_CLASS}, hashtext(${tenantId}))`,
    );
  }

  /** Jobs since `since`: of one conversation when it is named, else of the whole tenant. */
  async countJobsSince(
    scope: ScopeContext,
    since: Date,
    conversationId: string | null,
    tx: unknown,
  ): Promise<number> {
    const tenantId = requireTenantId(scope);
    const [row] = await exec(this.db, tx)
      .select({ n: count() })
      .from(supportLearningJobs)
      .where(
        and(
          eq(supportLearningJobs.tenantId, tenantId),
          gte(supportLearningJobs.createdAt, since),
          conversationId === null
            ? undefined
            : eq(supportLearningJobs.conversationId, conversationId),
        ),
      );
    return Number(row?.n ?? 0);
  }

  /** Leases due QUEUED jobs (unclaimed, or whose lease ran out), oldest first. */
  async claimDue(
    scope: ScopeContext,
    now: Date,
    leaseUntil: Date,
    limit: number,
    tx?: TransactionScope,
  ): Promise<readonly LearningJobRecord[]> {
    const tenantId = requireTenantId(scope);
    const dispatchClaimToken = tx === undefined ? null : await assistantDispatchClaimToken(tx);
    if (dispatchClaimToken === false) return [];
    const db = exec(this.db, tx);
    const free = or(
      isNull(supportLearningJobs.claimedUntil),
      lte(supportLearningJobs.claimedUntil, now),
      dispatchClaimToken === null
        ? undefined
        : ne(supportLearningJobs.dispatchClaimToken, dispatchClaimToken),
    );
    const selected = await db
      .select({ id: supportLearningJobs.id })
      .from(supportLearningJobs)
      .where(
        and(
          eq(supportLearningJobs.tenantId, tenantId),
          eq(supportLearningJobs.state, 'QUEUED'),
          free,
        ),
      )
      .orderBy(asc(supportLearningJobs.createdAt), asc(supportLearningJobs.id))
      .limit(limit);
    if (selected.length === 0) return [];
    const rows = await db
      .update(supportLearningJobs)
      .set({
        claimedUntil: leaseUntil,
        dispatchClaimToken,
        attempts: sql`${supportLearningJobs.attempts} + 1`,
        updatedAt: now,
      })
      .where(
        and(
          eq(supportLearningJobs.tenantId, tenantId),
          inArray(
            supportLearningJobs.id,
            selected.map((row) => row.id),
          ),
          eq(supportLearningJobs.state, 'QUEUED'),
          free,
        ),
      )
      .returning();
    return rows.map(job);
  }

  /** Resolves a job, ONLY from QUEUED: a late second result writes nothing. */
  async finishJob(
    scope: ScopeContext,
    id: string,
    result: {
      readonly state: 'DONE' | 'FAILED';
      readonly outcome: SupportLearningJobOutcome;
      readonly candidateId?: string | null;
      readonly now: Date;
    },
    tx?: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await exec(this.db, tx)
      .update(supportLearningJobs)
      .set({
        state: result.state,
        outcome: result.outcome,
        candidateId: result.candidateId ?? null,
        claimedUntil: null,
        dispatchClaimToken: null,
        updatedAt: result.now,
      })
      .where(
        and(
          eq(supportLearningJobs.tenantId, tenantId),
          eq(supportLearningJobs.id, id),
          eq(supportLearningJobs.state, 'QUEUED'),
        ),
      )
      .returning({ id: supportLearningJobs.id });
    return rows.length > 0;
  }

  // --- TB9: the knowledge build ---------------------------------------------------------

  /** Every NEXA_BUILD article of the tenant, whatever its state: the diff's other side. */
  async listBuilt(scope: ScopeContext, tx: unknown): Promise<readonly KnowledgeArticleRecord[]> {
    const tenantId = requireTenantId(scope);
    const rows = await exec(this.db, tx)
      .select()
      .from(supportKnowledgeArticles)
      .where(
        and(
          eq(supportKnowledgeArticles.tenantId, tenantId),
          eq(supportKnowledgeArticles.source, 'NEXA_BUILD'),
        ),
      );
    return rows.map(article);
  }

  /**
   * Replaces a built article's text with a build's, ONLY from the revision the build saw and in
   * APPROVED. `unedited`: also only when no reviewer edited it since the last build apply (an
   * UPDATE); without it, the reviewer's explicit TAKE_BUILD on a CONFLICT. The new revision
   * becomes the built revision.
   */
  async rewriteBuilt(
    scope: ScopeContext,
    id: string,
    input: {
      readonly baseRevision: number;
      readonly unedited: boolean;
      readonly content: SupportKnowledgeContent;
      readonly hash: string;
      readonly now: Date;
      readonly review?: { readonly adminId: string; readonly intervalDays: number };
    },
    tx: unknown,
  ): Promise<KnowledgeArticleRecord | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await exec(this.db, tx)
      .update(supportKnowledgeArticles)
      .set({
        title: input.content.title,
        body: input.content.body,
        category: input.content.category,
        tags: [...input.content.tags],
        revision: sql`${supportKnowledgeArticles.revision} + 1`,
        builtRevision: sql`${supportKnowledgeArticles.revision} + 1`,
        ...(input.review === undefined
          ? {}
          : {
              reviewedAt: input.now,
              reviewedByAdminId: input.review.adminId,
              reviewedRevision: sql`${supportKnowledgeArticles.revision} + 1`,
              reviewIntervalDays: input.review.intervalDays,
            }),
        builtHash: input.hash,
        version: sql`${supportKnowledgeArticles.version} + 1`,
        updatedAt: input.now,
      })
      .where(
        and(
          eq(supportKnowledgeArticles.tenantId, tenantId),
          eq(supportKnowledgeArticles.id, id),
          eq(supportKnowledgeArticles.source, 'NEXA_BUILD'),
          eq(supportKnowledgeArticles.state, 'APPROVED'),
          eq(supportKnowledgeArticles.revision, input.baseRevision),
          input.unedited
            ? eq(supportKnowledgeArticles.builtRevision, input.baseRevision)
            : undefined,
        ),
      )
      .returning();
    return row === undefined ? null : article(row);
  }

  /**
   * Review of PR #367 — the built articles the AUTOMATIC refresh retired (its source left the
   * allowlist) and nothing has written since: a RETIRED NEXA_BUILD article, unedited
   * (`revision = built_revision`), whose last write was an APPLIED RETIRE proposal of a build no
   * administrator ran (`created_by_admin_id IS NULL`). A reviewer's own retirement writes no
   * proposal, and a later write moves `updated_at` past the proposal's decision, so neither is
   * ever reinstated by the refresh.
   */
  async autoRetiredBuilt(
    scope: ScopeContext,
    tx?: unknown,
  ): Promise<readonly KnowledgeArticleRecord[]> {
    const tenantId = requireTenantId(scope);
    const rows = await exec(this.db, tx)
      .select()
      .from(supportKnowledgeArticles)
      .where(
        and(
          eq(supportKnowledgeArticles.tenantId, tenantId),
          eq(supportKnowledgeArticles.source, 'NEXA_BUILD'),
          eq(supportKnowledgeArticles.state, 'RETIRED'),
          sql`${supportKnowledgeArticles.revision} = ${supportKnowledgeArticles.builtRevision}`,
          sql`EXISTS (
            SELECT 1 FROM support_knowledge_build_proposals p
              JOIN support_knowledge_builds b ON b.tenant_id = p.tenant_id AND b.id = p.build_id
             WHERE p.tenant_id = ${supportKnowledgeArticles.tenantId}
               AND p.article_id = ${supportKnowledgeArticles.id}
               AND p.kind = 'RETIRE' AND p.state = 'APPLIED'
               AND b.created_by_admin_id IS NULL
               AND p.decided_at = ${supportKnowledgeArticles.updatedAt})`,
        ),
      );
    return rows.map(article);
  }

  /**
   * Review of PR #367: an automatically retired article whose source is back — RETIRED →
   * APPROVED with the source's current text as the next built revision, conditional on the
   * version read (a concurrent write wins and nothing is reinstated).
   */
  async reinstateBuilt(
    scope: ScopeContext,
    id: string,
    input: {
      readonly expectedVersion: number;
      readonly content: SupportKnowledgeContent;
      readonly hash: string;
      readonly now: Date;
    },
    tx: unknown,
  ): Promise<KnowledgeArticleRecord | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await exec(this.db, tx)
      .update(supportKnowledgeArticles)
      .set({
        state: 'APPROVED',
        title: input.content.title,
        body: input.content.body,
        category: input.content.category,
        tags: [...input.content.tags],
        revision: sql`${supportKnowledgeArticles.revision} + 1`,
        builtRevision: sql`${supportKnowledgeArticles.revision} + 1`,
        builtHash: input.hash,
        version: sql`${supportKnowledgeArticles.version} + 1`,
        updatedAt: input.now,
      })
      .where(
        and(
          eq(supportKnowledgeArticles.tenantId, tenantId),
          eq(supportKnowledgeArticles.id, id),
          eq(supportKnowledgeArticles.source, 'NEXA_BUILD'),
          eq(supportKnowledgeArticles.state, 'RETIRED'),
          eq(supportKnowledgeArticles.version, input.expectedVersion),
        ),
      )
      .returning();
    return row === undefined ? null : article(row);
  }

  /**
   * KEEP_CURRENT: the reviewer saw this source text and kept their edit. Records the hash as
   * acknowledged so the same source text is UNCHANGED next time; the article's text, revision
   * and version are untouched. Conditional on the revision the build saw.
   */
  async acknowledgeBuilt(
    scope: ScopeContext,
    id: string,
    input: { readonly baseRevision: number; readonly hash: string; readonly now: Date },
    tx: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await exec(this.db, tx)
      .update(supportKnowledgeArticles)
      .set({ builtHash: input.hash, updatedAt: input.now })
      .where(
        and(
          eq(supportKnowledgeArticles.tenantId, tenantId),
          eq(supportKnowledgeArticles.id, id),
          eq(supportKnowledgeArticles.source, 'NEXA_BUILD'),
          eq(supportKnowledgeArticles.revision, input.baseRevision),
        ),
      )
      .returning({ id: supportKnowledgeArticles.id });
    return rows.length > 0;
  }

  /** OPEN → SUPERSEDED for the tenant's open build, if any. */
  async supersedeOpenBuild(scope: ScopeContext, now: Date, tx: unknown): Promise<void> {
    const tenantId = requireTenantId(scope);
    await exec(this.db, tx)
      .update(supportKnowledgeBuilds)
      .set({ state: 'SUPERSEDED', updatedAt: now })
      .where(
        and(
          eq(supportKnowledgeBuilds.tenantId, tenantId),
          eq(supportKnowledgeBuilds.state, 'OPEN'),
        ),
      );
  }

  async insertBuild(
    scope: ScopeContext,
    row: {
      readonly id: string;
      readonly createdByAdminId: string | null;
      readonly counts: KnowledgeBuildCounts;
      readonly truncated: number;
      readonly capped: number;
      readonly now: Date;
    },
    proposals: readonly NewProposal[],
    tx: unknown,
  ): Promise<void> {
    const tenantId = requireTenantId(scope);
    const executor = exec(this.db, tx);
    await executor.insert(supportKnowledgeBuilds).values({
      id: row.id,
      tenantId,
      state: 'OPEN',
      createdByAdminId: row.createdByAdminId,
      addCount: row.counts.add,
      updateCount: row.counts.update,
      unchangedCount: row.counts.unchanged,
      conflictCount: row.counts.conflict,
      retireCount: row.counts.retire,
      clippedCount: row.truncated,
      cappedCount: row.capped,
      createdAt: row.now,
      updatedAt: row.now,
    });
    if (proposals.length === 0) return;
    await executor.insert(supportKnowledgeBuildProposals).values(
      proposals.map((proposal) => ({
        id: proposal.id,
        tenantId,
        buildId: row.id,
        sourceType: proposal.sourceType,
        sourceKey: proposal.sourceKey,
        kind: proposal.kind,
        state: proposal.kind === 'UNCHANGED' ? 'SKIPPED' : 'PENDING',
        title: proposal.content.title,
        body: proposal.content.body,
        category: proposal.content.category,
        tags: [...proposal.content.tags],
        contentHash: proposal.hash,
        articleId: proposal.articleId,
        baseRevision: proposal.baseRevision,
        baseTitle: proposal.baseTitle,
        baseBody: proposal.baseBody,
        createdAt: row.now,
        updatedAt: row.now,
      })),
    );
  }

  async findBuild(
    scope: ScopeContext,
    id: string,
    tx?: unknown,
  ): Promise<KnowledgeBuildRecord | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await exec(this.db, tx)
      .select()
      .from(supportKnowledgeBuilds)
      .where(and(eq(supportKnowledgeBuilds.tenantId, tenantId), eq(supportKnowledgeBuilds.id, id)))
      .limit(1);
    return row === undefined ? null : build(row);
  }

  /** The tenant's most recent build, open or not. */
  async latestBuild(scope: ScopeContext): Promise<KnowledgeBuildRecord | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await this.db
      .select()
      .from(supportKnowledgeBuilds)
      .where(eq(supportKnowledgeBuilds.tenantId, tenantId))
      .orderBy(desc(supportKnowledgeBuilds.createdAt), desc(supportKnowledgeBuilds.id))
      .limit(1);
    return row === undefined ? null : build(row);
  }

  async proposals(
    scope: ScopeContext,
    buildId: string,
    tx?: unknown,
  ): Promise<readonly KnowledgeProposalRecord[]> {
    const tenantId = requireTenantId(scope);
    const rows = await exec(this.db, tx)
      .select()
      .from(supportKnowledgeBuildProposals)
      .where(
        and(
          eq(supportKnowledgeBuildProposals.tenantId, tenantId),
          eq(supportKnowledgeBuildProposals.buildId, buildId),
        ),
      )
      .orderBy(
        asc(supportKnowledgeBuildProposals.sourceType),
        asc(supportKnowledgeBuildProposals.title),
        asc(supportKnowledgeBuildProposals.id),
      );
    return rows.map(proposal);
  }

  async findProposal(
    scope: ScopeContext,
    id: string,
    tx?: unknown,
  ): Promise<KnowledgeProposalRecord | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await exec(this.db, tx)
      .select()
      .from(supportKnowledgeBuildProposals)
      .where(
        and(
          eq(supportKnowledgeBuildProposals.tenantId, tenantId),
          eq(supportKnowledgeBuildProposals.id, id),
        ),
      )
      .limit(1);
    return row === undefined ? null : proposal(row);
  }

  /** PENDING → APPLIED | SKIPPED, naming the kind it was decided as. False: it moved. */
  async decideProposal(
    scope: ScopeContext,
    id: string,
    input: {
      readonly kind: SupportKnowledgeProposalKind;
      readonly to: 'APPLIED' | 'SKIPPED';
      readonly resolution: SupportKnowledgeConflictChoice | null;
      readonly articleId?: string;
      readonly adminId: string | null;
      readonly now: Date;
    },
    tx: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await exec(this.db, tx)
      .update(supportKnowledgeBuildProposals)
      .set({
        state: input.to,
        resolution: input.resolution,
        ...(input.articleId === undefined ? {} : { articleId: input.articleId }),
        decidedByAdminId: input.adminId,
        decidedAt: input.now,
        updatedAt: input.now,
      })
      .where(
        and(
          eq(supportKnowledgeBuildProposals.tenantId, tenantId),
          eq(supportKnowledgeBuildProposals.id, id),
          eq(supportKnowledgeBuildProposals.state, 'PENDING'),
          eq(supportKnowledgeBuildProposals.kind, input.kind),
        ),
      )
      .returning({ id: supportKnowledgeBuildProposals.id });
    return rows.length > 0;
  }

  /**
   * A PENDING UPDATE whose article moved since the build becomes a CONFLICT to decide, against
   * the article AS IT IS NOW (substitute review of PR #204, S1): the base is refreshed, so both
   * choices are conditional on the current revision and the reviewer sees the current text.
   * Leaving the build-time base would make TAKE_BUILD and KEEP_CURRENT both refuse for ever.
   */
  async markConflict(
    scope: ScopeContext,
    id: string,
    base: { readonly revision: number; readonly title: string; readonly body: string },
    now: Date,
    tx: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await exec(this.db, tx)
      .update(supportKnowledgeBuildProposals)
      .set({
        kind: 'CONFLICT',
        baseRevision: base.revision,
        baseTitle: base.title,
        baseBody: base.body,
        updatedAt: now,
      })
      .where(
        and(
          eq(supportKnowledgeBuildProposals.tenantId, tenantId),
          eq(supportKnowledgeBuildProposals.id, id),
          eq(supportKnowledgeBuildProposals.state, 'PENDING'),
          eq(supportKnowledgeBuildProposals.kind, 'UPDATE'),
        ),
      )
      .returning({ id: supportKnowledgeBuildProposals.id });
    return rows.length > 0;
  }

  /**
   * The build's counts are the kinds of its proposals AS THEY STAND (N3): recounted from the
   * rows after an apply, so an UPDATE that met an edit is counted as the CONFLICT it now is.
   */
  async recountBuild(scope: ScopeContext, id: string, now: Date, tx: unknown): Promise<void> {
    const tenantId = requireTenantId(scope);
    const p = supportKnowledgeBuildProposals;
    const count = (kind: SupportKnowledgeProposalKind) =>
      sql<number>`(SELECT count(*)::int FROM ${p} WHERE ${p.tenantId} = ${tenantId} AND ${p.buildId} = ${id} AND ${p.kind} = ${kind})`;
    await exec(this.db, tx)
      .update(supportKnowledgeBuilds)
      .set({
        addCount: count('ADD'),
        updateCount: count('UPDATE'),
        unchangedCount: count('UNCHANGED'),
        conflictCount: count('CONFLICT'),
        retireCount: count('RETIRE'),
        updatedAt: now,
      })
      .where(and(eq(supportKnowledgeBuilds.tenantId, tenantId), eq(supportKnowledgeBuilds.id, id)));
  }

  /** Locks the build row for the apply's transaction, so two applies of one build serialise. */
  async lockBuild(
    scope: ScopeContext,
    id: string,
    tx: unknown,
  ): Promise<KnowledgeBuildRecord | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await exec(this.db, tx)
      .select()
      .from(supportKnowledgeBuilds)
      .where(and(eq(supportKnowledgeBuilds.tenantId, tenantId), eq(supportKnowledgeBuilds.id, id)))
      .for('update')
      .limit(1);
    return row === undefined ? null : build(row);
  }
}

export interface KnowledgeBuildCounts {
  readonly add: number;
  readonly update: number;
  readonly unchanged: number;
  readonly conflict: number;
  readonly retire: number;
}

export interface KnowledgeBuildRecord {
  readonly id: string;
  readonly state: SupportKnowledgeBuildState;
  readonly counts: KnowledgeBuildCounts;
  /** Items clipped to the article bounds when the build ran (N2). */
  readonly truncated: number;
  /** Items a per-source or per-build bound dropped, at least (N2). */
  readonly capped: number;
  readonly createdAt: Date;
}

export interface NewProposal {
  readonly id: string;
  readonly sourceType: SupportKnowledgeBuildSourceType;
  readonly sourceKey: string;
  readonly kind: SupportKnowledgeProposalKind;
  readonly content: SupportKnowledgeContent;
  readonly hash: string;
  readonly articleId: string | null;
  readonly baseRevision: number | null;
  readonly baseTitle: string | null;
  readonly baseBody: string | null;
}

export interface KnowledgeProposalRecord extends NewProposal {
  readonly buildId: string;
  readonly state: SupportKnowledgeProposalState;
  readonly resolution: SupportKnowledgeConflictChoice | null;
}

function build(row: typeof supportKnowledgeBuilds.$inferSelect): KnowledgeBuildRecord {
  return {
    id: row.id,
    state: row.state as SupportKnowledgeBuildState,
    counts: {
      add: row.addCount,
      update: row.updateCount,
      unchanged: row.unchangedCount,
      conflict: row.conflictCount,
      retire: row.retireCount,
    },
    truncated: row.clippedCount,
    capped: row.cappedCount,
    createdAt: row.createdAt,
  };
}

function proposal(
  row: typeof supportKnowledgeBuildProposals.$inferSelect,
): KnowledgeProposalRecord {
  return {
    id: row.id,
    buildId: row.buildId,
    sourceType: row.sourceType as SupportKnowledgeBuildSourceType,
    sourceKey: row.sourceKey,
    kind: row.kind as SupportKnowledgeProposalKind,
    state: row.state as SupportKnowledgeProposalState,
    content: {
      title: row.title,
      body: row.body,
      category: row.category as SupportKnowledgeCategory,
      tags: row.tags,
    },
    hash: row.contentHash,
    articleId: row.articleId,
    baseRevision: row.baseRevision,
    baseTitle: row.baseTitle,
    baseBody: row.baseBody,
    resolution: row.resolution as SupportKnowledgeConflictChoice | null,
  };
}
