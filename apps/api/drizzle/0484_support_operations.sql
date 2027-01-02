CREATE TABLE "incident_customers" (
	"tenant_id" uuid NOT NULL,
	"incident_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"thread_id" uuid NOT NULL,
	"source" text NOT NULL,
	"state" text NOT NULL,
	"incident_version" integer NOT NULL,
	"outbound_id" uuid,
	"ticket_message_id" uuid,
	"linked_by_admin_id" uuid,
	"intake_at" timestamp with time zone,
	"recovered_at" timestamp with time zone,
	"recovery_told_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "incident_customers_pk" PRIMARY KEY("tenant_id","incident_id","customer_id"),
	CONSTRAINT "incident_customers_channel_check" CHECK (channel IN ('BUSINESS', 'TICKET')),
	CONSTRAINT "incident_customers_source_check" CHECK (source IN ('REPLY', 'OVERDUE_INTAKE', 'OPERATOR', 'REPORT')),
	CONSTRAINT "incident_customers_state_check" CHECK (state IN ('PENDING', 'POSSIBLE', 'WAITING', 'RECOVERED', 'HUMAN_OWNED'))
);
--> statement-breakpoint
ALTER TABLE "incident_customers" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "incident_followup_recipients" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"followup_id" uuid NOT NULL,
	"incident_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"round" integer NOT NULL,
	"channel" text NOT NULL,
	"thread_id" uuid NOT NULL,
	"newest_inbound_id" uuid,
	"state" text DEFAULT 'FROZEN' NOT NULL,
	"reason" text,
	"outbound_id" uuid,
	"ticket_message_id" uuid,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "incident_followup_recipients_state_check" CHECK (state IN ('FROZEN', 'QUEUED', 'SENT', 'SUPPRESSED', 'FAILED', 'UNKNOWN')),
	CONSTRAINT "incident_followup_recipients_reason_check" CHECK (reason IS NULL OR reason IN ('NOT_INFORMED', 'RECOVERED', 'HUMAN_OWNED', 'OPTED_OUT', 'BLOCKED', 'THREAD_CLOSED', 'WINDOW_CLOSED', 'NEW_MESSAGE', 'CHANNEL_UNAVAILABLE', 'AUTOMATION_OFF', 'ALREADY_TOLD', 'OTHER_INCIDENT', 'INCIDENT_CHANGED', 'SERVICE_CHANGED', 'PERMISSION_LOST', 'CANCELLED')),
	CONSTRAINT "incident_followup_recipients_channel_check" CHECK (channel IN ('BUSINESS', 'TICKET'))
);
--> statement-breakpoint
ALTER TABLE "incident_followup_recipients" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "incident_followups" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"incident_id" uuid NOT NULL,
	"incident_version" integer NOT NULL,
	"round" integer NOT NULL,
	"body" text NOT NULL,
	"body_hash" text NOT NULL,
	"excluded" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"recipient_count" integer NOT NULL,
	"state" text NOT NULL,
	"stop_reason" text,
	"created_by_admin_id" uuid NOT NULL,
	"approved_by_admin_id" uuid,
	"approved_surface" text,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"approved_at" timestamp with time zone,
	"start_by" timestamp with time zone,
	"finished_at" timestamp with time zone,
	CONSTRAINT "incident_followups_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "incident_followups_state_check" CHECK (state IN ('PREVIEW', 'RUNNING', 'STOPPED', 'COMPLETED', 'CANCELLED', 'EXPIRED')),
	CONSTRAINT "incident_followups_body_check" CHECK (length(body) BETWEEN 1 AND 900),
	CONSTRAINT "incident_followups_approval_check" CHECK (state NOT IN ('RUNNING','COMPLETED') OR (approved_by_admin_id IS NOT NULL AND start_by IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "incident_followups" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "incident_review_reminders" (
	"tenant_id" uuid NOT NULL,
	"incident_id" uuid NOT NULL,
	"deadline_at" timestamp with time zone NOT NULL,
	"next_at" timestamp with time zone NOT NULL,
	"last_notified_for" timestamp with time zone,
	"notified_count" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "incident_review_reminders_pk" PRIMARY KEY("tenant_id","incident_id")
);
--> statement-breakpoint
ALTER TABLE "incident_review_reminders" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "support_admin_interpretations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"admin_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"body" text NOT NULL,
	"state" text DEFAULT 'QUEUED' NOT NULL,
	"reply" jsonb,
	"bot_instance_id" uuid,
	"chat_id" text,
	"message_id" bigint,
	"attempts" integer DEFAULT 0 NOT NULL,
	"cost_micros" bigint DEFAULT 0 NOT NULL,
	"reserved_micros" bigint DEFAULT 0 NOT NULL,
	"claimed_until" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "support_admin_interpretations_state_check" CHECK (state IN ('QUEUED', 'RUNNING', 'DONE', 'FAILED')),
	CONSTRAINT "support_admin_interpretations_channel_check" CHECK (channel IN ('WEB', 'TELEGRAM'))
);
--> statement-breakpoint
ALTER TABLE "support_admin_interpretations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "support_admin_sessions" (
	"tenant_id" uuid NOT NULL,
	"admin_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"mode_active" boolean DEFAULT false NOT NULL,
	"subjects" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"last_activity_at" timestamp with time zone NOT NULL,
	CONSTRAINT "support_admin_sessions_pk" PRIMARY KEY("tenant_id","admin_id","channel"),
	CONSTRAINT "support_admin_sessions_channel_check" CHECK (channel IN ('WEB', 'TELEGRAM'))
);
--> statement-breakpoint
ALTER TABLE "support_admin_sessions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "support_admin_turns" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"admin_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"role" text NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "support_admin_turns_channel_check" CHECK (channel IN ('WEB', 'TELEGRAM')),
	CONSTRAINT "support_admin_turns_role_check" CHECK (role IN ('ADMIN','ASSISTANT')),
	CONSTRAINT "support_admin_turns_body_check" CHECK (length(body) BETWEEN 1 AND 6000)
);
--> statement-breakpoint
ALTER TABLE "support_admin_turns" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "support_contact_preferences" (
	"tenant_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"followup_opted_out_at" timestamp with time zone,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "support_contact_preferences_pk" PRIMARY KEY("tenant_id","customer_id")
);
--> statement-breakpoint
ALTER TABLE "support_contact_preferences" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "support_instructions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"body" text NOT NULL,
	"terms" text[] DEFAULT '{}'::text[] NOT NULL,
	"scope" jsonb NOT NULL,
	"scope_label" text DEFAULT '' NOT NULL,
	"lifetime" text NOT NULL,
	"incident_id" uuid,
	"expires_at" timestamp with time zone,
	"state" text DEFAULT 'ACTIVE' NOT NULL,
	"replaced_by_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by_admin_id" uuid NOT NULL,
	"ended_by_admin_id" uuid,
	"created_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	CONSTRAINT "support_instructions_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "support_instructions_kind_check" CHECK (kind IN ('SAY', 'ASK_FIRST', 'AVOID', 'PREFER', 'STYLE')),
	CONSTRAINT "support_instructions_lifetime_check" CHECK (lifetime IN ('INCIDENT', 'UNTIL', 'PERMANENT')),
	CONSTRAINT "support_instructions_state_check" CHECK (state IN ('ACTIVE', 'WITHDRAWN', 'REPLACED')),
	CONSTRAINT "support_instructions_body_check" CHECK (length(btrim(body)) BETWEEN 1 AND 400),
	CONSTRAINT "support_instructions_end_check" CHECK (CASE lifetime WHEN 'INCIDENT' THEN incident_id IS NOT NULL
            WHEN 'UNTIL' THEN expires_at IS NOT NULL ELSE expires_at IS NULL END),
	CONSTRAINT "support_instructions_ended_check" CHECK ((state = 'ACTIVE') = (ended_at IS NULL))
);
--> statement-breakpoint
ALTER TABLE "support_instructions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "support_proposals" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"admin_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"operations" jsonb NOT NULL,
	"payload_hash" text NOT NULL,
	"summary" text NOT NULL,
	"state" text DEFAULT 'PENDING' NOT NULL,
	"result" jsonb,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"decided_at" timestamp with time zone,
	CONSTRAINT "support_proposals_state_check" CHECK (state IN ('PENDING', 'APPLYING', 'CONFIRMED', 'CANCELLED', 'SUPERSEDED')),
	CONSTRAINT "support_proposals_channel_check" CHECK (channel IN ('WEB', 'TELEGRAM'))
);
--> statement-breakpoint
ALTER TABLE "support_proposals" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "support_target_aliases" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"normalized" text NOT NULL,
	"targets" jsonb NOT NULL,
	"state" text DEFAULT 'ACTIVE' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by_admin_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "support_target_aliases_state_check" CHECK (state IN ('ACTIVE', 'REMOVED')),
	CONSTRAINT "support_target_aliases_name_check" CHECK (length(btrim(name)) BETWEEN 2 AND 60)
);
--> statement-breakpoint
ALTER TABLE "support_target_aliases" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "emergency_grants" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"service_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"panel_id" uuid NOT NULL,
	"entitlement_key" text NOT NULL,
	"state" text NOT NULL,
	"result_code" text,
	"actor_kind" text NOT NULL,
	"actor_admin_id" uuid,
	"channel" text NOT NULL,
	"thread_id" uuid,
	"requested_at" timestamp with time zone NOT NULL,
	"settled_at" timestamp with time zone,
	CONSTRAINT "emergency_grants_state_check" CHECK (state IN ('REQUESTED', 'CONFIRMED', 'DENIED', 'UNCERTAIN')),
	CONSTRAINT "emergency_grants_actor_check" CHECK (actor_kind IN ('ADMIN','SYSTEM'))
);
--> statement-breakpoint
ALTER TABLE "emergency_grants" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "rickpanel_support_configs" (
	"tenant_id" uuid NOT NULL,
	"panel_id" uuid NOT NULL,
	"sync_enabled" boolean DEFAULT false NOT NULL,
	"assist_enabled" boolean DEFAULT false NOT NULL,
	"auto_reply_enabled" boolean DEFAULT false NOT NULL,
	"words_enabled" boolean DEFAULT false NOT NULL,
	"delivery_choice" text DEFAULT 'LINK' NOT NULL,
	"emergency_mode" text DEFAULT 'OFF' NOT NULL,
	"sync_from" timestamp with time zone,
	"read_side_effect_acknowledged_at" timestamp with time zone,
	"next_sync_at" timestamp with time zone,
	"claimed_until" timestamp with time zone,
	"last_sync_at" timestamp with time zone,
	"failures" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "rickpanel_support_configs_pk" PRIMARY KEY("tenant_id","panel_id"),
	CONSTRAINT "rickpanel_support_configs_delivery_check" CHECK (delivery_choice IN ('LINK', 'PHRASE', 'BOTH')),
	CONSTRAINT "rickpanel_support_configs_emergency_check" CHECK (emergency_mode IN ('OFF', 'STAFF', 'AUTOMATIC')),
	CONSTRAINT "rickpanel_support_configs_sync_check" CHECK (NOT sync_enabled OR (sync_from IS NOT NULL AND read_side_effect_acknowledged_at IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "rickpanel_support_configs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "rickpanel_ticket_messages" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"rickpanel_ticket_id" uuid NOT NULL,
	"remote_id" bigint,
	"sender" text NOT NULL,
	"body" text NOT NULL,
	"attachments" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"ticket_message_id" uuid,
	"state" text,
	"created_by_admin_id" uuid,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"claimed_until" timestamp with time zone,
	"failure_code" text,
	"idempotency_key" text,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "rickpanel_ticket_messages_sender_check" CHECK (sender IN ('CUSTOMER','STAFF','ASSISTANT')),
	CONSTRAINT "rickpanel_ticket_messages_state_check" CHECK (state IS NULL OR state IN ('PENDING', 'SENDING', 'SENT', 'DROPPED', 'FAILED', 'UNKNOWN')),
	CONSTRAINT "rickpanel_ticket_messages_body_check" CHECK (length(body) <= 4000)
);
--> statement-breakpoint
ALTER TABLE "rickpanel_ticket_messages" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "rickpanel_tickets" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"panel_id" uuid NOT NULL,
	"remote_id" bigint NOT NULL,
	"subject" text NOT NULL,
	"username" text,
	"identity" text NOT NULL,
	"customer_id" uuid,
	"service_id" uuid,
	"linked_by_admin_id" uuid,
	"ticket_id" uuid,
	"status" text NOT NULL,
	"unread" boolean DEFAULT false NOT NULL,
	"last_sender" text,
	"remote_updated_at" timestamp with time zone NOT NULL,
	"synced_updated_at" timestamp with time zone,
	"sync_error" text,
	"missing_since" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "rickpanel_tickets_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "rickpanel_tickets_identity_check" CHECK (identity IN ('VERIFIED', 'MISSING', 'AMBIGUOUS', 'STALE', 'UNLINKED')),
	CONSTRAINT "rickpanel_tickets_status_check" CHECK (status IN ('open', 'closed', 'unavailable')),
	CONSTRAINT "rickpanel_tickets_link_check" CHECK (ticket_id IS NULL OR (customer_id IS NOT NULL AND service_id IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "rickpanel_tickets" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "support_ai_runs" DROP CONSTRAINT "support_ai_runs_operation_check";--> statement-breakpoint
ALTER TABLE "incident_customers" ADD CONSTRAINT "incident_customers_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_customers" ADD CONSTRAINT "incident_customers_incident_fk" FOREIGN KEY ("tenant_id","incident_id") REFERENCES "public"."incidents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_customers" ADD CONSTRAINT "incident_customers_customer_fk" FOREIGN KEY ("tenant_id","customer_id") REFERENCES "public"."customers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_followup_recipients" ADD CONSTRAINT "incident_followup_recipients_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_followup_recipients" ADD CONSTRAINT "incident_followup_recipients_batch_fk" FOREIGN KEY ("tenant_id","followup_id") REFERENCES "public"."incident_followups"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_followup_recipients" ADD CONSTRAINT "incident_followup_recipients_customer_fk" FOREIGN KEY ("tenant_id","customer_id") REFERENCES "public"."customers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_followups" ADD CONSTRAINT "incident_followups_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_followups" ADD CONSTRAINT "incident_followups_incident_fk" FOREIGN KEY ("tenant_id","incident_id") REFERENCES "public"."incidents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_review_reminders" ADD CONSTRAINT "incident_review_reminders_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_review_reminders" ADD CONSTRAINT "incident_review_reminders_incident_fk" FOREIGN KEY ("tenant_id","incident_id") REFERENCES "public"."incidents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_admin_interpretations" ADD CONSTRAINT "support_admin_interpretations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_admin_interpretations" ADD CONSTRAINT "support_admin_interpretations_admin_fk" FOREIGN KEY ("tenant_id","admin_id") REFERENCES "public"."admins"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_admin_sessions" ADD CONSTRAINT "support_admin_sessions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_admin_sessions" ADD CONSTRAINT "support_admin_sessions_admin_fk" FOREIGN KEY ("tenant_id","admin_id") REFERENCES "public"."admins"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_admin_turns" ADD CONSTRAINT "support_admin_turns_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_admin_turns" ADD CONSTRAINT "support_admin_turns_admin_fk" FOREIGN KEY ("tenant_id","admin_id") REFERENCES "public"."admins"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_contact_preferences" ADD CONSTRAINT "support_contact_preferences_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_contact_preferences" ADD CONSTRAINT "support_contact_preferences_customer_fk" FOREIGN KEY ("tenant_id","customer_id") REFERENCES "public"."customers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_instructions" ADD CONSTRAINT "support_instructions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_instructions" ADD CONSTRAINT "support_instructions_incident_fk" FOREIGN KEY ("tenant_id","incident_id") REFERENCES "public"."incidents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_instructions" ADD CONSTRAINT "support_instructions_author_fk" FOREIGN KEY ("tenant_id","created_by_admin_id") REFERENCES "public"."admins"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_proposals" ADD CONSTRAINT "support_proposals_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_proposals" ADD CONSTRAINT "support_proposals_admin_fk" FOREIGN KEY ("tenant_id","admin_id") REFERENCES "public"."admins"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_target_aliases" ADD CONSTRAINT "support_target_aliases_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "emergency_grants" ADD CONSTRAINT "emergency_grants_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "emergency_grants" ADD CONSTRAINT "emergency_grants_service_fk" FOREIGN KEY ("tenant_id","service_id") REFERENCES "public"."services"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "emergency_grants" ADD CONSTRAINT "emergency_grants_customer_fk" FOREIGN KEY ("tenant_id","customer_id") REFERENCES "public"."customers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rickpanel_support_configs" ADD CONSTRAINT "rickpanel_support_configs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rickpanel_support_configs" ADD CONSTRAINT "rickpanel_support_configs_panel_fk" FOREIGN KEY ("tenant_id","panel_id") REFERENCES "public"."panels"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rickpanel_ticket_messages" ADD CONSTRAINT "rickpanel_ticket_messages_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rickpanel_ticket_messages" ADD CONSTRAINT "rickpanel_ticket_messages_ticket_fk" FOREIGN KEY ("tenant_id","rickpanel_ticket_id") REFERENCES "public"."rickpanel_tickets"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rickpanel_tickets" ADD CONSTRAINT "rickpanel_tickets_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rickpanel_tickets" ADD CONSTRAINT "rickpanel_tickets_panel_fk" FOREIGN KEY ("tenant_id","panel_id") REFERENCES "public"."panels"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rickpanel_tickets" ADD CONSTRAINT "rickpanel_tickets_customer_fk" FOREIGN KEY ("tenant_id","customer_id") REFERENCES "public"."customers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rickpanel_tickets" ADD CONSTRAINT "rickpanel_tickets_service_fk" FOREIGN KEY ("tenant_id","service_id") REFERENCES "public"."services"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rickpanel_tickets" ADD CONSTRAINT "rickpanel_tickets_ticket_fk" FOREIGN KEY ("tenant_id","ticket_id") REFERENCES "public"."tickets"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "incident_customers_thread_idx" ON "incident_customers" USING btree ("tenant_id","channel","thread_id");--> statement-breakpoint
CREATE INDEX "incident_customers_outbound_idx" ON "incident_customers" USING btree ("tenant_id","outbound_id") WHERE outbound_id IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "incident_followup_recipients_once_key" ON "incident_followup_recipients" USING btree ("tenant_id","followup_id","customer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "incident_followup_recipients_round_key" ON "incident_followup_recipients" USING btree ("tenant_id","incident_id","customer_id","round") WHERE state IN ('QUEUED','SENT','UNKNOWN');--> statement-breakpoint
CREATE INDEX "incident_followup_recipients_due_idx" ON "incident_followup_recipients" USING btree ("tenant_id","followup_id","id") WHERE state IN ('FROZEN','QUEUED');--> statement-breakpoint
CREATE UNIQUE INDEX "incident_followups_running_key" ON "incident_followups" USING btree ("tenant_id","incident_id") WHERE state = 'RUNNING';--> statement-breakpoint
CREATE INDEX "incident_followups_incident_idx" ON "incident_followups" USING btree ("tenant_id","incident_id","created_at");--> statement-breakpoint
CREATE INDEX "support_admin_interpretations_due_idx" ON "support_admin_interpretations" USING btree ("tenant_id","created_at") WHERE state IN ('QUEUED','RUNNING');--> statement-breakpoint
CREATE INDEX "support_admin_interpretations_cost_idx" ON "support_admin_interpretations" USING btree ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "support_admin_turns_session_idx" ON "support_admin_turns" USING btree ("tenant_id","admin_id","channel","created_at","id");--> statement-breakpoint
CREATE INDEX "support_admin_turns_retention_idx" ON "support_admin_turns" USING btree ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "support_instructions_active_idx" ON "support_instructions" USING btree ("tenant_id","created_at") WHERE state = 'ACTIVE';--> statement-breakpoint
CREATE INDEX "support_instructions_incident_idx" ON "support_instructions" USING btree ("tenant_id","incident_id") WHERE incident_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX "support_proposals_pending_idx" ON "support_proposals" USING btree ("tenant_id","admin_id","expires_at") WHERE state = 'PENDING';--> statement-breakpoint
CREATE UNIQUE INDEX "support_target_aliases_name_key" ON "support_target_aliases" USING btree ("tenant_id","normalized") WHERE state = 'ACTIVE';--> statement-breakpoint
CREATE UNIQUE INDEX "emergency_grants_entitlement_key" ON "emergency_grants" USING btree ("tenant_id","service_id","entitlement_key");--> statement-breakpoint
CREATE INDEX "rickpanel_support_configs_due_idx" ON "rickpanel_support_configs" USING btree ("tenant_id","next_sync_at") WHERE sync_enabled;--> statement-breakpoint
CREATE UNIQUE INDEX "rickpanel_ticket_messages_remote_key" ON "rickpanel_ticket_messages" USING btree ("tenant_id","rickpanel_ticket_id","remote_id") WHERE remote_id IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "rickpanel_ticket_messages_idempotency_key" ON "rickpanel_ticket_messages" USING btree ("tenant_id","idempotency_key") WHERE idempotency_key IS NOT NULL;--> statement-breakpoint
CREATE INDEX "rickpanel_ticket_messages_thread_idx" ON "rickpanel_ticket_messages" USING btree ("tenant_id","rickpanel_ticket_id","created_at","id");--> statement-breakpoint
CREATE INDEX "rickpanel_ticket_messages_due_idx" ON "rickpanel_ticket_messages" USING btree ("tenant_id","next_attempt_at") WHERE state IN ('PENDING','SENDING');--> statement-breakpoint
CREATE UNIQUE INDEX "rickpanel_tickets_remote_key" ON "rickpanel_tickets" USING btree ("tenant_id","panel_id","remote_id");--> statement-breakpoint
CREATE UNIQUE INDEX "rickpanel_tickets_ticket_key" ON "rickpanel_tickets" USING btree ("tenant_id","ticket_id") WHERE ticket_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX "rickpanel_tickets_inbox_idx" ON "rickpanel_tickets" USING btree ("tenant_id","remote_updated_at","id");--> statement-breakpoint
ALTER TABLE "support_ai_runs" ADD CONSTRAINT "support_ai_runs_operation_check" CHECK (operation IN ('CONNECTION_TEST', 'ASSIST_DRAFT', 'AUTO_DECISION', 'SUMMARY', 'LEARNING_EXTRACT', 'TEST_CONSOLE', 'ADMIN_INTERPRET')) NOT VALID;--> statement-breakpoint
ALTER TABLE "support_ai_runs" VALIDATE CONSTRAINT "support_ai_runs_operation_check";--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "incident_customers" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "incident_followup_recipients" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "incident_followups" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "incident_review_reminders" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "support_admin_interpretations" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "support_admin_sessions" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "support_admin_turns" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "support_contact_preferences" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "support_instructions" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "support_proposals" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "support_target_aliases" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "emergency_grants" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "rickpanel_support_configs" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "rickpanel_ticket_messages" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "rickpanel_tickets" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));