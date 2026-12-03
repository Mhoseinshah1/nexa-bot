import type { SupportAiProvider } from '@nexa/contracts';

/**
 * Phase 4 PR-5 — models offered in the dropdown, per provider. A list for convenience, not a
 * guarantee: whether a model answers in NEXA's strict JSON decision shape is what the capability
 * test («اجرای آزمایش») and the readiness card verify. Anything not listed is «سایر» and typed.
 * Ordered cheapest-sensible first; no model is selected for the owner.
 */
export const SUPPORT_AI_KNOWN_MODELS: Readonly<Record<SupportAiProvider, readonly string[]>> = {
  OPENAI: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini', 'gpt-4.1'],
  ANTHROPIC: ['claude-haiku-4-5', 'claude-sonnet-4-5'],
  GOOGLE: [
    'gemini-3.5-flash-lite',
    'gemini-3.1-flash-lite',
    'gemini-3.6-flash',
    'gemini-3.8-flash',
    'gemini-2.5-flash-lite',
  ],
  ZAI: ['glm-4.5-air', 'glm-4.5', 'glm-4.6'],
};

/**
 * The select's value for «سایر». Never a model id (it contains characters no id has).
 */
export const SUPPORT_AI_OTHER_MODEL = '__other__';

// Standard paid text/image rates per million tokens from Google's Gemini API pricing.
const GEMINI_STANDARD_RATES = new Map<string, readonly [input: number, output: number]>([
  ['gemini-3.5-flash-lite', [0.3, 2.5]],
  ['gemini-3.1-flash-lite', [0.25, 1.5]],
  ['gemini-2.5-flash-lite', [0.1, 0.4]],
]);

export function geminiUsageEstimate(row: {
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
}): string | null {
  const rates = row.provider === 'GOOGLE' ? GEMINI_STANDARD_RATES.get(row.model) : undefined;
  if (rates === undefined || row.inputTokens === 0 || row.outputTokens === 0) return null;
  const usd = (row.inputTokens * rates[0] + row.outputTokens * rates[1]) / 1_000_000;
  return usd < 0.000001 ? '< $0.000001' : `$${usd.toFixed(6)}`;
}
