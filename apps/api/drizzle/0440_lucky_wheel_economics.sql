ALTER TABLE "lucky_wheel_awards" ADD COLUMN "non_delivery_confirmed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "lucky_wheel_configs" ADD COLUMN "budget_daily_minor" bigint;--> statement-breakpoint
ALTER TABLE "lucky_wheel_configs" ADD COLUMN "budget_monthly_minor" bigint;--> statement-breakpoint
ALTER TABLE "lucky_wheel_configs" ADD COLUMN "budget_currency" text;--> statement-breakpoint
ALTER TABLE "lucky_wheel_test_awards" ADD COLUMN "scenario" text;--> statement-breakpoint
CREATE INDEX "lucky_wheel_awards_period_idx" ON "lucky_wheel_awards" USING btree ("tenant_id","created_at") WHERE prize->>'kind' <> 'NONE';--> statement-breakpoint
ALTER TABLE "lucky_wheel_awards" ADD CONSTRAINT "lucky_wheel_awards_non_delivery_check" CHECK (NOT non_delivery_confirmed OR resolution IS NOT DISTINCT FROM 'CLOSED');--> statement-breakpoint
ALTER TABLE "lucky_wheel_configs" ADD CONSTRAINT "lucky_wheel_configs_budget_check" CHECK ((budget_currency IS NULL) = (budget_daily_minor IS NULL AND budget_monthly_minor IS NULL)
        AND coalesce(budget_daily_minor, 1) > 0 AND coalesce(budget_monthly_minor, 1) > 0);--> statement-breakpoint
ALTER TABLE "lucky_wheel_test_awards" ADD CONSTRAINT "lucky_wheel_test_awards_scenario_check" CHECK (scenario IS NULL OR scenario IN ('SUCCESS', 'PROVIDER_FAILURE', 'UNKNOWN_RESULT', 'BUDGET_EXHAUSTED', 'QUOTA_EXHAUSTED', 'NO_ELIGIBLE_SERVICE'));