ALTER TABLE "miniapp_appearances" ADD COLUMN "vpn_store_image" "bytea";--> statement-breakpoint
ALTER TABLE "miniapp_appearances" ADD COLUMN "digital_store_image" "bytea";--> statement-breakpoint
ALTER TABLE "miniapp_appearances" ADD CONSTRAINT "miniapp_appearances_store_image_size_check" CHECK (coalesce(octet_length("miniapp_appearances"."vpn_store_image"), 0) <= 196608
          AND coalesce(octet_length("miniapp_appearances"."digital_store_image"), 0) <= 196608);