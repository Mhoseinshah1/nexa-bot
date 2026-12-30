import type {
  BotInstanceId,
  ListSearchTerm,
  ListTotal,
  OperationId,
  OperationState,
  OperationTarget,
  OperationType,
  OrderId,
  PanelActivation,
  PanelId,
  ProductId,
  ProductSpecification,
  ProviderFailureKind,
  ServiceDeliveryState,
  ServiceExpiryCause,
  ServiceState,
  TenantContext,
  UserId,
  ProviderLastSeen,
  RecordSource,
  ServiceLastSeenState,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';

/**
 * A service, as the application layer sees it.
 *
 * The canonical record of what a customer is entitled to. It outlives every order: a
 * renewal is a NEW order and a NEW operation against this same row, which is why
 * `orderId` is named `orderId` and not `lastOrderId` — it is the order that CREATED
 * it, and nothing rewrites it.
 *
 * `providerUsername` is derived from `id` and stored anyway. Stored because the unique
 * index `services_panel_provider_username_key` is what makes two services claiming one
 * provider account impossible, and an index cannot be built over a function call.
 * Derived because that is what lets a reconcile ask for it after a write was lost.
 */
export interface ServiceRecord {
  readonly occurredAt?: string | null;
  readonly id: string;
  /**
   * The 8-character public code (PR-C) every surface prints instead of the id. Assigned by
   * the database at insert; null only for a row the backfill has not reached.
   */
  readonly code: string | null;
  readonly tenantId: string;
  /** Provenance (owner decision 2026-10-17): `MIRZA` marks a row the one-time import wrote. */
  readonly source: RecordSource;
  readonly customerId: UserId;
  readonly orderId: OrderId;
  readonly panelId: PanelId;
  /**
   * Null for a custom service (Package D), which was bought from no product, and for a
   * trial issued from a panel's trial configuration (R1).
   */
  readonly productId: ProductId | null;
  /**
   * Free-trial mode, derived from the creating order's preserved trial provenance
   * and the absence of a successful paid conversion.
   */
  readonly isTrial: boolean;
  /** The first successfully applied paid extension, when the service started as a trial. */
  readonly trialConversionOrderId?: OrderId | null;
  readonly state: ServiceState;
  /** When the current lifecycle state began. Older and imported rows can lack the stamp. */
  readonly stateSince: Date | null;
  readonly providerUsername: string;
  /** The panel's `subId` for this service. A bearer capability; never derived. */
  readonly subscriptionRef: string;
  /** The client UUID the customer's configuration authenticates with. A credential. */
  readonly providerClientId: string;
  readonly providerUserId: string | null;
  readonly subscriptionUrl: string | null;
  readonly expiresAt: Date | null;
  /** Zero means unlimited, matching the product snapshot it came from. */
  readonly trafficLimitBytes: bigint;
  readonly trafficUsedBytes: bigint;
  /**
   * The device / connection limit this service is entitled to (WP-A5), or null when none
   * is recorded. Raised only by an `ADD_DEVICES` the panel applied.
   */
  readonly deviceLimit: number | null;
  /**
   * Where the account sits on its panel (WP-A6): the adapter-defined key and the name the
   * customer was shown, both or neither. Null for a service that has never moved, which
   * is in its panel's INITIAL location. Written only by a `CHANGE_LOCATION` the panel
   * applied.
   */
  readonly locationKey: string | null;
  readonly locationLabel: string | null;
  readonly usageSyncedAt: Date | null;
  /**
   * R4 A2: when a live panel check found the account missing on its panel, or null. A flag
   * beside the state machine (see the column): it hides the service from the customer's own
   * list and changes nothing else.
   */
  readonly missingOnPanelAt: Date | null;
  readonly deliveryState: ServiceDeliveryState;
  readonly deliveryAttempts: number;
  readonly deliveredAt: Date | null;
  readonly deliveryNextAttemptAt: Date | null;
  /** Set while a send has been handed to Telegram and no outcome has been recorded. */
  readonly deliverySendStartedAt: Date | null;
  readonly provisionedAt: Date | null;
  readonly terminatedAt: Date | null;
  /**
   * Last connection as a provider PROVED it: a time, or NEVER. Null is "no provider has
   * said", which the card renders as unavailable and never as «متصل نشده». Every
   * adapter in this release answers UNSUPPORTED, so null is every row today.
   */
  readonly lastSeenAt: Date | null;
  readonly lastSeenState: ServiceLastSeenState | null;
  /** The customer's own note. Display only; never provider identity. */
  readonly customerNote: string | null;
  /**
   * When the service was ORIGINALLY bought (Track 3 §3): `COALESCE(original_started_at,
   * created_at)`, so never null. For an imported service the purchase date the previous bot
   * recorded; otherwise `createdAt`. The instant the list pages by.
   */
  readonly originalStartedAt: Date;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/**
 * Everything needed to write the service row that a settled order produces.
 *
 * Every field is decided by the caller INSIDE the settling transaction, from the
 * order's own snapshot. Nothing here is read back from a product: the product may
 * since have been renamed, re-priced or re-specified, and `commerce.ts` records that
 * a report which joins on today's product row is how «محصول حذف‌شده» happens.
 */
export interface ServiceDraft {
  readonly id: string;
  readonly customerId: UserId;
  readonly orderId: OrderId;
  readonly panelId: PanelId;
  /** Null exactly when the order is a `CUSTOM_SERVICE` one (Package D). */
  readonly productId: ProductId | null;
  readonly providerUsername: string;
  /**
   * Both chosen by the caller, in the settling transaction, BEFORE any provider call.
   *
   * Written that early for the reason the derivation used to give: a create whose
   * answer was lost must still be reconcilable, and a value committed before the call
   * survives losing the answer just as well as a value that can be recomputed — without
   * being recomputable by anybody who learns the service id.
   */
  readonly subscriptionRef: string;
  readonly providerClientId: string;
  readonly trafficLimitBytes: bigint;
  /** WP-A5: the order line's frozen device limit, the entitlement's starting point. */
  readonly deviceLimit: number | null;
}

/**
 * Unguessable values for the two service identities that are capabilities.
 *
 * A NARROW port, and separate from `IdGenerator` on purpose. `IdGenerator.uuid()` is
 * UUIDv7 — time-ordered and partly predictable, which is exactly right for a primary key
 * and exactly wrong for a credential. A single port offering both is a port whose next
 * caller picks the wrong one.
 */
export interface ServiceSecretSource {
  /** Lowercase hex, `bytes` long. The panels' `subId` format is 16 bytes of it. */
  hex(bytes: number): string;
  /** A random v4 UUID, which is what a panel that keys clients by one validates. */
  clientId(): string;
}

export interface ServiceCursor {
  /**
   * The keyset's instant — `COALESCE(original_started_at, created_at)` since Track 3 §3, the
   * service's ORIGINAL purchase — as PostgreSQL's OWN text, NEVER as a `Date`.
   *
   * Still named `createdAt` because every keyset cursor here shares the `{ createdAt, id }`
   * shape (`KeysetToken`, `encodeKeysetCursor`), and for every service this installation made
   * the value IS `created_at`; only an imported row orders at its earlier, original date. A
   * cursor minted before the order changed lands at a nearby position, never on another
   * tenant's or customer's row: the filters, not the cursor, are the scope.
   *
   * This was a `Date` until 4H exposed the list over HTTP, and it was the defect
   * `CustomerCursor` and `PanelCursor` already carry the measurement for:
   * `timestamptz` keeps microseconds, a JavaScript `Date` keeps milliseconds, and the
   * driver TRUNCATES rather than rounds. A cursor built from a `Date` is therefore
   * strictly BELOW the row it was built from whenever that row's microseconds are
   * non-zero, so the tuple comparison lets that row back in — one duplicate at every
   * page boundary, and at `limit=1` a traversal that never ends because each page
   * hands back the same cursor.
   *
   * It was latent rather than harmless: nothing paged services from outside this
   * process, so the only caller was a test that read one page. `services.created_at` is
   * written from a millisecond `Clock.now()` today, so the rows with microseconds are
   * the ones a restore, an import or an ops script created — exactly the set nobody
   * would think to test.
   */
  readonly createdAt: string;
  readonly id: string;
}

/** A page plus the count chip's total, which only the operator list asks for. */
export interface ServiceListing extends ServicePage {
  readonly total: ListTotal | null;
}

export interface ServicePage {
  readonly items: readonly ServiceRecord[];
  readonly nextCursor: ServiceCursor | null;
}

/** A customer as Telegram knows them, for the service list (spec §10). */
export interface ServiceCustomerIdentity {
  readonly telegramUserId: string;
  readonly username: string | null;
  /** First and last name as Telegram gave them (PR-C: the service detail's «مشتری»). */
  readonly displayName?: string | null;
}

export interface ServiceSearch {
  readonly chronology?: 'newest' | 'oldest';
  readonly customerId?: UserId;
  /**
   * Track 3 §3, the list's tabs: `LIVE` is every non-terminal state, `ENDED` the terminal
   * ones (`SERVICE_TERMINAL_STATES`). Absent is every service.
   */
  readonly lifecycle?: 'LIVE' | 'ENDED';
  /** Only rows from this source (the source filter). */
  readonly source?: RecordSource;
  /**
   * The order that bought this service. EXACT, and at most one row can match.
   *
   * `services_tenant_order_key` is unique on `(tenant_id, order_id)`, so this is
   * a lookup rather than a filter — it exists because the Web Admin order page
   * had no way to reach the service its order produced, and an operator reading
   * a REFUNDED order could see the money and nothing about why.
   */
  readonly orderId?: string;
  readonly panelId?: PanelId;
  readonly state?: ServiceState;
  readonly deliveryState?: ServiceDeliveryState;
  /**
   * The account name on the panel, matched EXACTLY and never as a prefix.
   *
   * Exact because a prefix search over account names is an enumeration of a
   * panel's accounts: `nx` returns every service this installation ever sold,
   * and a `subscriptionUrl` is a bearer capability. The caller that wants
   * browsing has a cursor; this one answers "which service is THIS name".
   *
   * The value arrives already canonicalised by `providerUsernameLookupSchema`
   * — trimmed, ASCII-folded to lowercase, and validated against the grammar
   * this product actually stores — so the repository compares it as written
   * and the index above can serve it. A repository that folded case itself
   * would be a second opinion about what a username is.
   */
  readonly providerUsername?: string;
  /**
   * The list's ONE free-text search (spec §10), already classified: a Telegram id or
   * `@username` prefix names the customer; a uuid the service, its customer, its order or
   * its panel; other text a provider username EXACTLY, canonicalised by the same
   * `providerUsernameLookupSchema` as `providerUsername` above and for the same reason —
   * a prefix over account names is an enumeration of a panel's accounts.
   */
  readonly text?: ListSearchTerm;
  /** Program §13: the product the service was bought as. */
  readonly productId?: string;
  /** Program §13: the location the service is in, by the key stored on it. */
  readonly locationKey?: string;
  /**
   * Program §13: services whose expiry falls in `[from, to)` — the "expiring within" filter,
   * resolved against the clock by the caller, half-open like every interval here.
   */
  readonly expiresWithin?: { readonly from: Date; readonly to: Date };
}

/**
 * What a successful provision established, written in one statement.
 *
 * One statement because `services_provisioned_at_check` binds the state to the
 * timestamp — `(state = 'PENDING_PROVISION' OR state = 'UNRECONCILED') =
 * (provisioned_at IS NULL)` — so a transition that moved the state without the stamp
 * could not commit. That constraint is the reason this is a struct rather than four
 * setters.
 */
export interface ProvisionOutcome {
  readonly providerUserId: string | null;
  readonly subscriptionUrl: string | null;
  readonly expiresAt: Date | null;
  readonly trafficUsedBytes: bigint | null;
  readonly usageSyncedAt: Date | null;
}

export interface ServiceRepository {
  /**
   * Writes the service a settled order produced.
   *
   * Called inside the settling transaction, and it may LOSE — `services_tenant_order_key`
   * is unique on `(tenant_id, order_id)`, so a replayed settlement or a second replica
   * collides here rather than creating a second provider account. The loser gets
   * `null`, not an exception, because losing is a normal outcome of a correct system
   * and the caller's response is to read the winner's row.
   */
  create(
    scope: TenantContext,
    draft: ServiceDraft,
    now: Date,
    tx: TransactionScope,
  ): Promise<ServiceRecord | null>;

  findById(scope: TenantContext, id: string, tx?: unknown): Promise<ServiceRecord | null>;

  legacyNameHeld(
    scope: TenantContext,
    service: ServiceRecord,
    tx: TransactionScope,
  ): Promise<boolean>;

  /**
   * Reads one service and holds its row lock until the transaction ends (WP6-C).
   *
   * `SELECT … FOR UPDATE`. The ONE place a service row is locked on purpose, and the
   * reason is a rule that is a READ followed by a write: a customer's rotation cooldown
   * counts the rotations already recorded and then plans another, and without a lock
   * two taps under different keys both count none and both plan. The second waits here
   * instead, and then sees the first. `docs/wp6c-audit.md` C2.
   */
  lockForUpdate(
    scope: TenantContext,
    id: string,
    tx: TransactionScope,
  ): Promise<ServiceRecord | null>;

  /**
   * Serialises the plans that must not interleave on one service (WP19, Codex review of #83,
   * rounds 9 to 11): a deletion — a refund request's, planned at approval, or an operator's —
   * a refund request's filing, and a paid commercial action, planned at settlement. Each
   * takes this lock and then refuses while another's work is undecided, so none can commit
   * unseen beside another.
   *
   * A transaction-scoped ADVISORY lock, not the row lock. A commercial settlement already
   * holds the customer's wallet lock when it gets here, and the refund sweep takes the
   * service row before that wallet, so taking the row here would close a cycle.
   *
   * Taken LAST, after every other lock its transaction takes (round 11): a holder waits for
   * no other lock, so it cannot close a cycle. A filing or an approval that held it while
   * waiting for the source payment closed `customer → lifecycle → payment → customer` with a
   * settlement and an operator's refund of that payment.
   */
  lockLifecycle(scope: TenantContext, id: string, tx: TransactionScope): Promise<void>;

  /**
   * Whether a customer refund request for this service is OPEN or EXECUTING (Codex review of
   * #83, round 10). A commercial action is not sold beside one: the request refunds only the
   * service's own purchase, so an approval would delete what the second payment bought.
   */
  hasActiveRefundRequest(scope: TenantContext, id: string, tx?: unknown): Promise<boolean>;

  /**
   * Whether a customer refund request for this service is OPEN — filed and not yet decided
   * (Codex review of #83, round 11). An operator's deletion is refused beside one: it would
   * remove the service with no credit behind it, and leave the request undecidable. An
   * EXECUTING request is not this: its own deletion is already planned, and the sweep
   * credits it whichever deletion removed the service.
   */
  hasOpenRefundRequest(scope: TenantContext, id: string, tx?: unknown): Promise<boolean>;

  findByOrderId(
    scope: TenantContext,
    orderId: OrderId,
    tx?: unknown,
  ): Promise<ServiceRecord | null>;

  list(
    scope: TenantContext,
    search: ServiceSearch,
    limit: number,
    cursor: ServiceCursor | null,
    tx?: unknown,
  ): Promise<ServicePage>;

  /**
   * The count chip's total for the same filters as `list`, without its cursor (web
   * redesign PR-10): exact when available, `null` when none
   * could be produced in time. Never throws, and never waits on `list`.
   */
  total(scope: TenantContext, search: ServiceSearch): Promise<ListTotal | null>;

  /** The Telegram identity of each of these customers, inside the tenant, in one read. */
  customerIdentities(
    scope: TenantContext,
    customerIds: readonly UserId[],
    tx?: unknown,
  ): Promise<ReadonlyMap<UserId, ServiceCustomerIdentity>>;

  /**
   * Moves a service between two states, and reports whether the row actually moved.
   *
   * A conditional `UPDATE … WHERE state = from`, for the reason ADR-0028 gives and
   * `OrderRepository.transition` repeats: it makes a replay, a double-click and two
   * replicas produce one transition without a lock. There is no `setState`.
   */
  transition(
    scope: TenantContext,
    id: string,
    from: ServiceState,
    to: ServiceState,
    outcome: ProvisionOutcome | null,
    now: Date,
    tx: TransactionScope,
  ): Promise<boolean>;

  /**
   * Records what a delivery attempt did, conditionally on the state it was tried from.
   *
   * Separate from `transition` because delivery is a separate axis: a delivery that
   * failed must not be able to move a service out of `ACTIVE`, and giving the two
   * axes one setter is how it eventually would.
   *
   * `sentUrl` is the link the attempt was about, and the row must STILL hold it. A
   * rotation can replace the link while a send of the old one is in flight; without
   * this, that send's completion would record `DELIVERED` against the new link and the
   * new link would never be sent — a customer holding a dead link beside a service that
   * says it was delivered. Required rather than optional so no caller can forget it;
   * `null` only where no link was involved at all.
   */
  recordDelivery(
    scope: TenantContext,
    id: string,
    from: ServiceDeliveryState,
    to: ServiceDeliveryState,
    stamps: {
      readonly deliveredAt: Date | null;
      readonly nextAttemptAt: Date | null;
      readonly sentUrl: string | null;
    },
    now: Date,
    tx: TransactionScope,
  ): Promise<boolean>;

  /**
   * Takes the services whose announcement is due, for THIS sweep. Bounded, oldest first.
   *
   * A claim, not a read. It pushes `delivery_next_attempt_at` out to `leaseUntil` in the
   * same statement that selects, so a second replica sweeping concurrently does not find
   * the same rows and send the customer a second "your service is ready". Two replicas
   * are the normal case on every rolling update, and a duplicate announcement is a
   * customer wondering which of the two links is the real one.
   *
   * The lease is NOT an attempt, and nothing here touches `delivery_attempts`. An attempt
   * is an outcome we know — `recordDelivery` counts it — and a sweep that died holding a
   * lease learned nothing. Counting the lease instead would let a process that crashes
   * between claim and send exhaust a service's three attempts without a single message
   * ever being submitted to Telegram.
   */
  /**
   * Records that a send is about to leave, before it leaves. Answers whether it did.
   *
   * `markCallStarted` for the announcement half, with the same obligation on the
   * caller: its own transaction, committed before the send, so a crash cannot roll back
   * the one fact that says a message may already be out. A `false` means somebody else
   * moved the row first and this caller must send nothing.
   *
   * `sentUrl` is the link about to be sent, and the row must still hold it — the same
   * compare-and-set `recordDelivery` makes, for the window before the send rather than
   * after it.
   */
  markSendStarted(
    scope: TenantContext,
    id: string,
    from: ServiceDeliveryState,
    sentUrl: string,
    now: Date,
    tx: TransactionScope,
  ): Promise<boolean>;

  /**
   * Records that Telegram rate-limited the announcement: still due, no attempt spent.
   *
   * Its own method rather than a flag on `recordDelivery`, because that one ALWAYS
   * advances `delivery_attempts` and here it must not. ADR 0030 §2 carries the
   * argument: the ceiling bounds definite refusals OF THIS MESSAGE, and a 429 is
   * Telegram declining to look at it, not an outcome about it.
   *
   * `delivery_send_started_at` is cleared, because a 429 means the request was DECLINED
   * rather than lost — so the row is safely claimable again at `retryAt` instead of
   * waiting for `reapStrandedSends` to call it unknown.
   */
  recordRateLimited(
    scope: TenantContext,
    id: string,
    from: ServiceDeliveryState,
    retryAt: Date,
    /** The link that was declined. The row must still hold it — see `recordDelivery`. */
    sentUrl: string,
    now: Date,
    tx: TransactionScope,
  ): Promise<boolean>;

  /**
   * Stores a subscription link a rotation produced, and re-arms delivery so the customer
   * is sent it.
   *
   * Conditional on the service still being in one of `legalFrom`: a service ended while
   * the rotation was in flight keeps its terminal state and is not re-armed. Delivery is
   * reset whole — `PENDING`, no attempts, no backoff, no send in progress, not delivered
   * — because the link being delivered is a different one, and every one of those
   * columns described the old link. Clearing `delivery_send_started_at` is what lets an
   * overtaken send of the old link fail its own compare-and-set (`recordDelivery`)
   * without stranding the row for `reapStrandedSends`.
   */
  recordRotation(
    scope: TenantContext,
    id: string,
    subscriptionUrl: string,
    legalFrom: readonly ServiceState[],
    now: Date,
    tx: TransactionScope,
  ): Promise<boolean>;

  /**
   * Records the location a `CHANGE_LOCATION` left the account in (WP-A6): the key from the
   * operation's absolute target and the name from the change request's snapshot, together.
   *
   * Conditional on the service still being in one of `legalFrom` — the states that still
   * have an account — so a service terminated while the move was on the wire keeps what
   * the terminate wrote. Touches nothing else: not the state, not the allowance, not the
   * delivery (a changed link is `recordRotation`'s, called beside this).
   */
  recordLocation(
    scope: TenantContext,
    id: string,
    location: { readonly key: string; readonly label: string },
    legalFrom: readonly ServiceState[],
    now: Date,
    tx: TransactionScope,
  ): Promise<boolean>;

  /**
   * Freezes a panel's OLD initial location onto every never-moved service on it (WP-A6),
   * before an operator's write changes what "never moved" means there: a NULL location is
   * read as the panel's initial location, so editing, unmarking, moving or deleting that
   * row would otherwise silently relocate every such service. Every `legalFrom` state —
   * the ones with an account that exists or may — and a `PENDING_PROVISION` one only when
   * its create has STARTED (a stamped `PROVISION` still `IN_FLIGHT` or `UNKNOWN`), decided
   * after the candidates' row locks are held, the lock that create's stamp takes. Only rows
   * still NULL, so a move applied concurrently is never overwritten. Returns how many.
   */
  recordLocationForUnmoved(
    scope: TenantContext,
    panelId: string,
    location: { readonly key: string; readonly label: string },
    legalFrom: readonly ServiceState[],
    now: Date,
    tx: TransactionScope,
  ): Promise<number>;

  /**
   * Resolves sends whose sender died, so the automatic lane never repeats one.
   *
   * A stamped row past its lease becomes `UNCONFIRMED` if it was `PENDING`, and simply
   * loses the stamp otherwise. No attempt is spent: an attempt means an outcome somebody
   * observed, and the point of this row is that nobody did.
   */
  reapStrandedSends(
    scope: TenantContext,
    now: Date,
    limit: number,
    tx: TransactionScope,
  ): Promise<number>;

  claimDeliveryDue(
    scope: TenantContext,
    now: Date,
    leaseUntil: Date,
    limit: number,
    tx?: unknown,
  ): Promise<readonly ServiceRecord[]>;

  /**
   * The services whose usage figure has gone stale. Bounded, stalest first.
   *
   * A READ, not a claim — unlike `claimDeliveryDue`, which leases what it selects. The
   * exclusivity a second replica needs is already provided one layer up: `plan` is
   * `ON CONFLICT DO NOTHING` on the DERIVED operation id, so two replicas listing the
   * same services in the same window produce one operation row between them. Leasing
   * here as well would be a second mechanism for the same guarantee, and the failure
   * mode of a lease nobody releases is a service that is never synced again.
   *
   * `ACTIVE` only, and only where a provider account exists. A service still being
   * provisioned has nothing to read, and a suspended or expired one is not consuming —
   * spending a tenant's outbound budget to re-read a figure that cannot have moved is
   * exactly the kind of unattended traffic the budget bounds.
   *
   * Stalest first, with a figure that has NEVER been refreshed counting as the stalest
   * of all. That ordering is what makes the bound safe: the next tick resumes where
   * this one stopped rather than starting again at the top, so no service at the back
   * of a large tenant's queue waits for ever.
   */
  listUsageSyncDue(
    scope: TenantContext,
    staleBefore: Date,
    limit: number,
    tx?: unknown,
    rickpanelStaleBefore?: Date,
  ): Promise<readonly ServiceRecord[]>;

  /**
   * Writes what a panel said this service has used, and when it was asked.
   *
   * Conditional on the service still being `ACTIVE`, for the reason every other write
   * in this module is conditional: a service suspended, expired or terminated during
   * the provider call must keep what that transition wrote, and a `setUsage` would
   * quietly overwrite it with a figure read before the change. Reports whether the row
   * actually moved.
   *
   * Separate from `transition` because usage is a separate axis, the same way delivery
   * is: a usage read must not be able to move a service between states, and giving the
   * two one setter is how it eventually would.
   */
  recordUsage(
    scope: TenantContext,
    id: string,
    usage: {
      readonly usedBytes: bigint;
      readonly syncedAt: Date;
      /** Ignore a read that started before a more recent observation was persisted. */
      readonly readStartedAt?: Date;
      /** Written only when AT or NEVER; UNSUPPORTED leaves the stored value alone. */
      readonly lastSeen?: ProviderLastSeen;
    },
    tx: TransactionScope,
  ): Promise<boolean>;

  /**
   * R4 A2: marks the service MISSING on its panel, at `at`, only when it is not marked
   * already. The first finding is the one kept. For RickPanel, this also ends the missing
   * account's connection history. Reports whether this call set the mark.
   */
  markMissingOnPanel(
    scope: TenantContext,
    id: string,
    at: Date,
    tx: TransactionScope,
  ): Promise<boolean>;

  /**
   * R4 A2: clears the mark, whatever the service's state, because a read just found the
   * account on its panel. Reports whether there was one to clear. `recordUsage` clears it
   * too, for every writer of a successful usage read.
   */
  clearMissingOnPanel(scope: TenantContext, id: string, tx: TransactionScope): Promise<boolean>;

  /**
   * One page of the customer's services by page NUMBER, newest first, with the total —
   * the "my services" screen's shape (customer UX completion §G). Offset paging, because
   * the screen shows `page/pages` and a page beyond the last is clamped by the caller;
   * ordered `created_at DESC, id DESC`, so the order is stable between two taps.
   * A `TERMINATED` service is not listed (FIX-10); the page and the count share one
   * predicate, and `searchForCustomer` uses it too.
   */
  pageForCustomer(
    scope: TenantContext,
    customerId: UserId,
    page: { readonly number: number; readonly size: number; readonly query?: string },
    tx?: unknown,
  ): Promise<{ readonly items: readonly ServiceRecord[]; readonly count: number }>;

  /**
   * TB3: up to `limit` of the customer's services for the support context, every
   * non-terminated one before any TERMINATED one, newest first within each — so a run of
   * newer terminated services cannot push a live one out of a bounded read. The same
   * ownership and refunded-away predicate as `pageForCustomer`, in the same statement shape.
   */
  supportServicesForCustomer(
    scope: TenantContext,
    customerId: UserId,
    limit: number,
  ): Promise<readonly ServiceRecord[]>;

  /**
   * The customer's listed services matching the username prefix or containing the note text.
   */
  searchForCustomer(
    scope: TenantContext,
    customerId: UserId,
    query: string,
    limit: number,
    tx?: unknown,
  ): Promise<readonly ServiceRecord[]>;

  /**
   * R6 item 3: how many of the customer's listed services serve at `now` and the soonest
   * deadline among those — the figures the /start greeting is filled from. The same
   * `listedForCustomer` predicate as the page and its count; the customer id in the WHERE is
   * the authorisation.
   */
  listedCountsForCustomer(
    scope: TenantContext,
    customerId: UserId,
    now: Date,
  ): Promise<{
    readonly listed: number;
    readonly serving: number;
    readonly nearestExpiresAt: Date | null;
  }>;

  countForCustomer(scope: TenantContext, customerId: UserId, tx?: unknown): Promise<number>;

  /**
   * The customer's OWN service by id, or null — null too for one another customer owns,
   * and for one a completed refund request removed from the customer's view (WP19 T5).
   */
  findForCustomer(
    scope: TenantContext,
    customerId: UserId,
    id: string,
    tx?: unknown,
    options?: { readonly forUpdate?: boolean },
  ): Promise<ServiceRecord | null>;

  /** Sets or clears the customer's note on THEIR service; false when the row is not theirs. */
  setCustomerNote(
    scope: TenantContext,
    customerId: UserId,
    id: string,
    note: string | null,
    now: Date,
    tx: TransactionScope,
  ): Promise<boolean>;

  /**
   * Writes what a commercial operation bought, conditionally on the state it was
   * planned from.
   *
   * A THIRD axis beside `transition` and `recordDelivery`, and separate for the reason
   * they are separate from one another: a renewal must not be able to move a service
   * the way a provider outcome can, and one setter that could write a state and an
   * allowance together is how it eventually would.
   *
   * `from` and `to` may be the SAME state, and usually are — renewing an `ACTIVE`
   * service buys it more time and leaves it active. `SERVICE_MACHINE` has no
   * `ACTIVE -> ACTIVE` edge and must not grow one; that is why this is not `transition`
   * with a null outcome. The one case where they differ is the machine's own
   * `EXPIRED -> ACTIVE on RENEW`, which is the edge Phase 4F finally gives a caller.
   *
   * A `null` field is one the operation did not buy, and it is left exactly as it is —
   * the same meaning it has on the operation row and in the provider call, so the three
   * agree without anybody translating between them.
   *
   * Returns false when the service moved under the call, which is a normal outcome: a
   * service terminated while the panel was being asked keeps what that termination
   * wrote. The OPERATION still succeeded, because the panel really did apply the
   * change, and saying otherwise would be a lie about an external effect.
   */
  recordAllowance(
    scope: TenantContext,
    id: string,
    from: ServiceState,
    to: ServiceState,
    allowance: {
      readonly expiresAt: Date | null;
      readonly trafficLimitBytes: bigint | null;
      /** WP-A5: the device limit an `ADD_DEVICES` applied. Null (or absent): untouched. */
      readonly deviceLimit?: number | null;
      /** A confirmed add-on can change the remaining expiry cause or record higher usage. */
      readonly trialConversionOrderId?: OrderId;
      readonly addon?: {
        readonly expiryCause: ServiceExpiryCause | null;
        readonly usedBytes: bigint;
      };
    },
    now: Date,
    tx: TransactionScope,
  ): Promise<boolean>;

  /**
   * Moves services whose window has closed to `EXPIRED`, and returns them AS THEY WERE.
   *
   * One conditional UPDATE with `RETURNING`, rather than a select followed by writes.
   * Between a read and a separate write a service can be suspended, terminated or
   * renewed, and the write would then move a row the read had no right to — the same
   * race `transition` avoids by naming its `from`. Here the `from` is a SET, because
   * `SERVICE_MACHINE` has `EXPIRE` from both `ACTIVE` and `SUSPENDED`.
   *
   * The returned records carry the state each row was in BEFORE the move, which is
   * what an audit record's `before` needs and what a `RETURNING *` after an UPDATE
   * cannot give — so the caller is handed the old state explicitly rather than being
   * left to assume every expired service was ACTIVE.
   *
   * `expires_at IS NULL` is an unlimited plan and is never due. `provisionCall` writes
   * the panel's own unlimited rather than an epoch, so there is no zero to mistake for
   * a date in 1970.
   */
  expireDue(
    scope: TenantContext,
    now: Date,
    limit: number,
    tx: TransactionScope,
  ): Promise<readonly ServiceRecord[]>;
}

/**
 * Where one customer's announcement goes.
 *
 * `botInstanceId` rather than "the tenant's active bot", because `CustomerMessage`
 * forbids exactly that: a customer wrote to a specific bot, and a message from a
 * different one arrives from an account they have never heard of — which, for a tenant
 * running a public bot beside a reseller bot, leaks the relationship between them.
 */
export interface CustomerContact {
  readonly chatId: string;
  readonly botInstanceId: BotInstanceId;
}

/**
 * Where to send one customer's service announcement, or nothing.
 *
 * A NARROW port, for the reason `PurchaseSnapshotReader` gives one line above: handing
 * the delivery sweep `CustomerRepository` would also hand a background worker
 * `setStatus`, and therefore the ability to block or unblock a customer.
 *
 * `NONE` means REFUSE, never "fall back to some bot". The only durable customer-to-bot
 * link is `customers.first_bot_instance_id`, which is nullable; a customer whose row has
 * none cannot be announced to automatically, and guessing is the failure mode above.
 *
 * ## Why `BLOCKED` is its own answer and not simply another refusal
 *
 * The delivery claim excludes blocked customers in its own query, so under no
 * concurrency this case never arises. It arises in the window between the claim and this
 * read: an operator blocking a customer right then would otherwise have the sweep
 * announce to them anyway, because a freshly read row's status was never consulted.
 *
 * Folding it into `NONE` would fix the send and break the record. `NONE` is recorded as
 * `FAILED` — a customer with no bot link never gains one by waiting — whereas a block is
 * temporary by design, and the query already treats it that way: an unblocked customer's
 * service is due again. Marking it `FAILED` on the race would take the automatic
 * announcement away from a customer whose block was lifted an hour later, which is the
 * opposite of what blocking one means.
 */
export type CustomerContactLookup =
  | { readonly kind: 'CONTACT'; readonly contact: CustomerContact }
  /** The customer exists and an operator has blocked them. Not now; possibly later. */
  | { readonly kind: 'BLOCKED' }
  /** No customer, or no durable bot link. Nothing to wait for. */
  | { readonly kind: 'NONE' };

export interface CustomerContactReader {
  contactFor(
    scope: TenantContext,
    customerId: UserId,
    tx?: unknown,
  ): Promise<CustomerContactLookup>;
}

/**
 * One attempt at one external effect.
 *
 * `operationId` is DERIVED from the idempotency key and unique per tenant. Two workers
 * retrying one command derive the same value with no lookup, so the second insert loses
 * on `provisioning_operations_tenant_operation_key` rather than starting a second
 * provider call. That is the whole design, and it is why `id` — a per-row UUID — is
 * NOT the identity here.
 */
export interface OperationRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly operationId: OperationId;
  readonly serviceId: string;
  readonly orderId: OrderId | null;
  /** The customer who asked for this, or null when nobody did. See `OperationDraft`. */
  readonly requestedByCustomerId: UserId | null;
  readonly panelId: PanelId;
  readonly type: OperationType;
  readonly state: OperationState;
  readonly attempts: number;
  readonly nextAttemptAt: Date | null;
  readonly claimedBy: string | null;
  readonly leaseUntil: Date | null;
  readonly callStartedAt: Date | null;
  readonly pendingDurationDays?: number | null;
  /**
   * What a commercial operation is trying to make true, absolute, or null on every
   * other type.
   *
   * `provisioning_operations_target_check` refuses one on anything but `RENEW`,
   * `ADD_TRAFFIC` and `ADD_TIME`, and `..._target_present_check` refuses a commercial
   * operation that carries neither field — an operation that asks the panel for nothing
   * while an order records that a customer paid for something.
   */
  readonly target: OperationTarget | null;
  readonly providerReference: string | null;
  readonly failureKind: ProviderFailureKind | null;
  readonly failureMessage: string | null;
  readonly completedAt: Date | null;
  /**
   * WP15 G7. When the panel answered THIS PROVISION's create with a success whose
   * follow-up then failed. The one durable provenance a RECONCILE may adopt on; null on
   * every other type and on a create that timed out, 5xx'd or was refused.
   */
  readonly createAcceptedAt: Date | null;
  /** WP15 G3. When this RECONCILE first read the account absent. RECONCILE only. */
  readonly absenceObservedAt: Date | null;
  /**
   * WP15 G2, G4. Verification rounds spent on an `UNKNOWN` row: RECONCILE rounds planned
   * for a lost create, or verification READS of a lost commercial write. Never writes.
   */
  readonly verificationAttempts: number;
  /**
   * Migration P1: scheduled housekeeping — a usage read nobody asked for. Claimed after
   * every other due row, and allowed to spend the tenant budget only above
   * `ProvisionerDeps.backgroundBudgetReserve`. Only `planUsageSyncs` writes `true`, and
   * the database refuses it on any other type or on a row a customer asked for.
   */
  readonly background: boolean;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** Identifies the claim that observed a provider outcome. */
export type OperationClaim = Pick<
  OperationRecord,
  'attempts' | 'claimedBy' | 'leaseUntil' | 'nextAttemptAt' | 'verificationAttempts'
>;

export interface OperationDraft {
  readonly id: string;
  readonly operationId: OperationId;
  readonly serviceId: string;
  readonly orderId: OrderId | null;
  /**
   * The customer who ASKED for this operation, or null when nobody did.
   *
   * Required rather than optional, unlike `target` below, because the honest value is
   * not the same at every call site and a default would pick one of them silently.
   * Phase 6A gave operators their own path to `SUSPEND`, `RESUME` and `TERMINATE`, and
   * from the row's TYPE those are indistinguishable from the customer's own — so the
   * announcer decided from the type and told a customer that the request THEY made had
   * been applied, for a change an operator ordered. Null here is what keeps it quiet.
   *
   * It is not an actor and does not authorize anything. Who was authorised to ask is
   * in the audit row; this says only whether somebody is owed the answer.
   */
  readonly requestedByCustomerId: UserId | null;
  readonly panelId: PanelId;
  readonly type: OperationType;
  /**
   * Computed ONCE, by the caller, inside the transaction that settles the order.
   *
   * Optional, because seven of the ten operation types have no target and passing
   * `null` at each of those call sites would be noise. Absent means null, and the CHECK
   * constraints make the two directions of that mistake impossible to persist.
   *
   * It must not be recomputed later. A target derived at execution time from whatever
   * the panel currently holds would differ between an attempt and its replay, and the
   * arithmetic would compound into a customer receiving two renewals for one payment —
   * which is the property `IDEMPOTENT_MUTATIONS` now depends on for these three types.
   */
  readonly target?: OperationTarget | null;
  /** A new ADD_TIME freezes these days at the first call, then reuses the stored date. */
  readonly pendingDurationDays?: number;
  /**
   * The earliest moment the row may be claimed. Absent means now.
   *
   * WP15 G3: a RECONCILE of a create the panel may still be propagating is not asked
   * the instant it is planned — the first read waits one backoff.
   */
  readonly notBefore?: Date;
  /**
   * Migration P1: true ONLY for the provisioner's own scheduled usage read. Absent means
   * false — full priority — which is the safe default for every other writer.
   */
  readonly background?: boolean;
}

export interface OperationExclusions {
  readonly excludedPanels: readonly string[];
  readonly excludedServices: readonly string[];
}

export interface OperationRepository {
  /**
   * Plans an operation, or reports that one with this derived id already exists.
   *
   * `ON CONFLICT DO NOTHING` on `(tenant_id, operation_id)` and a read-back. Returning
   * the EXISTING row rather than throwing is what makes a retried command idempotent
   * at the only place it can be: the caller cannot tell whether it or somebody else
   * planned it, and does not need to.
   */
  plan(
    scope: TenantContext,
    draft: OperationDraft,
    now: Date,
    tx: TransactionScope,
  ): Promise<OperationRecord>;

  findById(scope: TenantContext, id: string, tx?: unknown): Promise<OperationRecord | null>;

  findByOperationId(
    scope: TenantContext,
    operationId: OperationId,
    tx?: unknown,
  ): Promise<OperationRecord | null>;

  /**
   * Migration P1: how many scheduled usage reads this tenant has queued and never yet
   * tried — PLANNED with no attempt spent. The sweep tops that queue up to
   * `USAGE_SYNC_PLAN_LIMIT` and no further, so a migration-sized fleet of stale services
   * is a bounded queue the claim reads past, never tens of thousands of rows planned in
   * a few minutes.
   *
   * UNTRIED, not open: a read that failed and is backing off for a retry is not counted,
   * or fifty accounts deleted on the panel would hold the whole queue for their seven
   * minutes of retries in every window while the healthy fleet waited. A read the budget
   * held off is still untried — `holdOff` gives its attempt back — so under budget
   * pressure the queue stays exactly at the bound.
   */
  countUntriedBackground(scope: TenantContext, tx?: unknown): Promise<number>;

  /**
   * Migration P1: a customer or an operator asked for the read a SCHEDULED row was
   * already waiting to make, so that row becomes theirs — `background` false, and the
   * customer recorded when it was one — instead of a second read being planned beside it
   * or their request waiting behind the whole backlog.
   *
   * The row also takes the REQUEST's derived `operation_id`, replacing the sweep's
   * window-derived one, so a retry of the same idempotency key — `findCustomerRequest`, the
   * customer replay, an operator's retry — finds this row and replays it rather than
   * planning a second read and a second audit row. Nothing is derived from a scheduled
   * read's id, so dropping the sweep's id loses nothing.
   *
   * Conditional on the row still being a PLANNED background row; returns null when it is
   * not (claimed in between), and the caller then plans a request of its own.
   */
  promoteBackground(
    scope: TenantContext,
    id: string,
    requestedByCustomerId: UserId | null,
    operationId: OperationId,
    now: Date,
    tx: TransactionScope,
  ): Promise<OperationRecord | null>;

  /**
   * The one operation of this type that is still open for a service, if any.
   *
   * "Open" is `PLANNED` or `IN_FLIGHT` — the two states
   * `provisioning_operations_open_provision_key` admits at most one of. Reading it is
   * what lets a second retry RETURN the attempt already under way instead of planning
   * a rival one, which is the difference between an idempotent button and a service
   * stranded in `UNRECONCILED` by a double-click.
   */
  findOpen(
    scope: TenantContext,
    serviceId: string,
    type: OperationType,
    tx?: unknown,
  ): Promise<OperationRecord | null>;

  /**
   * Whether an operation of this type is open for a service in the WIDER sense — `PLANNED`,
   * `IN_FLIGHT` or `UNKNOWN` (WP-A6): a write whose answer was lost is still being
   * settled, and another write to the same account must wait for it. Asked under the
   * service's lifecycle lock by the planners that exclude each other.
   */
  hasUnsettled(
    scope: TenantContext,
    serviceId: string,
    type: OperationType,
    tx?: unknown,
  ): Promise<boolean>;

  /**
   * Any open `RENEW`, `ADD_TRAFFIC` or `ADD_TIME` for this service.
   *
   * Its own method rather than three `findOpen` calls, because the question is not
   * "is this kind in flight" but "has anything already been computed from the two
   * columns I am about to read". A commercial target is ABSOLUTE and is derived once
   * from the service row, so a second purchase settling against the same reading plans
   * the same number: two five-gigabyte packages against a ten-gigabyte service each
   * plan fifteen, both are charged, and the panel ends where one would have left it.
   *
   * The DURABLE guarantee is `provisioning_operations_open_commercial_key`, not this
   * read — two replicas settling two orders in the same instant both see nothing here.
   * This exists so the refusal has a NAME and a customer is told "not yet" rather than
   * meeting a unique-violation reported as a 500.
   */
  findOpenCommercial(
    scope: TenantContext,
    serviceId: string,
    tx?: unknown,
  ): Promise<OperationRecord | null>;

  /**
   * Whether some `TERMINATE` of this service is undecided: `PLANNED`, `IN_FLIGHT` or
   * `UNKNOWN`, every state `OPERATION_TERMINAL_STATES` leaves out. A commercial action is not
   * planned beside one (Codex review of #83, round 9): whatever it applied, the deletion would
   * take away, and nothing would give the customer that payment back.
   */
  terminationUndecided(scope: TenantContext, serviceId: string, tx?: unknown): Promise<boolean>;

  /**
   * Whether an operation of this type for this ORDER is still undecided: `PLANNED`,
   * `IN_FLIGHT` or `UNKNOWN` — every state `OPERATION_TERMINAL_STATES` leaves out.
   *
   * For a refund of the order's payment (`docs/wp10-payments-audit.md` P3), which waits
   * while the operation that DELIVERS what the order bought might still create, or might
   * already have created, the account. The caller names the type, from `PURCHASED_AS`,
   * so a SUSPEND or a SYNC_USAGE carrying the same order id does not hold a refund.
   */
  hasUnresolvedForOrder(
    scope: TenantContext,
    orderId: string,
    type: OperationType,
    tx?: unknown,
  ): Promise<boolean>;

  /**
   * A service's operations, OLDEST first, bounded.
   *
   * The order is part of the contract because a caller counts with it:
   * `ProvisionerService` reads the first 50 to count provisioning cycles against a
   * ceiling, and a limit applied to the other end of the same list would count a
   * different set. Anything that wants the RECENT history wants
   * `listRecentForService`.
   */
  listForService(
    scope: TenantContext,
    serviceId: string,
    limit: number,
    tx?: unknown,
  ): Promise<readonly OperationRecord[]>;

  /**
   * When the newest operation of this type that a CUSTOMER asked for, and that
   * SUCCEEDED, was requested — or null if there is none (WP6-C).
   *
   * The customer rotation cooldown's one input (`docs/wp6c-audit.md` C2). Three
   * predicates, each of which is the rule:
   *
   * - `requested_by_customer_id` is this customer. An operator's rotation is the
   *   operator's decision and does not spend the customer's allowance, and a previous
   *   owner's cannot exist, because a service never changes customer.
   * - `state = 'SUCCEEDED'`. A failed or abandoned rotation changed nothing the customer
   *   holds — a rotation is settled by a read-back — so charging it would refuse
   *   somebody whose link never changed.
   * - newest `created_at`, the request instant, which the service index leads with.
   */
  lastSucceededCustomerRequest(
    scope: TenantContext,
    serviceId: string,
    customerId: string,
    type: OperationType,
    tx?: unknown,
  ): Promise<Date | null>;

  /**
   * A service's operations, NEWEST first, bounded.
   *
   * Its own method rather than a flag on `listForService`, because the two answer
   * different questions and one of them bounds a decision. The operator's history is
   * the newest N attempts — "why has this customer not had their service" is answered
   * by the last failure, never by the first fifty — and the Codex review of PR #30
   * found the admin endpoint serving the OLDEST fifty behind a docblock promising the
   * newest, which is precisely the case where the history is long enough to matter.
   */
  listRecentForService(
    scope: TenantContext,
    serviceId: string,
    limit: number,
    tx?: unknown,
  ): Promise<readonly OperationRecord[]>;

  /**
   * Takes one due operation for this worker, or reports there is none.
   *
   * A conditional `UPDATE … WHERE state = 'PLANNED' AND (next_attempt_at IS NULL OR
   * next_attempt_at <= now)` over a single row chosen by the due index, which is what
   * makes two replicas safe with no advisory lock and no coordination. The claim and
   * the attempt increment are the same statement: a claim that did not count its
   * attempt is a claim that can be retried for ever.
   */
  claimDue(
    scope: TenantContext,
    worker: string,
    now: Date,
    leaseUntil: Date,
    tx: TransactionScope,
    exclude?: OperationExclusions,
  ): Promise<OperationRecord | null>;

  renewLease(
    scope: TenantContext,
    operation: OperationRecord,
    at: Date,
    until: Date,
    tx: TransactionScope,
  ): Promise<boolean>;

  /** Acceptance evidence only. A worker that lost ownership cannot settle the operation. */
  recordLateAcceptance(
    scope: TenantContext,
    operation: OperationRecord,
    at: Date,
    tx: TransactionScope,
  ): Promise<void>;

  /**
   * Stamps `call_started_at` in a transaction OF ITS OWN, before the provider is called.
   *
   * The one fact that distinguishes "a worker died before calling" from "a worker died
   * during a call", and therefore the one fact that decides whether a lease expiry may
   * safely release this row.
   *
   * Its own transaction is the requirement, and it is the caller's job to give it one:
   * committing this inside a transaction that also holds the RESULT would mean a crash
   * rolled it back, which is precisely the case it exists to record. It takes a
   * `TransactionScope` rather than opening none at all so that the write passes
   * `DrizzleUnitOfWork.run` — ADR-0028's quiesce gate lives there, and a restore must
   * not find the provisioner still writing to the database it is replacing.
   *
   * Takes the WORKER and answers whether it stamped. The lease can expire in the window
   * between the claim and this call, and a released-then-reclaimed operation stamped by
   * the worker that stalled is two workers calling one panel for one paid order. So the
   * implementation asserts the whole claim, and a caller that is told `false` must make
   * no provider call.
   */
  markCallStarted(
    scope: TenantContext,
    id: string,
    worker: string,
    at: Date,
    tx: TransactionScope,
    addonExpiresAt?: Date,
    expectedClaim?: OperationClaim,
  ): Promise<boolean>;

  /**
   * Moves an operation between two states, and reports whether the row moved.
   *
   * The same conditional-UPDATE discipline as everywhere else, with the terminal
   * stamp written by the same statement because
   * `provisioning_operations_completed_check` binds them.
   */
  transition(
    scope: TenantContext,
    id: string,
    from: OperationState,
    to: OperationState,
    result: {
      readonly expectedClaim?: OperationClaim;
      /** A terminal result based on an unexpired claim that never sent a mutation. */
      readonly onlyBeforeCall?: true;
      readonly providerReference?: string | null;
      readonly failureKind?: ProviderFailureKind | null;
      readonly failureMessage?: string | null;
      readonly nextAttemptAt?: Date | null;
      readonly completedAt?: Date | null;
      /** WP15 G7: the create was answered 2xx. PROVISION only; the CHECK refuses others. */
      readonly createAcceptedAt?: Date;
      /** WP15 G3: this reconcile's first absence. RECONCILE only. */
      readonly absenceObservedAt?: Date;
    },
    now: Date,
    tx: TransactionScope,
  ): Promise<boolean>;

  /**
   * WP15 G7: whether this service has DURABLE evidence that one of its creates reached
   * the panel and was accepted — a PROVISION stamped `create_accepted_at`, or one that
   * SUCCEEDED. A username that a lookup finds is not evidence; this is.
   */
  hasCreateProvenance(scope: TenantContext, serviceId: string, tx?: unknown): Promise<boolean>;

  /**
   * WP15 G4: counts one more RECONCILE round against a lost create, conditionally on the
   * count the caller read, so two replicas planning the same round agree on one.
   */
  countReconcileRound(
    scope: TenantContext,
    id: string,
    seen: number,
    now: Date,
    tx: TransactionScope,
  ): Promise<boolean>;

  /**
   * WP15 G4: spends every remaining RECONCILE round of a service's lost creates, so the
   * queue stops planning reads that cannot change the answer.
   */
  exhaustReconcileRounds(
    scope: TenantContext,
    serviceId: string,
    rounds: number,
    now: Date,
    tx: TransactionScope,
  ): Promise<number>;

  /**
   * WP15 G2: claims ONE ambiguous commercial write whose verification READ is due.
   *
   * `UNKNOWN`, a commercial type, `next_attempt_at` due, fewer than `maxReads` reads, and
   * no sibling in flight. The claim is a conditional bump of `next_attempt_at` to
   * `leaseUntil` and of `verification_attempts`, so a crashed reader delays the next
   * read by one lease and never loses the row, and two replicas never read it twice.
   */
  claimDueVerification(
    scope: TenantContext,
    now: Date,
    leaseUntil: Date,
    maxReads: number,
    tx: TransactionScope,
    exclude?: OperationExclusions,
  ): Promise<OperationRecord | null>;

  /**
   * WP15 G2: the next verification of an `UNKNOWN` commercial write, or null for none —
   * the reads are spent and an operator decides. When supplied, the claim must still own it.
   */
  rescheduleVerification(
    scope: TenantContext,
    id: string,
    nextAttemptAt: Date | null,
    note: string,
    now: Date,
    tx: TransactionScope,
    /** Give the read back: the claim counted one and nothing was read (a busy budget). */
    releaseRead?: boolean,
    expectedClaim?: OperationClaim,
  ): Promise<boolean>;

  /**
   * Puts a claimed operation back and REFUNDS the attempt the claim counted.
   *
   * Separate from `transition` because of the refund, and the refund is the whole
   * point. The attempt counter bounds PROVIDER CALLS — that is why `claimDue` counts
   * one in the same statement as the claim — and a hold-off contacted nothing: the
   * tenant was stopped, or the tenant's outbound budget had no capacity. Spending an
   * attempt on it means an operator stopping a tenant for twenty-five seconds, at the
   * default tick, retires a paid order that no panel ever heard about.
   *
   * Conditional on `IN_FLIGHT` like every other transition, so a hold-off cannot
   * refund an attempt for a row somebody else has already moved.
   */
  holdOff(
    scope: TenantContext,
    id: string,
    retryAt: Date,
    note: string,
    now: Date,
    tx: TransactionScope,
    expectedClaim?: OperationClaim,
    onlyBeforeCall?: boolean,
  ): Promise<boolean>;

  /**
   * Fails `PLANNED` operations whose attempts are spent, and reports which.
   *
   * The counterpart to `claimDue`'s `attempts < OPERATION_MAX_ATTEMPTS` predicate.
   * That predicate makes an exhausted row unclaimable, and every path that SPENDS the
   * last attempt moves the row to a terminal state itself — except a crash. A worker
   * that died holding the last attempt leaves the row `IN_FLIGHT`; the lease sweep
   * returns it to `PLANNED`; and there it sits, at the ceiling, unclaimable and
   * uncompleted, with no operational event and nothing that would ever look at it
   * again. A paid order, invisible.
   *
   * Returns the rows so the caller can open the stalled condition for each: an
   * operator needs to see this, and the recorder is the application's to call.
   */
  retireExhausted(
    scope: TenantContext,
    now: Date,
    limit: number,
    tx: TransactionScope,
  ): Promise<readonly OperationRecord[]>;

  /**
   * Returns expired leases to `PLANNED`, but ONLY where no provider call was started.
   *
   * The `leaseExpiredAndCallNeverStarted` guard `OPERATION_MACHINE` names, as a
   * WHERE clause. A row whose `call_started_at` is set is deliberately left
   * `IN_FLIGHT`: handing it to another worker would repeat a mutation that may have
   * taken effect, and leaving it is what a human can then reconcile.
   *
   * The attempt the claim counted is given back (`attempts - 1`, floored at zero): no
   * provider was dialled, and an attempt is a call to the panel (R5A item 2).
   */
  releaseExpiredLeases(
    scope: TenantContext,
    now: Date,
    limit: number,
    tx: TransactionScope,
  ): Promise<number>;

  /**
   * Takes operations a crash stranded mid-call off `IN_FLIGHT`, for good.
   *
   * The complement of `releaseExpiredLeases`, which refuses exactly these rows. A
   * mutating one becomes `UNKNOWN` — the state whose only exit is a read, which is the
   * queue `listUnknown` serves — and a non-mutating one becomes `FAILED`, because a read
   * that never answered changed nothing. Without it a process that died between the
   * stamp and the answer left a paid order waiting for ever.
   */
  reapStrandedCalls(
    scope: TenantContext,
    now: Date,
    limit: number,
    tx: TransactionScope,
  ): Promise<readonly OperationRecord[]>;

  /**
   * Closes a service's outstanding `UNKNOWN` operations once a read has answered.
   *
   * The `RECONCILE_SUCCEEDED` and `RECONCILE_FAILED` edges `OPERATION_MACHINE` declares,
   * finally used. `UNKNOWN` is otherwise a state nothing leaves, and an unresolved one
   * outlives its own reconcile to jam the queue in front of the next service waiting.
   */
  resolveUnknownForService(
    scope: TenantContext,
    serviceId: string,
    to: Extract<OperationState, 'SUCCEEDED' | 'FAILED' | 'ABANDONED'>,
    now: Date,
    tx: TransactionScope,
  ): Promise<number>;

  /** Operations whose outcome is unknown, oldest first. The reconciliation queue. */
  listUnknown(
    scope: TenantContext,
    limit: number,
    tx?: unknown,
  ): Promise<readonly OperationRecord[]>;
}

/**
 * Why a panel cannot be operated, when it cannot.
 *
 * A closed set, because each member is a different screen for an operator to go to and
 * the `reason` detail on `PANEL_NOT_OPERABLE` carries exactly this. "It did not work"
 * is what the legacy system says; this is the alternative.
 */
export type PanelOperabilityRefusal =
  /** The operator switched it off. `DISABLED` means stop using this for now. */
  | 'PANEL_DISABLED'
  /** Archived, or gone. */
  | 'PANEL_ABSENT'
  /** No adapter for its provider type, or none implementing the service half. */
  | 'PROVIDER_NOT_OPERABLE'
  /** The adapter does not declare the capability this operation needs. */
  | 'CAPABILITY_UNSUPPORTED'
  /** Credentials are not set, or not the shape this provider can use. */
  | 'CREDENTIALS_MISSING'
  /** A field the provider requires before it can build a config is unset. */
  | 'ACTIVATION_INCOMPLETE';

/**
 * A panel resolved into everything one operation needs, or why it could not be.
 *
 * Resolved in ONE place so that "can this panel do this" has one answer. The
 * alternative — each caller checking status, then adapter, then capability, then
 * credentials — is four checks in four orders, and the one that gets skipped is
 * always the last.
 */
export type PanelOperability =
  | {
      readonly ok: true;
      readonly providerType: string;
      readonly baseUrl: string;
      readonly activation: PanelActivation;
    }
  | { readonly ok: false; readonly reason: PanelOperabilityRefusal };

/**
 * What a provisioning run reported, for the operational log and for a surface.
 *
 * Never a raw provider response. `failureMessage` is bounded and redacted by the
 * executor before it reaches here; `docs/open-questions.md` records customer- and
 * provider-supplied text reaching an operational projection as the Phase 4 hazard.
 */
export interface ProvisionAttemptReport {
  readonly operationId: OperationId;
  readonly serviceId: string;
  readonly outcome: OperationState;
  readonly failureKind: ProviderFailureKind | null;
}

/**
 * What was bought, for the order that created a service.
 *
 * A NARROW port, deliberately, for the reason the catalogue's `PanelOwnershipReader`
 * gives: the provisioning module has no business reading an order's totals, its
 * customer or its state, and handing it `OrderRepository` would also hand it
 * `transition` — the ability to settle an order from a background worker.
 *
 * It needs exactly two numbers, and it must read them from the ORDER's snapshot rather
 * than from the product: `nexa_orders_snapshot_guard` froze that snapshot at
 * confirmation, so it is the only copy that still says what the customer agreed to. A
 * product re-specified since would otherwise silently change the size of a service
 * somebody already paid for.
 */
/**
 * Whether one panel can be operated, without decrypting anything.
 *
 * A NARROW port over what `decideOperability` needs: the panel's own four fields and a
 * credential SUMMARY of three timestamps. A surface answering "can this be retried"
 * must not materialise a password to find out, and a signature that cannot receive one
 * is a stronger guarantee than a rule about not passing one.
 */
export interface PanelOperabilityReader {
  operability(
    scope: TenantContext,
    panelId: PanelId,
    type: OperationType,
    tx?: unknown,
  ): Promise<PanelOperability>;
}

/**
 * What an order froze, as the provisioner reads it: the product-shaped specification and,
 * for a trial issued from a panel's trial configuration (R1), its length in hours — null on
 * every other order.
 */
export type PurchasedSpecification = ProductSpecification & {
  readonly durationHours: number | null;
};

export interface PurchaseSnapshotReader {
  specificationFor(
    scope: TenantContext,
    orderId: OrderId,
    tx?: unknown,
  ): Promise<PurchasedSpecification | null>;
}

/**
 * Turns a string into a scannable image, for the one string a customer scans.
 *
 * The encoder is called with the EXACT subscription URL and nothing else: no label, no
 * prefix, no wrapping scheme, no query parameter this installation invented. A client
 * that scans the code imports whatever the code says, so a byte added here is a byte in
 * every customer's subscription — and one that a URL pasted from the same message would
 * not carry, which makes the two ways of importing the same service disagree.
 *
 * A port rather than a direct import of the PNG encoder because the caller is in the
 * application layer and the encoder is infrastructure, and because a test of the caller
 * should be able to assert what was encoded without decoding a PNG to find out.
 */
export interface QrCodeEncoder {
  /** A PNG. Throws a validation error for empty text or text too long to encode. */
  encode(text: string): Uint8Array;
}

/**
 * What a delivered QR is drawn from (Phase 2 item 4).
 *
 * - `PAYLOAD`: NEXA encodes `text` — the EXACT subscription URL, under the same rule as
 *   `QrCodeEncoder` — and may draw it on the tenant's QR background. Only the image's look
 *   is configurable; what the code says never is.
 * - `PROVIDER_IMAGE`: a QR image the PROVIDER produced (item 6, RickPanel, not built yet).
 *   It is delivered exactly as given: never decoded, never re-encoded, never drawn on the
 *   template, because a provider may encode more than the visible link and a NEXA-made code
 *   of the same URL would silently drop it. A later caller that has such an image passes it
 *   here instead of the link; nothing in this release does.
 */
export type DeliveryQrSource =
  | { readonly kind: 'PAYLOAD'; readonly text: string }
  | { readonly kind: 'PROVIDER_IMAGE'; readonly bytes: Uint8Array };

/** Who made the code a customer receives — for item 6's audit of the delivered QR. */
export type DeliveryQrOrigin = 'NEXA_GENERATED' | 'PROVIDER_ORIGINATED';

export interface DeliveryQrImage {
  /** A PNG. */
  readonly bytes: Uint8Array;
  readonly origin: DeliveryQrOrigin;
  /** True when the tenant's QR background was used. */
  readonly templated: boolean;
}

/**
 * The ONE seam every customer QR NEXA delivers passes through: the delivery card (purchase
 * and trial alike), a changed link, and the QR under the link view (`delivery.service.ts`).
 *
 * Tenant-scoped: the template and the background are the tenant's own. With neither
 * configured the bytes are exactly the plain QR's, as before this port existed. Throws only
 * what the plain encoder throws — text that cannot be encoded; a template that cannot be
 * used falls back to the plain QR and is never a failed delivery.
 */
export interface DeliveryQrRenderer {
  render(scope: TenantContext, source: DeliveryQrSource): Promise<DeliveryQrImage>;
}
