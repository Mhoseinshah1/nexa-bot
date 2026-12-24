CREATE TABLE "digital_tonpays_v2_callback_inbox" (
	"tenant_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"provider" text DEFAULT 'TONPAYS_V2' NOT NULL,
	"provider_account_id" uuid NOT NULL,
	"delivery_id" text NOT NULL,
	"event" text NOT NULL,
	"invoice_id" text NOT NULL,
	"order_id" text NOT NULL,
	"payer" text NOT NULL,
	"currency" text NOT NULL,
	"request_amount" bigint NOT NULL,
	"final_amount" bigint NOT NULL,
	"paid_amount" bigint NOT NULL,
	"payer_fee_amount" bigint NOT NULL,
	"merchant_fee_amount" bigint NOT NULL,
	"provider_created_at" timestamp with time zone NOT NULL,
	"provider_updated_at" timestamp with time zone NOT NULL,
	"evidence_digest" text NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	"next_attempt_at" timestamp with time zone NOT NULL,
	"lease_until" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"scheduled_at" timestamp with time zone,
	"review_at" timestamp with time zone,
	"review_reason" text,
	CONSTRAINT "digital_tonpays_v2_callback_inbox_tenant_id_id_pk" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "digital_tonpays_v2_callback_delivery_key" UNIQUE("tenant_id","provider_account_id","delivery_id"),
	CONSTRAINT "digital_tonpays_v2_callback_event_key" UNIQUE("tenant_id","provider_account_id","invoice_id","event"),
	CONSTRAINT "digital_tonpays_v2_callback_provider_check" CHECK (provider = 'TONPAYS_V2'),
	CONSTRAINT "digital_tonpays_v2_callback_event_check" CHECK (event IN ('invoice.processing', 'invoice.approved', 'invoice.rejected', 'invoice.need_action_less', 'invoice.need_action_more', 'invoice.cancelled', 'invoice.expired', 'invoice.verified', 'invoice.verification_blocked')),
	CONSTRAINT "digital_tonpays_v2_callback_currency_check" CHECK (currency = 'IRR'),
	CONSTRAINT "digital_tonpays_v2_callback_figures_check" CHECK (request_amount > 0 AND final_amount > 0 AND paid_amount >= 0
        AND payer_fee_amount >= 0 AND merchant_fee_amount >= 0),
	CONSTRAINT "digital_tonpays_v2_callback_fields_check" CHECK (length(delivery_id) BETWEEN 1 AND 128
        AND length(invoice_id) BETWEEN 1 AND 128
        AND length(order_id) BETWEEN 1 AND 20
        AND length(payer) BETWEEN 3 AND 64
        AND evidence_digest ~ '^[0-9a-f]{64}$'
        AND provider_updated_at >= provider_created_at),
	CONSTRAINT "digital_tonpays_v2_callback_lease_check" CHECK (attempts >= 0 AND (lease_until IS NULL OR (attempts > 0 AND scheduled_at IS NULL AND review_at IS NULL))
        AND (scheduled_at IS NULL OR review_at IS NULL)),
	CONSTRAINT "digital_tonpays_v2_callback_review_check" CHECK ((review_at IS NULL) = (review_reason IS NULL)
        AND (review_reason IS NULL OR review_reason IN ('ATTEMPT_NOT_FOUND','IDENTITY_MISMATCH','RETRY_EXHAUSTED')))
);
--> statement-breakpoint
ALTER TABLE "digital_tonpays_v2_callback_inbox" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "digital_tonpays_v2_callback_inbox" ADD CONSTRAINT "digital_tonpays_v2_callback_account_fk" FOREIGN KEY ("tenant_id","provider","provider_account_id") REFERENCES "public"."digital_gateway_credentials"("tenant_id","provider","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "digital_tonpays_v2_callback_received_idx" ON "digital_tonpays_v2_callback_inbox" USING btree ("tenant_id","received_at");--> statement-breakpoint
CREATE INDEX "digital_tonpays_v2_callback_due_idx" ON "digital_tonpays_v2_callback_inbox" USING btree ("tenant_id","next_attempt_at","id") WHERE scheduled_at IS NULL AND review_at IS NULL;--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "digital_tonpays_v2_callback_inbox" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));