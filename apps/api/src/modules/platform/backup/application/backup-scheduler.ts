import type { Clock } from '@nexa/contracts';
import { LoopProgress } from '../../../../infrastructure/lifecycle/loop-progress.js';
import { latestDailySlot } from './backup-schedule.js';
import { BACKUP_RETRY_LOOKBACK, backupRetryHold } from './backup-retry-policy.js';
import type { BackupRunRepository } from './ports.js';
import type { HeavyJobGate } from '../../capacity/application/heavy-job-gate.js';
import type { BackupService } from './backup.service.js';
import { guardedTick } from '../../../../infrastructure/lifecycle/loop-guard.js';

/** Re-exported from the retry policy, where the hour is now one rule among the backoff's. */
export { BACKUP_MEMORY_FAILURE_COOLDOWN_MS } from './backup-retry-policy.js';

/** Why a due backup has not started yet: no memory for it, or another heavy job runs. */
export interface BackupWait {
  readonly reason: 'LOW_MEMORY' | 'QUEUED';
  /** The first tick of this wait. */
  readonly since: Date;
}

/**
 * Takes a backup on a schedule, in the worker role.
 *
 * Deliberately thin: it decides WHEN, and `BackupService.run` decides
 * everything else. There is no scheduled variant of the pipeline, no scheduled
 * variant of the lock and no scheduled variant of the verification — the
 * trigger is a recorded field and nothing branches on it. A separate scheduled
 * path is how the unattended backup, which is the one that matters, comes to
 * differ from the manual one, which is the one somebody watches.
 *
 * DUE IS COMPUTED FROM THE LAST SUCCESSFUL RUN, not from this process's start.
 * A worker that restarts every twenty minutes would otherwise take a backup
 * every twenty minutes, and a failing run would reset the clock as though it
 * had worked. The state is in the table, so a restart resumes rather than
 * restarts, and two replicas ticking at once contend on the lock rather than on
 * a decision either of them made. Because a failure does not move it, a failed
 * scheduled run is followed by the backoff in `backup-retry-policy.ts` (30 m, 1 h,
 * 2 h, then the next slot), never by the next tick (Round 8, B4).
 *
 * WHETHER AND HOW OFTEN are asked on every tick (spec §13.2), of the settings
 * registry with the environment as the default — so the Web Admin's switch takes
 * effect within one tick, with no restart, and a worker started with the schedule
 * "off" still picks it up when an operator turns it on. That is also why this loop
 * is always started: a disabled schedule is a tick that decides nothing is due,
 * not a loop that does not exist.
 */
export interface BackupSchedulerDeps {
  /**
   * Phase 6A PR-2: the installation-wide heavy-job queue. A scheduled backup that is not
   * admitted (another heavy job runs, or free memory is below the owner's floor) keeps its
   * place and asks again on the next tick. Absent: no queue.
   */
  readonly heavyJobs?: Pick<HeavyJobGate, 'attempt' | 'finish' | 'hold'>;
  /** The tenant a scheduled backup is queued for: the installation's. */
  readonly installationTenantId?: () => string | null;
  readonly service: BackupService;
  readonly runs: BackupRunRepository;
  /**
   * Whether a recovery currently holds the installation.
   *
   * A question rather than a repository, so the backup module does not depend on
   * the recovery module — the same shape `InstallationWriteGate` uses, and for
   * the same reason.
   */
  readonly quiesced: () => Promise<boolean>;
  readonly clock: Clock;
  /**
   * The schedule in force NOW: on/off, and how long after the last successful backup
   * the next one is due. `BackupSchedulePolicy.effective` in production.
   */
  readonly schedule: () => Promise<{
    readonly enabled: boolean;
    readonly intervalMs: number;
    /** `HH:MM` (Asia/Tehran): due once per day at that time instead of every `intervalMs`. */
    readonly dailyTime?: string | null;
  }>;
  /** How often to ask. Much shorter than the interval; asking is cheap. */
  readonly tickIntervalMs: number;
  /**
   * When the lease of the run this process is executing was last refreshed
   * (`BackupService.leaseHeartbeatAt`), or null. While a run is in flight the scheduler
   * is working exactly as long as that heartbeat is: no fixed budget, because the
   * checksum, encrypt and decrypt stages stream the whole database with no timeout of
   * their own, and a budget sized for an average installation reports a large one
   * stalled (Codex review of PR #142, finding 5).
   */
  readonly runHeartbeatAt: () => number | null;
  /**
   * How long a run's heartbeat may be silent before it is not alive:
   * `BACKUP_LEASE_STALE_AFTER_MS`, the same window after which another process would
   * reclaim the run as abandoned. Health and reclamation cannot then disagree.
   */
  readonly runStaleAfterMs: number;
  /**
   * Closes runs whose lease went stale (`BackupService.reclaimAbandoned`), on EVERY tick —
   * schedule on or off, due or not (2026-11-13). Before, only the next backup's start did, so
   * a run whose process died showed its last stage until somebody took another backup: on the
   * owner's test server a manual backup read DUMP for almost two hours. Absent: not here.
   */
  readonly reclaimAbandoned?: () => Promise<number>;
  readonly logger: {
    info(context: Record<string, unknown>, message: string): void;
    warn(context: Record<string, unknown>, message: string): void;
    error(context: Record<string, unknown>, message: string): void;
  };
}

export class BackupScheduler {
  private timer: NodeJS.Timeout | null = null;
  /**
   * Guards against a tick starting while the previous one is still running.
   *
   * The database lock already makes a second concurrent backup impossible — across
   * processes and replicas, by the partial unique index. This stops the process from
   * stacking awaited ticks behind a dump that takes longer than the tick interval, and
   * it is what keeps the immediate tick `start()` fires from overlapping the first timer
   * tick: whichever arrives second returns at once.
   */
  private ticking = false;
  /**
   * Whether ticks are completing, measured by the shared `LoopProgress` (spec §14).
   *
   * The clock starts at `start()`, so a worker that has just booted is healthy for one
   * slack window before any tick has completed — the absence of progress three seconds
   * after start is not evidence of failure. Before this, `lastTickAt` began null and
   * `isFresh` answered false until the first tick, which `setInterval` delivered one
   * whole `BACKUP_TICK_MS` (five minutes) after start: longer than the container health
   * check waits, so a fresh deploy with backups on reported the worker unhealthy, and the
   * production workaround was `BACKUP_TICK_MS=30000`. That workaround is no longer needed
   * — and `start()` also runs a first tick at once, so progress is normally recorded
   * within seconds rather than merely tolerated.
   */
  private readonly progress: LoopProgress;
  /** When the backup run this process is waiting on began, or null when none is. */
  private runStartedAt: number | null = null;
  /** The failed run the last "held back" line was about, so a hold is logged once. */
  private lastHeldFor: string | null = null;
  /** This scheduler's place in the heavy-job queue, kept between ticks while it waits. */
  private heavyTicket: string | null = null;
  /** The wait in the heavy-job queue as the last tick found it; null when nothing waits. */
  private heavyWait: BackupWait | null = null;

  constructor(private readonly deps: BackupSchedulerDeps) {
    this.progress = new LoopProgress(deps.tickIntervalMs);
  }

  start(): void {
    if (this.timer !== null) return;
    this.progress.begin(this.deps.clock.now().getTime());
    const tick = guardedTick('backup-scheduler', () => this.tick(), this.deps.logger);
    this.timer = setInterval(tick, this.deps.tickIntervalMs);
    this.timer.unref();
    // The immediate, safe initial check (spec §14): asks the table whether a backup is
    // due rather than waiting a whole tick interval to find out. Safe to fire beside the
    // timer — `ticking` makes the second one return — and beside another replica — the
    // partial unique index makes the second one BUSY.
    tick();
  }

  stop(): void {
    if (this.timer === null) return;
    clearInterval(this.timer);
    this.timer = null;
    this.progress.end();
  }

  /**
   * Whether the scheduler is doing its job, for the worker's health check.
   *
   * Progress-based, not existence-based: a scheduler whose ticks are all throwing has a
   * live timer and is not working. Three tick intervals of slack, so one slow tick is not
   * an outage — and a run in flight is working for as long as its lease heartbeat is,
   * so a two-hour dump does not make the worker unhealthy at minute sixteen, and a run
   * whose heartbeat has stopped does.
   */
  isFresh(nowMs: number): boolean {
    if (this.runStartedAt !== null) {
      // Alive while its lease is: the later of the run's start and its last heartbeat.
      const beat = Math.max(this.runStartedAt, this.deps.runHeartbeatAt() ?? 0);
      return nowMs - beat <= this.deps.runStaleAfterMs;
    }
    return this.progress.isFresh(nowMs);
  }

  /**
   * The heavy-job queue's answer: the ticket to hand back when the run ends, null when no
   * queue is wired, or false when the backup must wait for a later tick.
   */
  private async admitHeavyJob(): Promise<string | null | false> {
    const tenantId = this.deps.installationTenantId?.() ?? null;
    if (this.deps.heavyJobs === undefined || tenantId === null) return null;
    const admission = await this.deps.heavyJobs.attempt('BACKUP', tenantId, this.heavyTicket);
    this.heavyTicket = admission.ticketId;
    if (admission.granted) {
      this.heavyWait = null;
      return admission.ticketId;
    }
    // Said once per wait and once more when its reason changes, never once per tick.
    if (this.heavyWait?.reason !== admission.reason) {
      this.deps.logger.info(
        {
          reason: admission.reason,
          availableMemoryBytes: admission.availableMemoryBytes,
          containerHeadroomBytes: admission.containerHeadroomBytes,
        },
        'scheduled backup waits in the heavy-job queue; it starts on a later tick',
      );
    }
    this.heavyWait = {
      reason: admission.reason,
      since: this.heavyWait?.since ?? this.deps.clock.now(),
    };
    return false;
  }

  /** Why the due backup has not started, for the overdue alert; null when none waits. */
  waiting(): BackupWait | null {
    return this.heavyWait;
  }

  /** Never stops the tick: a reclaim that cannot run now runs on the next one. */
  private async reclaimAbandoned(): Promise<void> {
    if (this.deps.reclaimAbandoned === undefined) return;
    try {
      await this.deps.reclaimAbandoned();
    } catch (error: unknown) {
      this.deps.logger.error(
        { err: error instanceof Error ? error.message : String(error) },
        'could not close abandoned backup runs on this tick; the next tick tries again',
      );
    }
  }

  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      await this.reclaimAbandoned();
      const schedule = await this.deps.schedule();
      if (!schedule.enabled) {
        // Off is a decision, not a fault: the tick completed and found nothing to do.
        this.heavyWait = null;
        this.progress.record(this.deps.clock.now().getTime());
        return;
      }

      const now = this.deps.clock.now();
      const last = await this.deps.runs.lastSucceededAt();
      // A never-backed-up installation is due immediately. That is the correct
      // reading of "no backup exists", and it is also what makes the first run
      // after an install happen without anybody remembering to ask for one.
      const due =
        last === null
          ? true
          : schedule.dailyTime !== undefined && schedule.dailyTime !== null
            ? last.getTime() < latestDailySlot(now, schedule.dailyTime).getTime()
            : now.getTime() >= last.getTime() + schedule.intervalMs;
      if (!due) {
        // Another trigger (a manual run, the other replica) took the backup this one waited for.
        this.heavyWait = null;
        this.progress.record(now.getTime());
        return;
      }

      /*
       * NOT IN A RETRY STORM (Round 8, B4). A failure never resets the due clock, so
       * without this every tick after a failed run — five minutes, `BACKUP_TICK_MS` —
       * found the backup still due and dumped again into the same wall: the full disk
       * that failed it, the memory that killed it. The policy and its reasons are in
       * `backup-retry-policy.ts`; the scheduler only obeys it.
       */
      const hold = backupRetryHold({
        now,
        rows: await this.deps.runs.latest(BACKUP_RETRY_LOOKBACK),
        lastSucceededAt: last,
        intervalMs: schedule.intervalMs,
        dailyTime: schedule.dailyTime ?? null,
      });
      if (hold !== null) {
        // Said once per failure, not once per tick: a two-hour hold is 24 ticks.
        if (this.lastHeldFor !== hold.newest.id) {
          this.lastHeldFor = hold.newest.id;
          this.deps.logger.info(
            {
              backupId: hold.newest.id,
              code: hold.newest.failureCode,
              failures: hold.failures,
              reason: hold.reason,
              notBefore: hold.notBefore.toISOString(),
            },
            'scheduled backup held back after a failed run',
          );
        }
        this.progress.record(now.getTime());
        return;
      }

      /*
       * NOT DURING A RECOVERY.
       *
       * `backup_runs` is written on the database handle rather than through the
       * unit of work, so no backup write passes either quiesce chokepoint — the
       * gate cannot stop this one, and the operator's own button is checked at
       * its surface for exactly that reason. The scheduler is the caller that
       * needs the check MORE, because nobody is watching it.
       *
       * The window is real and small: the recovery's own pre-restore backup
       * releases the one-at-a-time lock as it finishes, and the executor moves to
       * QUIESCING immediately after. A scheduler tick landing between those two
       * starts a full dump against a database that is about to be renamed out
       * from under it — killed mid-`pg_dump` by the cutover's terminate, or worse
       * surviving into a stage whose conditional writes then match nothing in the
       * restored database, delivering an archive to Telegram with no run row
       * behind it.
       *
       * An earlier comment on `BackupAdminService.run` justified leaving the
       * scheduler unchecked by saying it is the pre-restore backup's own path.
       * It is not: the executor calls `BackupService.run('PRE_RESTORE')` directly.
       */
      if (await this.deps.quiesced()) {
        this.deps.logger.info({}, 'scheduled backup skipped; a recovery holds the installation');
        this.progress.record(now.getTime());
        return;
      }

      const ticket = await this.admitHeavyJob();
      if (ticket === false) {
        this.progress.record(now.getTime());
        return;
      }
      const release = ticket === null ? null : this.deps.heavyJobs?.hold(ticket);
      this.runStartedAt = now.getTime();
      const outcome = await this.deps.service.run('SCHEDULED').finally(async () => {
        release?.();
        if (ticket !== null) {
          this.heavyTicket = null;
          await this.deps.heavyJobs
            ?.finish(ticket)
            .catch((error: unknown) =>
              this.deps.logger.error(
                { err: error instanceof Error ? error.message : String(error) },
                'the scheduled backup could not hand its heavy-job slot back; its lease will',
              ),
            );
        }
      });
      if (outcome.kind === 'BUSY') {
        // Two replicas, one lock. Expected on every rolling update, and not a
        // problem: the other one is taking the backup.
        this.deps.logger.info(
          { holder: outcome.holder.id, since: outcome.holder.startedAt.toISOString() },
          'scheduled backup skipped; another process holds the backup lock',
        );
      } else if (outcome.run.state === 'FAILED') {
        this.deps.logger.error(
          { backupId: outcome.run.id, stage: outcome.run.stage, code: outcome.run.failureCode },
          'scheduled backup failed',
        );
      } else {
        this.deps.logger.info(
          { backupId: outcome.run.id, delivery: outcome.run.deliveryState },
          'scheduled backup completed',
        );
      }
      this.progress.record(this.deps.clock.now().getTime());
    } catch (error) {
      // Never swallowed, and never fatal to the loop: a tick that throws must
      // not stop the scheduler, or one transient database error ends scheduled
      // backups for the life of the process. Progress is deliberately NOT
      // recorded, so a run of failing ticks makes the health check say so.
      this.deps.logger.error(
        { reason: error instanceof Error ? error.message : String(error) },
        'backup scheduler tick failed',
      );
    } finally {
      this.runStartedAt = null;
      this.ticking = false;
    }
  }
}
