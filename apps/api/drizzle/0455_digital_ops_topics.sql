ALTER TABLE "ops_log_topics" DROP CONSTRAINT "ops_log_topics_state_check";--> statement-breakpoint
ALTER TABLE "ops_log_topics" ADD COLUMN "creation_asked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ops_log_topics" ADD COLUMN "mapped_by_admin_id" uuid;--> statement-breakpoint
ALTER TABLE "ops_log_topics" ADD CONSTRAINT "ops_log_topics_mapped_admin_fk" FOREIGN KEY ("tenant_id","mapped_by_admin_id") REFERENCES "public"."admins"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops_log_topics" ADD CONSTRAINT "ops_log_topics_state_check" CHECK (state IN ('PENDING', 'READY', 'MISSING', 'UNKNOWN'));--> statement-breakpoint
-- A creation claim that is held at the moment of the upgrade may have reached Telegram already.
-- It is marked as asked, so it becomes a decision for an administrator and never a second topic.
-- Nothing here calls Telegram: missing topics are created by the worker after the upgrade.
UPDATE "ops_log_topics" SET "creation_asked_at" = "updated_at"
 WHERE "creation_claim_token" IS NOT NULL AND "state" <> 'READY';
