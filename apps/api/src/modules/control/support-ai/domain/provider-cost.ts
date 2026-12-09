import type { SupportAiUsage } from '@nexa/contracts';

export interface ProviderTokenRates {
  readonly inputMicrosPerMillion: bigint;
  readonly outputMicrosPerMillion: bigint;
  readonly cachedInputMicrosPerMillion: bigint | null;
  readonly cacheWriteMicrosPerMillion: bigint | null;
  readonly cacheWriteFiveMinuteMicrosPerMillion: bigint | null;
  readonly cacheWriteOneHourMicrosPerMillion: bigint | null;
}

export interface ProviderPriceRates extends ProviderTokenRates {
  readonly longPrompt: {
    readonly thresholdTokens: number;
    readonly rates: ProviderTokenRates;
  } | null;
}

const microsDenominator = 1_000_000n;
const maxStoredMicros = 9_223_372_036_854_775_807n;

/** Provider image inputs and reasoning outputs are already included in the applicable totals. */
export function estimatedTokenCostMicros(
  usage: SupportAiUsage,
  price: ProviderPriceRates,
): bigint | null {
  const { inputTokens, outputTokens } = usage;
  const cached = usage.cachedInputTokens ?? 0;
  const written = usage.cacheWriteInputTokens ?? 0;
  const fiveMinutes = usage.cacheWriteFiveMinuteTokens;
  const oneHour = usage.cacheWriteOneHourTokens;
  if (
    usage.incompleteCacheUsage === true ||
    inputTokens === null ||
    outputTokens === null ||
    [inputTokens, outputTokens, cached, written, fiveMinutes ?? 0, oneHour ?? 0].some(
      (count) => !Number.isSafeInteger(count) || count < 0,
    ) ||
    ((cached > 0 || written > 0) && usage.cacheAccounting === undefined) ||
    (usage.cacheAccounting === 'INPUT_SUBSET' && (cached > inputTokens || written > 0)) ||
    ((fiveMinutes !== undefined || oneHour !== undefined) &&
      (fiveMinutes === undefined || oneHour === undefined || fiveMinutes + oneHour !== written))
  ) {
    return null;
  }
  const separateCache = usage.cacheAccounting === 'SEPARATE_INPUT';
  const totalInput = BigInt(inputTokens) + (separateCache ? BigInt(cached) + BigInt(written) : 0n);
  const rates =
    price.longPrompt !== null && totalInput > BigInt(price.longPrompt.thresholdTokens)
      ? price.longPrompt.rates
      : price;
  const ordinaryInput = separateCache ? inputTokens : inputTokens - cached;
  const components: [number, bigint | null][] = [
    [ordinaryInput, rates.inputMicrosPerMillion],
    [outputTokens, rates.outputMicrosPerMillion],
    [cached, rates.cachedInputMicrosPerMillion],
  ];
  if (fiveMinutes !== undefined && oneHour !== undefined) {
    components.push(
      [fiveMinutes, rates.cacheWriteFiveMinuteMicrosPerMillion ?? rates.cacheWriteMicrosPerMillion],
      [oneHour, rates.cacheWriteOneHourMicrosPerMillion ?? rates.cacheWriteMicrosPerMillion],
    );
  } else {
    components.push([written, rates.cacheWriteMicrosPerMillion]);
  }

  let numerator = 0n;
  for (const [count, rate] of components) {
    if (count === 0) continue;
    if (rate === null || rate < 0n) return null;
    numerator += BigInt(count) * rate;
  }
  const micros = (numerator + microsDenominator - 1n) / microsDenominator;
  return micros <= maxStoredMicros ? micros : null;
}
