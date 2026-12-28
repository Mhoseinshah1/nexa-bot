-- Read-only dashboard evidence. Supply the actual effective UTC bounds from
-- the reporting response. Run on a read-only replica or authorized snapshot.
-- Do not run against production unless the operator has authorized that read.
\set ON_ERROR_STOP on
BEGIN TRANSACTION READ ONLY;
SET LOCAL statement_timeout = '5s';
SET LOCAL lock_timeout = '500ms';
SET LOCAL idle_in_transaction_session_timeout = '10s';

WITH params AS (
  SELECT :'tenant_id'::uuid AS tenant_id,
         :'current_start'::timestamptz AS current_start,
         :'current_cut'::timestamptz AS current_cut,
         :'previous_start'::timestamptz AS previous_start,
         :'previous_cut'::timestamptz AS previous_cut
), windows AS (
  SELECT p.tenant_id, v.side, v.lo, v.hi
    FROM params p
   CROSS JOIN LATERAL (VALUES
     ('current', p.current_start, p.current_cut),
     ('previous', p.previous_start, p.previous_cut)
   ) AS v(side, lo, hi)
   WHERE v.hi >= v.lo AND v.hi - v.lo <= interval '32 days'
), native_orders AS (
  SELECT w.side, o.currency, count(*) AS sales,
         count(*) FILTER (WHERE o.purpose = 'RENEW') AS renewals,
         coalesce(sum(o.total_amount), 0) AS booked_minor,
         min(o.settled_at) AS first_fact_at, max(o.settled_at) AS last_fact_at
    FROM windows w
    JOIN orders o ON o.tenant_id = w.tenant_id AND o.settled_at >= w.lo AND o.settled_at < w.hi
   WHERE o.business_domain = 'VPN' AND o.state = 'PAID' AND o.origin = 'STANDARD'
     AND o.purpose IN ('NEW_SERVICE', 'CUSTOM_SERVICE', 'RENEW', 'ADD_TRAFFIC', 'ADD_TIME',
                       'ADD_TRAFFIC_TIME', 'ADD_DEVICES', 'CHANGE_LOCATION')
   GROUP BY w.side, o.currency
), customers_by_source AS (
  SELECT w.side, c.source, count(*) AS total,
         min(c.created_at) AS first_fact_at, max(c.created_at) AS last_fact_at
    FROM windows w
    JOIN customers c ON c.tenant_id = w.tenant_id AND c.created_at >= w.lo AND c.created_at < w.hi
   GROUP BY w.side, c.source
), failures_by_state AS (
  SELECT w.side, p.state, count(*) AS total,
         min(p.resolved_at) AS first_fact_at, max(p.resolved_at) AS last_fact_at
    FROM windows w
    JOIN payments p ON p.tenant_id = w.tenant_id AND p.resolved_at >= w.lo AND p.resolved_at < w.hi
   WHERE p.business_domain = 'VPN' AND p.state IN ('FAILED', 'CANCELLED', 'EXPIRED')
     AND p.source <> 'MIRZA'
   GROUP BY w.side, p.state
), coverage AS (
  SELECT t.created_at AS tenant_created_at,
         (SELECT min(r.finished_at) FROM legacy_import_runs r
           WHERE r.tenant_id = t.id AND r.mode = 'APPLY'
             AND r.status = 'COMPLETED' AND r.rows_imported > 0) AS first_legacy_apply_finished_at,
         EXISTS (SELECT 1 FROM legacy_invoice_archive a WHERE a.tenant_id = t.id) AS has_invoice_archive,
         EXISTS (SELECT 1 FROM legacy_history_records h WHERE h.tenant_id = t.id) AS has_packaged_archive
    FROM tenants t JOIN params p ON t.id = p.tenant_id
)
SELECT jsonb_build_object(
  'windows', coalesce((SELECT jsonb_agg(jsonb_build_object('side', side, 'start', lo, 'effective_end', hi)
                                               ORDER BY side) FROM windows), '[]'::jsonb),
  'vpn_paid_standard_orders_by_currency', coalesce((SELECT jsonb_agg(o ORDER BY o.side, o.currency) FROM native_orders o), '[]'::jsonb),
  'customers_by_source', coalesce((SELECT jsonb_agg(c ORDER BY c.side, c.source) FROM customers_by_source c), '[]'::jsonb),
  'payment_resolutions_by_terminal_state', coalesce((SELECT jsonb_agg(f ORDER BY f.side, f.state) FROM failures_by_state f), '[]'::jsonb),
  'coverage', (SELECT to_jsonb(coverage) FROM coverage)
) AS dashboard_evidence;
ROLLBACK;
