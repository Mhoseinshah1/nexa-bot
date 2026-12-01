-- D10, reconcile side: a Nexa service whose create reply was lost must never adopt an
-- imported Mirza account. One physical panel can be configured under different hostnames
-- (a domain in one tenant, an IP in another), so a URL-derived namespace cannot prove two
-- panels are different. Reconcile therefore checks EVERY importing tenant, as the product's
-- own host-alias guard (`ambiguousRickpanelUsername`) does. Existence only. A hit blocks
-- adoption for operator review and never refunds; allocation keeps the narrower,
-- namespace-scoped `nexa_legacy_name_held(panel, canonical)` from 0355.
CREATE FUNCTION public.nexa_legacy_name_held_anywhere(canonical text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
SET row_security = off
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM (SELECT DISTINCT i.tenant_id FROM public.legacy_nxpkg_imports i
             WHERE i.status IN ('COMPLETED', 'COMPLETED_WITH_DISCREPANCY', 'ADOPT_DONE')) t
      JOIN public.legacy_invoice_archive a
        ON a.tenant_id = t.tenant_id AND lower(a.username) = nexa_legacy_name_held_anywhere.canonical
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
-- Which of THESE provider usernames are in use anywhere? A live RickPanel/Marzban service
-- in any tenant (namespace_key NULL: the host-alias rule above), or a reservation in a
-- namespace (namespace_key given). Only names the caller already holds are answered, so
-- nothing is enumerated. Replaces a system-scope table read in the temporary repair tool
-- (ADR-0037): the caller runs in its own tenant scope and learns existence only.
CREATE FUNCTION public.nexa_provider_usernames_in_use(canonicals text[])
RETURNS TABLE (canonical text, namespace_key text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
SET row_security = off
AS $$
  SELECT DISTINCT lower(s.provider_username), NULL::text
    FROM public.services s
    JOIN public.panels p ON p.id = s.panel_id AND p.tenant_id = s.tenant_id
   WHERE s.state <> 'TERMINATED'
     AND p.provider_type IN ('rickpanel', 'marzban')
     AND lower(s.provider_username) = ANY (nexa_provider_usernames_in_use.canonicals)
  UNION
  SELECT DISTINCT lower(r.username), r.namespace_key
    FROM public.service_username_reservations r
   WHERE lower(r.username) = ANY (nexa_provider_usernames_in_use.canonicals);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.nexa_legacy_name_held_anywhere(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.nexa_legacy_name_held_anywhere(text) TO nexa_app, nexa_system;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.nexa_provider_usernames_in_use(text[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.nexa_provider_usernames_in_use(text[]) TO nexa_app, nexa_system;
