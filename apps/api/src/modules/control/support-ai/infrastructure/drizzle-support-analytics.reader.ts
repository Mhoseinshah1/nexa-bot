import { sql } from 'drizzle-orm';
import {
  SUPPORT_AI_CALLBACK_ACTIONS,
  SUPPORT_TICKET_OUTCOME_CLASSES,
  type SupportTicketOutcomeClass,
} from '@nexa/contracts';
import type {
  BusinessConversationState,
  BusinessHandoffReason,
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
import { supportSessionOutcome } from '../domain/support-session-outcome.js';
import { SUPPORT_AI_DRAFT_SUPERSEDED_CODE } from './drizzle-support-ai-job.repository.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';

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
    const handoffs = await rows<{ reason: string; n: number }>(sql`
      SELECT reason, count(*)::int AS n
        FROM business_conversation_escalations
       WHERE tenant_id = ${tenantId}::uuid
         AND created_at >= ${start}::timestamptz AND created_at < ${end}::timestamptz
       GROUP BY reason`);
    const jobs = await rows<{
      kind: string;
      state: string;
      outcome: string | null;
      superseded: boolean;
      n: number;
    }>(sql`
      SELECT kind, state, outcome,
             (failure_code IS NOT DISTINCT FROM ${SUPPORT_AI_DRAFT_SUPERSEDED_CODE}) AS superseded,
             count(*)::int AS n
        FROM support_ai_jobs
       WHERE tenant_id = ${tenantId}::uuid
         AND created_at >= ${start}::timestamptz AND created_at < ${end}::timestamptz
       GROUP BY kind, state, outcome, superseded`);
    const [businessLatency] = await rows<{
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
      SELECT count(*) FILTER (WHERE queue_eligible)::int AS queue_eligible,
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
    const ticketOutcomes = await this.ticketOutcomes(q, tenantId, start, end);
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
      conversations: conversations.map((row) => ({
        state: row.state as BusinessConversationState,
        count: Number(row.n),
      })),
      handoffs: handoffs.map((row) => ({
        reason: row.reason as BusinessHandoffReason,
        count: Number(row.n),
      })),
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
  private async ticketOutcomes(
    q: Pick<Executor, 'execute'>,
    tenantId: string,
    start: string,
    end: string,
  ): Promise<NonNullable<SupportAnalyticsFacts['ticketOutcomes']>> {
    const [snapshot] = (await q.execute(sql`SELECT transaction_timestamp() AS as_of`)).rows;
    if (typeof snapshot?.as_of !== 'string')
      throw new Error('Ticket outcome snapshot has no time.');
    const asOf = new Date(snapshot.as_of);
    const windowMs = 72 * 3_600_000;
    const counts = new Map<SupportTicketOutcomeClass, number>();
    let cursor: { readonly id: string; readonly created_key: string } | null = null;
    let eligible = 0;
    const batchSize = 500;
    for (;;) {
      const page = await q.execute(sql`
        WITH cohort AS MATERIALIZED (
          SELECT id, tenant_id, customer_id, bot_instance_id, created_at, last_message_at,
                 closed_at, resolution_signal, resolution_signal_at, keep_open
          FROM tickets
          WHERE tenant_id = ${tenantId}::uuid
            AND created_at >= ${start}::timestamptz AND created_at < ${end}::timestamptz
            AND created_at <= transaction_timestamp()
            ${cursor === null ? sql`` : sql`AND (created_at,id) > (${cursor.created_key}::timestamptz, ${cursor.id}::uuid)`}
          ORDER BY created_at, id
          LIMIT ${batchSize}
        )
        SELECT t.id, t.created_at, t.created_at::text AS created_key, t.closed_at, t.last_message_at, t.resolution_signal,
               t.resolution_signal_at, t.keep_open,
               events.latest_customer, events.last_admin, events.first_admin,
               events.closed_by_support, events.accepted_ai,
               CASE WHEN latest.financial_open = true THEN true
                 WHEN latest.created_at < events.accepted_ai
                 THEN coalesce(events.accepted_ai_financial_open, latest.financial_open)
                 ELSE latest.financial_open END AS financial_open,
               confirmation.value AS verified_confirmation, latest.verified_praise,
               prior_close.value AS close_before_reopen,
               prior_answer.confirmed_at AS confirmed_before_reopen,
               prior_answer.accepted_at AS accepted_before_reopen,
               prior_answer.sender AS answering_before_reopen,
               CASE WHEN h.state = 'HANDOFF_REQUIRED' THEN h.held_at END AS active_handoff,
               LEAST(events.reopened_at, linked.created_at) AS reopened_at
        FROM cohort t
        LEFT JOIN support_ai_ticket_holds h ON h.tenant_id = t.tenant_id AND h.ticket_id = t.id
        LEFT JOIN LATERAL (
          SELECT m.seq, m.created_at, cardinality(m.evidence_open) > 0 AS financial_open,
                 CASE WHEN cardinality(m.evidence_open) = 0 AND m.reply_intent = 'ACKNOWLEDGEMENT'
                   THEN m.created_at END AS verified_praise
          FROM ticket_messages m
          WHERE m.tenant_id = t.tenant_id AND m.ticket_id = t.id AND m.sender_type = 'CUSTOMER'
          ORDER BY m.seq DESC LIMIT 1
        ) latest ON true
        LEFT JOIN LATERAL (
          SELECT candidate.created_at AS value
          FROM ticket_messages candidate
          CROSS JOIN LATERAL (
            SELECT reply.seq FROM ticket_messages reply
            WHERE reply.tenant_id = t.tenant_id AND reply.ticket_id = t.id
              AND reply.sender_type IN ('AI','ADMIN') AND reply.seq < candidate.seq
            ORDER BY reply.seq DESC LIMIT 1
          ) answer
          WHERE candidate.tenant_id = t.tenant_id AND candidate.ticket_id = t.id
            AND candidate.sender_type = 'CUSTOMER' AND candidate.reply_intent = 'CONFIRMED_RESOLUTION'
            AND cardinality(candidate.evidence_open) = 0
            AND NOT EXISTS (
              SELECT 1 FROM ticket_messages contradiction
              WHERE contradiction.tenant_id = t.tenant_id AND contradiction.ticket_id = t.id
                AND contradiction.sender_type = 'CUSTOMER'
                AND contradiction.seq > answer.seq AND contradiction.seq < candidate.seq
                AND (contradiction.reply_intent IS NULL OR
                  contradiction.reply_intent NOT IN ('ACKNOWLEDGEMENT','CONFIRMED_RESOLUTION') OR
                  cardinality(contradiction.evidence_open) IS DISTINCT FROM 0)
            )
            AND NOT EXISTS (
              SELECT 1 FROM ticket_messages newer
              WHERE newer.tenant_id = t.tenant_id AND newer.ticket_id = t.id AND newer.seq > candidate.seq
                AND newer.sender_type = 'CUSTOMER'
                AND (newer.reply_intent IS DISTINCT FROM 'ACKNOWLEDGEMENT'
                  OR cardinality(newer.evidence_open) IS DISTINCT FROM 0)
            )
          ORDER BY candidate.seq DESC LIMIT 1
        ) confirmation ON true
        CROSS JOIN LATERAL (
          SELECT max(m.created_at) FILTER (WHERE m.sender_type = 'CUSTOMER') AS latest_customer,
                 min(m.created_at) FILTER (WHERE m.sender_type = 'ADMIN') AS first_admin,
                 max(m.created_at) FILTER (WHERE m.sender_type = 'ADMIN') AS last_admin,
                 max(m.created_at) FILTER (WHERE m.system_event = 'CLOSED_BY_SUPPORT') AS closed_by_support,
                 max(delivery.accepted_at) AS accepted_ai,
                 (array_agg(delivery.financial_open ORDER BY delivery.accepted_at DESC, m.seq DESC)
                   FILTER (WHERE delivery.accepted_at IS NOT NULL))[1] AS accepted_ai_financial_open,
                 min(m.created_at) FILTER (WHERE m.system_event IN ('REOPENED_BY_SUPPORT','REOPENED_BY_CUSTOMER') AND EXISTS (
                   SELECT 1 FROM ticket_messages prior
                   WHERE prior.tenant_id = t.tenant_id AND prior.ticket_id = t.id
                     AND prior.seq < m.seq
                     AND prior.system_event IN ('CLOSED_BY_SUPPORT','CLOSED_BY_CUSTOMER','AUTO_CLOSED')
                     AND prior.created_at >= m.created_at - interval '72 hours'
                 )) AS reopened_at
          FROM ticket_messages m
          LEFT JOIN LATERAL (
            SELECT n.resolved_at AS accepted_at,
                   CASE WHEN latest.seq <= source.seq THEN cardinality(m.evidence_open) > 0 END AS financial_open
            FROM customer_notifications n
            JOIN support_ai_ticket_jobs j ON j.tenant_id = n.tenant_id AND j.ticket_id = t.id
              AND j.reply_message_id = n.subject_id AND j.decision = 'REPLY' AND j.outcome = 'sent'
            JOIN ticket_messages source ON source.tenant_id = t.tenant_id AND source.ticket_id = t.id
              AND source.id = j.trigger_message_id AND source.sender_type = 'CUSTOMER' AND source.seq < m.seq
            WHERE m.sender_type = 'AI' AND m.idempotency_key LIKE 'support-ai:ticket-reply:%' AND n.tenant_id = t.tenant_id AND n.customer_id = t.customer_id
              AND n.bot_instance_id = t.bot_instance_id AND n.kind = 'TICKET_REPLY'
              AND n.subject_id = m.id AND n.state = 'DELIVERED' AND n.resolved_at >= m.created_at
              AND NOT EXISTS (
                SELECT 1 FROM ticket_messages received
                WHERE received.tenant_id = t.tenant_id AND received.ticket_id = t.id
                  AND received.sender_type = 'CUSTOMER' AND received.seq > source.seq
                  AND received.created_at <= n.resolved_at
              )
            ORDER BY n.resolved_at, n.id LIMIT 1
          ) delivery ON true
          WHERE m.tenant_id = t.tenant_id AND m.ticket_id = t.id
        ) events
        CROSS JOIN LATERAL (
          SELECT min(next.created_at) AS created_at FROM tickets next
          WHERE next.tenant_id = t.tenant_id AND next.customer_id = t.customer_id
            AND next.bot_instance_id = t.bot_instance_id AND next.previous_ticket_id = t.id
            AND next.created_at > t.closed_at AND next.created_at <= t.closed_at + interval '72 hours'
        ) linked
        CROSS JOIN LATERAL (
          SELECT max(m.created_at) AS value FROM ticket_messages m
          WHERE m.tenant_id = t.tenant_id AND m.ticket_id = t.id
            AND m.system_event IN ('CLOSED_BY_SUPPORT','AUTO_CLOSED')
            AND m.created_at < LEAST(events.reopened_at, linked.created_at)
            AND m.created_at >= LEAST(events.reopened_at, linked.created_at) - interval '72 hours'
        ) prior_close
        LEFT JOIN LATERAL (
          SELECT response.created_at AS confirmed_at, n.resolved_at AS accepted_at,
                 reply.sender_type AS sender
          FROM ticket_messages response
          JOIN ticket_messages reply ON reply.tenant_id = t.tenant_id AND reply.ticket_id = t.id
            AND reply.sender_type IN ('AI','ADMIN') AND reply.seq < response.seq
          LEFT JOIN support_ai_ticket_jobs j ON j.tenant_id = t.tenant_id AND j.ticket_id = t.id
            AND reply.sender_type = 'AI' AND j.reply_message_id = reply.id
            AND j.decision = 'REPLY' AND j.outcome = 'sent'
          JOIN customer_notifications n ON n.tenant_id = t.tenant_id AND n.customer_id = t.customer_id
            AND n.bot_instance_id = t.bot_instance_id AND n.subject_id = reply.id
            AND n.kind = 'TICKET_REPLY' AND n.state = 'DELIVERED'
            AND n.resolved_at >= reply.created_at AND n.resolved_at < response.created_at
          WHERE response.tenant_id = t.tenant_id AND response.ticket_id = t.id
            AND response.sender_type = 'CUSTOMER' AND response.reply_intent = 'CONFIRMED_RESOLUTION'
            AND cardinality(response.evidence_open) = 0
            AND (reply.sender_type = 'ADMIN' OR j.id IS NOT NULL)
            AND response.created_at < LEAST(events.reopened_at, linked.created_at)
            AND response.created_at >= LEAST(events.reopened_at, linked.created_at) - interval '72 hours'
            AND NOT EXISTS (
              SELECT 1 FROM ticket_messages interruption
              WHERE interruption.tenant_id = t.tenant_id AND interruption.ticket_id = t.id
                AND interruption.seq > reply.seq
                AND interruption.created_at < LEAST(events.reopened_at, linked.created_at)
                AND (
                  (interruption.seq < response.seq AND interruption.sender_type IN ('AI','ADMIN'))
                  OR (interruption.seq < response.seq AND interruption.sender_type = 'CUSTOMER'
                    AND (interruption.reply_intent IS NULL OR
                      interruption.reply_intent NOT IN ('ACKNOWLEDGEMENT','CONFIRMED_RESOLUTION') OR
                      cardinality(interruption.evidence_open) IS DISTINCT FROM 0))
                  OR (interruption.seq > response.seq AND interruption.sender_type = 'CUSTOMER'
                    AND (interruption.reply_intent IS DISTINCT FROM 'ACKNOWLEDGEMENT'
                      OR cardinality(interruption.evidence_open) IS DISTINCT FROM 0))
                )
            )
          ORDER BY response.seq DESC, reply.seq DESC
          LIMIT 1
        ) prior_answer ON true
        ORDER BY t.created_at, t.id`);
      const rows = page.rows as unknown as readonly TicketOutcomeRow[];
      for (const row of rows) {
        const outcome = classifyTicketOutcome(row, asOf.getTime(), windowMs);
        counts.set(outcome, (counts.get(outcome) ?? 0) + 1);
      }
      eligible += rows.length;
      if (rows.length < batchSize) break;
      cursor = rows.at(-1)!;
    }
    return {
      eligible,
      asOf: asOf.toISOString(),
      observationHours: 72,
      counts: SUPPORT_TICKET_OUTCOME_CLASSES.map((outcome) => ({
        outcome,
        count: counts.get(outcome) ?? 0,
      })),
    };
  }
}

interface TicketOutcomeRow {
  readonly id: string;
  readonly created_key: string;
  readonly created_at: string;
  readonly closed_at: string | null;
  readonly last_message_at: string;
  readonly resolution_signal: 'CUSTOMER_CONFIRMED' | 'POSITIVE_FEEDBACK' | null;
  readonly resolution_signal_at: string | null;
  readonly keep_open: boolean;
  readonly latest_customer: string | null;
  readonly last_admin: string | null;
  readonly first_admin: string | null;
  readonly closed_by_support: string | null;
  readonly accepted_ai: string | null;
  readonly financial_open: boolean | null;
  readonly verified_confirmation: string | null;
  readonly verified_praise: string | null;
  readonly confirmed_before_reopen: string | null;
  readonly accepted_before_reopen: string | null;
  readonly answering_before_reopen: 'ADMIN' | 'AI' | null;
  readonly close_before_reopen: string | null;
  readonly active_handoff: string | null;
  readonly reopened_at: string | null;
}

const milliseconds = (value: string | null) => (value === null ? null : new Date(value).getTime());

function classifyTicketOutcome(
  row: TicketOutcomeRow,
  asOf: number,
  windowMs: number,
): SupportTicketOutcomeClass {
  const adminAt = milliseconds(row.last_admin);
  const aiAt = milliseconds(row.accepted_ai);
  const lastAnswer =
    adminAt !== null && adminAt >= (aiAt ?? -Infinity)
      ? { by: 'HUMAN' as const, at: adminAt }
      : aiAt === null
        ? null
        : { by: 'AI' as const, at: aiAt };
  const signalAt = milliseconds(row.resolution_signal_at);
  const confirmation = !row.keep_open
    ? row.resolution_signal === 'CUSTOMER_CONFIRMED'
      ? signalAt
      : milliseconds(row.verified_confirmation)
    : null;
  const praise =
    row.resolution_signal === 'POSITIVE_FEEDBACK' ? signalAt : milliseconds(row.verified_praise);
  const reopened = milliseconds(row.reopened_at);
  const priorAnswer = milliseconds(row.accepted_before_reopen);
  const priorConfirmation = milliseconds(row.confirmed_before_reopen);
  const customerAt = milliseconds(row.latest_customer) ?? new Date(row.created_at).getTime();
  const closed = milliseconds(row.closed_at);
  if (
    closed !== null &&
    reopened === null &&
    lastAnswer === null &&
    row.active_handoff === null &&
    row.closed_by_support === null &&
    row.financial_open !== true
  )
    return 'UNCLASSIFIED';
  const outcome = supportSessionOutcome(
    {
      openedAt: new Date(row.created_at).getTime(),
      lastCustomerAt:
        confirmation !== null && row.verified_confirmation !== null ? confirmation : customerAt,
      lastAnswer,
      firstHumanAnswerAt: milliseconds(row.first_admin),
      explicitResolutionAt: confirmation,
      positiveFeedbackAt: praise,
      negativeFeedbackAt: null,
      closedByHumanAt: milliseconds(row.closed_by_support),
      ...(row.close_before_reopen === null
        ? {}
        : { closeBeforeReopenAt: milliseconds(row.close_before_reopen)! }),
      handoffAt: milliseconds(row.active_handoff),
      handoffResolvedAt: null,
      reopenedAt: reopened,
      ...(priorConfirmation === null ? {} : { confirmationBeforeReopenAt: priorConfirmation }),
      lastAnswerBeforeReopen:
        priorAnswer !== null
          ? { by: row.answering_before_reopen === 'ADMIN' ? 'HUMAN' : 'AI', at: priorAnswer }
          : reopened !== null && lastAnswer !== null && lastAnswer.at < reopened
            ? lastAnswer
            : null,
      lastCustomerBeforeReopenAt: reopened !== null && customerAt < reopened ? customerAt : null,
      hasUnresolvedFinancialOrSecurityEvidence: row.financial_open === true,
    },
    asOf,
  );
  if (outcome === 'INFERRED_RESOLVED' && row.financial_open !== false) return 'UNCLASSIFIED';
  return outcome === 'UNCLASSIFIED' && asOf - new Date(row.last_message_at).getTime() < windowMs
    ? 'NOT_YET_MATURE'
    : outcome;
}

const roundOptional = (value: number | null): number | null =>
  value === null ? null : Math.round(value);
