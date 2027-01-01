import { describe, expect, it } from 'vitest';
import { simulateTurns } from '../../apps/api/src/modules/control/support-ai/domain/assistant-simulation.js';
describe('AI-12: synthetic console replays the conversation without real side effects', () => {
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
