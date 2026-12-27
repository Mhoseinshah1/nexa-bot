import { errors, isNexaError } from '@nexa/contracts';
import type {
  ActorContext,
  AuditWriter,
  Clock,
  OperationalEventRecorder,
  PermissionKey,
  ScopeContext,
  UnitOfWork,
} from '@nexa/contracts';
import { IDENTITY_ERROR_CODES } from '@nexa/contracts';
import type { AdminSessionId } from '@nexa/contracts';
import type { SessionRepository } from '../../identity/application/ports.js';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import { denialEventRecorded, type PermissionGuard } from './permission-guard.js';

export interface MutationDenial {
  readonly action: string;
  readonly entityType: string;
  readonly entityId: string | null;
  /** Other permission checks made by this command. */
  readonly relatedPermissions?: readonly PermissionKey[];
}

export interface AuthorizedMutationDeps {
  readonly uow: UnitOfWork<TransactionScope>;
  readonly guard: PermissionGuard;
  readonly audit: AuditWriter;
  readonly opsLog: OperationalEventRecorder;
  readonly sessions: SessionRepository;
  readonly clock: Clock;
}

/**
 * Runs a protected mutation whose authority is established INSIDE the
 * transaction that commits it.
 *
 * The check a surface makes before the transaction is an early rejection and
 * nothing more — ADR-0014 says so, and Phase 1's administrator mutations
 * already act on it. Between that check and the commit there is a window with
 * database reads, validation and an idempotency lookup in it, and an owner
 * revoking a role or disabling an administrator inside that window was losing
 * the race: the mutation, its SUCCESS audit row, its outbox event and its
 * idempotency completion all committed on authority that no longer existed.
 *
 * So the decision that counts is re-run here, before the callback does
 * anything, and it is the POSITION that carries the guarantee: nothing this
 * transaction will commit has happened yet, so a revocation that committed
 * before this read cannot be overtaken.
 *
 * Passing `tx` is not what makes the check authoritative, and an earlier
 * version of this comment claimed it was. The unit of work runs at READ
 * COMMITTED and this is its first statement, so at this instant a pool read
 * would see the same committed rows and hold the same locks — which is to say,
 * none. `tx` is here for two other reasons, both real: it keeps the read on
 * the connection this transaction already holds rather than taking a second
 * one from the pool while holding one, and it puts `PermissionGuard.check` on
 * its transactional branch, so the guard does not write its denial event from
 * inside a transaction. The guard's own docblock records what that costs — at
 * pool exhaustion, every connection held by a transaction waiting for a
 * connection that never comes.
 *
 * A no-op is authorized like any other outcome. "Nothing changed" is still the
 * answer to a protected command, it still consumes an idempotency key, and an
 * actor who has lost the permission is not entitled to it.
 *
 * The denial is recorded AFTER the transaction has unwound. The guard
 * deliberately writes no operational event from inside a transaction — it
 * would take a second pool connection while holding one, which deadlocks the
 * process at pool exhaustion — and the row would roll back with the denial
 * anyway. Recording it here, on the pool, is the same division of labour
 * `AdminManagementService.runLockedMutation` uses.
 */
export async function runAuthorizedMutation<T>(
  deps: AuthorizedMutationDeps,
  scope: ScopeContext,
  actor: ActorContext,
  permission: PermissionKey,
  denial: MutationDenial,
  fn: (tx: TransactionScope) => Promise<T>,
): Promise<T> {
  try {
    return await deps.uow.run(scope, async (tx) => {
      await assertSessionStillLive(deps, scope, actor, tx);
      await deps.guard.check(scope, actor, permission, tx);
      return fn(tx);
    });
  } catch (error) {
    await recordMutationDenial(deps, scope, actor, permission, denial, error);
    throw error;
  }
}

/**
 * Records a refusal, if that is what this error is.
 *
 * Extracted so that a check made BEFORE the transaction leaves the same trace
 * as one made inside it. Some callers must check early because the work they
 * would otherwise do first has a side effect — a panel connection test contacts
 * the operator's panel — and a permission checked after the side effect is not
 * a permission check. Without this, that early refusal wrote no audit row at
 * all, and a denied credential rotation left nothing behind.
 *
 * Called from exactly one place per attempt, so a denial produces one AUDIT
 * row: an early refusal never reaches the transaction, and a refusal inside
 * the transaction means the early check passed. The operational EVENT is one
 * too, but not because of this — it is one because the guard says whether it
 * already wrote it, and this writes it only when the guard could not.
 *
 * This permission's denial, not any denial. `PERMISSION_DENIED` is also how a
 * missing tenant context surfaces, and recording that as
 * "deniedPermission: settings.edit" would put a false statement in the audit
 * log — the one place that must not contain one.
 */
export async function recordMutationDenial(
  deps: Pick<AuthorizedMutationDeps, 'opsLog' | 'audit' | 'guard'>,
  scope: ScopeContext,
  actor: ActorContext,
  permission: PermissionKey,
  denial: MutationDenial,
  error: unknown,
): Promise<void> {
  if (!isNexaError(error) || error.kind !== 'PERMISSION_DENIED') return;
  const reportedPermission = error.details['permission'];
  const deniedPermission =
    reportedPermission === permission
      ? permission
      : denial.relatedPermissions?.find((key) => key === reportedPermission);
  if (deniedPermission !== undefined) {
    // The AUDIT row is this function's, unconditionally, and it goes FIRST:
    // the guard never writes one, a refused mutation without one is the gap
    // this function was extracted to close, and the two writes are not
    // atomic — if the event write fails, the row an operator needs later must
    // already be there.
    await deps.audit.record(scope, actor, {
      action: denial.action,
      entityType: denial.entityType,
      entityId: denial.entityId,
      before: null,
      after: { deniedPermission, reason: error.code },
      result: 'DENIED',
    });
    // The EVENT belongs to the guard wherever the guard could write it. It
    // could not from inside a transaction — see `PermissionGuard.check` — and
    // only then is this the emitter. The guard says which on the error, so
    // one refusal is one event on both paths and no caller decides it.
    if (!denialEventRecorded(error)) {
      await deps.opsLog.record(scope, deps.guard.denialEvent(actor, deniedPermission));
    }
  }
}

/**
 * Refuses if the session authorising this request has been revoked.
 *
 * Permissions and sessions are two different revocations and this used to
 * honour only one. `authenticated-request.ts` states that `sessionId` is
 * required *"so a mutation can confirm, under the lock it takes anyway, that
 * this session has not been revoked since the request arrived"* — and Phase 1's
 * administrator mutations do exactly that. The control plane did not, so
 * "changing an administrator's roles stops their in-flight write" was true
 * while "revoking their sessions stops it" was false, and a signed-out or
 * password-rotated administrator's write still committed.
 *
 * Read on the transaction's connection, for the same reason the permissions
 * are.
 */
export async function assertSessionStillLive(
  deps: Pick<AuthorizedMutationDeps, 'sessions' | 'clock'>,
  scope: ScopeContext,
  actor: ActorContext,
  tx: TransactionScope,
): Promise<void> {
  const sessionId = actor.sessionId;
  // System work has no session. It is fenced by the boundary check and by
  // holding only what the contract grants `SYSTEM_JOB`, not by this.
  if (sessionId === undefined) return;

  const live = await deps.sessions.isLive(scope, sessionId as AdminSessionId, deps.clock.now(), tx);
  if (!live) {
    throw errors.unauthenticated(
      IDENTITY_ERROR_CODES.AUTH_SESSION_INVALID,
      'The session is not valid. Sign in again.',
    );
  }
}
