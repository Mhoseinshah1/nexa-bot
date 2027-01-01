import type {
  CurrencyCode,
  ListSearchTerm,
  ListTotal,
  Money,
  OrderId,
  OrderCategorySnapshot,
  OrderOrigin,
  OrderPurpose,
  OrderState,
  RecordSource,
  PanelId,
  ProductId,
  ProductSpecification,
  TenantContext,
  UserId,
  SourceSurface,
} from '@nexa/contracts';
import type { OrderTotalsRecord } from '../domain/order-totals.js';

export type { OrderTotalsRecord };

/**
 * An order as the application layer sees it.
 *
 * `line` is the SNAPSHOT — what was bought, as it read when the order was made — and
 * `productId` inside it is navigation only. `commerce.ts` says so in terms: the
 * snapshot "is explicitly NOT how the purchase is reconstructed", because the product
 * may since have been renamed, re-priced, re-specified or withdrawn. The legacy
 * «محصول حذف‌شده» is what a report that joins on today's product row produces.
 */
export interface OrderLine {
  /**
   * Null for a `CUSTOM_SERVICE` order and only for one (Package D,
   * `orders_product_purpose_check`): a custom service is bought from no product.
   */
  readonly productId: ProductId | null;
  readonly panelId: PanelId;
  readonly title: string;
  /**
   * The category this was bought from, COPIED, or null when there is no record.
   *
   * A copy for the same reason `title` is one: the category may since have been
   * renamed, hidden, withdrawn, or deleted, and the product may since have been filed
   * somewhere else. Joining to `products.category_id` at read time would report what is
   * true now as though it were true then — the legacy «محصول حذف‌شده», performed on a
   * different column.
   *
   * NULL means UNKNOWN and never "uncategorised". Orders that predate WP5 have no
   * record of what they were browsed from, and the owner's instruction is explicit that
   * such an order must not be shown the product's CURRENT category as history. Every
   * surface renders the null as unknown; none of them falls back.
   */
  readonly category: OrderCategorySnapshot | null;
  readonly specification: ProductSpecification;
  /**
   * R1: a trial's length in hours, on a `TRIAL` order issued from a panel's trial
   * configuration; absent or null on every other line. When present it, not
   * `specification.durationDays` (the same length rounded up to whole days, for readers
   * that know only days), is what the service's expiry is computed from.
   */
  readonly durationHours?: number | null;
  readonly unitPrice: Money;
  readonly quantity: number;
}

export interface OrderRecord {
  /** Genuine occurrence for the admin list, null when the historical purchase is unknown. */
  readonly occurredAt?: string | null;
  readonly id: OrderId;
  /**
   * The 8-character public code (PR-C) every surface prints instead of the id. Assigned by
   * the database at insert; null only for a row the backfill has not reached.
   */
  readonly code: string | null;
  readonly customerId: UserId;
  readonly state: OrderState;
  /** Provenance (owner decision 2026-10-17): `MIRZA` marks a row the one-time import wrote. */
  readonly source: RecordSource;
  /**
   * Round 9, C5: the surface whose actor created the row (`SOURCE_SURFACES`); null for a row
   * written before the column existed. The operations log prints «منبع: مینی‌اپ» from it.
   */
  readonly sourceSurface?: SourceSurface | null;
  /**
   * What this order is FOR, and the column settlement dispatches on.
   *
   * `NEW_SERVICE` for the original purchase, which provisions. The other three act on
   * a service that already exists and provision nothing — `services.order_id` has said
   * since 4D that a renewal is a new order against the same service, and before this
   * column existed settlement had no way to tell the two apart.
   */
  readonly purpose: OrderPurpose;
  /**
   * Where the order came from (Migration P3). `STANDARD` for every order this
   * installation's own flows write; `LEGACY_ADOPTION` for an adopted legacy service,
   * which is never a sale and is never refunded (`orders_legacy_adoption_shape_check`).
   * Read-only: no writer here sets it, and 0188 refuses any UPDATE of it.
   */
  readonly origin: OrderOrigin;
  readonly line: OrderLine;
  readonly totals: OrderTotalsRecord;
  /**
   * The code the customer entered, normalised, or null (WP8 P6).
   *
   * What the code bought is in `totals.quote`; this is only what was typed, kept so a
   * re-quote can tell "no code" from "a code that no longer applies". Frozen with the
   * rest of the quote at confirmation by `nexa_orders_snapshot_guard`.
   */
  readonly discountCode: string | null;
  /**
   * The deadline, carried from DRAFT onward.
   *
   * On a DRAFT it is what stops a customer holding a stale price open for ever — the
   * confirmation refuses past it. On an `AWAITING_PAYMENT` order it is what the
   * expiry sweeper will read, and that sweeper is 4C's.
   */
  readonly expiresAt: Date | null;
  readonly confirmedAt: Date | null;
  /**
   * When the money arrived. Bound to the SETTLED states by
   * `orders_settled_at_check`, which since this release includes
   * `PAID_UNFULFILLED`: money that arrived is money that arrived, whether or not
   * anything could be created for it.
   */
  readonly settledAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** The cursor for the admin order list: `(createdAt, id)`, both immutable. */
export interface OrderCursor {
  /** PostgreSQL's own microsecond text, never a `Date`. See `CustomerCursor`. */
  readonly createdAt: string;
  readonly id: OrderId;
}

/** A page plus the count chip's total, which only the operator list asks for. */
export interface OrderListing extends OrderPage {
  readonly total: ListTotal | null;
}

export interface OrderPage {
  readonly items: readonly OrderRecord[];
  readonly nextCursor: OrderCursor | null;
}

export interface UnifiedOrderPage {
  readonly items: readonly (
    | { readonly businessDomain: 'VPN'; readonly order: OrderRecord }
    | {
        readonly businessDomain: 'DIGITAL';
        readonly order: {
          readonly id: string;
          readonly code: string | null;
          readonly state: OrderState;
          readonly createdAt: string;
          /** The order-time name from the order's own line; null when no line was recorded. */
          readonly lineTitle: string | null;
          /** Present only under `digital.payments.view`. */
          readonly total?: { readonly amountMinor: string; readonly currency: CurrencyCode };
          /** Present only under `users.view`. */
          readonly customer?: {
            readonly id: string;
            readonly telegramUserId: string | null;
            readonly username: string | null;
          };
          readonly restricted: readonly ('TOTAL' | 'CUSTOMER')[];
        };
      }
  )[];
  readonly nextCursor: OrderCursor | null;
}

/**
 * How an operator narrowed the order list.
 *
 * `customerId` and `productId` are exact; `state` is exact. There is deliberately no
 * free-text search: an order has no name, and the fields an operator actually quotes
 * from a support conversation are ids.
 */
export interface OrderSearch {
  /** Admin chronology, using the purchase date where adoption preserved one. */
  readonly chronology?: 'newest' | 'oldest';
  readonly state?: OrderState;
  readonly customerId?: UserId;
  readonly productId?: ProductId;
  /** Only rows from this source (the source filter). */
  readonly source?: RecordSource;
  /**
   * The list's ONE free-text search (spec §10), already classified: a Telegram id or an
   * `@username` prefix names the customer; a uuid the order, its customer or its product;
   * other text the order's snapshot title by PREFIX, or a product whose current title
   * CONTAINS it. See `orderTextCondition` for the index behind each arm.
   */
  readonly text?: ListSearchTerm;
}

/** A customer as Telegram knows them, for the order list (spec §10). */
export interface OrderCustomerIdentity {
  readonly telegramUserId: string;
  readonly username: string | null;
  readonly displayName?: string | null;
}

/** Everything the DRAFT row carries at creation. Every field is a snapshot. */
export interface OrderDraft {
  readonly id: OrderId;
  readonly customerId: UserId;
  /** Round 9, C5: the creating actor's surface. Absent writes null (unknown). */
  readonly sourceSurface?: SourceSurface;
  /**
   * Optional, and absent means `NEW_SERVICE`.
   *
   * The column defaults to it, so the ordinary purchase path needs no edit and the
   * release running beside this one during a rolling update writes what it always did.
   */
  readonly purpose?: OrderPurpose;
  readonly line: OrderLine;
  readonly totals: OrderTotalsRecord;
  readonly expiresAt: Date;
  readonly now: Date;
}

export interface OrderRepository {
  create(scope: TenantContext, draft: OrderDraft, tx?: unknown): Promise<OrderRecord>;

  findById(scope: TenantContext, id: OrderId, tx?: unknown): Promise<OrderRecord | null>;

  /**
   * Takes the ORDER's row lock for the rest of the transaction.
   *
   * THE outermost lock of this domain, and the reason it exists as its own method
   * rather than being implied by the UPDATE that follows. Four transactions touch one
   * order's three rows — the order, its panel and its capacity reservation — and
   * before this they did not agree on the sequence: confirmation and settlement took
   * the panel and the reservation first and the order last, while cancellation and
   * the expiry sweep took the order first. That is a cycle, and PostgreSQL resolves a
   * cycle by aborting somebody with `40P01` — a customer's purchase failing with a
   * serialization error instead of the answer the product has for that race, which is
   * that one of the two wins cleanly.
   *
   * The canonical order is **order → panel → reservation**. The two release paths
   * already obey it and the expiry sweep cannot do otherwise — `expireDue` discovers
   * and transitions due orders in ONE statement, so it holds order locks before it
   * can know which reservations to release. So the two acquisition paths take this
   * first instead, which costs them a lock they were going to take anyway, later.
   *
   * False for an order this tenant does not have. `tests/integration/lock-order.test.ts`
   * reproduces the deadlock this prevents, deterministically, and reverting either
   * call site brings it back.
   */
  lock(scope: TenantContext, id: OrderId, tx: unknown): Promise<boolean>;

  list(
    scope: TenantContext,
    search: OrderSearch,
    limit: number,
    cursor: OrderCursor | null,
    tx?: unknown,
    /** `productIdsTitled`'s answer, when the caller already resolved it (see `total`). */
    productIds?: readonly string[],
  ): Promise<OrderPage>;

  listUnified?(
    scope: TenantContext,
    search: OrderSearch,
    limit: number,
    cursor: OrderCursor | null,
    domains: readonly ('VPN' | 'DIGITAL')[],
    mayViewUsers: boolean,
    productIds: readonly string[],
    mayViewDigitalAmounts: boolean,
  ): Promise<UnifiedOrderPage>;

  /** The ids of this tenant's products whose current title contains the folded text. */
  productIdsTitled(scope: TenantContext, folded: string, tx?: unknown): Promise<readonly string[]>;

  /**
   * The count chip's total for the same filters as `list`, without its cursor (web
   * redesign PR-10): exact when available, `null` when none
   * could be produced in time. Never throws, and never waits on `list`.
   */
  total(
    scope: TenantContext,
    search: OrderSearch,
    productIds: readonly string[],
  ): Promise<ListTotal | null>;

  /** The Telegram identity of each of these customers, inside the tenant, in one read. */
  customerIdentities(
    scope: TenantContext,
    customerIds: readonly UserId[],
    tx?: unknown,
  ): Promise<ReadonlyMap<UserId, OrderCustomerIdentity>>;

  /**
   * Moves an order between two states, and reports whether the row actually moved.
   *
   * A conditional `UPDATE … WHERE state = from`, which is the mechanism ADR-0028
   * records for recovery and `CustomerRepository.setStatus` uses for blocks: it makes a
   * replay, a double-click and two replicas all produce one transition without a lock.
   * There is no `setState` that takes only a target — that convenience is exactly what
   * would remove the guarantee from all three at once.
   *
   * `confirmedAt`, `settledAt` and `cancelledAt` are written by the same statement,
   * because `orders_settled_at_check` and its siblings bind each timestamp to its
   * state: a transition that set one without the other would be refused by the
   * database, which is the point of having the constraint. `settled_at` is the one 4C
   * adds a writer for — `(state = 'PAID' OR state = 'REFUNDED') = (settled_at IS NOT
   * NULL)`, so a SETTLE that moved the state alone could not commit.
   *
   * `cancelledAt` is 4G's, and until this release its absence made the `CANCEL` edge
   * of `ORDER_MACHINE` not merely uncalled but UNCALLABLE: `orders_cancelled_at_check`
   * is `(state = 'CANCELLED') = (cancelled_at IS NOT NULL)`, so the old signature could
   * name CANCELLED as its target and the statement would be refused every time.
   * `docs/phase4g-audit.md` records the measurement.
   *
   * There is deliberately no `expiredAt`. `orders` has no such column, so `EXPIRE` has
   * always been representable through this method unchanged — an asymmetry the schema
   * chose, and one this phase leaves alone rather than tidying a column into existence
   * that no constraint asks for.
   */
  transition(
    scope: TenantContext,
    id: OrderId,
    from: OrderState,
    to: OrderState,
    stamps: {
      readonly confirmedAt?: Date;
      readonly settledAt?: Date;
      readonly cancelledAt?: Date;
      /**
       * `REFUNDED`'s own stamp, and `orders_refunded_at_check` is an EQUALITY —
       * `(state = 'REFUNDED') = (refunded_at IS NOT NULL)` — so the edge cannot be
       * taken without it. Until a refund drove that edge nothing passed this, which
       * is how `REFUND` came to be a declared transition no caller could complete.
       */
      readonly refundedAt?: Date;
    },
    now: Date,
    tx?: unknown,
  ): Promise<boolean>;

  /**
   * Expires the orders nobody paid for, bounded. The `EXPIRE` edge from
   * `AWAITING_PAYMENT`.
   *
   * `orders_expiry_idx` — `(expires_at) WHERE state = 'AWAITING_PAYMENT'` — has existed
   * since migration 0032 with no reader at all, and `docs/phase4g-audit.md` records
   * that as the finding it is: a partial index is a statement about a query somebody
   * meant to write. This is that query.
   *
   * `DRAFT` is deliberately NOT swept, although `ORDER_MACHINE` has that edge too. A
   * draft is a quote the customer never confirmed, nothing was promised for it and
   * `OrderService.confirm` already refuses one past its deadline; the index the schema
   * built covers exactly `AWAITING_PAYMENT`, and the owner's rule is about a payment
   * and the order it was against. Sweeping drafts is retention rather than correctness
   * and `docs/open-questions.md` carries it.
   *
   * Required transaction, bounded, returns what it moved — see
   * `PaymentRepository.expireDue` for all three reasons.
   */
  expireDue(
    scope: TenantContext,
    now: Date,
    limit: number,
    tx: unknown,
  ): Promise<readonly (OrderRecord & { readonly expiredFrom?: 'DRAFT' | 'AWAITING_PAYMENT' })[]>;

  /**
   * R12 F3 item 9 (OQ-R11-A11-04): the payment that keeps this order open past its deadline —
   * the newest one in a state `expireDue` itself keeps an order for (`ORDER_HELD_OPEN_BY_PAYMENT`:
   * CONFIRMED, PENDING, UNKNOWN) — or null when none does. One list for the sweep and for this
   * read, so a customer is told about exactly the orders the sweep leaves alone. A read.
   */
  livePaymentOf(
    scope: TenantContext,
    orderId: OrderId,
    tx?: unknown,
  ): Promise<{ readonly paymentId: string } | null>;

  /**
   * Replaces a DRAFT's quote and its entered code (WP8 P6), and reports whether it did.
   *
   * Conditional on `state = 'DRAFT' AND confirmed_at IS NULL`: the snapshot guard would
   * refuse a confirmed order's quote anyway, and saying it here as well means a re-quote
   * racing a confirmation loses cleanly instead of raising. The line — title, price,
   * specification — is not an argument: a re-quote re-prices the draft's own snapshot,
   * never today's product.
   */
  reprice(
    scope: TenantContext,
    id: OrderId,
    input: { readonly totals: OrderTotalsRecord; readonly discountCode: string | null },
    now: Date,
    tx: unknown,
  ): Promise<boolean>;
}
