ALTER TABLE "provisioning_operations" ADD COLUMN "pending_duration_days" integer;--> statement-breakpoint
-- Existing rows have a NULL marker. Enforce the check on writes without scanning them.
ALTER TABLE "provisioning_operations" ADD CONSTRAINT "provisioning_operations_pending_duration_check" CHECK (pending_duration_days IS NULL OR (type = 'ADD_TIME' AND pending_duration_days BETWEEN 1 AND 3650)) NOT VALID;
