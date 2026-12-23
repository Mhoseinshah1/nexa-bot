-- W12, first part: stated costs, the ones copied onto a settled order, and what was really
-- charged. New tables only: every order settled before this stays without a cost, which reads as
-- not captured. Nothing is backfilled.

CREATE TABLE "cost_rules" (
	"tenant_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"subject" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"component" text NOT NULL,
	"basis" text NOT NULL,
	"amount" bigint,
	"currency" text NOT NULL,
	"effective_from" timestamp with time zone NOT NULL,
	"note" text,
	"recorded_at" timestamp with time zone NOT NULL,
	"recorded_by_admin_id" uuid NOT NULL,
	CONSTRAINT "cost_rules_tenant_id_id_pk" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "cost_rules_subject_check" CHECK (subject IN ('PRODUCT', 'PANEL')),
	CONSTRAINT "cost_rules_component_check" CHECK (component IN ('PROCUREMENT', 'SUPPLIER', 'PROVIDER')),
	CONSTRAINT "cost_rules_basis_check" CHECK (basis IN ('PER_ORDER', 'PER_GB', 'PER_DAY')),
	CONSTRAINT "cost_rules_currency_check" CHECK (currency IN ('IRT', 'IRR', 'USD', 'EUR', 'USDT')),
	CONSTRAINT "cost_rules_amount_check" CHECK (amount IS NULL OR amount >= 0),
	CONSTRAINT "cost_rules_effective_check" CHECK (effective_from >= recorded_at)
);
--> statement-breakpoint
ALTER TABLE "cost_rules" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "order_cost_lines" (
	"tenant_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"component" text NOT NULL,
	"source" text NOT NULL,
	"rule_id" uuid,
	"basis" text NOT NULL,
	"unit_amount" bigint NOT NULL,
	"currency" text NOT NULL,
	"amount" bigint,
	"converted_amount" bigint,
	"fx" jsonb,
	CONSTRAINT "order_cost_lines_tenant_id_order_id_line_no_pk" PRIMARY KEY("tenant_id","order_id","line_no"),
	CONSTRAINT "order_cost_lines_component_check" CHECK (component IN ('PROCUREMENT', 'SUPPLIER', 'PROVIDER')),
	CONSTRAINT "order_cost_lines_source_check" CHECK (source IN ('RULE', 'DIGITAL_VARIANT')),
	CONSTRAINT "order_cost_lines_basis_check" CHECK (basis IN ('PER_ORDER', 'PER_GB', 'PER_DAY', 'PER_UNIT')),
	CONSTRAINT "order_cost_lines_currency_check" CHECK (currency IN ('IRT', 'IRR', 'USD', 'EUR', 'USDT')),
	CONSTRAINT "order_cost_lines_shape_check" CHECK ((source = 'RULE') = (rule_id IS NOT NULL) AND unit_amount >= 0
        AND coalesce(amount, 0) >= 0 AND coalesce(converted_amount, 0) >= 0
        AND (converted_amount IS NULL OR amount IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "order_cost_lines" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "order_cost_observations" (
	"tenant_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"component" text NOT NULL,
	"amount" bigint,
	"currency" text NOT NULL,
	"converted_amount" bigint,
	"fx" jsonb,
	"evidence" text NOT NULL,
	"reference" text NOT NULL,
	"note" text,
	"observed_at" timestamp with time zone NOT NULL,
	"recorded_at" timestamp with time zone NOT NULL,
	"recorded_by_admin_id" uuid NOT NULL,
	"supersedes_id" uuid,
	CONSTRAINT "order_cost_observations_tenant_id_id_pk" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "order_cost_observations_component_check" CHECK (component IN ('PROCUREMENT', 'SUPPLIER', 'PROVIDER', 'PAYMENT_FEE')),
	CONSTRAINT "order_cost_observations_evidence_check" CHECK (evidence IN ('INVOICE', 'STATEMENT', 'PROVIDER_REPORT')),
	CONSTRAINT "order_cost_observations_currency_check" CHECK (currency IN ('IRT', 'IRR', 'USD', 'EUR', 'USDT')),
	CONSTRAINT "order_cost_observations_shape_check" CHECK ((amount IS NOT NULL OR supersedes_id IS NOT NULL) AND coalesce(amount, 0) >= 0
        AND coalesce(converted_amount, 0) >= 0
        AND (converted_amount IS NULL OR amount IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "order_cost_observations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "order_cost_snapshots" (
	"tenant_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"status" text NOT NULL,
	"captured_at" timestamp with time zone NOT NULL,
	CONSTRAINT "order_cost_snapshots_tenant_id_order_id_pk" PRIMARY KEY("tenant_id","order_id"),
	CONSTRAINT "order_cost_snapshots_status_check" CHECK (status IN ('UNKNOWN', 'PARTIAL', 'RECORDED'))
);
--> statement-breakpoint
ALTER TABLE "order_cost_snapshots" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "cost_rules" ADD CONSTRAINT "cost_rules_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cost_rules" ADD CONSTRAINT "cost_rules_admin_fk" FOREIGN KEY ("tenant_id","recorded_by_admin_id") REFERENCES "public"."admins"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_cost_lines" ADD CONSTRAINT "order_cost_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_cost_lines" ADD CONSTRAINT "order_cost_lines_snapshot_fk" FOREIGN KEY ("tenant_id","order_id") REFERENCES "public"."order_cost_snapshots"("tenant_id","order_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_cost_lines" ADD CONSTRAINT "order_cost_lines_rule_fk" FOREIGN KEY ("tenant_id","rule_id") REFERENCES "public"."cost_rules"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_cost_observations" ADD CONSTRAINT "order_cost_observations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_cost_observations" ADD CONSTRAINT "order_cost_observations_order_fk" FOREIGN KEY ("tenant_id","order_id") REFERENCES "public"."orders"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_cost_observations" ADD CONSTRAINT "order_cost_observations_supersedes_fk" FOREIGN KEY ("tenant_id","supersedes_id") REFERENCES "public"."order_cost_observations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_cost_observations" ADD CONSTRAINT "order_cost_observations_admin_fk" FOREIGN KEY ("tenant_id","recorded_by_admin_id") REFERENCES "public"."admins"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_cost_snapshots" ADD CONSTRAINT "order_cost_snapshots_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_cost_snapshots" ADD CONSTRAINT "order_cost_snapshots_order_fk" FOREIGN KEY ("tenant_id","order_id") REFERENCES "public"."orders"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cost_rules_subject_idx" ON "cost_rules" USING btree ("tenant_id","subject","subject_id","component","effective_from");--> statement-breakpoint
CREATE INDEX "order_cost_observations_order_idx" ON "order_cost_observations" USING btree ("tenant_id","order_id","recorded_at");--> statement-breakpoint
CREATE UNIQUE INDEX "order_cost_observations_supersedes_key" ON "order_cost_observations" USING btree ("tenant_id","supersedes_id") WHERE supersedes_id IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "order_cost_observations_evidence_key" ON "order_cost_observations" USING btree ("tenant_id","order_id","component","evidence","reference") WHERE supersedes_id IS NULL;--> statement-breakpoint
CREATE INDEX "order_cost_snapshots_captured_idx" ON "order_cost_snapshots" USING btree ("tenant_id","captured_at");--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "cost_rules" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "order_cost_lines" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "order_cost_observations" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "order_cost_snapshots" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));--> statement-breakpoint
CREATE TRIGGER cost_rules_no_update BEFORE UPDATE ON "cost_rules"
  FOR EACH ROW EXECUTE FUNCTION nexa_reject_mutation();
--> statement-breakpoint
CREATE TRIGGER cost_rules_no_delete BEFORE DELETE ON "cost_rules"
  FOR EACH ROW EXECUTE FUNCTION nexa_reject_mutation();
--> statement-breakpoint
CREATE TRIGGER order_cost_snapshots_no_update BEFORE UPDATE ON "order_cost_snapshots"
  FOR EACH ROW EXECUTE FUNCTION nexa_reject_mutation();
--> statement-breakpoint
CREATE TRIGGER order_cost_snapshots_no_delete BEFORE DELETE ON "order_cost_snapshots"
  FOR EACH ROW EXECUTE FUNCTION nexa_reject_mutation();
--> statement-breakpoint
CREATE TRIGGER order_cost_lines_no_update BEFORE UPDATE ON "order_cost_lines"
  FOR EACH ROW EXECUTE FUNCTION nexa_reject_mutation();
--> statement-breakpoint
CREATE TRIGGER order_cost_lines_no_delete BEFORE DELETE ON "order_cost_lines"
  FOR EACH ROW EXECUTE FUNCTION nexa_reject_mutation();
--> statement-breakpoint
CREATE TRIGGER order_cost_observations_no_update BEFORE UPDATE ON "order_cost_observations"
  FOR EACH ROW EXECUTE FUNCTION nexa_reject_mutation();
--> statement-breakpoint
CREATE TRIGGER order_cost_observations_no_delete BEFORE DELETE ON "order_cost_observations"
  FOR EACH ROW EXECUTE FUNCTION nexa_reject_mutation();
