/** The invoice statuses the program calls live (Q1, Q6, Q7). Compared exactly. */
export const LEGACY_LIVE_STATUSES = [
  'active',
  'disabled',
  'disabledn',
  'disablebyadmin',
  'end_of_volume',
] as const;

export function legacyCodePanel(raw: string | null): string | null {
  if (raw === null) return null;
  const trimmed = raw.trim();
  return trimmed === '' ? null : trimmed;
}
