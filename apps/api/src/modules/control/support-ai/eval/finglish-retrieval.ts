import {
  matchTerms,
  selectRelevantKnowledge,
  type KnowledgeQuery,
  type KnowledgeRankInput,
} from '../../../commerce/support-context/domain/knowledge-relevance.js';
import { expandQueryText } from '../../../commerce/support-context/domain/persian-text.js';

const letter: Readonly<Record<string, string>> = {
  ا: 'a',
  ب: 'b',
  پ: 'p',
  ت: 't',
  ث: 's',
  ج: 'j',
  چ: 'ch',
  ح: 'h',
  خ: 'kh',
  د: 'd',
  ذ: 'z',
  ر: 'r',
  ز: 'z',
  ژ: 'zh',
  س: 's',
  ش: 'sh',
  ص: 's',
  ض: 'z',
  ط: 't',
  ظ: 'z',
  ع: '',
  غ: 'gh',
  ف: 'f',
  ق: 'gh',
  ک: 'k',
  گ: 'g',
  ل: 'l',
  م: 'm',
  ن: 'n',
  و: 'o',
  ه: 'h',
  ی: 'i',
};

function skeleton(roman: string): string {
  return roman.replace(/[aeiou]/gu, '').replace(/(.)\1+/gu, '$1');
}

/** An offline candidate only. Ambiguous title/tag expansions contribute no new evidence. */
export function selectWithFinglishSkeleton<T extends KnowledgeRankInput>(
  entries: readonly T[],
  query: KnowledgeQuery,
  limit: number,
): T[] {
  return rankWithSkeleton(entries, query, limit, false);
}

export function selectWithCorroboratedFinglish<T extends KnowledgeRankInput>(
  entries: readonly T[],
  query: KnowledgeQuery,
  limit: number,
): T[] {
  return rankWithSkeleton(entries, query, limit, true);
}

function rankWithSkeleton<T extends KnowledgeRankInput>(
  entries: readonly T[],
  query: KnowledgeQuery,
  limit: number,
  requireCorroboration: boolean,
): T[] {
  const catalog = new Map<string, string | null>();
  const vocabularies = entries.map((entry) => matchTerms(`${entry.title} ${entry.tags.join(' ')}`));
  for (const vocabulary of vocabularies) {
    for (const term of vocabulary) {
      if (!/^[\p{Script=Arabic}]{4,24}$/u.test(term)) continue;
      const characters = [...term];
      if (characters.at(-1) === 'ه') characters.pop();
      const key = skeleton(characters.map((character) => letter[character] ?? '').join(''));
      if (key.length < 3) continue;
      const previous = catalog.get(key);
      if (previous === undefined) catalog.set(key, term);
      else if (previous !== term) catalog.set(key, null);
    }
  }

  const parts = typeof query === 'string' ? [{ text: query, weight: 1 }] : [...query];
  const additions = new Map<string, number>();
  for (const part of parts) {
    for (const word of part.text.toLowerCase().match(/[a-z]{4,32}/gu) ?? []) {
      if (/\p{Script=Arabic}/u.test(expandQueryText(word))) continue;
      const match = catalog.get(skeleton(word));
      if (match != null && additions.size < 6)
        additions.set(match, Math.max(additions.get(match) ?? 0, part.weight / 2));
    }
  }
  if (requireCorroboration) {
    const recognized = [...matchTerms(expandQueryText(parts[0]?.text ?? ''))].filter(
      (word) => word.length >= 4,
    );
    for (const term of additions.keys()) {
      const supported = vocabularies.some(
        (vocabulary) =>
          vocabulary.has(term) && recognized.some((word) => word !== term && vocabulary.has(word)),
      );
      if (!supported) additions.delete(term);
    }
  }
  return selectRelevantKnowledge(
    entries,
    [
      ...parts,
      ...[...additions].map(([text, weight]) => ({ text, weight, titleAndTagsOnly: true })),
    ],
    limit,
  );
}
