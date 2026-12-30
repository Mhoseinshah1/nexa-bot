import {
  COMMERCE_ERROR_CODES,
  CUSTOM_GATEWAY_SECRET_MIN_LENGTH,
  DIGITAL_ADAPTER_CAPABILITIES,
  PAYMENT_GATEWAY_DESCRIPTORS,
  PAYMENT_GATEWAY_PROVIDERS,
  digitalMethodPermittedOn,
  errors,
  type Clock,
  type DigitalGatewayConfig,
  type DigitalGatewaySecret,
  type DigitalPaymentMethod,
  type DigitalRouteSettings,
  type DigitalSetupGap,
  type Money,
  type PaymentGatewayProvider,
  type SalesChannel,
  type TenantContext,
  type UserId,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import { digitalRouteBlockers } from '../domain/digital-payment-routes.js';
import { isTonPaysV2ApiKey } from '../domain/tonpays-v2.js';
import type { ExternalGatewayAdapter, GatewayCredentialStore } from './gateway-invoice-ports.js';
import type { PaymentGatewayRecord } from './gateway-ports.js';
import type { OfferedRoute } from './payment-gateway.service.js';
import type { PaymentServiceDeps } from './payment.service.js';

export interface DigitalStoredRoute {
  readonly settings: DigitalRouteSettings;
  readonly config: DigitalGatewayConfig;
}

export interface DigitalGatewayFacts {
  readonly secrets: readonly {
    readonly secret: DigitalGatewaySecret;
    readonly required: boolean;
    readonly setAt: string | null;
  }[];
  readonly missing: readonly DigitalSetupGap[];
  readonly callbackUrl: string | null;
  readonly lastCheck: { readonly result: string; readonly at: string } | null;
}

interface Deps {
  readonly credentials: GatewayCredentialStore;
  readonly adapters: (
    provider: PaymentGatewayProvider,
    scope?: TenantContext,
  ) => ExternalGatewayAdapter | null;
  readonly callbackUrlFor: (
    scope: TenantContext,
    provider: PaymentGatewayProvider,
    tx?: TransactionScope,
  ) => Promise<string | null>;
  /** The shop's own web address, which every web checkout returns to. */
  readonly shopUrl: (scope: TenantContext, tx?: TransactionScope) => Promise<string | null>;
  /** Whether the installation publishes a market rate, for a provider priced only by it. */
  readonly centralRateOn: (scope: TenantContext) => Promise<boolean>;
  /** The installation's own network policy for an address an operator typed; null when allowed. */
  readonly endpointRefusal: (url: string, tenantId: string) => string | null;
  readonly stored: (
    scope: TenantContext,
    provider: DigitalPaymentMethod,
    tx?: TransactionScope,
  ) => Promise<DigitalStoredRoute | null>;
  readonly buyer: (
    scope: TenantContext,
    customerId: UserId,
    tx?: TransactionScope,
  ) => Promise<{ readonly accountAgeDays: number; readonly confirmedPayments: number } | null>;
  readonly saleAllowed: (
    scope: TenantContext,
    customerId: UserId,
    tx?: TransactionScope,
  ) => Promise<boolean>;
  readonly mayPilot: (
    scope: TenantContext,
    customerId: UserId,
    tx?: TransactionScope,
  ) => Promise<boolean>;
  readonly clock: Clock;
}

const isGateway = (method: DigitalPaymentMethod): method is PaymentGatewayProvider =>
  method !== 'WALLET';

/**
 * The digital shop's own accounts at the payment providers: what each needs, what is stored, and
 * whether it could take a payment. Nothing here reads the ordinary configuration, and there is no
 * fallback to it. A shop that uses one merchant account for both has entered its key twice.
 */
export class DigitalGatewayAccounts {
  constructor(private readonly deps: Deps) {}

  async facts(
    scope: TenantContext,
    method: DigitalPaymentMethod,
    config: DigitalGatewayConfig,
  ): Promise<DigitalGatewayFacts> {
    if (!isGateway(method) || method === 'TELEGRAM_STARS') {
      return { secrets: [], missing: [], callbackUrl: null, lastCheck: null };
    }
    const descriptor = PAYMENT_GATEWAY_DESCRIPTORS[method];
    const { credentials } = this.deps;
    const [apiKey, webhook, verify, callbackUrl, lastCheck, shopUrl] = await Promise.all([
      descriptor.requiresCredentials ? credentials.setAt(scope, method) : null,
      descriptor.webhookSecret ? credentials.webhookSecretSetAt(scope, method) : null,
      descriptor.verifyKey ? credentials.verifyKeySetAt(scope, method) : null,
      descriptor.requiresCredentials ? this.deps.callbackUrlFor(scope, method) : null,
      descriptor.requiresCredentials ? credentials.lastCheck(scope, method) : null,
      this.deps.shopUrl(scope),
    ]);
    const iso = (at: Date | null) => at?.toISOString() ?? null;
    const secrets = [
      ...(descriptor.requiresCredentials
        ? [{ secret: 'API_KEY' as const, required: true, setAt: iso(apiKey) }]
        : []),
      ...(descriptor.webhookSecret
        ? [
            {
              secret: 'WEBHOOK_SECRET' as const,
              required: !descriptor.webhookSecretOptional,
              setAt: iso(webhook),
            },
          ]
        : []),
      ...(descriptor.verifyKey
        ? [{ secret: 'VERIFY_KEY' as const, required: true, setAt: iso(verify) }]
        : []),
    ];
    const missing: DigitalSetupGap[] = secrets
      .filter(({ required, setAt }) => required && setAt === null)
      .map(({ secret }) => secret);
    if (descriptor.operatorEndpoint && config.endpointBaseUrl === undefined) {
      missing.push('ENDPOINT');
    }
    if (DIGITAL_ADAPTER_CAPABILITIES[method].checkout === 'TRANSFER' && !config.receivingAccount) {
      missing.push('RECEIVING_ACCOUNT');
    }
    if (shopUrl === null) missing.push('PUBLIC_ADDRESS');
    if (
      descriptor.conversion.policies.every((policy) => policy === 'CENTRAL_FX') &&
      !(await this.deps.centralRateOn(scope))
    ) {
      missing.push('EXCHANGE_RATE');
    }
    return {
      secrets,
      missing,
      callbackUrl,
      lastCheck:
        lastCheck === null ? null : { result: lastCheck.result, at: lastCheck.at.toISOString() },
    };
  }

  /** Refuses a secret this provider has no use for, or whose shape it could never accept. */
  assertSecret(method: DigitalPaymentMethod, secret: DigitalGatewaySecret, value: string): void {
    const refuse = (reason: string) =>
      errors.validation(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        'That secret cannot be stored for this payment method.',
        { reason, provider: method },
      );
    if (!isGateway(method)) throw refuse('DIGITAL_SECRET_NOT_USED');
    const descriptor = PAYMENT_GATEWAY_DESCRIPTORS[method];
    const used = {
      API_KEY: descriptor.requiresCredentials,
      WEBHOOK_SECRET: descriptor.webhookSecret,
      VERIFY_KEY: descriptor.verifyKey,
    }[secret];
    if (!used) throw refuse('DIGITAL_SECRET_NOT_USED');
    if (secret !== 'API_KEY') return;
    if (method === 'TONPAYS_V2' && !isTonPaysV2ApiKey(value)) {
      throw refuse('TONPAYS_V2_API_KEY_FORMAT');
    }
    if (descriptor.webhookSignedByCredential && value.length < CUSTOM_GATEWAY_SECRET_MIN_LENGTH) {
      throw refuse('SECRET_TOO_SHORT');
    }
  }

  assertConfig(config: DigitalGatewayConfig, tenantId: string): void {
    const refusal =
      config.endpointBaseUrl === undefined
        ? null
        : this.deps.endpointRefusal(config.endpointBaseUrl, tenantId);
    if (refusal === null) return;
    throw errors.validation(
      COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
      'This address may not be contacted from here.',
      { reason: 'DIGITAL_ENDPOINT_REFUSED', detail: refusal },
    );
  }

  /** Replaces one secret. The API key first: the others are stored beside it. */
  async replaceSecret(
    scope: TenantContext,
    provider: PaymentGatewayProvider,
    secret: DigitalGatewaySecret,
    value: string,
    tx: TransactionScope,
  ): Promise<Date> {
    const now = this.deps.clock.now();
    const { credentials } = this.deps;
    const setAt =
      secret === 'API_KEY'
        ? await credentials.replace(scope, provider, value, now, tx)
        : secret === 'WEBHOOK_SECRET'
          ? await credentials.replaceWebhookSecret(scope, provider, value, now, tx)
          : await credentials.replaceVerifyKey(scope, provider, value, now, tx);
    if (setAt === null) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_UNAVAILABLE,
        'Set this payment method’s API key first.',
        { reason: 'CREDENTIAL_MISSING' },
      );
    }
    return setAt;
  }

  /** One read-only question to the provider with the shop's own key. */
  async check(
    scope: TenantContext,
    provider: PaymentGatewayProvider,
    config: DigitalGatewayConfig,
  ): Promise<string> {
    const adapter = this.deps.adapters(provider, scope);
    if (adapter?.checkCredential === undefined) {
      throw errors.validation(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        'This payment method offers no key check.',
        { reason: 'CHECK_NOT_OFFERED' },
      );
    }
    const apiKey = await this.deps.credentials.read(
      scope,
      provider,
      config.endpointBaseUrl ?? null,
    );
    if (apiKey === null) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_UNAVAILABLE,
        'This payment method needs its API key before it can be checked.',
        { reason: 'CREDENTIAL_MISSING' },
      );
    }
    const answer = await adapter.checkCredential(
      apiKey,
      ...(PAYMENT_GATEWAY_DESCRIPTORS[provider].operatorEndpoint
        ? [{ endpoint: config.endpointBaseUrl ?? null }]
        : []),
    );
    return (answer.kind === 'OK' ? 'ok' : `${answer.kind.toLowerCase()}:${answer.code}`).slice(
      0,
      64,
    );
  }

  /** The methods this customer may pay this amount with, on this channel, in the owner's order. */
  async offered(
    scope: TenantContext,
    customerId: UserId,
    amount: Money,
    channel: SalesChannel,
    tx?: TransactionScope,
  ): Promise<
    readonly { readonly method: DigitalPaymentMethod; readonly route: DigitalStoredRoute }[]
  > {
    if (!(await this.deps.saleAllowed(scope, customerId, tx))) return [];
    const buyer = await this.deps.buyer(scope, customerId, tx);
    if (buyer === null) return [];
    const found: { method: DigitalPaymentMethod; route: DigitalStoredRoute }[] = [];
    for (const method of [...PAYMENT_GATEWAY_PROVIDERS, 'WALLET'] as const) {
      if (!digitalMethodPermittedOn(method, channel)) continue;
      const route = await this.deps.stored(scope, method, tx);
      if (route === null || !route.settings.enabled) continue;
      const { missing } = await this.facts(scope, method, route.config);
      const blockers = digitalRouteBlockers(
        method,
        route.settings,
        channel,
        { amount, ...buyer },
        { setupComplete: missing.length === 0 },
      );
      if (blockers.length > 0) continue;
      if (
        route.settings.rolloutAudience === 'AUTHORIZED_ADMINS' &&
        !(await this.deps.mayPilot(scope, customerId, tx))
      )
        continue;
      found.push({ method, route });
    }
    return found.sort((a, b) => a.route.settings.sortOrder - b.route.settings.sortOrder);
  }

  /**
   * What the shop's `PaymentService` asks in place of the ordinary `PaymentGatewayService`. It
   * re-decides every rule inside the paying transaction, as the ordinary service does. That
   * instance serves the web checkout alone, so that is the channel it is asked for.
   */
  readonly forPayments: PaymentServiceDeps['gateways'] = {
    routesFor: async (scope, customerId, purpose, amount, tx) => {
      if (purpose !== 'SERVICE_PURCHASE' || amount === null) return [];
      const context = tx as TransactionScope | undefined;
      const offered = await this.offered(scope, customerId, amount, 'EXTERNAL_WEB', context);
      const shopUrl = await this.deps.shopUrl(scope, context);
      return offered.flatMap(({ method, route }): OfferedRoute[] =>
        isGateway(method)
          ? [
              {
                provider: method,
                displayName: route.config.displayName ?? null,
                topupCashbackPercent: 0,
                descriptor: PAYMENT_GATEWAY_DESCRIPTORS[method],
                gateway: this.recordOf(method, route, shopUrl),
              },
            ]
          : [],
      );
    },
    methodIsOffered: async (scope, method, tx, purpose, customerId) => {
      if (method !== 'MANUAL_TRANSFER' || purpose !== 'SERVICE_PURCHASE' || customerId == null) {
        return false;
      }
      if (!(await this.deps.saleAllowed(scope, customerId, tx as TransactionScope))) return false;
      const route = await this.deps.stored(scope, 'MANUAL_TRANSFER', tx as TransactionScope);
      return route?.settings.enabled === true && route.config.receivingAccount !== undefined;
    },
    manualTransferFeeBasisPoints: async (scope, _purpose, tx) =>
      (await this.deps.stored(scope, 'MANUAL_TRANSFER', tx as TransactionScope))?.settings
        .customerFeeBps ?? 0,
    // The verified-phone rule belongs to the ordinary gateways; the shop has none.
    phoneVerificationRequired: () => Promise.resolve(false),
    offer: () => Promise.reject(new Error('The digital shop takes no wallet top-up.')),
    assertAmountAccepted: () => {
      throw new Error('The digital shop takes no wallet top-up.');
    },
  };

  private recordOf(
    provider: PaymentGatewayProvider,
    { settings, config }: DigitalStoredRoute,
    shopUrl: string | null,
  ): PaymentGatewayRecord {
    const now = this.deps.clock.now();
    return {
      provider,
      status: 'ACTIVE',
      displayName: config.displayName ?? null,
      instructions: config.instructions ?? null,
      minAmountMinor: BigInt(settings.minAmountMinor),
      maxAmountMinor: BigInt(settings.maxAmountMinor),
      boundsCurrency: null,
      activateAfterPayments: settings.activateAfterPayments,
      deactivateAfterPayments: settings.deactivateAfterPayments,
      activateAfterAccountDays: settings.activateAfterAccountDays,
      sortOrder: settings.sortOrder,
      topupCashbackPercent: 0,
      customerFeeBasisPoints: settings.customerFeeBps,
      providerUnitRateMinor: null,
      allowServicePurchase: true,
      allowWalletTopup: false,
      tonpaysPaymentLink: config.tonpaysPaymentLink ?? 'WEB',
      // The web checkout sends the customer to the provider's own page and back to the shop.
      tonpaysV2Mode: 'HOSTED',
      tonpaysV2ReturnUrl: shopUrl,
      hiddenUntil: null,
      endpointBaseUrl: config.endpointBaseUrl ?? null,
      createdAt: now,
      updatedAt: now,
    };
  }
}
