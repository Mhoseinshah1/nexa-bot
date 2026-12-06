import type {
  BackupArchiveFormat,
  BackupDeliveryDestination,
  BackupDeliveryReason,
  BackupDeliveryState,
  BackupManifest,
  BackupRunState,
  BackupPhaseDurationsMs,
  BackupStage,
  BackupTrigger,
} from '@nexa/contracts';

/**
 * What the backup pipeline needs from the world, named by what it needs rather
 * than by what provides it.
 *
 * The application service below these is a sequence of stages and a set of
 * rules about which failures are fatal. It runs no process, opens no socket and
 * writes no file; every one of those is an adapter, which is what lets the
 * pipeline's rules be tested without a Telegram account and lets the archive be
 * tested without a scheduler.
 */

export interface DumpOutcome {
  readonly databaseName: string;
  readonly pgDumpVersion: string;
  /**
   * What the dump deliberately left out, with the reason — the manifest's `exclusions`,
   * written by the adapter that built the `pg_dump` arguments so the two cannot disagree.
   * Absent: nothing was left out.
   */
  readonly exclusions?: readonly { readonly object: string; readonly reason: string }[];
}

export interface VerifyOutcome {
  readonly ok: boolean;
  /** Named so a leaked scratch database is reportable rather than mysterious. */
  readonly scratchDatabase: string;
  /** Tables in `public` after the restore. Zero is a failure, not a success. */
  readonly tableCount: number;
  readonly detail: string | null;
  /**
   * True when the restore tool was killed for memory. Kept apart from `detail` so the run's
   * failure code stays `backup.tool_oom_killed` and the scheduler's memory cooldown applies.
   */
  readonly oomKilled?: boolean;
}

export interface RestoreTarget {
  readonly database: string;
}

export interface DatabaseTools {
  readonly databaseName: string;
  pgDumpVersion(): Promise<string>;
  /** The SERVER's version, which decides whether a restore is a downgrade. */
  serverVersion(): Promise<string>;
  /**
   * Custom-format dump of the whole database to `destination`. `uncompressed` (E4) when
   * the archive itself compresses — the 7-Zip container.
   */
  dump(
    destination: string,
    options?: { readonly uncompressed?: boolean; readonly shutdownSignal?: AbortSignal },
  ): Promise<DumpOutcome>;
  /**
   * Creates an EMPTY scratch database, restores `dumpPath` into it, checks that
   * something arrived, and drops it. Never touches the live database.
   */
  verifyRestore(dumpPath: string): Promise<VerifyOutcome>;
  /** The operator's restore. Refuses the live database as a target. */
  restoreInto(target: RestoreTarget, dumpPath: string): Promise<void>;
  /** Scratch databases whose DROP failed, for the cleanup stage to report. */
  readonly leaked: readonly string[];
}

/**
 * Where a run's files live while it runs, and the promise that they stop.
 *
 * `cleanup` runs on EVERY exit — success, failure, and the failure of the
 * cleanup itself — because the plaintext dump is the one artifact in this
 * pipeline that is a database with the encryption taken off. A run that dies at
 * the encrypt stage and leaves it behind has produced exactly the thing the
 * encryption was for.
 */
export interface BackupWorkspace {
  readonly dumpPath: string;
  readonly archivePath: string;
  /** Where a `SEVEN_ZIP` archive is written instead of `archivePath` (E4). */
  readonly sevenZipPath?: string;
  /**
   * Where verification decrypts to — a second path, not `dumpPath`.
   *
   * HYGIENE, not a correctness rule, and it is labelled that way because the
   * first version of this comment claimed otherwise: it said sharing the path
   * would make the verification tautological. It would not. The decrypted bytes
   * are compared against a checksum taken BEFORE the encryption, so an archive
   * that decrypted to the wrong thing is caught whichever file it lands in —
   * and a falsification run confirmed it, with the two paths collapsed into one
   * and the whole integration suite still green.
   *
   * What it actually buys is not destroying an input while it is still held,
   * which keeps a failed decrypt from leaving one truncated file where two
   * distinct artifacts were.
   */
  readonly verifyDumpPath: string;
  /** Removes the plaintext dump. Returns what it could not remove. */
  discardPlaintext(): Promise<readonly string[]>;
  /** Removes everything, archive included. */
  discardAll(): Promise<readonly string[]>;
}

export interface BackupWorkspaceFactory {
  create(backupId: string): Promise<BackupWorkspace>;
}

/** What one plaintext-debris pass did. Paths are for the LOG, never an event message. */
export interface BackupDebrisSweep {
  /** Plaintext files and abandoned CLI scratch directories removed. */
  readonly removed: readonly string[];
  /** What it tried to remove and could not. */
  readonly survived: readonly string[];
  /** Plaintext still inside the grace window: possibly being written, left alone. */
  readonly pending: number;
}

/** The filesystem side of archive retention and the debris sweep (E5). */
export interface BackupDebrisStore {
  /** Removes one run's directory, archive included. Returns what survived. */
  removeRunDirectory(backupId: string): Promise<readonly string[]>;
  /**
   * Removes plaintext dumps from run directories, and CLI scratch directories,
   * that nothing has written since `olderThan`. Never touches an archive, and
   * never a directory named in `skipIds` (a RUNNING run's).
   */
  sweepPlaintext(input: {
    readonly olderThan: Date;
    readonly skipIds: ReadonlySet<string>;
  }): Promise<BackupDebrisSweep>;
  /** Free bytes available on the backup volume, or null when the root does not exist. */
  freeBytes(): Promise<number | null>;
}

/**
 * The delivery attempt's THREE outcomes, which is the point of this port.
 *
 * `OUTCOME_UNKNOWN` is not an error type. It is the honest answer when bytes
 * left this host and no verdict came back, and a transport that collapsed it
 * into either of the other two would be inventing a fact.
 */
export type DeliveryAttempt =
  | {
      readonly state: 'SUCCEEDED';
      readonly detail: string | null;
      /**
       * The Telegram `message_id` of what was posted, when the answer carried one (E4). A
       * part with no recorded message id is never treated as delivered by the local-copy
       * retention, so an `ok: true` without one keeps the local copy — the safe reading.
       */
      readonly messageId?: number | null;
    }
  | {
      readonly state: 'FAILED_DEFINITIVE';
      readonly detail: string;
      /** Why, as a code the Web Admin can render (NEXA-BACKUP-DELIVERY). */
      readonly reason?: BackupDeliveryReason;
      /**
       * Telegram refused the send because the forum topic it named is gone (an operator
       * deleted it). Only ever set on a DEFINITIVE refusal — nothing was posted — which is
       * what makes recreating the topic and sending once more safe: it cannot duplicate
       * a document Telegram may hold.
       */
      readonly topicMissing?: boolean;
    }
  | {
      readonly state: 'OUTCOME_UNKNOWN';
      readonly detail: string;
      /** Why, as a code the Web Admin can render (NEXA-BACKUP-DELIVERY). */
      readonly reason?: BackupDeliveryReason;
      /** Telegram's `retry_after` on a 429, in milliseconds: the earliest a resend may go. */
      readonly retryAfterMs?: number;
    };

/**
 * ONE fixed destination: what Backup V1 shipped, and still the shape of the
 * environment-configured dedicated chat (`TelegramBackupDelivery`).
 */
export interface BackupDeliveryChannel {
  /** Whether a destination is configured at all. */
  readonly configured: boolean;
  /**
   * Sends the encrypted archive as a document, with `caption`.
   *
   * The caption carries the backup's identity, size, checksum and verification
   * result and nothing else — no token, no connection string, no chat payload.
   */
  sendDocument(input: {
    readonly archivePath: string;
    readonly filename: string;
    readonly caption: string;
    /**
     * The byte range `[start, end)` of the archive to send, for one part of a split archive
     * (E4). Absent sends the whole file. Streamed from disk either way.
     */
    readonly range?: { readonly start: number; readonly end: number };
  }): Promise<DeliveryAttempt>;
  /**
   * Sends a message with no document.
   *
   * Used when the archive is above Telegram's ceiling: the group is told the
   * backup exists, is verified, and where it is — which is ADR-0011's third
   * compensating control, and is not the same thing as a failed delivery.
   */
  sendMessage(text: string): Promise<DeliveryAttempt>;
}

/** What a router decided for one run. */
export type BackupDeliveryResolution =
  /** No destination at all: the archive is verified and retained. `NOT_ATTEMPTED`. */
  | { readonly kind: 'NONE' }
  /**
   * A destination exists and could not be used for this run — the ops group is connected
   * and its backups topic could not be made ready, with no fallback configured. Nothing
   * left the host, so this is recorded as `FAILED_DEFINITIVE` with `detail`, and the run
   * itself still succeeds: the archive is verified and on disk.
   */
  | { readonly kind: 'UNAVAILABLE'; readonly detail: string }
  | {
      readonly kind: 'READY';
      readonly destination: Exclude<BackupDeliveryDestination, 'NONE'>;
      readonly channel: Pick<BackupDeliveryChannel, 'sendDocument' | 'sendMessage'>;
    };

/**
 * Decides, per run, where the archive goes (spec §13.1): the connected operations log
 * group's backups topic first, the environment's dedicated chat as the explicit fallback,
 * else nowhere. Resolution may CREATE the topic, so it is called outside any transaction,
 * once, just before DELIVER.
 */
export interface BackupDeliveryRouter {
  resolve(): Promise<BackupDeliveryResolution>;
  /** Where the next archive would go, from the database alone — no Telegram call. */
  describe(): Promise<BackupDeliveryDestination>;
}

/**
 * Either shape. The pipeline accepts a fixed channel as a degenerate router, so every
 * caller that builds `BackupService` with one destination — the CLI's tests, the
 * integration suite, a recovery drill — keeps working unchanged.
 */
export type BackupDelivery = BackupDeliveryChannel | BackupDeliveryRouter;

export function isBackupDeliveryRouter(delivery: BackupDelivery): delivery is BackupDeliveryRouter {
  return 'resolve' in delivery && typeof delivery.resolve === 'function';
}

/**
 * One part of an archive (E4): a byte range of the ONE verified file, never a second copy.
 * `filename` is what Telegram shows — `….7z` for a single part, `….7z.001`… otherwise.
 */
export interface BackupArchivePart {
  readonly partNumber: number;
  readonly start: number;
  readonly end: number;
  readonly bytes: number;
  readonly sha256: string;
  readonly filename: string;
}

/**
 * Phase 6A D0: the off-site copy of a VERIFIED archive, in S3-compatible object storage.
 *
 * Write-only by construction: the port has no list, read or delete, so nothing in this
 * installation can remove history it has sent, and a compromised server holding these
 * credentials cannot either once the bucket policy in `docs/backup.md` is in place. With a
 * retention set, every object is written under COMPLIANCE object lock until the retain-until
 * instant. Never throws: every way an upload can fail is an outcome, and none of them touches
 * the local archive.
 */
export type OffsiteUploadOutcome =
  | { readonly kind: 'NOT_CONFIGURED' }
  | {
      readonly kind: 'UPLOADED';
      readonly objects: number;
      readonly bytes: number;
      /** Null when no retention is configured (no object-lock headers were sent). */
      readonly lockedUntil: Date | null;
    }
  | {
      readonly kind: 'FAILED';
      /** Objects that did land before the failure: they stay, locked if a lock was asked. */
      readonly uploaded: number;
      readonly expected: number;
      /** Status code and the provider's error code only — never a URL, key or signature. */
      readonly detail: string;
    };

export interface OffsiteBackupUploader {
  readonly configured: boolean;
  upload(input: {
    readonly backupId: string;
    readonly archivePath: string;
    readonly parts: readonly BackupArchivePart[];
    /** Written beside the parts as `index.json`: ids, sizes and digests, never a secret. */
    readonly index: Readonly<Record<string, unknown>>;
    readonly now: Date;
  }): Promise<OffsiteUploadOutcome>;
  /** One small object under `<prefix>offsite-test/`, locked for one day when a lock is set. */
  testUpload(now: Date): Promise<OffsiteUploadOutcome>;
}

/** Splits an archive into parts. One pass over the file; see `archive-parts.ts`. */
export interface BackupPartPlanner {
  plan(input: {
    readonly archivePath: string;
    readonly filename: string;
  }): Promise<readonly BackupArchivePart[]>;
}

/** A part as the run table records it, with its own delivery outcome. */
export interface BackupRunPartRow {
  readonly backupId: string;
  readonly partNumber: number;
  readonly filename: string;
  readonly bytes: bigint;
  readonly sha256: string;
  readonly deliveryState: BackupDeliveryState;
  readonly deliveryAttemptedAt: Date | null;
  /** Telegram's message id. Its presence is what "this part was delivered" means. */
  readonly telegramMessageId: bigint | null;
  readonly deliveryDetail: string | null;
  /** Where the part starts in the archive (bytes). Absent on a hand-built row: derived. */
  readonly rangeStart?: bigint;
  /** NEXA-BACKUP-DELIVERY: why the part is where it is; absent on a hand-built row. */
  readonly deliveryReason?: BackupDeliveryReason | null;
  /** How many times the part was sent; absent on a hand-built row (0). */
  readonly deliveryAttempts?: number;
}

/** What the run table holds about parts, beside `BackupRunRepository` (E4). */
export interface BackupRunPartStore {
  /** Records the plan before the first send. Lease-guarded like every run write. */
  recordParts(input: {
    readonly id: string;
    readonly leaseOwner: string;
    readonly parts: readonly BackupArchivePart[];
  }): Promise<void>;
  /** One part's outcome, written as soon as it is known — before the next part is sent. */
  recordPartOutcome(input: {
    readonly id: string;
    readonly leaseOwner: string;
    readonly partNumber: number;
    readonly state: BackupDeliveryState;
    readonly attemptedAt: Date;
    readonly messageId: number | null;
    readonly detail: string | null;
    /** NEXA-BACKUP-DELIVERY: why, as a code. Absent: none. */
    readonly reason?: BackupDeliveryReason | null;
    /** How many times the part has now been sent. Absent: unchanged. */
    readonly attempts?: number;
  }): Promise<void>;
  parts(id: string): Promise<readonly BackupRunPartRow[]>;
}

/**
 * NEXA-BACKUP-DELIVERY: re-delivering the undelivered parts of a FINISHED run
 * («ارسال دوبارهٔ بخش‌های نرسیده», and the legacy compaction's retry before its gate).
 *
 * Its own lease (`redelivery_owner`, `redelivery_lease_until`), claimed by one conditional
 * UPDATE, so two re-deliveries of one run never send the same part at once. Every write is
 * guarded on that lease, never on the run's own (which guards a RUNNING run only).
 */
export interface BackupRedeliveryStore {
  /**
   * Takes the run's re-delivery lease until `leaseUntil`: only a SUCCEEDED, verified
   * INSTALLATION run whose archive was not pruned, and only when no unexpired lease is held.
   * False: somebody else holds it, or the run is not one that can be re-delivered.
   */
  claimRedelivery(input: {
    readonly id: string;
    readonly owner: string;
    readonly now: Date;
    readonly leaseUntil: Date;
  }): Promise<boolean>;
  /** Pushes the lease out while parts are still being sent. False: it was lost. */
  extendRedelivery(input: {
    readonly id: string;
    readonly owner: string;
    readonly leaseUntil: Date;
  }): Promise<boolean>;
  /** One part's answer, guarded on the re-delivery lease. */
  recordRedeliveredPart(input: {
    readonly id: string;
    readonly owner: string;
    readonly partNumber: number;
    readonly state: BackupDeliveryState;
    readonly attemptedAt: Date;
    readonly messageId: number | null;
    readonly detail: string | null;
    readonly reason: BackupDeliveryReason | null;
    readonly attempts: number;
  }): Promise<void>;
  /** Gives the lease back without touching the run's delivery (a re-delivery that threw). */
  releaseRedelivery(input: { readonly id: string; readonly owner: string }): Promise<void>;
  /** The run's aggregate after the re-delivery, and the lease released. Lease-guarded. */
  finishRedelivery(input: {
    readonly id: string;
    readonly owner: string;
    readonly deliveryState: BackupDeliveryState;
    readonly deliveryAttemptedAt: Date;
    readonly deliveryDetail: string | null;
    readonly deliveryReason: BackupDeliveryReason | null;
    readonly summaryDeliveryState: BackupDeliveryState | null;
  }): Promise<void>;
}

export interface BackupRunRow {
  readonly id: string;
  readonly trigger: BackupTrigger;
  readonly state: BackupRunState;
  readonly stage: BackupStage;
  readonly startedAt: Date;
  readonly finishedAt: Date | null;
  readonly leaseOwner: string;
  readonly leaseHeartbeatAt: Date;
  readonly dumpBytes: bigint | null;
  readonly archiveBytes: bigint | null;
  readonly checksum: string | null;
  readonly verifiedAt: Date | null;
  readonly deliveryState: BackupDeliveryState;
  readonly deliveryAttemptedAt: Date | null;
  readonly deliveryDetail: string | null;
  /**
   * NEXA-BACKUP-DELIVERY: why the delivery ended where it did, as a code. Absent on a
   * hand-built row: null.
   */
  readonly deliveryReason?: BackupDeliveryReason | null;
  readonly failureCode: string | null;
  readonly failureMessage: string | null;
  readonly cleanupOk: boolean;
  readonly cleanupDetail: string | null;
  /** When archive retention removed this run's directory, or null while it may be on disk. */
  readonly archivePrunedAt: Date | null;
  /** The container (E4). Null on a run from before it was recorded: `NXB`. */
  readonly archiveFormat: BackupArchiveFormat | null;
  /** How many parts the archive was split into, once planned. */
  readonly partCount: number | null;
  /** Which stored backup password sealed a `SEVEN_ZIP` archive. Never the password. */
  readonly archiveSealId: string | null;
  /** The summary message's outcome (a split archive only). */
  readonly summaryDeliveryState: BackupDeliveryState | null;
  /** How long each stage took (Round 5B). Null before it was recorded, or on a reclaimed run. */
  readonly phaseDurationsMs: BackupPhaseDurationsMs | null;
  /**
   * Phase 6B (ADR-0039 § 5): the hosted tenant a TENANT archive run archived; null (or absent,
   * in a hand-built row) for the installation's own runs.
   */
  readonly subjectTenantId?: string | null;
}

/**
 * What archive-FILE retention needs from the run table (E5).
 *
 * Separate from `BackupRunRepository` because it is a different reader with a
 * different job: the pipeline never asks which archives may go, and the
 * retention pass never starts, finishes or leases a run.
 */
export interface BackupArchiveRetentionStore {
  /**
   * Finished runs whose directory may be removed, oldest first, at most `limit`.
   *
   * EVERY exclusion is in the query, for the reason `purgeFinishedBefore`'s are:
   * a predicate a caller has to remember is one some caller will not.
   *
   *   - a run that has not finished (a RUNNING row is the installation's lock,
   *     and its directory is being written);
   *   - a run that finished at or after `finishedBefore` (the keep-days rule);
   *   - the newest `keepCount` VERIFIED successes (the keep-count rule), and the
   *     newest verified success by its own clause, so a keep count can never be
   *     the reason the last good archive goes;
   *   - a run whose delivery outcome is unknown — its archive may be the only
   *     thing an operator can reconcile a chat against;
   *   - a run whose directory was already removed;
   *   - every id in `protectedIds` (an in-progress recovery's backups), and protected
   *     migration runs, from the durable import and backup rows.
   */
  archivePruneCandidates(input: {
    readonly now: Date;
    readonly finishedBefore: Date;
    readonly keepCount: number;
    readonly protectedIds: readonly string[];
    readonly limit: number;
  }): Promise<readonly { readonly id: string; readonly state: BackupRunState }[]>;
  /**
   * E4: runs whose LOCAL copy may go because Telegram holds every part of it.
   *
   * Every exclusion is in the query: a run that is not SUCCEEDED, not VERIFIED, a hosted
   * bot's (`TENANT`) archive, a run whose directory is gone,
   * whose recorded part count does not match its part rows, ANY of whose parts lacks a
   * Telegram message id, or that is among the newest `keepDelivered` such runs, or in
   * `protectedIds`, or protected by the migration retention policy. A run delivered only
   * in part, or not at all, is never a candidate.
   */
  deliveredCopyPruneCandidates(input: {
    readonly now: Date;
    readonly keepDelivered: number;
    readonly protectedIds: readonly string[];
    readonly limit: number;
  }): Promise<readonly { readonly id: string }[]>;
  /** Records that the directory is gone. Conditional: a second stamp is a no-op. */
  markArchivePruned(input: { readonly id: string; readonly now: Date }): Promise<boolean>;
  /** Ids of runs that are RUNNING now: their directories are being written. */
  runningIds(): Promise<readonly string[]>;
  /**
   * Every leftover any run recorded (`cleanup_detail` of rows with
   * `cleanup_ok = false`), for the cleanup condition's closing test.
   */
  recordedLeftovers(): Promise<readonly string[]>;
  /** The newest verified success, for the disk-space estimate. */
  latestVerified(): Promise<BackupRunRow | null>;
}

/** What a start attempt learned. `BUSY` is a fact, never an error to retry. */
export type StartOutcome =
  | { readonly claimed: true; readonly run: BackupRunRow }
  | { readonly claimed: false; readonly reason: 'BUSY'; readonly holder: BackupRunRow };

export interface BackupRunRepository {
  /**
   * Inserts a RUNNING row, or reports who already holds the lock.
   *
   * The exclusion is the partial unique index, so this is correct across
   * processes and replicas without any of them agreeing on anything.
   */
  start(input: {
    readonly id: string;
    readonly trigger: BackupTrigger;
    readonly leaseOwner: string;
    readonly now: Date;
    /**
     * Phase 6B: a TENANT archive's tenant. Absent: an INSTALLATION run. Either way the same
     * single-active index decides, so the two scopes never run at once.
     */
    readonly subjectTenantId?: string;
    /** A local-only installation archive taken for this migration. */
    readonly legacyImportId?: string;
  }): Promise<StartOutcome>;

  /** Advances the stage and refreshes the lease in one write. */
  progress(input: {
    readonly id: string;
    readonly stage: BackupStage;
    readonly leaseOwner: string;
    readonly now: Date;
  }): Promise<void>;

  /** Refreshes the lease without changing the stage. */
  heartbeat(input: {
    readonly id: string;
    readonly leaseOwner: string;
    readonly now: Date;
  }): Promise<void>;

  finish(input: {
    readonly id: string;
    readonly leaseOwner: string;
    readonly state: 'SUCCEEDED' | 'FAILED';
    readonly stage: BackupStage;
    readonly now: Date;
    readonly dumpBytes?: bigint | null;
    readonly archiveBytes?: bigint | null;
    readonly checksum?: string | null;
    readonly verifiedAt?: Date | null;
    readonly deliveryState: BackupDeliveryState;
    readonly deliveryAttemptedAt?: Date | null;
    readonly deliveryDetail?: string | null;
    readonly deliveryReason?: BackupDeliveryReason | null;
    readonly failureCode?: string | null;
    readonly failureMessage?: string | null;
    readonly cleanupOk: boolean;
    readonly cleanupDetail?: string | null;
    readonly archiveFormat?: BackupArchiveFormat | null;
    readonly partCount?: number | null;
    readonly archiveSealId?: string | null;
    readonly summaryDeliveryState?: BackupDeliveryState | null;
    readonly phaseDurationsMs?: BackupPhaseDurationsMs | null;
  }): Promise<void>;

  /**
   * Fails a run whose lease has gone stale, so the lock is released.
   *
   * Takes over by CLOSING the abandoned run, never by adopting it: its
   * temporary files belong to a process that may still be writing them, and a
   * second writer to the same paths is how two partial dumps become one
   * plausible-looking corrupt archive. Returns how many it closed.
   */
  reclaimStale(input: { readonly staleBefore: Date; readonly now: Date }): Promise<number>;

  latest(limit: number): Promise<readonly BackupRunRow[]>;
  /**
   * A keyset page of the history, newest first.
   *
   * `latest(n)` is a `LIMIT` with no continuation, which is right for a CLI that
   * prints twenty rows and useless to a Web list that has to page. The keyset is
   * `(started_at, id)` — the tie-break is not decoration: two runs can share a
   * start instant on a fast installation, and a cursor on the timestamp alone
   * silently skips or repeats them, which is the defect the ops-log and panels
   * cursors each had to fix.
   */
  page(input: {
    readonly limit: number;
    readonly cursor: { readonly startedAt: Date; readonly id: string } | null;
  }): Promise<{ readonly rows: readonly BackupRunRow[]; readonly nextCursor: string | null }>;
  /** How many runs carry an unresolved `OUTCOME_UNKNOWN` delivery. */
  countUnknownDeliveries(): Promise<number>;
  /** The run currently holding the installation's backup lock, if any. */
  active(): Promise<BackupRunRow | null>;
  byId(id: string): Promise<BackupRunRow | null>;
  /** Runs whose delivery outcome was never observed. For reconciliation. */
  withUnknownDelivery(limit: number): Promise<readonly BackupRunRow[]>;
  /**
   * When a run last produced a VERIFIED artifact.
   *
   * The scheduler's due calculation reads this rather than counting from its
   * own start, so a worker that restarts every twenty minutes does not take a
   * backup every twenty minutes — and so a run that failed does not reset the
   * clock as though it had succeeded.
   */
  lastSucceededAt(): Promise<Date | null>;

  /**
   * Removes at most `limit` FINISHED runs that ended before `cutoff`.
   *
   * Returns how many it removed, so the caller can drain in batches.
   *
   * Four classes of row are excluded, and every one of them is a correctness
   * exclusion rather than a preference. They are in the QUERY, not in the
   * caller: a predicate a caller has to remember is a predicate some caller will
   * not. ADR-0027 records the decision; the query's own comments record why each
   * row stays.
   *
   *   - `state = 'RUNNING'`. That row IS the installation's backup lock — the
   *     partial unique index is over it — so deleting one releases a lock a
   *     process is still holding, and two concurrent dumps would then write the
   *     same paths.
   *   - `delivery_state = 'OUTCOME_UNKNOWN'`. Telegram may have accepted an
   *     upload whose response was lost. Nothing resends automatically and
   *     nothing resolves it automatically, so the row is the only record that
   *     an archive may be sitting in a chat; `withUnknownDelivery` is what an
   *     operator reconciles from. Retained until resolved, indefinitely.
   *   - the most recent SUCCEEDED run. `lastSucceededAt()` reads it to decide
   *     whether a backup is due, so removing it makes the scheduler believe no
   *     backup has ever succeeded — and take one immediately, on a schedule that
   *     is then wrong for ever after.
   *   - the most recent run of ANY state. That is the run an operator is looking
   *     at when something has just gone wrong, and a `backup.run_failed`
   *     condition with no run to inspect is an alert that cannot be actioned.
   *   - a run whose directory archive retention has not yet removed
   *     (`archive_pruned_at IS NULL`). Purging that row would orphan its
   *     archive for ever — nothing removes a directory no row names — so the
   *     row waits for the file retention, and the two policies cannot disagree.
   */
  purgeFinishedBefore(cutoff: Date, limit: number): Promise<number>;
}

/**
 * The encrypted container, as a port.
 *
 * `open` is the REAL restore path: the pipeline's verification stage and the
 * operator's restore command both go through it, so a verification cannot pass
 * by decrypting through a route nobody restores through. That is the whole
 * reason it is one method on one port rather than two conveniences.
 */
/** One key a self-contained archive carried. 32 bytes the receiver must zero. */
export interface BundledKeyMaterial {
  readonly keyId: string;
  readonly fingerprint: string;
  readonly material: Buffer;
}

export interface BackupArchiver {
  /**
   * Seals the dump. With an owner-set backup password stored, a `SEVEN_ZIP` archive at
   * `sevenZipPath` (E4); without one, the keyring `NXB` at `archivePath`. The result says
   * which, and where — absent fields mean `NXB` at `archivePath`.
   */
  seal(input: {
    readonly dumpPath: string;
    readonly archivePath: string;
    readonly sevenZipPath?: string;
    readonly manifest: BackupManifest;
    /**
     * Phase 6B PR-4 (ADR-0039 § 8): a server-move member is sealed with the BUNDLE password the
     * operator typed, never the stored one — a 7z with its key bundle wrapped by it. Absent: the
     * stored backup password decides, as before.
     */
    readonly password?: string;
  }): Promise<{
    readonly archiveBytes: number;
    readonly keyId: string | null;
    readonly format?: BackupArchiveFormat;
    readonly archivePath?: string;
    readonly passwordId?: string | null;
  }>;
  /**
   * The ONE open, for either container, chosen by the file's own magic bytes. `passwords`
   * (a 7z only) are tried first, in order; without them the stored backup passwords are.
   */
  open(input: {
    readonly archivePath: string;
    readonly dumpPath: string;
    readonly passwords?: readonly string[];
    /**
     * Return the keys the archive carries (a 7z's key bundle), unwrapped with the
     * password that opened it. Without it a bundle is still opened — so verifying an
     * archive proves its keys open too — and its keys are zeroed at once.
     */
    readonly withBundledKeys?: boolean;
  }): Promise<{
    readonly manifest: BackupManifest;
    readonly dumpChecksum: string;
    readonly dumpBytes: number;
    readonly format?: BackupArchiveFormat;
    /**
     * Null (or absent): the archive carries no key bundle — a keyring `.nxb`, or a 7z
     * from before self-contained backups. Otherwise the bundle's keys, only when
     * `withBundledKeys` was asked for, and the CALLER zeroes every `material`.
     */
    readonly bundledKeys?: readonly BundledKeyMaterial[] | null;
    /** Whether the archive carried a key bundle (whether or not its keys were returned). */
    readonly hadKeyBundle?: boolean;
  }>;
  /** SHA-256 over a file, streamed. What the manifest's checksum is taken with. */
  checksum(path: string): Promise<{ readonly checksum: string; readonly bytes: number }>;
  /** The container the next `seal` will write (E4): `SEVEN_ZIP` when a password is set. */
  nextFormat?(password?: string): Promise<BackupArchiveFormat>;
  /**
   * Refuses, by throwing, a seal that could not run on this host right now — checked BEFORE
   * the dump so a host without the memory to compress does not spend an hour dumping first.
   * `seal` decides again with the memory it then sees; this is only the early answer.
   */
  preflight?(password?: string): Promise<void>;
}

export interface BackupManifestInput {
  readonly backupId: string;
  readonly installationId: string;
  readonly createdAt: Date;
  readonly databaseName: string;
  readonly postgresVersion: string;
  readonly pgDumpVersion: string;
  readonly dumpBytes: number;
  readonly checksum: string;
}

export type { BackupManifest };

/**
 * The owner-set backup passwords (E4), decrypted for the archiver and nobody else.
 *
 * `current` seals new archives; `all` (newest first) is what an archive THIS installation
 * sealed is opened with — a replaced password is superseded, not deleted, so the archives
 * it sealed still open here. No response, log or event ever carries one.
 */
export interface BackupArchivePasswordSource {
  current(): Promise<{ readonly id: string; readonly password: string } | null>;
  all(): Promise<readonly { readonly id: string; readonly password: string }[]>;
}
