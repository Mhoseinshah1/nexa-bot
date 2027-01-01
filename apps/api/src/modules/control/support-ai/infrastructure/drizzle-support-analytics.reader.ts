import { sql } from 'drizzle-orm';
import { SUPPORT_AI_CALLBACK_ACTIONS } from '@nexa/contracts';
import type {
  BusinessConversationState,
  ScopeContext,
  SupportAiAutoOutcome,
  SupportAiFailureClass,
  SupportAiJobKind,
  SupportAiJobState,
  SupportAiOperation,
  SupportAiOutcomeKind,
  SupportAiProvider,
  SupportKnowledgeArticleState,
  SupportKnowledgeSource,
  SupportLearningCandidateState,
} from '@nexa/contracts';
import type { Database, Executor } from '../../../../infrastructure/persistence/database.js';
import { requireTenantId } from '../../../../infrastructure/persistence/unit-of-work.js';
import type { SupportAnalyticsFacts, SupportAnalyticsWindow } from '../domain/support-analytics.js';
import { readTicketBudgetHandoffs, readTicketCohort } from './support-ticket-cohort.js';
import { SUPPORT_AI_DRAFT_SUPERSEDED_CODE } from './drizzle-support-ai-job.repository.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';
import { readSupportHandoffQualityCounts } from './read-support-handoff-quality.js';
import { readBusinessCohort } from './support-business-cohort.js';
import { readScheduledSupportSessionOutcomes } from './read-support-session-outcomes.js';

/**
 * TB10 — the support analytics, read (program §46–§47). Snapshot queries lead with each
 * table's tenant index. Windowed queries lead with a `(tenant_id, created_at)` range,
 * half-open — `created_at >= start AND created_at < end`.
 *
 * Counts and token sums only. No statement here selects a text column — not a message, a
 * prompt, a draft, a summary or a title — so nothing a customer wrote can leave through
 * this read.
 *
 * ONE SNAPSHOT (PR #205 review, N3). All statements run inside one `REPEATABLE READ,
 * READ ONLY` transaction, so the page's figures are one observation: a handoff committed
 * between two statements cannot appear in the handoffs by reason and be missing from the
 * conversations by state beside it. Read-only, so it takes no lock and writes nothing.
 *
 * Every statement goes through the transaction's `execute`, so the plan test captures exactly
 * what is sent.
 */
const SNAPSHOT = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;

@ScopeBound()
export class DrizzleSupportAnalyticsReader {
  constructor(private readonly db: Pick<Database, 'transaction'>) {}

  async read(scope: ScopeContext, window: SupportAnalyticsWindow): Promise<SupportAnalyticsFacts> {
    const tenantId = requireTenantId(scope);
    return this.db.transaction((q) => this.readIn(q, tenantId, window), SNAPSHOT);
  }

  private async readIn(
    q: Pick<Executor, 'execute'>,
    tenantId: string,
    window: SupportAnalyticsWindow,
  ): Promise<SupportAnalyticsFacts> {
    const start = window.start.toISOString();
    const end = window.end.toISOString();
    const rows = async <T>(query: ReturnType<typeof sql>): Promise<T[]> =>
      (await q.execute(query)).rows as unknown as T[];

    const conversations = await rows<{ state: string; n: number }>(sql`
      SELECT state, count(*)::int AS n
        FROM business_conversations
       WHERE tenant_id = ${tenantId}::uuid
       GROUP BY state`);
    const { businessByReason, handoffQuality } = await readSupportHandoffQualityCounts(
      q,
      tenantId,
      start,
      end,
    );
    const jobs = await rows<{
      kind: string;
      state: string;
      outcome: string | null;
      superseded: boolean;
      n: number;
      budget_limit: number;
      budget_price_count: number;
      handoffs: number;
    }>(sql`
      SELECT kind, state, outcome,
             (failure_code IS NOT DISTINCT FROM ${SUPPORT_AI_DRAFT_SUPERSEDED_CODE}) AS superseded,
             count(*)::int AS n,
             count(*) FILTER (WHERE kind = 'AUTO_DECISION' AND state = 'FAILED' AND handoff_reason IS NOT NULL)::int AS handoffs,
             count(*) FILTER (WHERE kind = 'AUTO_DECISION' AND state = 'FAILED' AND handoff_reason IS NOT NULL AND budget_handoff_reason = 'LIMIT_REACHED')::int AS budget_limit,
             count(*) FILTER (WHERE kind = 'AUTO_DECISION' AND state = 'FAILED' AND handoff_reason IS NOT NULL AND budget_handoff_reason = 'PRICE_UNVERIFIED')::int AS budget_price_count
        FROM support_ai_jobs
       WHERE tenant_id = ${tenantId}::uuid
         AND created_at >= ${start}::timestamptz AND created_at < ${end}::timestamptz
       GROUP BY kind, state, outcome, superseded`);
    const [businessLatency] = await rows<{
      answers: number;
      clarifications: number;
      silent: number;
      stale: number;
      observed24: number;
      observed72: number;
      returned24: number;
      returned72: number;
      handoff_samples: number;
      handoff_ms: number | null;
      queue_eligible: number;
      queue_measured: number;
      queue_p50: number | null;
      queue_p95: number | null;
      outbound_eligible: number;
      outbound_measured: number;
      outbound_p50: number | null;
      outbound_p95: number | null;
      offered: number;
      positive: number;
      negative: number;
    }>(sql`
      WITH samples AS (
        SELECT (j.kind = 'AUTO_DECISION') AS queue_eligible,
               j.outcome, o.feedback_at,
               (o.state='DELIVERED' AND o.telegram_message_id IS NOT NULL AND o.resolved_at<=transaction_timestamp()
                AND o.control_epoch=j.control_epoch AND j.state='SENT') AS delivered,
               (o.state='SUPERSEDED' AND o.failure_code='support_ai.incident_changed') AS incident_blocked,
               CASE WHEN j.handoff_reason IS NOT NULL AND j.updated_at>=j.created_at
                 THEN extract(epoch FROM j.updated_at-j.created_at)*1000 END AS handoff_ms,
               CASE WHEN o.feedback='UP' AND o.feedback_at>=o.resolved_at THEN (
                 SELECT min(m.sent_at)-o.feedback_at FROM business_messages m
                 WHERE m.tenant_id=j.tenant_id AND m.conversation_id=j.conversation_id AND m.origin='INBOUND'
                   AND m.deleted_at IS NULL AND m.sent_at>o.feedback_at AND m.sent_at<=o.feedback_at+interval '72 hours'
               ) END AS returned_after,
               CASE WHEN j.kind = 'AUTO_DECISION' AND j.first_claimed_at >= j.due_at
                    THEN extract(epoch FROM j.first_claimed_at - j.due_at) * 1000 END AS queue_ms,
               (j.kind = 'AUTO_DECISION' AND j.sent_outbound_id IS NOT NULL) AS outbound_eligible,
               CASE WHEN o.state = 'DELIVERED' AND o.telegram_message_id IS NOT NULL
                         AND o.resolved_at >= j.ready_at
                    THEN extract(epoch FROM o.resolved_at - j.ready_at) * 1000 END AS outbound_ms,
               o.id AS outbound_id,
               o.feedback,
               (o.state = 'DELIVERED' AND o.telegram_message_id IS NOT NULL
                 AND o.resolved_at <= transaction_timestamp()
                 AND o.control_epoch = j.control_epoch AND j.state = 'SENT'
                 AND j.outcome IN ('sent', 'sent_payment_delivered')
                 AND o.buttons @> jsonb_build_array(jsonb_build_array(
                   jsonb_build_object('callbackData', ${'sai:' + SUPPORT_AI_CALLBACK_ACTIONS.yes + ':'} || o.id::text)
                 ))
                 AND o.buttons @> jsonb_build_array(jsonb_build_array(
                   jsonb_build_object('callbackData', ${'sai:' + SUPPORT_AI_CALLBACK_ACTIONS.no + ':'} || o.id::text)
                 ))) AS feedback_offered
          FROM support_ai_jobs j
          LEFT JOIN business_outbound_messages o ON o.tenant_id = j.tenant_id
           AND o.id = j.sent_outbound_id AND o.conversation_id = j.conversation_id
           AND o.origin = 'AUTO' AND j.kind = 'AUTO_DECISION'
         WHERE j.tenant_id = ${tenantId}::uuid
           AND j.created_at >= ${start}::timestamptz AND j.created_at < ${end}::timestamptz
      )
      SELECT count(*) FILTER (WHERE delivered AND outcome IN ('sent','sent_payment_delivered'))::int AS answers,
             count(*) FILTER (WHERE delivered AND outcome='sent_clarifying')::int AS clarifications,
             count(*) FILTER (WHERE outcome='no_action')::int AS silent,
             count(*) FILTER (WHERE incident_blocked)::int AS stale,
             count(handoff_ms)::int AS handoff_samples,
             percentile_cont(0.5) WITHIN GROUP (ORDER BY handoff_ms) AS handoff_ms,
             count(*) FILTER (WHERE feedback_offered AND feedback='UP' AND feedback_at<=transaction_timestamp()-interval '24 hours')::int AS observed24,
             count(*) FILTER (WHERE feedback_offered AND feedback='UP' AND feedback_at<=transaction_timestamp()-interval '72 hours')::int AS observed72,
             count(*) FILTER (WHERE feedback_offered AND feedback='UP' AND feedback_at<=transaction_timestamp()-interval '24 hours'
               AND returned_after<=interval '24 hours')::int AS returned24,
             count(*) FILTER (WHERE feedback_offered AND feedback='UP' AND feedback_at<=transaction_timestamp()-interval '72 hours'
               AND returned_after<=interval '72 hours')::int AS returned72,
             count(*) FILTER (WHERE queue_eligible)::int AS queue_eligible,
             count(queue_ms)::int AS queue_measured,
             percentile_cont(0.5) WITHIN GROUP (ORDER BY queue_ms) AS queue_p50,
             percentile_cont(0.95) WITHIN GROUP (ORDER BY queue_ms) AS queue_p95,
             count(*) FILTER (WHERE outbound_eligible)::int AS outbound_eligible,
             count(outbound_ms)::int AS outbound_measured,
             percentile_cont(0.5) WITHIN GROUP (ORDER BY outbound_ms) AS outbound_p50,
             percentile_cont(0.95) WITHIN GROUP (ORDER BY outbound_ms) AS outbound_p95,
             count(DISTINCT outbound_id) FILTER (WHERE feedback_offered)::int AS offered,
             count(DISTINCT outbound_id) FILTER (WHERE feedback_offered AND feedback = 'UP')::int AS positive,
             count(DISTINCT outbound_id) FILTER (WHERE feedback_offered AND feedback = 'DOWN')::int AS negative
        FROM samples`);
    const scheduled = await readScheduledSupportSessionOutcomes(q, tenantId, start, end);
    const ticketOutcomes =
      scheduled?.ticketOutcomes ?? (await readTicketCohort(q, tenantId, start, end));
    const businessOutcomes =
      scheduled?.businessOutcomes ?? (await readBusinessCohort(q, tenantId, start, end));
    const ticketBudgetHandoffs = await readTicketBudgetHandoffs(q, tenantId, start, end);
    const attemptCosts = await rows<{
      channel: 'BUSINESS' | 'TICKET' | 'OTHER';
      route: 'TECHNICAL' | 'CONFIGURED';
      recorded: number;
      priced: number;
      unbilled: number;
      priced_cost: string;
    }>(sql`
      SELECT CASE channel WHEN 'CHAT' THEN 'BUSINESS' WHEN 'TICKET' THEN 'TICKET' ELSE 'OTHER' END AS channel,
             CASE WHEN technical_route IS TRUE THEN 'TECHNICAL' ELSE 'CONFIGURED' END AS route,
             count(*)::int AS recorded,
             count(est_cost_micros)::int AS priced,
             count(*) FILTER (WHERE unbilled_model_lookup IS TRUE)::int AS unbilled,
             coalesce(sum(est_cost_micros), 0)::text AS priced_cost
      FROM support_ai_runs
      WHERE tenant_id = ${tenantId}::uuid
        AND created_at >= ${start}::timestamptz AND created_at < ${end}::timestamptz
      GROUP BY 1, 2 ORDER BY 1, 2
    `);
    const runs = await rows<{
      provider: string;
      outcome: string;
      n: number;
      p50: number | string | null;
      p95: number | string | null;
      input_tokens: number | string;
      output_tokens: number | string;
    }>(sql`
      SELECT provider, outcome, count(*)::int AS n,
             percentile_cont(0.5) WITHIN GROUP (ORDER BY latency_ms) AS p50,
             percentile_cont(0.95) WITHIN GROUP (ORDER BY latency_ms) AS p95,
             COALESCE(sum(input_tokens), 0)::bigint AS input_tokens,
             COALESCE(sum(output_tokens), 0)::bigint AS output_tokens
        FROM support_ai_runs
       WHERE tenant_id = ${tenantId}::uuid
         AND created_at >= ${start}::timestamptz AND created_at < ${end}::timestamptz
       GROUP BY provider, outcome`);
    // Why the failed runs failed (a run older than the class carries none and is not here).
    const failures = await rows<{
      operation: string;
      provider: string;
      failure_class: string;
      n: number;
    }>(sql`
      SELECT operation, provider, failure_class, count(*)::int AS n
        FROM support_ai_runs
       WHERE tenant_id = ${tenantId}::uuid
         AND created_at >= ${start}::timestamptz AND created_at < ${end}::timestamptz
         AND failure_class IS NOT NULL
       GROUP BY operation, provider, failure_class`);
    const candidates = await rows<{ state: string; n: number }>(sql`
      SELECT state, count(*)::int AS n
        FROM support_learning_candidates
       WHERE tenant_id = ${tenantId}::uuid
         AND created_at >= ${start}::timestamptz AND created_at < ${end}::timestamptz
       GROUP BY state`);
    const articles = await rows<{ source: string; state: string; enabled: boolean; n: number }>(sql`
      SELECT source, state, enabled, count(*)::int AS n
        FROM support_knowledge_articles
       WHERE tenant_id = ${tenantId}::uuid
       GROUP BY source, state, enabled`);

    return {
      businessOutcomes,
      attemptCosts: attemptCosts.map(
        ({ channel, route, recorded, priced, unbilled, priced_cost }) => ({
          channel,
          route,
          recordedCalls: recorded,
          pricedCalls: priced,
          ...(unbilled > 0 ? { unbilledCalls: unbilled } : {}),
          pricedSubsetUsdMicros: priced_cost,
          totalEstimatedUsdMicros: recorded === priced + unbilled ? priced_cost : null,
        }),
      ),
      conversations: conversations.map((row) => ({
        state: row.state as BusinessConversationState,
        count: Number(row.n),
      })),
      handoffs: businessByReason,
      jobs: jobs.map((row) => ({
        kind: row.kind as SupportAiJobKind,
        state: row.state as SupportAiJobState,
        outcome: row.outcome as SupportAiAutoOutcome | null,
        superseded: row.superseded === true,
        count: Number(row.n),
      })),
      ...(businessLatency === undefined
        ? {}
        : {
            quality: {
              deliveredAnswers: businessLatency.answers,
              clarifications: businessLatency.clarifications,
              silent: businessLatency.silent,
              staleBlocked: businessLatency.stale,
              handoffSamples: businessLatency.handoff_samples,
              handoffMedianMs: roundOptional(businessLatency.handoff_ms),
              feedbackCorrect: businessLatency.positive,
              feedbackRated: businessLatency.positive + businessLatency.negative,
              observed24h: businessLatency.observed24,
              observed72h: businessLatency.observed72,
              returned24h: businessLatency.returned24,
              returned72h: businessLatency.returned72,
            },
            businessFeedback: {
              offered: businessLatency.offered,
              positive: businessLatency.positive,
              negative: businessLatency.negative,
            },
            businessLatency: {
              queue: {
                eligible: businessLatency.queue_eligible,
                measured: businessLatency.queue_measured,
                p50Ms: roundOptional(businessLatency.queue_p50),
                p95Ms: roundOptional(businessLatency.queue_p95),
              },
              outbound: {
                eligible: businessLatency.outbound_eligible,
                measured: businessLatency.outbound_measured,
                p50Ms: roundOptional(businessLatency.outbound_p50),
                p95Ms: roundOptional(businessLatency.outbound_p95),
              },
            },
          }),
      ticketOutcomes,
      handoffQuality,
      budgetHandoffs: {
        business: jobs.reduce(
          (totals, row) => ({
            total: totals.total + row.handoffs,
            limitReached: totals.limitReached + row.budget_limit,
            priceUnverified: totals.priceUnverified + row.budget_price_count,
          }),
          { total: 0, limitReached: 0, priceUnverified: 0 },
        ),
        ticket: ticketBudgetHandoffs,
      },
      runs: runs.map((row) => ({
        provider: row.provider as SupportAiProvider,
        outcome: row.outcome as SupportAiOutcomeKind,
        runs: Number(row.n),
        p50LatencyMs: Math.round(Number(row.p50 ?? 0)),
        p95LatencyMs: Math.round(Number(row.p95 ?? 0)),
        inputTokens: Number(row.input_tokens),
        outputTokens: Number(row.output_tokens),
      })),
      failures: failures.map((row) => ({
        operation: row.operation as SupportAiOperation,
        provider: row.provider as SupportAiProvider,
        failureClass: row.failure_class as SupportAiFailureClass,
        runs: Number(row.n),
      })),
      candidates: candidates.map((row) => ({
        state: row.state as SupportLearningCandidateState,
        count: Number(row.n),
      })),
      articles: articles.map((row) => ({
        source: row.source as SupportKnowledgeSource,
        state: row.state as SupportKnowledgeArticleState,
        enabled: row.enabled,
        count: Number(row.n),
      })),
    };
  }
}

const roundOptional = (value: number | null): number | null =>
  value === null ? null : Math.round(value);
