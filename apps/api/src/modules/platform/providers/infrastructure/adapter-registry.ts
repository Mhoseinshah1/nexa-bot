import {
  isProviderType,
  isServiceAdapter,
  NexaError,
  PANEL_ERROR_CODES,
  PROVIDER_TYPES,
  type ProviderAdapter,
  type ProviderConnectionAdapter,
  type ProviderType,
} from '@nexa/contracts';
import { CustomPanelAdapter } from './custom-panel.adapter.js';
import type { ProviderBearerSessions } from './provider-bearer-sessions.js';
import { MarzbanAdapter } from './marzban.adapter.js';
import { RickpanelAdapter } from './rickpanel.adapter.js';
import { SanaeiAdapter } from './sanaei.adapter.js';

/**
 * Provider type to adapter. The only place a type becomes behaviour.
 *
 * Exhaustive over `ProviderType` by construction — `Record<ProviderType, …>`
 * means adding a member to the contract without adding an adapter here is a
 * compile error rather than a runtime surprise on somebody's installation.
 *
 * `sanaei` joined the map in Phase 3B, and the ORDER of those two events is
 * the point: the type, the CHECK constraint and the descriptor shipped in
 * Phase 3A as one contract change, and `providerAdapter` refused a panel of
 * that type for a whole release rather than advertising a provider nothing
 * could operate. A registration is therefore a statement that an adapter
 * exists and has been tested against the wire, which is why this map — and not
 * the descriptor list — is what `IMPLEMENTED_PROVIDER_TYPES` is built from.
 *
 * The map stays `Partial` because that refusal is a real state a future
 * provider will pass through again, and because `providerAdapter` failing
 * closed is worth keeping whether or not anything currently needs it.
 *
 * What must not happen is a panel of one type being silently operated by a
 * DIFFERENT adapter, and that is what this file makes impossible.
 */
const ADAPTERS: Partial<
  Record<ProviderType, (sessions?: ProviderBearerSessions) => ProviderConnectionAdapter>
> = {
  marzban: (sessions) => new MarzbanAdapter(sessions),
  /*
   * A SEPARATE entry, never an alias of `marzban`, and that is the whole point
   * of the type. The two panels answer the same routes and mean different things
   * by them — `docs/rickpanel-adapter-audit.md` — so operating one with the
   * other's adapter is exactly the "panel of one type silently operated by a
   * DIFFERENT adapter" this file exists to make impossible.
   */
  rickpanel: (sessions) => new RickpanelAdapter({}, sessions),
  sanaei: () => new SanaeiAdapter(),
  /*
   * R10 C2: Nexa's own bridge protocol (`docs/protocols/custom-panel.md`). Registered like
   * the other three — provisioning, the live check, the monitor and the capacity and
   * health views all reach it through this map and nothing else.
   */
  custom: () => new CustomPanelAdapter(),
};

/** The provider types this release can CONNECT to, as opposed to name. */
export const IMPLEMENTED_PROVIDER_TYPES: readonly ProviderType[] = PROVIDER_TYPES.filter(
  (type) => ADAPTERS[type] !== undefined,
);

/**
 * The provider types this release can create a SERVICE on. A different question.
 *
 * Derived from `isServiceAdapter` rather than from the registry, because the registry
 * answers "is there an adapter" and this answers "does that adapter have the service
 * half" — the state Marzban and 3X-UI were both in for three releases, and the exact
 * distinction `panel-operability.ts` documents `serviceAdapterExists` as making.
 *
 * `decideOperability` was given the CONNECTION list, so a provider with a connection
 * adapter and no service half passed the operability check and then threw inside
 * `providerServiceAdapter` — after the claim had already spent an attempt, inside a
 * tick whose catch swallows it. A fail-open in the one place built to fail closed.
 *
 * Computed once at module load by constructing each adapter. That is cheap — the
 * constructors hold no connections — and it means the list cannot disagree with the
 * call site the way a hand-maintained second registry eventually would.
 */
export const SERVICE_PROVIDER_TYPES: readonly ProviderType[] = IMPLEMENTED_PROVIDER_TYPES.filter(
  (type) => {
    const factory = ADAPTERS[type];
    return factory !== undefined && isServiceAdapter(factory());
  },
);

/**
 * The adapter for a persisted provider type.
 *
 * Fails closed, twice over. An unrecognised string — from a migration, a direct
 * database write, or a downgrade to a release that knows fewer providers —
 * throws rather than falling back to a default adapter, because a default here
 * would be operating somebody's production panel with the wrong protocol. And a
 * type this release knows but cannot yet operate throws the same way, with a
 * message that says which.
 *
 * `CONFIGURATION` rather than `NOT_FOUND`: the panel exists and the
 * installation cannot act on it, which is an operator's problem to solve rather
 * than a caller's mistake.
 */
export function providerAdapter(
  providerType: string,
  sessions?: ProviderBearerSessions,
): ProviderConnectionAdapter {
  const factory = isProviderType(providerType) ? ADAPTERS[providerType] : undefined;
  if (factory === undefined) {
    throw new NexaError({
      kind: 'CONFIGURATION',
      code: PANEL_ERROR_CODES.PROVIDER_TYPE_UNSUPPORTED,
      message: isProviderType(providerType)
        ? `This release does not yet implement the "${providerType}" provider. The panel is unchanged; nothing was contacted.`
        : 'This panel names a provider this release does not know. It may have been created by a newer release.',
      // The TYPE is not a secret and naming it is what makes the message
      // actionable. Nothing else about the panel appears here.
      details: { providerType },
    });
  }
  return factory(sessions);
}

/**
 * The adapter for a persisted provider type, narrowed to the SERVICE half.
 *
 * Separate from `providerAdapter` rather than replacing it, because the two questions
 * are different and only one of them is about a customer's money. "Can this panel be
 * probed" is answered by the connection half and is what the monitor and the
 * operator's test button need; "can this panel create the thing somebody paid for" is
 * this, and a provider may legitimately arrive answering yes to the first and no to
 * the second — that is the state Marzban and 3X-UI were both in for three releases.
 *
 * Fails closed with the same code and the same reasoning as its sibling: the panel
 * exists, this installation cannot act on it, and that is an operator's problem to
 * solve rather than a caller's mistake. `isServiceAdapter` is a structural check
 * rather than a second registry, so a provider cannot be listed here as operable and
 * turn out at the call site to be missing a method.
 */
export function providerServiceAdapter(
  providerType: string,
  sessions?: ProviderBearerSessions,
): ProviderAdapter {
  const adapter = providerAdapter(providerType, sessions);
  if (!isServiceAdapter(adapter)) {
    throw new NexaError({
      kind: 'CONFIGURATION',
      code: PANEL_ERROR_CODES.PROVIDER_TYPE_UNSUPPORTED,
      message: `This release can connect to the "${providerType}" provider but cannot yet create services on it. The panel is unchanged; nothing was contacted.`,
      details: { providerType },
    });
  }
  return adapter;
}
