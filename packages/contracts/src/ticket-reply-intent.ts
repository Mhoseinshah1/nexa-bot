import { foldCustomerText } from './customer-text.js';
import type { UserId } from './ids.js';
import type { TenantContext } from './tenant.js';
import type { TicketId } from './tickets.js';

export const TICKET_REPLY_LEXICON_VERSION = 2;

export const TICKET_REPLY_INTENTS = [
  'ACKNOWLEDGEMENT',
  'CONFIRMED_RESOLUTION',
  'ACTIONABLE',
  'UNCERTAIN',
] as const;
export type TicketReplyIntent = (typeof TICKET_REPLY_INTENTS)[number];

const positiveEmoji = new Set(Array.from('🙏❤💕💖💙💚🤍👍👌😍🥰😊🌹🌷💐✅🌸'));
const acknowledgementWords = new Set(
  'مرسی ممنون ممنونم متشکرم سپاس عالی عالیه محشر ایول قربونت mrc mersi merci merc mamnoon mamnoonam thanks eyval ghorboonet dametgarm'.split(
    ' ',
  ),
);
const acknowledgementPhrases = [
  'واقعا عالی بودید',
  'واقعا عالی بود',
  'واقعا عالیه',
  'عالی بودید',
  'عالی بود',
  'خیلی خوب',
  'دستتون درد نکنه',
  'ممنون ازتون',
  'خیلی لطف کردین',
  'خدا قوت',
  'اوکیه دمت گرم',
  'دمتون گرم',
  'دمت گرم',
  'خدا خیرتون بده',
  'لطف کردید',
  'thank you',
];
// Generic arrival words need conversation evidence. Recognize an explicit subject here.
const outcomes = [
  'حل شد',
  'الان درست شد',
  'درست شد',
  'وصل شد',
  'سرویس رسید',
  'فعال شد',
  'کار کرد',
  'اوکی شد',
  'hal shod',
  'dorost shod',
  'vasl shod',
  'fixed',
  'solved',
  'works now',
];
const actionableWords =
  /(?:^| )(?:ولی|اما|سوال|چرا|چطور|چگونه|چیکار|کی|کجا|چی|نمیشه|نشد|نرسید|پولم|پول|پرداخت|خرید|تمدید|قطع|vali|but|how|why|what|when|nemikone|refund)(?= |$)/u;
const graphemes = new Intl.Segmenter();

function removePhrases(words: string, phrases: readonly string[]): string {
  let remaining = ` ${words} `;
  for (const phrase of phrases) {
    remaining = remaining.replaceAll(` ${phrase} `, ' ');
  }
  return remaining.trim();
}

/** An intent verdict describes text only. Resolution and queue transitions need separate evidence. */
export function classifyTicketReply(input: {
  readonly text: string | null;
  readonly hasAttachment: boolean;
}): { readonly intent: TicketReplyIntent; readonly lexiconVersion: number } {
  return { intent: replyIntent(input), lexiconVersion: TICKET_REPLY_LEXICON_VERSION };
}

function replyIntent(input: {
  readonly text: string | null;
  readonly hasAttachment: boolean;
}): TicketReplyIntent {
  if (input.hasAttachment) return 'ACTIONABLE';
  const text = input.text?.trim();
  if (!text || text.length > 512) return 'UNCERTAIN';
  if (/[?؟❓❔]/u.test(text)) return 'ACTIONABLE';

  let positiveCount = 0;
  let words = '';
  for (const { segment } of graphemes.segment(text)) {
    if (positiveEmoji.has(segment.replace(/\uFE0E|\uFE0F|\p{Emoji_Modifier}/gu, ''))) {
      positiveCount++;
      words += ' ';
    } else {
      words += segment;
    }
  }

  words = foldCustomerText(words)
    .replace(/([\p{L}])\1{2,}/gu, '$1')
    .replace(/[,.،!]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  if (actionableWords.test(words)) return 'ACTIONABLE';
  if (/!{2}|…|\.{2}|[\u200D]/u.test(text)) return 'UNCERTAIN';
  const tokenCount = (words ? words.split(' ').length : 0) + positiveCount;
  if (tokenCount === 0 || tokenCount > 12) return 'UNCERTAIN';

  const withoutOutcomes = removePhrases(words, outcomes);
  const courtesy = removePhrases(withoutOutcomes, acknowledgementPhrases);
  if (courtesy && !courtesy.split(' ').every((word) => acknowledgementWords.has(word))) {
    return 'UNCERTAIN';
  }
  return withoutOutcomes === words ? 'ACKNOWLEDGEMENT' : 'CONFIRMED_RESOLUTION';
}

export type OpenFinancialEvidence =
  | 'PAYMENT_UNDER_REVIEW'
  | 'PAID_SIGNAL_PENDING'
  | 'PROVISION_PENDING'
  | 'SERVICE_UNRECONCILED'
  | 'REFUND_OPEN'
  | 'ACTIVE_DISPUTE'
  | 'FINANCIAL_EVIDENCE_UNKNOWN';

export interface TicketFinancialEvidenceSnapshot {
  readonly paymentUnderReview: boolean;
  readonly paidSignalPending: boolean;
  readonly paidOrderWithoutService: boolean;
  readonly provisioningPending: boolean;
  readonly unreconciledService: boolean;
  readonly openRefund: boolean;
  /** Includes unresolved issues recorded in the thread, even without a commerce dispute row. */
  readonly activeDispute: boolean;
  /** Set when a financial issue exists but its linkage or evidence cannot be verified. */
  readonly evidenceUnknown: boolean;
}

export interface TicketFinancialEvidenceReader {
  /** Read live evidence for the authenticated subject within this tenant and ticket. */
  read(
    scope: TenantContext,
    subject: { readonly customerId: UserId; readonly ticketId: TicketId },
  ): Promise<TicketFinancialEvidenceSnapshot>;
}

export function openFinancialEvidence(
  snapshot: TicketFinancialEvidenceSnapshot,
): readonly OpenFinancialEvidence[] {
  const evidence: OpenFinancialEvidence[] = [];
  if (snapshot.paymentUnderReview) evidence.push('PAYMENT_UNDER_REVIEW');
  if (snapshot.paidSignalPending) evidence.push('PAID_SIGNAL_PENDING');
  if (snapshot.paidOrderWithoutService || snapshot.provisioningPending) {
    evidence.push('PROVISION_PENDING');
  }
  if (snapshot.unreconciledService) evidence.push('SERVICE_UNRECONCILED');
  if (snapshot.openRefund) evidence.push('REFUND_OPEN');
  if (snapshot.activeDispute) evidence.push('ACTIVE_DISPUTE');
  if (snapshot.evidenceUnknown) evidence.push('FINANCIAL_EVIDENCE_UNKNOWN');
  return evidence;
}
