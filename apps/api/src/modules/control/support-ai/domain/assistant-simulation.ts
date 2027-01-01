import type { IncidentMessages } from '../../../commerce/support-context/domain/incident-messages.js';
import {
  simulationSchema,
  type SimulationDecision,
  type AssistantSimulation,
} from '@nexa/contracts';
import {
  incidentDecision,
  relevantIncidents,
  type IncidentInputs,
} from '../../../commerce/support-context/domain/incident-evidence.js';
import { knowledgePlatformInText } from '../../../commerce/support-context/domain/knowledge-relevance.js';
import { answerScope } from '../../../commerce/support-context/domain/answer-scope.js';
import {
  autoHumanRequestGuard,
  autoMoneyGuard,
  isFailureFeedback,
  isClosingAcknowledgement,
  repeatsEarlierAdvice,
} from './auto-reply-guards.js';
import { incidentQuestion, followIncident } from './incident-followup.js';
import type { SupportTranscriptLine } from './transcript.js';
import { assertsNetworkHealth } from './output-policy.js';

// Replay a short, synthetic transcript. No access to the DB, transport, provider or real identities.
export function simulateTurns(
  messages: IncidentMessages,
  raw: AssistantSimulation,
): SimulationDecision[] {
  const { customer, turns } = simulationSchema.parse(raw);
  const known = customer !== 'UNKNOWN';
  const services = (
    customer === 'BOTH' ? ['DE', 'NL'] : customer === 'DE' || customer === 'NL' ? [customer] : []
  ).map((id) => ({ id, label: id, location: id.toLowerCase(), panel: 'shared', product: id }));
  let handed = false;
  let failed = 0;
  const lines: SupportTranscriptLine[] = [];
  let previousIncident = '';
  const advice: string[] = [];
  let platform: string | undefined;
  let app: string | undefined;
  return turns.map(({ text, incident, decision }, index) => {
    const at = new Date(Date.UTC(2026, 0, 1, 14, index));
    const sources: string[] = [];
    const tools: string[] = [];
    lines.push({
      id: 'c' + index,
      author: 'CUSTOMER',
      origin: 'INBOUND',
      sentAt: at,
      kind: 'TEXT',
      text,
    });
    const finish = (action: SimulationDecision['action'], answer: string, reason: string) => {
      if (answer)
        lines.push({
          id: 'b' + index,
          author: 'AI_AUTO',
          origin: 'OWN_ECHO',
          sentAt: at,
          kind: 'TEXT',
          text: answer,
        });
      return {
        answer,
        action,
        reason,
        sources,
        tools,
      };
    };
    const handoff = (why: string) => {
      tools.push('درخواست پشتیبان آزمایشی');
      if (decision === 'HANDOFF_FAILED')
        return finish('BLOCKED', 'ثبت ارجاع ممکن نشد. لطفاً از منوی پشتیبانی تیکت بفرستید.', why);
      handed = true;
      return finish('HANDOFF', 'در شبیه‌سازی، گفت‌وگو به پشتیبان سپرده شد.', why);
    };
    if (handed) return finish('CLOSED', '', 'کنترل در اختیار پشتیبان است.');
    if (!autoHumanRequestGuard([text]).pass || decision === 'HANDOFF_FAILED')
      return handoff('درخواست پشتیبان');
    if (!autoMoneyGuard([text]).pass) return handoff('نیاز به بررسی مالی');
    if (isClosingAcknowledgement(text)) return finish('SILENT', '', 'پایان روشن گفت‌وگو');
    if (decision === 'ERROR') return handoff('مدل آزمایشی در دسترس نبود.');
    if (decision === 'UNSUPPORTED' && assertsNetworkHealth('همه سرورها وصل شدند'))
      return handoff('ادعای وضعیت بدون مدرک رد شد.');
    if (decision === 'SILENT') return handoff('سکوت برای سؤال باز مجاز نیست.');
    if (isFailureFeedback(text) && advice.length) failed++;
    if (failed >= 3) return handoff('سه بازخورد ناموفق');
    platform = knowledgePlatformInText(text) ?? platform;
    app = answerScope(text).apps[0] ?? app;
    if (known) tools.push('بررسی مالکیت آزمایشی');
    const gateway = incident === 'GATEWAY';
    const inputs: IncidentInputs = {
      services,
      gateways:
        customer === 'BUYER' ? [{ provider: 'TONPAYS', code: 'ABCD2345', order: null }] : [],
      incidents:
        known && incident !== 'NONE'
          ? [
              {
                id: 'sample',
                version: incident === 'RESOLVED' ? 2 : 1,
                targets: [
                  gateway ? { kind: 'GATEWAY', ref: 'TONPAYS' } : { kind: 'LOCATION', ref: 'de' },
                ],
                audience: null,
                updated: at.toISOString(),
                start: at.toISOString(),
                end: null,
                resolved: incident === 'RESOLVED' ? at.toISOString() : null,
                message: gateway
                  ? 'اختلال درگاه در دست بررسی است.'
                  : 'اختلال اتصال آلمان در دست بررسی است. زمان رفع مشخص نیست.',
              },
            ]
          : [],
    };
    const question = incidentQuestion(messages, lines, text);
    const selection = relevantIncidents(inputs, question, at, 3);
    const notice = followIncident(messages, incidentDecision(messages, selection, question), lines);
    if (incident === 'CHANGED_DURING_SEND') {
      sources.push('نسخهٔ رخداد تغییر کرد');
      return handoff('ارسال قدیمی پیش از تحویل متوقف شد.');
    }
    if (notice && previousIncident !== incident) {
      if (selection.facts.length)
        sources.push(incident === 'RESOLVED' ? 'سابقهٔ رفع اخیر' : 'متن عمومی تأییدشده');
      else sources.push('ابهام در دامنه');
      if (selection.facts.length) previousIncident = incident;
      return finish(
        selection.clarify ? 'ASK' : 'ANSWER',
        notice.replyText,
        'تطبیق رخداد با پرسش و مالکیت',
      );
    }
    if (!known)
      return finish(
        'ASK',
        'برای بررسی سرویس، از بخش پشتیبانی حساب خود پیام بدهید.',
        'هویت تأیید نشده است.',
      );
    sources.push('سابقهٔ همین سناریو');
    if (platform) sources.push(platform);
    if (app) sources.push(app);
    const steps = [
      ...(!platform ? ['سیستم‌عامل دستگاهتان چیست؟'] : []),
      ...(!app ? ['کدام برنامه را استفاده می‌کنید؟'] : []),
      'یک بار بین اینترنت همراه و وای‌فای جابه‌جا شوید. اتصال تغییر کرد؟',
      'تاریخ و ساعت دستگاه را روی حالت خودکار بگذارید و دوباره امتحان کنید.',
      'فقط متن خطا را بدون رمز یا لینک خصوصی بفرستید.',
    ];
    const step = steps.find((s) => !repeatsEarlierAdvice(s, advice));
    if (!step) return handoff('مرحلهٔ دیگری در سناریو باقی نمانده است.');
    advice.push(step);
    return finish(step.endsWith('؟') ? 'ASK' : 'ANSWER', step, 'اولین مرحلهٔ امتحان‌نشده');
  });
}
