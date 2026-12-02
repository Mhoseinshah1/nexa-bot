ALTER TABLE "payments" DROP CONSTRAINT "payments_amount_check";--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_amount_check" CHECK (amount > 0 OR (
      amount = 0 AND method = 'WALLET' AND order_id IS NOT NULL
      AND (evidence_kind = 'AUTHORIZED_ZERO_PRICE'
           OR (evidence_kind = 'RECONCILIATION' AND evidence_note = 'AUTHORIZED_ZERO_PRICE')
           OR (state = 'PENDING' AND evidence_kind IS NULL))
    ) IS TRUE) NOT VALID;