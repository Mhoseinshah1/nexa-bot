/** TonPays API V2, pp. 34 and 52. Keep persistence and HTTP validation on one vocabulary. */
export const TONPAYS_V2_CALLBACK_EVENTS = [
  'invoice.processing',
  'invoice.approved',
  'invoice.rejected',
  'invoice.need_action_less',
  'invoice.need_action_more',
  'invoice.cancelled',
  'invoice.expired',
] as const;
export type TonPaysV2CallbackEvent = (typeof TONPAYS_V2_CALLBACK_EVENTS)[number];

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
