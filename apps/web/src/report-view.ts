import { persianDigits } from './digits';
import {
  OWNER_ROLE_KEY,
  REPORT_RANGES,
  REPORT_REFRESH_INTERVAL_MS,
  type ProviderFailureKind,
  type Calendar,
  type ReportRange,
  type ReportComparisonIssue,
  type PermissionKey,
} from '@nexa/contracts';
import type { ReportRangeSelection } from './api/client';
import type { Route } from './router';
import type { WebKey } from './i18n/web.fa';

/**
 * The presentation rules of WP12's business reports, as pure functions a test can pin
 * (`docs/wp12-business-analytics-audit.md` §2, §3, §9).
 */

/** Business figures re-read every five minutes, never faster (spec §5.2). */
export const BUSINESS_REFRESH_MS = REPORT_REFRESH_INTERVAL_MS;

/**
 * Whether this session may SEE business reports.
 *
 * The owner role and the permission, the same two facts the server checks on every
 * request. This decides only what is drawn: the server refuses a non-owner regardless,
 * so a stale session that still draws a card gets a 403 on its first request, never data.
 */
export function isSuperAdmin(
  roleKeys: readonly string[],
  permissions: readonly PermissionKey[],
): boolean {
  return roleKeys.includes(OWNER_ROLE_KEY) && permissions.includes('reports.view');
}

export function mayExportReports(
  roleKeys: readonly string[],
  permissions: readonly PermissionKey[],
): boolean {
  return isSuperAdmin(roleKeys, permissions) && permissions.includes('reports.export');
}

export const REPORT_RANGE_LABELS: Readonly<Record<ReportRange, WebKey>> = {
  TODAY: 'web.report_range_today',
  YESTERDAY: 'web.report_range_yesterday',
  LAST_7_DAYS: 'web.report_range_last_7',
  LAST_30_DAYS: 'web.report_range_last_30',
  THIS_MONTH: 'web.report_range_this_month',
  PREVIOUS_MONTH: 'web.report_range_previous_month',
  THIS_YEAR: 'web.report_range_this_year',
  CUSTOM: 'web.report_range_custom',
};

export const REPORT_COMPARISON_LABELS: Readonly<Record<ReportComparisonIssue, WebKey>> = {
  PERIOD_NOT_STARTED: 'web.report_comparison_not_started',
  SHORTER_BASELINE: 'web.report_comparison_shorter',
  TENANT_HISTORY_INCOMPLETE: 'web.report_comparison_tenant_history',
  LEGACY_BASELINE_UNVERIFIED: 'web.report_comparison_legacy_history',
};

const LOCAL_DATE = /^\d{4}-\d{2}-\d{2}$/u;

/**
 * The range a page shows, read from its URL so a report is linkable and survives a reload.
 *
 * An unknown `range` falls back to the page's default rather than reaching the server as
 * a 400; a CUSTOM range with a malformed date keeps only what is well-formed, and the
 * server — which owns the calendar — decides whether the date exists.
 */
export function rangeFromRoute(route: Route, fallback: ReportRange): ReportRangeSelection {
  const raw = route.query.get('range');
  const range = (REPORT_RANGES as readonly string[]).includes(raw ?? '')
    ? (raw as ReportRange)
    : fallback;
  if (range !== 'CUSTOM') return { range };
  const from = route.query.get('from') ?? '';
  const to = route.query.get('to') ?? '';
  return {
    range,
    ...(LOCAL_DATE.test(from) ? { from } : {}),
    ...(LOCAL_DATE.test(to) ? { to } : {}),
  };
}

/** A CUSTOM range is asked for only once both of its dates are present. */
export function rangeIsComplete(selection: ReportRangeSelection): boolean {
  return (
    selection.range !== 'CUSTOM' || (selection.from !== undefined && selection.to !== undefined)
  );
}

export type Change =
  | { readonly kind: 'none' }
  | { readonly kind: 'new' }
  | { readonly kind: 'change'; readonly basisPoints: bigint };

/**
 * How a figure moved against the previous period, without percentage math that lies.
 *
 * Both zero is no movement to report (`—`). Nothing before and something now is "new",
 * never "+∞%". Otherwise the change is computed on the exact integers — money arrives as
 * minor-unit strings — in basis points, rounded toward zero.
 */
export function describeChange(current: bigint, previous: bigint): Change {
  if (previous === 0n) return current === 0n ? { kind: 'none' } : { kind: 'new' };
  return { kind: 'change', basisPoints: ((current - previous) * 10_000n) / previous };
}

/** `+12.5%`, `−40%`, `0%`: at most one decimal, Latin digits, the sign always shown. */
export function formatBasisPoints(basisPoints: bigint): string {
  const negative = basisPoints < 0n;
  const abs = negative ? -basisPoints : basisPoints;
  const whole = abs / 100n;
  const tenth = (abs % 100n) / 10n;
  const text = tenth === 0n ? `${whole}` : `${whole}.${tenth}`;
  if (abs === 0n) return persianDigits('0%');
  return persianDigits(`${negative ? '−' : '+'}${text}%`);
}

/** A rate on the wire (basis points or null) as text; null is "—", never 0%. */
export function formatRate(basisPoints: number | null): string {
  if (basisPoints === null) return '—';
  const whole = Math.floor(basisPoints / 100);
  const tenth = Math.floor((basisPoints % 100) / 10);
  return persianDigits(tenth === 0 ? `${whole}%` : `${whole}.${tenth}%`);
}

/** The series values a chart plots, `null` for a bucket that has not begun. */
export function seriesValues(buckets: readonly { value: string | null }[]): (number | null)[] {
  return buckets.map((bucket) => (bucket.value === null ? null : Number(bucket.value)));
}

/**
 * The «خطاها» tab's failure kinds in Persian (owner polish: no raw machine key as primary
 * text). An operation's failure kind is one of the provider failure kinds (the column's CHECK
 * constraint); a kind this build does not know falls back to its raw key, never to nothing.
 */
export const REPORT_FAILURE_KIND_LABEL: Readonly<Record<ProviderFailureKind, WebKey>> = {
  AUTHENTICATION_FAILED: 'web.report_fk_authentication_failed',
  AUTHENTICATION_REQUIRES_INTERACTION: 'web.report_fk_authentication_requires_interaction',
  UNREACHABLE: 'web.report_fk_unreachable',
  TIMEOUT: 'web.report_fk_timeout',
  TLS_FAILED: 'web.report_fk_tls_failed',
  BLOCKED_TARGET: 'web.report_fk_blocked_target',
  RATE_LIMITED: 'web.report_fk_rate_limited',
  MALFORMED_RESPONSE: 'web.report_fk_malformed_response',
  PROVIDER_ERROR: 'web.report_fk_provider_error',
  PROVIDER_REFUSED: 'web.report_fk_provider_refused',
  UNSUPPORTED_CAPABILITY: 'web.report_fk_unsupported_capability',
};

/** The catalogue key naming a failure kind; `null` (no kind recorded) has its own words. */
export function failureKindKey(kind: string | null): WebKey | null {
  if (kind === null) return 'web.report_fk_none';
  return Object.prototype.hasOwnProperty.call(REPORT_FAILURE_KIND_LABEL, kind)
    ? REPORT_FAILURE_KIND_LABEL[kind as ProviderFailureKind]
    : null;
}

/** The ICU locale that writes a date in each tenant calendar, with Latin digits. */
const CALENDAR_LOCALE: Readonly<Record<Calendar, string>> = {
  jalali: 'fa-IR-u-ca-persian-nu-latn',
  gregorian: 'en-GB-u-ca-gregory-nu-latn',
};

/**
 * An instant in the TENANT's zone and calendar: `۱۴۰۵/۰۷/۰۳ ۱۴:۰۵` for a
 * Jalali tenant, `۲۰۲۶/۰۹/۲۵ ۱۴:۰۵` for a Gregorian one — the calendar the period and the
 * exports use, never the browser's.
 */
export function formatInstantIn(iso: string, timezone: string, calendar: Calendar): string {
  const parts = new Intl.DateTimeFormat(CALENDAR_LOCALE[calendar], {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(iso));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return persianDigits(
    `${get('year')}/${get('month')}/${get('day')} ${get('hour')}:${get('minute')}`,
  );
}
