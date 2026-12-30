CREATE TABLE "dp_rehearsal_policies" (
	"tenant_id" uuid NOT NULL,
	"currency" text NOT NULL,
	"revision" uuid NOT NULL,
	"admin_id" uuid NOT NULL,
	"enabled" boolean NOT NULL,
	"budget_minor" bigint NOT NULL,
	"offers" jsonb NOT NULL,
	"scenario" text NOT NULL,
	"manual_fallback" boolean NOT NULL,
	"effective_at" timestamp with time zone NOT NULL,
	CONSTRAINT "dp_rehearsal_policies_tenant_id_currency_pk" PRIMARY KEY("tenant_id","currency"),
	CONSTRAINT "dp_rehearsal_policy_currency_check" CHECK (currency IN ('IRT', 'IRR', 'USD', 'EUR', 'USDT')),
	CONSTRAINT "dp_rehearsal_policy_scenario_check" CHECK (scenario IN ('SUCCESS', 'TIMEOUT', 'DELAYED', 'REJECTION', 'THROTTLED')),
	CONSTRAINT "dp_rehearsal_policy_shape_check" CHECK (budget_minor > 0 AND jsonb_array_length(offers) BETWEEN 1 AND 100)
);
--> statement-breakpoint
ALTER TABLE "dp_rehearsal_policies" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "dp_rehearsals" (
	"tenant_id" uuid NOT NULL,
	"intent_id" uuid NOT NULL,
	"step_id" uuid NOT NULL,
	"revision" uuid NOT NULL,
	"mapping_id" uuid NOT NULL,
	"supplier_name" text NOT NULL,
	"sku" text NOT NULL,
	"hybrid" boolean NOT NULL,
	"quantity" integer NOT NULL,
	"currency" text NOT NULL,
	"total_minor" bigint NOT NULL,
	"state" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "dp_rehearsals_tenant_id_intent_id_pk" PRIMARY KEY("tenant_id","intent_id"),
	CONSTRAINT "dp_rehearsal_step_key" UNIQUE("tenant_id","step_id"),
	CONSTRAINT "dp_rehearsal_state_check" CHECK (state IN ('RESERVED', 'STOPPED', 'LIMIT_REACHED', 'MANUAL_ACCEPTED', 'UNKNOWN', 'DELIVERY_PENDING', 'DELIVERED', 'REJECTED', 'MANUAL_REVIEW', 'REFUNDED', 'CANCELLED', 'RATE_LIMITED')),
	CONSTRAINT "dp_rehearsal_currency_check" CHECK (currency IN ('IRT', 'IRR', 'USD', 'EUR', 'USDT')),
	CONSTRAINT "dp_rehearsal_terms_check" CHECK (total_minor > 0 AND quantity BETWEEN 1 AND 100000)
);
--> statement-breakpoint
ALTER TABLE "dp_rehearsals" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "dp_rehearsal_policies" ADD CONSTRAINT "dp_rehearsal_policy_owner_fk" FOREIGN KEY ("tenant_id","admin_id") REFERENCES "public"."admins"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dp_rehearsals" ADD CONSTRAINT "dp_rehearsal_step_fk" FOREIGN KEY ("tenant_id","step_id") REFERENCES "public"."dp_manual_steps"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dp_rehearsals" ADD CONSTRAINT "dp_rehearsal_policy_fk" FOREIGN KEY ("tenant_id","currency") REFERENCES "public"."dp_rehearsal_policies"("tenant_id","currency") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "dp_rehearsal_due_idx" ON "dp_rehearsals" USING btree ("tenant_id","state","intent_id");--> statement-breakpoint
CREATE INDEX "dp_rehearsal_budget_idx" ON "dp_rehearsals" USING btree ("tenant_id","currency","state");--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "dp_rehearsal_policies" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "dp_rehearsals" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));