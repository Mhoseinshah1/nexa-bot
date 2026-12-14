import { describe, expect, it, vi } from 'vitest';
import { once } from 'node:events';
import {
  SUPPORT_AI_GENERATIONS_PER_JOB,
  SUPPORT_AI_LIMITS,
  SUPPORT_AI_VISION_FETCH_TIMEOUT_MS,
  SUPPORT_AI_VISION_MAX_IMAGES,
  type TenantContext,
  type TenantId,
} from '@nexa/contracts';
import {
  ASSISTANT_INTERVAL_MS,
  ASSISTANT_JOB_BOUNDS,
  ASSISTANT_JOB_WORST_CASE_MS,
  ASSISTANT_LEARNING_BATCH,
  ASSISTANT_LEASE_MS,
  assistantLeaseMs,
  ASSISTANT_MAX_ATTEMPTS,
  AssistantLoop,
} from '../../apps/api/src/modules/control/support-ai/application/assistant-loop';
import { TenantFanOut } from '../../apps/api/src/infrastructure/lifecycle/tenant-pass';
import { SupportAiAttemptCapacity } from '../../apps/api/src/modules/control/support-ai/application/support-ai-attempt-capacity';
import type { SupportAiJobRecord } from '../../apps/api/src/modules/control/support-ai/infrastructure/drizzle-support-ai-job.repository';

/**
 * TB5 — the `assistant` loop's own rules (PR #200 review, findings 3 and 7, and a nit): its
 * heartbeat stays fresh through a real provider call, the attempts bound is exact, and a
 * missing tenant scope is reported once rather than every two seconds.
 */

const scope = { tenantId: 't', botInstanceId: null } as unknown as TenantContext;

function job(attempts: number): SupportAiJobRecord {
  return { id: `job-${attempts}`, attempts } as unknown as SupportAiJobRecord;
}

function harness(jobs: SupportAiJobRecord[], produceMs = 0) {
  let ms = Date.parse('2026-10-05T00:00:00Z');
  const fresh: boolean[] = [];
  const logger = { info: vi.fn(), error: vi.fn() };
  const queue = [...jobs];
  const assist = {
    claimNext: vi.fn(async () => queue.shift() ?? null),
    produce: vi.fn(async (_scope: TenantContext, _job: SupportAiJobRecord) => {
      ms += produceMs;
      fresh.push(loop.isFresh(ms));
      return 'READY' as const;
    }),
    abandon: vi.fn(async (_scope: TenantContext, _job: SupportAiJobRecord) => 'FAILED' as const),
    purgeExpired: vi.fn(async () => 0),
  };
  let currentScope: TenantContext | null = scope;
  const loop = new AssistantLoop(assist, {
    scope: () => currentScope,
    intervalMs: 2_000,
    now: () => new Date(ms),
    logger,
  });
  return {
    loop,
    assist,
    logger,
    fresh,
    now: () => ms,
    advance: (by: number) => (ms += by),
    noScope: () => (currentScope = null),
  };
}

describe('AssistantLoop', () => {
  it('refills healthy lanes while a different tenant is stalled and drains the stall on stop', async () => {
    const tenants = Array.from({ length: 8 }, (_, index) => `tenant-${index}` as TenantId);
    const epoch = Date.parse('2026-10-05T00:00:00Z');
    let ms = epoch;
    const stalledTenant = tenants[0]!;
    const logger = { info: vi.fn(), error: vi.fn() };
    const drainStall = vi.fn();
    const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
    const active = new Set<TenantId>();
    let peak = 0;
    let stalledDispatchSignal: AbortSignal;
    const produce = vi.fn(async ({ tenantId }: TenantContext) => {
      if (tenantId === stalledTenant) {
        await once(stalledDispatchSignal, 'abort');
        drainStall();
      }
      return 'READY' as const;
    });
    const claimNext = vi.fn(async (_tenant: TenantContext) => job(1));
    const fanOut = new TenantFanOut({
      activeTenants: async () => tenants,
      installationTenantId: () => stalledTenant,
      now: () => ms,
      logger,
    });
    const loop = new AssistantLoop(
      { claimNext, produce, abandon: vi.fn(async () => 'FAILED' as const), purgeExpired: vi.fn() },
      {
        scope: fanOut.pass('assistant', {
          budgetMs: ASSISTANT_INTERVAL_MS,
          rotateInstallation: true,
          prioritizeDue: async (ids) => ids,
        }),
        concurrency: 4,
        intervalMs: ASSISTANT_INTERVAL_MS,
        perChannelBatch: 1,
        drainTimeoutMs: 1,
        now: () => new Date(ms),
        logger,
        runDispatch: async (tenant, invoke, stop) => {
          expect(active.has(tenant.tenantId)).toBe(false);
          active.add(tenant.tenantId);
          peak = Math.max(peak, active.size);
          try {
            if (tenant.tenantId === stalledTenant) stalledDispatchSignal = stop;
            await turn();
            await invoke(async () => !stop.aborted);
          } finally {
            active.delete(tenant.tenantId);
          }
        },
      },
    );
    try {
      await loop.tick();
      expect(peak).toBe(4);
      ms += 4_000;
      await turn();
      expect(active).toEqual(new Set([stalledTenant]));

      ms += ASSISTANT_INTERVAL_MS;
      await loop.tick();
      await turn();
      expect(claimNext.mock.calls.map(([tenant]) => tenant.tenantId)).toEqual(tenants.slice(0, 7));
      expect(active).toEqual(new Set([stalledTenant]));
      expect(drainStall).not.toHaveBeenCalled();
    } finally {
      await loop.stop();
    }
    expect(drainStall).toHaveBeenCalledOnce();
    expect(active.size).toBe(0);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('stays fresh while a provider call takes a minute, job after job', async () => {
    const h = harness([job(1), job(1), job(1)], 60_000);
    h.loop.start();
    await h.loop.tick();
    await h.loop.stop();
    expect(h.assist.produce).toHaveBeenCalledTimes(3);
    expect(h.fresh).toEqual([true, true, true]);
  });

  it('retries an idle tenant after a refused lease and keeps draining learning work', async () => {
    const now = new Date('2026-10-05T00:00:00Z');
    const logger = { info: vi.fn(), error: vi.fn() };
    const purgeExpired = vi.fn(async () => 0);
    const runDue = vi.fn<() => Promise<Record<string, number>>>().mockResolvedValue({});
    runDue.mockResolvedValueOnce({ learning_ready: 1 });
    const fanOut = new TenantFanOut({
      activeTenants: async () => [scope.tenantId],
      installationTenantId: () => scope.tenantId,
      now: () => now.getTime(),
      logger,
    });
    let leaseAvailable = false;
    const loop = new AssistantLoop(
      {
        claimNext: vi.fn(async () => null),
        produce: vi.fn(async () => 'READY' as const),
        abandon: vi.fn(async () => 'FAILED' as const),
        purgeExpired,
      },
      {
        scope: fanOut.pass('assistant', {
          budgetMs: ASSISTANT_INTERVAL_MS,
          rotateInstallation: true,
          prioritizeDue: async () => [],
        }),
        concurrency: 2,
        perChannelBatch: 1,
        intervalMs: ASSISTANT_INTERVAL_MS,
        logger,
        now: () => now,
        learning: { runDue, purge: vi.fn(async () => 0) },
        runDispatch: async (_tenant, invoke) => {
          if (leaseAvailable) await invoke(async () => true);
        },
      },
    );
    const turn = async () => {
      await loop.tick();
      await new Promise<void>((resolve) => setImmediate(resolve));
    };
    try {
      await turn();
      expect(purgeExpired).not.toHaveBeenCalled();
      leaseAvailable = true;
      await turn();
      expect(purgeExpired).toHaveBeenCalledOnce();
      expect(runDue).toHaveBeenCalledTimes(1);
      await turn();
      expect(runDue).toHaveBeenCalledTimes(2);
      await turn();
      expect(runDue).toHaveBeenCalledTimes(2);
    } finally {
      await loop.stop();
    }
  });

  it('still goes stale once nothing has completed for longer than a job can take', async () => {
    const h = harness([job(1)]);
    h.loop.start();
    await h.loop.tick();
    expect(h.loop.isFresh(h.now() + ASSISTANT_LEASE_MS)).toBe(true);
    expect(h.loop.isFresh(h.now() + ASSISTANT_LEASE_MS + 1)).toBe(false);
    await h.loop.stop();
  });

  it(`abandons a job on claim ${ASSISTANT_MAX_ATTEMPTS + 1}, and produces it on claim ${ASSISTANT_MAX_ATTEMPTS}`, async () => {
    const h = harness([job(ASSISTANT_MAX_ATTEMPTS + 1), job(ASSISTANT_MAX_ATTEMPTS)]);
    await h.loop.tick();
    expect(h.assist.abandon).toHaveBeenCalledTimes(1);
    expect(h.assist.abandon.mock.calls[0]?.[1]).toMatchObject({
      attempts: ASSISTANT_MAX_ATTEMPTS + 1,
    });
    expect(h.assist.produce).toHaveBeenCalledTimes(1);
    expect(h.assist.produce.mock.calls[0]?.[1]).toMatchObject({ attempts: ASSISTANT_MAX_ATTEMPTS });
  });

  it('claims one job at a time, each with a lease from its own claim', async () => {
    const h = harness([job(1), job(1)], 60_000);
    await h.loop.tick();
    const calls = h.assist.claimNext.mock.calls as unknown as [unknown, Date, Date][];
    expect(calls.length).toBe(3);
    for (const [, at, until] of calls) {
      expect(until.getTime() - at.getTime()).toBe(ASSISTANT_LEASE_MS);
    }
    expect(calls[1]![1].getTime() - calls[0]![1].getTime()).toBe(60_000);
  });

  it('reports a missing tenant scope once, not on every pass', async () => {
    const h = harness([]);
    h.noScope();
    await h.loop.tick();
    await h.loop.tick();
    await h.loop.tick();
    expect(h.logger.info).toHaveBeenCalledTimes(1);
    expect(h.assist.claimNext).not.toHaveBeenCalled();
  });

  it('drains the current dispatch and cancels it at shutdown without starting the next claim', async () => {
    const h = harness([job(1), job(1)]);
    let started: () => void = () => undefined;
    const inFlight = new Promise<void>((resolve) => {
      started = resolve;
    });
    const drained = vi.fn();
    let signal: AbortSignal;
    h.assist.produce.mockImplementationOnce(async () => {
      const stopped = once(signal, 'abort');
      started();
      await stopped;
      drained();
      return 'READY';
    });
    const loop = new AssistantLoop(h.assist, {
      scope: () => scope,
      intervalMs: 2_000,
      drainTimeoutMs: 1,
      now: () => new Date(h.now()),
      logger: h.logger,
      runDispatch: (_scope, invoke, stop) => {
        signal = stop;
        return invoke(async () => !stop.aborted);
      },
    });
    const pass = loop.tick();
    await inFlight;
    await loop.stop();
    await pass;
    expect(drained).toHaveBeenCalledOnce();
    expect(h.assist.claimNext).toHaveBeenCalledOnce();
    expect(h.assist.purgeExpired).not.toHaveBeenCalled();
  });

  it.each(['missing lease', 'renewal error'])(
    'releases the exact interrupted job after a %s and stops maintenance',
    async (failure) => {
      const first = job(1);
      const h = harness([first, job(2)]);
      let lost = false;
      const capacity = new SupportAiAttemptCapacity(
        {
          acquire: async (target, owner) => ({ ...target, ...owner, slot: 1 }),
          renew: async () => {
            if (lost && failure === 'renewal error')
              throw new Error('synthetic unavailable database');
            return !lost;
          },
          release: async () => true,
          lockDispatch: async () => true,
        },
        { uuid: () => 'synthetic-slot-token', callbackRef: () => 'synthetic' },
        new Uint8Array(32),
      );
      let stillHeld: () => Promise<boolean> = async () => true;
      const released = vi.fn(async () => {});
      h.assist.produce.mockImplementationOnce(async () => {
        lost = true;
        expect(await stillHeld()).toBe(false);
        return 'READY';
      });
      const loop = new AssistantLoop(
        { ...h.assist, releaseInterruptedClaim: released },
        {
          scope: () => scope,
          intervalMs: 2000,
          now: () => new Date(h.now()),
          logger: h.logger,
          runDispatch: (tenant, invoke, stop) =>
            capacity.runDispatch(
              tenant,
              (lease) => {
                stillHeld = lease;
                return invoke(lease);
              },
              stop,
            ),
        },
      );
      await loop.tick();
      expect(released).toHaveBeenCalledExactlyOnceWith(scope, first);
      expect(h.assist.claimNext).toHaveBeenCalledOnce();
      expect(h.assist.purgeExpired).not.toHaveBeenCalled();
    },
  );

  /*
   * PR #201 review, N2: TB6 downloads up to two images before the chain is called, each in two
   * Telegram legs with their own timeout. The lease covers that too, and stays DERIVED, so
   * raising any bound raises the lease with it.
   */
  it('the lease covers every image download leg, and raising any bound raises it', () => {
    expect(ASSISTANT_JOB_BOUNDS).toEqual({
      maxFallbacks: SUPPORT_AI_LIMITS.maxFallbacks,
      providerTimeoutMs: SUPPORT_AI_LIMITS.timeoutMs.max,
      visionMaxImages: SUPPORT_AI_VISION_MAX_IMAGES,
      visionFetchTimeoutMs: SUPPORT_AI_VISION_FETCH_TIMEOUT_MS,
      // Phase 4 PR-1 (review of PR #365): the answer and one regeneration.
      generations: SUPPORT_AI_GENERATIONS_PER_JOB,
    });
    expect(SUPPORT_AI_GENERATIONS_PER_JOB).toBe(2);
    expect(ASSISTANT_JOB_WORST_CASE_MS).toBe(
      SUPPORT_AI_GENERATIONS_PER_JOB *
        (1 + SUPPORT_AI_LIMITS.maxFallbacks) *
        SUPPORT_AI_LIMITS.timeoutMs.max +
        SUPPORT_AI_VISION_MAX_IMAGES * 2 * SUPPORT_AI_VISION_FETCH_TIMEOUT_MS,
    );
    expect(ASSISTANT_LEASE_MS).toBe(assistantLeaseMs(ASSISTANT_JOB_BOUNDS));
    const base = assistantLeaseMs(ASSISTANT_JOB_BOUNDS);
    for (const key of Object.keys(ASSISTANT_JOB_BOUNDS) as (keyof typeof ASSISTANT_JOB_BOUNDS)[]) {
      const raised = { ...ASSISTANT_JOB_BOUNDS, [key]: ASSISTANT_JOB_BOUNDS[key] + 1 };
      expect(assistantLeaseMs(raised), key).toBeGreaterThan(base);
    }
  });

  it('TB8: claims learning jobs ONE per claim, each leased from its own claim', async () => {
    let ms = Date.parse('2026-10-05T00:00:00Z');
    let pending = ASSISTANT_LEARNING_BATCH + 3;
    const learning = {
      runDue: vi.fn(
        async (
          _scope: TenantContext,
          _input: { readonly now: Date; readonly leaseUntil: Date; readonly limit: number },
        ): Promise<Record<string, number>> => {
          if (pending === 0) return {};
          pending -= 1;
          ms += 60_000; // one provider call
          return { learning_candidate: 1 };
        },
      ),
      purge: vi.fn(async () => 0),
    };
    const loop = new AssistantLoop(
      {
        claimNext: vi.fn(async () => null),
        produce: vi.fn(async () => 'READY' as const),
        abandon: vi.fn(async () => 'FAILED' as const),
        purgeExpired: vi.fn(async () => 0),
      },
      {
        learning,
        scope: () => scope,
        intervalMs: 2_000,
        now: () => new Date(ms),
        logger: { info: vi.fn(), error: vi.fn() },
      },
    );
    await loop.tick();
    const calls = learning.runDue.mock.calls;
    expect(calls).toHaveLength(ASSISTANT_LEARNING_BATCH);
    for (const [, input] of calls) {
      expect(input.limit).toBe(1);
      expect(input.leaseUntil.getTime() - input.now.getTime()).toBe(ASSISTANT_LEASE_MS);
    }
    // The second claim is leased from its own instant, after the first job's provider call.
    expect(calls[1]![1].now.getTime() - calls[0]![1].now.getTime()).toBe(60_000);
  });
});
