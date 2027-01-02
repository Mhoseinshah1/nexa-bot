ALTER TABLE "support_admin_interpretations" ADD COLUMN "shadow" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "emergency_grants" ADD COLUMN "told_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "rickpanel_tickets" ADD COLUMN "person_since" timestamp with time zone;