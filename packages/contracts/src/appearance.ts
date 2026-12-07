import { z } from 'zod';
import { BOT_INSTANCE_STATUSES } from './tenant.js';

/**
 * Premium UI — the bot's APPEARANCE: semantic icon slots a tenant may fill with Telegram
 * custom emoji (`docs/premium-ui-audit.md`).
 *
 * A message names an icon by MEANING, never by a sticker id: a template body carries
 * `{icon:payment}`, and what that becomes on the wire is decided at send time, per tenant
 * and per bot. Three things can happen to a marker, and only the first needs anything
 * configured:
 *
 *  - the tenant gave the slot a `custom_emoji_id`, switched it on, and the bot sending the
 *    message has PROVED it may use custom emoji (`customEmojiTest.outcome === 'SENT'`):
 *    the marker becomes the slot's fallback emoji covered by a `custom_emoji` entity
 *    (Bot API `MessageEntity`, "custom_emoji_id ... For "custom_emoji" only, unique
 *    identifier of the custom emoji");
 *  - anything else: the marker becomes the fallback emoji and nothing more. A bot with no
 *    Premium configuration reads exactly as it did before this existed.
 *
 * Eligibility is never assumed. The Bot API's formatting notes say "Custom emoji entities
 * can only be used by bots that purchased additional usernames on Fragment", and nothing
 * in the API answers that question in advance — so a bot earns decoration by sending a
 * real test message to the operator's own chat, and its answer is stored per bot.
 *
 * Nothing here stores or accepts an HTML fragment. A slot holds an id and a switch; the
 * fallback is a catalogue constant; the marker is a token the placeholder syntax cannot
 * mistake for a placeholder (`{icon:…}` has a colon, `{token}` may not).
 */

// ---------------------------------------------------------------------------
// The slot catalogue
// ---------------------------------------------------------------------------

/**
 * Every semantic icon this product draws. Closed: a body naming a slot not listed here is
 * refused by `validateTemplateBody` (`UNKNOWN_ICON`), and a marker for one that somehow
 * reaches the renderer stays literal rather than becoming an empty string or a guess.
 *
 * Agent MENU references these by string for the main-menu buttons; the list is the
 * validator.
 */
export const APPEARANCE_SLOTS = [
  'success',
  'error',
  'warning',
  'info',
  'payment',
  'wallet',
  'purchase',
  'service',
  'trial',
  'referral',
  'support',
  'ticket',
  'renewal',
  'traffic',
  'time',
  'date',
  'link',
  'user',
  'location',
  'active',
  'inactive',
  /*
   * Owner spec §4: the account screen and the payment messages. Appended, never inserted:
   * the order is the Web Admin's and a stored row names its slot, not its position. Each
   * fallback is what the default bodies drew before the slot existed, except `phone`,
   * whose old ⚫ was a bullet and is now the phone it names.
   */
  'account',
  'identity',
  'phone',
  'invoice',
  'amount',
  'credit',
  'group',
  'clock',
] as const;
export type AppearanceSlot = (typeof APPEARANCE_SLOTS)[number];

export function isAppearanceSlot(value: string): value is AppearanceSlot {
  return (APPEARANCE_SLOTS as readonly string[]).includes(value);
}

/**
 * The ordinary Unicode emoji each slot falls back to — and the TEXT a custom emoji entity
 * covers when one is sent, as the Bot API asks: "A valid emoji must be provided as an
 * alternative value for the custom emoji. The emoji will be shown instead of the custom
 * emoji in places where a custom emoji cannot be displayed (e.g., system notifications)
 * or if the message is forwarded by a non-premium user."
 *
 * Each value is ONE emoji (one grapheme; some are two UTF-16 code units, `⚠️` is two code
 * points), so an entity that covers exactly it covers exactly one emoji. Chosen to match
 * what the default bodies already drew, so a tenant with nothing configured sees no change.
 */
export const APPEARANCE_SLOT_FALLBACKS: Readonly<Record<AppearanceSlot, string>> = {
  success: '✅',
  error: '❌',
  warning: '⚠️',
  info: 'ℹ️',
  payment: '💳',
  wallet: '💰',
  purchase: '🛒',
  service: '📦',
  trial: '🧪',
  referral: '🎁',
  support: '🎧',
  ticket: '🎫',
  renewal: '🔄',
  traffic: '📊',
  time: '⏳',
  date: '📅',
  link: '🔗',
  user: '👤',
  location: '🌍',
  active: '🟢',
  inactive: '🔴',
  account: '🎡',
  identity: '🪪',
  phone: '📱',
  invoice: '🧾',
  amount: '💵',
  credit: '💎',
  group: '🔖',
  clock: '🕒',
};

// ---------------------------------------------------------------------------
// The marker
// ---------------------------------------------------------------------------

/**
 * The marker a template body carries: `{icon:payment}`.
 *
 * Braces like a placeholder, so an operator meets one syntax; a COLON so the placeholder
 * scanner (`PLACEHOLDER_TOKEN_PATTERN`, no colon allowed) never reads it as a token — the
 * renderer leaves it literal, `validateTemplateBody` does not report it as an unknown
 * placeholder, and the catalogue audit does not report it as undeclared. The appearance
 * renderer is the only thing that consumes it, after the template has been rendered.
 */
export const APPEARANCE_MARKER_EXPRESSION_SOURCE = '\\{icon:([^{}]*)\\}';

export function appearanceMarker(slot: AppearanceSlot): string {
  return `{icon:${slot}}`;
}

/**
 * Every marker's slot NAME in a body, in order, known or not — and MALFORMED or not.
 *
 * The scanner matches the whole `{icon:…}` form (anything but a brace inside), so
 * `{icon:success1}`, `{icon:Payment}` and `{icon: payment}` are seen by
 * `validateTemplateBody` and refused as `UNKNOWN_ICON`, rather than reaching a customer
 * as literal text because a narrower pattern never noticed them (Codex, PR #121).
 */
export function appearanceMarkersIn(body: string): string[] {
  const found: string[] = [];
  for (const match of body.matchAll(new RegExp(APPEARANCE_MARKER_EXPRESSION_SOURCE, 'g'))) {
    found.push(match[1] as string);
  }
  return found;
}

// ---------------------------------------------------------------------------
// Custom emoji ids
// ---------------------------------------------------------------------------

/**
 * A `custom_emoji_id` as Telegram spells it: the decimal document id of a custom emoji
 * sticker, e.g. `5368324170671202286` in the Bot API's own example. Digits only; kept as a
 * STRING because it exceeds 2^53 and JSON has one numeric type.
 */
export const CUSTOM_EMOJI_ID_PATTERN = /^[0-9]{1,32}$/;
export const customEmojiIdSchema = z.string().regex(CUSTOM_EMOJI_ID_PATTERN, {
  message: 'A custom emoji id is a decimal number of up to 32 digits.',
});

// ---------------------------------------------------------------------------
// Premium emoji typed in Telegram: the stored form of a product description
// ---------------------------------------------------------------------------

/**
 * A custom emoji an administrator typed into a text (a product description, captured from
 * Telegram), as ONE stored representation: the marker the appearance renderer already
 * consumes, with the custom emoji's id and its covered fallback emoji in place of a slot:
 *
 *     {icon:5368324170671202286:😀}
 *
 * The renderer (`decorateAppearance`) turns it into a `custom_emoji` entity (or a
 * `<tg-emoji>` tag) on a bot that proved it may carry custom emoji, and into the fallback
 * emoji everywhere else — a bot that is not eligible, a message that falls back to plain,
 * a surface that draws no decoration at all (`appearanceFallbackText`). Digits cannot collide
 * with a slot name, so the two marker forms never read each other's.
 *
 * The fallback is at most `CUSTOM_EMOJI_FALLBACK_MAX_UNITS` UTF-16 code units, with no
 * whitespace, brace or markup character: a longer or odder covered text is kept as the plain
 * text it was and loses only its decoration.
 */
export const CUSTOM_EMOJI_FALLBACK_MAX_UNITS = 4;
const CUSTOM_EMOJI_MARKER_BODY = /^([0-9]{1,32}):([^\s{}<>&\p{C}]{1,4})$/u;

export function customEmojiMarker(id: string, fallback: string): string {
  return `{icon:${id}:${fallback}}`;
}

/** The custom emoji a marker's body (the text between `{icon:` and `}`) names, or null. */
export function parseCustomEmojiMarkerBody(
  body: string,
): { readonly id: string; readonly fallback: string } | null {
  const match = CUSTOM_EMOJI_MARKER_BODY.exec(body);
  if (match === null) return null;
  const fallback = match[2] as string;
  if (fallback.length > CUSTOM_EMOJI_FALLBACK_MAX_UNITS) return null;
  return { id: match[1] as string, fallback };
}

/** Normalize only Telegram's clipboard image syntax. The surrounding text is unchanged. */
export function normalizePastedTelegramEmoji(text: string): string {
  return text.replace(
    /(?<!\\)!\[([^\]\r\n[]{1,4})\]\(tg:\/\/emoji\?id=([0-9]{1,32})\)/gu,
    (whole, fallback: string, id: string) => {
      const emoji = parseCustomEmojiMarkerBody(`${id}:${fallback}`);
      return emoji === null ? whole : customEmojiMarker(emoji.id, emoji.fallback);
    },
  );
}

/** An exact decorative emoji at the edge of a label. */
export const decorativeButtonEmojiSchema = z
  .string()
  .max(24)
  .regex(
    /^(?:[0-9#*]\uFE0F?\u20E3|\p{Regional_Indicator}{2}|\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)$/u,
  );

export const buttonEmojiCleanupSchema = z.strictObject({
  emoji: decorativeButtonEmojiSchema,
  edge: z.enum(['START', 'END']),
});
export type ButtonEmojiCleanup = z.infer<typeof buttonEmojiCleanupSchema>;
const labelGraphemes =
  typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter('fa', { granularity: 'grapheme' })
    : undefined;

/** Match only the selected emoji, at the selected edge, without stripping the label. */
export function removeDecorativeButtonEmoji(label: string, cleanup: ButtonEmojiCleanup): string {
  const { emoji, edge } = cleanup;
  const remaining =
    edge === 'START' && label.startsWith(emoji)
      ? label.slice(emoji.length)
      : edge === 'END' && label.endsWith(emoji)
        ? label.slice(0, -emoji.length)
        : label;
  if (remaining === label || remaining.trim() === '') return label;
  if (labelGraphemes !== undefined) {
    const grapheme = labelGraphemes
      .segment(label)
      .containing(edge === 'START' ? 0 : label.length - 1);
    return grapheme?.segment === emoji ? remaining : label;
  }
  // Older WebViews lack Segmenter. Leave the label intact when the selected emoji
  // could participate in a joined, extended or regional-indicator sequence.
  const flag = /\p{Regional_Indicator}/u.test(emoji);
  const connected =
    edge === 'START'
      ? /^[\u200D\p{Grapheme_Extend}\p{Emoji_Modifier}\p{Spacing_Mark}]/u.test(remaining) ||
        (flag && /^\p{Regional_Indicator}/u.test(remaining))
      : remaining.endsWith('\u200D') || (flag && /\p{Regional_Indicator}$/u.test(remaining));
  return connected ? label : remaining;
}

export const directButtonIconSchema = z.strictObject({
  id: customEmojiIdSchema,
  fallback: decorativeButtonEmojiSchema,
  cleanup: buttonEmojiCleanupSchema.optional(),
});
export type DirectButtonIcon = z.infer<typeof directButtonIconSchema>;

export function buttonEmojiLabel(
  label: string,
  appearance: Pick<DirectButtonIcon, 'fallback' | 'cleanup'>,
  premium: boolean,
): string {
  if (premium)
    return appearance.cleanup === undefined
      ? label
      : removeDecorativeButtonEmoji(label, appearance.cleanup);
  return label.includes(appearance.fallback) ? label : `${appearance.fallback} ${label}`;
}

export function parsePastedButtonEmoji(
  text: string,
): Pick<DirectButtonIcon, 'id' | 'fallback'> | null {
  const marker = /^\{icon:([^{}]+)\}$/u.exec(normalizePastedTelegramEmoji(text.trim()));
  return marker === null ? null : parseCustomEmojiMarkerBody(marker[1] ?? '');
}

export const customEmojiLibraryEntrySchema = z
  .object({
    id: customEmojiIdSchema,
    name: z.string().trim().min(1).max(64),
    category: z.string().trim().min(1).max(32).optional(),
    tags: z.array(z.string().trim().min(1).max(24)).max(8).optional(),
    fallback: z
      .string()
      .trim()
      .refine((value) => parseCustomEmojiMarkerBody(`1:${value}`) !== null),
  })
  .strict();

export const CUSTOM_EMOJI_LIBRARY_LIMIT = 500;
// Includes a full compact library with all bounded metadata, even JSON-escaped text.
export const CUSTOM_EMOJI_LIBRARY_JSON_MAX_BYTES = 1024 * 1024;
export const customEmojiLibrarySchema = z
  .array(customEmojiLibraryEntrySchema)
  .max(CUSTOM_EMOJI_LIBRARY_LIMIT)
  .refine((entries) => new Set(entries.map(({ id }) => id)).size === entries.length);
export type CustomEmojiLibraryEntry = z.infer<typeof customEmojiLibraryEntrySchema>;
export const CUSTOM_EMOJI_LIBRARY_SETTING_KEY = 'bot.custom_emoji_library';
// Existing labels remain readable in settings. A portable appearance file must not carry
// a subscription URL, connection string or recognizable credential pasted into a label.
const unsafePortableLabel =
  /[a-z][a-z0-9+.-]*:\/\/|\bt\.me\/[+]|\d{5,}:[\w-]{20,}|\b(?:bearer\s+|(?:api[_-]?key|password|token|secret)\s*[:=]\s*)\S+/iu;
export const portableEmojiLibrarySchema = customEmojiLibrarySchema.refine((entries) =>
  entries.every(({ name, category, tags }) =>
    [name, category ?? '', ...(tags ?? [])].every((label) => !unsafePortableLabel.test(label)),
  ),
);
export const customEmojiLibraryPackageSchema = z.strictObject({
  format: z.literal('nexa.emoji-library'),
  version: z.literal(1),
  entries: portableEmojiLibrarySchema,
});
export const APPEARANCE_JSON_MAX_BYTES = 512 * 1024;

/** A batch paste contains only Telegram expressions or internal markers and whitespace. */
export function parsePastedEmojiLibrary(text: string): CustomEmojiLibraryEntry[] | null {
  if (text.length > CUSTOM_EMOJI_LIBRARY_JSON_MAX_BYTES) return null;
  const normalized = normalizePastedTelegramEmoji(text);
  const expression = new RegExp(APPEARANCE_MARKER_EXPRESSION_SOURCE, 'g');
  if (normalized.replace(expression, '').trim() !== '') return null;
  const entries = new Map<string, CustomEmojiLibraryEntry>();
  for (const match of normalized.matchAll(expression)) {
    const parsed = parseCustomEmojiMarkerBody(match[1] ?? '');
    if (parsed === null) return null;
    if (!entries.has(parsed.id)) entries.set(parsed.id, { ...parsed, name: parsed.fallback });
    if (entries.size > CUSTOM_EMOJI_LIBRARY_LIMIT) return null;
  }
  return entries.size === 0 ? null : [...entries.values()];
}

/** The part of a Telegram `MessageEntity` a capture reads. Offsets are UTF-16 code units. */
export interface CapturedEntity {
  readonly type: string;
  readonly offset: number;
  readonly length: number;
  readonly custom_emoji_id?: string | undefined;
}

/**
 * A Telegram message's text and entities as the stored description: the text itself, with
 * each `custom_emoji` entity replaced by its marker. Offsets and lengths are UTF-16 code
 * units — what the Bot API counts and a JavaScript string indexes — so Persian letters and
 * emoji before an entity do not move it. Every other entity (bold, links …) is dropped with
 * its text kept: a description has no formatting of its own. An entity that is out of range,
 * overlaps an earlier one, has no valid id or covers something that is not one short emoji
 * is left as the plain text it covers.
 */
export function descriptionFromTelegramText(
  text: string,
  entities: readonly CapturedEntity[],
): string {
  const custom = entities
    .filter((entity) => entity.type === 'custom_emoji')
    .sort((a, b) => a.offset - b.offset);
  let out = '';
  let at = 0;
  for (const entity of custom) {
    const end = entity.offset + entity.length;
    if (
      !Number.isInteger(entity.offset) ||
      !Number.isInteger(entity.length) ||
      entity.offset < at ||
      entity.length <= 0 ||
      end > text.length
    ) {
      continue;
    }
    const covered = text.slice(entity.offset, end);
    const named = parseCustomEmojiMarkerBody(`${entity.custom_emoji_id ?? ''}:${covered}`);
    if (named === null) continue;
    out += text.slice(at, entity.offset) + customEmojiMarker(named.id, named.fallback);
    at = end;
  }
  return out + text.slice(at);
}

const STORED_CUSTOM_EMOJI = /\{icon:([^{}]*)\}/gu;

/** A stored description with every custom emoji as its fallback emoji, for a plain surface. */
export function descriptionPlainText(stored: string): string {
  return stored.replace(STORED_CUSTOM_EMOJI, (whole, body: string) => {
    const named = parseCustomEmojiMarkerBody(body);
    return named === null ? whole : named.fallback;
  });
}

/** The Unicode fallbacks for both appearance slots and directly supplied emoji IDs. */
export function appearancePlainText(body: string): string {
  return body.replace(STORED_CUSTOM_EMOJI, (whole, marker: string) =>
    isAppearanceSlot(marker)
      ? APPEARANCE_SLOT_FALLBACKS[marker]
      : (parseCustomEmojiMarkerBody(marker)?.fallback ?? whole),
  );
}

/** One custom emoji of an editable description, kept beside the text, never inside it. */
export interface EditableEmoji {
  readonly id: string;
  readonly fallback: string;
}

const EDITABLE_TOKEN = /⟦(\S+?) #([0-9]{1,3})⟧/gu;

/**
 * A stored description as a person edits it: each custom emoji is a short readable token,
 * `⟦😀 #1⟧` (the fallback emoji and its number), and the ids stay in `emojis`, in a list the
 * editor keeps. Typing around a token cannot touch an id, and deleting a token deletes that
 * emoji. `editableToDescription` is the inverse.
 */
export function descriptionToEditable(stored: string): {
  readonly text: string;
  readonly emojis: readonly EditableEmoji[];
} {
  const emojis: EditableEmoji[] = [];
  const text = stored.replace(STORED_CUSTOM_EMOJI, (whole, body: string) => {
    const named = parseCustomEmojiMarkerBody(body);
    if (named === null) return whole;
    emojis.push(named);
    return `⟦${named.fallback} #${emojis.length}⟧`;
  });
  return { text, emojis };
}

/** The stored form of an edited text: each token whose number names an emoji becomes its marker. */
export function editableToDescription(text: string, emojis: readonly EditableEmoji[]): string {
  return text.replace(EDITABLE_TOKEN, (whole, _shown: string, number: string) => {
    const emoji = emojis[Number(number) - 1];
    return emoji === undefined ? whole : customEmojiMarker(emoji.id, emoji.fallback);
  });
}

// ---------------------------------------------------------------------------
// The per-bot eligibility test
// ---------------------------------------------------------------------------

/**
 * What the last test message sent through a bot did.
 *
 *  - `SENT` — Telegram accepted a message carrying at least one `custom_emoji` entity.
 *    The only state that switches decoration ON for that bot.
 *  - `REJECTED` — Telegram refused it (a 4xx). `errorCode` says which kind.
 *  - `UNREACHABLE` — no answer, a 5xx or an unreadable answer: nothing is known.
 *  - `RATE_LIMITED` — a 429; the test was declined, not judged.
 */
export const APPEARANCE_TEST_OUTCOMES = [
  'SENT',
  'REJECTED',
  'UNREACHABLE',
  'RATE_LIMITED',
] as const;
export type AppearanceTestOutcome = (typeof APPEARANCE_TEST_OUTCOMES)[number];

/**
 * Why a test did not land, as a CLOSED code — never Telegram's sentence, which can quote a
 * chat id, and never the raw answer. Derived once, in the service, from the transport's
 * taxonomy and the refusal's description.
 */
export const APPEARANCE_TEST_ERROR_CODES = [
  /** Telegram named the custom emoji or the entity as the problem. */
  'appearance.custom_emoji_refused',
  /** The operator's chat cannot be reached: they never started this bot, or blocked it. */
  'appearance.chat_unavailable',
  /** Any other definite refusal. */
  'appearance.telegram_rejected',
  /** A timeout, a 5xx or an unreadable answer. */
  'appearance.telegram_unreachable',
  /** Telegram asked this installation to slow down. */
  'appearance.rate_limited',
] as const;
export type AppearanceTestErrorCode = (typeof APPEARANCE_TEST_ERROR_CODES)[number];

/**
 * A test that answered `SENT` carries no error code; every other outcome carries exactly
 * one. Pinned by a CHECK on `bot_instances` as well.
 */
export const appearanceTestResultSchema = z.object({
  testedAt: z.string(),
  outcome: z.enum(APPEARANCE_TEST_OUTCOMES),
  errorCode: z.enum(APPEARANCE_TEST_ERROR_CODES).nullable(),
});
export type AppearanceTestResult = z.infer<typeof appearanceTestResultSchema>;

// ---------------------------------------------------------------------------
// HTTP shapes
// ---------------------------------------------------------------------------

const idempotencyKey = z.string().min(8).max(255);

/** One slot as the tenant has it. Absent from storage means the fallback, switched on. */
export const appearanceSlotViewSchema = z.object({
  slot: z.enum(APPEARANCE_SLOTS),
  /** The catalogue's Unicode emoji for this slot. Never editable. */
  fallback: z.string(),
  customEmojiId: customEmojiIdSchema.nullable(),
  enabled: z.boolean(),
  /** The stored row's version, or null while the slot has no row. */
  version: z.number().int().nullable(),
  updatedAt: z.string().nullable(),
});
export type AppearanceSlotView = z.infer<typeof appearanceSlotViewSchema>;

/** One of the tenant's bots, with what its last eligibility test found. */
export const appearanceBotViewSchema = z.object({
  id: z.string(),
  username: z.string(),
  status: z.enum(BOT_INSTANCE_STATUSES),
  customEmojiTest: appearanceTestResultSchema.nullable(),
  keyboardEmojiEligible: z.boolean().optional(),
});
export type AppearanceBotView = z.infer<typeof appearanceBotViewSchema>;

export const appearanceResponseSchema = z.object({
  slots: z.array(appearanceSlotViewSchema),
  bots: z.array(appearanceBotViewSchema),
  /**
   * Whether the signed-in administrator's Telegram account is bound, so a test message has
   * a chat to go to. The page says what to do when it is not, instead of offering a button
   * that fails.
   */
  operatorTelegramBound: z.boolean(),
  /** A configured raw keyboard icon can be checked even when every message slot is empty. */
  hasKeyboardEmojiIds: z.literal(true).optional(),
  hasLibraryEmoji: z.literal(true).optional(),
});
export type AppearanceResponse = z.infer<typeof appearanceResponseSchema>;

/**
 * Set one slot. `customEmojiId: null` clears the id (the slot then falls back whatever
 * `enabled` says); `enabled: false` keeps the id and stops using it. `expectedVersion`
 * is the version the operator read — null for a slot that had no row — and a mismatch is
 * `control.version_conflict`, exactly as a setting's save.
 */
export const saveAppearanceSlotRequestSchema = z
  .object({
    idempotencyKey,
    customEmojiId: customEmojiIdSchema.nullable(),
    enabled: z.boolean(),
    expectedVersion: z.number().int().nullable(),
  })
  .strict();
export type SaveAppearanceSlotRequest = z.infer<typeof saveAppearanceSlotRequestSchema>;

/**
 * Reset one slot to the catalogue: its row is removed — the row at `expectedVersion`, the
 * version the operator read. A reset built on a stale read is `control.version_conflict`,
 * never the deletion of a colleague's newer row (Codex, PR #121). Null names a slot with
 * no row, which a reset leaves as it is.
 */
export const resetAppearanceSlotRequestSchema = z
  .object({ idempotencyKey, expectedVersion: z.number().int().nullable() })
  .strict();
export type ResetAppearanceSlotRequest = z.infer<typeof resetAppearanceSlotRequestSchema>;

export const appearanceSlotMutationResponseSchema = z.object({
  slot: appearanceSlotViewSchema,
  /** False when the stored state already was what was asked. */
  changed: z.boolean(),
});
export type AppearanceSlotMutationResponse = z.infer<typeof appearanceSlotMutationResponseSchema>;

/**
 * «ارسال پیام آزمایشی»: send `bot.appearance.test_message` through ONE bot to the
 * signed-in administrator's own Telegram chat, with every configured slot decorated
 * whatever the bot's earlier test said, and record what Telegram answered on that bot.
 */
export const appearanceTestRequestSchema = z
  .object({
    idempotencyKey,
    botInstanceId: z.string().uuid(),
    verifyEmojiIds: z.boolean().optional(),
    keyboardProbe: z.literal(true).optional(),
  })
  .strict();
export type AppearanceTestRequest = z.infer<typeof appearanceTestRequestSchema>;

export const appearanceTestResponseSchema = z.object({
  bot: appearanceBotViewSchema,
  /** How many slots carried a custom emoji entity in the message that was sent. */
  decoratedSlots: z.number().int().nonnegative(),
  /** Acceptance of an inline icon is independent of text custom emoji and sticker lookup. */
  keyboardProbe: z.enum(['VERIFIED', 'UNCONFIRMED', 'REJECTED', 'UNAVAILABLE']).optional(),
  emojiIdCheck: z
    .object({
      status: z.enum(['CHECKED', 'UNAVAILABLE']),
      missingSlots: z.array(z.enum(APPEARANCE_SLOTS)),
      missingButtonIds: z.array(customEmojiIdSchema).optional(),
      /** Sticker lookup only. This response records no bot eligibility result. */
      keyboardIdsOnly: z.literal(true).optional(),
    })
    .optional(),
});
export type AppearanceTestResponse = z.infer<typeof appearanceTestResponseSchema>;

export const APPEARANCE_PREVIEW_BATCH = 8;
export const APPEARANCE_PREVIEW_MAX_BYTES = 24 * 1024;
export const appearancePreviewRequestSchema = z
  .object({
    ids: z.array(customEmojiIdSchema).min(1).max(APPEARANCE_PREVIEW_BATCH),
  })
  .strict();
export const appearancePreviewResponseSchema = z.object({
  previews: z
    .array(
      z.object({
        id: customEmojiIdSchema,
        mimeType: z.enum(['image/png', 'image/webp']),
        contentBase64: z
          .string()
          .max((APPEARANCE_PREVIEW_MAX_BYTES * 4) / 3)
          .regex(/^[A-Za-z0-9+/]+={0,2}$/u),
      }),
    )
    .max(APPEARANCE_PREVIEW_BATCH),
});
export type AppearanceEmojiPreview = z.infer<
  typeof appearancePreviewResponseSchema
>['previews'][number];

export const APPEARANCE_ROUTES = {
  view: '/appearance',
  slot: (slot: string) => `/appearance/slots/${encodeURIComponent(slot)}`,
  slotReset: (slot: string) => `/appearance/slots/${encodeURIComponent(slot)}/reset`,
  test: '/appearance/test',
  previews: '/appearance/emoji-previews',
} as const;

export const APPEARANCE_ERROR_CODES = {
  /** The path named a slot the catalogue does not declare. */
  SLOT_UNKNOWN: 'appearance.slot_unknown',
  /** The signed-in administrator has no Telegram account bound, so there is no chat to test into. */
  ADMIN_NOT_BOUND: 'appearance.admin_not_bound',
  /** The chosen bot is not this tenant's, or is not ACTIVE. */
  BOT_NOT_ACTIVE: 'appearance.bot_not_active',
  /** A test with this key is still being sent. */
  TEST_IN_FLIGHT: 'appearance.test_in_flight',
  /**
   * No slot carries a custom emoji, so a test message would carry no `custom_emoji`
   * entity and its acceptance would prove nothing about the bot. Refused rather than sent:
   * a recorded `SENT` from such a message would switch decoration on for a bot nothing
   * has actually tested.
   */
  NOTHING_TO_TEST: 'appearance.nothing_to_test',
} as const;

/** The permissions, each an existing key: the bot-buttons precedent (R1) and the ops group's. */
export const APPEARANCE_VIEW_PERMISSION = 'settings.view' as const;
export const APPEARANCE_EDIT_PERMISSION = 'settings.edit' as const;
