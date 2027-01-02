CREATE TABLE "incident_recovery_notices" (
	"tenant_id" uuid NOT NULL,
	"incident_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"message_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "incident_recovery_notices_pk" PRIMARY KEY("tenant_id","incident_id","customer_id","channel","message_id"),
	CONSTRAINT "incident_recovery_notices_channel_check" CHECK (channel IN ('BUSINESS', 'TICKET'))
);
--> statement-breakpoint
ALTER TABLE "incident_recovery_notices" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "incident_recovery_notices" ADD CONSTRAINT "incident_recovery_notices_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_recovery_notices" ADD CONSTRAINT "incident_recovery_notices_incident_fk" FOREIGN KEY ("tenant_id","incident_id") REFERENCES "public"."incidents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_recovery_notices" ADD CONSTRAINT "incident_recovery_notices_customer_fk" FOREIGN KEY ("tenant_id","customer_id") REFERENCES "public"."customers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "rickpanel_ticket_messages_notice_idx" ON "rickpanel_ticket_messages" USING btree ("tenant_id","ticket_message_id") WHERE ticket_message_id IS NOT NULL;--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "incident_recovery_notices" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));