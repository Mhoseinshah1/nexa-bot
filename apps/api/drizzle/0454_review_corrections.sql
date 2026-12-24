-- Two corrections from the final review, both forward-only and safe to run once.
--
-- 1. `nexa_legacy_name_held_elsewhere` (0446) left out whichever tenant the caller named. The
--    application only ever names its own, but the function runs with its owner's rights, so the
--    database must not take the caller's word: naming another shop's id, and comparing with
--    `nexa_legacy_name_held_anywhere`, told a tenant session WHICH shop holds a name. The shop
--    left out is now the session's own and no other. Naming any other shop, or asking with no
--    tenant set, leaves nobody out, which can only answer "held" more often, never less.
CREATE OR REPLACE FUNCTION public.nexa_legacy_name_held_elsewhere(canonical text, own_tenant uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
SET row_security = off
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM (SELECT DISTINCT i.tenant_id FROM public.legacy_nxpkg_imports i
             WHERE i.status IN ('COMPLETED', 'COMPLETED_WITH_DISCREPANCY', 'ADOPT_DONE')
               AND (i.tenant_id IS DISTINCT FROM nexa_legacy_name_held_elsewhere.own_tenant
                    OR i.tenant_id IS DISTINCT FROM
                       nullif(current_setting('app.current_tenant_id', true), '')::uuid)) t
      JOIN public.legacy_invoice_archive a
        ON a.tenant_id = t.tenant_id AND lower(a.username) = nexa_legacy_name_held_elsewhere.canonical
     WHERE a.status NOT IN ('unpaid', 'Unsuccessful')
       AND NOT EXISTS (
         SELECT 1 FROM public.legacy_invoice_archive newer
          WHERE newer.tenant_id = a.tenant_id AND newer.invoice_key = a.invoice_key
            AND newer.revision > a.revision
       )
       AND NOT EXISTS (
         SELECT 1 FROM public.services s
          WHERE s.tenant_id = a.tenant_id AND s.source_ref = 'invoice:' || a.invoice_key
            AND s.state <> 'TERMINATED'
       )
  );
$$;
--> statement-breakpoint
-- 2. v1.11.0 let an administrator switch a digital payment method on although no digital checkout
--    for it existed, so the switch did nothing. This release gives those methods a checkout, and a
--    switch stored back then must not start selling by itself. Every digital method but Telegram
--    Stars, which v1.11.0 did sell through, comes out of the upgrade off and with its audience
--    back at the default; an administrator switches it on knowing what it now does. Ordinary (VPN)
--    settings are another domain and are not touched.
--
--    AUDIT: one row per changed setting, written before the update with the values it changes.
INSERT INTO "audit_logs" ("id", "tenant_id", "occurred_at", "actor_type", "actor_id", "actor_label",
                          "action", "entity_type", "entity_id", "before", "after", "reason",
                          "correlation_id", "source_surface", "result")
SELECT gen_random_uuid(), s."tenant_id", now(), 'SYSTEM_JOB', NULL,
       'migration:0454_review_corrections',
       'digital_payment.settings.configure', 'PaymentGatewayDomainSettings',
       'DIGITAL:' || s."provider",
       jsonb_build_object('enabled', s."enabled", 'rolloutAudience', s."rollout_audience"),
       jsonb_build_object('enabled', false, 'rolloutAudience', 'ALL'),
       'A digital method switched on before it had a checkout is not started by the upgrade',
       'migration-0454-review-corrections', 'WORKER', 'SUCCESS'
  FROM "payment_gateway_domain_settings" s
 WHERE s."business_domain" = 'DIGITAL'
   AND s."provider" <> 'TELEGRAM_STARS'
   AND (s."enabled" OR s."rollout_audience" <> 'ALL');
--> statement-breakpoint
UPDATE "payment_gateway_domain_settings"
   SET "enabled" = false,
       "rollout_audience" = 'ALL',
       "updated_at" = now()
 WHERE "business_domain" = 'DIGITAL'
   AND "provider" <> 'TELEGRAM_STARS'
   AND ("enabled" OR "rollout_audience" <> 'ALL');
