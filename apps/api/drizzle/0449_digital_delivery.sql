-- Hand-made and mixed delivery for the digital shop, and customers' refund requests.
CREATE TABLE "dp_refund_requests" (
	"tenant_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"state" text DEFAULT 'REQUESTED' NOT NULL,
	"decided_by_admin_id" uuid,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "dp_refund_requests_tenant_id_id_pk" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "dp_refund_requests_state_check" CHECK (state IN ('REQUESTED', 'ACCEPTED', 'DECLINED')),
	CONSTRAINT "dp_refund_requests_shape_check" CHECK (char_length(btrim(reason)) BETWEEN 3 AND 500
          AND (state = 'REQUESTED') = (decided_at IS NULL)
          AND (decided_at IS NULL) = (decided_by_admin_id IS NULL)
          AND (decision_note IS NULL OR (decided_at IS NOT NULL AND char_length(btrim(decision_note)) BETWEEN 1 AND 500)))
);
--> statement-breakpoint
ALTER TABLE "dp_refund_requests" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "dp_manual_deliveries" (
	"tenant_id" uuid NOT NULL,
	"step_id" uuid NOT NULL,
	"body_ciphertext" text NOT NULL,
	"body_key_id" text NOT NULL,
	"note" text,
	"delivered_by_admin_id" uuid NOT NULL,
	"delivered_at" timestamp with time zone NOT NULL,
	CONSTRAINT "dp_manual_deliveries_tenant_id_step_id_pk" PRIMARY KEY("tenant_id","step_id"),
	CONSTRAINT "dp_manual_deliveries_note_check" CHECK (note IS NULL OR char_length(btrim(note)) BETWEEN 1 AND 500)
);
--> statement-breakpoint
ALTER TABLE "dp_manual_deliveries" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "customer_notifications" DROP CONSTRAINT "customer_notifications_kind_check";--> statement-breakpoint
ALTER TABLE "secret_reentry_items" DROP CONSTRAINT "secret_reentry_items_purpose_check";--> statement-breakpoint
ALTER TABLE "dp_order_fulfillments" DROP CONSTRAINT "dp_order_fulfillments_state_check";--> statement-breakpoint
ALTER TABLE "dp_refund_requests" ADD CONSTRAINT "dp_refund_requests_order_fk" FOREIGN KEY ("tenant_id","order_id","customer_id") REFERENCES "public"."orders"("tenant_id","id","customer_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dp_refund_requests" ADD CONSTRAINT "dp_refund_requests_admin_fk" FOREIGN KEY ("tenant_id","decided_by_admin_id") REFERENCES "public"."admins"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dp_manual_deliveries" ADD CONSTRAINT "dp_manual_deliveries_step_fk" FOREIGN KEY ("tenant_id","step_id") REFERENCES "public"."dp_manual_steps"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dp_manual_deliveries" ADD CONSTRAINT "dp_manual_deliveries_admin_fk" FOREIGN KEY ("tenant_id","delivered_by_admin_id") REFERENCES "public"."admins"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "dp_refund_requests_one_open" ON "dp_refund_requests" USING btree ("tenant_id","order_id") WHERE state = 'REQUESTED';--> statement-breakpoint
CREATE INDEX "dp_refund_requests_order_idx" ON "dp_refund_requests" USING btree ("tenant_id","order_id","created_at");--> statement-breakpoint
ALTER TABLE "customer_notifications" ADD CONSTRAINT "customer_notifications_kind_check" CHECK (kind IN ('PAYMENT_REJECTED', 'PAYMENT_EXPIRED', 'ORDER_EXPIRED', 'SERVICE_ACTION_SUCCEEDED', 'SERVICE_ACTION_FAILED', 'SERVICE_PROVISION_DELAYED', 'PAYMENT_TRANSFER_RECORDED', 'ORDER_CANCELLED', 'DIGITAL_ORDER_DELIVERED', 'DIGITAL_ORDER_PREPARING', 'DIGITAL_ORDER_REFUNDED', 'DIGITAL_STARS_REFUND_COMPLETED', 'WALLET_TOPUP_CREDITED', 'ORDER_REFUNDED_TO_WALLET', 'SERVICE_EXPIRY_FIRST', 'SERVICE_EXPIRY_SECOND', 'SERVICE_EXPIRED', 'SERVICE_USAGE_FIRST', 'SERVICE_USAGE_SECOND', 'SERVICE_USAGE_FINAL', 'TRIAL_NOT_DELIVERED', 'RECEIPT_CREDITED_TO_WALLET', 'WALLET_TOPUP_GIFT_CREDITED', 'GATEWAY_LATE_PAYMENT_CREDITED', 'REFUND_COMPLETED', 'GATEWAY_PAYMENT_FAILED', 'SERVICE_REFUND_REQUEST_REGISTERED', 'SERVICE_REFUND_REQUEST_APPROVED', 'SERVICE_REFUND_REQUEST_REJECTED', 'SERVICE_TRANSFER_RECEIVED', 'TICKET_REPLY', 'SERVICE_EXPIRY_EARLY', 'SERVICE_EXPIRY_DAY', 'WALLET_LOW_BALANCE', 'PAYMENT_PENDING_REMINDER', 'ORDER_PENDING_REMINDER', 'TICKET_REPLY_ATTACHMENT', 'SERVICE_RENEWED', 'RESELLER_MINIMUM_REMINDER', 'RESELLER_MINIMUM_ACHIEVED', 'WALLET_MASS_CREDITED', 'SERVICE_GIFT_APPLIED', 'DIRECT_MESSAGE', 'DIRECT_MESSAGE_MEDIA', 'INCIDENT_NOTICE', 'WALLET_ADMIN_CREDITED', 'WALLET_ADMIN_DEBITED', 'REFERRAL_COMMISSION_CREDITED', 'ACCOUNT_UNBLOCKED', 'SERVICE_TRAFFIC_ADDED', 'SERVICE_TIME_ADDED', 'SERVICE_AUTO_RENEW_FUNDS_SHORT', 'SERVICE_AUTO_RENEW_PRICE_CHANGED', 'RESELLER_EXPIRED', 'SERVICE_AUTO_DELETE_WARNING', 'RESELLER_REQUEST_MESSAGE', 'RESELLER_REQUEST_DECISION', 'HOSTED_BOT_ACTIVATION_LINK', 'HOSTED_BOT_FEE_SHORT', 'RESELLER_WEB_NEW_DEVICE', 'RESELLER_WEB_EXPIRING_DIGEST', 'RESELLER_WEB_DAILY_SALES', 'RECOVERY_SELECTION', 'RECOVERY_CHECKOUT', 'RECOVERY_EXPIRED', 'RECOVERY_INACTIVE')) NOT VALID;--> statement-breakpoint
ALTER TABLE "secret_reentry_items" ADD CONSTRAINT "secret_reentry_items_purpose_check" CHECK (purpose IN ('bot_instance.token', 'panel.username', 'panel.password', 'panel.api_token', 'payment_gateway.api_key', 'payment_gateway.webhook_secret', 'payment_gateway.tonpays_v2_previous_webhook_secret', 'payment_gateway.verify_key', 'payment_gateway.refund_card', 'admin.totp_secret', 'support_ai_provider.api_key', 'legacy_migration.package_key', 'backup.archive_password', 'gift_card.batch_export', 'hosting.totp_secret', 'hosting.archive_password', 'hosting.reseller_bot_token', 'hosting.reseller_activation_link', 'reseller_web.totp_secret', 'digital_inventory.code', 'digital_order.input', 'digital_order.delivery', 'digital_gateway.api_key', 'digital_gateway.webhook_secret', 'digital_gateway.previous_webhook_secret', 'digital_gateway.verify_key')) NOT VALID;--> statement-breakpoint
ALTER TABLE "dp_order_fulfillments" ADD CONSTRAINT "dp_order_fulfillments_state_check" CHECK (state IN ('AWAITING_DELIVERY', 'PARTIALLY_DELIVERED', 'DELIVERED', 'REFUND_REQUESTED'));--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "dp_refund_requests" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "dp_manual_deliveries" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));--> statement-breakpoint
CREATE POLICY "nexa_dp_manual_delivery_insert" ON "dp_manual_deliveries" AS RESTRICTIVE FOR INSERT TO public WITH CHECK ((SELECT nexa_rls_system_path()));--> statement-breakpoint
CREATE POLICY "nexa_dp_manual_delivery_update" ON "dp_manual_deliveries" AS RESTRICTIVE FOR UPDATE TO public USING ((SELECT nexa_rls_system_path())) WITH CHECK ((SELECT nexa_rls_system_path()));--> statement-breakpoint
CREATE POLICY "nexa_dp_manual_delivery_delete" ON "dp_manual_deliveries" AS RESTRICTIVE FOR DELETE TO public USING ((SELECT nexa_rls_system_path()));--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON "dp_manual_deliveries" FROM nexa_app;--> statement-breakpoint
-- 0434's guard, with three more moves: a later deadline, back to the queue, and given up.
CREATE OR REPLACE FUNCTION nexa_manual_staging_evidence_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  archive_copy boolean := false;
  checked_at timestamptz;
  subject public.dp_manual_steps%ROWTYPE;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF current_user = 'nexa_system' AND current_setting('app.system_reason', true)
         = 'tenant archive: copy reserved digital rows' THEN
      archive_copy := nexa_manual_archive_copy_allowed(NEW.tenant_id);
    ELSIF current_database() ~ '^nexa_tarc_[0-9a-f]{16}$'
      AND current_setting('nexa.tenant_archive_scratch', true) = NEW.tenant_id::text
      AND current_user = (SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid = TG_RELID) THEN
      -- Only the owner of the verified, isolated scratch may load archived history here.
      archive_copy := true;
    END IF;
  END IF;
  IF TG_TABLE_NAME = 'dp_manual_steps' AND TG_OP IN ('INSERT', 'UPDATE') THEN
    subject := NEW;
  ELSIF TG_TABLE_NAME = 'dp_execution_intents' AND TG_OP = 'INSERT' THEN
    SELECT * INTO subject FROM public.dp_manual_steps
    WHERE tenant_id = NEW.tenant_id AND id = NEW.step_id FOR UPDATE;
    PERFORM 1 FROM public.dp_manual_claims
    WHERE tenant_id = NEW.tenant_id AND step_id = NEW.step_id AND version = NEW.claim_version
    FOR UPDATE;
  END IF;
  IF subject.tenant_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.orders AS o
    JOIN public.payments AS p ON p.tenant_id = o.tenant_id AND p.order_id = o.id
      AND p.customer_id = o.customer_id AND p.currency = o.currency AND p.amount = o.total_amount
    JOIN public.dp_order_lines AS l ON l.tenant_id = o.tenant_id AND l.order_id = o.id
    WHERE o.tenant_id = subject.tenant_id AND o.id = subject.order_id AND o.purpose = 'DIGITAL_PRODUCT'
      AND o.business_domain = 'DIGITAL' AND p.id = subject.payment_id AND p.business_domain = 'DIGITAL'
      AND l.id = subject.line_id
      AND (archive_copy OR (o.state = 'PAID' AND p.state = 'CONFIRMED' AND NOT EXISTS (
        SELECT 1 FROM public.refunds AS r WHERE r.tenant_id = p.tenant_id AND r.payment_id = p.id
      )))
  ) THEN
    RAISE EXCEPTION 'manual step lacks matching digital payment, order and line' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF TG_TABLE_NAME = 'dp_manual_steps' THEN
      RETURN NEW;
    END IF;
    checked_at := clock_timestamp();
    IF NOT EXISTS (
      SELECT 1
      FROM public.dp_manual_steps AS step
      JOIN public.dp_manual_claims AS claim ON claim.tenant_id = step.tenant_id
        AND claim.step_id = step.id AND claim.version = NEW.claim_version
      WHERE step.tenant_id = NEW.tenant_id AND step.id = NEW.step_id
        AND step.lease_version = NEW.claim_version
        AND NEW.created_at >= claim.created_at AND NEW.created_at < LEAST(step.deadline, claim.expires_at)
        AND (
          (archive_copy AND (
            (NEW.state = 'COMMITTED' AND step.state = 'EXECUTING' AND claim.state = 'ACTIVE')
            OR (NEW.state IN ('UNCERTAIN', 'NOT_EXECUTED') AND step.state = 'RECONCILING'
                AND claim.state IN ('LAPSED', 'CONCLUDED'))
            OR (NEW.state = 'EXECUTED' AND step.state = 'DELIVERED'
                AND claim.state IN ('LAPSED', 'CONCLUDED'))
          ))
          OR (NOT archive_copy AND NEW.state = 'COMMITTED' AND step.state = 'CLAIMED'
              AND claim.state = 'ACTIVE' AND NEW.created_at <= checked_at
              AND checked_at < LEAST(step.deadline, claim.expires_at))
        )
    ) THEN
      RAISE EXCEPTION 'execution intent violates the step deadline or lease fence' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF nexa_tenant_rewrite_permits(OLD.tenant_id) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'manual staging evidence cannot be deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_TABLE_NAME = 'dp_manual_steps' THEN
    IF to_jsonb(NEW) - ARRAY['state', 'lease_version', 'updated_at', 'deadline'] <>
       to_jsonb(OLD) - ARRAY['state', 'lease_version', 'updated_at', 'deadline']
       -- A deadline moves later only, and only for work nobody holds.
       OR (NEW.deadline IS DISTINCT FROM OLD.deadline
           AND NOT (NEW.deadline > OLD.deadline AND NEW.state = 'QUEUED'))
       OR NOT (
      (OLD.state = 'QUEUED' AND NEW.state = 'CLAIMED' AND NEW.lease_version = OLD.lease_version + 1)
      OR (NEW.lease_version = OLD.lease_version AND (
        (OLD.state = 'CLAIMED' AND NEW.state IN ('QUEUED', 'EXECUTING', 'RECONCILING'))
        OR (OLD.state = 'EXECUTING' AND NEW.state IN ('DELIVERED', 'RECONCILING'))
        OR (OLD.state = 'RECONCILING' AND NEW.state IN ('DELIVERED', 'RECONCILING'))
        OR (OLD.state = 'QUEUED' AND NEW.state = 'QUEUED' AND NEW.deadline > OLD.deadline)
        -- Back to the queue, or given up: only when nothing outside may still have happened.
        OR (OLD.state IN ('QUEUED', 'RECONCILING') AND NEW.state IN ('QUEUED', 'REFUND_REQUESTED')
            AND NOT EXISTS (
              SELECT 1 FROM public.dp_execution_intents i
              WHERE i.tenant_id = OLD.tenant_id AND i.step_id = OLD.id
                AND i.state IN ('COMMITTED', 'UNCERTAIN', 'EXECUTED'))
            AND NOT EXISTS (
              SELECT 1 FROM public.dp_manual_claims c
              WHERE c.tenant_id = OLD.tenant_id AND c.step_id = OLD.id AND c.state = 'ACTIVE'))
      ))
    ) THEN
      RAISE EXCEPTION 'manual step identity or transition is invalid' USING ERRCODE = '23514';
    END IF;
  ELSIF TG_TABLE_NAME = 'dp_manual_claims' THEN
    IF to_jsonb(NEW) - ARRAY['state', 'closed_at', 'release_reason'] <>
       to_jsonb(OLD) - ARRAY['state', 'closed_at', 'release_reason']
       OR NOT (
         (OLD.state = 'ACTIVE' AND NEW.state IN ('RELEASED_SAFE', 'LAPSED', 'CONCLUDED'))
         OR (OLD.state = 'LAPSED' AND NEW.state = 'CONCLUDED'
             AND NEW.closed_at = OLD.closed_at AND EXISTS (
               SELECT 1 FROM public.dp_manual_steps
               WHERE tenant_id = OLD.tenant_id AND id = OLD.step_id
                 AND lease_version = OLD.version AND state = 'RECONCILING'
             ) AND NOT EXISTS (
               SELECT 1 FROM public.dp_execution_intents
               WHERE tenant_id = OLD.tenant_id AND step_id = OLD.step_id AND claim_version = OLD.version
             ))
       ) THEN
      RAISE EXCEPTION 'manual claim identity or transition is invalid' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF to_jsonb(NEW) - ARRAY['state', 'resolved_at', 'reviewer_id', 'decision_reason'] <>
       to_jsonb(OLD) - ARRAY['state', 'resolved_at', 'reviewer_id', 'decision_reason'] OR NOT (
      (OLD.state = 'COMMITTED' AND NEW.state IN ('EXECUTED', 'UNCERTAIN'))
      OR (OLD.state = 'UNCERTAIN' AND NEW.state IN ('EXECUTED', 'NOT_EXECUTED'))
    ) THEN
      RAISE EXCEPTION 'execution intent identity or transition is invalid' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
