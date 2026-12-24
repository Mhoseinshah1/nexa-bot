ALTER TABLE "panels" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "panels" ADD COLUMN "deleted_by" uuid;--> statement-breakpoint
ALTER TABLE "panels" ADD CONSTRAINT "panels_deleted_check" CHECK ((deleted_at IS NULL) = (deleted_by IS NULL) AND (deleted_at IS NULL OR status = 'ARCHIVED'));