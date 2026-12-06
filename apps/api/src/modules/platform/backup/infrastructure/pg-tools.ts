import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { open, type FileHandle } from 'node:fs/promises';
import { BACKUP_CPU_LIMIT_DEFAULT, NexaError, PLATFORM_ERROR_CODES } from '@nexa/contracts';
import type {
  DatabaseTools,
  DumpOutcome,
  RestoreTarget,
  VerifyOutcome,
} from '../application/ports.js';
import type { DatabaseInspection, RestoreEngine } from '../../recovery/application/ports.js';
import type { AppliedMigration } from '../../../../infrastructure/persistence/migration-state.js';
import { APPLICATION_ROLE_GRANTS_SQL } from '../../../../infrastructure/persistence/row-level-security.js';
import { assertOutsideTransaction } from '../../../../infrastructure/transaction-boundary.js';
import {
  CPU_QUOTA_UNLIMITED,
  resolveCpuLimit,
  startCpuThrottle,
  type CpuLimitProvider,
} from './cpu-quota.js';
import {
  defaultLowPriorityPrefix,
  killedBySignal,
  toolOomKilled,
  wrapLowPriority,
} from './tool-process.js';
import { excludeTableDataArgs, manifestExclusions } from './backup-exclusions.js';
import {
  DATABASE_SIZE_SQL,
  DUMP_LOCK_WAIT_TIMEOUT_MS,
  dumpApplicationName,
  dumpLockTimedOut,
  dumpSessionSql,
  dumpTimedOut,
  dumpTimeoutFor,
  lockHoldersSql,
  lockTimeoutRelations,
  parseDumpSessions,
  parseLockHolders,
} from './dump-watchdog.js';

/**
 * The PostgreSQL command-line tools, as an adapter.
 *
 * `pg_dump` and `pg_restore` rather than anything written here. A custom-format
 * dump is PostgreSQL's own artifact, understood by every `pg_restore` of a
 * compatible version and by an operator with no access to this codebase, which
 * is exactly what a disaster-recovery artifact has to be. A bespoke exporter
 * would be a second implementation of the one thing nobody gets to debug during
 * an actual disaster.
 *
 * THE CONNECTION NEVER APPEARS ON A COMMAND LINE. `PGPASSWORD` and the rest go
 * through the child's environment; the URL is parsed here and passed as
 * discrete flags. A password in `argv` is world-readable in `/proc` for the
 * lifetime of the process, which on a dump of a real database is minutes.
 */

/** The parsed pieces of a connection URL, kept apart from its password. */
interface Connection {
  readonly host: string;
  readonly port: string;
  readonly user: string;
  readonly password: string | null;
  readonly database: string;
}

export function parseConnection(url: string): Connection {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new NexaError({
      kind: 'CONFIGURATION',
      code: PLATFORM_ERROR_CODES.BACKUP_TOOL_FAILED,
      message: 'DATABASE_URL is not a URL, so a backup cannot address the database.',
    });
  }
  const database = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  if (database === '') {
    throw new NexaError({
      kind: 'CONFIGURATION',
      code: PLATFORM_ERROR_CODES.BACKUP_TOOL_FAILED,
      message: 'DATABASE_URL names no database, so a backup has nothing to dump.',
    });
  }
  return {
    host: parsed.hostname === '' ? 'localhost' : parsed.hostname,
    port: parsed.port === '' ? '5432' : parsed.port,
    user: decodeURIComponent(parsed.username),
    password: parsed.password === '' ? null : decodeURIComponent(parsed.password),
    database,
  };
}

/**
 * A PostgreSQL identifier is not a string that can be interpolated.
 *
 * Scratch database names are generated here and never operator input, so this
 * is belt to the generator's braces — but a `CREATE DATABASE` built by string
 * concatenation is the shape of defect that only stops being harmless once
 * somebody makes the name configurable.
 */
function quoteIdent(name: string): string {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(name)) {
    throw new NexaError({
      kind: 'INTERNAL',
      code: PLATFORM_ERROR_CODES.BACKUP_TOOL_FAILED,
      message: 'A database name this pipeline generated is not a plain identifier.',
    });
  }
  return `"${name}"`;
}

export interface RunResult {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** Keeps a tool's diagnostics bounded and useful; a dump can be very loud. */
const MAX_CAPTURED_OUTPUT = 16 * 1024;

/**
 * The most STDOUT a caller may be handed, and it is handed all of it or none.
 *
 * stdout is not a diagnostic: it is the answer a caller parses — a table count,
 * and the whole migration history `inspectDatabase` reads one 79-byte line per
 * migration. It used to share stderr's 16 KiB cap, applied per pipe chunk, so
 * past 207 migrations the history came back whole or cut mid-hash depending on
 * how the pipe happened to chunk it, and a cut line read as "unparseable" —
 * `recovery.migration_state_unreadable` on a perfectly good candidate. So
 * stdout is bounded far above anything a query here returns, and crossing the
 * bound is a FAILURE, never a shorter answer: a truncated history is a wrong
 * one.
 */
const MAX_STDOUT_BYTES = 8 * 1024 * 1024;

/** A tenant archive's scratch database (`createScratchDatabase`): nothing else is named so. */
export const TENANT_SCRATCH_DATABASE = /^nexa_tarc_[0-9a-f]{16}$/;

async function run(
  command: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  /** `prefix` set: the tool runs under nice/ionice (`tool-process.ts`). */
  lowPriority?: { readonly prefix: readonly string[]; readonly cpuLimit?: CpuLimitProvider },
  /**
   * The dump watchdog (`dump-watchdog.ts`). `processGroup`: the tool leads a process group of
   * its own and a timeout kills the GROUP, so nothing it started outlives it. `beforeKill`:
   * observes the tool's state at the timeout, before the kill (bounded; its answer lands in the
   * error's `details.atTimeout`).
   */
  watch?: {
    readonly processGroup?: boolean;
    readonly beforeKill?: () => Promise<unknown>;
    readonly shutdownSignal?: AbortSignal | undefined;
  },
): Promise<RunResult> {
  // `pg_dump` and `pg_restore` open their OWN connections to the database, and
  // a dump runs for as long as the database is large. Inside a transaction that
  // would be a connection from the pool waiting on a subprocess which is itself
  // waiting on the same database — the deadlock-shaped version of the rule in
  // `transaction-boundary.ts`, not merely the slow one.
  assertOutsideTransaction(`The ${command} subprocess`);
  const cpuPercent =
    lowPriority?.cpuLimit === undefined
      ? CPU_QUOTA_UNLIMITED
      : await resolveCpuLimit(lowPriority.cpuLimit, BACKUP_CPU_LIMIT_DEFAULT);

  // Shutdown may have removed the workspace while we were resolving tool priorities.
  watch?.shutdownSignal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const wrapped =
      lowPriority === undefined
        ? { command, args }
        : wrapLowPriority(command, args, lowPriority.prefix);
    const child = spawn(wrapped.command, [...wrapped.args], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      ...(watch?.processGroup === true ? { detached: true } : {}),
    });
    let exited = false;
    child.on('exit', () => {
      exited = true;
    });
    /**
     * The whole group when asked for one — even once the leader has exited, since what it
     * started may not have (a group id is not reused while any member lives) — else the child
     * alone, and never after it has exited (its pid may be another process's by then).
     */
    const signal = (name: NodeJS.Signals): void => {
      if (watch?.processGroup === true && child.pid !== undefined) {
        try {
          process.kill(-child.pid, name);
          return;
        } catch {
          // ESRCH: every member is gone. Anything else: fall back to the child itself.
        }
      }
      if (!exited) child.kill(name);
    };
    let settled = false;
    let atTimeout: unknown = undefined;

    const stdoutChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stdoutOverflowed = false;
    let stderr = '';
    let timedOut = false;

    const throttle = startCpuThrottle(child, cpuPercent);
    const timedOutError = (): NexaError =>
      new NexaError({
        kind: 'INTERNAL',
        code: PLATFORM_ERROR_CODES.BACKUP_TOOL_FAILED,
        message: `"${command}" did not finish within ${timeoutMs}ms and was stopped.`,
        details: {
          command,
          stderr: stderr.slice(0, 2000),
          timedOut: true,
          timeoutMs,
          ...(atTimeout === undefined ? {} : { atTimeout }),
        },
      });
    const kill = (): void => {
      throttle.release();
      signal('SIGTERM');
      // A dump that ignores SIGTERM still has to stop, or the lease it holds
      // outlives the run that took it.
      setTimeout(() => {
        signal('SIGKILL');
        // `close` waits for the pipes as well as the process: a descendant still holding
        // one would keep this promise pending for ever. Once the tool has exited, settle.
        setTimeout(() => {
          if (!settled && exited) {
            settled = true;
            reject(timedOutError());
          }
        }, 10_000).unref();
      }, 5_000).unref();
    };
    const timer = setTimeout(() => {
      timedOut = true;
      const observe = watch?.beforeKill;
      if (observe === undefined) {
        kill();
        return;
      }
      // Observed BEFORE the kill, while the tool's database session still exists; bounded,
      // so a database that does not answer delays the kill by seconds, never more.
      let bound: NodeJS.Timeout | undefined;
      void Promise.race([
        observe(),
        new Promise<null>((resolve) => {
          bound = setTimeout(() => resolve(null), 10_000);
          bound.unref();
        }),
      ])
        .then(
          (value) => {
            atTimeout = value;
          },
          () => undefined,
        )
        .finally(() => {
          if (bound !== undefined) clearTimeout(bound);
          kill();
        });
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      if (stdoutOverflowed) return;
      stdoutBytes += chunk.length;
      if (stdoutBytes > MAX_STDOUT_BYTES) {
        stdoutOverflowed = true;
        stdoutChunks.length = 0;
        return;
      }
      // Kept as bytes and decoded once: a chunk boundary may split a UTF-8
      // sequence, and decoding chunk by chunk would mangle it.
      stdoutChunks.push(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < MAX_CAPTURED_OUTPUT) stderr += chunk.toString('utf8');
    });

    child.on('error', (error) => {
      clearTimeout(timer);
      throttle.release();
      if (settled) return;
      settled = true;
      reject(
        new NexaError({
          kind: 'CONFIGURATION',
          code: PLATFORM_ERROR_CODES.BACKUP_TOOL_FAILED,
          message:
            `Could not run "${command}". A backup needs the PostgreSQL client tools on PATH, ` +
            'at a version compatible with the server.',
          details: { command, reason: error.message },
        }),
      );
    });

    child.on('close', (code, closeSignal) => {
      clearTimeout(timer);
      throttle.release();
      if (settled) return;
      settled = true;
      if (timedOut) {
        reject(timedOutError());
        return;
      }
      if (stdoutOverflowed) {
        reject(
          new NexaError({
            kind: 'INTERNAL',
            code: PLATFORM_ERROR_CODES.BACKUP_TOOL_FAILED,
            message: `"${command}" wrote more than ${MAX_STDOUT_BYTES} bytes of output, which is not read as a partial answer.`,
            details: { command, stderr: stderr.slice(0, 2000) },
          }),
        );
        return;
      }
      resolve({
        code,
        signal: closeSignal,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr,
      });
    });
  });
}

export interface PgToolsOptions {
  readonly databaseUrl: string;
  /**
   * The CEILING of the dump watchdog (`BACKUP_DUMP_TIMEOUT_MS`): each dump gets
   * `dumpTimeoutFor` of the database's size, never more than this (`dump-watchdog.ts`).
   */
  readonly dumpTimeoutMs: number;
  /** `pg_dump --lock-wait-timeout`. Absent: `DUMP_LOCK_WAIT_TIMEOUT_MS`. A test seam. */
  readonly dumpLockWaitTimeoutMs?: number | undefined;
  readonly restoreTimeoutMs: number;
  /** Where the tools live, when they are not on PATH. */
  readonly binDir?: string | undefined;
  /**
   * The migrator's entrypoint, for migrating a restored CANDIDATE forward.
   *
   * A path rather than an import, because the migrator opens its own pool and
   * its own transaction: pointing it at a second database from inside this
   * process would mean two pools to the same cluster under one shutdown path.
   * Resolved by the container from the running module's own location, so it is
   * the migrator this release ships rather than whatever is on disk.
   */
  readonly migratorEntrypoint: string;
  /**
   * The nice/ionice argv prefix `pg_dump` and the verification's `pg_restore` run under.
   * Absent: detected once per process. `[]`: none. A test seam as much as a setting.
   */
  readonly lowPriorityPrefix?: readonly string[] | undefined;
  /** The CPU quota, percent of one core, read at each spawn. Absent: unlimited. */
  readonly cpuLimit?: CpuLimitProvider | undefined;
  /**
   * v0.9.7: the PostgreSQL server the pipeline's VERIFICATION restores into — the
   * `backup-verify` compose service, which Docker caps at the backup's CPU share and a memory
   * limit — reached with the same credentials as `databaseUrl`. Absent: the verification
   * restores into a scratch database on the live server, as before (development, tests, an
   * installation without the service). Only `verifyRestore` uses it; the dump, the operator's
   * restore and a recovery's candidate stay on the live server. A server that cannot be
   * reached FAILS the verification: it never falls back to the live server.
   */
  readonly verifyServer?: { readonly host: string; readonly port: string } | undefined;
}

/**
 * The session settings of the VERIFICATION's `pg_restore` (Round 5B), passed as `PGOPTIONS` so
 * they bind that connection only and no server configuration changes. Verifying a backup
 * rebuilds every index of the database on the same two vCPUs the bot runs on: index builds
 * get a bounded sort memory and no parallel workers, so the check is slower and cannot peg
 * the host. (`nice` lowers the client only; these are what bound the server's work.)
 */
export const VERIFY_RESTORE_PGOPTIONS =
  '-c maintenance_work_mem=64MB -c max_parallel_maintenance_workers=0';

/** How a restore is run: the operator's, at full speed, or the pipeline's verification. */
export type RestoreMode = 'FULL' | 'VERIFY';

/**
 * How hard the cutover tries to win the race against a reconnecting pool.
 *
 * Four attempts, half a second apart: a reconnect storm after
 * `pg_terminate_backend` settles in well under that, and two seconds is short
 * enough that a genuinely occupied database still fails the recovery promptly
 * rather than hanging the destructive lane.
 */
const CUTOVER_RENAME_ATTEMPTS = 4;
const CUTOVER_RENAME_RETRY_MS = 500;

const delay = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms).unref?.();
  });

/**
 * A cutover that failed, and WHICH SIDE of the two renames it fell on.
 *
 * The distinction is the difference between "production is untouched under its
 * own name" and "production is under `nexa_pre_restore_<id>` and nothing answers
 * to the live name" — and an operator needs to be told which, in the row and in
 * the operational event, by the only code that knows.
 */
export class CutoverError extends Error {
  constructor(
    readonly outgoingRenamed: boolean,
    cause: unknown,
  ) {
    super(
      outgoingRenamed
        ? 'The cutover renamed the outgoing database and could not rename the candidate into place.'
        : 'The cutover failed before anything was renamed.',
      { cause },
    );
  }
}

export class PostgresDatabaseTools implements DatabaseTools, RestoreEngine {
  private readonly connection: Connection;
  /** Where `verifyRestore` creates, restores into and drops its scratch database. */
  private readonly verifyConnection: Connection;

  constructor(private readonly options: PgToolsOptions) {
    this.connection = parseConnection(options.databaseUrl);
    this.verifyConnection =
      options.verifyServer === undefined
        ? this.connection
        : { ...this.connection, host: options.verifyServer.host, port: options.verifyServer.port };
  }

  /** Whether the verification restores on a dedicated server rather than the live one. */
  get verifiesOnDedicatedServer(): boolean {
    return this.verifyConnection !== this.connection;
  }

  get databaseName(): string {
    return this.connection.database;
  }

  private bin(name: string): string {
    return this.options.binDir === undefined ? name : `${this.options.binDir}/${name}`;
  }

  /**
   * The child's environment.
   *
   * Inherits nothing by default beyond PATH and the locale: a dump does not
   * need this process's configuration, and every variable it does not receive
   * is one that cannot end up in a diagnostic. `PGPASSWORD` is set here and
   * nowhere else.
   */
  private env(database: string, server: Connection = this.connection): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      LC_ALL: 'C',
      PGHOST: server.host,
      PGPORT: server.port,
      PGDATABASE: database,
      // Never interactive. Without this a tool that wants a password blocks on
      // a terminal that does not exist until the timeout fires.
      PGCONNECT_TIMEOUT: '10',
    };
    if (server.user !== '') env.PGUSER = server.user;
    if (server.password !== null) env.PGPASSWORD = server.password;
    return env;
  }

  private async lowPriority(): Promise<{
    readonly prefix: readonly string[];
    readonly cpuLimit?: CpuLimitProvider;
  }> {
    return {
      prefix: this.options.lowPriorityPrefix ?? (await defaultLowPriorityPrefix()),
      ...(this.options.cpuLimit === undefined ? {} : { cpuLimit: this.options.cpuLimit }),
    };
  }

  private async version(command: string): Promise<string> {
    const result = await run(this.bin(command), ['--version'], this.env(this.databaseName), 30_000);
    if (result.code !== 0) {
      throw new NexaError({
        kind: 'CONFIGURATION',
        code: PLATFORM_ERROR_CODES.BACKUP_TOOL_FAILED,
        message: `"${command} --version" failed, so the tool is not usable.`,
        details: { stderr: result.stderr.slice(0, 500) },
      });
    }
    return result.stdout.trim();
  }

  async pgDumpVersion(): Promise<string> {
    return this.version('pg_dump');
  }

  /**
   * The SERVER's version, read from the server rather than inferred.
   *
   * `pg_dump --version` reports the CLIENT, and the two differ routinely — a
   * host upgraded its client packages, or a managed server runs a version
   * older than the tools on the box. The manifest carries both, so a restore
   * years later can tell whether it is being asked to restore a newer server's
   * dump into an older one, which `pg_restore` cannot do.
   */
  async serverVersion(): Promise<string> {
    const result = await run(
      this.bin('psql'),
      ['--no-psqlrc', '--quiet', '--tuples-only', '--no-align', '--command', 'SHOW server_version'],
      this.env(this.databaseName),
      30_000,
    );
    if (result.code !== 0) {
      throw new NexaError({
        kind: 'INTERNAL',
        code: PLATFORM_ERROR_CODES.BACKUP_TOOL_FAILED,
        message: 'Could not read the PostgreSQL server version.',
        details: { stderr: result.stderr.slice(0, 500) },
      });
    }
    return result.stdout.trim();
  }

  /**
   * `pg_dump --format=custom` of the WHOLE database, to a file.
   *
   * No `--exclude-table`, no `--schema`: every table's SCHEMA is in the dump. The
   * instruction was to include everything not proven safely reconstructable:
   * `processed_messages` looks like a cache and is the only thing standing between a
   * redelivered outbox message and a duplicated effect; `panel_probe_budgets` looks like
   * a counter and is what bounds an installation's outbound rate. A dump is not the
   * place to be clever. The one exception (v0.9.7) is the DATA of the closed list in
   * `backup-exclusions.ts`, each table there with the reason its loss on a restore is
   * harmless, returned here so the manifest carries every one of them.
   *
   * Read-only against the live database, and it takes no lock that blocks
   * writers — `pg_dump` runs in a repeatable-read snapshot.
   *
   * Under the dump watchdog (`dump-watchdog.ts`): a timeout sized from the database, a
   * `--lock-wait-timeout`, its own `application_name`, and a process group killed whole.
   */
  async dump(
    destination: string,
    options: { readonly uncompressed?: boolean; readonly shutdownSignal?: AbortSignal } = {},
  ): Promise<DumpOutcome> {
    const databaseBytes = await this.databaseBytes();
    const timeoutMs = dumpTimeoutFor({ databaseBytes, capMs: this.options.dumpTimeoutMs });
    const lockWaitMs = this.options.dumpLockWaitTimeoutMs ?? DUMP_LOCK_WAIT_TIMEOUT_MS;
    const applicationName = dumpApplicationName(randomBytes(4).toString('hex'));
    let sessions: ReturnType<typeof parseDumpSessions> | null = null;
    const result = await run(
      this.bin('pg_dump'),
      [
        '--format=custom',
        // E4: a dump the 7-Zip archive will compress is written UNCOMPRESSED, so LZMA2
        // compresses the data rather than gzip's output (which it cannot shrink). The
        // custom format is unchanged; `pg_restore` reads both.
        ...(options.uncompressed === true ? ['--compress=0'] : []),
        // No owner or ACL statements: a restore into a scratch database owned
        // by whoever is verifying must not fail because a role does not exist
        // there. The roles are a property of the cluster, not of this database.
        '--no-owner',
        '--no-acl',
        ...excludeTableDataArgs(),
        // Fail, with the table named, rather than wait behind an exclusive lock for ever.
        `--lock-wait-timeout=${String(lockWaitMs)}`,
        '--file',
        destination,
        this.databaseName,
      ],
      // `PGAPPNAME` names the dump's session, so the watchdog can find it.
      { ...this.env(this.databaseName), PGAPPNAME: applicationName },
      timeoutMs,
      await this.lowPriority(),
      {
        processGroup: true,
        shutdownSignal: options.shutdownSignal,
        beforeKill: async () => {
          sessions = await this.psqlJson(dumpSessionSql(applicationName), parseDumpSessions);
          return sessions;
        },
      },
    ).catch((error: unknown) => {
      if (error instanceof NexaError && error.details.timedOut === true) {
        throw dumpTimedOut({
          timeoutMs,
          databaseBytes,
          applicationName,
          sessions,
          stderr: typeof error.details.stderr === 'string' ? error.details.stderr : '',
        });
      }
      throw error;
    });
    if (killedBySignal(result.code, result.signal)) {
      throw toolOomKilled('pg_dump', result.code, result.signal);
    }
    const lockedRelations = result.code === 0 ? null : lockTimeoutRelations(result.stderr);
    if (lockedRelations !== null) {
      throw dumpLockTimedOut({
        relations: lockedRelations,
        holders: await this.psqlJson(lockHoldersSql(lockedRelations), parseLockHolders),
        lockWaitMs,
        exitCode: result.code,
        stderr: result.stderr,
      });
    }
    if (result.code !== 0) {
      throw new NexaError({
        kind: 'INTERNAL',
        code: PLATFORM_ERROR_CODES.BACKUP_TOOL_FAILED,
        message: 'pg_dump did not complete, so this run produced no artifact.',
        details: { exitCode: result.code, stderr: result.stderr.slice(0, 2000) },
      });
    }
    return {
      databaseName: this.databaseName,
      pgDumpVersion: await this.pgDumpVersion(),
      exclusions: manifestExclusions(),
    };
  }

  /** `pg_database_size` of the live database, or null when it cannot be read. */
  private async databaseBytes(): Promise<number | null> {
    const value = await this.psqlJson(DATABASE_SIZE_SQL, (stdout) =>
      stdout.trim() === '' ? Number.NaN : Number(stdout.trim()),
    );
    return value !== null && Number.isFinite(value) && value >= 0 ? value : null;
  }

  /**
   * One diagnostic query on the live database, its output parsed by `parse`; null on any
   * failure. The watchdog's reads must never be what fails a run, or delays one by more than
   * their own bound.
   */
  private async psqlJson<T>(command: string, parse: (stdout: string) => T): Promise<T | null> {
    try {
      const result = await run(
        this.bin('psql'),
        ['--no-psqlrc', '--quiet', '--tuples-only', '--no-align', '--command', command],
        this.env(this.databaseName),
        10_000,
      );
      return result.code === 0 ? parse(result.stdout) : null;
    } catch {
      return null;
    }
  }

  // --- The restore primitives -------------------------------------------
  //
  // Separated because a recovery needs them separately: it has to KEEP the
  // candidate it restored (the candidate is what gets cut over to) and has to
  // read the candidate's migration state. `verifyRestore` below is rebuilt on
  // top of these rather than left as a second implementation, so there is still
  // exactly one `pg_restore` call site and one emptiness check.
  // `docs/disaster-recovery-audit.md` § MISSING-4.

  get liveDatabase(): string {
    return this.connection.database;
  }

  /**
   * Creates an EMPTY database.
   *
   * `quoteIdent` is not decoration here even though every name this codebase
   * generates is a random hex suffix on a constant prefix: a `CREATE DATABASE`
   * built by concatenation is the shape of defect that stops being harmless the
   * day somebody makes the name configurable.
   */
  async createDatabase(name: string): Promise<void> {
    await this.createDatabaseOn(this.connection, name);
  }

  private async createDatabaseOn(server: Connection, name: string): Promise<void> {
    assertNotLiveTarget({ database: name }, this.databaseName);
    const created = await run(
      this.bin('psql'),
      ['--no-psqlrc', '--quiet', '--command', `CREATE DATABASE ${quoteIdent(name)}`],
      this.env('postgres', server),
      60_000,
    );
    if (created.code !== 0) {
      throw new NexaError({
        kind: 'INTERNAL',
        code: PLATFORM_ERROR_CODES.BACKUP_VERIFICATION_FAILED,
        message: 'A database could not be created for a restore.',
        details: { stderr: created.stderr.slice(0, 1000) },
      });
    }
  }

  /**
   * Drops a database, reporting rather than throwing.
   *
   * A failed drop is debris on the operator's server, not a reason to fail the
   * operation that produced it — and it is NEVER silent: the name goes on
   * `leaked`, which the cleanup stage reads and reports. `WITH (FORCE)`
   * terminates sessions still attached, which is what makes this work on a
   * candidate a failed restore left a connection on.
   */
  async dropDatabase(name: string): Promise<{ dropped: boolean }> {
    return this.dropDatabaseOn(this.connection, name);
  }

  private async dropDatabaseOn(server: Connection, name: string): Promise<{ dropped: boolean }> {
    // The live database can never be dropped by this code path, whatever a
    // caller passes. There is no legitimate reason to drop it and one
    // catastrophic outcome if a name is ever computed wrongly.
    assertNotLiveTarget({ database: name }, this.databaseName);
    const dropped = await run(
      this.bin('psql'),
      [
        '--no-psqlrc',
        '--quiet',
        '--command',
        `DROP DATABASE IF EXISTS ${quoteIdent(name)} WITH (FORCE)`,
      ],
      this.env('postgres', server),
      60_000,
    ).catch(() => null);
    if (dropped === null || dropped.code !== 0) {
      this.leaked.push(name);
      return { dropped: false };
    }
    return { dropped: true };
  }

  /**
   * The `pg_dump` custom-format magic, read from the head of the file.
   *
   * `PGDMP` is the five-byte signature every custom-format archive starts with,
   * and it is what `pg_restore` itself looks for. Reading five bytes is the whole
   * check: this answers "is this the kind of file the manifest says it is", not
   * "will it restore" — that question only a real restore answers, and the
   * restore-test is what asks it.
   *
   * An unreadable or shorter-than-five-bytes file answers `false` rather than
   * throwing: the caller's next move is the same either way, and a throw here
   * would surface as the unclassified code instead of the specific one.
   */
  async isCustomFormatDump(dumpPath: string): Promise<boolean> {
    const MAGIC = Buffer.from('PGDMP', 'ascii');
    let handle: FileHandle | null = null;
    try {
      handle = await open(dumpPath, 'r');
      const head = Buffer.alloc(MAGIC.length);
      const { bytesRead } = await handle.read(head, 0, MAGIC.length, 0);
      return bytesRead === MAGIC.length && head.equals(MAGIC);
    } catch {
      return false;
    } finally {
      await handle?.close().catch(() => undefined);
    }
  }

  /**
   * Restores a dump into a database this method has confirmed is EMPTY.
   *
   * The emptiness check is the important part, and it is a check rather than an
   * assumption for the reason stated on the port: `pg_restore` into a populated
   * database exits non-zero on the conflicts having already created whatever it
   * managed first, which looks like a restore that nearly worked and is in fact
   * two damaged copies.
   */
  async restoreIntoEmpty(
    name: string,
    dumpPath: string,
    mode: RestoreMode = 'FULL',
  ): Promise<void> {
    await this.restoreIntoEmptyOn(this.connection, name, dumpPath, mode);
  }

  private async restoreIntoEmptyOn(
    server: Connection,
    name: string,
    dumpPath: string,
    mode: RestoreMode,
  ): Promise<void> {
    assertNotLiveTarget({ database: name }, this.databaseName);
    const env = this.env(name, server);
    await this.assertEmpty(name, env);
    const verifying = mode === 'VERIFY';

    const restore = await run(
      this.bin('pg_restore'),
      [
        ...(verifying ? ['--jobs=1'] : []),
        '--no-owner',
        '--no-acl',
        // Every error is fatal. `--exit-on-error` is what makes a partial
        // restore a failure rather than a warning nobody reads.
        '--exit-on-error',
        '--dbname',
        name,
        dumpPath,
      ],
      verifying ? { ...env, PGOPTIONS: VERIFY_RESTORE_PGOPTIONS } : env,
      this.options.restoreTimeoutMs,
      verifying ? await this.lowPriority() : undefined,
    );
    if (killedBySignal(restore.code, restore.signal)) {
      throw toolOomKilled('pg_restore', restore.code, restore.signal);
    }
    if (restore.code !== 0) {
      throw new NexaError({
        kind: 'INTERNAL',
        code: PLATFORM_ERROR_CODES.BACKUP_TOOL_FAILED,
        message: 'pg_restore did not complete against the requested target.',
        details: { exitCode: restore.code, stderr: restore.stderr.slice(0, 2000) },
      });
    }
    // A recovery's candidate gets the application roles' grants back (ADR-0037): the dump
    // is `--no-acl`, and without them every process connecting as nexa_app would be
    // refused on every table the moment the candidate became the live database. Not for
    // a verification, whose scratch server has no Nexa roles and serves no process.
    if (!verifying) await this.grantApplicationRoles(name, env);
  }

  private async grantApplicationRoles(name: string, env: NodeJS.ProcessEnv): Promise<void> {
    const granted = await run(
      this.bin('psql'),
      [
        '--no-psqlrc',
        '--quiet',
        '--set',
        'ON_ERROR_STOP=1',
        '--dbname',
        name,
        '--command',
        APPLICATION_ROLE_GRANTS_SQL,
      ],
      env,
      60_000,
    );
    if (granted.code !== 0) {
      throw new NexaError({
        kind: 'INTERNAL',
        code: PLATFORM_ERROR_CODES.BACKUP_TOOL_FAILED,
        message: "The restored database's application-role grants could not be applied.",
        details: { exitCode: granted.code, stderr: granted.stderr.slice(0, 2000) },
      });
    }
  }

  /** Refuses a target that already holds objects. Shared by both restore paths. */
  private async assertEmpty(name: string, env: NodeJS.ProcessEnv): Promise<void> {
    const populated = await run(
      this.bin('psql'),
      [
        '--no-psqlrc',
        '--quiet',
        '--tuples-only',
        '--no-align',
        '--dbname',
        name,
        '--command',
        "SELECT count(*) FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog', 'information_schema')",
      ],
      env,
      60_000,
    );
    if (populated.code !== 0) {
      throw new NexaError({
        kind: 'VALIDATION',
        code: PLATFORM_ERROR_CODES.BACKUP_UNSAFE_RESTORE_TARGET,
        message:
          `Could not inspect "${name}" before restoring into it. A restore is only ` +
          'attempted against a database this command can read and has confirmed is empty.',
        details: { stderr: populated.stderr.slice(0, 500) },
      });
    }
    const tables = Number.parseInt(populated.stdout.trim(), 10);
    if (!Number.isFinite(tables) || tables > 0) {
      throw new NexaError({
        kind: 'VALIDATION',
        code: PLATFORM_ERROR_CODES.BACKUP_UNSAFE_RESTORE_TARGET,
        message:
          `Refusing to restore into "${name}": it already contains ${populated.stdout.trim()} ` +
          'tables. Restore into a database created empty for the purpose.',
        details: { target: name },
      });
    }
  }

  /**
   * A restored database's structural facts.
   *
   * Two questions in one round trip per question, and both answers matter
   * independently. `tableCount === 0` is the failure an empty dump produces: it
   * restores perfectly and holds nothing. `migrations === null` means
   * `__drizzle_migrations` is not there at all, which is NOT the same as "no
   * migrations applied" — a dump of something that was never this application
   * would say the second if the first were folded into it, and a verdict derived
   * from that would be a confident wrong answer.
   */
  async inspectDatabase(name: string): Promise<DatabaseInspection> {
    return this.inspectDatabaseOn(this.connection, name);
  }

  private async inspectDatabaseOn(server: Connection, name: string): Promise<DatabaseInspection> {
    const env = this.env(name, server);
    const tables = await run(
      this.bin('psql'),
      [
        '--no-psqlrc',
        '--quiet',
        '--tuples-only',
        '--no-align',
        '--dbname',
        name,
        '--command',
        "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public'",
      ],
      env,
      60_000,
    );
    if (tables.code !== 0) {
      throw new NexaError({
        kind: 'INTERNAL',
        code: PLATFORM_ERROR_CODES.BACKUP_VERIFICATION_FAILED,
        message: 'A restored database could not be inspected.',
        details: { stderr: tables.stderr.slice(0, 1000) },
      });
    }
    const tableCount = Number.parseInt(tables.stdout.trim(), 10);
    if (!Number.isFinite(tableCount)) {
      throw new NexaError({
        kind: 'INTERNAL',
        code: PLATFORM_ERROR_CODES.BACKUP_VERIFICATION_FAILED,
        message: 'The structural check returned something that is not a count.',
      });
    }

    // `to_regclass` rather than a query that throws: a missing table is an
    // ANSWER here, and catching an exception to learn it would also catch a
    // permission error and report it as the same thing.
    const migrations = await run(
      this.bin('psql'),
      [
        '--no-psqlrc',
        '--quiet',
        '--tuples-only',
        '--no-align',
        '--field-separator',
        '|',
        '--dbname',
        name,
        '--command',
        `SELECT CASE WHEN to_regclass('drizzle.__drizzle_migrations') IS NULL THEN 'ABSENT' ELSE 'PRESENT' END`,
      ],
      env,
      60_000,
    );
    if (migrations.code !== 0) {
      throw new NexaError({
        kind: 'INTERNAL',
        code: PLATFORM_ERROR_CODES.BACKUP_VERIFICATION_FAILED,
        message: "A restored database's migration state could not be read.",
        details: { stderr: migrations.stderr.slice(0, 1000) },
      });
    }
    if (migrations.stdout.trim() !== 'PRESENT') return { tableCount, migrations: null };

    const rows = await run(
      this.bin('psql'),
      [
        '--no-psqlrc',
        '--quiet',
        '--tuples-only',
        '--no-align',
        '--field-separator',
        '|',
        '--dbname',
        name,
        '--command',
        'SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY created_at',
      ],
      env,
      60_000,
    );
    if (rows.code !== 0) {
      throw new NexaError({
        kind: 'INTERNAL',
        code: PLATFORM_ERROR_CODES.BACKUP_VERIFICATION_FAILED,
        message: "A restored database's migration rows could not be read.",
        details: { stderr: rows.stderr.slice(0, 1000) },
      });
    }
    const applied: AppliedMigration[] = [];
    for (const line of rows.stdout.split('\n')) {
      const trimmed = line.trim();
      if (trimmed === '') continue;
      const [hash = '', createdAt = ''] = trimmed.split('|');
      const when = Number.parseInt(createdAt, 10);
      if (hash === '' || !Number.isFinite(when)) {
        // A row this release cannot parse is not a row to guess at. The caller
        // maps a null history to `migration_state_unreadable`, which refuses the
        // cutover — the safe reading of "we cannot tell".
        return { tableCount, migrations: null };
      }
      applied.push({ hash, createdAt: when });
    }
    return { tableCount, migrations: applied };
  }

  /**
   * Applies this release's pending migrations to a CANDIDATE database.
   *
   * `migrateCandidate`, never `migrate`. The name is the guard a reader gets;
   * `assertNotLiveTarget` is the guard the code gets. A recovery that migrated
   * production would be writing to the one database this design exists to leave
   * untouched until the renames.
   *
   * Runs the compiled migrator as a child process with `DATABASE_URL` pointed at
   * the candidate, rather than importing it: the migrator opens its own pool and
   * its own transaction, and giving it a second database inside this process
   * would mean two pools to the same cluster under one shutdown path.
   */
  async migrateCandidate(name: string): Promise<void> {
    assertNotLiveTarget({ database: name }, this.databaseName);
    const url = new URL(this.options.databaseUrl);
    url.pathname = `/${encodeURIComponent(name)}`;
    const migrated = await run(
      process.execPath,
      [this.options.migratorEntrypoint],
      {
        PATH: process.env.PATH ?? '/usr/bin:/bin',
        NODE_ENV: process.env.NODE_ENV ?? 'production',
        // The URL carries the password, which is why this is an ENVIRONMENT
        // variable and not an argument: argv is world-readable in /proc.
        DATABASE_URL: url.toString(),
        ...(process.env.SECRETS_KEYS ? { SECRETS_KEYS: process.env.SECRETS_KEYS } : {}),
        ...(process.env.SECRETS_ACTIVE_KEY_ID
          ? { SECRETS_ACTIVE_KEY_ID: process.env.SECRETS_ACTIVE_KEY_ID }
          : {}),
      },
      this.options.restoreTimeoutMs,
    );
    if (migrated.code !== 0) {
      throw new NexaError({
        kind: 'INTERNAL',
        code: PLATFORM_ERROR_CODES.BACKUP_TOOL_FAILED,
        message: 'The candidate database could not be migrated forward.',
        details: { exitCode: migrated.code, stderr: migrated.stderr.slice(0, 2000) },
      });
    }
  }

  /**
   * The cutover. Two renames, and the only irreversible operation here.
   *
   * ADR-0028 § 2. Every statement runs against the `postgres` maintenance
   * database, because a session connected to a database cannot rename it.
   *
   * The order matters and each step is there for a reason:
   *
   *   REVOKE first, so a process that reconnects during the window is refused
   *   rather than re-establishing a session the rename would then have to kill
   *   again — without it, a pool with a retry loop can keep the rename waiting
   *   indefinitely.
   *
   *   TERMINATE second. The API, the worker and the monitor lose their
   *   connections here, and they SURVIVE it only because of the pool error
   *   listener: `pg` delivers a connection death as an `'error'` event and
   *   `EventEmitter` throws for an unlistened one. ADR-0028 § 3 records that
   *   dependency, because reverting that listener turns this into an outage and
   *   nothing in `database.ts` mentions recovery.
   *
   *   The renames third, live out of the way before the candidate takes its
   *   name. There is no transaction around them: `ALTER DATABASE` cannot run in
   *   one, so the window between them is real and is the reason the journal is
   *   written on both sides of it.
   *
   *   GRANT last, and in a `finally`, so a failure between the renames does not
   *   leave the installation unable to connect to anything.
   */
  async cutover(input: { candidateName: string; displacedName: string }): Promise<void> {
    const live = this.databaseName;
    // The candidate must not BE the live database, and the displaced name must
    // not be either — a displaced name equal to the live name would make the
    // first rename a no-op and the second one fail with the live data still in
    // place under a name the row then lies about.
    assertNotLiveTarget({ database: input.candidateName }, live);
    assertNotLiveTarget({ database: input.displacedName }, live);
    const maintenance = this.env('postgres');
    const exec = async (command: string, what: string): Promise<void> => {
      const result = await run(
        this.bin('psql'),
        ['--no-psqlrc', '--quiet', '--command', command],
        maintenance,
        60_000,
      );
      if (result.code !== 0) {
        throw new NexaError({
          kind: 'INTERNAL',
          code: PLATFORM_ERROR_CODES.BACKUP_TOOL_FAILED,
          message: `The cutover could not ${what}.`,
          details: { stderr: result.stderr.slice(0, 2000) },
        });
      }
    };

    /*
     * REVOKE from PUBLIC and from the CONNECTING ROLE.
     *
     * From PUBLIC alone is close to inert on a default installation: the
     * application connects as the database's OWNER (the image's `POSTGRES_USER`),
     * and an owner's own privileges are not what `FROM PUBLIC` removes — a
     * superuser bypasses the check outright. The first version of this revoked
     * from PUBLIC only while its comment claimed no process could re-establish a
     * session, which is the shape of claim this project keeps having to correct.
     *
     * Naming the role narrows the window for an ordinary owner. It does NOT close
     * it for a superuser, and nothing here can — which is why the rename below
     * RETRIES rather than relying on the revoke.
     */
    await exec(
      `REVOKE CONNECT ON DATABASE ${quoteIdent(live)} FROM PUBLIC`,
      'stop new connections to the live database',
    );
    await exec(
      `REVOKE CONNECT ON DATABASE ${quoteIdent(live)} FROM ${quoteIdent(this.connection.user)}`,
      'stop new connections from the application role',
    ).catch(() => undefined);

    /*
     * The rename, with a bounded retry on "is being accessed by other users".
     *
     * Between the terminate and the rename there is a real gap — one subprocess
     * spawn — and it is exactly when every pool whose connections were just
     * killed reconnects. A superuser reconnecting in that gap makes
     * `ALTER DATABASE ... RENAME TO` fail with 55006 and the whole recovery
     * refuse, for a race rather than for a fault. So each attempt re-terminates
     * and tries again, a few times, over a couple of seconds.
     *
     * The retry is bounded and it is SAFE to repeat: a rename that succeeded does
     * not run twice, because a failure is what brings us back here.
     */
    const renameWithRetry = async (from: string, to: string, what: string): Promise<void> => {
      let last: unknown = null;
      for (let attempt = 0; attempt < CUTOVER_RENAME_ATTEMPTS; attempt += 1) {
        if (attempt > 0) {
          await delay(CUTOVER_RENAME_RETRY_MS);
          await exec(
            `DO $$ BEGIN PERFORM pg_terminate_backend(pid) FROM pg_stat_activity ` +
              `WHERE datname = ${quoteLiteral(from)} AND pid <> pg_backend_pid(); END $$`,
            'disconnect the database being renamed',
          ).catch(() => undefined);
        }
        try {
          await exec(`ALTER DATABASE ${quoteIdent(from)} RENAME TO ${quoteIdent(to)}`, what);
          return;
        } catch (error) {
          last = error;
          const detail = error instanceof NexaError ? JSON.stringify(error.details) : String(error);
          // Only a live-session collision is worth retrying. Anything else — a
          // name that does not exist, a permission failure — will not improve.
          if (!detail.includes('is being accessed by other users')) throw error;
        }
      }
      throw last instanceof Error
        ? last
        : new NexaError({
            kind: 'INTERNAL',
            code: PLATFORM_ERROR_CODES.BACKUP_TOOL_FAILED,
            message: `The cutover could not ${what}.`,
          });
    };

    // Which name the data is under, for the `finally` and for the caller. It
    // starts as the live name and moves exactly once.
    let outgoingRenamed = false;
    try {
      // Terminating nothing is not an error: an installation with no other
      // session open is the easiest case this can run in, and `PERFORM` over an
      // empty result set is a no-op rather than a failure.
      await exec(
        `DO $$ BEGIN PERFORM pg_terminate_backend(pid) FROM pg_stat_activity ` +
          `WHERE datname = ${quoteLiteral(live)} AND pid <> pg_backend_pid(); END $$`,
        'disconnect the live database',
      );
      await renameWithRetry(live, input.displacedName, 'rename the outgoing database');
      outgoingRenamed = true;
      await renameWithRetry(input.candidateName, live, 'rename the restored database into place');
    } catch (error) {
      // WHICH SIDE. A failure before the first rename leaves production under its
      // own name; a failure after it leaves production under `displacedName` and
      // NOTHING bearing the live name. Those need different actions from an
      // operator, and only this function knows which happened.
      throw new CutoverError(outgoingRenamed, error);
    } finally {
      /*
       * Connectivity restored to whichever database now HOLDS THE DATA.
       *
       * The first version granted on the live name unconditionally, in a comment
       * that claimed it always prevents an installation that cannot connect to
       * its own database — and in the one window it named, after the outgoing
       * rename succeeded and the incoming one failed, no database bears the live
       * name and the GRANT fails with 3D000 while the surviving production data
       * stays REVOKED under its new name. That is the exact outage the statement
       * exists to prevent, produced by the statement itself.
       */
      const holder = outgoingRenamed ? input.displacedName : live;
      await exec(
        `GRANT CONNECT ON DATABASE ${quoteIdent(holder)} TO PUBLIC`,
        'restore connection grants',
      ).catch(() => undefined);
      await exec(
        `GRANT CONNECT ON DATABASE ${quoteIdent(holder)} TO ${quoteIdent(this.connection.user)}`,
        'restore the application role grant',
      ).catch(() => undefined);
    }
  }

  /**
   * Creates a scratch database, restores into it, checks it, and drops it.
   *
   * The pipeline's verification, now assembled from the primitives above rather
   * than holding its own copies of them. That is the whole reason they were
   * separated: a recovery needed a restore that keeps its target, and the
   * alternative was a second `pg_restore` call site — which is the shape
   * `probe-core.ts` already warns about, where the copy that silently keeps the
   * old behaviour is the unattended one.
   *
   * The name is random and prefixed, so it cannot collide with a real database
   * and is recognisable as debris if a cleanup ever fails.
   */
  async verifyRestore(dumpPath: string): Promise<VerifyOutcome> {
    const scratch = `nexa_verify_${randomBytes(8).toString('hex')}`;
    // Belt and braces: the generator cannot produce the live name, and the
    // guard says so anyway, because "cannot" is a property of today's code.
    assertNotLiveTarget({ database: scratch }, this.databaseName);

    // v0.9.7: on the dedicated `backup-verify` server when one is configured, so the
    // restore's index builds run under that container's Docker CPU and memory limits
    // instead of on the live server. Never a fallback to the live server: a dedicated
    // server that cannot be reached fails the verification, and the run with it.
    const server = this.verifyConnection;
    try {
      await this.createDatabaseOn(server, scratch);
    } catch (error) {
      throw new NexaError({
        kind: 'INTERNAL',
        code: PLATFORM_ERROR_CODES.BACKUP_VERIFICATION_FAILED,
        message:
          'A backup could not be verified: the scratch database could not be created. ' +
          'Verification is mandatory, so the run fails rather than delivering an unproven archive.',
        details: {
          reason: error instanceof Error ? error.message : String(error),
          server: this.verifiesOnDedicatedServer ? 'DEDICATED' : 'LIVE',
        },
      });
    }

    let tableCount = 0;
    let failure: string | null = null;
    let oomKilled = false;
    try {
      await this.restoreIntoEmptyOn(server, scratch, dumpPath, 'VERIFY');
      tableCount = (await this.inspectDatabaseOn(server, scratch)).tableCount;
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
      // A memory kill is not "this archive cannot be restored": it must reach the run's
      // failure code, or the scheduler's memory cooldown never applies.
      oomKilled =
        error instanceof NexaError && error.code === PLATFORM_ERROR_CODES.BACKUP_TOOL_OOM_KILLED;
    } finally {
      // `dropDatabase` records a failed drop on `leaked` itself, which the
      // cleanup stage reports. Visible, never swallowed: a scratch database left
      // behind is real debris on the operator's server.
      await this.dropDatabaseOn(server, scratch);
    }

    if (failure !== null) {
      return {
        ok: false,
        scratchDatabase: scratch,
        tableCount: 0,
        detail: failure,
        ...(oomKilled ? { oomKilled } : {}),
      };
    }
    return { ok: true, scratchDatabase: scratch, tableCount, detail: null };
  }

  /**
   * Phase 6B (ADR-0039 § 5): an EMPTY scratch database for a tenant archive's verification or
   * restore, on the same server `verifyRestore` uses (the `backup-verify` service when one is
   * configured, never a fallback to the live one), and the URL to reach it with this
   * installation's owner credentials. The name is random and prefixed; the caller drops it
   * with `dropScratchDatabase`, which records a failed drop on `leaked`.
   */
  async createScratchDatabase(): Promise<{ readonly name: string; readonly url: string }> {
    const name = `nexa_tarc_${randomBytes(8).toString('hex')}`;
    // `TENANT_SCRATCH_DATABASE` is this shape: `dropAbandonedScratchDatabases` recognises it.
    assertNotLiveTarget({ database: name }, this.databaseName);
    await this.createDatabaseOn(this.verifyConnection, name);
    const url = new URL(this.options.databaseUrl);
    url.hostname = this.verifyConnection.host;
    url.port = this.verifyConnection.port;
    url.pathname = `/${encodeURIComponent(name)}`;
    return { name, url: url.toString() };
  }

  async dropScratchDatabase(name: string): Promise<{ dropped: boolean }> {
    return this.dropDatabaseOn(this.verifyConnection, name);
  }

  /** Scratch databases whose DROP failed. Read by the cleanup stage. */
  readonly leaked: string[] = [];

  /**
   * Security review of PR #447, finding 2: a tenant archive or restore whose process was KILLED
   * leaves its `nexa_tarc_<16 hex>` scratch database — a plaintext copy of a tenant — on the
   * verify server, and nothing else ever drops it. The caller runs this only inside an
   * admitted EXCLUSIVE heavy job, when no other archive or restore can own one; and each
   * database is dropped WITHOUT `FORCE`, so one that still has a session (a live owner after
   * all) is refused by PostgreSQL and reported in `survived`, never cut off. The name is matched
   * exactly: no other database, the live one least of all, is ever a candidate.
   */
  async dropAbandonedScratchDatabases(): Promise<{
    readonly dropped: readonly string[];
    readonly survived: readonly string[];
  }> {
    const listed = await run(
      this.bin('psql'),
      [
        '--no-psqlrc',
        '--quiet',
        '--tuples-only',
        '--no-align',
        '--command',
        `SELECT datname FROM pg_database WHERE datname ~ '${TENANT_SCRATCH_DATABASE.source}' ORDER BY datname`,
      ],
      this.env('postgres', this.verifyConnection),
      60_000,
    ).catch(() => null);
    if (listed === null || listed.code !== 0) {
      return {
        dropped: [],
        survived: ['tenant scratch databases: the verify server was not listed'],
      };
    }
    const dropped: string[] = [];
    const survived: string[] = [];
    for (const name of listed.stdout.split('\n').map((line) => line.trim())) {
      if (!TENANT_SCRATCH_DATABASE.test(name) || name === this.databaseName) continue;
      const outcome = await run(
        this.bin('psql'),
        ['--no-psqlrc', '--quiet', '--command', `DROP DATABASE IF EXISTS ${quoteIdent(name)}`],
        this.env('postgres', this.verifyConnection),
        60_000,
      ).catch(() => null);
      if (outcome !== null && outcome.code === 0) dropped.push(name);
      else survived.push(name);
    }
    return { dropped, survived };
  }

  /**
   * The operator's restore, from the CLI, into a database they name.
   *
   * Unchanged in behaviour and now one line, because `restoreIntoEmpty` is the
   * behaviour: the live-target refusal, the emptiness check and the
   * `--exit-on-error` restore were always the same three things the pipeline
   * needed, and having them in two places was how they would have come to
   * differ.
   */
  async restoreInto(target: RestoreTarget, dumpPath: string): Promise<void> {
    await this.restoreIntoEmpty(target.database, dumpPath);
  }
}

/**
 * A string literal for a `psql --command`, quoted and escaped.
 *
 * Used for the one place a VALUE rather than an identifier has to be
 * interpolated: `pg_stat_activity.datname = '<live>'`. The database name comes
 * from `DATABASE_URL`, which is the installation's own configuration and not
 * caller input — so this is the same belt-and-braces as `quoteIdent`, and for the
 * same reason: a quoted literal built by concatenation stops being safe the day
 * the value's provenance changes, and the provenance is not visible from here.
 */
function quoteLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/**
 * Refuses to restore over the database this installation is running on.
 *
 * The one rule in this module that exists purely to prevent a catastrophe
 * rather than to detect one. Verification restores into a database it creates
 * seconds earlier, and the operator's restore command takes an explicit target
 * with no default — but "there is no way to pass the live name" is a property
 * of the current call sites, and this is a property of the operation.
 *
 * Compared by NAME against the configured `DATABASE_URL`'s database, which is
 * what both paths connect to. It cannot catch a target that is the same
 * database reached under a different name through a different host, and saying
 * so is more useful than implying a completeness this cannot have: an operator
 * restoring across hosts is responsible for where they point it.
 */
export function assertNotLiveTarget(target: { database: string }, liveDatabase: string): void {
  if (target.database === liveDatabase) {
    throw new NexaError({
      kind: 'VALIDATION',
      code: PLATFORM_ERROR_CODES.BACKUP_UNSAFE_RESTORE_TARGET,
      message:
        `Refusing to restore into "${target.database}": that is the database this installation ` +
        'is running on. A restore overwrites; name a different, empty database.',
      details: { target: target.database },
    });
  }
}
