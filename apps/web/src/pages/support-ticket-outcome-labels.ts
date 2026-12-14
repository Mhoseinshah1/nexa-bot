import type { SupportTicketOutcomeClass } from '@nexa/contracts';
import type { WebKey } from '../i18n/web.fa';

export const TICKET_OUTCOME_LABELS: Readonly<Record<SupportTicketOutcomeClass, WebKey>> = {
  CONFIRMED_RESOLVED_AI: 'web.sa_ticket_outcomes_ai',
  CONFIRMED_RESOLVED_HUMAN: 'web.sa_ticket_outcomes_human_confirmed',
  POSITIVE_FEEDBACK_ONLY: 'web.sa_ticket_outcomes_feedback',
  INFERRED_RESOLVED: 'web.sa_ticket_outcomes_inferred',
  HUMAN_RESOLVED: 'web.sa_ticket_outcomes_human_closed',
  UNRESOLVED: 'web.sa_ticket_outcomes_unresolved',
  REOPENED: 'web.sa_ticket_outcomes_reopened',
  NOT_YET_MATURE: 'web.sa_ticket_outcomes_maturing',
  UNCLASSIFIED: 'web.sa_ticket_outcomes_unknown',
};
