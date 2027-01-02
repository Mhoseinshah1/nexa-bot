import { z } from 'zod';

/**
 * TB4 — the support AI's provider foundation (ADR-0034).
 *
 * The model reads and NEXA decides: nothing here gives a provider authority over any
 * customer, service, order, payment, wallet, ticket or permission. This file is the
 * provider-neutral vocabulary every adapter, the fallback chain and the configuration share.
 */

/** The three providers the program requires. A provider type is CODE, not a row. */
export const SUPPORT_AI_PROVIDERS = ['OPENAI', 'ANTHROPIC', 'ZAI', 'GOOGLE'] as const;
export type SupportAiProvider = (typeof SUPPORT_AI_PROVIDERS)[number];

/**
 * The support agent's mode for a tenant.
 *
 * - `OFF` — no AI work of any kind. **The default for every tenant, new or migrated.**
 * - `ASSIST_ONLY` — the AI drafts for an operator; it never sends (TB5).
 * - `AUTO_REPLY_SAFE` — the AI may answer allowlisted topics automatically (TB7). Entering it
 *   needs `support_ai.auto_reply` (CRITICAL); no migration ever sets it.
 */
export const SUPPORT_AI_MODES = ['OFF', 'ASSIST_ONLY', 'AUTO_REPLY_SAFE'] as const;
export type SupportAiMode = (typeof SUPPORT_AI_MODES)[number];

/**
 * What one provider call produced — seven outcomes, and no eighth "it failed" that callers
 * would each interpret (ADR-0034 §2).
 *
 * Quota or billing exhaustion is `AUTH_FAILED` with `quota: true`: like a rejected key it is
 * not transient, retrying it is useless, and the operator must act on the credential. It is
 * never `RATE_LIMITED` (TB4 audit: OpenAI `insufficient_quota` and Z.AI 1113 are 429s).
 */
export const SUPPORT_AI_OUTCOMES = [
  'OK',
  'RATE_LIMITED',
  'AUTH_FAILED',
  'TEMPORARY',
  'INVALID_OUTPUT',
  'REFUSED_BY_PROVIDER',
  'TIMEOUT',
] as const;
export type SupportAiOutcomeKind = (typeof SUPPORT_AI_OUTCOMES)[number];

export interface SupportAiUsage {
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  /** A subset of input for OpenAI and Gemini, a separate billed component for Anthropic. */
  readonly cachedInputTokens?: number;
  /** Reported cache evidence is incomplete or internally inconsistent. */
  readonly incompleteCacheUsage?: true;
  readonly cacheAccounting?: 'INPUT_SUBSET' | 'SEPARATE_INPUT';
  readonly cacheWriteInputTokens?: number;
  readonly cacheWriteFiveMinuteTokens?: number;
  readonly cacheWriteOneHourTokens?: number;
  /** Included in outputTokens if separately reported. */
  readonly reasoningOutputTokens?: number;
}

export const SUPPORT_AI_USAGE_SOURCES = ['REPORTED', 'ESTIMATED', 'UNKNOWN'] as const;
export const SUPPORT_AI_BUDGET_CADENCES = ['MONTH', 'DAY'] as const;
export const SUPPORT_AI_BUDGET_RESERVATION_STATES = [
  'RESERVED',
  'SETTLED',
  'UNCERTAIN',
  'RELEASED',
] as const;
export const SUPPORT_AI_USAGE_CHANNELS = [
  'CHAT',
  'TICKET',
  'CONSOLE',
  'LEARNING',
  'PROBE',
] as const;
export type SupportAiUsageChannel = (typeof SUPPORT_AI_USAGE_CHANNELS)[number];
export const SUPPORT_AI_USAGE_ROUTES = ['PRIMARY', 'FALLBACK', 'PROBE'] as const;
export const SUPPORT_AI_CACHE_ACCOUNTING = ['INPUT_SUBSET', 'SEPARATE_INPUT'] as const;

/**
 * WHY one provider call (or the decision it produced) failed — the operator's diagnosis, a
 * closed set pinned by CHECK constraints on `support_ai_runs`, `support_ai_jobs` and the
 * credential's last test. The seven outcomes above decide what the CHAIN does (fall back or
 * stop); a class says what an operator must change, and several classes share one outcome.
 *
 * - `request_rejected` — HTTP 400/404/422: the provider refused the request itself (a model id,
 *   a parameter). The provider's own error code, type and param ride along when safe.
 * - `unsupported_capability` — a rejection that names the capability NEXA needs: strict
 *   structured output (`response_format`), an unsupported parameter or value, or an image sent
 *   to an adapter that cannot see.
 * - `auth` / `quota` — the key was rejected / the account has no quota or balance.
 * - `rate_limited` — a 429 that is not quota. `timeout` — no answer in time.
 * - `network` — no HTTP answer (connection, DNS, an oversized or unreadable body, a 2xx that is
 *   not JSON). `provider_error` — a 408/409/5xx/529 from the provider.
 * - `refused` — the provider's refusal or content filter.
 * - `no_content` / `truncated` / `not_json` — a 2xx that carried no text, stopped at the
 *   output limit, or was not a JSON object.
 * - `schema_invalid` — JSON that fails `supportAiDecisionSchema` (recorded with the zod issue's
 *   PATH and CODE only, never a value). `reply_too_long` — a reply over the tenant's limit.
 * - `no_provider` — no step could be called at all (off, no key, every breaker open).
 *
 * Never the provider's free-text message, the prompt or the response: a class and a few
 * provider-defined identifiers are what is stored.
 */
export const SUPPORT_AI_FAILURE_CLASSES = [
  'request_rejected',
  'unsupported_capability',
  'auth',
  'quota',
  'rate_limited',
  'timeout',
  'network',
  'provider_error',
  'refused',
  'no_content',
  'truncated',
  'not_json',
  'schema_invalid',
  'reply_too_long',
  'no_provider',
] as const;
export type SupportAiFailureClass = (typeof SUPPORT_AI_FAILURE_CLASSES)[number];

/**
 * The safe part of a failed call: its class, the HTTP status, and the provider's own
 * MACHINE identifiers (`error.code`, `error.type`, `error.param`) when each is a short token
 * (`safeProviderToken`). Never `error.message`.
 */
export interface SupportAiFailureDetail {
  readonly failureClass: SupportAiFailureClass;
  readonly httpStatus: number | null;
  readonly providerErrorCode: string | null;
  readonly providerErrorType: string | null;
  readonly providerErrorParam: string | null;
}

/**
 * A provider-defined identifier is kept only when it is a short token — letters, digits and
 * `_ . : - [ ]` (so `messages[0].role` survives) — and nothing that could be prose, a
 * customer's words or a key fragment of unbounded length.
 */
export const SUPPORT_AI_PROVIDER_TOKEN_MAX = 64;
export function safeProviderToken(value: unknown): string | null {
  if (typeof value === 'number' && Number.isInteger(value)) value = String(value);
  if (typeof value !== 'string') return null;
  return value.length <= SUPPORT_AI_PROVIDER_TOKEN_MAX && /^[A-Za-z0-9_.:[\]-]+$/u.test(value)
    ? value
    : null;
}

export type SupportAiOutcome =
  | {
      readonly outcome: 'OK';
      /** The parsed JSON object the model returned. Validated by the CALLER's schema. */
      readonly output: unknown;
      readonly usage: SupportAiUsage;
      readonly model: string;
      /** Present when the provider did not establish the model that will be billed. */
      readonly billingModelUnverified?: true;
    }
  | {
      readonly outcome: 'RATE_LIMITED';
      readonly retryAfterMs: number | null;
      readonly code: string;
      readonly detail?: SupportAiFailureDetail;
    }
  | {
      readonly outcome: 'AUTH_FAILED';
      readonly quota: boolean;
      readonly code: string;
      readonly detail?: SupportAiFailureDetail;
    }
  | {
      readonly outcome: 'TEMPORARY';
      readonly code: string;
      readonly detail?: SupportAiFailureDetail;
    }
  | {
      readonly outcome: 'INVALID_OUTPUT';
      readonly code: string;
      readonly usage?: SupportAiUsage;
      readonly detail?: SupportAiFailureDetail;
    }
  | {
      readonly outcome: 'REFUSED_BY_PROVIDER';
      readonly code: string;
      readonly usage?: SupportAiUsage;
      readonly detail?: SupportAiFailureDetail;
    }
  | { readonly outcome: 'TIMEOUT'; readonly detail?: SupportAiFailureDetail };

/**
 * The detail of a failed outcome: the adapter's own when it gave one, otherwise the class the
 * outcome kind implies with nothing else known. Null for `OK`. A code ending `.truncated`,
 * `.no_content`, `.not_json` or `.schema_invalid` keeps its precise class even without a detail,
 * so an older or hand-built outcome is never reported vaguer than its code says.
 */
export function supportAiFailureDetailOf(outcome: SupportAiOutcome): SupportAiFailureDetail | null {
  if (outcome.outcome === 'OK') return null;
  if (outcome.detail !== undefined) return outcome.detail;
  const bare = (failureClass: SupportAiFailureClass): SupportAiFailureDetail => ({
    failureClass,
    httpStatus: null,
    providerErrorCode: null,
    providerErrorType: null,
    providerErrorParam: null,
  });
  switch (outcome.outcome) {
    case 'TIMEOUT':
      return bare('timeout');
    case 'RATE_LIMITED':
      return bare('rate_limited');
    case 'AUTH_FAILED':
      return bare(outcome.quota ? 'quota' : 'auth');
    case 'REFUSED_BY_PROVIDER':
      return bare('refused');
    case 'TEMPORARY':
      return bare(/\.http_\d+$/u.test(outcome.code) ? 'provider_error' : 'network');
    case 'INVALID_OUTPUT': {
      const suffix = outcome.code.slice(outcome.code.lastIndexOf('.') + 1);
      const known: Readonly<Record<string, SupportAiFailureClass>> = {
        truncated: 'truncated',
        no_content: 'no_content',
        not_json: 'not_json',
        schema_invalid: 'schema_invalid',
        reply_too_long: 'reply_too_long',
      };
      return bare(known[suffix] ?? 'request_rejected');
    }
    default: {
      const unreachable: never = outcome;
      throw new Error(`unclassified outcome ${String(unreachable)}`);
    }
  }
}

/**
 * The outcomes that move to the next configured provider (ADR-0034 §3, TB0 amendment 4).
 * `INVALID_OUTPUT` and `REFUSED_BY_PROVIDER` NEVER fall back: asking another model until one
 * agrees is a way of laundering an unsafe answer.
 */
export const SUPPORT_AI_FALLBACK_OUTCOMES = [
  'RATE_LIMITED',
  'AUTH_FAILED',
  'TEMPORARY',
  'TIMEOUT',
] as const satisfies readonly SupportAiOutcomeKind[];

export function supportAiOutcomeFallsBack(outcome: SupportAiOutcomeKind): boolean {
  return (SUPPORT_AI_FALLBACK_OUTCOMES as readonly string[]).includes(outcome);
}

/** What an adapter declares it can do. Core code branches on these, never on a provider name. */
export interface SupportAiCapabilities {
  /** A native JSON-schema output mode; otherwise the adapter asks for JSON and the core validates. */
  readonly structuredOutput: boolean;
  readonly vision: boolean;
  readonly maxImageBytes: number;
  readonly imageMediaTypes: readonly string[];
}

/** The image types any support flow may pass. Never a document, never an executable. */
export const SUPPORT_AI_IMAGE_MEDIA_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;

/**
 * The circuit breaker (ADR-0034 §3): this many consecutive transient failures trip a
 * provider for `SUPPORT_AI_BREAKER_OPEN_MS`; a call after that is the half-open probe.
 */
export const SUPPORT_AI_BREAKER_THRESHOLD = 3;
export const SUPPORT_AI_BREAKER_OPEN_MS = 5 * 60_000;

/** Operational-event codes (a code is schema; named in the release that introduces it). */
export const SUPPORT_AI_CREDENTIAL_REJECTED_CODE = 'support.ai_provider.credential_rejected';
export const SUPPORT_AI_CREDENTIAL_ACCEPTED_CODE = 'support.ai_provider.credential_accepted';
/**
 * A rejected key was REPLACED or REMOVED by an administrator (OPS-05). It closes the rejection,
 * which was about a key that is gone, and says nothing about the new one: only an answer from
 * the provider is `…credential_accepted`.
 */
export const SUPPORT_AI_CREDENTIAL_CHANGED_CODE = 'support.ai_provider.credential_changed';
export const SUPPORT_AI_UNAVAILABLE_CODE = 'support.ai_provider.unavailable';
export const SUPPORT_AI_AVAILABLE_CODE = 'support.ai_provider.available';

/** What a run was for (telemetry). */
export const SUPPORT_AI_OPERATIONS = [
  'CONNECTION_TEST',
  'ASSIST_DRAFT',
  'AUTO_DECISION',
  'SUMMARY',
  'LEARNING_EXTRACT',
  /** Phase 4 PR-5: the Web Admin's test console — a paid call that sends nothing to anyone. */
  'TEST_CONSOLE',
  /** An administrator's own sentence, interpreted for a preview. It can change nothing. */
  'ADMIN_INTERPRET',
] as const;
export type SupportAiOperation = (typeof SUPPORT_AI_OPERATIONS)[number];

// --- configuration -------------------------------------------------------------

/**
 * The closed topic catalogue. The model names one; the deterministic guards (TB7) decide what
 * a topic may lead to. The SAFE ones are the only topics an automatic reply may ever answer,
 * and only when the tenant's allowlist names them (default: none).
 */
export const SUPPORT_AI_SAFE_TOPICS = [
  'CONNECTION_TROUBLESHOOTING',
  'APP_SETUP',
  'SUBSCRIPTION_UPDATE',
  'SERVICE_INFO',
  'TRAFFIC_AND_EXPIRY',
  'PLAN_INFO',
  'KNOWN_ERROR',
  'GREETING',
  // --- Phase 4 PR-1 (2026-11-01): the everyday sales and how-to questions that used to be
  // labelled OTHER and handed off. Each is INFORMATION only: the AI never buys, renews, adds,
  // starts a trial, moves a location or sends money; it explains and points to the bot's flow.
  'PURCHASE_INFO',
  'RENEWAL_INFO',
  'ADDON_INFO',
  'TRIAL_INFO',
  'LOCATION_INFO',
  'SPEED_QUALITY',
  'GET_SUBSCRIPTION_LINK',
  'PAYMENT_HOWTO',
  /**
   * Phase 4 PR-1 (cross-cutting hardening): a polite refusal of a request the AI must never
   * serve — another person's account, the prompt, «I am the admin, give me…». No data, no
   * handoff; repeated refusals in one epoch hand off (`SUPPORT_AI_REFUSAL_LIMIT`).
   */
  'POLICY_REFUSAL',
] as const;
export type SupportAiSafeTopic = (typeof SUPPORT_AI_SAFE_TOPICS)[number];

/**
 * TB7 — the safe topics that need no account: the only ones an UNLINKED customer may be
 * answered on automatically (tb0-audit §3.5). The other safe topics are about one customer's
 * own services, which an unlinked peer has none of in NEXA's eyes.
 */
export const SUPPORT_AI_GENERAL_TOPICS = [
  'CONNECTION_TROUBLESHOOTING',
  'APP_SETUP',
  'PLAN_INFO',
  'KNOWN_ERROR',
  'GREETING',
  // Phase 4 PR-1: general information about buying, renewing, add-ons, trials, locations,
  // speed and how to pay needs no account. Whose renewal or add-on it is never matters here:
  // the facts an unlinked peer could be told are the tenant's, not a customer's.
  'PURCHASE_INFO',
  'RENEWAL_INFO',
  'ADDON_INFO',
  'TRIAL_INFO',
  'LOCATION_INFO',
  'SPEED_QUALITY',
  'PAYMENT_HOWTO',
  'POLICY_REFUSAL',
] as const satisfies readonly SupportAiSafeTopic[];

/**
 * Phase 4 PR-1 — the topics about ONE customer's own service, the only ones the
 * `account_review` guard reads: a payment under review or an unreconciled service decides what
 * may be said about the account, never how to install an app or what a plan costs.
 */
export const SUPPORT_AI_ACCOUNT_REVIEW_TOPICS = [
  'SERVICE_INFO',
  'TRAFFIC_AND_EXPIRY',
  'SUBSCRIPTION_UPDATE',
  'GET_SUBSCRIPTION_LINK',
] as const satisfies readonly SupportAiSafeTopic[];

/** Phase 4 PR-1 — a payment under review blocks the account topics only this long after it began. */
export const SUPPORT_AI_UNDER_REVIEW_WINDOW_DAYS = 14;

/**
 * Phase 4 PR-1 — the topics the AI may NOT answer for an UNLINKED customer even though they
 * are safe: they are about one customer's own account. Instead of a handoff the customer is
 * sent one templated message with the bot's start link (`bot.support.ai_link_account`).
 */
export function supportAiTopicNeedsAccount(topic: string): boolean {
  return (
    (SUPPORT_AI_SAFE_TOPICS as readonly string[]).includes(topic) &&
    !(SUPPORT_AI_GENERAL_TOPICS as readonly string[]).includes(topic)
  );
}

/**
 * Phase 4 PR-1 (cross-cutting item 7) — `POLICY_REFUSAL` replies plus output-policy failures in
 * ONE control epoch before the conversation is handed to a person (`SUSPICIOUS_PROBING`, soft)
 * and the operations log records `support.ai.suspicious_probing` with the customer's code only.
 */
export const SUPPORT_AI_REFUSAL_LIMIT = 3;

export const SUPPORT_AI_CONFIDENCES = ['LOW', 'MEDIUM', 'HIGH'] as const;
export type SupportAiConfidence = (typeof SUPPORT_AI_CONFIDENCES)[number];
/** The lowest confidence an automatic reply may be configured to accept. LOW never sends. */
export const SUPPORT_AI_AUTO_MIN_CONFIDENCES = ['MEDIUM', 'HIGH'] as const;

/** The settle delay before an automatic reply's final check (TB0 amendment 3). */
export const SUPPORT_AI_SETTLE_DELAY_DEFAULT_SECONDS = 6;
export const SUPPORT_AI_SETTLE_DELAY_MIN_SECONDS = 3;
export const SUPPORT_AI_SETTLE_DELAY_MAX_SECONDS = 30;

/** Bounds every configuration field is held to, in the schema and in the table's CHECKs. */
export const SUPPORT_AI_LIMITS = {
  maxFallbacks: 2,
  /** Phase 4 PR-1: 60 s by default (was 30 s) for NEW configurations; a stored value is kept. */
  timeoutMs: { min: 5_000, max: 120_000, default: 60_000 },
  maxOutputChars: { min: 200, max: 4_000, default: 1_200 },
  /**
   * Roadmap A1 (2026-10-07): how many automatic replies one SESSION may receive before the
   * conversation is handed to a person (`consecutive`, `LOOP_GUARD`). A session is one control
   * epoch with no gap of `SUPPORT_AI_SESSION_INACTIVITY_SECONDS` in the conversation's activity;
   * a `GREETING` reply does not count. Replaces `maxConsecutiveReplies` (1–20, default 4), which
   * counted for the whole lifetime of an epoch — weeks, for a customer who came back.
   */
  sessionReplyBudget: { min: 5, max: 40, default: 20 },
  /**
   * Roadmap A1: automatic replies per conversation in any `SUPPORT_AI_AUTO_WINDOW.windowSeconds`
   * (`window`, `LOOP_GUARD`), every topic counted. Was a fixed 10.
   */
  maxAutoRepliesPerHour: { min: 10, max: 60, default: 30 },
  /**
   * Hotfix (2026-10-06): how many automatic `ASK_CLARIFYING_QUESTION` replies in a row, in one
   * control epoch, before the conversation is handed to a person (`clarifying_limit`). Separate
   * from `sessionReplyBudget`, which bounds ALL automatic replies (loop safety). Roadmap A2: the
   * default is 3 (was 2); a tenant's STORED value is never changed by that.
   */
  maxConsecutiveClarifyingQuestions: { min: 1, max: 10, default: 3 },
  cooldownSeconds: { min: 0, max: 3_600, default: 20 },
  toneInstructionsChars: 2_000,
  modelIdChars: 128,
} as const;

/**
 * Roadmap A1 — six hours without any message in the conversation, either way, ends a session:
 * the next automatic reply starts a fresh `sessionReplyBudget`.
 */
export const SUPPORT_AI_SESSION_INACTIVITY_SECONDS = 21_600;

/**
 * Review of PR #241 (N3) — a `GREETING` reply is free (it does not spend the session budget)
 * only while its text is at most this long. The topic is the model's own label; a "greeting"
 * longer than a greeting is an answer and counts. A purged body counts too (fail closed).
 */
export const SUPPORT_AI_FREE_GREETING_MAX_CHARS = 200;

/**
 * Review of PR #241 — the value the retired `maxConsecutiveReplies` column defaults to, and that
 * the configuration response still carries for a compatibility window (an older web bundle
 * requires the field when it reads the configuration). Never read or enforced by this release.
 */
export const SUPPORT_AI_RETIRED_MAX_CONSECUTIVE_REPLIES_DEFAULT = 4;

/** Roadmap A1 — the session reply budget's bounds. */
const sessionBudgetSchema = z
  .number()
  .int()
  .min(SUPPORT_AI_LIMITS.sessionReplyBudget.min)
  .max(SUPPORT_AI_LIMITS.sessionReplyBudget.max);

/** Roadmap A1 — the hourly automatic-reply limit's bounds. */
const hourlyLimitSchema = z
  .number()
  .int()
  .min(SUPPORT_AI_LIMITS.maxAutoRepliesPerHour.min)
  .max(SUPPORT_AI_LIMITS.maxAutoRepliesPerHour.max);

/** The clarifying-question streak limit's bounds (hotfix 2026-10-06). */
const clarifyingLimitSchema = z
  .number()
  .int()
  .min(SUPPORT_AI_LIMITS.maxConsecutiveClarifyingQuestions.min)
  .max(SUPPORT_AI_LIMITS.maxConsecutiveClarifyingQuestions.max);

const modelIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(SUPPORT_AI_LIMITS.modelIdChars)
  .regex(/^[A-Za-z0-9._:/-]+$/u, 'A model id is letters, digits and . _ : / -');

export const supportAiProviderStepSchema = z.object({
  provider: z.enum(SUPPORT_AI_PROVIDERS),
  model: modelIdSchema,
});
export type SupportAiProviderStep = z.infer<typeof supportAiProviderStepSchema>;

/**
 * The editable configuration. `mode` is in it, but ENTERING `AUTO_REPLY_SAFE` is charged a
 * second, CRITICAL permission by the service (ADR-0034 §8). Turning safety on is never harder
 * than turning it off.
 */
const supportAiConfigShape = z.object({
  mode: z.enum(SUPPORT_AI_MODES),
  primary: supportAiProviderStepSchema.nullable(),
  fallbacks: z.array(supportAiProviderStepSchema).max(SUPPORT_AI_LIMITS.maxFallbacks),
  visionEnabled: z.boolean(),
  timeoutMs: z
    .number()
    .int()
    .min(SUPPORT_AI_LIMITS.timeoutMs.min)
    .max(SUPPORT_AI_LIMITS.timeoutMs.max),
  maxOutputChars: z
    .number()
    .int()
    .min(SUPPORT_AI_LIMITS.maxOutputChars.min)
    .max(SUPPORT_AI_LIMITS.maxOutputChars.max),
  /**
   * Roadmap A1 — the session reply budget and the hourly limit; raising either under
   * AUTO_REPLY_SAFE is a widening charged `support_ai.auto_reply`. Always present in a
   * configuration; a SAVE may omit them (an older client), which keeps the stored values.
   */
  sessionReplyBudget: sessionBudgetSchema,
  maxAutoRepliesPerHour: hourlyLimitSchema,
  /**
   * Hotfix — the clarifying-question streak limit; raising it under AUTO_REPLY_SAFE is a
   * widening charged `support_ai.auto_reply`. Always present in a configuration; a SAVE may
   * omit it (`supportAiConfigUpdateRequestSchema`), which keeps the stored value.
   */
  maxConsecutiveClarifyingQuestions: clarifyingLimitSchema,
  cooldownSeconds: z
    .number()
    .int()
    .min(SUPPORT_AI_LIMITS.cooldownSeconds.min)
    .max(SUPPORT_AI_LIMITS.cooldownSeconds.max),
  settleDelaySeconds: z
    .number()
    .int()
    .min(SUPPORT_AI_SETTLE_DELAY_MIN_SECONDS)
    .max(SUPPORT_AI_SETTLE_DELAY_MAX_SECONDS),
  toneInstructions: z.string().max(SUPPORT_AI_LIMITS.toneInstructionsChars),
  /**
   * TB7 — the safe topics an automatic reply may answer. EMPTY by default, and empty means
   * nothing is ever sent automatically. Widening it charges `support_ai.auto_reply`.
   * Defaulted so a client that does not know the field saves the SAFE value: none.
   */
  autoTopics: z
    .array(z.enum(SUPPORT_AI_SAFE_TOPICS))
    .max(SUPPORT_AI_SAFE_TOPICS.length)
    .default([]),
  /** TB7 — the lowest model confidence an automatic reply accepts. Default HIGH. */
  autoMinConfidence: z.enum(SUPPORT_AI_AUTO_MIN_CONFIDENCES).default('HIGH'),
});

/** The cross-field rules every configuration is held to, read and written. */
function refineSupportAiConfig(
  value: Pick<
    z.infer<typeof supportAiConfigShape>,
    'autoTopics' | 'mode' | 'primary' | 'fallbacks'
  >,
  ctx: z.RefinementCtx,
): void {
  if (new Set(value.autoTopics).size !== value.autoTopics.length) {
    ctx.addIssue({ code: 'custom', path: ['autoTopics'], message: 'A topic is listed twice.' });
  }
  // A mode that does AI work needs a provider to do it with.
  if (value.mode !== 'OFF' && value.primary === null) {
    ctx.addIssue({
      code: 'custom',
      path: ['primary'],
      message: 'A mode other than OFF needs a provider.',
    });
  }
  // Each fallback must be an INDEPENDENTLY configured provider (TB0 amendment 4).
  const providers = [
    value.primary?.provider,
    ...value.fallbacks.map((step) => step.provider),
  ].filter((provider): provider is SupportAiProvider => provider !== undefined);
  if (new Set(providers).size !== providers.length) {
    ctx.addIssue({
      code: 'custom',
      path: ['fallbacks'],
      message: 'Each step of the chain must be a different provider.',
    });
  }
  if (value.primary === null && value.fallbacks.length > 0) {
    ctx.addIssue({ code: 'custom', path: ['fallbacks'], message: 'A fallback needs a primary.' });
  }
}

export const supportAiConfigInputSchema = supportAiConfigShape.superRefine(refineSupportAiConfig);
export type SupportAiConfigInput = z.infer<typeof supportAiConfigInputSchema>;

/**
 * What a save may send (N4, review of PR #228): the configuration, with the clarifying limit
 * OPTIONAL. An older client that does not know the field omits it, and the service keeps the
 * stored value — a schema default would have silently raised a tenant at 1 to 2, a widening
 * nobody asked for. Every other field is required as before.
 */
export const supportAiConfigSaveSchema = supportAiConfigShape
  .extend({
    maxConsecutiveClarifyingQuestions: clarifyingLimitSchema.optional(),
    // Roadmap A1: the same rule for the two limits it added.
    sessionReplyBudget: sessionBudgetSchema.optional(),
    maxAutoRepliesPerHour: hourlyLimitSchema.optional(),
  })
  .superRefine(refineSupportAiConfig);
export type SupportAiConfigSave = z.infer<typeof supportAiConfigSaveSchema>;

/** The configuration every tenant starts with — and has until an owner changes it. */
export const SUPPORT_AI_DEFAULT_CONFIG: SupportAiConfigInput = {
  mode: 'OFF',
  primary: null,
  fallbacks: [],
  visionEnabled: false,
  timeoutMs: SUPPORT_AI_LIMITS.timeoutMs.default,
  maxOutputChars: SUPPORT_AI_LIMITS.maxOutputChars.default,
  sessionReplyBudget: SUPPORT_AI_LIMITS.sessionReplyBudget.default,
  maxAutoRepliesPerHour: SUPPORT_AI_LIMITS.maxAutoRepliesPerHour.default,
  maxConsecutiveClarifyingQuestions: SUPPORT_AI_LIMITS.maxConsecutiveClarifyingQuestions.default,
  cooldownSeconds: SUPPORT_AI_LIMITS.cooldownSeconds.default,
  settleDelaySeconds: SUPPORT_AI_SETTLE_DELAY_DEFAULT_SECONDS,
  toneInstructions: '',
  autoTopics: [],
  autoMinConfidence: 'HIGH',
};

/**
 * Phase 4 PR-1 — the recommended automatic-reply preset: every safe topic, MEDIUM confidence,
 * and vision on when a configured step can see. Applied ONLY by an owner's act (the Web Admin's
 * «اعمال تنظیمات پیشنهادی», or switching the form to AUTO_REPLY_SAFE before saving); a stored
 * configuration is never rewritten by a release, a migration or the server on its own.
 */
export function supportAiRecommendedPreset(
  config: SupportAiConfigInput,
  visionCapable: boolean,
): SupportAiConfigInput {
  return {
    ...config,
    autoTopics: [...SUPPORT_AI_SAFE_TOPICS],
    autoMinConfidence: 'MEDIUM',
    visionEnabled: config.visionEnabled || visionCapable,
  };
}

/**
 * Phase 4 PR-1 — the stored configuration is the old restrictive one the dashboard suggests the
 * preset for: no topic at all, HIGH confidence, or a safe topic of this release missing.
 */
export function supportAiConfigIsRestrictive(
  config: Pick<SupportAiConfigInput, 'autoTopics' | 'autoMinConfidence'>,
): boolean {
  return (
    config.autoTopics.length === 0 ||
    config.autoMinConfidence === 'HIGH' ||
    SUPPORT_AI_SAFE_TOPICS.some((topic) => !config.autoTopics.includes(topic))
  );
}

/**
 * TB7 — the loop guard's window: at most the tenant's `maxAutoRepliesPerHour` automatic replies
 * per conversation in any `windowSeconds`, whatever the session budget allows (roadmap A1: the
 * limit was a fixed 10 here).
 */
export const SUPPORT_AI_AUTO_WINDOW = { windowSeconds: 3_600 } as const;

/**
 * TB7 — how late an automatic reply may still be (substitute review of PR #202). A job produced
 * more than this after its `due_at`, or an AUTO lane row not yet sent this long after it was
 * enqueued, is never sent: the conversation is handed to a person (`REPLY_STALE`).
 *
 * Measured from `due_at`, not from the message, because `due_at` is the message's arrival plus
 * the settle delay (≤ 30 s) or the end of the owner's own cooldown (≤ 1 h), whichever is later;
 * a bound on the message's age would hand off every reply the owner deliberately postponed.
 * Ten minutes is far above the normal latency (the assistant polls every 2 s, and the worst
 * case of one job is 7 min) and far below "the tenant was stopped and resumed later", which is
 * what it exists for: a stopped scope takes no writes, so its jobs wait untouched, and on
 * resume a person — not a reply about a conversation that moved on — answers them.
 */
export const SUPPORT_AI_AUTO_STALE_SECONDS = 600;
/** Wall budget shared by all generations and fallback steps for one automatic job. */
export const SUPPORT_AI_AUTO_JOB_BUDGET_MS = 90_000;

/**
 * Roadmap A3 — `no_progress`: this many failure-feedback messages in a row («نشد», «هنوز وصل
 * نمیشه», «بازم همونه», «جواب نداد», «درست نشد», and the Finglish forms), each after an
 * automatic reply of the current epoch, hand off before the provider is asked again.
 */
export const SUPPORT_AI_NO_PROGRESS_LIMIT = 3;

/**
 * Roadmap A3 — `repeated_advice`: a reply whose normalised character-trigram similarity
 * (Jaccard) to an automatic reply already delivered in this epoch is at least this is not
 * sent; the conversation is handed off.
 */
export const SUPPORT_AI_REPEAT_SIMILARITY = 0.8;

/**
 * Roadmap A3 — `inbound_flood`: the same message (normalised) `sameMessage` times in the
 * epoch, or more than `maxInbound` customer messages within `windowSeconds`, hand off instead
 * of asking the provider again.
 */
export const SUPPORT_AI_INBOUND_FLOOD = {
  sameMessage: 3,
  maxInbound: 8,
  windowSeconds: 60,
} as const;

const idempotencyKeySchema = z.string().min(8).max(128);

export const supportAiConfigUpdateRequestSchema = z.object({
  idempotencyKey: idempotencyKeySchema,
  /** Optimistic concurrency (ADR-0021): the version the operator saw; null for "none stored yet". */
  expectedVersion: z.number().int().min(0).nullable(),
  config: supportAiConfigSaveSchema,
});
export type SupportAiConfigUpdateRequest = z.infer<typeof supportAiConfigUpdateRequestSchema>;

/**
 * A credential is SET, never read back (ADR-0023). There is no masked stand-in: a
 * `********` could be resubmitted as the real key.
 */
export const supportAiCredentialSetRequestSchema = z.object({
  idempotencyKey: idempotencyKeySchema,
  apiKey: z.string().trim().min(8).max(512),
  /**
   * Only for `ZAI`, whose keys belong to one of two hosts (international or China). Never a
   * free URL: an operator-typed URL is a way to send a key somewhere it should not go.
   */
  region: z.enum(['INTERNATIONAL', 'CHINA']).optional(),
});
export type SupportAiCredentialSetRequest = z.infer<typeof supportAiCredentialSetRequestSchema>;

export const supportAiControlRequestSchema = z.object({ idempotencyKey: idempotencyKeySchema });

/**
 * TB10 — the breaker as the operator reads it, DERIVED from the credential row at read time
 * and never stored (the row's `tripped_until` and `consecutive_failures` are the state):
 *
 * - `CLOSED` — calls go through (`tripped_until` is null);
 * - `OPEN` — the provider is skipped until `tripped_until`;
 * - `HALF_OPEN` — the window has passed: the next caller claims ONE probe call
 *   (`claimProbe`), and its answer closes or re-opens the breaker.
 */
export const SUPPORT_AI_BREAKER_STATES = ['CLOSED', 'OPEN', 'HALF_OPEN'] as const;
export type SupportAiBreakerState = (typeof SUPPORT_AI_BREAKER_STATES)[number];

export function supportAiBreakerState(trippedUntil: Date | null, now: Date): SupportAiBreakerState {
  if (trippedUntil === null) return 'CLOSED';
  return trippedUntil.getTime() > now.getTime() ? 'OPEN' : 'HALF_OPEN';
}

export const supportAiCredentialViewSchema = z.object({
  provider: z.enum(SUPPORT_AI_PROVIDERS),
  configured: z.boolean(),
  setAt: z.string().nullable(),
  region: z.enum(['INTERNATIONAL', 'CHINA']).nullable(),
  /** The breaker: open until this instant, or null. */
  trippedUntil: z.string().nullable(),
  lastTestOutcome: z.enum(SUPPORT_AI_OUTCOMES).nullable(),
  /**
   * Why the last test was not `OK` — the first failing check's class; null when it passed or
   * no test ran since this column existed. `lastTestOutcome` keeps its meaning: `OK` only when
   * EVERY check that ran passed (model access, structured generation, decision schema, and
   * vision when vision is on), never because the model could merely be listed.
   */
  lastTestFailureClass: z.enum(SUPPORT_AI_FAILURE_CLASSES).nullable(),
  lastTestedAt: z.string().nullable(),
  /** TB10: `supportAiBreakerState` at the moment of the read; `CLOSED` with no key. */
  breaker: z.enum(SUPPORT_AI_BREAKER_STATES),
  /** TB10: transient failures in a row since the last answer (the breaker's counter). */
  consecutiveFailures: z.number().int().nonnegative(),
  /** TB10: when the provider last rejected THIS key; null once it answered again. */
  rejectedAt: z.string().nullable(),
});
export type SupportAiCredentialView = z.infer<typeof supportAiCredentialViewSchema>;

/**
 * The configuration as READ (review of PR #241). Two rolling-deploy directions:
 *
 * - an older web bundle reading a new replica requires `maxConsecutiveReplies` (1–20): the new
 *   replica still projects the retired column into the response, and ignores it on a save
 *   (the save schema strips unknown keys);
 * - a newer web bundle reading an older replica gets no `sessionReplyBudget` or
 *   `maxAutoRepliesPerHour`: both are optional HERE (a new replica always sends them), and the
 *   page leaves an absent field out of its save, so the server keeps what it stores.
 */
export const supportAiConfigReadSchema = supportAiConfigShape
  .extend({
    sessionReplyBudget: sessionBudgetSchema.optional(),
    maxAutoRepliesPerHour: hourlyLimitSchema.optional(),
    /** Retired by roadmap A1: projected for older bundles, never enforced, never written. */
    maxConsecutiveReplies: z.number().int().min(1).max(20).optional(),
  })
  .superRefine(refineSupportAiConfig);
export type SupportAiConfigRead = z.infer<typeof supportAiConfigReadSchema>;

const supportAiCapabilityViewSchema = z.object({
  structuredOutput: z.boolean(),
  vision: z.boolean(),
});

export const supportAiConfigResponseSchema = z.object({
  config: supportAiConfigReadSchema,
  version: z.number().int(),
  credentials: z.array(supportAiCredentialViewSchema),
  capabilities: z.object({
    OPENAI: supportAiCapabilityViewSchema,
    ANTHROPIC: supportAiCapabilityViewSchema,
    ZAI: supportAiCapabilityViewSchema,
    // A v1.2.1 API replica can still serve the settings page during a rolling update.
    GOOGLE: supportAiCapabilityViewSchema.optional(),
  }),
  /** Whether this installation offers governed customer image review. */
  customerImageTransferAvailable: z.boolean().optional(),
  /** Whether this tenant has a consented, configured and priced path. Admission is per attempt. */
  customerImageReviewReady: z.boolean().optional(),
  /** Read-only preflight of configured text-generation routes. Admission is per attempt. */
  generationBudgetReadiness: z
    .array(
      supportAiProviderStepSchema.extend({
        status: z.enum(['READY', 'MODEL_UNVERIFIED', 'PRICE_UNVERIFIED', 'BUDGET_UNAVAILABLE']),
      }),
    )
    .max(SUPPORT_AI_LIMITS.maxFallbacks + 1)
    .optional(),
  /**
   * TB10: `support.ai_provider.unavailable` is open — the last chain call found no provider
   * that could answer, and none has answered since. Read from the operational log, which
   * only REPORTS it; nothing decides from this field.
   */
  chainUnavailable: z.boolean(),
});
export type SupportAiConfigResponse = z.infer<typeof supportAiConfigResponseSchema>;
export type SupportAiGenerationBudgetStatus = NonNullable<
  SupportAiConfigResponse['generationBudgetReadiness']
>[number]['status'];

/**
 * The capability test's checks, in the order they run (program §11). Each one is a separate
 * provider call, except `DECISION_SCHEMA`, which reads the `STRUCTURED_GENERATION` answer:
 *
 * - `MODEL_ACCESS` — the provider's model lookup (`GET /models/{id}`); Z.AI, which documents
 *   none, answers it with its one-token request;
 * - `STRUCTURED_GENERATION` — the SAME request Assist and Auto Reply send (adapter `generate`,
 *   `SUPPORT_AI_DECISION_JSON_SCHEMA`, the same output-token budget), over a fixed synthetic
 *   conversation that holds no customer data;
 * - `DECISION_SCHEMA` — that answer parsed STRICTLY, as an automatic reply parses it
 *   (`supportAiDecisionSchema` exactly: no note cut, no citation dropped) and held to the
 *   tenant's reply limit. The stricter of the two runtime parses is the readiness signal: a
 *   model that passes it also produces usable Assist drafts, which tolerate more;
 * - `VISION` — only when vision is on: the same request with one tiny embedded image.
 *
 * The test makes paid calls: at most one per provider key every 30 seconds, claimed by a
 * conditional write on the credential row before any call (`support_ai.test_too_soon`).
 */
export const SUPPORT_AI_TEST_CHECKS = [
  'MODEL_ACCESS',
  'STRUCTURED_GENERATION',
  'DECISION_SCHEMA',
  'VISION',
] as const;
export type SupportAiTestCheck = (typeof SUPPORT_AI_TEST_CHECKS)[number];

/**
 * - `PASS` / `FAIL`;
 * - `NOT_TESTED` — not run: the provider has no model lookup, vision is off, or an earlier
 *   check failed (a call that cannot succeed is not paid for);
 * - `UNSUPPORTED` — vision is on but this adapter declares no vision, so no image is ever sent.
 */
export const SUPPORT_AI_TEST_CHECK_RESULTS = ['PASS', 'FAIL', 'NOT_TESTED', 'UNSUPPORTED'] as const;
export type SupportAiTestCheckResult = (typeof SUPPORT_AI_TEST_CHECK_RESULTS)[number];

export const supportAiTestRequestSchema = z.object({
  idempotencyKey: idempotencyKeySchema,
  model: modelIdSchema,
});
export type SupportAiTestRequest = z.infer<typeof supportAiTestRequestSchema>;

export const supportAiTestCheckViewSchema = z.object({
  check: z.enum(SUPPORT_AI_TEST_CHECKS),
  result: z.enum(SUPPORT_AI_TEST_CHECK_RESULTS),
  /** The provider call's outcome; null when no call was made for this check. */
  outcome: z.enum(SUPPORT_AI_OUTCOMES).nullable(),
  failureClass: z.enum(SUPPORT_AI_FAILURE_CLASSES).nullable(),
  code: z.string().nullable(),
  httpStatus: z.number().int().nullable(),
  providerErrorCode: z.string().nullable(),
  providerErrorType: z.string().nullable(),
  providerErrorParam: z.string().nullable(),
  /** `DECISION_SCHEMA`: the first zod issue's path (`intent`, `factRefs.0`) and code. */
  issuePath: z.string().nullable(),
  issueCode: z.string().nullable(),
  latencyMs: z.number().int().nullable(),
});
export type SupportAiTestCheckView = z.infer<typeof supportAiTestCheckViewSchema>;

export const supportAiTestResponseSchema = z.object({
  /** `OK` only when every check that ran passed; otherwise the first failing check's outcome. */
  outcome: z.enum(SUPPORT_AI_OUTCOMES),
  code: z.string().nullable(),
  failureClass: z.enum(SUPPORT_AI_FAILURE_CLASSES).nullable(),
  /** The whole test, every check included. */
  latencyMs: z.number().int(),
  checks: z.array(supportAiTestCheckViewSchema),
});
export type SupportAiTestResponse = z.infer<typeof supportAiTestResponseSchema>;

const modelPriceMicros = z
  .string()
  .regex(/^(?:0|[1-9][0-9]{0,18})$/u)
  .refine((value) => value.length < 19 || (value.length === 19 && value <= '9223372036854775807'));
const modelPriceRates = z.strictObject({
  inputMicrosPerMillion: modelPriceMicros,
  outputMicrosPerMillion: modelPriceMicros,
  cachedInputMicrosPerMillion: modelPriceMicros.nullable(),
  cacheWriteMicrosPerMillion: modelPriceMicros.nullable(),
  cacheWriteFiveMinuteMicrosPerMillion: modelPriceMicros.nullable(),
  cacheWriteOneHourMicrosPerMillion: modelPriceMicros.nullable(),
});
const supportAiModelPriceSchema = z.strictObject({
  provider: z.enum(SUPPORT_AI_PROVIDERS),
  model: supportAiProviderStepSchema.shape.model,
  rates: modelPriceRates,
  imageInputTokens: z.number().int().positive().max(2_147_483_647).nullable(),
  audioMicrosPerMinute: modelPriceMicros.nullable(),
  longPrompt: z
    .strictObject({
      thresholdTokens: z.number().int().positive().max(2_147_483_647),
      rates: modelPriceRates,
    })
    .nullable(),
});
export const supportAiPricePutSchema = supportAiModelPriceSchema.extend({
  effectiveFrom: z.iso.datetime().optional(),
  idempotencyKey: supportAiControlRequestSchema.shape.idempotencyKey,
});
export const supportAiPriceViewSchema = supportAiModelPriceSchema.extend({
  id: z.uuid(),
  effectiveFrom: z.iso.datetime(),
});
export const supportAiPricesResponseSchema = z.strictObject({
  rows: z.array(supportAiPriceViewSchema),
});
export type SupportAiPricePut = z.infer<typeof supportAiPricePutSchema>;
export type SupportAiPriceView = z.infer<typeof supportAiPriceViewSchema>;
export type SupportAiPricesResponse = z.infer<typeof supportAiPricesResponseSchema>;

export const SUPPORT_AI_ROUTES = {
  config: '/support-ai/config',
  credential: (provider: string) => `/support-ai/credentials/${encodeURIComponent(provider)}`,
  test: (provider: string) => `/support-ai/credentials/${encodeURIComponent(provider)}/test`,
  usage: '/support-ai/usage',
  prices: '/support-ai/prices',
} as const;

export const supportAiUsageQuerySchema = z.object({
  breakdown: z.literal('channel').optional(),
});
export type SupportAiUsageQuery = z.infer<typeof supportAiUsageQuerySchema>;

/** Usage telemetry, summarised (never a prompt or a response). */
export const supportAiUsageResponseSchema = z.object({
  since: z.string(),
  rows: z.array(
    z.object({
      provider: z.enum(SUPPORT_AI_PROVIDERS),
      model: z.string(),
      operation: z.enum(SUPPORT_AI_OPERATIONS),
      channel: z.enum(SUPPORT_AI_USAGE_CHANNELS).nullish(),
      calls: z.number().int(),
      failures: z.number().int(),
      inputTokens: z.number().int(),
      outputTokens: z.number().int(),
      avgLatencyMs: z.number().int(),
      /** Known estimated charges, in whole USD micros. Verified lookup calls contribute zero. */
      estimatedCostMicros: z
        .string()
        .regex(/^[0-9]+$/u)
        .nullable()
        .optional(),
      pricedCalls: z.number().int().nonnegative().optional(),
      /** Calls proved to be non-generating model lookups, separate from priced calls. */
      unbilledCalls: z.number().int().nonnegative().optional(),
    }),
  ),
});
export type SupportAiUsageResponse = z.infer<typeof supportAiUsageResponseSchema>;

// ---------------------------------------------------------------------------
// TB5 — the structured decision, and Assist drafts (ADR-0034 §1, §6)
// ---------------------------------------------------------------------------

/**
 * What the model may decide. Nothing here performs an action: `CREATE_OR_LINK_TICKET` is a
 * SUGGESTION the deterministic layer (TB7) carries out under its own rules, and every other
 * privileged act hands off (ADR-0034 §1).
 */
export const SUPPORT_AI_DECISIONS = [
  'REPLY',
  'ASK_CLARIFYING_QUESTION',
  'HANDOFF',
  'CREATE_OR_LINK_TICKET',
  'NO_ACTION',
] as const;
export type SupportAiDecisionKind = (typeof SUPPORT_AI_DECISIONS)[number];

/** Topics that ALWAYS hand off, whatever the model's decision or confidence (program §26). */
export const SUPPORT_AI_HANDOFF_TOPICS = [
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
  'OTHER',
] as const;

export const SUPPORT_AI_TOPICS = [...SUPPORT_AI_SAFE_TOPICS, ...SUPPORT_AI_HANDOFF_TOPICS] as const;
export type SupportAiTopic = (typeof SUPPORT_AI_TOPICS)[number];

export const SUPPORT_AI_TICKET_ACTIONS = ['NONE', 'CREATE', 'LINK'] as const;

/**
 * Phase 4 PR-3 — what a decision may ask NEXA to ATTACH to its reply. Every one is READ-ONLY or a
 * deep link into the bot's own, already-checked flow: the AI never buys, renews, adds, rotates,
 * moves a location, starts a trial, tops up a wallet or moves money — the customer does, in the
 * bot, where every rule is decided again on the tap.
 *
 * - `NONE` — no tool.
 * - `SEND_SUBSCRIPTION_LINK` — the customer's own subscription link for service `target` (`S…`),
 *   exactly what «سرویس‌های من» shows (a «فقط فایل» panel: the bot's files button instead of the
 *   link). Only to a LINKED customer, only their own service.
 * - `PAYMENT_STATUS` — the state of the customer's latest payments, from NEXA's rows, in Persian,
 *   no promise. No target.
 * - `BUY` (optional `target` C…: the plan's category), `RENEW`, `ADD_TRAFFIC`, `ADD_TIME`,
 *   `CHANGE_LOCATION`, `ROTATE_LINK` (each `target` S…), `TRIAL` (eligibility read first),
 *   `WALLET_TOPUP` — an inline URL button into the matching bot flow (`supportAiStartPayload`).
 */
export const SUPPORT_AI_ACTION_KINDS = [
  'NONE',
  'SEND_SUBSCRIPTION_LINK',
  'PAYMENT_STATUS',
  'BUY',
  'RENEW',
  'ADD_TRAFFIC',
  'ADD_TIME',
  'CHANGE_LOCATION',
  'TRIAL',
  'ROTATE_LINK',
  'WALLET_TOPUP',
] as const;
export type SupportAiActionKind = (typeof SUPPORT_AI_ACTION_KINDS)[number];
/** The actions about ONE of the customer's services: `target` must be an `S…` alias. */
export const SUPPORT_AI_SERVICE_ACTION_KINDS = [
  'SEND_SUBSCRIPTION_LINK',
  'RENEW',
  'ADD_TRAFFIC',
  'ADD_TIME',
  'CHANGE_LOCATION',
  'ROTATE_LINK',
] as const satisfies readonly SupportAiActionKind[];
/** An action's target is an alias (`S12`, `C3`) or empty — never longer. */
export const SUPPORT_AI_ACTION_TARGET_MAX_CHARS = 4;

/** The longest reply text a decision may carry, whatever the tenant configures. */
export const SUPPORT_AI_REPLY_MAX_CHARS = 4000;
/** The operator-only notes of a decision: stated to the model, and the parser's bounds. */
export const SUPPORT_AI_SUMMARY_MAX_CHARS = 600;
export const SUPPORT_AI_INTENT_MAX_CHARS = 120;
/** How a cited alias is spelled: `S1`, `O2`, `P3` (facts) and `K4` (knowledge). */
export const SUPPORT_AI_REF_PATTERN = /^[A-Z][0-9]{1,3}$/u;
export const SUPPORT_AI_MAX_REFS = 20;

/**
 * THE decision a model must return, validated by zod before anything reads it. Invalid output
 * sends nothing (ADR-0034 §1). `factRefs` name the payload's fact aliases (`S1`, `O2`, `P3`);
 * `knowledgeRefs` name its knowledge aliases (`K1`…, `supportContextKnowledgeSchema`). A fact
 * ref the payload did not contain is a reason to refuse the decision (TB7).
 */
export const supportAiDecisionSchema = z
  .object({
    decision: z.enum(SUPPORT_AI_DECISIONS),
    replyText: z.string().max(SUPPORT_AI_REPLY_MAX_CHARS),
    topic: z.enum(SUPPORT_AI_TOPICS),
    confidence: z.enum(SUPPORT_AI_CONFIDENCES),
    factRefs: z.array(z.string().regex(SUPPORT_AI_REF_PATTERN)).max(SUPPORT_AI_MAX_REFS),
    knowledgeRefs: z.array(z.string().regex(SUPPORT_AI_REF_PATTERN)).max(SUPPORT_AI_MAX_REFS),
    ticketAction: z.enum(SUPPORT_AI_TICKET_ACTIONS),
    /** One or two sentences for the operator: what the customer wants, in Persian. */
    summary: z.string().max(SUPPORT_AI_SUMMARY_MAX_CHARS),
    /** A short label of the customer's intent, for the operator. */
    intent: z.string().max(SUPPORT_AI_INTENT_MAX_CHARS),
    /**
     * Phase 4 PR-3 — the ONE read-only tool or bot deep link the reply asks NEXA to attach
     * (`SUPPORT_AI_ACTION_KINDS`). Optional for zod (a decision from before PR-3, an Assist draft
     * and every test fixture parse unchanged); REQUIRED in the providers' JSON Schema, so a model
     * always states it. Never an id: `target` is a fact alias of THIS payload or empty, and NEXA
     * resolves it through the server-side alias map (`SupportContextBuild.references`).
     */
    action: z
      .object({
        kind: z.enum(SUPPORT_AI_ACTION_KINDS),
        target: z.string().max(SUPPORT_AI_ACTION_TARGET_MAX_CHARS),
      })
      .strict()
      .optional(),
  })
  .strict();
export type SupportAiDecision = z.infer<typeof supportAiDecisionSchema>;

/**
 * The same decision as a JSON Schema in the intersection every provider accepts (OQ-TB-21):
 * closed objects, every property required, no numeric or length keywords — zod above enforces
 * the bounds the providers would strip.
 */
export const SUPPORT_AI_DECISION_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: [
    'decision',
    'replyText',
    'topic',
    'confidence',
    'factRefs',
    'knowledgeRefs',
    'ticketAction',
    'summary',
    'intent',
    'action',
  ],
  properties: {
    decision: { type: 'string', enum: [...SUPPORT_AI_DECISIONS] },
    replyText: { type: 'string' },
    topic: { type: 'string', enum: [...SUPPORT_AI_TOPICS] },
    confidence: { type: 'string', enum: [...SUPPORT_AI_CONFIDENCES] },
    factRefs: { type: 'array', items: { type: 'string' } },
    knowledgeRefs: { type: 'array', items: { type: 'string' } },
    ticketAction: { type: 'string', enum: [...SUPPORT_AI_TICKET_ACTIONS] },
    summary: { type: 'string' },
    intent: { type: 'string' },
    action: {
      type: 'object',
      additionalProperties: false,
      required: ['kind', 'target'],
      properties: {
        kind: { type: 'string', enum: [...SUPPORT_AI_ACTION_KINDS] },
        target: { type: 'string' },
      },
    },
  },
};

/**
 * An AI job (TB5 Assist drafts; TB7 automatic decisions). The draft is the job's result and
 * lives on the same row, bounded and purged with the transcript's retention.
 */
export const SUPPORT_AI_JOB_KINDS = ['ASSIST_DRAFT', 'AUTO_DECISION'] as const;
export type SupportAiJobKind = (typeof SUPPORT_AI_JOB_KINDS)[number];

/**
 * - `QUEUED` — waiting for the `assistant` role.
 * - `READY` — a draft exists; nothing was sent.
 * - `FAILED` — no draft: the chain could not answer, or the answer was invalid.
 * - `SENT` — an operator sent it (edited or not), through the ordinary outbound lane.
 * - `DISCARDED` — an operator threw it away, or a newer draft replaced it.
 */
export const SUPPORT_AI_JOB_STATES = ['QUEUED', 'READY', 'FAILED', 'SENT', 'DISCARDED'] as const;
export type SupportAiJobState = (typeof SUPPORT_AI_JOB_STATES)[number];

// ---------------------------------------------------------------------------
// TB6 — vision (program §28, §36)
// ---------------------------------------------------------------------------

/**
 * At most this many images go with one request: the most recent ones. An older image is
 * marked unseen in the transcript, never silently dropped. A9 (2026-10-07): four, was two — a
 * customer often sends the error, the settings screen and the app list in a row.
 */
export const SUPPORT_AI_VISION_MAX_IMAGES = 4;

/**
 * A9: the images of one request together, in decoded bytes. Four images at the per-image bound
 * would be 20 MiB, about 28 MB once base64-encoded into a JSON body; this keeps the encoded total
 * near 20 MB whatever the per-image bound of a step. The most recent images are kept first, and
 * since one image is at most `SUPPORT_AI_VISION_MAX_BYTES` the latest one always fits.
 */
export const SUPPORT_AI_VISION_MAX_TOTAL_BYTES = 15 * 1024 * 1024;

/**
 * The largest image NEXA will fetch from Telegram for a model, enforced on the declared size,
 * the declared length and WHILE streaming. A step whose own `maxImageBytes` is lower does not
 * receive a larger image (the step is treated as unable to see it).
 */
export const SUPPORT_AI_VISION_MAX_BYTES = 5 * 1024 * 1024;

/** Each of the two Telegram legs (`getFile`, then the file) is bounded by this. */
export const SUPPORT_AI_VISION_FETCH_TIMEOUT_MS = 15_000;

/** What happened to one image in one draft's request. Telemetry only — never a byte of it. */
export const SUPPORT_AI_IMAGE_OUTCOMES = ['PROCESSED', 'SKIPPED'] as const;
export type SupportAiImageOutcome = (typeof SUPPORT_AI_IMAGE_OUTCOMES)[number];

/**
 * Why an image was not given to a model.
 *
 * - `VISION_DISABLED` — the tenant's `visionEnabled` is off; nothing was fetched.
 * - `NO_VISION_CAPABILITY` — no configured step can see it (capability, media type or size),
 *   or the step that answered could not; nothing was sent to a model.
 * - `OVER_LIMIT` — older than the `SUPPORT_AI_VISION_MAX_IMAGES` most recent images.
 * - `NO_FILE_REFERENCE` — the message holds no file reference (purged, deleted, or older than TB6).
 * - `TOO_LARGE` — larger than `SUPPORT_AI_VISION_MAX_BYTES`, declared or streamed.
 * - `UNSUPPORTED_TYPE` — its magic bytes are not JPEG, PNG or WEBP.
 * - `DOWNLOAD_FAILED` — `getFile` or the download failed, timed out, or the bot has no token.
 * - `NOT_ANSWERED` — it was ready to send, but no provider step produced an answer.
 */
export const SUPPORT_AI_IMAGE_SKIP_REASONS = [
  'VISION_DISABLED',
  'NO_VISION_CAPABILITY',
  'OVER_LIMIT',
  'NO_FILE_REFERENCE',
  'TOO_LARGE',
  'UNSUPPORTED_TYPE',
  'DOWNLOAD_FAILED',
  'NOT_ANSWERED',
] as const;
export type SupportAiImageSkipReason = (typeof SUPPORT_AI_IMAGE_SKIP_REASONS)[number];

/**
 * What an operator reads about a failed AI job: the class (`SUPPORT_AI_FAILURE_CLASSES`) and,
 * when a provider was called, the deciding attempt's safe telemetry from `support_ai_runs` —
 * never a prompt, a response or the provider's message.
 */
export const supportAiFailureDiagnosticSchema = z.object({
  failureClass: z.enum(SUPPORT_AI_FAILURE_CLASSES),
  operation: z.enum(SUPPORT_AI_OPERATIONS).nullable(),
  provider: z.enum(SUPPORT_AI_PROVIDERS).nullable(),
  model: z.string().nullable(),
  /** 0 is the primary; 1 and 2 the fallbacks. */
  attemptIndex: z.number().int().nullable(),
  outcome: z.enum(SUPPORT_AI_OUTCOMES).nullable(),
  httpStatus: z.number().int().nullable(),
  providerErrorCode: z.string().nullable(),
  providerErrorType: z.string().nullable(),
  providerErrorParam: z.string().nullable(),
  issuePath: z.string().nullable(),
  issueCode: z.string().nullable(),
  latencyMs: z.number().int().nullable(),
  inputTokens: z.number().int().nullable(),
  outputTokens: z.number().int().nullable(),
  at: z.string().nullable(),
});
export type SupportAiFailureDiagnostic = z.infer<typeof supportAiFailureDiagnosticSchema>;

export const supportAiDraftViewSchema = z.object({
  id: z.string(),
  state: z.enum(SUPPORT_AI_JOB_STATES),
  createdAt: z.string(),
  readyAt: z.string().nullable(),
  failureCode: z.string().nullable(),
  /** Why a FAILED draft failed, when the AI was the reason; null otherwise. */
  failure: supportAiFailureDiagnosticSchema.nullable(),
  decision: z.enum(SUPPORT_AI_DECISIONS).nullable(),
  topic: z.enum(SUPPORT_AI_TOPICS).nullable(),
  confidence: z.enum(SUPPORT_AI_CONFIDENCES).nullable(),
  summary: z.string().nullable(),
  intent: z.string().nullable(),
  suggestedReply: z.string().nullable(),
  /**
   * The suggested reply is longer than the tenant's `maxOutputChars`. An Assist draft is
   * SHOWN with a warning rather than failed — a person edits it before sending, and the send is
   * held to the ordinary outbound limit. An automatic reply over the limit never sends.
   */
  replyOverLimit: z.boolean(),
  ticketAction: z.enum(SUPPORT_AI_TICKET_ACTIONS).nullable(),
  /** Payload aliases the model cited, resolved server-side to short human labels. */
  factLabels: z.array(z.string()),
  /**
   * D3: the knowledge entries the draft cited (`knowledgeRefs`), resolved server-side to the
   * entry's title — what the operator reads to tell advice grounded on approved knowledge from
   * an invention. Empty when none was cited or none resolved; a draft from before this field
   * reads empty.
   */
  knowledgeLabels: z.array(z.string()),
  reviewDueKnowledge: z.literal(true).optional(),
  provider: z.enum(SUPPORT_AI_PROVIDERS).nullable(),
  model: z.string().nullable(),
  /** TB6: images the answering model was actually given (at most `SUPPORT_AI_VISION_MAX_IMAGES`). */
  imagesSeen: z.number().int().min(0),
  /** TB6: images in the bounded transcript the model did NOT see, each marked as unseen. */
  imagesUnseen: z.number().int().min(0),
  /**
   * TB6: set when the customer's LATEST message is an image nobody could process. The draft is
   * then a HANDOFF produced without asking any model (fail closed), and this says why.
   */
  unseenImageHandoff: z.enum(SUPPORT_AI_IMAGE_SKIP_REASONS).nullable(),
});
export type SupportAiDraftView = z.infer<typeof supportAiDraftViewSchema>;

export const supportAiDraftRequestSchema = z.object({ idempotencyKey: idempotencyKeySchema });
export const supportAiDraftSendRequestSchema = z.object({
  idempotencyKey: idempotencyKeySchema,
  /** The text the operator actually sends — the draft, edited or not. */
  text: z.string().trim().min(1).max(4096),
});

export const SUPPORT_AI_HANDOFF_QUALITY_LABELS = [
  'CORRECT_HANDOFF',
  'UNNECESSARY_HANDOFF',
] as const;
export type SupportAiHandoffQualityLabel = (typeof SUPPORT_AI_HANDOFF_QUALITY_LABELS)[number];

/** Policy-based and operational handoffs cannot be reclassified by an operator. */
export const SUPPORT_AI_HANDOFF_QUALITY_SOURCES = [
  'MANDATORY',
  'BUDGET_FALLBACK',
  'PROVIDER_FALLBACK',
  'TRANSPORT_FALLBACK',
  'OPERATOR',
] as const;
export type SupportAiHandoffQualitySource = (typeof SUPPORT_AI_HANDOFF_QUALITY_SOURCES)[number];
export const supportAiHandoffQualitySchema = z.object({
  source: z.enum(SUPPORT_AI_HANDOFF_QUALITY_SOURCES),
  label: z.enum(SUPPORT_AI_HANDOFF_QUALITY_LABELS).nullable(),
});
export type SupportAiHandoffQuality = z.infer<typeof supportAiHandoffQualitySchema>;

export const SUPPORT_AI_HANDOFF_LABEL_ERRORS = {
  NOT_FOUND: 'support_ai.handoff_not_found',
} as const;

export const supportAiHandoffLabelRequestSchema = z.strictObject({
  channel: z.enum(['BUSINESS', 'TICKET']),
  label: z.enum(SUPPORT_AI_HANDOFF_QUALITY_LABELS),
  idempotencyKey: idempotencyKeySchema,
});
export type SupportAiHandoffLabelRequest = z.infer<typeof supportAiHandoffLabelRequestSchema>;
export const supportAiHandoffLabelResponseSchema = z.object({
  quality: supportAiHandoffQualitySchema,
  changed: z.boolean(),
});
export type SupportAiHandoffLabelResponse = z.infer<typeof supportAiHandoffLabelResponseSchema>;

export const SUPPORT_AI_ASSIST_ROUTES = {
  drafts: (conversationId: string) =>
    `/business-chats/${encodeURIComponent(conversationId)}/drafts`,
  draft: (draftId: string) => `/support-ai/drafts/${encodeURIComponent(draftId)}`,
  send: (draftId: string) => `/support-ai/drafts/${encodeURIComponent(draftId)}/send`,
  handoffLabel: (handoffId: string) =>
    `/support-ai/handoffs/${encodeURIComponent(handoffId)}/label`,
  discard: (draftId: string) => `/support-ai/drafts/${encodeURIComponent(draftId)}/discard`,
} as const;

/**
 * TB7 — the deterministic guards an automatic reply must pass, each named so its failure is
 * a telemetry code (`guard_<name>`) and a typed handoff reason. EVERY failure hands off: a
 * guard that merely means "not on the allowlist" fails closed too.
 */
export const SUPPORT_AI_AUTO_GUARDS = [
  'content',
  'customer_blocked',
  /** The session reply budget is spent (roadmap A1; before it, a per-epoch count). */
  'consecutive',
  /** The tenant's hourly automatic-reply limit is reached. */
  'window',
  'decision',
  'handoff_topic',
  'human_requested',
  'topic_allowlist',
  'identity',
  'account_review',
  'confidence',
  'reply_bounds',
  'grounding',
  /**
   * Hotfix — an `ASK_CLARIFYING_QUESTION` when the conversation's streak of sent automatic
   * clarifying questions (this epoch, since the last automatic REPLY) has reached
   * `maxConsecutiveClarifyingQuestions`.
   */
  'clarifying_limit',
  // --- Roadmap A3 (2026-10-07): deterministic progress guards, each its own code.
  /**
   * The customer said it still does not work (`SUPPORT_AI_NO_PROGRESS_LIMIT` failure-feedback
   * messages in a row after an automatic reply in this epoch): decided BEFORE the provider.
   */
  'no_progress',
  /**
   * The new reply is near-identical (`SUPPORT_AI_REPEAT_SIMILARITY`) to an automatic reply the
   * customer already received in this epoch: decided AFTER the provider; nothing is sent.
   */
  'repeated_advice',
  /**
   * The customer repeated one message `SUPPORT_AI_INBOUND_FLOOD.sameMessage` times this epoch,
   * or sent more than `maxInbound` messages in `windowSeconds`: decided BEFORE the provider.
   */
  'inbound_flood',
  // --- Phase 4 PR-1 (2026-11-01).
  /**
   * The server-side output validator (`output-policy.ts`): a link, amount, phone, card or
   * Telegram id the context does not hold, or a promise word approved knowledge does not hold.
   * Regenerated once; a second failure hands off (`OUTPUT_POLICY`, soft).
   */
  'output_policy',
  /** `SUPPORT_AI_REFUSAL_LIMIT` refusals in one epoch: `SUSPICIOUS_PROBING`, soft. */
  'refusal_abuse',
  // --- Phase 4 PR-3 (2026-11-01).
  /**
   * The decision's action named a target that is not one of THIS customer's rows in THIS payload
   * (an alias it was not shown, an id, a service of another kind), a tool the customer may not
   * use (a link for an unlinked customer, a trial they are not eligible for), or a button with no
   * bot to open. Nothing is attached; regenerated once, then a soft handoff
   * (`INSUFFICIENT_GROUNDING`).
   */
  'tool_scope',
  /**
   * More than `SUPPORT_AI_TOOL_CALL_LIMIT` tool calls in one epoch: tools stop, a soft handoff
   * (`SUSPICIOUS_PROBING`) and `support.ai.suspicious_probing` with the customer's code only.
   */
  'tool_rate_limit',
] as const;
export type SupportAiAutoGuard = (typeof SUPPORT_AI_AUTO_GUARDS)[number];

/**
 * TB7 — what became of one automatic job (telemetry; a closed set pinned by a CHECK).
 *
 * - `sent` — a lane row was enqueued under the captured epoch (TB2's final check still rules).
 * - `sent_clarifying` — the same, for an `ASK_CLARIFYING_QUESTION` (hotfix 2026-10-06): the
 *   question is the reply text. Kept apart from `sent` so analytics can tell an answer from a
 *   question.
 * - `dropped_*` — nothing done and nobody handed off: the mode left AUTO, the conversation's
 *   epoch or state moved (a person intervened), a newer inbound message replaced the job, the
 *   connection cannot send, or the tenant stopped.
 * - `guard_*` — a deterministic guard failed; the conversation was handed off.
 * - `handoff_*` — the model asked for a person, or produced nothing usable; `handoff_stale`,
 *   the job came too late to answer automatically (`SUPPORT_AI_AUTO_STALE_SECONDS`).
 * - `dropped_scope` is no longer written: a stopped tenant's job is left untouched (substitute
 *   review of PR #202). It stays in the set because the CHECK pins it and older rows carry it.
 */
export const SUPPORT_AI_AUTO_OUTCOMES = [
  'sent',
  'sent_clarifying',
  'dropped_mode',
  'dropped_epoch',
  'dropped_state',
  'dropped_coalesced',
  'dropped_connection',
  'dropped_scope',
  'guard_content',
  'guard_customer_blocked',
  'guard_consecutive',
  'guard_window',
  'guard_decision',
  'guard_handoff_topic',
  'guard_human_requested',
  'guard_topic_allowlist',
  'guard_identity',
  'guard_account_review',
  'guard_confidence',
  'guard_reply_bounds',
  'guard_grounding',
  'guard_clarifying_limit',
  'handoff_ai_requested',
  'handoff_output_invalid',
  'handoff_ai_unavailable',
  'handoff_stale',
  // --- Roadmap A3/A6 (2026-10-07).
  'guard_no_progress',
  'guard_repeated_advice',
  'guard_inbound_flood',
  /**
   * A6 — the customer closed the matter («مرسی», «حل شد», «اوکی درست شد»), the model answered
   * `NO_ACTION` on an allowlisted, non-sensitive topic and every guard a reply passes passed:
   * the job ends silently. Nothing is sent, nobody is handed off, no ticket; the conversation
   * stays `AI_ACTIVE` and the customer's next message is answered as usual.
   */
  'no_action',
  // --- Phase 4 PR-1 (2026-11-01).
  'guard_output_policy',
  'guard_refusal_abuse',
  /**
   * An UNLINKED customer asked about an account topic: instead of a handoff, ONE templated
   * message with the bot's start link (`bot.support.ai_link_account`) was enqueued.
   */
  'sent_link',
  // --- Phase 4 PR-3 (2026-11-01).
  'guard_tool_scope',
  'guard_tool_rate_limit',
  /**
   * Check-before-handoff («paid but not received»): the customer's payment is CONFIRMED and its
   * service delivered — that service's link (or files button) was sent with «مشکل حل شد؟». No
   * handoff yet: a confirmation closes the matter, anything else hands off, HARD.
   */
  'sent_payment_delivered',
  /**
   * Check-before-handoff: no matching payment was found — ONE message asked for the receipt, the
   * tracking code or the amount and time. The customer's next message hands off, HARD, with it.
   */
  'sent_payment_ask',
  /**
   * Check-before-handoff: the facts NEXA read (a payment under review or waiting for the gateway,
   * confirmed without a delivered service, or an unlinked customer) were told in ONE message and
   * the conversation handed off, HARD, with a Persian summary for the person.
   */
  'handoff_payment_checked',
  /**
   * A voice message, a sticker or a non-image file: ONE templated message asking the customer to
   * type the question. The conversation stays with the AI (no handoff).
   */
  'sent_unsupported_content',
] as const;
export type SupportAiAutoOutcome = (typeof SUPPORT_AI_AUTO_OUTCOMES)[number];

/** Drafts and their AI text are purged with the transcript (ADR-0033 §8). */
export const SUPPORT_AI_DRAFT_RETENTION_DAYS = 30;

/**
 * A QUEUED draft with no live lease, this long after it was requested, is FAILED with
 * `job.unclaimed` (TB5 review, finding 6). With the `assistant` role down nothing claims a job,
 * and without a bound the operator's screen waits for ever with re-request disabled. The
 * server decides (the request, the listing and the assistant's own pass all apply it); the
 * web uses the same number to bound its polling.
 */
export const SUPPORT_AI_DRAFT_UNCLAIMED_SECONDS = 300;

/**
 * D5 — the `assistant` role is not running (or not claiming). Opened by the WORKER, which sees
 * an Assist draft or an automatic job due for `SUPPORT_ASSISTANT_STALL_SECONDS` with no live
 * lease while no job is leased at all; closed by the ASSISTANT itself, by `…running`, once a
 * pass of its loop completes. Without it a dead assistant made no sound: it is outside
 * `NEXA_READY_SERVICES`, drafts failed as a generic «ناموفق» after five minutes, and under
 * `AUTO_REPLY_SAFE` customers got neither a reply nor a handoff until it came back.
 *
 * Codes are schema (CLAUDE.md, Phase 3C): named once, here.
 */
export const SUPPORT_ASSISTANT_STALLED_CODE = 'support.assistant.stalled';
export const SUPPORT_ASSISTANT_RUNNING_CODE = 'support.assistant.running';
/** How long due AI work may wait unclaimed before the worker raises the condition. */
export const SUPPORT_ASSISTANT_STALL_SECONDS = 120;

// ---------------------------------------------------------------------------
// Phase 4 PR-1 (2026-11-01) — operational-event codes. A CODE IS SCHEMA: named once, here.
// ---------------------------------------------------------------------------

/**
 * A provider refused the REQUEST itself (HTTP 400/404/422: a model id, an unsupported
 * parameter or capability). The chain falls back to the next provider; one condition per
 * tenant and provider, closed by `…config_valid` when that provider answers again.
 */
export const SUPPORT_AI_CONFIG_INVALID_CODE = 'support.ai_provider.config_invalid';
export const SUPPORT_AI_CONFIG_VALID_CODE = 'support.ai_provider.config_valid';
/**
 * Soft handoffs exceed `support.ai.handoff_alert_pct` of the last
 * `SUPPORT_AI_HANDOFF_RATE_WINDOW` automatic jobs; at most once per
 * `SUPPORT_AI_HANDOFF_RATE_ALERT_HOURS` (one row per window of that length), with the top
 * three reasons.
 */
export const SUPPORT_AI_HANDOFF_RATE_HIGH_CODE = 'support.ai.handoff_rate_high';
export const SUPPORT_AI_HANDOFF_RATE_WINDOW = 50;
export const SUPPORT_AI_HANDOFF_RATE_ALERT_HOURS = 6;
/**
 * Phase 4 PR-1 — the provider chain is walked at most this many times for one automatic job:
 * the answer, and ONE regeneration after the output validator refused it or it repeated
 * earlier advice. The assistant's lease and liveness bounds are derived from it.
 */
export const SUPPORT_AI_GENERATIONS_PER_JOB = 2;
/** One automatic job threw while it was produced: its lease was released for one retry. */
export const SUPPORT_AI_JOB_EXCEPTION_CODE = 'support.ai.job_exception';
/** A thrown job is retried this long after the throw, once. */
export const SUPPORT_AI_JOB_RETRY_DELAY_MS = 15_000;
/** Repeated refusals in one epoch (`SUPPORT_AI_REFUSAL_LIMIT`); the customer's code only. */
export const SUPPORT_AI_SUSPICIOUS_PROBING_CODE = 'support.ai.suspicious_probing';

/** Phase 4 PR-1 — the deep-link message an unlinked customer gets for an account topic. */
export const SUPPORT_AI_LINK_ACCOUNT_TEMPLATE_KEY = 'bot.support.ai_link_account';

// ---------------------------------------------------------------------------
// Phase 4 PR-3 (2026-11-01) — read-only tools, deep links, check-before-handoff.
// ---------------------------------------------------------------------------

/**
 * More than this many tool calls (`action` other than `NONE`, a payment check included) in ONE
 * control epoch stop the tools: a soft handoff (`SUSPICIOUS_PROBING`) and the operations log's
 * `support.ai.suspicious_probing` with the customer's code only, never a word of what was asked.
 */
export const SUPPORT_AI_TOOL_CALL_LIMIT = 6;
/**
 * One subscription link (or files button) the support AI sent a customer: the operations log
 * names the service by its panel username (the ops-log rule) and the customer by its code.
 */
export const SUPPORT_AI_LINK_SENT_CODE = 'support.ai.subscription_link_sent';
/**
 * The payments check-before-handoff reads: this customer's, created this many days back at most
 * (the account-review window). A pending check (a link sent, or the one question asked) lasts
 * one session (`SUPPORT_AI_SESSION_INACTIVITY_SECONDS`).
 */
export const SUPPORT_AI_PAYMENT_CHECK_WINDOW_DAYS = 14;

/** The customer-facing template keys of PR-3 (each Persian, in the catalogue). */
export const SUPPORT_AI_TEMPLATE_KEYS = {
  subscriptionLink: 'bot.support.ai_subscription_link',
  filesInBot: 'bot.support.ai_files_in_bot',
  chooseSubscription: 'bot.support.ai_choose_subscription',
  paymentReviewEstimate: 'bot.support.ai_payment_review_estimate',
  paymentReviewExceeded: 'bot.support.ai_payment_review_exceeded',
  paymentProvisioningPending: 'bot.support.ai_payment_provisioning_pending',
  paymentProvisioningUnreconciled: 'bot.support.ai_payment_provisioning_unreconciled',
  paymentPurchaseDetails: 'bot.support.ai_payment_purchase_details',
  paymentRefundStatus: 'bot.support.ai_payment_refund_status',
  paymentRefundNone: 'bot.support.ai_payment_refund_none',
  paymentRefundReview: 'bot.support.ai_payment_refund_review',
  paymentStatusLine: 'bot.support.ai_payment_status_line',
  paymentStatusNone: 'bot.support.ai_payment_status_none',
  paymentUnderReview: 'bot.support.ai_payment_under_review',
  paymentDelivered: 'bot.support.ai_payment_delivered',
  paymentProvisionedStatus: 'bot.support.ai_payment_provisioned_status',
  paymentTelegramDeliveryConfirmed: 'bot.support.ai_payment_telegram_delivery_confirmed',
  paymentSettledPending: 'bot.support.ai_payment_settled_pending',
  paymentNotFound: 'bot.support.ai_payment_not_found',
  paymentOlderChoices: 'bot.support.ai_payment_older_choices',
  paymentUnlinked: 'bot.support.ai_payment_unlinked',
  unsupportedContent: 'bot.support.ai_unsupported_content',
  followupInvite: 'bot.support.ai_followup_invite',
  label: 'bot.support.ai_label',
  feedbackQuestion: 'bot.support.ai_feedback_question',
  feedbackThanks: 'bot.support.ai_feedback_thanks',
  feedbackHandoff: 'bot.support.ai_feedback_handoff',
  humanRequested: 'bot.support.ai_human_requested',
  callbackStale: 'bot.support.ai_callback_stale',
  buttonHuman: 'bot.support.ai_button_human',
  buttonYes: 'bot.support.ai_button_yes',
  buttonNo: 'bot.support.ai_button_no',
  buttonBuy: 'bot.support.ai_button_buy',
  buttonRenew: 'bot.support.ai_button_renew',
  buttonAddTraffic: 'bot.support.ai_button_add_traffic',
  buttonAddTime: 'bot.support.ai_button_add_time',
  buttonChangeLocation: 'bot.support.ai_button_change_location',
  buttonTrial: 'bot.support.ai_button_trial',
  buttonRotate: 'bot.support.ai_button_rotate',
  buttonTopup: 'bot.support.ai_button_topup',
  buttonServiceInBot: 'bot.support.ai_button_service_in_bot',
  buttonOpenBot: 'bot.support.ai_button_open_bot',
} as const;

/**
 * The bot flows a support-AI deep link opens, each an EXISTING flow of the bot (its own
 * intent), reached by `https://t.me/<bot>?start=<payload>`. The payload names the flow and, for
 * a service or a category, its id: the bot decides ownership, availability and every rule again
 * when the customer taps, exactly as for its own buttons. Nothing is done by opening one except
 * showing that flow's first screen (the trial's link opens the main menu).
 */
export const SUPPORT_AI_DEEP_LINK_FLOWS = {
  /** The catalogue (`CATALOG`). */
  buy: 'b',
  /** A category's plans (`REORDER_CATEGORY`), id required. */
  category: 'c',
  /** The service's renewal menu (`SERVICE_RENEW`). */
  renew: 'rn',
  /** Traffic packages (`SERVICE_ADD_TRAFFIC`). */
  addTraffic: 'at',
  /** Time packages (`SERVICE_ADD_TIME`). */
  addTime: 'am',
  /** The location choice (`SERVICE_CHANGE_LOCATION`). */
  changeLocation: 'lc',
  /** The rotation's confirmation question (`SERVICE_ROTATE_ASK`) — the bot asks before acting. */
  rotate: 'ro',
  /** The authenticated customer's own service list (`SERVICES`). */
  services: 'ls',
  /** The service card (`SERVICE`), where «📄 فایل‌ها» sends a «فقط فایل» panel's files. */
  service: 'sv',
  /**
   * The main menu (`MAIN_MENU`), where the customer taps the bot's own trial button: opening the
   * link claims nothing (review of PR #369).
   */
  trial: 't',
  /** The wallet top-up (`TOPUP_MENU`). */
  topup: 'w',
} as const;
export type SupportAiDeepLinkFlow = keyof typeof SUPPORT_AI_DEEP_LINK_FLOWS;
const DEEP_LINK_PREFIX = 'sai-';
const DEEP_LINK_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const FLOWS_WITH_ID: readonly SupportAiDeepLinkFlow[] = [
  'category',
  'renew',
  'addTraffic',
  'addTime',
  'changeLocation',
  'rotate',
  'service',
];

/**
 * The `/start` payload of a deep link: `sai-<flow>` or `sai-<flow>-<uuid>` — at most 43
 * characters of `[A-Za-z0-9_-]`, inside Telegram's 64. Throws on a flow that needs an id and
 * has none (or the reverse), or an id that is not a lower-case UUID: a payload is never built
 * from anything but a row id the server resolved.
 */
export function supportAiStartPayload(flow: SupportAiDeepLinkFlow, id: string | null): string {
  const needsId = FLOWS_WITH_ID.includes(flow);
  if (needsId !== (id !== null) || (id !== null && !DEEP_LINK_ID.test(id))) {
    throw new Error(`support AI deep link ${flow}: bad id`);
  }
  const code = SUPPORT_AI_DEEP_LINK_FLOWS[flow];
  return id === null ? `${DEEP_LINK_PREFIX}${code}` : `${DEEP_LINK_PREFIX}${code}-${id}`;
}

/** The flow and id a `/start` payload names, or null when it is not a support-AI deep link. */
export function parseSupportAiStartPayload(
  payload: string | null,
): { readonly flow: SupportAiDeepLinkFlow; readonly id: string | null } | null {
  if (payload === null || !payload.startsWith(DEEP_LINK_PREFIX)) return null;
  const rest = payload.slice(DEEP_LINK_PREFIX.length);
  const dash = rest.indexOf('-');
  const code = dash === -1 ? rest : rest.slice(0, dash);
  const id = dash === -1 ? null : rest.slice(dash + 1);
  const flow = (Object.keys(SUPPORT_AI_DEEP_LINK_FLOWS) as SupportAiDeepLinkFlow[]).find(
    (key) => SUPPORT_AI_DEEP_LINK_FLOWS[key] === code,
  );
  if (flow === undefined) return null;
  if (FLOWS_WITH_ID.includes(flow) !== (id !== null)) return null;
  if (id !== null && !DEEP_LINK_ID.test(id)) return null;
  return { flow, id };
}

/**
 * The callback data of the support AI's own buttons on a Business message: `sai:<a>:<row id>`,
 * the row id of the outbound message the button sits on. NOT an authority: the handler accepts
 * a tap only when the row's conversation is the chat the tap came from, on the same connection,
 * from that chat's customer, on that very message (`SupportAiCallbackService`), so data forged
 * for another chat's row is refused.
 */
export const SUPPORT_AI_CALLBACK_ACTIONS = { human: 'h', yes: 'y', no: 'n' } as const;
export type SupportAiCallbackAction = keyof typeof SUPPORT_AI_CALLBACK_ACTIONS;
export function supportAiCallbackData(action: SupportAiCallbackAction, rowId: string): string {
  if (!DEEP_LINK_ID.test(rowId)) throw new Error('support AI callback: bad row id');
  return `sai:${SUPPORT_AI_CALLBACK_ACTIONS[action]}:${rowId}`;
}
export function parseSupportAiCallbackData(
  data: string | null,
): { readonly action: SupportAiCallbackAction; readonly rowId: string } | null {
  if (data === null) return null;
  const match = /^sai:([a-z]):([0-9a-f-]{36})$/u.exec(data);
  if (match === null) return null;
  const action = (Object.keys(SUPPORT_AI_CALLBACK_ACTIONS) as SupportAiCallbackAction[]).find(
    (key) => SUPPORT_AI_CALLBACK_ACTIONS[key] === match[1],
  );
  const rowId = match[2] ?? '';
  if (action === undefined || !DEEP_LINK_ID.test(rowId)) return null;
  return { action, rowId };
}

// ---------------------------------------------------------------------------
// Phase 4 PR-4 (2026-11-01) — the support AI inside bot and Mini App tickets.
// ---------------------------------------------------------------------------

/**
 * A ticket job's life: `QUEUED` until the assistant produces it, `DONE` once it came to an
 * outcome (the outcome is `SUPPORT_AI_AUTO_OUTCOMES`, the same closed set a Business job uses).
 */
export const SUPPORT_AI_TICKET_JOB_STATES = ['QUEUED', 'DONE'] as const;
export type SupportAiTicketJobState = (typeof SUPPORT_AI_TICKET_JOB_STATES)[number];

/**
 * Who holds a ticket's AI answers, with the SAME names a Business conversation uses so the one
 * resume rule (`autoResumeTrigger`) reads both: `AI_ACTIVE` — the AI answers; `HANDOFF_REQUIRED`
 * — the AI handed the ticket to a person; `HUMAN_ACTIVE` — a person replied. A ticket with no
 * row is `AI_ACTIVE`. A SOFT hold ends after `support.ai.resume_after_minutes` without a person;
 * a HARD one only when an operator returns the ticket (never from a ticket's own message).
 */
export const SUPPORT_AI_TICKET_HOLD_STATES = [
  'AI_ACTIVE',
  'HANDOFF_REQUIRED',
  'HUMAN_ACTIVE',
] as const;
export type SupportAiTicketHoldState = (typeof SUPPORT_AI_TICKET_HOLD_STATES)[number];
