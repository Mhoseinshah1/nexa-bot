import { describe, expect, it } from 'vitest';
import {
  classifyTicketReply,
  openFinancialEvidence,
  TICKET_REPLY_LEXICON_VERSION,
  type TicketFinancialEvidenceSnapshot,
} from '@nexa/contracts';

const clear: TicketFinancialEvidenceSnapshot = {
  paymentUnderReview: false,
  paidSignalPending: false,
  paidOrderWithoutService: false,
  provisioningPending: false,
  unreconciledService: false,
  openRefund: false,
  activeDispute: false,
  evidenceUnknown: false,
};

describe('ticket reply intent', () => {
  it.each([
    'واقعاً عالی بود 💕',
    'مَـرررسی',
    'مرسي',
    'دمتون گرم',
    'mrc',
    '🙏🏽',
    '❤️❤️❤️',
    'دستتون درد نکنه',
    'ممنون ازتون',
    'خیلی لطف کردین',
    'خدا قوت',
    'اوکیه دمت گرم',
  ])('classifies courtesy %s as feedback only', (text) => {
    expect(classifyTicketReply({ text, hasAttachment: false })).toEqual({
      intent: 'ACKNOWLEDGEMENT',
      lexiconVersion: TICKET_REPLY_LEXICON_VERSION,
    });
  });

  it.each([
    'حل شد ممنون',
    'سرویس رسید',
    'وصل شد',
    'dorost shod mersi',
    'works now',
    'الان درست شد',
  ])('recognizes an explicit outcome in %s', (text) => {
    expect(classifyTicketReply({ text, hasAttachment: false }).intent).toBe('CONFIRMED_RESOLUTION');
  });

  it.each([
    'مرسی ولی هنوز وصل نمیشه',
    'مرسی بازم قطع میشه',
    'mamnoon vali link kar nemikone',
    'باز قطع شد',
    'ممنون، برای آیفون چیکار کنم؟',
    'یه سوال دیگه دارم',
    'پولم چی شد',
    '❓',
    'حل شد اما تمدید',
  ])('keeps new work visible in %s', (text) => {
    expect(classifyTicketReply({ text, hasAttachment: false }).intent).toBe('ACTIONABLE');
  });

  it.each([
    null,
    ' ',
    'واقعاً بود',
    'رسید',
    'رسید ممنون',
    'اومد',
    'resid',
    'oomad mersi',
    'عالیه واقعاً 😂 دو روزه منتظرم',
    'مرسی از این همه سرعت!!!',
    'mersi vaghean 🙄',
    'عالی!!! دو روزه',
    '😡',
    '👎',
    '🙏\u200D❤️',
    '❤'.repeat(13),
    'مرسی هنوز',
    'حل شد 👎',
  ])('leaves %s uncertain', (text) => {
    expect(classifyTicketReply({ text, hasAttachment: false }).intent).toBe('UNCERTAIN');
  });

  it('treats a courtesy caption on an attachment as actionable', () => {
    expect(classifyTicketReply({ text: 'مرسی', hasAttachment: true }).intent).toBe('ACTIONABLE');
  });
});

describe('open ticket financial evidence', () => {
  it.each([
    ['paymentUnderReview', 'PAYMENT_UNDER_REVIEW'],
    ['paidSignalPending', 'PAID_SIGNAL_PENDING'],
    ['paidOrderWithoutService', 'PROVISION_PENDING'],
    ['provisioningPending', 'PROVISION_PENDING'],
    ['unreconciledService', 'SERVICE_UNRECONCILED'],
    ['openRefund', 'REFUND_OPEN'],
    ['activeDispute', 'ACTIVE_DISPUTE'],
    ['evidenceUnknown', 'FINANCIAL_EVIDENCE_UNKNOWN'],
  ] as const)('reports %s independently of category and reply', (key, kind) => {
    expect(openFinancialEvidence({ ...clear, [key]: true })).toEqual([kind]);
  });

  it('reports all concurrent blockers and deduplicates provisioning evidence', () => {
    expect(openFinancialEvidence(clear)).toEqual([]);
    expect(
      openFinancialEvidence({
        ...clear,
        paidOrderWithoutService: true,
        provisioningPending: true,
        openRefund: true,
        activeDispute: true,
      }),
    ).toEqual(['PROVISION_PENDING', 'REFUND_OPEN', 'ACTIVE_DISPUTE']);
  });
});
