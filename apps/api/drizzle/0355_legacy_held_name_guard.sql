-- The provider account namespace of a panel, as `namespaceKeyFor` derives it in
-- `username-allocator.ts`: `<provider_type>:<hostname>[:<port>]`, lowercased, with the
-- port omitted when the URL states none or states its scheme's default (WHATWG URL drops
-- :80 for http and :443 for https). NULL for a URL this cannot parse; callers then fall
-- back to the panel itself. Internationalised hosts are compared as written.
CREATE FUNCTION public.nexa_panel_namespace_key(provider_type text, base_url text)
RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT lower(provider_type) || ':' || lower(m[2]) ||
         CASE
           WHEN m[3] IS NULL OR m[3] = '' THEN ''
           WHEN lower(m[1]) = 'http' AND m[3]::numeric = 80 THEN ''
           WHEN lower(m[1]) = 'https' AND m[3]::numeric = 443 THEN ''
           ELSE ':' || (m[3]::numeric)::text
         END
    FROM (SELECT regexp_match(base_url,
      '^([A-Za-z][A-Za-z0-9+.-]*)://(?:[^@/?#]*@)?(\[[^]/?#]*\]|[^:/?#]+)(?::([0-9]*))?(?:[/?#]|$)') AS m) parsed
   WHERE m IS NOT NULL;
$$;
--> statement-breakpoint
-- Is `canonical` held for an imported Mirza account in the physical namespace of `panel`?
-- Every tenant's panels in that namespace count, so a host shared between tenants is
-- protected, while a tenant on an independent panel is never affected. An archived invoice
-- holds the name only on the panel its code is bound to; a NULL or unbound code holds it
-- on all of that tenant's panels (fail closed within the importing tenant).
CREATE FUNCTION public.nexa_legacy_name_held(panel uuid, canonical text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
SET row_security = off
AS $$
  WITH target AS (
    SELECT public.nexa_panel_namespace_key(t.provider_type, t.base_url) AS ns
      FROM public.panels t
     WHERE t.id = nexa_legacy_name_held.panel
  ), sharing AS (
    SELECT p.id, p.tenant_id
      FROM public.panels p, target
     WHERE p.id = nexa_legacy_name_held.panel
        OR public.nexa_panel_namespace_key(p.provider_type, p.base_url) = target.ns
  )
  SELECT EXISTS (
    SELECT 1
      FROM sharing p
      JOIN public.legacy_invoice_archive a
        ON a.tenant_id = p.tenant_id AND lower(a.username) = nexa_legacy_name_held.canonical
     WHERE a.status NOT IN ('unpaid', 'Unsuccessful')
       AND EXISTS (
         SELECT 1 FROM public.legacy_nxpkg_imports i
          WHERE i.tenant_id = a.tenant_id
            AND i.status IN ('COMPLETED', 'COMPLETED_WITH_DISCREPANCY', 'ADOPT_DONE')
       )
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
       AND (
         a.panel_code IS NULL
         OR NOT EXISTS (
           SELECT 1
             FROM public.legacy_nxpkg_imports i
             CROSS JOIN LATERAL jsonb_array_elements(
               CASE WHEN jsonb_typeof(i.panel_bindings) = 'array' THEN i.panel_bindings ELSE '[]'::jsonb END
             ) b
            WHERE i.tenant_id = a.tenant_id
              AND i.status IN ('COMPLETED', 'COMPLETED_WITH_DISCREPANCY', 'ADOPT_DONE')
              AND b->>'codePanel' = a.panel_code
         )
         OR EXISTS (
           SELECT 1
             FROM public.legacy_nxpkg_imports i
             CROSS JOIN LATERAL jsonb_array_elements(
               CASE WHEN jsonb_typeof(i.panel_bindings) = 'array' THEN i.panel_bindings ELSE '[]'::jsonb END
             ) b
            WHERE i.tenant_id = a.tenant_id
              AND i.status IN ('COMPLETED', 'COMPLETED_WITH_DISCREPANCY', 'ADOPT_DONE')
              AND b->>'codePanel' = a.panel_code
              AND b->>'panelId' = p.id::text
         )
       )
  );
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.nexa_panel_namespace_key(text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.nexa_panel_namespace_key(text, text) TO nexa_app, nexa_system;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.nexa_legacy_name_held(uuid, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.nexa_legacy_name_held(uuid, text) TO nexa_app, nexa_system;
--> statement-breakpoint
ALTER TABLE "legacy_compaction_runs" DROP CONSTRAINT "legacy_compaction_runs_failure_code_check";--> statement-breakpoint
ALTER TABLE "legacy_compaction_runs" ADD CONSTRAINT "legacy_compaction_runs_failure_code_check" CHECK (failure_code IN ('legacy_compaction.archive_failed', 'legacy_compaction.archive_not_delivered', 'legacy_compaction.archive_out_of_memory', 'legacy_compaction.import_not_completed', 'legacy_compaction.step_failed', 'legacy_compaction.reconciliation_not_clean', 'legacy_compaction.services_unsettled', 'legacy_compaction.vacuum_failed'));
