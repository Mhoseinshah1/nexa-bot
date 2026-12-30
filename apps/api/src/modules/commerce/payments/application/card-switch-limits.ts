import {
  CARD_SWITCH_SETTING_KEYS,
  type PaymentGatewayProvider,
  type TenantContext,
} from '@nexa/contracts';
import type { SettingsResolver } from '../../../control/settings/application/settings-resolver.js';
import type { CardChangeAllowance } from '../domain/tonpays-telegram.js';
import type { CardSwitchLimits } from './card-switch-policy.js';

/**
 * R5C-1's three owner limits on a card switch, read once for both card-to-card lanes — the
 * manual switch (`CardSwitchService`) and, since R8 A2, the TonPays card change — so the two
 * can never read the bounds differently. Inside the caller's transaction when it passes one.
 */
export async function readCardSwitchLimits(
  settings: Pick<SettingsResolver, 'valueOf'>,
  scope: TenantContext,
  tx?: unknown,
): Promise<CardSwitchLimits> {
  const read = (
    key: (typeof CARD_SWITCH_SETTING_KEYS)[keyof typeof CARD_SWITCH_SETTING_KEYS],
  ): Promise<number> => settings.valueOf<number>(scope, key, tx);
  return {
    maxSwitches: await read(CARD_SWITCH_SETTING_KEYS.MAX_SWITCHES),
    cooldownSeconds: await read(CARD_SWITCH_SETTING_KEYS.COOLDOWN_SECONDS),
    maxDistinctCards: await read(CARD_SWITCH_SETTING_KEYS.MAX_DISTINCT_CARDS),
  };
}

/**
 * V2 rotates through provider-owned destinations and never reuses a card (pp. 59–60).
 * Applying the manual lane's two-card default stops rotation after the first change.
 * Keep every explicit owner cap, including a stored value equal to the manual default.
 * A malformed stored row retains the resolver's conservative fallback.
 */
export async function readGatewaySwitchLimits(
  settings: Pick<SettingsResolver, 'valueOf' | 'resolve'>,
  scope: TenantContext,
  provider: PaymentGatewayProvider,
  tx?: unknown,
): Promise<CardChangeAllowance['limits']> {
  if (provider !== 'TONPAYS_V2') return readCardSwitchLimits(settings, scope, tx);
  const cap = async (
    key:
      | typeof CARD_SWITCH_SETTING_KEYS.MAX_SWITCHES
      | typeof CARD_SWITCH_SETTING_KEYS.MAX_DISTINCT_CARDS,
  ): Promise<number | null> => {
    const setting = await settings.resolve(scope, key, tx);
    return setting.version === null ? null : Number(setting.value);
  };
  return {
    maxSwitches: await cap(CARD_SWITCH_SETTING_KEYS.MAX_SWITCHES),
    cooldownSeconds: await settings.valueOf<number>(
      scope,
      CARD_SWITCH_SETTING_KEYS.COOLDOWN_SECONDS,
      tx,
    ),
    maxDistinctCards: await cap(CARD_SWITCH_SETTING_KEYS.MAX_DISTINCT_CARDS),
  };
}
