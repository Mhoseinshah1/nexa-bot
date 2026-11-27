-- The previous CHECK implies this weaker CHECK for every historical row.
-- Enforce it on writes without rescanning the table in the migration transaction.
ALTER TABLE "gateway_invoices" DROP CONSTRAINT "gateway_invoices_tetrapay_check";--> statement-breakpoint
ALTER TABLE "gateway_invoices" ADD CONSTRAINT "gateway_invoices_tetrapay_check" CHECK (provider <> 'TETRAPAY' OR (provider_unit = 'IRR' AND conversion_policy = 'SAME_UNIT' AND provider_order_id ~ '^[A-Za-z0-9_.:-]{1,64}$')) NOT VALID;
