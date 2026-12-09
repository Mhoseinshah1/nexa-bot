import { sql } from 'drizzle-orm';
import {
  SUPPORT_AI_SESSION_INACTIVITY_SECONDS,
  SUPPORT_AI_CALLBACK_ACTIONS,
  SUPPORT_TICKET_OUTCOME_CLASSES,
  type SupportAnalyticsResponse,
  type SupportTicketOutcomeClass,
} from '@nexa/contracts';
import type { Executor } from '../../../../infrastructure/persistence/database.js';

const observationHours = 72;
const hour = 3_600_000;

interface BusinessEvidence extends Record<string, unknown> {
  readonly as_of: string;
  readonly opened_at: string;
  readonly last_customer: string | null;
  readonly next_opened: string | null;
  readonly accepted_at: string | null;
  readonly accepted_feedback: string | null;
  readonly answered_by: 'AI' | 'HUMAN' | null;
  readonly handoff_at: string | null;
}

function businessOutcome(row: BusinessEvidence): SupportTicketOutcomeClass {
  const asOf = Date.parse(row.as_of);
  const customer = Date.parse(row.last_customer ?? row.opened_at);
  const reply = row.accepted_at === null ? null : Date.parse(row.accepted_at);
  const laterSession = row.next_opened === null ? null : Date.parse(row.next_opened);
  if (
    row.handoff_at !== null &&
    (reply === null || row.answered_by !== 'HUMAN' || reply <= Date.parse(row.handoff_at))
  )
    return asOf - Date.parse(row.handoff_at) >= 24 * hour ? 'UNRESOLVED' : 'NOT_YET_MATURE';
  if (reply === null || reply <= customer)
    return asOf - customer >= 24 * hour ? 'UNRESOLVED' : 'NOT_YET_MATURE';
  if (row.accepted_feedback === 'DOWN') return 'UNRESOLVED';
  if (row.accepted_feedback === 'UP') return 'POSITIVE_FEEDBACK_ONLY';
  if (asOf - reply < observationHours * hour) return 'NOT_YET_MATURE';
  // A later customer session has no verified same-issue relationship by default.
  if (laterSession !== null && laterSession - reply <= observationHours * hour)
    return 'UNCLASSIFIED';
  return row.answered_by === 'AI' ? 'INFERRED_RESOLVED' : 'UNCLASSIFIED';
}

/** Count only native inbound sessions and accepted replies. No transcript text is selected. */
export async function readBusinessCohort(
  q: Pick<Executor, 'execute'>,
  tenantId: string,
  start: string,
  end: string,
): Promise<NonNullable<SupportAnalyticsResponse['businessOutcomes']>> {
  const snapshot = (
    await q.execute<{ as_of: string }>(sql`SELECT transaction_timestamp()::text AS as_of`)
  ).rows[0];
  if (snapshot === undefined) throw new Error('Business outcome snapshot has no time.');
  const { rows } = await q.execute<BusinessEvidence>(sql`
    WITH inbound AS MATERIALIZED (
      SELECT conversation_id, sent_at, telegram_message_id,
             lag(sent_at) OVER (PARTITION BY conversation_id ORDER BY sent_at, telegram_message_id) AS prior
      FROM business_messages
      WHERE tenant_id = ${tenantId}::uuid AND origin = 'INBOUND' AND deleted_at IS NULL
        AND sent_at >= ${start}::timestamptz - ${SUPPORT_AI_SESSION_INACTIVITY_SECONDS} * interval '1 second'
        AND sent_at < least(${end}::timestamptz + interval '144 hours', transaction_timestamp())
    ), partitions AS (
      SELECT conversation_id, sent_at AS opened_at,
             lead(sent_at) OVER (PARTITION BY conversation_id ORDER BY sent_at, telegram_message_id) AS next_opened
      FROM inbound
      WHERE prior IS NULL OR sent_at - prior >= ${SUPPORT_AI_SESSION_INACTIVITY_SECONDS} * interval '1 second'
    )
    SELECT transaction_timestamp()::text AS as_of, s.opened_at::text, s.next_opened::text,
           activity.last_customer::text, reply.accepted_at::text, reply.accepted_feedback,
           reply.answered_by, handoff.handoff_at::text
    FROM partitions s
    CROSS JOIN LATERAL (
      SELECT max(m.sent_at) AS last_customer FROM business_messages m
      WHERE m.tenant_id = ${tenantId}::uuid AND m.conversation_id = s.conversation_id
        AND m.origin = 'INBOUND' AND m.deleted_at IS NULL AND m.sent_at >= s.opened_at
        AND m.sent_at < coalesce(s.next_opened, least(${end}::timestamptz + interval '144 hours', transaction_timestamp()))
    ) activity
    LEFT JOIN LATERAL (
      SELECT max(e.created_at) AS handoff_at FROM business_conversation_escalations e
      WHERE e.tenant_id = ${tenantId}::uuid AND e.conversation_id = s.conversation_id
        AND e.created_at >= s.opened_at AND e.created_at < coalesce(s.next_opened, transaction_timestamp())
    ) handoff ON true
    LEFT JOIN LATERAL (
      SELECT candidate.accepted_at, candidate.accepted_feedback, candidate.answered_by
      FROM (
        SELECT o.resolved_at AS accepted_at,
               CASE WHEN o.origin = 'AUTO' AND
                 o.buttons @> jsonb_build_array(jsonb_build_array(jsonb_build_object('callbackData', ${`sai:${SUPPORT_AI_CALLBACK_ACTIONS.yes}:`} || o.id::text))) AND
                 o.buttons @> jsonb_build_array(jsonb_build_array(jsonb_build_object('callbackData', ${`sai:${SUPPORT_AI_CALLBACK_ACTIONS.no}:`} || o.id::text)))
               THEN o.feedback END AS accepted_feedback,
               CASE WHEN o.origin = 'AUTO' THEN 'AI' ELSE 'HUMAN' END AS answered_by
        FROM business_outbound_messages o
        WHERE o.tenant_id = ${tenantId}::uuid AND o.conversation_id = s.conversation_id
          AND o.state = 'DELIVERED' AND o.telegram_message_id IS NOT NULL
          AND o.origin IN ('OPERATOR', 'ASSIST', 'AUTO')
          AND o.resolved_at >= s.opened_at AND o.resolved_at < coalesce(s.next_opened, transaction_timestamp())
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
        SELECT m.sent_at, NULL::text, 'HUMAN'
        FROM business_messages m
        WHERE m.tenant_id = ${tenantId}::uuid AND m.conversation_id = s.conversation_id
          AND m.origin = 'HUMAN' AND m.deleted_at IS NULL
          AND m.sent_at >= s.opened_at AND m.sent_at < coalesce(s.next_opened, transaction_timestamp())
      ) candidate
      ORDER BY candidate.accepted_at DESC, candidate.answered_by DESC LIMIT 1
    ) reply ON true
    WHERE s.opened_at >= ${start}::timestamptz AND s.opened_at < ${end}::timestamptz
  `);
  const counts = new Map<SupportTicketOutcomeClass, number>();
  for (const row of rows) {
    const outcome = businessOutcome(row);
    counts.set(outcome, (counts.get(outcome) ?? 0) + 1);
  }
  return {
    eligible: rows.length,
    asOf: new Date(snapshot.as_of).toISOString(),
    observationHours,
    counts: SUPPORT_TICKET_OUTCOME_CLASSES.map((outcome) => ({
      outcome,
      count: counts.get(outcome) ?? 0,
    })),
  };
}
