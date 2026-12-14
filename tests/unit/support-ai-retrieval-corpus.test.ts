import { describe, expect, it } from 'vitest';
import {
  prepareKnowledgeRanking,
  prepareKnowledgeSnapshot,
  selectRelevantKnowledge,
} from '../../apps/api/src/modules/commerce/support-context/domain/knowledge-relevance';
import {
  selectWithCorroboratedFinglish,
  selectWithFinglishSkeleton,
} from '../../apps/api/src/modules/control/support-ai/eval/finglish-retrieval';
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

  it('honors an exact reviewed phrase before generic words and preserves ambiguous ordering', () => {
    const phrase = 'گرم کردن مخزن شیشه ای';
    const article = (title: string, aliases: string[]) => ({
      title,
      body: phrase,
      tags: [phrase],
      portableMetadata: { automation: 'AUTOMATIC' as const, aliases },
    });
    const topical = article('مخزن شیشه ای و روش گرم کردن', []);
    const reviewed = article('آماده‌سازی ظرف آزمایش', [phrase]);
    const ambiguous = article('محفظه ظرف', [phrase]);
    expect(selectRelevantKnowledge([topical, reviewed], `${phrase}؟`, 3)[0]).toBe(reviewed);
    expect(selectRelevantKnowledge([topical, reviewed, ambiguous], phrase, 3)[0]).toBe(topical);
    expect(selectRelevantKnowledge([topical, reviewed], `${phrase} کارخانه`, 3)[0]).toBe(topical);
    const candidates = [topical, reviewed];
    const project = ({ portableMetadata, title }: (typeof candidates)[number]) => ({
      portableMetadata,
      title,
    });
    const cached = prepareKnowledgeSnapshot(candidates, project, 64_000);
    expect(cached?.rank(phrase, 3)[0]?.title).toBe(reviewed.title);
    const constrained = prepareKnowledgeSnapshot(candidates, project, cached!.estimatedBytes - 1);
    expect(constrained?.rank(phrase, 3)[0]?.title).toBe(reviewed.title);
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

  it('keeps candidate gains and false-positive regressions visible by script', () => {
    const baseline = measureRetrievalCorpus();
    const candidate = measureRetrievalCorpus(selectWithFinglishSkeleton);
    const find = (metrics: typeof baseline, category: string) =>
      metrics.find((entry) => entry.category === category);
    expect(find(candidate, 'finglish')!.topThree).toBeGreaterThan(
      find(baseline, 'finglish')!.topThree,
    );
    expect(find(candidate, 'missing-FINGLISH')!.missing).toBeGreaterThan(0);
    expect(find(candidate, 'missing-MIXED')!.missing).toBeGreaterThan(0);
    expect(selectRelevantKnowledge(RETRIEVAL_ARTICLES, 'parvaz dakheli shiraz', 3)).toEqual([]);
    expect(selectWithFinglishSkeleton(RETRIEVAL_ARTICLES, 'parvaz dakheli shiraz', 3)).not.toEqual(
      [],
    );
    expect(selectRelevantKnowledge(RETRIEVAL_ARTICLES, 'v2rayNG NXDOMAIN', 3)[0]?.id).toBe('dns');
    expect(selectWithCorroboratedFinglish(RETRIEVAL_ARTICLES, 'parvaz dakheli shiraz', 3)).toEqual(
      [],
    );
  });
});
