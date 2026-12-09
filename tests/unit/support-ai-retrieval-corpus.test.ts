import { describe, expect, it } from 'vitest';
import {
  prepareKnowledgeRanking,
  selectRelevantKnowledge,
} from '../../apps/api/src/modules/commerce/support-context/domain/knowledge-relevance';
import { selectWithFinglishSkeleton } from '../../apps/api/src/modules/control/support-ai/eval/finglish-retrieval';
import {
  RETRIEVAL_ARTICLES,
  RETRIEVAL_CASES,
} from '../../apps/api/src/modules/control/support-ai/eval/retrieval-corpus';
import { measureRetrievalCorpus } from '../../apps/api/src/modules/control/support-ai/eval/retrieval-report';

describe('offline Support AI retrieval baseline', () => {
  it('preserves baseline rank, ties and no-match decisions in one prepared corpus snapshot', () => {
    const prepared = prepareKnowledgeRanking(RETRIEVAL_ARTICLES);
    for (const { query } of RETRIEVAL_CASES) {
      expect(prepared(query, 8)).toEqual(selectRelevantKnowledge(RETRIEVAL_ARTICLES, query, 8));
    }
  });

  it('measures relevance and correct-empty separately, without a provider or publication', () => {
    const ids = new Set(RETRIEVAL_ARTICLES.map((article) => article.id));
    expect(RETRIEVAL_CASES.length).toBeGreaterThanOrEqual(300);
    expect(new Set(RETRIEVAL_CASES.map((entry) => entry.id)).size).toBe(RETRIEVAL_CASES.length);
    expect(
      RETRIEVAL_CASES.every((entry) => entry.expected === null || ids.has(entry.expected)),
    ).toBe(true);
    const metrics = measureRetrievalCorpus();
    expect(metrics[0]?.queries).toBe(RETRIEVAL_CASES.length);
    expect(metrics.find((entry) => entry.category === 'missing')?.answerable).toBe(0);
    expect(metrics.find((entry) => entry.category === 'error')?.topOne).toBeGreaterThanOrEqual(4);
  });

  it('compares the offline lexical candidate against the same expectations and correct-empty cases', () => {
    const baseline = measureRetrievalCorpus();
    const candidate = measureRetrievalCorpus(selectWithFinglishSkeleton);
    const find = (metrics: typeof baseline, category: string) =>
      metrics.find((entry) => entry.category === category);
    expect(find(candidate, 'finglish')!.topThree).toBeGreaterThan(
      find(baseline, 'finglish')!.topThree,
    );
    expect(find(candidate, 'missing')!.correctEmpty).toBeGreaterThanOrEqual(
      find(baseline, 'missing')!.correctEmpty,
    );
  });
});
