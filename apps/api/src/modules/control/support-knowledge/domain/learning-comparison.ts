import type { SupportKnowledgeCategory, SupportLearningComparison } from '@nexa/contracts';
import {
  matchingErrorSignature,
  matchTerms,
  type KnowledgeRankInput,
} from '../../../commerce/support-context/domain/knowledge-relevance.js';
import { normalizePersian } from '../../../commerce/support-context/domain/persian-text.js';

type ComparisonArticle = KnowledgeRankInput & {
  readonly id: string;
  readonly category: SupportKnowledgeCategory;
};

/** Deterministic reviewer context. Has no effect on article publication or replacement. */
export function learningComparison(
  candidate: { readonly body: string; readonly category: SupportKnowledgeCategory },
  approved: readonly ComparisonArticle[],
): SupportLearningComparison | null {
  const proposal = matchTerms(candidate.body);
  if (proposal.size < 5) return null;
  const knownApps = new Set(
    approved.flatMap((article) => {
      const app = article.portableMetadata?.app;
      return app === undefined ? [] : [normalizePersian(app)];
    }),
  );
  const body = normalizePersian(candidate.body);
  const namedApps = [...knownApps].filter((app) => {
    const literal = app.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
    return (
      app.length > 0 &&
      new RegExp(`(?<![\\p{L}\\p{N}])${literal}(?![\\p{L}\\p{N}])`, 'u').test(body)
    );
  });
  let best: { readonly result: SupportLearningComparison; readonly score: number } | null = null;
  for (const article of approved) {
    const sameError = matchingErrorSignature(article, candidate.body) !== undefined;
    if (article.category !== candidate.category && !sameError) continue;
    const known = matchTerms(article.body);
    let shared = 0;
    for (const token of known) if (proposal.has(token)) shared += 1;
    const overlap = shared / Math.max(proposal.size, known.size);
    const articleApp = article.portableMetadata?.app;
    const differentApp =
      sameError &&
      articleApp !== undefined &&
      namedApps.length === 1 &&
      namedApps[0] !== normalizePersian(articleApp) &&
      overlap >= 0.4;
    if (!differentApp && overlap < 0.8) continue;
    const score = overlap + (differentApp ? 1 : 0);
    if (best === null || score > best.score) {
      best = {
        result: { articleId: article.id, title: article.title, body: article.body, differentApp },
        score,
      };
    }
  }
  return best?.result ?? null;
}
