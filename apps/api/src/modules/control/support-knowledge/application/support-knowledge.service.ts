import {
  SUPPORT_KNOWLEDGE_ERROR_CODES,
  SUPPORT_KNOWLEDGE_LIMITS,
  portableKnowledgeExportFilterSchema,
  portableKnowledgeImportSchema,
  SUPPORT_KNOWLEDGE_STEPS_IMPORT_SETTING_KEY,
  SUPPORT_KNOWLEDGE_REVIEW_SIGNAL_SETTING_KEY,
  portableKnowledgeSelectionSchema,
  supportKnowledgeMatchQuerySchema,
  errors,
  supportKnowledgeControlRequestSchema,
  supportKnowledgeCreateRequestSchema,
  supportKnowledgeEnabledRequestSchema,
  supportKnowledgeUpdateRequestSchema,
  supportLearningApproveRequestSchema,
  supportLearningRejectRequestSchema,
  type ActorContext,
  type AuditWriter,
  type Clock,
  type IdGenerator,
  type IdempotencyStore,
  type OperationalEventRecorder,
  type PermissionKey,
  type PortableKnowledgeImportResult,
  type ScopeContext,
  type SupportKnowledgeArticleState,
  type SupportKnowledgeEffectiveness,
  type SupportKnowledgeBuildSourceType,
  type SupportKnowledgeContent,
  type SupportKnowledgeSource,
  type SupportLearningCandidateState,
  type SupportLearningComparison,
  type UnitOfWork,
} from '@nexa/contracts';
import type { PermissionGuard } from '../../../platform/access/application/permission-guard.js';
import {
  recordMutationDenial,
  runAuthorizedMutation,
} from '../../../platform/access/application/authorized-mutation.js';
import { rememberOnce } from '../../../platform/idempotency/application/remember-once.js';
import { hashRequest } from '../../../platform/idempotency/infrastructure/drizzle-idempotency-store.js';
import type { SessionRepository } from '../../../platform/identity/application/ports.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import { detectSensitive, scrubSensitive } from '../domain/scrubber.js';
import { learningComparison } from '../domain/learning-comparison.js';
import {
  exportedKnowledgeReference,
  portableKnowledgeAllowsAutomaticReply,
  portableKnowledgeSensitive,
  sensitiveKnowledgeReference,
} from '../domain/portable-knowledge.js';
import { prepareKnowledgeImport } from './portable-knowledge-import.js';
import {
  matchingErrorSignature,
  selectRelevantKnowledge,
} from '../../../commerce/support-context/domain/knowledge-relevance.js';
import type { SettingsResolver } from '../../settings/application/settings-resolver.js';
import type {
  DrizzleSupportKnowledgeRepository,
  KnowledgeArticleRecord,
  KnowledgeRevisionRecord,
  LearningCandidateRecord,
} from '../infrastructure/drizzle-support-knowledge.repository.js';

const SUPPORT_KNOWLEDGE_PROPOSE_PERMISSION = 'support_knowledge.propose' satisfies PermissionKey;
export const SUPPORT_KNOWLEDGE_VIEW_PERMISSION = 'support_knowledge.view' satisfies PermissionKey;
export const SUPPORT_KNOWLEDGE_REVIEW_PERMISSION =
  'support_knowledge.review' satisfies PermissionKey;

/** How many rows a list answers with. Bounded; the knowledge base is small by design. */
export const SUPPORT_KNOWLEDGE_LIST_LIMIT = 500;

export interface SupportKnowledgeServiceDeps {
  readonly repository: DrizzleSupportKnowledgeRepository;
  readonly effectiveness?: {
    read(scope: ScopeContext, articleId: string): Promise<SupportKnowledgeEffectiveness | null>;
  };
  readonly guard: PermissionGuard;
  readonly uow: UnitOfWork<TransactionScope>;
  readonly audit: AuditWriter;
  readonly opsLog: OperationalEventRecorder;
  readonly sessions: SessionRepository;
  readonly idempotency: IdempotencyStore;
  readonly scopeActivity: ScopeActivityReader;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  /** L3: the `support.accounts` handles, which knowledge may name. */
  readonly settings: Pick<SettingsResolver, 'valueOf'>;
}

interface Remembered {
  readonly id: string;
}

interface CommandSpec {
  readonly action: string;
  readonly entityType: 'SupportKnowledgeArticle' | 'SupportLearningCandidate';
  readonly entityId: string | null;
  readonly idempotencyKey: string;
  readonly request: Record<string, unknown>;
}

interface Applied<T> {
  readonly result: T;
  readonly id: string;
  /** Null: nothing changed, so nothing is audited (the gateway rule). */
  readonly audit: {
    readonly entityId: string;
    readonly before: Record<string, unknown> | null;
    readonly after: Record<string, unknown>;
  } | null;
}

/**
 * TB8 — the support knowledge base and the review of learning candidates (ADR-0035, §29).
 *
 * Reads charge `support_knowledge.view`; every write charges `support_knowledge.review`, which
 * is HIGH because an approved article is what the support agent repeats to every customer.
 *
 * The rules, each a way to publish something nobody approved:
 *
 *   - Only an APPROVAL publishes. A candidate is `PENDING → APPROVED | REJECTED` by one
 *     conditional UPDATE naming `PENDING` and the version the reviewer read; approve and
 *     «edit then approve» insert the article, its first revision and the transition in ONE
 *     transaction, so a lost race publishes nothing.
 *   - Whatever becomes or stays knowledge is scrubbed as it is written: an approval (edited or
 *     not), an article created or edited, and a draft published. Text the scrubber matches is
 *     refused, whoever typed it and whatever the article's source.
 *   - An edit of APPROVED knowledge is a NEW revision; the old one stays (append-only table).
 *     An edit of a DRAFT publishes nothing.
 *   - Every command takes an idempotency key (a replay answers with the row as it is now),
 *     reads `ScopeActivityReader` inside its transaction, and is audited.
 */
export class SupportKnowledgeService {
  constructor(private readonly deps: SupportKnowledgeServiceDeps) {}

  // --- reads ---------------------------------------------------------------------

  async listArticles(
    scope: ScopeContext,
    actor: ActorContext,
    filter: {
      readonly source?: SupportKnowledgeSource | undefined;
      readonly state?: SupportKnowledgeArticleState | undefined;
      readonly q?: string | undefined;
    },
  ): Promise<readonly KnowledgeArticleRecord[]> {
    await this.deps.guard.check(scope, actor, SUPPORT_KNOWLEDGE_VIEW_PERMISSION);
    const rows = await this.deps.repository.listArticles(
      scope,
      filter,
      SUPPORT_KNOWLEDGE_LIMITS.articles,
    );
    const approved = rows.filter(({ state, enabled }) => state === 'APPROVED' && enabled);
    if (approved.length === 0) return rows;
    const threshold = await this.deps.settings.valueOf<number>(
      scope,
      SUPPORT_KNOWLEDGE_REVIEW_SIGNAL_SETTING_KEY,
    );
    const cutoff = new Date(this.deps.clock.now().getTime() - 14 * 86_400_000);
    const [sources, failedSteps] = await Promise.all([
      this.deps.repository.articleReviewSources(scope, cutoff),
      this.deps.repository.failedArticleStepObservations(scope, cutoff),
    ]);
    if (sources.length < threshold && failedSteps.length < threshold) return rows;
    // Use the same article set regardless of the visible filters. Each accepted reply can
    // corroborate at most one suggestion, even if several articles share an error or app.
    const allApproved = (
      await this.deps.repository.listArticles(
        scope,
        { state: 'APPROVED' },
        SUPPORT_KNOWLEDGE_LIMITS.articles,
      )
    ).filter(({ enabled }) => enabled);
    const technicalArticles = allApproved.filter(
      ({ portableMetadata }) => portableMetadata?.steps?.length || portableMetadata?.app,
    );
    const apps = allApproved.flatMap(({ portableMetadata }) =>
      portableMetadata?.app === undefined ? [] : [portableMetadata.app],
    );
    const suggestions = new Map<string, { count: number; at: Date }>();
    for (const source of sources) {
      if (detectSensitive(source.body).length > 0) continue;
      const comparison = learningComparison(
        { body: source.body, category: null },
        technicalArticles.filter(
          ({ updatedAt, reviewedAt, reviewedRevision, revision }) =>
            updatedAt <= source.at &&
            (reviewedRevision !== revision || reviewedAt === null || source.at > reviewedAt),
        ),
        apps,
      );
      if (!comparison?.differentApp && !comparison?.differentSteps) continue;
      const previous = suggestions.get(comparison.articleId);
      const at = previous !== undefined && previous.at > source.at ? previous.at : source.at;
      suggestions.set(comparison.articleId, { count: (previous?.count ?? 0) + 1, at });
    }
    return rows.map((row) => {
      if (row.state !== 'APPROVED' || !row.enabled) return row;
      const suggestion = suggestions.get(row.id);
      const failures = failedSteps.filter(
        ({ articleId, revision, at }) =>
          articleId === row.id &&
          revision === row.revision &&
          (row.reviewedRevision !== revision || row.reviewedAt === null || at > row.reviewedAt),
      );
      const count = new Set(failures.map(({ thread }) => thread)).size;
      return {
        ...row,
        ...(suggestion === undefined || suggestion.count < threshold
          ? {}
          : { reviewSuggestion: suggestion }),
        ...(count < threshold
          ? {}
          : {
              failedStepReviewSuggestion: {
                count,
                at: new Date(Math.max(...failures.map(({ at }) => at.getTime()))),
              },
            }),
      };
    });
  }

  async articleEffectiveness(
    scope: ScopeContext,
    actor: ActorContext,
    articleId: string,
  ): Promise<SupportKnowledgeEffectiveness | null> {
    await this.deps.guard.check(scope, actor, SUPPORT_KNOWLEDGE_VIEW_PERMISSION);
    await this.deps.guard.check(scope, actor, 'support_ai.configure');
    if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/iu.test(articleId)) throw articleNotFound();
    return (await this.deps.effectiveness?.read(scope, articleId)) ?? null;
  }

  async revisions(
    scope: ScopeContext,
    actor: ActorContext,
    articleId: string,
  ): Promise<readonly KnowledgeRevisionRecord[]> {
    await this.deps.guard.check(scope, actor, SUPPORT_KNOWLEDGE_VIEW_PERMISSION);
    if ((await this.deps.repository.findArticle(scope, articleId)) === null)
      throw articleNotFound();
    return this.deps.repository.revisions(scope, articleId);
  }

  async listCandidates(
    scope: ScopeContext,
    actor: ActorContext,
    filter: { readonly state?: SupportLearningCandidateState | undefined },
  ): Promise<readonly LearningCandidateRecord[]> {
    await this.deps.guard.check(scope, actor, SUPPORT_KNOWLEDGE_VIEW_PERMISSION);
    return this.deps.repository.listCandidates(scope, filter, SUPPORT_KNOWLEDGE_LIST_LIMIT);
  }

  async comparison(
    scope: ScopeContext,
    actor: ActorContext,
    candidateId: string,
  ): Promise<SupportLearningComparison | null> {
    await this.deps.guard.check(scope, actor, SUPPORT_KNOWLEDGE_REVIEW_PERMISSION);
    const candidate = await this.deps.repository.findCandidate(scope, candidateId);
    if (
      candidate === null ||
      candidate.state !== 'PENDING' ||
      candidate.body === null ||
      candidate.sensitiveKinds.length > 0
    )
      return null;
    const articles = await this.deps.repository.listArticles(
      scope,
      { state: 'APPROVED' },
      SUPPORT_KNOWLEDGE_LIMITS.articles,
    );
    const enabled = articles.filter((article) => article.enabled);
    const priorMatch = enabled.find((article) => article.id === candidate.relatedArticleId);
    return learningComparison(
      { body: candidate.body, category: candidate.category },
      priorMatch === undefined
        ? enabled
        : [priorMatch, ...enabled.filter((article) => article !== priorMatch)],
    );
  }

  // --- articles --------------------------------------------------------------------

  async previewImport(
    scope: ScopeContext,
    actor: ActorContext,
    body: unknown,
  ): Promise<PortableKnowledgeImportResult> {
    await this.deps.guard.check(scope, actor, SUPPORT_KNOWLEDGE_REVIEW_PERMISSION);
    const document = portableKnowledgeImportSchema.parse(body);
    const existing = await this.deps.repository.listArticles(
      scope,
      {},
      SUPPORT_KNOWLEDGE_LIMITS.articles,
    );
    const stepsImportEnabled = await this.deps.settings.valueOf<boolean>(
      scope,
      SUPPORT_KNOWLEDGE_STEPS_IMPORT_SETTING_KEY,
    );
    return { rows: prepareKnowledgeImport(document, existing, stepsImportEnabled).result };
  }

  async importDrafts(
    scope: ScopeContext,
    actor: ActorContext,
    body: unknown,
  ): Promise<PortableKnowledgeImportResult> {
    const action = 'support_knowledge.articles.import';
    const denial = { action, entityType: 'SupportKnowledgeArticle', entityId: null };
    return runAuthorizedMutation(
      this.mutationDeps(),
      scope,
      actor,
      SUPPORT_KNOWLEDGE_REVIEW_PERMISSION,
      denial,
      async (tx) => {
        const command = portableKnowledgeSelectionSchema.parse(body);
        const requestHash = hashRequest({
          action,
          document: command.document,
          rows: command.rows,
          replacements: command.replacements,
        });
        await this.deps.repository.lockArticleCapacity(scope, tx);
        const replay = await this.deps.idempotency.find<PortableKnowledgeImportResult>(
          scope,
          actor.surface,
          command.idempotencyKey,
          requestHash,
          tx,
        );
        if (replay !== null) return replay.result;
        if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) {
          throw errors.conflict(
            SUPPORT_KNOWLEDGE_ERROR_CODES.SCOPE_STOPPED,
            'This installation has stopped accepting work.',
          );
        }
        const existing = await this.deps.repository.listArticles(
          scope,
          {},
          SUPPORT_KNOWLEDGE_LIMITS.articles,
          tx,
        );
        const stepsImportEnabled = await this.deps.settings.valueOf<boolean>(
          scope,
          SUPPORT_KNOWLEDGE_STEPS_IMPORT_SETTING_KEY,
          tx,
        );
        const { result, entries } = prepareKnowledgeImport(
          command.document,
          existing,
          stepsImportEnabled,
        );
        const replacements = new Map(
          command.replacements.map((replacement) => [replacement.row, replacement]),
        );
        const byExternalRef = new Map(existing.map((article) => [article.externalRef, article]));
        const now = this.deps.clock.now();
        const rows: PortableKnowledgeImportResult['rows'] = [];
        let capacity = SUPPORT_KNOWLEDGE_LIMITS.articles - existing.length;
        for (const index of command.rows) {
          const row = result[index] ?? { row: index, status: 'INVALID' };
          const proposed = replacements.get(index);
          const replacement =
            row.status === 'CONFLICT' &&
            proposed !== undefined &&
            row.articleId === proposed.articleId &&
            row.expectedVersion === proposed.expectedVersion
              ? { articleId: proposed.articleId, expectedVersion: proposed.expectedVersion }
              : undefined;
          if (row.status !== 'NEW' && replacement === undefined) {
            rows.push(row);
            continue;
          }
          const entry = entries.get(index);
          if (entry?.metadata === undefined)
            throw new Error('A valid knowledge import row lacks content.');
          const externalRef =
            replacement === undefined
              ? entry.externalId
              : `proposal:${hashRequest({ ...replacement, content: entry.content, metadata: entry.metadata })}`;
          const duplicate = byExternalRef.get(externalRef);
          if (duplicate !== undefined) {
            rows.push({ ...row, status: 'UNCHANGED', articleId: duplicate.id });
            continue;
          }
          if (capacity <= 0) {
            rows.push({ ...row, status: 'LIMIT' });
            continue;
          }
          const article = await this.deps.repository.insertArticle(
            scope,
            {
              id: this.deps.ids.uuid(),
              source: 'MANUAL',
              state: 'DRAFT',
              content: entry.content,
              revision: 0,
              candidateId: null,
              createdByAdminId: actor.id,
              now,
              portable: {
                externalRef,
                metadata: entry.metadata,
                ...(replacement === undefined ? {} : { replacement }),
              },
            },
            tx,
          );
          capacity -= 1;
          rows.push({ ...row, status: 'IMPORTED', articleId: article.id });
        }
        const counts = rows.reduce<Partial<Record<(typeof rows)[number]['status'], number>>>(
          (totals, { status }) => ({ ...totals, [status]: (totals[status] ?? 0) + 1 }),
          {},
        );
        await this.deps.audit.record(
          scope,
          actor,
          { ...denial, result: 'SUCCESS', before: null, after: { counts } },
          tx,
        );
        const answer = { rows };
        await rememberOnce(
          this.deps.idempotency,
          scope,
          actor.surface,
          command.idempotencyKey,
          requestHash,
          answer,
          tx,
        );
        return answer;
      },
    );
  }

  async exportArticles(scope: ScopeContext, actor: ActorContext, body: unknown) {
    await this.deps.guard.check(scope, actor, SUPPORT_KNOWLEDGE_REVIEW_PERMISSION);
    const filter = portableKnowledgeExportFilterSchema.parse(body);
    const rows = await this.deps.repository.listArticles(
      scope,
      filter,
      SUPPORT_KNOWLEDGE_LIMITS.articles,
    );
    return {
      version: 1 as const,
      articles: rows
        .filter(
          (row) =>
            row.portableReplacement === undefined &&
            (row.externalRef === undefined || !sensitiveKnowledgeReference(row.externalRef)) &&
            !portableKnowledgeSensitive(row, row.portableMetadata),
        )
        .map((row) => ({
          externalId: row.externalRef ?? exportedKnowledgeReference(row.id),
          content: {
            title: row.title,
            body: row.body,
            category: row.category,
            tags: [...row.tags],
          },
          ...(row.portableMetadata === undefined ? {} : { metadata: row.portableMetadata }),
          review: {
            state: row.state,
            revision: row.revision,
            updatedAt: row.updatedAt.toISOString(),
          },
        })),
    };
  }

  async reviewedDrafts(scope: ScopeContext, actor: ActorContext, ids: readonly string[]) {
    await this.deps.guard.check(scope, actor, SUPPORT_KNOWLEDGE_REVIEW_PERMISSION);
    if (ids.length === 0) return [];
    const uniqueIds = [...new Set(ids)];
    const rows = await this.deps.repository.listArticles(
      scope,
      { state: 'DRAFT', ids: uniqueIds },
      uniqueIds.length,
    );
    if (rows.length !== uniqueIds.length) throw articleNotFound();
    return rows;
  }

  async previewMatches(scope: ScopeContext, actor: ActorContext, body: unknown) {
    const started = this.deps.clock.now().getTime();
    const { question, platform, draftIds } = supportKnowledgeMatchQuerySchema.parse(body);
    const drafts = await this.reviewedDrafts(scope, actor, draftIds);
    const published = await this.deps.repository.activeForContext(
      scope,
      SUPPORT_KNOWLEDGE_LIMITS.articles,
    );
    const candidates = [...drafts, ...published];
    const query = platform === undefined ? question : `${question}\n${platform}`;
    return {
      matches: selectRelevantKnowledge(candidates, query, 5).map((article) => ({
        reference: article.portableMetadata?.reference ?? article.externalRef ?? article.id,
        title: article.title,
        state: article.state,
        automation:
          article.portableMetadata?.automation ??
          (article.state === 'DRAFT' ? 'HUMAN_REVIEW' : 'AUTOMATIC'),
        reason:
          matchingErrorSignature(article, query) === undefined
            ? ('WEIGHTED_RELEVANCE' as const)
            : ('EXACT_SIGNATURE' as const),
      })),
      available: candidates.length,
      elapsedMs: Math.max(0, this.deps.clock.now().getTime() - started),
    };
  }

  /** A reviewer writes an article: published at once as revision 1, or saved as a DRAFT. */
  async createArticle(
    scope: ScopeContext,
    actor: ActorContext,
    body: unknown,
    suggested = false,
  ): Promise<KnowledgeArticleRecord> {
    const command = supportKnowledgeCreateRequestSchema.parse(body);
    const id = this.deps.ids.uuid();
    return this.command(
      scope,
      actor,
      {
        action: 'support_knowledge.article.create',
        entityType: 'SupportKnowledgeArticle',
        entityId: null,
        idempotencyKey: command.idempotencyKey,
        request: { content: command.content, publish: command.publish },
      },
      (rid) => this.articleOrNull(scope, rid),
      async (tx, now) => {
        assertClean(command.content, await this.supportHandles(scope));
        await this.deps.repository.lockArticleCapacity(scope, tx);
        if (
          (await this.deps.repository.countArticles(scope, tx)) >= SUPPORT_KNOWLEDGE_LIMITS.articles
        ) {
          throw errors.conflict(
            SUPPORT_KNOWLEDGE_ERROR_CODES.LIMIT,
            'The knowledge base is full.',
            {
              limit: SUPPORT_KNOWLEDGE_LIMITS.articles,
            },
          );
        }
        const created = await this.deps.repository.insertArticle(
          scope,
          {
            id,
            source: 'MANUAL',
            state: command.publish ? 'APPROVED' : 'DRAFT',
            content: command.content,
            revision: command.publish ? 1 : 0,
            candidateId: null,
            createdByAdminId: actor.id,
            ...(command.publish
              ? {
                  review: {
                    adminId: this.reviewerOf(actor),
                    intervalDays: reviewInterval(command.content),
                  },
                }
              : {}),
            now,
          },
          tx,
        );
        if (command.publish) await this.recordRevision(scope, actor, created, 'MANUAL', now, tx);
        return {
          result: created,
          id,
          audit: { entityId: id, before: null, after: articleAudit(created) },
        };
      },
      suggested ? SUPPORT_KNOWLEDGE_PROPOSE_PERMISSION : SUPPORT_KNOWLEDGE_REVIEW_PERMISSION,
    );
  }

  /**
   * Edits an article's content. APPROVED: a new revision, published in the same statement.
   * DRAFT: the draft changes, nothing is published. RETIRED: refused.
   */
  /**
   * A lesson from somebody who may propose but not publish: a DRAFT nobody reads until a
   * reviewer publishes it. It can never be created approved, whatever the body says.
   */
  async suggestArticle(
    scope: ScopeContext,
    actor: ActorContext,
    body: unknown,
  ): Promise<KnowledgeArticleRecord> {
    const command = supportKnowledgeCreateRequestSchema.parse(body);
    return this.createArticle(scope, actor, { ...command, publish: false }, true);
  }

  async updateArticle(
    scope: ScopeContext,
    actor: ActorContext,
    articleId: string,
    body: unknown,
  ): Promise<KnowledgeArticleRecord> {
    const command = supportKnowledgeUpdateRequestSchema.parse(body);
    return this.command(
      scope,
      actor,
      {
        action: 'support_knowledge.article.update',
        entityType: 'SupportKnowledgeArticle',
        entityId: articleId,
        idempotencyKey: command.idempotencyKey,
        request: {
          articleId,
          expectedVersion: command.expectedVersion,
          content: command.content,
          ...(command.automation === undefined ? {} : { automation: command.automation }),
        },
      },
      (rid) => this.articleOrNull(scope, rid),
      async (tx, now) => {
        const before = await this.requireArticle(scope, articleId, tx);
        assertVersion(before.version, command.expectedVersion);
        if (before.state === 'RETIRED') throw notInState(before.state);
        // Whatever the article's source: a LEARNED article edited after its approval is
        // republished, and a MANUAL one is repeated to every customer just the same. Phase 4
        // PR-2: a built article keeps its source's business allowlist.
        const metadata =
          command.automation === undefined
            ? undefined
            : {
                ...before.portableMetadata,
                automation: command.automation,
              };
        if (
          metadata !== undefined &&
          (before.portableMetadata === undefined || before.state !== 'DRAFT')
        ) {
          throw notInState(before.state);
        }
        await this.assertReviewable(
          scope,
          metadata === undefined ? before : { ...before, portableMetadata: metadata },
          command.content,
        );
        const publish = before.state === 'APPROVED';
        const after = await this.deps.repository.rewrite(
          scope,
          articleId,
          {
            expectedVersion: command.expectedVersion,
            from: [before.state],
            content: command.content,
            ...(metadata === undefined ? {} : { metadata }),
            ...(before.portableReplacement === undefined ? {} : { enabled: false }),
            publish,
            ...(publish
              ? {
                  review: {
                    adminId: this.reviewerOf(actor),
                    intervalDays: reviewInterval(command.content),
                  },
                }
              : {}),
            now,
          },
          tx,
        );
        if (after === null) throw await this.articleMoved(scope, articleId, tx);
        if (publish) await this.recordRevision(scope, actor, after, 'MANUAL', now, tx);
        return {
          result: after,
          id: articleId,
          audit: { entityId: articleId, before: articleAudit(before), after: articleAudit(after) },
        };
      },
    );
  }

  /** DRAFT → APPROVED: publishes the draft as the next revision. */
  async publishArticle(
    scope: ScopeContext,
    actor: ActorContext,
    articleId: string,
    body: unknown,
  ): Promise<KnowledgeArticleRecord> {
    return this.transition(scope, actor, articleId, body, {
      action: 'support_knowledge.article.publish',
      from: ['DRAFT'],
      to: 'APPROVED',
      publish: true,
    });
  }

  /** Confirm one existing revision without editing its content. */
  async confirmArticleReview(
    scope: ScopeContext,
    actor: ActorContext,
    articleId: string,
    body: unknown,
  ): Promise<KnowledgeArticleRecord> {
    const command = supportKnowledgeControlRequestSchema.parse(body);
    return this.command(
      scope,
      actor,
      {
        action: 'support_knowledge.article.review',
        entityType: 'SupportKnowledgeArticle',
        entityId: articleId,
        idempotencyKey: command.idempotencyKey,
        request: { articleId, expectedVersion: command.expectedVersion },
      },
      (rid) => this.articleOrNull(scope, rid),
      async (tx, now) => {
        const before = await this.requireArticle(scope, articleId, tx);
        assertVersion(before.version, command.expectedVersion);
        if (before.state !== 'APPROVED') throw notInState(before.state);
        await this.assertReviewable(scope, before, before);
        const after = await this.deps.repository.rewrite(
          scope,
          articleId,
          {
            expectedVersion: before.version,
            from: ['APPROVED'],
            publish: false,
            now,
            review: {
              adminId: this.reviewerOf(actor),
              intervalDays: before.reviewIntervalDays ?? reviewInterval(before),
            },
          },
          tx,
        );
        if (after === null) throw await this.articleMoved(scope, articleId, tx);
        return {
          result: after,
          id: articleId,
          audit: { entityId: articleId, before: articleAudit(before), after: articleAudit(after) },
        };
      },
    );
  }

  /** DRAFT | APPROVED → RETIRED. The revisions stay; the agent stops reading the article. */
  async retireArticle(
    scope: ScopeContext,
    actor: ActorContext,
    articleId: string,
    body: unknown,
  ): Promise<KnowledgeArticleRecord> {
    return this.transition(scope, actor, articleId, body, {
      action: 'support_knowledge.article.retire',
      from: ['DRAFT', 'APPROVED'],
      to: 'RETIRED',
      publish: false,
    });
  }

  /** Switches an article on or off. Already so: answered unchanged, with no audit row. */
  async setEnabled(
    scope: ScopeContext,
    actor: ActorContext,
    articleId: string,
    body: unknown,
  ): Promise<KnowledgeArticleRecord> {
    const command = supportKnowledgeEnabledRequestSchema.parse(body);
    return this.command(
      scope,
      actor,
      {
        action: 'support_knowledge.article.enabled',
        entityType: 'SupportKnowledgeArticle',
        entityId: articleId,
        idempotencyKey: command.idempotencyKey,
        request: { articleId, expectedVersion: command.expectedVersion, enabled: command.enabled },
      },
      (rid) => this.articleOrNull(scope, rid),
      async (tx, now) => {
        const before = await this.requireArticle(scope, articleId, tx);
        assertVersion(before.version, command.expectedVersion);
        if (
          command.enabled &&
          (before.portableReplacement !== undefined ||
            (before.portableMetadata?.automation !== undefined &&
              before.portableMetadata.automation !== 'AUTOMATIC'))
        ) {
          throw errors.conflict(
            SUPPORT_KNOWLEDGE_ERROR_CODES.NOT_IN_STATE,
            'This knowledge requires human handling.',
          );
        }
        if (before.enabled === command.enabled)
          return { result: before, id: articleId, audit: null };
        const after = await this.deps.repository.setEnabled(
          scope,
          articleId,
          { enabled: command.enabled, expectedVersion: command.expectedVersion, now },
          tx,
        );
        if (after === null) throw await this.articleMoved(scope, articleId, tx);
        return {
          result: after,
          id: articleId,
          audit: { entityId: articleId, before: articleAudit(before), after: articleAudit(after) },
        };
      },
    );
  }

  // --- candidates ------------------------------------------------------------------

  /**
   * Approve, or «edit then approve» (`edit` non-null): ONE transaction inserts the LEARNED
   * article, its revision 1 and moves the candidate `PENDING → APPROVED`. A candidate that
   * moved meanwhile, or whose version is not the reviewer's, publishes nothing.
   */
  async approveCandidate(
    scope: ScopeContext,
    actor: ActorContext,
    candidateId: string,
    body: unknown,
  ): Promise<LearningCandidateRecord> {
    const command = supportLearningApproveRequestSchema.parse(body);
    return this.command(
      scope,
      actor,
      {
        action: 'support_knowledge.candidate.approve',
        entityType: 'SupportLearningCandidate',
        entityId: candidateId,
        idempotencyKey: command.idempotencyKey,
        request: { candidateId, expectedVersion: command.expectedVersion, edit: command.edit },
      },
      (rid) => this.candidateOrNull(scope, rid),
      async (tx, now) => {
        const before = await this.requireCandidate(scope, candidateId, tx);
        if (before.state !== 'PENDING') throw notInState(before.state);
        assertVersion(before.version, command.expectedVersion);
        const content = command.edit ?? asProposed(before);
        // The last line before knowledge: whatever is approved, edited or not, is scrubbed.
        assertClean(content, await this.supportHandles(scope));
        /*
         * Phase 4 PR-2 «جایگزین پاسخ تأییدشده»: a lesson that re-proposes an approved LEARNED
         * article replaces it — a new revision of THAT article, never a second copy — while it
         * is still a LEARNED, APPROVED article; otherwise it is published as a new one.
         */
        const replaced =
          before.replacesArticleId === null
            ? null
            : await this.deps.repository.findArticle(scope, before.replacesArticleId, tx);
        if (replaced !== null && replaced.source === 'LEARNED' && replaced.state === 'APPROVED') {
          const rewritten = await this.deps.repository.rewrite(
            scope,
            replaced.id,
            {
              expectedVersion: replaced.version,
              from: ['APPROVED'],
              content,
              publish: true,
              review: {
                adminId: this.reviewerOf(actor),
                intervalDays: reviewInterval(content),
              },
              now,
            },
            tx,
          );
          if (rewritten === null) throw await this.articleMoved(scope, replaced.id, tx);
          const approved = await this.deps.repository.approveCandidate(
            scope,
            candidateId,
            {
              expectedVersion: command.expectedVersion,
              articleId: rewritten.id,
              reviewerAdminId: this.reviewerOf(actor),
              now,
            },
            tx,
          );
          if (approved === null) throw await this.candidateMoved(scope, candidateId, tx);
          await this.recordRevision(scope, actor, rewritten, 'CANDIDATE', now, tx);
          return {
            result: approved,
            id: candidateId,
            audit: {
              entityId: candidateId,
              before: { state: before.state, version: before.version },
              after: {
                state: approved.state,
                version: approved.version,
                articleId: rewritten.id,
                replaced: true,
                edited: command.edit !== null,
                title: content.title,
                category: content.category,
              },
            },
          };
        }
        await this.deps.repository.lockArticleCapacity(scope, tx);
        if (
          (await this.deps.repository.countArticles(scope, tx)) >= SUPPORT_KNOWLEDGE_LIMITS.articles
        ) {
          throw errors.conflict(
            SUPPORT_KNOWLEDGE_ERROR_CODES.LIMIT,
            'The knowledge base is full.',
            {
              limit: SUPPORT_KNOWLEDGE_LIMITS.articles,
            },
          );
        }
        const article = await this.deps.repository.insertArticle(
          scope,
          {
            id: this.deps.ids.uuid(),
            source: 'LEARNED',
            state: 'APPROVED',
            content,
            revision: 1,
            candidateId,
            createdByAdminId: actor.id,
            review: { adminId: this.reviewerOf(actor), intervalDays: reviewInterval(content) },
            now,
          },
          tx,
        );
        const after = await this.deps.repository.approveCandidate(
          scope,
          candidateId,
          {
            expectedVersion: command.expectedVersion,
            articleId: article.id,
            reviewerAdminId: this.reviewerOf(actor),
            now,
          },
          tx,
        );
        // Zero rows: it moved between the read and the write. The throw rolls the article back.
        if (after === null) throw await this.candidateMoved(scope, candidateId, tx);
        await this.recordRevision(scope, actor, article, 'CANDIDATE', now, tx);
        return {
          result: after,
          id: candidateId,
          audit: {
            entityId: candidateId,
            before: { state: before.state, version: before.version },
            after: {
              state: after.state,
              version: after.version,
              articleId: article.id,
              edited: command.edit !== null,
              title: content.title,
              category: content.category,
            },
          },
        };
      },
    );
  }

  /** PENDING → REJECTED. Terminal: a rejected lesson never enters knowledge, and is kept. */
  async rejectCandidate(
    scope: ScopeContext,
    actor: ActorContext,
    candidateId: string,
    body: unknown,
  ): Promise<LearningCandidateRecord> {
    const command = supportLearningRejectRequestSchema.parse(body);
    return this.command(
      scope,
      actor,
      {
        action: 'support_knowledge.candidate.reject',
        entityType: 'SupportLearningCandidate',
        entityId: candidateId,
        idempotencyKey: command.idempotencyKey,
        request: {
          candidateId,
          expectedVersion: command.expectedVersion,
          note: command.note ?? null,
        },
      },
      (rid) => this.candidateOrNull(scope, rid),
      async (tx, now) => {
        const before = await this.requireCandidate(scope, candidateId, tx);
        if (before.state !== 'PENDING') throw notInState(before.state);
        assertVersion(before.version, command.expectedVersion);
        const after = await this.deps.repository.rejectCandidate(
          scope,
          candidateId,
          {
            expectedVersion: command.expectedVersion,
            reviewerAdminId: this.reviewerOf(actor),
            now,
          },
          tx,
        );
        if (after === null) throw await this.candidateMoved(scope, candidateId, tx);
        return {
          result: after,
          id: candidateId,
          audit: {
            entityId: candidateId,
            before: { state: before.state, version: before.version },
            // The reviewer's note is free text about a customer's lesson: scrubbed like
            // everything else that is kept (PR #203 review), so the audit log holds no value.
            after: {
              state: after.state,
              version: after.version,
              note: command.note === undefined ? null : scrubSensitive(command.note).text,
            },
          },
        };
      },
    );
  }

  // -------------------------------------------------------------------------------

  /**
   * L3: the installation's own support handles (`support.accounts`): text naming one of them is
   * the business pointing customers at itself, not personal data, so the scrubber lets it be.
   */
  private async supportHandles(scope: ScopeContext): Promise<readonly string[]> {
    return this.deps.settings.valueOf<readonly string[]>(scope, 'support.accounts');
  }

  private async transition(
    scope: ScopeContext,
    actor: ActorContext,
    articleId: string,
    body: unknown,
    spec: {
      readonly action: string;
      readonly from: readonly SupportKnowledgeArticleState[];
      readonly to: SupportKnowledgeArticleState;
      readonly publish: boolean;
    },
  ): Promise<KnowledgeArticleRecord> {
    const command = supportKnowledgeControlRequestSchema.parse(body);
    return this.command(
      scope,
      actor,
      {
        action: spec.action,
        entityType: 'SupportKnowledgeArticle',
        entityId: articleId,
        idempotencyKey: command.idempotencyKey,
        request: { articleId, expectedVersion: command.expectedVersion, to: spec.to },
      },
      (rid) => this.articleOrNull(scope, rid),
      async (tx, now) => {
        const before = await this.requireArticle(scope, articleId, tx);
        if (!spec.from.includes(before.state)) throw notInState(before.state);
        assertVersion(before.version, command.expectedVersion);
        // What is published is scrubbed as it is published, whoever wrote the draft and
        // whenever: the draft may predate a scrubber rule.
        if (spec.publish) {
          await this.assertReviewable(scope, before, before);
          if (before.portableReplacement !== undefined) {
            return this.publishReplacement(scope, actor, before, tx, now);
          }
        }
        const after = await this.deps.repository.rewrite(
          scope,
          articleId,
          {
            expectedVersion: command.expectedVersion,
            from: spec.from,
            to: spec.to,
            publish: spec.publish,
            ...(spec.publish
              ? {
                  review: {
                    adminId: this.reviewerOf(actor),
                    intervalDays: reviewInterval(before),
                  },
                }
              : {}),
            now,
          },
          tx,
        );
        if (after === null) throw await this.articleMoved(scope, articleId, tx);
        if (spec.publish) await this.recordRevision(scope, actor, after, 'MANUAL', now, tx);
        return {
          result: after,
          id: articleId,
          audit: { entityId: articleId, before: articleAudit(before), after: articleAudit(after) },
        };
      },
    );
  }

  /**
   * The write path, once: authorize (a denial audited), replay, then ONE transaction that
   * re-checks the session and permission, reads scope activity, applies, audits and remembers.
   */
  private async command<T>(
    scope: ScopeContext,
    actor: ActorContext,
    spec: CommandSpec,
    reread: (id: string) => Promise<T | null>,
    apply: (tx: TransactionScope, now: Date) => Promise<Applied<T>>,
    permission: PermissionKey = SUPPORT_KNOWLEDGE_REVIEW_PERMISSION,
  ): Promise<T> {
    const denial = { action: spec.action, entityType: spec.entityType, entityId: spec.entityId };
    try {
      await this.deps.guard.check(scope, actor, permission);
    } catch (error) {
      await recordMutationDenial(this.mutationDeps(), scope, actor, permission, denial, error);
      throw error;
    }
    const requestHash = hashRequest({ action: spec.action, ...spec.request });
    const found = await this.deps.idempotency.find<Remembered>(
      scope,
      actor.surface,
      spec.idempotencyKey,
      requestHash,
    );
    if (found !== null) {
      const replayed = await reread(found.result.id);
      if (replayed !== null) return replayed;
    }
    return runAuthorizedMutation(
      this.mutationDeps(),
      scope,
      actor,
      permission,
      denial,
      async (tx) => {
        if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) {
          throw errors.conflict(
            SUPPORT_KNOWLEDGE_ERROR_CODES.SCOPE_STOPPED,
            'This installation has stopped accepting work.',
          );
        }
        const applied = await apply(tx, this.deps.clock.now());
        if (applied.audit !== null) {
          await this.deps.audit.record(
            scope,
            actor,
            {
              action: spec.action,
              entityType: spec.entityType,
              entityId: applied.audit.entityId,
              before: applied.audit.before,
              after: applied.audit.after,
              result: 'SUCCESS',
            },
            tx,
          );
        }
        await rememberOnce(
          this.deps.idempotency,
          scope,
          actor.surface,
          spec.idempotencyKey,
          requestHash,
          { id: applied.id } satisfies Remembered,
          tx,
        );
        return applied.result;
      },
    );
  }

  private async recordRevision(
    scope: ScopeContext,
    actor: ActorContext,
    article: KnowledgeArticleRecord,
    origin: 'MANUAL' | 'CANDIDATE',
    now: Date,
    tx: TransactionScope,
  ): Promise<void> {
    await this.deps.repository.insertRevision(
      scope,
      { id: this.deps.ids.uuid(), article, origin, reviewerAdminId: actor.id, now },
      tx,
    );
  }

  private reviewerOf(actor: ActorContext): string {
    // Unreachable for a SYSTEM_JOB (it holds no review permission), and stated anyway.
    if (actor.id === null) {
      throw errors.permissionDenied('platform.permission_denied', 'Only an administrator reviews.');
    }
    return actor.id;
  }

  private articleOrNull(scope: ScopeContext, id: string) {
    return this.deps.repository.findArticle(scope, id);
  }

  private candidateOrNull(scope: ScopeContext, id: string) {
    return this.deps.repository.findCandidate(scope, id);
  }

  private async assertReviewable(
    scope: ScopeContext,
    article: KnowledgeArticleRecord,
    content: Pick<KnowledgeArticleRecord, 'title' | 'body' | 'tags'>,
  ) {
    if (article.portableMetadata === undefined) {
      assertClean(content, await this.supportHandles(scope), article.sourceType);
      return;
    }
    if (portableKnowledgeSensitive(content, article.portableMetadata)) {
      throw errors.conflict(
        SUPPORT_KNOWLEDGE_ERROR_CODES.SENSITIVE_CONTENT,
        'This knowledge contains sensitive data.',
      );
    }
    if (
      article.portableMetadata.automation === 'AUTOMATIC' &&
      !portableKnowledgeAllowsAutomaticReply(content, article.portableMetadata)
    ) {
      throw errors.conflict(
        SUPPORT_KNOWLEDGE_ERROR_CODES.NOT_IN_STATE,
        'This knowledge requires human handling.',
      );
    }
  }

  private async publishReplacement(
    scope: ScopeContext,
    actor: ActorContext,
    draft: KnowledgeArticleRecord,
    tx: TransactionScope,
    now: Date,
  ): Promise<Applied<KnowledgeArticleRecord>> {
    const proposal = draft.portableReplacement;
    const metadata = draft.portableMetadata;
    if (proposal === undefined || metadata === undefined) throw notInState(draft.state);
    const target = await this.requireArticle(scope, proposal.articleId, tx);
    assertVersion(target.version, proposal.expectedVersion);
    if (
      target.externalRef === undefined ||
      target.portableReplacement !== undefined ||
      target.state === 'RETIRED'
    ) {
      throw notInState(target.state);
    }
    const after = await this.deps.repository.rewrite(
      scope,
      target.id,
      {
        from: [target.state],
        to: 'APPROVED',
        expectedVersion: target.version,
        content: {
          title: draft.title,
          body: draft.body,
          category: draft.category,
          tags: [...draft.tags],
        },
        metadata,
        enabled: target.state === 'DRAFT' || target.enabled,
        publish: true,
        review: {
          adminId: this.reviewerOf(actor),
          intervalDays: reviewInterval(draft),
        },
        now,
      },
      tx,
    );
    if (after === null) throw await this.articleMoved(scope, target.id, tx);
    const closed = await this.deps.repository.rewrite(
      scope,
      draft.id,
      {
        from: ['DRAFT'],
        to: 'RETIRED',
        expectedVersion: draft.version,
        publish: false,
        now,
      },
      tx,
    );
    if (closed === null) throw await this.articleMoved(scope, draft.id, tx);
    await this.recordRevision(scope, actor, after, 'MANUAL', now, tx);
    return {
      result: after,
      id: after.id,
      audit: {
        entityId: after.id,
        before: articleAudit(target),
        after: { ...articleAudit(after), proposalId: draft.id },
      },
    };
  }

  private async requireArticle(
    scope: ScopeContext,
    id: string,
    tx: TransactionScope,
  ): Promise<KnowledgeArticleRecord> {
    const found = await this.deps.repository.findArticle(scope, id, tx);
    if (found === null) throw articleNotFound();
    return found;
  }

  private async requireCandidate(
    scope: ScopeContext,
    id: string,
    tx: TransactionScope,
  ): Promise<LearningCandidateRecord> {
    const found = await this.deps.repository.findCandidate(scope, id, tx);
    if (found === null) {
      throw errors.notFound(
        SUPPORT_KNOWLEDGE_ERROR_CODES.CANDIDATE_NOT_FOUND,
        'No such candidate.',
      );
    }
    return found;
  }

  private async articleMoved(scope: ScopeContext, id: string, tx: TransactionScope) {
    const now = await this.requireArticle(scope, id, tx);
    return versionConflict(now.version);
  }

  private async candidateMoved(scope: ScopeContext, id: string, tx: TransactionScope) {
    const now = await this.requireCandidate(scope, id, tx);
    return now.state === 'PENDING' ? versionConflict(now.version) : notInState(now.state);
  }

  private mutationDeps() {
    return {
      uow: this.deps.uow,
      guard: this.deps.guard,
      audit: this.deps.audit,
      opsLog: this.deps.opsLog,
      sessions: this.deps.sessions,
      clock: this.deps.clock,
    };
  }
}

/** The candidate's own proposal as article content; refused when its text was purged. */
function asProposed(candidate: LearningCandidateRecord): SupportKnowledgeContent {
  if (candidate.body === null || candidate.title === null) {
    throw errors.conflict(
      SUPPORT_KNOWLEDGE_ERROR_CODES.NOT_IN_STATE,
      'This candidate’s text was purged. Approve it with an edit, or reject it.',
      { state: candidate.state, purged: true },
    );
  }
  return {
    title: candidate.title,
    body: candidate.body,
    category: candidate.category,
    tags: [...candidate.tags],
  };
}

/**
 * Refuses content the scrubber matches, whoever wrote it and whatever the article's source
 * (PR #203 review, finding 2; OQ-TB-54). Knowledge is what the support agent repeats to every
 * customer, so a support phone or an official link belongs in a template or a setting, not
 * here. Fail closed: a false positive costs the reviewer an edit.
 */
export function assertClean(
  content: {
    readonly title: string;
    readonly body: string;
    readonly tags: readonly string[];
  },
  /** L3: the installation's own support handles (`support.accounts`), which are not PII. */
  allowedHandles: readonly string[] = [],
  /**
   * Phase 4 PR-2: the build source a NEXA_BUILD article was made from — its published links,
   * prices and (a payment route only) card numbers are the business allowlist
   * (`businessAllowedKinds`). Null or absent: the strict scrub (manual and learned text).
   */
  business: SupportKnowledgeBuildSourceType | null = null,
): void {
  const kinds = detectSensitive([content.title, content.body, content.tags.join(' ')].join('\n'), {
    allowedHandles,
    ...(business === null ? {} : { business }),
  });
  if (kinds.length > 0) {
    throw errors.conflict(
      SUPPORT_KNOWLEDGE_ERROR_CODES.SENSITIVE_CONTENT,
      'The text still contains personal or secret data. Edit it out and approve again.',
      { kinds },
    );
  }
}

export function reviewInterval(content: {
  readonly category: string;
  readonly body: string;
}): number {
  return content.category === 'APPS' ||
    content.category === 'PAYMENTS' ||
    /\{[^{}]{1,48}\}/u.test(content.body)
    ? 30
    : 90;
}

export function articleAudit(row: KnowledgeArticleRecord): Record<string, unknown> {
  return {
    source: row.source,
    state: row.state,
    enabled: row.enabled,
    title: row.title,
    category: row.category,
    tags: [...row.tags],
    revision: row.revision,
    version: row.version,
    ...(row.reviewedAt === null
      ? {}
      : { reviewedAt: row.reviewedAt.toISOString(), reviewedRevision: row.reviewedRevision }),
  };
}

function assertVersion(current: number, expected: number): void {
  if (current !== expected) throw versionConflict(current);
}

function versionConflict(currentVersion: number) {
  return errors.conflict(
    SUPPORT_KNOWLEDGE_ERROR_CODES.VERSION_CONFLICT,
    'This item changed since it was read. Reload it and apply the change again.',
    { currentVersion },
  );
}

function notInState(state: string) {
  return errors.conflict(
    SUPPORT_KNOWLEDGE_ERROR_CODES.NOT_IN_STATE,
    'This item is not in a state that allows the change.',
    { state },
  );
}

function articleNotFound() {
  return errors.notFound(SUPPORT_KNOWLEDGE_ERROR_CODES.NOT_FOUND, 'No such knowledge article.');
}
