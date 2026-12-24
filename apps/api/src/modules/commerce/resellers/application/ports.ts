import type {
  Calendar,
  CurrencyCode,
  Money,
  OrderPurpose,
  OrderState,
  ProductStatus,
  RecordSource,
  ResellerKind,
  ResellerEntitlementDimension,
  ResellerGrantKind,
  ResellerMinimumNoticeKind,
  ResellerOverrideMode,
  ResellerPriceLayer,
  ResellerPricingMode,
  ResellerStatus,
  TenantContext,
} from '@nexa/contracts';

/**
 * The reseller module's persistence (`docs/wp9-reseller-audit.md`).
 *
 * Every method carries the tenant. Methods that take a `tx` run inside the caller's
 * transaction; those without are reads for the operator's surfaces.
 */

export interface ResellerTierGrantRecord {
  readonly kind: ResellerGrantKind;
  /** Null grants every subject of its kind — stored as `'*'`. */
  readonly subject: string | null;
}

export interface ResellerTierRecord {
  readonly id: string;
  readonly name: string;
  readonly pricingMode: ResellerPricingMode;
  readonly discountPercentage: number | null;
  readonly creditLimit: Money;
  /** Round N R2: the tier's monthly minimum sales; null (or zero) for none. */
  readonly monthlyMinimum: Money | null;
  readonly progressionRank?: number | null;
  /**
   * Round 4 PR-G, «قیمت عادی برای محصولات بدون قیمت»: under `FIXED_PRICE_TABLE`, a product
   * the table does not price is sold at its list price (true) or not at all (false).
   */
  readonly unpricedListFallback: boolean;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** Round 4 PR-G: one row of a tier's price table. */
export interface ResellerTierProductPriceRecord {
  readonly productId: string;
  readonly price: Money;
  readonly updatedAt: Date;
}

/** Round 4 PR-G: a product beside the tier's price for it, for the operator's table. */
export interface ResellerTierPriceTableRow {
  readonly productId: string;
  readonly title: string;
  readonly status: ProductStatus;
  readonly categoryId: string | null;
  readonly categoryName: string | null;
  readonly listPrice: Money | null;
  readonly tierPrice: Money | null;
  readonly tierPriceUpdatedAt: Date | null;
}

/** The table's keyset: category id (null last), then product id. */
export interface ResellerTierPriceCursor {
  readonly categoryId: string | null;
  readonly productId: string;
}

export interface ResellerTierListing extends ResellerTierRecord {
  readonly grants: readonly ResellerTierGrantRecord[];
  readonly resellerCount: number;
}

export interface ResellerRecord {
  readonly id: string;
  readonly customerId: string;
  /** Provenance (owner decision 2026-10-17): `MIRZA` marks a row the one-time import wrote. */
  readonly source: RecordSource;
  readonly tierId: string;
  readonly status: ResellerStatus;
  readonly pricingMode: ResellerOverrideMode;
  readonly discountPercentage: number | null;
  /** The reseller's own limit, or null for the tier's. */
  readonly creditLimit: Money | null;
  /**
   * Round N R2: the reseller's own monthly minimum. Null inherits the tier's; a zero amount
   * is an explicit "no minimum for this reseller".
   */
  readonly monthlyMinimum: Money | null;
  /** Round 11, C2: when the standing ends; null is never. */
  readonly expiresAt: Date | null;
  /** Round 11, C2: set when the CURRENT suspension was made by the expiry sweep. */
  readonly expirySuspendedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/**
 * Round N R1: a reseller's own entitlement override — the dimensions it overrides and its
 * grants of them. Empty `dimensions` is "no override": the tier's grants apply unchanged.
 */
export interface ResellerOverrideRecord {
  readonly dimensions: readonly ResellerEntitlementDimension[];
  readonly grants: readonly ResellerTierGrantRecord[];
}

/** Round N R2: one monthly-minimum notice, the subject of its notification. */
export interface ResellerMinimumNoticeWrite {
  readonly id: string;
  readonly customerId: string;
  readonly kind: ResellerMinimumNoticeKind;
  readonly periodStart: Date;
  readonly periodEnd: Date;
  readonly minimum: Money;
  readonly achieved: bigint;
}

export interface ResellerListing extends ResellerRecord {
  readonly telegramUserId: string;
  readonly displayName: string | null;
  readonly kind: ResellerKind;
  readonly tier: ResellerTierRecord;
}

export interface ResellerCursor {
  readonly createdAt: string;
  readonly id: string;
}

/** The terms a reseller order was confirmed on (R9). */
export interface OrderResellerTermsRecord {
  readonly orderId: string;
  readonly resellerCustomerId: string;
  readonly tierId: string;
  readonly tierName: string;
  readonly layer: ResellerPriceLayer;
  readonly percent: number | null;
  readonly listAmount: bigint;
  readonly costAmount: bigint;
  readonly promotionAmount: bigint;
  readonly saleAmount: bigint;
  readonly marginAmount: bigint;
  readonly currency: CurrencyCode;
  readonly botInstanceId: string | null;
  /**
   * Round 4 PR-G: the cost is a `FIXED_PRICE_TABLE` tier's price for the product (layer
   * `TIER`, no percent) — the "tier price" an ops-log purchase line shows.
   */
  readonly fixedPrice: boolean;
  readonly createdAt: Date;
}

/**
 * One row of a reseller's purchase history (WP14 D2): the snapshot as confirmation wrote
 * it, beside the order's CURRENT state and purpose. The margin is deliberately not here
 * (`docs/wp14-reseller-phase2-audit.md` §3).
 */
export interface ResellerPurchaseRecord {
  readonly orderId: string;
  readonly orderState: OrderState;
  readonly purpose: OrderPurpose;
  readonly tierName: string;
  readonly layer: ResellerPriceLayer;
  readonly percent: number | null;
  readonly listAmount: bigint;
  readonly costAmount: bigint;
  readonly promotionAmount: bigint;
  readonly saleAmount: bigint;
  readonly currency: CurrencyCode;
  readonly createdAt: Date;
}

export interface TierWrite {
  readonly name: string;
  readonly pricingMode: ResellerPricingMode;
  readonly discountPercentage: number | null;
  readonly creditLimit: Money;
  /** Round 4 PR-G: see `ResellerTierRecord.unpricedListFallback`. Absent is off. */
  readonly unpricedListFallback?: boolean;
}

export interface ResellerWrite {
  readonly tierId: string;
  readonly status: ResellerStatus;
  readonly pricingMode: ResellerOverrideMode;
  readonly discountPercentage: number | null;
  readonly creditLimit: Money | null;
}

export type AddonPriceScope =
  | { readonly tierId: string; readonly customerId?: never }
  | { readonly customerId: string; readonly tierId?: never };

export interface AddonPriceEdit {
  readonly addonId: string;
  readonly authorizeZero?: boolean;
  readonly price: Money | null;
}

export interface ResellerRepository {
  addonListPrices(
    scope: TenantContext,
    addonIds: readonly string[],
    tx: unknown,
  ): Promise<ReadonlyMap<string, Money>>;

  writeAddonPrices(
    scope: TenantContext,
    subject: AddonPriceScope,
    edits: readonly AddonPriceEdit[],
    tx: unknown,
  ): Promise<void>;

  addonPricesFor(
    scope: TenantContext,
    tierId: string | null,
    customerId: string | null,
    addonIds: readonly string[],
    tx?: unknown,
  ): Promise<ReadonlyMap<string, { readonly tier?: Money; readonly individual?: Money }>>;

  matchedLegacyProduct(
    scope: TenantContext,
    serviceId: string,
    customerId: string,
    storedProductId: string,
    panelId: string,
    tx?: unknown,
  ): Promise<{ readonly id: string; readonly categoryId: string } | null>;

  // -- Tiers --------------------------------------------------------------------

  /** False when another tier of this tenant already has the name, in any case. */
  createTier(
    scope: TenantContext,
    input: TierWrite & { readonly id: string; readonly now: Date },
    tx: unknown,
  ): Promise<boolean>;

  /** `null` when no tier has this id; `'NAME_TAKEN'` when the new name is another's. */
  updateTier(
    scope: TenantContext,
    id: string,
    input: TierWrite & { readonly now: Date },
    tx: unknown,
  ): Promise<ResellerTierRecord | 'NAME_TAKEN' | null>;

  findTier(scope: TenantContext, id: string, tx?: unknown): Promise<ResellerTierRecord | null>;

  /**
   * `SELECT … FOR SHARE` on the tier row: what a commercial transaction reads the tier
   * under, so a writer holding `lockTier` waits for it to commit, and it waits for one.
   */
  shareTier(scope: TenantContext, id: string, tx: unknown): Promise<ResellerTierRecord | null>;

  /** `SELECT … FOR UPDATE` on the tier row, so a grants write and a reader agree. */
  lockTier(scope: TenantContext, id: string, tx: unknown): Promise<ResellerTierRecord | null>;

  grantsOf(
    scope: TenantContext,
    tierId: string,
    tx?: unknown,
  ): Promise<readonly ResellerTierGrantRecord[]>;

  /** Replaces the tier's whole grant set. The caller holds the tier's lock. */
  replaceGrants(
    scope: TenantContext,
    tierId: string,
    grants: readonly ResellerTierGrantRecord[],
    now: Date,
    tx: unknown,
  ): Promise<void>;

  listTiers(scope: TenantContext): Promise<readonly ResellerTierListing[]>;

  // -- Round 4 PR-G: a tier's price table ------------------------------------------------

  /**
   * The tier's prices for these products, keyed by product id; a product the table does
   * not price is absent. Inside a commercial transaction the caller already holds the
   * tier `FOR SHARE`, which orders this read against `setTierPrices`.
   */
  tierPricesFor(
    scope: TenantContext,
    tierId: string,
    productIds: readonly string[],
    tx?: unknown,
  ): Promise<ReadonlyMap<string, ResellerTierProductPriceRecord>>;

  /**
   * Upserts `set` and deletes `cleared`, in the caller's transaction, which holds the tier's
   * `FOR UPDATE`. Returns how many rows each changed (a clear of an absent row changes none).
   */
  setTierPrices(
    scope: TenantContext,
    tierId: string,
    write: {
      readonly set: readonly { readonly productId: string; readonly price: Money }[];
      readonly cleared: readonly string[];
    },
    now: Date,
    tx: unknown,
  ): Promise<{ readonly set: number; readonly cleared: number }>;

  /** The list price and currency of each named product of this tenant; absent when unknown. */
  productListPrices(
    scope: TenantContext,
    productIds: readonly string[],
    tx: unknown,
  ): Promise<ReadonlyMap<string, Money | null>>;

  /**
   * One keyset page of every product (the import's historical archive excluded) beside the
   * tier's price for it, ordered by category id (uncategorised last), then product id.
   */
  listTierPriceTable(
    scope: TenantContext,
    tierId: string,
    filter: { readonly categoryId?: string },
    limit: number,
    cursor: ResellerTierPriceCursor | null,
  ): Promise<{
    readonly items: readonly ResellerTierPriceTableRow[];
    readonly next: ResellerTierPriceCursor | null;
  }>;

  // -- Resellers ------------------------------------------------------------------

  /** False when the customer is already a reseller. */
  register(
    scope: TenantContext,
    input: ResellerWrite & { readonly id: string; readonly customerId: string; readonly now: Date },
    tx: unknown,
  ): Promise<boolean>;

  update(
    scope: TenantContext,
    customerId: string,
    input: ResellerWrite & { readonly now: Date },
    tx: unknown,
  ): Promise<ResellerRecord | null>;

  findByCustomer(
    scope: TenantContext,
    customerId: string,
    tx?: unknown,
  ): Promise<ResellerRecord | null>;

  /**
   * `SELECT … FOR UPDATE` on the reseller row: what an operator's update reads its
   * before-image through, so two concurrent updates serialise and the second audits the
   * first's after-image as its before rather than the row both of them started from.
   */
  lockByCustomer(
    scope: TenantContext,
    customerId: string,
    tx: unknown,
  ): Promise<ResellerRecord | null>;

  /** `SELECT … FOR SHARE` on the reseller row; an operator's update waits for it. */
  shareByCustomer(
    scope: TenantContext,
    customerId: string,
    tx: unknown,
  ): Promise<ResellerRecord | null>;

  findListing(scope: TenantContext, customerId: string): Promise<ResellerListing | null>;

  list(
    scope: TenantContext,
    filter: {
      readonly status?: ResellerStatus;
      readonly tierId?: string;
      readonly source?: RecordSource;
      readonly kind?: ResellerKind;
      readonly search?: string;
    },
    limit: number,
    cursor: ResellerCursor | null,
  ): Promise<{ readonly items: readonly ResellerListing[]; readonly next: ResellerCursor | null }>;

  // -- Round 11, C2: expiry ---------------------------------------------------------------

  /**
   * Sets (or clears, with null) the reseller's expiry date. With `reactivate`, in the SAME
   * statement, a reseller whose current suspension was made by the expiry becomes ACTIVE
   * again and the mark is cleared: conditional on `status = 'SUSPENDED' AND
   * expiry_suspended_at IS NOT NULL`, so an administrator's suspension is never lifted by a
   * date. The caller holds the reseller row's lock. Null when the customer is no reseller.
   */
  setExpiry(
    scope: TenantContext,
    customerId: string,
    input: { readonly expiresAt: Date | null; readonly reactivate: boolean },
    now: Date,
    tx: unknown,
  ): Promise<ResellerRecord | null>;

  /**
   * The expiry sweep's one statement: ACTIVE resellers whose `expires_at <= now` become
   * SUSPENDED and are marked as suspended by the expiry, at most `limit`, soonest first.
   * Conditional (`WHERE status = 'ACTIVE' AND expires_at <= now`) and skipping rows an
   * administrator's transaction holds, so a concurrent extension wins and a re-run
   * suspends nothing twice. No ledger, no price, no other column is touched.
   */
  suspendExpired(
    scope: TenantContext,
    now: Date,
    limit: number,
    tx: unknown,
  ): Promise<
    readonly { readonly customerId: string; readonly tierId: string; readonly expiresAt: Date }[]
  >;

  // -- Round N: overrides and the monthly minimum ------------------------------------

  /** The reseller's entitlement override; empty dimensions when there is none. */
  overridesOf(
    scope: TenantContext,
    customerId: string,
    tx?: unknown,
  ): Promise<ResellerOverrideRecord>;

  /** Replaces the whole override set. The caller holds the reseller row's lock. */
  replaceOverrides(
    scope: TenantContext,
    customerId: string,
    override: ResellerOverrideRecord,
    now: Date,
    tx: unknown,
  ): Promise<void>;

  /** Sets a tier's minimum (null for none). Null when no tier has this id. */
  setTierMinimum(
    scope: TenantContext,
    tierId: string,
    minimum: Money | null,
    now: Date,
    tx: unknown,
    progression?: { readonly rank: number | null },
  ): Promise<ResellerTierRecord | 'RANK_TAKEN' | null>;

  /** Sets a reseller's own minimum (null inherits). Null when the customer is no reseller. */
  setMinimum(
    scope: TenantContext,
    customerId: string,
    minimum: Money | null,
    now: Date,
    tx: unknown,
  ): Promise<ResellerRecord | null>;

  /**
   * Every reseller of the tenant with its tier, oldest first, at most `limit` — the monthly
   * progress read and the notice sweep. `activeOnly` keeps ACTIVE resellers only.
   */
  listAll(
    scope: TenantContext,
    filter: { readonly activeOnly: boolean },
    limit: number,
    tx?: unknown,
  ): Promise<readonly ResellerListing[]>;

  /**
   * ACTIVE resellers, oldest first, one keyset page at a time on `(created_at, id)` — the
   * notice sweep walks every page, so no reseller is starved behind a fixed prefix.
   */
  pageActive(
    scope: TenantContext,
    after: ResellerCursor | null,
    limit: number,
    tx: unknown,
  ): Promise<{ readonly items: readonly ResellerListing[]; readonly next: ResellerCursor | null }>;

  /**
   * The tenant's display timezone and calendar, read THROUGH the caller's transaction, so a
   * sweep holding a pool connection never asks the pool for a second one.
   */
  presentationOf(
    scope: TenantContext,
    tx: unknown,
  ): Promise<{ readonly timezone: string; readonly calendar: Calendar }>;

  /** The notices already raised for a month, as `${customerId}:${kind}`. */
  noticesIn(scope: TenantContext, periodStart: Date, tx: unknown): Promise<ReadonlySet<string>>;

  /**
   * Records one notice, or `false` when this (reseller, kind, month) already has one — the
   * unique key is the arbiter between replicas.
   */
  raiseNotice(
    scope: TenantContext,
    notice: ResellerMinimumNoticeWrite,
    now: Date,
    tx: unknown,
  ): Promise<boolean>;

  /**
   * Round 5A-2 item 4: `PENDING -> SUPERSEDED` (unsent, nothing deleted, claimed rows left
   * alone) for up to `limit` queued monthly-minimum notices — reminder and achievement — of an
   * imported reseller for a month that began before the reseller row existed
   * (`monthCountsForReseller`). Returns the notices moved, for the batch's audit row.
   */
  supersedeImportedPeriodNotices(
    scope: TenantContext,
    limit: number,
    now: Date,
    tx: unknown,
  ): Promise<readonly { readonly kind: string; readonly customerId: string }[]>;

  // -- Purchase terms ------------------------------------------------------------

  /** Idempotent per order. True when this call wrote the row. */
  recordTerms(
    scope: TenantContext,
    input: Omit<OrderResellerTermsRecord, 'createdAt'> & { readonly now: Date },
    tx: unknown,
  ): Promise<boolean>;

  findTerms(
    scope: TenantContext,
    orderId: string,
    tx?: unknown,
  ): Promise<OrderResellerTermsRecord | null>;

  /** A reseller's purchase snapshots, newest first, keyset on `(created_at, order_id)`. */
  listPurchases(
    scope: TenantContext,
    resellerCustomerId: string,
    limit: number,
    cursor: ResellerCursor | null,
  ): Promise<{
    readonly items: readonly ResellerPurchaseRecord[];
    readonly next: ResellerCursor | null;
  }>;
}
