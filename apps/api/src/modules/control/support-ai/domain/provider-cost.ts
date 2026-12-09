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
  readonly imageInputTokens: number | null;
  readonly audioMicrosPerMinute: bigint | null;
}

export type ProviderAttemptSize =
  | {
      readonly kind: 'generation';
      /** UTF-8 bytes of the screened provider request envelope, excluding encoded media. */
      readonly textBytes: number;
      readonly outputTokenLimit: number;
      readonly images: number;
      readonly cacheWrite: 'NONE' | 'FIVE_MINUTES' | 'ONE_HOUR';
    }
  | { readonly kind: 'transcription'; readonly audioSeconds: number };

const microsDenominator = 1_000_000n;
const maxStoredMicros = 9_223_372_036_854_775_807n;

/** Upper estimate for a single screened attempt. A missing applicable rate prevents a call. */
export function estimateAttemptReservationMicros(
  size: ProviderAttemptSize,
  price: ProviderReservationRates,
): bigint | null {
  if (size.kind === 'transcription') {
    const rate = price.audioMicrosPerMinute;
    if (
      !Number.isSafeInteger(size.audioSeconds) ||
      size.audioSeconds < 1 ||
      rate === null ||
      rate < 0n
    )
      return null;
    const micros = divideUp(BigInt(size.audioSeconds) * rate, 60n);
    return micros <= maxStoredMicros ? micros : null;
  }

  if (
    !positiveInt(size.outputTokenLimit) ||
    !nonnegativeInt(size.textBytes) ||
    !nonnegativeInt(size.images) ||
    (size.images > 0 && (price.imageInputTokens === null || !positiveInt(price.imageInputTokens)))
  )
    return null;
  const imageTokens = size.images === 0 ? 0n : BigInt(price.imageInputTokens ?? 0);
  // Round up one token per 2.5 UTF-8 bytes, then add separately priced image input tokens.
  const inputTokens = divideUp(BigInt(size.textBytes) * 2n, 5n) + BigInt(size.images) * imageTokens;
  const base = highRateNumerator(size, inputTokens, price);
  if (base === null) return null;

  const longPrompt = price.longPrompt;
  let upper = base;
  if (longPrompt !== null && inputTokens > BigInt(longPrompt.thresholdTokens)) {
    const long = highRateNumerator(size, inputTokens, longPrompt.rates);
    if (long === null) return null;
    if (long > upper) upper = long;
  }
  const micros = divideUp(upper, microsDenominator);
  return micros <= maxStoredMicros ? micros : null;
}

function highRateNumerator(
  size: Extract<ProviderAttemptSize, { kind: 'generation' }>,
  inputTokens: bigint,
  rates: ProviderTokenRates,
): bigint | null {
  const cacheWrite =
    size.cacheWrite === 'FIVE_MINUTES'
      ? (rates.cacheWriteFiveMinuteMicrosPerMillion ?? rates.cacheWriteMicrosPerMillion)
      : (rates.cacheWriteOneHourMicrosPerMillion ?? rates.cacheWriteMicrosPerMillion);
  if (
    rates.inputMicrosPerMillion < 0n ||
    rates.outputMicrosPerMillion < 0n ||
    (size.cacheWrite !== 'NONE' && (cacheWrite === null || cacheWrite < 0n))
  )
    return null;
  let inputRate = rates.inputMicrosPerMillion;
  // A chargeable cache write replaces the ordinary input charge for those same tokens.
  if (size.cacheWrite !== 'NONE' && cacheWrite !== null && cacheWrite > inputRate)
    inputRate = cacheWrite;
  const cacheRead = rates.cachedInputMicrosPerMillion;
  if (cacheRead !== null && cacheRead > inputRate) inputRate = cacheRead;
  return inputTokens * inputRate + BigInt(size.outputTokenLimit) * rates.outputMicrosPerMillion;
}

const nonnegativeInt = (value: number): boolean => Number.isSafeInteger(value) && value >= 0;
const positiveInt = (value: number): boolean => nonnegativeInt(value) && value > 0;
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
