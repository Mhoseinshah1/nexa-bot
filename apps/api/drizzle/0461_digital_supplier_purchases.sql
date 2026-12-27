CREATE TABLE "dp_supplier_mappings" (
	"tenant_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"supplier_id" uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"sku" text NOT NULL,
	"currency" text NOT NULL,
	"max_quantity" integer NOT NULL,
	"max_total_minor" bigint,
	"enabled" boolean NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "dp_supplier_mappings_tenant_id_id_pk" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "dp_supplier_mappings_sku_key" UNIQUE("tenant_id","supplier_id","variant_id","sku"),
	CONSTRAINT "dp_supplier_mappings_currency_check" CHECK (currency IN ('IRT', 'IRR', 'USD', 'EUR', 'USDT')),
	CONSTRAINT "dp_supplier_mappings_limits_check" CHECK ("dp_supplier_mappings"."max_quantity" BETWEEN 1 AND 100000
    AND ("dp_supplier_mappings"."max_total_minor" IS NULL OR "dp_supplier_mappings"."max_total_minor" >= 0))
);
--> statement-breakpoint
ALTER TABLE "dp_supplier_mappings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "dp_supplier_purchases" (
	"tenant_id" uuid NOT NULL,
	"intent_id" uuid NOT NULL,
	"mapping_id" uuid NOT NULL,
	"supplier_name" text NOT NULL,
	"sku" text NOT NULL,
	"quantity" integer NOT NULL,
	"currency" text NOT NULL,
	"estimated_total_minor" bigint NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "dp_supplier_purchases_tenant_id_intent_id_pk" PRIMARY KEY("tenant_id","intent_id"),
	CONSTRAINT "dp_supplier_purchases_currency_check" CHECK (currency IN ('IRT', 'IRR', 'USD', 'EUR', 'USDT')),
	CONSTRAINT "dp_supplier_purchases_amount_check" CHECK ("dp_supplier_purchases"."quantity" BETWEEN 1 AND 100000 AND "dp_supplier_purchases"."estimated_total_minor" >= 0)
);
--> statement-breakpoint
ALTER TABLE "dp_supplier_purchases" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "dp_supplier_reconciliations" (
	"tenant_id" uuid NOT NULL,
	"intent_id" uuid NOT NULL,
	"reviewer_id" uuid NOT NULL,
	"actual_total_minor" bigint NOT NULL,
	"reference" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "dp_supplier_reconciliations_tenant_id_intent_id_pk" PRIMARY KEY("tenant_id","intent_id"),
	CONSTRAINT "dp_supplier_reconciliations_amount_check" CHECK ("dp_supplier_reconciliations"."actual_total_minor" >= 0)
);
--> statement-breakpoint
ALTER TABLE "dp_supplier_reconciliations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "dp_suppliers" (
	"tenant_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"name" text NOT NULL,
	"enabled" boolean NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "dp_suppliers_tenant_id_id_pk" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "dp_suppliers_name_key" UNIQUE("tenant_id","name"),
	CONSTRAINT "dp_suppliers_name_check" CHECK (char_length(btrim("dp_suppliers"."name")) BETWEEN 1 AND 120)
);
--> statement-breakpoint
ALTER TABLE "dp_suppliers" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "dp_supplier_mappings" ADD CONSTRAINT "dp_supplier_mappings_supplier_fk" FOREIGN KEY ("tenant_id","supplier_id") REFERENCES "public"."dp_suppliers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dp_supplier_mappings" ADD CONSTRAINT "dp_supplier_mappings_variant_fk" FOREIGN KEY ("tenant_id","variant_id") REFERENCES "public"."dp_variants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dp_supplier_purchases" ADD CONSTRAINT "dp_supplier_purchases_intent_fk" FOREIGN KEY ("tenant_id","intent_id") REFERENCES "public"."dp_execution_intents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dp_supplier_purchases" ADD CONSTRAINT "dp_supplier_purchases_mapping_fk" FOREIGN KEY ("tenant_id","mapping_id") REFERENCES "public"."dp_supplier_mappings"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dp_supplier_reconciliations" ADD CONSTRAINT "dp_supplier_reconciliations_purchase_fk" FOREIGN KEY ("tenant_id","intent_id") REFERENCES "public"."dp_supplier_purchases"("tenant_id","intent_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dp_supplier_reconciliations" ADD CONSTRAINT "dp_supplier_reconciliations_reviewer_fk" FOREIGN KEY ("tenant_id","reviewer_id") REFERENCES "public"."admins"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dp_suppliers" ADD CONSTRAINT "dp_suppliers_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "dp_supplier_mappings_variant_idx" ON "dp_supplier_mappings" USING btree ("tenant_id","variant_id");--> statement-breakpoint
CREATE INDEX "dp_supplier_purchases_mapping_idx" ON "dp_supplier_purchases" USING btree ("tenant_id","mapping_id");--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "dp_supplier_mappings" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "dp_supplier_purchases" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "dp_supplier_reconciliations" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "dp_suppliers" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));