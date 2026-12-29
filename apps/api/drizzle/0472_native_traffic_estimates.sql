CREATE TABLE "traffic_gift_estimates" (
	"tenant_id" uuid NOT NULL,
	"operation_id" uuid NOT NULL,
	"batch_id" uuid NOT NULL,
	"recorded_at" timestamp with time zone NOT NULL,
	"traffic_bytes" bigint NOT NULL,
	"unit_amount" bigint NOT NULL,
	"currency" text NOT NULL,
	"amount" bigint NOT NULL,
	CONSTRAINT "traffic_gift_estimates_tenant_id_operation_id_pk" PRIMARY KEY("tenant_id","operation_id"),
	CONSTRAINT "traffic_gift_estimates_currency_check" CHECK (currency IN ('IRT', 'IRR')),
	CONSTRAINT "traffic_gift_estimates_amount_check" CHECK (traffic_bytes > 0 AND unit_amount > 0 AND amount >= 0)
);
--> statement-breakpoint
ALTER TABLE "traffic_gift_estimates" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "order_cost_lines" DROP CONSTRAINT "order_cost_lines_source_check";--> statement-breakpoint
ALTER TABLE "traffic_gift_estimates" ADD CONSTRAINT "traffic_gift_estimates_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "traffic_gift_estimates" ADD CONSTRAINT "traffic_gift_estimates_operation_fk" FOREIGN KEY ("tenant_id","operation_id") REFERENCES "public"."provisioning_operations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_cost_lines" ADD CONSTRAINT "order_cost_lines_source_check" CHECK (source IN ('RULE', 'DIGITAL_VARIANT', 'GATEWAY_SETTING', 'HISTORICAL_ESTIMATE', 'TRAFFIC_SETTING'));--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "traffic_gift_estimates" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));