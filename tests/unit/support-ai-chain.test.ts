import { describe, expect, it, vi } from 'vitest';
import {
  SUPPORT_AI_AVAILABLE_CODE,
  SUPPORT_AI_CONFIG_INVALID_CODE,
  SUPPORT_AI_CONFIG_VALID_CODE,
  SUPPORT_AI_CREDENTIAL_ACCEPTED_CODE,
  SUPPORT_AI_CREDENTIAL_REJECTED_CODE,
  SUPPORT_AI_DEFAULT_CONFIG,
  SUPPORT_AI_DECISION_JSON_SCHEMA,
  SUPPORT_LEARNING_EXTRACTION_JSON_SCHEMA,
  SUPPORT_AI_UNAVAILABLE_CODE,
  supportAiConfigInputSchema,
  type SupportAiOutcome,
  type SupportAiProvider,
} from '@nexa/contracts';
import {
  SupportAiChain,
  renderedImagesMatch,
  budgetHandoffReason,
  supportAiConfigRejection,
} from '../../apps/api/src/modules/control/support-ai/application/support-ai-chain';
import {
  OpenAiAdapter,
  openAiReasoningModel,
} from '../../apps/api/src/infrastructure/ai/openai-adapter';
import { AnthropicAdapter } from '../../apps/api/src/infrastructure/ai/anthropic-adapter';
import { ZaiAdapter } from '../../apps/api/src/infrastructure/ai/zai-adapter';
import type { AiFetch } from '../../apps/api/src/infrastructure/ai/ai-http';
import type { SupportAiAdapter } from '../../apps/api/src/modules/control/support-ai/application/ports';
import {
  SUPPORT_AI_STANDARD_OPENAI_MODEL,
  SUPPORT_AI_TECHNICAL_OPENAI_MODEL,
} from '../../apps/api/src/modules/control/support-ai/application/support-ai-runtime-budget';

/**
 * TB4 — the fallback chain (ADR-0034 §3, TB0 amendment 4).
 *
 * Fallback is for transport and availability only; an unsafe or invalid answer STOPS the
 * chain; a rejected key is reported once and closed once; a tripped provider is skipped;
 * a step with no key is never called keyless.
 */

const scope = { tenantId: 'tenant-a', botInstanceId: null } as never;
const NOW = new Date('2026-10-04T12:00:00Z');

function adapter(
  provider: SupportAiProvider,
  outcomes: SupportAiOutcome[],
): SupportAiAdapter & { calls: number } {
  const queue = [...outcomes];
  const fake: SupportAiAdapter & { calls: number } = {
    provider,
    capabilities: { structuredOutput: true, vision: false, maxImageBytes: 0, imageMediaTypes: [] },
    calls: 0,
    async generate() {
      fake.calls += 1;
      return queue.shift() ?? { outcome: 'TEMPORARY' as const, code: 'exhausted-script' };
    },
    async testConnection() {
      return { outcome: 'TIMEOUT' as const };
    },
  };
  return fake;
}

const ok = (model = 'm'): SupportAiOutcome => ({
  outcome: 'OK',
  output: { decision: 'REPLY' },
  usage: { inputTokens: 1, outputTokens: 1 },
  model,
});

function chainWith(options: {
  adapters: SupportAiAdapter[];
  openAiModel?: string;
  visionEnabled?: boolean;
  screenshotTransferConsented?: NonNullable<
    ConstructorParameters<typeof SupportAiChain>[0]['screenshotTransferConsented']
  >;
  capacity?: NonNullable<ConstructorParameters<typeof SupportAiChain>[0]['capacity']>;
  budget?: NonNullable<ConstructorParameters<typeof SupportAiChain>[0]['budget']>;
  keys?: SupportAiProvider[];
  /** Providers with a state row whose key is gone by the time it is read (deleted meanwhile). */
  vanished?: SupportAiProvider[];
  credentialOverride?: (provider: SupportAiProvider) => string | undefined;
  tripped?: SupportAiProvider[];
  /** Providers whose breaker window has PASSED: the next call must claim the probe. */
  halfOpen?: SupportAiProvider[];
  rejected?: SupportAiProvider[];
  /** Credential-alert conditions already open, by dedupe key. */
  openAlerts?: string[];
  unavailableOpen?: boolean;
  now?: () => Date;
  /** The caller's decision parse, run by the chain on an `OK`. */
  validate?: Parameters<SupportAiChain['generate']>[1]['validate'];
}) {
  const keys = new Set(options.keys ?? options.adapters.map((a) => a.provider));
  const vanished = new Set(options.vanished ?? []);
  const rejected = new Set(options.rejected ?? []);
  const openAlerts = new Set(options.openAlerts ?? []);
  const claims: SupportAiProvider[] = [];
  const released = vi.fn(async () => undefined);
  const results: { provider: string; result: string }[] = [];
  // The ops log keeps conditions open and closed the way the real recorder does.
  const opsLog = {
    record: vi.fn(
      async (
        _scope: unknown,
        event: { code: string; dedupeKey?: string; recoversDedupeKey?: string },
      ) => {
        if (event.recoversDedupeKey !== undefined) openAlerts.delete(event.recoversDedupeKey);
        else if (event.dedupeKey !== undefined) openAlerts.add(event.dedupeKey);
        return { isNew: true, reopened: false };
      },
    ),
  };
  const runs = { record: vi.fn(async () => undefined) };
  const steps = options.adapters.map((a) => ({
    provider: a.provider,
    model:
      a.provider === 'OPENAI' && options.openAiModel !== undefined
        ? options.openAiModel
        : `${a.provider.toLowerCase()}-model`,
  }));
  const chain = new SupportAiChain({
    ...(options.capacity === undefined ? {} : { capacity: options.capacity }),
    ...(options.budget === undefined ? {} : { budget: options.budget }),
    ...(options.screenshotTransferConsented === undefined
      ? {}
      : { screenshotTransferConsented: options.screenshotTransferConsented }),
    adapters: new Map(options.adapters.map((a) => [a.provider, a])),
    credentials: {
      states: async () =>
        [...keys].map((provider) => ({
          provider,
          setAt: NOW,
          region: null,
          consecutiveFailures: 0,
          trippedUntil: options.tripped?.includes(provider)
            ? new Date(NOW.getTime() + 60_000)
            : options.halfOpen?.includes(provider)
              ? new Date(NOW.getTime() - 1)
              : null,
          lastTestOutcome: null,
          lastTestFailureClass: null,
          lastTestedAt: null,
          rejectedAt: null,
        })),
      read: async (_scope, provider) =>
        keys.has(provider) && !vanished.has(provider)
          ? {
              apiKey: options.credentialOverride?.(provider) ?? `key-${provider}`,
              region: null,
              keySetAt: NOW,
            }
          : null,
      recordResult: async (_scope, provider, _keySetAt, result) => {
        results.push({ provider, result });
        return null;
      },
      markRejected: async (_scope, provider) => {
        if (rejected.has(provider)) return false;
        rejected.add(provider);
        return true;
      },
      clearRejected: async (_scope, provider) => rejected.delete(provider),
      rejection: async (_scope, provider) => (rejected.has(provider) ? 'REJECTED' : 'ACCEPTED'),
      // The first claim wins; the store's conditional UPDATE is what makes that true for real.
      claimProbe: async (_scope, provider) => {
        if (claims.includes(provider)) return false;
        claims.push(provider);
        return true;
      },
      releaseUnusedProbe: released,
    },
    configs: {
      get: async () => ({
        version: 1,
        config: {
          ...SUPPORT_AI_DEFAULT_CONFIG,
          mode: 'ASSIST_ONLY',
          visionEnabled: options.visionEnabled ?? false,
          primary: steps[0] ?? null,
          fallbacks: steps.slice(1),
        },
      }),
    },
    runs,
    conditions: {
      tenantConditionIsOpen: async () => options.unavailableOpen ?? false,
      conditionIsOpen: async (_scope, dedupeKey) => openAlerts.has(dedupeKey),
    },
    opsLog: opsLog as never,
    clock: { now: options.now ?? (() => NOW) },
    ids: { uuid: () => 'id' } as never,
  });
  const generate = (input: Partial<Parameters<SupportAiChain['generate']>[1]> = {}) =>
    chain.generate(scope, {
      operation: 'ASSIST_DRAFT',
      conversationId: null,
      jobId: 'job-1',
      request: {
        system: 's',
        messages: [],
        jsonSchema: SUPPORT_AI_DECISION_JSON_SCHEMA,
        schemaName: 'support_decision',
        maxOutputTokens: 10,
      },
      ...(options.validate === undefined ? {} : { validate: options.validate }),
      ...input,
    });
  const codes = () =>
    opsLog.record.mock.calls.map(
      (call) => (call as unknown as [unknown, { code: string }])[1].code,
    );
  const events = () =>
    opsLog.record.mock.calls.map(
      (call) => (call as unknown as [unknown, { code: string; dedupeKey?: string }])[1],
    );
  return { generate, opsLog, runs, results, codes, events, rejected, claims, released };
}

it('binds rendered media to reserved attachments, rejecting substitutes, omissions and duplicates', () => {
  const first = { mediaType: 'image/png', base64: 'YWJj' } as const;
  const second = { mediaType: 'image/png', base64: 'ZGVm' } as const;
  const rendered = (...images: (typeof first | typeof second)[]) => [
    { role: 'user' as const, text: '', images },
  ];
  expect(renderedImagesMatch([first, second], rendered(first, second))).toBe(true);
  expect(renderedImagesMatch([first, second], rendered(second, first))).toBe(false);
  expect(renderedImagesMatch([first], rendered(second))).toBe(false);
  expect(renderedImagesMatch([first], rendered())).toBe(false);
  expect(renderedImagesMatch([first], rendered(first, first))).toBe(false);
  expect(renderedImagesMatch([], rendered(first))).toBe(false);
});

describe('final provider payload on runtime support paths', () => {
  it('refuses customer screenshots even with owner consent while media readiness is blocked', async () => {
    const openAi = adapter('OPENAI', [ok()]);
    const primary = {
      ...openAi,
      capabilities: {
        ...openAi.capabilities,
        vision: true,
        maxImageBytes: 100,
        imageMediaTypes: ['image/png'] as const,
      },
    };
    const run = vi.fn(async () => ({ kind: 'EXHAUSTED' as const }));
    const render = vi.fn(() => []);
    const h = chainWith({
      adapters: [primary],
      visionEnabled: true,
      screenshotTransferConsented: async () => true,
      budget: { run },
    });

    await expect(
      h.generate({
        operation: 'AUTO_DECISION',
        vision: {
          images: [{ id: 'source', image: { mediaType: 'image/png', base64: 'YWJj' } }],
          requiredId: 'source',
          render,
        },
      }),
    ).resolves.toMatchObject({ exhausted: 'NO_VISION_STEP', attempts: 0, imagesSent: 0 });
    expect(render).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
    expect(openAi.calls).toBe(0);
  });

  it('uses the owner-gated technical model only when exact follow-up proof passes again at egress', async () => {
    const primary = adapter('OPENAI', [
      ok(SUPPORT_AI_TECHNICAL_OPENAI_MODEL),
      ok(SUPPORT_AI_STANDARD_OPENAI_MODEL),
    ]);
    const technicalRoutingEnabled = vi.fn(async () => true);
    const run = vi.fn<
      NonNullable<ConstructorParameters<typeof SupportAiChain>[0]['budget']>['run']
    >(async (_scope, _step, _lease, authorize, invoke) =>
      (await authorize()) ? { kind: 'COMPLETED', outcome: await invoke() } : { kind: 'EXPIRED' },
    );
    const h = chainWith({
      adapters: [primary],
      openAiModel: SUPPORT_AI_STANDARD_OPENAI_MODEL,
      budget: { run, technicalRoutingEnabled },
    });
    const eligible = vi.fn<() => Promise<boolean>>().mockResolvedValue(true);
    expect(
      await h.generate({ operation: 'AUTO_DECISION', technicalFollowup: eligible }),
    ).toMatchObject({ step: { model: SUPPORT_AI_TECHNICAL_OPENAI_MODEL } });
    expect(run.mock.calls[0]?.[5]).toMatchObject({ technical: true });
    expect(eligible).toHaveBeenCalledTimes(2);

    eligible.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect(
      await h.generate({ operation: 'AUTO_DECISION', technicalFollowup: eligible }),
    ).toMatchObject({ autoJobStop: 'GONE' });
    expect(primary.calls).toBe(1);

    run.mockImplementationOnce(async () => ({ kind: 'EXHAUSTED' }));
    expect(
      await h.generate({ operation: 'AUTO_DECISION', technicalFollowup: eligible }),
    ).toMatchObject({ step: { model: SUPPORT_AI_STANDARD_OPENAI_MODEL } });
    expect(primary.calls).toBe(2);
  });
  it.each([
    ['EXHAUSTED', 'LIMIT_REACHED', 1],
    ['PRICE_MISSING', 'PRICE_UNVERIFIED', 2],
    ['DUPLICATE', null, 1],
    ['RECONCILIATION_REQUIRED', null, 1],
    ['EXPIRED', null, 1],
  ] as const)(
    'reports only an actual budget cap or unverified rate for %s',
    async (kind, reason, calls) => {
      const primary = adapter('OPENAI', [ok()]);
      const fallback = adapter('ANTHROPIC', [ok()]);
      const run = vi.fn(async () => ({ kind }));
      const kit = chainWith({ adapters: [primary, fallback], budget: { run } });
      const result = await kit.generate({ operation: 'AUTO_DECISION' });
      expect(result.budgetRefusal).toBe(kind);
      expect(budgetHandoffReason(result)).toBe(reason);
      expect(run).toHaveBeenCalledTimes(calls);
      expect(primary.calls).toBe(0);
      expect(fallback.calls).toBe(0);
      expect(kit.runs.record).not.toHaveBeenCalled();
    },
  );

  it.each(['UNAVAILABLE', 'LOST'] as const)(
    'refuses a local slot that is %s without touching the provider or trying fallback',
    async (state) => {
      const primary = adapter('OPENAI', [ok()]);
      const fallback = adapter('ANTHROPIC', [ok()]);
      const refused = vi.fn(async () => ({ kind: state }));
      const kit = chainWith({
        adapters: [primary, fallback],
        halfOpen: ['OPENAI'],
        capacity: { run: refused },
      });
      expect(await kit.generate()).toMatchObject({ exhausted: 'LOCAL_CAPACITY', attempts: 0 });
      expect(primary.calls).toBe(0);
      expect(fallback.calls).toBe(0);
      expect(refused).toHaveBeenCalledOnce();
      expect(kit.released).toHaveBeenCalledOnce();
      expect(kit.codes()).toEqual([]);
      expect(kit.runs.record).not.toHaveBeenCalled();
    },
  );

  it('blocks a credential rotated during a capacity renewal', async () => {
    const primary = adapter('OPENAI', [ok()]);
    const fallback = adapter('ANTHROPIC', [ok()]);
    let rotated = false;
    const kit = chainWith({
      adapters: [primary, fallback],
      credentialOverride: (provider) =>
        provider === 'OPENAI' && rotated ? 'replacement-credential' : undefined,
      capacity: {
        async run(_scope, _provider, _key, _job, invoke) {
          const value = await invoke(async () => {
            await Promise.resolve();
            rotated = true;
            return true;
          }, new AbortController().signal);
          return { kind: 'COMPLETED', value };
        },
      },
    });
    const checked = vi.fn<NonNullable<Parameters<SupportAiChain['generate']>[1]['recheckAutoJob']>>(
      async (authorize) => (await authorize?.({} as never)) ?? null,
    );
    expect(await kit.generate({ recheckAutoJob: checked })).toMatchObject({
      exhausted: 'AUTO_JOB_STOPPED',
      autoJobStop: 'GONE',
      attempts: 0,
    });
    expect(checked).toHaveBeenCalledTimes(2);
    expect(primary.calls).toBe(0);
    expect(fallback.calls).toBe(0);
    expect(kit.runs.record).not.toHaveBeenCalled();
  });

  it('discards local provider results if the attempt slot is lost after egress', async () => {
    const primary = adapter('OPENAI', [ok()]);
    const fallback = adapter('ANTHROPIC', [ok()]);
    const kit = chainWith({
      adapters: [primary, fallback],
      capacity: {
        async run(_scope, _provider, _key, _job, invoke) {
          await invoke(async () => true, new AbortController().signal);
          return { kind: 'LOST' };
        },
      },
    });
    const result = await kit.generate();
    expect(result).toMatchObject({
      exhausted: 'LOCAL_CAPACITY',
      step: null,
      attempts: 1,
    });
    expect(result.autoJobStop).toBeUndefined();
    expect(primary.calls).toBe(1);
    expect(fallback.calls).toBe(0);
    expect(kit.results).toEqual([]);
  });

  it('clamps the actual request timeout and stops fallback and regeneration at the job deadline', async () => {
    let now = NOW;
    const deadline = new Date(NOW.getTime() + 1_000);
    const primary = adapter('OPENAI', []);
    const second = adapter('ANTHROPIC', [ok()]);
    const first = vi.spyOn(primary, 'generate').mockImplementation(async (_credential, request) => {
      expect(request.timeoutMs).toBe(1_000);
      now = deadline;
      return { outcome: 'TIMEOUT' };
    });
    const { generate, runs, codes } = chainWith({ adapters: [primary, second], now: () => now });
    const auto = { operation: 'AUTO_DECISION' as const, autoDeadlineAt: deadline };
    expect(await generate(auto)).toMatchObject({ exhausted: 'AUTO_DEADLINE', attempts: 1 });
    expect(await generate(auto)).toMatchObject({ exhausted: 'AUTO_DEADLINE', attempts: 0 });
    expect(first).toHaveBeenCalledTimes(1);
    expect(second.calls).toBe(0);
    expect(runs.record).toHaveBeenCalledTimes(1);
    expect(codes()).not.toContain(SUPPORT_AI_UNAVAILABLE_CODE);
  });

  it('releases a half-open probe when the automatic cutoff passes before egress', async () => {
    let now = NOW;
    const deadline = new Date(NOW.getTime() + 1);
    const primary = adapter('OPENAI', [ok()]);
    const { generate, claims, released, runs } = chainWith({
      adapters: [primary],
      halfOpen: ['OPENAI'],
      now: () => now,
    });
    const recheckAutoJob = vi.fn(async () => {
      if (claims.length > 0) now = deadline;
      return null;
    });
    expect(await generate({ recheckAutoJob, autoDeadlineAt: deadline })).toMatchObject({
      exhausted: 'AUTO_DEADLINE',
      attempts: 0,
    });
    expect(primary.calls).toBe(0);
    expect(runs.record).not.toHaveBeenCalled();
    expect(released).toHaveBeenCalledTimes(1);
  });

  it('rechecks dispatch after the final credential read and before the provider call', async () => {
    const primary = adapter('OPENAI', [ok()]);
    let keyReads = 0;
    const { generate, runs } = chainWith({
      adapters: [primary],
      credentialOverride: () => {
        keyReads += 1;
        return 'fixture-only-credential';
      },
      capacity: {
        run: async (_scope, _provider, _key, _job, invoke) => ({
          kind: 'COMPLETED',
          value: await invoke(async () => true, new AbortController().signal),
        }),
      },
    });
    const recheckAutoJob: NonNullable<
      Parameters<SupportAiChain['generate']>[1]['recheckAutoJob']
    > = async (authorize) => {
      const stop = await authorize?.({} as never);
      return stop ?? (keyReads > 1 ? 'GONE' : null);
    };
    expect(await generate({ operation: 'ASSIST_DRAFT', recheckAutoJob })).toMatchObject({
      exhausted: 'AUTO_JOB_STOPPED',
      autoJobStop: 'GONE',
      attempts: 0,
    });
    expect(keyReads).toBe(2);
    expect(primary.calls).toBe(0);
    expect(runs.record).not.toHaveBeenCalled();
  });

  it('blocks a key rotation during the final job check without provider or fallback calls', async () => {
    const primary = adapter('OPENAI', [ok()]);
    const fallback = adapter('ANTHROPIC', [ok()]);
    let rotated = false;
    const { generate, runs } = chainWith({
      adapters: [primary, fallback],
      credentialOverride: (provider) =>
        provider === 'OPENAI' && rotated ? 'replacement-credential' : undefined,
      capacity: {
        run: async (_scope, _provider, _key, _job, invoke) => ({
          kind: 'COMPLETED',
          value: await invoke(async () => true, new AbortController().signal),
        }),
      },
    });
    const recheckAutoJob: NonNullable<
      Parameters<SupportAiChain['generate']>[1]['recheckAutoJob']
    > = async (authorize) => {
      if (authorize === undefined) return null;
      rotated = true;
      return authorize({} as never);
    };
    expect(await generate({ recheckAutoJob })).toMatchObject({
      exhausted: 'AUTO_JOB_STOPPED',
      autoJobStop: 'GONE',
      attempts: 0,
    });
    expect(primary.calls).toBe(0);
    expect(fallback.calls).toBe(0);
    expect(runs.record).not.toHaveBeenCalled();
  });

  it('rechecks after claiming a half-open probe and releases an unused claim', async () => {
    const primary = adapter('OPENAI', [ok()]);
    const { generate, claims, released, runs } = chainWith({
      adapters: [primary],
      halfOpen: ['OPENAI'],
    });
    const recheckAutoJob = vi
      .fn<NonNullable<Parameters<SupportAiChain['generate']>[1]['recheckAutoJob']>>()
      .mockResolvedValue('INACTIVE')
      .mockResolvedValueOnce(null);
    expect(await generate({ operation: 'AUTO_DECISION', recheckAutoJob })).toMatchObject({
      exhausted: 'AUTO_JOB_STOPPED',
      autoJobStop: 'INACTIVE',
      attempts: 0,
    });
    expect(primary.calls).toBe(0);
    expect(runs.record).not.toHaveBeenCalled();
    expect(claims).toEqual(['OPENAI']);
    expect(released).toHaveBeenCalledWith(scope, 'OPENAI', NOW, NOW, {
      trip: new Date(NOW.getTime() - 1),
      failures: 0,
    });
  });

  it('stops fallback and regeneration after the automatic claim is discarded', async () => {
    const primary = adapter('OPENAI', [{ outcome: 'TEMPORARY', code: 'timeout' }]);
    const fallback = adapter('ANTHROPIC', [ok()]);
    const { generate, runs, claims, codes, results } = chainWith({
      adapters: [primary, fallback],
      halfOpen: ['ANTHROPIC'],
    });
    const recheckAutoJob = vi
      .fn<NonNullable<Parameters<SupportAiChain['generate']>[1]['recheckAutoJob']>>()
      .mockResolvedValue('GONE')
      .mockResolvedValueOnce(null);
    const input = { operation: 'AUTO_DECISION' as const, recheckAutoJob };
    expect(await generate(input)).toMatchObject({
      exhausted: 'AUTO_JOB_STOPPED',
      autoJobStop: 'GONE',
      attempts: 1,
    });
    expect(await generate(input)).toMatchObject({ autoJobStop: 'GONE', attempts: 0 });
    expect(primary.calls).toBe(1);
    expect(fallback.calls).toBe(0);
    expect(recheckAutoJob).toHaveBeenCalledTimes(3);
    expect(runs.record).toHaveBeenCalledTimes(1);
    expect(results).toHaveLength(1);
    expect(claims).toEqual([]);
    expect(codes()).not.toContain(SUPPORT_AI_UNAVAILABLE_CODE);
  });

  it('blocks fallback and regeneration when the knowledge changes after the first attempt', async () => {
    const primary = adapter('OPENAI', [{ outcome: 'TEMPORARY', code: 'timeout' }]);
    const fallback = adapter('ANTHROPIC', [ok()]);
    const { generate, runs } = chainWith({ adapters: [primary, fallback] });
    const knowledgeStillCurrent = vi.fn(async () => false).mockResolvedValueOnce(true);
    const input = { operation: 'AUTO_DECISION' as const, knowledgeStillCurrent };

    await expect(generate(input)).resolves.toMatchObject({
      outcome: { code: 'support_ai.knowledge_changed' },
      exhausted: 'KNOWLEDGE_CHANGED',
      attempts: 1,
      step: null,
    });
    await expect(generate(input)).resolves.toMatchObject({ attempts: 0, step: null });
    expect(knowledgeStillCurrent).toHaveBeenCalledTimes(3);
    expect(primary.calls).toBe(1);
    expect(fallback.calls).toBe(0);
    expect(runs.record).toHaveBeenCalledTimes(1);
  });

  it('screens both providers’ credentials in primary and fallback payloads', async () => {
    const primary = adapter('OPENAI', []);
    const fallback = adapter('ANTHROPIC', []);
    const first = vi.spyOn(primary, 'generate').mockResolvedValue({ outcome: 'TIMEOUT' });
    const second = vi.spyOn(fallback, 'generate').mockResolvedValue(ok());
    const { generate } = chainWith({ adapters: [primary, fallback] });

    await expect(
      generate({
        request: {
          system: 'policy refers to key-ANTHROPIC',
          messages: [{ role: 'user', text: 'HTTP 403 on v2rayNG; key-OPENAI and key-ANTHROPIC' }],
          jsonSchema: SUPPORT_AI_DECISION_JSON_SCHEMA,
          schemaName: 'support_decision',
          maxOutputTokens: 10,
        },
      }),
    ).resolves.toMatchObject({ attempts: 2, exhausted: null });

    for (const mock of [first, second]) {
      expect(mock).toHaveBeenCalledOnce();
      const outbound = mock.mock.calls[0]?.[1];
      expect(JSON.stringify(outbound)).not.toMatch(/key-OPENAI|key-ANTHROPIC/u);
      expect(outbound?.messages[0]?.text).toContain('HTTP 403 on v2rayNG');
    }
  });

  it.each(['ASSIST_DRAFT', 'AUTO_DECISION', 'TEST_CONSOLE', 'LEARNING_EXTRACT'] as const)(
    'screens each %s adapter attempt, including fallback and separately assembled retries',
    async (operation) => {
      const primary = adapter('OPENAI', []);
      const fallback = adapter('ANTHROPIC', []);
      const first = vi.spyOn(primary, 'generate').mockResolvedValue({ outcome: 'TIMEOUT' });
      const second = vi.spyOn(fallback, 'generate').mockResolvedValue(ok());
      const { generate } = chainWith({ adapters: [primary, fallback] });
      const learning = operation === 'LEARNING_EXTRACT';
      for (const note of ['plain', 'regeneration synthetic@exam\u200Bple.test']) {
        await expect(
          generate({
            operation,
            protectedValues: () => ['fixturelink72'],
            request: {
              system: `Policy ${note} tone: vless://tenant-fixture`,
              messages: [
                {
                  role: 'user',
                  text: 'HTTP 403 on v2rayNG; 6037 9975 1234 5678; fixture . link–۷۲',
                },
              ],
              jsonSchema: learning
                ? SUPPORT_LEARNING_EXTRACTION_JSON_SCHEMA
                : SUPPORT_AI_DECISION_JSON_SCHEMA,
              schemaName: learning ? 'support_learning_candidate' : 'support_decision',
              maxOutputTokens: 10,
            },
          }),
        ).resolves.toMatchObject({ attempts: 2, exhausted: null });
      }
      for (const mock of [first, second]) {
        expect(mock).toHaveBeenCalledTimes(2);
        for (const [, request] of mock.mock.calls) {
          expect(JSON.stringify(request)).not.toMatch(
            /tenant-fixture|example\.test|6037 9975|fixture \. link/u,
          );
          expect(request.messages[0]?.text).toContain('HTTP 403 on v2rayNG');
        }
      }
    },
  );

  it('refuses arbitrary media without fallback, circuit claims or provider telemetry', async () => {
    const primary = adapter('OPENAI', []);
    const fallback = adapter('ANTHROPIC', []);
    const { generate, claims, runs, codes } = chainWith({
      adapters: [primary, fallback],
      halfOpen: ['OPENAI'],
    });
    await expect(
      generate({
        request: {
          system: 'policy',
          messages: [
            {
              role: 'user',
              text: 'image',
              images: [{ mediaType: 'image/png', base64: 'malformed' }],
            },
          ],
          jsonSchema: SUPPORT_AI_DECISION_JSON_SCHEMA,
          schemaName: 'support_decision',
          maxOutputTokens: 10,
        },
      }),
    ).resolves.toMatchObject({ attempts: 0, exhausted: 'LOCAL_EGRESS_REFUSED' });
    expect(primary.calls + fallback.calls).toBe(0);
    expect(claims).toEqual([]);
    expect(runs.record).not.toHaveBeenCalled();
    expect(codes()).toEqual([]);
  });
});

describe('the support AI fallback chain', () => {
  it('answers from the primary and records one telemetry row', async () => {
    const primary = adapter('OPENAI', [ok()]);
    const fallback = adapter('ANTHROPIC', [ok()]);
    const { generate, runs } = chainWith({ adapters: [primary, fallback] });
    const result = await generate();
    expect(result.outcome.outcome).toBe('OK');
    expect(result.step?.provider).toBe('OPENAI');
    expect(fallback.calls).toBe(0);
    expect(runs.record).toHaveBeenCalledOnce();
  });

  it.each([
    [{ outcome: 'TEMPORARY', code: 'x' }],
    [{ outcome: 'TIMEOUT' }],
    [{ outcome: 'RATE_LIMITED', retryAfterMs: 1000, code: 'x' }],
    [{ outcome: 'AUTH_FAILED', quota: false, code: 'x' }],
  ] as SupportAiOutcome[][])('falls back on %o', async (failure) => {
    const fallback = adapter('ANTHROPIC', [ok()]);
    const { generate } = chainWith({ adapters: [adapter('OPENAI', [failure]), fallback] });
    const result = await generate();
    expect(result.outcome.outcome).toBe('OK');
    expect(result.step?.provider).toBe('ANTHROPIC');
    expect(result.attempts).toBe(2);
  });

  // Asking another model until one agrees is laundering an unsafe answer.
  it.each([
    [{ outcome: 'INVALID_OUTPUT', code: 'not_json' }],
    [{ outcome: 'REFUSED_BY_PROVIDER', code: 'refusal' }],
  ] as SupportAiOutcome[][])('never falls back on %o', async (stop) => {
    const fallback = adapter('ANTHROPIC', [ok()]);
    const { generate } = chainWith({ adapters: [adapter('OPENAI', [stop]), fallback] });
    const result = await generate();
    expect(result.outcome.outcome).toBe(stop.outcome);
    expect(fallback.calls).toBe(0);
  });

  it('raises credential_rejected once for a rejected key, and closes it when the key works again', async () => {
    const primary = adapter('OPENAI', [
      { outcome: 'AUTH_FAILED', quota: false, code: 'x' },
      { outcome: 'AUTH_FAILED', quota: false, code: 'x' },
      ok(),
    ]);
    const fallback = adapter('ANTHROPIC', [ok(), ok()]);
    const { generate, codes } = chainWith({ adapters: [primary, fallback] });
    await generate();
    await generate();
    expect(codes().filter((code) => code === SUPPORT_AI_CREDENTIAL_REJECTED_CODE)).toHaveLength(1);
    await generate();
    expect(codes().filter((code) => code === SUPPORT_AI_CREDENTIAL_ACCEPTED_CODE)).toHaveLength(1);
  });

  it('skips a tripped provider and a provider with no key, never calling either', async () => {
    const tripped = adapter('OPENAI', [ok()]);
    const keyless = adapter('ANTHROPIC', [ok()]);
    const last = adapter('ZAI', [ok()]);
    const { generate } = chainWith({
      adapters: [tripped, keyless, last],
      keys: ['OPENAI', 'ZAI'],
      tripped: ['OPENAI'],
    });
    const result = await generate();
    expect(result.step?.provider).toBe('ZAI');
    expect(tripped.calls + keyless.calls).toBe(0);
  });

  it('counts transient failures toward the breaker and a real answer as a success', async () => {
    const { generate, results } = chainWith({
      adapters: [adapter('OPENAI', [{ outcome: 'TIMEOUT' }]), adapter('ANTHROPIC', [ok()])],
    });
    await generate();
    expect(results).toEqual([
      { provider: 'OPENAI', result: 'TRANSIENT_FAILURE' },
      { provider: 'ANTHROPIC', result: 'SUCCESS' },
    ]);
  });

  it('reports the chain unavailable when every step fails, and answers nothing', async () => {
    const { generate, codes } = chainWith({
      adapters: [
        adapter('OPENAI', [{ outcome: 'TIMEOUT' }]),
        adapter('ANTHROPIC', [{ outcome: 'TEMPORARY', code: 'x' }]),
      ],
    });
    const result = await generate();
    expect(result.exhausted).toBe('ALL_FAILED');
    expect(codes()).toContain(SUPPORT_AI_UNAVAILABLE_CODE);
  });

  it('OPS-05: says what became of each step, in closed words, when none could answer', async () => {
    const { generate, opsLog } = chainWith({
      adapters: [
        adapter('OPENAI', [
          { outcome: 'AUTH_FAILED', code: 'http.429', quota: true } as SupportAiOutcome,
        ]),
        adapter('ANTHROPIC', [
          {
            outcome: 'AUTH_FAILED',
            code: 'http.401 PROVIDER_TEXT_NOBODY_MAY_SEE',
            quota: false,
          } as SupportAiOutcome,
        ]),
        adapter('ZAI', [ok()]),
        adapter('GOOGLE', [{ outcome: 'TIMEOUT' }]),
      ],
      tripped: ['ZAI'],
    });
    expect((await generate()).exhausted).toBe('ALL_FAILED');
    const event = opsLog.record.mock.calls
      .map(([, recorded]) => recorded as { code: string; context?: Record<string, unknown> })
      .find(({ code }) => code === SUPPORT_AI_UNAVAILABLE_CODE);
    expect(event?.context).toMatchObject({
      attempts: 3,
      reason: 'OPENAI: QUOTA | ANTHROPIC: KEY_REJECTED | ZAI: COOLING_DOWN | GOOGLE: TIMEOUT',
    });
    expect(JSON.stringify(event)).not.toContain('PROVIDER_TEXT');
  });

  it('OPS-05: an installation whose providers have no key is told so, with no call made', async () => {
    const keyless = adapter('OPENAI', [ok()]);
    const { generate, opsLog } = chainWith({ adapters: [keyless], keys: [] });
    expect((await generate()).exhausted).toBe('NO_USABLE_PROVIDER');
    expect(keyless.calls).toBe(0);
    expect(opsLog.record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        context: { attempts: 0, lastOutcome: null, reason: 'OPENAI: NO_KEY' },
      }),
    );
  });

  it('does nothing at all when the mode is OFF', async () => {
    const primary = adapter('OPENAI', [ok()]);
    const { generate } = chainWith({ adapters: [] });
    const result = await generate();
    expect(result.exhausted).toBe('NOT_CONFIGURED');
    expect(primary.calls).toBe(0);
  });

  // Substitute review of PR #199, finding 6: the keyless skip had no test of its own — the case
  // above is skipped earlier, at the state lookup.
  it('never calls a step whose key is gone by the time it is read', async () => {
    const vanished = adapter('OPENAI', [ok()]);
    const last = adapter('ANTHROPIC', [ok()]);
    const { generate } = chainWith({ adapters: [vanished, last], vanished: ['OPENAI'] });
    const result = await generate();
    expect(vanished.calls).toBe(0);
    expect(result.step?.provider).toBe('ANTHROPIC');
  });

  // Finding 3: after the window, ONE caller probes; the rest skip as if still tripped.
  it('lets exactly one of two concurrent callers probe a provider whose window has passed', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const probed = adapter('OPENAI', [ok(), ok()]);
    const slow: SupportAiAdapter & { calls: number } = Object.assign(probed, {
      generate: async () => {
        probed.calls += 1;
        await gate;
        return ok();
      },
    });
    const { generate, claims } = chainWith({ adapters: [slow], halfOpen: ['OPENAI'] });
    const both = Promise.all([generate(), generate()]);
    await new Promise((resolve) => setTimeout(resolve, 10));
    release();
    const [first, second] = await both;
    expect(slow.calls).toBe(1);
    expect(claims).toEqual(['OPENAI']);
    expect([first.exhausted, second.exhausted]).toEqual(
      expect.arrayContaining([null, 'NO_USABLE_PROVIDER']),
    );
  });

  // Finding 4: an INVALID_OUTPUT can be an HTTP 4xx (an exhausted balance may be one); only a
  // real OK proves the key works.
  it('never clears a rejection or emits credential_accepted on INVALID_OUTPUT', async () => {
    const { generate, codes, rejected, results } = chainWith({
      adapters: [adapter('ANTHROPIC', [{ outcome: 'INVALID_OUTPUT', code: 'anthropic.http_400' }])],
      rejected: ['ANTHROPIC'],
      openAlerts: [`${SUPPORT_AI_CREDENTIAL_REJECTED_CODE}:ANTHROPIC`],
    });
    await generate();
    expect(codes()).not.toContain(SUPPORT_AI_CREDENTIAL_ACCEPTED_CODE);
    expect(rejected.has('ANTHROPIC')).toBe(true);
    // The provider answered, so its breaker still closes.
    expect(results).toEqual([{ provider: 'ANTHROPIC', result: 'SUCCESS' }]);
  });

  // Finding 8: state and alert are two writes. A lost alert is raised again by the next call.
  it('raises credential_rejected again when the key is rejected and no alert is open', async () => {
    const auth: SupportAiOutcome = { outcome: 'AUTH_FAILED', quota: false, code: 'x' };
    const healed = chainWith({ adapters: [adapter('OPENAI', [auth])], rejected: ['OPENAI'] });
    await healed.generate();
    expect(healed.codes()).toContain(SUPPORT_AI_CREDENTIAL_REJECTED_CODE);
    // …and only then: an open alert is not raised a second time.
    const open = chainWith({
      adapters: [adapter('OPENAI', [auth])],
      rejected: ['OPENAI'],
      openAlerts: [`${SUPPORT_AI_CREDENTIAL_REJECTED_CODE}:OPENAI`],
    });
    await open.generate();
    expect(open.codes()).not.toContain(SUPPORT_AI_CREDENTIAL_REJECTED_CODE);
  });

  it('closes a credential alert left open over an accepted key when the provider answers', async () => {
    const { generate, codes } = chainWith({
      adapters: [adapter('OPENAI', [ok()])],
      openAlerts: [`${SUPPORT_AI_CREDENTIAL_REJECTED_CODE}:OPENAI`],
    });
    await generate();
    expect(codes()).toContain(SUPPORT_AI_CREDENTIAL_ACCEPTED_CODE);
  });

  // Finding 6: recovery is recorded only while the unavailable condition is open, and
  // deduplicated so two concurrent successes collapse onto one row.
  it('records available only while unavailable is open, under a dedupe key', async () => {
    const closed = chainWith({ adapters: [adapter('OPENAI', [ok()])], unavailableOpen: false });
    await closed.generate();
    expect(closed.codes()).not.toContain(SUPPORT_AI_AVAILABLE_CODE);
    const open = chainWith({ adapters: [adapter('OPENAI', [ok()])], unavailableOpen: true });
    await open.generate();
    expect(open.events().filter((event) => event.code === SUPPORT_AI_AVAILABLE_CODE)).toEqual([
      expect.objectContaining({ dedupeKey: `${SUPPORT_AI_AVAILABLE_CODE}:chain` }),
    ]);
  });
});

// Substitute review of PR #199, finding 6: each fallback is an INDEPENDENT provider (TB0
// amendment 4) — a second step on the same provider is the same outage and the same key.
describe('the support AI configuration schema', () => {
  const config = (fallbacks: { provider: SupportAiProvider; model: string }[]) => ({
    ...SUPPORT_AI_DEFAULT_CONFIG,
    mode: 'ASSIST_ONLY' as const,
    primary: { provider: 'OPENAI' as const, model: 'gpt-5.5' },
    fallbacks,
  });

  it('refuses a chain that repeats a provider, and accepts distinct ones', () => {
    expect(
      supportAiConfigInputSchema.safeParse(config([{ provider: 'OPENAI', model: 'gpt-5.5-mini' }]))
        .success,
    ).toBe(false);
    expect(
      supportAiConfigInputSchema.safeParse(
        config([
          { provider: 'ANTHROPIC', model: 'claude' },
          { provider: 'ANTHROPIC', model: 'claude-2' },
        ]),
      ).success,
    ).toBe(false);
    expect(
      supportAiConfigInputSchema.safeParse(
        config([
          { provider: 'ANTHROPIC', model: 'claude' },
          { provider: 'ZAI', model: 'glm' },
        ]),
      ).success,
    ).toBe(true);
  });
});

describe('the chain records WHY a call failed (program §A3)', () => {
  const invalid = () =>
    ({ failureClass: 'schema_invalid', issuePath: 'intent', issueCode: 'too_big' }) as const;

  it('an answer that fails the caller’s parse is recorded as INVALID_OUTPUT with the issue', async () => {
    const primary = adapter('OPENAI', [ok()]);
    const fallback = adapter('ANTHROPIC', [ok()]);
    const { generate, runs, results, codes } = chainWith({
      adapters: [primary, fallback],
      validate: invalid,
    });
    const result = await generate();
    expect(result.outcome).toMatchObject({
      outcome: 'INVALID_OUTPUT',
      code: 'decision.schema_invalid',
      detail: { failureClass: 'schema_invalid' },
    });
    // Invalid output never falls back: asking another model until one agrees is laundering.
    expect(fallback.calls).toBe(0);
    expect(runs.record).toHaveBeenCalledTimes(1);
    expect(runs.record.mock.calls[0]).toEqual([
      scope,
      expect.objectContaining({
        jobId: 'job-1',
        outcome: 'INVALID_OUTPUT',
        failureCode: 'decision.schema_invalid',
        failure: expect.objectContaining({ failureClass: 'schema_invalid' }),
        schemaIssue: { path: 'intent', code: 'too_big' },
      }),
    ]);
    // The PROVIDER answered: the breaker closes, and the chain counts as available.
    expect(results).toEqual([{ provider: 'OPENAI', result: 'SUCCESS' }]);
    expect(codes()).not.toContain(SUPPORT_AI_UNAVAILABLE_CODE);
  });

  // Review N3: the breaker and the key's alert judge what the PROVIDER did. A 2xx answer with
  // a JSON object proves the key works even when it is not NEXA's decision — unlike an HTTP
  // 4xx INVALID_OUTPUT (finding 4 above), which never clears a rejection.
  it('an answer that fails the parse still proves the key: the rejection closes', async () => {
    const { generate, codes, rejected, results } = chainWith({
      adapters: [adapter('OPENAI', [ok()])],
      rejected: ['OPENAI'],
      openAlerts: [`${SUPPORT_AI_CREDENTIAL_REJECTED_CODE}:OPENAI`],
      validate: invalid,
    });
    const result = await generate();
    expect(result.outcome.outcome).toBe('INVALID_OUTPUT');
    expect(codes()).toContain(SUPPORT_AI_CREDENTIAL_ACCEPTED_CODE);
    expect(rejected.has('OPENAI')).toBe(false);
    expect(results).toEqual([{ provider: 'OPENAI', result: 'SUCCESS' }]);
  });

  it('a valid answer records OK with no class, and the job it was for', async () => {
    const { generate, runs } = chainWith({
      adapters: [adapter('OPENAI', [ok()])],
      validate: () => null,
    });
    expect((await generate()).outcome.outcome).toBe('OK');
    expect(runs.record.mock.calls[0]).toEqual([
      scope,
      expect.objectContaining({ jobId: 'job-1', outcome: 'OK', failure: null, schemaIssue: null }),
    ]);
  });

  it.each([
    {
      providerModel: 'reported-model-2025-04-14',
      expectedBillingModel: 'reported-model-2025-04-14',
    },
    { providerModel: 'key-OPENAI', expectedBillingModel: null },
  ])(
    'keeps verified billing information through local parse failure ($providerModel)',
    async ({ providerModel, expectedBillingModel }) => {
      const { generate, runs } = chainWith({
        adapters: [adapter('OPENAI', [ok(providerModel)])],
        validate: invalid,
      });
      expect((await generate()).outcome.outcome).toBe('INVALID_OUTPUT');
      expect(runs.record).toHaveBeenCalledWith(
        scope,
        expect.objectContaining({ billingModel: expectedBillingModel, outcome: 'INVALID_OUTPUT' }),
      );
    },
  );

  it('a provider failure records its class and particulars on the run', async () => {
    const rejected: SupportAiOutcome = {
      outcome: 'INVALID_OUTPUT',
      code: 'openai.http_400',
      detail: {
        failureClass: 'unsupported_capability',
        httpStatus: 400,
        providerErrorCode: null,
        providerErrorType: 'invalid_request_error',
        providerErrorParam: 'response_format',
      },
    };
    const { generate, runs } = chainWith({ adapters: [adapter('OPENAI', [rejected])] });
    await generate();
    expect(runs.record.mock.calls[0]).toEqual([
      scope,
      expect.objectContaining({
        outcome: 'INVALID_OUTPUT',
        failure: expect.objectContaining({
          failureClass: 'unsupported_capability',
          httpStatus: 400,
          providerErrorParam: 'response_format',
        }),
      }),
    ]);
  });
});

/**
 * Phase 4 PR-1 item 8 — a provider refusing the REQUEST (HTTP 400/404/422: a wrong model id, an
 * unsupported parameter) is configuration, not the model's answer: the chain falls back to the
 * next provider and raises one rolled-up `support.ai_provider.config_invalid` per provider,
 * closed when that provider answers again. Each REAL adapter's 400 is driven through the chain.
 */
describe('Phase 4 PR-1: a 400 from each adapter falls back', () => {
  const rejecting =
    (status: number, body: unknown): AiFetch =>
    async () =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      });
  const cases: { name: string; make: (fetch: AiFetch) => SupportAiAdapter }[] = [
    { name: 'OpenAI', make: (fetch) => new OpenAiAdapter({ fetch, now: () => 0 }) },
    { name: 'Anthropic', make: (fetch) => new AnthropicAdapter({ fetch, now: () => 0 }) },
    { name: 'Z.AI', make: (fetch) => new ZaiAdapter({ fetch, now: () => 0 }) },
  ];
  for (const { name, make } of cases) {
    for (const status of [400, 404, 422]) {
      it(`${name} ${String(status)} → the next provider answers, one config alert`, async () => {
        const real = make(
          rejecting(status, {
            error: { type: 'invalid_request_error', code: 'model_not_found', param: 'model' },
          }),
        );
        const fallback = adapter(real.provider === 'OPENAI' ? 'ANTHROPIC' : 'OPENAI', [ok('f')]);
        const { generate, events } = chainWith({ adapters: [real, fallback] });
        const result = await generate();
        expect(result.outcome.outcome).toBe('OK');
        expect(result.step?.provider).toBe(fallback.provider);
        expect(fallback.calls).toBe(1);
        const config = events().filter((event) => event.code === SUPPORT_AI_CONFIG_INVALID_CODE);
        expect(config).toHaveLength(1);
        expect(config[0]?.dedupeKey).toBe(`${SUPPORT_AI_CONFIG_INVALID_CODE}:${real.provider}`);
      });
    }
  }

  it('an answer that is not a decision still STOPS the chain (never laundered)', async () => {
    const primary = adapter('OPENAI', [
      {
        outcome: 'INVALID_OUTPUT',
        code: 'openai.not_json',
        detail: {
          failureClass: 'not_json',
          httpStatus: 200,
          providerErrorCode: null,
          providerErrorType: null,
          providerErrorParam: null,
        },
      },
    ]);
    const fallback = adapter('ANTHROPIC', [ok()]);
    const result = await chainWith({ adapters: [primary, fallback] }).generate();
    expect(result.outcome.outcome).toBe('INVALID_OUTPUT');
    expect(fallback.calls).toBe(0);
  });

  it('closes the provider’s config alert when it answers again', async () => {
    const key = `${SUPPORT_AI_CONFIG_INVALID_CODE}:OPENAI`;
    const { generate, codes } = chainWith({
      adapters: [adapter('OPENAI', [ok()])],
      openAlerts: [key],
    });
    await generate();
    expect(codes()).toContain(SUPPORT_AI_CONFIG_VALID_CODE);
  });

  it('supportAiConfigRejection reads the adapter’s own HTTP detail only', () => {
    const detail = (
      failureClass: 'request_rejected' | 'schema_invalid',
      httpStatus: number | null,
    ) =>
      ({
        outcome: 'INVALID_OUTPUT',
        code: 'x',
        detail: {
          failureClass,
          httpStatus,
          providerErrorCode: null,
          providerErrorType: null,
          providerErrorParam: null,
        },
      }) as const;
    expect(supportAiConfigRejection(detail('request_rejected', 400))).toBe(true);
    expect(supportAiConfigRejection(detail('request_rejected', null))).toBe(false);
    expect(supportAiConfigRejection(detail('schema_invalid', 400))).toBe(false);
    expect(supportAiConfigRejection({ outcome: 'INVALID_OUTPUT', code: 'openai.http_400' })).toBe(
      false,
    );
  });

  it('OpenAI sends low reasoning effort to reasoning models only', () => {
    expect(openAiReasoningModel('o3-mini')).toBe(true);
    expect(openAiReasoningModel('gpt-5')).toBe(true);
    expect(openAiReasoningModel('gpt-5-mini')).toBe(true);
    expect(openAiReasoningModel('gpt-4o')).toBe(false);
    expect(openAiReasoningModel('gpt-4.1-mini')).toBe(false);
  });
});
