-- Startup also installs the permissive canonical tenant policy on tenant_id tables.
-- Restrictive RLS intersects that policy with the installation-only budget boundary.
CREATE POLICY "support_ai_budget_reservations_require_system_path"
  ON "support_ai_budget_reservations" AS RESTRICTIVE FOR ALL TO public
  USING ((SELECT nexa_rls_system_path())) WITH CHECK ((SELECT nexa_rls_system_path()));
