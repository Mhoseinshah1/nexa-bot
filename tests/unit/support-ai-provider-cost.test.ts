import { describe, expect, it } from 'vitest';
import {
  estimatedTokenCostMicros,
  type ProviderPriceRates,
} from '../../apps/api/src/modules/control/support-ai/domain/provider-cost.js';

const rates: ProviderPriceRates = {
  inputMicrosPerMillion: 1_000_000n,
  outputMicrosPerMillion: 4_000_000n,
  cachedInputMicrosPerMillion: 100_000n,
  cacheWriteMicrosPerMillion: null,
  cacheWriteFiveMinuteMicrosPerMillion: 2_000_000n,
  cacheWriteOneHourMicrosPerMillion: 3_000_000n,
  longPrompt: null,
};

describe('estimatedTokenCostMicros', () => {
  it('charges only uncached input at the ordinary rate and does not double count reasoning', () => {
    expect(
      estimatedTokenCostMicros(
        {
          inputTokens: 100,
          outputTokens: 50,
          cachedInputTokens: 40,
          reasoningOutputTokens: 20,
          cacheAccounting: 'INPUT_SUBSET',
        },
        rates,
      ),
    ).toBe(264n);
  });

  it('bills separate input and cache write tiers above the full prompt threshold', () => {
    expect(
      estimatedTokenCostMicros(
        {
          inputTokens: 10,
          outputTokens: 1,
          cachedInputTokens: 20,
          cacheWriteInputTokens: 30,
          cacheWriteFiveMinuteTokens: 12,
          cacheWriteOneHourTokens: 18,
          cacheAccounting: 'SEPARATE_INPUT',
        },
        {
          ...rates,
          longPrompt: {
            thresholdTokens: 50,
            rates: { ...rates, inputMicrosPerMillion: 2_000_000n },
          },
        },
      ),
    ).toBe(104n);
  });

  it('keeps unknown and unpriced components out of the cost ledger', () => {
    expect(
      estimatedTokenCostMicros(
        { inputTokens: 10, outputTokens: 5, incompleteCacheUsage: true },
        rates,
      ),
    ).toBeNull();
    expect(estimatedTokenCostMicros({ inputTokens: null, outputTokens: 1 }, rates)).toBeNull();
    expect(
      estimatedTokenCostMicros(
        { inputTokens: 2, outputTokens: 1, cachedInputTokens: 3, cacheAccounting: 'INPUT_SUBSET' },
        rates,
      ),
    ).toBeNull();
    expect(
      estimatedTokenCostMicros(
        {
          inputTokens: 2,
          outputTokens: 1,
          cacheWriteInputTokens: 3,
          cacheAccounting: 'SEPARATE_INPUT',
        },
        rates,
      ),
    ).toBeNull();
  });

  it('rounds once in integer USD micros and rejects an out-of-range estimate', () => {
    expect(
      estimatedTokenCostMicros(
        { inputTokens: 1, outputTokens: 1 },
        { ...rates, inputMicrosPerMillion: 1n, outputMicrosPerMillion: 1n },
      ),
    ).toBe(1n);
    expect(
      estimatedTokenCostMicros(
        { inputTokens: 2, outputTokens: 1 },
        { ...rates, inputMicrosPerMillion: 10n ** 25n },
      ),
    ).toBeNull();
  });
});
