CREATE TABLE "tetrapay_sandbox_attempts" (
	"tenant_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"environment" text DEFAULT 'SANDBOX' NOT NULL,
	"purpose" text NOT NULL,
	"state" text NOT NULL,
	"amount_rial" bigint NOT NULL,
	"currency" text DEFAULT 'IRR' NOT NULL,
	"bot_instance_id" uuid NOT NULL,
	"order_id" text NOT NULL,
	"provider_token" text,
	"payment_url" text,
	"bot_payment_url" text,
	"allow_partial" boolean NOT NULL,
	"evidence" jsonb,
	"error_code" text,
	"created_at" timestamp with time zone NOT NULL,
	"retained_until" timestamp with time zone NOT NULL,
	"next_check_at" timestamp with time zone,
	"claimed_until" timestamp with time zone,
	"decision_id" uuid,
	"decision" text,
	CONSTRAINT "tetrapay_sandbox_attempts_pk" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "tetrapay_sandbox_attempts_order_key" UNIQUE("tenant_id","order_id"),
	CONSTRAINT "tetrapay_sandbox_attempts_token_key" UNIQUE("tenant_id","provider_token"),
	CONSTRAINT "tetrapay_sandbox_attempts_environment_check" CHECK (environment = 'SANDBOX'),
	CONSTRAINT "tetrapay_sandbox_attempts_amount_check" CHECK (currency = 'IRR' AND amount_rial > 0),
	CONSTRAINT "tetrapay_sandbox_attempts_purpose_check" CHECK (purpose IN ('WALLET_TOPUP', 'PURCHASE', 'RENEWAL')),
	CONSTRAINT "tetrapay_sandbox_attempts_state_check" CHECK (state IN ('CREATING', 'OPEN', 'PAID', 'EXPIRED', 'PURGED', 'REFUSED', 'UNKNOWN')),
	CONSTRAINT "tetrapay_sandbox_attempts_decision_check" CHECK ((decision IS NOT NULL AND decision_id IS NOT NULL AND decision IN ('accept', 'reject')) OR (decision_id IS NULL AND decision IS NULL))
);
--> statement-breakpoint
CREATE TABLE "tetrapay_sandbox_call_budgets" (
	"tenant_id" uuid PRIMARY KEY NOT NULL,
	"window_started_at" timestamp with time zone NOT NULL,
	"used" integer NOT NULL,
	"retry_at" timestamp with time zone,
	CONSTRAINT "tetrapay_sandbox_call_budgets_used_check" CHECK (used >= 0)
);
--> statement-breakpoint
CREATE TABLE "tetrapay_webhook_deliveries" (
	"tenant_id" uuid NOT NULL,
	"environment" text NOT NULL,
	"event_id" text NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	CONSTRAINT "tetrapay_webhook_deliveries_pk" PRIMARY KEY("tenant_id","environment","event_id"),
	CONSTRAINT "tetrapay_webhook_deliveries_environment_check" CHECK (environment IN ('PRODUCTION', 'SANDBOX'))
);
--> statement-breakpoint
ALTER TABLE "gateway_invoices" ADD COLUMN "tetrapay_environment" text;--> statement-breakpoint
ALTER TABLE "gateway_invoices" ADD COLUMN "tetrapay_evidence" jsonb;--> statement-breakpoint
ALTER TABLE "gateway_invoices" ADD COLUMN "tetrapay_applied_wallet" jsonb;--> statement-breakpoint
ALTER TABLE "gateway_invoices" ADD COLUMN "tetrapay_bot_payment_url" text;--> statement-breakpoint
ALTER TABLE "gateway_invoices" ADD COLUMN "tetrapay_partial_request" jsonb;--> statement-breakpoint
ALTER TABLE "payment_gateways" ADD COLUMN "tetrapay_environment" text DEFAULT 'PRODUCTION' NOT NULL;--> statement-breakpoint
ALTER TABLE "payment_gateways" ADD COLUMN "tetrapay_webhook_override" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "tetrapay_sandbox_attempts" ADD CONSTRAINT "tetrapay_sandbox_attempts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tetrapay_sandbox_call_budgets" ADD CONSTRAINT "tetrapay_sandbox_call_budgets_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tetrapay_webhook_deliveries" ADD CONSTRAINT "tetrapay_webhook_deliveries_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "tetrapay_sandbox_attempts_due_idx" ON "tetrapay_sandbox_attempts" USING btree ("tenant_id","next_check_at");--> statement-breakpoint
CREATE INDEX "tetrapay_sandbox_attempts_created_idx" ON "tetrapay_sandbox_attempts" USING btree ("tenant_id","created_at","id");--> statement-breakpoint
-- Historic invoices have a null environment and already satisfy the constraint.
ALTER TABLE "gateway_invoices" ADD CONSTRAINT "gateway_invoices_tetrapay_environment_check" CHECK (tetrapay_environment IS NULL OR (provider = 'TETRAPAY' AND tetrapay_environment = 'PRODUCTION')) NOT VALID;--> statement-breakpoint
ALTER TABLE "payment_gateways" ADD CONSTRAINT "payment_gateways_tetrapay_environment_check" CHECK (tetrapay_environment IN ('PRODUCTION', 'SANDBOX'));