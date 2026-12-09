import {
  matchTerms,
  selectRelevantKnowledge,
  type KnowledgeQuery,
  type KnowledgeRankInput,
} from '../../../commerce/support-context/domain/knowledge-relevance.js';
import { expandQueryText } from '../../../commerce/support-context/domain/persian-text.js';

function oneEdit(left: string, right: string): boolean {
  if (left === right || Math.abs(left.length - right.length) > 1) return false;
  let shorter = left;
  let longer = right;
  if (shorter.length > longer.length) [longer, shorter] = [shorter, longer];
  let index = 0;
  while (index < shorter.length && shorter[index] === longer[index]) index += 1;
  return shorter.length === longer.length
    ? shorter.slice(index + 1) === longer.slice(index + 1)
    : shorter.slice(index) === longer.slice(index + 1);
}

/** Offline trial: a one-edit title or tag match supported by another term on that article. */
export function selectWithCorroboratedTypos<T extends KnowledgeRankInput>(
  entries: readonly T[],
  query: KnowledgeQuery,
  limit: number,
): T[] {
  const parts = typeof query === 'string' ? [{ text: query, weight: 1 }] : [...query];
  const latest = parts[0];
  if (latest === undefined) return [];
  const words = [...matchTerms(expandQueryText(latest.text))];
  const titleTags = entries.map((entry) => matchTerms(`${entry.title} ${entry.tags.join(' ')}`));
  const known = new Set(titleTags.flatMap((terms) => [...terms]));
  const additions = new Set<string>();
  for (const word of words) {
    if (known.has(word) || !/^\p{L}{5,32}$/u.test(word)) continue;
    const script = /^[a-z]+$/u.test(word) ? /^[a-z]{5,32}$/u : /^\p{Script=Arabic}{5,32}$/u;
    const matches = new Set<string>();
    for (const terms of titleTags) {
      if (!words.some((corroborating) => corroborating.length >= 4 && terms.has(corroborating)))
        continue;
      for (const term of terms) if (script.test(term) && oneEdit(word, term)) matches.add(term);
    }
    if (matches.size === 1 && additions.size < 6) for (const term of matches) additions.add(term);
  }
  return selectRelevantKnowledge(
    entries,
    [
      ...parts,
      ...[...additions].map((text) => ({
        text,
        weight: latest.weight / 2,
        titleAndTagsOnly: true,
      })),
    ],
    limit,
  );
}

/** Offline trial: normalize literal spelling only when the resulting app or code is catalogued. */
export function selectWithCatalogAliases<T extends KnowledgeRankInput>(
  entries: readonly T[],
  query: KnowledgeQuery,
  limit: number,
): T[] {
  const aliases = new Map<string, string | null>();
  const record = (value: string) => {
    const key = value.toLowerCase().replace(/[-_.]/gu, '');
    if (!/^(?:0x[\da-f]{4,8}|[a-z][\da-z]{3,31})$/u.test(key)) return;
    const previous = aliases.get(key);
    if (previous === undefined) aliases.set(key, value);
    else if (previous?.toLowerCase() !== value.toLowerCase()) aliases.set(key, null);
  };
  for (const entry of entries) {
    const metadata = entry.portableMetadata;
    if (metadata?.app !== undefined) record(metadata.app);
    for (const signature of metadata?.errorSignatures ?? []) record(signature);
  }
  const normalize = (text: string) =>
    text.replace(
      /(?<![a-z0-9_.-])(?:0x[a-z0-9._-]{4,40}|[a-z][a-z0-9._-]{3,31})(?![a-z0-9_.-])/giu,
      (match) => {
        const key = match.replace(/[-_.]/gu, '').toLowerCase();
        // An unknown explicit hexadecimal locator supplies no partial code evidence.
        return aliases.get(key) ?? (/^0x/iu.test(match) ? ' ' : match);
      },
    );
  const normalized =
    typeof query === 'string'
      ? normalize(query)
      : query.map((part) => ({ ...part, text: normalize(part.text) }));
  return selectRelevantKnowledge(entries, normalized, limit);
}
