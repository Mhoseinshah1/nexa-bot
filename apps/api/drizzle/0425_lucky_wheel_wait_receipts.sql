CREATE TABLE "lucky_wheel_wait_receipts" (
	"tenant_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"token" uuid NOT NULL,
	"published_version" integer NOT NULL,
	"award_token" uuid NOT NULL,
	CONSTRAINT "lucky_wheel_wait_receipts_tenant_id_customer_id_token_pk" PRIMARY KEY("tenant_id","customer_id","token")
);
--> statement-breakpoint
ALTER TABLE "lucky_wheel_wait_receipts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "lucky_wheel_wait_receipts" ADD CONSTRAINT "lucky_wheel_wait_receipts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lucky_wheel_wait_receipts" ADD CONSTRAINT "lucky_wheel_wait_receipts_award_fk" FOREIGN KEY ("tenant_id","customer_id","award_token") REFERENCES "public"."lucky_wheel_awards"("tenant_id","customer_id","token") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "lucky_wheel_wait_receipts_award_idx" ON "lucky_wheel_wait_receipts" USING btree ("tenant_id","customer_id","award_token");--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "lucky_wheel_wait_receipts" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));