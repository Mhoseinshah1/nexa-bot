import {
  adminPasswordSchema,
  adminUsernameSchema,
  createAdminRequestSchema,
  changePasswordRequestSchema,
  errors,
  IDENTITY_ERROR_CODES,
  PLATFORM_ERROR_CODES,
  isNexaError,
  isSystemContext,
  type TenantContext,
  OWNER_ROLE_KEY,
  setAdminRolesRequestSchema,
  setAdminStatusRequestSchema,
  setAdminTelegramBindingRequestSchema,
  resetAdminPasswordRequestSchema,
  revokeAdminSessionsRequestSchema,
  resetAdminSecondFactorRequestSchema,
  stepUpSchema,
  createRoleRequestSchema,
  updateRoleRequestSchema,
  deleteRoleRequestSchema,
  criticalPermissionChanges,
  removePermissionOverrideRequestSchema,
  setPermissionOverrideRequestSchema,
  PERMISSION_REQUIRES,
  type PermissionOverride,
  type RemovePermissionOverrideRequest,
  type SetPermissionOverrideRequest,
  holdsCriticalPermission,
  incoherentPermissionGrants,
  isImmutableRole,
  isPermissionKey,
  type EffectivePermissionsResponse,
  type RoleView,
  type SecretCipher,
  type StepUp,
  type AdminSessionSummary,
  type ActorContext,
  type Admin,
  type AdminId,
  type AdminSessionId,
  type TenantStatus,
  type AdminStatus,
  type AuditWriter,
  type Clock,
  type IdGenerator,
  type OperationalEventRecorder,
  type PasswordHasher,
  type PermissionKey,
  type Role,
  type RoleId,
  type ScopeContext,
  type UnitOfWork,
  type ManagementAdminEventCode,
  type IdempotencyNamespace,
  type IdempotencyStore,
} from '@nexa/contracts';
import { refuseImpersonatedAccountChange } from './impersonation.js';
import { rememberOnce } from '../../idempotency/application/remember-once.js';
import { hashRequest } from '../../idempotency/infrastructure/drizzle-idempotency-store.js';
import {
  denialEventRecorded,
  type PermissionGuard,
} from '../../access/application/permission-guard.js';
import type { OutboxWriter } from '../../eventing/infrastructure/outbox-writer.js';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import type {
  DrizzleRoleRepository,
  ManagedRole,
} from '../infrastructure/drizzle-role.repository.js';
import type { AdminRepository, SecondFactorRepository, SessionRepository } from './ports.js';
import { assertNotSelf, assertOwnerSurvives, diffRoles } from '../domain/admin-protection.js';
import type { CredentialThrottle, Reservation } from './credential-throttle.js';
import { verifySecondFactorProof } from './second-factor-proof.js';

/**
 * Administrator management.
 *
 * Every method here follows the Phase 0 write path — authorize, validate,
 * transact, audit, outbox — and adds the two rules that keep an installation
 * both secure and recoverable:
 *
 *   - An admin never changes their own roles or status. Holding `admins.edit`
 *     is authority over OTHER administrators; without this rule every other
 *     boundary is decorative, because any admin who can edit admins can grant
 *     themselves everything (`UNK-ADM-005`).
 *   - The last active owner cannot be disabled or demoted. Losing it is not a
 *     permission problem; it means editing the database by hand to get back in.
 *
 * Both checks run under a tenant row lock, because a count is only a decision
 * if nothing can change between counting and writing. The triggers in migration
 * 0006 repeat the owner rule as a backstop for a future path that forgets.
 */
/**
 * Refuses a write for a tenant that is not open for business.
 *
 * Called with the status the tenant LOCK returned, never with one read
 * separately: authentication established a status when the request arrived, and
 * a stop committing between then and the lock would otherwise be observed by
 * the lock and ignored by the work it protects.
 *
 * Reported as an unauthenticated session rather than a distinct code, matching
 * what a stopped installation tells every other caller.
 */
function assertTenantActive(status: TenantStatus): void {
  if (status !== 'ACTIVE') {
    throw errors.unauthenticated(
      IDENTITY_ERROR_CODES.AUTH_SESSION_INVALID,
      'The session is not valid. Sign in again.',
    );
  }
}

/**
 * What the surface must resolve for a password rotation.
 *
 * Mirrors `LoginContext`: deciding whether a client address can be believed is
 * a transport question, and the application layer must not guess at it.
 */
export interface PasswordChangeContext {
  /** The throttle subject, already checked against the trusted-proxy config. */
  readonly ip: string | null;
}

export class AdminManagementService {
  constructor(
    private readonly guard: PermissionGuard,
    private readonly uow: UnitOfWork<TransactionScope>,
    private readonly admins: AdminRepository,
    private readonly roles: DrizzleRoleRepository,
    private readonly sessions: SessionRepository,
    private readonly hasher: PasswordHasher,
    private readonly audit: AuditWriter,
    private readonly opsLog: OperationalEventRecorder,
    private readonly outbox: OutboxWriter,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
    private readonly throttle: CredentialThrottle,
    /**
     * For a caller whose command can be REDELIVERED — the Telegram webhook — and that
     * therefore names an idempotency key. The Web Admin names none; its retries are a
     * person pressing a button twice, which the locked delta already answers.
     */
    private readonly idempotency: IdempotencyStore,
    /** Phase D2: an operator removing another administrator's second factor. */
    private readonly factors: SecondFactorRepository,
    /** For a step-up's second-factor proof (D2 review). */
    private readonly cipher: SecretCipher,
  ) {}

  async list(
    scope: ScopeContext,
    actor: ActorContext,
  ): Promise<{ admin: Admin; roleKeys: string[] }[]> {
    await this.guard.check(scope, actor, 'admins.view');
    const found = await this.admins.list(scope);
    const roleKeys = await this.admins.roleKeysForAll(
      scope,
      found.map((admin) => admin.id),
    );
    return found.map((admin) => ({ admin, roleKeys: roleKeys.get(admin.id) ?? [] }));
  }

  async listRoles(scope: ScopeContext, actor: ActorContext): Promise<Role[]> {
    await this.guard.check(scope, actor, 'admins.view');
    return this.roles.list(scope);
  }

  async create(
    scope: ScopeContext,
    actor: ActorContext,
    input: unknown,
  ): Promise<{ admin: Admin; roleKeys: string[] }> {
    /*
     * BEFORE the parse, and this is the odd arm of its own file.
     *
     * `setStatus` and `setRoles` both authorize and then parse; only `create`
     * was inverted — the one that mints a NEW CREDENTIAL with roles attached.
     * A `ZodError` is a 400 that never reaches the guard, so an authenticated
     * caller without `admins.edit` who posted `{nonsense:true}` was answered
     * 400 and left NO `access.permission_denied` and NO DENIED audit row,
     * while the same caller posting a well-formed body left both. Measured:
     * +0 and +0 against +1 and +1.
     *
     * The previous round moved the five panel writes for exactly this reason
     * and said in three documents that the panel service was "the last to
     * follow a rule the others kept". It was not: this was, in the module with
     * the highest blast radius on the surface, and in a file that already did
     * it correctly twice. Correct where the author was looking, wrong one
     * module over — the same shape the move itself was fixing.
     *
     * Still a CHEAP rejection before the expensive hash, so an unprivileged
     * caller does not get to spend a KDF per request, and still NOT the
     * authorization of record: that is re-run under the lock below, because
     * this one is read on the pool and can be stale by the time the row is
     * written.
     */
    await this.assertMayAttempt(scope, actor, 'admins.edit', {
      action: 'admin.create',
      entityId: null,
    });
    const command = createAdminRequestSchema.parse(input);
    const username = adminUsernameSchema.parse(command.username.trim().toLowerCase());
    adminPasswordSchema.parse(command.password);

    /*
     * The replay lookup, AFTER the cheap authorization and BEFORE the KDF.
     *
     * Create is the one write here with no natural no-op. If it commits and the
     * response is lost, the retry finds the username taken and reports FAILURE
     * for an account that exists with a credential the operator chose — and the
     * browser retries automatically, so this is not a hypothetical about a
     * second click. With the key the retry is answered with the first run's
     * administrator; without one it cannot be told from somebody else having
     * taken the name.
     *
     * The hash deliberately excludes the PASSWORD: it binds the key to which
     * administrator was asked for, and hashing a credential into a stored
     * request fingerprint is not a thing this file does. Reusing one key for two
     * different usernames is still refused as a payload mismatch.
     */
    const createRequestHash = hashRequest({
      username,
      displayName: command.displayName,
      roleKeys: [...new Set(command.roleKeys)].sort(),
      telegramUserId: command.telegramUserId ?? null,
    });
    const createReplay =
      command.idempotencyKey === undefined
        ? undefined
        : ({ namespace: 'WEB', idempotencyKey: command.idempotencyKey } as const);
    if (createReplay !== undefined) {
      const found = await this.idempotency.find<{ readonly adminId: string }>(
        scope,
        createReplay.namespace,
        createReplay.idempotencyKey,
        createRequestHash,
      );
      if (found !== null) {
        const already = await this.requireAdmin(scope, found.result.adminId as AdminId);
        return { admin: already, roleKeys: await this.admins.roleKeysFor(scope, already.id) };
      }
    }

    const adminId = this.ids.uuid() as AdminId;
    // Hashing is deliberately outside the transaction: it is intentionally slow,
    // and holding a database transaction open for the duration of a KDF turns
    // one slow request into contention for every other writer.
    const passwordHash = await this.hasher.hash(command.password);

    const roleKeys = [...new Set(command.roleKeys)].sort();

    // Everything that decides whether this administrator may exist happens
    // under the tenant lock, on the locked connection.
    //
    // `create` mints a NEW CREDENTIAL with roles attached and a password the
    // caller chooses — the most privileged act on this surface — and it used to
    // authorize entirely before the transaction, with scrypt inside the gap.
    // That made the window wide and attacker-triggerable rather than
    // microseconds, and two interleavings exploited it:
    //
    //   - a manager disabled mid-request still created a live administrator,
    //     AFTER the disable and the session revocation had committed;
    //   - a manager demoted mid-request still granted the role they had just
    //     lost, because the amplification check had passed against a snapshot
    //     that no longer existed.
    //
    // Both are the same mistake `setRoles` was corrected for: authorization on
    // state that can change before the write commits.
    await this.runLockedMutation(
      scope,
      actor,
      { action: 'admin.create', entityId: null },
      async (tx) => {
        // The lock, and the tenant's status as of holding it. Authentication
        // checked that status when the request arrived, which is a snapshot: a
        // stop committing in between would otherwise be observed by the lock
        // and ignored by the work it protects.
        assertTenantActive(await this.admins.lockTenantForAdminChange(scope, tx));

        // The session, before the authority it carries. A revoked session is
        // not a less-privileged actor; it is not an actor.
        await this.assertSessionStillLive(scope, actor, tx);

        // Taken after the lock, for the reason `setStatus` states: this request
        // may have queued here for the length of another mutation, and the row
        // it writes should be stamped with when it happened, not when it asked.
        const now = this.clock.now();

        // Re-checked against authoritative state. If the caller lost
        // `admins.edit` — or was disabled, which empties their permissions — the
        // hash just computed is simply discarded.
        await this.guard.check(scope, actor, 'admins.edit', tx);

        // Granting the owner role is the single most privileged act available.
        // `admins.edit` creates administrators; making one an owner additionally
        // needs the permission that governs privilege itself.
        if (roleKeys.includes(OWNER_ROLE_KEY)) {
          await this.guard.check(scope, actor, 'admins.permissions.edit', tx);
        }
        await this.assertGrantsNoMorePrivilegeThanHeld(scope, actor, roleKeys, tx);

        const existing = await this.admins.findByUsername(scope, username, tx);
        if (existing !== null) {
          throw errors.conflict(
            IDENTITY_ERROR_CODES.ADMIN_USERNAME_TAKEN,
            'An administrator with that username already exists.',
            { username },
          );
        }

        // The other uniqueness the schema enforces. Without this check the
        // unique index rejected the INSERT instead, and a driver error is a
        // 500 — an ordinary input mistake reported as a server fault, and a
        // declared conflict code (`admin.telegram_id_taken`) that nothing could
        // ever emit. Read on the locked connection, so two requests claiming
        // the same Telegram account cannot both pass it.
        if (command.telegramUserId != null) {
          const linked = await this.admins.findByTelegramUserId(scope, command.telegramUserId, tx);
          if (linked !== null) {
            throw errors.conflict(
              IDENTITY_ERROR_CODES.ADMIN_TELEGRAM_ID_TAKEN,
              'That Telegram account is already linked to an administrator.',
              { telegramUserId: command.telegramUserId },
            );
          }
        }

        const roleIds = await this.resolveRoleIds(scope, roleKeys, tx);

        await this.admins.create(
          scope,
          {
            id: adminId,
            username,
            displayName: command.displayName,
            passwordHash,
            telegramUserId: command.telegramUserId ?? null,
            now,
          },
          tx,
        );
        await this.roles.setAdminRoles(scope, adminId, roleIds, adminIdOf(actor), tx);

        await this.audit.record(
          scope,
          actor,
          {
            action: 'admin.create',
            entityType: 'Admin',
            entityId: adminId,
            before: null,
            // No password, no hash. `passwordHash` would be caught by the
            // redactor anyway; not writing it is better than relying on that.
            after: {
              username,
              displayName: command.displayName,
              roleKeys,
            },
            result: 'SUCCESS',
          },
          tx,
        );

        await this.recordAdminChange(
          scope,
          tx,
          'admin.created',
          `administrator ${username} was created`,
          { adminId, username, roleKeys },
        );

        await this.outbox.write(tx, actor, {
          eventType: 'AdminCreated',
          aggregateType: 'Admin',
          aggregateId: adminId,
          payload: { username, roleKeys },
        });

        // Inside the transaction that created them, so a crash between the two
        // cannot leave a key claiming an administrator that does not exist.
        if (createReplay !== undefined) {
          await rememberOnce(
            this.idempotency,
            scope,
            createReplay.namespace,
            createReplay.idempotencyKey,
            createRequestHash,
            { adminId },
            tx,
          );
        }
      },
    );

    const created = await this.admins.findById(scope, adminId);
    if (created === null) {
      throw errors.internal(
        'admin.create_failed',
        'The administrator was not readable after creation.',
      );
    }
    return { admin: created, roleKeys };
  }

  async setStatus(
    scope: ScopeContext,
    actor: ActorContext,
    targetId: AdminId,
    input: unknown,
    /*
     * The update's key, for a caller whose request can be DELIVERED TWICE.
     *
     * Optional, and `setRoles` carries the same option for the same reason. A
     * Web Admin request is a click, so a replay there is a person asking "did
     * that work" and the no-op path already answers it. A Telegram callback is
     * REDELIVERED by Telegram when its reply is lost, and that is a different
     * animal: if an operator disabled Alice, a second operator re-enabled her,
     * and Telegram then redelivered the first update, the old command ran again
     * and disabled her a second time — revoking her sessions again and silently
     * undoing somebody else's decision, from a tap nobody made twice.
     *
     * With the key the redelivery is answered from the store with the first
     * run's outcome and writes nothing. Without one the no-op path is not
     * enough, because by then the status is no longer what the first run left.
     */
    replay?: { readonly namespace: IdempotencyNamespace; readonly idempotencyKey: string },
  ): Promise<{ admin: Admin; roleKeys: string[] }> {
    // A cheap rejection, NOT the authorization. It is read on the pool, so by
    // the time this request reaches the lock the actor may have been disabled
    // or demoted. The authoritative check is inside the transaction.
    await this.assertMayAttempt(scope, actor, 'admins.edit', {
      action: 'admin.status_change',
      entityId: targetId,
    });
    const command = setAdminStatusRequestSchema.parse(input);

    /*
     * The replay lookup, AFTER the cheap authorization, exactly as `setRoles`
     * orders it: a replay returns a row, and an unauthorized caller must not
     * learn that one exists. The hash binds the key to what was asked, so the
     * same key carrying a different status is refused as a payload mismatch
     * rather than answered with the first run's result.
     */
    const statusRequestHash = hashRequest({
      targetId,
      status: command.status,
      reason: command.reason,
    });
    if (replay !== undefined) {
      const found = await this.idempotency.find<{ readonly status: string }>(
        scope,
        replay.namespace,
        replay.idempotencyKey,
        statusRequestHash,
      );
      if (found !== null) {
        const admin = await this.requireAdmin(scope, targetId);
        return { admin, roleKeys: await this.admins.roleKeysFor(scope, admin.id) };
      }
    }

    // Refused before anything is read: an admin cannot disable themselves, and
    // this holds no matter which permissions they carry.
    assertNotSelf(adminIdOf(actor), targetId);

    const updated = await this.runLockedMutation(
      scope,
      actor,
      { action: 'admin.status_change', entityId: targetId },
      async (tx) => {
        // The lock, and the tenant's status as of holding it. Authentication
        // checked that status when the request arrived, which is a snapshot: a
        // stop committing in between would otherwise be observed by the lock
        // and ignored by the work it protects.
        assertTenantActive(await this.admins.lockTenantForAdminChange(scope, tx));

        // The session, before the authority it carries. A revoked session is
        // not a less-privileged actor; it is not an actor.
        await this.assertSessionStillLive(scope, actor, tx);

        // The mutation time, taken AFTER the lock rather than before it.
        // A request can queue on this lock for as long as the holder takes, and
        // a timestamp captured before waiting describes a moment when the
        // transition had not happened. The sharp case: a target logs in and is
        // issued a session while a disable waits here, and the revocation then
        // stamps `revoked_at` earlier than that session's `issued_at` — a
        // record that says the session was revoked before it existed.
        const now = this.clock.now();

        // The actor's BASE authority, re-read under the lock. Target state was
        // already reloaded here; the actor's own right to act was not, so a
        // manager disabled or demoted while this request was in flight still
        // mutated another administrator. Disabling empties an actor's
        // permissions, so this covers both cases with one check.
        await this.guard.check(scope, actor, 'admins.edit', tx);

        // Transaction-aware, for the same reason as setRoles: a read on the pool
        // after the lock does not participate in it, so the status this decision
        // rests on could differ from the one about to be overwritten.
        const target = await this.requireOperatorTarget(scope, targetId, tx);
        // Re-checked against the id the DATABASE returned, not the one the caller
        // supplied. The boundary already canonicalises, and this is the check
        // that does not depend on it having: whatever row we are about to write
        // is the row the guard now sees.
        assertNotSelf(adminIdOf(actor), target.id);
        if (target.status === command.status) {
          // The no-op path returns the same projection as the change path, read
          // under the same lock — so the response shape does not depend on
          // whether the status happened to differ.
          //
          // Remembered too, and that is not redundant with the no-op itself: a
          // redelivery arriving AFTER somebody else changed the status would
          // not find a no-op, and would re-apply this command's status over
          // theirs. The stored answer is what stops it.
          await this.rememberStatus(scope, replay, statusRequestHash, target.status, tx);
          return { admin: target, roleKeys: await this.admins.roleKeysFor(scope, target.id, tx) };
        }

        // Changing an OWNER's status is a change to privilege, so it takes the
        // permission that governs privilege — the same gate `setRoles` applies
        // to granting or removing the role.
        //
        // Without it the two paths disagreed about the same authority:
        // `admins.permissions.edit` was required to take the owner role away,
        // but plain `admins.edit` sufficed to disable the owner outright, which
        // empties their authority just as completely (the resolver grants a
        // non-ACTIVE admin nothing). Placed before the DISABLED branch so it
        // gates re-enabling too — restoring an owner is the same act reversed.
        const targetRoleKeys = await this.admins.roleKeysFor(scope, target.id, tx);
        if (targetRoleKeys.includes(OWNER_ROLE_KEY)) {
          await this.guard.check(scope, actor, 'admins.permissions.edit', tx);
        }

        if (command.status === 'DISABLED') {
          await this.assertOwnerSurvivesDisabling(scope, target, tx);
        }

        // Re-enabling RESTORES authority, so it is bound by the same rule as
        // conferring it: an administrator may not hand out a permission they do
        // not hold themselves.
        //
        // Gating only the owner key was too narrow. A disabled account holding
        // `refunds.issue`, or a custom role carrying `admins.permissions.edit`,
        // could be switched back on by an actor with plain `admins.edit` — who
        // could not have created that account, and could not have granted it
        // those roles. The account already existing does not make restoring it
        // a smaller act; the resolver gives a disabled admin nothing, so ACTIVE
        // is where the authority comes back.
        if (command.status === 'ACTIVE') {
          await this.assertRestoresNoMorePrivilegeThanHeld(scope, actor, target.id, tx);
        }

        await this.admins.setStatus(scope, targetId, command.status, now, tx);

        // Disabling ends every live session immediately. Waiting for expiry would
        // leave a revoked administrator acting for up to the session lifetime.
        if (command.status === 'DISABLED') {
          await this.sessions.revokeAllForAdmin(scope, targetId, now, 'admin_disabled', tx);
        }

        await this.audit.record(
          scope,
          actor,
          {
            action: 'admin.status_change',
            entityType: 'Admin',
            entityId: targetId,
            before: { status: target.status },
            after: { status: command.status },
            reason: command.reason,
            result: 'SUCCESS',
          },
          tx,
        );

        await this.recordAdminChange(
          scope,
          tx,
          'admin.status_changed',
          `administrator ${target.username} went from ${target.status} to ${command.status}`,
          { adminId: targetId, from: target.status, to: command.status },
        );

        await this.outbox.write(tx, actor, {
          eventType: 'AdminStatusChanged',
          aggregateType: 'Admin',
          aggregateId: targetId,
          payload: { from: target.status, to: command.status, roleKeys: [...targetRoleKeys] },
        });

        // The role keys come back with the status, read under the same lock
        // in the same transaction. The controller used to fetch them itself
        // afterwards, straight off the repository — outside this transaction,
        // so a concurrent role change made the response combine a status from
        // one moment with roles from another, and a web surface was reaching
        // past the application layer to finish a business response.
        await this.rememberStatus(scope, replay, statusRequestHash, command.status, tx);

        return {
          admin: { ...target, status: command.status as AdminStatus },
          roleKeys: targetRoleKeys,
        };
      },
    );

    return updated;
  }

  async setRoles(
    scope: ScopeContext,
    actor: ActorContext,
    targetId: AdminId,
    input: unknown,
    /**
     * Present when the command can be redelivered. `/role alice support` from Telegram
     * used to discard the update's key: if it committed and its reply was lost, a Web
     * Admin then changed Alice to `finance`, and Telegram redelivered the update, the
     * old command ran AGAIN and put `support` back — a second durable effect from one
     * update, silently undoing somebody else's decision. With the key, the redelivery
     * is answered from the store with the first run's outcome and writes nothing.
     */
    replay?: { readonly namespace: IdempotencyNamespace; readonly idempotencyKey: string },
  ): Promise<{ admin: Admin; roleKeys: string[] }> {
    // A cheap rejection, NOT the authorization — see setStatus.
    await this.assertMayAttempt(scope, actor, 'admins.edit', {
      action: 'admin.roles_change',
      entityId: targetId,
    });
    const command = setAdminRolesRequestSchema.parse(input);

    // Cheap and state-independent, so it can refuse before any work.
    assertNotSelf(adminIdOf(actor), targetId);

    const next = [...new Set(command.roleKeys)].sort();

    /*
     * The replay lookup, AFTER the cheap authorization above, for the reason every
     * replaying service here gives: a replay returns a row, and an unauthorized caller
     * must not learn one exists. The hash binds the key to what was asked, so the same
     * key with different roles is refused as a payload mismatch rather than answered.
     */
    const requestHash = hashRequest({ targetId, roleKeys: next, reason: command.reason });
    if (replay !== undefined) {
      const found = await this.idempotency.find<{ readonly roleKeys: string[] }>(
        scope,
        replay.namespace,
        replay.idempotencyKey,
        requestHash,
      );
      if (found !== null) {
        return { admin: await this.requireAdmin(scope, targetId), roleKeys: found.result.roleKeys };
      }
    }

    // EVERY authoritative read, decision and write happens under the tenant
    // lock, in this transaction.
    //
    // The delta used to be computed before the lock, and the owner-sensitive
    // authorization ran against it. That made the security decision a function
    // of a snapshot that could already be stale by the time it was acted on:
    //
    //   target holds [support]
    //   request B reads [support], intends [support] — delta contains no owner
    //   request A promotes target to [owner] and commits
    //   B takes the lock and writes [support]
    //
    // B has now removed the owner role without `admins.permissions.edit` ever
    // being checked, because the delta B computed never mentioned it. The
    // last-owner trigger does not catch this: another active owner exists, so
    // nothing is violated — a privileged role was simply removed by a request
    // that was never authorised to touch it.
    //
    // Reading current state before the lock is therefore not an optimisation
    // with a small race; it is authorization on unsound input.
    const result = await this.runLockedMutation(
      scope,
      actor,
      { action: 'admin.roles_change', entityId: targetId },
      async (tx) => {
        // The lock, and the tenant's status as of holding it. Authentication
        // checked that status when the request arrived, which is a snapshot: a
        // stop committing in between would otherwise be observed by the lock
        // and ignored by the work it protects.
        assertTenantActive(await this.admins.lockTenantForAdminChange(scope, tx));

        // The session, before the authority it carries. A revoked session is
        // not a less-privileged actor; it is not an actor.
        await this.assertSessionStillLive(scope, actor, tx);

        // The actor's BASE authority, re-read under the lock — before any target
        // state, because an actor who has lost `admins.edit` has no business
        // reading it either.
        //
        // This matters most for a REMOVE-ONLY delta: `delta.added` is then empty,
        // so the amplification check examines nothing and would wave the request
        // through. Losing all authority has to stop the mutation on its own.
        await this.guard.check(scope, actor, 'admins.edit', tx);

        // Transaction-aware. A read on the pool after the lock does not
        // participate in it and can observe a different snapshot.
        const target = await this.requireOperatorTarget(scope, targetId, tx);
        assertNotSelf(adminIdOf(actor), target.id);

        const current = await this.admins.roleKeysFor(scope, target.id, tx);
        const delta = diffRoles(current, next);

        // Authorised from the LOCKED delta. Granting or removing the owner role
        // is a change to privilege itself, not merely to an assignment.
        if (delta.added.includes(OWNER_ROLE_KEY) || delta.removed.includes(OWNER_ROLE_KEY)) {
          await this.guard.check(scope, actor, 'admins.permissions.edit', tx);
        }
        // Also from the locked delta: only what is genuinely being ADDED relative
        // to authoritative state. Removing a role is not amplification.
        await this.assertGrantsNoMorePrivilegeThanHeld(scope, actor, delta.added, tx);

        if (delta.removed.includes(OWNER_ROLE_KEY)) {
          await this.assertOwnerSurvivesDisabling(scope, target, tx);
        }

        // Nothing to do. Returning early avoids an audit row and an event
        // claiming a change that did not happen. Remembered all the same, so a
        // redelivery of THIS command is answered from the store too.
        if (delta.added.length === 0 && delta.removed.length === 0) {
          await this.rememberRoles(scope, replay, requestHash, current, tx);
          return { admin: target, roleKeys: current };
        }

        const roleIds = await this.resolveRoleIds(scope, next, tx);
        await this.roles.setAdminRoles(scope, target.id, roleIds, adminIdOf(actor), tx);

        // before/after are the locked state, so the audit row describes the
        // transition that actually occurred rather than the one intended.
        await this.audit.record(
          scope,
          actor,
          {
            action: 'admin.roles_change',
            entityType: 'Admin',
            entityId: target.id,
            before: { roleKeys: current },
            after: { roleKeys: next },
            reason: command.reason,
            result: 'SUCCESS',
          },
          tx,
        );

        await this.recordAdminChange(
          scope,
          tx,
          'admin.roles_changed',
          `administrator ${target.username} had roles changed`,
          { adminId: target.id, added: delta.added, removed: delta.removed },
        );

        await this.outbox.write(tx, actor, {
          eventType: 'AdminRolesChanged',
          aggregateType: 'Admin',
          aggregateId: target.id,
          payload: {
            added: delta.added,
            removed: delta.removed,
            before: [...current],
            after: [...next],
          },
        });
        // In the SAME transaction as the write, so a crash between them cannot leave a
        // change with no record that would let a redelivery repeat it.
        await this.rememberRoles(scope, replay, requestHash, next, tx);
        return { admin: target, roleKeys: next };
      },
    );

    return result;
  }

  /**
   * Reserves a password attempt, recording the refusal as THIS action.
   *
   * The counter is shared with login; the audit row is not. Recording a refused
   * rotation as a refused login would make the trail lie about what happened.
   */
  /**
   * Binds a Telegram account to an administrator, or removes the binding (Phase 5T).
   *
   * ## What this actually confers
   *
   * Everything that administrator can do, through a second channel. `AdminPermissionResolver`
   * treats `TELEGRAM_ADMIN` exactly as it treats `WEB_ADMIN` — same roles, same
   * permissions, same tenant — so binding a Telegram account to an administrator hands
   * whoever holds that account that administrator's authority.
   *
   * That is why this takes the SAME two gates `setRoles` applies to conferring
   * authority, and not merely `admins.edit`:
   *
   *   - the target's privileges must be a subset of the actor's
   *     (`assertRestoresNoMorePrivilegeThanHeld`), so an administrator cannot bind
   *     their own Telegram account to the owner and act as the owner from a chat;
   *   - an OWNER target additionally takes `admins.permissions.edit`, because binding
   *     a channel to the owner account is a change to who may exercise owner authority.
   *
   * Without the first gate this method would be the escalation path `UNK-ADM-005`
   * names, reached with a permission the Mirza research found every one of its four
   * production admins holding.
   *
   * ## What it deliberately does NOT do
   *
   * Create an administrator. A Telegram-only administrator would need a row with no
   * usable `password_hash`, and there is no such shape in this identity model — so the
   * Telegram section links an administrator the Web Admin created, which is the
   * cleanest existing creation path rather than a faked second one.
   *
   * Revoking is `null`, and it leaves the account, its roles and its Web Admin access
   * untouched. Access through Telegram ends immediately either way, because the
   * resolver reads the binding on every turn and a disabled administrator resolves to
   * nothing at all.
   */
  async setTelegramBinding(
    scope: ScopeContext,
    actor: ActorContext,
    targetId: AdminId,
    input: unknown,
  ): Promise<{ admin: Admin; roleKeys: string[] }> {
    // The cheap rejection, on the pool, exactly as `setStatus` does it. The
    // authoritative check is inside the transaction below.
    await this.assertMayAttempt(scope, actor, 'admins.edit', {
      action: 'admin.telegram_binding',
      entityId: targetId,
    });

    // Parsed AFTER the cheap authorization, as `setStatus` and `setRoles` parse
    // theirs: `unknown` in, so the Web Admin controller hands the body over
    // unparsed and a malformed one from a caller without `admins.edit` still
    // leaves the denial record. The id is validated with the SAME schema the
    // customer side uses, because it is the same fact: a Telegram numeric id.
    // The column's CHECK repeats the shape, and a value that reached it
    // unvalidated would be a 23514 reported as a server fault.
    const { telegramUserId, reason } = setAdminTelegramBindingRequestSchema.parse(input);

    return this.runLockedMutation(
      scope,
      actor,
      { action: 'admin.telegram_binding', entityId: targetId },
      async (tx) => {
        assertTenantActive(await this.admins.lockTenantForAdminChange(scope, tx));
        await this.assertSessionStillLive(scope, actor, tx);
        const now = this.clock.now();

        // Re-read under the lock: an actor disabled or demoted while this request
        // waited is not a less-privileged actor, and `resolve` gives a disabled one
        // nothing.
        await this.guard.check(scope, actor, 'admins.edit', tx);

        const target = await this.requireOperatorTarget(scope, targetId, tx);
        const targetRoleKeys = await this.admins.roleKeysFor(scope, target.id, tx);

        // Binding a channel to the OWNER is a change to who may exercise owner
        // authority, so it takes the permission that governs privilege — the same gate
        // `setStatus` applies to disabling or restoring an owner.
        if (targetRoleKeys.includes(OWNER_ROLE_KEY)) {
          await this.guard.check(scope, actor, 'admins.permissions.edit', tx);
        }

        // Only for a GRANT. Removing a channel confers nothing, and requiring the
        // grant test to revoke would leave an escalated binding in place precisely
        // when somebody noticed it.
        if (telegramUserId !== null) {
          await this.assertRestoresNoMorePrivilegeThanHeld(scope, actor, target.id, tx);
        }

        if (target.telegramUserId === telegramUserId) {
          // The no-op path answers with the same projection read under the same lock,
          // so the response shape does not depend on whether anything changed.
          return { admin: target, roleKeys: targetRoleKeys };
        }

        // The uniqueness the schema enforces, checked on the locked connection so two
        // requests claiming one Telegram account cannot both pass it. Without this the
        // partial unique index rejects the UPDATE and an ordinary input mistake is
        // reported as a 500 — the defect `create` already states.
        if (telegramUserId !== null) {
          const linked = await this.admins.findByTelegramUserId(scope, telegramUserId, tx);
          if (linked !== null && linked.id !== target.id) {
            throw errors.conflict(
              IDENTITY_ERROR_CODES.ADMIN_TELEGRAM_ID_TAKEN,
              'That Telegram account is already linked to an administrator.',
              { telegramUserId },
            );
          }
        }

        await this.admins.setTelegramUserId(scope, targetId, telegramUserId, now, tx);

        /*
         * The audit row carries the BEFORE and AFTER ids, and no session is revoked.
         *
         * A Telegram binding is not a session: there is nothing to revoke, and the next
         * turn from that chat resolves the binding again — so removing it ends access
         * at the next update rather than at some expiry. Web Admin sessions are
         * untouched on purpose; this changes one channel, not the account.
         */
        await this.audit.record(
          scope,
          actor,
          {
            action: 'admin.telegram_binding',
            entityType: 'Admin',
            entityId: targetId,
            before: { telegramUserId: target.telegramUserId },
            after: { telegramUserId },
            reason,
            result: 'SUCCESS',
          },
          tx,
        );

        /*
         * No outbox event, and that is a decision rather than an omission.
         *
         * `DOMAIN_EVENT_TYPES` is a frozen catalogue with a typed payload per event, and
         * adding one is a contract change that has to earn itself with a consumer.
         * Nothing reacts to a binding: there is no session to revoke, no projection to
         * rebuild, and access ends at the next update because the resolver re-reads the
         * column every turn. The audit row above is the record this act owes.
         */
        return { admin: { ...target, telegramUserId }, roleKeys: targetRoleKeys };
      },
    );
  }

  private async reservePasswordAttempt(
    scope: TenantContext,
    actor: ActorContext,
    username: string,
    ip: string | null,
    adminId: AdminId,
  ): Promise<Reservation> {
    try {
      return await this.throttle.reserve(scope, actor, username, ip);
    } catch (error) {
      if (isNexaError(error) && error.code === IDENTITY_ERROR_CODES.AUTH_RATE_LIMITED) {
        await this.audit.record(scope, actor, {
          action: 'admin.password_change',
          entityType: 'Admin',
          entityId: adminId,
          before: null,
          after: { reason: 'THROTTLED' },
          result: 'DENIED',
        });
      }
      throw error;
    }
  }

  /**
   * Sets a NEW password for an administrator who is not the caller.
   *
   * The operator's answer to a credential that has to change without its owner
   * — someone left, a laptop went missing, a password was shared. It is
   * deliberately NOT the same act as `changeOwnPassword` and does not share its
   * route:
   *
   *   - self-service proves possession of the CURRENT password, and that proof
   *     is the whole of its security. This has no such proof and cannot: the
   *     operator does not know the old one. So it is bound by permission and by
   *     privilege instead;
   *   - and it refuses a caller who names themselves. Allowing that would give
   *     anybody holding `admins.edit` a way to replace their own credential
   *     without knowing it, which is exactly what a hijacked session wants.
   *     `assertNotSelf` is the same refusal `setStatus` and `setRoles` make.
   *
   * ## Why the privilege check is the same one re-enabling uses
   *
   * Setting somebody's password is taking their account. So the bound is not
   * "may you edit administrators" but "may you BECOME this one" — and
   * `assertRestoresNoMorePrivilegeThanHeld` answers precisely that question
   * already: it resolves the target's effective permissions, overrides
   * included, and refuses when they exceed the actor's. Without it a manager
   * with `admins.edit` sets the owner's password and signs in as the owner,
   * which is every guard in this file bypassed by one request.
   *
   * An OWNER target additionally takes `admins.permissions.edit`, for the
   * reason `setStatus` gives where it does the same: the owner role is
   * privilege, and changing what can be done with it is a privilege edit.
   *
   * ## And every session ends
   *
   * A reset that left the old sessions alive would be a reset that did not
   * lock anybody out — the common reason for doing this at all. The count is
   * returned rather than assumed, because "is that person still signed in" is
   * the operator's next question and a response that said only `ok` leaves
   * them guessing.
   */
  async resetPassword(
    scope: ScopeContext,
    actor: ActorContext,
    targetId: AdminId,
    input: unknown,
    context: PasswordChangeContext = { ip: null },
  ): Promise<{ admin: Admin; roleKeys: string[]; sessionsRevoked: number }> {
    // A cheap rejection before the KDF, and NOT the authorization: read on the
    // pool, so it can be stale by the time the row is written. The check of
    // record is inside the transaction, exactly as `create` and `setStatus` do.
    await this.assertMayAttempt(scope, actor, 'admins.edit', {
      action: 'admin.password_reset',
      entityId: targetId,
    });
    const command = resetAdminPasswordRequestSchema.parse(input);
    adminPasswordSchema.parse(command.newPassword);

    // Before anything is read. An administrator changes their OWN password
    // through the path that asks for the current one.
    assertNotSelf(adminIdOf(actor), targetId);

    // The ACTOR's step-up (D2 security review). Setting somebody's password is taking
    // their account: `admins.edit` and a session are not enough on their own.
    await this.verifyStepUp(scope, actor, command.stepUp, context, 'admin.password_reset');

    // Outside the transaction, like `create`: a KDF is intentionally slow and
    // holding a lock for its duration turns one request into contention for
    // every other writer.
    const passwordHash = await this.hasher.hash(command.newPassword);

    return this.runLockedMutation(
      scope,
      actor,
      { action: 'admin.password_reset', entityId: targetId },
      async (tx) => {
        assertTenantActive(await this.admins.lockTenantForAdminChange(scope, tx));
        await this.assertSessionStillLive(scope, actor, tx);
        const now = this.clock.now();
        await this.guard.check(scope, actor, 'admins.edit', tx);

        const target = await this.requireOperatorTarget(scope, targetId, tx);
        // Against the id the DATABASE returned, not the one the caller supplied.
        assertNotSelf(adminIdOf(actor), target.id);

        const targetRoleKeys = await this.admins.roleKeysFor(scope, target.id, tx);
        if (targetRoleKeys.includes(OWNER_ROLE_KEY)) {
          await this.guard.check(scope, actor, 'admins.permissions.edit', tx);
        }
        // "May you become this administrator." See the docblock.
        await this.assertRestoresNoMorePrivilegeThanHeld(scope, actor, target.id, tx);

        await this.admins.setPasswordHash(scope, target.id, passwordHash, now, tx);
        const sessionsRevoked = await this.sessions.revokeAllForAdmin(
          scope,
          target.id,
          now,
          'admin_password_reset',
          tx,
        );

        await this.audit.record(
          scope,
          actor,
          {
            action: 'admin.password_reset',
            entityType: 'Admin',
            entityId: target.id,
            /*
             * No password, no hash, no length, no prefix — on either side.
             *
             * What changed is not in dispute and does not need recording; WHAT IT
             * CHANGED TO is the thing an audit row must never carry. The counts
             * are the useful part and the safe part.
             *
             * The KEYS are `liveSignIns` and `rotated` rather than the obvious
             * `sessionsLive` and `passwordRotated`, for the reason `panel.create`
             * records above it: the audit writer redacts any key containing
             * `session` or `password`, so the obvious names wrote `[redacted]`
             * twice and the row lost the only two facts it carries. The fix is
             * the name, never the redactor — a key that looks like it holds a
             * credential SHOULD be redacted, because the next author to add one
             * will not be as careful as this one.
             */
            before: { liveSignIns: sessionsRevoked },
            after: { rotated: true, endedSignIns: sessionsRevoked },
            reason: command.reason,
            result: 'SUCCESS',
          },
          tx,
        );

        await this.recordAdminChange(
          scope,
          tx,
          'admin.password_reset',
          `administrator ${target.username} had their password reset by an operator`,
          // `endedSignIns` for the same reason the audit row above uses it:
          // the operational log's context is redacted by the same function.
          { adminId: target.id, endedSignIns: sessionsRevoked },
        );

        /*
         * The SAME domain event the self-service rotation writes, with the
         * boolean that tells them apart.
         *
         * `AdminPasswordChanged`'s frozen payload is `{ bySelf: boolean }` and
         * has been since Phase 1 — the contract anticipated an operator path
         * before one existed, and writing only the audit row would have left
         * every outbox consumer unable to see that this administrator's
         * credential changed at all. An audit row answers "who did what"; a
         * domain event is what other modules react to, and the two are not
         * substitutes (ADR-0006).
         */
        await this.outbox.write(tx, actor, {
          eventType: 'AdminPasswordChanged',
          aggregateType: 'Admin',
          aggregateId: target.id,
          payload: { bySelf: false },
        });

        return { admin: target, roleKeys: targetRoleKeys, sessionsRevoked };
      },
    );
  }

  /**
   * Removes ANOTHER administrator's second factor (Phase D2) — the in-product answer to
   * "they lost their phone and their backup codes".
   *
   * Bound exactly as `resetPassword` is, for the same reason: removing somebody's second
   * factor is half of taking their account. `admins.edit`; never oneself (the holder
   * turns their own factor off with password + code); no more privilege than the actor
   * holds; and an owner target needs `admins.permissions.edit` as well. Every session of
   * the target ends, so whoever was signed in signs in again under the new state.
   *
   * It does NOT touch the password. The target still needs it to sign in. That alone
   * does not make it safe — the password reset below is the other half, and together
   * the two are a takeover — so BOTH require the acting operator's own step-up: their
   * password, and their own second factor when they have one (D2 security review).
   */
  async resetSecondFactor(
    scope: ScopeContext,
    actor: ActorContext,
    targetId: AdminId,
    input: unknown,
    context: PasswordChangeContext = { ip: null },
  ): Promise<{
    admin: Admin;
    roleKeys: string[];
    hadSecondFactor: boolean;
    sessionsRevoked: number;
  }> {
    await this.assertMayAttempt(scope, actor, 'admins.edit', {
      action: 'admin.totp_reset',
      entityId: targetId,
    });
    const command = resetAdminSecondFactorRequestSchema.parse(input);
    assertNotSelf(adminIdOf(actor), targetId);

    /*
     * A replay key (Codex review), looked up BEFORE the step-up: the step-up spends a
     * one-time code, so a retry of a reset whose response was lost would otherwise fail
     * its step-up — or, without a key at all, run a SECOND reset that reports "had no
     * factor" and could remove one the target has since re-enrolled. The stored result
     * holds no secret. Bound to the actor and the target, never to the proof.
     */
    const requestHash = hashRequest({
      op: 'admin.totp_reset',
      actorId: adminIdOf(actor),
      targetId,
      reason: command.reason,
    });
    const replay =
      command.idempotencyKey === undefined
        ? undefined
        : ({ namespace: 'WEB', idempotencyKey: command.idempotencyKey } as const);
    if (replay !== undefined) {
      const found = await this.idempotency.find<{
        readonly hadSecondFactor: boolean;
        readonly sessionsRevoked: number;
      }>(scope, replay.namespace, replay.idempotencyKey, requestHash);
      if (found !== null) {
        const target = await this.requireAdmin(scope, targetId);
        return {
          admin: target,
          roleKeys: await this.admins.roleKeysFor(scope, target.id),
          ...found.result,
        };
      }
    }

    // The ACTOR's step-up (D2 security review): removing somebody's factor is half of
    // taking their account, and a session holding `admins.edit` is not enough.
    await this.verifyStepUp(scope, actor, command.stepUp, context, 'admin.totp_reset');

    return this.runLockedMutation(
      scope,
      actor,
      { action: 'admin.totp_reset', entityId: targetId },
      async (tx) => {
        assertTenantActive(await this.admins.lockTenantForAdminChange(scope, tx));
        await this.assertSessionStillLive(scope, actor, tx);
        const now = this.clock.now();
        await this.guard.check(scope, actor, 'admins.edit', tx);

        const target = await this.requireOperatorTarget(scope, targetId, tx);
        assertNotSelf(adminIdOf(actor), target.id);
        const targetRoleKeys = await this.admins.roleKeysFor(scope, target.id, tx);
        if (targetRoleKeys.includes(OWNER_ROLE_KEY)) {
          await this.guard.check(scope, actor, 'admins.permissions.edit', tx);
        }
        await this.assertRestoresNoMorePrivilegeThanHeld(scope, actor, target.id, tx);

        const hadSecondFactor = await this.factors.deleteFactor(scope, target.id, tx);
        const sessionsRevoked = await this.sessions.revokeAllForAdmin(
          scope,
          target.id,
          now,
          'second_factor_reset',
          tx,
        );
        await this.audit.record(
          scope,
          actor,
          {
            action: 'admin.totp_reset',
            entityType: 'Admin',
            entityId: target.id,
            // `endedSignIns`, never a key containing `session`: see `resetPassword`.
            before: { hadSecondFactor, liveSignIns: sessionsRevoked },
            after: { state: 'DISABLED', endedSignIns: sessionsRevoked, via: 'OPERATOR' },
            reason: command.reason,
            result: 'SUCCESS',
          },
          tx,
        );
        await this.opsLog.record(
          scope,
          {
            code: 'admin.second_factor_reset' satisfies ManagementAdminEventCode,
            severity: 'WARN',
            message: `two-step sign-in of administrator ${target.username} was reset by an operator`,
            context: { adminId: target.id, hadSecondFactor, endedSignIns: sessionsRevoked },
          },
          tx,
        );
        if (replay !== undefined) {
          await rememberOnce(
            this.idempotency,
            scope,
            replay.namespace,
            replay.idempotencyKey,
            requestHash,
            { hadSecondFactor, sessionsRevoked },
            tx,
          );
        }
        return { admin: target, roleKeys: targetRoleKeys, hadSecondFactor, sessionsRevoked };
      },
    );
  }

  /**
   * The sessions one administrator currently holds.
   *
   * A READ, so it charges `admins.view` and takes no lock — and it is bounded,
   * because an account that has signed in daily for a year has a long history
   * and nobody is going to read four hundred rows.
   *
   * `current` is computed here rather than by the surface: the caller's own
   * session id is in the actor, the surface would have to be told it, and a
   * surface that decides which row is "yours" from anything else is a surface
   * that can get it wrong. It is only ever true when the caller is looking at
   * their own sessions.
   */
  async listSessions(
    scope: ScopeContext,
    actor: ActorContext,
    targetId: AdminId,
  ): Promise<readonly AdminSessionSummary[]> {
    await this.guard.check(scope, actor, 'admins.view');
    // Refuses another tenant's administrator as NOT FOUND, which is also what a
    // caller learns about an id that never existed.
    const target = await this.requireAdmin(scope, targetId);
    const rows = await this.sessions.listForAdmin(
      scope,
      target.id,
      this.clock.now(),
      SESSION_LIST_LIMIT,
    );
    const mine = sessionIdOf(actor);
    return rows.map((row) => ({
      id: row.id,
      issuedAt: row.issuedAt.toISOString(),
      expiresAt: row.expiresAt.toISOString(),
      lastSeenAt: row.lastSeenAt.toISOString(),
      ip: row.ip,
      userAgent: row.userAgent,
      current: mine !== null && row.id === mine,
    }));
  }

  /**
   * Ends every session an administrator holds, without changing their password.
   *
   * Separate from the reset because the operator's two situations are separate:
   * "this credential is compromised" replaces it, and "this person left a
   * session open somewhere" does not. Folding them together would make every
   * lock-out also a password the owner no longer knows.
   *
   * Self-revocation is ALLOWED here, unlike everywhere else in this file. The
   * exemption is from the SELF REFUSAL and the privilege bound, and from those
   * two only: signing yourself out of every device removes authority rather
   * than conferring it, so neither guard has anything to protect. `admins.edit`
   * is still required, of every caller including one naming themselves, and a
   * live session is still required — see the note in the transaction.
   *
   * That last point was written the other way round once, as "a safe act
   * anybody may perform on themselves", and it was wrong: the preflight and the
   * in-transaction check both charge the permission unconditionally. Widening
   * them to exempt a self-target was the other available fix and was refused.
   * Authorization here is deny-by-default, an administrator who wants only
   * their CURRENT session ended already has the logout route, and "sign out
   * everywhere" performed by somebody accountable leaves a better record than
   * the same act performed by whoever is holding the session.
   */
  async revokeSessions(
    scope: ScopeContext,
    actor: ActorContext,
    targetId: AdminId,
    input: unknown,
  ): Promise<number> {
    await this.assertMayAttempt(scope, actor, 'admins.edit', {
      action: 'admin.sessions_revoked',
      entityId: targetId,
    });
    const command = revokeAdminSessionsRequestSchema.parse(input);

    return this.runLockedMutation(
      scope,
      actor,
      { action: 'admin.sessions_revoked', entityId: targetId },
      async (tx) => {
        assertTenantActive(await this.admins.lockTenantForAdminChange(scope, tx));
        /*
         * Checked for EVERY caller, the caller's own id included.
         *
         * An earlier version skipped it for self-revocation, reasoning that a
         * replayed second click arrives after the first has ended the session it
         * came from and should report zero rather than "your session is invalid".
         * That branch could not fire: over HTTP the session is resolved before
         * the controller ever calls this, so a replay is refused at
         * authentication and never reaches the transaction. A mutation that
         * removed the branch changed nothing, which is how it was found.
         *
         * The exception is therefore gone rather than kept as an inert special
         * case with a comment describing behaviour this product does not have —
         * and the first call is unaffected, because liveness is checked before
         * the revocation this transaction performs.
         */
        await this.assertSessionStillLive(scope, actor, tx);
        const now = this.clock.now();
        await this.guard.check(scope, actor, 'admins.edit', tx);

        const target = await this.requireOperatorTarget(scope, targetId, tx);
        const revoked = await this.sessions.revokeAllForAdmin(
          scope,
          target.id,
          now,
          'admin_sessions_revoked',
          tx,
        );

        await this.audit.record(
          scope,
          actor,
          {
            action: 'admin.sessions_revoked',
            entityType: 'Admin',
            entityId: target.id,
            // `liveSignIns`, not `sessionsLive`: see the note on the reset
            // above. A key containing `session` is redacted by the audit
            // writer, which would have left this row saying nothing at all.
            before: { liveSignIns: revoked },
            after: { liveSignIns: 0 },
            reason: command.reason,
            result: 'SUCCESS',
          },
          tx,
        );

        await this.recordAdminChange(
          scope,
          tx,
          'admin.sessions_revoked',
          `every session of administrator ${target.username} was ended`,
          { adminId: target.id, revoked },
        );

        return revoked;
      },
    );
  }

  /**
   * A STEP-UP: the acting administrator proving, for one sensitive act, that they are
   * the account holder and not merely somebody holding their session (D2 review).
   *
   * The password, through `verifyOwnPassword` — the same throttle, the same denial row.
   * Then, when THIS administrator has two-step sign-in on, a current code or an unused
   * backup code too: a step-up weaker than the factor the account signs in with would
   * make the factor decorative for exactly the acts that matter most. The code goes
   * through `verifySecondFactorProof` (the one checker, replay rule included), reserved
   * on the shared throttle first; a wrong one keeps its reservation.
   *
   * Every failure is ONE validation code, `auth.step_up_failed`, so a failed step-up does
   * not sign the operator out of the page. `auth.step_up_factor_required` says only that
   * the actor's own factor is on and no code was sent.
   */
  async verifyStepUp(
    scope: ScopeContext,
    actor: ActorContext,
    input: StepUp | unknown,
    context: PasswordChangeContext,
    action: string,
  ): Promise<void> {
    const stepUp = stepUpSchema.parse(input);
    const adminId = adminIdOf(actor);
    if (adminId === null) {
      throw errors.unauthenticated(IDENTITY_ERROR_CODES.AUTH_REQUIRED, 'Sign in first.');
    }
    if (isSystemContext(scope)) {
      throw errors.validation(
        PLATFORM_ERROR_CODES.TENANT_CONTEXT_MISSING,
        'Re-authentication needs a tenant scope.',
      );
    }
    const tenantScope: TenantContext = scope;
    try {
      await this.verifyOwnPassword(scope, actor, stepUp.password, context, action);
    } catch (error) {
      if (isNexaError(error) && error.code === IDENTITY_ERROR_CODES.AUTH_INVALID_CREDENTIALS) {
        throw stepUpFailed();
      }
      throw error;
    }

    const factor = await this.factors.findFactor(tenantScope, adminId);
    if (factor === null || factor.state !== 'ACTIVE') return;
    if (stepUp.code === undefined && stepUp.backupCode === undefined) {
      await this.audit.record(scope, actor, {
        action,
        entityType: 'Admin',
        entityId: adminId,
        before: null,
        after: { reason: 'SECOND_FACTOR_REQUIRED' },
        result: 'DENIED',
      });
      throw errors.validation(
        IDENTITY_ERROR_CODES.AUTH_STEP_UP_FACTOR_REQUIRED,
        'Your two-step sign-in is on: enter a code from your authenticator or a backup code.',
      );
    }

    const admin = await this.requireAdmin(scope, adminId);
    const method = stepUp.code !== undefined ? 'TOTP' : 'BACKUP_CODE';
    let reserved: Reservation;
    try {
      reserved = await this.throttle.reserve(tenantScope, actor, admin.username, context.ip);
    } catch (error) {
      if (isNexaError(error) && error.code === IDENTITY_ERROR_CODES.AUTH_RATE_LIMITED) {
        await this.audit.record(scope, actor, {
          action,
          entityType: 'Admin',
          entityId: adminId,
          before: null,
          after: { reason: 'THROTTLED', method },
          result: 'DENIED',
        });
      }
      throw error;
    }

    let outcome: { kind: 'OK' } | { kind: 'GONE' } | { kind: 'REJECTED'; detail: string };
    try {
      outcome = await this.uow.run(scope, async (tx) => {
        const locked = await this.factors.lockFactor(tenantScope, adminId, tx);
        if (locked === null || locked.state !== 'ACTIVE') return { kind: 'GONE' as const };
        const verdict = await verifySecondFactorProof(
          { factors: this.factors, cipher: this.cipher },
          tenantScope,
          adminId,
          locked,
          stepUp,
          this.clock.now(),
          tx,
        );
        if (!verdict.accepted) return { kind: 'REJECTED' as const, detail: verdict.reason };
        await this.throttle.releaseIn(tenantScope, admin.username, context.ip, reserved, tx);
        return { kind: 'OK' as const };
      });
    } catch (error) {
      await this.throttle.release(tenantScope, admin.username, context.ip, reserved);
      throw error;
    }
    if (outcome.kind === 'GONE') {
      // The factor was removed meanwhile: the password was the whole proof owed.
      await this.throttle.release(tenantScope, admin.username, context.ip, reserved);
      return;
    }
    if (outcome.kind === 'REJECTED') {
      await this.audit.record(scope, actor, {
        action,
        entityType: 'Admin',
        entityId: adminId,
        before: null,
        after: { reason: 'BAD_SECOND_FACTOR', method, detail: outcome.detail },
        result: 'DENIED',
      });
      throw stepUpFailed();
    }
  }

  /**
   * Proves the caller still knows their OWN password, for an action that needs
   * more than a session (step-up). Returns normally on success; throws on
   * failure. Changes nothing.
   *
   * Its caller is setting the backup password, which decides what every future
   * archive opens with: a stolen session must not be enough for that, and the
   * password is what a session thief does not have.
   *
   * Throttled by the SAME counter login and `changeOwnPassword` use, keyed by
   * the same username, for the reason that method gives: a second, unthrottled
   * door to the same credential turns a session into an unlimited guessing
   * oracle — and each guess spends a production-cost scrypt. A verified failure
   * keeps its reservation; a success gives it back.
   *
   * `action` names the audit row a refusal leaves, so the trail says WHAT the
   * failed step-up was for.
   */
  async verifyOwnPassword(
    scope: ScopeContext,
    actor: ActorContext,
    password: string,
    context: PasswordChangeContext,
    action: string,
  ): Promise<void> {
    const adminId = adminIdOf(actor);
    if (adminId === null) {
      throw errors.unauthenticated(IDENTITY_ERROR_CODES.AUTH_REQUIRED, 'Sign in first.');
    }
    if (isSystemContext(scope)) {
      throw errors.validation(
        PLATFORM_ERROR_CODES.TENANT_CONTEXT_MISSING,
        'Re-authentication needs a tenant scope.',
      );
    }
    const tenantScope: TenantContext = scope;
    const admin = await this.requireAdmin(scope, adminId);
    const credentials = await this.admins.findCredentialsByUsername(scope, admin.username);
    if (credentials === null) {
      throw errors.notFound(IDENTITY_ERROR_CODES.ADMIN_NOT_FOUND, 'No such administrator.');
    }

    const reserved = await this.reservePasswordAttempt(
      tenantScope,
      actor,
      admin.username,
      context.ip,
      adminId,
    );
    let matches: boolean;
    try {
      matches = await this.hasher.verify(password, credentials.passwordHash);
    } catch (error) {
      await this.throttle.release(tenantScope, admin.username, context.ip, reserved);
      throw error;
    }
    if (!matches) {
      await this.audit.record(scope, actor, {
        action,
        entityType: 'Admin',
        entityId: adminId,
        before: null,
        after: { reason: 'REAUTHENTICATION_FAILED' },
        result: 'DENIED',
      });
      throw errors.unauthenticated(
        IDENTITY_ERROR_CODES.AUTH_INVALID_CREDENTIALS,
        'The password is incorrect.',
      );
    }
    await this.throttle.release(tenantScope, admin.username, context.ip, reserved);
  }

  /**
   * Changing one's OWN password.
   *
   * Not covered by `assertNotSelf`: it requires the current password, grants
   * nothing, and refusing it would mean an administrator could never rotate a
   * credential they believe is exposed. It needs no catalog permission for the
   * same reason — the current password IS the authorization.
   */
  async changeOwnPassword(
    scope: ScopeContext,
    actor: ActorContext,
    input: unknown,
    context: PasswordChangeContext,
  ): Promise<void> {
    // Phase 6B: the HOST principal has no password, and an entered session never sets one.
    refuseImpersonatedAccountChange(actor, 'admin.password_change');
    const command = changePasswordRequestSchema.parse(input);
    const adminId = adminIdOf(actor);
    if (adminId === null) {
      throw errors.unauthenticated(IDENTITY_ERROR_CODES.AUTH_REQUIRED, 'Sign in first.');
    }

    const admin = await this.requireAdmin(scope, adminId);
    const credentials = await this.admins.findCredentialsByUsername(scope, admin.username);
    if (credentials === null) {
      throw errors.notFound(IDENTITY_ERROR_CODES.ADMIN_NOT_FOUND, 'No such administrator.');
    }

    // Counted before it is checked, exactly as login is.
    //
    // This endpoint verifies a password and was not throttled at all, so an
    // attacker holding a stolen session could guess the current password
    // without limit — each guess spending a production-cost scrypt derivation,
    // which is a CPU and memory exhaustion path as well as a brute force. And
    // the prize is worse than it looks: finding the password turns a session
    // that expires into a credential that does not.
    //
    // The SAME counter login uses, keyed by the same username. Two counters
    // would let an attacker locked out of login carry on guessing here, which
    // is the same credential by another door.
    // The throttle counts per tenant subject, so this needs a tenant scope. An
    // administrator rotating their own password always has one; asserting it
    // here rather than casting means a system-scoped caller fails loudly
    // instead of counting against a subject that does not exist.
    if (isSystemContext(scope)) {
      throw errors.validation(
        PLATFORM_ERROR_CODES.TENANT_CONTEXT_MISSING,
        'A password change needs a tenant scope.',
      );
    }
    const tenantScope: TenantContext = scope;

    // The throttle subject, resolved by the SURFACE — not `actor.ip`.
    //
    // `actor.ip` is the audit's view: whatever address the request arrived
    // from, kept verbatim so the trail is honest. The throttle needs a
    // different thing, which login already computes: an address that can be
    // BELIEVED as a client's, null when it cannot. Behind a reverse proxy with
    // no usable forwarded address that is the proxy's own IP, and counting
    // against it would let one account's failed rotations lock the address
    // every administrator shares — the installation-wide lockout the login path
    // exists to avoid, reintroduced through the other door. IPv4-mapped forms
    // are normalised there too, and were not here.
    const ip = context.ip;
    const reserved = await this.reservePasswordAttempt(
      tenantScope,
      actor,
      admin.username,
      ip,
      adminId,
    );

    let currentMatches: boolean;
    try {
      currentMatches = await this.hasher.verify(command.currentPassword, credentials.passwordHash);
    } catch (error) {
      // Never judged, so it must not be counted — the same rule login follows.
      await this.throttle.release(tenantScope, admin.username, ip, reserved);
      throw error;
    }

    if (!currentMatches) {
      // A verified failure keeps its reservation. That is the guess being
      // counted, and it is the whole point of the counter.
      await this.audit.record(scope, actor, {
        action: 'admin.password_change',
        entityType: 'Admin',
        entityId: adminId,
        before: null,
        after: null,
        result: 'DENIED',
      });
      throw errors.unauthenticated(
        IDENTITY_ERROR_CODES.AUTH_INVALID_CREDENTIALS,
        'The current password is incorrect.',
      );
    }

    // Correct: give it back, so rotating a password cannot rate-limit the
    // person doing it.
    await this.throttle.release(tenantScope, admin.username, ip, reserved);

    // Re-using the password one already has is not a password change. Verified
    // against the stored hash rather than by comparing plaintexts, so nothing
    // has to hold two passwords at once.
    const reused = await this.hasher.verify(command.newPassword, credentials.passwordHash);
    if (reused) {
      throw errors.validation(
        IDENTITY_ERROR_CODES.ADMIN_PASSWORD_REUSED,
        'The new password must differ from the current one.',
      );
    }

    adminPasswordSchema.parse(command.newPassword);
    // Hashed before the transaction opens: the KDF is intentionally slow, and
    // holding a transaction open for its duration turns one password change into
    // contention for every other writer in the tenant.
    const hash = await this.hasher.hash(command.newPassword);

    // COMPARE-AND-SET, not a blind write.
    //
    // Verification happened outside the transaction — it has to, for the reason
    // above — so between verifying and writing, another rotation can commit.
    // Both requests validated against the same old password; without a
    // predicate, the slower one silently overwrites the newer credential, and
    // it does so from a session the first rotation already revoked. That is a
    // time-of-check-to-time-of-use window measured in hundreds of milliseconds,
    // because scrypt is deliberately slow.
    //
    // The expected hash therefore travels into the UPDATE's WHERE clause. The
    // check and the write become one atomic statement, and a request whose
    // view of the credential is stale updates no rows.
    const rotated = await this.uow.run(scope, async (tx) => {
      // The same serialization the administrator mutations take, for the same
      // three reasons: a stopped tenant must not accept a rotation that was
      // authenticated before it stopped; the timestamp below must describe when
      // this happened rather than when it asked; and the wait itself is what
      // those two are measured against.
      assertTenantActive(await this.admins.lockTenantForAdminChange(scope, tx));

      // Same rule as the administrator mutations: a revoked session performs no
      // writes. The compare-and-set below already loses to a competing
      // ROTATION, but a logout changes no hash, so without this a signed-out
      // request could still commit one.
      await this.assertSessionStillLive(scope, actor, tx);

      // Captured after the wait, not before it. A rotation that queued here
      // while a login issued a session would otherwise revoke that session with
      // a timestamp older than its own issue time.
      const now = this.clock.now();

      const won = await this.admins.compareAndSetPasswordHash(
        scope,
        adminId,
        credentials.passwordHash,
        hash,
        now,
        tx,
      );
      // Nothing else has run yet, so throwing here rolls back an empty
      // transaction: no revocation, no audit row claiming success, no event.
      if (!won) return false;

      // Everything below commits with the rotation or not at all. It used to be
      // two transactions, and a failure in between left the credential replaced
      // while every session opened with the old one stayed live.
      //
      // ALL sessions are revoked, including the one making the request. An
      // administrator rotating a password they believe is exposed cannot know
      // which live session is the attacker's, so keeping "theirs" would be a
      // guess. They sign in again; the surface clears the cookie.
      await this.sessions.revokeAllForAdmin(scope, adminId, now, 'password_changed', tx);

      await this.audit.record(
        scope,
        actor,
        {
          action: 'admin.password_change',
          entityType: 'Admin',
          entityId: adminId,
          before: null,
          after: { changedAt: now.toISOString(), bySelf: true },
          result: 'SUCCESS',
        },
        tx,
      );

      await this.recordAdminChange(
        scope,
        tx,
        'admin.password_changed',
        'an administrator changed their own password',
        { adminId, bySelf: true },
      );
      await this.outbox.write(tx, actor, {
        eventType: 'AdminPasswordChanged',
        aggregateType: 'Admin',
        aggregateId: adminId,
        payload: { bySelf: true },
      });

      return true;
    });

    if (!rotated) {
      // Recorded outside the aborted transaction, so the denial survives the
      // rollback that discarded everything else.
      await this.audit.record(scope, actor, {
        action: 'admin.password_change',
        entityType: 'Admin',
        entityId: adminId,
        before: null,
        after: { reason: 'STALE_CREDENTIAL' },
        result: 'DENIED',
      });
      // UNAUTHENTICATED rather than CONFLICT: the credential this request
      // validated against no longer exists, and the session it arrived on was
      // revoked by whoever won. There is nothing to retry — sign in again.
      throw errors.unauthenticated(
        IDENTITY_ERROR_CODES.ADMIN_PASSWORD_STALE,
        'The password was changed by another request. Sign in again.',
      );
    }
  }

  // ---------------------------------------------------------------------------
  // Phase D3 — roles (program §18), over the EXISTING authorization model
  // ---------------------------------------------------------------------------

  /**
   * Every role, with its version and the administrators holding it. A READ: `admins.view`,
   * the permission the roles catalogue has always charged.
   */
  async listManagedRoles(scope: ScopeContext, actor: ActorContext): Promise<RoleView[]> {
    await this.guard.check(scope, actor, 'admins.view');
    // ONE snapshot (Codex 4173474753): a role's permissions and the version an edit will
    // name must come from the same state, or a stale set paired with a newer version
    // defeats the optimistic check it exists for.
    const rows = await this.uow.runSnapshot(scope, (tx) => this.roles.listForManagement(scope, tx));
    return rows.map(toRoleView);
  }

  /**
   * One administrator's authority, explained — and computed by THE resolver, through the
   * guard, as that administrator. Not a copy of the rule: what this answers is exactly
   * what a request of theirs would be checked against, DENY overrides and the
   * dependency pass included. A disabled administrator holds nothing, and says so.
   */
  async effectivePermissions(
    scope: ScopeContext,
    actor: ActorContext,
    targetId: AdminId,
  ): Promise<EffectivePermissionsResponse> {
    await this.guard.check(scope, actor, 'admins.view');
    // Every read — and the resolver's own — in ONE snapshot (Codex 4173474764), so the
    // explanation and the answer describe the same state: a role unassigned between two
    // reads must not appear in one half and not the other.
    return this.uow.runSnapshot(scope, (tx) => this.readEffective(scope, actor, targetId, tx));
  }

  private async readEffective(
    scope: ScopeContext,
    actor: ActorContext,
    targetId: AdminId,
    tx: TransactionScope,
  ): Promise<EffectivePermissionsResponse> {
    const target = await this.requireAdmin(scope, targetId, tx);
    const roleKeys = await this.admins.roleKeysFor(scope, target.id, tx);
    const held = (await this.roles.list(scope, tx)).filter((role) => roleKeys.includes(role.key));
    const rolePermissions = await this.roles.permissionsForAdmin(scope, target.id, tx);
    const overrides = await this.roles.overridesForAdmin(scope, target.id, tx);
    const effective = await this.guard.permissionsOf(
      scope,
      {
        type: 'WEB_ADMIN',
        id: target.id,
        label: target.username,
        surface: actor.surface,
        correlationId: actor.correlationId,
      },
      tx,
    );
    const now = this.clock.now();
    return {
      adminId: target.id,
      active: target.status === 'ACTIVE',
      roles: held.map((role) => ({ key: role.key, name: role.name })),
      rolePermissions: [...new Set(rolePermissions)].sort(),
      overrides: overrides
        .map((override) => ({
          permissionKey: override.permissionKey,
          effect: override.effect,
          reason: override.reason,
          expiresAt: override.expiresAt === null ? null : override.expiresAt.toISOString(),
          active: override.expiresAt === null || override.expiresAt.getTime() > now.getTime(),
        }))
        .sort((a, b) => a.permissionKey.localeCompare(b.permissionKey)),
      effective: [...effective].sort(),
    };
  }

  /** W16: sets one administrator's exception to their roles. See `changeOverride`. */
  setPermissionOverride(
    scope: ScopeContext,
    actor: ActorContext,
    targetId: AdminId,
    input: unknown,
  ): Promise<EffectivePermissionsResponse> {
    return this.changeOverride(scope, actor, targetId, 'admin.permission_override_set', () =>
      setPermissionOverrideRequestSchema.parse(input),
    );
  }

  /** W16: removes it, so that the roles alone decide again. */
  removePermissionOverride(
    scope: ScopeContext,
    actor: ActorContext,
    targetId: AdminId,
    input: unknown,
  ): Promise<EffectivePermissionsResponse> {
    return this.changeOverride(scope, actor, targetId, 'admin.permission_override_removed', () =>
      removePermissionOverrideRequestSchema.parse(input),
    );
  }

  /**
   * One write path for both, in the shape of `setRoles`: `admins.permissions.edit` charged
   * before the parse and again under the tenant lock, and every decision taken from the
   * locked state. Beyond that:
   *
   *   - never on oneself, and never on an OWNER: an owner holds everything by definition, and
   *     a DENY on `admins.edit` would be a lockout the last-owner count cannot see;
   *   - the authority the target GAINS, resolved before and after by the guard's own rule,
   *     must be the actor's to give. That covers a GRANT, lifting a DENY, and a read whose
   *     return revives the actions that need it. A DENY that will lapse by itself is judged
   *     as if it had, because nobody is asked again at that moment;
   *   - a GRANT that would confer nothing — the read it needs is missing — is refused rather
   *     than stored as a promise the resolver silently breaks;
   *   - a CRITICAL permission needs the target's username typed.
   */
  private async changeOverride(
    scope: ScopeContext,
    actor: ActorContext,
    targetId: AdminId,
    action: 'admin.permission_override_set' | 'admin.permission_override_removed',
    parse: () => RemovePermissionOverrideRequest | SetPermissionOverrideRequest,
  ): Promise<EffectivePermissionsResponse> {
    const denial = { action, entityId: targetId };
    await this.assertMayAttempt(scope, actor, 'admins.permissions.edit', denial);
    const command = parse();
    assertNotSelf(adminIdOf(actor), targetId);
    const [permissionKey] = knownPermissions([command.permissionKey]) as [PermissionKey];
    const { idempotencyKey, confirmation, ...body } = command;
    const requestHash = hashRequest({ op: action, actorId: adminIdOf(actor), targetId, ...body });
    const replayed = await this.idempotency.find<EffectivePermissionsResponse>(
      scope,
      'WEB',
      idempotencyKey,
      requestHash,
    );
    if (replayed !== null) return replayed.result;

    return this.runLockedMutation(scope, actor, denial, async (tx) => {
      assertTenantActive(await this.admins.lockTenantForAdminChange(scope, tx));
      await this.assertSessionStillLive(scope, actor, tx);
      await this.guard.check(scope, actor, 'admins.permissions.edit', tx);
      const target = await this.requireOperatorTarget(scope, targetId, tx);
      assertNotSelf(adminIdOf(actor), target.id);
      if ((await this.admins.roleKeysFor(scope, target.id, tx)).includes(OWNER_ROLE_KEY)) {
        throw errors.conflict(
          IDENTITY_ERROR_CODES.ADMIN_OWNER_OVERRIDE_REFUSED,
          'An owner holds every permission. Remove the owner role first.',
        );
      }
      assertConfirmed(
        target.username,
        criticalPermissionChanges([], [permissionKey]),
        confirmation,
      );

      const now = this.clock.now();
      const next: PermissionOverride | null =
        'effect' in command
          ? {
              permissionKey,
              effect: command.effect,
              reason: command.reason,
              expiresAt: command.expiresAt === null ? null : new Date(command.expiresAt),
            }
          : null;
      if (next !== null && next.expiresAt !== null && next.expiresAt <= now) {
        throw errors.validation(
          IDENTITY_ERROR_CODES.OVERRIDE_EXPIRY_INVALID,
          'An override must expire in the future.',
        );
      }
      const before = (await this.roles.overridesForAdmin(scope, target.id, tx)).filter(
        (one) => one.permissionKey === permissionKey,
      );
      const heldBefore = await this.guard.permissionsIfActive(scope, target.id, tx);
      // Lifted first, whatever comes next: what the target may do once a DENY has lapsed is
      // part of what this write gives them.
      await this.roles.removeOverrides(scope, target.id, permissionKey, tx);
      const lifted = await this.guard.permissionsIfActive(scope, target.id, tx);
      if (next !== null) {
        await this.roles.replaceOverride(scope, target.id, next, adminIdOf(actor), now, tx);
      }
      const heldAfter = await this.guard.permissionsIfActive(scope, target.id, tx);
      if (next?.effect === 'GRANT' && !heldAfter.has(permissionKey)) {
        throw errors.validation(
          IDENTITY_ERROR_CODES.ROLE_PERMISSIONS_INCOHERENT,
          'This administrator is missing the permission it needs to be usable.',
          {
            missing: [{ permission: permissionKey, requires: PERMISSION_REQUIRES[permissionKey] }],
          },
        );
      }
      const wasDenied = before.some((one) => one.effect === 'DENY');
      // Extending a grant also confers the permissions this override unlocks after its old expiry.
      const extendsGrant =
        next?.effect === 'GRANT' &&
        before.some(
          (previous) =>
            previous.effect === 'GRANT' &&
            previous.expiresAt !== null &&
            previous.expiresAt > now &&
            (next.expiresAt === null || next.expiresAt > previous.expiresAt),
        );
      const criticalChanged = criticalPermissionChanges([...heldBefore], [...heldAfter]);
      if (extendsGrant || (next?.effect === 'DENY' && next.expiresAt !== null)) {
        criticalChanged.push(...criticalPermissionChanges([...heldAfter], [...lifted]));
      }
      assertConfirmed(target.username, [...new Set(criticalChanged)].sort(), confirmation);
      const reachable = new Set([
        ...heldAfter,
        ...(wasDenied && next?.expiresAt !== null ? lifted : []),
      ]);
      const own = await this.guard.permissionsOf(scope, actor, tx);
      const excess = [...reachable]
        .filter(
          (key) =>
            !own.has(key) &&
            (!heldBefore.has(key) || (extendsGrant && (key === permissionKey || !lifted.has(key)))),
        )
        .sort();
      if (excess.length > 0) {
        throw errors.permissionDenied(
          IDENTITY_ERROR_CODES.ADMIN_PRIVILEGE_ESCALATION,
          'You cannot grant a permission you do not hold yourself.',
          { permissions: excess },
        );
      }
      const wire = (one: PermissionOverride) => ({
        effect: one.effect,
        reason: one.reason,
        expiresAt: one.expiresAt?.toISOString() ?? null,
      });
      const answer = await this.readEffective(scope, actor, target.id, tx);
      if (next !== null || before.length > 0) {
        await this.audit.record(
          scope,
          actor,
          {
            action,
            entityType: 'Admin',
            entityId: target.id,
            before: { permissionKey, overrides: before.map(wire) },
            after: {
              permissionKey,
              overrides: next === null ? [] : [wire(next)],
              gained: [...heldAfter].filter((key) => !heldBefore.has(key)).sort(),
              lost: [...heldBefore].filter((key) => !heldAfter.has(key)).sort(),
            },
            reason: command.reason,
            result: 'SUCCESS',
          },
          tx,
        );
        await this.recordAdminChange(
          scope,
          tx,
          'admin.permissions_changed',
          `administrator ${target.username} had a permission override changed`,
          { adminId: target.id, permissionKey, effect: next?.effect ?? null },
        );
      }
      await rememberOnce(this.idempotency, scope, 'WEB', idempotencyKey, requestHash, answer, tx);
      return answer;
    });
  }

  /**
   * Creates a CUSTOM role (create and clone are this one write; a clone names its source).
   *
   * `admins.permissions.edit`, charged twice like every privilege write here — a cheap
   * audited preflight, and the check of record under the tenant lock. Beyond the
   * permission, the four rules that make a role safe to compose:
   *
   *   - every key is in the frozen catalogue (`role.unknown_permission`);
   *   - the set is COHERENT: no action without the read it needs, the same table the
   *     resolver applies (`role.permissions_incoherent`) — refused here, where there is
   *     still somebody to tell, rather than silently dropped on every request;
   *   - nothing the ACTOR does not hold: a role is a way to hand authority out, and the
   *     amplification rule `create` and `setRoles` follow applies to it too;
   *   - a CRITICAL permission needs the typed confirmation, checked here, not only drawn.
   */
  async createRole(scope: ScopeContext, actor: ActorContext, input: unknown): Promise<RoleView> {
    await this.assertMayAttempt(scope, actor, 'admins.permissions.edit', {
      action: 'role.create',
      entityId: null,
      entityType: 'Role',
    });
    const command = createRoleRequestSchema.parse(input);
    const permissions = coherentPermissionSet(command.permissions);
    assertConfirmed(command.key, criticalPermissionChanges([], permissions), command.confirmation);

    const requestHash = hashRequest({
      op: 'role.create',
      actorId: adminIdOf(actor),
      key: command.key,
      name: command.name,
      permissions,
      clonedFrom: command.clonedFrom ?? null,
      // The reason is part of the command (Codex 4173474761): one key reused with a
      // different reason is a different request, refused rather than replayed.
      reason: command.reason,
      confirmation: command.confirmation ?? null,
    });
    const replay = replayOf(command.idempotencyKey);
    if (replay !== undefined) {
      const found = await this.idempotency.find<{ readonly role: RoleView }>(
        scope,
        replay.namespace,
        replay.idempotencyKey,
        requestHash,
      );
      // The FIRST response, as stored with the write — not today's state of the role.
      if (found !== null) return found.result.role;
    }

    return this.runLockedMutation(
      scope,
      actor,
      { action: 'role.create', entityId: command.key, entityType: 'Role' },
      async (tx) => {
        assertTenantActive(await this.admins.lockTenantForAdminChange(scope, tx));
        await this.assertSessionStillLive(scope, actor, tx);
        await this.guard.check(scope, actor, 'admins.permissions.edit', tx);
        if ((await this.roles.findByKey(scope, command.key, tx)) !== null) {
          throw errors.conflict(
            IDENTITY_ERROR_CODES.ROLE_KEY_TAKEN,
            'A role with this key exists.',
          );
        }
        await this.assertHoldsAll(scope, actor, permissions, tx);
        const now = this.clock.now();
        await this.roles.createCustom(
          scope,
          {
            id: this.ids.uuid() as RoleId,
            key: command.key,
            name: command.name,
            permissions,
            now,
          },
          tx,
        );
        await this.audit.record(
          scope,
          actor,
          {
            action: 'role.create',
            entityType: 'Role',
            entityId: command.key,
            before: null,
            after: {
              key: command.key,
              name: command.name,
              permissions,
              clonedFrom: command.clonedFrom ?? null,
              criticalChanged: criticalPermissionChanges([], permissions),
            },
            reason: command.reason,
            result: 'SUCCESS',
          },
          tx,
        );
        await this.recordAdminChange(
          scope,
          tx,
          'admin.role_created',
          `role ${command.key} was created`,
          { roleKey: command.key, granted: permissions.length },
        );
        // Read on the locked connection, before the commit (Codex 4173474758): the
        // answer is this write's result, never whatever the role is after somebody else.
        const created = await this.lockedRoleView(scope, command.key, tx);
        if (replay !== undefined) {
          await rememberOnce(
            this.idempotency,
            scope,
            replay.namespace,
            replay.idempotencyKey,
            requestHash,
            { role: created },
            tx,
          );
        }
        return created;
      },
    );
  }

  /**
   * Edits a role's name and permission set — never its key — from the version it was
   * read at. The OWNER role is immutable: it carries the whole catalogue and every
   * last-owner protection counts its holders, so an owner role that could lose
   * `admins.edit` would be an installation whose owners cannot administer it. Other
   * system roles may be edited; their permissions were always a creation default.
   *
   * The actor must hold everything the role grants BEFORE and AFTER: adding authority
   * one does not hold is the amplification rule, and rewriting a role more privileged
   * than oneself is acting on people one could not otherwise touch.
   */
  async updateRole(
    scope: ScopeContext,
    actor: ActorContext,
    key: string,
    input: unknown,
  ): Promise<RoleView> {
    await this.assertMayAttempt(scope, actor, 'admins.permissions.edit', {
      action: 'role.update',
      entityId: key,
      entityType: 'Role',
    });
    const command = updateRoleRequestSchema.parse(input);
    if (isImmutableRole(key)) throw roleImmutable();
    const permissions = coherentPermissionSet(command.permissions);
    const requestHash = hashRequest({
      op: 'role.update',
      actorId: adminIdOf(actor),
      key,
      name: command.name,
      permissions,
      expectedVersion: command.expectedVersion,
      reason: command.reason,
      confirmation: command.confirmation ?? null,
    });
    const replay = replayOf(command.idempotencyKey);
    if (replay !== undefined) {
      const found = await this.idempotency.find<{ readonly role: RoleView }>(
        scope,
        replay.namespace,
        replay.idempotencyKey,
        requestHash,
      );
      if (found !== null) return found.result.role;
    }

    return this.runLockedMutation(
      scope,
      actor,
      { action: 'role.update', entityId: key, entityType: 'Role' },
      async (tx) => {
        assertTenantActive(await this.admins.lockTenantForAdminChange(scope, tx));
        await this.assertSessionStillLive(scope, actor, tx);
        await this.guard.check(scope, actor, 'admins.permissions.edit', tx);
        const role = await this.roles.lockByKey(scope, key, tx);
        if (role === null) throw roleNotFound();
        if (isImmutableRole(role.key)) throw roleImmutable();
        if (role.version !== command.expectedVersion) throw versionConflict(role.version);
        const critical = criticalPermissionChanges(role.permissions, permissions);
        assertConfirmed(role.key, critical, command.confirmation);
        await this.assertHoldsAll(scope, actor, [...role.permissions, ...permissions], tx);

        const added = permissions.filter((one) => !role.permissions.includes(one));
        const removed = role.permissions.filter((one) => !permissions.includes(one));
        if (added.length === 0 && removed.length === 0 && role.name === command.name) {
          // Nothing to change: no version bump, no audit row claiming a change — but the
          // replay IS recorded (Codex 4173474756), so a retry of this request after
          // somebody else's edit gets this answer, not a version conflict.
          const unchanged = await this.lockedRoleView(scope, role.key, tx);
          if (replay !== undefined) {
            await rememberOnce(
              this.idempotency,
              scope,
              replay.namespace,
              replay.idempotencyKey,
              requestHash,
              { role: unchanged },
              tx,
            );
          }
          return unchanged;
        }
        const now = this.clock.now();
        if (
          !(await this.roles.replace(
            scope,
            role.id,
            role.version,
            { name: command.name, permissions, now },
            tx,
          ))
        ) {
          throw versionConflict(role.version);
        }
        await this.audit.record(
          scope,
          actor,
          {
            action: 'role.update',
            entityType: 'Role',
            entityId: role.key,
            before: { name: role.name, permissions: role.permissions, version: role.version },
            after: {
              name: command.name,
              permissions,
              version: role.version + 1,
              added,
              removed,
              criticalChanged: critical,
            },
            reason: command.reason,
            result: 'SUCCESS',
          },
          tx,
        );
        await this.recordAdminChange(
          scope,
          tx,
          'admin.role_updated',
          `role ${role.key} was changed`,
          { roleKey: role.key, added: added.length, removed: removed.length, critical },
        );
        const updated = await this.lockedRoleView(scope, role.key, tx);
        if (replay !== undefined) {
          await rememberOnce(
            this.idempotency,
            scope,
            replay.namespace,
            replay.idempotencyKey,
            requestHash,
            { role: updated },
            tx,
          );
        }
        return updated;
      },
    );
  }

  /**
   * Deletes a CUSTOM role nobody holds. A system role is never deleted (the trigger in
   * migration 0006 backs this up), and a role somebody holds is refused rather than
   * silently unassigned: removing authority from people is `setRoles`, with its own
   * last-owner and self rules, not a side effect of tidying the catalogue.
   */
  async deleteRole(
    scope: ScopeContext,
    actor: ActorContext,
    key: string,
    input: unknown,
  ): Promise<{ deleted: true; key: string }> {
    await this.assertMayAttempt(scope, actor, 'admins.permissions.edit', {
      action: 'role.delete',
      entityId: key,
      entityType: 'Role',
    });
    const command = deleteRoleRequestSchema.parse(input);
    if (isImmutableRole(key)) throw roleImmutable();
    const requestHash = hashRequest({
      op: 'role.delete',
      actorId: adminIdOf(actor),
      key,
      expectedVersion: command.expectedVersion,
      reason: command.reason,
      confirmation: command.confirmation ?? null,
    });
    const replay = replayOf(command.idempotencyKey);
    if (replay !== undefined) {
      const found = await this.idempotency.find<{ readonly key: string }>(
        scope,
        replay.namespace,
        replay.idempotencyKey,
        requestHash,
      );
      if (found !== null) return { deleted: true, key };
    }

    await this.runLockedMutation(
      scope,
      actor,
      { action: 'role.delete', entityId: key, entityType: 'Role' },
      async (tx) => {
        assertTenantActive(await this.admins.lockTenantForAdminChange(scope, tx));
        await this.assertSessionStillLive(scope, actor, tx);
        await this.guard.check(scope, actor, 'admins.permissions.edit', tx);
        const role = await this.roles.lockByKey(scope, key, tx);
        if (role === null) throw roleNotFound();
        if (role.isSystem || isImmutableRole(role.key)) throw roleImmutable();
        if (role.version !== command.expectedVersion) throw versionConflict(role.version);
        const holders = await this.roles.holderCount(scope, role.id, tx);
        if (holders > 0) {
          throw errors.conflict(
            IDENTITY_ERROR_CODES.ROLE_IN_USE,
            'Administrators hold this role. Take it from them first.',
            { holders },
          );
        }
        assertConfirmed(
          role.key,
          holdsCriticalPermission(role.permissions)
            ? criticalPermissionChanges(role.permissions, [])
            : [],
          command.confirmation,
        );
        await this.assertHoldsAll(scope, actor, role.permissions, tx);
        if (!(await this.roles.deleteCustom(scope, role.id, role.version, tx))) {
          throw versionConflict(role.version);
        }
        await this.audit.record(
          scope,
          actor,
          {
            action: 'role.delete',
            entityType: 'Role',
            entityId: role.key,
            before: { name: role.name, permissions: role.permissions, version: role.version },
            after: null,
            reason: command.reason,
            result: 'SUCCESS',
          },
          tx,
        );
        await this.recordAdminChange(
          scope,
          tx,
          'admin.role_deleted',
          `role ${role.key} was deleted`,
          { roleKey: role.key },
        );
        if (replay !== undefined) {
          await rememberOnce(
            this.idempotency,
            scope,
            replay.namespace,
            replay.idempotencyKey,
            requestHash,
            { key: role.key },
            tx,
          );
        }
      },
    );
    return { deleted: true, key };
  }

  /** Refuses a permission set the actor does not wholly hold — by the guard's own rule. */
  private async assertHoldsAll(
    scope: ScopeContext,
    actor: ActorContext,
    permissions: readonly PermissionKey[],
    tx: unknown,
  ): Promise<void> {
    if (adminIdOf(actor) === null) return;
    const held = await this.guard.permissionsOf(scope, actor, tx);
    const excess = this.guard
      .delegableIn(scope, new Set(permissions))
      .filter((one) => !held.has(one))
      .sort();
    if (excess.length > 0) {
      throw errors.permissionDenied(
        IDENTITY_ERROR_CODES.ADMIN_PRIVILEGE_ESCALATION,
        'You cannot grant, or change a role granting, a permission you do not hold yourself.',
        { permissions: excess },
      );
    }
  }

  /** The role as this transaction sees it — inside the lock that wrote it. */
  private async lockedRoleView(
    scope: ScopeContext,
    key: string,
    tx: TransactionScope,
  ): Promise<RoleView> {
    const found = (await this.roles.listForManagement(scope, tx)).find((role) => role.key === key);
    if (found === undefined) throw roleNotFound();
    return toRoleView(found);
  }

  /**
   * Refuses to grant a permission the acting administrator does not hold.
   *
   * Without this, `admins.edit` silently confers every assignable role's
   * powers: create an administrator with the `finance` role, set its password,
   * sign in as it. The self-modification guard does not help — the puppet is
   * somebody else — so the two rules only work together.
   *
   * An owner holds the whole catalog, so this never constrains them. It
   * constrains a DELEGATED admin manager, which is the case the rule exists
   * for and the case that will actually occur once roles are edited.
   */
  private async assertGrantsNoMorePrivilegeThanHeld(
    scope: ScopeContext,
    actor: ActorContext,
    roleKeys: readonly string[],
    tx?: unknown,
  ): Promise<void> {
    const actorId = adminIdOf(actor);
    if (actorId === null) return;

    // The actor's EFFECTIVE permissions, resolved by the same rule the guard
    // uses — `(roles ∪ GRANT) − DENY`. This used to read the raw union of the
    // actor's roles, which ignores overrides in both directions. The dangerous
    // direction: an actor with a DENY on `refunds.issue` was refused it
    // directly, then handed it out by creating an administrator with a role
    // that carries it and choosing that account's password. A permission the
    // system says you do not have is not one you may delegate.
    const held = await this.guard.permissionsOf(scope, actor, tx);
    const granting = new Set<string>();
    for (const role of await this.roles.list(scope, tx)) {
      if (!roleKeys.includes(role.key)) continue;
      for (const permission of role.permissions) granting.add(permission);
    }

    const excess = this.guard
      .delegableIn(scope, granting as Set<PermissionKey>)
      .filter((permission) => !held.has(permission))
      .sort();
    if (excess.length > 0) {
      throw errors.permissionDenied(
        IDENTITY_ERROR_CODES.ADMIN_PRIVILEGE_ESCALATION,
        'You cannot grant a permission you do not hold yourself.',
        { permissions: excess },
      );
    }
  }

  /**
   * Refuses to restore authority the acting administrator does not hold.
   *
   * The counterpart of `assertGrantsNoMorePrivilegeThanHeld` for the one path
   * that confers permissions without naming any: flipping a disabled account
   * back to ACTIVE. What comes back is resolved by the guard's own rule rather
   * than recomputed here, including the target's own overrides — a DENY on the
   * target still subtracts, and a GRANT on the target still counts as authority
   * being restored.
   */
  private async assertRestoresNoMorePrivilegeThanHeld(
    scope: ScopeContext,
    actor: ActorContext,
    targetId: AdminId,
    tx?: unknown,
  ): Promise<void> {
    if (adminIdOf(actor) === null) return;

    const restoring = await this.guard.permissionsIfActive(scope, targetId, tx);
    if (restoring.size === 0) return;

    const held = await this.guard.permissionsOf(scope, actor, tx);
    const excess = [...restoring].filter((permission) => !held.has(permission)).sort();
    if (excess.length > 0) {
      throw errors.permissionDenied(
        IDENTITY_ERROR_CODES.ADMIN_PRIVILEGE_ESCALATION,
        'You cannot restore an administrator holding permissions you do not hold yourself.',
        { permissions: excess },
      );
    }
  }

  /**
   * The cheap pre-lock authorization check, with its denial audited.
   *
   * The check itself is only a fast rejection — the decision that counts is
   * re-run under the tenant lock. But it is also the one an ordinary
   * unauthorized request actually hits, and it used to throw straight out of
   * the service: the guard wrote its operational event and nothing wrote the
   * `DENIED` audit row. Whether an attempted administrator mutation appeared in
   * the audit log therefore depended on WHEN the denial fired — early, and it
   * vanished; late, because the actor lost authority mid-request, and it was
   * recorded. That is precisely the "activity feed with no attempt history" the
   * legacy system had.
   *
   * Only the audit row is written here. The guard already records the
   * operational event for a check made outside a transaction;
   * `runLockedMutation` records it when the guard reports it did not
   * (`denialEventRecorded`), which for an in-lock check is always.
   */
  private async assertMayAttempt(
    scope: ScopeContext,
    actor: ActorContext,
    permission: PermissionKey,
    denial: { action: string; entityId: string | null; entityType?: string },
  ): Promise<void> {
    try {
      await this.guard.check(scope, actor, permission);
    } catch (error) {
      if (isNexaError(error) && error.kind === 'PERMISSION_DENIED') {
        await this.audit.record(scope, actor, {
          action: denial.action,
          entityType: denial.entityType ?? 'Admin',
          entityId: denial.entityId,
          before: null,
          after: { deniedPermission: permission },
          result: 'DENIED',
        });
      }
      throw error;
    }
  }

  /**
   * Refuses if the session authorising this request has been revoked.
   *
   * Session validity is established once, when the request arrives, and then
   * the request does work. A logout or a password rotation committing in that
   * window revokes the session — and without re-reading it here, the request
   * still commits. That would make "a rotation revokes every session" true of
   * the rows and false of the requests already in flight, which is the one
   * thing rotation exists to guarantee.
   *
   * Read on the LOCKED connection, inside the transaction that is about to
   * commit, for the same reason the actor's permissions are.
   */
  private async assertSessionStillLive(
    scope: ScopeContext,
    actor: ActorContext,
    tx: TransactionScope,
  ): Promise<void> {
    const sessionId = actor.sessionId;
    // System work has no session. It is fenced by the boundary check and by
    // holding only what the contract grants `SYSTEM_JOB`, not by this.
    if (sessionId === undefined) return;

    const live = await this.sessions.isLive(
      scope,
      sessionId as AdminSessionId,
      this.clock.now(),
      tx,
    );
    if (!live) {
      throw errors.unauthenticated(
        IDENTITY_ERROR_CODES.AUTH_SESSION_INVALID,
        'The session is not valid. Sign in again.',
      );
    }
  }

  /**
   * The management-facing operational event for an administrator change.
   *
   * Owner revision 24 names administrator changes — adds, removals, role and
   * permission changes — as belonging on the Web Admin's Management Alerts
   * page. That page reads `operational_events`; these changes were only ever
   * written to `audit_logs`, under an `action` that merely LOOKED like an
   * event code. `MANAGEMENT_EVENT_CODE_PREFIXES = ['admin.']` matched the
   * audit vocabulary and therefore matched nothing the page could read, so
   * the requirement was claimed and not delivered.
   *
   * Recorded inside the caller's transaction, beside the audit row, so the two
   * records cannot disagree about whether the change happened.
   *
   * NO `dedupeKey`: each of these is a distinct act by a distinct person at a
   * distinct time, and collapsing "roles changed" onto one row with a counter
   * would destroy exactly the history an operator opens this page to read.
   * They are one-shot records, which is why they are in
   * `MANAGEMENT_EVENT_CODES` and NOT in `MANAGEMENT_CONDITION_CODES`: nothing
   * resolves them, and the dashboard's "needs attention" card must not fill
   * with them.
   */
  private async recordAdminChange(
    scope: ScopeContext,
    tx: TransactionScope,
    code: ManagementAdminEventCode,
    message: string,
    context: Record<string, unknown>,
  ): Promise<void> {
    await this.opsLog.record(scope, { code, severity: 'INFO', message, context }, tx);
  }

  /** The replay record for `setStatus`, written only when the caller named a key. */
  private async rememberStatus(
    scope: ScopeContext,
    replay:
      { readonly namespace: IdempotencyNamespace; readonly idempotencyKey: string } | undefined,
    requestHash: string,
    status: string,
    tx: TransactionScope,
  ): Promise<void> {
    if (replay === undefined) return;
    await rememberOnce(
      this.idempotency,
      scope,
      replay.namespace,
      replay.idempotencyKey,
      requestHash,
      { status },
      tx,
    );
  }

  /** The replay record for `setRoles`, written only when the caller named a key. */
  private async rememberRoles(
    scope: ScopeContext,
    replay:
      { readonly namespace: IdempotencyNamespace; readonly idempotencyKey: string } | undefined,
    requestHash: string,
    roleKeys: string[],
    tx: TransactionScope,
  ): Promise<void> {
    if (replay === undefined) return;
    await rememberOnce(
      this.idempotency,
      scope,
      replay.namespace,
      replay.idempotencyKey,
      requestHash,
      { roleKeys },
      tx,
    );
  }

  /**
   * Runs a locked mutation and records a denial once the transaction is gone.
   *
   * The guard deliberately does not write its operational event from inside a
   * transaction: it would take a second pool connection while holding one and
   * the tenant lock, and the row would roll back with the denial anyway. So the
   * transactional caller records it here — on the pool, after the rollback,
   * where both are safe — unless the guard reports it already did
   * (`denialEventRecorded`), which is the question every after-the-fact
   * recorder asks so that one refusal is one event (OQ-3D-03).
   *
   * Not every denial this catches came from the guard. An escalation refusal
   * (`assertGrantsNoMorePrivilegeThanHeld`, `assertRestoresNoMorePrivilegeThanHeld`)
   * is thrown by this service, carries no marker, and is recorded here alone.
   *
   * The audit row is the more important half, and it is written FIRST. A
   * refused administrative mutation is exactly the kind of event an operator
   * needs to see later, and before this it left no trace at all for
   * `setStatus` and `setRoles`. The two writes are not atomic; if the event
   * write fails, the audit row is already there and the write's error is
   * what the caller sees in place of the 403.
   */
  private async runLockedMutation<T>(
    scope: ScopeContext,
    actor: ActorContext,
    denial: { action: string; entityId: string | null; entityType?: string },
    fn: (tx: TransactionScope) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.uow.run(scope, fn);
    } catch (error) {
      if (isNexaError(error) && error.kind === 'PERMISSION_DENIED') {
        // A guard denial names one permission under `permission`; an
        // amplification refusal names the whole offending set under
        // `permissions`. Reading only the singular recorded the second — the
        // more serious of the two, an administrator caught trying to confer
        // authority they do not hold — as permission `unknown` in the
        // operational log and `null` in the audit row, which is precisely the
        // record an operator would need and the one they would not get.
        const single = error.details['permission'];
        const many = error.details['permissions'];
        const attempted = Array.isArray(many) ? many.map(String) : single ? [String(single)] : [];

        // The audit row FIRST. It is the half an operator needs later, and a
        // failing operational-event write must not cost it: the two are
        // separate writes on the pool, nothing makes them atomic, and the
        // order is the only thing that decides which survives.
        await this.audit.record(scope, actor, {
          action: denial.action,
          entityType: denial.entityType ?? 'Admin',
          entityId: denial.entityId,
          before: null,
          after: {
            deniedPermission: attempted[0] ?? null,
            // The full set, and the code that distinguishes a plain denial from
            // an attempted escalation. One name is not the story when somebody
            // tried to hand out five permissions at once.
            deniedPermissions: attempted,
            reason: error.code,
          },
          result: 'DENIED',
        });
        // The guard is the authority on whether the operational event exists
        // (OQ-3D-03). Every check inside a locked mutation passes `tx`, so the
        // guard wrote nothing and this is the emitter — but that is a fact
        // about today's callers, not a rule this function can see, and the
        // shared recorder learned the hard way that "the guard wrote nothing"
        // is exactly the sentence that goes false one call site over. Ask.
        if (!denialEventRecorded(error)) {
          await this.opsLog.record(scope, this.guard.denialEvent(actor, attempted[0] ?? 'unknown'));
        }
      }
      throw error;
    }
  }

  /**
   * The target of a CHANGE to an administrator. Phase 6B: the HOST principal (the installation
   * owner's, in a hosted tenant) is not the tenant's to edit, disable, re-role, bind, reset or
   * sign out — it answers exactly as an unknown id. The `nexa_host_admin_guard` trigger is the
   * guarantee beneath this; this is the answer the operator sees.
   */
  private async requireOperatorTarget(
    scope: ScopeContext,
    id: AdminId,
    tx?: unknown,
  ): Promise<Admin> {
    const admin = await this.requireAdmin(scope, id, tx);
    if (admin.kind === 'HOST') {
      throw errors.notFound(IDENTITY_ERROR_CODES.ADMIN_NOT_FOUND, 'No such administrator.');
    }
    return admin;
  }

  private async requireAdmin(scope: ScopeContext, id: AdminId, tx?: unknown): Promise<Admin> {
    const admin = await this.admins.findById(scope, id, tx);
    if (admin === null) {
      // Same error whether the id belongs to another tenant or to nobody. A
      // "wrong tenant" message would confirm the id exists somewhere.
      throw errors.notFound(IDENTITY_ERROR_CODES.ADMIN_NOT_FOUND, 'No such administrator.');
    }
    return admin;
  }

  private async assertOwnerSurvivesDisabling(
    scope: ScopeContext,
    target: Admin,
    tx: unknown,
  ): Promise<void> {
    // Read inside the transaction, under the lock the caller already holds.
    const roleKeys = await this.admins.roleKeysFor(scope, target.id, tx);
    const targetIsActiveOwner = roleKeys.includes(OWNER_ROLE_KEY) && target.status === 'ACTIVE';
    const activeOwnerCount = await this.admins.countActiveOwners(scope, tx);
    assertOwnerSurvives({ activeOwnerCount, targetIsActiveOwner });
  }

  private async resolveRoleIds(
    scope: ScopeContext,
    keys: readonly string[],
    tx?: unknown,
  ): Promise<RoleId[]> {
    const { found, missing } = await this.roles.idsForKeys(scope, keys, tx);
    if (missing.length > 0) {
      throw errors.validation(IDENTITY_ERROR_CODES.ROLE_NOT_FOUND, 'Unknown role.', {
        roleKeys: missing,
      });
    }
    return keys.map((key) => found.get(key) as RoleId);
  }
}

/**
 * How many live sessions one administrator's list returns.
 *
 * Bounded because an account that signs in daily accumulates history, and an
 * unbounded read on a security screen is a page nobody finishes and a query
 * whose cost grows with the installation's age. Fifty is far above any real
 * simultaneous-device count and far below a number that hurts; the read is
 * newest-first, so the ones an operator is looking for are the ones they get.
 */
const SESSION_LIST_LIMIT = 50;

/**
 * The session this actor is acting through, when there is one.
 *
 * Optional on `ActorContext` because a job has no session, and the one caller
 * of this uses it to mark the row an operator is reading their own list from —
 * so "no session" answers "none of these is yours", which is correct for a job.
 */
function sessionIdOf(actor: ActorContext): string | null {
  return actor.sessionId ?? null;
}

function stepUpFailed() {
  return errors.validation(
    IDENTITY_ERROR_CODES.AUTH_STEP_UP_FAILED,
    'The password or code was not accepted, so nothing was done.',
  );
}

function adminIdOf(actor: ActorContext): AdminId | null {
  return actor.id === null ? null : (actor.id as AdminId);
}

// ---------------------------------------------------------------------------
// Phase D3 — role helpers
// ---------------------------------------------------------------------------

function toRoleView(role: ManagedRole): RoleView {
  return {
    key: role.key,
    name: role.name,
    isSystem: role.isSystem,
    immutable: isImmutableRole(role.key),
    version: role.version,
    permissions: [...role.permissions].sort(),
    assignedAdmins: role.assignedAdmins.map((admin) => ({ ...admin })),
  };
}

/**
 * The submitted set as catalogue keys, deduplicated and sorted — refused when a key is
 * not in the frozen catalogue, or when an action is missing the read it needs. The
 * dependency table is the resolver's own (`PERMISSION_REQUIRES`); this only refuses the
 * set the resolver would silently shrink.
 */
/** Every key, deduplicated and sorted, or a refusal naming the ones outside the catalogue. */
function knownPermissions(submitted: readonly string[]): PermissionKey[] {
  const unknown = submitted.filter((key) => !isPermissionKey(key));
  if (unknown.length > 0) {
    throw errors.validation(
      IDENTITY_ERROR_CODES.ROLE_UNKNOWN_PERMISSION,
      'A permission in the set is not in the catalogue.',
      { permissions: [...new Set(unknown)].sort() },
    );
  }
  return [...new Set(submitted.filter(isPermissionKey))].sort();
}

function coherentPermissionSet(submitted: readonly string[]): PermissionKey[] {
  const permissions = knownPermissions(submitted);
  const incoherent = incoherentPermissionGrants(permissions);
  if (incoherent.length > 0) {
    throw errors.validation(
      IDENTITY_ERROR_CODES.ROLE_PERMISSIONS_INCOHERENT,
      'An action in the set is missing the permission it needs to be usable.',
      {
        missing: incoherent.map((one) => ({ permission: one.permission, requires: one.requires })),
      },
    );
  }
  return permissions;
}

/**
 * A change touching a CRITICAL permission must carry the role's key, typed. Checked by
 * the server: a confirmation that only the page draws is one a script skips.
 */
function assertConfirmed(
  roleKey: string,
  critical: readonly string[],
  confirmation: string | undefined,
): void {
  if (critical.length === 0) return;
  if (confirmation?.trim() === roleKey) return;
  throw errors.validation(
    IDENTITY_ERROR_CODES.ROLE_CONFIRMATION_REQUIRED,
    'This change touches a critical permission. Type the role key to confirm it.',
    { critical: [...critical] },
  );
}

function replayOf(
  idempotencyKey: string | undefined,
): { readonly namespace: 'WEB'; readonly idempotencyKey: string } | undefined {
  return idempotencyKey === undefined ? undefined : { namespace: 'WEB', idempotencyKey };
}

function roleNotFound() {
  return errors.notFound(IDENTITY_ERROR_CODES.ROLE_NOT_FOUND, 'No such role.');
}

function roleImmutable() {
  return errors.conflict(
    IDENTITY_ERROR_CODES.ROLE_IMMUTABLE,
    'This role cannot be changed or deleted.',
  );
}

function versionConflict(current: number) {
  return errors.conflict(
    IDENTITY_ERROR_CODES.ROLE_VERSION_CONFLICT,
    'The role changed since it was read. Reload it and decide again.',
    { currentVersion: current },
  );
}
