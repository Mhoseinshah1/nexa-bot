import { sql } from 'drizzle-orm';
import type { ScopeContext, SupportKnowledgeEffectiveness } from '@nexa/contracts';
import type { Database, Executor } from '../../../../infrastructure/persistence/database.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';
import { requireTenantId } from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  countAcceptedTicketKnowledgeCitations,
  readTicketCohort,
} from './drizzle-support-ai-ticket.repository.js';
import { knowledgeUsagePredicate } from './support-knowledge-usage-predicate.js';
import { readBusinessCohort } from './support-business-cohort.js';

@ScopeBound()
export class DrizzleSupportKnowledgeEffectivenessReader {
  constructor(private readonly db: Pick<Database, 'transaction'>) {}

  async read(
    scope: ScopeContext,
    articleId: string,
  ): Promise<SupportKnowledgeEffectiveness | null> {
    const tenantId = requireTenantId(scope);
    return this.db.transaction(
      async (tx) => {
        const row = (
          await tx.execute<{
            id: string;
            revision: number;
            revision_at: string;
            as_of: string;
            before: string;
            after: string;
          }>(sql`
        SELECT a.id::text, a.revision, r.created_at::text AS revision_at, transaction_timestamp()::text AS as_of,
          (r.created_at - interval '720 hours')::text AS before,
          least(r.created_at + interval '720 hours', transaction_timestamp())::text AS after
        FROM support_knowledge_articles a
        JOIN support_knowledge_revisions r ON r.tenant_id = a.tenant_id
          AND r.article_id = a.id AND r.revision = a.revision
        WHERE a.tenant_id = ${tenantId}::uuid AND a.id = ${articleId}::uuid AND a.state = 'APPROVED'
          AND r.created_at <= transaction_timestamp()
      `)
        ).rows[0];
        if (row === undefined) return null;
        const revisionAt = new Date(row.revision_at);
        const asOf = new Date(row.as_of);
        const before = await this.measure(
          tx,
          tenantId,
          { articleId: row.id, revision: row.revision, before: true },
          row.before,
          row.revision_at,
        );
        const after = await this.measure(
          tx,
          tenantId,
          { articleId: row.id, revision: row.revision, before: false },
          row.revision_at,
          row.after,
        );
        return {
          revision: row.revision,
          revisionAt: revisionAt.toISOString(),
          asOf: asOf.toISOString(),
          before,
          after,
        };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  private async measure(
    tx: Pick<Executor, 'execute'>,
    tenantId: string,
    reference: Parameters<typeof knowledgeUsagePredicate>[1],
    start: string,
    end: string,
  ): Promise<SupportKnowledgeEffectiveness['before']> {
    const offers = (
      await tx.execute<{ offered: number; recorded: number; eligible: number }>(sql`
      SELECT count(*) FILTER (WHERE r.provider_started_at IS NOT NULL AND ${knowledgeUsagePredicate(sql`r.knowledge_offered`, reference)})::int AS offered,
             count(r.knowledge_offered) FILTER (WHERE r.provider_started_at IS NOT NULL)::int AS recorded,
             count(*)::int AS eligible
      FROM support_ai_runs r
      WHERE r.tenant_id = ${tenantId}::uuid AND r.operation = 'AUTO_DECISION'
        AND r.created_at >= ${start}::timestamptz
        AND coalesce(r.provider_started_at, r.created_at) >= ${start}::timestamptz
        AND coalesce(r.provider_started_at, r.created_at) < ${end}::timestamptz
    `)
    ).rows[0];
    const accepted = (
      await tx.execute<{ citations: number; positive: number; negative: number }>(sql`
      WITH delivered AS (
        SELECT o.feedback
        FROM support_ai_jobs j
        JOIN business_outbound_messages o ON o.tenant_id = j.tenant_id AND o.id = j.sent_outbound_id
          AND o.conversation_id = j.conversation_id AND o.control_epoch = j.control_epoch
        WHERE j.tenant_id = ${tenantId}::uuid AND j.kind = 'AUTO_DECISION' AND j.state = 'SENT'
          AND j.outcome = 'sent'
          AND o.origin = 'AUTO' AND o.state = 'DELIVERED' AND ${knowledgeUsagePredicate(sql`j.knowledge_cited`, reference)}
          AND o.resolved_at >= ${start}::timestamptz AND o.resolved_at < ${end}::timestamptz
      )
      SELECT count(*)::int AS citations, count(*) FILTER (WHERE feedback = 'UP')::int AS positive,
             count(*) FILTER (WHERE feedback = 'DOWN')::int AS negative
      FROM delivered
    `)
    ).rows[0];
    const ticketCitations = await countAcceptedTicketKnowledgeCitations(
      tx,
      tenantId,
      start,
      end,
      reference,
    );
    const ticketOutcomes = await readTicketCohort(tx, tenantId, start, end, reference);
    const businessOutcomes = await readBusinessCohort(tx, tenantId, start, end, reference);
    return {
      start: new Date(start).toISOString(),
      end: new Date(end).toISOString(),
      recordedOffers: offers?.offered ?? 0,
      recordedRuns: offers?.recorded ?? 0,
      eligibleRuns: offers?.eligible ?? 0,
      acceptedCitations: (accepted?.citations ?? 0) + ticketCitations,
      businessPositive: accepted?.positive ?? 0,
      businessNegative: accepted?.negative ?? 0,
      ticketOutcomes: ticketOutcomes.counts,
      businessOutcomes: businessOutcomes.counts,
    };
  }
}
