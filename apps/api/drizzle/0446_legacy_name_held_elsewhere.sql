-- Attaching an existing account to its legacy owner asks one question that crosses tenants: does
-- anybody ELSE's import hold this name? `nexa_legacy_name_held_anywhere` (0356) answers for every
-- tenant at once and is left exactly as it is; every other caller goes on asking it. This one has
-- the same rule and leaves out the caller's own tenant, whose archive the caller may read itself.
-- Existence only: no owner, invoice or tenant is ever returned.
CREATE FUNCTION public.nexa_legacy_name_held_elsewhere(canonical text, own_tenant uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
SET row_security = off
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM (SELECT DISTINCT i.tenant_id FROM public.legacy_nxpkg_imports i
             WHERE i.status IN ('COMPLETED', 'COMPLETED_WITH_DISCREPANCY', 'ADOPT_DONE')
               AND i.tenant_id IS DISTINCT FROM nexa_legacy_name_held_elsewhere.own_tenant) t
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
REVOKE ALL ON FUNCTION public.nexa_legacy_name_held_elsewhere(text, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.nexa_legacy_name_held_elsewhere(text, uuid) TO nexa_app, nexa_system;
