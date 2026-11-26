import { and, asc, desc, eq, inArray, lt, sql, type SQL } from 'drizzle-orm';
import type {
  BackupArchiveFormat,
  BackupDeliveryReason,
  BackupDeliveryState,
  BackupRunState,
  BackupPhaseDurationsMs,
  BackupStage,
  BackupTrigger,
} from '@nexa/contracts';
import { NexaError, PLATFORM_ERROR_CODES } from '@nexa/contracts';
import type { Database } from '../../../../infrastructure/persistence/database.js';
import {
  backupRunParts,
  backupRuns,
  legacyNxpkgImports,
  recoveryRequests,
} from '../../../../infrastructure/persistence/schema.js';
import { isUniqueViolation } from '../../../../infrastructure/persistence/sqlstate.js';
import { redactStoredText } from '../../../../infrastructure/redaction.js';
import type {
  BackupOrphanRunFacts,
  BackupOrphanRunReader,
} from '../application/backup-orphan-sweep.js';
import type {
  BackupArchivePart,
  BackupArchiveRetentionStore,
  BackupRedeliveryStore,
  BackupRunPartRow,
  BackupRunPartStore,
  BackupRunRepository,
  BackupRunRow,
  StartOutcome,
} from '../application/ports.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';

/**
 * The backup run table, and the installation's backup lock.
 *
 * The lock is `backup_runs_single_active_idx` — a partial unique index over a
 * constant, permitting one `state = 'RUNNING'` row in the whole table. So
 * `start` is an ordinary INSERT: it either succeeds, in which case this process
 * holds the installation, or it raises a 23505, in which case somebody else
 * does. Nothing here polls, and no two processes have to agree on anything.
 *
 * Every write is guarded on `lease_owner` as well as `id`. A run whose lease
 * was reclaimed while it was still working must not be able to write to its own
 * row afterwards: the row now belongs to the takeover, and a late `finish` from
 * the abandoned process would overwrite a FAILED with a SUCCEEDED — reporting
 * success for a run whose lock somebody else has since taken.
 */

type Row = typeof backupRuns.$inferSelect;

/**
 * Phase 6B (ADR-0039 § 5): the installation's own runs. Every read that answers a question
 * about THE installation backup — its history, its last good archive, its retention, its
 * unknown deliveries — asks it of these only: a hosted tenant's archive is not the owner's
 * backup, and must not make his look fresher or be pruned by his retention. The lock, the
 * lease and the reclaim stay shared (one heavy archive at a time, of either scope).
 */
const INSTALLATION_RUN = eq(backupRuns.archiveScope, 'INSTALLATION');

const MIGRATION_ROLLBACK_WINDOW_MS = 30 * 24 * 3_600_000;

/**
 * Select protection in the same statement as the removal candidates. A new migration
 * archive names its import at INSERT, before it can finish. There is no interval in
 * which the deletion query could select a verified archive awaiting its import's
 * next state transition. Existing archives also match through the import's run ids.
 */
function unprotectedByMigration(run: SQL, now: Date): SQL {
  const rollbackCutoff = new Date(now.getTime() - MIGRATION_ROLLBACK_WINDOW_MS);
  return sql`AND NOT EXISTS (
    SELECT 1 FROM ${legacyNxpkgImports} AS migration
     WHERE ${run}.state = 'SUCCEEDED' AND ${run}.verified_at IS NOT NULL
       AND (
         (migration.status IN ('APPROVED', 'APPLYING') AND (
           migration.id = ${run}.legacy_import_id OR migration.pre_import_backup_run_id = ${run}.id
           OR (
             -- An older worker could finish the backup before recording either link.
             -- Hold unbound local-only import backups that could belong to this approval.
             ${run}.legacy_import_id IS NULL AND ${run}.started_at >= migration.approved_at
             AND ${run}.trigger IN ('PRE_RESTORE', 'MANUAL')
             AND ${run}.delivery_state = 'NOT_ATTEMPTED'
             AND (
               ${run}.delivery_reason = 'LOCAL_ONLY_IMPORT' OR
               (${run}.delivery_reason IS NULL AND ${run}.delivery_detail = ${LEGACY_LOCAL_ONLY_DETAIL})
             )
           )
         ))
         OR (
           migration.status IN ('COMPLETED', 'COMPLETED_WITH_DISCREPANCY')
           AND migration.finished_at > ${rollbackCutoff}
           AND (
             migration.pre_import_backup_run_id = ${run}.id OR
             (migration.backup_run_id = ${run}.id AND migration.progress->>'backup' = 'TAKEN') OR
             (
               -- A worker may have stopped after recording the verified post-import run
               -- but before binding its id. Keep only the latest if the final attempt failed.
               migration.id = ${run}.legacy_import_id AND ${run}.trigger = 'MANUAL'
               AND (migration.progress->>'backup') IS DISTINCT FROM 'TAKEN'
               AND ${run}.id = (
                 SELECT retry.id FROM ${backupRuns} AS retry
                  WHERE retry.legacy_import_id = migration.id AND retry.trigger = 'MANUAL'
                    AND retry.state = 'SUCCEEDED' AND retry.verified_at IS NOT NULL
                    AND retry.archive_pruned_at IS NULL
                  ORDER BY retry.started_at DESC, retry.id DESC LIMIT 1
               )
             )
           )
         )
         OR (
           migration.pre_import_backup_run_id = ${run}.id
           AND (
             migration.status = 'COMPLETED_WITH_DISCREPANCY' OR
             -- APPLY_PRECHECK is before the first operational write. Missing/unknown phases
             -- on old rows are treated as potentially interrupted after writing.
             (migration.status = 'FAILED' AND
               (migration.progress->>'phase') IS DISTINCT FROM 'APPLY_PRECHECK')
           )
           AND NOT EXISTS (
             SELECT 1 FROM ${recoveryRequests} AS restored
              WHERE restored.state = 'SUCCEEDED' AND restored.backup_id = ${run}.id
                AND restored.verified_at IS NOT NULL AND restored.artifact_checksum = ${run}.checksum
                AND restored.cutover_at > migration.finished_at
           )
           AND NOT EXISTS (
             SELECT 1 FROM ${legacyNxpkgImports} AS completed
              WHERE completed.tenant_id = migration.tenant_id AND completed.status = 'COMPLETED'
                AND completed.package_source_fingerprint = migration.package_source_fingerprint
                AND completed.finished_at > migration.finished_at
           )
         )
       )
  )`;
}

/**
 * The detail every `deliver: false` run recorded before the reason column existed
 * (NEXA-BACKUP-DELIVERY). Such a run was kept on the server BY DESIGN — the Mirza restore's
 * backups, or a server-move member (trigger `MOVE`) — and is read as that, so an old import
 * backup neither shows as a failed delivery nor is offered for re-delivery.
 */
export const LEGACY_LOCAL_ONLY_DETAIL =
  'Kept on this server only: this run was asked not to leave it.';

function storedDeliveryReason(row: Row): BackupDeliveryReason | null {
  if (row.deliveryReason !== null) return row.deliveryReason as BackupDeliveryReason;
  if (row.deliveryState === 'NOT_ATTEMPTED' && row.deliveryDetail === LEGACY_LOCAL_ONLY_DETAIL) {
    return row.trigger === 'MOVE' ? 'LOCAL_ONLY_SERVER_MOVE' : 'LOCAL_ONLY_IMPORT';
  }
  return null;
}

/** The row mapper, shared with `DrizzleHostedArchiveRuns` (the TENANT runs' reads). */
export function toRow(row: Row): BackupRunRow {
  return {
    id: row.id,
    trigger: row.trigger as BackupTrigger,
    state: row.state as BackupRunState,
    stage: row.stage as BackupStage,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    leaseOwner: row.leaseOwner,
    leaseHeartbeatAt: row.leaseHeartbeatAt,
    dumpBytes: row.dumpBytes,
    archiveBytes: row.archiveBytes,
    checksum: row.checksum,
    verifiedAt: row.verifiedAt,
    deliveryState: row.deliveryState as BackupDeliveryState,
    deliveryAttemptedAt: row.deliveryAttemptedAt,
    deliveryDetail: row.deliveryDetail,
    deliveryReason: storedDeliveryReason(row),
    failureCode: row.failureCode,
    failureMessage: row.failureMessage,
    cleanupOk: row.cleanupOk,
    cleanupDetail: row.cleanupDetail,
    archivePrunedAt: row.archivePrunedAt,
    archiveFormat: row.archiveFormat as BackupArchiveFormat | null,
    partCount: row.partCount,
    archiveSealId: row.archiveSealId,
    summaryDeliveryState: row.summaryDeliveryState as BackupDeliveryState | null,
    phaseDurationsMs: row.phaseDurationsMs as BackupPhaseDurationsMs | null,
    subjectTenantId: row.subjectTenantId,
  };
}

@ScopeBound({ installation: true })
export class DrizzleBackupRunRepository
  implements
    BackupRunRepository,
    BackupArchiveRetentionStore,
    BackupRunPartStore,
    BackupRedeliveryStore,
    BackupOrphanRunReader
{
  constructor(private readonly db: Database) {}

  // --- Parts (E4) ----------------------------------------------------------

  /**
   * Inserts the plan, every part NOT_ATTEMPTED, in one statement — and only while this
   * process still holds the run's lease (an INSERT … SELECT over the RUNNING row), so a
   * reclaimed run cannot grow parts afterwards.
   */
  async recordParts(input: {
    id: string;
    leaseOwner: string;
    parts: readonly BackupArchivePart[];
  }): Promise<void> {
    if (input.parts.length === 0) return;
    const values = sql.join(
      input.parts.map(
        (part) =>
          sql`(${part.partNumber}::integer, ${part.filename}::text, ${String(part.start)}::bigint, ${String(part.bytes)}::bigint, ${part.sha256}::text)`,
      ),
      sql`, `,
    );
    await this.db.execute(sql`
      INSERT INTO ${backupRunParts}
        (backup_id, part_number, filename, range_start, bytes, sha256, delivery_state)
      SELECT run.id, plan.part_number, plan.filename, plan.range_start, plan.bytes, plan.sha256,
             'NOT_ATTEMPTED'
        FROM ${backupRuns} AS run
       CROSS JOIN (VALUES ${values}) AS plan(part_number, filename, range_start, bytes, sha256)
       WHERE run.id = ${input.id}::uuid
         AND run.state = 'RUNNING'
         AND run.lease_owner = ${input.leaseOwner}
      ON CONFLICT (backup_id, part_number) DO NOTHING
    `);
  }

  /** One part's answer, lease-guarded through its RUNNING run. */
  async recordPartOutcome(input: {
    id: string;
    leaseOwner: string;
    partNumber: number;
    state: BackupDeliveryState;
    attemptedAt: Date;
    messageId: number | null;
    detail: string | null;
    reason?: BackupDeliveryReason | null;
    attempts?: number;
  }): Promise<void> {
    await this.db.execute(sql`
      UPDATE ${backupRunParts} AS part
         SET delivery_state = ${input.state},
             delivery_attempted_at = ${input.attemptedAt},
             telegram_message_id = ${input.state === 'SUCCEEDED' && input.messageId !== null ? String(input.messageId) : null}::bigint,
             delivery_detail = ${redactStoredText(input.detail)},
             delivery_reason = ${input.reason ?? null},
             delivery_attempts = COALESCE(${input.attempts ?? null}::integer, part.delivery_attempts)
        FROM ${backupRuns} AS run
       WHERE part.backup_id = ${input.id}::uuid
         AND part.part_number = ${input.partNumber}
         AND run.id = part.backup_id
         AND run.state = 'RUNNING'
         AND run.lease_owner = ${input.leaseOwner}
    `);
  }

  async parts(id: string): Promise<readonly BackupRunPartRow[]> {
    const rows = await this.db
      .select()
      .from(backupRunParts)
      .where(eq(backupRunParts.backupId, id))
      .orderBy(asc(backupRunParts.partNumber));
    return rows.map((row) => ({
      backupId: row.backupId,
      partNumber: row.partNumber,
      filename: row.filename,
      bytes: row.bytes,
      sha256: row.sha256,
      deliveryState: row.deliveryState as BackupDeliveryState,
      deliveryAttemptedAt: row.deliveryAttemptedAt,
      telegramMessageId: row.telegramMessageId,
      deliveryDetail: row.deliveryDetail,
      rangeStart: row.rangeStart,
      deliveryReason: row.deliveryReason as BackupDeliveryReason | null,
      deliveryAttempts: row.deliveryAttempts,
    }));
  }

  // --- Re-delivery (NEXA-BACKUP-DELIVERY) ------------------------------------

  /**
   * The re-delivery lease: one conditional UPDATE, so two claimants race on the row lock and
   * the second matches nothing. Only a finished, SUCCEEDED, verified installation run whose
   * archive retention has not removed it can be re-delivered.
   */
  async claimRedelivery(input: {
    id: string;
    owner: string;
    now: Date;
    leaseUntil: Date;
  }): Promise<boolean> {
    const rows = await this.db
      .update(backupRuns)
      .set({ redeliveryOwner: input.owner, redeliveryLeaseUntil: input.leaseUntil })
      .where(
        and(
          eq(backupRuns.id, input.id),
          eq(backupRuns.state, 'SUCCEEDED'),
          INSTALLATION_RUN,
          sql`${backupRuns.verifiedAt} IS NOT NULL`,
          sql`${backupRuns.archivePrunedAt} IS NULL`,
          sql`(${backupRuns.redeliveryLeaseUntil} IS NULL OR ${backupRuns.redeliveryLeaseUntil} <= ${input.now})`,
        ),
      )
      .returning({ id: backupRuns.id });
    return rows.length === 1;
  }

  async extendRedelivery(input: { id: string; owner: string; leaseUntil: Date }): Promise<boolean> {
    const rows = await this.db
      .update(backupRuns)
      .set({ redeliveryLeaseUntil: input.leaseUntil })
      .where(and(eq(backupRuns.id, input.id), eq(backupRuns.redeliveryOwner, input.owner)))
      .returning({ id: backupRuns.id });
    return rows.length === 1;
  }

  async recordRedeliveredPart(input: {
    id: string;
    owner: string;
    partNumber: number;
    state: BackupDeliveryState;
    attemptedAt: Date;
    messageId: number | null;
    detail: string | null;
    reason: BackupDeliveryReason | null;
    attempts: number;
  }): Promise<void> {
    await this.db.execute(sql`
      UPDATE ${backupRunParts} AS part
         SET delivery_state = ${input.state},
             delivery_attempted_at = ${input.attemptedAt},
             telegram_message_id = ${input.state === 'SUCCEEDED' && input.messageId !== null ? String(input.messageId) : null}::bigint,
             delivery_detail = ${redactStoredText(input.detail)},
             delivery_reason = ${input.reason},
             delivery_attempts = ${input.attempts}::integer
        FROM ${backupRuns} AS run
       WHERE part.backup_id = ${input.id}::uuid
         AND part.part_number = ${input.partNumber}
         AND run.id = part.backup_id
         AND run.state = 'SUCCEEDED'
         AND run.redelivery_owner = ${input.owner}
         -- A part that already carries a message id is never overwritten: it arrived.
         AND part.telegram_message_id IS NULL
    `);
  }

  async releaseRedelivery(input: { id: string; owner: string }): Promise<void> {
    await this.db
      .update(backupRuns)
      .set({ redeliveryOwner: null, redeliveryLeaseUntil: null })
      .where(and(eq(backupRuns.id, input.id), eq(backupRuns.redeliveryOwner, input.owner)));
  }

  async finishRedelivery(input: {
    id: string;
    owner: string;
    deliveryState: BackupDeliveryState;
    deliveryAttemptedAt: Date;
    deliveryDetail: string | null;
    deliveryReason: BackupDeliveryReason | null;
    summaryDeliveryState: BackupDeliveryState | null;
  }): Promise<void> {
    await this.db
      .update(backupRuns)
      .set({
        deliveryState: input.deliveryState,
        deliveryAttemptedAt: input.deliveryAttemptedAt,
        deliveryDetail: redactStoredText(input.deliveryDetail),
        deliveryReason: input.deliveryReason,
        summaryDeliveryState: input.summaryDeliveryState,
        redeliveryOwner: null,
        redeliveryLeaseUntil: null,
      })
      .where(
        and(
          eq(backupRuns.id, input.id),
          eq(backupRuns.redeliveryOwner, input.owner),
          eq(backupRuns.state, 'SUCCEEDED'),
        ),
      );
  }

  /**
   * E4: runs whose LOCAL copy may go, because Telegram holds every part.
   *
   * THE RULE, in the query and nowhere else: a SUCCEEDED, VERIFIED installation run whose
   * recorded part count equals its part rows and NONE of whose parts lacks a Telegram message
   * id. `backup.archive_keep_on_host` off asks this with `keepDelivered` 0. A run that
   * was delivered in part, not at all, or whose answer was lost is never a candidate —
   * its local copy is the only complete one. The newest `keepDelivered` such runs stay.
   */
  async deliveredCopyPruneCandidates(input: {
    now: Date;
    keepDelivered: number;
    protectedIds: readonly string[];
    limit: number;
  }): Promise<readonly { id: string }[]> {
    const unprotected =
      input.protectedIds.length === 0
        ? sql``
        : sql`AND run.id NOT IN (${sql.join(
            input.protectedIds.map((id) => sql`${id}::uuid`),
            sql`, `,
          )})`;
    const rows = await this.db.execute<{ id: string }>(sql`
      WITH delivered AS (
        SELECT run.id, run.started_at
          FROM ${backupRuns} AS run
         WHERE run.state = 'SUCCEEDED'
           AND run.archive_scope = 'INSTALLATION'
           AND run.finished_at IS NOT NULL
           -- An archive whose verification did not pass is never removed by this rule.
           AND run.verified_at IS NOT NULL
           AND run.archive_pruned_at IS NULL
           AND run.delivery_state = 'SUCCEEDED'
           AND run.part_count IS NOT NULL
           AND run.part_count = (
             SELECT count(*) FROM ${backupRunParts} AS part WHERE part.backup_id = run.id
           )
           AND NOT EXISTS (
             SELECT 1 FROM ${backupRunParts} AS part
              WHERE part.backup_id = run.id
                AND (part.telegram_message_id IS NULL OR part.delivery_state <> 'SUCCEEDED')
           )
           ${unprotected}
           ${unprotectedByMigration(sql`run`, input.now)}
      )
      SELECT delivered.id FROM delivered
       WHERE delivered.id NOT IN (
         SELECT newest.id FROM delivered AS newest
          ORDER BY newest.started_at DESC, newest.id DESC
          LIMIT ${input.keepDelivered}
       )
       ORDER BY delivered.started_at ASC, delivered.id ASC
       LIMIT ${input.limit}
    `);
    return rows.rows.map((row) => ({ id: row.id }));
  }

  async start(input: {
    id: string;
    trigger: BackupTrigger;
    leaseOwner: string;
    now: Date;
    subjectTenantId?: string;
    legacyImportId?: string;
  }): Promise<StartOutcome> {
    try {
      const [row] = await this.db
        .insert(backupRuns)
        .values({
          id: input.id,
          trigger: input.trigger,
          // Phase 6B: a tenant archive names its tenant; every other run is the installation's.
          archiveScope: input.subjectTenantId === undefined ? 'INSTALLATION' : 'TENANT',
          subjectTenantId: input.subjectTenantId ?? null,
          legacyImportId: input.legacyImportId ?? null,
          state: 'RUNNING',
          stage: 'DUMP',
          startedAt: input.now,
          finishedAt: null,
          leaseOwner: input.leaseOwner,
          leaseHeartbeatAt: input.now,
          deliveryState: 'NOT_ATTEMPTED',
          cleanupOk: true,
        })
        .returning();
      if (row === undefined) {
        throw new NexaError({
          kind: 'INTERNAL',
          code: PLATFORM_ERROR_CODES.BACKUP_RUN_MISSING,
          message: 'The backup run row was inserted and returned nothing.',
        });
      }
      return { claimed: true, run: toRow(row) };
    } catch (error) {
      // Named constraint, not a bare 23505: the primary key can also violate
      // uniqueness, and reporting a duplicate id as "a backup is running" would
      // be a confident wrong answer rather than an honest error.
      if (!isUniqueViolation(error, 'backup_runs_single_active_idx')) throw error;

      const holder = await this.active();
      if (holder === null) {
        // The holder finished between our INSERT failing and this read. Rare,
        // real, and not something to paper over by retrying the insert here —
        // the caller decides whether to start again, and reporting BUSY with a
        // stale-but-true holder would be inventing a row.
        throw new NexaError({
          kind: 'CONFLICT',
          code: PLATFORM_ERROR_CODES.BACKUP_ALREADY_RUNNING,
          message:
            'Another backup held the lock when this one tried to start, and had released it by ' +
            'the time we looked. Try again.',
        });
      }
      return { claimed: false, reason: 'BUSY', holder };
    }
  }

  /**
   * The run holding the installation's lock, if any.
   *
   * Public now, because the Web status card reports it. It was private and used
   * only to name a BUSY holder; nothing about the query changed.
   */
  async active(): Promise<BackupRunRow | null> {
    const [row] = await this.db
      .select()
      .from(backupRuns)
      .where(eq(backupRuns.state, 'RUNNING'))
      .limit(1);
    return row === undefined ? null : toRow(row);
  }

  async progress(input: {
    id: string;
    stage: BackupStage;
    leaseOwner: string;
    now: Date;
  }): Promise<void> {
    await this.db
      .update(backupRuns)
      .set({ stage: input.stage, leaseHeartbeatAt: input.now })
      .where(
        and(
          eq(backupRuns.id, input.id),
          eq(backupRuns.leaseOwner, input.leaseOwner),
          eq(backupRuns.state, 'RUNNING'),
        ),
      );
  }

  async heartbeat(input: { id: string; leaseOwner: string; now: Date }): Promise<void> {
    await this.db
      .update(backupRuns)
      .set({ leaseHeartbeatAt: input.now })
      .where(
        and(
          eq(backupRuns.id, input.id),
          eq(backupRuns.leaseOwner, input.leaseOwner),
          eq(backupRuns.state, 'RUNNING'),
        ),
      );
  }

  async finish(input: {
    id: string;
    leaseOwner: string;
    state: 'SUCCEEDED' | 'FAILED';
    stage: BackupStage;
    now: Date;
    dumpBytes?: bigint | null;
    archiveBytes?: bigint | null;
    checksum?: string | null;
    verifiedAt?: Date | null;
    deliveryState: BackupDeliveryState;
    deliveryAttemptedAt?: Date | null;
    deliveryDetail?: string | null;
    deliveryReason?: BackupDeliveryReason | null;
    failureCode?: string | null;
    failureMessage?: string | null;
    cleanupOk: boolean;
    cleanupDetail?: string | null;
    archiveFormat?: BackupArchiveFormat | null;
    partCount?: number | null;
    archiveSealId?: string | null;
    summaryDeliveryState?: BackupDeliveryState | null;
    phaseDurationsMs?: BackupPhaseDurationsMs | null;
  }): Promise<void> {
    await this.db
      .update(backupRuns)
      .set({
        archiveFormat: input.archiveFormat ?? null,
        partCount: input.partCount ?? null,
        archiveSealId: input.archiveSealId ?? null,
        summaryDeliveryState: input.summaryDeliveryState ?? null,
        phaseDurationsMs: input.phaseDurationsMs ?? null,
        state: input.state,
        stage: input.stage,
        finishedAt: input.now,
        leaseHeartbeatAt: input.now,
        dumpBytes: input.dumpBytes ?? null,
        archiveBytes: input.archiveBytes ?? null,
        checksum: input.checksum ?? null,
        verifiedAt: input.verifiedAt ?? null,
        deliveryState: input.deliveryState,
        deliveryAttemptedAt: input.deliveryAttemptedAt ?? null,
        // Redacted by content (FIX-04 S4): a transport's error text can quote the
        // request URL, and the Telegram one carries the bot token in its path.
        deliveryDetail: redactStoredText(input.deliveryDetail ?? null),
        deliveryReason: input.deliveryReason ?? null,
        failureCode: input.failureCode ?? null,
        failureMessage: redactStoredText(input.failureMessage ?? null),
        cleanupOk: input.cleanupOk,
        cleanupDetail: input.cleanupDetail ?? null,
      })
      .where(
        and(
          eq(backupRuns.id, input.id),
          // The lease guard. A process whose lease was reclaimed writes nothing
          // — its row belongs to the takeover now, and a late SUCCEEDED landing
          // on a row somebody else already failed would report success for a
          // run that was abandoned.
          eq(backupRuns.leaseOwner, input.leaseOwner),
          eq(backupRuns.state, 'RUNNING'),
        ),
      );
  }

  /**
   * Fails runs whose lease has gone stale, releasing the lock.
   *
   * A single conditional UPDATE, so two processes reclaiming at once is not a
   * race: `state = 'RUNNING'` is in the predicate, the row lock serialises them,
   * and the second one's UPDATE matches nothing.
   *
   * The abandoned run is CLOSED, never adopted. Its workspace belongs to a
   * process that may still be running — a paused VM, a stopped container about
   * to resume — and a second writer to the same dump path is how two partial
   * dumps become one plausible-looking corrupt archive. The files are left
   * where they are and named on the row, because deleting another process's
   * open output is the other way to corrupt it.
   */
  async reclaimStale(input: { staleBefore: Date; now: Date }): Promise<number> {
    const reclaimed = await this.db
      .update(backupRuns)
      .set({
        state: 'FAILED',
        finishedAt: input.now,
        failureCode: 'backup.lease_expired',
        failureMessage:
          'This run stopped reporting progress and its lease expired. The process that owned it ' +
          'is presumed gone; its workspace was left in place rather than removed by another process.',
        cleanupOk: false,
        cleanupDetail: 'workspace not removed: the owning process did not report',
      })
      .where(
        and(eq(backupRuns.state, 'RUNNING'), lt(backupRuns.leaseHeartbeatAt, input.staleBefore)),
      )
      .returning({ id: backupRuns.id });
    return reclaimed.length;
  }

  async latest(limit: number): Promise<readonly BackupRunRow[]> {
    const rows = await this.db
      .select()
      .from(backupRuns)
      .where(INSTALLATION_RUN)
      .orderBy(desc(backupRuns.startedAt), desc(backupRuns.id))
      .limit(limit);
    return rows.map(toRow);
  }

  /**
   * A keyset page of the history, newest first.
   *
   * `(started_at, id)` as a ROW comparison rather than spelled out as
   * `started_at < x OR (started_at = x AND id < y)`: the tuple form is what the
   * btree can use as an index condition, and the spelled-out form is what
   * silently degrades to a sort over the whole table.
   *
   * One row more than asked for is fetched, which is how the caller learns there
   * IS a next page without a second COUNT that could disagree with this query.
   */
  async page(input: {
    limit: number;
    cursor: { startedAt: Date; id: string } | null;
  }): Promise<{ rows: readonly BackupRunRow[]; nextCursor: string | null }> {
    const rows = await this.db
      .select()
      .from(backupRuns)
      .where(
        and(
          INSTALLATION_RUN,
          input.cursor === null
            ? undefined
            : sql`(${backupRuns.startedAt}, ${backupRuns.id}) < (${input.cursor.startedAt}, ${input.cursor.id})`,
        ),
      )
      .orderBy(desc(backupRuns.startedAt), desc(backupRuns.id))
      .limit(input.limit + 1);
    const page = rows.slice(0, input.limit).map(toRow);
    const last = page.at(-1);
    const nextCursor =
      rows.length > input.limit && last !== undefined
        ? `${last.startedAt.toISOString()}|${last.id}`
        : null;
    return { rows: page, nextCursor };
  }

  /**
   * How many runs carry an unresolved `OUTCOME_UNKNOWN` delivery.
   *
   * A COUNT rather than the length of `withUnknownDelivery(limit)`, because that
   * method is bounded and a count derived from a bounded list reports the bound
   * as the answer once the backlog exceeds it. The number is on the status card,
   * where "20" meaning "at least 20" would be a quiet lie.
   */
  async countUnknownDeliveries(): Promise<number> {
    const [row] = await this.db
      .select({ total: sql<number>`count(*)::int` })
      .from(backupRuns)
      .where(and(INSTALLATION_RUN, eq(backupRuns.deliveryState, 'OUTCOME_UNKNOWN')));
    return row?.total ?? 0;
  }

  async byId(id: string): Promise<BackupRunRow | null> {
    const [row] = await this.db.select().from(backupRuns).where(eq(backupRuns.id, id)).limit(1);
    return row === undefined ? null : toRow(row);
  }

  /**
   * Runs whose delivery outcome was never observed.
   *
   * The reconciliation surface for `OUTCOME_UNKNOWN`. Nothing in V1 acts on
   * this automatically, and that is the design: resending a document Telegram
   * may already hold is a decision, and the state exists precisely because the
   * system does not know enough to make it. What it does is stop the unknown
   * from being invisible.
   */
  async withUnknownDelivery(limit: number): Promise<readonly BackupRunRow[]> {
    const rows = await this.db
      .select()
      .from(backupRuns)
      .where(and(INSTALLATION_RUN, eq(backupRuns.deliveryState, 'OUTCOME_UNKNOWN')))
      .orderBy(desc(backupRuns.startedAt), desc(backupRuns.id))
      .limit(limit);
    return rows.map(toRow);
  }

  /**
   * Removes finished runs old enough to have no operational value left.
   *
   * Bounded, because the caller drains in batches: an unbounded DELETE is one
   * long statement holding one connection.
   *
   * `ctid IN (SELECT ... LIMIT n)` is the same shape the session sweeper uses.
   * Two sweepers running at once is safe without any coordination: a DELETE of a
   * row another transaction has already deleted simply matches nothing, so the
   * worst case is a batch that removes fewer rows than it asked for — and the
   * caller drains until a batch comes back short, which is still correct. No
   * lock, no advisory anything, no assumption that one replica is running.
   *
   * Ordered OLDEST FIRST. Without an order a bounded batch takes an arbitrary
   * subset, so a table whose eligible backlog exceeds one pass would have rows
   * removed in no particular order and the oldest could survive indefinitely.
   */
  async purgeFinishedBefore(cutoff: Date, limit: number): Promise<number> {
    const rows = await this.db
      .delete(backupRuns)
      .where(
        sql`ctid IN (
          SELECT ctid FROM ${backupRuns} AS candidate
          WHERE candidate.finished_at IS NOT NULL
            AND candidate.finished_at < ${cutoff}
            -- A RUNNING row is the installation's backup lock. The finish-time
            -- test above already excludes every one of them, because the CHECK
            -- constraint makes the two equivalent. The state is named anyway: a
            -- reader must not have to know about that constraint to see that the
            -- lock is safe, and a future state that carries a finish time must
            -- not quietly become eligible.
            AND candidate.state <> 'RUNNING'
            -- An upload Telegram may have accepted and whose answer was lost.
            -- Nothing resends and nothing resolves it automatically, so this row
            -- is the only record that an archive may be in a chat.
            AND candidate.delivery_state <> 'OUTCOME_UNKNOWN'
            -- The most recent SUCCEEDED run: the scheduler reads it to decide
            -- whether a backup is due.
            --
            -- The predicate is lastSucceededAt's, CHARACTER FOR CHARACTER,
            -- including the verified_at test, because that is the row this
            -- exclusion exists to protect. It used to filter on the state alone,
            -- and nothing ties SUCCEEDED to a non-null verified_at -- no CHECK
            -- constraint, only the pipeline's own ordering. So a SUCCEEDED row
            -- with no verification (a future finish path, a hand-repaired row)
            -- would absorb this exclusion, the newest VERIFIED success would
            -- become eligible, and deleting it makes lastSucceededAt return
            -- null: the scheduler then concludes no backup has ever succeeded and
            -- derives its whole schedule from the deletion. Two predicates for
            -- one row is how they come to disagree.
            AND candidate.id <> COALESCE(
              (SELECT newest.id FROM ${backupRuns} AS newest
                WHERE newest.state = 'SUCCEEDED' AND newest.verified_at IS NOT NULL
                  AND newest.archive_scope = 'INSTALLATION'
                ORDER BY newest.started_at DESC, newest.id DESC
                LIMIT 1),
              '00000000-0000-0000-0000-000000000000'::uuid
            )
            -- And the most recent FINISHED run: the one being diagnosed.
            --
            -- Finished, not "of any state". An in-flight RUNNING row is always the
            -- newest, and it is already protected by the clause above — so letting
            -- it absorb this exclusion means the newest row an operator can
            -- actually read becomes eligible while a backup happens to be running.
            -- The row this protects is the one somebody opens when something has
            -- just gone wrong, and a row that has not finished is not that row.
            AND candidate.id <> COALESCE(
              (SELECT newest.id FROM ${backupRuns} AS newest
                WHERE newest.finished_at IS NOT NULL
                ORDER BY newest.started_at DESC, newest.id DESC
                LIMIT 1),
              '00000000-0000-0000-0000-000000000000'::uuid
            )
            -- And a row whose DIRECTORY may still be on disk. Archive retention
            -- removes the directory first and stamps archive_pruned_at; only then
            -- may the row go. A row purged first would orphan its archive for
            -- ever, because nothing removes a directory no row names -- and an
            -- orphan cannot be told apart from a pre-restore archive that only the
            -- displaced database still describes, which must never be removed.
            AND candidate.archive_pruned_at IS NOT NULL
          ORDER BY candidate.finished_at ASC, candidate.id ASC
          LIMIT ${limit}
        )`,
      )
      .returning({ id: backupRuns.id });
    return rows.length;
  }

  /**
   * Finished runs whose directory archive retention may remove. See the port:
   * every exclusion is HERE, in one statement, so no caller can forget one.
   */
  async archivePruneCandidates(input: {
    now: Date;
    finishedBefore: Date;
    keepCount: number;
    protectedIds: readonly string[];
    limit: number;
  }): Promise<readonly { id: string; state: BackupRunState }[]> {
    const unprotected =
      input.protectedIds.length === 0
        ? sql``
        : sql`AND candidate.id NOT IN (${sql.join(
            input.protectedIds.map((id) => sql`${id}::uuid`),
            sql`, `,
          )})`;
    const rows = await this.db.execute<{ id: string; state: string }>(sql`
      SELECT candidate.id, candidate.state FROM ${backupRuns} AS candidate
       WHERE candidate.finished_at IS NOT NULL
         AND candidate.archive_scope = 'INSTALLATION'
         AND candidate.state <> 'RUNNING'
         AND candidate.archive_pruned_at IS NULL
         AND candidate.finished_at < ${input.finishedBefore}
         -- Telegram may hold this archive and nobody knows; the local copy is
         -- what an operator reconciles against. Kept until resolved.
         AND candidate.delivery_state <> 'OUTCOME_UNKNOWN'
         -- The keep-count rule: the newest N verified successes.
         AND candidate.id NOT IN (
           SELECT newest.id FROM ${backupRuns} AS newest
            WHERE newest.state = 'SUCCEEDED' AND newest.verified_at IS NOT NULL
              AND newest.archive_scope = 'INSTALLATION'
            ORDER BY newest.started_at DESC, newest.id DESC
            LIMIT ${input.keepCount}
         )
         -- And the newest verified success BY ITS OWN CLAUSE, so no keep count —
         -- a bug, a hand-edited setting — can be the reason the last good archive
         -- is removed. lastSucceededAt's predicate, character for character.
         AND candidate.id <> COALESCE(
           (SELECT newest.id FROM ${backupRuns} AS newest
             WHERE newest.state = 'SUCCEEDED' AND newest.verified_at IS NOT NULL
               AND newest.archive_scope = 'INSTALLATION'
             ORDER BY newest.started_at DESC, newest.id DESC
             LIMIT 1),
           '00000000-0000-0000-0000-000000000000'::uuid
         )
         ${unprotected}
         ${unprotectedByMigration(sql`candidate`, input.now)}
       ORDER BY candidate.finished_at ASC, candidate.id ASC
       LIMIT ${input.limit}
    `);
    return rows.rows.map((row) => ({ id: row.id, state: row.state as BackupRunState }));
  }

  async markArchivePruned(input: { id: string; now: Date }): Promise<boolean> {
    const rows = await this.db
      .update(backupRuns)
      .set({ archivePrunedAt: input.now })
      .where(
        and(
          eq(backupRuns.id, input.id),
          sql`${backupRuns.archivePrunedAt} IS NULL`,
          sql`${backupRuns.state} <> 'RUNNING'`,
        ),
      )
      .returning({ id: backupRuns.id });
    return rows.length > 0;
  }

  async runningIds(): Promise<readonly string[]> {
    const rows = await this.db
      .select({ id: backupRuns.id })
      .from(backupRuns)
      .where(eq(backupRuns.state, 'RUNNING'));
    return rows.map((row) => row.id);
  }

  /** Whether a database of this name exists in the cluster (a leaked scratch database). */
  async databaseExists(name: string): Promise<boolean> {
    const found = await this.db.execute(sql`SELECT 1 FROM pg_database WHERE datname = ${name}`);
    return found.rows.length > 0;
  }

  async recordedLeftovers(): Promise<readonly string[]> {
    const rows = await this.db
      .select({ detail: backupRuns.cleanupDetail })
      .from(backupRuns)
      .where(and(eq(backupRuns.cleanupOk, false), sql`${backupRuns.cleanupDetail} IS NOT NULL`));
    // `finish` writes the survivor list joined by ', '.
    const items = new Set<string>();
    for (const row of rows) {
      for (const item of (row.detail ?? '').split(', ')) {
        if (item.trim() !== '') items.add(item.trim());
      }
    }
    return [...items];
  }

  async latestVerified(): Promise<BackupRunRow | null> {
    const [row] = await this.db
      .select()
      .from(backupRuns)
      .where(
        and(
          INSTALLATION_RUN,
          eq(backupRuns.state, 'SUCCEEDED'),
          sql`${backupRuns.verifiedAt} IS NOT NULL`,
        ),
      )
      .orderBy(desc(backupRuns.startedAt), desc(backupRuns.id))
      .limit(1);
    return row === undefined ? null : toRow(row);
  }

  /** The most recent run that actually produced a verified artifact. */
  async lastSucceededAt(): Promise<Date | null> {
    const [row] = await this.db
      .select({ startedAt: backupRuns.startedAt })
      .from(backupRuns)
      .where(
        and(
          INSTALLATION_RUN,
          eq(backupRuns.state, 'SUCCEEDED'),
          sql`${backupRuns.verifiedAt} IS NOT NULL`,
        ),
      )
      .orderBy(desc(backupRuns.startedAt))
      .limit(1);
    return row === undefined ? null : row.startedAt;
  }

  /** The orphan sweep's facts about the run directories it found (Round 8, B1). */
  async orphanRunFacts(ids: readonly string[]): Promise<readonly BackupOrphanRunFacts[]> {
    if (ids.length === 0) return [];
    const rows = await this.db
      .select({
        id: backupRuns.id,
        state: backupRuns.state,
        stage: backupRuns.stage,
        leaseHeartbeatAt: backupRuns.leaseHeartbeatAt,
        verifiedAt: backupRuns.verifiedAt,
        failureCode: backupRuns.failureCode,
        subjectTenantId: backupRuns.subjectTenantId,
      })
      .from(backupRuns)
      .where(inArray(backupRuns.id, [...ids]));
    return rows.map((row) => ({
      id: row.id,
      state: row.state as BackupRunState,
      stage: row.stage as BackupStage,
      leaseHeartbeatAt: row.leaseHeartbeatAt,
      verifiedAt: row.verifiedAt,
      failureCode: row.failureCode,
      subjectTenantId: row.subjectTenantId,
    }));
  }
}
