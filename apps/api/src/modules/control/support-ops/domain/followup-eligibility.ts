import {
  BUSINESS_REPLY_WINDOW_MS,
  type IncidentFollowupExclusion,
  type SupportThreadChannel,
} from '@nexa/contracts';

/** One affected customer as the records stand now. */
export interface FollowupCandidate {
  readonly customerId: string;
  readonly channel: SupportThreadChannel;
  readonly threadId: string;
  readonly state: 'PENDING' | 'POSSIBLE' | 'WAITING' | 'RECOVERED' | 'HUMAN_OWNED';
  readonly source: 'REPLY' | 'OVERDUE_INTAKE' | 'OPERATOR' | 'REPORT';
  /** Of the message that carried the notice; null when nothing carried one. */
  readonly delivery: string | null;
  readonly blocked: boolean;
  readonly optedOut: boolean;
  readonly told: boolean;
  /** Outcomes of replies to the customer's own recovery questions, across all channels. */
  readonly recoveryDeliveries: readonly string[];
  readonly otherIncident: boolean;
  readonly serviceLive: boolean;
  readonly threadOpen: boolean;
  readonly human: boolean;
  readonly connected: boolean;
  /** An inbound message nobody has answered. */
  readonly unanswered: boolean;
  readonly lastInboundAt: Date | null;
  readonly newestInboundId: string | null;
}
export interface FollowupGate {
  readonly automation: { readonly BUSINESS: boolean; readonly TICKET: boolean };
  readonly now: Date;
}

const DELIVERED = new Set(['DELIVERED', 'SENT']);
export const wasInformed = (c: Pick<FollowupCandidate, 'source' | 'delivery'>) =>
  c.source === 'OPERATOR' || (c.delivery !== null && DELIVERED.has(c.delivery));

/**
 * A pending or unknown delivery holds follow-up without claiming success. Only a
 * definite failure of every attempt allows another notification to be approved.
 */
export function recoveryDelivery(
  states: readonly string[],
): 'SENT' | 'FAILED' | 'UNKNOWN' | 'PENDING' | null {
  if (!states.length) return null;
  if (states.some((s) => DELIVERED.has(s))) return 'SENT';
  if (states.some((s) => !['FAILED', 'DROPPED', 'SUPERSEDED', 'PENDING', 'SENDING'].includes(s)))
    return 'UNKNOWN';
  if (states.some((s) => s === 'PENDING' || s === 'SENDING')) return 'PENDING';
  return 'FAILED';
}

/** The first reason a customer is not told, or null. The same rule runs again at each send. */
export function exclusionOf(
  c: FollowupCandidate,
  gate: FollowupGate,
): IncidentFollowupExclusion | null {
  if (c.state === 'POSSIBLE' || !wasInformed(c)) return 'NOT_INFORMED';
  if (c.blocked) return 'BLOCKED';
  if (c.optedOut) return 'OPTED_OUT';
  if (c.state === 'RECOVERED') return 'RECOVERED';
  const recovery = recoveryDelivery(c.recoveryDeliveries);
  if (c.told || recovery === 'SENT') return 'ALREADY_TOLD';
  if (recovery === 'UNKNOWN' || recovery === 'PENDING') return 'CHANNEL_UNAVAILABLE';
  if (c.otherIncident) return 'OTHER_INCIDENT';
  if (!c.serviceLive) return 'SERVICE_CHANGED';
  if (!c.threadOpen) return 'THREAD_CLOSED';
  if (c.human) return 'HUMAN_OWNED';
  if (!c.connected) return 'CHANNEL_UNAVAILABLE';
  if (!gate.automation[c.channel]) return 'AUTOMATION_OFF';
  if (
    c.channel === 'BUSINESS' &&
    (c.lastInboundAt === null ||
      gate.now.getTime() - c.lastInboundAt.getTime() >= BUSINESS_REPLY_WINDOW_MS)
  )
    return 'WINDOW_CLOSED';
  if (c.unanswered) return 'NEW_MESSAGE';
  return null;
}

/** «حل شد» in the customer's own words. Anything less, and silence, is not recovery. */
export function customerOutcome(text: string): 'RECOVERED' | 'OPT_OUT' | null {
  const q = text
    .replace(/[\u200b-\u200f]/gu, ' ')
    .replace(/ي/gu, 'ی')
    .replace(/[.!،؛]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  if (q.length > 80 || /[؟?]/u.test(q)) return null;
  if (
    /^(?:لطفا |لطفاً )?(?:دیگه |دیگر )?(?:خبر ندید|خبر نده|خبر ندین|پیگیری نکنید|پیام پیگیری نده)$/u.test(
      q,
    )
  )
    return 'OPT_OUT';
  if (/نشد|نشده|نیست|ولی|اما|دوباره|هنوز|بعضی|گاهی|نمی/u.test(q)) return null;
  return /(?:^| )(?:حل شد|درست شد|وصل شد|وصل شدم|برطرف شد|اوکی شد|رفع شد|مشکلم حل شد)(?= |$)/u.test(
    q,
  )
    ? 'RECOVERED'
    : null;
}
