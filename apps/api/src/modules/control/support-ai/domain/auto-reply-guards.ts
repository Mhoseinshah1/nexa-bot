import {
  BUSINESS_MESSAGE_TEXT_MAX,
  foldCustomerText,
  SUPPORT_AI_ACCOUNT_REVIEW_TOPICS,
  SUPPORT_AI_GENERAL_TOPICS,
  SUPPORT_AI_HANDOFF_TOPICS,
  supportAiTopicNeedsAccount,
  SUPPORT_AI_INBOUND_FLOOD,
  SUPPORT_AI_NO_PROGRESS_LIMIT,
  SUPPORT_AI_REPEAT_SIMILARITY,
  type BusinessHandoffReason,
  type BusinessMessageKind,
  type BusinessMessageOrigin,
  type SupportAiAutoGuard,
  type SupportAiAutoOutcome,
  type SupportAiConfidence,
  type SupportAiConfigInput,
  type SupportAiDecision,
} from '@nexa/contracts';
import { normalizeTitle, trigramSimilarity } from '../../support-knowledge/domain/dedupe.js';
import { adviceKey } from './advice-key.js';
import { paymentReferencesFrom } from './actions.js';
import type { SupportTranscriptAuthor } from './transcript.js';

/**
 * TB7 — the deterministic guards between a model's decision and an automatic reply (program
 * §26). Pure: no clock, no database, no provider. The model proposes; THIS decides, and every
 * guard must pass for anything to be sent.
 *
 * Fail closed, always: a guard that fails hands the conversation to a person, including the
 * one that merely means "this topic is not on the allowlist" — an empty allowlist therefore
 * means no automatic reply is ever sent.
 */

export type AutoVerdict =
  | { readonly pass: true }
  | {
      readonly pass: false;
      readonly guard: SupportAiAutoGuard | null;
      readonly outcome: SupportAiAutoOutcome;
      readonly reason: BusinessHandoffReason;
      /**
       * Phase 4 PR-1: an unlinked customer asked an account topic — send the bot's start link
       * (`sent_link`) instead of handing off. `reason` is what a failed send hands off with.
       */
      readonly sendLink?: true;
    };

const PASS: AutoVerdict = { pass: true };

function fail(guard: SupportAiAutoGuard, reason: BusinessHandoffReason): AutoVerdict {
  return { pass: false, guard, outcome: `guard_${guard}`, reason };
}

/** The facts the guards read from the TB3 payload (`supportContextFlagsSchema`). */
export interface AutoContextFlags {
  readonly identityLinked: boolean;
  readonly customerBlocked: boolean;
  readonly hasUnderReviewPayment: boolean;
  readonly hasUnreconciledService: boolean;
  /**
   * Phase 4 PR-1: a service the decision CITES is unreconciled. When the decision cites a
   * service, this decides; when it cites none, `hasUnreconciledService` (a recent one) does.
   */
  readonly unreconciledCited?: boolean;
}

/**
 * Phase 4 PR-1 — the account-review guard, scoped: only the topics about the customer's own
 * service (`SUPPORT_AI_ACCOUNT_REVIEW_TOPICS`); a payment under review in the window
 * (`SUPPORT_AI_UNDER_REVIEW_WINDOW_DAYS`, applied by the reader); an unreconciled service that
 * is the one the reply cites, or — citing none — a recent one.
 */
export function accountUnderReview(
  topic: string,
  factRefs: readonly string[],
  flags: AutoContextFlags,
): boolean {
  if (!(SUPPORT_AI_ACCOUNT_REVIEW_TOPICS as readonly string[]).includes(topic)) return false;
  if (flags.hasUnderReviewPayment) return true;
  const citesService = factRefs.some((ref) => ref.startsWith('S'));
  return citesService ? flags.unreconciledCited === true : flags.hasUnreconciledService;
}

/**
 * Before the provider is called (no cost is spent on a reply that could never be sent):
 * the trigger is a customer's own readable text, the customer is not blocked, and the loop
 * guard has room.
 */
export function autoPreflight(input: {
  /** The trigger message as stored now; null when it is gone. */
  readonly trigger: {
    readonly origin: BusinessMessageOrigin;
    readonly kind: BusinessMessageKind;
    readonly text: string | null;
    readonly deleted: boolean;
  } | null;
  readonly customerBlocked: boolean;
  /**
   * Roadmap A1 — AUTO replies in this session (`sessionReplyCount`): at the current epoch,
   * since the conversation's last six-hour silence, GREETING replies not counted.
   */
  readonly sessionReplies: number;
  /** AUTO replies in the window, whatever the epoch and the topic. */
  readonly autoInWindow: number;
  /** The tenant's `sessionReplyBudget`. */
  readonly sessionReplyBudget: number;
  /** The tenant's `maxAutoRepliesPerHour`. */
  readonly maxPerWindow: number;
  /**
   * Phase 4 PR-3: with the tools on, a voice message, sticker or non-image file (`OTHER`) is
   * not a reason to hand off — it is answered with ONE templated request to type, so the
   * content check passes it and the blocked-customer and loop checks still apply.
   */
  readonly otherIsAnswerable?: boolean;
}): AutoVerdict {
  const trigger = input.trigger;
  // Only a customer's own message is ever answered — never our echo, an away message or a
  // human's message (the trigger is recorded INBOUND or it is not a trigger at all). It is
  // readable text, or a photo (TB6): whether the photo can actually be SEEN is decided after
  // it is fetched, and an unseen one hands off too. Anything else (a file, a sticker) cannot
  // be read at all.
  const readable =
    trigger !== null &&
    !trigger.deleted &&
    ((trigger.kind === 'TEXT' && trigger.text !== null && trigger.text.trim() !== '') ||
      trigger.kind === 'PHOTO' ||
      (trigger.kind === 'OTHER' && input.otherIsAnswerable === true));
  if (trigger === null || trigger.origin !== 'INBOUND' || !readable) {
    return fail('content', 'UNSUPPORTED_CONTENT');
  }
  if (input.customerBlocked) return fail('customer_blocked', 'CUSTOMER_BLOCKED');
  if (input.sessionReplies >= input.sessionReplyBudget) return fail('consecutive', 'LOOP_GUARD');
  if (input.autoInWindow >= input.maxPerWindow) return fail('window', 'LOOP_GUARD');
  return PASS;
}

/** Zero-width and invisible format marks (U+200B–U+200F, ZWNJ among them; U+2060; U+FEFF). */
const INVISIBLE_MARKS = /[\u200B-\u200F\u2060\uFEFF]/gu;

const CONFIDENCE_RANK: Readonly<Record<SupportAiConfidence, number>> = {
  LOW: 0,
  MEDIUM: 1,
  HIGH: 2,
};

/**
 * TB6 × TB7 — the image rule, after the images were fetched: a customer image the reply would
 * be about (the trigger, or the customer's latest message) that no model could SEE hands off.
 * A model that cannot see it would answer the caption, or nothing, as though it had looked.
 */
export function autoImageGuard(input: {
  /** The message ids of the images that must be seen: the trigger's and the latest inbound. */
  readonly required: readonly string[];
  /** The images actually loaded (sniffed, bounded) for this request. */
  readonly loaded: ReadonlySet<string>;
}): AutoVerdict {
  if (input.required.some((id) => !input.loaded.has(id))) {
    return fail('content', 'UNSUPPORTED_CONTENT');
  }
  return PASS;
}

/**
 * After the decision: every guard must pass for a lane row to be enqueued.
 *
 * Two decisions may be sent (hotfix 2026-10-06): `REPLY`, and `ASK_CLARIFYING_QUESTION`, whose
 * question is `replyText`. Both pass EVERY guard below — the allowlist, identity, account
 * review, confidence, bounds (an empty question is never sent) and grounding — and a question
 * passes one more: the clarifying streak is below the tenant's limit. `NO_ACTION` is never a
 * customer message; `HANDOFF` and `CREATE_OR_LINK_TICKET` are the model asking for a person.
 */
export function autoDecisionGuards(input: {
  readonly decision: SupportAiDecision;
  readonly config: Pick<
    SupportAiConfigInput,
    'autoTopics' | 'autoMinConfidence' | 'maxOutputChars' | 'maxConsecutiveClarifyingQuestions'
  >;
  readonly flags: AutoContextFlags;
  /** The FACT aliases (`S…`, `O…`, `P…`) the NEXA payload actually contained. */
  readonly knownAliases: ReadonlySet<string>;
  /** The KNOWLEDGE aliases (`K…`) the NEXA payload actually contained. */
  readonly knownKnowledgeAliases: ReadonlySet<string>;
  /**
   * Automatic clarifying questions sent in a row at the job's epoch, since the last automatic
   * REPLY (`clarifyingStreakOf`). Read by NEXA from the rows, never from the model.
   */
  readonly clarifyingStreak: number;
  /**
   * Phase 4 PR-1: automatic `OTHER` clarifying questions sent in a row at the job's epoch
   * (`otherStreakOf`). 0 lets one through; anything more hands off.
   */
  readonly otherStreak?: number;
  /**
   * Phase 4 PR-3: the read-only tools are on (`support.ai.actions_enabled`). Two hard topics
   * then have a read-only answer (`readOnlyToolAnswer`): a payment-status question answered by
   * the payment_status tool from the customer's own rows, and a wallet top-up how-to answered
   * with the bot's top-up button. Off: both hand off as before.
   */
  readonly actionsEnabled?: boolean;
  /** The server supplies the scoped payment text separately after these decision guards. */
  readonly serverRenderedPayment?: boolean;
}): AutoVerdict {
  const { decision, config, flags } = input;
  // The model itself asked for a person: never second-guessed into a reply.
  if (decision.decision === 'HANDOFF' || decision.decision === 'CREATE_OR_LINK_TICKET') {
    return { pass: false, guard: null, outcome: 'handoff_ai_requested', reason: 'AI_REQUESTED' };
  }
  if (decision.topic === 'HUMAN_REQUESTED') return fail('human_requested', 'HUMAN_REQUESTED');
  // Phase 4 PR-1: an unclear question (`OTHER`) gets ONE clarifying question; the second OTHER
  // in a row hands off (soft — businessHandoffKindOf reads the topic).
  const otherQuestion =
    decision.topic === 'OTHER' &&
    decision.decision === 'ASK_CLARIFYING_QUESTION' &&
    (input.otherStreak ?? 0) === 0;
  const readOnly = input.actionsEnabled === true && readOnlyToolAnswer(decision, flags);
  if (
    !otherQuestion &&
    !readOnly &&
    (SUPPORT_AI_HANDOFF_TOPICS as readonly string[]).includes(decision.topic)
  ) {
    return fail('handoff_topic', 'HANDOFF_TOPIC');
  }
  if (decision.decision !== 'REPLY' && decision.decision !== 'ASK_CLARIFYING_QUESTION') {
    return fail('decision', 'DECISION_NOT_REPLY');
  }
  // A read-only tool answer is allowed where the owner allowed payment how-to answers.
  const allowlisted = readOnly
    ? (config.autoTopics as readonly string[]).includes('PAYMENT_HOWTO')
    : (config.autoTopics as readonly string[]).includes(decision.topic);
  if (!otherQuestion && !allowlisted) {
    return fail('topic_allowlist', 'TOPIC_NOT_ALLOWED');
  }
  // Phase 4 PR-1: an unlinked customer's account question is answered with the bot's start link
  // (the service enqueues `bot.support.ai_link_account`), never with the model's words.
  if (!flags.identityLinked && supportAiTopicNeedsAccount(decision.topic)) {
    return {
      pass: false,
      guard: 'identity',
      outcome: 'sent_link',
      reason: 'IDENTITY_UNVERIFIED',
      sendLink: true,
    };
  }
  if (accountUnderReview(decision.topic, decision.factRefs, flags)) {
    return fail('account_review', 'ACCOUNT_UNDER_REVIEW');
  }
  if (CONFIDENCE_RANK[decision.confidence] < CONFIDENCE_RANK[config.autoMinConfidence]) {
    return fail('confidence', 'LOW_CONFIDENCE');
  }
  const reply = decision.replyText.trim();
  const localPayment =
    input.serverRenderedPayment === true && readOnly && decision.topic === 'PAYMENT_STATUS';
  // N7 (review of PR #228): a text of nothing but zero-width or invisible marks is empty too —
  // for a reply and a question alike. Judged here only; the trimmed original is what is sent.
  if (
    !localPayment &&
    (reply.replace(INVISIBLE_MARKS, '').trim() === '' ||
      reply.length > config.maxOutputChars ||
      reply.length > BUSINESS_MESSAGE_TEXT_MAX)
  ) {
    return fail('reply_bounds', 'REPLY_OUT_OF_BOUNDS');
  }
  // A fact the payload did not contain is not evidence of anything (support-ai.ts), and neither
  // is a knowledge entry it did not carry: a citation of either is fake grounding.
  if (
    decision.factRefs.some((ref) => !input.knownAliases.has(ref)) ||
    decision.knowledgeRefs.some((ref) => !input.knownKnowledgeAliases.has(ref))
  ) {
    return fail('grounding', 'INSUFFICIENT_GROUNDING');
  }
  if (
    decision.decision === 'ASK_CLARIFYING_QUESTION' &&
    input.clarifyingStreak >= config.maxConsecutiveClarifyingQuestions
  ) {
    return fail('clarifying_limit', 'CLARIFYING_LIMIT');
  }
  return PASS;
}

/**
 * Phase 4 PR-3 (review of PR #369) — the two hard topics a read-only tool answers, with the
 * tools on: `PAYMENT_STATUS` with the `PAYMENT_STATUS` action, for a linked customer (NEXA
 * appends the states of their own latest payments, «در حال بررسی» for one under review, no
 * promise), and `WALLET` with the `WALLET_TOPUP` action (a top-up how-to: the bot's top-up
 * button). A REPLY only. A wallet balance question, a dispute — the money guard hands disputes
 * off before any model — or any other action still hands off.
 */
export function readOnlyToolAnswer(
  decision: SupportAiDecision,
  flags: Pick<AutoContextFlags, 'identityLinked'>,
): boolean {
  if (decision.decision !== 'REPLY') return false;
  const kind = decision.action?.kind;
  if (decision.topic === 'PAYMENT_STATUS') return kind === 'PAYMENT_STATUS' && flags.identityLinked;
  if (decision.topic === 'WALLET') return kind === 'WALLET_TOPUP';
  return false;
}

/**
 * Phase 4 PR-1 — the OTHER streak: walking back from the newest automatic reply of the epoch,
 * how many in a row were clarifying questions on `OTHER`. Any other reply ends it.
 */
export function otherStreakOf(
  newestFirst: readonly { readonly decision: string | null; readonly topic?: string | null }[],
): number {
  let streak = 0;
  for (const row of newestFirst) {
    if (row.topic === 'OTHER' && row.decision === 'ASK_CLARIFYING_QUESTION') streak += 1;
    else break;
  }
  return streak;
}

/**
 * The clarifying streak: walking back from the newest, the automatic replies that count (see
 * the repository), how many are `ASK_CLARIFYING_QUESTION` before the first real `REPLY`. A
 * REPLY ends the streak; a customer message does not (the point is a question, an answer, a
 * question). Roadmap A2: a REPLY whose topic is `GREETING` is not a real answer — a «سلام» in
 * the middle of the questions neither counts nor resets, so it cannot launder a streak.
 */
export function clarifyingStreakOf(
  newestFirst: readonly { readonly decision: string | null; readonly topic?: string | null }[],
): number {
  let streak = 0;
  for (const row of newestFirst) {
    if (row.decision === 'ASK_CLARIFYING_QUESTION') streak += 1;
    else if (row.decision === 'REPLY' && row.topic !== 'GREETING') break;
  }
  return streak;
}

/**
 * D9, narrowed by Phase 4 PR-1 — the money guard: a deterministic look at what the CUSTOMER
 * wrote, before any provider is asked. It hands off (hard, `HANDOFF_TOPIC` with no topic) ONLY
 * for money that went wrong: a refund or money back, a dispute, a chargeback or fraud claim, money
 * deducted, or «I paid» — a first-person payment in the past tense, with or without «…but nothing
 * came». Asking a price («چند تومنه»), how to pay, how to top up the wallet or which methods exist
 * goes through: the model answers it from facts and knowledge, and a model that labels it a hard
 * topic still hands off by the topic guard.
 *
 * Folded first (`foldCustomerText`): Arabic ي/ك to Persian, a ZWNJ to a space, marks dropped,
 * lower case, so «پول‌مو», «پولمو», «پس‌بدید» and «پس بدید» are one form.
 */
/**
 * Phase 4 PR-3 — a DISPUTE: refund / money back, a complaint, chargeback or fraud, a wallet that
 * emptied. Always a straight hard handoff: nothing for the AI to check.
 */
const MONEY_DISPUTE_ONLY_TERMS: readonly RegExp[] = [
  // Money coming back: refund in every common spelling, «عودت», «استرداد», «برگشت وجه/پول».
  /(?<!\p{L})(?:ری?فا?ند|ریفاند|عودت|استرداد|باز\s*پرداخت)/u,
  /(?<!\p{L})(?:باز|بر)گشت\s*(?:وجه|هزینه|پول)/u,
  /(?<!\p{L})(?:پول|وجه|هزینه|مبلغ)\S{0,4}\s*(?:رو|را|و)?\s*(?:پس|برگرد|بر\s*گرد)/u,
  /(?<!\p{L})پس\S{0,3}\s*(?:بده|بدید|بدهید|بدین|بدن|بگیرم|بگیرید|میخوام|میدید|میدین)(?!\p{L})/u,
  // A dispute, a chargeback, fraud.
  /(?<!\p{L})(?:کلاهبردار|کلاه\s*برداری|شکایت|اعتراض\s*به\s*(?:پرداخت|تراکنش|مبلغ))/u,
  // «کیف پولم خالی شد» — the wallet emptied without the customer's doing.
  /(?<!\p{L})کیف\s*پول\S{0,3}\s*خالی\s*(?:شد|شده)(?!\p{L})/u,
  // English and Finglish.
  /\b(?:refund\w*|reimburs\w*|money\s*back|charge\s*back|chargeback|dispute\w*|scam\w*|fraud\w*|re\s+fund\w*)\b/u,
  /\b(?:pool|pul)\w*\s*(?:ro\s*)?(?:pas|bargard\w*|bedid|bedin)\b/u,
  /\b(?:kolah\s*bardari|kolahbardar\w*|shekayat)\b/u,
];

/**
 * Phase 4 PR-3 — «paid but not received»: money deducted, «I paid», «bought … but nothing came».
 * Still a hard handoff, but check-before-handoff reads the customer's payments first.
 */
const PAID_NOT_RECEIVED_TERMS: readonly RegExp[] = [
  // Money taken: «کسر شد», «برداشت شد», and «پول / از حسابم / کارتم … کم شد» — never «حجمم
  // کم شد» (traffic), which is a service question.
  /(?<!\p{L})(?:کسر|برداشت)\s*(?:شد|شده|کرد|کردن|کردید|کردین)(?!\p{L})/u,
  /(?<!\p{L})(?:پول|حساب|کارت|موجودی|مبلغ|وجه|تومن|تومان|ریال)\S{0,4}(?:\s+\S+){0,2}\s+کم\s*(?:شد|شده|کرد|کردن|کردید|کردین)(?!\p{L})/u,
  // «bought / ordered / paid … but … did not arrive».
  /(?<!\p{L})(?:خرید|خریدم|سفارش|پرداخت|واریز)\S{0,3}.{0,40}(?:ولی|اما|هنوز).{0,40}(?:نیومد|نیامد|نرسید|نشد|ندادید|نفرستادید|نگرفتم|دریافت\s*نکردم|خبری\s*نیست)/u,
  // «I paid / deposited / transferred / topped up», past tense, first person — with or without
  // «…but it did not arrive». The future («پرداخت کنم») and the question («چطور پرداخت کنم») do
  // not match: they are how-to questions.
  /(?<!\p{L})(?:پرداخت|واریز|کارت\s*به\s*کارت|شارژ|تراکنش)\S{0,3}\s*(?:رو|را|و)?\s*(?:کردم|کردیم|کرده\s*ام|کردم\S*|زدم|انجام\s*دادم)(?!\p{L})/u,
  /(?<!\p{L})پول\S{0,3}\s*(?:رو|را|و)?\s*(?:دادم|ریختم|زدم|واریز\s*کردم|فرستادم)(?!\p{L})/u,
  /(?<!\p{L})(?:پرداختم|واریزی\s*من|فیش\s*واریز|رسید\s*پرداخت)/u,
  /\b(?:i|we)\s+(?:have\s+|already\s+)?(?:paid|payed|transferred|deposited|topped\s+up|sent\s+(?:the\s+)?money)\b/u,
  /\b(?:paid|payed|charged|deducted)\b.{0,40}\b(?:but|not|no|never|didn'?t|haven'?t|still)\b/u,
  /\b(?:money|amount)\s+(?:was\s+)?(?:taken|deducted|gone|charged)\b/u,
  /\b(?:pardakht|variz|kart\s*be\s*kart|sharj)\s*(?:ro\s*)?(?:kardam|kardim|zadam)\b/u,
  /\b(?:pool|pul)\w*\s*(?:ro\s*)?(?:dadam|rikhtam|variz\s*kardam|ferestadam)\b/u,
  /\b(?:kasr|bardasht)\s*(?:shod|shode|kard|kardan)\b/u,
  /\b(?:pool|pul|hesab|kart|mojoodi|mojudi)\w*(?:\s+\w+){0,2}\s+kam\s*(?:shod|shode|kard|kardan)\b/u,
  /\b(?:kharid\w*|sefaresh|pardakht|variz)\b.{0,40}\b(?:vali|ama|hanooz|hanuz)\b.{0,40}\b(?:nayomad|nayumad|naresid|nashod|nadadid|nafrestadid|nagereftam)\b/u,
  /\b(?:pardakhtam)\b/u,
];

// Suppress only the explicit data-unit object, never a generic deduction
// or a second monetary clause. Disputes and mixed payments still win.
function moneyText(text: string): string {
  const folded = foldCustomerText(text);
  if (
    /(?:پول|بانک|حساب|کارت|پرداخت|مبلغ|وجه|موجودی|تومن|تومان|ریال|کیف پول|واریز|تراکنش|price|paid|money)/u.test(
      folded,
    )
  )
    return folded;
  return folded.replace(
    /(?<!\p{L})(?:حجم|ترافیک|گیگ(?:ابایت)?|مگابایت)(?:م|ت|ش|مون|تون)?(?:\s+(?:مصرفی|بسته|سرویسم|سرویس|من|را|رو|از)){0,3}\s+کسر(?=\s*(?:شد|کرد))/gu,
    ' ',
  );
}

const MONEY_DISPUTE_TERMS: readonly RegExp[] = [
  ...MONEY_DISPUTE_ONLY_TERMS,
  ...PAID_NOT_RECEIVED_TERMS,
];

export { foldCustomerText } from '@nexa/contracts';

/**
 * Whether a customer's text is about money that went wrong (Phase 4 PR-1: refund, dispute,
 * chargeback, deduction, «I paid»). A price or how-to-pay question is not.
 */
export function mentionsMoneyTopic(text: string | null): boolean {
  if (text === null) return false;
  const folded = moneyText(text);
  return MONEY_DISPUTE_TERMS.some((term) => term.test(folded));
}

/**
 * Before the provider call: the customer texts the money guard reads
 * (`moneyGuardWindow`). A dispute in any of them hands off, hard.
 */
/**
 * Phase 4 PR-3 — which money matter the customer's texts are: `DISPUTE` (refund, complaint,
 * chargeback, fraud — any one line decides), `PAID_NOT_RECEIVED` (deducted, «I paid», «bought but
 * nothing came») or `NONE`. Both hand off, hard; only a «paid but not received» is checked first.
 */
export type MoneyMatter = 'NONE' | 'DISPUTE' | 'PAID_NOT_RECEIVED';
export function moneyMatterOf(customerTexts: readonly (string | null)[]): MoneyMatter {
  const folded = customerTexts.flatMap((text) => (text === null ? [] : [moneyText(text)]));
  if (folded.some((text) => MONEY_DISPUTE_ONLY_TERMS.some((term) => term.test(text)))) {
    return 'DISPUTE';
  }
  return folded.some((text) => PAID_NOT_RECEIVED_TERMS.some((term) => term.test(text)))
    ? 'PAID_NOT_RECEIVED'
    : 'NONE';
}

const HUMAN_REQUEST_TERMS: readonly RegExp[] = [
  /(?<!\p{L})(?:می ?خوام|می ?خواهم|می ?شه|لطفا)\s+با\s+(?:پشتیبان(?: انسانی| واقعی)?|اپراتور|کارشناس|ادمین|یک ادم)\s+(?:حرف\s+بزن(?:م|ید)|صحبت\s+کن(?:م|ید))(?!\p{L})/gu,
  /(?<!\p{L})به\s+(?:پشتیبان(?: انسانی| واقعی)?|اپراتور|کارشناس|ادمین|یک ادم)\s+وصل(?:م)?\s*کن(?:ید|ین)?(?!\p{L})/gu,
  /(?<!\p{L})(?:منو\s+|من را\s+)?وصل(?:م)?\s*کن(?:ید|ین)?\s+به\s+(?:پشتیبان(?: انسانی| واقعی)?|اپراتور|کارشناس|ادمین)(?!\p{L})/gu,
  /(?<!\p{L})(?:پشتیبان(?: انسانی| واقعی)?|ادم واقعی|انسان واقعی|اپراتور|کارشناس|ادمین)\s+می ?(?:خوام|خواهم)(?!\p{L})/gu,
  /(?<!\p{L})با\s+(?:پشتیبان(?: انسانی| واقعی)?|اپراتور|کارشناس|همکارتون|همکار شما|ادمین)\s+(?:حرف\s+بزنم|صحبت\s+کنم)(?!\p{L})/gu,
  /^\s*گفت ?و ?گو با پشتیبان\s*$/gu,
  /\b(?:poshtiban|admin|operator)\s+mi\s*kha(?:m|ham)\b/gu,
  /\bye\s+adam\s+vaghei\s+mi\s*kham\b/gu,
  /\b(?:let me|i want to|can i|please)\s+(?:speak|talk)\s+(?:to|with)\s+(?:an?\s+)?(?:real\s+person|human(?:\s+agent)?|operator|support\s+agent)\b/gu,
  /\bi\s+(?:want|need)\s+(?:an?\s+)?(?:real\s+person|human(?:\s+agent)?|operator|support\s+agent)\b/gu,
  /(?:^\s*|\b(?:please|can you|could you|would you|i (?:want|need) you to)\s+|\b(?:nothing came|never received (?:my )?(?:order|service)|my (?:order|service) never arrived)\s+(?:(?:and|so|now)\s+)?)(?:connect|transfer)\s+me\s+to\s+(?:an?\s+)?(?:real\s+person|human(?:\s+agent)?|operator|support\s+agent)\b/gmu,
];

// Match the negation governing this request, without hiding an affirmative request elsewhere.
const HUMAN_REQUEST_NEGATION =
  /(?<!\p{L})(?:(?:نمی ?خوام|نمی ?خواهم|نگفتم|نمی ?گم|نمی ?شود|لازم\s+نیست|نیازی\s+نیست|احتیاجی\s+نیست)(?:\s+(?:که|اصلا|ابدا|لطفا|دیگه)){0,3}|nemi\s*kham|(?:do\s+not|don['’]t)(?:\s+want(?:\s+you)?\s+to)?|(?:should|must|can|could|would)\s+not|(?:should|must|could|would)n['’]t|can['’]t|never|no\s+need\s+to)\s*$/u;

export function autoHumanRequestGuard(customerTexts: readonly (string | null)[]): AutoVerdict {
  const requestsHuman = customerTexts.some((text) => {
    if (text === null) return false;
    // Quoted instructions are not a request, unless the quotation is the whole turn.
    const unquoted = text.replace(/"[^"]*"|«[^»]*»|“[^”]*”/gu, (quote) =>
      text.trim() === quote ? quote.slice(1, -1) : ' ',
    );
    // Preserve starts of lines for direct commands. Phrase whitespace also accepts line wraps.
    return unquoted
      .split(/[^\S\r\n]*(?:\r\n|\r|\n)\s*/u)
      .map((text) => foldCustomerText(text))
      .join('\n')
      .split(/[.!?؟؛،,;]+/u)
      .some((clause) => {
        return HUMAN_REQUEST_TERMS.some((term) =>
          Array.from(clause.matchAll(term)).some(
            ({ index }) =>
              !HUMAN_REQUEST_NEGATION.test(clause.slice(Math.max(0, index - 100), index)),
          ),
        );
      });
  });
  return requestsHuman ? fail('human_requested', 'HUMAN_REQUESTED') : PASS;
}

const READ_ONLY_REFUND_QUESTIONS = [
  /^(?:لطفا\s+)?(?:وضعیت|پیگیری)\s+(?:درخواست\s+)?(?:باز\s*پرداخت|استرداد|عودت(?:\s+وجه)?|ریفاند|برگشت\s+وجه)(?:\s+من)?(?:\s+(?:با\s+)?کد\s+پیگیری(?:\s+پرداخت)?\s*:?\s*#?[a-z0-9]{1,16})?(?:\s+(?:چیست|چیه|چطوره|را\s+بگویید))?[؟?!.]*$/u,
  /^(?:please\s+)?(?:(?:what(?:['’]s|\s+is)\s+the\s+)?status\s+of\s+(?:my\s+|the\s+)?refund|(?:check\s+)?(?:my\s+)?refund\s+status)(?:\s+(?:(?:for|with)\s+)?tracking\s+code\s*:?\s*#?[a-z0-9]{1,16})?[?!.]*$/u,
];

/** Only a complete status question qualifies. Added requests and disputes are still guarded. */
export function isReadOnlyRefundQuestion(text: string | null): boolean {
  if (text === null) return false;
  const folded = foldCustomerText(text).trim();
  return READ_ONLY_REFUND_QUESTIONS.some((question) => question.test(folded));
}

const EXPLICIT_PAYMENT_STATUS_QUESTIONS = [
  /^(?:لطفا\s+)?(?:وضعیت|پیگیری)\s+پرداخت(?:\s+من)?(?:\s+(?:با\s+)?کد\s+پیگیری(?:\s+پرداخت)?\s*:?\s*#?[a-z0-9]{1,16})?(?:\s+(?:چیست|چیه|چطوره|را\s+بگویید|را\s+بررسی\s+کنید))?$/u,
  /^(?:please\s+)?(?:(?:what(?:['’]s|\s+is)\s+the\s+)?status\s+of\s+(?:my\s+|the\s+)?payment|(?:check\s+)?(?:my\s+)?payment\s+status)(?:\s+(?:(?:for|with)\s+)?tracking\s+code\s*:?\s*#?[a-z0-9]{1,16})?$/u,
];

export function isReadOnlyPaymentStatusQuestion(text: string | null): boolean {
  if (text === null) return false;
  const folded = foldCustomerText(text)
    .trim()
    .replace(/[؟?!.]+$/u, '')
    .trimEnd();
  return EXPLICIT_PAYMENT_STATUS_QUESTIONS.some((question) => question.test(folded));
}

/** The status part of a disputed turn is usable only when the whole message names one code. */
export function exactPaymentStatusClause(text: string | null): string | null {
  if (text === null) return null;
  const codes = paymentReferencesFrom(text).codes;
  if (codes.length !== 1) return null;
  for (const clause of text.split(/[؟?!؛;。.!\n]+/u)) {
    const [code] = paymentReferencesFrom(clause).codes;
    if (code !== codes[0]) continue;
    if (isReadOnlyRefundQuestion(clause) || isReadOnlyPaymentStatusQuestion(clause))
      return clause.trim();
  }
  return null;
}

export function autoMoneyGuard(
  customerTexts: readonly (string | null)[],
  allowReadOnlyRefund = false,
): AutoVerdict {
  return customerTexts.some(
    (text) => mentionsMoneyTopic(text) && !(allowReadOnlyRefund && isReadOnlyRefundQuestion(text)),
  )
    ? fail('handoff_topic', 'HANDOFF_TOPIC')
    : PASS;
}

const FOLLOWUP_ANNOUNCEMENT =
  /^(?:(?:مرسی|ممنون|متشکرم|thanks|thank you)[،,!.\s]+)?(?:(?:یه|یک)\s+سوال\s+(?:دیگه|دیگر|جدید)(?:(?:\s+هم)?\s+(?:دارم|داشتم))?|i\s+(?:have|had)\s+(?:another|one more)\s+question)(?![\p{L}\p{N}])/u;

/** Classify the newest turn, without changing the outcome of the previous question. */
export function followUpQuestionOf(
  text: string | null,
  previousCustomerText: string | null = null,
): 'INVITE' | 'STATED' | null {
  if (text === null) return null;
  const folded = foldCustomerText(text).trim();
  const announcement = folded.match(FOLLOWUP_ANNOUNCEMENT)?.[0];
  if (announcement === undefined) {
    return previousCustomerText !== null &&
      followUpQuestionOf(previousCustomerText) === 'INVITE' &&
      !isClosingAcknowledgement(text)
      ? 'STATED'
      : null;
  }
  return /[\p{L}\p{N}]/u.test(folded.slice(announcement.length)) ? 'STATED' : 'INVITE';
}

export const SUPPORT_FOLLOWUP_INVITE_INTENT = 'سؤال بعدی';

export function followUpInviteDecision(text: string): SupportAiDecision {
  return {
    decision: 'ASK_CLARIFYING_QUESTION',
    replyText: text,
    topic: 'GREETING',
    confidence: 'HIGH',
    factRefs: [],
    knowledgeRefs: [],
    ticketAction: 'NONE',
    summary: 'در انتظار سؤال بعدی مشتری',
    intent: SUPPORT_FOLLOWUP_INVITE_INTENT,
  };
}

/**
 * Phase 4 PR-1 — the money guard's window: the trigger and at most the customer's previous TWO
 * lines, and only lines AFTER the business last spoke (review of PR #365: a refund a person
 * already handled, before the conversation returned to the AI, is not this message's matter).
 * An away or greeting message (`OFFLINE`) is not the business speaking, so the walk goes past it;
 * three lines cover «پرداخت کردم» / «ولی» / «هنوز نیومد» typed as a burst.
 */
export function moneyGuardWindow(
  lines: readonly { readonly origin: BusinessMessageOrigin; readonly text: string | null }[],
  triggerText: string | null,
): readonly (string | null)[] {
  const unanswered: (string | null)[] = [];
  for (let index = lines.length - 1; index >= 0 && unanswered.length < 3; index -= 1) {
    const line = lines[index];
    if (line === undefined) continue;
    if (REPLY_ORIGINS.has(line.origin)) break;
    if (line.origin === 'INBOUND') unanswered.push(line.text);
  }
  return [triggerText, ...unanswered];
}

/** The origins that mean the business answered: a walk back for the customer's lines stops there. */
const REPLY_ORIGINS: ReadonlySet<BusinessMessageOrigin> = new Set([
  'OWN_ECHO',
  'HUMAN',
  'OTHER_BOT',
]);

/**
 * What the reply would answer: the trigger's text and every customer message after the business
 * last REPLIED (a customer who writes «پولمو پس بدید» and then «وصل نمیشه» is answered once, on
 * the newer trigger, and the older line is still theirs to be answered about).
 *
 * Fail closed in two ways (review B1, item 4): an away or greeting message (`OFFLINE`) is not a
 * reply, so the walk goes past it; and a customer line in the SAME second as the reply that ends
 * the walk counts as after it — a message's time is Telegram's, in whole seconds, and a reply's
 * is ours, in milliseconds, so the order inside one second is not known.
 */
export function customerTextsSinceReply(
  lines: readonly {
    readonly origin: BusinessMessageOrigin;
    readonly text: string | null;
    readonly sentAt?: Date;
  }[],
  triggerText: string | null,
): readonly (string | null)[] {
  const texts: (string | null)[] = [triggerText];
  let index = lines.length - 1;
  for (; index >= 0; index -= 1) {
    const line = lines[index];
    if (line === undefined) continue;
    if (REPLY_ORIGINS.has(line.origin)) break;
    if (line.origin === 'INBOUND') texts.push(line.text);
  }
  const reply = index >= 0 ? lines[index] : undefined;
  const second = (at: Date) => Math.floor(at.getTime() / 1000);
  if (reply?.sentAt !== undefined) {
    const replySecond = second(reply.sentAt);
    for (let earlier = index - 1; earlier >= 0; earlier -= 1) {
      const line = lines[earlier];
      if (line?.sentAt === undefined || second(line.sentAt) !== replySecond) break;
      if (line.origin === 'INBOUND') texts.push(line.text);
    }
  }
  return texts;
}

// ---------------------------------------------------------------------------------------------
// Roadmap A3 (2026-10-07) — three deterministic progress guards. Each reads only what NEXA
// recorded: the transcript (`SupportTranscriptLine`s, oldest first, with A7's `author`) and when
// the AI's part in this epoch began (`since`, the first automatic job's trigger:
// `epochStartedAt`). None is the model's opinion, and each hands off with its own code.
// ---------------------------------------------------------------------------------------------

/** A transcript line as the progress guards read it. */
export interface ProgressLine {
  readonly origin: BusinessMessageOrigin;
  /**
   * A7 — who wrote it, decided by NEXA. Only `AI_AUTO` is the AI's own automatic advice (review
   * of PR #246, CX3): a person's message, a reviewed Assist draft, Telegram's away message or a
   * send whose author the window does not show is never "the advice" these guards are about.
   */
  readonly author: SupportTranscriptAuthor;
  readonly text: string | null;
  readonly sentAt: Date;
}

/** The authors that mean a person has the conversation: a run never reads past them. */
const PERSON_AUTHORS: ReadonlySet<SupportTranscriptAuthor> = new Set(['STAFF', 'AI_ASSIST']);

/**
 * What a customer writes when the advice did not work, on FOLDED text (`foldCustomerText`:
 * Arabic ي/ك to Persian, a ZWNJ to a space, marks dropped, lower case), so «نمی‌شه», «نمیشه»
 * and «نمي شه» are one form. Persian first, then Finglish and English.
 */
const FAILURE_FEEDBACK: readonly RegExp[] = [
  /(?<!\p{L})هنوزم?\s+وصل\s+نمی\s*شم(?!\p{L})/u,
  /(?<!\p{L})(?:(?:هنوزم?|بازم|باز هم)\s+قطع(?:ه| است)?|مشکل\s+پابرجا(?:ست| است))(?!\p{L})/u,
  /\b(?:bazam|hanuz|hanooz)\s+(?:ghat[e3]?|qat[e3]?)\b/u,
  // نشد / نشده — «درست نشد», «حل نشد», «وصل نشد», «هنوز نشده»
  /(?<!\p{L})نشد(?:ه|ش)?(?!\p{L})/u,
  // نمیشه / نمی شه / نمیشود / نمیره — «هنوز وصل نمیشه», «باز نمیشه»
  /(?<!\p{L})نمی ?(?:شه|شود|ره|رود)(?!\p{L})/u,
  // «نمیتونم وصل بشم», «نمی تونم وصل شم» (review of PR #246, m7)
  /(?<!\p{L})نمی ?(?:تونم|توانم)\s*(?:وصل|کانکت)/u,
  // «بازم همونه», «باز هم همینه», «هنوز همونه», «همون مشکل»
  /(?<!\p{L})(?:بازم|باز هم|هنوز|هنوزم)\s*(?:همونه|همون|همینه|همین|همان|همانه)(?!\p{L})/u,
  /(?<!\p{L})همون\s*(?:مشکل|خطا|ارور)/u,
  // «هنوزم مشکل داره», «هنوز مشکل دارم» (m7)
  /(?<!\p{L})(?:هنوز|هنوزم|بازم|باز هم)\s*مشکل\s*(?:داره|دارم|دارد|هست)(?!\p{L})/u,
  // «جواب نداد», «جواب نمیده», «کار نکرد», «فرقی نکرد», «اتفاقی نیفتاد»
  /(?<!\p{L})جواب\s*(?:نداد|نمیده|نمی ده|نداده)(?!\p{L})/u,
  /(?<!\p{L})کار\s*(?:نکرد|نمیکنه|نمی کنه|نکرده)(?!\p{L})/u,
  /(?<!\p{L})فرقی\s*(?:نکرد|نکرده)(?!\p{L})/u,
  /(?<!\p{L})اتفاقی\s*نیفتاد(?!\p{L})/u,
  // Finglish and English
  /\b(?:nashod\w*|na\s*shod\w*|nemi\s*she|nemishe|nmishe|nemishod|nemire)\b/u,
  /\b(?:bazam|baz\s*ham|hanooz|hanuz|hanoz)\s*(?:hamoon\w*|hamun\w*|hamin\w*)\b/u,
  /\b(?:javab|kar)\s*(?:nadad|nadade|nemide|nakard|nakarde|nemikone)\b/u,
  /\b(?:farghi|farqi)\s*nakard\b/u,
  /\b(?:not\s+working|not\s+connecting|doesn'?t\s+work|does\s+not\s+work|didn'?t\s+work|did\s+not\s+work|did\s+not\s+connect|didn'?t\s+connect|still\s+(?:not|no|the\s+same|broken)|same\s+(?:problem|issue|error)|no\s+luck)\b/u,
];

/** Whether a customer's message says the advice did not help. */
export function isFailureFeedback(text: string | null): boolean {
  if (text === null) return false;
  const folded = foldCustomerText(text);
  return FAILURE_FEEDBACK.some((pattern) => pattern.test(folded));
}

/**
 * The failure feedback in a row, in ROUNDS: walking back from the newest line within the epoch
 * (`since`), each automatic AI reply (`AI_AUTO`) followed by the customer's «it did not work» —
 * one or several messages — is one round (review of PR #246, m7: three «نشد» after a single
 * reply are one attempt, not three). Any other customer message ends the run, and so does a
 * person. Lines from before `since` belong to an earlier epoch and are never read.
 */
export function failureFeedbackRun(lines: readonly ProgressLine[], since: Date | null): number {
  let rounds = 0;
  let pending = false;
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index];
    if (line === undefined) continue;
    if (since !== null && line.sentAt.getTime() < since.getTime()) break;
    if (line.origin === 'INBOUND') {
      if (!isFailureFeedback(line.text)) break;
      pending = true;
    } else if (line.author === 'AI_AUTO') {
      if (pending) rounds += 1;
      pending = false;
    } else if (
      PERSON_AUTHORS.has(line.author) ||
      line.origin === 'HUMAN' ||
      line.origin === 'OTHER_BOT'
    ) {
      break;
    }
  }
  return rounds;
}

/**
 * `no_progress` — before the provider: `SUPPORT_AI_NO_PROGRESS_LIMIT` rounds of «it did not work»,
 * each after a different automatic reply of this epoch, hand off. Asking the model a fourth time
 * is the loop this exists to stop.
 */
export function autoNoProgressGuard(
  lines: readonly ProgressLine[],
  since: Date | null,
): AutoVerdict {
  return failureFeedbackRun(lines, since) >= SUPPORT_AI_NO_PROGRESS_LIMIT
    ? fail('no_progress', 'NO_PROGRESS')
    : PASS;
}

/** A message reduced to what makes two sends "the same message" (`normalizeTitle`, TB8). */
function sameMessageKey(text: string | null): string {
  return text === null ? '' : normalizeTitle(foldCustomerText(text));
}

/**
 * `inbound_flood` — before the provider, both counted within `windowSeconds` of the customer's
 * newest message and within the epoch:
 * - the newest message repeated `sameMessage` times (normalised) — unless it is a closing
 *   acknowledgement: a customer who thanks after each step is not flooding, and A6 may close
 *   their third «مرسی» silently (review of PR #246, m1);
 * - more than `maxInbound` customer messages.
 */
export function autoInboundFloodGuard(
  lines: readonly ProgressLine[],
  since: Date | null,
): AutoVerdict {
  const inbound = lines.filter((line) => line.origin === 'INBOUND');
  const newest = inbound.at(-1);
  if (newest === undefined) return PASS;
  const windowStart = Math.max(
    newest.sentAt.getTime() - SUPPORT_AI_INBOUND_FLOOD.windowSeconds * 1000,
    since === null ? Number.NEGATIVE_INFINITY : since.getTime(),
  );
  const recent = inbound.filter((line) => line.sentAt.getTime() >= windowStart);
  const key = sameMessageKey(newest.text);
  if (key !== '' && !isClosingAcknowledgement(newest.text)) {
    const repeats = recent.filter((line) => sameMessageKey(line.text) === key).length;
    if (repeats >= SUPPORT_AI_INBOUND_FLOOD.sameMessage)
      return fail('inbound_flood', 'INBOUND_FLOOD');
  }
  return recent.length > SUPPORT_AI_INBOUND_FLOOD.maxInbound
    ? fail('inbound_flood', 'INBOUND_FLOOD')
    : PASS;
}

/**
 * A text's word set after the same folding and normalisation. A ZWNJ joins a compound rather
 * than splitting it here («به‌روز» and «بهروز» are one word), so a joiner is not a new word.
 */
function tokenSet(text: string): ReadonlySet<string> {
  return new Set(
    normalizeTitle(foldCustomerText(text.replace(/\u200C/gu, '')))
      .split(' ')
      .filter((word) => word !== ''),
  );
}

function sameTokens(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  if (left.size !== right.size) return false;
  for (const word of left) if (!right.has(word)) return false;
  return true;
}

/**
 * Whether a reply repeats one already given: at least `SUPPORT_AI_REPEAT_SIMILARITY` similar in
 * character trigrams AND made of the same words after normalisation. The second condition is
 * review of PR #246, m9: «… را به‌روز نکنید» after «… را به‌روز کنید» is 0.94 similar but a
 * correction, and a correction must be sendable.
 */
export function repeatsEarlierAdvice(reply: string, earlier: readonly string[]): boolean {
  const left = normalizeTitle(foldCustomerText(reply));
  if (left === '') return false;
  const action = adviceKey(reply);
  const words = tokenSet(reply);
  return earlier.some((text) => {
    const right = normalizeTitle(foldCustomerText(text));
    if (action.length >= 12 && action === adviceKey(text)) return true;
    return (
      right !== '' &&
      trigramSimilarity(left, right) >= SUPPORT_AI_REPEAT_SIMILARITY &&
      sameTokens(words, tokenSet(text))
    );
  });
}

/** The similarity of a new reply to the closest earlier one, normalised as TB8 normalises. */
export function adviceSimilarity(reply: string, earlier: readonly string[]): number {
  const left = normalizeTitle(foldCustomerText(reply));
  if (left === '') return 0;
  let best = 0;
  for (const text of earlier) {
    const right = normalizeTitle(foldCustomerText(text));
    if (right === '') continue;
    best = Math.max(best, trigramSimilarity(left, right));
  }
  return best;
}

/**
 * `repeated_advice` — after the decision guards: a reply (or question) that repeats an automatic
 * reply (`AI_AUTO`, CX3) the customer already received in this epoch is not sent; a person
 * continues. For connection troubleshooting, so is staff advice the customer reported failed in
 * the very next message (#554). A greeting is not advice and is exempt.
 */
export function autoRepeatedAdviceGuard(
  decision: Pick<SupportAiDecision, 'replyText' | 'topic'>,
  lines: readonly ProgressLine[],
  since: Date | null,
  failedAdvice = false,
): AutoVerdict {
  // A greeting is not advice: «سلام! چطور کمکتون کنم؟» twice is courtesy, not a loop (a
  // customer repeating «سلام» is the flood guard's).
  if (decision.topic === 'GREETING') return PASS;
  const earlier: string[] = [];
  for (const [index, line] of lines.entries()) {
    if (line.text === null || (since !== null && line.sentAt.getTime() < since.getTime())) continue;
    const next = lines[index + 1];
    const failedStaffStep =
      decision.topic === 'CONNECTION_TROUBLESHOOTING' &&
      line.author === 'STAFF' &&
      next?.origin === 'INBOUND' &&
      next.author === 'CUSTOMER' &&
      isFailureFeedback(next.text);
    if (line.author === 'AI_AUTO' || failedStaffStep) earlier.push(line.text);
  }
  return failedAdvice || repeatsEarlierAdvice(decision.replyText, earlier)
    ? fail('repeated_advice', 'REPEATED_ADVICE')
    : PASS;
}

// ---------------------------------------------------------------------------------------------
// Roadmap A6 — NO_ACTION: a customer who closed the matter is not handed to a person.
// ---------------------------------------------------------------------------------------------

/**
 * The words a closing acknowledgement is made of, folded. A message is a closing one only when
 * EVERY word is in this set and at least one is a thanks, an OK, or a status word paired with a
 * completion («حل شد», «درست شد», «وصل شد»): «مرسی», «حل شد», «اوکی درست شد», «خیلی ممنون»…
 * Any other word — «ولی», «نشد», a question word — and it is not.
 */
const THANKS_OR_OK: ReadonlySet<string> = new Set([
  'مرسی',
  'ممنون',
  'ممنونم',
  'متشکرم',
  'متشکر',
  'تشکر',
  'سپاس',
  'سپاسگزارم',
  'مچکرم',
  'مچکر',
  'merci',
  'mersi',
  'mrc',
  'mamnoon',
  'mamnun',
  'mamnoonam',
  'mamnunam',
  'moteshakeram',
  'thanks',
  'thank',
  'thx',
  'tnx',
  'ty',
  'اوکی',
  'اوکیه',
  'اوک',
  'اکی',
  'ok',
  'okay',
  'oki',
  'okey',
  'عالی',
  'عالیه',
  'great',
  'perfect',
]);
/** A status word closes only with a completion: «وصل» alone may be "connect me" (m2). */
const STATUS_WORDS: ReadonlySet<string> = new Set([
  'حل',
  'درست',
  'وصل',
  'hal',
  'dorost',
  'vasl',
  'solved',
  'fixed',
  'works',
  'working',
]);
const COMPLETION_WORDS: ReadonlySet<string> = new Set(['شد', 'شده', 'shod', 'shode']);
const SOFTENERS: ReadonlySet<string> = new Set([
  'دمت',
  'دمتون',
  'گرم',
  'دستت',
  'دستتون',
  'درد',
  'نکنه',
  'لطف',
  'کردی',
  'کردید',
  'کردین',
  'you',
  'خیلی',
  'دیگه',
  'هم',
  'همه',
  'چی',
  'چیز',
  'خوبه',
  'باشه',
  'kheili',
  'khyli',
  'dige',
  'very',
  'much',
  'so',
  'all',
  'good',
  'ali',
  'aali',
  'khoobe',
  'bashe',
]);
/** A question word anywhere makes it a question, whatever else it says (m2). */
const QUESTION_WORDS: ReadonlySet<string> = new Set([
  'آیا',
  'چرا',
  'چطور',
  'چطوری',
  'چگونه',
  'کی',
  'کجا',
  'کدوم',
  'کدام',
  'چند',
  'چه',
  'is',
  'are',
  'does',
  'do',
  'did',
  'can',
  'could',
  'why',
  'how',
  'what',
  'when',
  'where',
  'which',
  'aya',
  'chera',
  'chetor',
  'chetori',
  'koja',
]);
/** Every question mark a customer may type: ASCII, Arabic, fullwidth, and the doubled ones (m2). */
const QUESTION_MARKS = /[?؟？⁇⁈⁉❓❔]/u;

/** Whether a customer's message only says thanks, or that the problem is solved. */
export function isClosingAcknowledgement(text: string | null): boolean {
  if (text === null || QUESTION_MARKS.test(text)) return false;
  const words = normalizeTitle(foldCustomerText(text))
    .split(' ')
    .filter((word) => word !== '');
  if (words.length === 0 || words.length > 8) return false;
  if (/^مال من (?:درست|حل) شد(?: مرسی| ممنون)?$/u.test(words.join(' '))) return true;
  if (words.some((word) => QUESTION_WORDS.has(word))) return false;
  const known = (word: string) =>
    THANKS_OR_OK.has(word) ||
    STATUS_WORDS.has(word) ||
    COMPLETION_WORDS.has(word) ||
    SOFTENERS.has(word);
  if (!words.every(known)) return false;
  const thanked = words.some((word) => THANKS_OR_OK.has(word));
  const completed =
    words.some((word) => STATUS_WORDS.has(word)) &&
    words.some((word) => COMPLETION_WORDS.has(word));
  return thanked || completed;
}

/**
 * A6 — why a `NO_ACTION` decision may NOT end the job silently, or PASS when it may: the
 * decision passes every applicable guard and every customer line closes the conversation. The verdict is the handoff to make
 * otherwise, with the most specific reason (review of PR #246, CX2: decided again in the job's
 * transaction on the facts of then).
 */
export function autoNoActionVerdict(input: {
  readonly decision: SupportAiDecision;
  readonly config: Pick<SupportAiConfigInput, 'autoTopics' | 'autoMinConfidence'>;
  readonly flags: AutoContextFlags;
  readonly customerTexts: readonly (string | null)[];
}): AutoVerdict {
  const { decision, config, flags } = input;
  if (decision.decision !== 'NO_ACTION') return fail('decision', 'DECISION_NOT_REPLY');
  if (decision.topic === 'HUMAN_REQUESTED') return fail('human_requested', 'HUMAN_REQUESTED');
  if ((SUPPORT_AI_HANDOFF_TOPICS as readonly string[]).includes(decision.topic)) {
    return fail('handoff_topic', 'HANDOFF_TOPIC');
  }
  if (flags.customerBlocked) return fail('customer_blocked', 'CUSTOMER_BLOCKED');
  if (accountUnderReview(decision.topic, decision.factRefs, flags)) {
    return fail('account_review', 'ACCOUNT_UNDER_REVIEW');
  }
  const closes =
    (config.autoTopics as readonly string[]).includes(decision.topic) &&
    (flags.identityLinked ||
      (SUPPORT_AI_GENERAL_TOPICS as readonly string[]).includes(decision.topic)) &&
    CONFIDENCE_RANK[decision.confidence] >= CONFIDENCE_RANK[config.autoMinConfidence] &&
    input.customerTexts.length > 0 &&
    input.customerTexts.every(isClosingAcknowledgement);
  return closes ? PASS : fail('decision', 'DECISION_NOT_REPLY');
}

/** Whether a `NO_ACTION` decision may end the job silently (`autoNoActionVerdict` passes). */
export function autoNoActionAllowed(input: Parameters<typeof autoNoActionVerdict>[0]): boolean {
  return autoNoActionVerdict(input).pass;
}
