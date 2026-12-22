import type {
  Admin,
  AdminId,
  AdminSession,
  AdminSessionId,
  AdminStatus,
  PermissionKey,
  PermissionOverride,
  Role,
  RoleId,
  ScopeContext,
  TenantContext,
  TenantStatus,
} from '@nexa/contracts';

/**
 * Ports owned by the identity module.
 *
 * The application layer declares what it needs; infrastructure implements it
 * and depends inward. Nothing here knows about Drizzle, and every method takes
 * a `ScopeContext` — a repository call without a tenant does not compile.
 */

/** An admin plus the credential material only the auth service may see. */
export interface AdminCredentials {
  readonly admin: Admin;
  readonly passwordHash: string;
}

export interface AdminRepository {
  /**
   * Credential lookup for login. Tenant-scoped like everything else: a username
   * is unique within a tenant, never across the installation.
   */
  findCredentialsByUsername(
    scope: ScopeContext,
    username: string,
  ): Promise<AdminCredentials | null>;
  /**
   * `tx` is not optional decoration. A read taken after the tenant lock but on
   * the POOL does not participate in that lock's serialisation: it can observe
   * a different snapshot from the one the transaction is about to write into,
   * which is exactly the stale-state decision the lock exists to prevent.
   */
  findById(scope: ScopeContext, id: AdminId, tx?: unknown): Promise<Admin | null>;
  findByTelegramUserId(
    scope: ScopeContext,
    telegramUserId: string,
    tx?: unknown,
  ): Promise<Admin | null>;
  /**
   * Existence check by username, without the credential.
   *
   * Separate from `findCredentialsByUsername` so a uniqueness check never pulls
   * a password hash into scope it has no use for.
   */
  findByUsername(scope: ScopeContext, username: string, tx?: unknown): Promise<Admin | null>;
  list(scope: ScopeContext, tx?: unknown): Promise<Admin[]>;
  roleKeysFor(scope: ScopeContext, id: AdminId, tx?: unknown): Promise<string[]>;
  /** Role keys for many admins at once, so listing is not N+1. */
  roleKeysForAll(scope: ScopeContext, ids: readonly AdminId[]): Promise<Map<string, string[]>>;
  create(
    scope: ScopeContext,
    input: {
      readonly id: AdminId;
      readonly username: string;
      readonly displayName: string;
      readonly passwordHash: string;
      readonly telegramUserId: string | null;
      readonly now: Date;
    },
    tx?: unknown,
  ): Promise<void>;
  setStatus(
    scope: ScopeContext,
    id: AdminId,
    status: AdminStatus,
    now: Date,
    tx?: unknown,
  ): Promise<void>;
  /**
   * Binds a Telegram account to this administrator, or removes the binding (Phase 5T).
   *
   * One column, and `admins_tenant_telegram_key` is what makes an account bind to at
   * most one administrator per tenant. `null` revokes; the administrator, their roles
   * and their Web Admin access are untouched, which is the whole point of keeping this
   * as a binding rather than a second kind of administrator.
   */
  setTelegramUserId(
    scope: ScopeContext,
    id: AdminId,
    telegramUserId: string | null,
    now: Date,
    tx?: unknown,
  ): Promise<void>;
  /**
   * Every administrator in this tenant that HAS a Telegram binding.
   *
   * Its own query rather than `list()` filtered in memory: the section that renders it
   * is bounded and the predicate belongs in SQL, for the reason the management scope
   * states — a limit applied after a filter in the process is a page of the wrong rows.
   */
  listTelegramBound(scope: ScopeContext, tx?: unknown): Promise<Admin[]>;
  /**
   * Compare-and-set on the password hash.
   *
   * Returns false when the stored hash is no longer `expectedHash` — i.e. the
   * password changed between the moment this request verified it and the moment
   * it tried to write. The caller must then abort everything, because a request
   * that validated against a superseded credential has no authority to replace
   * the current one.
   *
   * This is what makes rotation safe WITHOUT holding a transaction open across
   * scrypt. Verification and hashing stay outside the transaction, where they
   * belong; the check that the world did not move happens atomically in the
   * UPDATE's own predicate.
   */
  compareAndSetPasswordHash(
    scope: ScopeContext,
    id: AdminId,
    expectedHash: string,
    newHash: string,
    now: Date,
    tx?: unknown,
  ): Promise<boolean>;
  /**
   * Locks the admin row and reports whether its password hash is still the one
   * given. False means the credential this request verified has been replaced.
   *
   * `FOR UPDATE` is what makes it a decision rather than an observation: it
   * serialises against the rotation's own compare-and-set, so whichever runs
   * first, the other sees the committed outcome instead of a snapshot.
   */
  lockIfPasswordHashMatches(
    scope: ScopeContext,
    id: AdminId,
    expectedHash: string,
    tx: unknown,
  ): Promise<boolean>;
  /**
   * Unconditional write, for the two paths with nothing to compare against:
   * installation bootstrap, and rehashing a verified password at a raised cost
   * factor. Never use it for a rotation — that is what the CAS above is for.
   */
  setPasswordHash(
    scope: ScopeContext,
    id: AdminId,
    hash: string,
    now: Date,
    tx?: unknown,
  ): Promise<void>;
  recordLogin(scope: ScopeContext, id: AdminId, now: Date, tx?: unknown): Promise<void>;
  /**
   * Locks an ACTIVE administrator's row and returns its current password hash, or null
   * when the administrator is gone or not active (Phase D2).
   *
   * The second factor's writes — completing a login challenge, enrolling, activating,
   * disabling — take this lock so they serialise against a password rotation and a
   * login on the same account: a challenge minted from a password that was rotated
   * since is refused, and a factor activated while a login runs is seen by it.
   */
  lockActiveCredential(scope: ScopeContext, id: AdminId, tx: unknown): Promise<string | null>;
  /**
   * Locks the tenant row for the duration of the transaction.
   *
   * Owner protection counts rows, and a count is only a decision if nothing can
   * change underneath it: without this, two transactions each disabling a
   * different owner both count two and both commit. The database trigger is a
   * backstop for a forgotten call, not a substitute for this lock.
   */
  /**
   * Holds the tenant's status still for a reader, and returns it. `FOR SHARE`,
   * so concurrent readers do not queue behind one another.
   */
  lockTenantForRead(scope: ScopeContext, tx: unknown): Promise<TenantStatus>;
  lockTenantForAdminChange(scope: ScopeContext, tx: unknown): Promise<TenantStatus>;
  /** Active admins holding the owner role. The number the guards defend. */
  countActiveOwners(scope: ScopeContext, tx?: unknown): Promise<number>;
}

export interface RoleRepository {
  list(scope: ScopeContext, tx?: unknown): Promise<Role[]>;
  findByKey(scope: ScopeContext, key: string, tx?: unknown): Promise<Role | null>;
  /** Seeds the frozen ROLE_SEEDS for a tenant. Idempotent. */
  ensureSystemRoles(scope: ScopeContext, tx?: unknown): Promise<void>;
  setAdminRoles(
    scope: ScopeContext,
    adminId: AdminId,
    roleIds: readonly RoleId[],
    assignedBy: AdminId | null,
    tx?: unknown,
  ): Promise<void>;
  permissionsForAdmin(
    scope: ScopeContext,
    adminId: AdminId,
    tx?: unknown,
  ): Promise<PermissionKey[]>;
  overridesForAdmin(
    scope: ScopeContext,
    adminId: AdminId,
    tx?: unknown,
  ): Promise<PermissionOverride[]>;
  /** W16: replaces every override the administrator has on this one permission. */
  replaceOverride(
    scope: ScopeContext,
    adminId: AdminId,
    override: PermissionOverride,
    createdBy: AdminId | null,
    now: Date,
    tx: unknown,
  ): Promise<void>;
  removeOverrides(
    scope: ScopeContext,
    adminId: AdminId,
    permissionKey: PermissionKey,
    tx: unknown,
  ): Promise<void>;
}

/**
 * Phase 6B «ورود به پنل»: who entered a session, as its row records it — the installation
 * owner's admin id and the «میزبانی‌ها» section session it ends with. Null on every ordinary
 * session.
 */
export interface SessionImpersonationMark {
  readonly byAdminId: string;
  readonly hostingSessionId: string;
}

/** A session as the token lookup reads it: the contract's view plus its entered mark. */
export interface StoredAdminSession extends AdminSession {
  readonly impersonation: SessionImpersonationMark | null;
}

export interface SessionRepository {
  create(
    scope: ScopeContext,
    session: {
      readonly id: AdminSessionId;
      readonly adminId: AdminId;
      readonly tokenHash: string;
      readonly issuedAt: Date;
      readonly expiresAt: Date;
      readonly ip: string | null;
      readonly userAgent: string | null;
      /** Phase 6B: only the enter redemption sets it. */
      readonly impersonation?: SessionImpersonationMark;
    },
    tx?: unknown,
  ): Promise<void>;
  /**
   * Resolves a presented token. Unscoped by necessity — the token is presented
   * before any tenant is known, and the tenant comes OUT of this lookup. It is
   * the one place that is allowed to be, and it returns the tenant so every
   * subsequent call is scoped.
   */
  findByTokenHash(tokenHash: string): Promise<StoredAdminSession | null>;
  /**
   * Whether this session is still live at this instant.
   *
   * Takes `tx` because its whole purpose is to be re-asked on the LOCKED
   * connection, inside the transaction a mutation is about to commit in: the
   * validity established when the request arrived is a snapshot, and a logout
   * or a password rotation can revoke it while the request is still working.
   */
  isLive(scope: ScopeContext, id: AdminSessionId, now: Date, tx?: unknown): Promise<boolean>;
  touch(id: AdminSessionId, now: Date): Promise<void>;
  /**
   * The sessions one administrator currently holds. Live ones only.
   *
   * Revoked and expired rows are excluded in the QUERY rather than filtered
   * afterwards, for the reason every bounded read here gives: a limit applied
   * after the filter returns the newest live sessions, and a limit applied
   * before it returns whatever the table happened to order first — which on an
   * account with a long history is a page of dead rows and an operator
   * concluding nobody is logged in.
   *
   * No token and no token hash in the projection. There is no use for either
   * above this port, and a hash that reaches a response builder is a hash that
   * eventually reaches a response.
   */
  listForAdmin(
    scope: ScopeContext,
    adminId: AdminId,
    now: Date,
    limit: number,
    tx?: unknown,
  ): Promise<
    readonly {
      readonly id: AdminSessionId;
      readonly issuedAt: Date;
      readonly expiresAt: Date;
      readonly lastSeenAt: Date;
      readonly ip: string | null;
      readonly userAgent: string | null;
    }[]
  >;
  revoke(id: AdminSessionId, now: Date, reason: string, tx?: unknown): Promise<void>;
  /**
   * Revokes ONE live session, only if it belongs to this administrator (Phase D2).
   * Returns 'REVOKED', 'ALREADY_ENDED' for one of theirs that is revoked or expired,
   * or 'NOT_FOUND' — which is also the answer for another administrator's session, so
   * an id is not an oracle for whose it is.
   */
  revokeOwn(
    scope: ScopeContext,
    adminId: AdminId,
    id: AdminSessionId,
    now: Date,
    reason: string,
    tx?: unknown,
  ): Promise<'REVOKED' | 'ALREADY_ENDED' | 'NOT_FOUND'>;
  /** Every live session of this administrator except `keep`. Returns how many ended. */
  revokeOthersForAdmin(
    scope: ScopeContext,
    adminId: AdminId,
    keep: AdminSessionId,
    now: Date,
    reason: string,
    tx?: unknown,
  ): Promise<number>;
  revokeAllForAdmin(
    scope: ScopeContext,
    adminId: AdminId,
    now: Date,
    reason: string,
    tx?: unknown,
  ): Promise<number>;
  /**
   * Retention. Bounded, because worker housekeeping drains it in batches.
   *
   * Declared on the port because it had none and no caller either: a method
   * that only the adapter knew about is a cleanup nothing performs, and the
   * table grew for the life of the installation.
   */
  purgeExpiredBefore(cutoff: Date, limit: number): Promise<number>;
}

/** The durable login throttle. Keyed by subject, never by admin id. */
export const THROTTLE_SUBJECTS = ['USERNAME', 'IP'] as const;
export type ThrottleSubjectKind = (typeof THROTTLE_SUBJECTS)[number];

export interface ThrottleState {
  readonly failedCount: number;
  readonly lockedUntil: Date | null;
  /**
   * The counting period this state belongs to.
   *
   * Carried so a release can name the reservation it is returning. A login can
   * sit in the KDF longer than the throttle window allows for — 30 seconds is
   * the configured minimum and a saturated crypto pool can exceed it — and by
   * the time it releases, a later attempt may have started a new period. An
   * unconditional decrement would then take away the later attempt instead,
   * and could clear the lock that attempt had just established.
   */
  readonly windowStartedAt: Date;
}

export interface LoginThrottleRepository {
  find(
    scope: ScopeContext,
    kind: ThrottleSubjectKind,
    subject: string,
  ): Promise<ThrottleState | null>;
  /**
   * Counts an attempt BEFORE it is verified, advancing or resetting the window.
   *
   * Reserved rather than recorded afterwards, because the verification in
   * between is a deliberately slow, memory-heavy KDF. Counting only failures
   * meant a concurrent burst all passed the pre-check while the counters were
   * empty and every one of them queued a production-cost derivation — an
   * unauthenticated caller could saturate the crypto pool long after the
   * configured limit had been crossed. Reserving makes the Nth request in a
   * burst see its own increment and be refused before hashing.
   */
  reserveAttempt(
    scope: ScopeContext,
    kind: ThrottleSubjectKind,
    subject: string,
    now: Date,
    policy: { windowSeconds: number; maxAttempts: number; lockoutSeconds: number },
  ): Promise<ThrottleState>;
  /**
   * Gives back one reserved attempt without erasing earlier failures.
   *
   * Used for the IP subject on a successful login. Clearing it outright would
   * let anyone holding one valid account spray guesses across administrator
   * names and periodically reset the breadth limiter by signing into their own.
   *
   * `maxAttempts` is needed because the reservation being returned may be the
   * one that ESTABLISHED a lockout — the attempt that reaches the limit is
   * still verified, and it can succeed. Returning the count while leaving the
   * lock would refuse every administrator behind that IP for the full lockout
   * on the strength of a login that worked. The lock is therefore lifted when,
   * and only when, the returned count falls back below the limit.
   */
  releaseAttempt(
    scope: ScopeContext,
    kind: ThrottleSubjectKind,
    subject: string,
    maxAttempts: number,
    reservedWindowStartedAt: Date,
    tx?: unknown,
  ): Promise<void>;
  /**
   * Deletes rows whose counting window AND lockout are both over.
   *
   * Every previously unseen username or IP inserts a durable row, and an
   * expired one is only ever reset when that exact subject is used again — so
   * an unauthenticated caller submitting an endless stream of distinct
   * usernames, or arriving from a rotating IPv6 range, grows this table
   * without bound. Nothing else ever removes those rows. Bounded per call, so
   * a sweep cannot become a long-running delete.
   */
  purgeExpired(now: Date, olderThanSeconds: number, limit: number): Promise<number>;
  /** Erases a subject's counter entirely. For the USERNAME that just succeeded. */
  clear(
    scope: ScopeContext,
    kind: ThrottleSubjectKind,
    subject: string,
    tx?: unknown,
  ): Promise<void>;
}

/**
 * Was this installation's first owner created by the installer's bootstrap?
 *
 * Reads the one row `BootstrapOwnerService` writes inside the same transaction
 * as the owner. It exists because "there is an administrator" and "this
 * installation bootstrapped itself" are different facts, and only the second
 * one makes it safe for the installer to carry on past a step it has already
 * completed.
 *
 * A module-local port rather than a read on `AuditWriter`: the contract's audit
 * port is write-only on purpose, and widening a frozen interface to answer one
 * installer question is the wrong trade.
 */
export interface BootstrapRecordReader {
  /**
   * True when an `admin.bootstrap` audit record exists for this tenant.
   *
   * `TenantContext`, not `ScopeContext`: a system-scoped read would compare the
   * tenant column against NULL and match nothing, silently answering "no
   * bootstrap" for every installation. The type refuses the call instead.
   */
  wasBootstrapped(scope: TenantContext): Promise<boolean>;
}

// ---------------------------------------------------------------------------
// Phase D2 — the second factor
// ---------------------------------------------------------------------------

export type StoredTotpState = 'PENDING' | 'ACTIVE';

/** A factor row. The ciphertext leaves the repository only to be decrypted. */
export interface StoredTotpFactor {
  readonly id: string;
  readonly state: StoredTotpState;
  readonly ciphertext: string;
  readonly keyId: string;
  readonly lastUsedStep: number | null;
  /** The session a PENDING enrolment was started from; activation must come from it. */
  readonly enrolledSessionId: string | null;
  readonly activationAttempts: number;
  readonly createdAt: Date;
  readonly activatedAt: Date | null;
}

export interface SecondFactorRepository {
  /** The factor, unlocked. For reads that decide nothing. */
  findFactor(scope: ScopeContext, adminId: AdminId, tx?: unknown): Promise<StoredTotpFactor | null>;
  /** The factor, `FOR UPDATE`, for every write that depends on it. */
  lockFactor(scope: ScopeContext, adminId: AdminId, tx: unknown): Promise<StoredTotpFactor | null>;
  /** Deletes any factor of this administrator, then inserts this PENDING one. */
  replaceWithPending(
    scope: ScopeContext,
    input: {
      readonly id: string;
      readonly adminId: AdminId;
      readonly ciphertext: string;
      readonly keyId: string;
      readonly enrolledSessionId: string | null;
      readonly now: Date;
    },
    tx: unknown,
  ): Promise<void>;
  /**
   * Counts one activation guess against the PENDING row, in its OWN commit so a failed
   * guess cannot roll its count back. Returns the count after it, or null when there is
   * no pending row.
   */
  countActivationAttempt(scope: ScopeContext, adminId: AdminId): Promise<number | null>;
  /**
   * Deletes this administrator's PENDING row — an expired enrolment, or one out of
   * guesses — in its own commit. Never touches an ACTIVE factor.
   */
  discardPending(scope: ScopeContext, adminId: AdminId): Promise<boolean>;
  /** PENDING → ACTIVE, consuming `step`. False when the row was not PENDING. */
  activate(
    scope: ScopeContext,
    factorId: string,
    step: number,
    now: Date,
    tx: unknown,
  ): Promise<boolean>;
  /**
   * Records `step` as used, ONLY if it is after the last one used. The replay defence:
   * false means another request used this step (or a later one) first.
   */
  consumeStep(
    scope: ScopeContext,
    factorId: string,
    step: number,
    now: Date,
    tx: unknown,
  ): Promise<boolean>;
  /** Deletes the factor and every backup code. Returns whether a factor existed. */
  deleteFactor(scope: ScopeContext, adminId: AdminId, tx: unknown): Promise<boolean>;
  /** Replaces the whole backup-code generation with these hashes. */
  replaceBackupCodes(
    scope: ScopeContext,
    adminId: AdminId,
    codes: readonly { readonly id: string; readonly codeHash: string }[],
    now: Date,
    tx: unknown,
  ): Promise<void>;
  /** Marks one unused code used. False when no unused code has that hash. */
  consumeBackupCode(
    scope: ScopeContext,
    adminId: AdminId,
    codeHash: string,
    now: Date,
    tx: unknown,
  ): Promise<boolean>;
  backupCodeSummary(
    scope: ScopeContext,
    adminId: AdminId,
    tx?: unknown,
  ): Promise<{ readonly remaining: number; readonly generatedAt: Date | null }>;
}

export interface StoredLoginChallenge {
  readonly id: string;
  readonly tenantId: string;
  readonly adminId: AdminId;
  readonly credentialFingerprint: string;
  readonly expiresAt: Date;
  readonly attempts: number;
  readonly consumedAt: Date | null;
  readonly ip: string | null;
  readonly userAgent: string | null;
}

export interface LoginChallengeRepository {
  create(
    scope: ScopeContext,
    input: {
      readonly id: string;
      readonly adminId: AdminId;
      readonly tokenHash: string;
      readonly credentialFingerprint: string;
      readonly issuedAt: Date;
      readonly expiresAt: Date;
      readonly ip: string | null;
      readonly userAgent: string | null;
    },
    tx?: unknown,
  ): Promise<void>;
  /**
   * Unscoped, for the reason `SessionRepository.findByTokenHash` is: the challenge is
   * presented before any tenant is known, and its tenant is the result of this lookup.
   * The key is the hash of 256 random bits.
   */
  findByTokenHash(tokenHash: string): Promise<StoredLoginChallenge | null>;
  /** The challenge row, `FOR UPDATE`. */
  lock(scope: ScopeContext, id: string, tx: unknown): Promise<StoredLoginChallenge | null>;
  /**
   * Counts one guess, in its OWN short transaction, so the count survives the failure it
   * describes. Returns the count after this guess.
   */
  countAttempt(scope: ScopeContext, id: string): Promise<number>;
  /** Single use: false when it was already consumed. */
  consume(scope: ScopeContext, id: string, now: Date, tx: unknown): Promise<boolean>;
  /** Retention. Bounded per call. */
  purgeExpiredBefore(cutoff: Date, limit: number): Promise<number>;
}

/** One row of an administrator's own security history, as the audit log holds it. */
export interface SecurityEventRecord {
  readonly id: string;
  readonly action: string;
  readonly result: string;
  readonly occurredAt: Date;
  readonly actorId: string | null;
  readonly actorLabel: string | null;
  readonly ip: string | null;
  readonly userAgent: string | null;
  readonly after: Readonly<Record<string, unknown>> | null;
}

export interface SecurityEventReader {
  /**
   * The audit rows recorded against THIS administrator (`entity_type = 'Admin'`,
   * `entity_id = adminId`) under the given actions, newest first, bounded.
   */
  forAdmin(
    scope: TenantContext,
    adminId: AdminId,
    actions: readonly string[],
    limit: number,
  ): Promise<readonly SecurityEventRecord[]>;
}
