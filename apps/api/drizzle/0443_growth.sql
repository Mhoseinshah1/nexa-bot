CREATE TABLE "campaign_links" (
	"tenant_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"bot_instance_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"active" boolean NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"created_by_admin_id" uuid NOT NULL,
	CONSTRAINT "campaign_links_tenant_id_id_pk" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "campaign_links_code_check" CHECK (code ~ '^[a-z0-9]{10}$')
);
--> statement-breakpoint
ALTER TABLE "campaign_links" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "campaign_touches" (
	"tenant_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"link_id" uuid NOT NULL,
	"surface" text NOT NULL,
	"touched_at" timestamp with time zone NOT NULL,
	CONSTRAINT "campaign_touches_tenant_id_customer_id_link_id_touched_at_pk" PRIMARY KEY("tenant_id","customer_id","link_id","touched_at"),
	CONSTRAINT "campaign_touches_surface_check" CHECK (surface IN ('TELEGRAM', 'MINIAPP'))
);
--> statement-breakpoint
ALTER TABLE "campaign_touches" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "funnel_observations" (
	"tenant_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"stage" text NOT NULL,
	"surface" text NOT NULL,
	"day" date NOT NULL,
	"observed_at" timestamp with time zone NOT NULL,
	CONSTRAINT "funnel_observations_tenant_id_customer_id_stage_surface_day_pk" PRIMARY KEY("tenant_id","customer_id","stage","surface","day"),
	CONSTRAINT "funnel_observations_stage_check" CHECK (stage IN ('ENTRY', 'PRODUCT_VIEW', 'PLAN_SELECTED')),
	CONSTRAINT "funnel_observations_surface_check" CHECK (surface IN ('TELEGRAM', 'MINIAPP'))
);
--> statement-breakpoint
ALTER TABLE "funnel_observations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "growth_settings" (
	"tenant_id" uuid PRIMARY KEY NOT NULL,
	"retention_days" integer,
	"funnel_since" timestamp with time zone,
	"attribution_since" timestamp with time zone,
	"attribution_window_hours" integer,
	"recovery_enabled" boolean NOT NULL,
	"recovery_max_messages" integer,
	"recovery_per_days" integer,
	"version" integer NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "growth_settings_configured_check" CHECK (((funnel_since IS NULL AND attribution_since IS NULL) OR retention_days IS NOT NULL)
          AND (attribution_since IS NULL OR attribution_window_hours IS NOT NULL)
          AND (NOT recovery_enabled OR (recovery_max_messages IS NOT NULL AND recovery_per_days IS NOT NULL))),
	CONSTRAINT "growth_settings_positive_check" CHECK (version >= 1 AND COALESCE(retention_days, 1) >= 1 AND COALESCE(attribution_window_hours, 1) >= 1
          AND COALESCE(recovery_max_messages, 1) >= 1 AND COALESCE(recovery_per_days, 1) >= 1)
);
--> statement-breakpoint
ALTER TABLE "growth_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "order_attributions" (
	"tenant_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"link_id" uuid NOT NULL,
	"touched_at" timestamp with time zone NOT NULL,
	"window_hours" integer NOT NULL,
	"attributed_at" timestamp with time zone NOT NULL,
	CONSTRAINT "order_attributions_tenant_id_order_id_pk" PRIMARY KEY("tenant_id","order_id")
);
--> statement-breakpoint
ALTER TABLE "order_attributions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "purchase_recovery_rules" (
	"tenant_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"enabled" boolean NOT NULL,
	"delay_minutes" integer NOT NULL,
	"window_minutes" integer NOT NULL,
	CONSTRAINT "purchase_recovery_rules_tenant_id_kind_pk" PRIMARY KEY("tenant_id","kind"),
	CONSTRAINT "purchase_recovery_rules_kind_check" CHECK (kind IN ('SELECTION', 'CHECKOUT', 'EXPIRED', 'INACTIVE')),
	CONSTRAINT "purchase_recovery_rules_times_check" CHECK (delay_minutes >= 1 AND window_minutes >= 1)
);
--> statement-breakpoint
ALTER TABLE "purchase_recovery_rules" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "customer_notifications" DROP CONSTRAINT "customer_notifications_kind_check";--> statement-breakpoint
ALTER TABLE "campaign_links" ADD CONSTRAINT "campaign_links_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaign_links" ADD CONSTRAINT "campaign_links_bot_fk" FOREIGN KEY ("tenant_id","bot_instance_id") REFERENCES "public"."bot_instances"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaign_touches" ADD CONSTRAINT "campaign_touches_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaign_touches" ADD CONSTRAINT "campaign_touches_customer_fk" FOREIGN KEY ("tenant_id","customer_id") REFERENCES "public"."customers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaign_touches" ADD CONSTRAINT "campaign_touches_link_fk" FOREIGN KEY ("tenant_id","link_id") REFERENCES "public"."campaign_links"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "funnel_observations" ADD CONSTRAINT "funnel_observations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "funnel_observations" ADD CONSTRAINT "funnel_observations_customer_fk" FOREIGN KEY ("tenant_id","customer_id") REFERENCES "public"."customers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "growth_settings" ADD CONSTRAINT "growth_settings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_attributions" ADD CONSTRAINT "order_attributions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_attributions" ADD CONSTRAINT "order_attributions_order_fk" FOREIGN KEY ("tenant_id","order_id") REFERENCES "public"."orders"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_attributions" ADD CONSTRAINT "order_attributions_link_fk" FOREIGN KEY ("tenant_id","link_id") REFERENCES "public"."campaign_links"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_recovery_rules" ADD CONSTRAINT "purchase_recovery_rules_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "campaign_links_code_key" ON "campaign_links" USING btree ("tenant_id","code");--> statement-breakpoint
CREATE INDEX "campaign_touches_time_idx" ON "campaign_touches" USING btree ("tenant_id","touched_at");--> statement-breakpoint
CREATE INDEX "funnel_observations_time_idx" ON "funnel_observations" USING btree ("tenant_id","observed_at");--> statement-breakpoint
CREATE INDEX "order_attributions_link_idx" ON "order_attributions" USING btree ("tenant_id","link_id","attributed_at");--> statement-breakpoint
ALTER TABLE "customer_notifications" ADD CONSTRAINT "customer_notifications_kind_check" CHECK (kind IN ('PAYMENT_REJECTED', 'PAYMENT_EXPIRED', 'ORDER_EXPIRED', 'SERVICE_ACTION_SUCCEEDED', 'SERVICE_ACTION_FAILED', 'SERVICE_PROVISION_DELAYED', 'PAYMENT_TRANSFER_RECORDED', 'ORDER_CANCELLED', 'DIGITAL_ORDER_DELIVERED', 'DIGITAL_STARS_REFUND_COMPLETED', 'WALLET_TOPUP_CREDITED', 'ORDER_REFUNDED_TO_WALLET', 'SERVICE_EXPIRY_FIRST', 'SERVICE_EXPIRY_SECOND', 'SERVICE_EXPIRED', 'SERVICE_USAGE_FIRST', 'SERVICE_USAGE_SECOND', 'SERVICE_USAGE_FINAL', 'TRIAL_NOT_DELIVERED', 'RECEIPT_CREDITED_TO_WALLET', 'WALLET_TOPUP_GIFT_CREDITED', 'GATEWAY_LATE_PAYMENT_CREDITED', 'REFUND_COMPLETED', 'GATEWAY_PAYMENT_FAILED', 'SERVICE_REFUND_REQUEST_REGISTERED', 'SERVICE_REFUND_REQUEST_APPROVED', 'SERVICE_REFUND_REQUEST_REJECTED', 'SERVICE_TRANSFER_RECEIVED', 'TICKET_REPLY', 'SERVICE_EXPIRY_EARLY', 'SERVICE_EXPIRY_DAY', 'WALLET_LOW_BALANCE', 'PAYMENT_PENDING_REMINDER', 'ORDER_PENDING_REMINDER', 'TICKET_REPLY_ATTACHMENT', 'SERVICE_RENEWED', 'RESELLER_MINIMUM_REMINDER', 'RESELLER_MINIMUM_ACHIEVED', 'WALLET_MASS_CREDITED', 'SERVICE_GIFT_APPLIED', 'DIRECT_MESSAGE', 'DIRECT_MESSAGE_MEDIA', 'INCIDENT_NOTICE', 'WALLET_ADMIN_CREDITED', 'WALLET_ADMIN_DEBITED', 'REFERRAL_COMMISSION_CREDITED', 'ACCOUNT_UNBLOCKED', 'SERVICE_TRAFFIC_ADDED', 'SERVICE_TIME_ADDED', 'SERVICE_AUTO_RENEW_FUNDS_SHORT', 'SERVICE_AUTO_RENEW_PRICE_CHANGED', 'RESELLER_EXPIRED', 'SERVICE_AUTO_DELETE_WARNING', 'RESELLER_REQUEST_MESSAGE', 'RESELLER_REQUEST_DECISION', 'HOSTED_BOT_ACTIVATION_LINK', 'HOSTED_BOT_FEE_SHORT', 'RESELLER_WEB_NEW_DEVICE', 'RESELLER_WEB_EXPIRING_DIGEST', 'RESELLER_WEB_DAILY_SALES', 'RECOVERY_SELECTION', 'RECOVERY_CHECKOUT', 'RECOVERY_EXPIRED', 'RECOVERY_INACTIVE')) NOT VALID;--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "campaign_links" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "campaign_touches" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "funnel_observations" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "growth_settings" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "order_attributions" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "purchase_recovery_rules" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));--> statement-breakpoint
ALTER TABLE "customer_notifications" VALIDATE CONSTRAINT "customer_notifications_kind_check";
