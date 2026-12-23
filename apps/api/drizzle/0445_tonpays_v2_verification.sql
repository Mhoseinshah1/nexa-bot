ALTER TABLE "gateway_invoices" DROP CONSTRAINT "gateway_invoices_provider_user_id_check";--> statement-breakpoint
ALTER TABLE "tonpays_v2_callback_inbox" DROP CONSTRAINT "tonpays_v2_callback_event_check";--> statement-breakpoint
ALTER TABLE "gateway_invoices" ADD COLUMN "tonpays_v2_verification" jsonb;--> statement-breakpoint
ALTER TABLE "gateway_invoices" ADD COLUMN "tonpays_v2_refund_url" text;--> statement-breakpoint
ALTER TABLE "gateway_invoices" ADD CONSTRAINT "gateway_invoices_tonpays_v2_verification_check" CHECK ((tonpays_v2_verification IS NULL AND tonpays_v2_refund_url IS NULL) OR (provider = 'TONPAYS_V2'
          AND (tonpays_v2_verification IS NULL
            OR COALESCE(tonpays_v2_verification->>'status' IN ('pending', 'verified', 'blocked'), false)))) NOT VALID;--> statement-breakpoint
ALTER TABLE "gateway_invoices" ADD CONSTRAINT "gateway_invoices_provider_user_id_check" CHECK (provider_user_id IS NULL OR (provider IN ('CENTRALPAY', 'CUSTOM') AND provider_user_id ~ '^[0-9]{10}$')
          OR (provider = 'TONPAYS_V2' AND provider_user_id ~ '^[0-9]{3,64}$')) NOT VALID;--> statement-breakpoint
ALTER TABLE "tonpays_v2_callback_inbox" ADD CONSTRAINT "tonpays_v2_callback_event_check" CHECK (event IN ('invoice.processing', 'invoice.approved', 'invoice.rejected', 'invoice.need_action_less', 'invoice.need_action_more', 'invoice.cancelled', 'invoice.expired', 'invoice.verified', 'invoice.verification_blocked')) NOT VALID;