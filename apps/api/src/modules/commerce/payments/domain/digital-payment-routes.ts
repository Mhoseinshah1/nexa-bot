import {
  CHANNEL_PAYMENT_POLICY,
  DIGITAL_ADAPTER_CAPABILITIES,
  type DigitalPaymentMethod,
  type DigitalRouteBlocker,
  type DigitalRouteSettings,
  type DigitalRouteStatus,
  type Money,
  type SalesChannel,
} from '@nexa/contracts';

export interface DigitalPaymentFacts {
  readonly amount: Money;
  readonly confirmedPayments: number;
  readonly accountAgeDays: number;
}

/** Without order facts this is the operator's policy preview. No payment is started here. */
export function evaluateDigitalRoute(
  provider: DigitalPaymentMethod,
  settings: DigitalRouteSettings | null,
  channel: SalesChannel,
  facts?: DigitalPaymentFacts,
  { issuedAttempt = false }: { readonly issuedAttempt?: boolean } = {},
): DigitalRouteStatus {
  const { supportsDigitalPurchase: supported, latePaymentPolicy } =
    DIGITAL_ADAPTER_CAPABILITIES[provider];
  const enabled = settings?.enabled === true;
  const allowed: readonly DigitalPaymentMethod[] = CHANNEL_PAYMENT_POLICY.DIGITAL_PURCHASE[channel];
  const blockers: DigitalRouteBlocker[] = [];
  if (!supported) blockers.push('NOT_SUPPORTED');
  // Route availability limits issuance. An issued attempt still requires the route's policy.
  if (settings === null || (!enabled && !issuedAttempt)) blockers.push('DOMAIN_DISABLED');
  if (!allowed.includes(provider)) blockers.push('CHANNEL_POLICY');
  if (settings !== null && facts !== undefined) blockers.push(...orderBlockers(settings, facts));
  return {
    provider,
    supported,
    enabled,
    eligible: blockers.length === 0,
    blockers,
    latePaymentPolicy,
    settings,
  };
}

function orderBlockers(
  settings: DigitalRouteSettings,
  facts: DigitalPaymentFacts,
): DigitalRouteBlocker[] {
  const blockers: DigitalRouteBlocker[] = [];
  const min = BigInt(settings.minAmountMinor);
  const max = BigInt(settings.maxAmountMinor);
  if (facts.amount.currency !== settings.boundsCurrency) {
    blockers.push('BOUNDS_CURRENCY');
  } else {
    if (facts.amount.amountMinor < min) blockers.push('AMOUNT_BELOW_MINIMUM');
    if (max !== 0n && facts.amount.amountMinor > max) blockers.push('AMOUNT_ABOVE_MAXIMUM');
  }
  if (facts.confirmedPayments < settings.activateAfterPayments) {
    blockers.push('PAYMENT_COUNT_BELOW_MINIMUM');
  }
  if (
    settings.deactivateAfterPayments !== 0 &&
    facts.confirmedPayments >= settings.deactivateAfterPayments
  ) {
    blockers.push('PAYMENT_COUNT_AT_MAXIMUM');
  }
  if (facts.accountAgeDays < settings.activateAfterAccountDays) blockers.push('ACCOUNT_TOO_NEW');
  return blockers;
}
