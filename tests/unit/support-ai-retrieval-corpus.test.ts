import { describe, expect, it } from 'vitest';
import {
  prepareKnowledgeRanking,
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
import {
  selectWithCatalogAliases,
  selectWithCorroboratedTypos,
} from '../../apps/api/src/modules/control/support-ai/eval/lexical-retrieval-variants';

describe('offline Support AI retrieval baseline', () => {
  it('normalizes a separated catalog code without promoting partial prefixes', () => {
    expect(selectWithCatalogAliases(RETRIEVAL_ARTICLES, 'خطا 0x8007-04cf', 3)[0]?.id).toBe(
      'windows-ipv6',
    );
    for (const locator of [
      '0x8007-04cfX',
      '-0x8007-04cfX',
      '0x8007-04cfé',
      `0x8007-04cf${'X'.repeat(45)}`,
    ]) {
      expect(selectWithCatalogAliases(RETRIEVAL_ARTICLES, locator, 3)).toEqual([]);
    }
  });

  it('requires corroboration before adding a one-edit title term', () => {
    const rows = [
      { title: 'environment settings', tags: [], body: 'unrelated body' },
      { title: 'terrestrial settings', tags: [], body: 'unrelated body' },
    ];
    expect(selectWithCorroboratedTypos(rows, 'terrestriel', 3)).toEqual([]);
    expect(selectRelevantKnowledge(rows, 'terrestriel settings', 1)).toEqual([rows[0]]);
    expect(selectWithCorroboratedTypos(rows, 'terrestriel settings', 1)).toEqual([rows[1]]);
    const unrelated = { title: 'terrestrial', tags: [], body: 'unrelated body' };
    expect(
      selectWithCorroboratedTypos([...rows, unrelated], 'terrestriel settings', 3),
    ).not.toContain(unrelated);
  });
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
