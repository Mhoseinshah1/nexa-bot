-- Validate the order checks after this transaction releases its stronger DDL locks.
CREATE TABLE "lucky_wheel_awards" (
	"tenant_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"token" uuid NOT NULL,
	"prize_id" uuid NOT NULL,
	"published_version" integer NOT NULL,
	"prize" jsonb NOT NULL,
	"plan_snapshot" jsonb,
	"status" text NOT NULL,
	"service_id" uuid,
	"operation_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"reason" text,
	"created_at" timestamp with time zone NOT NULL,
	"checked_at" timestamp with time zone NOT NULL,
	CONSTRAINT "lucky_wheel_awards_tenant_id_id_pk" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "lucky_wheel_awards_token_key" UNIQUE("tenant_id","customer_id","token"),
	CONSTRAINT "lucky_wheel_awards_status_check" CHECK (status IN ('AWAITING_SERVICE', 'DELIVERING', 'DELIVERED', 'NEEDS_ATTENTION'))
);
--> statement-breakpoint
ALTER TABLE "lucky_wheel_awards" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "lucky_wheel_configs" (
	"tenant_id" uuid PRIMARY KEY NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"draft" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"disabled_kinds" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"published" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"published_plans" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"published_version" integer,
	"enabled" boolean DEFAULT false NOT NULL,
	"audience" text DEFAULT 'ADMINS_ONLY' NOT NULL,
	"show_prize_preview" boolean DEFAULT true NOT NULL,
	"show_points" boolean DEFAULT true NOT NULL,
	CONSTRAINT "lucky_wheel_configs_audience_check" CHECK (audience IN ('ALL', 'ADMINS_ONLY')),
	CONSTRAINT "lucky_wheel_configs_publication_check" CHECK (NOT enabled OR "lucky_wheel_configs"."published_version" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "lucky_wheel_configs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "lucky_wheel_points" (
	"tenant_id" uuid NOT NULL,
	"award_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"points" bigint NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "lucky_wheel_points_tenant_id_award_id_pk" PRIMARY KEY("tenant_id","award_id"),
	CONSTRAINT "lucky_wheel_points_positive" CHECK ("lucky_wheel_points"."points" > 0)
);
--> statement-breakpoint
ALTER TABLE "lucky_wheel_points" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "lucky_wheel_test_awards" (
	"tenant_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"admin_id" uuid NOT NULL,
	"token" uuid NOT NULL,
	"published_version" integer NOT NULL,
	"prize" jsonb NOT NULL,
	"plan_snapshot" jsonb,
	"status" text NOT NULL,
	"service_id" uuid,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "lucky_wheel_test_awards_tenant_id_id_pk" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "lucky_wheel_test_awards_token_key" UNIQUE("tenant_id","admin_id","token"),
	CONSTRAINT "lucky_wheel_test_awards_status_check" CHECK (status IN ('AWAITING_SERVICE', 'DELIVERING', 'DELIVERED', 'NEEDS_ATTENTION'))
);
--> statement-breakpoint
ALTER TABLE "lucky_wheel_test_awards" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "lucky_wheel_test_effects" (
	"tenant_id" uuid NOT NULL,
	"award_id" uuid NOT NULL,
	"component" text NOT NULL,
	"value" jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "lucky_wheel_test_effects_tenant_id_award_id_component_pk" PRIMARY KEY("tenant_id","award_id","component")
);
--> statement-breakpoint
ALTER TABLE "lucky_wheel_test_effects" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "orders" DROP CONSTRAINT "orders_purpose_check";--> statement-breakpoint
ALTER TABLE "reseller_tiers" ADD COLUMN "progression_rank" integer;--> statement-breakpoint
ALTER TABLE "reseller_tiers" ADD COLUMN "progression_changed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "resellers" ADD COLUMN "tier_assigned_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "resellers" ADD COLUMN "tier_evaluated_through" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "lucky_wheel_awards" ADD CONSTRAINT "lucky_wheel_awards_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lucky_wheel_awards" ADD CONSTRAINT "lucky_wheel_awards_customer_fk" FOREIGN KEY ("tenant_id","customer_id") REFERENCES "public"."customers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lucky_wheel_awards" ADD CONSTRAINT "lucky_wheel_awards_service_fk" FOREIGN KEY ("tenant_id","service_id") REFERENCES "public"."services"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lucky_wheel_configs" ADD CONSTRAINT "lucky_wheel_configs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lucky_wheel_points" ADD CONSTRAINT "lucky_wheel_points_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lucky_wheel_points" ADD CONSTRAINT "lucky_wheel_points_award_fk" FOREIGN KEY ("tenant_id","award_id") REFERENCES "public"."lucky_wheel_awards"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lucky_wheel_points" ADD CONSTRAINT "lucky_wheel_points_customer_fk" FOREIGN KEY ("tenant_id","customer_id") REFERENCES "public"."customers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lucky_wheel_test_awards" ADD CONSTRAINT "lucky_wheel_test_awards_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lucky_wheel_test_awards" ADD CONSTRAINT "lucky_wheel_test_awards_admin_fk" FOREIGN KEY ("tenant_id","admin_id") REFERENCES "public"."admins"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lucky_wheel_test_effects" ADD CONSTRAINT "lucky_wheel_test_effects_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lucky_wheel_test_effects" ADD CONSTRAINT "lucky_wheel_test_effects_award_fk" FOREIGN KEY ("tenant_id","award_id") REFERENCES "public"."lucky_wheel_test_awards"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "lucky_wheel_awards_customer_idx" ON "lucky_wheel_awards" USING btree ("tenant_id","customer_id","created_at","id");--> statement-breakpoint
CREATE INDEX "lucky_wheel_awards_quota_idx" ON "lucky_wheel_awards" USING btree ("tenant_id","prize_id");--> statement-breakpoint
CREATE INDEX "lucky_wheel_awards_delivery_idx" ON "lucky_wheel_awards" USING btree ("tenant_id","status","checked_at","id");--> statement-breakpoint
CREATE INDEX "lucky_wheel_points_customer_idx" ON "lucky_wheel_points" USING btree ("tenant_id","customer_id","created_at");--> statement-breakpoint
CREATE INDEX "lucky_wheel_test_awards_admin_idx" ON "lucky_wheel_test_awards" USING btree ("tenant_id","admin_id","created_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX "reseller_tiers_progression_rank_key" ON "reseller_tiers" USING btree ("tenant_id","progression_rank") WHERE progression_rank IS NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_wheel_prize_is_free_check" CHECK (purpose <> 'WHEEL_PRIZE' OR total_amount = 0) NOT VALID;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_purpose_check" CHECK (purpose IN ('NEW_SERVICE', 'RENEW', 'ADD_TRAFFIC', 'ADD_TIME', 'TRIAL', 'WHEEL_PRIZE', 'CUSTOM_SERVICE', 'ADD_DEVICES', 'CHANGE_LOCATION', 'DIGITAL_PRODUCT')) NOT VALID;--> statement-breakpoint
ALTER TABLE "reseller_tiers" ADD CONSTRAINT "reseller_tiers_progression_check" CHECK ((progression_rank IS NULL AND progression_changed_at IS NULL)
        OR (progression_rank IS NOT NULL AND progression_rank BETWEEN 1 AND 100
          AND progression_changed_at IS NOT NULL
          AND monthly_minimum_amount IS NOT NULL AND monthly_minimum_amount > 0));--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "lucky_wheel_awards" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "lucky_wheel_configs" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "lucky_wheel_points" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "lucky_wheel_test_awards" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "lucky_wheel_test_effects" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));