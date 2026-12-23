import {
  DIGITAL_ADAPTER_CAPABILITIES,
  digitalSettingsUnsupported,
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

/** One method for the administrator: a single state that says whether it takes digital payments. */
export function digitalRouteStatus(
  provider: DigitalPaymentMethod,
  settings: DigitalRouteSettings | null,
): DigitalRouteStatus {
  const { channels, latePaymentPolicy } = DIGITAL_ADAPTER_CAPABILITIES[provider];
  // A method nobody can pay with stays off here whatever an earlier release stored for it.
  const wanted = settings?.enabled === true && channels.length > 0;
  const needsCorrection =
    wanted && settings !== null && digitalSettingsUnsupported(provider, settings);
  return {
    provider,
    channels: [...channels],
    enabled: wanted && !needsCorrection,
    needsCorrection,
    latePaymentPolicy,
    settings,
  };
}

/** Everything that stops this order from being paid this way. Empty: it may. Starts no payment. */
export function digitalRouteBlockers(
  provider: DigitalPaymentMethod,
  settings: DigitalRouteSettings | null,
  channel: SalesChannel,
  facts: DigitalPaymentFacts,
  { issuedAttempt = false }: { readonly issuedAttempt?: boolean } = {},
): DigitalRouteBlocker[] {
  const blockers: DigitalRouteBlocker[] = [];
  if (!DIGITAL_ADAPTER_CAPABILITIES[provider].channels.includes(channel)) {
    blockers.push('NOT_SUPPORTED');
  }
  // Switching a method off stops new attempts. One already issued still has to meet its rules.
  if (settings === null || (!settings.enabled && !issuedAttempt)) blockers.push('DOMAIN_DISABLED');
  if (settings !== null) {
    if (digitalSettingsUnsupported(provider, settings)) blockers.push('SETTINGS_UNSUPPORTED');
    blockers.push(...orderBlockers(settings, facts));
  }
  return blockers;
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
