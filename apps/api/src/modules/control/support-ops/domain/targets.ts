import type { SupportTarget } from '@nexa/contracts';
import { answerScope } from '../../../commerce/support-context/domain/answer-scope.js';
import { incidentFilter } from '../../../commerce/support-context/domain/incident-evidence.js';
import type { OpsScopeWords } from './interpretation.js';
import { compact, fold, scopeWords } from './words.js';

export type CatalogueKind = 'PRODUCT' | 'CATEGORY' | 'LOCATION' | 'PANEL' | 'GATEWAY' | 'ALIAS';
export interface CatalogueEntry {
  readonly kind: CatalogueKind;
  readonly id: string;
  readonly label: string;
  readonly parent: string | null;
  readonly months: number | null;
  readonly targets: readonly SupportTarget[];
}
export interface TargetChoice {
  readonly label: string;
  readonly targets: readonly SupportTarget[];
}
export type TargetResolution =
  | {
      readonly kind: 'FOUND';
      readonly targets: readonly SupportTarget[];
      readonly labels: readonly string[];
    }
  /** Real configured records only. `typed` is what the administrator wrote, for an alias offer. */
  | { readonly kind: 'CHOOSE'; readonly options: readonly TargetChoice[]; readonly typed: string }
  | { readonly kind: 'MISSING'; readonly typed: string };

const KIND_LABEL: Record<CatalogueKind, string> = {
  PRODUCT: 'محصول',
  CATEGORY: 'دسته',
  LOCATION: 'موقعیت',
  PANEL: 'پنل',
  GATEWAY: 'درگاه',
  ALIAS: 'نام ذخیره‌شده',
};
export const entryLabel = (e: CatalogueEntry) =>
  `${KIND_LABEL[e.kind]} «${e.label}»${e.parent ? ` · ${e.parent}` : ''}`;

const has = (text: string, label: string) => (' ' + text + ' ').includes(' ' + label + ' ');
export function uniqueTargets(all: readonly SupportTarget[]): SupportTarget[] {
  const seen = new Map(all.map((t) => [`${t.kind}:${t.ref}`, t]));
  return [...seen.values()];
}

function distance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 3) return 9;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1)
      next[j] = Math.min(
        row[j]! + 1,
        next[j - 1]! + 1,
        row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    row = next;
  }
  return row[b.length]!;
}
const near = (a: string, b: string) =>
  a === b ||
  (Math.min(a.length, b.length) >= 4 &&
    distance(a, b) <= (Math.max(a.length, b.length) > 7 ? 2 : 1));

/** How much of what was typed a configured name explains, between 0 and 1. */
export function likeness(typed: string, label: string): number {
  const words = fold(typed).split(' ').filter(Boolean);
  const names = fold(label).split(' ').filter(Boolean);
  if (!words.length || !names.length) return 0;
  const joined = near(compact(typed), compact(label)) ? 1 : 0;
  const hits = words.filter((w) => names.some((n) => near(w, n))).length;
  return Math.max(joined, hits / words.length);
}

/**
 * Searches every configured record of the store together. An exact name is used; anything
 * less is a question. A panel names itself only: its products are never implied by it.
 */
export function resolveTargets(
  sentence: string,
  names: string,
  include: OpsScopeWords,
  catalogue: readonly CatalogueEntry[],
  subject: 'SERVICE' | 'ANY' = 'ANY',
): TargetResolution {
  const text = fold(sentence);
  const all = /(?:^| )(?:همه|تمام|کل)(?= |$)/u.test(text);
  const gateways = incidentFilter(sentence).requested;
  if (/درگاه|gateway/u.test(text) || gateways.length) {
    const found = catalogue.filter(
      (e) => e.kind === 'GATEWAY' && (gateways.includes(e.id as never) || has(text, fold(e.label))),
    );
    if (found.length) return foundOf(found);
    const options = catalogue.filter((e) => e.kind === 'GATEWAY');
    return options.length ? chooseOf(options, 'درگاه', false) : { kind: 'MISSING', typed: 'درگاه' };
  }
  const services = catalogue.filter((e) => e.kind !== 'GATEWAY');
  const panelNamed = /(?:^| )(?:پنل|panel)(?= |$)/u.test(text);
  const exactAll = services.filter((e) => has(text, fold(e.label)));
  // «پنل X» is the panel. Without that word a product or location of the same name is meant.
  const ranked = panelNamed
    ? exactAll.filter((e) => e.kind === 'PANEL' || e.kind === 'ALIAS')
    : exactAll.some((e) => e.kind !== 'PANEL')
      ? exactAll.filter((e) => e.kind !== 'PANEL')
      : exactAll;
  const longest = ranked.filter(
    (e) =>
      !ranked.some(
        (o) => o !== e && o.label.length > e.label.length && has(fold(o.label), fold(e.label)),
      ),
  );
  let exact = longest;
  const aliases = longest.filter((e) => e.kind === 'ALIAS');
  if (aliases.length) exact = aliases;
  // Months narrow products of that length, alone or inside the named set.
  const byMonths = (rows: readonly CatalogueEntry[]) =>
    rows.filter(
      (e) => e.kind === 'PRODUCT' && e.months !== null && include.months.includes(e.months),
    );
  const words = names
    .split(' ')
    .filter((w) => w && !answerScope(w).countries.length)
    .join(' ');
  if (exact.length) {
    if (include.months.length) {
      const allowed = new Set(exact.flatMap((e) => e.targets).map((t) => t.ref));
      const narrowed = byMonths(services).filter((e) => allowed.has(e.id));
      if (narrowed.length) return foundOf(narrowed);
      // «سه ماهه آلمان» where nothing links the plan to the place: the length is never dropped.
      if (!exact.every((e) => e.months === null && mentionsMonths(e.label, include.months))) {
        const plans = byMonths(services);
        const typed = [exact[0]!.label, ...monthLabels(include.months)].join(' ');
        return plans.length ? chooseOf(plans, typed, false) : { kind: 'MISSING', typed };
      }
    }
    const distinct = new Set(exact.map((e) => JSON.stringify(e.targets)));
    // One name on two records («آلمان» the product and «آلمان» the location) is a question.
    if (distinct.size > 1 && new Set(exact.map((e) => fold(e.label))).size === 1 && !all)
      return chooseOf(exact, exact[0]!.label, true);
    return foundOf(exact);
  }
  if (include.countries.length && !words) {
    const inCountry = (e: CatalogueEntry) =>
      include.countries.some(
        (c) => answerScope(e.label).countries.includes(c) || e.label.trim().toUpperCase() === c,
      );
    const places = services.filter((e) => e.kind === 'LOCATION' && inCountry(e));
    const found = places.length
      ? places
      : services.filter((e) => e.kind !== 'PANEL' && inCountry(e));
    if (found.length) return foundOf(found);
    return { kind: 'MISSING', typed: include.countries.join('، ') };
  }
  if (include.months.length && !words) {
    const found = byMonths(services);
    return found.length
      ? foundOf(found)
      : { kind: 'MISSING', typed: monthLabels(include.months).join('، ') };
  }
  if (words) {
    const scored = services
      .filter((e) => (panelNamed ? e.kind === 'PANEL' : true))
      .map((e) => ({ e, score: likeness(words, e.label) }))
      .filter((r) => r.score >= 0.5)
      .sort((a, b) => b.score - a.score);
    const best = scored[0]?.score ?? 0;
    const options = scored.filter((r) => r.score >= best - 0.2).map((r) => r.e);
    if (options.length) return chooseOf(options, words, best === 1);
    return { kind: 'MISSING', typed: words };
  }
  void subject;
  return { kind: 'MISSING', typed: '' };
}

const monthLabels = (months: readonly number[]) => months.map((m) => `${String(m)} ماهه`);
const mentionsMonths = (label: string, months: readonly number[]) =>
  scopeWords(label).months.some((m) => months.includes(m));

function foundOf(rows: readonly CatalogueEntry[]): TargetResolution {
  return {
    kind: 'FOUND',
    targets: uniqueTargets(rows.flatMap((r) => r.targets)),
    labels: rows.map((r) => entryLabel(r)),
  };
}
function chooseOf(
  rows: readonly CatalogueEntry[],
  typed: string,
  offerAll: boolean,
): TargetResolution {
  const options: TargetChoice[] = rows
    .slice(0, 9)
    .map((e) => ({ label: entryLabel(e), targets: e.targets }));
  const products = rows.filter((e) => e.kind === 'PRODUCT');
  if (offerAll && products.length > 1 && products.length === rows.length)
    options.unshift({
      label: `همهٔ این ${String(products.length)} محصول`,
      targets: uniqueTargets(products.flatMap((e) => e.targets)),
    });
  return { kind: 'CHOOSE', options, typed };
}
