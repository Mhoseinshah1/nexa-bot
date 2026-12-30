import { isTonPaysV2ApiKey, isTonPaysV2SigningSecret } from '../domain/tonpays-v2.js';
import {
  COMMERCE_ERROR_CODES,
  CUSTOM_GATEWAY_IP_ALLOWLIST_MAX,
  CUSTOM_GATEWAY_SECRET_MIN_LENGTH,
  OWNER_ROLE_KEY,
  PAYMENT_GATEWAY_DESCRIPTORS,
  PLATFORM_ERROR_CODES,
  PHONE_ALLOWED_NUMBERS_SETTING_KEY,
  errors,
  normaliseAllowlistEntry,
  normaliseCustomGatewayBaseUrl,
  paymentGatewayProviderSchema,
  routeTakesCustomerFee,
  type ActorContext,
  type AuditWriter,
  type Clock,
  type IdempotencyStore,
  type Money,
  type OperationalEventRecorder,
  type PaymentGatewayConfig,
  type PaymentGatewayDescriptor,
  type PaymentMethod,
  type PaymentGatewayProvider,
  type PaymentGatewayRolloutAudience,
  type PaymentGatewayStatus,
  type PaymentPurpose,
  type PaymentRouteUnofferableReason,
  type PermissionKey,
  type PhoneAllowedNumbers,
  type TenantContext,
  type ResolvedConversion,
  type SalesCurrencyCode,
  type UnitOfWork,
  type UserId,
  DEFAULT_TONPAYS_PAYMENT_LINK,
  DEFAULT_TONPAYS_V2_MODE,
  DEFAULT_TONPAYS_V2_SOURCE,
  isSettingKey,
  parseUnitRatio,
  takesFixedRate,
  type GatewayConfigurationGap,
  type GatewayConversionSpec,
} from '@nexa/contracts';
import { refuseImpersonatedSecretWrite } from '../../../platform/identity/application/impersonation.js';
import type { PermissionGuard } from '../../../platform/access/application/permission-guard.js';
import {
  recordMutationDenial,
  runAuthorizedMutation,
} from '../../../platform/access/application/authorized-mutation.js';
import { rememberOnce } from '../../../platform/idempotency/application/remember-once.js';
import { hashRequest } from '../../../platform/idempotency/infrastructure/drizzle-idempotency-store.js';
import type { SessionRepository } from '../../../platform/identity/application/ports.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import type { SettingsResolver } from '../../../control/settings/application/settings-resolver.js';
import type { PaymentAccountRepository } from './account-ports.js';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  accountAgeInDays,
  evaluateGatewayEligibility,
  notAcceptedPhoneCounts,
  phoneRuleRefuses,
  phoneStandingOf,
  type GatewayAudience,
  type GatewayEligibility,
  type PHONE_VERIFICATION_FLAG,
} from '../domain/gateway-eligibility.js';
import {
  allowsPurpose,
  boundsOf,
  decideAmount,
  paymentRouteAmountError,
  routeOfferabilityBlockers,
  type RouteAmountRestriction,
} from '../domain/gateway-selection.js';
import type {
  GatewayAudienceReader,
  PaymentGatewayRecord,
  PaymentGatewayRepository,
  StoredGatewayConfig,
} from './gateway-ports.js';
import type {
  ExternalGatewayAdapter,
  GatewayCredentialStore,
  TonPaysV2CredentialProbe,
  TonPaysV2CredentialWitness,
} from './gateway-invoice-ports.js';

export const PAYMENT_GATEWAY_VIEW_PERMISSION = 'payments.gateways.view' satisfies PermissionKey;
export const PAYMENT_GATEWAY_EDIT_PERMISSION = 'payments.gateways.edit' satisfies PermissionKey;

export interface PaymentGatewayServiceDeps {
  readonly repository: PaymentGatewayRepository;
  readonly audience: GatewayAudienceReader;
  readonly isAuthorizedPilotAdmin: (
    scope: TenantContext,
    customerId: UserId,
    tx?: unknown,
  ) => Promise<boolean>;
  readonly guard: PermissionGuard;
  readonly uow: UnitOfWork<TransactionScope>;
  readonly audit: AuditWriter;
  readonly opsLog: OperationalEventRecorder;
  readonly sessions: SessionRepository;
  readonly idempotency: IdempotencyStore;
  readonly scopeActivity: ScopeActivityReader;
  readonly clock: Clock;
  /**
   * Read for ONE thing: the denomination the amount bounds are expressed in.
   *
   * A route stores bare minor units and no currency of its own —
   * `payment-gateways.ts` records why a per-route currency would be a second
   * denomination with no conversion to reach it — so the one currency this
   * installation sells in is what a bound means, and what a surface must render it as.
   */
  readonly settings: SettingsResolver;
  /**
   * Whether ANY enabled receiving account exists — the one fact that decides whether a
   * route settling by manual transfer can be paid through at all. Asked here, where the
   * routes are decided, so a surface never draws a route whose final tap `issueTopup`
   * or the order's transfer would refuse with `NO_DESTINATION`.
   */
  readonly accounts: Pick<PaymentAccountRepository, 'hasEnabled'>;
  /**
   * A route's stored API key (WP11A): its set-at time for the list and for enabling, and
   * the write for replacing it. Never a read of the key itself — this service has no
   * reason to hold one.
   */
  readonly credentials: Pick<
    GatewayCredentialStore,
    | 'setAt'
    | 'accountIdFor'
    | 'lockTonPaysV2Account'
    | 'replace'
    | 'read'
    | 'webhookSecretSetAt'
    | 'replaceWebhookSecret'
    | 'lastCheck'
    | 'recordCheck'
    | 'verifyKeySetAt'
    | 'replaceVerifyKey'
  >;
  readonly tonPaysV2Rotation?: {
    readonly isOwner: (
      scope: TenantContext,
      actor: ActorContext,
      tx?: TransactionScope,
    ) => Promise<boolean>;
    readonly probe: (
      scope: TenantContext,
      apiKey: string,
      witness: TonPaysV2CredentialWitness | null,
    ) => Promise<TonPaysV2CredentialProbe>;
  };
  /**
   * The adapter behind an external route, for the one question route selection asks of
   * it: whether an amount has an exact value in the provider's unit. Null for a route
   * that is not an external gateway.
   */
  readonly adapters: (
    provider: PaymentGatewayProvider,
    scope?: TenantContext,
  ) => Pick<ExternalGatewayAdapter, 'providerAmountOf' | 'checkCredential'> | null;
  /**
   * The active bot's `https://t.me/<username>` link, from the stored username (no Telegram
   * call), for a `returnToBot` route's page. Absent: the page shows no username.
   */
  readonly botLinkFor?: (scope: TenantContext) => Promise<string | null>;
  /** The GENERATED callback URL a route's provider is sent, for the operator to see. */
  readonly callbackUrlFor: (
    scope: TenantContext,
    provider: PaymentGatewayProvider,
    tx?: TransactionScope,
  ) => Promise<string | null>;
  /**
   * Spec §8: whether the central exchange rate (`central_fx`) is switched on, read when a
   * route priced ONLY by it is switched on. Optional so a narrow test wiring need not
   * supply it; absent is read as "off" for that one gate, never as "on".
   */
  readonly features?: {
    isEnabled(
      scope: TenantContext,
      key: 'central_fx' | typeof PHONE_VERIFICATION_FLAG,
      tx?: unknown,
    ): Promise<boolean>;
  };
  /**
   * Round 10 C1: whether the installation's URL policy (`checkUrl`, the one every panel and
   * gateway call obeys) refuses a bridge base URL — a literal loopback, link-local or own-network
   * address, a denied host. Null: allowed. Asked when the URL is SET, so the operator is told at
   * once; `SafeHttpClient` still decides every call after resolving the name. Absent: only the
   * contract's shape rule applies here.
   */
  readonly endpointRefusal?: (baseUrl: string, tenantId: string) => string | null;
}

/**
 * Spec §8: a route priced ONLY by the central exchange rate — no fixed rate, no same-unit
 * pricing. Telegram Stars since the manual Toman-per-Star rate was retired.
 */
export function pricedOnlyByCentralFx(spec: GatewayConversionSpec): boolean {
  return spec.policies.length > 0 && spec.policies.every((policy) => policy === 'CENTRAL_FX');
}

/**
 * What enabling a route depends on, as booleans (Gateway Health, program §11). A requirement
 * the route does not have reads as satisfied. Never a value.
 */
export interface GatewayReadinessFacts {
  readonly provider: PaymentGatewayProvider;
  readonly credentialSet: boolean;
  readonly webhookSecretSet: boolean;
  readonly verifyKeySet: boolean;
  readonly rateSet: boolean;
  readonly centralFxOn: boolean;
  readonly unitRatioSet: boolean;
  /** A manual-transfer route is payable only while a receiving account is enabled. */
  readonly receivingAccountEnabled: boolean;
  /** Round 10 C1: an `operatorEndpoint` route's bridge base URL is set. Optional: true. */
  readonly endpointSet?: boolean;
}

/**
 * The gaps, in the order `setStatus` refuses them — so the first gap IS the reason an enable
 * would be refused now — plus the receiving account a manual transfer needs to be payable.
 */
export function configurationGaps(facts: GatewayReadinessFacts): GatewayConfigurationGap[] {
  const gaps: GatewayConfigurationGap[] = [];
  if (!facts.credentialSet) gaps.push('CREDENTIAL_MISSING');
  if (!facts.webhookSecretSet) gaps.push('WEBHOOK_SECRET_MISSING');
  if (!facts.verifyKeySet) gaps.push('VERIFY_KEY_MISSING');
  if (!facts.rateSet) gaps.push('RATE_MISSING');
  if (!facts.centralFxOn) gaps.push('CENTRAL_FX_DISABLED');
  if (!facts.unitRatioSet) gaps.push('UNIT_RATIO_MISSING');
  if (!facts.receivingAccountEnabled) gaps.push('NO_RECEIVING_ACCOUNT');
  if (facts.endpointSet === false) gaps.push('ENDPOINT_MISSING');
  return gaps;
}

/** A route's credential and callback, as the operator's list shows them. Never a value. */
export interface GatewayOperatorFacts {
  readonly credentialSetAt: Date | null;
  readonly callbackUrl: string | null;
  /** A signed route's webhook secret: when it was last replaced. Never the secret. */
  readonly webhookSecretSetAt: Date | null;
  /** The operator's last credential check, latest state only. */
  readonly lastCheck: { readonly at: Date; readonly result: string } | null;
  /** A route's separate verify key (CentralPay): when it was last replaced. Never the key. */
  readonly verifyKeySetAt: Date | null;
  /** A `returnToBot` route's bot username (TetraPay), from the stored bot. Null otherwise. */
  readonly botUsername: string | null;
}

/**
 * `PaymentGatewayConfig` with the two purpose switches OPTIONAL: absent means "as the row
 * has it", decided inside `configure`'s transaction against the row it is about to write.
 */
export type PaymentGatewayConfigInput = Omit<
  PaymentGatewayConfig,
  'allowServicePurchase' | 'allowWalletTopup'
> & {
  readonly allowServicePurchase?: boolean | undefined;
  readonly allowWalletTopup?: boolean | undefined;
};

/** What one command was asked to do, so a replay can answer with the same route. */
interface GatewayResult {
  readonly provider: string;
}

/** A route this customer may use, with the bounds that apply to their amount. */
export interface OfferedGateway {
  readonly gateway: PaymentGatewayRecord;
  readonly minAmount: Money;
  readonly maxAmount: Money | null;
}

/**
 * One route a customer may be SHOWN for a purpose (customer UX completion §D/§F).
 *
 * The descriptor travels with it so a surface decides how the route settles from the
 * descriptor and never from the provider's name — `externalRoutes` in
 * `gateway-selection.ts` is the one consumer today. `gateway` is the row itself, for
 * the caller that goes on to issue a payment against it and snapshots what it promised.
 */
export interface OfferedRoute {
  readonly provider: PaymentGatewayProvider;
  /** Null means "the product's own name for this route", rendered from a template key. */
  readonly displayName: string | null;
  readonly topupCashbackPercent: number;
  readonly descriptor: PaymentGatewayDescriptor;
  readonly gateway: PaymentGatewayRecord;
  readonly requiredSurface?: 'MINI_APP' | 'TELEGRAM';
  /** Present only on a method displayed with a payable amount outside its configured window. */
  readonly amountRestriction?: RouteAmountRestriction;
}

/** Whether any route can fund a wallet top-up, and each route's blockers (empty: it can). */
export interface WalletTopupReadiness {
  readonly available: boolean;
  readonly routes: readonly {
    readonly provider: PaymentGatewayProvider;
    readonly blockers: readonly PaymentRouteUnofferableReason[];
  }[];
}

/**
 * The payment routes an operator offers, and which of them a customer may use.
 *
 * Two commands and three reads, and the commands are separate for the reason
 * `PaymentAccountService` states: folding "switch this off" into the edit would make
 * "who stopped accepting card-to-card, and when" answerable only by diffing two field
 * sets.
 *
 * Creating a tenant's routes is NOT here. It is a boot-time reconcile with no actor
 * behind it, so it goes through the repository at the same place and in the same
 * transaction as `ensureSystemRoles` — see `resolveInstallationTenant`. Routing it
 * through this service would have meant either a fabricated actor or widening
 * `SYSTEM_JOB_PERMISSIONS` for a statement that writes nothing an operator asked for.
 *
 * Everything that mutates charges `payments.gateways.edit`; the reads charge
 * `payments.gateways.view`, except `routesFor`, `offer` and `methodIsOffered`, which
 * charge nothing because their caller is a customer's own payment attempt rather than
 * an administrator.
 */
export class PaymentGatewayService {
  constructor(private readonly deps: PaymentGatewayServiceDeps) {}

  /**
   * Every route, with the denomination its bounds are in.
   *
   * The currency travels WITH the list rather than being fetched separately by the
   * surface, because a bound rendered in the wrong denomination is a number an operator
   * would act on. One read, one answer, and the surface cannot pair them wrongly.
   */
  async list(
    scope: TenantContext,
    actor: ActorContext,
  ): Promise<{
    gateways: readonly PaymentGatewayRecord[];
    currency: SalesCurrencyCode;
    facts: ReadonlyMap<PaymentGatewayProvider, GatewayOperatorFacts>;
    /**
     * Whether any route can fund a wallet top-up, before any customer's thresholds — the
     * bot's own route decision (`offerability`), so the operator sees why «💰 افزایش
     * موجودی» is missing rather than a second guess at it.
     */
    walletTopup: WalletTopupReadiness;
  }> {
    await this.deps.guard.check(scope, actor, PAYMENT_GATEWAY_VIEW_PERMISSION);
    const [gateways, currency] = await Promise.all([
      this.deps.repository.list(scope),
      this.deps.settings.valueOf<SalesCurrencyCode>(scope, 'sales.currency'),
    ]);
    const facts = new Map<PaymentGatewayProvider, GatewayOperatorFacts>();
    for (const gateway of gateways)
      facts.set(gateway.provider, await this.factsFor(scope, gateway.provider));
    const blockersOf = await this.offerability(scope, gateways, 'WALLET_TOPUP');
    const routes = gateways.map((gateway) => ({
      provider: gateway.provider,
      blockers: blockersOf(gateway),
    }));
    return {
      gateways,
      currency,
      facts,
      walletTopup: {
        available: routes.some((route) => route.blockers.length === 0),
        routes,
      },
    };
  }

  /**
   * One route's credential state and generated callback. A set-at time, never a value;
   * no masked stand-in either (`********` can be resubmitted as the key).
   */
  async factsFor(
    scope: TenantContext,
    provider: PaymentGatewayProvider,
  ): Promise<GatewayOperatorFacts> {
    const descriptor = PAYMENT_GATEWAY_DESCRIPTORS[provider];
    if (!descriptor.requiresCredentials) {
      return {
        credentialSetAt: null,
        callbackUrl: null,
        webhookSecretSetAt: null,
        lastCheck: null,
        verifyKeySetAt: null,
        botUsername: null,
      };
    }
    const [credentialSetAt, callbackUrl, webhookSecretSetAt, lastCheck, verifyKeySetAt, botLink] =
      await Promise.all([
        this.deps.credentials.setAt(scope, provider),
        this.deps.callbackUrlFor(scope, provider),
        descriptor.webhookSecret
          ? this.deps.credentials.webhookSecretSetAt(scope, provider)
          : Promise.resolve(null),
        this.deps.credentials.lastCheck(scope, provider),
        descriptor.verifyKey
          ? this.deps.credentials.verifyKeySetAt(scope, provider)
          : Promise.resolve(null),
        descriptor.returnToBot && this.deps.botLinkFor !== undefined
          ? this.deps.botLinkFor(scope)
          : Promise.resolve(null),
      ]);
    return {
      credentialSetAt,
      callbackUrl,
      webhookSecretSetAt,
      lastCheck,
      verifyKeySetAt,
      // `https://t.me/<username>` -> `<username>`: the link is built only from a stored username.
      botUsername: botLink === null ? null : botLink.replace(/^https:\/\/t\.me\//u, ''),
    };
  }

  /**
   * Gateway Health (program §11): the facts `setStatus` decides an enable on, read the same
   * way, outside a transaction and without the route's lock — a view, never a decision. Each
   * is whether something is SET, never its value. `configurationGaps` turns them into the
   * enable refusals' own reasons, and an integration test holds the two to the same answer.
   * Charges nothing itself: its caller (`GatewayHealthService`) charges the view.
   */
  async readinessFacts(
    scope: TenantContext,
    gateway: PaymentGatewayRecord,
  ): Promise<GatewayReadinessFacts> {
    const descriptor = PAYMENT_GATEWAY_DESCRIPTORS[gateway.provider];
    const spec = descriptor.conversion;
    const centralOnly = pricedOnlyByCentralFx(spec);
    const [credentialSet, webhookSecretSet, verifyKeySet, centralFxOn, unitRatioSet, accounts] =
      await Promise.all([
        descriptor.requiresCredentials
          ? this.deps.credentials.setAt(scope, gateway.provider).then((at) => at !== null)
          : Promise.resolve(true),
        // An OPTIONAL secret (TetraPay) is never a gap: the route works, unauthenticated, without.
        descriptor.webhookSecret && !descriptor.webhookSecretOptional
          ? this.deps.credentials
              .webhookSecretSetAt(scope, gateway.provider)
              .then((at) => at !== null)
          : Promise.resolve(true),
        descriptor.verifyKey
          ? this.deps.credentials.verifyKeySetAt(scope, gateway.provider).then((at) => at !== null)
          : Promise.resolve(true),
        centralOnly && this.deps.features !== undefined
          ? this.deps.features.isEnabled(scope, 'central_fx')
          : Promise.resolve(!centralOnly),
        centralOnly
          ? this.centralUnitRatio(scope, spec).then((ratio) => ratio !== null)
          : Promise.resolve(true),
        descriptor.settlesVia === 'MANUAL_TRANSFER'
          ? this.deps.accounts.hasEnabled(scope)
          : Promise.resolve(true),
      ]);
    return {
      provider: gateway.provider,
      credentialSet,
      webhookSecretSet,
      verifyKeySet,
      rateSet: !takesFixedRate(spec) || gateway.providerUnitRateMinor !== null,
      centralFxOn,
      unitRatioSet,
      receivingAccountEnabled: accounts,
      endpointSet: !descriptor.operatorEndpoint || (gateway.endpointBaseUrl ?? null) !== null,
    };
  }

  /** Whether this route's adapter offers the safe, read-only credential check. */
  checkSupported(provider: PaymentGatewayProvider): boolean {
    const adapter = this.deps.adapters(provider);
    return adapter !== null && adapter.checkCredential !== undefined;
  }

  /**
   * Replaces a signed route's webhook secret (NOWPayments' IPN secret,
   * `docs/nowpayments-gateway-audit.md` §5.6). Write-only, exactly like `setCredential`: the
   * secret is encrypted at rest under its own purpose, on the key's row, and is in no
   * request hash, response, audit row or log line. The key is set first — the secret is
   * bound to that row's id — so a route with no key refuses this with `CREDENTIAL_MISSING`.
   */
  async setWebhookSecret(
    scope: TenantContext,
    actor: ActorContext,
    input: {
      readonly idempotencyKey: string;
      readonly provider: string;
      readonly secret: string;
    },
  ): Promise<PaymentGatewayRecord> {
    // Phase 6B «ورود به پنل»: an entered session never seals a secret (ADR-0039 § 9).
    refuseImpersonatedSecretWrite(actor, 'payment_gateway.webhook_secret');
    if (input.provider === 'TONPAYS_V2') {
      refuseImpersonatedSecretWrite(actor, 'payment_gateway.tonpays_v2_previous_webhook_secret');
    }
    const provider = this.provider(input.provider);
    const denial = {
      action: 'payment_gateway.set_webhook_secret',
      entityType: 'PaymentGateway',
      entityId: provider,
    };
    await this.authorize(scope, actor, denial);
    if (!PAYMENT_GATEWAY_DESCRIPTORS[provider].webhookSecret) {
      throw errors.validation(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        'This payment route takes no webhook secret.',
      );
    }
    if (provider === 'TONPAYS_V2' && !isTonPaysV2SigningSecret(input.secret)) {
      throw errors.validation(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        'Invalid TonPays V2 signing secret.',
        { field: 'secret', reason: 'TONPAYS_V2_SECRET_FORMAT' },
      );
    }
    const requestHash = hashRequest({ provider, credential: 'WEBHOOK_SECRET' });
    const replayed = await this.replay(scope, input.idempotencyKey, requestHash);
    if (replayed !== null) return replayed;

    const now = this.deps.clock.now();
    return runAuthorizedMutation(
      this.mutationDeps(),
      scope,
      actor,
      PAYMENT_GATEWAY_EDIT_PERMISSION,
      denial,
      async (tx) => {
        await this.assertScopeActive(scope, tx);
        const gateway = await this.require(scope, provider, tx);
        const before = await this.deps.credentials.webhookSecretSetAt(scope, provider, tx);
        const setAt = await this.deps.credentials.replaceWebhookSecret(
          scope,
          provider,
          input.secret,
          now,
          tx,
        );
        if (setAt === null) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_UNAVAILABLE,
            'Set this payment route’s API key before its webhook secret.',
            { reason: 'CREDENTIAL_MISSING' },
          );
        }
        await this.record(scope, actor, tx, {
          action: 'payment_gateway.set_webhook_secret',
          entityId: provider,
          // Whether one was stored and when — never the value or a fingerprint of it.
          before: {
            provider,
            configured: before !== null,
            replacedAt: before?.toISOString() ?? null,
          },
          after: { provider, configured: true, replacedAt: setAt.toISOString() },
        });
        await this.remember(scope, input.idempotencyKey, requestHash, provider, tx);
        return gateway;
      },
    );
  }

  /**
   * Replaces a route's separate verify key (CentralPay, `docs/centralpay-gateway-audit.md`
   * §3). Write-only, exactly like `setCredential`: encrypted at rest under its own purpose, on
   * the API key's row, and in no request hash, response, audit row or log line. The API key
   * is set first — the verify key is bound to that row's id — so a route with no API key
   * refuses this with `CREDENTIAL_MISSING`.
   */
  async setVerifyKey(
    scope: TenantContext,
    actor: ActorContext,
    input: {
      readonly idempotencyKey: string;
      readonly provider: string;
      readonly verifyKey: string;
    },
  ): Promise<PaymentGatewayRecord> {
    // Phase 6B «ورود به پنل»: an entered session never seals a secret (ADR-0039 § 9).
    refuseImpersonatedSecretWrite(actor, 'payment_gateway.verify_key');
    const provider = this.provider(input.provider);
    const denial = {
      action: 'payment_gateway.set_verify_key',
      entityType: 'PaymentGateway',
      entityId: provider,
    };
    await this.authorize(scope, actor, denial);
    if (!PAYMENT_GATEWAY_DESCRIPTORS[provider].verifyKey) {
      throw errors.validation(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        'This payment route takes no separate verify key.',
      );
    }
    const requestHash = hashRequest({ provider, credential: 'VERIFY_KEY' });
    const replayed = await this.replay(scope, input.idempotencyKey, requestHash);
    if (replayed !== null) return replayed;

    const now = this.deps.clock.now();
    return runAuthorizedMutation(
      this.mutationDeps(),
      scope,
      actor,
      PAYMENT_GATEWAY_EDIT_PERMISSION,
      denial,
      async (tx) => {
        await this.assertScopeActive(scope, tx);
        const gateway = await this.require(scope, provider, tx);
        const before = await this.deps.credentials.verifyKeySetAt(scope, provider, tx);
        const setAt = await this.deps.credentials.replaceVerifyKey(
          scope,
          provider,
          input.verifyKey,
          now,
          tx,
        );
        if (setAt === null) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_UNAVAILABLE,
            'Set this payment route’s API key before its verify key.',
            { reason: 'CREDENTIAL_MISSING' },
          );
        }
        await this.record(scope, actor, tx, {
          action: 'payment_gateway.set_verify_key',
          entityId: provider,
          // Whether one was stored and when — never the value or a fingerprint of it.
          before: {
            provider,
            configured: before !== null,
            replacedAt: before?.toISOString() ?? null,
          },
          after: { provider, configured: true, replacedAt: setAt.toISOString() },
        });
        await this.remember(scope, input.idempotencyKey, requestHash, provider, tx);
        return gateway;
      },
    );
  }

  /**
   * The operator's credential check (`docs/nowpayments-gateway-audit.md` §5.7): one read-only
   * provider call with the stored key, made OUTSIDE any transaction, its machine result then
   * recorded on the route (latest state only) with an audit row. It changes no route state
   * and moves no money; the result is `ok` or the classified code — never a body or the key.
   * Refused for a route whose adapter offers no safe read, or that has no key yet.
   */
  async checkCredential(
    scope: TenantContext,
    actor: ActorContext,
    input: { readonly idempotencyKey: string; readonly provider: string },
  ): Promise<PaymentGatewayRecord> {
    const provider = this.provider(input.provider);
    const denial = {
      action: 'payment_gateway.check_credential',
      entityType: 'PaymentGateway',
      entityId: provider,
    };
    await this.authorize(scope, actor, denial);
    const adapter = this.deps.adapters(provider, scope);
    if (adapter === null || adapter.checkCredential === undefined) {
      throw errors.validation(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        'This payment route offers no credential check.',
      );
    }
    const requestHash = hashRequest({ provider, check: 'CREDENTIAL' });
    const replayed = await this.replay(scope, input.idempotencyKey, requestHash);
    if (replayed !== null) return replayed;
    if (!(await this.deps.scopeActivity.scopeIsActive(scope))) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        'This installation has stopped accepting work.',
      );
    }
    // Resolve the destination before loading its key so a concurrent move cannot
    // pair an old key with the new origin.
    const endpoint = PAYMENT_GATEWAY_DESCRIPTORS[provider].operatorEndpoint
      ? ((await this.deps.repository.find(scope, provider))?.endpointBaseUrl ?? null)
      : null;
    const apiKey = await this.deps.credentials.read(scope, provider);
    if (apiKey === null) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_UNAVAILABLE,
        'This payment route needs its API key before it can be checked.',
        { reason: 'CREDENTIAL_MISSING' },
      );
    }
    /*
     * Round 10 C1: an `operatorEndpoint` route is checked against the bridge the ROUTE names
     * now — the «تست اتصال» an operator presses after setting a URL and before enabling it.
     */
    const check = PAYMENT_GATEWAY_DESCRIPTORS[provider].operatorEndpoint
      ? await adapter.checkCredential(apiKey, {
          endpoint,
        })
      : await adapter.checkCredential(apiKey);
    const result = check.kind === 'OK' ? 'ok' : `${check.kind.toLowerCase()}:${check.code}`;
    const now = this.deps.clock.now();
    return runAuthorizedMutation(
      this.mutationDeps(),
      scope,
      actor,
      PAYMENT_GATEWAY_EDIT_PERMISSION,
      denial,
      async (tx) => {
        await this.assertScopeActive(scope, tx);
        const gateway = await this.require(scope, provider, tx);
        await this.deps.credentials.recordCheck(scope, provider, result, now, tx);
        await this.record(scope, actor, tx, {
          action: 'payment_gateway.check_credential',
          entityId: provider,
          before: null,
          after: { provider, checkedAt: now.toISOString(), result: result.slice(0, 64) },
        });
        await this.remember(scope, input.idempotencyKey, requestHash, provider, tx);
        return gateway;
      },
    );
  }

  /**
   * Round 10 C1: points an `operatorEndpoint` route (the custom gateway) at its bridge
   * (`docs/protocols/custom-gateway.md` §1, §9).
   *
   * The seven-step write path. Charges `payments.gateways.edit`. The base URL is `https://` only
   * in the contract's shape (no userinfo, query or fragment) AND passes the installation's URL
   * policy; the allow-list is up to 32 addresses or CIDRs. Refused while the route is ACTIVE —
   * disable, change, test, enable — and the refusal is decided by the UPDATE's own WHERE, so an
   * enable committing in between cannot slip past it. Every attempt already open keeps the URL
   * it froze when it opened. Audited with the base URL and the allow-list before and after
   * (neither is a secret).
   */
  async setEndpoint(
    scope: TenantContext,
    actor: ActorContext,
    input: {
      readonly idempotencyKey: string;
      readonly provider: string;
      readonly baseUrl: string;
      readonly ipAllowlist: readonly string[];
    },
  ): Promise<PaymentGatewayRecord> {
    const provider = this.provider(input.provider);
    const denial = {
      action: 'payment_gateway.set_endpoint',
      entityType: 'PaymentGateway',
      entityId: provider,
    };
    await this.authorize(scope, actor, denial);
    if (!PAYMENT_GATEWAY_DESCRIPTORS[provider].operatorEndpoint) {
      throw errors.validation(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        'This payment route takes no bridge address.',
      );
    }
    const baseUrl = normaliseCustomGatewayBaseUrl(input.baseUrl);
    if (baseUrl === null) {
      throw errors.validation(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        'The bridge address must be an https:// URL with no query or fragment.',
        { field: 'baseUrl', reason: 'ENDPOINT_URL_INVALID' },
      );
    }
    const policyRefusal = this.deps.endpointRefusal?.(baseUrl, scope.tenantId) ?? null;
    if (policyRefusal !== null) {
      throw errors.validation(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        'This installation does not call that address.',
        { field: 'baseUrl', reason: 'ENDPOINT_ADDRESS_REFUSED', detail: policyRefusal },
      );
    }
    if (input.ipAllowlist.length > CUSTOM_GATEWAY_IP_ALLOWLIST_MAX) {
      throw errors.validation(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        'Too many addresses in the allow-list.',
        { field: 'ipAllowlist', reason: 'ALLOWLIST_INVALID' },
      );
    }
    const ipAllowlist: string[] = [];
    for (const entry of input.ipAllowlist) {
      const normalised = normaliseAllowlistEntry(entry);
      if (normalised === null) {
        throw errors.validation(
          COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
          'An allow-list entry is not an IP address or a CIDR.',
          { field: 'ipAllowlist', reason: 'ALLOWLIST_INVALID' },
        );
      }
      if (!ipAllowlist.includes(normalised)) ipAllowlist.push(normalised);
    }
    const requestHash = hashRequest({ provider, endpoint: baseUrl, ipAllowlist });
    const replayed = await this.replay(scope, input.idempotencyKey, requestHash);
    if (replayed !== null) return replayed;

    const now = this.deps.clock.now();
    return runAuthorizedMutation(
      this.mutationDeps(),
      scope,
      actor,
      PAYMENT_GATEWAY_EDIT_PERMISSION,
      denial,
      async (tx) => {
        // In the transaction (CLAUDE.md): a stop that committed after the request arrived wins.
        await this.assertScopeActive(scope, tx);
        await this.deps.repository.lockForUpdate(scope, provider, tx);
        const before = await this.require(scope, provider, tx);
        const originChanged =
          before.endpointBaseUrl == null
            ? (await this.deps.credentials.setAt(scope, provider, tx)) !== null
            : new URL(before.endpointBaseUrl).origin !== new URL(baseUrl).origin;
        if (originChanged || before.endpointBaseUrl == null) {
          refuseImpersonatedSecretWrite(actor, 'payment_gateway.api_key');
        }
        if (before.status !== 'DISABLED') {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_UNAVAILABLE,
            'Switch this payment route off before changing its bridge address.',
            { reason: 'ENDPOINT_CHANGE_WHILE_ACTIVE' },
          );
        }
        const after = await this.deps.repository.setEndpoint(
          scope,
          provider,
          { baseUrl, ipAllowlist, originChanged },
          now,
          tx,
        );
        if (after === null) {
          // Enabled between the read and the write: the conditional UPDATE refused it.
          throw errors.conflict(
            COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_UNAVAILABLE,
            'Switch this payment route off before changing its bridge address.',
            { reason: 'ENDPOINT_CHANGE_WHILE_ACTIVE' },
          );
        }
        /*
         * Codex on #336 (2): an open attempt keeps the bridge address it was created with, but
         * Nexa holds ONE secret per route — so moving the route to another bridge (whose own
         * secret the operator then saves) left those attempts asked with a secret their bridge
         * refuses, and their callbacks unverifiable: a customer who paid was never credited.
         * Keeping the old secret for them instead would keep trusting a secret the operator
         * replaced, perhaps because it leaked. So the address does not move while any attempt
         * frozen to another address is open (`docs/protocols/custom-gateway.md` §9.3); the same
         * address (a new allow-list) is not a move. Counted AFTER the conditional UPDATE: the
         * row lock it took waits for every attempt that read the route FOR SHARE, so none that
         * committed first can be missed by this statement's snapshot. The throw rolls it back.
         */
        const openAttempts = await this.deps.repository.openAttemptsElsewhere(
          scope,
          provider,
          baseUrl,
          tx,
        );
        if (openAttempts > 0) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_UNAVAILABLE,
            'Payments opened against the current bridge are still open; the address cannot move yet.',
            { reason: 'ENDPOINT_CHANGE_WITH_OPEN_ATTEMPTS', openAttempts },
          );
        }
        await this.record(scope, actor, tx, {
          action: 'payment_gateway.set_endpoint',
          entityId: provider,
          before: endpointAuditView(before),
          after: {
            ...endpointAuditView(after),
            ...(originChanged ? { originChanged: true, credentialsCleared: true } : {}),
          },
        });
        await this.remember(scope, input.idempotencyKey, requestHash, provider, tx);
        return after;
      },
    );
  }

  /**
   * Replaces a route's API key (WP11A §13). Write-only.
   *
   * Charges `payments.gateways.edit`, the authority over the route itself. The key is
   * encrypted at rest by the credential store and exists in plaintext only in this
   * call's argument. It is NOT in the request hash — the hash is stored — so a replay
   * under the same key answers with the route as it stands, the rule panels follow for
   * their credentials. The audit row records that the key was replaced and when; never
   * the key, never a fingerprint of it.
   *
   * Refused for a route that takes no credential: storing one would be a value nothing
   * reads, which is the write-only-setting defect.
   */
  async setCredential(
    scope: TenantContext,
    actor: ActorContext,
    input: {
      readonly idempotencyKey: string;
      readonly provider: string;
      readonly apiKey: string;
      readonly confirmOpenObligations?: true;
    },
  ): Promise<PaymentGatewayRecord> {
    // Phase 6B «ورود به پنل»: an entered session never seals a secret (ADR-0039 § 9).
    refuseImpersonatedSecretWrite(actor, 'payment_gateway.api_key');
    const provider = this.provider(input.provider);
    const denial = {
      action: 'payment_gateway.set_credential',
      entityType: 'PaymentGateway',
      entityId: provider,
    };
    await this.authorize(scope, actor, denial);
    if (!PAYMENT_GATEWAY_DESCRIPTORS[provider].requiresCredentials) {
      throw errors.validation(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        'This payment route takes no credential.',
      );
    }
    if (provider === 'TONPAYS_V2' && !isTonPaysV2ApiKey(input.apiKey)) {
      throw errors.validation(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        'Invalid TonPays V2 API key.',
        { field: 'apiKey', reason: 'TONPAYS_V2_API_KEY_FORMAT' },
      );
    }
    /*
     * Round 10 C1: the custom gateway's ONE secret signs every request and verifies every
     * answer and callback, so it must carry real entropy (protocol §1: 32-512 characters).
     */
    if (
      PAYMENT_GATEWAY_DESCRIPTORS[provider].webhookSignedByCredential &&
      input.apiKey.length < CUSTOM_GATEWAY_SECRET_MIN_LENGTH
    ) {
      throw errors.validation(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        `This payment route's secret must be at least ${String(CUSTOM_GATEWAY_SECRET_MIN_LENGTH)} characters.`,
        { field: 'apiKey', reason: 'SECRET_TOO_SHORT' },
      );
    }
    const versionBefore =
      provider === 'TONPAYS_V2' ? await this.deps.credentials.setAt(scope, provider) : null;
    if (versionBefore !== null) await this.requireTonPaysV2RotationOwner(scope, actor);
    const requestHash = hashRequest({
      provider,
      credential: 'API_KEY',
      ...(input.confirmOpenObligations === true ? { confirmOpenObligations: true } : {}),
    });
    const replayed = await this.replay(scope, input.idempotencyKey, requestHash);
    if (replayed !== null) return replayed;

    const rotation =
      versionBefore === null
        ? null
        : await this.probeTonPaysV2Rotation(scope, input.apiKey, input.confirmOpenObligations);

    const now = this.deps.clock.now();
    return runAuthorizedMutation(
      this.mutationDeps(),
      scope,
      actor,
      PAYMENT_GATEWAY_EDIT_PERMISSION,
      denial,
      async (tx) => {
        await this.assertScopeActive(scope, tx);
        if (provider === 'TONPAYS_V2' || provider === 'CUSTOM') {
          await this.deps.repository.lockForUpdate(scope, provider, tx);
        }
        const gateway = await this.require(scope, provider, tx);
        const before = await this.deps.credentials.setAt(scope, provider, tx);
        if (provider === 'TONPAYS_V2' && before?.getTime() !== versionBefore?.getTime()) {
          const concurrent = await this.deps.idempotency.find<GatewayResult>(
            scope,
            'WEB',
            input.idempotencyKey,
            requestHash,
            tx,
          );
          if (concurrent !== null) return gateway;
          throw errors.conflict(
            COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_UNAVAILABLE,
            'The TonPays V2 API key changed while its replacement was being verified.',
            { reason: 'TONPAYS_V2_ROTATION_RACE' },
          );
        }
        let openObligations = false;
        if (rotation !== null) {
          await this.requireTonPaysV2RotationOwner(scope, actor, tx);
          const account = await this.deps.credentials.lockTonPaysV2Account?.(scope, tx);
          if (account?.id !== rotation.accountId) {
            throw errors.conflict(
              COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_UNAVAILABLE,
              'The TonPays V2 account changed during credential verification.',
              { reason: 'TONPAYS_V2_ROTATION_RACE' },
            );
          }
          openObligations = await this.confirmTonPaysV2Obligations(
            scope,
            rotation.accountId,
            input.confirmOpenObligations,
            tx,
          );
        }
        const setAt = await this.deps.credentials.replace(scope, provider, input.apiKey, now, tx);
        if (rotation !== null) {
          await this.deps.repository.requeueTonPaysV2AfterRotation?.(
            scope,
            rotation.accountId,
            now,
            tx,
          );
        }
        await this.record(scope, actor, tx, {
          action: 'payment_gateway.set_credential',
          entityId: provider,
          /*
           * Named so the audit redactor keeps them: it fails closed on any key containing
           * `apikey` or `credential`, and these carry no secret — only whether a key was
           * stored and when it was replaced.
           */
          before: {
            provider,
            configured: before !== null,
            replacedAt: before?.toISOString() ?? null,
          },
          after: {
            provider,
            configured: true,
            replacedAt: setAt.toISOString(),
            ...(rotation === null ? {} : { ownership: rotation.ownership, openObligations }),
          },
        });
        if (rotation?.ownership === 'UNVERIFIED' && openObligations) {
          await this.deps.opsLog.record(
            scope,
            {
              code: 'payments.gateway_review_unresolved',
              severity: 'WARN',
              message:
                'Open TonPays V2 obligations still require merchant ownership evidence after rotation.',
              dedupeKey: `payments.gateway_review_unresolved:tonpays_v2_rotation:${rotation.accountId}`,
              context: { provider, reason: 'TONPAYS_V2_ROTATION_OWNERSHIP_UNVERIFIED' },
            },
            tx,
          );
        }
        await this.remember(scope, input.idempotencyKey, requestHash, provider, tx);
        return gateway;
      },
    );
  }

  private async requireTonPaysV2RotationOwner(
    scope: TenantContext,
    actor: ActorContext,
    tx?: TransactionScope,
  ): Promise<void> {
    if ((await this.deps.tonPaysV2Rotation?.isOwner(scope, actor, tx)) !== true) {
      const error = errors.permissionDenied(
        PLATFORM_ERROR_CODES.PERMISSION_DENIED,
        'Only the tenant owner can replace the TonPays V2 API key.',
        { permission: PAYMENT_GATEWAY_EDIT_PERMISSION, requiredRole: OWNER_ROLE_KEY },
      );
      if (tx === undefined) {
        await recordMutationDenial(
          this.mutationDeps(),
          scope,
          actor,
          PAYMENT_GATEWAY_EDIT_PERMISSION,
          {
            action: 'payment_gateway.set_credential',
            entityType: 'PaymentGateway',
            entityId: 'TONPAYS_V2',
          },
          error,
        );
      }
      throw error;
    }
  }

  private async confirmTonPaysV2Obligations(
    scope: TenantContext,
    accountId: string,
    confirmed: true | undefined,
    tx?: TransactionScope,
  ): Promise<boolean> {
    const open =
      (await this.deps.repository.hasTonPaysV2Obligation?.(scope, accountId, tx)) !== false;
    if (open && confirmed !== true) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_UNAVAILABLE,
        'Explicit confirmation is required to rotate the TonPays V2 key with open obligations.',
        { reason: 'TONPAYS_V2_ROTATION_CONFIRMATION_REQUIRED' },
      );
    }
    return open;
  }

  private async probeTonPaysV2Rotation(
    scope: TenantContext,
    apiKey: string,
    confirmed: true | undefined,
  ) {
    const accountId = await this.deps.credentials.accountIdFor?.(scope, 'TONPAYS_V2');
    if (accountId == null || this.deps.tonPaysV2Rotation === undefined) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_UNAVAILABLE,
        'The TonPays V2 account is unavailable for rotation.',
        { reason: 'TONPAYS_V2_ROTATION_UNAVAILABLE' },
      );
    }
    await this.confirmTonPaysV2Obligations(scope, accountId, confirmed);
    const witness =
      (await this.deps.repository.findTonPaysV2CredentialWitness?.(scope, accountId)) ?? null;
    const result = await this.deps.tonPaysV2Rotation.probe(scope, apiKey, witness);
    if (result.kind !== 'ACCEPTED') {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_UNAVAILABLE,
        'The replacement TonPays V2 API key could not be verified.',
        {
          reason:
            result.kind === 'REFUSED'
              ? 'TONPAYS_V2_ROTATION_KEY_REFUSED'
              : 'TONPAYS_V2_ROTATION_UNAVAILABLE',
        },
      );
    }
    return { accountId, ownership: result.ownership };
  }

  /** The denomination a route's bounds are in, for a surface rendering one route. */
  async currency(scope: TenantContext): Promise<SalesCurrencyCode> {
    return this.deps.settings.valueOf<SalesCurrencyCode>(scope, 'sales.currency');
  }

  /** Replaces one route's configuration. Cannot switch it on or off — that is `setStatus`. */
  async configure(
    scope: TenantContext,
    actor: ActorContext,
    input: {
      readonly idempotencyKey: string;
      readonly provider: string;
      readonly config: PaymentGatewayConfigInput;
    },
  ): Promise<PaymentGatewayRecord> {
    const provider = this.provider(input.provider);
    const denial = {
      action: 'payment_gateway.configure',
      entityType: 'PaymentGateway',
      entityId: provider,
    };
    // Before the replay lookup, the rule `PaymentAccountService.create` states: a replay
    // returns a ROW, and an unauthorized caller who guessed a key would be handed one.
    await this.authorize(scope, actor, denial);

    const requestHash = hashRequest({
      provider,
      displayName: input.config.displayName,
      instructions: input.config.instructions,
      // `bigint` has no JSON form, so the hash needs the decimal string. Omitting
      // either bound would make two edits differing only in a limit hash identically,
      // and the second would be answered with the first's row.
      minAmountMinor: input.config.minAmountMinor.toString(),
      maxAmountMinor: input.config.maxAmountMinor.toString(),
      eligibility: input.config.eligibility,
      sortOrder: input.config.sortOrder,
      // In the hash, so two edits differing only in the gift are two commands (D5).
      topupCashbackPercent: input.config.topupCashbackPercent,
      // And the fee (WP18): two edits differing only in the rate are two commands. Only
      // when it is SENT (Codex review of #82): a request that omits it is the request an
      // earlier release hashed, and a retry of an edit that release committed must replay
      // rather than be refused as a different payload.
      ...(input.config.customerFeeBasisPoints === undefined
        ? {}
        : { customerFeeBasisPoints: input.config.customerFeeBasisPoints }),
      // And the rate (Package A), on the same terms: only when sent, and null (clear) is
      // a different command from a value.
      ...(input.config.providerUnitRateMinor === undefined
        ? {}
        : {
            providerUnitRateMinor:
              input.config.providerUnitRateMinor === null
                ? null
                : input.config.providerUnitRateMinor.toString(),
          }),
      // And the two purpose switches, for the same reason: switching top-up off is an
      // edit, and a key reused for it must not replay the edit that left it on.
      allowServicePurchase: input.config.allowServicePurchase,
      allowWalletTopup: input.config.allowWalletTopup,
      // R11 B7: the verified-phone switch, on the same terms as the purpose switches.
      ...(input.config.requiresVerifiedPhone === undefined
        ? {}
        : { requiresVerifiedPhone: input.config.requiresVerifiedPhone }),
      // The TONPAYS link choice, on the same terms: absent keeps the stored one.
      ...(input.config.tonpaysPaymentLink === undefined
        ? {}
        : { tonpaysPaymentLink: input.config.tonpaysPaymentLink }),
      ...(input.config.tonpaysV2Mode === undefined
        ? {}
        : { tonpaysV2Mode: input.config.tonpaysV2Mode }),
      ...(input.config.tonpaysV2Source === undefined
        ? {}
        : { tonpaysV2Source: input.config.tonpaysV2Source }),
      ...(input.config.tonpaysV2WebOrigin === undefined
        ? {}
        : { tonpaysV2WebOrigin: input.config.tonpaysV2WebOrigin }),
      ...(input.config.tonpaysV2ReturnUrl === undefined
        ? {}
        : { tonpaysV2ReturnUrl: input.config.tonpaysV2ReturnUrl }),
    });
    const replayed = await this.replay(scope, input.idempotencyKey, requestHash);
    if (replayed !== null) return replayed;

    const now = this.deps.clock.now();

    return runAuthorizedMutation(
      this.mutationDeps(),
      scope,
      actor,
      PAYMENT_GATEWAY_EDIT_PERMISSION,
      denial,
      async (tx) => {
        await this.assertScopeActive(scope, tx);
        if (provider === 'TONPAYS_V2')
          await this.deps.repository.lockForUpdate(scope, provider, tx);
        const before = await this.require(scope, provider, tx);
        // The denomination these bounds are being written in, read inside the transaction.
        const currency = await this.deps.settings.valueOf<SalesCurrencyCode>(
          scope,
          'sales.currency',
          tx,
        );
        /*
         * A switch the request did not carry keeps the row's value. The previous
         * release's client sends neither, and a form with no field for a switch has
         * nothing to say about it — defaulting an absent one to ON would re-enable a
         * payment path an operator had switched off, from an edit to the display name.
         */
        const config: StoredGatewayConfig = {
          ...input.config,
          allowServicePurchase: input.config.allowServicePurchase ?? before.allowServicePurchase,
          allowWalletTopup: input.config.allowWalletTopup ?? before.allowWalletTopup,
          // Absent keeps the stored rate, for the reason the two switches above do.
          customerFeeBasisPoints:
            input.config.customerFeeBasisPoints ?? before.customerFeeBasisPoints,
          // Absent keeps the stored conversion rate; null clears it.
          providerUnitRateMinor:
            input.config.providerUnitRateMinor === undefined
              ? before.providerUnitRateMinor
              : input.config.providerUnitRateMinor,
          // R11 B7: absent keeps the stored verified-phone switch.
          requiresVerifiedPhone:
            input.config.requiresVerifiedPhone ?? before.requiresVerifiedPhone ?? false,
          /*
           * The link choice exists on the TONPAYS route only. On any other route a value is
           * ignored, not refused: the stored one (always the default) is kept, so a client that
           * sends it everywhere cannot fail a save, and nothing reads it there.
           */
          tonpaysPaymentLink:
            provider === 'TONPAYS'
              ? (input.config.tonpaysPaymentLink ??
                before.tonpaysPaymentLink ??
                DEFAULT_TONPAYS_PAYMENT_LINK)
              : (before.tonpaysPaymentLink ?? DEFAULT_TONPAYS_PAYMENT_LINK),
          ...(provider === 'TONPAYS_V2'
            ? {
                tonpaysV2Mode:
                  input.config.tonpaysV2Mode ?? before.tonpaysV2Mode ?? DEFAULT_TONPAYS_V2_MODE,
                tonpaysV2Source:
                  input.config.tonpaysV2Source ??
                  before.tonpaysV2Source ??
                  DEFAULT_TONPAYS_V2_SOURCE,
                tonpaysV2WebOrigin:
                  input.config.tonpaysV2WebOrigin === undefined
                    ? (before.tonpaysV2WebOrigin ?? null)
                    : input.config.tonpaysV2WebOrigin,
                tonpaysV2ReturnUrl:
                  input.config.tonpaysV2ReturnUrl === undefined
                    ? (before.tonpaysV2ReturnUrl ?? null)
                    : input.config.tonpaysV2ReturnUrl,
              }
            : {}),
        };
        if (
          provider === 'TONPAYS_V2' &&
          config.tonpaysV2Mode === 'CUSTOM' &&
          config.tonpaysV2Source === 'WEB' &&
          config.tonpaysV2WebOrigin == null
        ) {
          throw errors.validation(
            COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
            'TonPays V2 Custom Web requires the verified merchant HTTPS origin.',
            { field: 'tonpaysV2WebOrigin' },
          );
        }
        /*
         * A conversion rate exists only on a `FIXED_RATE` route (Package A). Anywhere else
         * it is a number nothing reads, refused rather than stored for an operator to
         * believe — the rule the customer fee below states for itself.
         *
         * Spec §8: the Stars route's fixed rate is RETIRED, not erased. A legacy value
         * already on the row is kept, unread (an invoice snapshotted from it stays
         * explainable, and a rollback finds it), so only a rate this REQUEST carries is
         * refused — judging the merged row would make every later edit of the route fail
         * on a figure the operator can no longer see. Clearing it (`null`) is allowed.
         */
        const pricedByRate = takesFixedRate(PAYMENT_GATEWAY_DESCRIPTORS[provider].conversion);
        if (
          input.config.providerUnitRateMinor !== undefined &&
          input.config.providerUnitRateMinor !== null &&
          !pricedByRate
        ) {
          throw errors.validation(
            COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
            'A conversion rate applies only to a route priced in another unit.',
            { field: 'providerUnitRateMinor' },
          );
        }
        /*
         * And an ENABLED fixed-rate route keeps one: clearing it would leave a route every
         * customer who chooses it is refused by. Disable first, then clear. Decided on the
         * row read above, inside the transaction, so a concurrent enable is serialised by
         * the UPDATE below rather than slipping between the check and the write.
         */
        if (pricedByRate && config.providerUnitRateMinor === null && before.status === 'ACTIVE') {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_UNAVAILABLE,
            'An enabled route needs its conversion rate. Switch it off before clearing it.',
            { reason: 'RATE_MISSING' },
          );
        }
        /*
         * A customer fee exists only on a route that settles through `GATEWAY` (WP18, owner
         * decision) or, since R6 item 4, through the manual card-to-card transfer. A wallet
         * settlement and an operator's credit are never charged one, so a non-zero rate
         * anywhere else is a number nothing reads — refused, rather than stored for an
         * operator to believe.
         */
        if (config.customerFeeBasisPoints !== 0 && !routeTakesCustomerFee(provider)) {
          throw errors.validation(
            COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
            'A customer fee applies only to an external gateway or a card-to-card route.',
            { field: 'customerFeeBasisPoints' },
          );
        }
        const after = await this.deps.repository.update(scope, provider, config, currency, now, tx);
        if (after === null) {
          throw errors.notFound(
            COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_NOT_FOUND,
            'Unknown payment route.',
          );
        }

        await this.record(scope, actor, tx, {
          action: 'payment_gateway.configure',
          entityId: provider,
          before: auditView(before),
          after: auditView(after),
        });
        await this.remember(scope, input.idempotencyKey, requestHash, provider, tx);
        return after;
      },
    );
  }

  /**
   * Changes the route's availability for new payments.
   *
   * A no-op when the route is already in the requested state, and it says so by
   * returning the row unchanged with NO audit row: an audit entry for a change that did
   * not happen is the legacy activity feed, a sentence per button press with no way to
   * tell an action from a no-op. The transition itself is a conditional UPDATE naming
   * its `from`, so two operators racing produce one change and one refusal rather than
   * two audit rows claiming the same one.
   */
  async setStatus(
    scope: TenantContext,
    actor: ActorContext,
    input: {
      readonly idempotencyKey: string;
      readonly provider: string;
      readonly status: PaymentGatewayStatus;
      readonly rolloutAudience?: PaymentGatewayRolloutAudience | undefined;
    },
  ): Promise<PaymentGatewayRecord> {
    const provider = this.provider(input.provider);
    const denial = {
      action: 'payment_gateway.set_status',
      entityType: 'PaymentGateway',
      entityId: provider,
    };
    await this.authorize(scope, actor, denial);

    const requestHash = hashRequest({
      provider,
      status: input.status,
      rolloutAudience: input.rolloutAudience,
    });
    const replayed = await this.replay(scope, input.idempotencyKey, requestHash);
    if (replayed !== null) return replayed;

    const now = this.deps.clock.now();

    return runAuthorizedMutation(
      this.mutationDeps(),
      scope,
      actor,
      PAYMENT_GATEWAY_EDIT_PERMISSION,
      denial,
      async (tx) => {
        await this.assertScopeActive(scope, tx);
        if (provider === 'TONPAYS_V2')
          await this.deps.repository.lockForUpdate(scope, provider, tx);
        const before = await this.require(scope, provider, tx);
        const previousAudience = before.rolloutAudience ?? 'ALL';
        const rolloutAudience =
          input.status === 'DISABLED' ? 'ALL' : (input.rolloutAudience ?? previousAudience);
        if (before.status === input.status && previousAudience === rolloutAudience) {
          await this.remember(scope, input.idempotencyKey, requestHash, provider, tx);
          return before;
        }
        const expandingAccess =
          input.status === 'ACTIVE' && (before.status === 'DISABLED' || rolloutAudience === 'ALL');
        /*
         * A route that needs a credential cannot be switched ON without one (WP11A): an
         * active route with no key is one every customer who chooses it is refused by —
         * the panels rule that a route which cannot be operated must not be offered.
         * Read inside the transaction, so a key and the enable are one decision.
         */
        if (
          expandingAccess &&
          PAYMENT_GATEWAY_DESCRIPTORS[provider].requiresCredentials &&
          (await this.deps.credentials.setAt(scope, provider, tx)) === null
        ) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_UNAVAILABLE,
            'This payment route needs its API key before it can be switched on.',
            { reason: 'CREDENTIAL_MISSING' },
          );
        }

        /*
         * And a route whose provider SIGNS its webhooks (NOWPayments) cannot be switched ON
         * without the secret: every notification would be dropped unverified, leaving only
         * the bounded reconciliation to find a payment.
         */
        if (
          expandingAccess &&
          PAYMENT_GATEWAY_DESCRIPTORS[provider].webhookSecret &&
          !PAYMENT_GATEWAY_DESCRIPTORS[provider].webhookSecretOptional &&
          (await this.deps.credentials.webhookSecretSetAt(scope, provider, tx)) === null
        ) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_UNAVAILABLE,
            'This payment route needs its webhook secret before it can be switched on.',
            { reason: 'WEBHOOK_SECRET_MISSING' },
          );
        }

        if (
          input.status === 'ACTIVE' &&
          provider === 'TONPAYS_V2' &&
          (this.deps.adapters(provider) === null ||
            (await this.deps.callbackUrlFor(scope, provider, tx)) === null)
        ) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_UNAVAILABLE,
            'TonPays V2 needs its adapter and callback URL before it can be switched on.',
            { reason: 'TONPAYS_V2_NOT_READY' },
          );
        }

        /*
         * And a route whose provider authorises its inquiry with a SEPARATE key (CentralPay)
         * cannot be switched ON without it: no payment through it could ever be verified.
         */
        if (
          expandingAccess &&
          PAYMENT_GATEWAY_DESCRIPTORS[provider].verifyKey &&
          (await this.deps.credentials.verifyKeySetAt(scope, provider, tx)) === null
        ) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_UNAVAILABLE,
            'This payment route needs its verify key before it can be switched on.',
            { reason: 'VERIFY_KEY_MISSING' },
          );
        }

        /*
         * And a route priced by an operator's rate cannot be switched ON without one
         * (Package A): an attempt could not say how many Stars to ask for.
         */
        if (
          expandingAccess &&
          takesFixedRate(PAYMENT_GATEWAY_DESCRIPTORS[provider].conversion) &&
          before.providerUnitRateMinor === null
        ) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_UNAVAILABLE,
            'This payment route needs its conversion rate before it can be switched on.',
            { reason: 'RATE_MISSING' },
          );
        }

        /*
         * Spec §8: a route priced ONLY by the central rate (Stars) cannot be switched ON while
         * nothing could price it — the central rate switched off, or its unit ratio unset.
         * A courtesy where the mistake is still cheap: the attempt decides again, inside its
         * own transaction, and refuses `FX_UNAVAILABLE` rather than price by anything else.
         * A stale or missing QUOTE is not checked here: that is a transient state of the
         * feed, which the attempt answers honestly, not a configuration.
         */
        const spec = PAYMENT_GATEWAY_DESCRIPTORS[provider].conversion;
        if (expandingAccess && pricedOnlyByCentralFx(spec)) {
          /*
           * The route's row lock FIRST (Codex review of #143): `StarsPerUsdtGuard` takes the
           * same lock before it lets the ratio be cleared, so an enable and a clear cannot
           * both pass on what each read before the other committed. The ratio read below
           * is a new statement after the lock, so it sees a clear that committed first.
           */
          await this.deps.repository.lockForUpdate(scope, provider, tx);
          const flagOn =
            this.deps.features !== undefined &&
            (await this.deps.features.isEnabled(scope, 'central_fx', tx));
          if (!flagOn) {
            throw errors.conflict(
              COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_UNAVAILABLE,
              'This payment route is priced by the central exchange rate, which is switched off.',
              { reason: 'FX_UNAVAILABLE', detail: 'DISABLED' },
            );
          }
          if ((await this.centralUnitRatio(scope, spec, tx)) === null) {
            throw errors.conflict(
              COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_UNAVAILABLE,
              'This payment route needs its unit ratio before it can be switched on.',
              { reason: 'FX_UNAVAILABLE', detail: 'UNIT_RATIO_MISSING' },
            );
          }
        }

        /*
         * Round 10 C1: and, last — as `GATEWAY_CONFIGURATION_GAPS` lists it — an `operatorEndpoint`
         * route (the custom gateway) cannot be switched ON without its bridge's base URL: no
         * attempt through it could be created or asked about.
         */
        if (
          expandingAccess &&
          PAYMENT_GATEWAY_DESCRIPTORS[provider].operatorEndpoint &&
          (before.endpointBaseUrl ?? null) === null
        ) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_UNAVAILABLE,
            'This payment route needs its bridge address before it can be switched on.',
            { reason: 'ENDPOINT_MISSING' },
          );
        }

        const after = await this.deps.repository.setStatus(
          scope,
          provider,
          {
            from: before.status,
            to: input.status,
            previousAudience,
            rolloutAudience,
          },
          now,
          tx,
        );
        /*
         * Zero rows means somebody else moved it between the read and the write. Its own
         * refusal rather than a silent re-read: what this operator asked for is no
         * longer what the route needs, and reporting success would put an audit row
         * against a change they did not make.
         */
        if (after === null) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_UNAVAILABLE,
            'Another operator changed this route while the request was in flight. Try again.',
            { reason: 'STATUS_RACE' },
          );
        }

        await this.record(scope, actor, tx, {
          action: 'payment_gateway.set_status',
          entityId: provider,
          before: auditView(before),
          after: auditView(after),
        });
        await this.remember(scope, input.idempotencyKey, requestHash, provider, tx);
        return after;
      },
    );
  }

  /**
   * Every route, with the eligibility verdict for this customer against each.
   *
   * The operator's view of "why can this customer not pay", which is the question
   * `PAYMENT_GATEWAY_INELIGIBILITY_REASONS` exists to answer. Charges
   * `payments.gateways.view`, because it reads configuration; the customer's own path is
   * `offer` below and charges nothing.
   */
  async explain(
    scope: TenantContext,
    actor: ActorContext,
    customerId: UserId,
  ): Promise<readonly { gateway: PaymentGatewayRecord; eligibility: GatewayEligibility }[]> {
    await this.deps.guard.check(scope, actor, PAYMENT_GATEWAY_VIEW_PERMISSION);
    const gateways = await this.deps.repository.list(scope);
    if (gateways.length === 0) return [];

    const audience = await this.audienceFor(scope, customerId, gateways);
    return gateways.map((gateway) => {
      const verdict = evaluateGatewayEligibility(gateway.status, gateway, audience);
      /*
       * NEXA v095 PR-4 C: the verified-phone rule no longer hides a route, but it is still
       * why this customer cannot PAY through it yet, which is what this view answers.
       */
      return {
        gateway,
        eligibility:
          verdict.eligible && phoneRuleRefuses(gateway, audience.phone)
            ? { eligible: false as const, reason: 'PHONE_NOT_VERIFIED' as const }
            : verdict,
      };
    });
  }

  /**
   * Every route a customer may be SHOWN for a purpose, in the operator's order.
   *
   * A route is in the list when it is ACTIVE, switched on for `purpose`, admits this
   * customer under its thresholds, and — when an amount is given — admits the amount
   * under its own bounds. Ordered `(sortOrder, provider)`, which is the order the
   * repository reads and every surface renders. Each item carries its descriptor, so
   * what a surface draws for a route is decided from the descriptor and never from the
   * provider's name.
   *
   * The amount is OPTIONAL because the two callers ask at different moments: the
   * pre-invoice asks before any amount is typed and needs to know whether to draw a
   * button at all, while the top-up chooser asks for an amount the customer has already
   * given and must show only the routes that will take it. Passing null means "do not
   * decide the amount here"; `assertAmountAccepted` is the throwing check for a caller
   * that has already chosen.
   *
   * No permission check, for the reason `offer` gives: the caller is a customer's own
   * payment attempt, it takes a customer id and reads configuration, and it writes
   * nothing. Inside a transaction the list is read FOR SHARE — see the repository.
   */
  async routesFor(
    scope: TenantContext,
    customerId: UserId,
    purpose: PaymentPurpose,
    amount: Money | null,
    tx?: unknown,
  ): Promise<readonly OfferedRoute[]> {
    const { routes } = await this.evaluateRoutes(scope, customerId, purpose, amount, tx);
    return routes;
  }

  async visibleRoutesFor(
    scope: TenantContext,
    customerId: UserId,
    purpose: PaymentPurpose,
    amount: Money,
    tx?: unknown,
  ): Promise<readonly OfferedRoute[]> {
    const { routes } = await this.evaluateRoutes(
      scope,
      customerId,
      purpose,
      amount,
      tx,
      undefined,
      true,
    );
    return routes;
  }

  /**
   * THE money gate of a route's verified-phone rule (NEXA v095 PR-4 C): whether THIS route
   * refuses this customer a payment now — the route requires a verified number, theirs is not
   * verified, and they are not exempt. Independent of `phone_verification`.
   *
   * Phone verification does not hide a route. The buyer is asked before a payment is opened
   * and before checkout confirms a draft. A buyer excluded by the rollout does not get a
   * verification prompt; the fresh-payment path refuses the unavailable route.
   */
  async phoneVerificationRequired(
    scope: TenantContext,
    customerId: UserId,
    provider: PaymentGatewayProvider,
    tx?: unknown,
  ): Promise<boolean> {
    const gateway = await this.deps.repository.find(scope, provider, tx);
    if (gateway === null || gateway.requiresVerifiedPhone !== true) return false;
    if (
      gateway.rolloutAudience === 'AUTHORIZED_ADMINS' &&
      !(await this.deps.isAuthorizedPilotAdmin(scope, customerId, tx))
    )
      return false;
    return phoneRuleRefuses(gateway, await this.phoneStanding(scope, customerId, tx));
  }

  /**
   * The route a customer's TOP-UP of this amount should be issued against.
   *
   * `routesFor(WALLET_TOPUP)`'s first answer, with the refusals a caller that needs
   * exactly one route deserves. The amount is deliberately NOT passed to the filter:
   * `assertAmountAccepted` is where an amount outside the chosen route's window is
   * refused, and it refuses with `PAYMENT_GATEWAY_AMOUNT_REJECTED` — a misconfiguration
   * an operator can act on, which "no route available" would hide.
   *
   * ## Three refusals, and only one of them is the customer's to know
   *
   * - no route configured at all, or none this customer is eligible for →
   *   `PAYMENT_GATEWAY_UNAVAILABLE`. ONE code for four underlying facts, because naming
   *   which threshold refused them tells whoever holds that chat how this installation's
   *   payment gating is set up. The `reason` detail carries it for the operator.
   * - the amount is outside the chosen route's bounds →
   *   `PAYMENT_GATEWAY_AMOUNT_REJECTED`, which is a misconfiguration an operator can
   *   act on and the detail says which side it fell on.
   * - a bound is denominated in another currency → `PAYMENT_GATEWAY_UNAVAILABLE` with
   *   `BOUND_CURRENCY_MISMATCH`. Fails closed, because converting it would be the FX
   *   guess the money model refuses. This is unreachable while the bounds carry no
   *   currency of their own and is asserted anyway: the day a route gains one, this is
   *   the branch that has to already exist.
   *
   * ## Why the eligible route is picked by ORDER rather than by asking
   *
   * `sortOrder` then provider, which is the order the operator arranged and the order
   * every surface renders. With one operable route the choice is not a choice; when
   * there are several, the first ELIGIBLE one is what a customer would have tapped, and
   * the chooser built over `routesFor` decides nothing this method would not.
   */
  async offer(
    scope: TenantContext,
    customerId: UserId,
    amount: Money,
    tx?: unknown,
  ): Promise<OfferedGateway> {
    const { gateways, audience, routes } = await this.evaluateRoutes(
      scope,
      customerId,
      'WALLET_TOPUP',
      null,
      tx,
    );
    if (gateways.length === 0) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_UNAVAILABLE,
        'No payment route is configured.',
        { reason: 'NO_GATEWAYS' },
      );
    }

    /*
     * The first route that settles by MANUAL TRANSFER. `offer`'s one caller issues a
     * card-to-card top-up against the route it returns and snapshots that route's name
     * and gift onto it; an external route sorted first would otherwise produce a manual
     * transfer wearing a gateway's name and promise (WP11A audit §1).
     */
    const eligible = routes.find((route) => route.descriptor.settlesVia === 'MANUAL_TRANSFER');
    if (eligible === undefined) {
      /*
       * The reasons go to the DETAIL, not to the message. An operator reading the
       * operational log needs to know it was `TOO_FEW_PAYMENTS` on every route; the
       * customer needs to know they cannot pay this way right now, and nothing more.
       */
      const reasons = gateways.map((gateway) => {
        const verdict = evaluateGatewayEligibility(gateway.status, gateway, audience);
        if (!verdict.eligible) return `${gateway.provider}:${verdict.reason}`;
        return `${gateway.provider}:${
          allowsPurpose(gateway, 'WALLET_TOPUP') ? 'ELIGIBLE' : 'PURPOSE_NOT_ALLOWED'
        }`;
      });
      throw errors.conflict(
        COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_UNAVAILABLE,
        'No payment route is available for this customer.',
        { reason: 'NO_ELIGIBLE_GATEWAY', gateways: reasons },
      );
    }

    /*
     * NEXA v095 PR-4 C: the route's verified-phone rule, before the caller opens anything —
     * the transfer route is shown to everybody, and refused here to an unverified customer.
     */
    if (phoneRuleRefuses(eligible.gateway, audience.phone)) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.PHONE_VERIFICATION_REQUIRED,
        'This payment route requires a verified phone number.',
      );
    }
    /*
     * The row's own denomination. A NULL is a row the previous release wrote during
     * the rolling update that shipped the column, and that release relabelled its
     * bounds with the amount's currency — so that, and only that, is what a NULL means.
     */
    const bounds = boundsOf(eligible.gateway, amount.currency);
    return { gateway: eligible.gateway, minAmount: bounds.minAmount, maxAmount: bounds.maxAmount };
  }

  /**
   * Refuses an amount the chosen route will not accept.
   *
   * Separate from `offer` because the caller has its OWN floor to apply as well — the
   * installation-wide `wallet.topup.minimum` — and the two have to be combined rather
   * than applied in sequence: whichever is more restrictive wins, on both sides. That
   * rule is the answer to `FBR-008`, which could not establish which layer a legacy
   * installation prefers. Most-restrictive needs no evidence, because it can never
   * permit what either layer forbids.
   */
  assertAmountAccepted(offered: OfferedGateway, amount: Money): void {
    const verdict = decideAmount(
      { minAmount: offered.minAmount, maxAmount: offered.maxAmount },
      amount,
    );
    if (verdict.admitted) return;
    if (verdict.reason === 'BOUND_CURRENCY_MISMATCH') {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_UNAVAILABLE,
        'This payment route is configured in another currency.',
        { reason: 'BOUND_CURRENCY_MISMATCH' },
      );
    }
    throw paymentRouteAmountError(verdict, amount);
  }

  /**
   * Whether a route for this method is available to the buyer under its rollout and purpose.
   *
   * The narrowest question a payment path can ask a route, and the narrowness is the
   * point. `offer` answers "which route may THIS customer use for THIS amount", which
   * folds in the eligibility thresholds and the amount bounds — and whether those apply
   * to an ORDER payment is the open product decision `OQ-5C-01`. This asks only whether
   * the operator has switched the route off, which is not a threshold and carries no
   * product ambiguity: an operator who disables card-to-card means customers should not
   * be offered card-to-card.
   *
   * `FBR-002` is the evidence that the toggle is meant to be load-bearing — "the toggle
   * determines whether customers can pay through that route at all". Before this, 5C
   * bound it to the wallet top-up path and nowhere else, so an operator could disable
   * MANUAL_TRANSFER and watch order payments keep arriving through it. A control that
   * does not do what it says is the write-only-settings class of defect, and this is the
   * read that makes it true.
   *
   * No permission check: this is a fact about the installation's configuration consulted
   * by a customer-initiated command, exactly as `settlementMethodFor` is. What a
   * customer may DO with the answer is charged by the caller.
   */
  async methodIsOffered(
    scope: TenantContext,
    method: PaymentMethod,
    tx?: unknown,
    /*
     * The purpose the route is being offered FOR. Defaults to a purchase, because every
     * caller before the switches existed was asking on behalf of an order; the top-up
     * chooser asks `routesFor` directly and never comes through here.
     */
    purpose: PaymentPurpose = 'SERVICE_PURCHASE',
    customerId?: UserId,
  ): Promise<boolean> {
    const gateways = await this.deps.repository.list(scope, tx);
    const now = this.deps.clock.now();
    const routes = gateways.filter(
      (gateway) =>
        gateway.status === 'ACTIVE' &&
        (gateway.hiddenUntil === null || gateway.hiddenUntil.getTime() <= now.getTime()) &&
        allowsPurpose(gateway, purpose) &&
        this.settlementMethodFor(gateway.provider) === method,
    );
    if (routes.some((route) => route.rolloutAudience !== 'AUTHORIZED_ADMINS')) return true;
    return (
      customerId !== undefined &&
      routes.length > 0 &&
      (await this.deps.isAuthorizedPilotAdmin(scope, customerId, tx))
    );
  }

  /**
   * R6 item 4: the customer fee, in basis points, the ACTIVE card-to-card route charges for
   * this purpose — 0 when none is set or no such route is offered. Read inside the issuing
   * transaction and SNAPSHOTTED onto the payment, exactly like the gateway fee; a payment
   * already issued is never re-priced, so this is asked only when a NEW one is created.
   */
  async manualTransferFeeBasisPoints(
    scope: TenantContext,
    purpose: PaymentPurpose,
    tx?: unknown,
  ): Promise<number> {
    const gateways = await this.deps.repository.list(scope, tx);
    const route = gateways.find(
      (gateway) =>
        gateway.status === 'ACTIVE' &&
        allowsPurpose(gateway, purpose) &&
        this.settlementMethodFor(gateway.provider) === 'MANUAL_TRANSFER',
    );
    return route?.customerFeeBasisPoints ?? 0;
  }

  /** How the chosen route settles, from the descriptor rather than from its name. */
  settlementMethodFor(provider: PaymentGatewayProvider) {
    return PAYMENT_GATEWAY_DESCRIPTORS[provider].settlesVia;
  }

  // -------------------------------------------------------------------------

  /**
   * The one evaluation behind `routesFor` and `offer`.
   *
   * Returns the unfiltered roster and the audience beside the answer, because `offer`
   * owes an operator the per-route reasons when nothing is offered, and computing them
   * from a second read would be a second answer to the same question. The predicates
   * are applied in the order an operator would expect a reason in: switched off, then
   * not for this purpose, then the customer's thresholds, then the amount.
   */
  private async evaluateRoutes(
    scope: TenantContext,
    customerId: UserId,
    purpose: PaymentPurpose,
    amount: Money | null,
    tx?: unknown,
    /*
     * R11 B7: the audience to decide for, when it is not this customer's as it stands —
     * `phoneVerificationUnlocks` asks the same question of the same customer as if their
     * number were verified. Everything else is decided exactly as for the customer.
     */
    as?: (audience: GatewayAudience) => GatewayAudience,
    showAmountRestrictions = false,
  ): Promise<{
    readonly gateways: readonly PaymentGatewayRecord[];
    readonly audience: GatewayAudience;
    readonly routes: readonly OfferedRoute[];
  }> {
    const gateways = await this.deps.repository.list(scope, tx);
    const actual = await this.audienceFor(scope, customerId, gateways, tx);
    const audience = as === undefined ? actual : as(actual);
    const blockersOf = await this.offerability(scope, gateways, purpose, tx);
    const routes: OfferedRoute[] = [];
    for (const gateway of gateways) {
      let requiredSurface: OfferedRoute['requiredSurface'];
      if (gateway.provider === 'TONPAYS_V2') {
        if (this.deps.adapters(gateway.provider) === null) continue;
        if (gateway.tonpaysV2Mode === 'CUSTOM') {
          const source = gateway.tonpaysV2Source ?? DEFAULT_TONPAYS_V2_SOURCE;
          if (scope.botInstanceId === null) continue;
          if (source === 'WEB' && gateway.tonpaysV2WebOrigin == null) continue;
          requiredSurface = source === 'WEB' ? 'MINI_APP' : 'TELEGRAM';
        }
      }
      if (
        blockersOf(gateway).length !== 0 ||
        !evaluateGatewayEligibility(gateway.status, gateway, audience).eligible
      )
        continue;
      const verdict =
        amount === null ? null : decideAmount(boundsOf(gateway, amount.currency), amount);
      if (
        verdict?.admitted === false &&
        (!showAmountRestrictions || verdict.reason === 'BOUND_CURRENCY_MISMATCH')
      )
        continue;
      if (amount !== null && !this.adapterAdmits(gateway, amount)) continue;
      routes.push({
        provider: gateway.provider,
        displayName: gateway.displayName,
        topupCashbackPercent: gateway.topupCashbackPercent,
        descriptor: PAYMENT_GATEWAY_DESCRIPTORS[gateway.provider],
        gateway,
        ...(requiredSurface === undefined ? {} : { requiredSurface }),
        ...(verdict?.admitted === false && 'bound' in verdict
          ? { amountRestriction: verdict }
          : {}),
      });
    }
    return { gateways, audience, routes };
  }

  /**
   * The configuration half of the route decision, as a function of the route: why it
   * cannot be offered for `purpose` to anybody. Shared by `evaluateRoutes` (the bot's
   * question, per customer) and `list` (the operator's wallet top-up warning), so the two
   * cannot disagree about why «💰 افزایش موجودی» is missing.
   */
  private async offerability(
    scope: TenantContext,
    gateways: readonly PaymentGatewayRecord[],
    purpose: PaymentPurpose,
    tx?: unknown,
  ): Promise<(gateway: PaymentGatewayRecord) => PaymentRouteUnofferableReason[]> {
    /*
     * A route that settles by manual transfer needs somewhere for the money to go. With
     * no enabled account the route is CONFIGURED and cannot be paid through, and the
     * customer would learn that on the last tap — after typing an amount and choosing
     * it. So the destination is part of what makes the route offerable, for both
     * purposes, and its absence drops the route from the list rather than the tap.
     */
    const destination = await this.deps.accounts.hasEnabled(scope, tx);
    /*
     * Spec §8, a COURTESY: a route priced only by the central rate is not offered while its
     * unit ratio is unset — every tap would be refused. The attempt decides authoritatively.
     */
    const unpriceable = new Set<PaymentGatewayProvider>();
    for (const gateway of gateways) {
      const spec = PAYMENT_GATEWAY_DESCRIPTORS[gateway.provider].conversion;
      /*
       * Decided whatever the route's status (Codex review of #291): an inactive route is
       * already refused by INACTIVE, so the bot's answer is unchanged, but the operator's
       * warning must name every blocker at once — otherwise the missing ratio is found
       * only after switching the route on.
       */
      if (pricedOnlyByCentralFx(spec) && (await this.centralUnitRatio(scope, spec, tx)) === null) {
        unpriceable.add(gateway.provider);
      }
    }
    const now = this.deps.clock.now();
    return (gateway) =>
      routeOfferabilityBlockers(gateway, purpose, {
        settlesVia: PAYMENT_GATEWAY_DESCRIPTORS[gateway.provider].settlesVia,
        hasReceivingAccount: destination,
        priceable: !unpriceable.has(gateway.provider),
        // The provider's daily limit (TetraPay): hidden until 00:00 Tehran, then back by itself.
        temporarilyHidden:
          gateway.tetraPayEnvironment === 'SANDBOX' ||
          (gateway.hiddenUntil !== null && gateway.hiddenUntil.getTime() > now.getTime()),
      });
  }

  private adapterAdmits(gateway: PaymentGatewayRecord, amount: Money): boolean {
    const descriptor = PAYMENT_GATEWAY_DESCRIPTORS[gateway.provider];
    if (descriptor.settlesVia !== 'GATEWAY') return true;
    const adapter = this.deps.adapters(gateway.provider);
    if (adapter === null) return false;
    /*
     * A COURTESY, decided from the route alone (package FX): the attempt resolves the
     * conversion authoritatively, in its own transaction, from the mode setting and the
     * central quote. Here a route that may take a fixed rate is admitted by that rate —
     * and without one is offered for nothing, since enabling it requires one. Under the
     * central policy the answer is the same: a positive payable is at least one unit
     * either way, and "does this amount have an exact value in the unit" is a question
     * only a same-unit route can answer no to. A route priced ONLY by the central rate
     * (Stars, spec §8; NOWPayments) is therefore admitted for any positive amount; the
     * attempt decides the rest, including refusing when no usable quote exists.
     */
    if (pricedOnlyByCentralFx(descriptor.conversion)) return amount.amountMinor > 0n;
    const conversion: ResolvedConversion | null = takesFixedRate(descriptor.conversion)
      ? gateway.providerUnitRateMinor === null
        ? null
        : { policy: 'FIXED_RATE', rateMinor: gateway.providerUnitRateMinor }
      : { policy: 'SAME_UNIT' };
    return conversion !== null && adapter.providerAmountOf(amount, conversion) !== null;
  }

  /** The central route's unit ratio as configured now, or null when it is unset. */
  private async centralUnitRatio(
    scope: TenantContext,
    spec: GatewayConversionSpec,
    tx?: unknown,
  ): Promise<ReturnType<typeof parseUnitRatio>> {
    // A FIXED denomination (NOWPayments: 100 US cents per USDT) is the descriptor's own
    // constant, exactly as the attempt reads it; only a configured ratio (Stars) is a setting.
    if (spec.fixedUnitRatio !== undefined) return spec.fixedUnitRatio;
    if (spec.unitRatioSetting === null || !isSettingKey(spec.unitRatioSetting)) return null;
    const text = await this.deps.settings.valueOf<unknown>(scope, spec.unitRatioSetting, tx);
    return typeof text === 'string' ? parseUnitRatio(text) : null;
  }

  private async audienceFor(
    scope: TenantContext,
    customerId: UserId,
    gateways: readonly PaymentGatewayRecord[],
    tx?: unknown,
  ): Promise<GatewayAudience> {
    const [confirmedPayments, firstSeenAt, phone, authorizedPilotAdmin] = await Promise.all([
      this.deps.audience.confirmedPaymentCount(scope, customerId, tx),
      this.deps.audience.firstSeenAt(scope, customerId, tx),
      this.phoneStanding(scope, customerId, tx),
      gateways.some((route) => route.rolloutAudience === 'AUTHORIZED_ADMINS')
        ? this.deps.isAuthorizedPilotAdmin(scope, customerId, tx)
        : Promise.resolve(false),
    ]);
    /*
     * A customer this tenant does not have gets an age of ZERO, not an exception.
     *
     * Zero is the conservative answer: it satisfies no `activateAfterAccountDays` bound,
     * so an unknown customer is refused by any route that has one rather than admitted
     * by a route that does. Throwing here would turn a gating question into a 500 on a
     * path that has a correct refusal available.
     */
    return {
      confirmedPayments,
      authorizedPilotAdmin,
      accountAgeDays:
        firstSeenAt === null ? 0 : accountAgeInDays(firstSeenAt, this.deps.clock.now()),
      phone,
    };
  }

  /**
   * NEXA v095 PR-4 C/D: the customer's standing under a route's verified-phone rule — EXEMPT
   * (an operator's «معاف از تأیید شماره»), VERIFIED or UNVERIFIED. No longer bound to
   * `phone_verification`: the rule is enforced whenever a route has it.
   */
  private async phoneStanding(scope: TenantContext, customerId: UserId, tx?: unknown) {
    const [verified, exempt, notAccepted] = await Promise.all([
      this.deps.audience.phoneVerified(scope, customerId, tx),
      this.deps.audience.phoneExempt?.(scope, customerId, tx) ?? Promise.resolve(false),
      this.deps.audience.phoneNotAccepted?.(scope, customerId, tx) ?? Promise.resolve(false),
    ]);
    /*
     * NEXA v099 (owner): a number stored as NOT accepted is UNVERIFIED while IRAN_ONLY is on
     * and verified once the setting is ALL — read here, in the caller's transaction, through
     * the one predicate the gate uses too. The setting is read only when it can matter.
     */
    const counts =
      verified ||
      (notAccepted &&
        notAcceptedPhoneCounts(
          await this.deps.settings.valueOf<PhoneAllowedNumbers>(
            scope,
            PHONE_ALLOWED_NUMBERS_SETTING_KEY,
            tx,
          ),
        ));
    return phoneStandingOf(counts, exempt);
  }

  private async require(
    scope: TenantContext,
    provider: PaymentGatewayProvider,
    tx: TransactionScope,
  ): Promise<PaymentGatewayRecord> {
    const gateway = await this.deps.repository.find(scope, provider, tx);
    if (gateway === null) {
      throw errors.notFound(
        COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_NOT_FOUND,
        'Unknown payment route.',
      );
    }
    return gateway;
  }

  /** A provider from the CLOSED catalogue, validated in the service so every surface inherits it. */
  private provider(candidate: string): PaymentGatewayProvider {
    const parsed = paymentGatewayProviderSchema.safeParse(candidate);
    if (!parsed.success) {
      throw errors.validation(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        'That is not a payment route this installation can operate.',
      );
    }
    return parsed.data;
  }

  private async replay(
    scope: TenantContext,
    idempotencyKey: string,
    requestHash: string,
  ): Promise<PaymentGatewayRecord | null> {
    const found = await this.deps.idempotency.find<GatewayResult>(
      scope,
      'WEB',
      idempotencyKey,
      requestHash,
    );
    if (found === null) return null;
    // Null when the idempotency row outlived its route, which a restore can produce:
    // falling through and doing the work beats reporting a stale success.
    return this.deps.repository.find(scope, found.result.provider as PaymentGatewayProvider);
  }

  private async remember(
    scope: TenantContext,
    idempotencyKey: string,
    requestHash: string,
    provider: PaymentGatewayProvider,
    tx: TransactionScope,
  ): Promise<void> {
    await rememberOnce(
      this.deps.idempotency,
      scope,
      'WEB',
      idempotencyKey,
      requestHash,
      { provider } satisfies GatewayResult,
      tx,
    );
  }

  private async record(
    scope: TenantContext,
    actor: ActorContext,
    tx: TransactionScope,
    entry: {
      readonly action: string;
      readonly entityId: string;
      readonly before: Record<string, unknown> | null;
      readonly after: Record<string, unknown>;
    },
  ): Promise<void> {
    await this.deps.audit.record(
      scope,
      actor,
      {
        action: entry.action,
        entityType: 'PaymentGateway',
        entityId: entry.entityId,
        before: entry.before,
        after: entry.after,
        result: 'SUCCESS',
      },
      tx,
    );
  }

  private mutationDeps() {
    return {
      uow: this.deps.uow,
      guard: this.deps.guard,
      audit: this.deps.audit,
      opsLog: this.deps.opsLog,
      sessions: this.deps.sessions,
      clock: this.deps.clock,
    };
  }

  /** `recordMutationDenial`, not a bare check — see `ProductService.authorize`. */
  private async authorize(
    scope: TenantContext,
    actor: ActorContext,
    denial: { action: string; entityType: string; entityId: string | null },
  ): Promise<void> {
    try {
      await this.deps.guard.check(scope, actor, PAYMENT_GATEWAY_EDIT_PERMISSION);
    } catch (error) {
      await recordMutationDenial(
        this.mutationDeps(),
        scope,
        actor,
        PAYMENT_GATEWAY_EDIT_PERMISSION,
        denial,
        error,
      );
      throw error;
    }
  }

  private async assertScopeActive(scope: TenantContext, tx: TransactionScope): Promise<void> {
    if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        'This installation has stopped accepting work.',
      );
    }
  }
}

/**
 * Every mutable field, so a before/after pair answers what an edit changed.
 *
 * The amounts are STRINGS here, because an audit payload is JSON and a `bigint` does not
 * survive it. `status` is in both views even though only `setStatus` changes it — an
 * audit row is read on its own, and one that omitted the field would leave a reader
 * unable to tell whether the route was even switched on at the time.
 */
function auditView(gateway: PaymentGatewayRecord): Record<string, unknown> {
  return {
    provider: gateway.provider,
    status: gateway.status,
    rolloutAudience: gateway.rolloutAudience ?? 'ALL',
    displayName: gateway.displayName,
    instructions: gateway.instructions,
    minAmountMinor: gateway.minAmountMinor.toString(),
    maxAmountMinor: gateway.maxAmountMinor.toString(),
    activateAfterPayments: gateway.activateAfterPayments,
    deactivateAfterPayments: gateway.deactivateAfterPayments,
    activateAfterAccountDays: gateway.activateAfterAccountDays,
    sortOrder: gateway.sortOrder,
    topupCashbackPercent: gateway.topupCashbackPercent,
    customerFeeBasisPoints: gateway.customerFeeBasisPoints,
    providerUnitRateMinor: gateway.providerUnitRateMinor?.toString() ?? null,
    allowServicePurchase: gateway.allowServicePurchase,
    allowWalletTopup: gateway.allowWalletTopup,
    requiresVerifiedPhone: gateway.requiresVerifiedPhone ?? false,
    tonpaysPaymentLink: gateway.tonpaysPaymentLink ?? DEFAULT_TONPAYS_PAYMENT_LINK,
    ...(gateway.provider === 'TONPAYS_V2'
      ? {
          tonpaysV2Mode: gateway.tonpaysV2Mode ?? DEFAULT_TONPAYS_V2_MODE,
          tonpaysV2Source: gateway.tonpaysV2Source ?? DEFAULT_TONPAYS_V2_SOURCE,
          tonpaysV2WebOrigin: gateway.tonpaysV2WebOrigin ?? null,
          tonpaysV2ReturnUrl: gateway.tonpaysV2ReturnUrl ?? null,
        }
      : {}),
  };
}

/**
 * Round 10 C1: a route's bridge for an audit row — the base URL (not a secret: an operator
 * typed it and the Web Admin shows it) and the allow-list, as stored.
 */
function endpointAuditView(gateway: PaymentGatewayRecord): Record<string, unknown> {
  return {
    provider: gateway.provider,
    status: gateway.status,
    endpointBaseUrl: gateway.endpointBaseUrl ?? null,
    webhookIpAllowlist: [...(gateway.webhookIpAllowlist ?? [])],
  };
}
