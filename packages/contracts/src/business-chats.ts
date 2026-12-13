import {
  supportTroubleshootingAccountSchema,
  supportTroubleshootingOperatorViewSchema,
} from './support-troubleshooting.js';
import { z } from 'zod';
import {
  SUPPORT_AI_MODES,
  supportAiFailureDiagnosticSchema,
  supportAiHandoffQualitySchema,
} from './support-ai.js';

/**
 * TB1 — Telegram Business connections and the classification of a business message.
 *
 * ADR-0033 and `docs/support-agent/tb0-audit.md` §1. The Business connection lets the
 * tenant's bot receive the private chats of a connected Business account and send on that
 * account's behalf. Everything here is what NEXA decides from Telegram's own fields; the
 * customer-facing conversation built on it is TB2.
 */

/**
 * Every `BusinessBotRights` field the Bot API documents (Bot API 9.0+, `tb0-audit.md`
 * §1.2). A right Telegram adds later is DROPPED at the boundary rather than stored: the
 * column's CHECK names this list, and a right nothing here reads cannot change any
 * decision, so losing it loses nothing.
 */
export const BUSINESS_BOT_RIGHTS = [
  'can_reply',
  'can_read_messages',
  'can_delete_outgoing_messages',
  'can_delete_all_messages',
  'can_edit_name',
  'can_edit_bio',
  'can_edit_profile_photo',
  'can_edit_username',
  'can_change_gift_settings',
  'can_view_gifts_and_stars',
  'can_convert_gifts_to_stars',
  'can_transfer_and_upgrade_gifts',
  'can_transfer_stars',
  'can_manage_stories',
] as const;
export type BusinessBotRight = (typeof BUSINESS_BOT_RIGHTS)[number];

/**
 * The one right a support agent needs: "send and edit messages in the private chats that
 * had incoming messages in the last 24 hours". A connection without it can deliver
 * updates and still cannot answer anybody.
 */
export const BUSINESS_REQUIRED_RIGHTS = [
  'can_reply',
] as const satisfies readonly BusinessBotRight[];

/**
 * A connection's operational status — PROJECTED from what is stored, never stored itself
 * (the Phase 3 health rule: a second stored fact is a second answer that can disagree).
 *
 * - `ACTIVE` — enabled, holds every required right, not replaced.
 * - `DISABLED` — Telegram reports `is_enabled` false (the owner disconnected or paused).
 * - `RIGHTS_INSUFFICIENT` — enabled, but a required right is missing.
 * - `SUPERSEDED` — a newer connection of the same owner on the same bot replaced it
 *   (`OQ-TB-02`: whether a reconnect keeps its id is not documented).
 *
 * Only `ACTIVE` may send. Every other status fails closed.
 */
export const BUSINESS_CONNECTION_STATUSES = [
  'ACTIVE',
  'DISABLED',
  'RIGHTS_INSUFFICIENT',
  'SUPERSEDED',
] as const;
export type BusinessConnectionStatus = (typeof BUSINESS_CONNECTION_STATUSES)[number];

export function businessConnectionStatus(connection: {
  readonly isEnabled: boolean;
  readonly rights: readonly string[];
  readonly supersededAt: Date | null;
}): BusinessConnectionStatus {
  if (connection.supersededAt !== null) return 'SUPERSEDED';
  if (!connection.isEnabled) return 'DISABLED';
  const held = new Set(connection.rights);
  if (!BUSINESS_REQUIRED_RIGHTS.every((right) => held.has(right))) return 'RIGHTS_INSUFFICIENT';
  return 'ACTIVE';
}

/**
 * Who a message in a business chat came from, decided from Telegram's fields alone
 * (`tb0-audit.md` §1.4, ADR-0033 §3). Never from the text and never from timing.
 *
 * - `INBOUND` — the customer wrote to the business account.
 * - `OWN_ECHO` — a message THIS bot sent on the account's behalf.
 * - `OFFLINE` — an away, greeting or scheduled message (`is_from_offline`). Not a human.
 * - `OTHER_BOT` — another business bot sent it on the account's behalf. Treated as a
 *   human entering the conversation: it is somebody other than us speaking for the owner.
 * - `HUMAN` — the owner (or a person using the owner's account) typed it.
 */
export const BUSINESS_MESSAGE_ORIGINS = [
  'INBOUND',
  'OWN_ECHO',
  'OFFLINE',
  'OTHER_BOT',
  'HUMAN',
] as const;
export type BusinessMessageOrigin = (typeof BUSINESS_MESSAGE_ORIGINS)[number];

/** The origins that mean a person (or someone other than this bot) took the conversation. */
export const BUSINESS_TAKEOVER_ORIGINS = [
  'OTHER_BOT',
  'HUMAN',
] as const satisfies readonly BusinessMessageOrigin[];

/**
 * The classification rule, in the order ADR-0033 §3 evaluates it.
 *
 * The CONSERVATIVE rule (TB0 amendment 2): an outgoing message — one whose sender is the
 * account owner — that is not POSITIVELY attributable to this bot is a human. Doubt resolves
 * toward silence, because an AI that stays quiet costs minutes and an AI that talks over
 * the owner costs the conversation.
 *
 * `knownOwnMessage` is the second, independent proof of ownership: the message id Telegram
 * returned when this bot sent it. Either proof makes it ours.
 */
export function classifyBusinessMessage(input: {
  /** `message.from.id`, or null when Telegram omitted it. */
  readonly fromUserId: string | null;
  /** The connection's owner (`BusinessConnection.user.id`). */
  readonly ownerUserId: string;
  /** `message.sender_business_bot.id`, or null. */
  readonly senderBusinessBotId: string | null;
  /** This bot's own Telegram id (`bot_instances.telegram_bot_id`), or null when unknown. */
  readonly ownBotId: string | null;
  /** `message.is_from_offline === true`. */
  readonly isFromOffline: boolean;
  /** Whether this bot's send record already holds this message id in this chat. */
  readonly knownOwnMessage: boolean;
}): BusinessMessageOrigin {
  // A message whose sender is not the owner is the customer's. A missing `from` is NOT the
  // customer: an unattributable message is never allowed to start AI work, so it falls
  // through to the outgoing branches and ends as HUMAN at worst.
  if (input.fromUserId !== null && input.fromUserId !== input.ownerUserId) return 'INBOUND';

  const viaOurBot =
    input.ownBotId !== null &&
    input.senderBusinessBotId !== null &&
    input.senderBusinessBotId === input.ownBotId;
  if (viaOurBot || input.knownOwnMessage) return 'OWN_ECHO';
  if (input.isFromOffline) return 'OFFLINE';
  if (input.senderBusinessBotId !== null) return 'OTHER_BOT';
  return 'HUMAN';
}

/**
 * Operational-event codes. A CODE IS SCHEMA (CLAUDE.md, Phase 3C): `operational_events`
 * dedupes and recovers by code, so these are named once, here, in the release that
 * introduces them.
 *
 * One condition for "this connection cannot send", with the projected status in its
 * context, rather than one code per reason: an operator's action is the same for all of
 * them (reconnect, or grant the right), and a disabled connection whose rights were also
 * reduced is one problem, not two open rows. Deduped per connection row; recovered by the
 * recovery code when the connection is ACTIVE again or superseded by one that is.
 *
 * Supersedes the two codes `tb0-audit.md` §2 sketched (`…disabled`, `…rights_insufficient`)
 * before any were recorded.
 */
export const BUSINESS_CONNECTION_UNUSABLE_CODE = 'support.business_connection.unusable';
export const BUSINESS_CONNECTION_USABLE_CODE = 'support.business_connection.usable';

/** A business update NEXA could not process (a connection it could not verify, a store failure). */
export const BUSINESS_UPDATE_FAILED_CODE = 'support.business_update_failed';

/**
 * The outcome of one send on the account's behalf. The customer messenger's four-way
 * taxonomy (ADR-0030), unchanged: a 429 is not an unknown outcome and a timeout is not a
 * rate limit (CLAUDE.md Phase 4).
 *
 * `REFUSED` with `reason: 'CONNECTION_UNUSABLE'` is NEXA refusing before any call: the
 * stored connection is not ACTIVE. Nothing reached Telegram.
 */
export const BUSINESS_SEND_OUTCOMES = ['DELIVERED', 'REFUSED', 'RATE_LIMITED', 'UNKNOWN'] as const;
export type BusinessSendOutcomeKind = (typeof BUSINESS_SEND_OUTCOMES)[number];

/**
 * The longest text one business send carries. Telegram's own message bound; the TB2 lane
 * splits nothing — an AI or operator reply longer than this is refused at the boundary.
 */
export const BUSINESS_MESSAGE_TEXT_MAX = 4096;

export const businessTextSchema = z.string().trim().min(1).max(BUSINESS_MESSAGE_TEXT_MAX);

// ---------------------------------------------------------------------------
// TB2 — the conversation, its control, and the outbound lane (ADR-0033 §4–§8)
// ---------------------------------------------------------------------------

/**
 * Who holds a business conversation.
 *
 * - `AI_ACTIVE` — the AI may act, subject to the configured mode (TB4+). The default: a
 *   conversation the support agent has never been told to leave.
 * - `HUMAN_ACTIVE` — a person spoke for the business account. The AI stays silent until an
 *   operator explicitly resumes it (ADR-0033 §5).
 * - `HANDOFF_REQUIRED` — the system decided a person must act (`handoff_reason` says why).
 *   The AI stays silent.
 * - `PAUSED` — an operator stopped automation for this conversation without taking it.
 *
 * `DISABLED` is not a state: it is projected from the configuration mode and the
 * connection's status, so switching the mode off never rewrites conversations.
 */
export const BUSINESS_CONVERSATION_STATES = [
  'AI_ACTIVE',
  'HUMAN_ACTIVE',
  'HANDOFF_REQUIRED',
  'PAUSED',
] as const;
export type BusinessConversationState = (typeof BUSINESS_CONVERSATION_STATES)[number];

/** Why a conversation was last taken by a human. Stored for the operator, never decisive. */
export const BUSINESS_TAKEOVER_REASONS = [
  'HUMAN_MESSAGE',
  'OTHER_BOT',
  'OPERATOR_TAKEOVER',
  'OPERATOR_SEND',
] as const;
export type BusinessTakeoverReason = (typeof BUSINESS_TAKEOVER_REASONS)[number];

/**
 * Why the system handed a conversation to a person. A closed set pinned by a CHECK; each
 * later package that hands off for a new reason adds it here, in its own contract commit.
 */
export const BUSINESS_HANDOFF_REASONS = [
  /** A send Telegram may or may not have delivered: never resent, so a person decides. */
  'SEND_OUTCOME_UNKNOWN',
  /** Telegram refused a send the system made (not an operator's). */
  'TRANSPORT_REFUSED',
  // --- TB7: automatic replies (program §25–§27). Each one is a reason the AI did NOT answer.
  /** The model itself decided a person must answer (`HANDOFF`, or a ticket suggestion). */
  'AI_REQUESTED',
  /** The model named a topic that always hands off (refund, wallet, payment, security…). */
  'HANDOFF_TOPIC',
  /** The customer explicitly asked for a person. */
  'HUMAN_REQUESTED',
  /** A safe topic, but not on this tenant's auto-topic allowlist (fail closed: empty = none). */
  'TOPIC_NOT_ALLOWED',
  /** The model's confidence is below the configured minimum. */
  'LOW_CONFIDENCE',
  /** A `REPLY` whose text is empty or outside the configured bound. */
  'REPLY_OUT_OF_BOUNDS',
  /**
   * The model answered with no action: nothing it may send alone. (Before the 2026-10-06
   * hotfix a clarifying question also landed here; one is now sent when every guard passes.)
   */
  'DECISION_NOT_REPLY',
  /** The provider's output was not a valid decision, or the provider refused. */
  'AI_OUTPUT_INVALID',
  /** No configured provider could answer (or the job was retried out). */
  'AI_UNAVAILABLE',
  /** A payment under review or an unreconciled service: only a person discusses those. */
  'ACCOUNT_UNDER_REVIEW',
  /** An unlinked customer asked about an account-specific topic. */
  'IDENTITY_UNVERIFIED',
  /** The linked customer is BLOCKED: never answered automatically (tb0-audit §3.6). */
  'CUSTOMER_BLOCKED',
  /** The decision cited a fact the NEXA payload did not contain. */
  'INSUFFICIENT_GROUNDING',
  /** Too many automatic replies in a row, or in the window, without a person. */
  'LOOP_GUARD',
  /** The customer sent something the AI cannot read (an image, a file). */
  'UNSUPPORTED_CONTENT',
  /**
   * An automatic job produced more than `SUPPORT_AI_AUTO_STALE_SECONDS` after it fell due (the
   * assistant was down, or the tenant was stopped and later resumed): too late to answer
   * automatically, so a person answers instead (substitute review of PR #202).
   */
  'REPLY_STALE',
  /**
   * The model asked another clarifying question, but the conversation already had the tenant's
   * `maxConsecutiveClarifyingQuestions` sent in a row: a person continues (hotfix 2026-10-06).
   */
  'CLARIFYING_LIMIT',
  // --- Roadmap A3 (2026-10-07): the deterministic progress guards.
  /** The customer said three times in a row that the AI's advice did not work. */
  'NO_PROGRESS',
  /** The AI's new reply repeated advice the customer already received; it was not sent. */
  'REPEATED_ADVICE',
  /** The customer repeated one message, or sent many in a minute: a person reads them. */
  'INBOUND_FLOOD',
  // --- Phase 4 PR-1 (2026-11-01).
  /**
   * The output validator refused the reply twice (a link, amount, phone, card or Telegram id
   * the context does not hold, or a promise word): nothing was sent.
   */
  'OUTPUT_POLICY',
  /** Repeated refusals in one epoch: somebody is probing for what the AI must not give. */
  'SUSPICIOUS_PROBING',
  // --- Phase 4 PR-3 (2026-11-01).
  /**
   * The customer answered «مشکل حل شد؟» with 👎 under an automatic reply: the answer did not help.
   * Soft (the AI may take the conversation back later); a knowledge-gap entry by its topic and
   * intent.
   */
  'CUSTOMER_UNSATISFIED',
] as const;
export type BusinessHandoffReason = (typeof BUSINESS_HANDOFF_REASONS)[number];

/**
 * The handoff reasons a Web Admin bundle from BEFORE roadmap A3 accepts. It reads a reason with a
 * strict enum in the inbox, the conversation detail, a ticket's escalations and the support
 * analytics, and one value outside it fails the WHOLE read — the inbox of the whole tenant, for one
 * conversation handed off by a progress guard. During a rolling update that bundle reads from new
 * replicas, so a reason on the wire stays inside this set for ever (review of PR #248, the
 * handoff-reason follow-up to CX1).
 */
export const BUSINESS_HANDOFF_WIRE_REASONS = [
  'SEND_OUTCOME_UNKNOWN',
  'TRANSPORT_REFUSED',
  'AI_REQUESTED',
  'HANDOFF_TOPIC',
  'HUMAN_REQUESTED',
  'TOPIC_NOT_ALLOWED',
  'LOW_CONFIDENCE',
  'REPLY_OUT_OF_BOUNDS',
  'DECISION_NOT_REPLY',
  'AI_OUTPUT_INVALID',
  'AI_UNAVAILABLE',
  'ACCOUNT_UNDER_REVIEW',
  'IDENTITY_UNVERIFIED',
  'CUSTOMER_BLOCKED',
  'INSUFFICIENT_GROUNDING',
  'LOOP_GUARD',
  'UNSUPPORTED_CONTENT',
  'REPLY_STALE',
  'CLARIFYING_LIMIT',
] as const;
export type BusinessHandoffWireReason = (typeof BUSINESS_HANDOFF_WIRE_REASONS)[number];

/**
 * The ONE compatibility projection of a handoff reason onto the wire (`docs/deployment.md`). The
 * three A3 progress guards — `NO_PROGRESS`, `REPEATED_ADVICE`, `INBOUND_FLOOD` — go as
 * `LOOP_GUARD`: each is the AI going round without progress, which is what the old bundle's
 * «loop» label says. The real reason travels beside it (`…Detail`), which the old bundle strips
 * and this one reads (`businessHandoffReasonOf`). A reason added later must be placed here before
 * it compiles: the default branch returns only the reasons the old bundle knows.
 */
export function businessHandoffWireReason(
  reason: BusinessHandoffReason,
): BusinessHandoffWireReason {
  switch (reason) {
    case 'NO_PROGRESS':
    case 'REPEATED_ADVICE':
    case 'INBOUND_FLOOD':
    case 'SUSPICIOUS_PROBING':
      return 'LOOP_GUARD';
    // Phase 4 PR-1: a reply that named something the facts do not hold is a grounding failure;
    // Phase 4 PR-3: an answer the customer said did not help is not grounded enough either.
    case 'OUTPUT_POLICY':
    case 'CUSTOMER_UNSATISFIED':
      return 'INSUFFICIENT_GROUNDING';
    default:
      return reason;
  }
}

/** The real reason as this bundle reads it: the detail when sent and known, else the wire one. */
export function businessHandoffReasonOf<W extends BusinessHandoffWireReason | null>(
  wire: W,
  detail: BusinessHandoffReason | null | undefined,
): BusinessHandoffReason | W {
  return detail ?? wire;
}

/**
 * The real reason beside the wire one. Optional when READ (an older replica does not send it),
 * and a reason this bundle does not know reads as absent rather than failing the read.
 */
export const businessHandoffReasonDetailSchema = z
  .enum(BUSINESS_HANDOFF_REASONS)
  .nullish()
  .catch(undefined);

/**
 * Phase 4 PR-1 — how a person's hold on a conversation ends.
 *
 * - `HARD` — sticky: only an operator's «سپردن دوباره به هوش مصنوعی» returns it to the AI. A
 *   money dispute or refund, credentials, security, an explicit request for a person, abuse, a
 *   send whose outcome is unknown, an operator's explicit takeover.
 * - `SOFT` — the AI takes the conversation back by itself when no person wrote for
 *   `support.ai.resume_after_minutes`, when the handoff's ticket is resolved, or when the
 *   customer starts a new session after that long a silence. Every other handoff reason, and a
 *   person's message in a conversation the AI held (it pauses the AI for that window only).
 *
 * A conversation whose kind is NULL (any handoff from before this column) is sticky: no stored
 * conversation changes behaviour because a release shipped.
 */
export const BUSINESS_HANDOFF_KINDS = ['HARD', 'SOFT'] as const;
export type BusinessHandoffKind = (typeof BUSINESS_HANDOFF_KINDS)[number];

/** The handoff topics that are always HARD: everything but `OTHER` (an unclear question). */
const HARD_HANDOFF_TOPICS: readonly string[] = [
  'REFUND',
  'WALLET',
  'PAYMENT_DISPUTE',
  'PAYMENT_STATUS',
  'RECEIPT_REVIEW',
  'SERVICE_DELETE_OR_TERMINATE',
  'OWNERSHIP_OR_ACCOUNT_TRANSFER',
  'ACCOUNT_SECURITY',
  'CREDENTIALS',
  'PROVIDER_CHANGE',
  'FRAUD_OR_CHARGEBACK',
  'LEGAL_OR_SAFETY',
  'HUMAN_REQUESTED',
];

/**
 * The kind of a handoff from its reason and, when the AI decided, the decision's topic. A
 * `HANDOFF_TOPIC` with no topic is the deterministic money guard (a refund or a «paid but not
 * received»): hard. An `AI_REQUESTED` handoff is as hard as the topic the model named.
 */
export function businessHandoffKindOf(
  reason: BusinessHandoffReason,
  topic: string | null = null,
): BusinessHandoffKind {
  switch (reason) {
    case 'HUMAN_REQUESTED':
    case 'CUSTOMER_BLOCKED':
    case 'SEND_OUTCOME_UNKNOWN':
    case 'ACCOUNT_UNDER_REVIEW':
      return 'HARD';
    case 'HANDOFF_TOPIC':
      return topic === 'OTHER' ? 'SOFT' : 'HARD';
    case 'AI_REQUESTED':
      return topic !== null && HARD_HANDOFF_TOPICS.includes(topic) ? 'HARD' : 'SOFT';
    default:
      return 'SOFT';
  }
}

/** The three ways a SOFT hold returns to the AI (audit only). */
export const BUSINESS_AUTO_RESUME_TRIGGERS = ['RESOLVED', 'NEW_SESSION', 'HUMAN_SILENT'] as const;
export type BusinessAutoResumeTrigger = (typeof BUSINESS_AUTO_RESUME_TRIGGERS)[number];

/**
 * TB7 — the operator-visible signal of a handoff. A CODE IS SCHEMA (CLAUDE.md): deduped per
 * conversation, and recovered by the recovery code when a person takes the conversation or
 * returns it to the AI.
 */
export const BUSINESS_HANDOFF_REQUIRED_CODE = 'support.handoff_required';
export const BUSINESS_HANDOFF_RESOLVED_CODE = 'support.handoff_resolved';

/**
 * TB7 — what a handoff did about a ticket (the canonical escalation, `tb0-audit.md` §2).
 *
 * - `CREATED` — a new ticket was opened for the conversation's customer.
 * - `LINKED` — an active ticket of the same customer (or the conversation's own) was linked.
 * - `NO_CUSTOMER` — the peer is not a linked NEXA customer; a ticket needs one (OQ-TB-40).
 * - `CUSTOMER_BLOCKED` — tickets are not opened for a blocked customer.
 * - `NO_CATEGORY` — the tenant has no active ticket category to file it under.
 * - `SCOPE_INACTIVE` — the tenant stopped accepting work.
 */
export const BUSINESS_ESCALATION_TICKET_OUTCOMES = [
  'CREATED',
  'LINKED',
  'NO_CUSTOMER',
  'CUSTOMER_BLOCKED',
  'NO_CATEGORY',
  'SCOPE_INACTIVE',
] as const;
export type BusinessEscalationTicketOutcome = (typeof BUSINESS_ESCALATION_TICKET_OUTCOMES)[number];

/** The AI's operator-facing summary attached to an escalation (never sent to a customer). */
export const BUSINESS_ESCALATION_SUMMARY_MAX = 600;

/** What a stored message carries. Content beyond text arrives with TB6. */
export const BUSINESS_MESSAGE_KINDS = ['TEXT', 'PHOTO', 'OTHER'] as const;
export type BusinessMessageKind = (typeof BUSINESS_MESSAGE_KINDS)[number];

/**
 * Who put a row on the outbound lane.
 *
 * `OPERATOR` and `ASSIST` are a person pressing send: inserting one is itself a human
 * signal (ADR-0033 §4, TB0 review F7) and it is sent on an equal epoch alone. `AUTO` is the
 * AI (TB7) and additionally needs the conversation to be `AI_ACTIVE` at the final check.
 */
/**
 * Who wrote a lane row. Roadmap A4 (2026-10-07): `HANDOFF_NOTICE` is the ONE customer message a
 * handoff produces — a template (`BUSINESS_HANDOFF_NOTICE_TEMPLATE_KEY`), never AI text, rendered
 * when it is sent (no body is stored), at most one per handoff epoch (its idempotency key), sent
 * only while the conversation is still `HANDOFF_REQUIRED` at that epoch.
 */
export const BUSINESS_OUTBOUND_ORIGINS = ['OPERATOR', 'ASSIST', 'AUTO', 'HANDOFF_NOTICE'] as const;

/** Roadmap A4 — the handoff notice's template (customer text is a key, never a string). */
export const BUSINESS_HANDOFF_NOTICE_TEMPLATE_KEY = 'bot.support.handoff_notice';
export type BusinessOutboundOrigin = (typeof BUSINESS_OUTBOUND_ORIGINS)[number];

/**
 * Phase 4 PR-3 — the inline keyboard an automatic Business message may carry: rows of buttons,
 * each a URL (a deep link into the bot, `https://t.me/…`) or the support AI's own callback
 * (`sai:…`, bound to the row it sits on). Labels are rendered from template keys when the row is
 * enqueued. Bounded: at most `BUSINESS_OUTBOUND_BUTTON_ROWS` rows of
 * `BUSINESS_OUTBOUND_BUTTONS_PER_ROW`.
 */
export const BUSINESS_OUTBOUND_BUTTON_ROWS = 4;
export const BUSINESS_OUTBOUND_BUTTONS_PER_ROW = 3;
export const businessOutboundButtonSchema = z
  .object({
    label: z.string().min(1).max(64),
    url: z
      .string()
      .regex(/^https:\/\/t\.me\/[A-Za-z0-9_]{4,32}(?:\?start=[A-Za-z0-9_-]{1,64})?$/u)
      .nullable(),
    callbackData: z
      .string()
      .regex(/^sai:[a-z]:[0-9a-f-]{36}$/u)
      .nullable(),
  })
  .strict()
  .refine((button) => (button.url === null) !== (button.callbackData === null), {
    message: 'A button is a URL or a callback, never both.',
  });
export type BusinessOutboundButton = z.infer<typeof businessOutboundButtonSchema>;
export const businessOutboundButtonsSchema = z
  .array(z.array(businessOutboundButtonSchema).min(1).max(BUSINESS_OUTBOUND_BUTTONS_PER_ROW))
  .max(BUSINESS_OUTBOUND_BUTTON_ROWS);
export type BusinessOutboundButtons = z.infer<typeof businessOutboundButtonsSchema>;

/**
 * Phase 4 PR-3 — the customer's answer to «مشکل حل شد؟» under an automatic message, recorded on
 * that message's lane row once (the first tap wins).
 */
export const BUSINESS_OUTBOUND_FEEDBACK = ['UP', 'DOWN'] as const;
export type BusinessOutboundFeedback = (typeof BUSINESS_OUTBOUND_FEEDBACK)[number];

/**
 * The lane's states — ADR-0030's, for the same reasons:
 *
 * - `PENDING` — not yet resolved; due when `next_attempt_at` has passed and no send started.
 * - `DELIVERED` — Telegram accepted it.
 * - `UNCONFIRMED` — a send whose answer was lost (or whose process died after the stamp).
 *   NEVER resent.
 * - `FAILED` — refused, or out of attempts.
 * - `SUPERSEDED` — not sent, because the conversation moved on before the final check
 *   (another epoch, a state the origin may not send in, a stopped scope).
 */
export const BUSINESS_OUTBOUND_STATES = [
  'PENDING',
  'DELIVERED',
  'UNCONFIRMED',
  'FAILED',
  'SUPERSEDED',
] as const;
export type BusinessOutboundState = (typeof BUSINESS_OUTBOUND_STATES)[number];

/** Message text is kept this long after it was sent, then purged (ADR-0033 §8). */
export const BUSINESS_MESSAGE_TEXT_RETENTION_DAYS = 30;

/**
 * Whether a lane row may be sent, decided under the conversation's lock immediately before
 * the send stamp (ADR-0033 §4). The one predicate; the lane and its tests read it from here.
 */
export function businessOutboundSendable(input: {
  readonly origin: BusinessOutboundOrigin;
  readonly rowEpoch: number;
  readonly conversationEpoch: number;
  readonly conversationState: BusinessConversationState;
}): boolean {
  if (input.rowEpoch !== input.conversationEpoch) return false;
  if (input.origin === 'AUTO') return input.conversationState === 'AI_ACTIVE';
  // A4: the notice says "a person will answer" — true only while nobody has yet.
  if (input.origin === 'HANDOFF_NOTICE') return input.conversationState === 'HANDOFF_REQUIRED';
  return true;
}

// --- the Web Admin surface ---------------------------------------------------

export const BUSINESS_CHAT_ROUTES = {
  list: '/business-chats',
  detail: (id: string) => `/business-chats/${encodeURIComponent(id)}`,
  send: (id: string) => `/business-chats/${encodeURIComponent(id)}/messages`,
  takeover: (id: string) => `/business-chats/${encodeURIComponent(id)}/takeover`,
  resume: (id: string) => `/business-chats/${encodeURIComponent(id)}/resume`,
  /**
   * Web redesign PR-10: one conversation's messages beyond the detail's window — older than a
   * cursor, optionally searched. Read-only, `business_chats.view`.
   */
  history: (id: string) => `/business-chats/${encodeURIComponent(id)}/history`,
  /** Phase 4 PR-5: the per-conversation return, applied to every conversation a person holds. */
  resumeAll: '/business-chats/resume-all',
  connections: '/business-connections',
} as const;

export const BUSINESS_CHAT_LIST_LIMIT = 50;
/** The detail view shows this many most recent messages; the transcript is bounded by design. */
export const BUSINESS_CHAT_DETAIL_MESSAGES = 100;
/** PR-10: one page of a conversation's history (`BUSINESS_CHAT_ROUTES.history`). */
export const BUSINESS_CHAT_HISTORY_PAGE = 50;
/** PR-10: the longest search text the history accepts. */
export const BUSINESS_CHAT_HISTORY_QUERY_MAX = 100;

/**
 * PR-10 — who spoke, as the thread groups the origins (its filter chips) and as the history
 * searches by. The customer is `INBOUND`. What this bot or Telegram sent by itself
 * (`OWN_ECHO`, `OFFLINE`) is the automatic side; a person speaking for the account (`HUMAN`,
 * `OTHER_BOT`) is the operator side. Every origin is in exactly one group.
 */
export const BUSINESS_MESSAGE_SENDERS = ['customer', 'ai', 'operator'] as const;
export type BusinessMessageSender = (typeof BUSINESS_MESSAGE_SENDERS)[number];

export const BUSINESS_MESSAGE_SENDER_ORIGINS: Readonly<
  Record<BusinessMessageSender, readonly BusinessMessageOrigin[]>
> = {
  customer: ['INBOUND'],
  ai: ['OWN_ECHO', 'OFFLINE'],
  operator: ['HUMAN', 'OTHER_BOT'],
};

export function businessMessageSenderOf(origin: BusinessMessageOrigin): BusinessMessageSender {
  switch (origin) {
    case 'INBOUND':
      return 'customer';
    case 'OWN_ECHO':
    case 'OFFLINE':
      return 'ai';
    case 'HUMAN':
    case 'OTHER_BOT':
      return 'operator';
  }
}

const idempotencyKeySchema = z.string().min(8).max(128);

export const businessChatSendRequestSchema = z.object({
  idempotencyKey: idempotencyKeySchema,
  text: businessTextSchema,
});
export type BusinessChatSendRequest = z.infer<typeof businessChatSendRequestSchema>;

export const businessChatControlRequestSchema = z.object({
  idempotencyKey: idempotencyKeySchema,
});
export type BusinessChatControlRequest = z.infer<typeof businessChatControlRequestSchema>;

/** Conversations returned to the AI by one bulk request (the rest stay for the next one). */
export const BUSINESS_CHAT_RESUME_ALL_LIMIT = 100;

/**
 * Phase 4 PR-5 — «بازگرداندن همه به هوش مصنوعی». Each conversation goes through the SAME
 * `resume` (same permission, audit and idempotency, key `<key>:<conversationId>`). `includeHard`
 * is the operator's explicit choice to also return HARD holds (money, a customer's request for
 * a person, an operator's own takeover, holds from before kinds existed): without it only SOFT
 * holds are returned and the hard ones are counted, never touched.
 */
export const businessChatResumeAllRequestSchema = z.object({
  idempotencyKey: idempotencyKeySchema,
  includeHard: z.boolean(),
});
export type BusinessChatResumeAllRequest = z.infer<typeof businessChatResumeAllRequestSchema>;

export const businessChatResumeAllResponseSchema = z.object({
  resumed: z.number().int().nonnegative(),
  /** Hard holds left alone because `includeHard` was false. */
  skippedHard: z.number().int().nonnegative(),
  /** Conversations that could not be returned (changed meanwhile, refused). */
  failed: z.number().int().nonnegative(),
  /** More candidates remain than `BUSINESS_CHAT_RESUME_ALL_LIMIT`: ask again. */
  more: z.boolean(),
});
export type BusinessChatResumeAllResponse = z.infer<typeof businessChatResumeAllResponseSchema>;

/**
 * The inbox's query. TB10: the list is ordered HANDOFF_REQUIRED first, then by activity,
 * newest first (`businessInboxPriority`), so a conversation waiting for a person is never
 * below a page of conversations the AI holds. The cursor is opaque and names all three
 * keys; one minted before TB10 named two, and is refused rather than read as page one.
 */
export const businessChatListQuerySchema = z.object({
  state: z.enum(BUSINESS_CONVERSATION_STATES).optional(),
  cursor: z.string().max(80).optional(),
});

/**
 * TB10 — the inbox's first sort key: 1 for a conversation waiting for a person, 0 otherwise.
 * The repository's ORDER BY and its index name the same expression (`state =
 * 'HANDOFF_REQUIRED'`); this is that rule for whoever needs it outside SQL.
 */
export function businessInboxPriority(state: BusinessConversationState): 0 | 1 {
  return state === 'HANDOFF_REQUIRED' ? 1 : 0;
}

/**
 * TB10 — since when the customer has been waiting for an answer, or null when nobody owes
 * one: their latest message is not newer than the latest reply a person or the AI
 * delivered. The instant is the OLDEST of the customer's messages from that reply's second
 * on (what the repository reads), falling back to the latest inbound stamp when no such
 * message is held (an edit of an older message counts as the customer speaking again).
 *
 * ONE CLOCK, ONE GRAIN (PR #205 review, S1). Every stamp compared here is Telegram's own
 * `date` — whole seconds: the customer's message, an owner's message typed in Telegram, and
 * (since the review) a reply NEXA delivered, stamped with the `date` Telegram returned for it
 * (the same `date` its OWN_ECHO row carries). So the comparison is made on whole seconds, and
 * a customer message in the SAME second as a reply is UNANSWERED: within one second Telegram
 * does not say which came first, and doubt shows the customer as waiting rather than hiding
 * them. A reply answers the customer only from the second after their message. A stamp from
 * the server's clock (a delivery Telegram's answer gave no date for, or a row stamped before
 * the review) is compared on the same grain.
 *
 * `businessUnansweredSecond` is that grain; the repository's `firstUnansweredAt` reads the
 * same rule in SQL (`m.sent_at >= date_trunc('second', replied)`), and the integration suite
 * pins that the two agree.
 *
 * Activity only, never a resolution (`OQ-TB-09`): a conversation nobody owes an answer is
 * not one the AI "resolved".
 */
export function businessUnansweredSince(conversation: {
  readonly lastInboundAt: Date | null;
  readonly lastHumanAt: Date | null;
  readonly lastAiAt: Date | null;
  readonly firstUnansweredAt: Date | null;
}): Date | null {
  const inbound = conversation.lastInboundAt;
  if (inbound === null) return null;
  const replies = [conversation.lastHumanAt, conversation.lastAiAt].filter(
    (at): at is Date => at !== null,
  );
  const replied = replies.length === 0 ? null : Math.max(...replies.map(businessUnansweredSecond));
  if (replied !== null && businessUnansweredSecond(inbound) < replied) return null;
  const first = conversation.firstUnansweredAt;
  return first !== null && (replied === null || businessUnansweredSecond(first) >= replied)
    ? first
    : inbound;
}

/** The whole Telegram second an instant falls in — the grain `businessUnansweredSince` compares on. */
export function businessUnansweredSecond(at: Date): number {
  return Math.floor(at.getTime() / 1000);
}

const conversationSummarySchema = z.object({
  id: z.string(),
  state: z.enum(BUSINESS_CONVERSATION_STATES),
  takeoverReason: z.enum(BUSINESS_TAKEOVER_REASONS).nullable(),
  /** Never outside `BUSINESS_HANDOFF_WIRE_REASONS`; read `businessHandoffReasonOf` instead. */
  handoffReason: z.enum(BUSINESS_HANDOFF_WIRE_REASONS).nullable(),
  /** The real reason (`businessHandoffWireReason`); see `businessHandoffReasonDetailSchema`. */
  handoffReasonDetail: businessHandoffReasonDetailSchema,
  /**
   * Phase 4 PR-1: how the current person's hold ends (`BUSINESS_HANDOFF_KINDS`); null on
   * AI_ACTIVE and on holds from before the kind. Optional when read (an older replica does not
   * send it) and an unknown value reads as absent.
   */
  handoffKind: z.enum(BUSINESS_HANDOFF_KINDS).nullish().catch(undefined),
  peerTelegramUserId: z.string(),
  customer: z
    .object({ id: z.string(), username: z.string().nullable(), firstName: z.string().nullable() })
    .nullable(),
  connectionStatus: z.enum(BUSINESS_CONNECTION_STATUSES),
  lastMessageAt: z.string().nullable(),
  lastInboundAt: z.string().nullable(),
  /** The latest message's first characters; null once its text is purged or deleted. */
  preview: z.string().nullable(),
  /** TB10: the customer waits for an answer since this instant (`businessUnansweredSince`). */
  unansweredSince: z.string().nullable(),
  /** TB10: the ticket this conversation escalated to (TB7), for the inbox's badge. */
  ticketId: z.string().nullable(),
});
export type BusinessConversationSummary = z.infer<typeof conversationSummarySchema>;

export const businessChatListResponseSchema = z.object({
  conversations: z.array(conversationSummarySchema),
  nextCursor: z.string().nullable(),
  /**
   * Phase 4 PR-5: the support AI's mode as stored, so the inbox says what the AI really does
   * (a conversation held by the AI while the mode is OFF is answered by nobody). Optional when
   * READ (an older replica does not send it).
   */
  aiMode: z.enum(SUPPORT_AI_MODES).optional().catch(undefined),
});
export type BusinessChatListResponse = z.infer<typeof businessChatListResponseSchema>;

const messageViewSchema = z.object({
  id: z.string(),
  origin: z.enum(BUSINESS_MESSAGE_ORIGINS),
  kind: z.enum(BUSINESS_MESSAGE_KINDS),
  /** Null when deleted by Telegram, purged by retention, or not text. */
  text: z.string().nullable(),
  sentAt: z.string(),
  edited: z.boolean(),
  deleted: z.boolean(),
});

/**
 * The outbound origins a Web Admin bundle from BEFORE roadmap A4 accepts: its `origin` is a
 * strict three-value enum, and one value outside it fails the parse of the WHOLE conversation
 * detail. During a rolling update that bundle reads from a new replica, so `origin` on the wire
 * stays inside this set for ever (review of PR #248, CX1).
 */
export const BUSINESS_OUTBOUND_WIRE_ORIGINS = ['OPERATOR', 'ASSIST', 'AUTO'] as const;
export type BusinessOutboundWireOrigin = (typeof BUSINESS_OUTBOUND_WIRE_ORIGINS)[number];

/**
 * The explicit compatibility mapping (CX1, `docs/deployment.md`): a lane origin the old bundle
 * cannot read goes on the wire as the old value closest to what it is.
 *
 * `HANDOFF_NOTICE` → `AUTO`: the notice is a template NEXA sent, not a person's message, so
 * the old bundle labels it automatic — and, like an automatic reply, never offers it as a
 * knowledge proposal. (`OPERATOR` would show a person's message nobody wrote.) Its text is
 * null on the wire (no body is stored), so nothing else about it is misread. The real origin
 * travels beside it in `laneOrigin`, which the old bundle strips and the new one reads.
 */
export function businessOutboundWireOrigin(
  origin: BusinessOutboundOrigin,
): BusinessOutboundWireOrigin {
  return origin === 'HANDOFF_NOTICE' ? 'AUTO' : origin;
}

const outboundViewSchema = z.object({
  id: z.string(),
  /** Never outside `BUSINESS_OUTBOUND_WIRE_ORIGINS`; read `businessOutboundOriginOf` instead. */
  origin: z.enum(BUSINESS_OUTBOUND_WIRE_ORIGINS),
  /**
   * CX1 — the row's real lane origin. Optional when READ (an older replica does not send it),
   * and an origin this bundle does not know reads as absent rather than failing the detail:
   * the same tolerance, in the other direction, that `origin` keeps for the old bundle.
   */
  laneOrigin: z.enum(BUSINESS_OUTBOUND_ORIGINS).optional().catch(undefined),
  state: z.enum(BUSINESS_OUTBOUND_STATES),
  text: z.string().nullable(),
  createdAt: z.string(),
  resolvedAt: z.string().nullable(),
  failureCode: z.string().nullable(),
});
export type BusinessOutboundView = z.infer<typeof outboundViewSchema>;

/** CX1 — who wrote an outbound row, as the new bundle reads it: the real origin when sent. */
export function businessOutboundOriginOf(
  view: Pick<BusinessOutboundView, 'origin' | 'laneOrigin'>,
): BusinessOutboundOrigin {
  return view.laneOrigin ?? view.origin;
}

/**
 * CX1 — the ONE projection of a lane row onto the wire; the controller sends exactly this.
 * Its output parses under the pre-A4 bundle's schema (`tests/unit/business-chat-wire.test.ts`).
 */
export function businessOutboundView(row: {
  readonly id: string;
  readonly origin: BusinessOutboundOrigin;
  readonly state: BusinessOutboundState;
  readonly body: string | null;
  readonly createdAt: Date;
  readonly resolvedAt: Date | null;
  readonly failureCode: string | null;
}): BusinessOutboundView {
  return {
    id: row.id,
    origin: businessOutboundWireOrigin(row.origin),
    laneOrigin: row.origin,
    state: row.state,
    text: row.body,
    createdAt: row.createdAt.toISOString(),
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
    failureCode: row.failureCode,
  };
}

export const businessEscalationViewSchema = z.object({
  id: z.string(),
  /** Never outside `BUSINESS_HANDOFF_WIRE_REASONS`; read `businessHandoffReasonOf` instead. */
  reason: z.enum(BUSINESS_HANDOFF_WIRE_REASONS),
  /** The real reason (`businessHandoffWireReason`); see `businessHandoffReasonDetailSchema`. */
  reasonDetail: businessHandoffReasonDetailSchema,
  /**
   * The AI's short operator-facing note; null when none was produced, or once purged. Roadmap
   * A5: for a handoff decided before the provider was asked (loop, progress, money, provider
   * unavailable, unsupported image, stale), the last useful note the AI wrote in this
   * conversation, so the person picking it up is not starting from nothing.
   */
  summary: z.string().nullable(),
  /**
   * Roadmap A5 — the rest of the safe operator context, from what NEXA already recorded (never
   * the customer's words): the topic and the intent of the latest AI decision in this
   * conversation (a `SupportAiTopic`, pinned by a CHECK; the intent is AI text, purged with the
   * summary), and how many automatic replies the customer received this session (the steps
   * tried). Each null when there is nothing to say.
   */
  // Optional when READ (review of the rolling deploy): an older replica does not send them.
  topic: z.string().nullish(),
  intent: z.string().nullish(),
  stepsTried: z.number().int().min(0).nullish(),
  ticketId: z.string().nullable(),
  ticketOutcome: z.enum(BUSINESS_ESCALATION_TICKET_OUTCOMES),
  createdAt: z.string(),
  /**
   * When an automatic job handed off because the AI failed (`AI_OUTPUT_INVALID`,
   * `AI_UNAVAILABLE`), WHY — the job's failure class and the deciding provider call's safe
   * telemetry. Null for every other handoff. The customer was told nothing different.
   */
  aiFailure: supportAiFailureDiagnosticSchema.nullable(),
  handoffQuality: supportAiHandoffQualitySchema.optional(),
});
export type BusinessEscalationView = z.infer<typeof businessEscalationViewSchema>;

export const businessChatDetailResponseSchema = z.object({
  troubleshooting: supportTroubleshootingOperatorViewSchema.optional(),
  troubleshootingAccount: supportTroubleshootingAccountSchema.optional(),
  conversation: conversationSummarySchema.extend({
    controlEpoch: z.number().int(),
    lastHumanAt: z.string().nullable(),
  }),
  messages: z.array(messageViewSchema),
  outbound: z.array(outboundViewSchema),
  /** TB7: the conversation's handoffs, newest first. */
  escalations: z.array(businessEscalationViewSchema),
  handoffQualityEnabled: z.boolean().optional(),
  /** Phase 4 PR-5: the support AI's stored mode, as on the list. Optional when READ. */
  aiMode: z.enum(SUPPORT_AI_MODES).optional().catch(undefined),
});
export type BusinessChatDetailResponse = z.infer<typeof businessChatDetailResponseSchema>;

/**
 * PR-10 — the history's query. `before` is the id of a message of THIS conversation (the
 * `nextCursor` a previous page returned, or the oldest message the client holds); the page
 * holds the messages strictly older than it, newest first. `q` searches the message text
 * (case-insensitive substring) and `sender` the speaker group, across the WHOLE conversation.
 */
export const businessChatHistoryQuerySchema = z.object({
  before: z.uuid().optional(),
  q: z.string().trim().min(1).max(BUSINESS_CHAT_HISTORY_QUERY_MAX).optional(),
  sender: z.enum(BUSINESS_MESSAGE_SENDERS).optional(),
});
export type BusinessChatHistoryQuery = z.infer<typeof businessChatHistoryQuerySchema>;

export const businessChatHistoryResponseSchema = z.object({
  /** At most `BUSINESS_CHAT_HISTORY_PAGE`, newest first. */
  messages: z.array(messageViewSchema),
  /** The `before` of the next (older) page; null when this page reached the first message. */
  nextCursor: z.string().nullable(),
});
export type BusinessChatHistoryResponse = z.infer<typeof businessChatHistoryResponseSchema>;

export const businessChatControlResponseSchema = z.object({
  state: z.enum(BUSINESS_CONVERSATION_STATES),
  controlEpoch: z.number().int(),
});
export type BusinessChatControlResponse = z.infer<typeof businessChatControlResponseSchema>;

export const businessChatSendResponseSchema = z.object({
  outboundId: z.string(),
  state: z.enum(BUSINESS_OUTBOUND_STATES),
});
export type BusinessChatSendResponse = z.infer<typeof businessChatSendResponseSchema>;

export const businessConnectionViewSchema = z.object({
  id: z.string(),
  botInstanceId: z.string(),
  ownerTelegramUserId: z.string(),
  status: z.enum(BUSINESS_CONNECTION_STATUSES),
  rights: z.array(z.enum(BUSINESS_BOT_RIGHTS)),
  connectedAt: z.string(),
  lastConfirmedAt: z.string(),
});
export const businessConnectionListResponseSchema = z.object({
  connections: z.array(businessConnectionViewSchema),
});
export type BusinessConnectionListResponse = z.infer<typeof businessConnectionListResponseSchema>;
