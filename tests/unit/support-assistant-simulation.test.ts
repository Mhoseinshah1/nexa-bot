import {
  followIncident,
  incidentQuestion,
} from '../../apps/api/src/modules/control/support-ai/domain/incident-followup.js';
import {
  INCIDENT_QUESTIONS,
  incidentDecision,
  relevantIncidents,
  unsafeIncidentText,
} from '../../apps/api/src/modules/commerce/support-context/domain/incident-evidence.js';
import { describe, expect, it } from 'vitest';
import { simulateTurns } from '../../apps/api/src/modules/control/support-ai/domain/assistant-simulation.js';
describe('AI-12: synthetic console replays the conversation without real side effects', () => {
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
    expect(incidentQuestion(lines, '')).toBe('وصل نیست آلمان ایرانسل');
    for (const label of ['🤖 پاسخ هوش مصنوعی', 'همیار فروشگاه']) {
      const labeled = lines.map((l) =>
        l.author === 'AI_AUTO' ? { ...l, text: label + '\n\n' + l.text } : l,
      );
      expect(incidentQuestion(labeled, '')).toBe('وصل نیست آلمان ایرانسل');
    }
    const selection = relevantIncidents(
      { incidents: [], services: [], gateways: [] },
      'وصل شد',
      new Date(),
      3,
    );
    const notice = incidentDecision(
      { ...selection, clarify: INCIDENT_QUESTIONS.service },
      'وصل شد',
    )!;
    expect(notice).toBeDefined();
    expect(followIncident(notice, [{ ...lines[0]!, text: 'وصل شد' }])).toBeUndefined();
    expect(followIncident(notice, [{ ...lines[0]!, text: 'چرا وصل نشد؟' }])).toEqual(notice);
    expect(
      incidentQuestion(
        lines.map((l, i) => (i === 3 ? { ...l, author: 'STAFF' } : l)),
        '',
      ),
    ).toBe('ایرانسل');
  });
  it('AI-04: binds a terse clarification to the preceding question and continues past known symptoms', () => {
    const result = simulateTurns({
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
    const result = simulateTurns({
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
      simulateTurns({
        customer: 'NL',
        turns: [{ text: 'وصل نیست', incident: 'ACTIVE', decision: 'AUTO' }],
      })[0]?.answer,
    ).not.toContain('آلمان');
  });
  it('refuses fabricated status and false handoff success, preserves device information', () => {
    expect(
      simulateTurns({
        customer: 'DE',
        turns: [
          { text: 'پشتیبان میخوام', incident: 'NONE', decision: 'HANDOFF_FAILED' },
          { text: 'android v2rayNG وصل نیست', incident: 'NONE', decision: 'AUTO' },
          { text: 'هنوز قطعه', incident: 'NONE', decision: 'UNSUPPORTED' },
        ],
      }).map((r) => r.action),
    ).toEqual(['BLOCKED', 'ASK', 'HANDOFF']);
    expect(() => simulateTurns({ customer: 'DE', turns: [] })).toThrow();
  });
});
