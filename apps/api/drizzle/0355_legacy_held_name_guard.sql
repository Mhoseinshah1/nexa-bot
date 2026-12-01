CREATE FUNCTION public.nexa_legacy_name_held(canonical text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
SET row_security = off
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.legacy_invoice_archive a
     WHERE lower(a.username) = canonical
       AND a.status NOT IN ('unpaid', 'Unsuccessful')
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
  );
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.nexa_legacy_name_held(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.nexa_legacy_name_held(text) TO nexa_app, nexa_system;
--> statement-breakpoint
ALTER TABLE "legacy_compaction_runs" DROP CONSTRAINT "legacy_compaction_runs_failure_code_check";--> statement-breakpoint
ALTER TABLE "legacy_compaction_runs" ADD CONSTRAINT "legacy_compaction_runs_failure_code_check" CHECK (failure_code IN ('legacy_compaction.archive_failed', 'legacy_compaction.archive_not_delivered', 'legacy_compaction.archive_out_of_memory', 'legacy_compaction.import_not_completed', 'legacy_compaction.step_failed', 'legacy_compaction.reconciliation_not_clean', 'legacy_compaction.services_unsettled', 'legacy_compaction.vacuum_failed'));
