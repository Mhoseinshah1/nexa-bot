import { describe, expect, it, vi } from 'vitest';
import { SupportAiBudgetAttemptService } from '../../apps/api/src/modules/control/support-ai/application/support-ai-budget-attempt.service';
import type { SupportAiBudgetPort } from '../../apps/api/src/modules/control/support-ai/application/support-ai-budget.port';

const scope = { tenantId: 'fixture-tenant', botInstanceId: null } as never;
const startedAt = new Date('2026-12-09T00:00:00Z');
const leaseUntil = new Date(startedAt.getTime() + 60_000);
const quote = {
  priceId: 'fixture-price',
  verifiedResponseModels: ['synthetic'],
  installationLocalDay: '2026-12-09',
  tenantLocalDay: '2026-12-09',
  initialCaps: {
    installationDay: 10_000n,
    installationMonth: null,
    tenantDay: 10_000n,
    tenantMonth: null,
  },
  rate: {
    inputMicrosPerMillion: 1_000_000n,
    outputMicrosPerMillion: 1_000_000n,
    cachedInputMicrosPerMillion: null,
    cacheWriteMicrosPerMillion: null,
    cacheWriteFiveMinuteMicrosPerMillion: null,
    cacheWriteOneHourMicrosPerMillion: null,
    audioMicrosPerMinute: null,
    longPrompt: null,
  },
  ceiling: { kind: 'generation', inputTokens: 300, outputTokens: 100, cacheWrite: 'NONE' },
} as const;
const input = { attemptId: 'fixture-attempt', quote, leaseUntil };

function subject() {
  let now = startedAt;
  const held = {
    kind: 'RESERVED',
    beginEgress: vi.fn(() => true),
    abandonBeforeEgress: vi.fn(async () => {}),
  } as const;
  const repository = {
    admitAttempt: vi.fn<SupportAiBudgetPort['admitAttempt']>().mockResolvedValue(held),
    settle: vi.fn<SupportAiBudgetPort['settle']>().mockResolvedValue({
      chargedMicros: 200n,
      overageMicros: 0n,
    }),
  };
  const service = new SupportAiBudgetAttemptService(repository, { now: () => now });
  return {
    repository,
    service,
    held,
    setNow: (time: Date) => {
      now = time;
    },
  };
}

describe('support AI per-attempt billing', () => {
  it('admits one priced attempt and settles the measured cost', async () => {
    const { repository, service } = subject();
    const invoke = vi.fn(async () => ({
      outcome: 'OK' as const,
      model: 'synthetic',
      output: {},
      usage: { inputTokens: 170, outputTokens: 30 },
    }));
    expect(await service.run(scope, input, invoke)).toMatchObject({ kind: 'COMPLETED' });
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(repository.admitAttempt).toHaveBeenCalledWith(
      scope,
      expect.objectContaining({
        id: input.attemptId,
        reservedMicros: 400n,
        expiresAt: new Date(leaseUntil.getTime() + 120_000),
      }),
    );
    expect(repository.settle).toHaveBeenCalledWith(scope, input.attemptId, {
      state: 'SETTLED',
      actualMicros: 200n,
    });
  });

  it('allows no adapter call on missing verified bounds, exhausted scope or a duplicate', async () => {
    const { repository, service } = subject();
    const invoke = vi.fn(async () => ({ outcome: 'TIMEOUT' as const }));
    expect(await service.run(scope, { ...input, quote: null }, invoke)).toEqual({
      kind: 'PRICE_MISSING',
    });
    expect(
      await service.run(
        scope,
        {
          ...input,
          quote: { ...quote, ceiling: { ...quote.ceiling, inputTokens: null } },
        },
        invoke,
      ),
    ).toEqual({ kind: 'PRICE_MISSING' });
    expect(repository.admitAttempt).not.toHaveBeenCalled();
    for (const kind of [
      'EXHAUSTED',
      'CAPS_UNCONFIGURED',
      'DUPLICATE',
      'RECONCILIATION_REQUIRED',
    ] as const) {
      repository.admitAttempt.mockResolvedValueOnce({ kind });
      expect(await service.run(scope, input, invoke)).toEqual({ kind });
    }
    expect(invoke).not.toHaveBeenCalled();
    expect(repository.settle).not.toHaveBeenCalled();
  });

  it('counts incomplete success at the reservation and unknown provider failures as uncertain', async () => {
    const { repository, service } = subject();
    await service.run(scope, input, async () => ({
      outcome: 'OK',
      model: 'synthetic',
      output: {},
      usage: { inputTokens: null, outputTokens: null },
    }));
    expect(repository.settle).toHaveBeenLastCalledWith(scope, input.attemptId, {
      state: 'UNCERTAIN',
    });
    await service.run(scope, { ...input, attemptId: 'synthetic-rejection' }, async () => ({
      outcome: 'AUTH_FAILED',
      code: 'synthetic-403',
      quota: false,
    }));
    expect(repository.settle).toHaveBeenLastCalledWith(scope, 'synthetic-rejection', {
      state: 'UNCERTAIN',
    });
    await expect(
      service.run(scope, { ...input, attemptId: 'synthetic-disconnect' }, async () => {
        throw new Error('fixture connection drop');
      }),
    ).rejects.toThrow('fixture connection drop');
    expect(repository.settle).toHaveBeenLastCalledWith(scope, 'synthetic-disconnect', {
      state: 'UNCERTAIN',
    });
  });

  it('retains the conservative charge if the provider reports an unpriced model', async () => {
    const { repository, service } = subject();
    await service.run(scope, input, async () => ({
      outcome: 'OK',
      model: 'unpriced-model',
      output: {},
      usage: { inputTokens: 170, outputTokens: 30 },
    }));
    expect(repository.settle).toHaveBeenCalledWith(scope, input.attemptId, { state: 'UNCERTAIN' });
  });

  it('settles against the admitted model and rates if the caller changes its configuration', async () => {
    const { repository, service } = subject();
    const mutable = {
      ...quote,
      verifiedResponseModels: ['synthetic'],
      rate: { ...quote.rate, inputMicrosPerMillion: 1_000_000n as bigint },
    };
    await service.run(scope, { ...input, quote: mutable }, async () => {
      mutable.verifiedResponseModels.push('unpriced-model');
      mutable.rate.inputMicrosPerMillion = 0n;
      return {
        outcome: 'OK',
        model: 'synthetic',
        output: {},
        usage: { inputTokens: 170, outputTokens: 30 },
      };
    });
    expect(repository.settle).toHaveBeenCalledWith(scope, input.attemptId, {
      state: 'SETTLED',
      actualMicros: 200n,
    });
  });

  it('releases before egress if admission outlasts its verified job lease', async () => {
    const { repository, service, setNow, held } = subject();
    repository.admitAttempt.mockImplementationOnce(async () => {
      setNow(leaseUntil);
      return held;
    });
    const invoke = vi.fn(async () => ({ outcome: 'TIMEOUT' as const }));
    expect(await service.run(scope, input, invoke)).toEqual({ kind: 'EXPIRED' });
    expect(invoke).not.toHaveBeenCalled();
    expect(held.abandonBeforeEgress).toHaveBeenCalledOnce();
    expect(held.beginEgress).not.toHaveBeenCalled();
    expect(repository.settle).not.toHaveBeenCalled();
  });
});
