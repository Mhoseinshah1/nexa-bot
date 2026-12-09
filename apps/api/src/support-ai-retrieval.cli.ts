import { prepareKnowledgeRanking } from './modules/commerce/support-context/domain/knowledge-relevance.js';
import {
  selectWithCorroboratedFinglish,
  selectWithFinglishSkeleton,
} from './modules/control/support-ai/eval/finglish-retrieval.js';
import {
  measureRetrievalCorpus,
  measureRetrievalLatency,
} from './modules/control/support-ai/eval/retrieval-report.js';

// This entry point uses only the checked-in synthetic corpus. It has no adapter or storage dependencies.
const baseline = { metrics: measureRetrievalCorpus(), latency: measureRetrievalLatency() };
const candidate = {
  metrics: measureRetrievalCorpus(selectWithFinglishSkeleton),
  latency: measureRetrievalLatency(
    (articles) => (query, limit) => selectWithFinglishSkeleton(articles, query, limit),
  ),
};
const preparedBaseline = measureRetrievalLatency(prepareKnowledgeRanking);
const corroboratedCandidate = {
  metrics: measureRetrievalCorpus(selectWithCorroboratedFinglish),
  latency: measureRetrievalLatency(
    (articles) => (query, limit) => selectWithCorroboratedFinglish(articles, query, limit),
  ),
};
process.stdout.write(
  `${JSON.stringify({ baseline, candidate, preparedBaseline, corroboratedCandidate }, null, 2)}\n`,
);
