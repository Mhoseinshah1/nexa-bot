ALTER TABLE "orders" DROP CONSTRAINT "orders_origin_check";--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_service_attachment_shape_check" CHECK (origin <> 'SERVICE_ATTACHMENT' OR (purpose = 'NEW_SERVICE' AND state = 'PAID'
          AND source = 'NEXA' AND subtotal_amount = 0 AND discount_amount = 0
          AND total_amount = 0 AND discount_code IS NULL)) NOT VALID;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_origin_check" CHECK (origin IN ('STANDARD', 'LEGACY_ADOPTION', 'LEGACY_HISTORY', 'SERVICE_ATTACHMENT')) NOT VALID;--> statement-breakpoint
ALTER TABLE "orders" VALIDATE CONSTRAINT "orders_service_attachment_shape_check";--> statement-breakpoint
ALTER TABLE "orders" VALIDATE CONSTRAINT "orders_origin_check";
