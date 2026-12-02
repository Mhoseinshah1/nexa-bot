CREATE TABLE "reseller_addon_prices" (
	"tenant_id" uuid NOT NULL,
	"tier_id" uuid,
	"reseller_customer_id" uuid,
	"addon_id" uuid NOT NULL,
	"price_amount" bigint NOT NULL,
	"price_currency" text NOT NULL,
	CONSTRAINT "reseller_addon_prices_scope_key" UNIQUE NULLS NOT DISTINCT("tenant_id","tier_id","reseller_customer_id","addon_id"),
	CONSTRAINT "reseller_addon_prices_scope_check" CHECK (num_nonnulls(tier_id, reseller_customer_id) = 1),
	CONSTRAINT "reseller_addon_prices_amount_check" CHECK (price_amount >= 0),
	CONSTRAINT "reseller_addon_prices_currency_check" CHECK (price_currency IN ('IRT', 'IRR', 'USD', 'EUR', 'USDT'))
);
--> statement-breakpoint
ALTER TABLE "order_reseller_terms" DROP CONSTRAINT "order_reseller_terms_fixed_price_check";--> statement-breakpoint
ALTER TABLE "reseller_addon_prices" ADD CONSTRAINT "reseller_addon_prices_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reseller_addon_prices" ADD CONSTRAINT "reseller_addon_prices_tier_fk" FOREIGN KEY ("tenant_id","tier_id") REFERENCES "public"."reseller_tiers"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reseller_addon_prices" ADD CONSTRAINT "reseller_addon_prices_customer_fk" FOREIGN KEY ("tenant_id","reseller_customer_id") REFERENCES "public"."resellers"("tenant_id","customer_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reseller_addon_prices" ADD CONSTRAINT "reseller_addon_prices_addon_fk" FOREIGN KEY ("tenant_id","addon_id") REFERENCES "public"."service_addons"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "reseller_addon_prices_customer_idx" ON "reseller_addon_prices" USING btree ("tenant_id","reseller_customer_id","addon_id");--> statement-breakpoint
CREATE INDEX "reseller_addon_prices_addon_idx" ON "reseller_addon_prices" USING btree ("tenant_id","addon_id");--> statement-breakpoint
-- Every row accepted by the previous constraint satisfies the expanded one.
-- NOT VALID checks all new writes without scanning financial history during the swap.
ALTER TABLE "order_reseller_terms" ADD CONSTRAINT "order_reseller_terms_fixed_price_check" CHECK (NOT fixed_price OR (layer IN ('TIER', 'OVERRIDE') AND percent IS NULL AND cost_amount < list_amount)) NOT VALID;
