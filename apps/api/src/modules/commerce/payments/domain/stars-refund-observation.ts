/** Immutable identity from the confirmed digital Stars invoice. */
export interface StarsRefundIdentity {
  readonly tenantId: string;
  readonly botInstanceId: string;
  readonly chargeId: string;
  readonly payerTelegramUserId: string;
  readonly amountXtr: bigint;
  readonly chargeAtSeconds: number;
}

/** One normalized transaction from the bot's authoritative transaction history. */
export type StarsHistoryEntry =
  | { readonly chargeId: string; readonly direction: 'INCOMING' }
  | {
      readonly chargeId: string;
      readonly direction: 'OUTGOING';
      readonly recipientTelegramUserId: string | null;
      readonly amountXtr: bigint;
      /** The optional provider fraction, normalized to zero when omitted. */
      readonly nanostarAmount: number;
      readonly occurredAtSeconds: number;
    };

export interface StarsHistoryObservation {
  /** Scope of the authorized reader, bound before the provider call. */
  readonly tenantId: string;
  readonly botInstanceId: string;
  readonly readAtSeconds: number;
  readonly entries: readonly StarsHistoryEntry[];
}

export type StarsRefundObservation =
  | { readonly kind: 'MATCH'; readonly occurredAtSeconds: number }
  | { readonly kind: 'NO_MATCH' }
  | { readonly kind: 'INCONSISTENT' };

/**
 * Classifies read evidence only. A matching entry is a witness for policy review.
 * Absence leaves the outcome undecided, including in a scan believed complete.
 */
export function observeStarsRefund(
  identity: StarsRefundIdentity,
  observation: StarsHistoryObservation,
): StarsRefundObservation {
  if (
    identity.tenantId !== observation.tenantId ||
    identity.botInstanceId !== observation.botInstanceId ||
    identity.chargeId.length === 0 ||
    identity.payerTelegramUserId.length === 0 ||
    identity.amountXtr <= 0n ||
    !Number.isSafeInteger(identity.chargeAtSeconds) ||
    identity.chargeAtSeconds <= 0 ||
    !Number.isSafeInteger(observation.readAtSeconds) ||
    observation.readAtSeconds < identity.chargeAtSeconds
  ) {
    return { kind: 'INCONSISTENT' };
  }

  let occurredAtSeconds: number | undefined;
  for (const entry of observation.entries) {
    // Telegram uses the original incoming payment's id again on a refund.
    if (entry.chargeId !== identity.chargeId || entry.direction === 'INCOMING') continue;
    if (
      entry.recipientTelegramUserId !== identity.payerTelegramUserId ||
      entry.amountXtr !== identity.amountXtr ||
      entry.nanostarAmount !== 0 ||
      !Number.isSafeInteger(entry.occurredAtSeconds) ||
      entry.occurredAtSeconds < identity.chargeAtSeconds ||
      entry.occurredAtSeconds > observation.readAtSeconds ||
      (occurredAtSeconds !== undefined && occurredAtSeconds !== entry.occurredAtSeconds)
    ) {
      return { kind: 'INCONSISTENT' };
    }
    occurredAtSeconds = entry.occurredAtSeconds;
  }

  return occurredAtSeconds === undefined
    ? { kind: 'NO_MATCH' }
    : { kind: 'MATCH', occurredAtSeconds };
}
