CREATE TABLE "service_addon_rates" (
	"tenant_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"active" boolean DEFAULT false NOT NULL,
	"panel_id" uuid,
	"product_id" uuid,
	"unit_price" bigint NOT NULL,
	"currency" text NOT NULL,
	"min_quantity" integer NOT NULL,
	"max_quantity" integer NOT NULL,
	"step_quantity" integer NOT NULL,
	"version" integer NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "service_addon_rates_tenant_id_id_pk" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "service_addon_rates_kind_check" CHECK (kind IN ('TRAFFIC', 'TIME')),
	CONSTRAINT "service_addon_rates_currency_check" CHECK (currency IN ('IRT', 'IRR')),
	CONSTRAINT "service_addon_rates_quantity_check" CHECK (unit_price > 0 AND version >= 1 AND min_quantity >= 1 AND step_quantity >= 1
        AND max_quantity >= min_quantity AND (max_quantity - min_quantity) % step_quantity = 0)
);
--> statement-breakpoint
ALTER TABLE "service_addon_rates" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "customer_text_captures" DROP CONSTRAINT "customer_text_captures_purpose_check";--> statement-breakpoint
ALTER TABLE "customer_text_captures" DROP CONSTRAINT "customer_text_captures_subject_check";--> statement-breakpoint
ALTER TABLE "customer_text_captures" DROP CONSTRAINT "customer_text_captures_custom_volume_check";--> statement-breakpoint
ALTER TABLE "orders" DROP CONSTRAINT "orders_purpose_check";--> statement-breakpoint
ALTER TABLE "orders" DROP CONSTRAINT "orders_product_purpose_check";--> statement-breakpoint
ALTER TABLE "orders" DROP CONSTRAINT "orders_quantity_line_check";--> statement-breakpoint
ALTER TABLE "service_commercial_actions" DROP CONSTRAINT "service_commercial_actions_kind_check";--> statement-breakpoint
ALTER TABLE "service_commercial_actions" DROP CONSTRAINT "service_commercial_actions_source_check";--> statement-breakpoint
ALTER TABLE "service_commercial_actions" DROP CONSTRAINT "service_commercial_actions_purchased_check";--> statement-breakpoint
ALTER TABLE "provisioning_operations" DROP CONSTRAINT "provisioning_operations_type_check";--> statement-breakpoint
ALTER TABLE "provisioning_operations" DROP CONSTRAINT "provisioning_operations_target_check";--> statement-breakpoint
ALTER TABLE "provisioning_operations" DROP CONSTRAINT "provisioning_operations_target_present_check";--> statement-breakpoint
ALTER TABLE "provisioning_operations" DROP CONSTRAINT "provisioning_operations_pending_duration_check";--> statement-breakpoint
ALTER TABLE "cashback_rules" DROP CONSTRAINT "cashback_rules_applies_to_check";--> statement-breakpoint
ALTER TABLE "discounts" DROP CONSTRAINT "discounts_applies_to_check";--> statement-breakpoint
ALTER TABLE "service_commercial_actions" ADD COLUMN "traffic_rate_id" uuid;--> statement-breakpoint
ALTER TABLE "service_commercial_actions" ADD COLUMN "traffic_rate_version" integer;--> statement-breakpoint
ALTER TABLE "service_commercial_actions" ADD COLUMN "traffic_unit_price" bigint;--> statement-breakpoint
ALTER TABLE "service_commercial_actions" ADD COLUMN "time_rate_id" uuid;--> statement-breakpoint
ALTER TABLE "service_commercial_actions" ADD COLUMN "time_rate_version" integer;--> statement-breakpoint
ALTER TABLE "service_commercial_actions" ADD COLUMN "time_unit_price" bigint;--> statement-breakpoint
ALTER TABLE "service_addon_rates" ADD CONSTRAINT "service_addon_rates_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_addon_rates" ADD CONSTRAINT "service_addon_rates_panel_fk" FOREIGN KEY ("tenant_id","panel_id") REFERENCES "public"."panels"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_addon_rates" ADD CONSTRAINT "service_addon_rates_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "public"."products"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "service_addon_rates_active_idx" ON "service_addon_rates" USING btree ("tenant_id","kind") WHERE active;--> statement-breakpoint
ALTER TABLE "service_commercial_actions" ADD CONSTRAINT "service_commercial_actions_traffic_rate_fk" FOREIGN KEY ("tenant_id","traffic_rate_id") REFERENCES "public"."service_addon_rates"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_commercial_actions" ADD CONSTRAINT "service_commercial_actions_time_rate_fk" FOREIGN KEY ("tenant_id","time_rate_id") REFERENCES "public"."service_addon_rates"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_text_captures" ADD CONSTRAINT "customer_text_captures_purpose_check" CHECK (purpose IN ('TOPUP_AMOUNT', 'SERVICE_SEARCH', 'SERVICE_NOTE', 'SERVICE_REFUND_REASON', 'CUSTOM_SERVICE_VOLUME', 'CUSTOM_SERVICE_DAYS', 'SERVICE_TRANSFER_RECIPIENT', 'TICKET_NEW_MESSAGE', 'TICKET_REPLY', 'SERVICE_ADDON_TRAFFIC', 'SERVICE_ADDON_TIME', 'SERVICE_ADDON_BOTH_TRAFFIC', 'SERVICE_ADDON_BOTH_TIME', 'RESELLER_REQUEST_ANSWER', 'RESELLER_REQUEST_REPLY', 'RESELLER_REQUEST_ADMIN_MESSAGE', 'RESELLER_REQUEST_ADMIN_REASON', 'GATEWAY_REFUND_CARD', 'GIFT_CARD_CODE'));--> statement-breakpoint
ALTER TABLE "customer_text_captures" ADD CONSTRAINT "customer_text_captures_subject_check" CHECK ((purpose IN ('SERVICE_NOTE', 'SERVICE_REFUND_REASON', 'CUSTOM_SERVICE_VOLUME', 'CUSTOM_SERVICE_DAYS', 'SERVICE_ADDON_TRAFFIC', 'SERVICE_ADDON_TIME', 'SERVICE_ADDON_BOTH_TRAFFIC', 'SERVICE_ADDON_BOTH_TIME', 'SERVICE_TRANSFER_RECIPIENT', 'TICKET_NEW_MESSAGE', 'TICKET_REPLY', 'GATEWAY_REFUND_CARD', 'RESELLER_REQUEST_ANSWER', 'RESELLER_REQUEST_REPLY', 'RESELLER_REQUEST_ADMIN_MESSAGE', 'RESELLER_REQUEST_ADMIN_REASON')) = (subject_id IS NOT NULL));--> statement-breakpoint
ALTER TABLE "customer_text_captures" ADD CONSTRAINT "customer_text_captures_custom_volume_check" CHECK ((purpose IN ('CUSTOM_SERVICE_DAYS', 'SERVICE_ADDON_BOTH_TIME')) = (custom_volume_units IS NOT NULL)
          AND (custom_volume_units IS NULL OR custom_volume_units > 0));--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_purpose_check" CHECK (purpose IN ('NEW_SERVICE', 'RENEW', 'ADD_TRAFFIC', 'ADD_TIME', 'TRIAL', 'WHEEL_PRIZE', 'CUSTOM_SERVICE', 'ADD_DEVICES', 'CHANGE_LOCATION', 'ADD_TRAFFIC_TIME', 'DIGITAL_PRODUCT')) NOT VALID;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_product_purpose_check" CHECK (purpose IN ('TRIAL', 'ADD_TRAFFIC', 'ADD_TIME', 'ADD_TRAFFIC_TIME') OR (product_id IS NULL) = (purpose IN ('CUSTOM_SERVICE', 'DIGITAL_PRODUCT'))) NOT VALID;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_quantity_line_check" CHECK (purpose NOT IN ('ADD_TRAFFIC', 'ADD_TIME', 'ADD_TRAFFIC_TIME', 'ADD_DEVICES', 'CHANGE_LOCATION')
          OR (purpose = 'ADD_TRAFFIC' AND line_traffic_bytes > 0 AND line_duration_days = 0)
          OR (purpose = 'ADD_TIME' AND line_duration_days > 0 AND line_traffic_bytes = 0)
          OR (purpose = 'ADD_TRAFFIC_TIME' AND line_duration_days > 0 AND line_traffic_bytes > 0)
          OR (purpose = 'ADD_DEVICES' AND line_traffic_bytes = 0 AND line_duration_days = 0
              AND line_device_limit IS NOT NULL AND line_device_limit > line_quantity)
          OR (purpose = 'CHANGE_LOCATION' AND line_traffic_bytes = 0 AND line_duration_days = 0
              AND line_device_limit IS NULL AND line_quantity = 1)) NOT VALID;--> statement-breakpoint
ALTER TABLE "service_commercial_actions" ADD CONSTRAINT "service_commercial_actions_rates_check" CHECK ((traffic_rate_id IS NULL) = (traffic_rate_version IS NULL)
          AND (traffic_rate_id IS NULL) = (traffic_unit_price IS NULL)
          AND (time_rate_id IS NULL) = (time_rate_version IS NULL)
          AND (time_rate_id IS NULL) = (time_unit_price IS NULL)
          AND (traffic_rate_id IS NULL OR (kind IN ('ADD_TRAFFIC', 'ADD_TRAFFIC_TIME') AND traffic_unit_price > 0))
          AND (time_rate_id IS NULL OR (kind IN ('ADD_TIME', 'ADD_TRAFFIC_TIME') AND time_unit_price > 0)));--> statement-breakpoint
ALTER TABLE "service_commercial_actions" ADD CONSTRAINT "service_commercial_actions_kind_check" CHECK (kind IN ('RENEW', 'ADD_TRAFFIC', 'ADD_TIME', 'ADD_DEVICES', 'CHANGE_LOCATION', 'ADD_TRAFFIC_TIME'));--> statement-breakpoint
ALTER TABLE "service_commercial_actions" ADD CONSTRAINT "service_commercial_actions_source_check" CHECK ((CASE WHEN product_id IS NULL THEN 0 ELSE 1 END
           + CASE WHEN addon_id IS NULL THEN 0 ELSE 1 END
           + CASE WHEN location_id IS NULL THEN 0 ELSE 1 END
           + CASE WHEN traffic_rate_id IS NULL AND time_rate_id IS NULL THEN 0 ELSE 1 END) = 1
          AND (location_id IS NULL) = (kind <> 'CHANGE_LOCATION'));--> statement-breakpoint
ALTER TABLE "service_commercial_actions" ADD CONSTRAINT "service_commercial_actions_purchased_check" CHECK ((kind = 'RENEW' AND purchased_device_count = 0)
          OR (kind = 'ADD_TRAFFIC' AND purchased_traffic_bytes > 0 AND purchased_duration_days = 0 AND purchased_device_count = 0)
          OR (kind = 'ADD_TIME' AND purchased_duration_days > 0 AND purchased_traffic_bytes = 0 AND purchased_device_count = 0)
          OR (kind = 'ADD_TRAFFIC_TIME' AND purchased_traffic_bytes > 0 AND purchased_duration_days > 0 AND purchased_device_count = 0
              AND traffic_rate_id IS NOT NULL AND time_rate_id IS NOT NULL)
          OR (kind = 'ADD_DEVICES' AND purchased_device_count > 0 AND purchased_traffic_bytes = 0 AND purchased_duration_days = 0
              AND addon_id IS NOT NULL AND addon_version IS NOT NULL)
          OR (kind = 'CHANGE_LOCATION' AND purchased_traffic_bytes = 0 AND purchased_duration_days = 0
              AND purchased_device_count = 0));--> statement-breakpoint
ALTER TABLE "provisioning_operations" ADD CONSTRAINT "provisioning_operations_target_both_check" CHECK (type <> 'ADD_TRAFFIC_TIME'
          OR (target_expires_at IS NOT NULL AND target_traffic_limit_bytes IS NOT NULL)) NOT VALID;--> statement-breakpoint
ALTER TABLE "provisioning_operations" ADD CONSTRAINT "provisioning_operations_type_check" CHECK (type IN ('PROVISION', 'RENEW', 'ADD_TRAFFIC', 'ADD_TIME', 'ADD_TRAFFIC_TIME', 'SUSPEND', 'RESUME', 'TERMINATE', 'SYNC_USAGE', 'ROTATE_SUBSCRIPTION', 'RECONCILE', 'ADD_DEVICES', 'CHANGE_LOCATION')) NOT VALID;--> statement-breakpoint
ALTER TABLE "provisioning_operations" ADD CONSTRAINT "provisioning_operations_target_check" CHECK (type IN ('RENEW', 'ADD_TRAFFIC', 'ADD_TIME', 'ADD_TRAFFIC_TIME', 'ADD_DEVICES', 'CHANGE_LOCATION')
          OR (target_expires_at IS NULL AND target_traffic_limit_bytes IS NULL AND target_device_limit IS NULL
              AND target_location_key IS NULL)) NOT VALID;--> statement-breakpoint
ALTER TABLE "provisioning_operations" ADD CONSTRAINT "provisioning_operations_target_present_check" CHECK (type NOT IN ('RENEW', 'ADD_TRAFFIC', 'ADD_TIME', 'ADD_TRAFFIC_TIME', 'ADD_DEVICES', 'CHANGE_LOCATION')
          OR target_expires_at IS NOT NULL
          OR target_traffic_limit_bytes IS NOT NULL
          OR target_device_limit IS NOT NULL
          OR target_location_key IS NOT NULL) NOT VALID;--> statement-breakpoint
ALTER TABLE "provisioning_operations" ADD CONSTRAINT "provisioning_operations_pending_duration_check" CHECK (pending_duration_days IS NULL OR (type IN ('ADD_TIME', 'ADD_TRAFFIC_TIME') AND pending_duration_days BETWEEN 1 AND 3650)) NOT VALID;--> statement-breakpoint
ALTER TABLE "cashback_rules" ADD CONSTRAINT "cashback_rules_applies_to_check" CHECK (cardinality(applies_to) > 0 AND applies_to <@ ARRAY['NEW_SERVICE', 'RENEW', 'ADD_TRAFFIC', 'ADD_TIME', 'ADD_TRAFFIC_TIME', 'CUSTOM_SERVICE', 'ADD_DEVICES', 'CHANGE_LOCATION']::text[]);--> statement-breakpoint
ALTER TABLE "discounts" ADD CONSTRAINT "discounts_applies_to_check" CHECK (cardinality(applies_to) > 0 AND applies_to <@ ARRAY['NEW_SERVICE', 'RENEW', 'ADD_TRAFFIC', 'ADD_TIME', 'ADD_TRAFFIC_TIME', 'CUSTOM_SERVICE', 'ADD_DEVICES', 'CHANGE_LOCATION']::text[]);--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "service_addon_rates" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));--> statement-breakpoint
ALTER TABLE "orders" VALIDATE CONSTRAINT "orders_purpose_check";--> statement-breakpoint
ALTER TABLE "orders" VALIDATE CONSTRAINT "orders_product_purpose_check";--> statement-breakpoint
ALTER TABLE "orders" VALIDATE CONSTRAINT "orders_quantity_line_check";--> statement-breakpoint
ALTER TABLE "provisioning_operations" VALIDATE CONSTRAINT "provisioning_operations_target_both_check";--> statement-breakpoint
ALTER TABLE "provisioning_operations" VALIDATE CONSTRAINT "provisioning_operations_type_check";--> statement-breakpoint
ALTER TABLE "provisioning_operations" VALIDATE CONSTRAINT "provisioning_operations_target_check";--> statement-breakpoint
ALTER TABLE "provisioning_operations" VALIDATE CONSTRAINT "provisioning_operations_target_present_check";--> statement-breakpoint
ALTER TABLE "provisioning_operations" VALIDATE CONSTRAINT "provisioning_operations_pending_duration_check";
