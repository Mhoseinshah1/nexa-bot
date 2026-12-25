CREATE TABLE "dp_subscription_reminders" (
	"tenant_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"days" integer NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "dp_subscription_reminders_tenant_id_id_pk" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "dp_subscription_reminders_step_key" UNIQUE("tenant_id","order_id","ends_at","days"),
	CONSTRAINT "dp_subscription_reminders_days_check" CHECK (days BETWEEN 0 AND 90)
);
--> statement-breakpoint
ALTER TABLE "dp_subscription_reminders" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "dp_subscriptions" (
	"tenant_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"duration_days" integer NOT NULL,
	"period_start" text NOT NULL,
	"delivered_at" timestamp with time zone NOT NULL,
	"starts_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"period_set_at" timestamp with time zone NOT NULL,
	"reminders" boolean DEFAULT true NOT NULL,
	"activated_by_admin_id" uuid,
	"corrected_by_admin_id" uuid,
	"corrected_at" timestamp with time zone,
	"correction_reason" text,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "dp_subscriptions_tenant_id_order_id_pk" PRIMARY KEY("tenant_id","order_id"),
	CONSTRAINT "dp_subscriptions_start_check" CHECK (period_start IN ('DELIVERY', 'ACTIVATION')),
	CONSTRAINT "dp_subscriptions_shape_check" CHECK (duration_days > 0 AND (starts_at IS NULL) = (ends_at IS NULL)
          AND (starts_at IS NULL OR (starts_at >= delivered_at AND ends_at > starts_at))
          AND (period_start = 'ACTIVATION' OR starts_at IS NOT NULL)
          AND (corrected_at IS NULL) = (correction_reason IS NULL)
          AND (corrected_at IS NULL) = (corrected_by_admin_id IS NULL))
);
--> statement-breakpoint
ALTER TABLE "dp_subscriptions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "customer_notifications" DROP CONSTRAINT "customer_notifications_kind_check";--> statement-breakpoint
ALTER TABLE "dp_variants" ADD COLUMN "period_start" text DEFAULT 'DELIVERY' NOT NULL;--> statement-breakpoint
ALTER TABLE "dp_variants" ADD COLUMN "reminder_days" integer[];--> statement-breakpoint
ALTER TABLE "dp_subscription_reminders" ADD CONSTRAINT "dp_subscription_reminders_subscription_fk" FOREIGN KEY ("tenant_id","order_id") REFERENCES "public"."dp_subscriptions"("tenant_id","order_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dp_subscriptions" ADD CONSTRAINT "dp_subscriptions_order_fk" FOREIGN KEY ("tenant_id","order_id","customer_id") REFERENCES "public"."orders"("tenant_id","id","customer_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dp_subscriptions" ADD CONSTRAINT "dp_subscriptions_variant_fk" FOREIGN KEY ("tenant_id","variant_id") REFERENCES "public"."dp_variants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dp_subscriptions" ADD CONSTRAINT "dp_subscriptions_activated_admin_fk" FOREIGN KEY ("tenant_id","activated_by_admin_id") REFERENCES "public"."admins"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dp_subscriptions" ADD CONSTRAINT "dp_subscriptions_corrected_admin_fk" FOREIGN KEY ("tenant_id","corrected_by_admin_id") REFERENCES "public"."admins"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "dp_subscriptions_end_idx" ON "dp_subscriptions" USING btree ("tenant_id","ends_at");--> statement-breakpoint
CREATE INDEX "dp_subscriptions_customer_idx" ON "dp_subscriptions" USING btree ("tenant_id","customer_id");--> statement-breakpoint
ALTER TABLE "customer_notifications" ADD CONSTRAINT "customer_notifications_kind_check" CHECK (kind IN ('PAYMENT_REJECTED', 'PAYMENT_EXPIRED', 'ORDER_EXPIRED', 'SERVICE_ACTION_SUCCEEDED', 'SERVICE_ACTION_FAILED', 'SERVICE_PROVISION_DELAYED', 'PAYMENT_TRANSFER_RECORDED', 'ORDER_CANCELLED', 'DIGITAL_ORDER_DELIVERED', 'DIGITAL_ORDER_PREPARING', 'DIGITAL_ORDER_REFUNDED', 'DIGITAL_STARS_REFUND_COMPLETED', 'DIGITAL_SUBSCRIPTION_ENDING', 'DIGITAL_SUBSCRIPTION_ENDED', 'WALLET_TOPUP_CREDITED', 'ORDER_REFUNDED_TO_WALLET', 'SERVICE_EXPIRY_FIRST', 'SERVICE_EXPIRY_SECOND', 'SERVICE_EXPIRED', 'SERVICE_USAGE_FIRST', 'SERVICE_USAGE_SECOND', 'SERVICE_USAGE_FINAL', 'TRIAL_NOT_DELIVERED', 'RECEIPT_CREDITED_TO_WALLET', 'WALLET_TOPUP_GIFT_CREDITED', 'GATEWAY_LATE_PAYMENT_CREDITED', 'REFUND_COMPLETED', 'GATEWAY_PAYMENT_FAILED', 'SERVICE_REFUND_REQUEST_REGISTERED', 'SERVICE_REFUND_REQUEST_APPROVED', 'SERVICE_REFUND_REQUEST_REJECTED', 'SERVICE_TRANSFER_RECEIVED', 'TICKET_REPLY', 'SERVICE_EXPIRY_EARLY', 'SERVICE_EXPIRY_DAY', 'WALLET_LOW_BALANCE', 'PAYMENT_PENDING_REMINDER', 'ORDER_PENDING_REMINDER', 'TICKET_REPLY_ATTACHMENT', 'SERVICE_RENEWED', 'RESELLER_MINIMUM_REMINDER', 'RESELLER_MINIMUM_ACHIEVED', 'WALLET_MASS_CREDITED', 'SERVICE_GIFT_APPLIED', 'DIRECT_MESSAGE', 'DIRECT_MESSAGE_MEDIA', 'INCIDENT_NOTICE', 'WALLET_ADMIN_CREDITED', 'WALLET_ADMIN_DEBITED', 'REFERRAL_COMMISSION_CREDITED', 'ACCOUNT_UNBLOCKED', 'SERVICE_TRAFFIC_ADDED', 'SERVICE_TIME_ADDED', 'SERVICE_AUTO_RENEW_FUNDS_SHORT', 'SERVICE_AUTO_RENEW_PRICE_CHANGED', 'RESELLER_EXPIRED', 'SERVICE_AUTO_DELETE_WARNING', 'RESELLER_REQUEST_MESSAGE', 'RESELLER_REQUEST_DECISION', 'HOSTED_BOT_ACTIVATION_LINK', 'HOSTED_BOT_FEE_SHORT', 'RESELLER_WEB_NEW_DEVICE', 'RESELLER_WEB_EXPIRING_DIGEST', 'RESELLER_WEB_DAILY_SALES', 'RECOVERY_SELECTION', 'RECOVERY_CHECKOUT', 'RECOVERY_EXPIRED', 'RECOVERY_INACTIVE')) NOT VALID;--> statement-breakpoint
ALTER TABLE "customer_notifications" VALIDATE CONSTRAINT "customer_notifications_kind_check";--> statement-breakpoint
ALTER TABLE "dp_variants" ADD CONSTRAINT "dp_variants_period_start_check" CHECK (period_start IN ('DELIVERY', 'ACTIVATION'));--> statement-breakpoint
ALTER TABLE "dp_variants" ADD CONSTRAINT "dp_variants_reminder_days_check" CHECK (reminder_days IS NULL OR (cardinality(reminder_days) <= 5
    AND array_position(reminder_days, NULL) IS NULL));--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "dp_subscription_reminders" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "dp_subscriptions" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));--> statement-breakpoint
-- Timed digital orders delivered before this release get their period, counted from the completed
-- delivery: the operator's own delivery when there is one, otherwise the settlement from stock.
-- `period_set_at` is now, so no reminder that was due before the upgrade is ever sent.
INSERT INTO "dp_subscriptions" ("tenant_id", "order_id", "customer_id", "variant_id", "duration_days",
       "period_start", "delivered_at", "starts_at", "ends_at", "period_set_at", "created_at")
SELECT d."tenant_id", d."order_id", d."customer_id", d."variant_id", d."days", 'DELIVERY', d."at",
       d."at", d."at" + make_interval(days => d."days"), now(), d."at"
  FROM (SELECT o."tenant_id", o."id" AS "order_id", o."customer_id", l."variant_id",
               (o."quote" -> 'variant' ->> 'durationDays')::int AS "days",
               COALESCE((SELECT done."delivered_at" FROM "dp_manual_steps" step
                           JOIN "dp_manual_deliveries" done
                             ON done."tenant_id" = step."tenant_id" AND done."step_id" = step."id"
                          WHERE step."tenant_id" = o."tenant_id" AND step."order_id" = o."id"
                          ORDER BY done."delivered_at" LIMIT 1), f."settled_at") AS "at"
          FROM "orders" o
          JOIN "dp_order_lines" l ON l."tenant_id" = o."tenant_id" AND l."order_id" = o."id"
          JOIN "dp_order_fulfillments" f ON f."tenant_id" = o."tenant_id" AND f."order_id" = o."id"
         WHERE o."business_domain" = 'DIGITAL' AND f."state" = 'DELIVERED') d
 WHERE d."days" > 0
ON CONFLICT DO NOTHING;
