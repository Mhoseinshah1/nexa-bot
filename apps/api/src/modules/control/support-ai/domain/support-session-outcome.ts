import type { SupportSessionOutcome } from '@nexa/contracts';

const HOURS_24 = 24 * 60 * 60_000;
const HOURS_72 = 3 * HOURS_24;

/** Evidence assembled from one owned support session. All times are UTC epoch milliseconds. */
export interface SupportSessionOutcomeEvidence {
  readonly openedAt: number;
  readonly lastCustomerAt: number;
  readonly lastAnswer: { readonly by: 'AI' | 'HUMAN'; readonly at: number } | null;
  readonly firstHumanAnswerAt: number | null;
  /** An authorized A1 outcome or an actual response to the satisfaction question. */
  readonly explicitResolutionAt: number | null;
  readonly positiveFeedbackAt: number | null;
  readonly negativeFeedbackAt: number | null;
  readonly closedByHumanAt: number | null;
  readonly handoffAt: number | null;
  /** A verified reopen of this session or a later session about the same issue. */
  readonly reopenedAt: number | null;
  readonly hasUnresolvedFinancialOrSecurityEvidence: boolean;
}

/** Outcome eligibility depends only on verified events and on the observation cutoff. */
export function supportSessionOutcome(
  evidence: SupportSessionOutcomeEvidence,
  observedThrough: number,
): SupportSessionOutcome {
  const { lastAnswer, lastCustomerAt, openedAt } = evidence;
  const times = [
    openedAt,
    lastCustomerAt,
    lastAnswer?.at,
    evidence.firstHumanAnswerAt,
    evidence.explicitResolutionAt,
    evidence.positiveFeedbackAt,
    evidence.negativeFeedbackAt,
    evidence.closedByHumanAt,
    evidence.handoffAt,
    evidence.reopenedAt,
  ];
  if (
    !Number.isSafeInteger(observedThrough) ||
    times.some(
      (time) =>
        time != null && (!Number.isSafeInteger(time) || time < openedAt || time > observedThrough),
    )
  )
    return 'UNCLASSIFIED';

  const confirmation = evidence.explicitResolutionAt;
  const confirmedAnswer =
    confirmation !== null &&
    lastAnswer !== null &&
    lastAnswer.at < confirmation &&
    (evidence.negativeFeedbackAt ?? -Infinity) < confirmation;
  if (
    evidence.hasUnresolvedFinancialOrSecurityEvidence ||
    (evidence.negativeFeedbackAt !== null && !confirmedAnswer)
  )
    return 'UNRESOLVED';

  if (confirmedAnswer && lastCustomerAt <= confirmation) {
    if (reopenedWithin(confirmation, evidence.reopenedAt)) return 'REOPENED';
    if (evidence.firstHumanAnswerAt !== null && evidence.firstHumanAnswerAt < confirmation)
      return 'CONFIRMED_RESOLVED_HUMAN';
    if (
      lastAnswer.by === 'AI' &&
      evidence.firstHumanAnswerAt === null &&
      observedThrough - confirmation >= HOURS_72
    )
      return 'CONFIRMED_RESOLVED_AI';
    return 'UNCLASSIFIED';
  }

  const positive = evidence.positiveFeedbackAt;
  if (
    positive !== null &&
    lastAnswer !== null &&
    lastAnswer.at < positive &&
    lastCustomerAt <= positive &&
    evidence.handoffAt === null
  )
    return 'POSITIVE_FEEDBACK_ONLY';

  const closed = evidence.closedByHumanAt;
  if (closed !== null && closed >= lastCustomerAt)
    return reopenedWithin(closed, evidence.reopenedAt) ? 'REOPENED' : 'HUMAN_RESOLVED';

  if (
    lastAnswer === null ||
    lastCustomerAt >= lastAnswer.at ||
    (evidence.handoffAt !== null && evidence.handoffAt > lastAnswer.at)
  ) {
    const waitingSince = Math.max(lastCustomerAt, evidence.handoffAt ?? lastCustomerAt);
    return observedThrough - waitingSince >= HOURS_24 ? 'UNRESOLVED' : 'UNCLASSIFIED';
  }
  if (lastAnswer.by === 'HUMAN')
    return reopenedWithin(lastAnswer.at, evidence.reopenedAt) ? 'REOPENED' : 'HUMAN_RESOLVED';
  if (evidence.reopenedAt !== null && reopenedWithin(lastAnswer.at, evidence.reopenedAt))
    return evidence.reopenedAt - lastAnswer.at >= HOURS_24 ? 'REOPENED' : 'UNCLASSIFIED';
  if (evidence.handoffAt === null && observedThrough - lastAnswer.at >= HOURS_72)
    return 'INFERRED_RESOLVED';
  return 'UNCLASSIFIED';
}

function reopenedWithin(resolutionAt: number, reopenedAt: number | null): boolean {
  return reopenedAt !== null && reopenedAt > resolutionAt && reopenedAt - resolutionAt <= HOURS_72;
}

/** Counts are returned with the numerator. One unpriced paid session makes the total unknown. */
export function supportSessionCostInputs(
  sessions: readonly {
    readonly outcome: SupportSessionOutcome;
    readonly paidAttempts: number;
    readonly costMicros: bigint | null;
  }[],
) {
  const paid = sessions.filter((session) => session.paidAttempts > 0);
  const priced = paid.filter((session) => session.costMicros !== null && session.costMicros >= 0n);
  return {
    totalCostMicros:
      priced.length === paid.length
        ? priced.reduce((sum, session) => sum + (session.costMicros ?? 0n), 0n)
        : null,
    paidSessions: paid.length,
    pricedSessions: priced.length,
    confirmedAiSessions: sessions.filter((session) => session.outcome === 'CONFIRMED_RESOLVED_AI')
      .length,
  };
}
