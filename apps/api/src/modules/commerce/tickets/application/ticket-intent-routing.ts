import {
  type TICKET_RESOLUTION_SIGNALS,
  ticketStatusAfterMessage,
  type OpenFinancialEvidence,
  type TicketReplyIntent,
  type TicketStatus,
} from '@nexa/contracts';

type ResolutionSignal = (typeof TICKET_RESOLUTION_SIGNALS)[number];

type FinancialReview =
  | { readonly state: 'UNKNOWN' }
  | { readonly state: 'CLEAR' }
  | {
      readonly state: 'OPEN';
      readonly evidence: readonly [OpenFinancialEvidence, ...OpenFinancialEvidence[]];
      /** An independently actionable and assigned case verified by the caller. */
      readonly nextActionDueAt: Date | null;
    };

interface ReplyRouting {
  readonly next: TicketStatus | null;
  readonly suppressAlert: boolean;
  readonly signal: ResolutionSignal | null;
  readonly recordsDisagree: boolean;
}

/** Resolve routing only after the caller locks the owned ticket and verifies live evidence. */
export function routeTicketReply(input: {
  readonly enabled: boolean;
  readonly status: TicketStatus;
  readonly supportAnsweredLast: boolean;
  /** Customer turn intents after the most recent support answer, including this reply. */
  readonly intents: readonly TicketReplyIntent[];
  readonly financial: FinancialReview;
  readonly now: Date;
}): ReplyRouting {
  const { enabled, status, supportAnsweredLast, intents, financial, now } = input;
  const keepActionable: ReplyRouting = {
    next: ticketStatusAfterMessage(status, 'CUSTOMER'),
    suppressAlert: false,
    signal: null,
    recordsDisagree: false,
  };
  if (
    !enabled ||
    status === 'CLOSED' ||
    intents.length === 0 ||
    intents.some((intent) => intent === 'ACTIONABLE' || intent === 'UNCERTAIN')
  )
    return keepActionable;

  const confirmed = intents.at(-1) === 'CONFIRMED_RESOLUTION';
  if (financial.state !== 'CLEAR') {
    const independentlyActionable =
      financial.state === 'OPEN' &&
      !financial.evidence.includes('FINANCIAL_EVIDENCE_UNKNOWN') &&
      financial.nextActionDueAt !== null &&
      financial.nextActionDueAt > now;
    if (confirmed || !independentlyActionable)
      return { ...keepActionable, recordsDisagree: confirmed };
    return { ...keepActionable, next: status, suppressAlert: true };
  }

  if (status !== 'WAITING_FOR_CUSTOMER') {
    return confirmed ? keepActionable : { ...keepActionable, next: status, suppressAlert: true };
  }
  if (!supportAnsweredLast) return keepActionable;

  return {
    next: status,
    suppressAlert: true,
    signal: confirmed ? 'CUSTOMER_CONFIRMED' : 'POSITIVE_FEEDBACK',
    recordsDisagree: false,
  };
}

/** Courtesy and silence never qualify for the explicit resolution close path. */
export function ticketMayAutoClose(input: {
  readonly enabled: boolean;
  readonly status: TicketStatus;
  readonly nativeTicket: boolean;
  readonly keepOpen: boolean;
  readonly pendingHumanWork: boolean;
  readonly financial: FinancialReview;
  readonly signal: ResolutionSignal | null;
  readonly signalAt: Date | null;
  readonly latestCustomerMessageIsSignal: boolean;
  readonly cutoff: Date;
}): boolean {
  return (
    input.enabled &&
    input.nativeTicket &&
    input.status === 'WAITING_FOR_CUSTOMER' &&
    !input.keepOpen &&
    !input.pendingHumanWork &&
    input.financial.state === 'CLEAR' &&
    input.signal === 'CUSTOMER_CONFIRMED' &&
    input.signalAt !== null &&
    input.signalAt <= input.cutoff &&
    input.latestCustomerMessageIsSignal
  );
}
