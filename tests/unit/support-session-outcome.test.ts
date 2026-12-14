import { describe, expect, it } from 'vitest';
import {
  supportSessionCostInputs,
  supportSessionOutcome,
  type SupportSessionOutcomeEvidence,
} from '../../apps/api/src/modules/control/support-ai/domain/support-session-outcome';

const hour = 3_600_000;
const session: SupportSessionOutcomeEvidence = {
  openedAt: 0,
  lastCustomerAt: 0,
  lastAnswer: { by: 'AI', at: hour },
  firstHumanAnswerAt: null,
  explicitResolutionAt: null,
  positiveFeedbackAt: null,
  negativeFeedbackAt: null,
  closedByHumanAt: null,
  handoffAt: null,
  handoffResolvedAt: null,
  reopenedAt: null,
  lastAnswerBeforeReopen: null,
  lastCustomerBeforeReopenAt: null,
  hasUnresolvedFinancialOrSecurityEvidence: false,
};

describe('support session outcome evidence', () => {
  it('keeps praise, observed silence and immature observations separate from confirmation', () => {
    expect(supportSessionOutcome(session, 24 * hour)).toBe('UNCLASSIFIED');
    expect(supportSessionOutcome(session, 75 * hour)).toBe('INFERRED_RESOLVED');
    expect(
      supportSessionOutcome(
        { ...session, positiveFeedbackAt: 2 * hour, lastCustomerAt: 2 * hour },
        75 * hour,
      ),
    ).toBe('POSITIVE_FEEDBACK_ONLY');
    const confirmation = { ...session, explicitResolutionAt: 2 * hour, lastCustomerAt: 2 * hour };
    expect(supportSessionOutcome(confirmation, 24 * hour)).toBe('UNCLASSIFIED');
    expect(supportSessionOutcome(confirmation, 75 * hour)).toBe('CONFIRMED_RESOLVED_AI');
    expect(
      supportSessionOutcome(
        { ...confirmation, reopenedAt: 50 * hour, lastCustomerAt: 50 * hour },
        75 * hour,
      ),
    ).toBe('REOPENED');
  });

  it('recognizes a real same-issue reopen after praise or a staff close with a newer customer reply', () => {
    const reopened = { ...session, lastCustomerAt: 50 * hour, reopenedAt: 50 * hour };
    expect(supportSessionOutcome({ ...reopened, positiveFeedbackAt: 2 * hour }, 75 * hour)).toBe(
      'REOPENED',
    );
    expect(supportSessionOutcome({ ...reopened, closedByHumanAt: 2 * hour }, 75 * hour)).toBe(
      'REOPENED',
    );
    expect(
      supportSessionOutcome(
        {
          ...reopened,
          explicitResolutionAt: 2 * hour,
          hasUnresolvedFinancialOrSecurityEvidence: true,
        },
        75 * hour,
      ),
    ).toBe('UNRESOLVED');
  });

  it('credits the confirmed human answer without requiring that the AI was absent', () => {
    const evidence = {
      ...session,
      firstHumanAnswerAt: 2 * hour,
      lastAnswer: { by: 'HUMAN', at: 2 * hour },
      explicitResolutionAt: 3 * hour,
      lastCustomerAt: 3 * hour,
    } as const;
    expect(supportSessionOutcome(evidence, 5 * hour)).toBe('CONFIRMED_RESOLVED_HUMAN');
    expect(
      supportSessionOutcome(
        { ...evidence, explicitResolutionAt: null, closedByHumanAt: 4 * hour },
        5 * hour,
      ),
    ).toBe('HUMAN_RESOLVED');
  });

  it('recognizes praise after a person answers a prior handoff', () => {
    const evidence = {
      ...session,
      handoffAt: hour,
      handoffResolvedAt: 2 * hour,
      firstHumanAnswerAt: 2 * hour,
      lastAnswer: { by: 'HUMAN', at: 2 * hour },
      positiveFeedbackAt: 3 * hour,
      lastCustomerAt: 3 * hour,
    } as const;
    expect(supportSessionOutcome(evidence, 75 * hour)).toBe('POSITIVE_FEEDBACK_ONLY');
    expect(
      supportSessionOutcome(
        { ...evidence, hasUnresolvedFinancialOrSecurityEvidence: true },
        75 * hour,
      ),
    ).toBe('UNRESOLVED');
  });

  it('requires evidence of an answered earlier exchange before replacing an inferred outcome', () => {
    const evidence = { ...session, reopenedAt: 50 * hour, lastCustomerAt: 50 * hour };
    expect(supportSessionOutcome(evidence, 75 * hour)).toBe('UNRESOLVED');
    expect(
      supportSessionOutcome({ ...evidence, lastCustomerBeforeReopenAt: 48 * hour }, 75 * hour),
    ).toBe('UNRESOLVED');
    expect(supportSessionOutcome({ ...evidence, lastCustomerBeforeReopenAt: 0 }, 75 * hour)).toBe(
      'REOPENED',
    );
  });

  it('retains the earlier resolution anchor after the reopened turn has already been answered', () => {
    expect(
      supportSessionOutcome(
        {
          ...session,
          lastCustomerAt: 48 * hour,
          explicitResolutionAt: 2 * hour,
          reopenedAt: 48 * hour,
          lastAnswerBeforeReopen: session.lastAnswer,
          lastAnswer: { by: 'AI', at: 49 * hour },
        },
        130 * hour,
      ),
    ).toBe('REOPENED');
  });

  it('does not award resolution credit while handoff is still waiting on a person', () => {
    const waiting = {
      ...session,
      lastCustomerAt: 2 * hour,
      explicitResolutionAt: 2 * hour,
      handoffAt: 3 * hour,
    };
    expect(supportSessionOutcome(waiting, 4 * hour)).toBe('UNCLASSIFIED');
    expect(supportSessionOutcome(waiting, 80 * hour)).toBe('UNRESOLVED');
    expect(
      supportSessionOutcome({ ...waiting, lastAnswer: { by: 'AI', at: 5 * hour } }, 80 * hour),
    ).toBe('UNRESOLVED');
    const answered = {
      ...waiting,
      lastAnswer: { by: 'HUMAN', at: 5 * hour } as const,
      firstHumanAnswerAt: 5 * hour,
    };
    expect(supportSessionOutcome(answered, 80 * hour)).toBe('UNRESOLVED');
    expect(supportSessionOutcome({ ...answered, handoffResolvedAt: 5 * hour }, 80 * hour)).toBe(
      'HUMAN_RESOLVED',
    );
    expect(
      supportSessionOutcome(
        {
          ...answered,
          handoffResolvedAt: 5 * hour,
          lastAnswer: { by: 'AI', at: 6 * hour },
          explicitResolutionAt: 7 * hour,
          lastCustomerAt: 7 * hour,
        },
        80 * hour,
      ),
    ).toBe('CONFIRMED_RESOLVED_HUMAN');
    expect(
      supportSessionOutcome(
        { ...session, lastCustomerAt: 2 * hour, handoffAt: 40 * hour },
        45 * hour,
      ),
    ).toBe('UNRESOLVED');
  });

  it('retains the previous confirmation when a reopened issue is confirmed again', () => {
    const reconfirmed = {
      ...session,
      lastCustomerAt: 8 * hour,
      explicitResolutionAt: 8 * hour,
      confirmationBeforeReopenAt: 2 * hour,
      reopenedAt: 5 * hour,
      lastAnswerBeforeReopen: session.lastAnswer,
      lastAnswer: { by: 'AI', at: 6 * hour },
    } as const;
    expect(supportSessionOutcome(reconfirmed, 90 * hour)).toBe('REOPENED');
    const negativeAfterReopen = { ...reconfirmed, negativeFeedbackAt: 7 * hour };
    expect(supportSessionOutcome(negativeAfterReopen, 90 * hour)).toBe('REOPENED');
    expect(
      supportSessionOutcome(
        { ...negativeAfterReopen, negativeFeedbackBeforeReopenAt: 3 * hour },
        90 * hour,
      ),
    ).toBe('CONFIRMED_RESOLVED_AI');
  });

  it('keeps an unanswered or open-dispute session actionable', () => {
    expect(supportSessionOutcome({ ...session, negativeFeedbackAt: 2 * hour }, 3 * hour)).toBe(
      'UNRESOLVED',
    );
    expect(
      supportSessionOutcome(
        { ...session, lastCustomerAt: 2 * hour, handoffAt: 2 * hour },
        8 * hour,
      ),
    ).toBe('UNCLASSIFIED');
    expect(
      supportSessionOutcome(
        { ...session, lastCustomerAt: 2 * hour, handoffAt: 2 * hour },
        27 * hour,
      ),
    ).toBe('UNRESOLVED');
    expect(
      supportSessionOutcome(
        {
          ...session,
          hasUnresolvedFinancialOrSecurityEvidence: true,
          explicitResolutionAt: 2 * hour,
        },
        75 * hour,
      ),
    ).toBe('UNRESOLVED');
    expect(
      supportSessionOutcome(
        { ...session, explicitResolutionAt: 2 * hour, lastCustomerAt: 3 * hour },
        29 * hour,
      ),
    ).toBe('UNRESOLVED');
  });

  it('rejects observations beyond the report cutoff', () => {
    expect(supportSessionOutcome({ ...session, explicitResolutionAt: 80 * hour }, 79 * hour)).toBe(
      'UNCLASSIFIED',
    );
  });

  it('includes failed, unresolved and paid handoff sessions in cost inputs and preserves unknown coverage', () => {
    const rows = [
      { outcome: 'CONFIRMED_RESOLVED_AI', paidAttempts: 2, costMicros: 20n },
      { outcome: 'UNRESOLVED', paidAttempts: 3, costMicros: 40n },
      { outcome: 'HUMAN_RESOLVED', paidAttempts: 1, costMicros: 10n },
      { outcome: 'INFERRED_RESOLVED', paidAttempts: 0, costMicros: null },
    ] as const;
    expect(supportSessionCostInputs(rows)).toEqual({
      totalCostMicros: 70n,
      paidSessions: 3,
      pricedSessions: 3,
      confirmedAiSessions: 1,
    });
    expect(
      supportSessionCostInputs([
        ...rows,
        { outcome: 'UNCLASSIFIED', paidAttempts: 1, costMicros: null },
      ]),
    ).toEqual({
      totalCostMicros: null,
      paidSessions: 4,
      pricedSessions: 3,
      confirmedAiSessions: 1,
    });
  });
});
