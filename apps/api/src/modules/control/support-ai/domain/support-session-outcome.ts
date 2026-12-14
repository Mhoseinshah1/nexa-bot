import type { SupportSessionOutcome, SupportTicketOutcomeClass } from '@nexa/contracts';

export interface SupportSessionOutcomeSample {
  readonly channel: 'BUSINESS' | 'TICKET';
  readonly sessionKey: string;
  readonly openedAt: Date;
  readonly endedAt: Date | null;
  readonly outcome: SupportTicketOutcomeClass;
  readonly aiInvolved: boolean;
  readonly humanInvolved: boolean;
  readonly recordedCalls: number;
  readonly pricedCalls: number;
  readonly pricedCostMicros: bigint;
  readonly reopenedFrom: string | null;
  readonly reopenedTicketId?: string;
}

export type CollectSessionOutcomeSamples = (
  batch: readonly SupportSessionOutcomeSample[],
) => Promise<void>;

const HOURS_24 = 24 * 60 * 60_000;
const HOURS_72 = 3 * HOURS_24;
type SessionAnswer = { readonly by: 'AI' | 'HUMAN'; readonly at: number };

/** Evidence assembled from one owned support session. All times are UTC epoch milliseconds. */
export interface SupportSessionOutcomeEvidence {
  readonly openedAt: number;
  readonly lastCustomerAt: number;
  readonly lastAnswer: SessionAnswer | null;
  readonly firstHumanAnswerAt: number | null;
  /** An authorized A1 outcome or an actual response to the satisfaction question. */
  readonly explicitResolutionAt: number | null;
  readonly positiveFeedbackAt: number | null;
  readonly negativeFeedbackAt: number | null;
  readonly closedByHumanAt: number | null;
  readonly handoffAt: number | null;
  /** Verified end of this handoff from the channel's control history. */
  readonly handoffResolvedAt: number | null;
  /** A verified reopen of this session or a later session about the same issue. */
  readonly reopenedAt: number | null;
  /** Historical answer supported by the event sequence, retained when a newer answer arrives. */
  readonly lastAnswerBeforeReopen: SessionAnswer | null;
  /** Last customer message in the earlier exchange, excluding the qualifying reopen. */
  readonly lastCustomerBeforeReopenAt: number | null;
  readonly confirmationBeforeReopenAt?: number;
  readonly praiseBeforeReopenAt?: number;
  readonly negativeFeedbackBeforeReopenAt?: number;
  readonly closeBeforeReopenAt?: number;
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
    evidence.handoffResolvedAt,
    evidence.reopenedAt,
    evidence.lastAnswerBeforeReopen?.at,
    evidence.lastCustomerBeforeReopenAt,
    evidence.confirmationBeforeReopenAt,
    evidence.praiseBeforeReopenAt,
    evidence.negativeFeedbackBeforeReopenAt,
    evidence.closeBeforeReopenAt,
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
  if (evidence.hasUnresolvedFinancialOrSecurityEvidence) return 'UNRESOLVED';

  const positive = evidence.positiveFeedbackAt;
  const handoff = evidence.handoffAt;
  const closed = evidence.closedByHumanAt;
  const handoffResolved = evidence.handoffResolvedAt;
  const activeHandoff =
    handoff !== null && (handoffResolved === null || handoffResolved <= handoff);
  const positiveAnswer =
    positive !== null && lastAnswer !== null && lastAnswer.at < positive && !activeHandoff;
  const reopened = evidence.reopenedAt;
  const priorAnswer = evidence.lastAnswerBeforeReopen ?? lastAnswer;
  const previousCustomer = evidence.lastCustomerBeforeReopenAt;
  const previousHandoff =
    reopened !== null && handoff !== null && handoff < reopened ? handoff : null;
  const previousHandoffResolved =
    previousHandoff === null ||
    (reopened !== null &&
      handoffResolved !== null &&
      handoffResolved > previousHandoff &&
      handoffResolved < reopened);
  const earlierAnswer =
    priorAnswer !== null &&
    reopened !== null &&
    previousCustomer !== null &&
    previousCustomer < priorAnswer.at &&
    reopenedWithin(priorAnswer.at, reopened) &&
    (priorAnswer.by === 'HUMAN'
      ? previousHandoffResolved
      : previousHandoff === null && reopened - priorAnswer.at >= HOURS_24);
  const oldConfirmation = evidence.confirmationBeforeReopenAt ?? confirmation;
  const oldPraise = evidence.praiseBeforeReopenAt ?? positive;
  const oldClose = evidence.closeBeforeReopenAt ?? closed;
  const negative = evidence.negativeFeedbackAt;
  const oldNegative =
    evidence.negativeFeedbackBeforeReopenAt ??
    (reopened !== null && negative !== null && negative < reopened ? negative : null);
  const earlierConfirmation =
    oldConfirmation !== null &&
    priorAnswer !== null &&
    priorAnswer.at < oldConfirmation &&
    (oldNegative ?? -Infinity) < oldConfirmation &&
    previousHandoffResolved;
  const earlierPraise =
    oldPraise !== null &&
    priorAnswer !== null &&
    priorAnswer.at < oldPraise &&
    previousHandoffResolved;
  // A fresh customer message can itself be the verified reopen. Resolve that link before using
  // the latest customer timestamp to assess whether the currently open exchange is unanswered.
  if (
    (earlierConfirmation && reopenedWithin(oldConfirmation, reopened)) ||
    (earlierPraise && reopenedWithin(oldPraise, reopened)) ||
    (oldClose !== null && reopenedWithin(oldClose, reopened)) ||
    earlierAnswer
  )
    return 'REOPENED';

  if (negative !== null && !confirmedAnswer) return 'UNRESOLVED';

  const unanswered = lastAnswer === null || lastCustomerAt >= lastAnswer.at;
  if (activeHandoff) {
    return observedThrough - handoff >= HOURS_24 ||
      (unanswered && observedThrough - lastCustomerAt >= HOURS_24)
      ? 'UNRESOLVED'
      : 'UNCLASSIFIED';
  }

  if (confirmedAnswer && lastCustomerAt <= confirmation) {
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

  if (positiveAnswer && lastCustomerAt <= positive) return 'POSITIVE_FEEDBACK_ONLY';

  if (closed !== null && closed >= lastCustomerAt) return 'HUMAN_RESOLVED';

  if (unanswered)
    return observedThrough - lastCustomerAt >= HOURS_24 ? 'UNRESOLVED' : 'UNCLASSIFIED';
  if (lastAnswer.by === 'HUMAN') return 'HUMAN_RESOLVED';
  if (reopenedWithin(lastAnswer.at, reopened)) return 'UNCLASSIFIED';
  if (handoff === null && observedThrough - lastAnswer.at >= HOURS_72) return 'INFERRED_RESOLVED';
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
