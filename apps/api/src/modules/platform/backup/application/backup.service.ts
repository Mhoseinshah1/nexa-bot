import {
  toPersianDigits,
  BACKUP_LEASE_HEARTBEAT_MS,
  BACKUP_LEASE_STALE_AFTER_MS,
  BACKUP_OFFSITE_FAILED_CODE,
  BACKUP_OFFSITE_OK_CODE,
  BACKUP_SEVEN_ZIP_RESTORE_INSTRUCTION,
  NexaError,
  PLATFORM_ERROR_CODES,
  type BackupArchiveFormat,
  type BackupDeliveryDestination,
  type BackupDeliveryReason,
  type BackupDeliveryState,
  type BackupManifest,
  type BackupPhaseDurationsMs,
  type BackupStage,
  type BackupTrigger,
} from '@nexa/contracts';
import type { Clock, IdGenerator, OperationalEventRecorder, ScopeContext } from '@nexa/contracts';
import type { DeliveryAttempt } from './ports.js';
import { deliverPartsInOrder } from './backup-part-delivery.js';
import {
  isBackupDeliveryRouter,
  type BackupArchivePart,
  type BackupArchiver,
  type BackupPartPlanner,
  type BackupRunPartStore,
  type BackupDelivery,
  type BackupDeliveryChannel,
  type BackupDeliveryResolution,
  type BackupRunRepository,
  type BackupRunRow,
  type BackupWorkspace,
  type BackupWorkspaceFactory,
  type DatabaseTools,
  type OffsiteBackupUploader,
  type OffsiteUploadOutcome,
} from './ports.js';
import { diskInsufficientReason } from './backup-disk.js';
import { backupPartCaption, backupSummaryMessage } from './backup-caption.js';
import type { BackupOrphanSweepResult } from './backup-orphan-sweep.js';
import { guardedTick } from '../../../../infrastructure/lifecycle/loop-guard.js';
import { isUnreadableSecretError } from '../../../../infrastructure/lifecycle/unreadable-secret.js';

/**
 * NEXA-FIX-RESTORE-SECRETS §2.7: the reason a run gives when the stored backup password does
 * not decrypt, word for word as the owner specified. The Web Admin renders the CODE
 * (`backup.password_unreadable`, `web.err_backup_password_unreadable`); this is the run's
 * recorded `failureMessage` and the log's reason.
 */
export const BACKUP_PASSWORD_UNREADABLE_REASON =
  'رمز بکاپ قابل خواندن نیست؛ آن را در «بکاپ و بازیابی» دوباره وارد کنید';

/**
 * The backup pipeline.
 *
 * Six stages in a fixed order, and one rule that gives the order its meaning:
 * DELIVER is reachable only from a VERIFY_RESTORE that passed. Everything else
 * in this file is bookkeeping around that rule.
 *
 *   DUMP           pg_dump custom format, whole database, read-only
 *   CHECKSUM       SHA-256 over the plaintext dump
 *   ENCRYPT        streamed into the versioned authenticated archive
 *   VERIFY_RESTORE decrypt through the REAL restore path, pg_restore into a
 *                  freshly created EMPTY scratch database, structural check,
 *                  drop
 *   DELIVER        the encrypted archive as a Telegram document
 *   CLEANUP        plaintext gone, scratch gone, and said so if not
 *
 * A failure before DELIVER fails the RUN. A failure AT delivery does not: an
 * archive that dumped, checksummed, encrypted and restored is a sound backup
 * whose transport failed, and calling that a failed backup would tell an
 * operator their data is unprotected when it is sitting verified on their own
 * disk. The two facts are separate columns because they are separate facts.
 *
 * ONE EXECUTION PATH. `run()` is what the scheduler calls and what the operator
 * calls; `trigger` is recorded and never branched on. A second path for "the
 * operator pressed the button" is how the manual and scheduled backups come to
 * differ in exactly the property nobody tests — which, on a pipeline whose
 * whole purpose is the unattended case, would mean the tested path is the one
 * that does not matter.
 */

export interface BackupServiceDeps {
  readonly runs: BackupRunRepository & BackupRunPartStore;
  /**
   * Splits the verified archive into ≤ 45 MiB parts (E4): byte ranges of that one file,
   * each with its own SHA-256, so what is delivered is exactly what was verified.
   */
  readonly parts: BackupPartPlanner;
  /** The operator's restore command, printed in the summary (`docs/backup.md`). */
  readonly restoreCommand: string;
  /**
   * How the caption shows the moment the dump began (the installation's calendar and zone,
   * bound in the container). Absent: the ISO instant.
   */
  readonly formatTakenAt?: (at: Date) => string;
  readonly tools: DatabaseTools;
  readonly archiver: BackupArchiver;
  readonly workspaces: BackupWorkspaceFactory;
  readonly delivery: BackupDelivery;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  /**
   * Which installation produced the archive, for the manifest.
   *
   * A function, not a value: the primary tenant is resolved AFTER the container
   * is built, so a value captured at construction would be the placeholder for
   * the life of the process. Returns the literal `unprovisioned` when there is
   * no tenant yet — which is truthful, and is a state a backup can legitimately
   * be taken in.
   */
  readonly installationId: () => string;
  readonly logger: {
    info(context: Record<string, unknown>, message: string): void;
    warn(context: Record<string, unknown>, message: string): void;
    error(context: Record<string, unknown>, message: string): void;
  };
  /** This process's identity, so two replicas hold distinguishable leases. */
  readonly leaseOwner: string;
  /**
   * The lease heartbeat's own timing (Round 5B). Defaults: every `BACKUP_LEASE_HEARTBEAT_MS`,
   * each attempt bounded to 10 s, a failed attempt retried after 5 s, and a warning only
   * after three consecutive failures. All three exist for tests.
   */
  readonly heartbeat?: {
    readonly intervalMs?: number;
    readonly timeoutMs?: number;
    readonly retryMs?: number;
  };
  /**
   * Where a failed run is reported, and who it is reported to.
   *
   * Backup V1 shipped without this, and the consequence was the worst shape a
   * gap in this feature can take: a failed SCHEDULED backup produced a log line
   * and a row, and nothing else. No operational event, so no notification —
   * silent on the channel this installation built to report failures, for the
   * one subsystem that runs entirely unattended. An operator would learn their
   * backups had stopped by looking, and the whole point of a backup is that
   * nobody looks until it is too late to start.
   *
   * The scope is a function because the installation's tenant is resolved after
   * the container is built. `null` means no tenant is provisioned yet, and a run
   * in that state records nothing rather than inventing an addressee — a
   * genuinely possible state, since a backup can be taken before provisioning.
   */
  readonly opsLog: OperationalEventRecorder;
  /**
   * Round 8 B3: free space on the backup volume against what this run needs (the last
   * verified run's dump plus archive, with headroom). Null: no directory yet, or unknown.
   * Absent: no preflight. A run that does not fit is refused BEFORE the dump starts.
   */
  readonly diskPreflight?: () => Promise<{
    readonly freeBytes: number;
    readonly requiredBytes: number;
  } | null>;
  /**
   * Round 8 B2: runs after a run finished SUCCEEDED (and only then), to prune archives. Its
   * failure is logged and never changes the run's outcome. The retention rules themselves —
   * the newest verified archive is never removed — live in the run repository's query.
   * It is told which run just landed and why it ran, so a `PRE_RESTORE` run — whose recovery
   * names it only once this returns — is never the one removed here
   * (`BackupHousekeeping.afterRun`).
   */
  readonly afterSuccess?: (run: {
    readonly id: string;
    readonly trigger: BackupTrigger;
  }) => Promise<void>;
  /**
   * Phase 7 (review M2): the RECORDER ALONE, without the projection to Telegram — the raw
   * operational-event writer. A `deliver: false` run (the Mirza restore's backups: "a restore
   * sends nothing to Telegram") records its events here, so its conditions open and close as
   * any run's do and nothing is announced to the operations group.
   */
  readonly quietOpsLog: OperationalEventRecorder;
  readonly scope: () => ScopeContext | null;
  /**
   * Whether the installation's condition of this code is open now (E5).
   *
   * Asked before a RECOVERY is recorded, because the recorder always inserts one:
   * without the question every healthy run would add a "delivery is fine" row.
   * Absent means "cannot tell", and nothing is closed — an open alert that stays
   * open is recoverable, a closed one that should not be is not.
   */
  readonly conditionOpen?: (code: string) => Promise<boolean>;
  /**
   * Round 4 PR-D (log L31): the Persian head of a ONE-FILE archive's caption as the operator's
   * own template renders it (`ops.log.backup_caption`, edited in «متن‌ها»). It replaces only
   * the head of `backupPartCaption`; the technical block (id, digests, the restore command)
   * is always kept beneath it. Null — or a throw, no renderer, a split archive, or a caption
   * that would pass Telegram's limit — keeps `backupPartCaption` whole, so a caption that
   * cannot be rendered never costs the delivery.
   */
  readonly renderCaption?: (facts: {
    /** When the backup was completed: verified and about to be delivered. */
    readonly at: Date;
    /** When the run began — what the scheduler's next run is counted from. */
    readonly startedAt: Date;
    readonly fileName: string;
    readonly archiveBytes: number;
    readonly checksum: string;
  }) => Promise<string | null>;
  /**
   * Round 8 (B1): removes what KILLED runs left in their directories, once this run holds
   * the one-backup lock and before it dumps (`BackupOrphanSweep`). Absent: not swept here.
   */
  readonly orphanSweep?: {
    sweep(input: { readonly exceptId: string }): Promise<BackupOrphanSweepResult>;
  };
  /**
   * Phase 6A D0: the write-only off-site copy (S3-compatible, object-locked). Asked after
   * DELIVER on every run that may leave the host; absent or unconfigured, nothing is sent and
   * nothing is reported. Its failure is a `backup.offsite_failed` condition for the owner and
   * never changes the run's outcome, and nothing here ever removes the local archive.
   */
  readonly offsite?: OffsiteBackupUploader;
  /**
   * NEXA-BACKUP-DELIVERY: the pause between two sends of a part that did not arrive
   * (`backup-part-delivery.ts`). Absent: a real timer. Tests pass one that advances a fake
   * clock.
   */
  readonly sleep?: (ms: number) => Promise<void>;
}

/**
 * NEXA-BACKUP-DELIVERY: what a run kept on this server BY DESIGN records as its delivery
 * detail — the owner's words — beside a `LOCAL_ONLY_*` reason the Web Admin renders. Never a
 * failure: the caller asked the archive not to leave the host.
 */
export const BACKUP_LOCAL_ONLY_DETAIL: Readonly<
  Record<'IMPORT' | 'SERVER_MOVE' | 'REQUESTED', string>
> = {
  IMPORT: 'طبق طراحی فقط روی سرور نگه داشته شد (بکاپ ایمپورت)',
  SERVER_MOVE: 'طبق طراحی فقط روی سرور نگه داشته شد (عضو بستهٔ انتقال سرور)',
  REQUESTED: 'طبق طراحی فقط روی سرور نگه داشته شد',
};
const LOCAL_ONLY_REASON: Readonly<
  Record<'IMPORT' | 'SERVER_MOVE' | 'REQUESTED', BackupDeliveryReason>
> = {
  IMPORT: 'LOCAL_ONLY_IMPORT',
  SERVER_MOVE: 'LOCAL_ONLY_SERVER_MOVE',
  REQUESTED: 'LOCAL_ONLY_REQUESTED',
};

/** A real pause, for the composition root; tests inject their own. */
export function realSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms).unref());
}

/**
 * Consecutive failed lease heartbeats before one is reported. A single failure under heavy
 * disk I/O is routine and costs nothing: the lease is stale after 15 minutes and beats once a
 * minute, so three failures in a row are still eleven minutes inside the window.
 */
const HEARTBEAT_MAX_CONSECUTIVE_FAILURES = 3;
const HEARTBEAT_TIMEOUT_MS = 10_000;
const HEARTBEAT_RETRY_MS = 5_000;

/** Telegram's limit on a document caption. */
const BACKUP_CAPTION_MAX_CHARS = 1024;

/**
 * One key for the installation's backup condition.
 *
 * Not per-run: a run id would make every nightly failure a NEW condition, so an
 * operator would get an alert a night and an unresolved list that only grows —
 * the exact behaviour the legacy log group had, where 60 identical errors in a
 * day were 60 rows. One key means one open condition with an occurrence count,
 * and one recovery when it is fixed.
 */
const BACKUP_CONDITION_KEY = 'backup.run';
/** The off-site copy's condition key: one for the installation. */
const OFFSITE_CONDITION_KEY = 'backup.offsite';

/** The delivery condition's key: one for the installation, like the run's. */
const DELIVERY_CONDITION_KEY = 'backup.delivery';
/** The cleanup condition's key, shared with the debris sweep that also opens it. */
const CLEANUP_CONDITION_KEY = 'backup.cleanup';
/** The disk-space condition's key, shared with the housekeeping pass that also opens it. */
const DISK_CONDITION_KEY = 'backup.disk';
/** A split archive that reached Telegram only in part (E4): one installation condition. */
const PARTIAL_CONDITION_KEY = 'backup.delivery_partial';

/** What the DELIVER stage learned, part by part (E4). */
interface DeliveryResult {
  readonly state: BackupDeliveryState;
  readonly detail: string | null;
  /** Why, as a code (NEXA-BACKUP-DELIVERY); null when delivered. */
  readonly reason: BackupDeliveryReason | null;
  readonly attemptedAt: Date | null;
  /** Parts Telegram answered `ok` for, with a message id. */
  readonly delivered: number;
  readonly summaryState: BackupDeliveryState | null;
}

/** `nexa-backup-20261019-0400-0193ab12.7z`: sortable, and names the run. */
function archiveFilename(id: string, startedAt: Date, format: BackupArchiveFormat): string {
  const iso = startedAt.toISOString();
  const stamp = `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}-${iso.slice(11, 13)}${iso.slice(14, 16)}`;
  const short = id.replace(/-/g, '').slice(0, 8);
  return `nexa-backup-${stamp}-${short}.${format === 'SEVEN_ZIP' ? '7z' : 'nxb'}`;
}

/** A failed run's workspace: all of it, unless its archive had verified (Round 8, B4). */
function discardFailed(
  workspace: BackupWorkspace,
  verifiedAt: Date | null,
): Promise<readonly string[]> {
  return verifiedAt === null ? workspace.discardAll() : workspace.discardPlaintext();
}

export type BackupOutcome =
  | { readonly kind: 'BUSY'; readonly holder: BackupRunRow }
  | { readonly kind: 'COMPLETED'; readonly run: BackupRunRow };

export class BackupService {
  /**
   * When the lease of the run THIS process is executing was last refreshed, or null when
   * it is executing none. The scheduler's health reads it (Codex review of PR #142,
   * finding 5): the lease heartbeat is the installation's own definition of "this run is
   * alive" — a run whose heartbeat stops is reclaimed as abandoned after
   * `BACKUP_LEASE_STALE_AFTER_MS` — so health and reclamation give one answer, through
   * every stage, the unbounded checksum/encrypt/decrypt streaming included.
   */
  private leaseRefreshedAt: number | null = null;
  /** Which run `leaseRefreshedAt` is about, so a late heartbeat of a finished run is ignored. */
  private leaseRunId: string | null = null;
  /** The workspace of the run this process is executing, for `discardInFlightPlaintext`. */
  private activeWorkspace: BackupWorkspace | null = null;
  private readonly shutdown = new AbortController();

  constructor(private readonly deps: BackupServiceDeps) {}

  leaseHeartbeatAt(): number | null {
    return this.leaseRefreshedAt;
  }

  /**
   * On SIGTERM (Round 8, B1): removes the PLAINTEXT of the run this process is executing,
   * never its archive.
   *
   * The process is about to exit and its run with it, so the 2 GB dump would otherwise stay
   * until a sweep finds the run abandoned. Only the plaintext: if the run nonetheless reaches
   * its end before the exit, a verified archive is still a verified archive, and deleting it
   * would be deleting the newest good backup. A stage that still needed the plaintext reads
   * it through a descriptor it already holds, or fails for a missing file — a failed run,
   * never a false verification. Returns what could not be removed.
   */
  async discardInFlightPlaintext(): Promise<readonly string[]> {
    this.shutdown.abort();
    const workspace = this.activeWorkspace;
    if (workspace === null) return [];
    return workspace.discardPlaintext();
  }

  /**
   * Closes every run whose lease went stale — its process stopped reporting — as FAILED
   * (`backup.lease_expired`), and reports it. Returns how many.
   *
   * Called at the start of every run, and (2026-11-13) on every scheduler tick: a run whose
   * process died used to stay RUNNING, in whatever stage it died in, until the NEXT backup
   * started — on the owner's test server a manual backup showed DUMP for almost two hours,
   * closed only when the import's protective backup began. Never adopts the run: its files
   * belong to a process that may still be writing them.
   */
  async reclaimAbandoned(): Promise<number> {
    const now0 = this.deps.clock.now();
    const reclaimed = await this.deps.runs.reclaimStale({
      staleBefore: new Date(now0.getTime() - BACKUP_LEASE_STALE_AFTER_MS),
      now: now0,
    });
    if (reclaimed > 0) {
      this.deps.logger.warn(
        { reclaimed },
        'closed a backup run whose lease had gone stale; its process is gone',
      );
      /*
       * REPORTED, not only logged. Review finding 3.
       *
       * A reclaim means a backup was under way and its process died — the worker
       * was SIGKILLed mid-dump, the container was evicted, the host rebooted. The
       * row is marked FAILED here, and before this the only trace was a log line:
       * no condition, no notification. Worse than silent, because the NEXT run
       * succeeds and reports `backup.run_ok`, which closes a condition that was
       * never opened — so an installation that lost a backup ends up looking
       * exactly like one that did not.
       *
       * Under the same installation-wide dedupe key as any other failure, so a
       * crash loop is one rising condition rather than an alert per tick, and a
       * later success closes it.
       */
      await this.report({
        code: 'backup.run_failed',
        severity: 'ERROR',
        message:
          `${toPersianDigits(String(reclaimed))} اجرای بکاپ را فرایندی رها کرد که دیگر گزارشی نمی‌داد؛ ` +
          'ناموفق بسته شد و آن بکاپ‌ها کامل نشدند.',
        context: { reclaimed },
        dedupeKey: BACKUP_CONDITION_KEY,
      });
    }
    return reclaimed;
  }

  /**
   * Runs one backup, end to end, or reports truthfully that one is running.
   *
   * `BUSY` is a return value and not an exception because it is not a failure:
   * the installation's invariant is one backup at a time, and a second caller
   * being told "already running, since 09:14" is the invariant working.
   */
  async run(
    trigger: BackupTrigger,
    /**
     * `deliver: false` keeps the verified archive on this server only: the DELIVER stage is
     * recorded NOT_ATTEMPTED and nothing is sent to Telegram. Used by the Mirza restore's
     * protective and post-import backups (a restore sends nothing to Telegram; the archive
     * holds every imported customer). Every other stage, the lock and the verification are
     * the same run's.
     */
    options: {
      readonly deliver?: boolean;
      /**
       * NEXA-BACKUP-DELIVERY: WHY a `deliver: false` run stays here — recorded as its
       * delivery reason (`LOCAL_ONLY_*`) and detail, so the Web Admin shows it as by design,
       * never as a failed delivery. Absent: `REQUESTED`.
       */
      readonly localOnly?: 'IMPORT' | 'SERVER_MOVE';
      /** Associates the local-only run with the import before the archive is created. */
      readonly legacyImportId?: string;
      /**
       * E1: the headline the delivered parts and summary carry instead of «بکاپ» — the
       * one-time «آرشیو ربات قبلی» the legacy compaction takes before deleting anything.
       * Recorded nowhere else: the run is an ordinary, complete, verified backup.
       */
      readonly title?: string;
      /**
       * Phase 6B PR-4 (ADR-0039 § 8): a server-move member — sealed with this password (the
       * bundle password the operator typed) instead of the stored one, and verified by opening
       * it with exactly that password. Only with `deliver: false`: a member never leaves the
       * server except inside the bundle.
       */
      readonly sealPassword?: string;
    } = {},
  ): Promise<BackupOutcome> {
    if (options.sealPassword !== undefined && options.deliver !== false) {
      throw new NexaError({
        kind: 'INTERNAL',
        code: PLATFORM_ERROR_CODES.BACKUP_VERIFICATION_FAILED,
        message: 'A backup sealed with a one-time password is never delivered.',
      });
    }
    if (
      options.legacyImportId !== undefined &&
      (options.deliver !== false || options.localOnly !== 'IMPORT')
    ) {
      throw new NexaError({
        kind: 'INTERNAL',
        code: PLATFORM_ERROR_CODES.BACKUP_VERIFICATION_FAILED,
        message: 'A migration backup must stay on this server.',
      });
    }
    const sealPassword = options.sealPassword;
    // Release any lock whose owner died before it could. Done first, and by
    // FAILING the abandoned run rather than adopting it: its files belong to a
    // process that may still be writing them.
    await this.reclaimAbandoned();

    // A run that stays on this server also says nothing to Telegram about itself (M2).
    const quiet = options.deliver === false;
    const id = this.deps.ids.uuid();
    const startedAt = this.deps.clock.now();
    const claim = await this.deps.runs.start({
      id,
      trigger,
      leaseOwner: this.deps.leaseOwner,
      now: startedAt,
      ...(options.legacyImportId === undefined ? {} : { legacyImportId: options.legacyImportId }),
    });
    if (!claim.claimed) {
      return { kind: 'BUSY', holder: claim.holder };
    }

    this.leaseRunId = id;
    this.leaseRefreshedAt = startedAt.getTime();
    const heartbeat = this.startHeartbeat(id);

    let stage: BackupStage = 'DUMP';
    // How long each stage took (Round 5B): a lap closes the stage that just ended.
    const phaseDurationsMs: BackupPhaseDurationsMs = {};
    let lapStartedAt = startedAt.getTime();
    const lap = (finished: BackupStage, completed = true): void => {
      const at = this.deps.clock.now().getTime();
      phaseDurationsMs[finished] = Math.max(0, at - lapStartedAt);
      lapStartedAt = at;
      if (completed) {
        this.deps.logger.info(
          { stage: finished, trigger, elapsedMs: phaseDurationsMs[finished] },
          'backup stage completed',
        );
      }
    };
    /*
     * Created INSIDE the recorded region, because creating it can fail.
     *
     * It used to be the statement above the `try`, after the RUNNING row had been
     * claimed — so a work directory that could not be created threw straight out
     * of `run()` and left the claim behind. For a disaster-recovery pipeline that
     * is the worst available shape: no FAILED row, so no `backup.run_failed`
     * condition and no notification, while the RUNNING row holds the
     * installation's one-backup-at-a-time lease until it goes stale. Every later
     * backup is then refused as BUSY or spends its first act reclaiming a lease,
     * and the only symptom is the absence of backups — which looks exactly like
     * nothing being wrong.
     *
     * The triggers are not exotic: `BACKUP_WORK_DIR` on a full disk, a path that
     * is not a directory, a volume that did not mount. ADR-0025 notes that this
     * directory holds three artifacts at once, so it is the first thing to run out
     * of room.
     *
     * `workspace` is therefore `null` until it exists, and the `catch` has to
     * cope with that: there is nothing to discard when the failure IS that there
     * is nowhere to discard from.
     */
    let workspace: BackupWorkspace | null = null;
    let dumpBytes: bigint | null = null;
    let archiveBytes: bigint | null = null;
    let checksum: string | null = null;
    let verifiedAt: Date | null = null;
    let deliveryState: BackupDeliveryState = 'NOT_ATTEMPTED';
    let deliveryAttemptedAt: Date | null = null;
    let deliveryDetail: string | null = null;
    let deliveryReason: BackupDeliveryReason | null = null;
    let archiveFormat: BackupArchiveFormat | null = null;
    let partCount: number | null = null;
    let archiveSealId: string | null = null;
    let summaryDeliveryState: BackupDeliveryState | null = null;
    /*
     * Round 8 (B1): whether the run's own cleanup has run. The `finally` removes the whole
     * workspace of a run that did not succeed and whose `catch` never reached its removal —
     * a logger or a scope lookup that throws at the top of the `catch` used to leave a full
     * dump behind with nothing to report it.
     */
    let succeeded = false;
    let discarded = false;

    try {
      // Holding the lock: no other run of this installation is in flight, so what killed
      // runs left is swept now, before this one needs the disk (Round 8, B1).
      await this.sweepOrphans(id, quiet);

      // ---- DUMP ------------------------------------------------------------
      await this.deps.runs.progress({
        id,
        stage: 'DUMP',
        leaseOwner: this.deps.leaseOwner,
        now: this.deps.clock.now(),
      });
      workspace = await this.deps.workspaces.create(id);
      this.activeWorkspace = workspace;
      // E4: a 7-Zip archive compresses the dump itself, so the dump is written uncompressed.
      // Both read the stored backup password: one that does not decrypt refuses the run HERE,
      // before the dump, with the owner's reason rather than the cipher's (§2.7).
      const plannedFormat =
        (await this.passwordReadable(() => this.deps.archiver.nextFormat?.(sealPassword))) ?? 'NXB';
      // A host that cannot compress is refused now, before an hour of dumping (Round 5B).
      await this.passwordReadable(() => this.deps.archiver.preflight?.(sealPassword));
      await this.assertDiskRoom();
      const dump = await this.deps.tools.dump(workspace.dumpPath, {
        uncompressed: plannedFormat === 'SEVEN_ZIP',
        shutdownSignal: this.shutdown.signal,
      });
      lap('DUMP');

      // ---- CHECKSUM --------------------------------------------------------
      stage = 'CHECKSUM';
      await this.deps.runs.progress({
        id,
        stage,
        leaseOwner: this.deps.leaseOwner,
        now: this.deps.clock.now(),
      });
      const digest = await this.deps.archiver.checksum(workspace.dumpPath);
      checksum = digest.checksum;
      dumpBytes = BigInt(digest.bytes);
      if (digest.bytes === 0) {
        // pg_dump can exit zero having written nothing if its output was
        // redirected somewhere unwritable in an unusual way. An empty dump
        // restores perfectly and contains nothing, which is the single most
        // dangerous shape a "successful" backup can have.
        throw new NexaError({
          kind: 'INTERNAL',
          code: PLATFORM_ERROR_CODES.BACKUP_VERIFICATION_FAILED,
          message: 'The dump is empty. A zero-byte archive restores cleanly and holds nothing.',
        });
      }
      lap('CHECKSUM');

      const manifest: BackupManifest = {
        manifestVersion: 1,
        backupId: id,
        installationId: this.deps.installationId(),
        // The moment the DUMP began, not the moment the archive finished: a
        // restore is being asked what state of the world this is.
        createdAt: startedAt.toISOString(),
        databaseName: dump.databaseName,
        postgresVersion: await this.deps.tools.serverVersion(),
        pgDumpVersion: dump.pgDumpVersion,
        dumpFormat: 'custom',
        dumpBytes: digest.bytes,
        checksumAlgorithm: 'sha256',
        checksum: digest.checksum,
        // Every table's schema is in the dump; the DATA left out is exactly what the
        // dump says it left out, each entry with its reason (`backup-exclusions.ts`).
        // Nothing is left out by prefix or because it looks transient.
        exclusions: (dump.exclusions ?? []).map((entry) => ({
          object: entry.object,
          reason: entry.reason,
        })),
      };

      // ---- ENCRYPT ---------------------------------------------------------
      stage = 'ENCRYPT';
      await this.deps.runs.progress({
        id,
        stage,
        leaseOwner: this.deps.leaseOwner,
        now: this.deps.clock.now(),
      });
      const sealed = await this.deps.archiver.seal({
        dumpPath: workspace.dumpPath,
        archivePath: workspace.archivePath,
        ...(workspace.sevenZipPath === undefined ? {} : { sevenZipPath: workspace.sevenZipPath }),
        manifest,
        ...(sealPassword === undefined ? {} : { password: sealPassword }),
      });
      archiveBytes = BigInt(sealed.archiveBytes);
      archiveFormat = sealed.format ?? 'NXB';
      archiveSealId = sealed.passwordId ?? null;
      const archivePath = sealed.archivePath ?? workspace.archivePath;
      // The archive is sealed and subsequent steps only read it. Drop the original
      // dump before hashing the archive so the full part scan can reuse that cache.
      // Cleanup failures still surface with the rest of the leftovers at CLEANUP.
      const sealedLeft = await workspace.discardPlaintext();
      // The parts: ranges of THIS file, each with its own SHA-256, planned before the
      // verification so that a failure to read the archive fails the run, not the delivery.
      const parts = await this.deps.parts.plan({
        archivePath,
        filename: archiveFilename(id, startedAt, archiveFormat),
      });
      partCount = parts.length;
      lap('ENCRYPT');

      // ---- VERIFY_RESTORE --------------------------------------------------
      //
      // Through the real restore path, from the ENCRYPTED archive. Verifying
      // the plaintext dump we still have on disk would prove pg_dump works and
      // nothing about whether the artifact we are about to deliver can be
      // turned back into a database.
      stage = 'VERIFY_RESTORE';
      await this.deps.runs.progress({
        id,
        stage,
        leaseOwner: this.deps.leaseOwner,
        now: this.deps.clock.now(),
      });
      const verified = await this.verify(
        workspace,
        archivePath,
        checksum,
        digest.bytes,
        sealPassword,
      );
      verifiedAt = this.deps.clock.now();
      lap('VERIFY_RESTORE');
      this.deps.logger.info(
        { backupId: id, tables: verified.tableCount },
        'backup archive restored into a scratch database and checked',
      );

      // The plaintext dump has done its work: it has been checksummed,
      // encrypted, and proven restorable through the encrypted path. It is the
      // one artifact here that is the database with the encryption taken off,
      // so it goes now rather than at the end.
      const plaintextLeft = await workspace.discardPlaintext();

      // ---- DELIVER ---------------------------------------------------------
      stage = 'DELIVER';
      await this.deps.runs.progress({
        id,
        stage,
        leaseOwner: this.deps.leaseOwner,
        now: this.deps.clock.now(),
      });
      // Every part is on the row, NOT_ATTEMPTED, before anything is sent: a process that
      // dies mid-delivery leaves each part's truth behind, never a plan nobody can read.
      await this.deps.runs.recordParts({ id, leaseOwner: this.deps.leaseOwner, parts });
      const delivered: DeliveryResult =
        options.deliver === false
          ? {
              state: 'NOT_ATTEMPTED',
              detail: BACKUP_LOCAL_ONLY_DETAIL[options.localOnly ?? 'REQUESTED'],
              reason: LOCAL_ONLY_REASON[options.localOnly ?? 'REQUESTED'],
              attemptedAt: null,
              delivered: 0,
              summaryState: null,
            }
          : await this.deliver({
              id,
              manifest,
              archivePath,
              archiveBytes: sealed.archiveBytes,
              format: archiveFormat,
              parts,
              tableCount: verified.tableCount,
              ...(options.title === undefined ? {} : { title: options.title }),
            });
      deliveryState = delivered.state;
      deliveryDetail = delivered.detail;
      deliveryReason = delivered.reason;
      deliveryAttemptedAt = delivered.attemptedAt;
      summaryDeliveryState = delivered.summaryState;
      // Phase 6A D0: the off-site copy, after Telegram and inside the DELIVER stage. A run
      // asked not to leave the host (`deliver: false`) sends nothing off-site either.
      if (!quiet) {
        await this.copyOffsite({
          id,
          archivePath,
          parts,
          manifest,
          archiveFormat,
          archiveBytes: sealed.archiveBytes,
        });
      }
      lap('DELIVER');

      // ---- CLEANUP ---------------------------------------------------------
      stage = 'CLEANUP';
      // The second removal is the one whose answer counts: it retries whatever the first
      // (`sealedLeft`) could not remove.
      if (sealedLeft.length > 0) {
        this.deps.logger.warn({ backupId: id, sealedLeft }, 'plaintext survived the first removal');
      }
      const leftovers = [...plaintextLeft, ...this.deps.tools.leaked];
      const cleanupOk = leftovers.length === 0;
      if (!cleanupOk) {
        this.deps.logger.error(
          { backupId: id, leftovers },
          'backup cleanup did not complete; artifacts remain on this host',
        );
      }

      // A success CLOSES an open failure. Recorded before the row is finished so
      // that a crash between the two leaves the condition open rather than
      // resolved — an operator chasing a backup that is fine costs an hour, and
      // one who believes a broken backup recovered costs a database.
      await this.report(
        {
          code: 'backup.run_ok',
          severity: 'INFO',
          message: `بکاپ ${id} کامل شد و با یک بازیابی واقعی تأیید شد.`,
          context: { backupId: id, trigger, delivery: deliveryState },
          recoversCode: 'backup.run_failed',
          recoversDedupeKey: BACKUP_CONDITION_KEY,
        },
        quiet,
      );
      // A run asked NOT to deliver says nothing about delivery (M2): it neither opens nor
      // closes the delivery condition — "not attempted" here is not "not configured".
      if (!quiet) await this.reportDelivery(id, deliveryState, delivered.delivered, parts.length);
      if (!cleanupOk) await this.reportCleanup(id, 'SUCCEEDED', leftovers.length, quiet);

      // Inside the `try`, so a rejection here is caught below and re-finished as
      // FAILED with a condition — the row does not stay RUNNING holding the
      // installation's lease. Worth stating because the review of this branch
      // suspected otherwise, and because the pool-error listener added here changes
      // what a connection death at this point looks like: the process used to die
      // and an orchestrator made that visible, and now it survives, so the recorded
      // failure is the only thing that will say anything.
      lap('CLEANUP');
      await this.deps.runs.finish({
        id,
        leaseOwner: this.deps.leaseOwner,
        state: 'SUCCEEDED',
        stage: 'CLEANUP',
        phaseDurationsMs,
        now: this.deps.clock.now(),
        dumpBytes,
        archiveBytes,
        checksum,
        verifiedAt,
        deliveryState,
        deliveryAttemptedAt,
        deliveryDetail,
        deliveryReason,
        cleanupOk,
        cleanupDetail: cleanupOk ? null : leftovers.join(', '),
        archiveFormat,
        partCount,
        archiveSealId,
        summaryDeliveryState,
      });
      succeeded = true;
      await this.pruneAfterSuccess(id, trigger);
    } catch (error) {
      const failureCode = error instanceof NexaError ? error.code : 'backup.failed';
      const failureMessage = error instanceof Error ? error.message : String(error);
      this.deps.logger.error({ backupId: id, stage, failureCode }, 'backup run failed');

      // The operator has to hear about this, and a log line is not hearing.
      // Deduped on one installation-wide key so a nightly failure is ONE open
      // condition with a rising occurrence count rather than a new alert every
      // night — which is the legacy log group's defect, and the reason the
      // recorder has a dedupe key at all.
      /*
       * The MESSAGE is author-controlled; the uncontrolled string goes in `context`.
       *
       * This used to interpolate `failureMessage` — an arbitrary `error.message` —
       * and `message` is the field `operational-event-projector.ts` queues for the
       * Telegram report group. `docs/hardening-audit.md` § K and
       * `docs/open-questions.md` both record that `message` reaches Telegram and is
       * never redacted, and that this is safe "by author discipline". A message
       * built from a caught exception is the first recorder on this branch that is
       * not author-controlled, which weakens the premise those documents rest on.
       *
       * Nothing reachable today leaks a secret through it — `pg-tools.ts` keeps
       * stderr, paths and exit codes in `details` and its own messages are fixed
       * strings — so this is not a disclosure being fixed. It is a channel being
       * kept closed while it still is one. The stage and the failure CODE are both
       * closed vocabularies and stay in the message, because they are what makes
       * the alert actionable; `context` is redacted and is not projected.
       */
      await this.report(
        error instanceof NexaError && error.code === PLATFORM_ERROR_CODES.BACKUP_DISK_INSUFFICIENT
          ? // ONE message, in Persian, on the disk condition housekeeping also owns
            // (`backup.disk`): the same fact must not open two conditions.
            {
              code: 'backup.disk_threshold_exceeded',
              severity: 'WARN',
              message: `${failureMessage}؛ بکاپ شروع نشد.`,
              context: { backupId: id, trigger, ...error.details },
              dedupeKey: DISK_CONDITION_KEY,
            }
          : {
              code: 'backup.run_failed',
              severity: 'ERROR',
              message: `بکاپ ${id} در مرحلهٔ ${stage} ناموفق بود (${failureCode}).${dumpLockNote(error)}`,
              context: { backupId: id, trigger, stage, failureCode, failureMessage },
              dedupeKey: BACKUP_CONDITION_KEY,
            },
        quiet,
      );

      // Everything goes, archive included. An archive from a run that failed
      // before verification is unproven, and an unproven archive on disk is
      // the thing that stops somebody looking for a real one.
      //
      // EXCEPT an archive that verified (Round 8, B4): a failure after VERIFY_RESTORE —
      // at DELIVER, or `finish` itself throwing — leaves a PROVEN archive, possibly one
      // Telegram holds parts of, and possibly the newest good one: a `finish(SUCCEEDED)`
      // whose answer was lost after it committed reaches this `catch` with a SUCCEEDED row.
      // Only its plaintext goes; retention decides the archive like any other.
      // `workspace` is null when the failure was the workspace itself. The
      // subprocess leak list is still read: a dump cannot have run without a
      // workspace, but reading it unconditionally means this line does not become
      // wrong the day something before the workspace spawns one.
      const leftovers = [
        ...(workspace === null ? [] : await discardFailed(workspace, verifiedAt)),
        ...this.deps.tools.leaked,
      ];
      discarded = true;
      if (leftovers.length > 0) await this.reportCleanup(id, 'FAILED', leftovers.length, quiet);
      // The stage that failed is timed up to the failure; stages after it are absent.
      lap(stage, false);
      await this.deps.runs.finish({
        id,
        leaseOwner: this.deps.leaseOwner,
        state: 'FAILED',
        stage,
        phaseDurationsMs,
        now: this.deps.clock.now(),
        dumpBytes,
        archiveBytes,
        checksum,
        verifiedAt,
        deliveryState,
        deliveryAttemptedAt,
        deliveryDetail,
        deliveryReason,
        failureCode,
        failureMessage,
        cleanupOk: leftovers.length === 0,
        cleanupDetail: leftovers.length === 0 ? null : leftovers.join(', '),
        archiveFormat,
        partCount,
        archiveSealId,
        summaryDeliveryState,
      });
    } finally {
      heartbeat.stop();
      this.leaseRunId = null;
      this.leaseRefreshedAt = null;
      this.activeWorkspace = null;
      if (!succeeded && !discarded && workspace !== null) {
        const left = await discardFailed(workspace, verifiedAt).catch((reason: unknown) => [
          String(reason),
        ]);
        if (left.length > 0) {
          this.deps.logger.error(
            { backupId: id, left },
            'a failed backup run could not remove its workspace',
          );
        }
      }
    }

    const run = await this.deps.runs.byId(id);
    if (run === null) {
      throw new NexaError({
        kind: 'INTERNAL',
        code: PLATFORM_ERROR_CODES.BACKUP_RUN_MISSING,
        message: 'A backup run finished and its row could not be read back.',
      });
    }
    return { kind: 'COMPLETED', run };
  }

  /**
   * Decrypts the archive through the real restore path and restores it.
   *
   * Three separate things have to hold, and each catches a different failure:
   *
   *   - the archive authenticates and decrypts (a wrong key, a modified byte,
   *     a truncated file);
   *   - the decrypted bytes checksum to what the manifest says (any corruption
   *     the AEAD tag could not have covered — a bug on our side of it, and the
   *     property that stays checkable years from now);
   *   - PostgreSQL restores it into an empty database and something arrives (a
   *     dump that is well-formed and useless).
   */
  private async verify(
    workspace: BackupWorkspace,
    archivePath: string,
    expectedChecksum: string,
    expectedBytes: number,
    /** A server-move member: opened with exactly the password it was sealed with. */
    sealPassword?: string,
  ): Promise<{ tableCount: number }> {
    // The archive that was sealed — `.nxb` or `.7z` — opened by the same `open` a restore
    // uses, which picks the container by the file's own magic bytes.
    const opened = await this.deps.archiver.open({
      archivePath,
      dumpPath: workspace.verifyDumpPath,
      ...(sealPassword === undefined ? {} : { passwords: [sealPassword] }),
    });

    if (opened.dumpChecksum !== expectedChecksum || opened.dumpBytes !== expectedBytes) {
      throw new NexaError({
        kind: 'INTERNAL',
        code: PLATFORM_ERROR_CODES.BACKUP_CHECKSUM_MISMATCH,
        message:
          'The archive decrypted, and the bytes that came out are not the bytes that went in.',
        details: {
          expectedBytes,
          actualBytes: opened.dumpBytes,
        },
      });
    }
    if (opened.manifest.checksum !== expectedChecksum) {
      throw new NexaError({
        kind: 'INTERNAL',
        code: PLATFORM_ERROR_CODES.BACKUP_CHECKSUM_MISMATCH,
        message: 'The manifest inside the archive does not describe the dump beside it.',
      });
    }

    const outcome = await this.deps.tools.verifyRestore(workspace.verifyDumpPath);
    if (!outcome.ok && outcome.oomKilled === true) {
      throw new NexaError({
        kind: 'INTERNAL',
        code: PLATFORM_ERROR_CODES.BACKUP_TOOL_OOM_KILLED,
        message:
          'pg_restore was killed by the system while verifying, which means it ran out of memory.',
        details: { detail: outcome.detail },
      });
    }
    if (!outcome.ok) {
      throw new NexaError({
        kind: 'INTERNAL',
        code: PLATFORM_ERROR_CODES.BACKUP_VERIFICATION_FAILED,
        message: 'pg_restore could not restore this archive into an empty database.',
        details: { detail: outcome.detail },
      });
    }
    if (outcome.tableCount === 0) {
      throw new NexaError({
        kind: 'INTERNAL',
        code: PLATFORM_ERROR_CODES.BACKUP_VERIFICATION_FAILED,
        message:
          'The restore succeeded and produced no tables. An empty dump restores perfectly; ' +
          'that is the failure this check exists for.',
      });
    }
    return { tableCount: outcome.tableCount };
  }

  /**
   * Delivers the archive PART BY PART, and records what we actually learned (E4).
   *
   * Each part is its own `sendDocument` with its own outcome, recorded on its own row the
   * moment it is known. A part whose answer was lost (`OUTCOME_UNKNOWN`) or that never
   * connected is sent again, a bounded number of times with a pause between (NEXA-BACKUP-
   * DELIVERY, `backup-part-delivery.ts`): Telegram gives a bot no way to check whether the
   * first copy landed, and the owner's rule is that a part sent twice is acceptable and a
   * part lost is not. A part that still did not arrive STOPS the delivery: the parts after
   * it stay `NOT_ATTEMPTED`. Only when every part arrived is the one summary message sent
   * (a single part's caption already is the summary).
   *
   * The run's delivery state is the aggregate: `SUCCEEDED` only when every part was; else
   * `OUTCOME_UNKNOWN` if the stopping part's outcome is unknown, else `FAILED_DEFINITIVE`.
   */
  private async deliver(input: {
    id: string;
    manifest: BackupManifest;
    archivePath: string;
    archiveBytes: number;
    format: BackupArchiveFormat;
    parts: readonly BackupArchivePart[];
    tableCount: number;
    title?: string;
  }): Promise<DeliveryResult> {
    /*
     * WHERE, decided now, once, for this run (spec §13.1): the operations group's backups
     * topic, else the environment's dedicated chat, else nowhere. See
     * `RoutedBackupDelivery` for the precedence. Every part goes to the same place.
     *
     * Nothing in delivery may fail the RUN. The archive is verified and on disk by now, so
     * a destination that cannot be resolved is recorded as a delivery that did not happen,
     * never as a backup that did not happen. Resolution sends nothing, so a throw here is
     * definitive.
     */
    let resolution: BackupDeliveryResolution;
    try {
      resolution = await this.resolveDelivery();
    } catch (error) {
      return {
        state: 'FAILED_DEFINITIVE',
        detail: `The backup destination could not be resolved: ${messageOf(error)}`,
        reason: 'DESTINATION_UNAVAILABLE',
        attemptedAt: this.deps.clock.now(),
        delivered: 0,
        summaryState: null,
      };
    }
    if (resolution.kind === 'NONE') {
      return {
        state: 'NOT_ATTEMPTED',
        detail: 'No backup destination is configured.',
        reason: 'NO_DESTINATION',
        attemptedAt: null,
        delivered: 0,
        summaryState: null,
      };
    }
    const attemptedAt = this.deps.clock.now();
    if (resolution.kind === 'UNAVAILABLE') {
      return {
        state: 'FAILED_DEFINITIVE',
        detail: resolution.detail,
        reason: 'DESTINATION_UNAVAILABLE',
        attemptedAt,
        delivered: 0,
        summaryState: null,
      };
    }

    const { channel } = resolution;
    const created = new Date(input.manifest.createdAt);
    const takenAt = this.deps.formatTakenAt?.(created) ?? created.toISOString();
    const sevenZip = input.format === 'SEVEN_ZIP';
    const count = input.parts.length;
    // NEXA-BACKUP-DELIVERY: in order, each part until it arrives or the rule says stop — an
    // unanswered part is sent again a bounded number of times (`backup-part-delivery.ts`).
    const pass = await deliverPartsInOrder(
      {
        backupId: input.id,
        channel,
        archivePath: input.archivePath,
        whole: count === 1,
        parts: input.parts.map((part) => ({ ...part, attemptsSoFar: 0 })),
        caption: async (part, resend) => {
          const planned = input.parts.find((one) => one.partNumber === part.partNumber);
          const technical = backupPartCaption({
            id: input.id,
            takenAt,
            partNumber: part.partNumber,
            partCount: count,
            filename: part.filename,
            bytes: part.end - part.start,
            sha256: planned?.sha256 ?? '',
            sevenZip,
            totalBytes: input.archiveBytes,
            dumpChecksum: input.manifest.checksum,
            restoreCommand: this.deps.restoreCommand,
            tableCount: input.tableCount,
            postgresVersion: input.manifest.postgresVersion,
            resend,
            ...(input.title === undefined ? {} : { title: input.title }),
          });
          return count === 1 && input.title === undefined && !resend
            ? this.withRenderedHead(technical, input, part.filename)
            : technical;
        },
        record: (outcome) =>
          this.deps.runs.recordPartOutcome({
            id: input.id,
            leaseOwner: this.deps.leaseOwner,
            partNumber: outcome.partNumber,
            state: outcome.state,
            attemptedAt: outcome.attemptedAt,
            messageId: outcome.messageId,
            detail: outcome.detail,
            reason: outcome.reason,
            attempts: outcome.attempts,
          }),
      },
      { clock: this.deps.clock, sleep: this.deps.sleep ?? realSleep, logger: this.deps.logger },
    );
    const delivered = pass.delivered;

    if (pass.stopped !== null) {
      const stopped = pass.stopped;
      return {
        state: stopped.state === 'OUTCOME_UNKNOWN' ? 'OUTCOME_UNKNOWN' : 'FAILED_DEFINITIVE',
        detail:
          `${String(delivered)} of ${String(count)} part(s) delivered; part ${String(stopped.partNumber)}: ` +
          (stopped.detail ?? stopped.state),
        reason: stopped.reason ?? 'TRANSPORT_ERROR',
        attemptedAt,
        delivered,
        summaryState: null,
      };
    }

    const summary = await this.sendSummary(channel, {
      id: input.id,
      takenAt,
      totalBytes: input.archiveBytes,
      parts: input.parts,
      sevenZip,
      dumpChecksum: input.manifest.checksum,
      ...(input.title === undefined ? {} : { title: input.title }),
    });
    return { ...summary, reason: null, attemptedAt, delivered };
  }

  /**
   * The ONE summary message once every part of a split archive arrived (E4); nothing for a
   * single part, whose caption already is the summary. The parts are there and each carries
   * its own digest, so a missing summary is a note on the row, not a failed copy. Shared
   * with the re-delivery (`BackupRedelivery`).
   */
  async sendSummary(
    channel: Pick<BackupDeliveryChannel, 'sendMessage'>,
    input: {
      readonly id: string;
      readonly takenAt: string;
      readonly totalBytes: number;
      readonly parts: readonly { readonly filename: string; readonly sha256: string }[];
      readonly sevenZip: boolean;
      readonly dumpChecksum: string;
      readonly title?: string;
    },
  ): Promise<{
    readonly state: 'SUCCEEDED';
    readonly detail: string | null;
    readonly summaryState: BackupDeliveryState | null;
  }> {
    const count = input.parts.length;
    if (count <= 1) return { state: 'SUCCEEDED', detail: null, summaryState: null };
    let summary: DeliveryAttempt;
    try {
      summary = await channel.sendMessage(
        backupSummaryMessage({
          id: input.id,
          takenAt: input.takenAt,
          totalBytes: input.totalBytes,
          parts: input.parts,
          sevenZip: input.sevenZip,
          dumpChecksum: input.dumpChecksum,
          restoreInstruction: BACKUP_SEVEN_ZIP_RESTORE_INSTRUCTION,
          restoreCommand: this.deps.restoreCommand,
          ...(input.title === undefined ? {} : { title: input.title }),
        }),
      );
    } catch (error) {
      summary = { state: 'OUTCOME_UNKNOWN', detail: messageOf(error) };
    }
    return {
      state: 'SUCCEEDED',
      detail:
        summary.state === 'SUCCEEDED'
          ? `All ${String(count)} parts delivered.`
          : `All ${String(count)} parts delivered; the summary message: ${summary.state}.`,
      summaryState: summary.state,
    };
  }

  /**
   * The one-file caption with the operator's Persian head (L31) in place of the built-in one,
   * the technical block kept beneath it. The head's time is the COMPLETION time and its «next
   * backup» is the scheduler's own rule, the run's start plus the interval (Codex review of
   * #301) — never the manifest's dump time presented as when the backup was made.
   */
  private async withRenderedHead(
    technical: string,
    input: { id: string; manifest: BackupManifest; archiveBytes: number },
    fileName: string,
  ): Promise<string> {
    if (this.deps.renderCaption === undefined) return technical;
    let head: string | null;
    try {
      head = await this.deps.renderCaption({
        at: this.deps.clock.now(),
        startedAt: new Date(input.manifest.createdAt),
        fileName,
        archiveBytes: input.archiveBytes,
        checksum: input.manifest.checksum,
      });
    } catch {
      // The caption is a courtesy: the built-in one stands and the archive is delivered.
      return technical;
    }
    if (head === null || head.trim() === '') return technical;
    const split = technical.indexOf('\n\n');
    const tail = split === -1 ? '' : technical.slice(split + 2);
    const caption = tail === '' ? head.trim() : `${head.trim()}\n\n${tail}`;
    return caption.length > BACKUP_CAPTION_MAX_CHARS ? technical : caption;
  }

  /** Where the next archive would go, for the status card. A read; no Telegram call. */
  async deliveryDestination(): Promise<BackupDeliveryDestination> {
    const { delivery } = this.deps;
    if (isBackupDeliveryRouter(delivery)) return delivery.describe();
    return delivery.configured ? 'DEDICATED_CHAT' : 'NONE';
  }

  /** A fixed channel is a degenerate router: itself, or nothing. Shared with the re-delivery. */
  async resolveDelivery(): Promise<BackupDeliveryResolution> {
    const { delivery } = this.deps;
    if (isBackupDeliveryRouter(delivery)) return delivery.resolve();
    return delivery.configured
      ? { kind: 'READY', destination: 'DEDICATED_CHAT', channel: delivery }
      : { kind: 'NONE' };
  }

  /**
   * The off-host copy's own condition (E5).
   *
   * A run whose archive was verified and did not leave the host is a SUCCEEDED
   * run — `backup.run_ok` is right about the backup — and, until this, nothing
   * said that the copy an operator relies on for a dead server was not made.
   * `OUTCOME_UNKNOWN` opens it too: nothing resends, so an unknown is a copy
   * nobody can vouch for until somebody looks.
   *
   * Closed by a run that delivered, or that had no destination to deliver to —
   * the latter is a configuration the status card already shows, not a failure.
   */
  async reportDelivery(
    id: string,
    state: BackupDeliveryState,
    delivered: number,
    partCount: number,
  ): Promise<void> {
    if ((state === 'FAILED_DEFINITIVE' || state === 'OUTCOME_UNKNOWN') && delivered > 0) {
      /*
       * PARTIAL (E4): some parts are in the group and some are not, so the copy that left
       * the host cannot be restored from. Its own condition, routed to the ERRORS topic,
       * stated in numbers — never "delivered". The local copy is kept: the local-copy
       * retention removes only runs whose every part carries a message id.
       */
      await this.report({
        code: 'backup.delivery_partial',
        severity: 'WARN',
        message:
          `بکاپ ${id} فقط بخشی از فایل‌ها را به تلگرام رساند: ` +
          `${toPersianDigits(String(delivered))} از ${toPersianDigits(String(partCount))} بخش ` +
          `(وضعیت ${state}). بخش‌های داخل گروه به‌تنهایی قابل بازیابی نیستند؛ ` +
          'آرشیو روی سرور نگه داشته شد.',
        context: { backupId: id, delivery: state, delivered, partCount },
        dedupeKey: PARTIAL_CONDITION_KEY,
      });
      return;
    }
    if (state === 'SUCCEEDED' && (await this.isOpen('backup.delivery_partial'))) {
      await this.report({
        code: 'backup.delivery_partial_ok',
        severity: 'INFO',
        message: `بکاپ ${id} کامل به تلگرام رسید (${toPersianDigits(String(partCount))} بخش).`,
        context: { backupId: id, partCount },
        recoversCode: 'backup.delivery_partial',
        recoversDedupeKey: PARTIAL_CONDITION_KEY,
      });
    }
    if (state === 'FAILED_DEFINITIVE' || state === 'OUTCOME_UNKNOWN') {
      await this.report({
        code: 'backup.delivery_failed',
        severity: 'WARN',
        message:
          `بکاپ ${id} تأیید شد اما آرشیو آن از سرور خارج نشد (وضعیت ${state}). ` +
          'آرشیو روی سرور نگه داشته شد.',
        context: { backupId: id, delivery: state },
        dedupeKey: DELIVERY_CONDITION_KEY,
      });
      return;
    }
    if (await this.isOpen('backup.delivery_failed')) {
      await this.report({
        code: 'backup.delivery_ok',
        severity: 'INFO',
        message: `ارسال بکاپ ${id} ${state === 'SUCCEEDED' ? 'انجام شد' : 'تنظیم نشده است'}.`,
        context: { backupId: id, delivery: state },
        recoversCode: 'backup.delivery_failed',
        recoversDedupeKey: DELIVERY_CONDITION_KEY,
      });
    }
  }

  /**
   * Phase 6A D0: the verified archive's off-site copy. Never throws and never fails the run;
   * never removes the local archive. A failure opens the installation's one
   * `backup.offsite_failed` condition (WARN, the owner's BACKUPS topic); the next run whose
   * copy lands closes it. The message names counts and the provider's status, never a key,
   * an endpoint or a credential.
   */
  private async copyOffsite(input: {
    readonly id: string;
    readonly archivePath: string;
    readonly parts: readonly BackupArchivePart[];
    readonly manifest: BackupManifest;
    readonly archiveFormat: BackupArchiveFormat;
    readonly archiveBytes: number;
  }): Promise<void> {
    const uploader = this.deps.offsite;
    if (uploader === undefined || !uploader.configured) return;
    const { id, parts } = input;
    let outcome: OffsiteUploadOutcome;
    try {
      outcome = await uploader.upload({
        backupId: id,
        archivePath: input.archivePath,
        parts,
        index: {
          backupId: id,
          createdAt: input.manifest.createdAt,
          archiveFormat: input.archiveFormat,
          archiveBytes: input.archiveBytes,
          dumpChecksumAlgorithm: input.manifest.checksumAlgorithm,
          dumpChecksum: input.manifest.checksum,
          parts: parts.map((part) => ({
            partNumber: part.partNumber,
            filename: part.filename,
            bytes: part.bytes,
            sha256: part.sha256,
          })),
        },
        now: this.deps.clock.now(),
      });
    } catch (error) {
      outcome = {
        kind: 'FAILED',
        uploaded: 0,
        expected: parts.length + 1,
        detail: messageOf(error),
      };
    }
    if (outcome.kind === 'NOT_CONFIGURED') return;
    if (outcome.kind === 'FAILED') {
      this.deps.logger.warn(
        {
          backupId: id,
          uploaded: outcome.uploaded,
          expected: outcome.expected,
          detail: outcome.detail,
        },
        'the off-site copy of a verified backup did not complete; the local archive is kept',
      );
      await this.report({
        code: BACKUP_OFFSITE_FAILED_CODE,
        severity: 'WARN',
        message:
          `نسخهٔ بیرون از سرور بکاپ ${id} کامل بارگذاری نشد ` +
          `(${toPersianDigits(String(outcome.uploaded))} از ${toPersianDigits(String(outcome.expected))} شیء). ` +
          'آرشیو روی سرور نگه داشته شد.',
        context: {
          backupId: id,
          uploaded: outcome.uploaded,
          expected: outcome.expected,
          reason: outcome.detail,
        },
        dedupeKey: OFFSITE_CONDITION_KEY,
      });
      return;
    }
    this.deps.logger.info(
      {
        backupId: id,
        objects: outcome.objects,
        bytes: outcome.bytes,
        lockedUntil: outcome.lockedUntil?.toISOString() ?? null,
      },
      'the verified backup was copied off-site',
    );
    if (await this.isOpen(BACKUP_OFFSITE_FAILED_CODE)) {
      await this.report({
        code: BACKUP_OFFSITE_OK_CODE,
        severity: 'INFO',
        message: `نسخهٔ بیرون از سرور بکاپ ${id} کامل بارگذاری شد.`,
        context: { backupId: id, objects: outcome.objects },
        recoversCode: BACKUP_OFFSITE_FAILED_CODE,
        recoversDedupeKey: OFFSITE_CONDITION_KEY,
      });
    }
  }

  /**
   * A run left plaintext or a scratch database behind (E5).
   *
   * Until this, a log line and a column. The message carries a COUNT, never the
   * paths: `message` is projected to the Telegram report group, and the paths
   * name plaintext database dumps on this host. Closed by the debris sweep once
   * the host is clean, not by the next run — a later run that cleaned up after
   * itself says nothing about the files this one left.
   */
  private async reportCleanup(
    id: string,
    state: 'SUCCEEDED' | 'FAILED',
    left: number,
    quiet = false,
  ): Promise<void> {
    await this.report(
      {
        code: 'backup.cleanup_failed',
        severity: 'ERROR',
        message: `بکاپ ${id} (${state}) پس از پاک‌سازی ${toPersianDigits(String(left))} فایل روی این سرور باقی گذاشت.`,
        context: { backupId: id, state, leftovers: left },
        dedupeKey: CLEANUP_CONDITION_KEY,
      },
      quiet,
    );
  }

  /**
   * Round 8 B2: retention runs the moment a backup has landed, not only on the housekeeping
   * tick, so the volume never holds more than the policy keeps plus the run in flight. The
   * run is already recorded SUCCEEDED, so the newest verified archive is this one and the
   * repository's query protects it; a failure here is logged and nothing else.
   */
  private async pruneAfterSuccess(id: string, trigger: BackupTrigger): Promise<void> {
    if (this.deps.afterSuccess === undefined) return;
    try {
      await this.deps.afterSuccess({ id, trigger });
    } catch (error) {
      this.deps.logger.error(
        { backupId: id, err: error instanceof Error ? error.message : String(error) },
        'archive retention after a successful backup failed',
      );
    }
  }

  /**
   * The orphan sweep, inside the run (Round 8, B1). Never fails the run: a sweep that cannot
   * read the root is logged, and what it could not remove opens the cleanup condition under
   * its one installation key, like any other plaintext left on this host.
   */
  private async sweepOrphans(id: string, quiet: boolean): Promise<void> {
    if (this.deps.orphanSweep === undefined) return;
    try {
      const swept = await this.deps.orphanSweep.sweep({ exceptId: id });
      if (swept.survived.length > 0) {
        await this.report(
          {
            code: 'backup.cleanup_failed',
            severity: 'ERROR',
            message: `${toPersianDigits(String(swept.survived.length))} فایل که اجراهای متوقف‌شدهٔ بکاپ روی این سرور باقی گذاشته بودند پاک نشد.`,
            context: { backupId: id, survived: swept.survived.length },
            dedupeKey: CLEANUP_CONDITION_KEY,
          },
          quiet,
        );
      }
    } catch (error) {
      this.deps.logger.error(
        { backupId: id, reason: error instanceof Error ? error.message : String(error) },
        'the sweep of killed backup runs failed; this run continues',
      );
    }
  }

  /**
   * Round 8 B3. Refuses the run, with the owner's Persian reason, when the volume cannot hold
   * it. A dump started on a nearly full disk dies about 30 seconds in and leaves gigabytes
   * behind, which is how every later backup failed too. Unknown space is not a refusal.
   */
  private async assertDiskRoom(): Promise<void> {
    const state = await this.deps.diskPreflight?.();
    if (state === null || state === undefined || state.freeBytes >= state.requiredBytes) return;
    throw new NexaError({
      kind: 'INTERNAL',
      code: PLATFORM_ERROR_CODES.BACKUP_DISK_INSUFFICIENT,
      message: diskInsufficientReason(state.freeBytes, state.requiredBytes),
      details: { freeBytes: state.freeBytes, requiredBytes: state.requiredBytes },
    });
  }

  /**
   * Runs a step that decrypts the stored backup password, turning "it does not decrypt" into
   * `backup.password_unreadable` with the owner's reason. The cause is not attached: the
   * cipher's error says nothing the code does not, and nothing about a secret belongs in the
   * run's row.
   */
  private async passwordReadable<T>(step: () => Promise<T> | undefined): Promise<T | undefined> {
    try {
      return await step();
    } catch (error) {
      if (!isUnreadableSecretError(error)) throw error;
      throw new NexaError({
        kind: 'CONFIGURATION',
        code: PLATFORM_ERROR_CODES.BACKUP_PASSWORD_UNREADABLE,
        message: BACKUP_PASSWORD_UNREADABLE_REASON,
      });
    }
  }

  private async isOpen(code: string): Promise<boolean> {
    if (this.deps.conditionOpen === undefined) return false;
    try {
      return await this.deps.conditionOpen(code);
    } catch (error) {
      this.deps.logger.warn(
        { code, reason: error instanceof Error ? error.message : String(error) },
        'could not read whether a backup condition is open; leaving it as it is',
      );
      return false;
    }
  }

  /**
   * Records a backup condition, if there is anybody to record it for.
   *
   * Never throws into the pipeline. A run that succeeded and could not be
   * announced is still a run that succeeded, and a run that failed must report
   * its real failure rather than a secondary one from the reporting itself —
   * which would replace the message an operator needs with the message about
   * why they did not get it.
   */
  private async report(
    event: {
      code: string;
      severity: 'INFO' | 'WARN' | 'ERROR';
      message: string;
      context: Record<string, unknown>;
      dedupeKey?: string;
      recoversCode?: string;
      recoversDedupeKey?: string;
    },
    quiet = false,
  ): Promise<void> {
    const scope = this.deps.scope();
    if (scope === null) {
      // No tenant provisioned yet. Recording under an invented scope would be
      // worse than not recording: it would address the alert to nobody.
      this.deps.logger.warn(
        { code: event.code },
        'no installation tenant is provisioned, so this backup condition was not recorded',
      );
      return;
    }
    try {
      await (quiet ? this.deps.quietOpsLog : this.deps.opsLog).record(scope, event);
    } catch (error) {
      this.deps.logger.error(
        { code: event.code, reason: error instanceof Error ? error.message : String(error) },
        'failed to record a backup operational event',
      );
    }
  }

  /**
   * Keeps the lease fresh while a long stage runs.
   *
   * Without it a dump that outlasts `BACKUP_LEASE_STALE_AFTER_MS` would have
   * its own lock reclaimed underneath it by the next scheduler tick — which is
   * the failure mode a lease introduces and the heartbeat removes.
   */
  private startHeartbeat(id: string): { stop(): void } {
    const timing = this.deps.heartbeat ?? {};
    const timeoutMs = timing.timeoutMs ?? HEARTBEAT_TIMEOUT_MS;
    const retryMs = timing.retryMs ?? HEARTBEAT_RETRY_MS;
    let consecutiveFailures = 0;
    let inFlight = false;
    let retryTimer: NodeJS.Timeout | null = null;
    let stopped = false;

    // One attempt, bounded by its own short timeout: a database that is slow under heavy disk
    // I/O must neither hang the beat nor — once a few in a row have gone wrong — be taken for
    // a failed run. The statement keeps running if abandoned; its result is ignored.
    const attempt = async (): Promise<void> => {
      if (stopped || inFlight) return;
      inFlight = true;
      let timeout: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          this.deps.runs.heartbeat({
            id,
            leaseOwner: this.deps.leaseOwner,
            now: this.deps.clock.now(),
          }),
          new Promise<never>((_resolve, reject) => {
            timeout = setTimeout(
              () => reject(new Error(`the heartbeat did not answer within ${String(timeoutMs)}ms`)),
              timeoutMs,
            );
            timeout.unref();
          }),
        ]);
        consecutiveFailures = 0;
        if (this.leaseRunId === id) this.leaseRefreshedAt = this.deps.clock.now().getTime();
      } catch (error: unknown) {
        consecutiveFailures += 1;
        if (consecutiveFailures >= HEARTBEAT_MAX_CONSECUTIVE_FAILURES) {
          // Not fatal to the run even now: the work is still progressing, and a lost
          // heartbeat costs the lock, not the dump. Loud, because a run whose lock is
          // reclaimed while it is still writing is worth knowing about.
          this.deps.logger.warn(
            {
              backupId: id,
              consecutiveFailures,
              reason: error instanceof Error ? error.message : String(error),
            },
            'backup lease heartbeat failed',
          );
        } else if (!stopped) {
          // A transient failure is retried soon, not after a whole interval.
          retryTimer = setTimeout(beat, retryMs);
          retryTimer.unref();
        }
      } finally {
        if (timeout !== undefined) clearTimeout(timeout);
        inFlight = false;
      }
    };

    // Guarded: a throw out of `attempt`'s own `catch` (its logger) must not reject a promise
    // nothing awaits — an unhandled rejection exits the process mid-backup.
    const beat = guardedTick('backup-lease-heartbeat', attempt, this.deps.logger);
    const timer = setInterval(beat, timing.intervalMs ?? BACKUP_LEASE_HEARTBEAT_MS);
    timer.unref();
    return {
      stop: () => {
        stopped = true;
        clearInterval(timer);
        if (retryTimer !== null) clearTimeout(retryTimer);
      },
    };
  }
}

/**
 * The dump watchdog's lock, said in the ops message (2026-11-13): which TABLE the dump waited
 * on, and nothing more — a relation name from this database's own catalogue, checked to be a
 * plain (optionally schema-qualified) identifier. The holder's query and application name are
 * in the run's failure text and the event's context, which are redacted and not projected.
 */
function dumpLockNote(error: unknown): string {
  if (!(error instanceof NexaError)) return '';
  if (
    error.code !== PLATFORM_ERROR_CODES.BACKUP_DUMP_TIMEOUT &&
    error.code !== PLATFORM_ERROR_CODES.BACKUP_DUMP_LOCK_TIMEOUT
  ) {
    return '';
  }
  const relation = error.details.lockRelation;
  if (typeof relation !== 'string' || !/^[a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)?$/.test(relation)) {
    return '';
  }
  return ` pg_dump منتظر قفل جدول ${relation} بود.`;
}

/** An error's message and nothing else: never a stack, never a cause chain. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
