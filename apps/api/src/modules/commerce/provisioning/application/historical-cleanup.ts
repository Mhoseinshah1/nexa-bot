import type { ProviderUsage } from '@nexa/contracts';
import type { AutoDeleteDays } from './service-auto-delete.ports.js';

export interface HistoricalFacts {
  serviceId: string;
  panelId: string;
  providerUsername: string;
  origin: string;
  state: string;
  legacy: boolean;
  expiresAt: number | null;
  limit: bigint;
  used: bigint;
  /** First observation in a corroborated, uninterrupted suffix, never a provider timestamp. */
  observed: number | null;
  lastMutation: number | null;
  blockers: string[];
  /** Binds ownership, account, credential revision, and commercial history without exporting them. */
  binding: string;
}

export interface HistoricalAccount {
  readonly providerUsername: string;
  readonly state: string;
  readonly usage: Pick<
    ProviderUsage,
    'usedBytes' | 'totalBytes' | 'expiresAt' | 'disabled' | 'omittedAllowanceFields'
  > | null;
}

export type HistoricalCause = 'TRAFFIC' | 'TIME';
export const PLAN_LIFETIME_MS = 60 * 60 * 1000;
const DAY_MS = 86_400_000;

export function historicalDeadline(f: HistoricalFacts, days: AutoDeleteDays, now: number) {
  const deadlines: { cause: HistoricalCause; due: number }[] = [];
  if (
    days.traffic > 0 &&
    f.limit > 0n &&
    f.used >= f.limit &&
    f.observed !== null &&
    (f.lastMutation === null || f.observed > f.lastMutation)
  ) {
    deadlines.push({ cause: 'TRAFFIC', due: f.observed + days.traffic * DAY_MS });
  }
  if (
    days.time > 0 &&
    f.expiresAt !== null &&
    f.expiresAt <= now &&
    (f.lastMutation === null || f.expiresAt > f.lastMutation)
  ) {
    deadlines.push({ cause: 'TIME', due: f.expiresAt + days.time * DAY_MS });
  }
  return deadlines.sort((a, b) => a.due - b.due)[0] ?? null;
}

export function historicalDecision(f: HistoricalFacts, days: AutoDeleteDays, now: number) {
  const deadline = historicalDeadline(f, days, now);
  const reasons = [...f.blockers];
  if (!f.legacy) reasons.push('NOT_LEGACY');
  if (f.state === 'TERMINATED') reasons.push('TERMINATED_REMOTE_PRESENT');
  else if (!['ACTIVE', 'EXPIRED'].includes(f.state)) reasons.push('STATE_REVIEW');
  if (deadline === null || deadline.due > now) {
    if (f.limit > 0n && f.used >= f.limit && days.traffic > 0 && f.observed === null)
      reasons.push('INSUFFICIENT_TRAFFIC_EVIDENCE');
    if (deadline !== null) reasons.push('GRACE_OR_NOT_EXPIRED');
    else reasons.push('NO_ENABLED_PROVEN_CAUSE');
  }
  return { deadline, reasons };
}

export function verifyHistoricalAccount(
  f: HistoricalFacts,
  account: HistoricalAccount,
  now: number,
) {
  const u = account.usage;
  if (account.providerUsername !== f.providerUsername) return 'ACCOUNT_MISMATCH';
  if (!u || u.disabled || u.omittedAllowanceFields?.length) return 'UNVERIFIED_USAGE';
  const seconds = (value: number | null) => (value === null ? null : Math.floor(value / 1000));
  if (
    (u.totalBytes ?? 0n) !== f.limit ||
    seconds(u.expiresAt?.getTime() ?? null) !== seconds(f.expiresAt)
  )
    return 'TERMS_CHANGED';
  const exhausted = f.limit > 0n && u.usedBytes >= f.limit;
  if (exhausted !== (f.limit > 0n && f.used >= f.limit) || u.usedBytes < f.used)
    return 'USAGE_CHANGED';
  if (
    (account.state === 'limited' && exhausted) ||
    (account.state === 'expired' && f.expiresAt !== null && f.expiresAt <= now)
  )
    return null;
  return 'PROVIDER_STATE_MISMATCH';
}

/** A spelling or archive match is a review hint only. Never return the panel name to stdout. */
export function historicalReport(
  accounts: readonly HistoricalAccount[],
  facts: readonly HistoricalFacts[],
  archiveNames: ReadonlySet<string>,
  days: AutoDeleteDays,
  now: number,
) {
  const local = new Map<string, HistoricalFacts[]>();
  const remote = new Map<string, number>();
  for (const f of facts) {
    const key = f.providerUsername.toLowerCase();
    local.set(key, [...(local.get(key) ?? []), f]);
  }
  for (const a of accounts) {
    const key = a.providerUsername.toLowerCase();
    remote.set(key, (remote.get(key) ?? 0) + 1);
  }
  const rows = accounts.map((a, index) => {
    const key = a.providerUsername.toLowerCase();
    const matches = local.get(key) ?? [];
    const exact = matches.filter((f) => f.providerUsername === a.providerUsername);
    const f = exact.length === 1 ? exact[0] : undefined;
    const reasons: string[] = [];
    if (matches.length > 1 || remote.get(key) !== 1) reasons.push('AMBIGUOUS_OWNERSHIP');
    if (!f) {
      if (matches.length) reasons.push('SPELLING_OR_OWNERSHIP_MISMATCH');
      else if (archiveNames.has(key)) reasons.push('MIRZA_ARCHIVE_UNMAPPED');
      else reasons.push('MANUAL_OR_RENAMED_UNVERIFIED');
    }
    const decision = f ? historicalDecision(f, days, now) : null;
    const providerHold = f ? verifyHistoricalAccount(f, a, now) : null;
    if (providerHold) reasons.push(providerHold);
    reasons.push(...(decision?.reasons ?? []));
    return {
      ordinal: index + 1,
      providerState: a.state,
      providerVerified: !!f && !providerHold && matches.length === 1 && remote.get(key) === 1,
      serviceId: f?.serviceId ?? null,
      origin: f?.origin ?? null,
      observedExhaustion: f?.observed ?? null,
      expiry: f?.expiresAt ?? null,
      lastMutation: f?.lastMutation ?? null,
      cause: decision?.deadline?.cause ?? null,
      due: decision?.deadline?.due ?? null,
      reasons,
      eligible: reasons.length === 0,
      binding: reasons.length === 0 ? f?.binding : undefined,
    };
  });
  const eligible = rows.filter((r) => r.eligible).length;
  return {
    examined: rows.length,
    eligible,
    excluded: rows.length - eligible,
    estimatedDeletes: eligible,
    missingRemotely: facts
      .filter(
        (f) =>
          f.legacy && f.state !== 'TERMINATED' && !remote.has(f.providerUsername.toLowerCase()),
      )
      .map((f) => f.serviceId),
    rows,
  };
}
