import { sql } from 'drizzle-orm';
import {
  SUPPORT_AI_SESSION_INACTIVITY_SECONDS,
  SUPPORT_AI_CALLBACK_ACTIONS,
  SUPPORT_TICKET_OUTCOME_CLASSES,
  type SupportAnalyticsResponse,
  type SupportTicketOutcomeClass,
} from '@nexa/contracts';
import {
  knowledgeUsagePredicate,
  type KnowledgeUsageWindow,
} from './support-knowledge-usage-predicate.js';
import type { Executor } from '../../../../infrastructure/persistence/database.js';
import type { CollectSessionOutcomeSamples } from '../domain/support-session-outcome.js';
import { SAME_ISSUE_RETURN_RULE } from '../../../commerce/tickets/application/same-issue-return.js';

type BusinessCohortRow = {
  readonly outcome: SupportTicketOutcomeClass;
  readonly count: number;
  readonly session_key: string;
  readonly reopened_from: string | null;
  readonly reopened_ticket_id: string | null;
  readonly opened_at: string;
  readonly ended_at: string | null;
  readonly ai: boolean;
  readonly human: boolean;
  readonly recorded_calls: number;
  readonly priced_calls: number;
  readonly priced_cost: string;
};

const observationHours = 72;
/** Count only native inbound sessions and accepted replies. No transcript text is selected. */
export async function readBusinessCohort(
  q: Pick<Executor, 'execute'>,
  tenantId: string,
  start: string,
  end: string,
  article?: KnowledgeUsageWindow,
  collect?: CollectSessionOutcomeSamples,
): Promise<NonNullable<SupportAnalyticsResponse['businessOutcomes']>> {
  const snapshot = (
    await q.execute<{ as_of: string }>(sql`SELECT transaction_timestamp()::text AS as_of`)
  ).rows[0];
  if (snapshot === undefined) throw new Error('Business outcome snapshot has no time.');
  const citedReplies =
    article === undefined
      ? sql``
      : sql`
    cited AS MATERIALIZED (
      SELECT o.conversation_id, o.resolved_at, trigger.sent_at AS source_at
      FROM business_outbound_messages o
      JOIN support_ai_jobs j ON j.tenant_id = o.tenant_id AND j.conversation_id = o.conversation_id
        AND j.sent_outbound_id = o.id AND j.control_epoch = o.control_epoch
      JOIN business_messages trigger ON trigger.tenant_id = j.tenant_id AND trigger.conversation_id = j.conversation_id
        AND trigger.telegram_message_id = j.trigger_telegram_message_id AND trigger.origin = 'INBOUND'
        AND trigger.content_version = j.trigger_content_version AND trigger.deleted_at IS NULL
      WHERE o.tenant_id = ${tenantId}::uuid AND o.origin = 'AUTO' AND o.state = 'DELIVERED'
        AND o.telegram_message_id IS NOT NULL AND o.resolved_at >= ${start}::timestamptz AND o.resolved_at < ${end}::timestamptz
        AND trigger.sent_at < o.resolved_at AND j.kind = 'AUTO_DECISION' AND j.state = 'SENT' AND j.outcome = 'sent'
        AND ${knowledgeUsagePredicate(sql`j.knowledge_cited`, article)}
    ),`;
  const earliest =
    article === undefined
      ? sql`${start}::timestamptz`
      : sql`
    least(${start}::timestamptz, (SELECT min(source_at) FROM cited))`;
  const membership =
    article === undefined
      ? sql`s.opened_at >= ${start}::timestamptz AND s.opened_at < ${end}::timestamptz`
      : sql`EXISTS (
      SELECT 1 FROM cited c WHERE c.conversation_id = s.conversation_id
        AND c.source_at >= s.opened_at AND c.resolved_at < cutoff.until
    )`;
  const metrics =
    collect === undefined
      ? sql``
      : sql`,
      s.opening_key::text AS session_key, s.opened_at::text AS opened_at,
      s.conversation_id, s.opening_id, ticket_return.id::text AS reopened_ticket_id,
      CASE WHEN s.next_opened IS NOT NULL AND s.next_opened <= transaction_timestamp()
        THEN least(s.next_opened, greatest(activity.last_customer, reply.accepted_at) +
          ${SUPPORT_AI_SESSION_INACTIVITY_SECONDS} * interval '1 second')::text
      WHEN greatest(activity.last_customer, reply.accepted_at) +
          ${SUPPORT_AI_SESSION_INACTIVITY_SECONDS} * interval '1 second' <= transaction_timestamp()
        THEN least(s.next_opened, greatest(activity.last_customer, reply.accepted_at) +
          ${SUPPORT_AI_SESSION_INACTIVITY_SECONDS} * interval '1 second')::text
      END AS ended_at,
      (cost.recorded_calls > 0 OR coalesce(reply.any_ai, false)) AS ai,
      coalesce(reply.any_human, false) AS human,
      cost.recorded_calls, cost.priced_calls, cost.priced_cost`;
  const costs =
    collect === undefined
      ? sql``
      : sql`LEFT JOIN LATERAL (
      SELECT count(*)::int AS recorded_calls,
             count(*) FILTER (WHERE r.est_cost_micros >= 0)::int AS priced_calls,
             coalesce(sum(r.est_cost_micros) FILTER (WHERE r.est_cost_micros >= 0), 0)::text AS priced_cost
      FROM support_ai_jobs j
      JOIN support_ai_runs r ON r.tenant_id = j.tenant_id AND r.job_id = j.id
        AND r.conversation_id = j.conversation_id
      LEFT JOIN business_messages source ON source.tenant_id = j.tenant_id
        AND source.conversation_id = j.conversation_id
        AND source.telegram_message_id = j.trigger_telegram_message_id
        AND source.origin = 'INBOUND'
      WHERE j.tenant_id = ${tenantId}::uuid AND j.conversation_id = s.conversation_id
        AND (
          (j.kind = 'AUTO_DECISION'
            AND (source.sent_at, source.telegram_message_id) >= (s.opened_at, s.opening_id)
            AND (s.next_opened IS NULL OR (source.sent_at, source.telegram_message_id) < (s.next_opened, s.next_opening_id))
            AND source.sent_at < least(${end}::timestamptz + interval '144 hours', transaction_timestamp())
            AND (s.analytics_control_epoch IS NULL OR j.control_epoch = s.analytics_control_epoch))
          OR (j.kind = 'ASSIST_DRAFT' AND j.created_at >= s.opened_at AND j.created_at < cutoff.until)
        )
        AND r.created_at >= j.created_at AND r.created_at <= transaction_timestamp()
    ) cost ON true`;
  const { rows } = await q.execute<BusinessCohortRow>(sql`
    WITH ${citedReplies}inbound AS MATERIALIZED (
      SELECT id, conversation_id, sent_at, telegram_message_id, analytics_control_epoch, analytics_same_issue_return,
             lag(sent_at) OVER ordered AS prior,
             lag(analytics_control_epoch) OVER ordered AS prior_epoch
      FROM business_messages
      WHERE tenant_id = ${tenantId}::uuid AND origin = 'INBOUND' AND deleted_at IS NULL
        AND sent_at >= ${earliest} - ${SUPPORT_AI_SESSION_INACTIVITY_SECONDS} * interval '1 second'
        AND sent_at < least(${end}::timestamptz + interval '144 hours', transaction_timestamp())
      WINDOW ordered AS (PARTITION BY conversation_id ORDER BY sent_at, telegram_message_id)
    ), partitions AS (
      SELECT id AS opening_key, conversation_id, sent_at AS opened_at, telegram_message_id AS opening_id, analytics_control_epoch,
             prior IS NULL AS first_observed,
             lead(sent_at) OVER openings AS next_opened,
             lead(telegram_message_id) OVER openings AS next_opening_id,
             lead(analytics_same_issue_return) OVER openings AS next_same_issue_return
      FROM inbound
      WHERE prior IS NULL OR sent_at - prior >= ${SUPPORT_AI_SESSION_INACTIVITY_SECONDS} * interval '1 second'
        OR analytics_control_epoch IS DISTINCT FROM prior_epoch
      WINDOW openings AS (PARTITION BY conversation_id ORDER BY sent_at, telegram_message_id)
    ), classified AS (
    SELECT CASE
      WHEN s.first_observed AND EXISTS (
        SELECT 1 FROM business_messages prior
        WHERE prior.tenant_id = ${tenantId}::uuid AND prior.conversation_id = s.conversation_id
          AND prior.origin = 'INBOUND' AND prior.deleted_at IS NULL
          AND prior.analytics_control_epoch IS NOT DISTINCT FROM s.analytics_control_epoch
          AND (prior.sent_at, prior.telegram_message_id) < (s.opened_at, s.opening_id)
          AND prior.sent_at > s.opened_at - ${SUPPORT_AI_SESSION_INACTIVITY_SECONDS} * interval '1 second'
      ) THEN 'UNCLASSIFIED'
      WHEN ticket_return.id IS NOT NULL THEN 'REOPENED'
      WHEN handoff.handoff_at IS NOT NULL AND
        (reply.accepted_at IS NULL OR reply.answered_by <> 'HUMAN' OR reply.accepted_at <= handoff.handoff_at)
        THEN CASE WHEN transaction_timestamp() - handoff.handoff_at >= interval '24 hours'
          THEN 'UNRESOLVED' ELSE 'NOT_YET_MATURE' END
      WHEN reply.accepted_at IS NULL OR
        ((reply.accepted_at, reply.telegram_id) <= (activity.last_customer, activity.telegram_id)
          AND NOT confirmation.via_text)
        THEN CASE WHEN transaction_timestamp() - activity.last_customer >= interval '24 hours'
          THEN 'UNRESOLVED' ELSE 'NOT_YET_MATURE' END
      WHEN reply.accepted_feedback = 'DOWN' THEN 'UNRESOLVED'
      WHEN confirmation.evidence_at IS NOT NULL AND s.analytics_control_epoch IS NOT NULL
        AND s.next_same_issue_return IS TRUE
        AND s.next_opened > confirmation.evidence_at
        AND s.next_opened <= confirmation.evidence_at + ${observationHours} * interval '1 hour'
        AND handoff.handoff_at IS NULL
        THEN 'REOPENED'
      WHEN confirmation.evidence_at IS NOT NULL AND s.analytics_control_epoch IS NOT NULL
        AND confirmation.evidence_at + ${observationHours} * interval '1 hour'
          <= least(transaction_timestamp(), ${end}::timestamptz + interval '144 hours')
        AND (s.next_opened IS NULL OR s.next_opened > confirmation.evidence_at + ${observationHours} * interval '1 hour')
        AND NOT EXISTS (
          SELECT 1 FROM business_conversation_escalations later
          WHERE later.tenant_id = ${tenantId}::uuid AND later.conversation_id = s.conversation_id
            AND later.created_at >= s.opened_at
            AND later.created_at <= confirmation.evidence_at + ${observationHours} * interval '1 hour'
        )
        AND NOT EXISTS (
          SELECT 1 FROM audit_logs transition
          WHERE transition.tenant_id = ${tenantId}::uuid
            AND transition.entity_type = 'BusinessConversation' AND transition.entity_id = s.conversation_id::text
            AND transition.result = 'SUCCESS'
            AND transition.action IN ('business_chat.takeover', 'business_chat.human_takeover')
            AND transition.occurred_at > confirmation.evidence_at
            AND transition.occurred_at <= confirmation.evidence_at + ${observationHours} * interval '1 hour'
        )
        AND NOT EXISTS (
          SELECT 1 FROM business_conversations c
          JOIN tickets followup ON followup.tenant_id = c.tenant_id AND followup.customer_id = c.customer_id
          WHERE c.tenant_id = ${tenantId}::uuid AND c.id = s.conversation_id
            AND followup.created_at > confirmation.evidence_at
            AND followup.created_at <= confirmation.evidence_at + ${observationHours} * interval '1 hour'
        )
        THEN CASE WHEN reply.answered_by = 'HUMAN' OR reply.any_human THEN 'CONFIRMED_RESOLVED_HUMAN' ELSE 'CONFIRMED_RESOLVED_AI' END
      WHEN confirmation.via_text THEN
        CASE WHEN confirmation.evidence_at + ${observationHours} * interval '1 hour' > transaction_timestamp()
          THEN 'NOT_YET_MATURE' ELSE 'UNCLASSIFIED' END
      WHEN reply.accepted_feedback = 'UP' THEN 'POSITIVE_FEEDBACK_ONLY'
      WHEN transaction_timestamp() - reply.accepted_at < ${observationHours} * interval '1 hour' THEN 'NOT_YET_MATURE'
      WHEN s.analytics_control_epoch IS NOT NULL
        AND reply.answered_by = 'HUMAN' AND handoff.handoff_at IS NULL
        THEN 'HUMAN_RESOLVED'
      WHEN s.analytics_control_epoch IS NOT NULL
        AND reply.answered_by = 'AI' AND handoff.handoff_at IS NULL
        AND reply.accepted_at + ${observationHours} * interval '1 hour'
          <= ${end}::timestamptz + interval '144 hours'
        AND (s.next_opened IS NULL OR s.next_opened > reply.accepted_at + ${observationHours} * interval '1 hour')
        AND NOT EXISTS (
          SELECT 1 FROM business_conversation_escalations later
          WHERE later.tenant_id = ${tenantId}::uuid AND later.conversation_id = s.conversation_id
            AND later.created_at >= s.opened_at
            AND later.created_at <= reply.accepted_at + ${observationHours} * interval '1 hour'
        )
        AND NOT EXISTS (
          SELECT 1 FROM audit_logs transition
          WHERE transition.tenant_id = ${tenantId}::uuid
            AND transition.entity_type = 'BusinessConversation' AND transition.entity_id = s.conversation_id::text
            AND transition.result = 'SUCCESS'
            AND transition.action IN ('business_chat.takeover', 'business_chat.human_takeover')
            AND transition.occurred_at > reply.accepted_at
            AND transition.occurred_at <= reply.accepted_at + ${observationHours} * interval '1 hour'
        )
        AND NOT EXISTS (
          SELECT 1 FROM business_conversations c
          JOIN tickets followup ON followup.tenant_id = c.tenant_id AND followup.customer_id = c.customer_id
          WHERE c.tenant_id = ${tenantId}::uuid AND c.id = s.conversation_id
            AND followup.created_at > reply.accepted_at
            AND followup.created_at <= reply.accepted_at + ${observationHours} * interval '1 hour'
        )
        THEN 'INFERRED_RESOLVED'
      ELSE 'UNCLASSIFIED'
    END AS outcome${metrics}
    FROM partitions s
    CROSS JOIN LATERAL (
      SELECT least(s.next_opened, ${end}::timestamptz + interval '144 hours', transaction_timestamp()) AS until
    ) cutoff
    CROSS JOIN LATERAL (
      SELECT m.sent_at AS last_customer, m.telegram_message_id AS telegram_id,
             coalesce(m.analytics_text_confirmation, false) AS confirms_resolution
      FROM business_messages m
      WHERE m.tenant_id = ${tenantId}::uuid AND m.conversation_id = s.conversation_id
        AND m.origin = 'INBOUND' AND m.deleted_at IS NULL
        AND (m.sent_at, m.telegram_message_id) >= (s.opened_at, s.opening_id)
        AND m.sent_at < least(${end}::timestamptz + interval '144 hours', transaction_timestamp())
        AND (s.next_opened IS NULL OR (m.sent_at, m.telegram_message_id) < (s.next_opened, s.next_opening_id))
      ORDER BY m.sent_at DESC, m.telegram_message_id DESC LIMIT 1
    ) activity
    LEFT JOIN LATERAL (
      SELECT max(e.created_at) AS handoff_at FROM business_conversation_escalations e
      WHERE e.tenant_id = ${tenantId}::uuid AND e.conversation_id = s.conversation_id
        AND e.created_at >= s.opened_at AND e.created_at < cutoff.until
        -- A handoff is persisted against the epoch it enters, including a terminal
        -- handoff that has not yet been followed by another inbound opening.
        AND (s.analytics_control_epoch IS NULL OR e.control_epoch = s.analytics_control_epoch
          OR e.control_epoch::bigint = s.analytics_control_epoch::bigint + 1)
    ) handoff ON true
    LEFT JOIN LATERAL (
      SELECT candidate.accepted_at, candidate.accepted_feedback, candidate.answered_by, candidate.telegram_id,
             candidate.feedback_at,
             candidate.technical_reply,
             bool_or(candidate.answered_by = 'AI') OVER () AS any_ai,
             bool_or(candidate.answered_by = 'HUMAN') OVER () AS any_human
      FROM (
        SELECT o.resolved_at AS accepted_at, o.telegram_message_id AS telegram_id,
               CASE WHEN o.origin = 'AUTO' AND
                 o.buttons @> jsonb_build_array(jsonb_build_array(jsonb_build_object('callbackData', ${`sai:${SUPPORT_AI_CALLBACK_ACTIONS.yes}:`} || o.id::text))) AND
                 o.buttons @> jsonb_build_array(jsonb_build_array(jsonb_build_object('callbackData', ${`sai:${SUPPORT_AI_CALLBACK_ACTIONS.no}:`} || o.id::text)))
               THEN o.feedback END AS accepted_feedback,
               o.feedback_at,
               (o.origin = 'AUTO' AND EXISTS (
                 SELECT 1 FROM support_ai_jobs technical
                 WHERE technical.tenant_id = o.tenant_id AND technical.conversation_id = o.conversation_id
                   AND technical.sent_outbound_id = o.id AND technical.control_epoch = o.control_epoch
                   AND technical.topic IN ('CONNECTION_TROUBLESHOOTING', 'APP_SETUP', 'KNOWN_ERROR')
               )) AS technical_reply,
               CASE WHEN o.origin = 'AUTO' THEN 'AI' ELSE 'HUMAN' END AS answered_by
        FROM business_outbound_messages o
        WHERE o.tenant_id = ${tenantId}::uuid AND o.conversation_id = s.conversation_id
          AND o.state = 'DELIVERED' AND o.telegram_message_id IS NOT NULL
          AND o.origin IN ('OPERATOR', 'ASSIST', 'AUTO')
          AND (s.analytics_control_epoch IS NULL OR o.control_epoch = s.analytics_control_epoch)
          AND o.resolved_at >= s.opened_at AND o.resolved_at < cutoff.until
          AND (o.origin <> 'AUTO' OR EXISTS (
            SELECT 1 FROM support_ai_jobs j
            JOIN business_messages trigger ON trigger.tenant_id = j.tenant_id
              AND trigger.conversation_id = j.conversation_id AND trigger.origin = 'INBOUND'
              AND trigger.telegram_message_id = j.trigger_telegram_message_id
              AND trigger.content_version = j.trigger_content_version AND trigger.deleted_at IS NULL
            WHERE j.tenant_id = o.tenant_id AND j.conversation_id = o.conversation_id
              AND j.sent_outbound_id = o.id AND j.control_epoch = o.control_epoch
              AND j.kind = 'AUTO_DECISION' AND j.state = 'SENT' AND j.outcome IN ('sent', 'sent_payment_delivered')
              AND trigger.sent_at >= s.opened_at AND trigger.sent_at < o.resolved_at
          ))
        UNION ALL
        SELECT m.sent_at, m.telegram_message_id, NULL::text, NULL::timestamptz, false, 'HUMAN'
        FROM business_messages m
        WHERE m.tenant_id = ${tenantId}::uuid AND m.conversation_id = s.conversation_id
          AND m.origin = 'HUMAN' AND m.deleted_at IS NULL
          AND (s.analytics_control_epoch IS NULL OR m.analytics_control_epoch = s.analytics_control_epoch)
          AND m.sent_at >= s.opened_at AND m.sent_at < cutoff.until
      ) candidate
      ORDER BY candidate.accepted_at DESC, candidate.telegram_id DESC LIMIT 1
    ) reply ON true
    CROSS JOIN LATERAL (
      SELECT coalesce(activity.confirms_resolution AND reply.technical_reply
                      AND activity.last_customer > reply.accepted_at
                      AND activity.last_customer < cutoff.until
        AND NOT EXISTS (
          SELECT 1 FROM business_messages intervening
          WHERE intervening.tenant_id = ${tenantId}::uuid
            AND intervening.conversation_id = s.conversation_id AND intervening.origin = 'INBOUND'
            AND (intervening.sent_at, intervening.telegram_message_id) > (reply.accepted_at, reply.telegram_id)
            AND (intervening.sent_at, intervening.telegram_message_id) < (activity.last_customer, activity.telegram_id)
        ), false) AS via_text
    ) textual
    CROSS JOIN LATERAL (
      SELECT textual.via_text,
             CASE WHEN textual.via_text THEN activity.last_customer
               WHEN reply.accepted_feedback = 'UP' AND reply.feedback_at >= reply.accepted_at
                 AND reply.feedback_at < cutoff.until THEN reply.feedback_at
             END AS evidence_at
    ) confirmation
    LEFT JOIN LATERAL (
      -- A freshly created Ticket must continue this Business handoff. A generic later Ticket
      -- by the same person or an opportunistically linked active Ticket has no issue proof.
      SELECT t.id FROM business_conversation_escalations e
      JOIN business_conversations c ON c.tenant_id = e.tenant_id AND c.id = e.conversation_id
      JOIN customers customer ON customer.tenant_id = c.tenant_id AND customer.id = c.customer_id
        AND customer.telegram_user_id = c.peer_telegram_user_id
      JOIN tickets t ON t.tenant_id = e.tenant_id AND t.id = e.ticket_id
        AND t.customer_id = c.customer_id AND t.bot_instance_id = c.bot_instance_id
        AND t.origin = 'BUSINESS_CHAT' AND t.created_at = e.created_at
        AND t.opening_key = 'business-conversation:' || c.id::text || ':escalation:' || e.control_epoch::text
      CROSS JOIN LATERAL (
        SELECT m.seq, m.created_at, m.intent_rule, m.evidence_open FROM ticket_messages m
        WHERE m.tenant_id = t.tenant_id AND m.ticket_id = t.id AND m.sender_type = 'CUSTOMER'
        ORDER BY m.seq LIMIT 1
      ) first_reply
      WHERE e.tenant_id = ${tenantId}::uuid AND e.conversation_id = s.conversation_id
        AND e.control_epoch::bigint = s.analytics_control_epoch::bigint + 1
        AND e.ticket_outcome = 'CREATED' AND e.reason = 'HUMAN_REQUESTED'
        AND e.created_at = handoff.handoff_at AND e.created_at > confirmation.evidence_at
        AND activity.last_customer <= confirmation.evidence_at
        AND reply.accepted_feedback IS DISTINCT FROM 'DOWN'
        AND first_reply.created_at >= e.created_at
        AND first_reply.created_at <= least(transaction_timestamp(), confirmation.evidence_at +
          ${observationHours} * interval '1 hour')
        AND first_reply.intent_rule = ${SAME_ISSUE_RETURN_RULE}
        AND cardinality(first_reply.evidence_open) = 0
        AND NOT EXISTS (
          SELECT 1 FROM ticket_messages intervening
          WHERE intervening.tenant_id = t.tenant_id AND intervening.ticket_id = t.id
            AND intervening.sender_type IN ('ADMIN', 'AI') AND intervening.seq < first_reply.seq
        )
        AND NOT EXISTS (
          SELECT 1 FROM business_messages intervening
          WHERE intervening.tenant_id = e.tenant_id AND intervening.conversation_id = e.conversation_id
            AND intervening.origin IN ('INBOUND', 'HUMAN', 'OTHER_BOT')
            AND intervening.sent_at > confirmation.evidence_at
            AND intervening.sent_at <= first_reply.created_at
        )
        AND NOT EXISTS (
          SELECT 1 FROM business_outbound_messages intervening
          WHERE intervening.tenant_id = e.tenant_id AND intervening.conversation_id = e.conversation_id
            AND intervening.origin IN ('OPERATOR', 'ASSIST', 'AUTO') AND intervening.state = 'DELIVERED'
            AND intervening.resolved_at > confirmation.evidence_at
            AND intervening.resolved_at <= first_reply.created_at
        )
    ) ticket_return ON true
    ${costs}
    WHERE ${membership}
    )
    ${
      collect === undefined
        ? sql`SELECT outcome, count(*)::int AS count FROM classified GROUP BY outcome`
        : sql`
          SELECT *, 1::int AS count,
            CASE WHEN lag(outcome) OVER session_order = 'REOPENED'
              AND lag(reopened_ticket_id) OVER session_order IS NULL
              THEN lag(session_key) OVER session_order END AS reopened_from
          FROM classified
          WINDOW session_order AS (PARTITION BY conversation_id ORDER BY opened_at, opening_id)`
    }
  `);
  const counts = new Map<SupportTicketOutcomeClass, number>();
  for (const { outcome, count } of rows) counts.set(outcome, (counts.get(outcome) ?? 0) + count);
  if (collect !== undefined) {
    for (let i = 0; i < rows.length; i += 250) {
      await collect(
        rows.slice(i, i + 250).map((row) => ({
          channel: 'BUSINESS',
          sessionKey: row.session_key,
          openedAt: new Date(row.opened_at),
          endedAt: row.ended_at === null ? null : new Date(row.ended_at),
          outcome: row.outcome,
          aiInvolved: row.ai,
          humanInvolved: row.human,
          recordedCalls: row.recorded_calls,
          pricedCalls: row.priced_calls,
          pricedCostMicros: BigInt(row.priced_cost),
          reopenedFrom: row.reopened_from,
          ...(row.outcome !== 'REOPENED' || row.reopened_ticket_id === null
            ? {}
            : { reopenedTicketId: row.reopened_ticket_id }),
        })),
      );
    }
  }
  return {
    eligible: rows.reduce((total, row) => total + row.count, 0),
    asOf: new Date(snapshot.as_of).toISOString(),
    observationHours,
    counts: SUPPORT_TICKET_OUTCOME_CLASSES.map((outcome) => ({
      outcome,
      count: counts.get(outcome) ?? 0,
    })),
  };
}
