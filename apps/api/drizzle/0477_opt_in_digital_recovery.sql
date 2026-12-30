CREATE TABLE "digital_recovery_selections" (
	"tenant_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"bot_instance_id" uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"selected_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "digital_recovery_selections_tenant_id_customer_id_pk" PRIMARY KEY("tenant_id","customer_id"),
	CONSTRAINT "digital_recovery_selections_window_check" CHECK (selected_at < expires_at AND revision > 0)
);
--> statement-breakpoint
ALTER TABLE "digital_recovery_selections" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "purchase_recovery_rules" ADD COLUMN "digital_bot" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "purchase_recovery_rules" ADD COLUMN "digital_mini_app" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "purchase_recovery_rules" ADD COLUMN "digital_web" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "digital_recovery_selections" ADD CONSTRAINT "digital_recovery_selections_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "digital_recovery_selections" ADD CONSTRAINT "digital_recovery_selections_customer_fk" FOREIGN KEY ("tenant_id","customer_id") REFERENCES "public"."customers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "digital_recovery_selections" ADD CONSTRAINT "digital_recovery_selections_bot_fk" FOREIGN KEY ("tenant_id","bot_instance_id") REFERENCES "public"."bot_instances"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "digital_recovery_selections_id" ON "digital_recovery_selections" USING btree ("tenant_id","id");--> statement-breakpoint
CREATE INDEX "digital_recovery_selections_expiry" ON "digital_recovery_selections" USING btree ("tenant_id","expires_at");--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "digital_recovery_selections" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));