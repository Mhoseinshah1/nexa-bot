import type { SupportKnowledgeCategory, SupportLearningComparison } from '@nexa/contracts';
import {
  knowledgePlatformInText,
  matchingErrorSignature,
  matchTerms,
  type KnowledgeRankInput,
} from '../../../commerce/support-context/domain/knowledge-relevance.js';
import { normalizePersian } from '../../../commerce/support-context/domain/persian-text.js';

type ComparisonArticle = KnowledgeRankInput & {
  readonly id: string;
  readonly category: SupportKnowledgeCategory;
};

function numberedSteps(body: string): readonly string[] {
  const steps: string[] = [];
  for (const line of normalizePersian(body).split(/\r?\n/u)) {
    const step = /^\s*([1-9][0-9]?)\s*[.)]\s+(.{12,600})$/u.exec(line);
    if (step === null) continue;
    if (Number(step[1]) !== steps.length + 1 || steps.length === 20) return [];
    steps.push(
      step[2]!
        .replace(/\s+/gu, ' ')
        .replace(/[.!؟?]+$/u, '')
        .trim(),
    );
  }
  return steps;
}

/** Deterministic reviewer context. Has no effect on article publication or replacement. */
export function learningComparison(
  candidate: { readonly body: string; readonly category: SupportKnowledgeCategory | null },
  approved: readonly ComparisonArticle[],
  additionalKnownApps: readonly string[] = [],
): SupportLearningComparison | null {
  const proposal = matchTerms(candidate.body);
  if (proposal.size < 5) return null;
  const knownApps = new Set([
    ...additionalKnownApps.map(normalizePersian),
    ...approved.flatMap((article) => {
      const app = article.portableMetadata?.app;
      return app === undefined ? [] : [normalizePersian(app)];
    }),
  ]);
  const body = normalizePersian(candidate.body);
  const namedApps = [...knownApps].filter((app) => {
    const literal = app.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
    return (
      app.length > 0 &&
      new RegExp(`(?<![\\p{L}\\p{N}])${literal}(?![\\p{L}\\p{N}])`, 'u').test(body)
    );
  });
  const candidateSteps = numberedSteps(candidate.body);
  const platform = knowledgePlatformInText(candidate.body);
  const fromStaffReply = candidate.category === null;
  let conflicts = 0;
  let best: { readonly result: SupportLearningComparison; readonly score: number } | null = null;
  for (const article of approved) {
    const sameError = matchingErrorSignature(article, candidate.body) !== undefined;
    if (candidate.category !== null && article.category !== candidate.category && !sameError)
      continue;
    const articlePlatform = article.portableMetadata?.platform;
    if (
      fromStaffReply &&
      platform !== undefined &&
      articlePlatform !== undefined &&
      platform !== articlePlatform
    )
      continue;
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
    const oldSteps = article.portableMetadata?.steps;
    const comparableSteps =
      overlap >= 0.4 &&
      (sameError || (platform !== undefined && platform === articlePlatform)) &&
      oldSteps !== undefined &&
      oldSteps.length > 0 &&
      oldSteps.length === candidateSteps.length &&
      oldSteps.every(({ no }, index) => no === index + 1);
    const differentSteps =
      comparableSteps &&
      oldSteps.some(
        ({ text }, index) =>
          normalizePersian(text)
            .replace(/\s+/gu, ' ')
            .replace(/[.!؟?]+$/u, '')
            .trim() !== candidateSteps[index],
      );
    if (fromStaffReply) {
      // Staff may be following a separate approved guide for the same error.
      const compatibleApp =
        articleApp === undefined ||
        namedApps.length === 0 ||
        (namedApps.length === 1 && namedApps[0] === normalizePersian(articleApp));
      if (
        compatibleApp &&
        (body.trim() === normalizePersian(article.body).trim() ||
          (overlap >= 0.8 && comparableSteps && !differentSteps))
      )
        return null;
      if (!differentApp && !differentSteps) continue;
      conflicts += 1;
    } else if (!differentApp && !differentSteps && overlap < 0.8) continue;
    const score = overlap + (differentApp || differentSteps ? 1 : 0);
    if (best === null || score > best.score) {
      best = {
        result: {
          articleId: article.id,
          title: article.title,
          body: article.body,
          differentApp,
          ...(differentSteps ? { differentSteps: true } : {}),
        },
        score,
      };
    }
  }
  return fromStaffReply && conflicts !== 1 ? null : (best?.result ?? null);
}
