CREATE TABLE "support_ai_budget_control" (
	"singleton" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"halted_at" timestamp with time zone,
	"halted_by_attempt" uuid,
	CONSTRAINT "support_ai_budget_control_shape_check" CHECK (singleton AND num_nonnulls(halted_at, halted_by_attempt) IN (0, 2))
);
--> statement-breakpoint
ALTER TABLE "support_ai_budget_control" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "support_ai_budget_control_system_path" ON "support_ai_budget_control" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path())) WITH CHECK ((SELECT nexa_rls_system_path()));