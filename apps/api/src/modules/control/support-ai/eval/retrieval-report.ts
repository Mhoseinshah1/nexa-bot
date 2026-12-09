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

  return ['overall', ...RETRIEVAL_CATEGORIES].map((category) => {
    const selected =
      category === 'overall' ? rows : rows.filter((row) => row.category === category);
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
  const background = Array.from({ length: 1000 - RETRIEVAL_ARTICLES.length }, (_, index) => ({
    id: `background-${index}`,
    title: `سند آزمایشی ${index}`,
    body: 'متن ساختگی برای سنجش حجم واژگان و ظرفیت پردازش. '.repeat(20),
    tags: ['آزمایشی'],
  }));
  const articles = [...RETRIEVAL_ARTICLES, ...background];
  const prepareAt = performance.now();
  const rank = buildRanker(articles);
  const preparationMs = Math.round((performance.now() - prepareAt) * 100) / 100;
  const queries = RETRIEVAL_CASES.slice(0, 24);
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
    preparationMs,
    p95Ms: Math.round((elapsed[Math.ceil(elapsed.length * 0.95) - 1] ?? 0) * 100) / 100,
  };
}
