import type {
  LegacyBotLinkReport,
  LegacyExactMatchRow,
  LegacyMaterializeOutcome,
  ActorContext,
  LegacyMigrationAdoptReport,
  LegacyMigrationBlocker,
  LegacyMigrationApplyReport,
  LegacyMigrationBackupOutcome,
  LegacyMigrationCodeCount,
  LegacyMigrationDryRunReport,
  LegacyMigrationPanelBinding,
  LegacyMigrationProgress,
  LegacyMigrationVerifyReport,
  LegacyNxpkgErrorCode,
  LegacyNxpkgImportStatus,
  LegacyNxpkgKeyKind,
  TenantContext,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';

/**
 * Mirza `.nxpkg` importer — the ports of the `legacy-migration` module
 * (`docs/legacy-migration/nxpkg-importer.md`).
 *
 * The module owns the lifecycle row, the upload, the sealed key and the `migration` role's
 * loop. It does NOT open a package or import anything itself: verification, the dry run, the
 * apply, the history archive and the post-import backup are the five ports below, each
 * implemented elsewhere and wired in `container.ts`. A port nothing implements yet is wired
 * to an adapter that throws `LegacyMigrationNotWired` — the executor treats that as "not
 * this tick", never as a verdict about the package.
 */

// --- the lifecycle row ----------------------------------------------------------------------

export interface LegacyNxpkgImportRow {
  readonly id: string;
  readonly tenantId: string;
  readonly status: LegacyNxpkgImportStatus;
  readonly errorCode: LegacyNxpkgErrorCode | null;
  readonly fileName: string;
  /** The encrypted package on this installation's disk. Never leaves the server. */
  readonly filePath: string;
  readonly fileSha256: string;
  readonly fileBytes: bigint;
  readonly packageImportId: string | null;
  readonly packageSourceFingerprint: string | null;
  readonly packageSchemaVersion: string | null;
  readonly converterVersion: string | null;
  readonly manifestSummary: unknown;
  /** The sealed key (`legacy_migration.package_key`). NULL once terminal. */
  readonly keyCiphertext: string | null;
  readonly keyKeyId: string | null;
  readonly keyKind: LegacyNxpkgKeyKind | null;
  readonly decisionsFilePath: string | null;
  readonly decisionsSummary: unknown;
  readonly panelBindings: readonly LegacyMigrationPanelBinding[] | null;
  readonly verifyReport: LegacyMigrationVerifyReport | null;
  readonly dryRunReport: LegacyMigrationDryRunReport | null;
  readonly dryRunSha256: string | null;
  readonly approvedDryRunSha256: string | null;
  readonly applyReport: LegacyMigrationApplyReport | null;
  /** The "adopt approved" lane's counts, with ADOPT_DONE (`service-review.md` §4b). */
  readonly adoptReport: LegacyMigrationAdoptReport | null;
  readonly dryRunLegacyRunId: string | null;
  readonly applyLegacyRunId: string | null;
  /** The lane's own ADOPT_APPROVED run, when one was started. */
  readonly adoptLegacyRunId: string | null;
  readonly backupRunId: string | null;
  /** Phase 7: the verified protective backup taken before the import wrote anything. */
  readonly preImportBackupRunId: string | null;
  /** Phase 7: the target acknowledgement the owner's approval carried (production-like). */
  readonly targetAck: string | null;
  readonly progress: LegacyMigrationProgress;
  readonly requestedByAdminId: string;
  readonly approvedByAdminId: string | null;
  readonly approvedAt: Date | null;
  readonly claimedBy: string | null;
  readonly leaseUntil: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly finishedAt: Date | null;
}

/** The columns a transition or a patch may write. `undefined` leaves a column alone. */
export interface LegacyNxpkgImportPatch {
  readonly errorCode?: LegacyNxpkgErrorCode | null;
  readonly packageImportId?: string | null;
  readonly packageSourceFingerprint?: string | null;
  readonly packageSchemaVersion?: string | null;
  readonly converterVersion?: string | null;
  readonly manifestSummary?: unknown;
  readonly keyCiphertext?: string | null;
  readonly keyKeyId?: string | null;
  readonly keyKind?: LegacyNxpkgKeyKind | null;
  readonly decisionsFilePath?: string | null;
  readonly decisionsSummary?: unknown;
  readonly panelBindings?: readonly LegacyMigrationPanelBinding[] | null;
  readonly verifyReport?: LegacyMigrationVerifyReport | null;
  readonly dryRunReport?: LegacyMigrationDryRunReport | null;
  readonly dryRunSha256?: string | null;
  readonly approvedDryRunSha256?: string | null;
  readonly approvedByAdminId?: string | null;
  readonly approvedAt?: Date | null;
  readonly applyReport?: LegacyMigrationApplyReport | null;
  readonly adoptReport?: LegacyMigrationAdoptReport | null;
  readonly dryRunLegacyRunId?: string | null;
  readonly applyLegacyRunId?: string | null;
  readonly adoptLegacyRunId?: string | null;
  readonly backupRunId?: string | null;
  readonly preImportBackupRunId?: string | null;
  readonly targetAck?: string | null;
  readonly progress?: LegacyMigrationProgress;
}

export interface NewLegacyNxpkgImport {
  readonly id: string;
  readonly tenantId: string;
  readonly fileName: string;
  readonly filePath: string;
  readonly fileSha256: string;
  readonly fileBytes: bigint;
  readonly requestedByAdminId: string;
  readonly now: Date;
}

export interface LegacyNxpkgTransition {
  readonly id: string;
  /** Present for an operator's command (the row must belong to this tenant). */
  readonly tenantId?: string;
  readonly from: readonly LegacyNxpkgImportStatus[];
  readonly to: LegacyNxpkgImportStatus;
  readonly now: Date;
  readonly patch?: LegacyNxpkgImportPatch;
  /**
   * The executor's lease guard: the row must still be held by this owner. A process whose
   * lease was released while it worked writes nothing afterwards.
   */
  readonly leaseOwner?: string;
  /** An operator's command: refused while any worker holds the row. */
  readonly unowned?: boolean;
  /** Release the lease with this write (a step ended). Always released on a terminal. */
  readonly releaseLease?: boolean;
  /** The approval's binding: `dry_run_sha256` must still be exactly this. */
  readonly expectDryRunSha256?: string;
}

/**
 * `legacy_nxpkg_imports`. Every state change is `transition` — a conditional UPDATE naming its
 * `from` states, returning whether it matched. There is no `setState`.
 *
 * A transition into a TERMINAL state also, in the same statement, erases the sealed key
 * (`key_ciphertext`, `key_key_id`), releases the lease and stamps `finished_at`; one into a
 * failure state requires `errorCode`, and any other clears it. The CHECK constraints say the
 * same, so a caller that forgets is refused by the database, not trusted.
 */
export interface LegacyNxpkgImportRepository {
  /**
   * Throws a CONFLICT (`legacy_migration.already_active`) when a non-terminal import exists,
   * and (`legacy_compaction.active`) while a compaction of the legacy data is active.
   */
  insert(input: NewLegacyNxpkgImport, tx?: TransactionScope): Promise<LegacyNxpkgImportRow>;
  /** Scoped; `lock` takes the row lock (inside a transaction only). */
  byId(
    tenantId: string,
    id: string,
    options?: { readonly tx?: TransactionScope; readonly lock?: boolean },
  ): Promise<LegacyNxpkgImportRow | null>;
  /** For the executor, which acts for the installation on a row it claimed. */
  byIdUnscoped(id: string): Promise<LegacyNxpkgImportRow | null>;
  /** The tenant's non-terminal import, if any. */
  active(tenantId: string, tx?: TransactionScope): Promise<LegacyNxpkgImportRow | null>;
  /**
   * The "adopt approved" lane (§4b): the tenant's newest import of `sourceFingerprint` that
   * FINISHED its apply (COMPLETED or COMPLETED_WITH_DISCREPANCY, an apply run recorded), or
   * null. The import whose approvals a re-upload of the same package may execute.
   */
  latestCompletedOf(
    tenantId: string,
    sourceFingerprint: string,
    tx?: TransactionScope,
  ): Promise<LegacyNxpkgImportRow | null>;
  /** Newest first, keyset on id (uuid v7). One row more than asked, so the caller sees a next page. */
  page(input: {
    readonly tenantId: string;
    readonly limit: number;
    readonly before: string | null;
  }): Promise<readonly LegacyNxpkgImportRow[]>;
  transition(input: LegacyNxpkgTransition, tx?: TransactionScope): Promise<boolean>;
  /** Writes columns without moving the status; the same guards as `transition`. */
  patch(
    input: Omit<LegacyNxpkgTransition, 'to' | 'releaseLease'>,
    tx?: TransactionScope,
  ): Promise<boolean>;
  /**
   * Takes the lease on one import with work (`LEGACY_MIGRATION_WORK_STATUSES`) whose lease is
   * free, or is this owner's own after a restart. One conditional UPDATE over a
   * `FOR UPDATE SKIP LOCKED` pick, so two replicas never take the same row.
   */
  claim(input: {
    readonly leaseOwner: string;
    readonly now: Date;
    readonly leaseUntil: Date;
  }): Promise<LegacyNxpkgImportRow | null>;
  /** Extends this owner's lease; false when the row is no longer this owner's. */
  heartbeat(input: {
    readonly id: string;
    readonly leaseOwner: string;
    readonly now: Date;
    readonly leaseUntil: Date;
  }): Promise<boolean>;
  /**
   * SFR A2: records the importing role's heap use on this owner's row as
   * `progress.memoryPeak`, only when it is higher than the one already there. One atomic
   * UPDATE on the progress column, never a read-modify-write of the whole progress. Optional:
   * an executor given no heap probe never calls it.
   */
  recordMemoryPeak?(input: {
    readonly id: string;
    readonly leaseOwner: string;
    readonly heapUsedMb: number;
    readonly heapLimitMb: number;
  }): Promise<void>;
  /** Gives this owner's lease back without moving the status. */
  release(input: {
    readonly id: string;
    readonly leaseOwner: string;
    readonly now: Date;
  }): Promise<void>;
  /**
   * Releases every lease that expired before `now`, returning the rows. RELEASED, not
   * failed — unlike `recovery_requests.reclaimStale`: see `LegacyMigrationExecutor`.
   */
  reclaimStale(input: { readonly now: Date }): Promise<readonly LegacyNxpkgImportRow[]>;
  /**
   * Key expiry (L4): erases the sealed key of every UNCLAIMED import in `statuses` whose row
   * has not changed since `idleBefore`, without moving its status. Returns the ids.
   */
  expireIdleKeys(input: {
    readonly now: Date;
    readonly idleBefore: Date;
    readonly statuses: readonly LegacyNxpkgImportStatus[];
  }): Promise<readonly string[]>;
  /**
   * Phase 7 — the installation-wide write freeze: the id of an import (any tenant) that is
   * APPLYING, or null. Read on the caller's transaction when given one (the write gate asks
   * INSIDE the transaction it is about to permit).
   */
  applyingImportId(tx?: unknown): Promise<string | null>;
  /**
   * Phase 7 — mutual exclusion with a disaster recovery: the id of an import (any tenant)
   * that is APPROVED or APPLYING, or null.
   */
  committedImportId(tx?: unknown): Promise<string | null>;
  /**
   * Phase 7 (review H1): closes every NON-TERMINAL import created before `before` (a NEXA
   * restore's cutover) — CANCELLED / `SUPERSEDED_BY_RESTORE`, key erased, lease released — by
   * one conditional UPDATE naming the non-terminal states. Returns the ids.
   */
  supersedeBefore(input: { readonly before: Date; readonly now: Date }): Promise<readonly string[]>;
}

// --- the filesystem ---------------------------------------------------------------------------

/**
 * The lease bookkeeping that must NEVER queue behind the import it guards: the heartbeat and
 * the release. Implemented by the same repository class as `LegacyNxpkgImportRepository`,
 * over its OWN small connection pool (`container.ts`, `leaseDatabase`): in the
 * field (v0.9.3) the heartbeat and the release shared the import's pool, waited behind it for
 * a connection under slow I/O, and failed with it — so a healthy import could lose its lease
 * and a failed one could not give it back.
 */
export type LegacyMigrationLeasePort = Pick<
  LegacyNxpkgImportRepository,
  'heartbeat' | 'release' | 'recordMemoryPeak'
>;

/**
 * Whether a step's error is a TRANSIENT infrastructure failure — a database connection that
 * could not be had or was lost — rather than anything the import itself did. Such a step is
 * run again in place, a bounded number of times (`LEGACY_MIGRATION_TRANSIENT_RETRY_DELAYS_MS`):
 * every phase is idempotent and resumes from its bookmark. Infrastructure decides (it knows
 * the driver's errors): `infrastructure/transient-database-failure.ts`.
 */
export type TransientFailureClassifier = (error: unknown) => boolean;

/** Where one import's files live. Paths are built from the validated import id only. */
export interface MigrationImportFiles {
  readonly directory: string;
  readonly packagePath: string;
}

export interface MigrationWorkspaces {
  /** Creates `<root>/<id>` (0700). Refuses an id that is not a uuid, or a directory that exists. */
  create(importId: string): Promise<MigrationImportFiles>;
  /** The paths of an existing import. */
  filesOf(importId: string): MigrationImportFiles;
  /** A fresh path for an incoming decisions file inside the import's directory. */
  decisionsUploadPath(importId: string): string;
  /** The content-addressed final path of a decisions file. */
  decisionsPath(importId: string, sha256: string): string;
  /** Moves an uploaded decisions file into place. */
  promote(from: string, to: string): Promise<void>;
  /** Removes one file, ignoring a missing one. */
  removeFile(path: string): Promise<void>;
  /** Removes an import's whole directory (an abandoned upload). */
  discard(importId: string): Promise<void>;
  /**
   * A private (0700) directory for ONE step's decrypted content. The caller removes it with
   * `discardStep` when the step ends, whatever the outcome.
   */
  stepDirectory(importId: string): Promise<string>;
  discardStep(path: string): Promise<void>;
  /** Removes every step directory an earlier (crashed) process left behind. */
  discardStaleSteps(importId: string): Promise<number>;
  /**
   * The import ids that have a directory under the root (a name that is not a uuid v7 is
   * not listed: it is nothing this module made).
   */
  importDirectories(): Promise<readonly string[]>;
  /**
   * Removes an import's package and every decisions file (uploaded or partial), keeping the
   * directory. Returns how many files were removed.
   */
  discardPackageFiles(importId: string): Promise<number>;
  /**
   * The newest modification time of an import's directory and of what it directly holds, or
   * null when the directory is gone. An upload in flight keeps moving it forward.
   */
  lastWrittenAt(importId: string): Promise<Date | null>;
  /** SHA-256 (hex) and size of a file, streamed. */
  digest(path: string): Promise<{ readonly sha256: string; readonly bytes: number }>;
}

// --- the five ports the `migration` role drives ---------------------------------------------

/** The package key as given — the shape the `.nxpkg` reader takes. */
export type PackageSecret = { readonly keyFileText: string } | { readonly passphrase: string };

/** Everything a step needs. `workDir` is private to the step and removed after it. */
export interface MigrationStepContext {
  readonly scope: TenantContext;
  readonly actor: ActorContext;
  readonly importId: string;
  /** The package's own `manifest.import_id`, once verification recorded it. */
  readonly packageImportId: string | null;
  /** The source fingerprint verification recorded: what every later step binds to. */
  readonly sourceFingerprint: string | null;
  readonly packagePath: string;
  readonly packageSha256: string;
  readonly secret: PackageSecret;
  readonly workDir: string;
  readonly decisionsPath: string | null;
  readonly panelBindings: readonly LegacyMigrationPanelBinding[];
  /** What verification and the dry run recorded (null before each). */
  readonly verifyReport: LegacyMigrationVerifyReport | null;
  readonly dryRunReport: LegacyMigrationDryRunReport | null;
  /**
   * Phase 7: the target acknowledgement the owner's approval carried and the server checked
   * (`legacy_nxpkg_imports.target_ack`), or null. The production-like precheck accepts it in
   * place of the process environment's when it is still this target's own.
   */
  readonly targetAck: string | null;
  /** Aborted when the lease is lost (cancelled, or taken over): stop and write nothing more. */
  readonly signal: AbortSignal;
}

/** A refusal with a code from `LEGACY_NXPKG_ERROR_CODES`: the step's verdict. */
export class LegacyMigrationStepFailure extends Error {
  /** Counts the operator must see beside the code (recorded as `progress.refusalCounts`). */
  readonly counts: readonly LegacyMigrationCodeCount[] | null;
  constructor(
    readonly code: LegacyNxpkgErrorCode,
    message: string,
    options?: { cause?: unknown; counts?: readonly LegacyMigrationCodeCount[] },
  ) {
    super(message, options);
    this.name = 'LegacyMigrationStepFailure';
    this.counts = options?.counts ?? null;
  }
}

/**
 * NOT a verdict, and not a crash: the step could not run NOW for a reason that passes on its
 * own — another importer process holds this tenant (`RUN_CONFLICT`: the CLI, or a replica
 * whose lease expired while its importer still ran). The executor releases the lease, does
 * not count the attempt, and the step runs again on a later tick. Never FAILED.
 */
export class LegacyMigrationRetry extends Error {
  constructor(
    readonly reason: 'RUN_CONFLICT' | 'BACKUP_BUSY',
    options?: { cause?: unknown },
  ) {
    super(`The legacy migration step will run again later: ${reason}.`, options);
    this.name = 'LegacyMigrationRetry';
  }
}

/**
 * The step is WAITING on an operator (a production-like target's acknowledgement, cutover
 * approval or stop-sales). Not a verdict: the executor records the blocker on the row's
 * progress, releases the lease, and the import stays where it is.
 */
export class LegacyMigrationBlocked extends Error {
  constructor(readonly blocker: LegacyMigrationBlocker) {
    super(`The legacy migration is waiting: ${blocker}.`);
    this.name = 'LegacyMigrationBlocked';
  }
}

/**
 * A port with no implementation in this build. Not a verdict: the executor releases the
 * lease and leaves the row where it was, so wiring the adapter is all it takes to continue.
 */
export class LegacyMigrationNotWired extends Error {
  readonly code = 'legacy_migration.not_wired';
  constructor(readonly port: string) {
    super(`The legacy migration port ${port} is not wired in this build.`);
    this.name = 'LegacyMigrationNotWired';
  }
}

/**
 * Opens the package with the key and proves it (design §1): container, payload, manifest,
 * readiness, source snapshot, money unit, panel targets, live flags — and, when a decisions
 * file is present, the decisions (§7). Throws `LegacyMigrationStepFailure` with the §1 code.
 */
export interface PackageVerifier {
  verify(
    context: Omit<MigrationStepContext, 'panelBindings'>,
  ): Promise<LegacyMigrationVerifyReport>;
}

/**
 * Design §6: the tenant holds no operational data. Panels may exist. Read sets recorded for
 * `sourceFingerprint` (the import's own, taken at the apply's start) are not counted.
 */
export interface FreshTargetGuard {
  check(
    scope: TenantContext,
    sourceFingerprint: string | null,
  ): Promise<
    | { readonly fresh: true }
    | { readonly fresh: false; readonly counts: Readonly<Record<string, number>> }
  >;
}

/**
 * The EXISTING legacy importer over the package (`NxpkgLegacySourceConnector`), run exactly as
 * the CLI sequence runs it (`docs/legacy-migration/rehearsal.md`), programmatically.
 */
export interface MigrationRunner {
  /**
   * On a production-like target only (anywhere else, nothing):
   *
   * - `DRY_RUN` (before a dry run): a synthetic package is never allowed
   *   (`LegacyMigrationStepFailure`). Nothing else — the dry run writes no customer and no
   *   money, and the owner's approval is where the target acknowledgement is given;
   * - `TARGET` (at the apply's start, before the protective backup): that, and the target
   *   acknowledgement — the owner's, stored on the import (`targetAck`), or the process
   *   environment's `NEXA_LEGACY_IMPORT_TARGET_ACK` (CLI, rehearsal) — for THIS target;
   * - `APPLY` (before the first write and every resume): the owner's cutover approval of the
   *   dry run's seven values and stop-sales (an APPLYING import's own freeze counts). NOT the
   *   acknowledgement again: TARGET decided it before the first write (review M3).
   *
   * A missing gate throws `LegacyMigrationBlocked`.
   *
   * - `ADOPT` (the "adopt approved" lane, §4b): as `DRY_RUN` — a synthetic package is never
   *   allowed; the lane writes no customer or money and is bound to a finished import.
   */
  precheck(
    context: MigrationStepContext,
    step: 'DRY_RUN' | 'TARGET' | 'APPLY' | 'ADOPT',
  ): Promise<void>;
  /**
   * `importer.dryRun` plus the read-set FINGERPRINTS (digest only, the `expected = null`
   * observation): nothing durable is written for the read sets — no product review, no
   * invoice archive, no `legacy_read_set_runs` row. The dry run's report carries them.
   */
  dryRun(context: MigrationStepContext): Promise<{
    readonly report: LegacyMigrationDryRunReport;
    readonly legacyRunId: string | null;
  }>;
  /**
   * The APPROVED reads, at the start of the apply (after the target precheck and the fresh
   * guard, before the cutover approval is decided): the products and invoice-archive read
   * sets ingested and RECORDED, and the inventory recorded, each bound to the fingerprint the
   * APPROVED dry run observed (`dryRunReport.cutover`). A source whose read sets now differ
   * is refused (`DRY_RUN_MISMATCH`), nothing ingested. Idempotent: run again on every attempt
   * until the import starts.
   */
  recordReadSets(context: MigrationStepContext): Promise<void>;
  /**
   * `importer.apply`. `IMPORT` the first time; `RESUME` after a crash — the importer resumes
   * its RUNNING `legacy_import_runs` row (`importer.md` §6), and when it holds none for this
   * package (the crash came before the run started) it starts the IMPORT, whose start
   * transaction re-checks the fresh target. The apply's own re-checks (fresh target, panel
   * binding, approved digest) refuse with a `LegacyMigrationStepFailure`.
   */
  apply(
    context: MigrationStepContext,
    input: { readonly mode: 'IMPORT' | 'RESUME'; readonly approvedDryRunSha256: string },
  ): Promise<{ readonly legacyRunId: string; readonly importerVerdict: string }>;
  reconcile(context: MigrationStepContext): Promise<{
    readonly verdict: 'RECONCILED' | 'DISCREPANCY';
  }>;
  /**
   * The "adopt approved" lane (`service-review.md` §4b): `importer.adoptApproved` over the
   * package, bound to the COMPLETED import it follows — that import's apply run and the
   * inventory hold its APPROVED dry run recorded (the lane row was never dry-run). The
   * importer refuses (`ADOPT_REFUSED`) anything that is not that import's source, map or hold.
   */
  adoptApproved(
    context: MigrationStepContext,
    input: {
      readonly importLegacyRunId: string;
      readonly inventoryHold: { readonly digest: string; readonly invoices: number } | null;
      readonly invoiceArchiveFingerprint?: string;
    },
  ): Promise<LegacyMigrationAdoptReport>;
  /** The v2 final report, summarised for the import row. */
  finalReport(
    context: MigrationStepContext,
    input: {
      readonly importerVerdict: string;
      readonly reconcileVerdict: 'RECONCILED' | 'DISCREPANCY';
      readonly history: readonly { readonly code: string; readonly count: number }[];
    },
  ): Promise<LegacyMigrationApplyReport>;
}

/** Archives every non-operational record type (design §5), idempotently by key. */
/**
 * The one-time import's MATERIALIZE phase (`legacy-materialize`): the archived history carried
 * into the normal tables, and the rows it adds to the exact-match report. Both idempotent; the
 * second read only.
 */
export interface MaterializePort {
  apply(context: MigrationStepContext): Promise<readonly LegacyMaterializeOutcome[]>;
  match(context: MigrationStepContext): Promise<readonly LegacyExactMatchRow[]>;
}

/** The one-time import's BOT_LINK phase: the imported customers' first bot. */
export interface BotLinkPort {
  link(context: MigrationStepContext): Promise<LegacyBotLinkReport>;
}

export interface HistoryIngestPort {
  ingest(context: MigrationStepContext): Promise<{
    readonly counts: readonly { readonly code: string; readonly count: number }[];
  }>;
}

/** The backups around an import, through the unmodified Backup V1 pipeline. */
export interface BackupPort {
  /**
   * Phase 7 — the MANDATORY protective backup, before the import writes anything: the
   * pipeline's `PRE_RESTORE` trigger (a migration IS a restore from the operator's view).
   * `TAKEN` only for a run that SUCCEEDED with its archive verified (VERIFY_RESTORE);
   * `BUSY` when another backup holds the pipeline's lock; `FAILED` otherwise.
   */
  runBeforeImport(importId: string): Promise<{
    readonly outcome: 'TAKEN' | 'BUSY' | 'FAILED';
    readonly runId: string | null;
  }>;
  /** The standard backup after a completed import, honouring the recovery quiesce. */
  runAfterImport(importId: string): Promise<{
    readonly outcome: LegacyMigrationBackupOutcome;
    readonly runId: string | null;
  }>;
}

/**
 * Phase 7 — where the owner's ONE confirmation on the restore page records the cutover
 * approval of the dry run's seven values (`LegacyCutoverService.recordImportApproval`), inside
 * the approval's own transaction. Idempotent: an identical unrevoked approval is reused.
 */
export interface ImportCutoverApprovals {
  recordImportApproval(
    scope: TenantContext,
    actor: ActorContext,
    input: {
      readonly importId: string;
      readonly binding: {
        readonly sourceFingerprint: string;
        readonly panelMapFingerprint: string;
        readonly inventoryFingerprint: string;
        readonly productsFingerprint: string;
        readonly invoiceArchiveFingerprint: string;
        readonly freezeProofSha256: string;
        readonly finalDumpSha256: string;
      };
      readonly synthetic: boolean;
      readonly reason: string;
    },
    tx: TransactionScope,
  ): Promise<{ readonly approvalId: string; readonly created: boolean }>;
}
