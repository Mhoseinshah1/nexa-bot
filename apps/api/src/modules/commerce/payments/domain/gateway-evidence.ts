import type {
  GatewayCardChangeState,
  GatewayInvoiceCreationState,
  GatewayProviderNeedKind,
  GatewayProviderRequestState,
  GatewayReceiptSubmissionState,
  PaymentGatewayProvider,
} from '@nexa/contracts';

// Only the evidence used by card, receipt and cancellation decisions.
// The application records extend these inputs with persistence and transport details.
export interface GatewayInvoiceFacts {
  readonly provider: PaymentGatewayProvider;
  readonly providerInvoiceId: string | null;
  readonly creationState: GatewayInvoiceCreationState;
  readonly tonPaysV2RemainingAmount?: bigint;
  readonly providerStatus: string | null;
  readonly providerPaid: boolean | null;
  readonly cardReceivedAt: Date | null;
  /** What the provider last said about changing the card. Null: it did not say. */
  readonly cardChangeShown: boolean | null;
  readonly cardChangeCooldownUntil: Date | null;
  readonly cardChangeExhausted: boolean | null;
}

export interface GatewayCardChangeFacts {
  readonly state: GatewayCardChangeState;
  readonly requestedAt: Date;
  readonly decidedAt: Date | null;
}

export interface GatewayReceiptSubmissionFacts {
  readonly providerInvoiceId: string;
  readonly state: GatewayReceiptSubmissionState;
  readonly inquiryResolvedAt: Date | null;
  readonly createdAt: Date;
}

export interface GatewayProviderRequestFacts {
  readonly state: GatewayProviderRequestState;
  readonly requestedAt: Date;
  readonly decidedAt: Date | null;
  readonly errorCode: string | null;
}

/**
 * Round 11 A8: a write the provider refused for its rate limit (it did nothing), or one the
 * adapter's own limiter held (`notSent`: nothing left the process). `retryAfterMs` is how long
 * every call on that credential now waits — the provider's `Retry-After` or the back-off.
 */
export interface GatewayRateLimitedOutcome {
  readonly kind: 'RATE_LIMITED';
  readonly code: string;
  readonly retryAfterMs?: number;
  readonly notSent?: true;
}

/**
 * A receipt upload (audit §5.2). `ACCEPTED` carries what the answer said as METADATA:
 * `status` bounded, `paid` and `receiptReceived` as the raw JSON values, judged only by
 * `receiptAcknowledged` (which accepts the boolean `true` and the exact string
 * `processing`). Nothing here ever reaches settlement.
 */
export type GatewayReceiptOutcome =
  | {
      readonly kind: 'ACCEPTED';
      readonly status: string | null;
      readonly paid: unknown;
      readonly receiptReceived: unknown;
    }
  | {
      readonly kind: 'REFUSED';
      readonly code: string;
      readonly configuration: boolean;
      /** The provider refused the IMAGE (type, size): the customer may send another. */
      readonly receiptRefused: boolean;
    }
  | GatewayRateLimitedOutcome
  | { readonly kind: 'NOT_FOUND'; readonly code: string }
  | { readonly kind: 'UNKNOWN'; readonly code: string };

/**
 * What an inquiry told Nexa the customer owes next (Round 6): read defensively from the
 * answer's `action_required_less` / `action_required_more` fields and `reject_reasons`. A field
 * of an unexpected shape is `null` — no information, never an approval. All amounts are the
 * provider's own metadata, in Toman: shown to the customer as the provider's instruction and
 * never used to settle, credit or refund anything.
 */
export interface GatewayProviderFacts {
  readonly need: GatewayProviderNeedKind | null;
  readonly remainingAmount: bigint | null;
  readonly remainingCardNumber: string | null;
  readonly remainingCardHolder: string | null;
  /** Path-safe (`isSafeInvoiceId`), or null. The invoice a remainder's receipt is sent to. */
  readonly remainingInvoiceId: string | null;
  readonly remainingReceiptReceived: boolean | null;
  /** First persisted observation of this remainder identity and amount. */
  readonly remainingStageStartedAt?: Date;
  readonly refundAmount: bigint | null;
  readonly refundPending: boolean | null;
  /** Sanitised (`parseRejectReasons`); empty when the provider named none. */
  readonly rejectReasons: readonly string[];
}
