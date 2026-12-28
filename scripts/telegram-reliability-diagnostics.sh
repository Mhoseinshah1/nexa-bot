#!/usr/bin/env bash
# Owner-run, read-only diagnostic. The output contains aggregate counts and timings.
set -euo pipefail

sudo docker compose \
  --env-file "${NEXA_CONFIG_DIR:-/etc/nexa}/deploy.env" \
  -f "${NEXA_DEPLOY_DIR:-/opt/nexa/deploy}/compose.yml" \
  exec -T postgres sh -c 'exec psql -X -v ON_ERROR_STOP=1 -P pager=off -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<'SQL'
BEGIN READ ONLY;
SET LOCAL statement_timeout = '15s';
SET LOCAL lock_timeout = '2s';

\echo 'Latest outage conditions and confirmed recovery intervals (seconds since last observed failure)'
WITH pairs(failure, recovery) AS (
  VALUES ('channels.membership_unavailable', 'channels.membership_recovered'),
         ('telegram.customer_send_failed', 'telegram.customer_send_ok')
), observed AS (
  SELECT f.code, f.resolved_at, f.last_seen_at,
         r.id IS NOT NULL AND r.last_seen_at >= f.resolved_at
           AND f.resolved_at >= f.last_seen_at AS linked_resolution
    FROM operational_events f
    JOIN pairs p ON p.failure = f.code
    LEFT JOIN operational_events r ON r.tenant_id = f.tenant_id
         AND r.dedupe_scope = f.dedupe_scope AND r.id = f.resolved_by_event_id
         AND r.code = p.recovery AND r.recovers_code = f.code
   WHERE f.last_seen_at >= statement_timestamp() - interval '7 days'
)
SELECT code, count(*) AS recent_conditions,
       count(*) FILTER (WHERE resolved_at IS NULL) AS open_conditions,
       count(*) FILTER (WHERE linked_resolution) AS linked_resolutions,
       percentile_cont(0.50) WITHIN GROUP (
         ORDER BY extract(epoch FROM resolved_at - last_seen_at))
         FILTER (WHERE linked_resolution) AS p50_seconds,
       percentile_cont(0.90) WITHIN GROUP (
         ORDER BY extract(epoch FROM resolved_at - last_seen_at))
         FILTER (WHERE linked_resolution) AS p90_seconds
  FROM observed GROUP BY code ORDER BY code;

\echo 'Current customer notification rows and distinct recipients per tenant ordinal'
WITH numbered AS (
  SELECT id, row_number() OVER (ORDER BY kind, id) AS tenant FROM tenants
)
SELECT t.tenant, n.state, count(*) AS notifications,
       count(DISTINCT n.customer_id) AS distinct_customers,
       count(*) FILTER (WHERE n.state = 'PENDING'
         AND coalesce(n.next_attempt_at, n.created_at) < statement_timestamp() - interval '5 minutes') AS overdue,
       count(*) FILTER (WHERE n.state = 'PENDING' AND c.status = 'BLOCKED'
         AND coalesce(n.next_attempt_at, n.created_at) < statement_timestamp() - interval '5 minutes') AS overdue_blocked
  FROM customer_notifications n
  JOIN numbered t ON t.id = n.tenant_id
  JOIN customers c ON c.tenant_id = n.tenant_id AND c.id = n.customer_id
 GROUP BY t.tenant, n.state ORDER BY t.tenant, n.state;

\echo 'Unresolved or failed notifications by kind and current disposition (no recipient identifiers)'
WITH numbered AS (
  SELECT id, row_number() OVER (ORDER BY kind, id) AS tenant FROM tenants
), queue AS (
  SELECT t.tenant, n.kind, n.state, n.customer_id, n.attempts, n.created_at,
         CASE WHEN n.state = 'UNCONFIRMED' THEN 'review_only'
              WHEN n.state = 'FAILED' THEN 'terminal'
              WHEN n.send_started_at IS NOT NULL AND n.next_attempt_at <= statement_timestamp() THEN 'expired_send_lease'
              WHEN n.send_started_at IS NOT NULL THEN 'sending'
              WHEN c.status = 'BLOCKED' THEN 'blocked'
              WHEN n.next_attempt_at > statement_timestamp() THEN 'scheduled_or_leased'
              WHEN coalesce(n.next_attempt_at,n.created_at) < statement_timestamp() - interval '5 minutes' THEN 'overdue_ready'
              ELSE 'ready' END AS disposition
  FROM customer_notifications n
  JOIN numbered t ON t.id = n.tenant_id
  JOIN customers c ON c.tenant_id = n.tenant_id AND c.id = n.customer_id
 WHERE n.state IN ('PENDING','FAILED','UNCONFIRMED')
)
SELECT tenant, kind, state, disposition, count(*) AS notifications,
       count(DISTINCT customer_id) AS recipients, min(created_at) AS oldest, max(attempts) AS max_attempts
  FROM queue GROUP BY tenant, kind, state, disposition ORDER BY tenant, kind, state, disposition;

\echo 'Scheduled deletion cycles by required warning evidence (a missing warning is not delivery)'
SELECT coalesce(n.state, 'MISSING') AS warning_state, count(*) AS cycles,
       count(*) FILTER (WHERE r.delete_after <= statement_timestamp()) AS past_deadline
  FROM service_auto_delete_runs r
  LEFT JOIN customer_notifications n ON n.tenant_id = r.tenant_id AND n.subject_id = r.id
       AND n.customer_id = r.customer_id AND n.kind = 'SERVICE_AUTO_DELETE_WARNING'
 WHERE r.state = 'SCHEDULED'
 GROUP BY n.state ORDER BY n.state;

\echo 'Incident counts and latest sampled network observations (no raw contexts or Telegram messages)'
SELECT code, sum(occurrence_count) AS recorded_occurrences,
       min(first_seen_at) AS first_observed, max(last_seen_at) AS last_observed,
       count(*) FILTER (WHERE context #>> '{transportObservation,aborted}' = 'true'
         OR context->'transportObservations' @> '[{"aborted":true}]') AS sampled_timeouts,
       count(*) FILTER (WHERE context #> '{transportObservation,networkCodes}' @> '["ECONNRESET"]'
         OR context->'transportObservations' @> '[{"networkCodes":["ECONNRESET"]}]') AS sampled_resets,
       max(CASE WHEN context #>> '{transportObservation,durationMs}' ~ '^[0-9]{1,9}$'
                THEN (context #>> '{transportObservation,durationMs}')::int END) AS max_sampled_send_ms
  FROM operational_events
 WHERE code IN ('channels.membership_unavailable','channels.membership_customer_unresolved',
                'telegram.customer_send_failed')
   AND last_seen_at >= statement_timestamp() - interval '7 days'
 GROUP BY code ORDER BY code;

\echo 'Operations delivery attempts in the past seven days by UTC hour'
SELECT date_trunc('hour', started_at AT TIME ZONE 'UTC') AS utc_hour,
       count(*) AS attempts,
       count(*) FILTER (WHERE error_code = 'telegram.rate_limited') AS rate_limited,
       count(*) FILTER (WHERE error_code = 'telegram.unreachable') AS unreachable,
       count(*) FILTER (WHERE error_code = 'telegram.unreadable_response') AS unreadable,
       max(retry_after_ms) AS max_retry_after_ms
  FROM notification_delivery_attempts
 WHERE started_at >= statement_timestamp() - interval '7 days'
 GROUP BY utc_hour ORDER BY utc_hour;

\echo 'Optional PostgreSQL query statistics, without SQL text'
SELECT to_regclass('pg_stat_statements') IS NOT NULL
       AND 'pg_stat_statements' = ANY(regexp_split_to_array(
         coalesce(current_setting('shared_preload_libraries', true), ''), '\s*,\s*'
       )) AS query_stats_available
\gset
\if :query_stats_available
SELECT queryid, calls, round(total_exec_time::numeric, 2) AS total_ms,
       round(mean_exec_time::numeric, 2) AS mean_ms, rows, shared_blks_read
  FROM pg_stat_statements WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
 ORDER BY total_exec_time DESC LIMIT 15;
\else
\echo 'pg_stat_statements is unavailable. Current cumulative relation counters follow.'
SELECT relname, seq_scan, seq_tup_read, idx_scan, n_live_tup
  FROM pg_stat_user_tables ORDER BY seq_tup_read DESC NULLS LAST LIMIT 15;
\endif

COMMIT;
SQL
