import {
  PAYMENT_GATEWAY_API_KEY_MAX_LENGTH,
  type GatewayApprovalVerdict,
  type Money,
  type ResolvedConversion,
  type TonPaysV2RejectionCode,
  type TonPaysV2VerificationStatus,
} from '@nexa/contracts';
import { rialOfToman } from './tetrapay.js';
import type {
  GatewayInvoiceRecord,
  GatewayProviderFacts,
  GatewayReceiptSubmissionRecord,
} from '../application/gateway-invoice-ports.js';
import {
  asciiDigits,
  receiptSubmissionRecorded,
  type RefundCardInput,
} from './tonpays-telegram.js';

// Internal evidence. The client accepts only the provider's closed vocabulary,
// which cannot supply either of these codes.
export const TONPAYS_V2_ORDER_NOT_FOUND = 'nexa.tonpays_v2_order_not_found';
export const TONPAYS_V2_RETRY_PENDING = 'nexa.tonpays_v2_retry_pending';
export const TONPAYS_V2_RECEIPT_SEEN = 'gateway_invoice.tonpays_v2_receipt_seen';
export const TONPAYS_V2_MINIMUM_RIAL = 100_000n;
export const TONPAYS_V2_MAXIMUM_RIAL = 100_000_000n;
export const TONPAYS_V2_RECEIPT_LIMIT = 3;
export const TONPAYS_V2_CARD_CHANGE_COOLDOWN_SECONDS = 60;

export function isTonPaysV2ApiKey(value: string): boolean {
  return value.length <= PAYMENT_GATEWAY_API_KEY_MAX_LENGTH && /^[\x21-\x7e]+$/u.test(value);
}

export function isTonPaysV2SigningSecret(value: string): boolean {
  return value.length <= PAYMENT_GATEWAY_API_KEY_MAX_LENGTH && /^whsec_[^\s\p{Cc}]+$/u.test(value);
}

export function tonPaysV2AmountOf(amount: Money, conversion: ResolvedConversion): bigint | null {
  if (conversion.policy !== 'SAME_UNIT') return null;
  const rial =
    amount.currency === 'IRR'
      ? amount.amountMinor
      : amount.currency === 'IRT'
        ? rialOfToman(amount.amountMinor)
        : null;
  if (rial === null || rial < TONPAYS_V2_MINIMUM_RIAL || rial > TONPAYS_V2_MAXIMUM_RIAL) {
    return null;
  }
  return rial;
}

/** What the provider asks of the payer before it shows a card. The link is its own page. */
export interface TonPaysV2Verification {
  readonly status: TonPaysV2VerificationStatus;
  readonly url: string | null;
  readonly attemptsLeft: number;
}

/** Whether the provider still withholds the card, and refuses a receipt or a card change. */
export function tonPaysV2Unverified(
  verification: TonPaysV2Verification | null | undefined,
): boolean {
  return verification != null && verification.status !== 'verified';
}

export interface TonPaysV2InvoiceIdentity {
  readonly invoiceId: string | null;
  readonly orderId: string;
  readonly payer: string;
  readonly requestAmount: bigint;
  readonly finalAmount: bigint | null;
}

export interface TonPaysV2InvoiceAmounts {
  readonly requestAmount: bigint;
  readonly finalAmount: bigint;
  readonly paidAmount: bigint;
  readonly payerFeeAmount: bigint;
  readonly merchantFeeAmount: bigint | null;
  readonly remainingAmount: bigint;
}

export interface TonPaysV2InvoiceObservation extends TonPaysV2InvoiceAmounts {
  /** GET timing only. Never extends Nexa's payment or delivery window. */
  readonly expiresAt?: Date;
  /** A receipt uploaded outside Nexa still requires review on an expired invoice. */
  readonly hasReceipts?: true;
  /** Why it was rejected, when it was. Absent from a signed callback's evidence. */
  readonly rejectionCode?: TonPaysV2RejectionCode | null;
  /** Absent from a signed callback's evidence; null when the invoice asks for none. */
  readonly verification?: TonPaysV2Verification | null;
  readonly refundUrl?: string | null;
  readonly invoiceId: string;
  readonly orderId: string;
  readonly payer: string;
  readonly currency: string;
  readonly status:
    | 'pending'
    | 'processing'
    | 'need_action_less'
    | 'need_action_more'
    | 'approved'
    | 'rejected'
    | 'cancelled'
    | 'expired';
}

/** Match the attempt before exposing any instructions or applying any financial evidence. */
export function tonPaysV2MatchesInvoice(
  expected: TonPaysV2InvoiceIdentity,
  observed: TonPaysV2InvoiceObservation,
): boolean {
  return (
    observed.invoiceId.length > 0 &&
    (expected.invoiceId === null || observed.invoiceId === expected.invoiceId) &&
    observed.orderId === expected.orderId &&
    observed.payer === expected.payer &&
    observed.currency === 'IRR' &&
    observed.requestAmount === expected.requestAmount &&
    (expected.finalAmount === null || observed.finalAmount === expected.finalAmount) &&
    observed.paidAmount >= 0n &&
    observed.payerFeeAmount >= 0n &&
    (observed.merchantFeeAmount === null || observed.merchantFeeAmount >= 0n) &&
    observed.finalAmount >= observed.requestAmount + observed.payerFeeAmount &&
    observed.remainingAmount === observed.finalAmount - observed.paidAmount
  );
}

/** Distinguish the invoice's collection amount from provider fees and overpayment. */
export function tonPaysV2InvoiceBreakdown(observed: TonPaysV2InvoiceAmounts): {
  readonly uniqueAmountAdjustment: bigint;
  readonly overpaymentAmount: bigint;
} {
  const uniqueAmountAdjustment =
    observed.finalAmount - observed.requestAmount - observed.payerFeeAmount;
  const overpaymentAmount =
    observed.paidAmount > observed.finalAmount ? observed.paidAmount - observed.finalAmount : 0n;
  return { uniqueAmountAdjustment, overpaymentAmount };
}

export function tonPaysV2InvoiceVerdict(
  expected: TonPaysV2InvoiceIdentity,
  observed: TonPaysV2InvoiceObservation,
  signedApproval: TonPaysV2InvoiceObservation | null,
): GatewayApprovalVerdict {
  if (!tonPaysV2MatchesInvoice(expected, observed)) return 'MISMATCH';
  switch (observed.status) {
    case 'approved':
      if (observed.paidAmount < observed.finalAmount) return 'MISMATCH';
      // This attempt must already have bound the invoice ID and exact payable amount.
      // A missed callback supplies evidence for reconciliation without authorizing delivery.
      if (expected.invoiceId === null || expected.finalAmount === null || signedApproval === null) {
        return 'OPEN';
      }
      return signedApproval.status === 'approved' &&
        tonPaysV2MatchesInvoice(expected, signedApproval) &&
        signedApproval.paidAmount === observed.paidAmount &&
        signedApproval.payerFeeAmount === observed.payerFeeAmount
        ? 'APPROVED'
        : 'MISMATCH';
    case 'rejected':
      // pp. 43–44 plus TonPays support clarification for WWN3DG7P. Only an
      // explicit other verdict can treat the earlier transfer as history.
      if (signedApproval !== null || observed.rejectionCode == null) return 'MISMATCH';
      if (observed.rejectionCode === 'other') return 'UNSUCCESSFUL';
      // Pp. 64–65: a payer who sent too little and stopped there is refunded by the provider. What
      // arrived is not a payment and is not this shop's.
      if (observed.rejectionCode === 'underpaid') {
        return observed.paidAmount < observed.finalAmount ? 'UNSUCCESSFUL' : 'MISMATCH';
      }
      return observed.paidAmount !== 0n ? 'MISMATCH' : 'UNSUCCESSFUL';
    case 'cancelled':
      return signedApproval !== null || observed.paidAmount !== 0n ? 'MISMATCH' : 'UNSUCCESSFUL';
    case 'need_action_less':
      return observed.remainingAmount > 0n ? 'OPEN' : 'MISMATCH';
    case 'need_action_more':
      return observed.remainingAmount < 0n ? 'OPEN' : 'MISMATCH';
    case 'expired':
    case 'pending':
    case 'processing':
      return 'OPEN';
  }
}

/** V2 keeps the original invoice ID when it asks for more money. Match the current ask. */
export function tonPaysV2RemainderFacts(
  invoice: Pick<
    GatewayInvoiceRecord,
    'providerStatus' | 'providerInvoiceId' | 'tonPaysV2RemainingAmount'
  >,
  facts: GatewayProviderFacts | null,
): GatewayProviderFacts | null {
  return invoice.providerStatus === 'need_action_less' &&
    invoice.providerInvoiceId !== null &&
    facts?.need === 'LESS' &&
    facts.remainingInvoiceId === invoice.providerInvoiceId &&
    facts.remainingAmount === invoice.tonPaysV2RemainingAmount
    ? facts
    : null;
}

export function tonPaysV2RemainderReceiptSubmitted(
  invoice: Pick<
    GatewayInvoiceRecord,
    'providerStatus' | 'providerInvoiceId' | 'tonPaysV2RemainingAmount'
  >,
  facts: GatewayProviderFacts | null,
  submissions: readonly GatewayReceiptSubmissionRecord[],
): boolean {
  const stage = tonPaysV2RemainderFacts(invoice, facts)?.remainingStageStartedAt;
  // A receipt with the same timestamp as the provider observation cannot prove it followed it.
  return (
    stage !== undefined &&
    submissions.some(
      (one) =>
        one.providerInvoiceId === invoice.providerInvoiceId &&
        one.createdAt > stage &&
        receiptSubmissionRecorded(one),
    )
  );
}

export function tonPaysV2ReceiptAvailable(
  status: string | null,
  submissions: readonly { readonly state: string; readonly inquiryResolvedAt: Date | null }[],
  /** P. 37: the provider refuses every receipt until the payer has verified. */
  verification: TonPaysV2Verification | null | undefined,
): boolean {
  if (tonPaysV2Unverified(verification)) return false;
  if (
    status !== null &&
    status !== 'pending' &&
    status !== 'expired' &&
    status !== 'processing' &&
    status !== 'need_action_less'
  )
    return false;
  const capacityUsed = submissions.filter(({ state }) => state === 'ACCEPTED').length;
  return (
    capacityUsed < TONPAYS_V2_RECEIPT_LIMIT &&
    !submissions.some(
      ({ state, inquiryResolvedAt }) =>
        state === 'QUEUED' ||
        state === 'SENDING' ||
        (state === 'UNKNOWN' && inquiryResolvedAt === null),
    )
  );
}

export function tonPaysV2ReceiptDeadline(
  payment: {
    readonly state: string;
    readonly expiresAt: Date | null;
    readonly providerReviewUntil: Date | null;
  },
  lateWindowMs: number,
): Date | null {
  const deadline = payment.providerReviewUntil ?? payment.expiresAt;
  if (deadline === null) return null;
  if (payment.state === 'PENDING') return deadline;
  return payment.state === 'EXPIRED' && lateWindowMs > 0
    ? new Date(deadline.getTime() + lateWindowMs)
    : null;
}

/** A confirmed destination consists of the card, holder and explicit consent in one message. */
export function confirmedTonPaysV2RefundCard(text: string): string | null {
  const [number, holder, confirmation, ...extra] = text.trim().split(/\r?\n/u);
  if (
    extra.length > 0 ||
    !number?.trim() ||
    !holder?.trim() ||
    !/^ت[أا]یید می[\s\u200c]*کنم$/u.test(confirmation?.trim().normalize('NFC') ?? '')
  )
    return null;
  return `${number.trim()}\n${holder.trim()}`;
}

export function parseTonPaysV2RefundDestination(text: string): RefundCardInput | null {
  const [number, holder, ...extra] = text.trim().split(/\r?\n/u);
  if (number === undefined || holder === undefined || extra.length > 0) return null;
  const cardNumber = asciiDigits(number).replace(/[\s-]/gu, '');
  const cardHolder = holder.trim();
  return /^\d{16}$/u.test(cardNumber) &&
    cardHolder.length > 0 &&
    cardHolder.length <= 255 &&
    !/\p{Cc}/u.test(cardHolder)
    ? { cardNumber, cardHolder }
    : null;
}
