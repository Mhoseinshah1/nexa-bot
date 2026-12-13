import { sql } from 'drizzle-orm';
import { SUPPORT_TICKET_OUTCOME_CLASSES, type SupportTicketOutcomeClass } from '@nexa/contracts';
import type { Executor } from '../../../../infrastructure/persistence/database.js';
import { SAME_ISSUE_RETURN_RULE } from '../../../commerce/tickets/application/same-issue-return.js';
import type { SupportAnalyticsFacts } from '../domain/support-analytics.js';
import {
  supportSessionOutcome,
  type CollectSessionOutcomeSamples,
} from '../domain/support-session-outcome.js';
import {
  knowledgeUsagePredicate,
  type KnowledgeUsageWindow,
} from './support-knowledge-usage-predicate.js';

// Reporting only. Historical workflow facts inform the cohort, without giving either lane
// access to the other's jobs, holds or dispatch commands.
export async function readTicketBudgetHandoffs(
  q: Pick<Executor, 'execute'>,
  tenantId: string,
  start: string,
  end: string,
): Promise<NonNullable<SupportAnalyticsFacts['budgetHandoffs']>['ticket']> {
  const [row] = (
    await q.execute<{ handoffCount: number; limitReached: number; priceUnverified: number }>(sql`
    SELECT count(*)::int AS "handoffCount",
           count(*) FILTER (WHERE budget_handoff_reason = 'LIMIT_REACHED')::int AS "limitReached",
           count(*) FILTER (WHERE budget_handoff_reason = 'PRICE_UNVERIFIED')::int AS "priceUnverified"
    FROM support_ai_ticket_jobs
    WHERE tenant_id = ${tenantId}::uuid AND state = 'DONE' AND handoff_reason IS NOT NULL
      AND created_at >= ${start}::timestamptz AND created_at < ${end}::timestamptz
  `)
  ).rows;
  const { handoffCount, limitReached, priceUnverified } = row!;
  return { total: handoffCount, limitReached, priceUnverified };
}

export async function countAcceptedTicketKnowledgeCitations(
  q: Pick<Executor, 'execute'>,
  tenantId: string,
  start: string,
  end: string,
  reference: KnowledgeUsageWindow,
): Promise<number> {
  const { rows } = await q.execute<{ citations: number }>(sql`
    SELECT count(*)::int AS citations
    FROM support_ai_ticket_jobs j
    JOIN tickets t ON t.tenant_id = j.tenant_id AND t.id = j.ticket_id
    JOIN customer_notifications n ON n.tenant_id = j.tenant_id AND n.subject_id = j.reply_message_id
      AND n.customer_id = t.customer_id AND n.bot_instance_id = t.bot_instance_id
    WHERE j.tenant_id = ${tenantId}::uuid AND j.state = 'DONE' AND j.decision = 'REPLY' AND j.outcome = 'sent'
      AND n.kind = 'TICKET_REPLY' AND n.state = 'DELIVERED' AND ${knowledgeUsagePredicate(sql`j.knowledge_cited`, reference)}
      AND n.resolved_at >= ${start}::timestamptz AND n.resolved_at < ${end}::timestamptz
  `);
  return rows[0]?.citations ?? 0;
}

export async function readTicketCohort(
  q: Pick<Executor, 'execute'>,
  tenantId: string,
  start: string,
  end: string,
  article?: KnowledgeUsageWindow,
  collect?: CollectSessionOutcomeSamples,
): Promise<NonNullable<SupportAnalyticsFacts['ticketOutcomes']>> {
  const [snapshot] = (await q.execute(sql`SELECT transaction_timestamp() AS as_of`)).rows;
  if (typeof snapshot?.as_of !== 'string') throw new Error('Ticket outcome snapshot has no time.');
  const asOf = new Date(snapshot.as_of);
  const windowMs = 72 * 3_600_000;
  const counts = new Map<SupportTicketOutcomeClass, number>();
  let cursor: { readonly id: string; readonly created_key: string } | null = null;
  let eligible = 0;
  let recordedCalls = 0;
  let pricedCalls = 0;
  let ticketsWithRecordedCalls = 0;
  let confirmedAiTickets = 0;
  let estimatedCostMicros = 0n;
  const batchSize = 500;
  for (;;) {
    const page = await q.execute(sql`
      WITH cohort AS MATERIALIZED (
        SELECT id, tenant_id, customer_id, bot_instance_id, created_at, last_message_at,
               closed_at, resolution_signal, resolution_signal_at, keep_open, origin, opening_key
        FROM tickets
        WHERE tenant_id = ${tenantId}::uuid
          AND created_at <= transaction_timestamp()
          ${
            article === undefined
              ? sql`AND created_at >= ${start}::timestamptz AND created_at < ${end}::timestamptz`
              : sql`AND EXISTS (
            SELECT 1 FROM support_ai_ticket_jobs cited
            JOIN customer_notifications n ON n.tenant_id = cited.tenant_id AND n.subject_id = cited.reply_message_id
              AND n.bot_instance_id = tickets.bot_instance_id AND n.customer_id = tickets.customer_id
            WHERE cited.tenant_id = tickets.tenant_id AND cited.ticket_id = tickets.id
              AND cited.state = 'DONE' AND cited.decision = 'REPLY' AND cited.outcome = 'sent'
              AND n.kind = 'TICKET_REPLY' AND n.state = 'DELIVERED'
              AND n.resolved_at >= ${start}::timestamptz AND n.resolved_at < ${end}::timestamptz
              AND ${knowledgeUsagePredicate(sql`cited.knowledge_cited`, article)}
          )`
          }
          ${cursor === null ? sql`` : sql`AND (created_at,id) > (${cursor.created_key}::timestamptz, ${cursor.id}::uuid)`}
        ORDER BY created_at, id
        LIMIT ${batchSize}
      )
      SELECT t.id, t.created_at, t.created_at::text AS created_key, t.closed_at, t.last_message_at, t.resolution_signal,
             ${collect === undefined ? sql`NULL::uuid` : sql`(SELECT previous_ticket_id FROM tickets WHERE tenant_id = t.tenant_id AND id = t.id)`} AS previous_ticket_id,
             t.resolution_signal_at, t.keep_open,
             events.latest_customer, events.last_admin, events.first_admin,
             events.closed_by_support, events.accepted_ai,
             provider_cost.recorded_calls, provider_cost.priced_calls, provider_cost.estimated_cost_micros,
             CASE WHEN latest.financial_open = true THEN true
               WHEN latest.created_at < events.accepted_ai
               THEN coalesce(events.accepted_ai_financial_open, latest.financial_open)
               ELSE latest.financial_open END AS financial_open,
             confirmation.value AS verified_confirmation, latest.verified_praise,
             prior_close.value AS close_before_reopen,
             reopening.confirmed_at AS confirmed_before_reopen,
             reopening.accepted_at AS accepted_before_reopen,
             reopening.sender AS answering_before_reopen,
             CASE WHEN h.state = 'HANDOFF_REQUIRED' THEN h.held_at END AS active_handoff,
             reopening.at AS reopened_at
      FROM cohort t
      LEFT JOIN support_ai_ticket_holds h ON h.tenant_id = t.tenant_id AND h.ticket_id = t.id
      LEFT JOIN LATERAL (
        SELECT count(*)::int AS recorded_calls,
               count(*) FILTER (WHERE r.est_cost_micros >= 0)::int AS priced_calls,
               COALESCE(sum(r.est_cost_micros) FILTER (WHERE r.est_cost_micros >= 0), 0)::text AS estimated_cost_micros
        FROM support_ai_ticket_jobs j
        JOIN support_ai_runs r ON r.tenant_id = j.tenant_id AND r.ticket_job_id = j.id
        WHERE j.tenant_id = t.tenant_id AND j.ticket_id = t.id
          AND r.created_at >= j.created_at AND r.created_at <= transaction_timestamp()
      ) provider_cost ON true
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
        -- The Business handoff must have created this Ticket for this conversation. Linking an
        -- already-active Ticket can choose any of the customer's tickets and proves no issue match.
        SELECT min(m.sent_at) AS at
        FROM business_conversation_escalations e
        JOIN business_conversations c ON c.tenant_id = e.tenant_id AND c.id = e.conversation_id
          AND c.customer_id = t.customer_id AND c.bot_instance_id = t.bot_instance_id
        JOIN customers owner ON owner.tenant_id = c.tenant_id AND owner.id = c.customer_id
          AND owner.telegram_user_id = c.peer_telegram_user_id
        JOIN business_messages m ON m.tenant_id = c.tenant_id AND m.conversation_id = c.id
        WHERE e.tenant_id = t.tenant_id AND e.ticket_id = t.id AND e.created_at = t.created_at
          AND e.created_at <= t.closed_at AND e.ticket_outcome = 'CREATED' AND t.origin = 'BUSINESS_CHAT'
          AND t.opening_key = 'business-conversation:' || c.id::text || ':escalation:' || e.control_epoch::text
          AND m.sent_at > t.closed_at AND m.sent_at <= t.closed_at + interval '72 hours'
          AND m.sent_at <= transaction_timestamp() AND m.analytics_control_epoch = e.control_epoch
          AND m.origin = 'INBOUND' AND m.deleted_at IS NULL AND m.analytics_same_issue_return IS TRUE
          AND NOT EXISTS (
            SELECT 1 FROM business_messages intervening
            WHERE intervening.tenant_id = m.tenant_id AND intervening.conversation_id = m.conversation_id
              AND intervening.origin IN ('INBOUND', 'HUMAN', 'OTHER_BOT')
              AND intervening.sent_at >= e.created_at
              AND (intervening.sent_at, intervening.telegram_message_id) < (m.sent_at, m.telegram_message_id)
          )
          AND NOT EXISTS (
            SELECT 1 FROM business_outbound_messages intervening
            WHERE intervening.tenant_id = m.tenant_id AND intervening.conversation_id = m.conversation_id
              AND intervening.origin IN ('OPERATOR', 'ASSIST', 'AUTO') AND intervening.state = 'DELIVERED'
              AND intervening.resolved_at >= e.created_at AND intervening.resolved_at <= m.sent_at
          )
          AND NOT EXISTS (
            SELECT 1 FROM business_conversation_escalations newer
            WHERE newer.tenant_id = e.tenant_id AND newer.conversation_id = e.conversation_id
              AND newer.control_epoch > e.control_epoch AND newer.created_at <= m.sent_at
              AND newer.ticket_id IS DISTINCT FROM t.id
          )
      ) business_return
      LEFT JOIN LATERAL (
        -- Qualify each native marker before picking the first return. An earlier unverified
        -- marker must not hide a later return with accepted evidence that support resolved it.
        SELECT candidate.at, prior_answer.confirmed_at, prior_answer.accepted_at, prior_answer.sender
        FROM (
          SELECT events.reopened_at AS at, false AS needs_confirmation
          UNION ALL SELECT linked.created_at, false
          UNION ALL SELECT business_return.at, false
          UNION ALL
          SELECT m.created_at, true FROM ticket_messages m
          WHERE m.tenant_id = t.tenant_id AND m.ticket_id = t.id
            AND m.sender_type = 'CUSTOMER' AND m.intent_rule = ${SAME_ISSUE_RETURN_RULE}
            AND m.created_at <= transaction_timestamp()
        ) candidate
        LEFT JOIN LATERAL (
          SELECT response.created_at AS confirmed_at, n.resolved_at AS accepted_at,
                 reply.sender_type AS sender
          FROM ticket_messages response
          JOIN ticket_messages reply ON reply.tenant_id = t.tenant_id AND reply.ticket_id = t.id
            AND reply.sender_type IN ('AI','ADMIN') AND reply.seq < response.seq
          LEFT JOIN support_ai_ticket_jobs j ON j.tenant_id = t.tenant_id AND j.ticket_id = t.id
            AND reply.sender_type = 'AI' AND j.reply_message_id = reply.id
            AND j.decision = 'REPLY' AND j.outcome = 'sent'
          LEFT JOIN ticket_messages source ON source.tenant_id = j.tenant_id AND source.ticket_id = t.id
            AND source.id = j.trigger_message_id AND source.sender_type = 'CUSTOMER' AND source.seq < reply.seq
          JOIN customer_notifications n ON n.tenant_id = t.tenant_id AND n.customer_id = t.customer_id
            AND n.bot_instance_id = t.bot_instance_id AND n.subject_id = reply.id
            AND n.kind = 'TICKET_REPLY' AND n.state = 'DELIVERED'
            AND n.resolved_at >= reply.created_at AND n.resolved_at < response.created_at
          WHERE response.tenant_id = t.tenant_id AND response.ticket_id = t.id
            AND response.sender_type = 'CUSTOMER' AND response.reply_intent = 'CONFIRMED_RESOLUTION'
            AND cardinality(response.evidence_open) = 0
            AND (reply.sender_type = 'ADMIN' OR j.id IS NOT NULL)
            AND (NOT candidate.needs_confirmation OR reply.sender_type = 'ADMIN' OR (
              source.id IS NOT NULL AND j.state = 'DONE' AND reply.idempotency_key LIKE 'support-ai:ticket-reply:%'
              AND NOT EXISTS (
                SELECT 1 FROM ticket_messages received
                WHERE received.tenant_id = t.tenant_id AND received.ticket_id = t.id
                  AND received.sender_type = 'CUSTOMER' AND received.seq > source.seq
                  AND received.created_at <= n.resolved_at
              )
            ))
            AND response.created_at < candidate.at
            AND response.created_at >= candidate.at - interval '72 hours'
            AND NOT EXISTS (
              SELECT 1 FROM ticket_messages interruption
              WHERE interruption.tenant_id = t.tenant_id AND interruption.ticket_id = t.id
                AND interruption.seq > reply.seq
                AND interruption.created_at < candidate.at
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
        WHERE candidate.at IS NOT NULL
          AND (NOT candidate.needs_confirmation OR prior_answer.confirmed_at IS NOT NULL)
        ORDER BY candidate.at
        LIMIT 1
      ) reopening ON true
      CROSS JOIN LATERAL (
        SELECT max(m.created_at) AS value FROM ticket_messages m
        WHERE m.tenant_id = t.tenant_id AND m.ticket_id = t.id
          AND m.system_event IN ('CLOSED_BY_SUPPORT','AUTO_CLOSED')
          AND m.created_at < reopening.at
          AND m.created_at >= reopening.at - interval '72 hours'
      ) prior_close
      ORDER BY t.created_at, t.id`);
    const rows = page.rows as unknown as readonly TicketOutcomeRow[];
    const samples = [];
    for (const row of rows) {
      const outcome = classifyTicketOutcome(row, asOf.getTime(), windowMs);
      if (collect !== undefined) {
        samples.push({
          channel: 'TICKET' as const,
          sessionKey: row.id,
          openedAt: new Date(row.created_at),
          endedAt: row.closed_at === null ? null : new Date(row.closed_at),
          outcome,
          aiInvolved: row.accepted_ai !== null || row.recorded_calls > 0,
          humanInvolved: row.first_admin !== null || row.closed_by_support !== null,
          recordedCalls: row.recorded_calls,
          pricedCalls: row.priced_calls,
          pricedCostMicros: BigInt(row.estimated_cost_micros),
          reopenedFrom: row.previous_ticket_id,
        });
      }
      counts.set(outcome, (counts.get(outcome) ?? 0) + 1);
      if (outcome === 'CONFIRMED_RESOLVED_AI') confirmedAiTickets += 1;
      if (row.recorded_calls > 0) {
        ticketsWithRecordedCalls += 1;
        recordedCalls += row.recorded_calls;
        pricedCalls += row.priced_calls;
        estimatedCostMicros += BigInt(row.estimated_cost_micros);
      }
    }
    if (samples.length > 0) await collect?.(samples);
    eligible += rows.length;
    if (rows.length < batchSize) break;
    cursor = rows.at(-1)!;
  }
  return {
    eligible,
    asOf: asOf.toISOString(),
    observationHours: 72,
    recordedCost: {
      recordedCalls,
      pricedCalls,
      ticketsWithRecordedCalls,
      confirmedAiTickets,
      totalEstimatedUsdMicros:
        recordedCalls > 0 && recordedCalls === pricedCalls ? estimatedCostMicros.toString() : null,
    },
    counts: SUPPORT_TICKET_OUTCOME_CLASSES.map((outcome) => ({
      outcome,
      count: counts.get(outcome) ?? 0,
    })),
  };
}

interface TicketOutcomeRow {
  readonly recorded_calls: number;
  readonly priced_calls: number;
  readonly estimated_cost_micros: string;
  readonly id: string;
  readonly previous_ticket_id: string | null;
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
