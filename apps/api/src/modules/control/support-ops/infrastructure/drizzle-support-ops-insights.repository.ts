import { sql } from 'drizzle-orm';
import type { SupportThreadChannel, TenantContext } from '@nexa/contracts';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';
import type { Database } from '../../../../infrastructure/persistence/database.js';
import { requireTenantId } from '../../../../infrastructure/persistence/unit-of-work.js';

export interface ReportChannelRow {
  readonly channel: 'BUSINESS' | 'TICKET' | 'RICKPANEL';
  readonly conversations: number;
  readonly replies: number;
  readonly handoffs: number;
  readonly repeated: number;
  readonly errors: number;
  readonly medianSeconds: number | null;
}

/**
 * Measured numbers about support, from structured rows and one period. Reads only; no row's
 * text is selected, so nothing a customer wrote can reach a report or a screen from here.
 */
@ScopeBound()
export class DrizzleSupportOpsInsightsRepository {
  constructor(private readonly db: Database) {}

  async channels(scope: TenantContext, from: Date, to: Date): Promise<ReportChannelRow[]> {
    const tenantId = requireTenantId(scope);
    const result = await this.db.execute(sql`
      WITH jobs AS (
        SELECT 'BUSINESS' AS channel, j.conversation_id AS thread, j.outcome,
               extract(epoch FROM o.resolved_at - m.sent_at) AS seconds
          FROM support_ai_jobs j
          LEFT JOIN business_messages m ON m.tenant_id=j.tenant_id AND m.conversation_id=j.conversation_id
            AND m.telegram_message_id=j.trigger_telegram_message_id
          LEFT JOIN business_outbound_messages o ON o.tenant_id=j.tenant_id AND o.id=j.sent_outbound_id AND o.state='DELIVERED'
         WHERE j.tenant_id=${tenantId} AND j.kind='AUTO_DECISION' AND j.outcome IS NOT NULL
           AND j.created_at >= ${from} AND j.created_at < ${to}
        UNION ALL
        SELECT CASE WHEN t.opening_key LIKE 'rickpanel:%' THEN 'RICKPANEL' ELSE 'TICKET' END, j.ticket_id, j.outcome,
               extract(epoch FROM r.created_at - m.created_at)
          FROM support_ai_ticket_jobs j
          JOIN tickets t ON t.tenant_id=j.tenant_id AND t.id=j.ticket_id
          LEFT JOIN ticket_messages m ON m.tenant_id=j.tenant_id AND m.id=j.trigger_message_id
          LEFT JOIN ticket_messages r ON r.tenant_id=j.tenant_id AND r.id=j.reply_message_id
         WHERE j.tenant_id=${tenantId} AND j.outcome IS NOT NULL
           AND j.created_at >= ${from} AND j.created_at < ${to}
      )
      SELECT channel, count(DISTINCT thread)::int AS conversations,
             count(*) FILTER (WHERE outcome IN ('sent','sent_clarifying','sent_link'))::int AS replies,
             count(*) FILTER (WHERE outcome LIKE 'guard_%' OR outcome LIKE 'handoff_%')::int AS handoffs,
             count(*) FILTER (WHERE outcome='guard_repeated_advice')::int AS repeated,
             count(*) FILTER (WHERE outcome IN ('handoff_ai_unavailable','handoff_output_invalid','dropped_connection'))::int AS errors,
             (percentile_cont(0.5) WITHIN GROUP (ORDER BY seconds) FILTER (WHERE seconds >= 0))::float8 AS "medianSeconds"
        FROM jobs GROUP BY channel ORDER BY channel`);
    return result.rows as unknown as ReportChannelRow[];
  }

  async totals(scope: TenantContext, from: Date, to: Date) {
    const tenantId = requireTenantId(scope);
    const result = await this.db.execute(sql`
      SELECT
        (SELECT count(DISTINCT customer_id) FROM incident_customers WHERE tenant_id=${tenantId}
           AND state='RECOVERED' AND updated_at >= ${from} AND updated_at < ${to})::int AS recovered,
        (SELECT count(DISTINCT w.customer_id) FROM incident_customers w JOIN incidents n ON n.tenant_id=w.tenant_id AND n.id=w.incident_id
           WHERE w.tenant_id=${tenantId} AND n.status='ACTIVE' AND w.state IN ('WAITING','PENDING','HUMAN_OWNED'))::int AS waiting,
        (SELECT count(*) FROM (
           SELECT 1 FROM support_ai_jobs WHERE tenant_id=${tenantId} AND outcome IN ('guard_grounding','guard_confidence')
              AND created_at >= ${from} AND created_at < ${to}
           UNION ALL SELECT 1 FROM support_ai_ticket_jobs WHERE tenant_id=${tenantId} AND outcome IN ('guard_grounding','guard_confidence')
              AND created_at >= ${from} AND created_at < ${to}) g)::int AS gaps,
        (SELECT sum(est_cost_micros)::text FROM support_ai_runs WHERE tenant_id=${tenantId}
           AND created_at >= ${from} AND created_at < ${to}) AS "costMicros",
        (SELECT count(*) FROM support_ai_runs WHERE tenant_id=${tenantId} AND est_cost_micros IS NOT NULL
           AND created_at >= ${from} AND created_at < ${to})::int AS "pricedCalls",
        (SELECT count(*) FROM support_ai_runs WHERE tenant_id=${tenantId}
           AND created_at >= ${from} AND created_at < ${to})::int AS calls`);
    return result.rows[0] as {
      recovered: number;
      waiting: number;
      gaps: number;
      costMicros: string | null;
      pricedCalls: number;
      calls: number;
    };
  }

  /** The newest decision of one conversation, with what it recorded about its own evidence. */
  async lastDecision(scope: TenantContext, channel: SupportThreadChannel, thread: string) {
    const tenantId = requireTenantId(scope);
    const [table, threadColumn, message] =
      channel === 'BUSINESS'
        ? [sql`support_ai_jobs`, sql`j.conversation_id`, sql`j.sent_outbound_id`]
        : [sql`support_ai_ticket_jobs`, sql`j.ticket_id`, sql`j.reply_message_id`];
    const notice = channel === 'BUSINESS' ? sql`w.outbound_id` : sql`w.ticket_message_id`;
    const result = await this.db.execute(sql`
      SELECT j.outcome, j.decision, j.topic, j.handoff_reason AS reason, j.provider, j.updated_at AS at,
             j.knowledge_versions AS versions,
             ARRAY(SELECT n.title FROM incident_customers w JOIN incidents n ON n.tenant_id=w.tenant_id AND n.id=w.incident_id
                    WHERE w.tenant_id=j.tenant_id AND ${notice}=${message}) AS incidents
        FROM ${table} j
       WHERE j.tenant_id=${tenantId} AND ${threadColumn}=${thread}::uuid AND j.outcome IS NOT NULL
         AND j.outcome NOT LIKE 'dropped_%'
       ORDER BY j.created_at DESC LIMIT 1`);
    const row = result.rows[0] as
      | {
          outcome: string;
          decision: string | null;
          topic: string | null;
          reason: string | null;
          provider: string | null;
          at: string;
          versions: unknown;
          incidents: string[];
        }
      | undefined;
    return row ?? null;
  }

  /** Instructions that were in force at one instant, newest first. */
  async instructionsAt(scope: TenantContext, at: Date): Promise<string[]> {
    const result = await this.db.execute(sql`
      SELECT body FROM support_instructions
       WHERE tenant_id=${requireTenantId(scope)} AND created_at <= ${at}
         AND (ended_at IS NULL OR ended_at > ${at}) AND (expires_at IS NULL OR expires_at > ${at})
       ORDER BY created_at DESC LIMIT 20`);
    return (result.rows as { body: string }[]).map((row) => row.body);
  }

  async articleTitles(scope: TenantContext, ids: readonly string[]) {
    if (ids.length === 0) return new Map<string, string>();
    const result = await this.db.execute(sql`
      SELECT id, title FROM support_knowledge_articles
       WHERE tenant_id=${requireTenantId(scope)} AND id IN (${sql.join(
         ids.map((id) => sql`${id}::uuid`),
         sql`, `,
       )})`);
    return new Map(
      (result.rows as { id: string; title: string }[]).map((row) => [row.id, row.title]),
    );
  }
}
