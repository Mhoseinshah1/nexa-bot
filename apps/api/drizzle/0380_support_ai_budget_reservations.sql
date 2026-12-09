CREATE TABLE "support_ai_budget_periods" (
	"scope_key" text NOT NULL,
	"cadence" text NOT NULL,
	"period_start" date NOT NULL,
	"cap_micros" bigint,
	"spent_micros" numeric(30, 0) DEFAULT '0' NOT NULL,
	"reserved_micros" numeric(30, 0) DEFAULT '0' NOT NULL,
	CONSTRAINT "support_ai_budget_periods_scope_key_cadence_period_start_pk" PRIMARY KEY("scope_key","cadence","period_start"),
	CONSTRAINT "support_ai_budget_periods_scope_check" CHECK (scope_key = 'installation' OR scope_key ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'),
	CONSTRAINT "support_ai_budget_periods_cadence_check" CHECK (cadence IN ('MONTH', 'DAY') AND (cadence = 'DAY' OR extract(day from period_start) = 1)),
	CONSTRAINT "support_ai_budget_periods_amounts_check" CHECK (spent_micros >= 0 AND reserved_micros >= 0 AND (cap_micros IS NULL OR cap_micros >= 0))
);
--> statement-breakpoint
ALTER TABLE "support_ai_budget_periods" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "support_ai_budget_reservations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"price_id" uuid NOT NULL,
	"installation_local_day" date NOT NULL,
	"tenant_local_day" date NOT NULL,
	"reserved_micros" bigint NOT NULL,
	"charged_micros" bigint,
	"state" text DEFAULT 'RESERVED' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "support_ai_budget_reservations_amounts_check" CHECK (reserved_micros >= 0 AND charged_micros >= 0),
	CONSTRAINT "support_ai_budget_reservations_state_check" CHECK ((state = 'RESERVED' AND charged_micros IS NULL AND completed_at IS NULL)
        OR (completed_at IS NOT NULL AND charged_micros IS NOT NULL AND (
          state = 'SETTLED' OR (state = 'UNCERTAIN' AND charged_micros = reserved_micros)
          OR (state = 'RELEASED' AND charged_micros = 0)
        )))
);
--> statement-breakpoint
ALTER TABLE "support_ai_budget_reservations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "support_ai_budget_reservations" ADD CONSTRAINT "support_ai_budget_reservations_price_id_support_ai_model_prices_id_fk" FOREIGN KEY ("price_id") REFERENCES "public"."support_ai_model_prices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "support_ai_budget_reservations_tenant_idx" ON "support_ai_budget_reservations" USING btree ("tenant_id","id");--> statement-breakpoint
CREATE INDEX "support_ai_budget_reservations_expiry_idx" ON "support_ai_budget_reservations" USING btree ("expires_at","id") WHERE state = 'RESERVED';--> statement-breakpoint
CREATE POLICY "support_ai_budget_periods_system_path" ON "support_ai_budget_periods" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path())) WITH CHECK ((SELECT nexa_rls_system_path()));--> statement-breakpoint
CREATE POLICY "support_ai_budget_reservations_system_path" ON "support_ai_budget_reservations" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path())) WITH CHECK ((SELECT nexa_rls_system_path()));