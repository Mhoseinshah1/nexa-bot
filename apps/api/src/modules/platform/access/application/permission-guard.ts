import {
  DIGITAL_REFUND_RECONCILIATION_JOB,
  DIGITAL_REFUND_RECONCILIATION_JOB_PERMISSION,
  errors,
  IMPERSONATION_DENIED_PERMISSIONS,
  INSTALLATION_ONLY_PERMISSIONS,
  isSystemContext,
  PLATFORM_ERROR_CODES,
  RICKPANEL_EMERGENCY_RECHARGE_JOB,
  RICKPANEL_EMERGENCY_RECHARGE_JOB_PERMISSION,
  SYSTEM_JOB_PERMISSIONS,
  type ActorContext,
  type AdminId,
  type OperationalEventInput,
  type OperationalEventRecorder,
  type PermissionKey,
  type ScopeContext,
} from '@nexa/contracts';

/**
 * The permission guard.
 *
 * Deny by default: a permission that is not granted is denied, and an unknown
 * permission is denied. Checks run in the application layer, on every call,
 * from every surface. Hiding a menu item is UX, not authorisation — in the
 * legacy system the role descriptions may never have been enforced at all
 * (UNK-ADM-001), because "enforcement" there means not drawing a button.
 *
 * There is deliberately NO actor type that skips the check. An earlier version
 * let `SYSTEM_JOB` through on the reasoning that background work is our own
 * code and therefore trusted — which was false the moment an HTTP surface
 * constructed a `SYSTEM_JOB` actor for an anonymous caller. Jobs now hold an
 * explicit, narrow permission set (`SYSTEM_JOB_PERMISSIONS`) like everyone else,
 * so a job that gains a new power gains it visibly, in a contract diff.
 *
 * Phase 1 supplies the real resolver (`AdminPermissionResolver`), backed by
 * `admins`, `roles`, `role_permissions` and per-admin overrides, and resolving
 * on every call rather than caching authority into a session. Phase 0's
 * placeholder resolver has been deleted rather than left in place: a resolver
 * that grants nothing is a correct answer when there are no admins and a
 * dangerous one the moment there are.
 */

export interface PermissionResolver {
  /**
   * The permissions this actor effectively holds in this scope.
   *
   * `tx` makes the read participate in the caller's transaction. A permission
   * re-checked under a lock must be read on the LOCKED connection: a pool read
   * neither participates in the lock nor draws from the same connection, and
   * with every pool connection held by a transaction waiting for one, the
   * process deadlocks itself.
   */
  resolve(
    scope: ScopeContext,
    actor: ActorContext,
    tx?: unknown,
  ): Promise<ReadonlySet<PermissionKey>>;
  /**
   * What an administrator holds, or WOULD hold once ACTIVE.
   *
   * Needed because re-enabling a disabled administrator restores authority, and
   * `resolve` deliberately reports a disabled one as holding nothing.
   */
  permissionsIfActive(
    scope: ScopeContext,
    adminId: AdminId,
    tx?: unknown,
  ): Promise<ReadonlySet<PermissionKey>>;
}

/**
 * Set on the error a denial throws, `true` when the guard itself wrote the
 * `access.permission_denied` event. A symbol-keyed, non-enumerable property:
 * invisible to `JSON.stringify` and to the error filter, so it never reaches a
 * client.
 */
const DENIAL_EVENT_RECORDED: unique symbol = Symbol('nexa.access.denialEventRecorded');

/**
 * Whether the guard has ALREADY recorded the operational event for this
 * denial. The single question a caller that records denials after the fact
 * has to ask, so that one refusal produces one event whichever path it took.
 */
export function denialEventRecorded(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { [DENIAL_EVENT_RECORDED]?: unknown })[DENIAL_EVENT_RECORDED] === true
  );
}

export class PermissionGuard {
  /**
   * `installationTenantId` (ADR-0039 F1): the installation tenant this process serves. The
   * keys in `INSTALLATION_ONLY_PERMISSIONS` act on the whole installation, and the seeded
   * `owner` role holds them in EVERY tenant — a hosted or reseller bot's owner included — so
   * they are dropped from every scope that is not the installation tenant's. Absent (a unit
   * test's guard) or answering null (no installation resolved yet), nobody holds them: deny
   * by default.
   */
  constructor(
    private readonly resolver: PermissionResolver,
    private readonly opsLog: OperationalEventRecorder,
    private readonly installationTenantId?: () => string | null,
  ) {}

  async check(
    scope: ScopeContext,
    actor: ActorContext,
    permission: PermissionKey,
    tx?: unknown,
  ): Promise<void> {
    const held = await this.effective(scope, actor, tx);
    if (held.has(permission)) return;

    // Every denial is an operational event — repeated denials from one actor
    // are a signal worth alerting on, and cannot be if nothing records them.
    //
    // But NOT from inside a caller's transaction. The recorder writes on the
    // pool, so recording here while the caller holds a pool connection AND the
    // tenant row lock would take a SECOND connection from the same pool. With
    // `DATABASE_POOL_MAX` concurrent denials, every connection is held by a
    // transaction waiting for a connection that will never come, and the
    // transaction never rolls back, so the tenant lock is never released
    // either: the process wedges until restart. Reproduced at pool size 1.
    //
    // The row would roll back with the denial in any case, so writing it here
    // buys nothing even when it does not deadlock. A transactional caller owns
    // recording its own denial, AFTER the transaction unwinds — the pattern
    // `AdminManagementService` uses.
    const recorded = tx === undefined;
    if (recorded) {
      await this.opsLog.record(scope, this.denialEvent(actor, permission));
    }

    const denied = errors.permissionDenied(
      PLATFORM_ERROR_CODES.PERMISSION_DENIED,
      `Missing permission "${permission}".`,
      { permission },
    );
    /*
     * The guard is the ONE authority on whether the operational event exists,
     * and it says so on the error it throws.
     *
     * `recordMutationDenial` used to write the event unconditionally, on the
     * reasoning that the guard writes nothing from inside a transaction. True,
     * and incomplete: on the PRE-transaction path — every early check in
     * panels, settings, features and notifications — the guard HAD written
     * it, so a single denied request produced two
     * `access.permission_denied` rows. That code never resolves, so an
     * operator counting denials on the alerts page counted double, permanently
     * (OQ-3D-03).
     *
     * Marking the error rather than adding a parameter, because a parameter
     * is a decision every caller has to get right and this is a decision the
     * guard has already made. A symbol so it never reaches the wire: `details`
     * is serialised into the 403 body, and this is bookkeeping, not an answer.
     */
    Object.defineProperty(denied, DENIAL_EVENT_RECORDED, { value: recorded });
    throw denied;
  }

  async has(
    scope: ScopeContext,
    actor: ActorContext,
    permission: PermissionKey,
    tx?: unknown,
  ): Promise<boolean> {
    return (await this.effective(scope, actor, tx)).has(permission);
  }

  /**
   * The operational event a denial produces.
   *
   * Exposed so a transactional caller can record the same event once its
   * transaction has unwound, rather than the guard writing it under a lock.
   */
  /*
   * `string`, not `PermissionKey`, deliberately. The guard's own denials name a catalogued
   * key, but `AdminManagementService` also records an AMPLIFICATION refusal here, and the
   * key that names is whatever the request asked to confer — possibly one the catalogue
   * never had, which is exactly what an operator reading the log needs to see verbatim.
   */
  denialEvent(actor: ActorContext, permission: string): OperationalEventInput {
    return {
      code: 'access.permission_denied',
      severity: 'WARN',
      message: `Actor ${actor.type}:${actor.id ?? 'anonymous'} was denied ${permission}.`,
      context: { permission, actorType: actor.type, actorId: actor.id, surface: actor.surface },
      ...(actor.correlationId ? { correlationId: actor.correlationId } : {}),
    };
  }

  /**
   * The actor's effective permissions, by the ONE resolution rule.
   *
   * Exposed because anything deciding what an actor may do must decide it the
   * same way `check` does. A caller that assembles its own view of an actor's
   * authority will eventually disagree with the guard, and the disagreement
   * will be the security hole.
   */
  async permissionsOf(
    scope: ScopeContext,
    actor: ActorContext,
    tx?: unknown,
  ): Promise<ReadonlySet<PermissionKey>> {
    return this.effective(scope, actor, tx);
  }

  /**
   * Permissions being DELEGATED (a role's keys), filtered by the same scope rule as `effective`:
   * the installation-only keys mean nothing outside the installation tenant, so a delegator who
   * cannot hold them there is not refused for failing to "hold" them (Codex P2, PR #448).
   */
  delegableIn<T extends PermissionKey>(scope: ScopeContext, permissions: Iterable<T>): T[] {
    const kept = this.withoutForeignInstallationKeys(scope, new Set<PermissionKey>(permissions));
    return [...permissions].filter((key) => kept.has(key));
  }

  /** The authority a re-enable would restore. See `PermissionResolver`. */
  async permissionsIfActive(
    scope: ScopeContext,
    adminId: AdminId,
    tx?: unknown,
  ): Promise<ReadonlySet<PermissionKey>> {
    return this.withoutForeignInstallationKeys(
      scope,
      await this.resolver.permissionsIfActive(scope, adminId, tx),
    );
  }

  private async effective(
    scope: ScopeContext,
    actor: ActorContext,
    tx?: unknown,
  ): Promise<ReadonlySet<PermissionKey>> {
    if (actor.type === 'SYSTEM_JOB') {
      const held = new Set<PermissionKey>(SYSTEM_JOB_PERMISSIONS);
      if (
        actor.id === DIGITAL_REFUND_RECONCILIATION_JOB &&
        actor.surface === 'WORKER' &&
        !isSystemContext(scope)
      ) {
        held.add(DIGITAL_REFUND_RECONCILIATION_JOB_PERMISSION);
      }
      if (
        actor.id === RICKPANEL_EMERGENCY_RECHARGE_JOB &&
        actor.surface === 'WORKER' &&
        !isSystemContext(scope)
      ) {
        held.add(RICKPANEL_EMERGENCY_RECHARGE_JOB_PERMISSION);
      }
      return held;
    }
    const held = this.withoutForeignInstallationKeys(
      scope,
      await this.resolver.resolve(scope, actor, tx),
    );
    if (actor.impersonation === undefined) return held;
    // Phase 6B «ورود به پنل» (ADR-0039 § 9 refinement 3): an entered session never holds
    // these, whatever the resolver answered — its admins, their permissions, panel
    // credentials, backups, restores, the creator panel. Decided HERE, the one place every
    // check passes through, so no caller can forget it.
    const kept = new Set(held);
    for (const key of IMPERSONATION_DENIED_PERMISSIONS) kept.delete(key);
    return kept;
  }

  /** ADR-0039 F1: the installation-only keys, kept only in the installation tenant's scope. */
  private withoutForeignInstallationKeys(
    scope: ScopeContext,
    held: ReadonlySet<PermissionKey>,
  ): ReadonlySet<PermissionKey> {
    const installation = this.installationTenantId?.() ?? null;
    if (
      installation !== null &&
      !isSystemContext(scope) &&
      scope.tenantId.toLowerCase() === installation.toLowerCase()
    ) {
      return held;
    }
    const kept = new Set(held);
    for (const key of INSTALLATION_ONLY_PERMISSIONS) kept.delete(key);
    return kept;
  }
}
