/** TonPays API V2, pp. 34 and 52. Keep persistence and HTTP validation on one vocabulary. */
export const TONPAYS_V2_CALLBACK_EVENTS = [
  'invoice.processing',
  'invoice.approved',
  'invoice.rejected',
  'invoice.need_action_less',
  'invoice.need_action_more',
  'invoice.cancelled',
  'invoice.expired',
  // API v2, 1 Dey 1405, p. 37: the payer proved who they are, or used every attempt. The invoice is
  // still `pending` in both, and neither says anything about money.
  'invoice.verified',
  'invoice.verification_blocked',
] as const;
export type TonPaysV2CallbackEvent = (typeof TONPAYS_V2_CALLBACK_EVENTS)[number];

/** Pp. 36-38: the payer's verification on the provider's own page, before a card is shown. */
export const TONPAYS_V2_VERIFICATION_STATUSES = ['pending', 'verified', 'blocked'] as const;
export type TonPaysV2VerificationStatus = (typeof TONPAYS_V2_VERIFICATION_STATUSES)[number];

/** P. 42: why an invoice was rejected. */
export const TONPAYS_V2_REJECTION_CODES = [
  'receipt_amount_mismatch',
  'duplicate_receipt',
  'amount_not_received',
  'fake_receipt',
  'invalid_receipt',
  'destination_mismatch',
  // Less than the payable was transferred and the rest never came: what did come is given back.
  'underpaid',
  'other',
] as const;
export type TonPaysV2RejectionCode = (typeof TONPAYS_V2_REJECTION_CODES)[number];

/** A page of the provider's own that a customer is sent to: https, on tonpays.org, no credentials. */
export function isTonPaysPage(value: string): boolean {
  return (
    value.length <= 2048 &&
    /^https:\/\/(?:[a-z0-9-]+\.)+tonpays\.org(?:[/?#][^\s\p{Cc}]*)?$/iu.test(value)
  );
}

export const TONPAYS_V2_REFUND_PROVIDER_STATES = [
  'pending',
  'processing',
  'paid',
  'rejected',
  'cancelled',
] as const;
export type TonPaysV2RefundProviderStatus = (typeof TONPAYS_V2_REFUND_PROVIDER_STATES)[number];

/** UNKNOWN means Nexa has no current evidence of a payout result. */
export const TONPAYS_V2_REFUND_STATES = ['unknown', ...TONPAYS_V2_REFUND_PROVIDER_STATES] as const;
export type TonPaysV2RefundStatus = (typeof TONPAYS_V2_REFUND_STATES)[number];

export const TONPAYS_V2_REFUND_UNCERTAINTY = [
  'NOT_FOUND',
  'ACCOUNT_UNAVAILABLE',
  'RATE_LIMITED',
  'INQUIRY_FAILED',
  'IDENTITY_MISMATCH',
  'STALE_OBSERVATION',
] as const;
export type TonPaysV2RefundUncertainty = (typeof TONPAYS_V2_REFUND_UNCERTAINTY)[number];
