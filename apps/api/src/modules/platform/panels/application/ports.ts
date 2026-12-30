import type {
  MonitorDeferralReason,
  PanelActivation,
  PanelHealthState,
  PanelQrKind,
  SingboxNameMode,
  PanelStatus,
  ProviderAnnounceableCapability,
  ProviderFailureKind,
  ProviderType,
  TenantContext,
  UsernamePolicyDraft,
  UsernameStrategy,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';

/**
 * A panel, as the application sees it.
 *
 * Note what is NOT here: no ciphertext, no key id, no credential of any kind.
 * A repository method that returned one would put it within reach of a
 * response builder, and a response builder that has it will eventually send it.
 * The only way to reach a credential is `PanelCredentialReader`, which is a
 * different port with a different consumer.
 */
/**
 * Which side of the archive a listing walks.
 *
 * `LIVE` is the working fleet and every production read that is not the archive
 * browser. `ARCHIVED` is the restore path — the browser an operator reaches a
 * retired panel through, which is why it exists at all. `ALL` is neither and is
 * used only where a caller genuinely wants both, which today is the repository's
 * own paging tests; it is deliberately NOT reachable from the wire, because
 * mixing retired panels into the live list is the confusion the archive browser
 * was added to remove.
 */
export type PanelArchiveScope = 'LIVE' | 'ARCHIVED' | 'DELETED' | 'ALL';

export interface PanelRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly name: string;
  readonly providerType: ProviderType;
  readonly baseUrl: string;
  readonly status: PanelStatus;
  /**
   * The per-panel provider configuration, exactly as stored, or null when unset.
   *
   * `unknown` on purpose. The shape is per provider — `PANEL_ACTIVATION_SCHEMAS` — so
   * a repository cannot narrow it without knowing which provider this row is, and a
   * narrowing done here would be a second opinion about a schema that already exists.
   * Every reader parses it; `decideOperability` is the one that decides.
   */
  readonly activation: unknown;
  /** The operator's cap on services this panel may carry, or null for no limit. */
  readonly maxServices: number | null;
  /**
   * Which names this panel accepts for the services sold onto it.
   *
   * Always present, never optional. A panel with no policy would have to be read as
   * "whatever the caller assumes", and the two callers that matter — the customer
   * purchase step and the allocator — would assume differently. Existing panels were
   * migrated to both modes enabled on the default preset, which is exactly the
   * behaviour they had before the column existed.
   */
  readonly usernamePolicy: PanelUsernamePolicy;
  readonly archivedAt: Date | null;
  /** Deleted by an operator and recoverable; always archived as well. */
  readonly deletedAt: Date | null;
  /**
   * The operator's drain, or null when the panel takes new business (Phase C2).
   *
   * Read by `decideEligibility` and by nothing that decides an OPERATION: a drained
   * panel stays operable for every service already on it.
   */
  readonly drain: PanelDrain | null;
  /**
   * Phase C3: the balancing group, or null. Read by the draft's placement and the
   * catalogue's reach; nothing that operates an existing service reads it.
   */
  readonly balancingGroup: string | null;
  /**
   * R11 A4: «فقط فایل، بدون لینک ساب». Read by delivery, «سرویس‌های من» and the mini app
   * to keep the subscription link from a customer; nothing that operates a service reads it.
   */
  readonly filesOnlyDelivery: boolean;
  /** R11 A4: «نوع بارکد» and the sing-box refresh interval (minutes). Read by delivery. */
  readonly qrKind: PanelQrKind;
  readonly singboxIntervalMinutes: number;
  /** «نام پروفایل در sing-box»; the custom text is already trimmed, at most 64 characters. */
  readonly singboxNameMode: SingboxNameMode;
  readonly singboxNameCustom: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** When a drain began and why. Both or neither, as `panels_drain_reason_check` requires. */
export interface PanelDrain {
  readonly since: Date;
  readonly reason: string;
}

/** Which credentials a panel has, and when each was last replaced. Never the values. */
export interface PanelCredentialSummary {
  readonly usernameSetAt: Date | null;
  readonly passwordSetAt: Date | null;
  readonly apiTokenSetAt: Date | null;
}

export interface PanelHealthRecord {
  readonly state: PanelHealthState;
  readonly checkedAt: Date;
  readonly latencyMs: number;
  readonly failure: ProviderFailureKind | null;
  readonly statusCode: number | null;
  readonly providerVersion: string | null;
  readonly lastHealthyAt: Date | null;
  /**
   * v0.9.5 PR-3: the optional capabilities THIS probe announced (a custom bridge's
   * `capabilities: ["files"]`). Empty for a failed probe and for every provider whose
   * capabilities are static. Read with `panelOffersCapability`.
   */
  readonly announcedCapabilities: readonly ProviderAnnounceableCapability[];
}

/**
 * A stored health row: what the probe said, plus the two facts only the STORE
 * knows.
 *
 * Kept apart from `PanelHealthRecord`, which is what a probe PRODUCES, because
 * neither of these is something a probe can produce. The streak is a property of
 * the sequence of probes and is derived by the write itself; the identity is
 * supplied by the caller from the row it holds the lock on. A prober asked for
 * either would have to invent one, and `toHealthRecord` would need a
 * previous-row argument it has no business reading.
 */
export interface PanelHealthSnapshot extends PanelHealthRecord {
  /**
   * Consecutive probes that concluded an UNUSABLE state; zero after any that
   * did not. What `decideEligibility` applies hysteresis to.
   */
  readonly unusableStreak: number;
  /**
   * The connection identity this probe ran against, or null for a row written
   * before the column existed. What an enable may be authorised on.
   */
  readonly validatedIdentity: string | null;
}

/**
 * What a probe result did to the stored health row.
 *
 * `STALE_IGNORED` is not an error and not a no-op the caller may ignore. A
 * probe runs outside the transaction that stores it, so a slow one can finish
 * after a faster later one — an operator's manual test overtaking a background
 * probe still on the wire. The storage refuses to move `checked_at` backwards,
 * and the CALLER has to know that happened: announcing a transition to
 * `AUTH_FAILED` that was never stored would tell an operator their panel is
 * broken while the row in front of them says `HEALTHY`.
 */
export type HealthWriteOutcome = 'APPLIED' | 'STALE_IGNORED';

/**
 * The monitor's bookkeeping for one panel. Never health, never a secret.
 *
 * Separate from `PanelHealthRecord` because they answer different questions and
 * have different writers. Health is the last thing a provider said. This is
 * when the loop may look again and why it last stepped back — including for
 * panels no provider has ever answered for, which is precisely the case a
 * schedule kept on the health row could not represent.
 */
export interface PanelScheduleRecord {
  readonly nextEligibleAt: Date;
  readonly consecutiveFailures: number;
  readonly deferredReason: MonitorDeferralReason | null;
}

/** A panel with everything a surface may see about it. */
export interface PanelView {
  readonly panel: PanelRecord;
  readonly credentials: PanelCredentialSummary;
  /** Null when this panel has never been probed. Absence IS the state. */
  readonly health: PanelHealthSnapshot | null;
}

/**
 * A panel's username policy, as stored.
 *
 * Structurally `UsernamePolicyDraft` from the contracts package, and deliberately
 * re-declared rather than imported as a type alias: this is the application layer's
 * own shape, and the contract's is what the frozen evaluator reads. The `satisfies`
 * below is what stops the two drifting.
 *
 * `prefix` and `template` are null unless `strategy` uses them, which the two CHECK
 * constraints enforce one layer down. Null is a real value here and not an absence,
 * which is why this interface has no optional field.
 */
export interface PanelUsernamePolicy {
  readonly allowCustom: boolean;
  readonly allowAutomatic: boolean;
  readonly strategy: UsernameStrategy;
  readonly prefix: string | null;
  readonly template: string | null;
}

/** A compile-time assertion that the two shapes are one shape. */
export type PanelUsernamePolicyIsDraft = PanelUsernamePolicy extends UsernamePolicyDraft
  ? UsernamePolicyDraft extends PanelUsernamePolicy
    ? true
    : never
  : never;

export interface CreatePanelInput {
  readonly id: string;
  readonly name: string;
  readonly providerType: ProviderType;
  readonly baseUrl: string;
  /** The per-panel provider configuration, when the create carried one. */
  readonly activation?: PanelActivation;
  /** The cap this panel is created with. Absent means uncapped. */
  readonly maxServices?: number | null;
  /**
   * Absent means the column defaults: both modes, the default preset.
   *
   * Replaced as a WHOLE — see `panelUsernamePolicyInputSchema`. The one rule the policy
   * has is about the pair of booleans, so a half-applied policy has no meaning.
   */
  readonly usernamePolicy?: PanelUsernamePolicy;
  /**
   * From the `Clock` port, not the database's `now()`.
   *
   * `panels.updated_at` is not decoration: the monitor's discovery compares it
   * against the last probe's `checked_at` to decide that a panel was
   * reconfigured and is due again. `checked_at` comes from the clock, so if
   * this came from the database the comparison would straddle two clocks —
   * and any skew between the application and PostgreSQL would make every
   * panel either permanently due or permanently not.
   */
  readonly at: Date;
}

export interface UpdatePanelInput {
  readonly name?: string;
  readonly baseUrl?: string;
  /** Absent leaves it; `null` clears it; an object replaces it. */
  readonly activation?: PanelActivation | null;
  /** Absent leaves it; `null` removes the cap; a positive integer sets one. */
  readonly maxServices?: number | null;
  /** Absent leaves the whole policy; present replaces the whole policy. */
  readonly usernamePolicy?: PanelUsernamePolicy;
  /** Absent leaves it; `null` takes the panel out of its group; a label sets it. */
  readonly balancingGroup?: string | null;
  /** R11 A4: absent leaves it; true or false sets it. */
  readonly filesOnlyDelivery?: boolean;
  /** R11 A4: absent leaves them. */
  readonly qrKind?: PanelQrKind;
  readonly singboxIntervalMinutes?: number;
  readonly singboxNameMode?: SingboxNameMode;
  /** `null` clears the text; absent leaves it. */
  readonly singboxNameCustom?: string | null;
}

/**
 * What a credential write says about ONE credential.
 *
 * Three states, and the difference between the first two is the whole point:
 *
 *   `undefined` — not mentioned. Leave whatever is stored.
 *   `null`      — remove it. A deliberate act.
 *   a value     — replace it.
 *
 * An operator editing a panel's name must not erase its password by not
 * mentioning it, and an operator who means to remove a credential must be able
 * to say so. A shape that could not tell those apart would have to pick one,
 * and either choice is a data-loss bug for the other case.
 */
/**
 * Where a page of panels ended: the ordering key, not an offset.
 *
 * `(name, id)` is the total order the list is scanned in. Encoded opaquely at
 * the HTTP boundary so a caller cannot come to depend on an ordering the API
 * has not promised.
 */
/**
 * The keyset position, on an IMMUTABLE key.
 *
 * `(created_at, id)`, not `(name, id)`. A cursor ordered by a column an
 * operator can edit is not a stable traversal: rename a panel already returned
 * to a value after the cursor and it comes back on a later page; rename one not
 * yet reached to a value before it and it is never returned at all. Neither
 * needs a malformed cursor or a concurrent request — an ordinary rename between
 * two page fetches does it.
 *
 * `created_at` is set once by the database default and no code path writes it
 * again; `id` breaks ties, so the order is total. The list is therefore in
 * creation order rather than alphabetical, which is a deliberate trade: the API
 * has never promised an ordering, and a caller that needs alphabetical wants a
 * sort over a page rather than a cursor over a mutable column.
 */
export interface PanelCursor {
  /**
   * The stored `created_at`, as PostgreSQL's own text, NEVER as a `Date`.
   *
   * `timestamptz` keeps microseconds and a JavaScript `Date` keeps
   * milliseconds, and the driver TRUNCATES rather than rounds. A cursor built
   * from a `Date` is therefore strictly BELOW the row it was built from
   * whenever that row's microseconds are non-zero, so the tuple comparison
   * lets that row back in: one duplicate per page boundary, and at `limit=1` a
   * traversal that never ends because every page returns the same row and
   * hands back the same cursor.
   *
   * Nothing about that depends on a bug elsewhere. `created_at` defaults to
   * `now()`, which has microseconds; the service happens to pass a
   * millisecond `Clock.now()` today, so the only rows with microseconds are
   * the ones a restore, an import, a fixture or an ops script created — which
   * is exactly the set nobody would think to test.
   *
   * Carried as text in the format `to_char` renders it, compared with an
   * explicit `::timestamptz`, so the value that comes out is the value that
   * goes back in.
   */
  readonly createdAt: string;
  readonly id: string;
}

export type CredentialWrite = string | null | undefined;

export interface PanelCredentialWrite {
  readonly username: CredentialWrite;
  readonly password: CredentialWrite;
  readonly apiToken: CredentialWrite;
}

/**
 * Panels, always within a tenant.
 *
 * EVERY method takes a `TenantContext` and every query filters on it. Not one
 * of them resolves a panel by id alone — a panel id is a UUID an operator can
 * see, and "the caller knows the id" is not an authorization decision. A method
 * that took only an id would be one call site away from a cross-tenant read,
 * and the call site that made that mistake would look exactly like the ones
 * that did not.
 */
export interface PanelRepository {
  /**
   * Reads take an OPTIONAL transaction, and a caller inside one must pass it.
   *
   * Not a convenience: a read on the pool from inside a transaction holds one
   * connection while asking for another, which deadlocks the pool under
   * concurrency rather than merely being slow.
   */
  list(
    scope: TenantContext,
    options: { archived: PanelArchiveScope; limit?: number; cursor?: PanelCursor | null },
    tx?: TransactionScope,
  ): Promise<{ panels: PanelView[]; nextCursor: PanelCursor | null }>;
  find(
    scope: TenantContext,
    panelId: string,
    tx?: TransactionScope,
    lock?: boolean,
  ): Promise<PanelView | null>;
  /**
   * The same, for many panels at once. Absent ids are simply missing.
   *
   * Exists because the catalogue asks whether EVERY product's panel may be sold
   * onto, and a `find` per product is one round trip per row on a page — the
   * N+1 the panel list's own keyset index exists to avoid one query over.
   */
  findMany(
    scope: TenantContext,
    panelIds: readonly string[],
    tx?: TransactionScope,
  ): Promise<PanelView[]>;
  /**
   * Takes the panel's row lock for the rest of the transaction.
   *
   * THE serialization point for everything a probe's answer depends on. A
   * probe reads the panel and its credentials, spends up to the HTTP timeout on
   * the wire, and then writes health and a schedule; an operator can rotate a
   * credential in between. Comparing the configuration again before writing is
   * a check-then-write race unless the comparison and the write cannot be
   * interleaved — so both sides take this lock FIRST, and there is exactly one
   * of them, so there is no order in which to deadlock.
   *
   * Under READ COMMITTED a `SELECT ... FOR UPDATE` that waits on a concurrent
   * writer re-reads the row once that writer commits, which is what makes the
   * configuration comparison after this call see the rotation rather than the
   * snapshot the probe started from.
   *
   * It also makes the health row read after it the row a write will actually
   * replace: no other prober can be between this transaction's read and its
   * write, because it is holding the lock they all queue on.
   */
  lockPanel(scope: TenantContext, panelId: string, tx: TransactionScope): Promise<boolean>;
  create(scope: TenantContext, input: CreatePanelInput, tx: TransactionScope): Promise<PanelRecord>;
  /** Returns null when no panel of this tenant has that id. */
  update(
    scope: TenantContext,
    panelId: string,
    input: UpdatePanelInput,
    /** From the `Clock` port. See `CreatePanelInput.at`. */
    at: Date,
    tx: TransactionScope,
  ): Promise<PanelRecord | null>;
  setStatus(
    scope: TenantContext,
    panelId: string,
    status: PanelStatus,
    at: Date,
    tx: TransactionScope,
    /**
     * A replacement name, applied in the SAME statement as the status.
     *
     * Two statements would put the row through an intermediate state that the
     * partial unique index rejects: flipping to a live status while the row
     * still carries the name another panel took collides on
     * `panels_tenant_name_live_key` before the rename can run. One UPDATE has
     * no such moment.
     */
    name?: string,
  ): Promise<PanelRecord | null>;
  /**
   * Set or clear the drain, in the caller's transaction, which holds the panel's
   * lock. Null when no panel of this tenant has that id. Touches nothing but the
   * two drain columns and `updated_at`.
   */
  setDrain(
    scope: TenantContext,
    panelId: string,
    drain: PanelDrain | null,
    at: Date,
    tx: TransactionScope,
  ): Promise<PanelRecord | null>;
  /**
   * Phase C3: this tenant's LIVE (not archived) panels in one balancing group, each as a
   * view. Bounded by the group, which an operator builds by hand.
   */
  groupMembers(scope: TenantContext, group: string, tx?: TransactionScope): Promise<PanelView[]>;
  /**
   * Phase C3: every LIVE grouped panel of this tenant, as the three facts the catalogue's
   * reach needs. Served by the partial `panels_tenant_balancing_group_idx`.
   */
  groupedPanels(
    scope: TenantContext,
    tx?: TransactionScope,
  ): Promise<{ id: string; group: string; providerType: string; status: PanelStatus }[]>;
  /** Whether a LIVE panel of this tenant already uses the name. */
  nameTaken(
    scope: TenantContext,
    name: string,
    exceptPanelId: string | null,
    tx?: TransactionScope,
  ): Promise<boolean>;
  /**
   * Stores a probe result, and says whether it was actually applied.
   *
   * Refuses to move `checked_at` backwards, so a slow probe finishing after a
   * faster later one is discarded rather than replacing a fresh verdict with a
   * stale one. The return value is not decoration: the caller announces
   * transitions, and announcing one for a result the database threw away would
   * tell an operator something the row in front of them contradicts.
   */
  recordHealth(
    scope: TenantContext,
    panelId: string,
    health: PanelHealthRecord,
    /**
     * The connection identity the probe ran against, from the row the caller
     * holds the lock on.
     *
     * Written on EVERY probe, not only a successful one, because it records
     * which configuration was tested and not whether the test passed. What an
     * enable needs — that the test both passed and ran against what the panel
     * is now — is two conditions, and folding them into one column would make a
     * failed probe indistinguishable from no probe at all.
     */
    validatedIdentity: string,
    tx: TransactionScope,
  ): Promise<HealthWriteOutcome>;
  /** The monitor's bookkeeping for one panel, or null if it has no schedule row. */
  readSchedule(
    scope: TenantContext,
    panelId: string,
    tx?: TransactionScope,
  ): Promise<PanelScheduleRecord | null>;
  /**
   * Moves a panel's next eligible moment, and the tenant's lower bound with it.
   *
   * One call for every reason the loop steps away from a panel: a probe that
   * produced health, a deferral that did not, and an operator edit that makes
   * it due at once. `deferredReason` is null exactly when a probe happened.
   *
   * The tenant's rotation row is updated in the same statement, downward only
   * (`LEAST`), which is what keeps the fairness bound a lower bound and never a
   * missed tenant.
   */
  scheduleNext(
    scope: TenantContext,
    panelId: string,
    next: {
      readonly nextEligibleAt: Date;
      readonly consecutiveFailures: number;
      readonly deferredReason: MonitorDeferralReason | null;
      readonly at: Date;
    },
    tx: TransactionScope,
  ): Promise<void>;
  /**
   * Makes a panel eligible immediately, or never.
   *
   * `'ELIGIBLE_NOW'` is what an operator edit earns — a replaced credential, a
   * corrected address, a re-enabled panel — so a fix is measured now rather
   * than after a backoff the fix invalidated. `'SUSPENDED'` is what leaving
   * `ACTIVE` earns, and it is the discovery query's real status filter: a
   * `DISABLED` panel is not skipped by the scan, it is outside the range the
   * scan reads.
   *
   * Called inside the transaction that changes the panel, so the schedule can
   * never disagree with the row it describes.
   */
  setScheduleEligibility(
    scope: TenantContext,
    panelId: string,
    eligibility: 'ELIGIBLE_NOW' | 'SUSPENDED',
    at: Date,
    tx: TransactionScope,
  ): Promise<void>;
  /**
   * Take the right to probe this panel, or report that somebody else holds it.
   *
   * True means this caller may make the network call. False means a probe of
   * the SAME configuration started AFTER `notClaimedSince` — either it is still
   * running or it finished recently enough that repeating it would be a way to
   * hammer the provider, and the caller must return the stored result instead
   * of making another.
   *
   * A `notClaimedSince` of `at` itself therefore always grants the claim, which
   * is how a suite that is testing something else asks for no throttling at
   * all. Nothing in production can produce that: the cooldown is floored well
   * above zero at both the schema and the container.
   *
   * Deliberately NOT inside the caller's transaction, and deliberately one
   * statement. The point is that a second request finds the claim immediately;
   * a claim held open in an uncommitted transaction would be invisible to it,
   * and every concurrent probe would proceed. Whether the claim is granted must
   * be decided by the database, not by the process, because two API containers
   * share the panel and nothing else.
   *
   * `configuration` is an opaque digest. A claim taken under one configuration
   * never blocks a probe of a different one: replacing a credential or an
   * address is exactly when an operator needs an answer now.
   */
  claimProbe(
    scope: TenantContext,
    panelId: string,
    configuration: string,
    at: Date,
    notClaimedSince: Date,
    tx?: TransactionScope,
  ): Promise<boolean>;
  /**
   * Take one unit of this tenant's outbound-probe capacity, or report that
   * none is left and when one will be.
   *
   * A token bucket per tenant, in the database, computed and taken in ONE
   * statement under the row lock — so every API process shares the same
   * bound and two of them racing for the last token cannot both get it. The
   * bucket knows nothing about panels or configurations: it is the bound the
   * per-panel cooldown cannot provide, precisely because that cooldown is
   * reset by a configuration change on purpose.
   *
   * Run inside the same transaction as `claimProbe`, after it. If this is
   * refused the caller rolls the transaction back, so a panel claim is never
   * left recorded for a probe that did not happen; and because the claim runs
   * first, a request the cooldown merely replays never reaches here and never
   * spends capacity.
   */
  /**
   * Takes one token from the tenant's bucket, atomically.
   *
   * `reserve` is the number of tokens the caller must leave behind: 0 for an
   * operator, positive for the background monitor, so background work cannot
   * spend a tenant's last capacity and lock an operator out of their own
   * "Test connection" button. One bucket, one bound, two floors.
   */
  takeProbeBudget(
    scope: TenantContext,
    bucket: ProbeBudget,
    at: Date,
    tx: TransactionScope,
    reserve?: number,
  ): Promise<{ permitted: true; remaining: number } | { permitted: false; retryAfterMs: number }>;
}

/** One panel the monitor may consider, named with the tenant that owns it. */
export interface DuePanel {
  readonly tenantId: string;
  readonly panelId: string;
}

/**
 * Finding the panels a background probe is due for, across every tenant.
 *
 * A SEPARATE port from `PanelRepository`, and the only deliberately
 * cross-tenant read in this module. Every method on that repository takes a
 * `TenantContext` and filters on it; making one of them optional-tenant would
 * put a cross-tenant read one forgotten argument away from every call site that
 * lists panels.
 *
 * What it returns is a pair of identifiers. No name, no address, no credential,
 * no health. The monitor takes each `tenantId`, builds a `TenantContext` from
 * it, and does everything else through the ordinary tenant-scoped repository —
 * so the cross-tenant surface is two queries returning two columns, and nothing
 * downstream of them is cross-tenant at all.
 *
 * **Why two calls and not one.** The work a tick does must be bounded by the
 * batch size, not by how many panels are due on the installation. The first
 * Phase 3C design ranked every due panel with a window function and then took
 * fifty; on a hundred thousand due panels that is a hundred thousand rows
 * ranked and sorted, every thirty seconds, to probe fifty. Claiming the tenants
 * first turns the second query into one bounded index range scan PER CLAIMED
 * TENANT, and the per-tenant share is computed from how many were actually
 * claimed — so a single-tenant installation still gets the whole batch, and a
 * hundred-tenant one still gets fairness.
 */
export interface PanelMonitorRepository {
  /**
   * Takes a turn for up to `limit` tenants that have at least one eligible
   * panel, least recently served first.
   *
   * Atomic and exclusive: the claim moves `last_served_at` strictly forward
   * under `FOR UPDATE SKIP LOCKED`, and takes a tenant only if the turn it
   * locked is still the one its snapshot ordered by — so two monitor replicas
   * take DISJOINT tenant sets instead of both working the same one, and a
   * loser moves on to the next tenant rather than coming back short. That is
   * what makes fairness a property of the installation rather than of one
   * process.
   *
   * Every claimed tenant's turn is spent whether or not it turns out to have
   * work — the bound is a lower bound, so a claim that finds nothing is the
   * price of never missing a tenant, and `refreshTenantBounds` repairs it.
   */
  claimTenants(now: Date, limit: number): Promise<string[]>;
  /**
   * The eligible panels of already-claimed tenants: at most `perTenant` each,
   * at most `batchSize` in total, earliest first.
   *
   * One index range scan per tenant, each stopped by `perTenant`. Nothing here
   * reads a row it does not return.
   */
  dueForTenants(
    tenantIds: readonly string[],
    now: Date,
    perTenant: number,
    batchSize: number,
  ): Promise<DuePanel[]>;
  /**
   * Recomputes the claimed tenants' lower bounds from their own schedules.
   *
   * The self-healing half of keeping the bound cheap. Writes move it down with
   * a `LEAST` and never up, so it drifts earlier than the truth; this puts it
   * back, one index-ordered lookup per tenant. Without it a tenant whose panels
   * are all far in the future would be claimed on every tick for ever, spending
   * a fairness slot to discover it has nothing to do.
   */
  refreshTenantBounds(tenantIds: readonly string[]): Promise<void>;
  /**
   * Creates the scheduler rows for any panel that has none.
   *
   * Migration 0022's backfill runs exactly once, and that is not enough. A
   * failed update can apply 0022 and then roll the APPLICATION back without
   * rolling the database back — which is the supported shape, because
   * `botctl rollback` deliberately never restores the database. The older
   * release knows nothing about `panel_monitor_schedule`, so any panel it
   * creates has no row; rolling forward again does not re-run a migration
   * already in the journal. The discovery scan reads only the schedule, so
   * that panel is silently never monitored — until some later operator edit
   * happens to write its row.
   *
   * Idempotent and safe to run from every replica: it inserts only what is
   * missing. Run at startup, which is exactly when the rollback-and-forward
   * sequence ends.
   */
  reconcileSchedules(now: Date): Promise<number>;
  /** The installation's total ACTIVE panel population, for the global scheduler bound. */
  activePanelCount(): Promise<number>;
  /**
   * Tenants whose ACTIVE panel population exceeds their own BUDGET ceiling.
   *
   * Per-tenant, and only the budget dimension. The scheduler ceiling is
   * installation-global and is assessed against the total, not against each
   * tenant — applying it per tenant is how a hundred tenants of twenty panels
   * each pass every check while the loop cannot start their two thousand
   * panels inside one interval.
   *
   * The freshness window is a promise with two bounds: the cadence must fit
   * inside it (checked at boot) and the tenant's probe bucket must be able to
   * complete that many probes per interval (this). Only the first was ever
   * checked, so an installation with hundreds of panels under one tenant
   * reported most of them stale while every configuration validated.
   *
   * One grouped aggregate over ACTIVE panels, run once at startup rather than
   * per tick — the supported population changes when panels are added, not
   * every thirty seconds.
   */
  overBudgetTenants(sustainablePerTenant: number): Promise<{ tenantId: string; panels: number }[]>;
}

/** The tenant-wide bound on real outbound probes: a bucket's size and refill. */
export interface ProbeBudget {
  /** Tokens the bucket holds when full; also the largest burst. */
  readonly capacity: number;
  /** Tokens added per millisecond, continuously. `capacity / window` for "N per window". */
  readonly refillPerMs: number;
}

/**
 * Reading and writing the encrypted half.
 *
 * A separate port from `PanelRepository` deliberately. The repository is used
 * by every read path; this one is used by exactly two callers — the probe,
 * which needs the values, and the credential write, which replaces them. A
 * single port carrying both would put `readCredentials` in scope everywhere a
 * panel is listed.
 */
export interface PanelCredentialStore {
  /**
   * The decrypted credentials for one panel, or null when none are set.
   *
   * The only function in the codebase that produces a panel credential in
   * plaintext. It is never called from a surface, never logged, and its result
   * never enters a response, an audit payload or a health record.
   */
  read(
    scope: TenantContext,
    panelId: string,
    expectedBaseUrl: string,
  ): Promise<{ username: string | null; password: string | null; apiToken: string | null } | null>;
  /** Applies a partial write. Absent fields are left alone; nulls are removed. */
  write(
    scope: TenantContext,
    panelId: string,
    write: PanelCredentialWrite,
    at: Date,
    tx: TransactionScope,
  ): Promise<PanelCredentialSummary>;
}

/**
 * Carries this panel's username holds to the namespace its new address belongs to.
 *
 * A PORT and not a direct call, because the rows live in commerce and this module
 * is what commerce depends on — the import would run the wrong way. The panels side
 * states what it needs; the side that owns `service_username_reservations`
 * implements it, and the namespace key is derived there, by the one function that
 * derives it for the allocator too.
 *
 * ## Why an address change has to touch them at all
 *
 * `namespace_key` is provider plus host, deliberately NOT the panel: two panels
 * pointing at one machine share its account namespace, which is the whole reason the
 * key is not simply `panel_id`. It is frozen when the hold is written, so an address
 * change silently moves the panel out from under every name it is holding — the
 * holds keep counting against the OLD host while settlement creates accounts on the
 * new one. A name another panel already holds at the destination can then be taken a
 * second time, and the two orders meet on the machine, after both have paid.
 *
 * FUNDED holds move too. A funded name is one an account exists under, and the
 * conservative reading is the correct one here: after the move, that name must not be
 * handed to anybody else at the new address either.
 *
 * It throws `PANEL_NAMESPACE_CONFLICT` rather than skipping the colliding row — the
 * unique index is the guarantee, and a rebind that dropped what it could not move
 * would be the guarantee quietly not holding.
 */
export interface PanelNamespaceRebinder {
  /** How many holds moved. Zero is the ordinary case: most panels hold none. */
  rebind(
    scope: TenantContext,
    input: {
      readonly panelId: string;
      readonly providerType: ProviderType;
      /** The address the panel is moving TO, already validated and normalised. */
      readonly baseUrl: string;
    },
    tx: TransactionScope,
  ): Promise<number>;
}
