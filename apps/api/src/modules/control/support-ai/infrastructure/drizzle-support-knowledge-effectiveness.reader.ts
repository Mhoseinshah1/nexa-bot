import { sql } from 'drizzle-orm';
import type { ScopeContext, SupportKnowledgeEffectiveness } from '@nexa/contracts';
import type { Database, Executor } from '../../../../infrastructure/persistence/database.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';
import { requireTenantId } from '../../../../infrastructure/persistence/unit-of-work.js';
import { readTicketCohort } from './drizzle-support-ai-ticket.repository.js';

const thirtyDays = 30 * 86_400_000;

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
          await tx.execute<{ revision: number; revision_at: string; as_of: string }>(sql`
        SELECT a.revision, r.created_at::text AS revision_at, transaction_timestamp()::text AS as_of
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
          articleId,
          new Date(revisionAt.getTime() - thirtyDays),
          revisionAt,
        );
        const after = await this.measure(
          tx,
          tenantId,
          articleId,
          revisionAt,
          new Date(Math.min(asOf.getTime(), revisionAt.getTime() + thirtyDays)),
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
    articleId: string,
    from: Date,
    to: Date,
  ): Promise<SupportKnowledgeEffectiveness['before']> {
    const start = from.toISOString();
    const end = to.toISOString();
    const references = sql`jsonb_build_array(jsonb_build_object('source', 'KNOWLEDGE', 'id', ${articleId}::text))`;
    const offers = (
      await tx.execute<{ offered: number; recorded: number; eligible: number }>(sql`
      SELECT count(*) FILTER (WHERE r.knowledge_offered @> ${references})::int AS offered,
             count(r.knowledge_offered)::int AS recorded,
             count(*)::int AS eligible
      FROM support_ai_runs r
      WHERE r.tenant_id = ${tenantId}::uuid AND r.operation = 'AUTO_DECISION'
        AND r.created_at >= ${start}::timestamptz AND r.created_at < ${end}::timestamptz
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
          AND o.origin = 'AUTO' AND o.state = 'DELIVERED' AND j.knowledge_cited @> ${references}
          AND o.resolved_at >= ${start}::timestamptz AND o.resolved_at < ${end}::timestamptz
        UNION ALL
        SELECT NULL::text
        FROM support_ai_ticket_jobs j
        JOIN tickets t ON t.tenant_id = j.tenant_id AND t.id = j.ticket_id
        JOIN customer_notifications n ON n.tenant_id = j.tenant_id AND n.subject_id = j.reply_message_id
          AND n.customer_id = t.customer_id AND n.bot_instance_id = t.bot_instance_id
        WHERE j.tenant_id = ${tenantId}::uuid AND j.state = 'DONE'
          AND j.decision = 'REPLY' AND j.outcome = 'sent'
          AND n.kind = 'TICKET_REPLY' AND n.state = 'DELIVERED' AND j.knowledge_cited @> ${references}
          AND n.resolved_at >= ${start}::timestamptz AND n.resolved_at < ${end}::timestamptz
      )
      SELECT count(*)::int AS citations, count(*) FILTER (WHERE feedback = 'UP')::int AS positive,
             count(*) FILTER (WHERE feedback = 'DOWN')::int AS negative
      FROM delivered
    `)
    ).rows[0];
    const ticketOutcomes = await readTicketCohort(tx, tenantId, start, end, articleId);
    return {
      start,
      end,
      recordedOffers: offers?.offered ?? 0,
      recordedRuns: offers?.recorded ?? 0,
      eligibleRuns: offers?.eligible ?? 0,
      acceptedCitations: accepted?.citations ?? 0,
      businessPositive: accepted?.positive ?? 0,
      businessNegative: accepted?.negative ?? 0,
      ticketOutcomes: ticketOutcomes.counts,
    };
  }
}
