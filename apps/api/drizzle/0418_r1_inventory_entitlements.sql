CREATE TABLE "dp_allocations" (
	"tenant_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"order_line_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"reason" text NOT NULL,
	"claim_id" uuid,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "dp_allocations_tenant_id_id_pk" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "dp_allocations_item_key" UNIQUE("tenant_id","item_id"),
	CONSTRAINT "dp_allocations_line_seq_key" UNIQUE("tenant_id","order_line_id","seq"),
	CONSTRAINT "dp_allocations_claim_key" UNIQUE("tenant_id","claim_id"),
	CONSTRAINT "dp_allocations_reason_check" CHECK (seq >= 1 AND
      ((reason = 'SALE' AND claim_id IS NULL) OR (reason = 'REPLACEMENT' AND claim_id IS NOT NULL)))
);
--> statement-breakpoint
ALTER TABLE "dp_allocations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "dp_inventory_deliveries" (
	"tenant_id" uuid NOT NULL,
	"allocation_id" uuid NOT NULL,
	"delivered_at" timestamp with time zone NOT NULL,
	CONSTRAINT "dp_inventory_deliveries_tenant_id_allocation_id_pk" PRIMARY KEY("tenant_id","allocation_id")
);
--> statement-breakpoint
ALTER TABLE "dp_inventory_deliveries" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "dp_reveal_audits" (
	"tenant_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"allocation_id" uuid NOT NULL,
	"request_key" text NOT NULL,
	"viewed_at" timestamp with time zone NOT NULL,
	CONSTRAINT "dp_reveal_audits_tenant_id_id_pk" PRIMARY KEY("tenant_id","id")
);
--> statement-breakpoint
ALTER TABLE "dp_reveal_audits" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "dp_allocations" ADD CONSTRAINT "dp_allocations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dp_allocations" ADD CONSTRAINT "dp_allocations_line_fk" FOREIGN KEY ("tenant_id","order_line_id","variant_id") REFERENCES "public"."dp_order_lines"("tenant_id","id","variant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dp_inventory_items" ADD CONSTRAINT "dp_inventory_items_variant_key" UNIQUE("tenant_id","id","variant_id");--> statement-breakpoint
ALTER TABLE "dp_allocations" ADD CONSTRAINT "dp_allocations_item_fk" FOREIGN KEY ("tenant_id","item_id","variant_id") REFERENCES "public"."dp_inventory_items"("tenant_id","id","variant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dp_inventory_deliveries" ADD CONSTRAINT "dp_inventory_deliveries_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dp_inventory_deliveries" ADD CONSTRAINT "dp_inventory_deliveries_allocation_fk" FOREIGN KEY ("tenant_id","allocation_id") REFERENCES "public"."dp_allocations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dp_reveal_audits" ADD CONSTRAINT "dp_reveal_audits_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dp_reveal_audits" ADD CONSTRAINT "dp_reveal_audits_customer_fk" FOREIGN KEY ("tenant_id","customer_id") REFERENCES "public"."customers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dp_reveal_audits" ADD CONSTRAINT "dp_reveal_audits_allocation_fk" FOREIGN KEY ("tenant_id","allocation_id") REFERENCES "public"."dp_allocations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "dp_reveal_audits_request_idx" ON "dp_reveal_audits" USING btree ("tenant_id","customer_id","request_key");--> statement-breakpoint
CREATE INDEX "dp_reveal_audits_customer_time_idx" ON "dp_reveal_audits" USING btree ("tenant_id","customer_id","viewed_at");--> statement-breakpoint
CREATE INDEX "dp_inventory_items_intake_idx" ON "dp_inventory_items" USING btree ("tenant_id","variant_id","id");--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "dp_allocations" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "dp_inventory_deliveries" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "dp_reveal_audits" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));
--> statement-breakpoint
DO $grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nexa_app') THEN
    REVOKE INSERT, UPDATE, DELETE ON dp_allocations, dp_inventory_deliveries, dp_reveal_audits, dp_inventory_items FROM nexa_app;
    GRANT INSERT (tenant_id, id, variant_id, code_ciphertext, code_key_id, expires_at, created_at)
      ON dp_inventory_items TO nexa_app;
    GRANT INSERT ON dp_reveal_audits TO nexa_app;
  END IF;
END
$grants$;
