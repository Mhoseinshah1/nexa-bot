import { describe, expect, it, vi } from 'vitest';
import { SUPPORT_AI_DECISION_JSON_SCHEMA } from '@nexa/contracts';
import { encodeRgbPng } from '../../apps/api/src/infrastructure/qr/png-codec';
import type { SupportAiAdapter } from '../../apps/api/src/modules/control/support-ai/application/ports';
import {
  prepareProviderAttempt,
  PROVIDER_EGRESS_BLOCKED,
} from '../../apps/api/src/modules/control/support-ai/application/provider-text-attempt';
import {
  normalizedImageDigest,
  ReviewedSupportMediaAuthority,
  type ReviewedImageGrant,
  type ReviewedImageSelection,
} from '../../apps/api/src/modules/control/support-ai/application/reviewed-support-media';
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
    for (const kind of ['EXHAUSTED', 'DUPLICATE', 'RECONCILIATION_REQUIRED'] as const) {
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

describe('one-use reviewed screenshot provider egress', () => {
  const step = { provider: 'OPENAI', model: 'synthetic' } as const;
  const selections: readonly ReviewedImageSelection[] = [1, 2].map((value) => ({
    source: {
      channel: 'BUSINESS',
      threadId: 'fixture-thread',
      messageId: `fixture-photo-${value}`,
      customerId: 'fixture-customer',
      botInstanceId: 'fixture-bot',
      revision: '1',
      controlEpoch: 5,
      attachmentReferenceSha256: String(value).repeat(64),
    },
    image: {
      mediaType: 'image/png',
      base64: Buffer.from(
        encodeRgbPng({ width: 128, height: 128, rgb: Buffer.alloc(128 * 128 * 3, value) }),
      ).toString('base64'),
    },
  }));

  it.each(['exact', 'reordered', 'duplicate', 'missing', 'wrong-model'] as const)(
    'authorizes once and rejects changed outbound payloads (%s)',
    async (variant) => {
      const { service, repository, held } = subject();
      const consumeReviewedImages = vi.fn(async () => true);
      const authority = new ReviewedSupportMediaAuthority(
        { consumeReviewedImages },
        { now: () => startedAt },
      );
      const generate = vi.fn<SupportAiAdapter['generate']>().mockResolvedValue({
        outcome: 'OK',
        model: step.model,
        output: {},
        usage: { inputTokens: 10, outputTokens: 5 },
      });
      const adapter: SupportAiAdapter = {
        provider: step.provider,
        capabilities: {
          structuredOutput: true,
          vision: true,
          maxImageBytes: 500_000,
          imageMediaTypes: ['image/png'],
        },
        generate,
        testConnection: vi.fn(),
      };
      const images = selections.map(({ image }) => image);
      const outboundImages =
        variant === 'reordered'
          ? [...images].reverse()
          : variant === 'duplicate'
            ? [images[0]!, images[0]!]
            : variant === 'missing'
              ? images.slice(1)
              : images;
      const request = {
        model: variant === 'wrong-model' ? 'different-model' : step.model,
        system: 'Synthetic fixture instruction',
        messages: [
          { role: 'user' as const, text: 'synthetic@example.test', images: outboundImages },
        ],
        timeoutMs: 1_000,
        maxOutputTokens: 16,
        schemaName: 'support_decision',
        jsonSchema: SUPPORT_AI_DECISION_JSON_SCHEMA,
      };
      const credential = { apiKey: 'fixture-only', region: null } as const;
      expect(prepareProviderAttempt(adapter, credential, request, 'runtime')).toBeNull();
      const run = prepareProviderAttempt(adapter, credential, request, 'reviewed-runtime');
      if (run === null) throw new Error('Expected the bounded fixture to prepare without egress.');
      expect(await run(undefined, undefined, {} as ReviewedImageGrant)).toEqual(
        PROVIDER_EGRESS_BLOCKED,
      );
      let permit: ReviewedImageGrant | null = null;
      const result = await service.run(
        scope,
        {
          ...input,
          reviewedMedia: step,
          authorizeEgress: async (attempt) => {
            if (attempt === undefined) return false;
            permit = await authority.authorize(
              scope,
              {
                jobId: 'fixture-job',
                configVersion: 3,
                consentRevision: 'version-4',
                selections,
                step,
                attempt,
              },
              {} as never,
            );
            return permit !== null;
          },
        },
        async () => {
          const outcome = await run(undefined, undefined, permit ?? undefined);
          expect(await run(undefined, undefined, permit ?? undefined)).toEqual(
            PROVIDER_EGRESS_BLOCKED,
          );
          return outcome;
        },
      );
      expect(consumeReviewedImages).toHaveBeenCalledExactlyOnceWith(
        scope,
        expect.objectContaining({
          jobId: 'fixture-job',
          consentRevision: 'version-4',
          attempt: expect.objectContaining({ attemptId: input.attemptId, priceId: quote.priceId }),
          sources: selections.map(({ source, image }) => ({
            ...source,
            ...normalizedImageDigest(image),
          })),
        }),
        startedAt,
        {},
      );
      if (variant !== 'exact') {
        expect(result).toEqual({ kind: 'COMPLETED', outcome: PROVIDER_EGRESS_BLOCKED });
        expect(generate).not.toHaveBeenCalled();
        expect(held.beginEgress).not.toHaveBeenCalled();
        expect(held.abandonBeforeEgress).toHaveBeenCalledOnce();
        expect(repository.settle).not.toHaveBeenCalled();
      } else {
        expect(result).toMatchObject({ kind: 'COMPLETED', outcome: { outcome: 'OK' } });
        expect(generate).toHaveBeenCalledOnce();
        const passed = generate.mock.calls[0]?.[1];
        expect(passed?.messages[0]?.images).toEqual(images);
        expect(passed?.messages[0]?.text).not.toContain('synthetic@example.test');
        expect(repository.settle).toHaveBeenCalledWith(scope, input.attemptId, {
          state: 'SETTLED',
          actualMicros: 15n,
        });
      }
    },
  );
});
