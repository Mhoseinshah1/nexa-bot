import type { SupportAiDecision } from '@nexa/contracts';
import { answerScope } from '../../../commerce/support-context/domain/answer-scope.js';
import { knowledgePlatformInText } from '../../../commerce/support-context/domain/knowledge-relevance.js';
import { normalizePersian } from '../../../commerce/support-context/domain/persian-text.js';
import type { SupportTranscriptLine } from './transcript.js';

// Read only the current, already-authorized transcript. This never grants access to another
// ticket, and no raw text or information about another account is copied to the job.
export function followIncident(
  decision: SupportAiDecision | undefined,
  lines?: readonly SupportTranscriptLine[],
) {
  if (!decision || !lines?.length) return decision;
  const last = lines.at(-1)!;
  const history = lines
    .slice(-12)
    .filter((l) => last.sentAt.getTime() - l.sentAt.getTime() <= 7200000);
  const ours = history.filter((l) => l.author === 'AI_AUTO' || l.author === 'AI_ASSIST');
  const alreadyTold = ours.some((l) => l.text?.includes(decision.replyText));
  const prefix = 'اختلال گزارش‌شده برای این سرویس رفع شده است.';
  if (!decision.replyText.startsWith(prefix)) return alreadyTold ? undefined : decision;
  // Repeat neither a past recovery announcement nor questions the customer has answered.
  if (ours.some((l) => l.text?.includes(prefix))) return undefined;
  const customer = normalizePersian(
    history
      .filter((l) => l.origin === 'INBOUND')
      .map((l) => l.text?.slice(0, 500))
      .join(' '),
  );
  const scope = answerScope(customer);
  const question = !/خطا|ارور|error|timeout|timed out|handshake|refused/u.test(customer)
    ? 'لطفاً فقط متن خطای فعلی را بدون لینک یا اطلاعات خصوصی بفرستید.'
    : !knowledgePlatformInText(customer)
      ? 'سیستم‌عامل دستگاهتان چیست؟'
      : !scope.apps.length
        ? 'با کدام برنامه وصل می‌شوید؟'
        : !scope.networks.length
          ? 'از اینترنت کدام اپراتور استفاده می‌کنید؟'
          : 'آیا با اینترنت دیگری هم همین خطا را می‌بینید؟';
  return {
    ...decision,
    decision: 'ASK_CLARIFYING_QUESTION' as const,
    replyText: prefix + ' متأسفم که هنوز متصل نیستید. ' + question,
  };
}

// A short answer can complete our own immediately preceding clarification, never a quote.
export function incidentQuestion(
  lines: readonly SupportTranscriptLine[] | undefined,
  fallback: string,
) {
  const index = lines?.findLastIndex((line) => line.origin === 'INBOUND') ?? -1;
  if (!lines || index < 0) return fallback;
  const current = lines[index]!.text ?? '';
  // Follow at most four contiguous, attributed exchanges (service, network, app, OS).
  const collected = [current];
  for (let i = index; i >= 2 && collected.length <= 4; i -= 2) {
    const reply = lines[i]!,
      prev = lines[i - 1]!,
      source = lines[i - 2]!;
    if (
      !source.text ||
      source.origin !== 'INBOUND' ||
      !prev.text ||
      !reply.text ||
      reply.text.length > 80 ||
      !['AI_AUTO', 'AI_ASSIST'].includes(prev.author) ||
      lines[index]!.sentAt.getTime() - source.sentAt.getTime() > 1800000
    )
      break;
    const selectors = answerScope(reply.text);
    const prompt = prev.text.trim();
    const fits =
      (prompt.startsWith('اتصال کدام سرویس') && selectors.countries.length === 1) ||
      (prompt.startsWith('از اینترنت کدام اپراتور') && selectors.networks.length === 1) ||
      (prompt.startsWith('با کدام برنامه') && selectors.apps.length === 1) ||
      (prompt.startsWith('سیستم‌عامل دستگاهتان') && !!knowledgePlatformInText(reply.text)) ||
      prompt.startsWith('در کدام روش پرداخت');
    if (!fits) break;
    collected.unshift(source.text);
  }
  return collected.join(' ');
}
