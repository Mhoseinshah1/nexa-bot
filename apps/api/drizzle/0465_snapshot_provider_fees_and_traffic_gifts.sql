CREATE TABLE "traffic_gift_costs" (
	"tenant_id" uuid NOT NULL,
	"operation_id" uuid NOT NULL,
	"completed_at" timestamp with time zone NOT NULL,
	"traffic_bytes" bigint NOT NULL,
	"currency" text NOT NULL,
	"amount" bigint,
	"rule_ids" jsonb NOT NULL,
	CONSTRAINT "traffic_gift_costs_tenant_id_operation_id_pk" PRIMARY KEY("tenant_id","operation_id"),
	CONSTRAINT "traffic_gift_costs_currency_check" CHECK (currency IN ('IRT', 'IRR', 'USD', 'EUR', 'USDT')),
	CONSTRAINT "traffic_gift_costs_amount_check" CHECK (traffic_bytes > 0 AND coalesce(amount, 0) >= 0)
);
--> statement-breakpoint
ALTER TABLE "traffic_gift_costs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "order_cost_lines" DROP CONSTRAINT "order_cost_lines_component_check";--> statement-breakpoint
ALTER TABLE "order_cost_lines" DROP CONSTRAINT "order_cost_lines_source_check";--> statement-breakpoint
ALTER TABLE "order_cost_lines" DROP CONSTRAINT "order_cost_lines_basis_check";--> statement-breakpoint
ALTER TABLE "order_cost_observations" DROP CONSTRAINT "order_cost_observations_component_check";--> statement-breakpoint
ALTER TABLE "traffic_gift_costs" ADD CONSTRAINT "traffic_gift_costs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "traffic_gift_costs" ADD CONSTRAINT "traffic_gift_costs_operation_fk" FOREIGN KEY ("tenant_id","operation_id") REFERENCES "public"."provisioning_operations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "traffic_gift_costs_tenant_completed_idx" ON "traffic_gift_costs" USING btree ("tenant_id","completed_at");--> statement-breakpoint
ALTER TABLE "order_cost_lines" ADD CONSTRAINT "order_cost_lines_component_check" CHECK (component IN ('PROCUREMENT', 'SUPPLIER', 'PROVIDER', 'PAYMENT_FEE'));--> statement-breakpoint
ALTER TABLE "order_cost_lines" ADD CONSTRAINT "order_cost_lines_source_check" CHECK (source IN ('RULE', 'DIGITAL_VARIANT', 'GATEWAY_SETTING'));--> statement-breakpoint
ALTER TABLE "order_cost_lines" ADD CONSTRAINT "order_cost_lines_basis_check" CHECK (basis IN ('PER_ORDER', 'PER_GB', 'PER_DAY', 'PER_UNIT', 'PERCENT_INITIAL', 'PERCENT_FINAL'));--> statement-breakpoint
ALTER TABLE "order_cost_observations" ADD CONSTRAINT "order_cost_observations_component_check" CHECK (component IN ('PROCUREMENT', 'SUPPLIER', 'PROVIDER', 'PAYMENT_FEE', 'COMPENSATION'));--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "traffic_gift_costs" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));
--> statement-breakpoint
CREATE TRIGGER traffic_gift_costs_no_update BEFORE UPDATE ON "traffic_gift_costs"
  FOR EACH ROW EXECUTE FUNCTION nexa_reject_mutation();
--> statement-breakpoint
CREATE TRIGGER traffic_gift_costs_no_delete BEFORE DELETE ON "traffic_gift_costs"
  FOR EACH ROW EXECUTE FUNCTION nexa_reject_mutation();
