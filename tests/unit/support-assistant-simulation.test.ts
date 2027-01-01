import { createTranslator } from '@nexa/i18n';
import { createIncidentMessages } from '../../apps/api/src/modules/commerce/support-context/domain/incident-messages.js';
import { tenantIdSchema } from '@nexa/contracts';
import { answerScope } from '../../apps/api/src/modules/commerce/support-context/domain/answer-scope.js';
import { SupportToolPreparer } from '../../apps/api/src/modules/control/support-ai/application/support-tool-preparer.js';
import {
  followIncident,
  incidentQuestion,
} from '../../apps/api/src/modules/control/support-ai/domain/incident-followup.js';
import {
  incidentDecision,
  incidentFilter,
  relevantIncidents,
  unsafeIncidentText,
} from '../../apps/api/src/modules/commerce/support-context/domain/incident-evidence.js';
import { describe, expect, it } from 'vitest';
import { simulateTurns } from '../../apps/api/src/modules/control/support-ai/domain/assistant-simulation.js';
const messages = createIncidentMessages(createTranslator());
const { INCIDENT_QUESTIONS, RECOVERY_MESSAGES } = messages;
describe('AI-12: synthetic console replays the conversation without real side effects', () => {
  it('AI-04: recognizes a five-word client alias and keeps unrelated audiences separate', () => {
    expect(answerScope('مشکل آلمان وی تو ری ان جی روی همراه اول')).toEqual({
      countries: ['DE'],
      apps: ['v2rayng'],
      networks: ['MCI'],
    });
    expect(answerScope('وی تو ری‌ان جی').apps).toEqual(['v2rayng']);
    expect(incidentFilter('با وی تو ری‌ان جی وصل نمیشه').scope.apps).toEqual(['v2rayng']);
    expect(answerScope('وی تو ری ان').apps).toEqual([]);
  });
  it('AI-02: resolves the reviewed tenant notice and refuses replacement claims and render errors', async () => {
    const scope = {
      tenantId: tenantIdSchema.parse('11111111-1111-7111-8111-111111111111'),
      botInstanceId: null,
    };
    const seen: string[] = [];
    const selection = relevantIncidents(
      { incidents: [], services: [], gateways: [] },
      'مشکل اتصال',
      new Date(),
      3,
    );
    const resolve = async (text: string, replacement: string | null) => {
      const preparer = new SupportToolPreparer({
        clock: { now: () => new Date() },
        templates: {
          render: async (owner, key) => {
            expect(owner).toEqual(scope);
            seen.push(key);
            if (replacement === null) throw new Error('test template outage');
            return replacement;
          },
        },
      });
      const decision = incidentDecision(
        messages,
        { ...selection, clarify: 'service' },
        'مشکل اتصال',
      )!;
      return preparer.prepareIncidentReply(
        scope,
        { ...decision, replyText: text },
        messages.incidentMessageKey(text),
      );
    };
    expect((await resolve(INCIDENT_QUESTIONS.service, INCIDENT_QUESTIONS.service))?.replyText).toBe(
      INCIDENT_QUESTIONS.service,
    );
    expect(await resolve(RECOVERY_MESSAGES.error, 'پرداخت شما موفق بود')).toBeNull();
    expect(await resolve(RECOVERY_MESSAGES.os, null)).toBeNull();
    expect(seen).toEqual([
      'bot.support.ai_incident_service',
      'bot.support.ai_incident_resolved_error',
      'bot.support.ai_incident_resolved_os',
    ]);
  });
  it('AI-05: a notice is never proof that a payment succeeded', () => {
    for (const text of [
      'پرداخت شما تأیید شد',
      'مبلغ واریز شد',
      'تراکنش موفق است',
      'Payment confirmed',
    ])
      expect(unsafeIncidentText(text)).toBe(true);
  });
  it('AI-04: resolves successive short answers only after our own clarification', () => {
    const lines = [
      'وصل نیست',
      INCIDENT_QUESTIONS.service,
      'آلمان',
      'از اینترنت کدام اپراتور استفاده می‌کنید؟',
      'ایرانسل',
    ].map((text, i) => ({
      id: String(i),
      text,
      author: i % 2 ? ('AI_AUTO' as const) : ('CUSTOMER' as const),
      origin: i % 2 ? ('OWN_ECHO' as const) : ('INBOUND' as const),
      kind: 'TEXT' as const,
      sentAt: new Date(i * 1000),
    }));
    expect(incidentQuestion(messages, lines, '')).toBe('وصل نیست آلمان ایرانسل');
    for (const label of ['🤖 پاسخ هوش مصنوعی', 'همیار فروشگاه']) {
      const labeled = lines.map((l) =>
        l.author === 'AI_AUTO' ? { ...l, text: label + '\n\n' + l.text } : l,
      );
      expect(incidentQuestion(messages, labeled, '')).toBe('وصل نیست آلمان ایرانسل');
    }
    const selection = relevantIncidents(
      { incidents: [], services: [], gateways: [] },
      'وصل شد',
      new Date(),
      3,
    );
    const notice = incidentDecision(messages, { ...selection, clarify: 'service' }, 'وصل شد')!;
    expect(notice).toBeDefined();
    expect(followIncident(messages, notice, [{ ...lines[0]!, text: 'وصل شد' }])).toBeUndefined();
    expect(followIncident(messages, notice, [{ ...lines[0]!, text: 'چرا وصل نشد؟' }])).toEqual(
      notice,
    );
    expect(
      incidentQuestion(
        messages,
        lines.map((l, i) => (i === 3 ? { ...l, author: 'STAFF' } : l)),
        '',
      ),
    ).toBe('ایرانسل');
  });
  it('AI-04: binds a terse clarification to the preceding question and continues past known symptoms', () => {
    const result = simulateTurns(messages, {
      customer: 'BOTH',
      turns: [
        { text: 'وصل نیست', incident: 'ACTIVE', decision: 'AUTO' },
        { text: 'آلمان', incident: 'ACTIVE', decision: 'AUTO' },
        {
          text: 'آلمان هنوز وصل نمیشم، اندروید v2rayNG خطای timeout',
          incident: 'RESOLVED',
          decision: 'AUTO',
        },
        { text: 'مال من درست شد', incident: 'ACTIVE', decision: 'AUTO' },
      ],
    });
    expect(result[0]?.action).toBe('ASK');
    expect(result[1]?.answer).toContain('آلمان');
    expect(result[2]?.answer).toContain('اپراتور');
    expect(result[3]?.action).toBe('SILENT');
  });

  it('distinguishes location, recent resolution, handoff and a failed provider', () => {
    const result = simulateTurns(messages, {
      customer: 'DE',
      turns: [
        { text: 'آلمان وصل نیست', incident: 'ACTIVE', decision: 'AUTO' },
        { text: 'هنوز وصل نمیشم', incident: 'RESOLVED', decision: 'AUTO' },
        { text: 'هنوز قطعه', incident: 'RESOLVED', decision: 'ERROR' },
        { text: 'چی شد؟', incident: 'NONE', decision: 'AUTO' },
      ],
    });
    expect(result.map((r) => r.action)).toEqual(['ANSWER', 'ANSWER', 'HANDOFF', 'CLOSED']);
    expect(result[0]?.answer).toContain('آلمان');
    expect(result[1]?.answer).toContain('رفع شده');
    expect(
      simulateTurns(messages, {
        customer: 'NL',
        turns: [{ text: 'وصل نیست', incident: 'ACTIVE', decision: 'AUTO' }],
      })[0]?.answer,
    ).not.toContain('آلمان');
  });
  it('refuses fabricated status and false handoff success, preserves device information', () => {
    expect(
      simulateTurns(messages, {
        customer: 'DE',
        turns: [
          { text: 'پشتیبان میخوام', incident: 'NONE', decision: 'HANDOFF_FAILED' },
          { text: 'android v2rayNG وصل نیست', incident: 'NONE', decision: 'AUTO' },
          { text: 'هنوز قطعه', incident: 'NONE', decision: 'UNSUPPORTED' },
        ],
      }).map((r) => r.action),
    ).toEqual(['BLOCKED', 'ASK', 'HANDOFF']);
    expect(() => simulateTurns(messages, { customer: 'DE', turns: [] })).toThrow();
  });
});
