import {
  SUPPORT_AI_GENERATIONS_PER_JOB,
  SUPPORT_AI_LIMITS,
  SUPPORT_AI_VISION_FETCH_TIMEOUT_MS,
  SUPPORT_AI_VISION_MAX_IMAGES,
  type SupportAiJobKind,
  type TenantContext,
  type TenantId,
} from '@nexa/contracts';
import { loggableError } from '../../../../infrastructure/logging/loggable-error.js';
import { LoopProgress } from '../../../../infrastructure/lifecycle/loop-progress.js';
import { assistantDispatchEnded } from './support-ai-attempt-capacity.js';
import type { SupportAssistService } from './support-assist.service.js';
import type { SupportAutoReplyService } from './support-auto-reply.service.js';
import type { SupportTicketAiService } from './support-ticket-ai.service.js';
import type { SupportLearningService } from '../../support-knowledge/application/support-learning.service.js';
import {
  SUPPORT_ASSISTANT_WATCH_INTERVAL_MS,
  type SupportAssistantLiveness,
} from './assistant-watch.js';
import { guardedTick } from '../../../../infrastructure/lifecycle/loop-guard.js';
import {
  forEachLoopTenant,
  type LoopTenantScope,
} from '../../../../infrastructure/lifecycle/tenant-pass.js';
import type { SupportHandoffRateAlert } from './handoff-rate-alert.js';
import { isUnreadableSecretError } from '../../../../infrastructure/lifecycle/unreadable-secret.js';

export const ASSISTANT_INTERVAL_MS = 2_000;
/** The bounds a job's worst case is derived from. */
export interface AssistantJobBounds {
  /** Fallbacks after the primary step. */
  readonly maxFallbacks: number;
  /** The longest provider timeout the configuration allows. */
  readonly providerTimeoutMs: number;
  /** TB6: customer images fetched per job, each in two Telegram legs (`getFile`, the file). */
  readonly visionMaxImages: number;
  readonly visionFetchTimeoutMs: number;
  /**
   * Phase 4 PR-1 (review of PR #365): how many times one job may walk the provider chain — the
   * first answer, and ONE regeneration after a refused or repeated reply.
   */
  readonly generations: number;
}

/**
 * The worst case of producing ONE job: every step of the chain (the primary and up to
 * `maxFallbacks` fallbacks) timing out at the longest timeout the configuration allows, on
 * every generation the job may make (Phase 4 PR-1: the answer and one regeneration), after
 * every image download has spent both of its legs' timeouts (PR #201 review, N2).
 */
export function assistantJobWorstCaseMs(bounds: AssistantJobBounds): number {
  return (
    bounds.generations * (1 + bounds.maxFallbacks) * bounds.providerTimeoutMs +
    bounds.visionMaxImages * 2 * bounds.visionFetchTimeoutMs
  );
}

/**
 * A claimed job is leased for its worst case plus a margin (the context build, the transcript
 * read and the result write), so a second replica never re-claims a job still being produced
 * (PR #200 review, finding 4). Derived, so raising a bound raises the lease with it.
 */
export function assistantLeaseMs(bounds: AssistantJobBounds): number {
  return assistantJobWorstCaseMs(bounds) + 2 * 60_000;
}

export const ASSISTANT_JOB_BOUNDS: AssistantJobBounds = {
  maxFallbacks: SUPPORT_AI_LIMITS.maxFallbacks,
  providerTimeoutMs: SUPPORT_AI_LIMITS.timeoutMs.max,
  visionMaxImages: SUPPORT_AI_VISION_MAX_IMAGES,
  visionFetchTimeoutMs: SUPPORT_AI_VISION_FETCH_TIMEOUT_MS,
  generations: SUPPORT_AI_GENERATIONS_PER_JOB,
};
export const ASSISTANT_JOB_WORST_CASE_MS = assistantJobWorstCaseMs(ASSISTANT_JOB_BOUNDS);
export const ASSISTANT_LEASE_MS = assistantLeaseMs(ASSISTANT_JOB_BOUNDS);
/** Jobs per pass, claimed and produced ONE at a time. */
export const ASSISTANT_BATCH = 4;
/** A job claimed this many times without a result is failed rather than retried for ever. */
export const ASSISTANT_MAX_ATTEMPTS = 3;
/** TB8: learning jobs per pass. Lower than drafts: nobody is waiting on a lesson. */
export const ASSISTANT_LEARNING_BATCH = 2;
const RETENTION_INTERVAL_MS = 10 * 60_000;
/** Phase 4 PR-1 item 9: how often the handoff-rate alert is evaluated. */
export const HANDOFF_RATE_INTERVAL_MS = 10 * 60_000;

/**
 * TB5 — the `assistant` process role's loop (ADR-0034 §7).
 *
 * Provider calls are outbound HTTPS with decrypted third-party keys and multi-second latency;
 * they run HERE, never in the api (a request thread) or the worker (the notification lanes),
 * for the reason the provisioner and the monitor are their own roles. The loop claims one
 * QUEUED job at a time with a lease, produces it OUTSIDE any transaction, and records the
 * result with a conditional write — a job discarded meanwhile is never resurrected. Every
 * write (claim, result, retention) checks scope activity in its own transaction.
 */
export class AssistantLoop {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private stopping = false;
  private drain = new AbortController();
  private readonly runningTenants = new Set<TenantId>();
  private readonly concurrency: number;
  /**
   * When the retention, the liveness proof and the handoff-rate check last ran, PER TENANT
   * (Phase 6A PR-6): one loop serves every active bot, and one bot's pass must never
   * consume another bot's due time.
   */
  private readonly due = new Map<
    TenantId,
    { lastRetentionAt: number; lastAliveAt: number; lastHandoffRateAt: number }
  >();
  private readonly lastTurnAt = new Map<TenantId, number>();
  private reportedNoScope = false;
  private nextBudgetSweepAt = 0;
  private readonly progress: LoopProgress;

  constructor(
    private readonly assist: Pick<
      SupportAssistService,
      'claimNext' | 'produce' | 'abandon' | 'purgeExpired'
    > &
      Partial<Pick<SupportAssistService, 'releaseFinishedClaim' | 'releaseInterruptedClaim'>>,
    private readonly options: {
      /** TB7: the producer of AUTO_DECISION jobs. Without it, such a job is never claimed. */
      readonly auto?: Pick<SupportAutoReplyService, 'produce' | 'giveUp'> &
        Partial<Pick<SupportAutoReplyService, 'recoverFromException'>>;
      /**
       * Phase 4 PR-4: the producer of TICKET jobs (`support_ai_ticket_jobs`). A table, a claim and
       * a producer of their own: a ticket job is never claimed by, or produced as, a Business
       * one. Without it, no ticket job is ever claimed.
       */
      readonly tickets?: Pick<
        SupportTicketAiService,
        'claimNext' | 'produce' | 'giveUp' | 'recoverFromException'
      > &
        Partial<Pick<SupportTicketAiService, 'releaseFinishedClaim' | 'releaseInterruptedClaim'>>;
      /** Phase 4 PR-1 item 9: the handoff-rate alert, checked every `HANDOFF_RATE_INTERVAL_MS`. */
      readonly handoffRate?: Pick<SupportHandoffRateAlert, 'check'>;
      /** TB8: the producer of learning jobs. Without it, no learning job is ever claimed. */
      readonly learning?: Pick<SupportLearningService, 'runDue' | 'purge'>;
      /** D5: closes the worker's "assistant stalled" condition once a pass completes. */
      readonly liveness?: Pick<SupportAssistantLiveness, 'alive'>;
      /** Phase 6A PR-6: every active tenant's pass (`TenantFanOut`), or one fixed scope. */
      readonly scope: LoopTenantScope;
      readonly concurrency?: number;
      readonly perChannelBatch?: number;
      readonly settleExpiredBudget?: () => Promise<boolean>;
      readonly autoCloseTickets?: (scope: TenantContext) => Promise<number>;
      readonly noteDispatch?: (scope: TenantContext) => Promise<void>;
      readonly runDispatch?: (
        scope: TenantContext,
        invoke: (stillHeld: () => Promise<boolean>) => Promise<void>,
        stop: AbortSignal,
      ) => Promise<void>;
      readonly drainTimeoutMs?: number;
      readonly intervalMs: number;
      readonly now: () => Date;
      readonly logger: {
        info: (context: Record<string, unknown>, message: string) => void;
        error: (context: Record<string, unknown>, message: string) => void;
      };
    },
  ) {
    this.concurrency = options.concurrency ?? 1;
    // Progress is recorded after every job, and one job can take its worst case: a window
    // sized to the tick cadence (6 s) reported a working assistant as dead during any real
    // provider call (PR #200 review, finding 3). Sized like the incident scheduler's.
    this.progress = new LoopProgress(Math.max(options.intervalMs * 3, ASSISTANT_LEASE_MS), 1);
  }

  isFresh(nowMs: number): boolean {
    return this.progress.isFresh(nowMs);
  }

  private stateOf(tenantId: TenantId): {
    lastRetentionAt: number;
    lastAliveAt: number;
    lastHandoffRateAt: number;
  } {
    let state = this.due.get(tenantId);
    if (state === undefined) {
      state = { lastRetentionAt: 0, lastAliveAt: 0, lastHandoffRateAt: 0 };
      this.due.set(tenantId, state);
    }
    return state;
  }

  private async stampDispatch(scope: TenantContext): Promise<void> {
    try {
      await this.options.noteDispatch?.(scope);
    } catch (error: unknown) {
      this.options.logger.error(
        { err: loggableError(error) },
        'assistant: dispatch time was not recorded',
      );
    }
  }

  private async release(finished: () => Promise<void> | undefined): Promise<void> {
    try {
      await finished();
    } catch (error: unknown) {
      this.options.logger.error(
        { err: loggableError(error) },
        'assistant: finished claim could not be released',
      );
    }
  }

  private async runTenant(
    scope: TenantContext,
    run: (stillHeld: () => Promise<boolean>) => Promise<void>,
  ): Promise<void> {
    if (this.options.runDispatch === undefined) await run(() => Promise.resolve(true));
    else await this.options.runDispatch(scope, run, this.drain.signal);
  }

  private startTenant(
    scope: TenantContext,
    run: (stillHeld: () => Promise<boolean>) => Promise<void>,
  ): void {
    this.runningTenants.add(scope.tenantId);
    // A slow provider keeps its own slot. A future tick can fill any slot released
    // by a different tenant, and shutdown still waits for every outstanding dispatch.
    void this.runTenant(scope, run)
      .then(() => this.progress.record(this.options.now().getTime()))
      .catch((error: unknown) => {
        if (!isUnreadableSecretError(error)) {
          this.options.logger.error(
            { err: loggableError(error), tenantId: scope.tenantId },
            'assistant: tenant dispatch failed',
          );
        }
      })
      .finally(() => this.runningTenants.delete(scope.tenantId));
  }

  private busy(): boolean {
    return this.running || this.runningTenants.size > 0;
  }

  start(): void {
    if (this.timer !== null || (this.stopping && this.busy())) return;
    this.stopping = false;
    if (this.drain.signal.aborted) this.drain = new AbortController();
    this.progress.begin(this.options.now().getTime());
    this.timer = setInterval(
      guardedTick('assistant', () => this.tick(), this.options.logger),
      this.options.intervalMs,
    );
    this.timer.unref?.();
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    const deadline = this.busy()
      ? setTimeout(() => this.drain.abort(), this.options.drainTimeoutMs ?? 5_000)
      : undefined;
    try {
      while (this.busy()) await new Promise((resolve) => setTimeout(resolve, 10));
    } finally {
      clearTimeout(deadline);
      this.progress.end();
    }
  }

  /** One pass. Public so a test drives exactly one. */
  async tick(): Promise<void> {
    const availableSlots = this.concurrency - this.runningTenants.size;
    if (this.running || this.stopping || availableSlots === 0) return;
    this.running = true;
    try {
      const nowMs = this.options.now().getTime();
      if (this.options.settleExpiredBudget !== undefined && nowMs >= this.nextBudgetSweepAt) {
        this.nextBudgetSweepAt = nowMs + 60_000;
        try {
          for (let count = 0; count < 50 && !this.stopping; count += 1) {
            if (!(await this.options.settleExpiredBudget())) break;
          }
        } catch (error: unknown) {
          this.options.logger.error(
            { err: loggableError(error) },
            'assistant: expired budget sweep failed',
          );
        }
      }
      // Once per tenant (Phase 6A PR-6), each its own bounded batch in its own scope.
      const processTenant = async (scope: TenantContext) => {
        if (this.stopping) return;
        const run = async (lease: () => Promise<boolean>) => {
          const interrupted = () => this.drain.signal.aborted || assistantDispatchEnded();
          const canClaim = async () =>
            !this.stopping && !interrupted() && (await lease()) && !this.stopping && !interrupted();
          const state = this.stateOf(scope.tenantId);
          const auto = this.options.auto;
          // TB7: an AUTO_DECISION job is claimed only when its producer is wired.
          const kinds: readonly SupportAiJobKind[] =
            auto === undefined ? ['ASSIST_DRAFT'] : ['ASSIST_DRAFT', 'AUTO_DECISION'];
          const counts: Record<string, number> = {};
          let claimed = 0;
          const batch = this.options.perChannelBatch ?? ASSISTANT_BATCH;
          while (claimed < batch && (await canClaim())) {
            const at = this.options.now();
            const job = await this.assist.claimNext(
              scope,
              at,
              new Date(at.getTime() + ASSISTANT_LEASE_MS),
              kinds,
            );
            if (job === null) break;
            claimed += 1;
            // Phase 4 PR-1 item 8: one job that throws never ends the pass. The error is logged, an
            // automatic job is released for one retry (then handed off), and the next job runs.
            let result: string;
            try {
              await this.stampDispatch(scope);
              if (job.kind === 'AUTO_DECISION' && auto !== undefined) {
                // A job that keeps dying mid-call is repeated failure: it hands off, never loops.
                result =
                  job.attempts > ASSISTANT_MAX_ATTEMPTS
                    ? await auto.giveUp(scope, job)
                    : await auto.produce(scope, job);
              } else {
                // `attempts` already counts this claim: a job that keeps dying mid-call fails instead.
                result =
                  job.attempts > ASSISTANT_MAX_ATTEMPTS
                    ? await this.assist.abandon(scope, job)
                    : await this.assist.produce(scope, job);
              }
            } catch (error: unknown) {
              // An unreadable AI key is reported once per kind (`UnreadableSecretReporter`).
              if (!isUnreadableSecretError(error)) {
                this.options.logger.error(
                  { err: loggableError(error), jobId: job.id },
                  'assistant: a job failed',
                );
              }
              result = 'exception';
              if (
                !interrupted() &&
                job.kind === 'AUTO_DECISION' &&
                auto?.recoverFromException !== undefined
              ) {
                try {
                  await auto.recoverFromException(scope, job);
                } catch (recovery: unknown) {
                  this.options.logger.error(
                    { err: recovery, jobId: job.id },
                    'assistant: a failed job could not be released',
                  );
                }
              }
            }
            if (interrupted()) {
              await this.release(() => this.assist.releaseInterruptedClaim?.(scope, job));
              await this.release(() => this.assist.releaseFinishedClaim?.(scope, job));
            } else if (result === 'GONE' || result === 'exception') {
              await this.release(() => this.assist.releaseFinishedClaim?.(scope, job));
            }
            counts[result] = (counts[result] ?? 0) + 1;
            this.progress.record(this.options.now().getTime());
            // A stopped tenant: the job was left untouched, and so is the rest of the pass.
            if (result === 'INACTIVE') break;
          }
          // Phase 4 PR-4: ticket jobs, claimed and produced ONE at a time like the conversations'.
          const tickets = this.options.tickets;
          if (tickets !== undefined) {
            let ticketClaimed = 0;
            while (ticketClaimed < batch && (await canClaim())) {
              const at = this.options.now();
              const job = await tickets.claimNext(
                scope,
                at,
                new Date(at.getTime() + ASSISTANT_LEASE_MS),
              );
              if (job === null) break;
              ticketClaimed += 1;
              claimed += 1;
              let result: string;
              try {
                await this.stampDispatch(scope);
                result =
                  job.attempts > ASSISTANT_MAX_ATTEMPTS
                    ? await tickets.giveUp(scope, job)
                    : await tickets.produce(scope, job);
              } catch (error: unknown) {
                this.options.logger.error(
                  { err: loggableError(error), jobId: job.id },
                  'assistant: a ticket job failed',
                );
                result = 'exception';
                try {
                  if (!interrupted()) await tickets.recoverFromException(scope, job);
                } catch (recovery: unknown) {
                  this.options.logger.error(
                    { err: recovery, jobId: job.id },
                    'assistant: a failed ticket job could not be released',
                  );
                }
              }
              if (interrupted()) {
                await this.release(() => tickets.releaseInterruptedClaim?.(scope, job));
                await this.release(() => tickets.releaseFinishedClaim?.(scope, job));
              } else if (result === 'GONE' || result === 'exception') {
                await this.release(() => tickets.releaseFinishedClaim?.(scope, job));
              }
              counts[`ticket_${result}`] = (counts[`ticket_${result}`] ?? 0) + 1;
              this.progress.record(this.options.now().getTime());
              if (result === 'INACTIVE') break;
            }
          }
          // TB8: learning jobs, after the conversations' own jobs — a customer waits on those. ONE
          // per claim, each leased from the moment it is claimed (TB5 review, finding 4): a batch
          // leased up front would wait out its lease behind its sibling's provider call.
          const learning = this.options.learning;
          let learned = 0;
          if (learning !== undefined) {
            for (
              let pass = 0;
              pass < Math.min(batch, ASSISTANT_LEARNING_BATCH) && (await canClaim());
              pass += 1
            ) {
              const at = this.options.now();
              const learningCounts = await learning.runDue(scope, {
                now: at,
                leaseUntil: new Date(at.getTime() + ASSISTANT_LEASE_MS),
                limit: 1,
                stop: this.drain.signal,
              });
              let ran = 0;
              for (const [label, n] of Object.entries(learningCounts)) {
                counts[label] = (counts[label] ?? 0) + n;
                ran += n;
              }
              if (ran === 0) break;
              learned += ran;
              this.progress.record(this.options.now().getTime());
            }
          }
          if (this.stopping || interrupted()) return;
          const now = this.options.now();
          if (
            this.options.handoffRate !== undefined &&
            now.getTime() - state.lastHandoffRateAt >= HANDOFF_RATE_INTERVAL_MS
          ) {
            state.lastHandoffRateAt = now.getTime();
            try {
              await this.options.handoffRate.check(scope);
            } catch (error: unknown) {
              this.options.logger.error(
                { err: loggableError(error) },
                'assistant: the handoff-rate check failed',
              );
            }
          }
          if (now.getTime() - state.lastRetentionAt >= RETENTION_INTERVAL_MS) {
            counts.purged = await this.assist.purgeExpired(scope, now);
            if (learning !== undefined) counts.purged_candidates = await learning.purge(scope, now);
            await this.options.autoCloseTickets?.(scope);
            state.lastRetentionAt = now.getTime();
          }
          if (claimed > 0 || learned > 0)
            this.options.logger.info(
              { tenantId: scope.tenantId, claimed, ...counts },
              'assistant pass',
            );
          // D5: a completed pass is the proof the worker cannot see — at most every watch interval.
          const liveness = this.options.liveness;
          if (
            liveness !== undefined &&
            now.getTime() - state.lastAliveAt >= SUPPORT_ASSISTANT_WATCH_INTERVAL_MS
          ) {
            if (await liveness.alive(scope)) {
              this.options.logger.info(
                {},
                'assistant: running again; the stalled condition closed',
              );
            }
            state.lastAliveAt = now.getTime();
          }
          if (this.concurrency > 1 && !this.stopping && !interrupted()) {
            // Learning is not included in the customer due order. If this pass
            // found learning work, let the next rotation check for more.
            if (learned > 0) this.lastTurnAt.delete(scope.tenantId);
            else this.lastTurnAt.set(scope.tenantId, this.options.now().getTime());
          }
        };
        if (this.concurrency === 1) await this.runTenant(scope, run);
        else this.startTenant(scope, run);
      };
      const report = await forEachLoopTenant(
        this.options.scope,
        processTenant,
        this.concurrency === 1
          ? undefined
          : {
              availableSlots,
              runningTenants: this.runningTenants,
              idleTurnDue: (tenantId) => {
                const lastTurnAt = this.lastTurnAt.get(tenantId);
                return (
                  lastTurnAt === undefined ||
                  nowMs < lastTurnAt ||
                  nowMs - lastTurnAt >= SUPPORT_ASSISTANT_WATCH_INTERVAL_MS
                );
              },
            },
      );
      const noScope = report.served === 0 && report.deferred === 0;
      if (noScope && !this.reportedNoScope) {
        this.options.logger.info({}, 'assistant: no active tenant to serve yet; idle');
        this.reportedNoScope = true;
      }
      if (this.concurrency === 1 || noScope) this.progress.record(this.options.now().getTime());
    } catch (error: unknown) {
      if (!isUnreadableSecretError(error)) {
        this.options.logger.error({ err: loggableError(error) }, 'assistant pass failed');
      }
    } finally {
      this.running = false;
    }
  }
}
