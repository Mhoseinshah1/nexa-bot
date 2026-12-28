import type { PaymentGatewayProvider } from '@nexa/contracts';

/**
 * What a RECORDED inquiry must show before an operator may resolve an UNKNOWN gateway
 * payment (`docs/tonpays-telegram-gateway-audit.md` §9.6.4, `docs/nowpayments-gateway-audit.md`
 * §5.5), per provider vocabulary — one table, so a new gateway adds a row rather than a
 * branch in the settlement code.
 *
 * - CONFIRMED needs the provider's approving status AND `provider_paid === true`, which the
 *   lane records only when the adapter's pure mapping said APPROVED (for NOWPayments:
 *   `finished` for exactly the invoiced price).
 * - FAILED needs one of the provider's "did not complete" statuses. For NOWPayments that
 *   includes `partially_paid`: the money that arrived is not what was invoiced, the order
 *   is not paid by it, and the operator settles the difference with the customer out of
 *   band (a refund at the provider, or a wallet credit through its own audited path).
 *   For NOWPayments only, an approving status recorded WITHOUT `paid === true` (a
 *   `finished` for another price) may be failed for the same reason.
 */
const RECONCILIATION_EVIDENCE: Readonly<
  Partial<
    Record<
      PaymentGatewayProvider,
      {
        readonly confirmed: readonly string[];
        readonly failed: readonly string[];
        /** An approving status recorded without `paid === true` may be failed (MISMATCH). */
        readonly failsUnpaidApproval: boolean;
      }
    >
  >
> = {
  /*
   * TonPays: `completed` without `paid === true` is still OPEN (the provider may yet say it
   * paid), so it is never grounds for failing — exactly as before NOWPayments existed.
   */
  TONPAYS: {
    confirmed: ['completed'],
    failed: ['rejected', 'expired', 'canceled'],
    failsUnpaidApproval: false,
  },
  TONPAYS_TELEGRAM: {
    confirmed: ['completed'],
    failed: ['rejected', 'expired', 'canceled'],
    failsUnpaidApproval: false,
  },
  // V2 records paid only after a matching signed approval and authenticated inquiry.
  // An expiry or incomplete approval carries no evidence of a failed payment.
  TONPAYS_V2: {
    confirmed: ['approved'],
    failed: [],
    failsUnpaidApproval: false,
  },
  NOWPAYMENTS: {
    confirmed: ['finished'],
    failed: ['failed', 'expired', 'refunded', 'partially_paid'],
    failsUnpaidApproval: true,
  },
  /*
   * CentralPay (`docs/centralpay-gateway-audit.md` §5.5): `verified` with `paid` is the
   * only confirmation — recorded only when the amount, the customer and a reference bound to
   * this attempt all matched. A `verified` recorded UNPAID (a MISMATCH) or an `unverified`
   * may be failed: neither is a payment of this order.
   */
  CENTRALPAY: {
    confirmed: ['verified'],
    failed: ['unverified'],
    failsUnpaidApproval: true,
  },
  /*
   * TetraPay (`docs/tetrapay-gateway-audit.md` §5.5): `paid` with `paid` recorded is the only
   * confirmation — recorded only when verify named this attempt's order id and exactly the
   * rial amount asked. A `paid` recorded UNPAID (a MISMATCH: another amount or order id) is
   * not a payment of this order and may be failed; `expired` is the provider's own "no".
   */
  TETRAPAY: {
    confirmed: ['paid'],
    failed: ['expired'],
    failsUnpaidApproval: true,
  },
  /*
   * Rialit (`docs/rialit-gateway-audit.md`): `paid` with `paid` recorded is the only
   * confirmation — recorded only when the status read named this attempt's order id, exactly
   * the Toman asked and no payer fee. The lane never fails a payment on `expired` or
   * `cancelled` (Rialit may still mark either paid); an OPERATOR reconciling an UNKNOWN payment
   * may, since Rialit's own words are that both "end the payment" — the operator's explicit,
   * audited decision, which moves no money. A `paid` recorded UNPAID (a MISMATCH) may be failed.
   */
  RIALIT: {
    confirmed: ['paid'],
    failed: ['expired', 'cancelled'],
    failsUnpaidApproval: true,
  },
  /*
   * The custom gateway (Round 10 C1, `docs/protocols/custom-gateway.md` §6): `PAID` with `paid`
   * recorded is the only confirmation — recorded only when the signed inquiry named this
   * attempt's invoice id and reference and exactly the rial amount asked and captured.
   * `FAILED` and `EXPIRED` are the bridge's final "no". `UNDERPAID` and `OVERPAID` — money the
   * bridge holds that is not what was asked — and a `PAID` recorded UNPAID (a mismatch) are not a
   * payment of this order and may be failed by an OPERATOR, whose audited decision moves no
   * money: the difference is settled with the customer out of band (`OQ-CG-03`).
   */
  CUSTOM: {
    confirmed: ['PAID'],
    failed: ['FAILED', 'EXPIRED', 'UNDERPAID', 'OVERPAID'],
    failsUnpaidApproval: true,
  },
};

/**
 * The routes whose settlement REQUIRES the provider's reference for the money to be bound to
 * the attempt first (CentralPay's `referenceId`): `confirmGatewayPayment` refuses one without
 * it, under the payment's lock, whatever its caller passed.
 */
const REFERENCE_BOUND_PROVIDERS: ReadonlySet<PaymentGatewayProvider> = new Set(['CENTRALPAY']);

export function requiresProviderReference(provider: PaymentGatewayProvider): boolean {
  return REFERENCE_BOUND_PROVIDERS.has(provider);
}

/** Whether the recorded inquiry supports resolving the payment to `to`. */
export function reconciliationEvidenceAllows(
  provider: PaymentGatewayProvider,
  to: 'CONFIRMED' | 'FAILED',
  recorded: { readonly status: string | null; readonly paid: boolean | null },
): boolean {
  const vocabulary = RECONCILIATION_EVIDENCE[provider];
  if (vocabulary === undefined || recorded.status === null) return false;
  const approving = vocabulary.confirmed.includes(recorded.status);
  if (to === 'CONFIRMED') return approving && recorded.paid === true;
  /*
   * An approving status the lane did NOT record as paid (NOWPayments: `finished` for another
   * price — a MISMATCH) is not a payment of this order either, so it may be failed; without
   * this an UNKNOWN payment holding it would have no terminal exit.
   */
  return (
    vocabulary.failed.includes(recorded.status) ||
    (vocabulary.failsUnpaidApproval && approving && recorded.paid !== true)
  );
}

/** One provider's reconciliation vocabulary, as `reconciliationEvidenceAllows` reads it. */
export interface ReconciliationVocabulary {
  readonly provider: PaymentGatewayProvider;
  readonly confirmed: readonly string[];
  readonly failed: readonly string[];
  readonly failsUnpaidApproval: boolean;
  /** A CONFIRMED resolution also needs the provider's reference bound (CentralPay). */
  readonly confirmRequiresReference: boolean;
}

/**
 * The table above, as rows, for the ONE other reader: the Payment Operations Center's
 * `NEEDS_RECONCILIATION` queue, which asks in SQL the question `reconciliationEvidenceAllows`
 * and `reconcileGatewayPayment` ask in TypeScript ("could an operator reconcile this now?").
 * Derived from the same constant, never restated — and `payment-operations.test.ts` holds
 * the two to the same answers over every provider, status, `paid` and reference value.
 */
export function reconciliationVocabularies(): readonly ReconciliationVocabulary[] {
  return (
    Object.entries(RECONCILIATION_EVIDENCE) as [
      PaymentGatewayProvider,
      NonNullable<(typeof RECONCILIATION_EVIDENCE)[PaymentGatewayProvider]>,
    ][]
  ).map(([provider, vocabulary]) => ({
    provider,
    confirmed: vocabulary.confirmed,
    failed: vocabulary.failed,
    failsUnpaidApproval: vocabulary.failsUnpaidApproval,
    confirmRequiresReference: requiresProviderReference(provider),
  }));
}

/**
 * Whether an operator could resolve an UNKNOWN payment holding this recorded evidence to
 * EITHER terminal state right now — exactly the two checks `reconcileGatewayPayment` makes
 * under the lock, minus the lock. The TypeScript twin of the queue's SQL.
 */
export function reconcilableNow(
  provider: PaymentGatewayProvider,
  recorded: {
    readonly status: string | null;
    readonly paid: boolean | null;
    readonly providerChargeId: string | null;
  },
): boolean {
  const confirmable =
    reconciliationEvidenceAllows(provider, 'CONFIRMED', recorded) &&
    (!requiresProviderReference(provider) || recorded.providerChargeId !== null);
  return confirmable || reconciliationEvidenceAllows(provider, 'FAILED', recorded);
}

/**
 * The provider statuses that mean "part of the money arrived" — the `PARTIAL` queue. Only
 * a provider whose own vocabulary has one is listed: NOWPayments' `partially_paid`
 * (`domain/nowpayments.ts`, a MISMATCH that never fulfils) and the custom bridge's
 * `UNDERPAID` (`docs/protocols/custom-gateway.md` §6: 0 < `amount_paid` < `amount`, held for an
 * operator — Codex on #336). `OVERPAID` is not part of the money and is not listed. No other
 * route reports a partial payment, so none is invented for them. A status added here is added
 * to `gateway_invoices_tenant_attention_v2_idx` (`online-indexes.ts`) too.
 */
export const PARTIAL_PAYMENT_STATUSES: Readonly<
  Partial<Record<PaymentGatewayProvider, readonly string[]>>
> = {
  TONPAYS_V2: ['need_action_less'],
  NOWPAYMENTS: ['partially_paid'],
  CUSTOM: ['UNDERPAID'],
};
