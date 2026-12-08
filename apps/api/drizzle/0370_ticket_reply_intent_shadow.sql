-- Validate these compatible checks after commit so old writers are not blocked by a scan.
ALTER TABLE "ticket_messages" DROP CONSTRAINT "ticket_messages_system_event_check";--> statement-breakpoint
ALTER TABLE "ticket_messages" ADD COLUMN "reply_intent" text;--> statement-breakpoint
ALTER TABLE "ticket_messages" ADD COLUMN "intent_rule" text;--> statement-breakpoint
ALTER TABLE "ticket_messages" ADD COLUMN "intent_version" integer;--> statement-breakpoint
ALTER TABLE "ticket_messages" ADD COLUMN "evidence_open" text[];--> statement-breakpoint
ALTER TABLE "ticket_messages" ADD COLUMN "alert_suppressed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "resolution_signal" text;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "resolution_signal_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "resolution_message_id" uuid;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "keep_open" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "ticket_messages" ADD CONSTRAINT "ticket_messages_reply_intent_check" CHECK (reply_intent IS NULL OR reply_intent IN ('ACKNOWLEDGEMENT', 'CONFIRMED_RESOLUTION', 'ACTIONABLE', 'UNCERTAIN')) NOT VALID;--> statement-breakpoint
ALTER TABLE "ticket_messages" ADD CONSTRAINT "ticket_messages_intent_version_check" CHECK (
      (reply_intent IS NULL AND intent_version IS NULL AND intent_rule IS NULL) OR
      (sender_type = 'CUSTOMER' AND reply_intent IS NOT NULL AND intent_version > 0
        AND intent_version IS NOT NULL AND intent_rule IS NOT NULL)
    ) NOT VALID;--> statement-breakpoint
ALTER TABLE "ticket_messages" ADD CONSTRAINT "ticket_messages_system_event_check" CHECK (system_event IS NULL OR system_event IN ('CLOSED_BY_CUSTOMER', 'CLOSED_BY_SUPPORT', 'REOPENED_BY_SUPPORT', 'ESCALATED_FROM_BUSINESS_CHAT', 'AUTO_CLOSED', 'REOPENED_BY_CUSTOMER')) NOT VALID;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_resolution_signal_check" CHECK (resolution_signal IS NULL OR resolution_signal IN ('POSITIVE_FEEDBACK', 'CUSTOMER_CONFIRMED')) NOT VALID;