#!/usr/bin/env bash
# Owner-run, read-only reconciliation of Nexa's stored records. No provider is called.
set -euo pipefail

sudo docker compose \
  --env-file "${NEXA_CONFIG_DIR:-/etc/nexa}/deploy.env" \
  -f "${NEXA_DEPLOY_DIR:-/opt/nexa/deploy}/compose.yml" \
  exec -T postgres sh -c 'exec psql -X -v ON_ERROR_STOP=1 -P pager=off -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<'SQL'
BEGIN READ ONLY;
SET LOCAL statement_timeout = '15s';
SET LOCAL lock_timeout = '2s';

\echo 'Uncertain invoice creation in the last 30 days, and all open payments'
WITH numbered AS (
  SELECT id, row_number() OVER (ORDER BY kind, id) AS tenant FROM tenants
), facts AS (
  SELECT t.tenant, coalesce(i.provider, p.method) AS route, p.state, p.currency,
         p.amount, coalesce(p.payable_amount, p.amount) AS payable, p.created_at,
         coalesce(i.creation_state = 'CREATE_UNKNOWN', false) AS unknown_creation,
         i.provider_invoice_id IS NOT NULL AS invoice_id_known,
         i.hinted_invoice_id IS NOT NULL AS webhook_hint_present,
         i.next_inquiry_at IS NOT NULL AS inquiry_scheduled
    FROM payments p
    JOIN numbered t ON t.id = p.tenant_id
    LEFT JOIN gateway_invoices i ON i.tenant_id = p.tenant_id AND i.payment_id = p.id
   WHERE p.state IN ('PENDING', 'UNKNOWN')
      OR (i.creation_state = 'CREATE_UNKNOWN' AND
          coalesce(i.creation_sent_at, p.created_at) >= statement_timestamp() - interval '30 days')
)
SELECT tenant, route, state, currency, count(*) AS payments,
       sum(amount) AS principal_minor, sum(payable) AS payable_minor,
       count(*) FILTER (WHERE unknown_creation) AS unknown_creates,
       count(*) FILTER (WHERE unknown_creation AND (invoice_id_known OR webhook_hint_present)) AS unknown_creates_with_inquiry_anchor,
       count(*) FILTER (WHERE inquiry_scheduled) AS inquiry_scheduled,
       round(extract(epoch FROM statement_timestamp() - min(created_at)) / 3600, 1) AS oldest_hours
  FROM facts GROUP BY tenant, route, state, currency ORDER BY tenant, route, state, currency;

\echo 'NOWPayments read authorization review (known invoice and payment-ID availability)'
SELECT p.state, p.currency, count(*) AS affected_payments,
       sum(p.amount) AS principal_minor,
       count(*) FILTER (WHERE i.hinted_payment_id IS NOT NULL) AS has_payment_id_hint,
       count(*) FILTER (WHERE i.next_inquiry_at IS NOT NULL) AS inquiry_scheduled
  FROM gateway_invoices i
  JOIN payments p ON p.tenant_id = i.tenant_id AND p.id = i.payment_id
 WHERE i.provider = 'NOWPAYMENTS' AND i.creation_state = 'CREATED'
   AND i.last_inquiry_error_code IN ('nowpayments.list_refused.401', 'nowpayments.list_refused.403')
 GROUP BY p.state, p.currency ORDER BY p.state, p.currency;

\echo 'TetraPay provider-reported amount bounds in the last 30 days (Toman), with refusal counts'
WITH rejected AS (
  SELECT regexp_match(creation_error_code, '^tetrapay\.AMOUNT_OUT_OF_RANGE:([0-9]{1,18}):([0-9]{1,18})$') AS bounds
    FROM gateway_invoices
   WHERE provider = 'TETRAPAY' AND creation_state = 'CREATE_FAILED'
     AND creation_sent_at >= statement_timestamp() - interval '30 days'
)
SELECT bounds[1]::numeric AS min_toman_reported, bounds[2]::numeric AS max_toman_reported,
       count(*) AS refusals
  FROM rejected WHERE bounds IS NOT NULL
 GROUP BY 1, 2 ORDER BY 1, 2;

\echo 'Provisioning queue and failures by panel type, operation and state'
SELECT panel.provider_type, o.type, o.state, o.failure_kind,
       count(*) AS operation_rows, count(DISTINCT o.service_id) AS distinct_services,
       round(extract(epoch FROM statement_timestamp() - min(o.created_at)) / 3600, 1) AS oldest_hours
  FROM provisioning_operations o
  JOIN panels panel ON panel.tenant_id = o.tenant_id AND panel.id = o.panel_id
 WHERE o.state IN ('PLANNED', 'IN_FLIGHT', 'UNKNOWN')
    OR (o.state IN ('FAILED', 'ABANDONED') AND o.updated_at >= statement_timestamp() - interval '7 days')
 GROUP BY panel.provider_type, o.type, o.state, o.failure_kind
 ORDER BY panel.provider_type, o.type, o.state, o.failure_kind;

COMMIT;
SQL
