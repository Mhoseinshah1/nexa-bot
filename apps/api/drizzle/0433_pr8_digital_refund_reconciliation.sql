-- Add Stars refund scheduling/evidence. Reuse the short, fail-fast lock window
-- used for notification vocabulary changes. The validation pass runs after commit.
SELECT set_config('nexa.pr8_refund_prior_statement_timeout', current_setting('statement_timeout'), true);
SELECT set_config('statement_timeout', LEAST(COALESCE(NULLIF(setting::integer, 0), 1500), 1500)::text, true)
FROM pg_catalog.pg_settings WHERE name = 'statement_timeout';
DO $pr8_digital_refund$
BEGIN
  LOCK TABLE public.refund_provider_attempts, public.customer_notifications IN ACCESS EXCLUSIVE MODE NOWAIT;
  ALTER TABLE "customer_notifications" DROP CONSTRAINT "customer_notifications_kind_check";
  ALTER TABLE "refund_provider_attempts" DROP CONSTRAINT "refund_provider_attempts_execution_check";
  ALTER TABLE "refund_provider_attempts" ADD COLUMN "next_action_at" timestamp with time zone;
  ALTER TABLE "refund_provider_attempts" ADD COLUMN "inquiry_count" integer DEFAULT 0 NOT NULL;
  ALTER TABLE "refund_provider_attempts" ADD COLUMN "escalated_at" timestamp with time zone;
  ALTER TABLE "refund_provider_attempts" ADD COLUMN "evidence_kind" text;
  CREATE INDEX "refund_provider_attempts_due_idx" ON "refund_provider_attempts" USING btree ("tenant_id","next_action_at","refund_id") WHERE next_action_at IS NOT NULL AND state IN ('PLANNED', 'IN_FLIGHT', 'UNKNOWN');
  ALTER TABLE "customer_notifications" ADD CONSTRAINT "customer_notifications_kind_check" CHECK (kind IN ('PAYMENT_REJECTED', 'PAYMENT_EXPIRED', 'ORDER_EXPIRED', 'SERVICE_ACTION_SUCCEEDED', 'SERVICE_ACTION_FAILED', 'SERVICE_PROVISION_DELAYED', 'PAYMENT_TRANSFER_RECORDED', 'ORDER_CANCELLED', 'DIGITAL_ORDER_DELIVERED', 'DIGITAL_STARS_REFUND_COMPLETED', 'WALLET_TOPUP_CREDITED', 'ORDER_REFUNDED_TO_WALLET', 'SERVICE_EXPIRY_FIRST', 'SERVICE_EXPIRY_SECOND', 'SERVICE_EXPIRED', 'SERVICE_USAGE_FIRST', 'SERVICE_USAGE_SECOND', 'SERVICE_USAGE_FINAL', 'TRIAL_NOT_DELIVERED', 'RECEIPT_CREDITED_TO_WALLET', 'WALLET_TOPUP_GIFT_CREDITED', 'GATEWAY_LATE_PAYMENT_CREDITED', 'REFUND_COMPLETED', 'GATEWAY_PAYMENT_FAILED', 'SERVICE_REFUND_REQUEST_REGISTERED', 'SERVICE_REFUND_REQUEST_APPROVED', 'SERVICE_REFUND_REQUEST_REJECTED', 'SERVICE_TRANSFER_RECEIVED', 'TICKET_REPLY', 'SERVICE_EXPIRY_EARLY', 'SERVICE_EXPIRY_DAY', 'WALLET_LOW_BALANCE', 'PAYMENT_PENDING_REMINDER', 'ORDER_PENDING_REMINDER', 'TICKET_REPLY_ATTACHMENT', 'SERVICE_RENEWED', 'RESELLER_MINIMUM_REMINDER', 'RESELLER_MINIMUM_ACHIEVED', 'WALLET_MASS_CREDITED', 'SERVICE_GIFT_APPLIED', 'DIRECT_MESSAGE', 'DIRECT_MESSAGE_MEDIA', 'INCIDENT_NOTICE', 'WALLET_ADMIN_CREDITED', 'WALLET_ADMIN_DEBITED', 'REFERRAL_COMMISSION_CREDITED', 'ACCOUNT_UNBLOCKED', 'SERVICE_TRAFFIC_ADDED', 'SERVICE_TIME_ADDED', 'SERVICE_AUTO_RENEW_FUNDS_SHORT', 'SERVICE_AUTO_RENEW_PRICE_CHANGED', 'RESELLER_EXPIRED', 'SERVICE_AUTO_DELETE_WARNING', 'RESELLER_REQUEST_MESSAGE', 'RESELLER_REQUEST_DECISION', 'HOSTED_BOT_ACTIVATION_LINK', 'HOSTED_BOT_FEE_SHORT', 'RESELLER_WEB_NEW_DEVICE', 'RESELLER_WEB_EXPIRING_DIGEST', 'RESELLER_WEB_DAILY_SALES')) NOT VALID;
  ALTER TABLE "refund_provider_attempts" ADD CONSTRAINT "refund_provider_attempts_inquiries_check" CHECK (inquiry_count >= 0) NOT VALID;
  ALTER TABLE "refund_provider_attempts" ADD CONSTRAINT "refund_provider_attempts_evidence_check" CHECK (evidence_kind IS NULL OR (state = 'SUCCEEDED' AND evidence_kind IN ('EXACT_TRUE', 'OUTGOING_TRANSACTION'))
          OR (state = 'FAILED' AND evidence_kind = 'PROVEN_NOT_EXECUTED')) NOT VALID;
  ALTER TABLE "refund_provider_attempts" ADD CONSTRAINT "refund_provider_attempts_execution_check" CHECK ((state NOT IN ('IN_FLIGHT', 'SUCCEEDED', 'UNKNOWN') OR request_sent_at IS NOT NULL
            OR (state = 'SUCCEEDED' AND evidence_kind IS NOT DISTINCT FROM 'OUTGOING_TRANSACTION'))
          AND (state <> 'PLANNED' OR request_sent_at IS NULL)
          AND ((state IN ('SUCCEEDED', 'FAILED')) = (resolved_at IS NOT NULL))) NOT VALID;
END $pr8_digital_refund$;
SELECT set_config('statement_timeout', current_setting('nexa.pr8_refund_prior_statement_timeout'), true);
--> statement-breakpoint
-- Existing installations grant the new independent permissions to their seeded
-- system owners. Custom roles, VPN permissions and DENY overrides remain intact.
INSERT INTO "role_permissions" ("tenant_id", "role_id", "permission_key")
SELECT r."tenant_id", r."id", p."key"
FROM "roles" r
JOIN (VALUES ('owner', 'digital.refunds.manage'), ('owner', 'digital.reconcile')) AS p("role_key", "key")
  ON p."role_key" = r."key"
WHERE r."is_system" = true
ON CONFLICT DO NOTHING;
