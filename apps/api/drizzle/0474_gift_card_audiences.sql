ALTER TABLE "gift_card_redemption_attempts" DROP CONSTRAINT "gift_card_redemption_attempts_outcome_check";--> statement-breakpoint
ALTER TABLE "gift_card_batches" ADD COLUMN "audience" jsonb;--> statement-breakpoint
ALTER TABLE "gift_card_redemption_attempts" ADD CONSTRAINT "gift_card_redemption_attempts_outcome_check" CHECK (outcome IN ('MALFORMED', 'UNKNOWN', 'USED', 'EXPIRED', 'DISABLED', 'LIMIT_REACHED', 'INELIGIBLE', 'CURRENCY_MISMATCH')) NOT VALID;--> statement-breakpoint
ALTER TABLE "gift_card_redemption_attempts" VALIDATE CONSTRAINT "gift_card_redemption_attempts_outcome_check";