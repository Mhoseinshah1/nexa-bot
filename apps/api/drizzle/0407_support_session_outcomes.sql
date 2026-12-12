CREATE TABLE "support_session_outcome_watermarks" (
	"tenant_id" uuid PRIMARY KEY NOT NULL,
	"calendar_day" date NOT NULL,
	"observed_at" timestamp with time zone NOT NULL,
	"window_start" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "support_session_outcome_watermarks" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "support_session_outcomes" (
	"tenant_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"session_key" text NOT NULL,
	"opened_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"outcome" text NOT NULL,
	"ai_involved" boolean NOT NULL,
	"human_involved" boolean NOT NULL,
	"recorded_calls" integer NOT NULL,
	"priced_calls" integer NOT NULL,
	"priced_cost_micros" bigint NOT NULL,
	"reopened_from" text,
	CONSTRAINT "support_session_outcomes_tenant_id_channel_session_key_pk" PRIMARY KEY("tenant_id","channel","session_key"),
	CONSTRAINT "support_session_outcomes_channel_check" CHECK (channel IN ('BUSINESS', 'TICKET')),
	CONSTRAINT "support_session_outcomes_outcome_check" CHECK (outcome IN ('CONFIRMED_RESOLVED_AI', 'CONFIRMED_RESOLVED_HUMAN', 'POSITIVE_FEEDBACK_ONLY', 'INFERRED_RESOLVED', 'HUMAN_RESOLVED', 'UNRESOLVED', 'REOPENED', 'UNCLASSIFIED', 'NOT_YET_MATURE')),
	CONSTRAINT "support_session_outcomes_window_check" CHECK ("support_session_outcomes"."ended_at" IS NULL OR "support_session_outcomes"."ended_at" >= "support_session_outcomes"."opened_at"),
	CONSTRAINT "support_session_outcomes_cost_check" CHECK ("support_session_outcomes"."priced_cost_micros" >= 0 AND "support_session_outcomes"."priced_calls" >= 0 AND "support_session_outcomes"."recorded_calls" >= "support_session_outcomes"."priced_calls")
);
--> statement-breakpoint
ALTER TABLE "support_session_outcomes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "support_session_outcome_watermarks" ADD CONSTRAINT "support_session_outcome_watermarks_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_session_outcomes" ADD CONSTRAINT "support_session_outcomes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "support_session_outcomes_opened_idx" ON "support_session_outcomes" USING btree ("tenant_id","opened_at");--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "support_session_outcome_watermarks" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "support_session_outcomes" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));