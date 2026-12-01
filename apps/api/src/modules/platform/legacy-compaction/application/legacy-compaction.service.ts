import {
  errors,
  LEGACY_CLEANUP_CLEARED_TABLES,
  LEGACY_COMPACTION_CONFIRMATION_PHRASE,
  PLATFORM_ERROR_CODES,
  type ActorContext,
  type AuditWriter,
  type Clock,
  type IdempotencyStore,
  type IdGenerator,
  type OperationalEventRecorder,
  type PermissionKey,
  type TenantContext,
  type UnitOfWork,
} from '@nexa/contracts';
import type { PermissionGuard } from '../../access/application/permission-guard.js';
import {
  recordMutationDenial,
  runAuthorizedMutation,
} from '../../access/application/authorized-mutation.js';
import type { SessionRepository } from '../../identity/application/ports.js';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import type { BackupRunPartRow } from '../../backup/application/ports.js';
import type { ScopeActivityReader } from '../../system/application/record-ping.service.js';
import { rememberOnce } from '../../idempotency/application/remember-once.js';
import type { LegacyCompactionRepository, LegacyCompactionRow } from './ports.js';
import { compactionDropTypes } from './read-map.js';
import { LEGACY_CLEANUP_REVISION, serviceReviewSettled } from './cleanup-rules.js';

/**
 * «فشرده‌سازی داده‌های ربات قبلی» (Round 4 PR-E, E1).
 *
 * The REQUEST is the owner's: `legacy.migration.apply` (CRITICAL, the permission that started
 * the import), the typed phrase, a completed import and none in flight, and never twice (it
 * is one-time). It writes one REQUESTED row and an audit row, and nothing else: the work is
 * the worker's (`LegacyCompactionExecutor`), never this request's.
 */

export const LEGACY_COMPACTION_PERMISSION: PermissionKey = 'legacy.migration.apply';
const VIEW_PERMISSION: PermissionKey = 'legacy.migration.view';
/** v0.9.7: what the worker's automatic request is checked against (`SYSTEM_JOB_PERMISSIONS`). */
const AUTOMATIC_PERMISSION: PermissionKey = 'maintenance.run';

export interface LegacyCompactionServiceDeps {
  readonly repository: LegacyCompactionRepository;
  readonly uow: UnitOfWork<TransactionScope>;
  readonly guard: PermissionGuard;
  readonly audit: AuditWriter;
  readonly opsLog: OperationalEventRecorder;
  readonly sessions: SessionRepository;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly idempotency: IdempotencyStore;
  readonly scopeActivity: ScopeActivityReader;
  /**
   * NEXA-BACKUP-DELIVERY: the parts of the run's «آرشیو ربات قبلی» archive, so the card can
   * say which part did not reach Telegram and why. Absent: none are shown.
   */
  readonly archiveParts?: (backupId: string) => Promise<readonly BackupRunPartRow[]>;
}

export class LegacyCompactionService {
  constructor(private readonly deps: LegacyCompactionServiceDeps) {}

  async status(
    scope: TenantContext,
    actor: ActorContext,
  ): Promise<{
    available: boolean;
    run: LegacyCompactionRow | null;
    archiveParts: readonly BackupRunPartRow[];
  }> {
    await this.authorize(scope, actor, VIEW_PERMISSION, 'legacy.compaction.status');
    const [readiness, run, completed] = await Promise.all([
      this.deps.repository.importReadiness(scope.tenantId),
      this.deps.repository.latest(scope.tenantId),
      this.deps.repository.completedExists(scope.tenantId),
    ]);
    const active = run !== null && run.state !== 'COMPLETED' && run.state !== 'FAILED';
    const archiveParts =
      run === null || run.archiveBackupId === null || this.deps.archiveParts === undefined
        ? []
        : await this.deps.archiveParts(run.archiveBackupId);
    return {
      available:
        readiness.completed &&
        readiness.reconciled &&
        !readiness.inFlight &&
        serviceReviewSettled(readiness.unsettled) &&
        !active &&
        !completed,
      run,
      archiveParts,
    };
  }

  async request(
    scope: TenantContext,
    actor: ActorContext,
    command: { readonly idempotencyKey: string; readonly phrase: string },
  ): Promise<LegacyCompactionRow> {
    await this.authorize(scope, actor, LEGACY_COMPACTION_PERMISSION, 'legacy.compaction.request');
    if (command.phrase.trim() !== LEGACY_COMPACTION_CONFIRMATION_PHRASE) {
      throw errors.validation(
        PLATFORM_ERROR_CODES.LEGACY_COMPACTION_PHRASE_INVALID,
        `Type ${LEGACY_COMPACTION_CONFIRMATION_PHRASE} exactly to confirm.`,
      );
    }
    const requestHash = 'legacy.compaction.request.v1';
    const replay = await this.deps.idempotency.find<{ id: string }>(
      scope,
      actor.surface,
      command.idempotencyKey,
      requestHash,
    );
    if (replay) {
      const row = await this.deps.repository.latest(scope.tenantId);
      if (row !== null) return row;
    }
    const id = this.deps.ids.uuid();
    await runAuthorizedMutation(
      this.mutationDeps(),
      scope,
      actor,
      LEGACY_COMPACTION_PERMISSION,
      { action: 'legacy.compaction.request', entityType: 'LegacyCompaction', entityId: null },
      async (tx) => {
        if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) {
          throw errors.notFound(
            PLATFORM_ERROR_CODES.TENANT_NOT_FOUND,
            'This scope is not accepting work.',
          );
        }
        // Decided INSIDE the transaction: an import approved a moment ago is in flight.
        const readiness = await this.deps.repository.importReadiness(scope.tenantId, tx.tx);
        if (!readiness.completed || readiness.inFlight || !readiness.reconciled) {
          throw errors.conflict(
            PLATFORM_ERROR_CODES.LEGACY_COMPACTION_UNAVAILABLE,
            'The legacy data can be compacted only after an import has completed with a clean balance reconciliation and while none is running.',
          );
        }
        if (!serviceReviewSettled(readiness.unsettled)) {
          throw errors.conflict(
            PLATFORM_ERROR_CODES.LEGACY_COMPACTION_UNAVAILABLE,
            'Legacy service review must be settled before cleanup.',
          );
        }
        if (await this.deps.repository.completedExists(scope.tenantId, tx.tx)) {
          throw errors.conflict(
            PLATFORM_ERROR_CODES.LEGACY_COMPACTION_ACTIVE,
            'The legacy data has already been compacted.',
          );
        }
        const now = this.deps.clock.now();
        const created = await this.deps.repository.create(
          {
            id,
            tenantId: scope.tenantId,
            now,
            adminId: actor.type === 'WEB_ADMIN' ? actor.id : null,
            label: actor.label,
            reason: 'INITIAL',
            revision: LEGACY_CLEANUP_REVISION,
          },
          tx.tx,
        );
        if (!created) {
          throw errors.conflict(
            PLATFORM_ERROR_CODES.LEGACY_COMPACTION_ACTIVE,
            'A compaction of the legacy data is already running.',
          );
        }
        await this.deps.audit.record(
          scope,
          actor,
          {
            action: 'legacy.compaction.request',
            entityType: 'LegacyCompaction',
            entityId: id,
            before: null,
            after: { state: 'REQUESTED', dropTypes: [...compactionDropTypes()] },
            reason: 'The owner confirmed the irreversible compaction of the legacy data.',
            result: 'SUCCESS',
          },
          tx,
        );
        await rememberOnce(
          this.deps.idempotency,
          scope,
          actor.surface,
          command.idempotencyKey,
          requestHash,
          { id },
          tx,
        );
      },
    );
    const row = await this.deps.repository.latest(scope.tenantId);
    if (row === null) throw new Error('a compaction row could not be read back');
    return row;
  }

  /**
   * v0.9.7: the AUTOMATIC request (`LegacyCleanupScheduler`), made by the worker as
   * `SYSTEM_JOB` under `maintenance.run` once an import has finished with a clean balance
   * reconciliation and a backup destination exists. The same preconditions as the owner's
   * request, decided again inside this transaction; the same REQUESTED row and audit row; the
   * executor then takes the same «آرشیو ربات قبلی» archive first. Idempotent by the
   * scheduler's key (per import and day: a FAILED run is retried at most once a day). Returns
   * null when nothing was requested.
   */
  async requestAutomatic(
    scope: TenantContext,
    actor: ActorContext,
    command: { readonly importId: string; readonly idempotencyKey: string },
  ): Promise<LegacyCompactionRow | null> {
    const now = this.deps.clock.now();
    const idempotencyKey = command.idempotencyKey;
    const requestHash = 'legacy.compaction.request.automatic.v1';
    const replay = await this.deps.idempotency.find<{ id: string | null }>(
      scope,
      actor.surface,
      idempotencyKey,
      requestHash,
    );
    if (replay) return null;
    const id = this.deps.ids.uuid();
    const created = await runAuthorizedMutation(
      this.mutationDeps(),
      scope,
      actor,
      AUTOMATIC_PERMISSION,
      { action: 'legacy.compaction.request', entityType: 'LegacyCompaction', entityId: null },
      async (tx) => {
        if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) return false;
        const readiness = await this.deps.repository.importReadiness(scope.tenantId, tx.tx);
        if (
          !readiness.completed ||
          readiness.inFlight ||
          !readiness.reconciled ||
          !serviceReviewSettled(readiness.unsettled)
        )
          return false;
        // PR-L: done only when a run of THESE rules completed; an older one makes this run a
        // SUPPLEMENTARY one («پاک‌سازی تکمیلی»), a new row beside it, the archive first again.
        const minRevision = LEGACY_CLEANUP_REVISION;
        if (await this.deps.repository.completedExists(scope.tenantId, tx.tx, { minRevision })) {
          return false;
        }
        const reason = (await this.deps.repository.completedExists(scope.tenantId, tx.tx))
          ? 'SUPPLEMENTARY'
          : 'INITIAL';
        const inserted = await this.deps.repository.create(
          {
            id,
            tenantId: scope.tenantId,
            now,
            adminId: null,
            label: actor.label,
            reason,
            revision: LEGACY_CLEANUP_REVISION,
          },
          tx.tx,
        );
        if (!inserted) return false;
        await this.deps.audit.record(
          scope,
          actor,
          {
            action: 'legacy.compaction.request',
            entityType: 'LegacyCompaction',
            entityId: id,
            before: null,
            after: {
              state: 'REQUESTED',
              automatic: true,
              reason,
              revision: LEGACY_CLEANUP_REVISION,
              importId: command.importId,
              dropTypes: [...compactionDropTypes()],
              clearedTables: [...LEGACY_CLEANUP_CLEARED_TABLES],
            },
            reason:
              reason === 'SUPPLEMENTARY'
                ? 'The import was cleaned up under older rules; the newer steps run once more (supplementary cleanup).'
                : 'The import finished with a clean balance reconciliation; its working data is cleaned up automatically.',
            result: 'SUCCESS',
          },
          tx,
        );
        await rememberOnce(
          this.deps.idempotency,
          scope,
          actor.surface,
          idempotencyKey,
          requestHash,
          { id },
          tx,
        );
        return true;
      },
    );
    return created ? this.deps.repository.latest(scope.tenantId) : null;
  }

  private async authorize(
    scope: TenantContext,
    actor: ActorContext,
    permission: PermissionKey,
    action: string,
  ): Promise<void> {
    try {
      await this.deps.guard.check(scope, actor, permission);
    } catch (denied) {
      await recordMutationDenial(
        this.mutationDeps(),
        scope,
        actor,
        permission,
        { action, entityType: 'LegacyCompaction', entityId: null },
        denied,
      );
      throw denied;
    }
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
}
