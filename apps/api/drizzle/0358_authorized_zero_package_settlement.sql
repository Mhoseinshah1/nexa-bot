ALTER TABLE "payments" DROP CONSTRAINT "payments_evidence_kind_check";--> statement-breakpoint
ALTER TABLE "payments" DROP CONSTRAINT "payments_amount_check";--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_evidence_kind_check" CHECK (evidence_kind IS NULL OR evidence_kind IN ('OPERATOR_REVIEW', 'WALLET_DEBIT', 'AUTHORIZED_ZERO_PRICE', 'GATEWAY_CALLBACK', 'RECONCILIATION', 'GATEWAY_INQUIRY', 'LEGACY_IMPORT')) NOT VALID;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_amount_check" CHECK (amount > 0 OR (
      amount = 0 AND method = 'WALLET' AND order_id IS NOT NULL
      AND (evidence_kind = 'AUTHORIZED_ZERO_PRICE' OR (state = 'PENDING' AND evidence_kind IS NULL))
    ) IS TRUE) NOT VALID;