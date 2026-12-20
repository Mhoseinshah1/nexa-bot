-- Fail immediately if a concurrent transaction holds a conflicting lock.
SELECT set_config('nexa.pr7_order_core_prior_statement_timeout', current_setting('statement_timeout'), true);
SELECT set_config('statement_timeout', LEAST(COALESCE(NULLIF(setting::integer, 0), 1500), 1500)::text, true)
FROM pg_catalog.pg_settings WHERE name = 'statement_timeout';
DO $pr7_order_core$
BEGIN
  LOCK TABLE public.gateway_invoices IN ACCESS EXCLUSIVE MODE NOWAIT;
  LOCK TABLE public.orders, public.payments, public.dp_order_lines IN SHARE ROW EXCLUSIVE MODE NOWAIT;
CREATE TABLE "dp_order_fulfillments" (
	"tenant_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"order_line_id" uuid NOT NULL,
	"payment_id" uuid NOT NULL,
	"business_domain" text DEFAULT 'DIGITAL' NOT NULL,
	"state" text NOT NULL,
	"settled_at" timestamp with time zone NOT NULL,
	CONSTRAINT "dp_order_fulfillments_tenant_id_order_id_pk" PRIMARY KEY("tenant_id","order_id"),
	CONSTRAINT "dp_order_fulfillments_payment_key" UNIQUE("tenant_id","payment_id"),
	CONSTRAINT "dp_order_fulfillments_line_key" UNIQUE("tenant_id","order_line_id"),
	CONSTRAINT "dp_order_fulfillments_domain_check" CHECK (business_domain = 'DIGITAL'),
	CONSTRAINT "dp_order_fulfillments_state_check" CHECK (state IN ('DELIVERED', 'REFUND_REQUESTED'))
);

ALTER TABLE "dp_order_fulfillments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "gateway_invoices" DROP CONSTRAINT "gateway_invoices_conversion_policy_check";
ALTER TABLE "gateway_invoices" DROP CONSTRAINT "gateway_invoices_stars_snapshot_check";
ALTER TABLE "dp_order_fulfillments" ADD CONSTRAINT "dp_order_fulfillments_order_domain_fk" FOREIGN KEY ("tenant_id","order_id","business_domain") REFERENCES "public"."orders"("tenant_id","id","business_domain") ON DELETE no action ON UPDATE no action;
ALTER TABLE "dp_order_fulfillments" ADD CONSTRAINT "dp_order_fulfillments_order_customer_fk" FOREIGN KEY ("tenant_id","order_id","customer_id") REFERENCES "public"."orders"("tenant_id","id","customer_id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "dp_order_fulfillments" ADD CONSTRAINT "dp_order_fulfillments_line_fk" FOREIGN KEY ("tenant_id","order_line_id") REFERENCES "public"."dp_order_lines"("tenant_id","id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "dp_order_fulfillments" ADD CONSTRAINT "dp_order_fulfillments_payment_fk" FOREIGN KEY ("tenant_id","payment_id") REFERENCES "public"."payments"("tenant_id","id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "gateway_invoices" ADD CONSTRAINT "gateway_invoices_conversion_policy_check" CHECK (conversion_policy IN ('SAME_UNIT', 'FIXED_RATE', 'CENTRAL_FX', 'FIXED_STARS')) NOT VALID;
ALTER TABLE "gateway_invoices" ADD CONSTRAINT "gateway_invoices_stars_snapshot_check" CHECK (provider <> 'TELEGRAM_STARS' OR (bot_instance_id IS NOT NULL AND conversion_policy IN ('FIXED_RATE', 'CENTRAL_FX', 'FIXED_STARS') AND provider_unit = 'XTR')) NOT VALID;
CREATE POLICY "nexa_tenant_isolation" ON "dp_order_fulfillments" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));
CREATE POLICY "nexa_dp_fulfillment_insert" ON "dp_order_fulfillments" AS RESTRICTIVE FOR INSERT TO public WITH CHECK ((SELECT nexa_rls_system_path()));
CREATE POLICY "nexa_dp_fulfillment_update" ON "dp_order_fulfillments" AS RESTRICTIVE FOR UPDATE TO public USING ((SELECT nexa_rls_system_path())) WITH CHECK ((SELECT nexa_rls_system_path()));
CREATE POLICY "nexa_dp_fulfillment_delete" ON "dp_order_fulfillments" AS RESTRICTIVE FOR DELETE TO public USING ((SELECT nexa_rls_system_path()));
END $pr7_order_core$;
SELECT set_config('statement_timeout', current_setting('nexa.pr7_order_core_prior_statement_timeout'), true);
