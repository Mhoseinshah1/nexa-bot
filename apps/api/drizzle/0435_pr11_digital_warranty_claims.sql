CREATE TABLE "dp_warranty_claims" (
	"tenant_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"order_line_id" uuid NOT NULL,
	"state" text NOT NULL,
	"submitted_at" timestamp with time zone NOT NULL,
	CONSTRAINT "dp_warranty_claims_tenant_id_id_pk" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "dp_warranty_claims_state_check" CHECK (state IN ('SUBMITTED'))
);
--> statement-breakpoint
ALTER TABLE "dp_warranty_claims" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "dp_warranty_claims" ADD CONSTRAINT "dp_warranty_claims_line_fk" FOREIGN KEY ("tenant_id","order_line_id") REFERENCES "public"."dp_order_lines"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "dp_warranty_claims_open_line_key" ON "dp_warranty_claims" USING btree ("tenant_id","order_line_id") WHERE state = 'SUBMITTED';--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "dp_warranty_claims" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));--> statement-breakpoint
-- Customer submission is append-only. Tenant replacement uses the existing verified rewrite path.
CREATE TRIGGER nexa_dp_warranty_claim_append_only BEFORE UPDATE OR DELETE ON "dp_warranty_claims"
FOR EACH ROW EXECUTE FUNCTION nexa_reject_mutation();
