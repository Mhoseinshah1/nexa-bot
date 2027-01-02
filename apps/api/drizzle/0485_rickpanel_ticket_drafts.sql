CREATE TABLE "rickpanel_ticket_drafts" (
	"tenant_id" uuid NOT NULL,
	"rickpanel_ticket_id" uuid NOT NULL,
	"state" text NOT NULL,
	"body" text,
	"source_message_id" uuid NOT NULL,
	"requested_by_admin_id" uuid NOT NULL,
	"failure_code" text,
	"claimed_until" timestamp with time zone,
	"requested_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "rickpanel_ticket_drafts_pk" PRIMARY KEY("tenant_id","rickpanel_ticket_id"),
	CONSTRAINT "rickpanel_ticket_drafts_state_check" CHECK (state IN ('QUEUED', 'READY', 'FAILED'))
);
--> statement-breakpoint
ALTER TABLE "rickpanel_ticket_drafts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "rickpanel_ticket_drafts" ADD CONSTRAINT "rickpanel_ticket_drafts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rickpanel_ticket_drafts" ADD CONSTRAINT "rickpanel_ticket_drafts_ticket_fk" FOREIGN KEY ("tenant_id","rickpanel_ticket_id") REFERENCES "public"."rickpanel_tickets"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "rickpanel_ticket_drafts_due_idx" ON "rickpanel_ticket_drafts" USING btree ("tenant_id","requested_at") WHERE state = 'QUEUED';--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "rickpanel_ticket_drafts" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));