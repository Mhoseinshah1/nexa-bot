/**
 * D2 — which knowledge entries go with a request: the ones RELEVANT to what the customer just
 * wrote, by a deterministic lexical score. No embedding service, no model, no I/O: the same
 * question over the same rows always selects the same entries, which a test can pin.
 *
 * Before this the context carried the twenty most recently UPDATED articles, whatever the
 * question, and the byte budget then cut knowledge first — so an approved «اتصال» article that
 * nobody had edited lately never reached the model.
 *
 * The score of an entry is, over the distinct terms of the query, the term's rarity among the
 * candidates (an inverse document frequency, so «سرویس», in every article, weighs little) times
 * where it matched: the title three, a tag two, the body one. Persian is folded first (Arabic
 * `ي`/`ك`, ZWNJ and the zero-width joiners, diacritics, digits) and a few inflections are
 * stripped, so «وصل نمی‌شود», «وصل نمیشه» and «اتصال» meet the article they mean as often as a
 * simple rule can make them.
 */

import type { PortableKnowledgeMetadata } from '@nexa/contracts';
import { answerScope, compatibleScope } from './answer-scope.js';
import { expandQueryText, normalizePersian, PROTECTED_WORDS } from './persian-text.js';

/**
 * Phase 4 PR-2: the folding is `normalizePersian` (shared with the learning dedupe); a protected
 * word is never stemmed («کارت» stays «کارت», never «کار»); and a QUERY's text is expanded with
 * its Finglish words' Persian forms and the VPN synonym groups before it is split
 * (`expandQueryText`), so «vasl nemishe», «کار نمی‌کنه» and «قطعه» meet the connection article.
 */

/**
 * A8 — one part of a weighted query: its text and how much a term of it counts. A term in two
 * parts counts at the higher weight, once. `titleAndTagsOnly` (PR #236 review, N4): the part's
 * terms count only where they match an entry's title or tags, never its body — for generic
 * vocabulary («سرویس», «خطا») that half the bodies contain.
 */
export interface KnowledgeQueryPart {
  readonly text: string;
  readonly weight: number;
  readonly titleAndTagsOnly?: boolean;
}

/** A query: plain text (every term weight 1), or weighted parts in priority order. */
export type KnowledgeQuery = string | readonly KnowledgeQueryPart[];

/**
 * A8: at most this many distinct query terms are scored, the highest-priority part's first, so
 * scoring a thousand candidates stays bounded whatever the transcript holds.
 */
export const KNOWLEDGE_QUERY_MAX_TERMS = 64;
/**
 * PR #236 review, N3: of those, the first part (the customer's words) takes at most
 * `MAX - RESERVED` before every later part has had `KNOWLEDGE_QUERY_TERMS_PER_PART` of its own,
 * so a long pasted log cannot switch the conversation's memory off.
 */
export const KNOWLEDGE_QUERY_RESERVED_TERMS = 16;
export const KNOWLEDGE_QUERY_TERMS_PER_PART = 4;

interface QueryTerm {
  weight: number;
  /** Whether a part that may match bodies contributed it. */
  body: boolean;
}

/** Each distinct term of `query`, its weight and where it may match, bounded. */
function queryTerms(query: KnowledgeQuery): ReadonlyMap<string, QueryTerm> {
  const parts = (typeof query === 'string' ? [{ text: query, weight: 1 }] : query)
    .filter((part) => part.weight > 0)
    .map((part) => ({
      weight: part.weight,
      body: part.titleAndTagsOnly !== true,
      terms: [...matchTerms(expandQueryText(part.text))],
    }));
  const terms = new Map<string, QueryTerm>();
  const take = (part: (typeof parts)[number], limit: number) => {
    let added = 0;
    for (const term of part.terms) {
      const known = terms.get(term);
      if (known !== undefined) {
        known.weight = Math.max(known.weight, part.weight);
        known.body ||= part.body;
        continue;
      }
      if (added >= limit || terms.size >= KNOWLEDGE_QUERY_MAX_TERMS) continue;
      terms.set(term, { weight: part.weight, body: part.body });
      added += 1;
    }
  };
  const [first, ...rest] = parts;
  if (first !== undefined) take(first, KNOWLEDGE_QUERY_MAX_TERMS - KNOWLEDGE_QUERY_RESERVED_TERMS);
  for (const part of rest) take(part, KNOWLEDGE_QUERY_TERMS_PER_PART);
  for (const part of parts) take(part, KNOWLEDGE_QUERY_MAX_TERMS);
  return terms;
}

/** Each distinct term of `query` and its weight, in priority order, bounded. */
export function weightedQueryTerms(query: KnowledgeQuery): ReadonlyMap<string, number> {
  return new Map([...queryTerms(query)].map(([term, { weight }]) => [term, weight]));
}

/** Bounded fallback SQL takes only fixed lookup terms, so query errors cannot log customer text. */
export function safeKnowledgePrefilterTerms(query: KnowledgeQuery): readonly string[] {
  const requested = queryTerms(query);
  const lookupTerms = [
    'ویندوز',
    'اندروید',
    'لینوکس',
    'ایفون',
    'اتصال',
    'نصب',
    'تمدید',
    'ipv6',
    'dns',
    'windows',
    'android',
    'ios',
    'linux',
    'macos',
    'sing-box',
    'v2rayng',
    'hiddify',
    'nekoray',
  ];
  return lookupTerms.filter((term) => requested.has(term)).slice(0, 12);
}

export interface KnowledgeRankInput {
  readonly title: string;
  readonly body: string;
  readonly tags: readonly string[];
  readonly portableMetadata?: PortableKnowledgeMetadata | undefined;
}

type KnowledgeRankMetadata = Pick<KnowledgeRankInput, 'portableMetadata'> & {
  readonly audience?: ReturnType<typeof knowledgeAudience>;
  readonly title?: string;
  readonly tags?: readonly string[];
};
export function knowledgeAudience(entry: Omit<KnowledgeRankMetadata, 'audience'>) {
  const text = [entry.title, ...(entry.tags ?? []), entry.portableMetadata?.app].join(' ');
  return {
    ...answerScope(text),
    platform: entry.portableMetadata?.platform ?? knowledgePlatformInText(text),
  };
}
function appropriateFor(text: string) {
  const requested = answerScope(text);
  const platform = knowledgePlatformInText(text);
  return (entry: KnowledgeRankMetadata) => {
    const article = entry.audience ?? knowledgeAudience(entry);
    return (
      compatibleScope(requested, article) &&
      (!platform || !article.platform || article.platform === platform)
    );
  };
}

const PLATFORM_TERMS: Record<NonNullable<PortableKnowledgeMetadata['platform']>, RegExp> = {
  WINDOWS: /(?<!\p{L})(?:windows|ویندوز)(?!\p{L})/u,
  MACOS: /(?<!\p{L})(?:macos|macbook|مک‌بوک|مکبوک)(?!\p{L})/u,
  LINUX: /(?<!\p{L})(?:linux|ubuntu|لینوکس)(?!\p{L})/u,
  ANDROID: /(?<!\p{L})(?:android|اندروید)(?!\p{L})/u,
  IOS: /(?<!\p{L})(?:ios|iphone|ipad|ایفون|ایپد)(?!\p{L})/u,
};

function queryText(query: KnowledgeQuery): string {
  return typeof query === 'string' ? query : (query[0]?.text ?? '');
}

export function knowledgePlatformInText(text: string): PortableKnowledgeMetadata['platform'] {
  const folded = normalizePersian(text);
  const named = Object.entries(PLATFORM_TERMS).filter(([, pattern]) => pattern.test(folded));
  return named.length === 1 ? (named[0]?.[0] as PortableKnowledgeMetadata['platform']) : undefined;
}

export function knowledgePlatformCompatible(
  entry: KnowledgeRankMetadata,
  query: KnowledgeQuery,
): boolean {
  return appropriateFor(queryText(query))(entry);
}

function foldedPhrase(text: string): string {
  return normalizePersian(text).replace(/\s+/gu, ' ').trim();
}

function exactSignature(entry: KnowledgeRankMetadata, text: string): string | undefined {
  if (entry.portableMetadata?.errorSignatures === undefined) return undefined;
  return entry.portableMetadata.errorSignatures.find((signature) => {
    const term = foldedPhrase(signature);
    if (term.length < 3) return false;
    let at = text.indexOf(term);
    while (at !== -1) {
      const before = text.charAt(at - 1);
      const after = text.charAt(at + term.length);
      if (!/[\p{L}\p{N}_]/u.test(before) && !/[\p{L}\p{N}_]/u.test(after)) return true;
      at = text.indexOf(term, at + term.length);
    }
    return false;
  });
}

export function matchingErrorSignature(
  entry: Pick<KnowledgeRankInput, 'portableMetadata'>,
  query: KnowledgeQuery,
): string | undefined {
  return exactSignature(entry, foldedPhrase(queryText(query)));
}

/** Words that say nothing about the question: every article has them. */
const STOPWORDS = new Set([
  // Persian
  'و',
  'در',
  'به',
  'از',
  'که',
  'را',
  'رو',
  'با',
  'این',
  'آن',
  'اون',
  'من',
  'ما',
  'شما',
  'یک',
  'یه',
  'هم',
  'برای',
  'تا',
  'چه',
  'چی',
  'چرا',
  'چطور',
  'چگونه',
  'کنم',
  'کنید',
  'کن',
  'است',
  'هست',
  'بود',
  'شد',
  'شده',
  'شود',
  'میشه',
  'نمیشه',
  'میشود',
  'نمیشود',
  'لطفا',
  'سلام',
  // «بخیر» and «درود» only greet. «وقت» is NOT a stop word: it is how customers say a service's
  // remaining time («وقتم تموم شد»); the greeting «وقت بخیر» is removed as a PHRASE (PR #244,
  // MAJOR-1 — a stop word tuned to the eval corpus broke expiry questions).
  'بخیر',
  'درود',
  'ممنون',
  'مرسی',
  'یا',
  'اگر',
  'اگه',
  'ولی',
  'اما',
  'باید',
  'دارم',
  'داره',
  'دارد',
  'هر',
  'همه',
  'بر',
  'روی',
  'تو',
  // English
  'the',
  'a',
  'an',
  'to',
  'is',
  'are',
  'and',
  'or',
  'of',
  'in',
  'on',
  'for',
  'my',
  'i',
  'it',
  'not',
  'do',
  'does',
  'how',
  'what',
  'why',
  'can',
  'with',
  'please',
  'hi',
  'hello',
]);

/** Inflections stripped from the END of a Persian word, longest first. */
const SUFFIXES = [
  'هایی',
  'هایم',
  'هاتو',
  'های',
  'ها',
  'مان',
  'تان',
  'شان',
  'مون',
  'تون',
  'شون',
  'ام',
  'ات',
  'اش',
  'مو',
  'تو',
  'شو',
  'ی',
  'م',
  'ت',
  'ش',
];
/** Verb prefixes stripped from the START: «نمی‌شود» → «شود», «می‌زنم» → «زنم». */
const PREFIXES = ['نمی', 'می'];

/** A text folded for matching: Phase 4 PR-2, the one shared normaliser (`normalizePersian`). */
export function foldForMatching(text: string): string {
  return normalizePersian(text);
}

export function stem(word: string): string {
  // Phase 4 PR-2: an ending that is part of the word is not an inflection.
  if (PROTECTED_WORDS.has(word)) return word;
  let out = word;
  for (const prefix of PREFIXES) {
    if (out.startsWith(prefix) && out.length - prefix.length >= 3) {
      out = out.slice(prefix.length);
      break;
    }
  }
  // A prefix strip may uncover a protected word: «نمی‌پرداخت» → «پرداخت», kept whole.
  if (PROTECTED_WORDS.has(out)) return out;
  for (const suffix of SUFFIXES) {
    if (out.endsWith(suffix) && out.length - suffix.length >= 3) {
      // «کارتم» → «کارت», never «کارت» → «کار»: a strip that would cut into a protected word
      // stops at it.
      const cut = out.slice(0, -suffix.length);
      if ([...PROTECTED_WORDS].some((word) => out.startsWith(word) && cut.length < word.length)) {
        continue;
      }
      out = out.slice(0, -suffix.length);
      break;
    }
  }
  return out;
}

/** Greetings that say nothing about the question, removed whole before the words are split. */
const GREETING_PHRASES = /(?<!\p{L})وقت(?:تون|تان|ت|شما)?\s*(?:به\s*)?بخیر(?!\p{L})/gu;

/** The distinct terms of a text: folded, split on anything not a letter or a digit, stemmed. */
export function matchTerms(text: string): Set<string> {
  const terms = new Set<string>();
  const folded = foldForMatching(text).replace(GREETING_PHRASES, ' ');
  for (const word of folded.split(/[^\p{L}\p{N}]+/u)) {
    if (word.length < 2 || STOPWORDS.has(word)) continue;
    const term = stem(word);
    if (term.length >= 2 && !STOPWORDS.has(term)) terms.add(term);
  }
  return terms;
}

/** Equal, or — both at least four letters — one a prefix of the other (a missed inflection). */
function termMatches(query: string, terms: ReadonlySet<string>): boolean {
  if (terms.has(query)) return true;
  if (query.length < 4) return false;
  for (const term of terms) {
    if (term.length >= 4 && (term.startsWith(query) || query.startsWith(term))) return true;
  }
  return false;
}

const WEIGHT = { title: 3, tags: 2, body: 1 } as const;

/**
 * Each entry's score for `query` (0 when nothing matched, and for an empty query), aligned
 * with `entries`. A8: a term counts at its part's weight (`weightedQueryTerms`).
 */
export function knowledgeScores(
  entries: readonly KnowledgeRankInput[],
  query: KnowledgeQuery,
): readonly number[] {
  const terms = queryTerms(query);
  if (terms.size === 0 || entries.length === 0) return entries.map(() => 0);
  return indexedKnowledgeScores(entries.map(indexKnowledge), terms);
}

function indexKnowledge(entry: KnowledgeRankInput) {
  return {
    title: matchTerms(entry.title),
    tags: matchTerms(
      [
        ...entry.tags,
        ...(entry.portableMetadata?.aliases ?? []),
        entry.portableMetadata?.app ?? '',
      ].join(' '),
    ),
    body: matchTerms(entry.body),
  };
}

function indexedKnowledgeScores(
  indexed: readonly ReturnType<typeof indexKnowledge>[],
  terms: ReadonlyMap<string, QueryTerm>,
): readonly number[] {
  const words = [...terms.keys()];
  if (words.length === 0 || indexed.length === 0) return indexed.map(() => 0);
  const rarity = new Map<string, number>();
  for (const term of words) {
    const df = indexed.filter(
      (entry) =>
        termMatches(term, entry.title) ||
        termMatches(term, entry.tags) ||
        termMatches(term, entry.body),
    ).length;
    rarity.set(term, Math.log(1 + indexed.length / (1 + df)));
  }
  return indexed.map((entry) => {
    let score = 0;
    for (const term of words) {
      const { weight: termWeight, body } = terms.get(term) ?? { weight: 0, body: false };
      const where =
        (termMatches(term, entry.title) ? WEIGHT.title : 0) +
        (termMatches(term, entry.tags) ? WEIGHT.tags : 0) +
        (body && termMatches(term, entry.body) ? WEIGHT.body : 0);
      score += where * termWeight * (rarity.get(term) ?? 0);
    }
    return score;
  });
}

/** Precompute lexical vocabulary for one fixed knowledge snapshot. Freshness is checked by its caller. */
export function prepareKnowledgeRanking<T extends KnowledgeRankInput>(entries: readonly T[]) {
  const snapshot = entries.slice();
  const indexed = new Map(snapshot.map((entry) => [entry, indexKnowledge(entry)] as const));
  const aliases = indexReviewedAliases(snapshot);
  return (query: KnowledgeQuery, limit: number): T[] =>
    rankKnowledge(snapshot, query, limit, aliases, (compatible) =>
      indexedKnowledgeScores(
        compatible.map((entry) => indexed.get(entry)!),
        queryTerms(query),
      ),
    );
}

export function prepareKnowledgeSnapshot<
  T extends KnowledgeRankInput,
  R extends KnowledgeRankMetadata,
>(entries: readonly T[], project: (entry: T) => R, maximumBytes: number) {
  const snapshot: R[] = [];
  const indexed = new Map<R, ReturnType<typeof indexKnowledge>>();
  let estimatedBytes = 256;
  for (const entry of entries) {
    const metadata = project(entry);
    const terms = indexKnowledge(entry);
    snapshot.push(metadata);
    indexed.set(metadata, terms);
    // Conservative per-entry and per-term charges include object and Set storage.
    estimatedBytes += 512 + JSON.stringify(metadata).length * 2;
    for (const set of [terms.title, terms.tags, terms.body]) {
      for (const word of set) estimatedBytes += 96 + word.length * 2;
    }
    if (estimatedBytes > maximumBytes) return null;
  }
  const aliases = indexReviewedAliases(snapshot, maximumBytes - estimatedBytes);
  estimatedBytes += aliases?.estimatedBytes ?? 0;
  const rank = (query: KnowledgeQuery, limit: number): R[] =>
    rankKnowledge(snapshot, query, limit, aliases, (compatible) =>
      indexedKnowledgeScores(
        compatible.map((entry) => indexed.get(entry)!),
        queryTerms(query),
      ),
    );
  return { rank, entries: snapshot, estimatedBytes };
}

/**
 * `entries` most relevant first, at most `limit`, and ONLY entries the query matched (A8): an
 * entry scoring zero is never sent, so an empty query or a question nothing matches selects
 * nothing rather than the newest articles. Ties keep the order they were given in (the
 * caller's: approved articles newest first, then the FAQ), so the selection is a pure function
 * of the rows and the query.
 */
export function selectRelevantKnowledge<T extends KnowledgeRankInput>(
  entries: readonly T[],
  query: KnowledgeQuery,
  limit: number,
): T[] {
  return rankKnowledge(entries, query, limit, undefined, (compatible) =>
    knowledgeScores(compatible, query),
  );
}

function normalizedAlias(text: string): string {
  return normalizePersian(text)
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

interface ReviewedAliasIndex {
  readonly offsets: Uint32Array;
  readonly fingerprints: Uint32Array;
  readonly estimatedBytes: number;
}

function aliasFingerprint(text: string): number {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash = Math.imul(hash ^ text.charCodeAt(index), 16777619);
  }
  return hash >>> 0;
}

function indexReviewedAliases(
  entries: readonly KnowledgeRankMetadata[],
  maximumBytes = Infinity,
): ReviewedAliasIndex | undefined {
  const count = entries.reduce(
    (sum, entry) => sum + (entry.portableMetadata?.aliases?.length ?? 0),
    0,
  );
  const estimatedBytes = 256 + Uint32Array.BYTES_PER_ELEMENT * (entries.length + 1 + count);
  if (count === 0 || estimatedBytes > maximumBytes) return undefined;
  const offsets = new Uint32Array(entries.length + 1);
  const fingerprints = new Uint32Array(count);
  let offset = 0;
  for (const [index, entry] of entries.entries()) {
    offsets[index] = offset;
    for (const alias of entry.portableMetadata?.aliases ?? []) {
      fingerprints[offset] = aliasFingerprint(normalizedAlias(alias));
      offset += 1;
    }
  }
  offsets[entries.length] = offset;
  return { offsets, fingerprints, estimatedBytes };
}

function aliasMayMatch(index: ReviewedAliasIndex, article: number, fingerprint: number): boolean {
  const end = index.offsets[article + 1]!;
  for (let offset = index.offsets[article]!; offset < end; offset += 1) {
    if (index.fingerprints[offset] === fingerprint) return true;
  }
  return false;
}

function uniqueExactAlias<T extends KnowledgeRankMetadata>(
  entries: readonly T[],
  index: ReviewedAliasIndex | undefined,
  text: string,
  platform: PortableKnowledgeMetadata['platform'],
): T | undefined {
  const request = normalizedAlias(text);
  if (!request.includes(' ') || request.length < 8) return undefined;
  const fingerprint = aliasFingerprint(request);
  let reviewed: T | undefined;
  for (const [article, entry] of entries.entries()) {
    if (index !== undefined && !aliasMayMatch(index, article, fingerprint)) continue;
    const entryPlatform = entry.portableMetadata?.platform;
    if (platform !== undefined && entryPlatform !== undefined && entryPlatform !== platform)
      continue;
    // Compare the full normalized phrase so a fingerprint collision cannot admit a match.
    if (!entry.portableMetadata?.aliases?.some((alias) => normalizedAlias(alias) === request))
      continue;
    if (reviewed !== undefined) return undefined;
    reviewed = entry;
  }
  return reviewed;
}

function rankKnowledge<T extends KnowledgeRankMetadata>(
  entries: readonly T[],
  query: KnowledgeQuery,
  limit: number,
  aliases: ReviewedAliasIndex | undefined,
  score: (compatible: readonly T[]) => readonly number[],
): T[] {
  const text = foldedPhrase(queryText(query));
  const platform = knowledgePlatformInText(text);
  const compatible = entries.filter(appropriateFor(text));
  const scores = score(compatible);
  const reviewAlias = uniqueExactAlias(entries, aliases, text, platform);
  return compatible
    .map((entry, index) => ({
      entry,
      index,
      score: scores[index] ?? 0,
      exact: exactSignature(entry, text) !== undefined ? 2 : Number(entry === reviewAlias),
    }))
    .filter(({ score, exact }) => score > 0 || exact > 0)
    .sort((a, b) => b.exact - a.exact || b.score - a.score || a.index - b.index)
    .slice(0, Math.max(0, limit))
    .map(({ entry }) => entry);
}

/** Rank overlapping excerpts, after article selection, within the existing per-answer budget. */
export function evidenceExcerpt(body: string, query: KnowledgeQuery, limit: number): string {
  if (body.length <= limit) return body;
  const terms = queryTerms(query);
  if (!terms.size) return body.slice(0, limit);
  const width = limit - 2;
  let best = 0;
  let high = -1;
  for (let start = 0; start < body.length; start += Math.max(1, Math.floor(width / 2))) {
    const words = matchTerms(body.slice(start, start + width));
    let score = 0;
    for (const [term, info] of terms)
      if (info.body && termMatches(term, words)) score += info.weight;
    if (score > high) {
      best = start;
      high = score;
    }
    if (start + width >= body.length) break;
  }
  // Avoid half a surrogate pair at a clipping boundary.
  const offset = Math.min(best, Math.max(0, body.length - width));
  const slice = body
    .slice(offset, offset + width)
    .replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/gu, '');
  return (offset ? '…' : '') + slice + (offset + width < body.length ? '…' : '');
}
