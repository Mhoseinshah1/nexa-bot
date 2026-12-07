ALTER TABLE "customer_notifications" ADD COLUMN "screen_settling_ms" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "telegram_wizards" ADD COLUMN "acknowledged_edit_version" integer;