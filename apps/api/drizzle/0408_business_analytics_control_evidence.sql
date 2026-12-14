ALTER TABLE "business_messages" ADD COLUMN "analytics_control_epoch" integer;--> statement-breakpoint
ALTER TABLE "business_outbound_messages" ADD COLUMN "feedback_at" timestamp with time zone;