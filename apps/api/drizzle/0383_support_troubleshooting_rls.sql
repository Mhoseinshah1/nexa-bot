ALTER TABLE "support_troubleshooting_episodes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "nexa_tenant_isolation" ON "support_troubleshooting_episodes";--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "support_troubleshooting_episodes" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));
