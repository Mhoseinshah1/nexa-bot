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

export interface ProviderReservationRates extends ProviderPriceRates {
  readonly audioMicrosPerMinute: bigint | null;
}

export type ProviderAttemptCeiling =
  | {
      readonly kind: 'generation';
      /** Verified model bound for the final payload, including all envelope, image and cache tokens. */
      readonly inputTokens: number | null;
      /** Verified model bound for all billable output, including reasoning. */
      readonly outputTokens: number | null;
      readonly cacheWrite: 'NONE' | 'FIVE_MINUTES' | 'ONE_HOUR';
    }
  | { readonly kind: 'transcription'; readonly audioSeconds: number | null };

const microsDenominator = 1_000_000n;
const maxStoredMicros = 9_223_372_036_854_775_807n;

/** Upper estimate for a single screened attempt. A missing applicable rate prevents a call. */
export function estimateAttemptReservationMicros(
  ceiling: ProviderAttemptCeiling,
  price: ProviderReservationRates,
): bigint | null {
  if (ceiling.kind === 'transcription') {
    const rate = price.audioMicrosPerMinute;
    if (!positiveInt(ceiling.audioSeconds) || rate === null || rate < 0n) return null;
    const micros = divideUp(BigInt(ceiling.audioSeconds) * rate, 60n);
    return micros <= maxStoredMicros ? micros : null;
  }

  if (!positiveInt(ceiling.inputTokens) || !positiveInt(ceiling.outputTokens)) return null;
  const inputTokens = BigInt(ceiling.inputTokens);
  const outputTokens = BigInt(ceiling.outputTokens);
  const base = highRateNumerator(ceiling.cacheWrite, inputTokens, outputTokens, price);
  if (base === null) return null;

  const longPrompt = price.longPrompt;
  let upper = base;
  if (longPrompt !== null && inputTokens > BigInt(longPrompt.thresholdTokens)) {
    const long = highRateNumerator(ceiling.cacheWrite, inputTokens, outputTokens, longPrompt.rates);
    if (long === null) return null;
    if (long > upper) upper = long;
  }
  const micros = divideUp(upper, microsDenominator);
  return micros <= maxStoredMicros ? micros : null;
}

function highRateNumerator(
  cacheMode: Extract<ProviderAttemptCeiling, { kind: 'generation' }>['cacheWrite'],
  inputTokens: bigint,
  outputTokens: bigint,
  rates: ProviderTokenRates,
): bigint | null {
  const cacheWrite =
    cacheMode === 'FIVE_MINUTES'
      ? (rates.cacheWriteFiveMinuteMicrosPerMillion ?? rates.cacheWriteMicrosPerMillion)
      : (rates.cacheWriteOneHourMicrosPerMillion ?? rates.cacheWriteMicrosPerMillion);
  if (
    rates.inputMicrosPerMillion < 0n ||
    rates.outputMicrosPerMillion < 0n ||
    (cacheMode !== 'NONE' && (cacheWrite === null || cacheWrite < 0n))
  )
    return null;
  let inputRate = rates.inputMicrosPerMillion;
  // A chargeable cache write replaces the ordinary input charge for those same tokens.
  if (cacheMode !== 'NONE' && cacheWrite !== null && cacheWrite > inputRate) inputRate = cacheWrite;
  const cacheRead = rates.cachedInputMicrosPerMillion;
  if (cacheRead !== null && cacheRead > inputRate) inputRate = cacheRead;
  return inputTokens * inputRate + outputTokens * rates.outputMicrosPerMillion;
}

const positiveInt = (value: number | null): value is number =>
  value !== null && Number.isSafeInteger(value) && value > 0;
const divideUp = (value: bigint, denominator: bigint): bigint =>
  (value + denominator - 1n) / denominator;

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
  const micros = divideUp(numerator, microsDenominator);
  return micros <= maxStoredMicros ? micros : null;
}
