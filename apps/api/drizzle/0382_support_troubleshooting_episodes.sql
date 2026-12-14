CREATE TABLE "support_troubleshooting_episodes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"conversation_id" uuid,
	"ticket_id" uuid,
	"control_epoch" integer NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"selected_service_id" uuid,
	"evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"offered_service_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"selection_hash" text,
	"selection_expires_at" timestamp with time zone,
	"opened_at" timestamp with time zone NOT NULL,
	"last_activity_at" timestamp with time zone NOT NULL,
	"closed_at" timestamp with time zone,
	CONSTRAINT "support_troubleshooting_episodes_scope_check" CHECK (num_nonnulls(conversation_id, ticket_id) = 1 AND control_epoch >= 0 AND version >= 1),
	CONSTRAINT "support_troubleshooting_episodes_evidence_check" CHECK (jsonb_typeof(evidence) = 'object' AND octet_length(evidence::text) <= 8192),
	CONSTRAINT "support_troubleshooting_episodes_selection_check" CHECK ((selection_hash IS NULL AND selection_expires_at IS NULL AND cardinality(offered_service_ids) = 0)
        OR (selection_hash IS NOT NULL AND selection_hash ~ '^[a-f0-9]{64}$'
          AND selection_expires_at IS NOT NULL AND cardinality(offered_service_ids) BETWEEN 1 AND 5
          AND array_position(offered_service_ids, NULL) IS NULL AND closed_at IS NULL)),
	CONSTRAINT "support_troubleshooting_episodes_clock_check" CHECK (last_activity_at >= opened_at AND (closed_at IS NULL OR closed_at >= opened_at))
);
--> statement-breakpoint
ALTER TABLE "support_troubleshooting_episodes" ADD CONSTRAINT "support_troubleshooting_episodes_tenant_id_customer_id_customers_tenant_id_id_fk" FOREIGN KEY ("tenant_id","customer_id") REFERENCES "public"."customers"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_troubleshooting_episodes" ADD CONSTRAINT "support_troubleshooting_episodes_tenant_id_conversation_id_business_conversations_tenant_id_id_fk" FOREIGN KEY ("tenant_id","conversation_id") REFERENCES "public"."business_conversations"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_troubleshooting_episodes" ADD CONSTRAINT "support_troubleshooting_episodes_tenant_id_ticket_id_tickets_tenant_id_id_fk" FOREIGN KEY ("tenant_id","ticket_id") REFERENCES "public"."tickets"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "support_troubleshooting_episodes_business_open_idx" ON "support_troubleshooting_episodes" USING btree ("tenant_id","conversation_id","control_epoch") WHERE conversation_id IS NOT NULL AND closed_at IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "support_troubleshooting_episodes_ticket_open_idx" ON "support_troubleshooting_episodes" USING btree ("tenant_id","ticket_id","control_epoch") WHERE ticket_id IS NOT NULL AND closed_at IS NULL;--> statement-breakpoint
CREATE INDEX "support_troubleshooting_episodes_retention_idx" ON "support_troubleshooting_episodes" USING btree ("tenant_id","last_activity_at","id");