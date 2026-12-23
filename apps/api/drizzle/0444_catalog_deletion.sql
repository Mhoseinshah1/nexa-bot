ALTER TABLE "products" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "service_addon_rates" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "service_addons" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_deleted_check" CHECK (deleted_at IS NULL OR status = 'INACTIVE');--> statement-breakpoint
ALTER TABLE "service_addon_rates" ADD CONSTRAINT "service_addon_rates_deleted_check" CHECK (deleted_at IS NULL OR NOT active);--> statement-breakpoint
ALTER TABLE "service_addons" ADD CONSTRAINT "service_addons_deleted_check" CHECK (deleted_at IS NULL OR status = 'INACTIVE');