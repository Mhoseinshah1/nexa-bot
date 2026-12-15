#!/usr/bin/env bash
# Owner-run sample of stored Support AI usage. The script makes no provider calls.
set -euo pipefail

sudo docker compose \
  --env-file "${NEXA_CONFIG_DIR:-/etc/nexa}/deploy.env" \
  -f "${NEXA_DEPLOY_DIR:-/opt/nexa/deploy}/compose.yml" \
  exec -T postgres sh -c 'exec psql -X -v ON_ERROR_STOP=1 -P pager=off -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<'SQL'
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '10s';
SET LOCAL lock_timeout = '2s';
SET LOCAL TIME ZONE 'UTC';

SELECT current_timestamp - interval '7 days' AS window_start, current_timestamp AS window_end;

WITH recent AS (
  SELECT r.*, count(*) OVER (PARTITION BY t.id) AS sampled_for_tenant
    FROM tenants t
   CROSS JOIN LATERAL (
     SELECT provider, operation, outcome, latency_ms, input_tokens, output_tokens,
            cached_input_tokens, cache_write_tokens, cache_accounting, usage_source, est_cost_micros
       FROM support_ai_runs
      WHERE tenant_id = t.id AND created_at >= current_timestamp - interval '7 days'
        AND created_at < current_timestamp AND unbilled_model_lookup IS NOT TRUE
      ORDER BY created_at DESC
      LIMIT 2000
   ) r
), facts AS (
  SELECT recent.*,
         CASE WHEN input_tokens >= 0 AND cache_accounting = 'INPUT_SUBSET'
                   AND coalesce(cached_input_tokens, 0) <= input_tokens
                   AND coalesce(cache_write_tokens, 0) = 0
                THEN input_tokens::bigint
              WHEN input_tokens >= 0 AND cache_accounting = 'SEPARATE_INPUT'
                THEN input_tokens::bigint + coalesce(cached_input_tokens, 0) + coalesce(cache_write_tokens, 0)
              WHEN input_tokens >= 0 AND cache_accounting IS NULL
                   AND coalesce(cached_input_tokens, 0) = 0 AND coalesce(cache_write_tokens, 0) = 0
                THEN input_tokens::bigint
         END AS total_input_tokens
    FROM recent
)
SELECT provider, operation, coalesce(usage_source, 'UNRECORDED') AS usage,
       count(*) AS attempts, count(*) FILTER (WHERE outcome <> 'OK') AS non_ok_attempts,
       count(total_input_tokens) AS input_samples,
       sum(total_input_tokens) AS total_input_tokens,
       percentile_disc(0.95) WITHIN GROUP (ORDER BY total_input_tokens) AS p95_input_tokens,
       count(cached_input_tokens) FILTER (WHERE total_input_tokens IS NOT NULL) AS cache_read_samples,
       sum(cached_input_tokens) FILTER (WHERE total_input_tokens IS NOT NULL) AS cached_input_tokens,
       sum(cache_write_tokens) FILTER (WHERE total_input_tokens IS NOT NULL) AS cache_write_tokens,
       sum(output_tokens) FILTER (WHERE output_tokens >= 0) AS output_tokens,
       percentile_disc(0.95) WITHIN GROUP (ORDER BY latency_ms) AS p95_latency_ms,
       count(est_cost_micros) AS priced_attempts, sum(est_cost_micros) AS estimated_cost_micros,
       bool_or(sampled_for_tenant = 2000) AS may_be_truncated
  FROM facts GROUP BY provider, operation, usage ORDER BY provider, operation, usage;
COMMIT;
SQL
