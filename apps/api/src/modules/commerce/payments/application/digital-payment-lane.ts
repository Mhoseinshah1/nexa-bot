import {
  GATEWAY_RETURN_PATH_PREFIX,
  type Clock,
  type DigitalPaymentMethod,
  type PaymentAccountId,
  type PaymentGatewayProvider,
  type TenantContext,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import type { SettingsResolver } from '../../../control/settings/application/settings-resolver.js';
import type { PaymentAccountRecord } from './account-ports.js';
import type { DigitalStoredRoute } from './digital-gateway-accounts.js';
import {
  GATEWAY_WEBHOOK_PATH_PREFIX,
  type GatewayPaymentServiceDeps,
} from './gateway-payment.service.js';
import type { PaymentServiceDeps } from './payment.service.js';

/** Between the prefix every payment callback shares and the provider's name. */
export const DIGITAL_LANE_SEGMENT = 'digital';

export const digitalGatewayCallbackUrl = (
  origin: string,
  provider: PaymentGatewayProvider,
  tenantId: string,
): string =>
  `${origin}${GATEWAY_WEBHOOK_PATH_PREFIX}/${DIGITAL_LANE_SEGMENT}/${provider.toLowerCase()}/${tenantId}`;

export const digitalGatewayReturnUrl = (
  origin: string,
  provider: PaymentGatewayProvider,
  tenantId: string,
): string =>
  `${origin}${GATEWAY_RETURN_PATH_PREFIX}/${DIGITAL_LANE_SEGMENT}/${provider.toLowerCase()}/${tenantId}`;

/** A condition of this lane never opens, or closes, the ordinary lane's of the same name. */
export const digitalConditionKey = (key: string): string => `digital:${key}`;

type OpsLog = PaymentServiceDeps['opsLog'];

export function digitalLaneOpsLog(opsLog: OpsLog): OpsLog {
  return {
    ...opsLog,
    record: (scope, event, tx) =>
      opsLog.record(
        scope,
        {
          ...event,
          ...(event.dedupeKey === undefined
            ? {}
            : { dedupeKey: digitalConditionKey(event.dedupeKey) }),
          ...(event.recoversDedupeKey === undefined
            ? {}
            : { recoversDedupeKey: digitalConditionKey(event.recoversDedupeKey) }),
          context: { ...event.context, businessDomain: 'DIGITAL' },
        },
        tx,
      ),
  };
}

/** What the VPN shop's settlement does and the digital one must not, taken out by name. */
export function digitalLanePaymentDeps(deps: PaymentServiceDeps): PaymentServiceDeps {
  const {
    costs: _costs,
    attribution: _attribution,
    resellerTiers: _tiers,
    lateDeliveryCatalog: _late,
    ...shared
  } = deps;
  return shared;
}

export function digitalLaneGatewayDeps(deps: GatewayPaymentServiceDeps): GatewayPaymentServiceDeps {
  const {
    digitalStars: _stars,
    // The ordinary account's inbox, refunds and sandbox.
    tetraPay: _tetraPay,
    tonPaysV2Inbox: _inbox,
    tonPaysV2CallbackWorker: _worker,
    tonPaysV2LateReceiptWindow: _window,
    tonPaysV2Refunds: _refunds,
    // The ordinary route's own visibility and address list.
    routeVisibility: _visibility,
    webhookSources: _sources,
    // Bot messages: a web customer reads the shop's page.
    invoiceScreens: _screens,
    // A late payment of a digital order is an operator's to decide. Never a wallet credit.
    lateCredit: _credit,
    ...shared
  } = deps;
  return shared;
}

type Stored = (
  scope: TenantContext,
  provider: DigitalPaymentMethod,
  tx?: TransactionScope,
) => Promise<DigitalStoredRoute | null>;

/** The shop's one receiving card, from its own settings. The ordinary accounts are not read. */
export function digitalReceivingAccounts(
  stored: Stored,
  clock: Clock,
): PaymentServiceDeps['accounts'] {
  const account = async (scope: TenantContext, tx?: unknown) =>
    (await stored(scope, 'MANUAL_TRANSFER', tx as TransactionScope | undefined))?.config
      .receivingAccount;
  return {
    hasEnabled: async (scope, tx) => (await account(scope, tx)) !== undefined,
    selectDestination: async (scope, tx): Promise<PaymentAccountRecord | null> => {
      const found = await account(scope, tx);
      if (found === undefined) return null;
      const now = clock.now();
      return {
        id: scope.tenantId as unknown as PaymentAccountId,
        label: found.bankName,
        bankName: found.bankName,
        holderName: found.holderName,
        cardNumber: found.cardNumber,
        iban: found.iban ?? null,
        enabled: true,
        isDefault: true,
        sortOrder: 0,
        createdAt: now,
        updatedAt: now,
      };
    },
  };
}

/** The time a manual digital transfer is given is that method's own, not the VPN shop's. */
export function digitalPaymentWindow(
  settings: SettingsResolver,
  stored: Stored,
): PaymentServiceDeps['settings'] {
  return new Proxy(settings, {
    get(target, name, receiver) {
      if (name !== 'valueOf') {
        const member: unknown = Reflect.get(target, name, receiver);
        return typeof member === 'function' ? member.bind(target) : member;
      }
      return async (scope: TenantContext, key: string, tx?: TransactionScope) =>
        key === 'sales.payment_window_minutes'
          ? ((await stored(scope, 'MANUAL_TRANSFER', tx))?.settings.pendingLifetimeMinutes ??
            (await target.valueOf(scope, key as never, tx)))
          : target.valueOf(scope, key as never, tx);
    },
  });
}
