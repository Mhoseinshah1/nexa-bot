#!/usr/bin/env bash
# Owner-only dry run. No provider traffic, customer identities, links or writes.
set -euo pipefail

sudo docker compose \
  --env-file "${NEXA_CONFIG_DIR:-/etc/nexa}/deploy.env" \
  -f "${NEXA_DEPLOY_DIR:-/opt/nexa/deploy}/compose.yml" \
  exec -T postgres sh -c 'exec psql -X -v ON_ERROR_STOP=1 -P pager=off -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<'SQL'
BEGIN READ ONLY;
SET LOCAL statement_timeout = '15s';
SET LOCAL lock_timeout = '2s';

-- A review list, not a financial decision. Only a fresh GET can establish the reason.
WITH candidates AS (
  SELECT p.tenant_id, i.payment_lane, coalesce(p.code, p.reference) AS tracking_code,
         p.state, i.provider_status, i.last_successful_inquiry_at, i.last_webhook_at,
         i.last_inquiry_error_code IS NOT NULL AS inquiry_failed,
         i.tonpays_v2_refund_url IS NOT NULL AS has_refund_link,
         CASE
           WHEN i.late_completion_observed_at IS NOT NULL OR i.provider_paid IS TRUE
             OR i.provider_status = 'approved' THEN 'REVIEW_EVIDENCE'
           WHEN i.creation_state = 'CREATE_UNKNOWN' THEN 'LOOKUP_BY_ORDER'
           WHEN i.reconcile_inquiry_requested_at IS NOT NULL THEN 'ALREADY_REQUESTED'
           WHEN i.inquiry_not_before > statement_timestamp() THEN 'WAIT_BACKOFF'
           WHEN i.creation_state = 'CREATED' AND i.provider_invoice_id IS NOT NULL
             THEN 'REQUEST_INQUIRY'
           ELSE 'REVIEW_EVIDENCE'
         END AS next_step
    FROM payments p
    JOIN gateway_invoices i ON i.tenant_id=p.tenant_id AND i.payment_id=p.id
   WHERE p.gateway_provider='TONPAYS_V2' AND i.provider='TONPAYS_V2'
     AND p.state IN ('UNKNOWN','PENDING','EXPIRED') AND i.outcome IS NULL
     AND (p.state <> 'PENDING' OR p.expires_at <= statement_timestamp()
          OR i.provider_status IN ('need_action_less','rejected'))
)
SELECT *, count(*) OVER () AS total_candidates FROM candidates
 ORDER BY tenant_id, payment_lane, tracking_code LIMIT 200;
COMMIT;
SQL
