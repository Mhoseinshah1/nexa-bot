import {
  type ProductId,
  COMMERCE_ERROR_CODES,
  MAX_ORDER_QUANTITY,
  MAX_TRAFFIC_BYTES,
  ORDER_MACHINE,
  errors,
  COMMERCIAL_ORDER_PURPOSES,
  MAX_DEVICE_LIMIT,
  MAX_MONEY_AMOUNT_MINOR,
  extendedDeviceLimit,
  isAddonPurchasable,
  isNexaError,
  isPurchasable,
  nextState,
  serviceAddonIdSchema,
  serviceIdSchema,
  serviceLocationIdSchema,
  type ActorContext,
  type AuditWriter,
  type Clock,
  type IdGenerator,
  type IdempotencyNamespace,
  type IdempotencyStore,
  type Money,
  type OperationType,
  type OrderId,
  type PermissionKey,
  type SalesCurrencyCode,
  type ServiceAddonId,
  type ServiceLocationId,
  type TenantContext,
  type UnitOfWork,
  type UserId,
  customerActionVerdict,
  policyMaxDays,
  policyMaxDeviceLimit,
  policyMaxTrafficBytes,
  type PanelCustomerAction,
  type ResolvedPanelPolicy,
  type RenewalBrowseSelection,
} from '@nexa/contracts';
import {
  assertCustomerPolicyAllows,
  type PanelPolicyGate,
} from '../../../platform/panels/application/panel-policy.js';
import type { PermissionGuard } from '../../../platform/access/application/permission-guard.js';
import {
  recordMutationDenial,
  runAuthorizedMutation,
} from '../../../platform/access/application/authorized-mutation.js';
import { rememberOnce } from '../../../platform/idempotency/application/remember-once.js';
import { hashRequest } from '../../../platform/idempotency/infrastructure/drizzle-idempotency-store.js';
import type { SessionRepository } from '../../../platform/identity/application/ports.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import {
  quoteCustomAddon,
  type CustomAddonKind,
  type CustomAddonLine,
  type CustomAddonOffer,
  type CustomAddonPolicy,
  type CustomAddonQuantity,
} from './custom-addon-policy.js';
import type { FeatureFlagResolver } from '../../../control/features/application/feature-flags.service.js';
import type { SettingsResolver } from '../../../control/settings/application/settings-resolver.js';
import type { OperationalEventRecorder } from '@nexa/contracts';
import type { OutboxWriter } from '../../../platform/eventing/infrastructure/outbox-writer.js';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import type {
  CatalogueAudience,
  ProductCategoryRecord,
  ProductCategoryRepository,
  ProductRecord,
  ProductRepository,
  RenewalPlanFilters,
} from '../../catalog/application/ports.js';
import { catalogueScope } from '../../resellers/domain/entitlement.js';
import { resellerSavings, type ResellerSavings } from '../../resellers/domain/reseller-pricing.js';
import type {
  ServiceAddonRecord,
  ServiceAddonRepository,
} from '../../catalog/application/addon-ports.js';
import type {
  OrderRecord,
  OrderRepository,
  OrderTotalsRecord,
} from '../../orders/application/ports.js';
import {
  quoteAddon,
  quoteDeviceAddon,
  quoteLocationChange,
  quoteProduct,
} from '../../orders/application/order-pricing.js';
import type {
  LocationChangePolicy,
  LocationOffer,
} from '../../locations/application/location-change-policy.js';
import type { LocationChangeRepository } from '../../locations/application/ports.js';
import {
  tierPriceGateOf,
  type ResellerService,
} from '../../resellers/application/reseller.service.js';
import type {
  ListedPersonalDiscount,
  PricingService,
} from '../../pricing/application/pricing.service.js';
import type {
  OperationRepository,
  ServiceRecord,
  ServiceRepository,
} from '../../provisioning/application/ports.js';
import { OPERATION_LEGAL_FROM } from '../../provisioning/application/provision-executor.js';
import {
  addonDeliveryProblem,
  isIndependentAddon,
} from '../../provisioning/domain/service-addons.js';
import type {
  CommercialActionRecord,
  CommercialActionRepository,
  PricedRate,
  CommercialKind,
} from './ports.js';
import {
  assertWalletNotNegative,
  type WalletBalanceReader,
} from '../../wallet/application/negative-balance-gate.js';

/**
 * What a customer-triggered commercial command acts under.
 *
 * `maintenance.run`, exactly as ordering does. A customer is not an admin and holds no
 * permissions of their own; this is system work triggered by a customer, `SYSTEM_JOB`
 * holds that one key, and the check is still MADE, because `docs/conventions.md`
 * forbids exempting an actor type from the guard.
 */
export const COMMERCIAL_ACTION_PERMISSION: PermissionKey = 'maintenance.run';

/** The customer namespace, shared with ordering so one key means one command. */
const COMMERCIAL_NAMESPACE = 'TELEGRAM' as const;

/**
 * Whose idempotency namespace a draft or a confirmation is recorded in (Round 10, D1).
 *
 * A customer's own tap is `CUSTOMER_COMMERCIAL_AUTHORITY`, the default everywhere, so no
 * customer path changed. The automatic-renewal worker passes `AUTO_RENEW_COMMERCIAL_AUTHORITY`:
 * the same permission (`maintenance.run`, which a `SYSTEM_JOB` holds) in the `SCHEDULER`
 * namespace, so its keys and a customer's can never consume each other. Everything else —
 * the eligibility, the quote, the reseller entitlement, the re-checks at confirmation — is the
 * same code either way, which is the point: a second renewal path would be a second answer
 * to "what does this cost".
 */
export interface CommercialAuthority {
  readonly namespace: IdempotencyNamespace;
}

export const CUSTOMER_COMMERCIAL_AUTHORITY: CommercialAuthority = {
  namespace: COMMERCIAL_NAMESPACE,
};

export const AUTO_RENEW_COMMERCIAL_AUTHORITY: CommercialAuthority = {
  namespace: 'SCHEDULER',
};

/** How many add-ons of one kind a customer is offered at once. */
export const ADDON_OFFER_LIMIT = 10;

/** Page size for renewal categories and plans. */
export const RENEWAL_PLAN_LIMIT = 10;

/** Imported services require explicit plan consent for automatic renewal. */
export function renewsFromPanelPlans(service: Pick<ServiceRecord, 'source'>): boolean {
  return service.source === 'MIRZA';
}

function requiresExplicitRenewalPlan(service: ServiceRecord): boolean {
  return renewsFromPanelPlans(service) || service.isTrial || service.trialConversionOrderId != null;
}

/**
 * A custom service (Package D) is renewed and extended by nothing in this release.
 *
 * Renewal re-prices a PRODUCT and a custom service has none; an add-on on one would write
 * an order naming no product under a purpose that must name one. Refused with its own
 * code, before anything is quoted, so a stale button answers a sentence rather than a
 * product lookup of `null` (`OQ-PKG-D-01`).
 */
function assertExtendable(
  service: ServiceRecord,
): asserts service is ServiceRecord & { readonly productId: ProductId } {
  if (service.productId === null) {
    throw errors.conflict(
      COMMERCE_ERROR_CODES.CUSTOM_SERVICE_NOT_EXTENDABLE,
      'A custom service cannot be renewed or extended.',
    );
  }
}

export type { CommercialKind } from './ports.js';

/**
 * The panel-policy row each commercial kind is decided by (WP-A8).
 *
 * A `Record`, so a commercial kind added later without a decision here does not compile:
 * a purchase no policy can switch off would be the one customer action an operator
 * cannot stop on a panel.
 *
 * `CHANGE_LOCATION` (WP-A6) is decided by the `LOCATION_CHANGE` row (HF-A6A8), so the
 * same `assertPanelCanPerform` that asks the capability also refuses a move an operator
 * switched off on this panel — at the button, the choice screen, the tapped target, the
 * quote and its confirmation. The free move, which is no commercial order, asks the same
 * row in `LocationChangeService.requestFree`. With that, every commercial kind has a row,
 * and the type no longer admits a kind the policy cannot restrict.
 */
const COMMERCIAL_POLICY_ROWS: Readonly<Record<CommercialKind, readonly PanelCustomerAction[]>> = {
  RENEW: ['RENEW'],
  ADD_TRAFFIC: ['ADD_TRAFFIC'],
  ADD_TIME: ['ADD_TIME'],
  // W02: either switch off stops buying both.
  ADD_TRAFFIC_TIME: ['ADD_TRAFFIC', 'ADD_TIME'],
  ADD_DEVICES: ['EXTRA_DEVICES'],
  CHANGE_LOCATION: ['LOCATION_CHANGE'],
};

/** The policy's verdict for one kind. */
function commercialPolicyAllows(resolved: ResolvedPanelPolicy, kind: CommercialKind): boolean {
  return COMMERCIAL_POLICY_ROWS[kind].every((row) => customerActionVerdict(resolved, row).allowed);
}

/**
 * Whether one package fits the panel's per-purchase cap (WP-A8). A cap only ever
 * removes packages from what is offered; it never makes one purchasable.
 */
function withinPanelCap(
  resolved: ResolvedPanelPolicy,
  amount: { readonly trafficBytes: bigint | null; readonly durationDays: number | null },
): boolean {
  const maxBytes = policyMaxTrafficBytes(resolved);
  if (maxBytes !== null && (amount.trafficBytes ?? 0n) > maxBytes) return false;
  const maxDays = policyMaxDays(resolved);
  if (maxDays !== null && (amount.durationDays ?? 0) > maxDays) return false;
  return true;
}

/**
 * What a customer may buy for one service, right now, server-derived.
 *
 * Never a price a client sent, and never a price computed from a callback: the service
 * is read by id from the row the customer owns, the product or add-on is read from the
 * catalogue, and the amount comes out of `quoteProduct` with its mandatory trace.
 */
/**
 * R11 A9: an offered line with the personal discount its quote would carry — set only when
 * the customer's personal discount wins that line's quote (`PricingService.
 * personalListPrices`), and then `personalDiscount.price` is the total the quote charges.
 * `price` stays what the offer showed before (the list price, or a reseller's offered
 * price): the surface strikes it through beside the discounted one.
 */
export type Listed<T> = T & {
  readonly personalDiscount: ListedPersonalDiscount | null;
  readonly resellerSavings?: ResellerSavings | undefined;
};

export interface CommercialOffer {
  readonly kind: CommercialKind;
  /**
   * The current sellable plans on the service's panel for this renewal offer.
   */
  readonly plans?: readonly Listed<ProductRecord>[];
  readonly renewalBrowse?: RenewalBrowseSelection & {
    readonly categories: readonly Pick<ProductCategoryRecord, 'id' | 'name' | 'emoji'>[];
    readonly hasMore: boolean;
  };
  /** The quantities on offer, when this is a quantity purchase. */
  readonly addons: readonly Listed<ServiceAddonRecord>[];
  /** WP-A5: the extra-users offer, when this is one; null for every other kind. */
  readonly devices: DeviceOffer | null;
  /**
   * WP-A6: where the service is and where it may be moved, when this is a location
   * change; null for every other kind. Free targets are in it too — they are requested
   * through `LocationChangeService`, not bought, but the customer chooses from one list.
   */
  readonly locations?: LocationOffer | null;
  /** W01, W02: the amounts the customer may name, with the price of one; absent when none. */
  readonly custom?: CustomAddonOffer | null;
}

/**
 * What a service may be sold in extra users / devices, right now (WP-A5).
 *
 * All of it server-derived: the limit from the service's own record, the rate from the one
 * add-on that applies to it, and `remaining` from the rate's maximum less what the service
 * has been sold — live orders, and delivered ones even if refunded; never a counter —
 * and never past `MAX_DEVICE_LIMIT`.
 */
export interface DeviceOffer {
  readonly addon: ServiceAddonRecord & { readonly price: Money };
  readonly currentLimit: number;
  readonly remaining: number;
}

export interface CommercialActionServiceDeps {
  /** The derived balance, for the negative-wallet gate at confirmation. */
  readonly wallet: WalletBalanceReader;
  readonly services: ServiceRepository;
  readonly operations: Pick<OperationRepository, 'terminationUndecided'>;
  readonly products: ProductRepository;
  readonly categories: ProductCategoryRepository;
  readonly addons: ServiceAddonRepository;
  /** W01, W02: the one evaluator of customer-named amounts. */
  readonly customAddons: Pick<CustomAddonPolicy, 'offer' | 'choose' | 'assertStillOffered'>;
  readonly orders: OrderRepository;
  readonly actions: CommercialActionRepository;
  /** Asks whether THIS service's panel can perform the operation. Never a projection. */
  readonly panels: {
    operability(
      scope: TenantContext,
      panelId: string,
      type: OperationType,
      tx?: unknown,
    ): Promise<{ readonly ok: boolean; readonly reason?: string }>;
  };
  /**
   * The panel's operator policy (WP-A8), asked AFTER `panels.operability` and only ever
   * to refuse: a customer action switched off on this panel, or a package past its cap.
   */
  readonly panelPolicy: PanelPolicyGate;
  readonly guard: PermissionGuard;
  readonly uow: UnitOfWork<TransactionScope>;
  readonly audit: AuditWriter;
  readonly opsLog: OperationalEventRecorder;
  readonly sessions: SessionRepository;
  readonly idempotency: IdempotencyStore;
  readonly scopeActivity: ScopeActivityReader;
  readonly outbox: OutboxWriter;
  readonly settings: SettingsResolver;
  /** R11 B4: `location_remaining_display`, the switch for the remaining-changes line. */
  readonly features: Pick<FeatureFlagResolver, 'isEnabled'>;
  /**
   * The pricing engine's door (WP8 P7): automatic rules and the cashback promise apply
   * to renewals and add-ons at draft time, and confirmation redeems them. Codes do not
   * reach this service — the commercial evidence row is written with the draft.
   */
  readonly pricing: Pick<
    PricingService,
    'price' | 'redeem' | 'personalListPrices' | 'quoteListPrices'
  >;
  /** A buyer's reseller standing and entitlements (`docs/wp9-reseller-audit.md` R5, R6). */
  readonly resellers: Pick<
    ResellerService,
    'standing' | 'assertEntitled' | 'entitles' | 'offeredPrices'
  >;
  /**
   * WP-A6: the one evaluator of what a service may be moved to — its current location,
   * the configured targets, the cooldown and the rolling limit — and the frozen change
   * request a paid move writes beside its order.
   */
  readonly locations: Pick<LocationChangePolicy, 'offer' | 'decide' | 'remainingChanges'>;
  readonly locationChanges: Pick<LocationChangeRepository, 'create' | 'findByOrderId'>;
  readonly clock: Clock;
  readonly ids: IdGenerator;
}

/**
 * Buying something for a service that already exists.
 *
 * ## What this owns, and what it deliberately does not
 *
 * It owns eligibility, the server-derived quote, and the ORDER that carries it — and
 * nothing after that. Payment is `PaymentService`, unchanged: a commercial order is an
 * ordinary `AWAITING_PAYMENT` order, so wallet settlement and manual transfer work on
 * it without knowing it is one. Creating a second payment path for renewals is the
 * thing this phase most had to avoid.
 *
 * It is a separate service from `OrderService` rather than a branch inside it, and the
 * reason is `confirm`. An order's confirmation re-checks that what it is selling is
 * still sellable, and for a quantity purchase the thing being sold is the ADD-ON, not
 * the product the order names for navigation. Branching inside `OrderService` would
 * have given it two more dependencies for one conditional, and the two commands
 * genuinely confirm different things.
 *
 * ## Nothing a client sends names a price, a quantity or a duration
 *
 * The kind comes from which button was pressed. The service comes from an id the
 * customer owns, checked against the ROW rather than filtered in the query, so somebody
 * else's id is the same NOT_FOUND an id that does not exist gets. The amount and the
 * quantity come from the catalogue. `commerce.ts` says a callback carries an intent and
 * an identifier; this is the service that would otherwise be the exception.
 */
export class CommercialActionService {
  constructor(private readonly deps: CommercialActionServiceDeps) {}

  /**
   * What this customer may buy for this service, without committing to anything.
   *
   * A READ. It refuses for every reason the purchase would, so a surface never renders
   * a button whose tap is a refusal — and it refuses with the same codes, so the two
   * cannot drift into disagreeing about what is available.
   */
  async offer(
    scope: TenantContext,
    actor: ActorContext,
    customerId: UserId,
    serviceId: string,
    kind: CommercialKind,
    browse?: RenewalBrowseSelection,
  ): Promise<CommercialOffer> {
    await this.deps.guard.check(scope, actor, COMMERCIAL_ACTION_PERMISSION);
    const service = await this.ownedService(scope, customerId, serviceId);
    this.assertLifecycleAllows(kind, service);
    await this.assertPanelCanPerform(scope, service, kind);

    if (kind === 'RENEW') {
      if (browse !== undefined) return this.browsePanelRenewal(scope, service, browse);
      // The reseller auto-renew consent screen consumes a bounded list.
      const plans = await this.listedRenewals(
        scope,
        service,
        await this.panelRenewalPlans(scope, service),
      );
      return { kind, plans, addons: [], devices: null };
    }

    if (kind === 'ADD_DEVICES') {
      const devices = await this.deviceOffer(scope, service, null);
      if (devices === null) {
        throw errors.conflict(
          COMMERCE_ERROR_CODES.SERVICE_ACTION_UNAVAILABLE,
          'This service cannot be given more users right now.',
        );
      }
      return {
        kind,
        addons: [{ ...devices.addon, personalDiscount: null }],
        devices,
      };
    }

    if (kind === 'CHANGE_LOCATION') {
      const locations = await this.deps.locations.offer(scope, service);
      if (locations === null) {
        throw errors.conflict(
          COMMERCE_ERROR_CODES.SERVICE_ACTION_UNAVAILABLE,
          'This service cannot be moved right now.',
        );
      }
      // R11 B4: the remaining-changes figure rides on the offer, so the flag withholds it here
      // too (the bot's location screen and the mini app sheet read it from this offer).
      const shown = (await this.deps.features.isEnabled(scope, 'location_remaining_display'))
        ? locations
        : { ...locations, remaining: null };
      return { kind, addons: [], devices: null, locations: shown };
    }

    await this.assertResellerAddonEntitlement(scope, service, kind);
    const custom = await this.deps.customAddons.offer(scope, service, kind);
    const offerable =
      kind === 'ADD_TRAFFIC_TIME'
        ? []
        : await this.offerableAddons(scope, service, kind, ADDON_OFFER_LIMIT);
    if (offerable.length === 0 && custom === null) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.SERVICE_ACTION_UNAVAILABLE,
        'Nothing of that kind is offered.',
      );
    }
    return {
      kind,
      addons:
        kind === 'ADD_TRAFFIC_TIME' || offerable.length === 0
          ? []
          : await this.listedAddons(scope, service, kind, offerable),
      devices: null,
      custom,
    };
  }

  /**
   * Which of the three a customer could actually buy for this service, right now.
   *
   * The read a surface uses to decide which buttons to draw, and it applies EVERY
   * condition the purchase would: the service's state, the panel's declared capability,
   * and whether there is anything configured to sell. A button drawn without the third
   * is a button whose tap is a refusal, which is the legacy defect this codebase keeps
   * naming — a product that offers what it cannot honour.
   *
   * Not drawing a button is still never the control. `draft` re-checks all three when
   * the tap arrives, and `planCommercialAction` checks the state again when the money
   * moves, so a customer scrolling back to an older message is refused rather than sold
   * something.
   */
  async availableFor(
    scope: TenantContext,
    actor: ActorContext,
    service: ServiceRecord,
  ): Promise<readonly CommercialKind[]> {
    await this.deps.guard.check(scope, actor, COMMERCIAL_ACTION_PERMISSION);
    const available: CommercialKind[] = [];
    // A custom service has nothing to renew from and no add-on path (Package D §9).
    if (service.productId === null && !requiresExplicitRenewalPlan(service)) return available;
    // WP-A8: the panel's policy, read once for every kind below.
    const policy = await this.deps.panelPolicy.forPanel(scope, service.panelId);
    for (const kind of COMMERCIAL_ORDER_PURPOSES as readonly CommercialKind[]) {
      if (!OPERATION_LEGAL_FROM[kind].includes(service.state)) continue;
      if (
        (service.isTrial || service.productId === null) &&
        kind !== 'RENEW' &&
        !isIndependentAddon(kind)
      )
        continue;
      if (service.isTrial && service.missingOnPanelAt != null) continue;
      if (isIndependentAddon(kind) && addonDeliveryProblem(service, kind) !== null) continue;
      const operable = await this.deps.panels.operability(scope, service.panelId, kind);
      if (!operable.ok) continue;
      if (!commercialPolicyAllows(policy, kind)) continue;
      if (kind === 'RENEW') {
        // Imported and converted services keep the existing empty-catalogue screen.
        if (!service.isTrial && requiresExplicitRenewalPlan(service)) {
          available.push(kind);
        } else {
          const offer = await this.browsePanelRenewal(scope, service, {
            categoryId: null,
            page: 0,
          });
          if (offer.renewalBrowse?.categories.length) available.push(kind);
        }
        continue;
      }
      /*
       * WP-A5: extra users are offered only with a recorded limit to raise, a rate that
       * applies to this service, and room left under its maximum — the same conditions
       * `draft` and `confirm` re-decide.
       */
      if (kind === 'ADD_DEVICES') {
        if ((await this.deviceOffer(scope, service, null)) !== null) available.push(kind);
        continue;
      }
      /*
       * WP-A6: a move is offered only with a known current location and at least one
       * enabled, priced target other than it — `LocationChangePolicy.offer`, the same
       * evaluator every write re-asks.
       */
      if (kind === 'CHANGE_LOCATION') {
        if ((await this.deps.locations.offer(scope, service)) !== null) available.push(kind);
        continue;
      }
      // The same helper `offer` lists through, so the button is drawn exactly when its
      // tap has something to show.
      if ((await this.deps.customAddons.offer(scope, service, kind)) === null) {
        if (kind === 'ADD_TRAFFIC_TIME') continue;
        const addons = await this.offerableAddons(
          scope,
          service,
          kind,
          service.isTrial ? ADDON_OFFER_LIMIT : 1,
        );
        if (
          addons.length === 0 ||
          (service.isTrial && (await this.listedAddons(scope, service, kind, addons)).length === 0)
        )
          continue;
      }
      try {
        await this.assertResellerAddonEntitlement(scope, service, kind);
        available.push(kind);
      } catch (error: unknown) {
        if (!isNexaError(error) || error.code !== COMMERCE_ERROR_CODES.RESELLER_NOT_ENTITLED) {
          throw error;
        }
      }
    }
    return available;
  }

  /**
   * R11 B4: the location changes this service has left, «۲ از ۳» — or null when the surface
   * says nothing: a custom service, a state no move is legal from, a panel that cannot move
   * accounts, a panel policy that switched `LOCATION_CHANGE` off, no enabled priced target, or
   * no limit set — and always while the `location_remaining_display` flag is off (default).
   *
   * The same first three gates `availableFor` applies to `CHANGE_LOCATION` (state, the panel's
   * capability, the policy row), so "enabled" means one thing; the count itself is
   * `LocationChangePolicy.remainingChanges`, the evaluator's own figure. A read: it stays
   * answerable at zero remaining, where `availableFor` has already withdrawn the button.
   */
  async locationChangesLeft(
    scope: TenantContext,
    actor: ActorContext,
    service: ServiceRecord,
  ): Promise<{ readonly remaining: number; readonly max: number } | null> {
    await this.deps.guard.check(scope, actor, COMMERCIAL_ACTION_PERMISSION);
    // The switch is OFF by default: with it off nothing below is read and no surface shows a line.
    if (!(await this.deps.features.isEnabled(scope, 'location_remaining_display'))) return null;
    if (service.productId === null) return null;
    if (!OPERATION_LEGAL_FROM.CHANGE_LOCATION.includes(service.state)) return null;
    const operable = await this.deps.panels.operability(scope, service.panelId, 'CHANGE_LOCATION');
    if (!operable.ok) return null;
    const policy = await this.deps.panelPolicy.forPanel(scope, service.panelId);
    if (!commercialPolicyAllows(policy, 'CHANGE_LOCATION')) return null;
    return this.deps.locations.remainingChanges(scope, service);
  }

  /**
   * Quotes the action and writes the DRAFT order and its invoice line.
   *
   * Both rows in ONE transaction, and that is the exactly-once rule for a commercial
   * purchase: `service_commercial_actions_order_key` is unique on the order, so a
   * replayed command or a second replica loses on it rather than buying the customer a
   * second renewal.
   *
   * The quote is taken HERE, at draft time, and frozen onto the order. The customer
   * answers the summary they were shown; re-quoting at confirmation would charge a
   * number they never saw, which is exactly what `OrderService.confirm` refuses to do
   * for a product.
   */
  async draft(
    scope: TenantContext,
    actor: ActorContext,
    customerId: UserId,
    input: {
      readonly serviceId: string;
      readonly kind: CommercialKind;
      /** Required for a quantity purchase, refused for a renewal. */
      readonly addonId?: string;
      /**
       * WP-A5, `ADD_DEVICES` only: how many extra users the customer chose. Bounded on the
       * server by the rate's maximum and what the service was already sold; never a price.
       */
      readonly quantity?: number;
      /** W01, W02: the amounts the customer named, instead of a package. Never a price. */
      readonly custom?: CustomAddonQuantity;
      /**
       * WP-A6, `CHANGE_LOCATION` only: the configured target the customer tapped. Its
       * price, key and name come off the row, re-decided here; never off the callback.
       */
      readonly locationId?: string;
      /**
       * The panel plan selected for renewal. Interactive requests must name one.
       * Internal current-plan callers omit the field.
       */
      readonly productId?: string | null;
      readonly idempotencyKey: string;
    },
    authority: CommercialAuthority = CUSTOMER_COMMERCIAL_AUTHORITY,
  ): Promise<{ readonly order: OrderRecord; readonly action: CommercialActionRecord }> {
    const serviceId = this.serviceId(input.serviceId);
    const planId = input.kind === 'RENEW' ? (input.productId ?? null) : null;
    const addonId = input.addonId === undefined ? null : this.addonId(input.addonId);
    const quantity = input.quantity ?? null;
    const locationId = input.locationId === undefined ? null : this.locationId(input.locationId);
    const requestHash = hashRequest({
      customerId,
      serviceId,
      kind: input.kind,
      addonId,
      // Only an extra-users purchase names one, so every other kind hashes as before.
      ...(input.kind === 'ADD_DEVICES' ? { quantity } : {}),
      // And only a location change names a location.
      ...(input.kind === 'CHANGE_LOCATION' ? { locationId } : {}),
      // Explicit renewals name the selected plan.
      ...(planId === null ? {} : { productId: planId }),
      ...(input.custom === undefined ? {} : { custom: input.custom }),
    });
    const denial = {
      action: `service.${input.kind.toLowerCase()}_draft`,
      entityType: 'Service',
      entityId: serviceId,
    };

    /*
     * Authorized BEFORE the replay lookup.
     *
     * `runAuthorizedMutation` re-checks inside the committing transaction, which is the
     * rule — but a replay returns an ORDER and never reaches it. The shape every service
     * here uses since the Codex review of 4B found the one that did not.
     */
    await this.authorize(scope, actor, denial);
    if (input.kind === 'RENEW' && input.productId === null) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.SERVICE_ACTION_UNAVAILABLE,
        'Choose a plan to renew this service.',
      );
    }

    const replay = await this.deps.idempotency.find<{ orderId: string }>(
      scope,
      authority.namespace,
      input.idempotencyKey,
      requestHash,
    );
    if (replay !== null) {
      const existing = await this.deps.orders.findById(scope, replay.result.orderId as OrderId);
      const action = await this.deps.actions.findByOrderId(scope, replay.result.orderId as OrderId);
      if (existing !== null && action !== null) return { order: existing, action };
      // The idempotency row outlived its order, which a restore can produce. Falling
      // through quotes again rather than reporting a stale success for rows that are gone.
    }

    const now = this.deps.clock.now();
    const orderId = this.deps.ids.uuid() as OrderId;

    return runAuthorizedMutation(
      this.deps2(),
      scope,
      actor,
      COMMERCIAL_ACTION_PERMISSION,
      denial,
      async (tx) => {
        await this.assertScopeActive(scope, tx);

        /*
         * Everything authoritative is read INSIDE the transaction.
         *
         * A service terminated, a product withdrawn or an add-on deactivated between
         * the customer opening the screen and tapping the button must refuse here
         * rather than be sold. The surface's own check is a courtesy; this is the one
         * that counts.
         */
        if (input.kind === 'RENEW' || isIndependentAddon(input.kind)) {
          // A draft and the auto-delete planner use the same lifecycle lock. Once the
          // draft exists, the planner sees it in its final blocker check.
          await this.deps.services.lockLifecycle(scope, serviceId, tx);
        }
        const service = await this.ownedService(scope, customerId, serviceId, tx);
        this.assertLifecycleAllows(input.kind, service);
        if (
          (service.isTrial || isIndependentAddon(input.kind)) &&
          (await this.deps.operations.terminationUndecided(scope, service.id, tx))
        ) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.SERVICE_ACTION_NOT_ALLOWED,
            'This service is being deleted.',
            { reason: 'TERMINATION_PENDING' },
          );
        }
        await this.assertPanelCanPerform(scope, service, input.kind, tx);

        const priced =
          input.kind === 'RENEW'
            ? await this.quoteRenewal(
                scope,
                service,
                planId,
                now,
                tx,
                authority.namespace !== 'SCHEDULER',
              )
            : input.kind === 'ADD_DEVICES'
              ? await this.quoteDevices(scope, service, addonId, quantity, now, tx)
              : input.kind === 'CHANGE_LOCATION'
                ? await this.quoteLocation(scope, service, locationId, now, tx)
                : input.kind === 'ADD_TRAFFIC_TIME' || input.custom !== undefined
                  ? await this.quoteCustom(
                      scope,
                      service,
                      input.kind,
                      addonId,
                      input.custom ?? {},
                      now,
                      tx,
                    )
                  : await this.quoteAddon(scope, service, input.kind, addonId, now, tx);

        this.assertPaidTrialQuote(service, priced.totals.total);

        /*
         * A reseller's tier must grant the action (`docs/wp9-reseller-audit.md` R5, R6):
         * refused here, before the order exists. Confirmation decides again through
         * `pricing.redeem`, from the grants in force then.
         */
        const standing = await this.deps.resellers.standing(scope, customerId, tx);
        if (standing !== null) {
          await this.deps.resellers.assertEntitled(
            scope,
            standing,
            // The product the line names: the renewed plan (an imported service's chosen one,
            // or the service's own), and for an add-on the service's product it copies.
            {
              operation: input.kind,
              productId: priced.productId ?? service.productId,
              panelId: service.panelId,
              ...(isIndependentAddon(input.kind) && service.source === 'MIRZA'
                ? { targetServiceId: service.id }
                : {}),
            },
            tx,
          );
        }

        const expiresAt = new Date(now.getTime() + (await this.expiryMinutes(scope, tx)) * 60_000);

        const order = await this.deps.orders.create(
          scope,
          {
            id: orderId,
            customerId,
            // Round 9, C5: the surface that asked («منبع: مینی‌اپ» in the ops log).
            sourceSurface: actor.surface,
            purpose: input.kind,
            line: priced.line,
            totals: priced.totals,
            expiresAt,
            now,
          },
          tx,
        );

        const created = await this.deps.actions.create(
          scope,
          {
            id: this.deps.ids.uuid(),
            customerId,
            serviceId,
            orderId: order.id,
            kind: input.kind,
            productId: priced.productId,
            addonId: priced.addonId,
            purchasedTrafficBytes: priced.purchasedTrafficBytes,
            purchasedDurationDays: priced.purchasedDurationDays,
            purchasedDeviceCount: priced.purchasedDeviceCount,
            addonVersion: priced.addonVersion,
            locationId: priced.location?.target.id ?? null,
            trafficRate: priced.trafficRate ?? null,
            timeRate: priced.timeRate ?? null,
            amount: priced.totals.total,
            now,
          },
          tx,
        );
        const action = created ?? (await this.deps.actions.findByOrderId(scope, order.id, tx));
        if (action === null) {
          throw new Error(
            `order ${order.id} was created with no commercial action; the unique index is missing`,
          );
        }

        /*
         * WP-A6: the move's snapshot, beside its order in the same transaction — where the
         * service was, where it is going, which configured location and VERSION priced it,
         * and the list price. The operation's target is read from THIS row at settlement,
         * never from today's configuration.
         */
        if (priced.location !== null && created !== null) {
          await this.deps.locationChanges.create(
            scope,
            {
              id: this.deps.ids.uuid(),
              serviceId,
              customerId,
              locationId: priced.location.target.id,
              locationVersion: priced.location.target.version,
              fromLocationKey: priced.location.current.key,
              fromLocationLabel: priced.location.current.label,
              toLocationKey: priced.location.target.locationKey,
              toLocationLabel: priced.location.target.label,
              price: priced.location.target.price,
              // Frozen with the quote: confirmation decides the window against THESE.
              limits: priced.location.target.limits,
              orderId: order.id,
              operationId: null,
              now,
            },
            tx,
          );
        }

        await this.deps.audit.record(
          scope,
          actor,
          {
            action: denial.action,
            entityType: 'Service',
            entityId: serviceId,
            before: {
              state: service.state,
              expiresAt: service.expiresAt?.toISOString() ?? null,
              trafficLimitBytes: service.trafficLimitBytes.toString(),
            },
            after: {
              requestedBy: customerId,
              orderId: order.id,
              kind: input.kind,
              productId: priced.productId,
              addonId: priced.addonId,
              purchasedTrafficBytes: priced.purchasedTrafficBytes.toString(),
              purchasedDurationDays: priced.purchasedDurationDays,
              purchasedDeviceCount: priced.purchasedDeviceCount,
              addonVersion: priced.addonVersion,
              ...rateAudit('traffic', priced.trafficRate),
              ...rateAudit('time', priced.timeRate),
              targetDeviceLimit: priced.line.specification.deviceLimit,
              ...(priced.location === null
                ? {}
                : {
                    locationId: priced.location.target.id,
                    locationVersion: priced.location.target.version,
                    fromLocationKey: priced.location.current.key,
                    toLocationKey: priced.location.target.locationKey,
                    listPriceMinor: priced.location.target.price.amountMinor.toString(),
                  }),
              amountMinor: priced.totals.total.amountMinor.toString(),
              currency: priced.totals.currency,
            },
            result: 'SUCCESS',
          },
          tx,
        );

        await rememberOnce(
          this.deps.idempotency,
          scope,
          authority.namespace,
          input.idempotencyKey,
          requestHash,
          { orderId: order.id },
          tx,
        );
        return { order, action };
      },
    );
  }

  /**
   * DRAFT → AWAITING_PAYMENT for a commercial order.
   *
   * The same edge `OrderService.confirm` takes and the same re-check discipline, over a
   * different subject: what is re-validated is the SERVICE's eligibility and the
   * availability of what was quoted, not the product's orderability. The PRICE is not
   * re-quoted, for the reason ordering states: the summary the customer is answering is
   * the offer.
   */
  async confirm(
    scope: TenantContext,
    actor: ActorContext,
    customerId: UserId,
    input: { readonly orderId: string; readonly idempotencyKey: string },
    authority: CommercialAuthority = CUSTOMER_COMMERCIAL_AUTHORITY,
  ): Promise<OrderRecord> {
    const orderId = this.orderId(input.orderId);
    const requestHash = hashRequest({ customerId, orderId });
    const denial = {
      action: 'service.action_confirm',
      entityType: 'Order',
      entityId: orderId,
    };
    await this.authorize(scope, actor, denial);

    const replay = await this.deps.idempotency.find<{ orderId: string }>(
      scope,
      authority.namespace,
      input.idempotencyKey,
      requestHash,
    );
    if (replay !== null) {
      const existing = await this.deps.orders.findById(scope, orderId);
      if (existing !== null) return existing;
    }

    const now = this.deps.clock.now();

    return runAuthorizedMutation(
      this.deps2(),
      scope,
      actor,
      COMMERCIAL_ACTION_PERMISSION,
      denial,
      async (tx) => {
        await this.assertScopeActive(scope, tx);

        const before = await this.deps.orders.findById(scope, orderId, tx);
        /*
         * Another customer's order is UNKNOWN rather than FORBIDDEN, the rule ordering
         * states: a distinct refusal answers "does order X exist" for anybody guessing.
         */
        if (before === null || before.customerId !== customerId) {
          throw errors.notFound(COMMERCE_ERROR_CODES.ORDER_NOT_FOUND, 'Unknown order.');
        }
        if (before.purpose === 'NEW_SERVICE' || before.purpose === 'CUSTOM_SERVICE') {
          /*
           * A purchase reaching this command.
           *
           * Refused rather than handled: `OrderService.confirm` re-checks the PRODUCT,
           * or a custom order's terms (Package D), and this one does not, so confirming
           * one here would skip the check that stops a withdrawn sale being made.
           */
          throw errors.conflict(
            COMMERCE_ERROR_CODES.ORDER_STATE_INVALID,
            'That order is not a service action.',
          );
        }

        const action = await this.deps.actions.findByOrderId(scope, orderId, tx);
        if (action === null) {
          throw errors.notFound(COMMERCE_ERROR_CODES.ORDER_NOT_FOUND, 'Unknown order.');
        }

        /*
         * Already confirmed is a SUCCESS, and it is not this call's success.
         *
         * A customer who taps twice, or a callback Telegram redelivers, must not be told
         * their order is broken — the end state they asked for holds. The audit row
         * below records `changed` so the log still tells the two apart.
         */
        if (before.state !== 'DRAFT') {
          if (before.state !== 'AWAITING_PAYMENT') {
            throw errors.conflict(
              COMMERCE_ERROR_CODES.ORDER_STATE_INVALID,
              'That order can no longer be confirmed.',
              { state: before.state },
            );
          }
          return before;
        }

        if (before.expiresAt !== null && now.getTime() >= before.expiresAt.getTime()) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.ORDER_EXPIRED,
            'This order was held for too long and must be started again.',
          );
        }
        await assertWalletNotNegative(
          this.deps.wallet,
          scope,
          customerId,
          before.totals.currency,
          tx,
        );

        /*
         * The SERVICE is re-checked, and so is what was quoted.
         *
         * A service terminated since the draft cannot be renewed; an add-on withdrawn
         * since cannot be sold. Neither re-quotes: the amount on the order is what the
         * customer was shown.
         */
        const service = await this.ownedService(scope, customerId, action.serviceId, tx);
        this.assertLifecycleAllows(action.kind, service);
        this.assertPaidTrialQuote(service, before.totals.total);
        if (isIndependentAddon(action.kind)) {
          this.assertAddonDelivery(service, action.kind, action.purchasedTrafficBytes);
        }
        await this.assertPanelCanPerform(scope, service, action.kind, tx);
        await this.assertStillOffered(scope, action, tx);
        if (isIndependentAddon(action.kind) && (action.trafficRate ?? action.timeRate) !== null) {
          await this.deps.customAddons.assertStillOffered(
            scope,
            service,
            {
              kind: action.kind,
              trafficRateId: action.trafficRate?.id ?? null,
              timeRateId: action.timeRate?.id ?? null,
              purchasedTrafficBytes: action.purchasedTrafficBytes,
              purchasedDurationDays: action.purchasedDurationDays,
            },
            tx,
          );
        }
        if (
          action.kind === 'RENEW' &&
          (before.line.category !== null || requiresExplicitRenewalPlan(service))
        ) {
          await this.assertStillPanelPlan(scope, service, action, tx);
        }
        await this.assertWithinPanelCap(scope, service, action, tx);
        if (action.kind === 'ADD_DEVICES') await this.assertDevicesStillFit(scope, action, tx);
        if (action.kind === 'CHANGE_LOCATION') {
          await this.assertLocationStillFits(scope, action, now, tx);
        }

        // What the quote spent, redeemed under the rules' locks, before the transition
        // (WP8 P6) — the same call `OrderService.confirm` makes, for the same reasons.
        await this.deps.pricing.redeem(
          scope,
          actor,
          before,
          now,
          tx,
          service.source === 'MIRZA' ? service.id : undefined,
          action.addonId ?? undefined,
        );

        const to = nextState(ORDER_MACHINE, 'DRAFT', 'CONFIRM');
        if (to === null) throw new Error('ORDER_MACHINE no longer allows CONFIRM from DRAFT.');

        const changed = await this.deps.orders.transition(
          scope,
          orderId,
          'DRAFT',
          to,
          { confirmedAt: now },
          now,
          tx,
        );
        const after = await this.deps.orders.findById(scope, orderId, tx);
        if (after === null) {
          throw errors.notFound(COMMERCE_ERROR_CODES.ORDER_NOT_FOUND, 'Unknown order.');
        }

        await this.deps.audit.record(
          scope,
          actor,
          {
            action: denial.action,
            entityType: 'Order',
            entityId: orderId,
            before: { state: before.state },
            after: { state: after.state, changed, kind: action.kind, serviceId: action.serviceId },
            result: 'SUCCESS',
          },
          tx,
        );

        /*
         * The event follows the ROW CHANGING, exactly as ordering has it: `changed` is
         * false when another confirmation committed first, and emitting anyway would put
         * two `OrderConfirmed` events on one order.
         */
        if (changed) {
          await this.deps.outbox.write(tx, actor, {
            eventType: 'OrderConfirmed',
            aggregateType: 'Order',
            aggregateId: after.id,
            payload: {
              customerId: after.customerId,
              productId: after.line.productId,
              totalMinor: after.totals.total.amountMinor.toString(),
              currency: after.totals.currency,
            },
          });
        }

        await rememberOnce(
          this.deps.idempotency,
          scope,
          authority.namespace,
          input.idempotencyKey,
          requestHash,
          { orderId: after.id },
          tx,
        );
        return after;
      },
    );
  }

  /** Read the renewal price for a named plan or existing current-plan consent. */
  async renewalQuote(
    scope: TenantContext,
    actor: ActorContext,
    customerId: UserId,
    serviceId: string,
    planId: string | null = null,
  ): Promise<{ readonly total: Money; readonly productId: ProductId }> {
    await this.deps.guard.check(scope, actor, COMMERCIAL_ACTION_PERMISSION);
    const now = this.deps.clock.now();
    return this.deps.uow.run(scope, async (tx) => {
      const service = await this.ownedService(scope, customerId, serviceId, tx);
      if (requiresExplicitRenewalPlan(service) && planId === null) {
        throw errors.conflict(
          COMMERCE_ERROR_CODES.SERVICE_ACTION_UNAVAILABLE,
          'This service renews from a plan the customer chooses.',
        );
      }
      this.assertLifecycleAllows('RENEW', service);
      await this.assertPanelCanPerform(scope, service, 'RENEW', tx);
      const priced = await this.quoteRenewal(scope, service, planId, now, tx);
      const standing = await this.deps.resellers.standing(scope, customerId, tx);
      if (standing !== null) {
        await this.deps.resellers.assertEntitled(
          scope,
          standing,
          {
            operation: 'RENEW',
            productId: priced.productId ?? service.productId,
            panelId: service.panelId,
          },
          tx,
        );
      }
      this.assertPaidTrialQuote(service, priced.totals.total);
      if (priced.productId === null) throw new Error('Renewal has no paid plan.');
      return { total: priced.totals.total, productId: priced.productId };
    });
  }

  /**
   * One location a customer tapped, decided for them without committing to anything
   * (WP-A6): where the service is, the target, and so whether it is free — or the refusal
   * the move would get (not offered, already there, cooldown, limit, the panel cannot).
   *
   * A READ, which is what lets the surface show a free move's confirmation only when the
   * confirmation would pass, and route a priced one into the ordinary quote. Nothing it
   * says is trusted: the free request and the quote each decide again in their own
   * transaction.
   */
  async locationTarget(
    scope: TenantContext,
    actor: ActorContext,
    customerId: UserId,
    serviceId: string,
    locationId: string,
  ): Promise<Awaited<ReturnType<LocationChangePolicy['decide']>>> {
    await this.deps.guard.check(scope, actor, COMMERCIAL_ACTION_PERMISSION);
    const service = await this.ownedService(scope, customerId, serviceId);
    assertExtendable(service);
    this.assertLifecycleAllows('CHANGE_LOCATION', service);
    await this.assertPanelCanPerform(scope, service, 'CHANGE_LOCATION');
    return this.deps.locations.decide(
      scope,
      service,
      this.locationId(locationId),
      this.deps.clock.now(),
      null,
    );
  }

  /**
   * A paid location change's frozen from / to, for its pre-invoice (WP-A6). The order's
   * owner only: another customer's order answers null, as an order with no change does.
   */
  async locationChangeFor(
    scope: TenantContext,
    actor: ActorContext,
    customerId: UserId,
    orderId: OrderId,
  ): Promise<{ readonly fromLocation: string; readonly toLocation: string } | null> {
    await this.deps.guard.check(scope, actor, COMMERCIAL_ACTION_PERMISSION);
    const change = await this.deps.locationChanges.findByOrderId(scope, orderId);
    if (change === null || change.customerId !== customerId) return null;
    return { fromLocation: change.fromLocationLabel, toLocation: change.toLocationLabel };
  }

  /** This service's commercial history, newest first. A read the owner may take. */
  async historyFor(
    scope: TenantContext,
    actor: ActorContext,
    customerId: UserId,
    serviceId: string,
    limit: number,
  ): Promise<readonly CommercialActionRecord[]> {
    await this.deps.guard.check(scope, actor, COMMERCIAL_ACTION_PERMISSION);
    const service = await this.ownedService(scope, customerId, serviceId);
    return this.deps.actions.listForService(scope, service.id, Math.min(Math.max(limit, 1), 50));
  }

  /* ---------------------------------------------------------------- pricing */

  /**
   * A renewal is quoted from the SERVICE's own product, at its current list price.
   *
   * Which is what the legacy system does — `TBR-008`: the renewal entry point offers
   * the current plan at the identical price. It is a NEW quote and not a copy of the
   * original order's, because a renewal buys today's plan at today's price; the
   * original order's snapshot stays untouched and still says what was bought then.
   *
   * A product that is gone, withdrawn, unpriced, or priced in a currency the tenant does
   * not sell in makes the action UNAVAILABLE. `OQ-4F-03` records that this diverges
   * from `SBR-011`, which says withdrawal must not stop renewals — deliberately, because
   * continuing to sell against a withdrawn row means charging a price no operator can
   * see, and a renewal price that survives withdrawal needs a place to live that this
   * schema does not have.
   */
  private async quoteRenewal(
    scope: TenantContext,
    service: ServiceRecord,
    planId: string | null,
    now: Date,
    tx: TransactionScope,
    snapshotCategory = false,
  ): Promise<PricedAction> {
    const fromCatalogue = requiresExplicitRenewalPlan(service) || planId !== null;
    const product = fromCatalogue
      ? await this.chosenPanelPlan(scope, service, planId, tx)
      : await this.renewableProduct(scope, service, tx);
    const price = product.price;
    if (price === null) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.SERVICE_ACTION_UNAVAILABLE,
        'This service cannot be renewed right now.',
      );
    }

    /*
     * A renewal must be shape-compatible with the service it renews.
     *
     * A time-limited service renewed from a product with no duration, or the reverse,
     * is a change of what the customer holds rather than a renewal — and `OperationTarget`
     * has no encoding for "make the window unlimited", deliberately. Refused with the
     * reason rather than silently buying nothing.
     */
    const serviceHasWindow = service.expiresAt !== null;
    const productHasWindow = product.specification.durationDays > 0;
    if (serviceHasWindow !== productHasWindow) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.SERVICE_ACTION_UNAVAILABLE,
        'This plan no longer matches the service it would renew.',
      );
    }

    const { totals } = await this.deps.pricing.price(
      scope,
      {
        base: quoteProduct(product, price, MAX_ORDER_QUANTITY, now),
        purpose: 'RENEW',
        productId: product.id,
        categoryId: product.categoryId,
        customerId: service.customerId,
        now,
      },
      tx,
    );
    const category =
      snapshotCategory && fromCatalogue && product.categoryId !== null
        ? await this.deps.categories.findForShare(scope, product.categoryId, tx)
        : null;
    if (
      snapshotCategory &&
      fromCatalogue &&
      (category === null || category.status !== 'ACTIVE' || category.visibility !== 'VISIBLE')
    ) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.SERVICE_ACTION_UNAVAILABLE,
        'That plan cannot renew this service right now.',
      );
    }
    return {
      productId: product.id,
      addonId: null,
      purchasedTrafficBytes: product.specification.trafficBytes,
      purchasedDurationDays: product.specification.durationDays,
      purchasedDeviceCount: 0,
      addonVersion: null,
      location: null,
      totals,
      line: {
        productId: product.id,
        panelId: service.panelId,
        title: product.title,
        category:
          category === null
            ? null
            : { categoryId: category.id, name: category.name, emoji: category.emoji },
        specification: product.specification,
        unitPrice: price,
        quantity: MAX_ORDER_QUANTITY,
      },
    };
  }

  /**
   * A quantity purchase is quoted from the ADD-ON the customer chose, by id.
   *
   * The id names a row; the amount and the price come off that row. Nothing a client
   * sends is a quantity, which is the whole reason add-ons are rows rather than a
   * per-unit rate (`OQ-4F-05`).
   */
  private async quoteAddon(
    scope: TenantContext,
    service: ServiceRecord,
    kind: 'ADD_TRAFFIC' | 'ADD_TIME',
    addonId: ServiceAddonId | null,
    now: Date,
    tx: TransactionScope,
  ): Promise<PricedAction> {
    if (addonId === null) {
      throw errors.validation(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        'That action needs a package to buy.',
      );
    }
    const addon = await this.deps.addons.findById(scope, addonId, tx);
    if (addon === null) {
      throw errors.notFound(COMMERCE_ERROR_CODES.ADDON_NOT_FOUND, 'Unknown add-on.');
    }
    if (addon.kind !== kind) {
      /*
       * The add-on's kind must be the one the button asked for.
       *
       * A callback naming an `ADD_TIME` row on the `ADD_TRAFFIC` path is the one thing a
       * client CAN influence here — the id — and unchecked it would buy a quantity in
       * the wrong unit at the wrong price. Refused where the id arrives.
       */
      throw errors.conflict(
        COMMERCE_ERROR_CODES.ADDON_NOT_PURCHASABLE,
        'That package is not of the kind that was asked for.',
      );
    }
    if (!isAddonPurchasable(addon.status) || addon.price === null) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.ADDON_NOT_PURCHASABLE,
        'That package is no longer offered.',
      );
    }
    this.assertAddonDelivery(service, kind, addon.specification.trafficBytes ?? 0n);
    // WP-A8: a package past this panel's per-purchase cap is not offered on it.
    if (
      !withinPanelCap(
        await this.deps.panelPolicy.forPanel(scope, service.panelId, tx),
        addon.specification,
      )
    ) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.SERVICE_ACTION_UNAVAILABLE,
        'That package is not offered for this service.',
      );
    }
    await this.assertSalesCurrency(scope, addon.price, tx);

    /*
     * An add-on is not a product and has no category, so only a rule scoped to neither
     * can reach it — a product- or category-scoped rule is refused on scope by the engine.
     */
    const { totals } = await this.deps.pricing.price(
      scope,
      {
        base: quoteAddon(addon.price, now),
        addonId: addon.id,
        purpose: kind,
        productId: null,
        categoryId: null,
        customerId: service.customerId,
        now,
      },
      tx,
    );
    /*
     * The line snapshot carries the amount in the field this kind reads and ZERO in the
     * other, which `orders_quantity_line_check` pins. The zero means "no time was
     * bought" and NOT "unlimited" — the overload that constraint exists to settle.
     */
    const trafficBytes = addon.specification.trafficBytes ?? 0n;
    const durationDays = addon.specification.durationDays ?? 0;
    return {
      productId: null,
      addonId: addon.id,
      purchasedTrafficBytes: trafficBytes,
      purchasedDurationDays: durationDays,
      purchasedDeviceCount: 0,
      addonVersion: null,
      location: null,
      totals,
      line: {
        /*
         * `orders.product_id` and `orders.panel_id` are NOT NULL, and an add-on has
         * neither — so the SERVICE's are named, which is what an operator opening this
         * order would want anyway. Navigation, exactly as the column's docblock says:
         * the snapshot beside it is the truth about what was bought, and its title is
         * the PACKAGE's.
         */
        productId: service.productId,
        panelId: service.panelId,
        title: addon.title,
        /** No category, for the reason the renewal line above states. */
        category: null,
        specification: { durationDays, trafficBytes, deviceLimit: null },
        unitPrice: addon.price,
        quantity: MAX_ORDER_QUANTITY,
      },
    };
  }

  /**
   * W01, W02: the amounts the customer named, at the owner's per-unit rates.
   *
   * One order for one or both, priced through the same boundary as a package. The rates' ids,
   * versions and prices go onto the action, and the two amounts onto the order line apart, so
   * what was bought reads the same long after the rates have changed.
   */
  private async quoteCustom(
    scope: TenantContext,
    service: ServiceRecord,
    kind: CustomAddonKind,
    addonId: ServiceAddonId | null,
    quantity: CustomAddonQuantity,
    now: Date,
    tx: TransactionScope,
  ): Promise<PricedAction> {
    if (addonId !== null) {
      throw errors.validation(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        'Name a package or an amount, not both.',
      );
    }
    const chosen = await this.deps.customAddons.choose(scope, service, kind, quantity, tx);
    this.assertAddonDelivery(service, kind, chosen.trafficBytes);
    // Not a product: only a rule scoped to neither product nor category reaches it.
    const { totals } = await this.deps.pricing.price(
      scope,
      {
        base: quoteCustomAddon(chosen, now),
        purpose: kind,
        productId: null,
        categoryId: null,
        customerId: service.customerId,
        now,
      },
      tx,
    );
    const rate = (line: CustomAddonLine | null): PricedRate | null =>
      line === null
        ? null
        : { id: line.rate.id, version: line.rate.version, unitPrice: line.rate.unitPrice };
    return {
      productId: null,
      addonId: null,
      purchasedTrafficBytes: chosen.trafficBytes,
      purchasedDurationDays: chosen.durationDays,
      purchasedDeviceCount: 0,
      addonVersion: null,
      location: null,
      trafficRate: rate(chosen.traffic),
      timeRate: rate(chosen.time),
      totals,
      line: {
        // Navigation, as for a package: the SERVICE's product and panel.
        productId: service.productId,
        panelId: service.panelId,
        title: chosen.title,
        category: null,
        specification: {
          durationDays: chosen.durationDays,
          trafficBytes: chosen.trafficBytes,
          deviceLimit: null,
        },
        // The purchase as a whole is the one unit; what each part cost is in the quote's trace.
        unitPrice: totals.subtotal,
        quantity: MAX_ORDER_QUANTITY,
      },
    };
  }

  /**
   * An extra-users purchase (WP-A5): `quantity` × the one rate that applies to this service.
   *
   * The id names the rate the customer was shown and must still be the one that applies;
   * the quantity must fit what the service may still be sold. The price and the target
   * limit come off the rows, never off the callback, and the target is written onto the
   * order line — `line_device_limit` — as the figure the quote promised.
   */
  private async quoteDevices(
    scope: TenantContext,
    service: ServiceRecord,
    addonId: ServiceAddonId | null,
    quantity: number | null,
    now: Date,
    tx: TransactionScope,
  ): Promise<PricedAction> {
    if (addonId === null || quantity === null || !Number.isSafeInteger(quantity) || quantity < 1) {
      throw errors.validation(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        'That action needs a rate and a quantity to buy.',
      );
    }
    const offer = await this.deviceOffer(scope, service, null, tx);
    if (offer === null) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.SERVICE_ACTION_UNAVAILABLE,
        'This service cannot be given more users right now.',
      );
    }
    if (offer.addon.id !== addonId) {
      // A button drawn from a rate that has since been replaced, withdrawn or re-scoped.
      throw errors.conflict(
        COMMERCE_ERROR_CODES.ADDON_NOT_PURCHASABLE,
        'That rate no longer applies to this service.',
      );
    }
    if (quantity > offer.remaining) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.SERVICE_ACTION_UNAVAILABLE,
        'That many more users cannot be added to this service.',
      );
    }
    /*
     * A subtotal the order row cannot hold is refused before anything is written (Codex
     * review #2 on PR #97): a rate stored before its save-time bound existed can still
     * price `count × price` past PostgreSQL's bigint, which the insert would answer with
     * a numeric overflow — a 500 — instead of a sentence.
     */
    if (offer.addon.price.amountMinor * BigInt(quantity) > MAX_MONEY_AMOUNT_MINOR) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.SERVICE_ACTION_UNAVAILABLE,
        'That many more users cannot be added to this service.',
      );
    }
    await this.assertSalesCurrency(scope, offer.addon.price, tx);
    const target = extendedDeviceLimit(offer.currentLimit, quantity);
    if (target === null) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.SERVICE_ACTION_UNAVAILABLE,
        'That many more users cannot be added to this service.',
      );
    }

    // Not a product: only a rule scoped to neither product nor category reaches it.
    const { totals } = await this.deps.pricing.price(
      scope,
      {
        base: quoteDeviceAddon(offer.addon, quantity, now),
        purpose: 'ADD_DEVICES',
        productId: null,
        categoryId: null,
        customerId: service.customerId,
        now,
      },
      tx,
    );
    return {
      productId: null,
      addonId: offer.addon.id,
      purchasedTrafficBytes: 0n,
      purchasedDurationDays: 0,
      purchasedDeviceCount: quantity,
      addonVersion: offer.addon.version,
      location: null,
      totals,
      line: {
        // Navigation, as for a package: the SERVICE's product and panel.
        productId: service.productId,
        panelId: service.panelId,
        title: offer.addon.title,
        category: null,
        /*
         * No bytes and no days were bought — the zeros `orders_quantity_line_check` pins
         * for this purpose — and `deviceLimit` is the TARGET the quote promised.
         */
        specification: { durationDays: 0, trafficBytes: 0n, deviceLimit: target },
        unitPrice: offer.addon.price,
        quantity,
      },
    };
  }

  /**
   * The extra-users offer for one service, or null when there is none (WP-A5).
   *
   * `excludeOrderId` leaves the order being confirmed out of the live count, so it is not
   * counted against itself.
   */
  private async deviceOffer(
    scope: TenantContext,
    service: ServiceRecord,
    excludeOrderId: OrderId | null,
    tx?: unknown,
  ): Promise<DeviceOffer | null> {
    if (service.deviceLimit === null) return null;
    const rate = await this.deps.addons.deviceRateFor(
      scope,
      { panelId: service.panelId, productId: service.productId },
      await this.salesCurrency(scope, tx),
      tx,
    );
    const maxQuantity = rate?.specification.maxQuantity ?? null;
    if (rate === null || rate.price === null || maxQuantity === null) return null;
    const sold = await this.deps.actions.soldDeviceQuantity(scope, service.id, excludeOrderId, tx);
    /*
     * The ABSOLUTE ceilings are judged against the limit the service will reach once every
     * live purchase is applied, not the one it records now: settlement computes each target
     * from the limit recorded at THAT moment plus what was bought, so two purchases that
     * each fit the recorded limit would together pass the ceiling (Codex #2 on PR #102).
     * Confirmation re-decides this under the order's and the service's locks.
     */
    const projected =
      service.deviceLimit +
      (await this.deps.actions.unappliedDeviceQuantity(scope, service.id, excludeOrderId, tx));
    // WP-A8: the panel may cap how high an account on it is raised; it only lowers this.
    const panelCap = policyMaxDeviceLimit(
      await this.deps.panelPolicy.forPanel(scope, service.panelId, tx),
    );
    const remaining = Math.min(
      maxQuantity - sold,
      MAX_DEVICE_LIMIT - projected,
      panelCap === null ? MAX_DEVICE_LIMIT : panelCap - projected,
    );
    if (remaining < 1) return null;
    return {
      addon: { ...rate, price: rate.price },
      currentLimit: service.deviceLimit,
      remaining,
    };
  }

  /**
   * Confirmation re-decides what can make an extra-users quote unfulfillable (WP-A5).
   *
   * Under the ORDER's lock and then the service's — the order settlement takes them in —
   * so two confirmations for one service count each other's live orders rather than both
   * passing on the same reading. The quote is honoured, never re-priced: what is re-decided
   * is that the rate still applies and the quantity still fits beneath its maximum.
   */
  private async assertDevicesStillFit(
    scope: TenantContext,
    action: CommercialActionRecord,
    tx: TransactionScope,
  ): Promise<void> {
    await this.deps.orders.lock(scope, action.orderId, tx);
    await this.deps.services.lockLifecycle(scope, action.serviceId, tx);
    const service = await this.deps.services.findById(scope, action.serviceId, tx);
    const offer =
      service === null ? null : await this.deviceOffer(scope, service, action.orderId, tx);
    if (
      offer === null ||
      offer.addon.id !== action.addonId ||
      action.purchasedDeviceCount > offer.remaining
    ) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.SERVICE_ACTION_UNAVAILABLE,
        'That many more users can no longer be added to this service.',
      );
    }
  }

  /**
   * A paid location change (WP-A6): the configured target's price, through the one pricing
   * boundary, for a target `LocationChangePolicy.decide` finds applies to this service —
   * not where it already is, and inside its cooldown and rolling limit.
   *
   * A FREE target is refused here: nothing is bought, so there is no order to write, and
   * the surface requests it through `LocationChangeService` instead. The price, the key
   * and the names come off the row, never off the callback.
   */
  private async quoteLocation(
    scope: TenantContext,
    service: ServiceRecord,
    locationId: ServiceLocationId | null,
    now: Date,
    tx: TransactionScope,
  ): Promise<PricedAction> {
    if (locationId === null) {
      throw errors.validation(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        'That action needs a location to move to.',
      );
    }
    await this.assertNoRefundRequest(scope, service.id, tx);
    const { current, target } = await this.deps.locations.decide(
      scope,
      service,
      locationId,
      now,
      null,
      tx,
    );
    if (target.price.amountMinor === 0n) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.SERVICE_ACTION_UNAVAILABLE,
        'A free location change is requested, not bought.',
      );
    }
    await this.assertSalesCurrency(scope, target.price, tx);
    // Not a product: only a rule scoped to neither product nor category reaches it.
    const { totals } = await this.deps.pricing.price(
      scope,
      {
        base: quoteLocationChange(target, now),
        purpose: 'CHANGE_LOCATION',
        productId: null,
        categoryId: null,
        customerId: service.customerId,
        now,
      },
      tx,
    );
    return {
      productId: null,
      addonId: null,
      purchasedTrafficBytes: 0n,
      purchasedDurationDays: 0,
      purchasedDeviceCount: 0,
      addonVersion: null,
      location: { current, target },
      totals,
      line: {
        // Navigation, as for a package: the SERVICE's product and panel — the same panel,
        // because a move never leaves it.
        productId: service.productId,
        panelId: service.panelId,
        title: target.label,
        category: null,
        // Nothing of these was bought: the zeros `orders_quantity_line_check` pins.
        specification: { durationDays: 0, trafficBytes: 0n, deviceLimit: null },
        unitPrice: target.price,
        quantity: 1,
      },
    };
  }

  /**
   * Confirmation re-decides what can make a location quote unfulfillable (WP-A6).
   *
   * Under the ORDER's lock and then the service's, the order settlement takes them in, so
   * two confirmations for one service count each other's orders in the cooldown and the
   * limit rather than both passing on one reading. The quote is honoured, never re-priced:
   * what is re-decided is that the same configured location still applies, still names
   * the key the customer was shown, is not where the service now is, and fits the window.
   */
  private async assertLocationStillFits(
    scope: TenantContext,
    action: CommercialActionRecord,
    now: Date,
    tx: TransactionScope,
  ): Promise<void> {
    await this.deps.orders.lock(scope, action.orderId, tx);
    await this.deps.services.lockLifecycle(scope, action.serviceId, tx);
    const service = await this.deps.services.findById(scope, action.serviceId, tx);
    const change = await this.deps.locationChanges.findByOrderId(scope, action.orderId, tx);
    if (service === null || change === null || action.locationId === null) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.SERVICE_ACTION_UNAVAILABLE,
        'This location change can no longer be made.',
      );
    }
    await this.assertNoRefundRequest(scope, service.id, tx);
    const { target } = await this.deps.locations.decide(
      scope,
      service,
      action.locationId,
      now,
      action.orderId,
      tx,
      // The cooldown and limit the customer was quoted under, not today's (Codex #1, PR #101).
      change.limits,
    );
    if (target.locationKey !== change.toLocationKey) {
      // The operator re-pointed the location since the quote: what was shown is gone.
      throw errors.conflict(
        COMMERCE_ERROR_CODES.SERVICE_ACTION_UNAVAILABLE,
        'That location has changed since it was quoted.',
      );
    }
  }

  /**
   * A move is not sold while the customer's refund request is open or being carried out
   * (WP-A6): its approval deletes the service, so the move would be paid for and lost.
   * Refused at the quote and at confirmation, before any money is asked for; settlement
   * asks the same question again in `prepareCommercialAction`, which is the one that
   * counts.
   */
  private async assertNoRefundRequest(
    scope: TenantContext,
    serviceId: string,
    tx: TransactionScope,
  ): Promise<void> {
    if (await this.deps.services.hasActiveRefundRequest(scope, serviceId, tx)) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.SERVICE_ACTION_NOT_ALLOWED,
        'This service has a refund request pending.',
        { reason: 'REFUND_REQUESTED' },
      );
    }
  }

  /* -------------------------------------------------------------- guards */

  /**
   * The service, by id, owned by this customer.
   *
   * Compared against the ROW rather than filtered in the query, and somebody else's id
   * answers the same NOT_FOUND an id that does not exist gets — telling them apart is
   * how a service id becomes enumerable.
   */
  private async ownedService(
    scope: TenantContext,
    customerId: UserId,
    serviceId: string,
    tx?: unknown,
  ): Promise<ServiceRecord> {
    const id = this.serviceId(serviceId);
    const service = await this.deps.services.findById(scope, id, tx);
    if (service === null || service.customerId !== customerId) {
      throw errors.notFound(COMMERCE_ERROR_CODES.SERVICE_NOT_FOUND, 'Unknown service.');
    }
    return service;
  }

  private assertPaidTrialQuote(service: ServiceRecord, total: Money): void {
    if (service.isTrial && total.amountMinor <= 0n) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.SERVICE_ACTION_UNAVAILABLE,
        'A trial conversion requires a positive payment.',
      );
    }
  }

  /**
   * The service must be in a state this action means something from.
   *
   * `OPERATION_LEGAL_FROM` — the SAME table the executor checks — so a customer is told
   * now rather than by an operation that is planned, paid for and then abandoned.
   */
  private assertLifecycleAllows(kind: CommercialKind, service: ServiceRecord): void {
    const conversionKind = kind === 'RENEW' || isIndependentAddon(kind);
    if (!conversionKind || !requiresExplicitRenewalPlan(service)) assertExtendable(service);
    if (service.isTrial && (!conversionKind || service.missingOnPanelAt != null)) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.SERVICE_ACTION_UNAVAILABLE,
        'This trial cannot receive that purchase.',
      );
    }
    if (!OPERATION_LEGAL_FROM[kind].includes(service.state)) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.SERVICE_ACTION_NOT_ALLOWED,
        'That service is not in a state this action can be taken from.',
        { state: service.state },
      );
    }
    if (isIndependentAddon(kind)) this.assertAddonDelivery(service, kind);
  }

  private assertAddonDelivery(
    service: ServiceRecord,
    kind: CustomAddonKind,
    trafficBytes = 0n,
  ): void {
    const problem = addonDeliveryProblem(service, kind, trafficBytes);
    if (problem === 'LIMIT_EXCEEDED') {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.SERVICE_ACTION_NOT_ALLOWED,
        'That purchase would take this service past the largest allowance this system can hold.',
        { state: service.state },
      );
    }
    if (problem !== null) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.SERVICE_ACTION_UNAVAILABLE,
        'This service cannot receive that add-on.',
        { reason: problem },
      );
    }
  }

  /**
   * The panel must declare the capability, checked BEFORE any money moves.
   *
   * This is what keeps the owner's 3X-UI decision real: a Sanaei-backed service is
   * refused with `PANEL_NOT_OPERABLE` here, before an order exists, so no customer is
   * ever charged for an operation their panel will not perform.
   */
  private async assertPanelCanPerform(
    scope: TenantContext,
    service: ServiceRecord,
    kind: CommercialKind,
    tx?: unknown,
  ): Promise<void> {
    const operable = await this.deps.panels.operability(scope, service.panelId, kind, tx);
    if (!operable.ok) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.PANEL_NOT_OPERABLE,
        'The panel this service lives on cannot perform that action.',
        { reason: operable.reason ?? 'UNKNOWN' },
      );
    }
    /*
     * WP-A8: then the panel's operator policy, inside the same transaction where there
     * is one — so a confirmation after an operator switched the action off on this
     * panel is refused before any money moves, whatever the button said.
     */
    const policy = await this.deps.panelPolicy.forPanel(scope, service.panelId, tx);
    for (const row of COMMERCIAL_POLICY_ROWS[kind]) assertCustomerPolicyAllows(policy, row);
  }

  /**
   * What was quoted must still fit the panel's per-purchase cap (WP-A8).
   *
   * Re-decided at confirmation like the add-on's own status, and refused rather than
   * re-priced: a cap lowered after the draft makes the quote unfulfillable on this panel,
   * which is the one kind of change confirmation re-decides.
   */
  private async assertWithinPanelCap(
    scope: TenantContext,
    service: ServiceRecord,
    action: CommercialActionRecord,
    tx: TransactionScope,
  ): Promise<void> {
    if (!isIndependentAddon(action.kind)) return;
    const policy = await this.deps.panelPolicy.forPanel(scope, service.panelId, tx);
    if (
      !withinPanelCap(policy, {
        trafficBytes: action.purchasedTrafficBytes,
        durationDays: action.purchasedDurationDays,
      })
    ) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.SERVICE_ACTION_UNAVAILABLE,
        'That package is larger than this service can be sold now.',
      );
    }
  }

  /** What was quoted must still be on sale at confirmation. Never re-priced. */
  private async assertStillOffered(
    scope: TenantContext,
    action: CommercialActionRecord,
    tx: TransactionScope,
  ): Promise<void> {
    if (action.addonId !== null) {
      const addon = await this.deps.addons.findById(scope, action.addonId, tx);
      if (addon === null || !isAddonPurchasable(addon.status) || addon.price === null) {
        throw errors.conflict(
          COMMERCE_ERROR_CODES.ADDON_NOT_PURCHASABLE,
          'That package is no longer offered.',
        );
      }
      return;
    }
    if (action.productId !== null) {
      const product = await this.deps.products.findById(scope, action.productId, tx);
      if (product === null || !isPurchasable(product.status) || product.price === null) {
        throw errors.conflict(
          COMMERCE_ERROR_CODES.SERVICE_ACTION_UNAVAILABLE,
          'This service cannot be renewed right now.',
        );
      }
    }
  }

  /**
   * Round 4 PR-G: the renewal offer as a reseller is SHOWN it — each product at the price
   * they will be quoted before promotions (`ResellerService.offeredPrices`, over the quote's
   * own `resellerCostMinor`), and without a product a price-table tier does not sell. Display
   * only, applied to the offer and never to the plans a draft prices from: the quote is
   * `PricingService.price`'s, from the product's list price, every time.
   */
  private async offeredRenewals(
    scope: TenantContext,
    service: ServiceRecord,
    items: readonly ProductRecord[],
  ): Promise<
    readonly (ProductRecord & { readonly resellerSavings?: ResellerSavings | undefined })[]
  > {
    const standing = await this.deps.resellers.standing(scope, service.customerId, undefined);
    if (standing === null || items.length === 0) return items;
    const offered = await this.deps.resellers.offeredPrices(scope, standing, 'RENEW', items);
    const show = await this.deps.settings.valueOf<boolean>(
      scope,
      'reseller.show_discount_breakdown',
    );
    return items.flatMap((product) => {
      const price = offered.get(product.id) ?? null;
      return price === null
        ? []
        : [
            {
              ...product,
              price,
              resellerSavings: show ? resellerSavings(product.price, price) : undefined,
            },
          ];
    });
  }

  /**
   * R11 A9: the renewal offer with the personal discount each line's quote would carry.
   *
   * Priced from each product's LIST price — the base `quoteRenewal` hands
   * `PricingService.price` — in one `personalListPrices` read for the whole offer, and
   * joined onto `offeredRenewals`' lines (which may carry a reseller's offered price) by id.
   */
  private async listedRenewals(
    scope: TenantContext,
    service: ServiceRecord,
    items: readonly ProductRecord[],
  ): Promise<readonly Listed<ProductRecord>[]> {
    const now = this.deps.clock.now();
    const request = {
      purpose: 'RENEW' as const,
      customerId: service.customerId,
      now,
      items: items.flatMap((product) =>
        product.price === null
          ? []
          : [
              {
                id: product.id,
                base: quoteProduct(product, product.price, MAX_ORDER_QUANTITY, now),
                productId: product.id,
                categoryId: product.categoryId,
              },
            ],
      ),
    };
    if (service.isTrial) {
      const prices = await this.deps.pricing.quoteListPrices(scope, request);
      return items.flatMap((product) => {
        const price = prices.get(product.id);
        if (price === undefined || price.total.amountMinor <= 0n) return [];
        return [
          {
            ...product,
            price: price.personalPercent === null ? price.total : product.price,
            personalDiscount:
              price.personalPercent === null
                ? null
                : { price: price.total, percent: price.personalPercent },
          },
        ];
      });
    }
    const quotes = await this.deps.pricing.quoteListPrices(scope, request);
    const listPrices = new Map(items.map((item) => [item.id, item.price]));
    return (await this.offeredRenewals(scope, service, items)).flatMap((product) => {
      const quote = quotes.get(product.id);
      if (!quote) return [];
      const personalDiscount =
        quote.personalPercent === null
          ? null
          : { price: quote.total, percent: quote.personalPercent };
      return [
        {
          ...product,
          price: personalDiscount === null ? quote.total : (listPrices.get(product.id) ?? null),
          personalDiscount,
          resellerSavings:
            personalDiscount === null && product.price?.amountMinor === quote.total.amountMinor
              ? product.resellerSavings
              : undefined,
        },
      ];
    });
  }

  private async assertResellerAddonEntitlement(
    scope: TenantContext,
    service: ServiceRecord,
    operation: CustomAddonKind,
  ): Promise<void> {
    const standing = await this.deps.resellers.standing(scope, service.customerId, undefined);
    if (standing === null) return;
    await this.deps.resellers.assertEntitled(
      scope,
      standing,
      {
        operation,
        productId: service.productId,
        panelId: service.panelId,
        ...(service.source === 'MIRZA' ? { targetServiceId: service.id } : {}),
      },
      undefined,
    );
  }

  /** Use the checkout pricing engine to price all packages in the offer together. */
  private async listedAddons(
    scope: TenantContext,
    service: ServiceRecord,
    kind: 'ADD_TRAFFIC' | 'ADD_TIME',
    addons: readonly ServiceAddonRecord[],
  ): Promise<readonly Listed<ServiceAddonRecord>[]> {
    const now = this.deps.clock.now();
    const prices = await this.deps.pricing.quoteListPrices(scope, {
      purpose: kind,
      customerId: service.customerId,
      now,
      items: addons.flatMap((addon) =>
        addon.price === null
          ? []
          : [
              {
                id: addon.id,
                addonId: addon.id,
                base: quoteAddon(addon.price, now),
                productId: null,
                categoryId: null,
              },
            ],
      ),
    });
    return addons.flatMap<Listed<ServiceAddonRecord>>((addon) => {
      const quote = prices.get(addon.id);
      if (quote === undefined || (service.isTrial && quote.total.amountMinor <= 0n)) return [];
      if (quote.personalPercent === null) {
        return [{ ...addon, price: quote.total, personalDiscount: null }];
      }
      return [
        { ...addon, personalDiscount: { price: quote.total, percent: quote.personalPercent } },
      ];
    });
  }

  /**
   * The current sellable plans of the service's panel, as
   * this customer may buy them: the customer catalogue's own predicate
   * (`listCustomerVisibleProducts` — live, listed, priced, categorised, on THIS panel), in the
   * tenant's currency, the same shape as the service (a time-limited service renews from a
   * plan with a duration and the reverse, the rule `quoteRenewal` states), and — for an ACTIVE
   * reseller — what their tier grants for a renewal (`entitles`, the evaluator
   * `assertEntitled` uses). Never the product the adoption order names.
   */
  private async renewalPlanFilters(
    scope: TenantContext,
    service: ServiceRecord,
    tx?: unknown,
  ): Promise<RenewalPlanFilters | null> {
    const standing = await this.deps.resellers.standing(scope, service.customerId, tx);
    let audience: CatalogueAudience = { kind: 'CUSTOMER' };
    if (standing !== null) {
      const view = catalogueScope(standing.grants, scope.botInstanceId, 'RENEW');
      if (!view.shows || (view.panelIds !== 'ALL' && !view.panelIds.includes(service.panelId))) {
        return null;
      }
      const tierPrices = tierPriceGateOf(standing);
      audience = {
        kind: 'RESELLER',
        productIds: view.productIds,
        categoryIds: view.categoryIds,
        ...(tierPrices === null ? {} : { tierPrices }),
      };
    }
    return {
      panelId: service.panelId,
      currency: await this.salesCurrency(scope, tx),
      timeLimited: service.expiresAt !== null,
      audience,
    };
  }

  private async panelRenewalPlans(
    scope: TenantContext,
    service: ServiceRecord,
    tx?: unknown,
    productId?: string,
  ): Promise<readonly ProductRecord[]> {
    const filters = await this.renewalPlanFilters(scope, service, tx);
    if (filters === null) return [];
    return this.deps.products.listRenewalPlans(
      scope,
      {
        ...filters,
        ...(productId === undefined ? {} : { productId }),
        limit: productId === undefined ? RENEWAL_PLAN_LIMIT : 1,
      },
      tx,
    );
  }

  private async browsePanelRenewal(
    scope: TenantContext,
    service: ServiceRecord,
    browse: RenewalBrowseSelection,
  ): Promise<CommercialOffer> {
    const filters = await this.renewalPlanFilters(scope, service);
    const offer = { kind: 'RENEW', addons: [], devices: null } as const;
    const renewalBrowse = { ...browse, categories: [], hasMore: false };
    if (filters === null) return { ...offer, plans: [], renewalBrowse };
    const offset = browse.page * RENEWAL_PLAN_LIMIT;
    if (browse.categoryId === null) {
      const categories = service.isTrial
        ? await this.eligibleTrialPage(offset, async (start, limit) => {
            const page = await this.deps.products.listRenewalCategories(
              scope,
              filters,
              limit,
              start,
            );
            const matches = await Promise.all(
              page.items.map(async (category) => {
                const plans = await this.eligibleTrialPage(
                  0,
                  async (start, limit) =>
                    this.trialRenewalBatch(scope, service, filters, category.id, start, limit),
                  1,
                );
                return plans.items.length > 0;
              }),
            );
            return {
              items: page.items.filter((_, index) => matches[index]),
              hasMore: page.hasMore,
            };
          })
        : await this.deps.products.listRenewalCategories(
            scope,
            filters,
            RENEWAL_PLAN_LIMIT,
            offset,
          );
      return {
        ...offer,
        plans: [],
        renewalBrowse: {
          ...renewalBrowse,
          categories: categories.items,
          hasMore: categories.hasMore,
        },
      };
    }
    const categoryId = browse.categoryId;
    if (service.isTrial) {
      const plans = await this.eligibleTrialPage(offset, (start, limit) =>
        this.trialRenewalBatch(scope, service, filters, categoryId, start, limit),
      );
      return {
        ...offer,
        plans: plans.items,
        renewalBrowse: { ...renewalBrowse, hasMore: plans.hasMore },
      };
    }
    const plans = await this.deps.products.listRenewalPlans(scope, {
      ...filters,
      categoryId,
      offset,
      limit: RENEWAL_PLAN_LIMIT + 1,
    });
    return {
      ...offer,
      plans: await this.listedRenewals(scope, service, plans.slice(0, RENEWAL_PLAN_LIMIT)),
      renewalBrowse: { ...renewalBrowse, hasMore: plans.length > RENEWAL_PLAN_LIMIT },
    };
  }

  private async trialRenewalBatch(
    scope: TenantContext,
    service: ServiceRecord,
    filters: RenewalPlanFilters,
    categoryId: string,
    offset: number,
    limit: number,
  ) {
    const products = await this.deps.products.listRenewalPlans(scope, {
      ...filters,
      categoryId,
      offset,
      limit: limit + 1,
    });
    return {
      items: await this.listedRenewals(scope, service, products.slice(0, limit)),
      hasMore: products.length > limit,
    };
  }

  /** Trial conversion eligibility depends on the actual quote, so filter before paging. */
  private async eligibleTrialPage<T>(
    offset: number,
    load: (offset: number, limit: number) => Promise<{ items: readonly T[]; hasMore: boolean }>,
    size = RENEWAL_PLAN_LIMIT,
  ): Promise<{ items: readonly T[]; hasMore: boolean }> {
    const items: T[] = [];
    let remainingOffset = offset;
    let hasMore = true;
    for (let start = 0; hasMore && items.length <= size; start += RENEWAL_PLAN_LIMIT) {
      const page = await load(start, RENEWAL_PLAN_LIMIT);
      items.push(...page.items.slice(remainingOffset));
      remainingOffset = Math.max(0, remainingOffset - page.items.length);
      hasMore = page.hasMore;
    }
    return { items: items.slice(0, size), hasMore: items.length > size };
  }

  /**
   * The selected renewal plan, re-decided by `panelRenewalPlans` — the SAME
   * predicate the offer lists with — or refused. Used by the draft and, again, by the
   * confirmation.
   */
  private async chosenPanelPlan(
    scope: TenantContext,
    service: ServiceRecord,
    planId: string | null,
    tx: TransactionScope,
    message = 'That plan cannot renew this service right now.',
  ): Promise<ProductRecord> {
    const [plan] = planId === null ? [] : await this.panelRenewalPlans(scope, service, tx, planId);
    if (plan === undefined) {
      throw errors.conflict(COMMERCE_ERROR_CODES.SERVICE_ACTION_UNAVAILABLE, message);
    }
    return plan;
  }

  /**
   * At confirmation, the selected renewal plan must still be one its panel offers —
   * the whole predicate again (listed, priced in the tenant's currency, the service's shape,
   * its category, the buyer's audience and entitlement, on this panel), not a part of it
   * (Codex on #292). Never re-priced: the order keeps the amount quoted.
   */
  private async assertStillPanelPlan(
    scope: TenantContext,
    service: ServiceRecord,
    action: CommercialActionRecord,
    tx: TransactionScope,
  ): Promise<void> {
    await this.chosenPanelPlan(
      scope,
      service,
      action.productId,
      tx,
      'This service cannot be renewed right now.',
    );
  }

  private async renewableProduct(
    scope: TenantContext,
    service: ServiceRecord,
    tx?: unknown,
  ): Promise<ProductRecord> {
    assertExtendable(service);
    const product = await this.deps.products.findById(scope, service.productId, tx);
    if (product === null || !isPurchasable(product.status) || product.price === null) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.SERVICE_ACTION_UNAVAILABLE,
        'This service cannot be renewed right now.',
      );
    }
    await this.assertSalesCurrency(scope, product.price, tx);
    return product;
  }

  /** The unit this installation sells in, read where it is needed rather than cached. */
  /**
   * The packages of one kind this service may be offered, at most `limit` of them (WP-A8).
   *
   * The ONE read `offer` and `availableFor` share, with the panel's per-purchase cap
   * applied in the query before the limit — so ten packages over the cap cannot hide an
   * eleventh that fits, and the two callers cannot disagree about whether anything is on
   * sale.
   */
  private async offerableAddons(
    scope: TenantContext,
    service: ServiceRecord,
    kind: 'ADD_TRAFFIC' | 'ADD_TIME',
    limit: number,
  ): Promise<readonly ServiceAddonRecord[]> {
    const policy = await this.deps.panelPolicy.forPanel(scope, service.panelId);
    const panelCap = policyMaxTrafficBytes(policy);
    const headroom = MAX_TRAFFIC_BYTES - service.trafficLimitBytes;
    const maxTrafficBytes =
      kind === 'ADD_TRAFFIC' && (panelCap === null || panelCap > headroom) ? headroom : panelCap;
    const page = await this.deps.addons.listOfferable(
      scope,
      kind,
      await this.salesCurrency(scope),
      limit,
      { maxTrafficBytes, maxDurationDays: policyMaxDays(policy) },
    );
    return page.items;
  }

  private async salesCurrency(scope: TenantContext, tx?: unknown): Promise<SalesCurrencyCode> {
    return this.deps.settings.valueOf<SalesCurrencyCode>(scope, 'sales.currency', tx);
  }

  /** Priced in the currency the tenant sells in, or refused. `ProductService`'s rule. */
  private async assertSalesCurrency(
    scope: TenantContext,
    price: Money,
    tx?: unknown,
  ): Promise<void> {
    const selling = await this.deps.settings.valueOf<SalesCurrencyCode>(
      scope,
      'sales.currency',
      tx,
    );
    if (price.currency !== selling) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.PRODUCT_CURRENCY_UNSUPPORTED,
        `This installation sells in ${selling}.`,
      );
    }
  }

  private async expiryMinutes(scope: TenantContext, tx: TransactionScope): Promise<number> {
    return this.deps.settings.valueOf<number>(scope, 'sales.order_expiry_minutes', tx);
  }

  private async assertScopeActive(scope: TenantContext, tx: TransactionScope): Promise<void> {
    if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        'This installation has stopped accepting work.',
      );
    }
  }

  private deps2() {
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
      await this.deps.guard.check(scope, actor, COMMERCIAL_ACTION_PERMISSION);
    } catch (error) {
      await recordMutationDenial(
        this.deps2(),
        scope,
        actor,
        COMMERCIAL_ACTION_PERMISSION,
        denial,
        error,
      );
      throw error;
    }
  }

  private serviceId(candidate: string): string {
    const parsed = serviceIdSchema.safeParse(candidate);
    if (!parsed.success) {
      throw errors.validation(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        'That is not a valid service identifier.',
      );
    }
    return parsed.data;
  }

  private addonId(candidate: string): ServiceAddonId {
    const parsed = serviceAddonIdSchema.safeParse(candidate);
    if (!parsed.success) {
      throw errors.validation(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        'That is not a valid package identifier.',
      );
    }
    return parsed.data;
  }

  private locationId(candidate: string): ServiceLocationId {
    const parsed = serviceLocationIdSchema.safeParse(candidate);
    if (!parsed.success) {
      throw errors.validation(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        'That is not a valid location identifier.',
      );
    }
    return parsed.data;
  }

  private orderId(candidate: string): OrderId {
    const parsed = serviceIdSchema.safeParse(candidate);
    if (!parsed.success) {
      throw errors.validation(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        'That is not a valid order identifier.',
      );
    }
    return parsed.data as unknown as OrderId;
  }
}

interface PricedAction {
  readonly productId: ProductRecord['id'] | null;
  readonly addonId: ServiceAddonId | null;
  readonly purchasedTrafficBytes: bigint;
  readonly purchasedDurationDays: number;
  readonly purchasedDeviceCount: number;
  readonly addonVersion: number | null;
  /** WP-A6: where the move starts and the configured target it goes to; null otherwise. */
  readonly location: {
    readonly current: { readonly key: string; readonly label: string };
    readonly target: Awaited<ReturnType<LocationChangePolicy['decide']>>['target'];
  } | null;
  /** W01, W02: the rates the amounts were priced from, as they read. */
  readonly trafficRate?: PricedRate | null;
  readonly timeRate?: PricedRate | null;
  readonly totals: OrderTotalsRecord;
  readonly line: OrderRecord['line'];
}

function rateAudit(name: 'traffic' | 'time', rate: PricedRate | null | undefined) {
  return rate == null ? {} : { [`${name}Rate`]: { ...rate, unitPrice: rate.unitPrice.toString() } };
}
