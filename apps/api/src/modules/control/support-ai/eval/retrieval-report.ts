import {
  selectRelevantKnowledge,
  type KnowledgeQuery,
} from '../../../commerce/support-context/domain/knowledge-relevance.js';
import { RETRIEVAL_ARTICLES, RETRIEVAL_CASES, RETRIEVAL_CATEGORIES } from './retrieval-corpus.js';

export function measureRetrievalCorpus(
  rank: typeof selectRelevantKnowledge = selectRelevantKnowledge,
) {
  const rows = RETRIEVAL_CASES.map((entry) => {
    const matches = rank(RETRIEVAL_ARTICLES, entry.query, 3);
    return {
      ...entry,
      rank:
        entry.expected === null
          ? -1
          : matches.findIndex((article) => article.id === entry.expected),
      empty: matches.length === 0,
    };
  });

  return [
    'overall',
    ...RETRIEVAL_CATEGORIES,
    'missing-PERSIAN',
    'missing-FINGLISH',
    'missing-MIXED',
  ].map((category) => {
    const selected =
      category === 'overall'
        ? rows
        : rows.filter(
            (row) => row.category === category || `missing-${row.negativeScript}` === category,
          );
    const answerable = selected.filter((row) => row.expected !== null);
    const missing = selected.filter((row) => row.expected === null);
    return {
      category,
      queries: selected.length,
      answerable: answerable.length,
      topOne: answerable.filter((row) => row.rank === 0).length,
      topThree: answerable.filter((row) => row.rank >= 0).length,
      missing: missing.length,
      correctEmpty: missing.filter((row) => row.empty).length,
    };
  });
}

export function measureRetrievalLatency(
  buildRanker: (
    articles: typeof RETRIEVAL_ARTICLES,
  ) => (query: KnowledgeQuery, limit: number) => unknown = (articles) => (query, limit) =>
    selectRelevantKnowledge(articles, query, limit),
) {
  const background = Array.from({ length: 1000 - RETRIEVAL_ARTICLES.length }, (_, index) => {
    const topic = RETRIEVAL_ARTICLES[index % RETRIEVAL_ARTICLES.length]!;
    const related = RETRIEVAL_ARTICLES[(index * 7 + 3) % RETRIEVAL_ARTICLES.length]!;
    const scenario = [
      'تنظیمات اولیه آزمایشی',
      'شبکه داخلی آزمایشی',
      'بازیابی نمونه آزمایشی',
      'مدیریت اتصال آزمایشی',
      'گزارش راهنما آزمایشی',
    ][Math.floor(index / 17) % 5]!;
    return {
      id: `background-${index}`,
      title: `${scenario} ${topic.title} ${index}`,
      body: `${topic.body} ${related.body} ${scenario} نمونه ${index}. `.repeat(4 + (index % 7)),
      tags: [...topic.tags, ...related.tags.slice(0, 2), scenario],
    };
  });
  const articles = [...RETRIEVAL_ARTICLES, ...background];
  const prepareAt = performance.now();
  const rank = buildRanker(articles);
  const preparationMs = Math.round((performance.now() - prepareAt) * 100) / 100;
  const queries = RETRIEVAL_CATEGORIES.flatMap((category) => {
    const group = RETRIEVAL_CASES.filter((query) => query.category === category);
    const count = Math.min(group.length, 8);
    return Array.from(
      { length: count },
      (_, index) => group[Math.floor((index * group.length) / count)]!,
    );
  });
  for (const query of queries.slice(0, 6)) rank(query.query, 3);
  const elapsed = queries
    .map((query) => {
      const start = performance.now();
      rank(query.query, 3);
      return performance.now() - start;
    })
    .sort((a, b) => a - b);
  return {
    articles: articles.length,
    samples: elapsed.length,
    sampleCategories: RETRIEVAL_CATEGORIES,
    preparationMs,
    p95Ms: Math.round((elapsed[Math.ceil(elapsed.length * 0.95) - 1] ?? 0) * 100) / 100,
  };
}
