ALTER TABLE "support_ai_budget_reservations" ADD COLUMN "technical" boolean;--> statement-breakpoint
ALTER TABLE "support_ai_runs" ADD COLUMN "technical_route" boolean;--> statement-breakpoint
-- The prior validated scope constraint implies the wider one for every existing row.
ALTER TABLE "support_ai_budget_periods" DROP CONSTRAINT "support_ai_budget_periods_scope_check";--> statement-breakpoint
ALTER TABLE "support_ai_budget_periods" ADD CONSTRAINT "support_ai_budget_periods_scope_check" CHECK (scope_key = 'installation'
        OR scope_key ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
        OR (cadence = 'DAY' AND scope_key ~ '^technical:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$')) NOT VALID;
