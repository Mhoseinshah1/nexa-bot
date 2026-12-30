ALTER TABLE "dp_supplier_mappings" ADD COLUMN "available" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "dp_supplier_mappings" ADD COLUMN "priority" integer DEFAULT 100 NOT NULL;--> statement-breakpoint
ALTER TABLE "dp_supplier_purchases" ADD COLUMN "simulation" text;--> statement-breakpoint
ALTER TABLE "dp_supplier_mappings" ADD CONSTRAINT "dp_supplier_mappings_priority_check" CHECK ("dp_supplier_mappings"."priority" BETWEEN 1 AND 9999) NOT VALID;--> statement-breakpoint
ALTER TABLE "dp_supplier_purchases" ADD CONSTRAINT "dp_supplier_purchases_simulation_check" CHECK (simulation IN ('UNKNOWN', 'DELIVERY_PENDING', 'DELIVERED', 'REJECTED', 'MANUAL_REVIEW', 'REFUNDED', 'CANCELLED', 'RATE_LIMITED')) NOT VALID;