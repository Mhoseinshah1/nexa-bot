CREATE TABLE "support_knowledge_generations" (
	"tenant_id" uuid PRIMARY KEY NOT NULL,
	"generation" bigint NOT NULL,
	CONSTRAINT "support_knowledge_generations_positive_check" CHECK ("support_knowledge_generations"."generation" >= 1)
);
--> statement-breakpoint
ALTER TABLE "support_knowledge_generations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "support_knowledge_generations" ADD CONSTRAINT "support_knowledge_generations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "support_knowledge_generations" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));