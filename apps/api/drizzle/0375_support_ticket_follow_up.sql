ALTER TABLE "customer_text_captures" ADD COLUMN "previous_ticket_id" uuid;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "previous_ticket_id" uuid;--> statement-breakpoint
ALTER TABLE "customer_text_captures" ADD CONSTRAINT "customer_text_captures_previous_ticket_check" CHECK (previous_ticket_id IS NULL OR purpose = 'TICKET_NEW_MESSAGE') NOT VALID;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_previous_not_self" CHECK (previous_ticket_id IS NULL OR previous_ticket_id <> id) NOT VALID;
