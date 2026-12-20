-- Fail immediately if a concurrent transaction holds a conflicting lock.
SELECT set_config('nexa.pr7_charge_time_prior_statement_timeout', current_setting('statement_timeout'), true);
SELECT set_config('statement_timeout', LEAST(COALESCE(NULLIF(setting::integer, 0), 1500), 1500)::text, true)
FROM pg_catalog.pg_settings WHERE name = 'statement_timeout';
DO $pr7_charge_time$
BEGIN
  LOCK TABLE public.gateway_invoices IN ACCESS EXCLUSIVE MODE NOWAIT;
ALTER TABLE "gateway_invoices" ADD COLUMN "provider_charge_at" timestamp with time zone;
END $pr7_charge_time$;
SELECT set_config('statement_timeout', current_setting('nexa.pr7_charge_time_prior_statement_timeout'), true);
