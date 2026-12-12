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

type BusinessCohortRow = {
  readonly outcome: SupportTicketOutcomeClass;
  readonly count: number;
  readonly session_key: string;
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
      CASE WHEN greatest(activity.last_customer, reply.accepted_at) +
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
          (j.kind = 'AUTO_DECISION' AND source.sent_at >= s.opened_at AND source.sent_at < cutoff.until)
          OR (j.kind = 'ASSIST_DRAFT' AND j.created_at >= s.opened_at AND j.created_at < cutoff.until)
        )
        AND r.created_at >= j.created_at AND r.created_at <= transaction_timestamp()
    ) cost ON true`;
  const { rows } = await q.execute<BusinessCohortRow>(sql`
    WITH ${citedReplies}inbound AS MATERIALIZED (
      SELECT id, conversation_id, sent_at, telegram_message_id,
             lag(sent_at) OVER (PARTITION BY conversation_id ORDER BY sent_at, telegram_message_id) AS prior
      FROM business_messages
      WHERE tenant_id = ${tenantId}::uuid AND origin = 'INBOUND' AND deleted_at IS NULL
        AND sent_at >= ${earliest} - ${SUPPORT_AI_SESSION_INACTIVITY_SECONDS} * interval '1 second'
        AND sent_at < least(${end}::timestamptz + interval '144 hours', transaction_timestamp())
    ), partitions AS (
      SELECT id AS opening_key, conversation_id, sent_at AS opened_at, telegram_message_id AS opening_id,
             prior IS NULL AS first_observed,
             lead(sent_at) OVER (PARTITION BY conversation_id ORDER BY sent_at, telegram_message_id) AS next_opened
      FROM inbound
      WHERE prior IS NULL OR sent_at - prior >= ${SUPPORT_AI_SESSION_INACTIVITY_SECONDS} * interval '1 second'
    ), classified AS (
    SELECT CASE
      WHEN s.first_observed AND EXISTS (
        SELECT 1 FROM business_messages prior
        WHERE prior.tenant_id = ${tenantId}::uuid AND prior.conversation_id = s.conversation_id
          AND prior.origin = 'INBOUND' AND prior.deleted_at IS NULL
          AND (prior.sent_at, prior.telegram_message_id) < (s.opened_at, s.opening_id)
          AND prior.sent_at > s.opened_at - ${SUPPORT_AI_SESSION_INACTIVITY_SECONDS} * interval '1 second'
      ) THEN 'UNCLASSIFIED'
      WHEN handoff.handoff_at IS NOT NULL AND
        (reply.accepted_at IS NULL OR reply.answered_by <> 'HUMAN' OR reply.accepted_at <= handoff.handoff_at)
        THEN CASE WHEN transaction_timestamp() - handoff.handoff_at >= interval '24 hours'
          THEN 'UNRESOLVED' ELSE 'NOT_YET_MATURE' END
      WHEN reply.accepted_at IS NULL OR
        (reply.accepted_at, reply.telegram_id) <= (activity.last_customer, activity.telegram_id)
        THEN CASE WHEN transaction_timestamp() - activity.last_customer >= interval '24 hours'
          THEN 'UNRESOLVED' ELSE 'NOT_YET_MATURE' END
      WHEN reply.accepted_feedback = 'DOWN' THEN 'UNRESOLVED'
      WHEN reply.accepted_feedback = 'UP' THEN 'POSITIVE_FEEDBACK_ONLY'
      WHEN transaction_timestamp() - reply.accepted_at < ${observationHours} * interval '1 hour' THEN 'NOT_YET_MATURE'
      ELSE 'UNCLASSIFIED'
    END AS outcome${metrics}
    FROM partitions s
    CROSS JOIN LATERAL (
      SELECT least(s.next_opened, ${end}::timestamptz + interval '144 hours', transaction_timestamp()) AS until
    ) cutoff
    CROSS JOIN LATERAL (
      SELECT m.sent_at AS last_customer, m.telegram_message_id AS telegram_id FROM business_messages m
      WHERE m.tenant_id = ${tenantId}::uuid AND m.conversation_id = s.conversation_id
        AND m.origin = 'INBOUND' AND m.deleted_at IS NULL AND m.sent_at >= s.opened_at
        AND m.sent_at < cutoff.until
      ORDER BY m.sent_at DESC, m.telegram_message_id DESC LIMIT 1
    ) activity
    LEFT JOIN LATERAL (
      SELECT max(e.created_at) AS handoff_at FROM business_conversation_escalations e
      WHERE e.tenant_id = ${tenantId}::uuid AND e.conversation_id = s.conversation_id
        AND e.created_at >= s.opened_at AND e.created_at < cutoff.until
    ) handoff ON true
    LEFT JOIN LATERAL (
      SELECT candidate.accepted_at, candidate.accepted_feedback, candidate.answered_by, candidate.telegram_id,
             bool_or(candidate.answered_by = 'AI') OVER () AS any_ai,
             bool_or(candidate.answered_by = 'HUMAN') OVER () AS any_human
      FROM (
        SELECT o.resolved_at AS accepted_at, o.telegram_message_id AS telegram_id,
               CASE WHEN o.origin = 'AUTO' AND
                 o.buttons @> jsonb_build_array(jsonb_build_array(jsonb_build_object('callbackData', ${`sai:${SUPPORT_AI_CALLBACK_ACTIONS.yes}:`} || o.id::text))) AND
                 o.buttons @> jsonb_build_array(jsonb_build_array(jsonb_build_object('callbackData', ${`sai:${SUPPORT_AI_CALLBACK_ACTIONS.no}:`} || o.id::text)))
               THEN o.feedback END AS accepted_feedback,
               CASE WHEN o.origin = 'AUTO' THEN 'AI' ELSE 'HUMAN' END AS answered_by
        FROM business_outbound_messages o
        WHERE o.tenant_id = ${tenantId}::uuid AND o.conversation_id = s.conversation_id
          AND o.state = 'DELIVERED' AND o.telegram_message_id IS NOT NULL
          AND o.origin IN ('OPERATOR', 'ASSIST', 'AUTO')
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
        SELECT m.sent_at, m.telegram_message_id, NULL::text, 'HUMAN'
        FROM business_messages m
        WHERE m.tenant_id = ${tenantId}::uuid AND m.conversation_id = s.conversation_id
          AND m.origin = 'HUMAN' AND m.deleted_at IS NULL
          AND m.sent_at >= s.opened_at AND m.sent_at < cutoff.until
      ) candidate
      ORDER BY candidate.accepted_at DESC, candidate.telegram_id DESC LIMIT 1
    ) reply ON true
    ${costs}
    WHERE ${membership}
    )
    ${
      collect === undefined
        ? sql`SELECT outcome, count(*)::int AS count FROM classified GROUP BY outcome`
        : sql`SELECT *, 1::int AS count FROM classified`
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
          reopenedFrom: null,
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
